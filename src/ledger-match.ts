import { MAX_MONEY_MINOR, isCalendarDate } from './decision-primitives';
import { transitionLedgerRecord, type LedgerRecord, type LedgerState } from './ledger';
import { withoutWww } from './merchant-host';
import type { PaymentPath } from './payment-paths';
import { compactText, descriptorHead, formatUsd, hasExactKeys, isPayPalDescriptor, lineDuplicateKey, stripPayPalPrefix, withinDays } from './shared-helpers';
import type { PayPalActivityRow, StatementLine } from './statement-import';

/**
 * Matches imported statement lines (and PayPal activity rows) to ledger records. Pure and platform-free: it takes the
 * records, what was matched before and the parsed files, and returns new records and new match details. It never reads
 * or writes storage, and nothing in it is sent anywhere.
 *
 * It never guesses. A record is linked automatically only when exactly one statement line fits and no other record fits
 * that line. Any other situation with a plausible line, whether several lines, a merchant that does not agree, or a line
 * two records both fit, becomes `needs-review` with the lines listed. "First candidate wins" does not exist here.
 *
 * Rules, in order:
 * 1. An exact id wins. A record already linked to a statement line keeps that link when the line id appears again;
 *    a pending line that has since posted is followed to its posted line (see `pending-posted` below).
 * 2. Otherwise a statement line is a candidate for a draft record when all of these hold: the line is a purchase (card
 *    payments, transfers, fees, reward credits and non-USD lines are excluded), its amount equals the record's, it posted
 *    0 to 7 days after the record date, and either its merchant text agrees with the record's host or it carries a
 *    `PAYPAL *` descriptor (PayPal-path records only, unless the text or the matching PayPal row names the merchant).
 * 3. Three-way link: a `PAYPAL *` line is tied to a PayPal activity row of the same amount that is dated 0 to 7 days before
 *    the line, and the row's name recovers the real merchant. The card that paid is the card whose statement holds the line.
 * 4. The paying card and path come from the line (the file's card; PayPal when the descriptor says so). If they differ from
 *    the record's, the record becomes `mismatch` with the reason. `selection` says whether the record followed the recommendation.
 * 5. A refund line (a negative amount) links to the original purchase line of the same amount on the same card within
 *    90 days, by PayPal Reference Txn ID when the PayPal rows give one, otherwise by matching merchant text. The record becomes
 *    `refunded`. Partial refunds are not linked.
 *
 * Record dates are UTC calendar dates shifted by `utcOffsetMinutes` (default 0); pass the user's offset so an evening purchase
 * keeps its local day.
 */
export const MATCH_WINDOW_DAYS = 7;
export const PAYPAL_WINDOW_DAYS = 7;
export const REFUND_WINDOW_DAYS = 90;

export type StatementFile = {
  /** The Cardwise card whose statement this is. It is the card that paid every line in the file. */
  cardId: string;
  cardLabel?: string;
  lines: readonly StatementLine[];
};

export const MATCH_REASONS = ['linked', 'card-differs', 'path-differs', 'card-and-path-differ', 'refunded',
  'multiple-candidates', 'merchant-mismatch', 'line-contested', 'paypal-row-ambiguous', 'refund-ambiguous', 'successor-ambiguous'] as const;
export type MatchReason = typeof MATCH_REASONS[number];
export const MATCH_BASES = ['exact-id', 'pending-posted', 'amount-date-merchant', 'amount-date-paypal-descriptor', 'chosen-by-user'] as const;
export type MatchBasis = typeof MATCH_BASES[number];

export type LinkedLine = { id: string; cardId: string; postedDate: string; amountMinor: number; pending: boolean; descriptor: string };
export type LinkedPayPal = { transactionId: string; date: string; name: string | null; itemTitle: string | null };
/**
 * What the matcher learned about one record. Holds only fields derived from the imported files that the ledger page needs;
 * it is stored beside the ledger and nowhere else.
 */
export type LedgerMatch = {
  recordId: string;
  reason: MatchReason;
  /** One plain sentence for the ledger page. */
  detail: string;
  basis: MatchBasis | null;
  line: LinkedLine | null;
  paypal: LinkedPayPal | null;
  /** The merchant name PayPal shows for a `PAYPAL *` line, when the three-way link found it. */
  realMerchant: string | null;
  /** The card and path that actually paid, when a line is linked. */
  actual: { cardId: string; path: PaymentPath } | null;
  /** True only when the record was the recommendation and the line paid exactly that way. Null while nothing is linked. */
  followedRecommendation: boolean | null;
  /** Line ids waiting for a decision while the record is in `needs-review`. */
  candidates: string[];
  /**
   * The same lines in the stored line shape, in the same order, so a choice can be made after a reload without importing the file again.
   * Absent on matches saved before it existed, and whenever `candidates` is empty.
   */
  candidateLines?: LinkedLine[];
  /** Line ids the shopper marked as not this purchase; never offered again for this record. */
  rejected: string[];
  refund: { lineId: string; postedDate: string; amountMinor: number } | null;
};

export type LineLink = { lineId: string; status: 'linked' | 'ambiguous' | 'none'; transactionIds: string[] };
export type ExcludedLine = { lineId: string; reason: 'payment' | 'transfer' | 'fee' | 'reward-credit' | 'foreign-currency' };
export type MatchInput = {
  records: readonly LedgerRecord[];
  /** What earlier runs stored. Matches whose record no longer exists are dropped from the result. */
  matches: readonly LedgerMatch[];
  files: readonly StatementFile[];
  paypal?: readonly PayPalActivityRow[];
};
export type MatchOptions = { utcOffsetMinutes?: number };
export type MatchResult = {
  /** Same order as the input, with updated states. */
  records: LedgerRecord[];
  matches: LedgerMatch[];
  /** Ids of the records whose state or match changed in this run. */
  changed: string[];
  /** Every `PAYPAL *` purchase line and the PayPal row(s) it could be tied to. */
  lineLinks: LineLink[];
  excluded: ExcludedLine[];
  /** Purchase lines that no record is linked to and that no review is waiting on. */
  unmatchedLines: string[];
  /** Refund lines that were not linked to a purchase. */
  unmatchedRefunds: string[];
};

// --- Dates and text -------------------------------------------------------------------------------------------------------
export const recordDay = (record: LedgerRecord, offsetMinutes: number): string =>
  new Date(Date.parse(record.recordedAt) + offsetMinutes * 60_000).toISOString().slice(0, 10);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu']);
/** The brand part of a host: `www.demo-hardware.example` becomes "demohardware". */
export function hostBrand(host: string): string {
  const labels = withoutWww(host).split('.').filter(Boolean);
  if (labels.length >= 2) labels.pop();
  if (labels.length >= 2 && SECOND_LEVEL.has(labels[labels.length - 1])) labels.pop();
  return compactText(labels[labels.length - 1] ?? '');
}
/**
 * True when merchant text (a statement descriptor or a PayPal name) names the record's host. The brand must appear whole,
 * or the text must be a truncated start of it of at least six letters. Two stores that merely share a word do not match.
 */
export function merchantTextMatches(host: string, text: string): boolean {
  const brand = hostBrand(host);
  if (!brand) return false;
  if (brand.length < 4) return text.toLowerCase().split(/[^a-z0-9]+/).includes(brand);
  if (compactText(text).includes(brand)) return true;
  const head = descriptorHead(text);
  return head.length >= 6 && brand.startsWith(head);
}
/** Two descriptors name the same merchant when one is the other or a truncated start of it (six letters or more). */
const sameDescriptor = (a: string, b: string): boolean => {
  const x = descriptorHead(a); const y = descriptorHead(b);
  if (!x || !y) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short === long || (short.length >= 6 && long.startsWith(short));
};

// --- Working types --------------------------------------------------------------------------------------------------------
type LineEntry = { line: StatementLine; cardId: string; cardLabel: string };
type Fit = 'strong' | 'weak' | 'ambiguous';
type Candidate = { entry: LineEntry; fit: Fit; row: PayPalActivityRow | null };
/** One record's progress through a run: its current state and match, and whether this run changed either. */
type RecordProgress = { record: LedgerRecord; match: LedgerMatch | null; changed: boolean };

const asLinkedLine = (entry: LineEntry): LinkedLine => ({ id: entry.line.id, cardId: entry.cardId, postedDate: entry.line.postedDate,
  amountMinor: entry.line.amountMinor, pending: entry.line.pending, descriptor: entry.line.descriptor });
/**
 * A statement line rebuilt from what was stored (a link or a candidate), for when the file it came from is not loaded. `labels` names cards by id;
 * without one the card is called by the record's nickname when it is the record's card, and by its id otherwise.
 */
const storedEntry = (record: LedgerRecord, line: LinkedLine, labels?: Readonly<Record<string, string>>): LineEntry => ({
  line: { id: line.id, postedDate: line.postedDate, amountMinor: line.amountMinor, descriptor: line.descriptor, kind: line.amountMinor < 0 ? 'refund' : 'purchase', pending: line.pending, currency: 'USD' },
  cardId: line.cardId, cardLabel: labels?.[line.cardId] ?? (line.cardId === record.card.id ? record.card.nickname || line.cardId : line.cardId) });
const asLinkedPayPal = (row: PayPalActivityRow | null): LinkedPayPal | null =>
  row ? { transactionId: row.transactionId, date: row.date, name: row.name, itemTitle: row.itemTitle } : null;
const blankMatch = (recordId: string): LedgerMatch => ({ recordId, reason: 'linked', detail: '', basis: null, line: null, paypal: null,
  realMerchant: null, actual: null, followedRecommendation: null, candidates: [], rejected: [], refund: null });

/** The candidate fields for a set of lines, in the order the page lists them (earliest first). */
const candidatesOf = (lines: readonly LineEntry[]): { candidates: string[]; candidateLines: LinkedLine[] } => {
  const ordered = [...lines].sort((a, b) => a.line.postedDate.localeCompare(b.line.postedDate) || a.line.id.localeCompare(b.line.id));
  return { candidates: ordered.map((e) => e.line.id), candidateLines: ordered.map(asLinkedLine) };
};
/** The match with no candidates at all: the ids are empty and the stored lines are gone. */
const withoutCandidates = (match: LedgerMatch): LedgerMatch => { const { candidateLines: _lines, ...rest } = match; return { ...rest, candidates: [] }; };

const transitionThrough = (record: LedgerRecord, steps: readonly LedgerState[]): LedgerRecord => steps.reduce(transitionLedgerRecord, record);
const linkSteps = (to: 'matched' | 'posted' | 'mismatch'): LedgerState[] => to === 'posted' ? ['matched', 'posted'] : [to];

/** The shared description of a linked line: which state the record reaches and why. */
function linkOutcome(record: LedgerRecord, entry: LineEntry, row: PayPalActivityRow | null, basis: MatchBasis, previous: LedgerMatch | null) {
  const path: PaymentPath = isPayPalDescriptor(entry.line.descriptor) ? 'paypal' : 'direct';
  const cardDiffers = entry.cardId !== record.card.id;
  const pathDiffers = path !== record.path;
  const reason = mismatchReason(cardDiffers, pathDiffers);
  const to = reason !== 'linked' ? 'mismatch' : entry.line.pending ? 'matched' : 'posted';
  const paid = `${path === 'paypal' ? 'through PayPal' : 'directly'} on ${entry.cardLabel}`;
  const recorded = `${record.card.nickname || record.card.id} ${record.path === 'paypal' ? 'through PayPal' : 'directly'}`;
  const who = record.selection === 'recommended' ? 'the recommendation' : 'the option you picked';
  const detail = reason === 'linked'
    ? `${formatUsd(entry.line.amountMinor)} ${entry.line.pending ? 'is pending' : 'posted'} ${paid}, as recorded${row?.name ? `; PayPal shows the merchant as ${row.name}` : ''}.`
    : `${formatUsd(entry.line.amountMinor)} was paid ${paid}, but ${who} was ${recorded}.`;
  const match: LedgerMatch = {
    ...withoutCandidates(previous ?? blankMatch(record.id)), recordId: record.id, reason, detail, basis, line: asLinkedLine(entry), paypal: asLinkedPayPal(row),
    realMerchant: row?.name ?? null, actual: { cardId: entry.cardId, path }, followedRecommendation: reason === 'linked' && record.selection === 'recommended',
    refund: null,
  };
  return { to: to as 'matched' | 'posted' | 'mismatch', match };
}

/**
 * The statement lines of every file, each real line once. A line is the same line when its id is the same (the later file wins) or, on the
 * same card, when it has the same date, amount and descriptor head: the CSV and the OFX export of one statement name each line differently.
 * Of such duplicates the lines of the one file that holds the most of them are kept (the earlier file on a tie), so two genuine identical
 * charges stay two lines. Pure; the files are not modified.
 */
export function mergeStatementLines(files: readonly StatementFile[]): Array<{ line: StatementLine; cardId: string; cardLabel: string }> {
  type Entry = { line: StatementLine; cardId: string; cardLabel: string; file: number };
  const byId = new Map<string, Entry>();
  files.forEach((file, index) => { for (const line of file.lines) {
    const known = byId.get(line.id);
    if (known && known.cardId !== file.cardId) throw new Error('Statement line ids must not repeat across different cards.');
    byId.set(line.id, { line, cardId: file.cardId, cardLabel: file.cardLabel ?? file.cardId, file: index });
  } });
  const groups = new Map<string, Map<number, Entry[]>>();
  for (const entry of byId.values()) {
    const key = `${entry.cardId}\u0000${lineDuplicateKey(entry.line)}`;
    const perFile = groups.get(key) ?? new Map<number, Entry[]>();
    perFile.set(entry.file, [...(perFile.get(entry.file) ?? []), entry]);
    groups.set(key, perFile);
  }
  const keep = new Set<Entry>();
  for (const perFile of groups.values()) {
    const best = [...perFile].sort(([fa, a], [fb, b]) => b.length - a.length || fa - fb)[0]![1];
    best.forEach((entry) => keep.add(entry));
  }
  return [...byId.values()].filter((entry) => keep.has(entry)).map(({ line, cardId, cardLabel }) => ({ line, cardId, cardLabel }));
}

// --- PayPal rows and match reasons shared by the matcher and by review resolution ---------------------------------------------
/** The paying card and path differ from the record's: which of the two reasons applies, or `linked` when neither does. */
const mismatchReason = (cardDiffers: boolean, pathDiffers: boolean): MatchReason =>
  cardDiffers && pathDiffers ? 'card-and-path-differ' : cardDiffers ? 'card-differs' : pathDiffers ? 'path-differs' : 'linked';

/** Completed USD payments out of PayPal, the rows that can stand behind a card line. */
const paypalPaymentRows = (rows: readonly PayPalActivityRow[]) =>
  rows.filter((r) => r.kind === 'payment' && r.status === 'completed' && r.currency === 'USD' && r.grossMinor < 0);
/** Completed USD refunds into PayPal. */
const paypalRefundRows = (rows: readonly PayPalActivityRow[]) =>
  rows.filter((r) => r.kind === 'refund' && r.status === 'completed' && r.currency === 'USD' && r.grossMinor > 0);
/** The payment rows that could stand behind a `PAYPAL *` line: same amount, dated 0 to 7 days before the line. Other lines have none. */
const paypalRowsForLine = (paymentRows: readonly PayPalActivityRow[], line: StatementLine): PayPalActivityRow[] => !isPayPalDescriptor(line.descriptor) ? [] :
  paymentRows.filter((r) => -r.grossMinor === line.amountMinor && withinDays(r.date, line.postedDate, PAYPAL_WINDOW_DAYS));
/** The rows whose name or item title names the record's merchant. */
const rowsNamingMerchant = (host: string, rows: readonly PayPalActivityRow[]): PayPalActivityRow[] =>
  rows.filter((r) => [r.name, r.itemTitle].some((t) => t !== null && merchantTextMatches(host, t)));

const LINKED_STATES: ReadonlySet<LedgerState> = new Set<LedgerState>(['matched', 'posted', 'mismatch', 'reward-credited']);
const REFUNDABLE_STATES: ReadonlySet<LedgerState> = new Set<LedgerState>(['posted', 'mismatch', 'reward-credited']);

// --- The matcher's working data ---------------------------------------------------------------------------------------------------
/** Everything read from the files, fixed for the whole run. */
type MatchContext = {
  entries: ReadonlyMap<string, LineEntry>;
  purchases: readonly LineEntry[];
  refundLines: readonly LineEntry[];
  payRows: readonly PayPalActivityRow[];
  payRowById: ReadonlyMap<string, PayPalActivityRow>;
  refundRows: readonly PayPalActivityRow[];
  /** For each `PAYPAL *` purchase line, the payment rows that could stand behind it. */
  rowsByLine: ReadonlyMap<string, PayPalActivityRow[]>;
  lineLinks: LineLink[];
  excluded: ExcludedLine[];
};
/** What changes while records are matched. */
type MatchState = {
  progress: Map<string, RecordProgress>;
  /** Statement lines and refund lines already tied to a record. */
  claimed: Set<string>;
  /** Lines a needs-review record is still waiting on, with the records waiting. */
  reserved: Map<string, Set<string>>;
};
type LinkedMatch = LedgerMatch & { line: LinkedLine };
type VanishedLink = { progress: RecordProgress; linked: LinkedMatch };

function readStatementFacts(input: MatchInput): MatchContext {
  const entries = new Map(mergeStatementLines(input.files).map((entry) => [entry.line.id, entry] as const));
  const excluded: ExcludedLine[] = []; const purchases: LineEntry[] = []; const refundLines: LineEntry[] = [];
  for (const entry of entries.values()) {
    const { line } = entry;
    if (line.currency !== null && line.currency !== 'USD') excluded.push({ lineId: line.id, reason: 'foreign-currency' });
    else if (line.kind === 'purchase') purchases.push(entry);
    else if (line.kind === 'refund') refundLines.push(entry);
    else excluded.push({ lineId: line.id, reason: line.kind });
  }
  const payRows = paypalPaymentRows(input.paypal ?? []);
  const rowsByLine = new Map(purchases.filter((e) => isPayPalDescriptor(e.line.descriptor)).map((e) => [e.line.id, paypalRowsForLine(payRows, e.line)] as const));
  return { entries, purchases, refundLines, payRows, payRowById: new Map(payRows.map((r) => [r.transactionId, r] as const)), refundRows: paypalRefundRows(input.paypal ?? []), rowsByLine, lineLinks: describeLineLinks(rowsByLine), excluded };
}

/** For each `PAYPAL *` line: linked when exactly one row fits and no other line wants that row, ambiguous when several do. */
function describeLineLinks(rowsByLine: ReadonlyMap<string, readonly PayPalActivityRow[]>): LineLink[] {
  const rowUse = new Map<string, number>();
  for (const rows of rowsByLine.values()) for (const r of rows) rowUse.set(r.transactionId, (rowUse.get(r.transactionId) ?? 0) + 1);
  return [...rowsByLine].map(([lineId, rows]) => ({ lineId,
    status: rows.length === 0 ? 'none' as const : rows.length === 1 && rowUse.get(rows[0].transactionId) === 1 ? 'linked' as const : 'ambiguous' as const,
    transactionIds: rows.map((r) => r.transactionId) }));
}

/** One progress entry per record, with the lines earlier runs linked or are still waiting on already claimed or reserved. */
function startProgress(input: MatchInput): MatchState {
  const known = new Map(input.matches.map((m) => [m.recordId, m] as const));
  const state: MatchState = { progress: new Map(), claimed: new Set(), reserved: new Map() };
  for (const record of input.records) state.progress.set(record.id, { record, match: known.get(record.id) ?? null, changed: false });
  for (const progress of state.progress.values()) {
    if (progress.match?.line && progress.record.state !== 'draft') state.claimed.add(progress.match.line.id);
    if (progress.match?.refund) state.claimed.add(progress.match.refund.lineId);
    if (progress.record.state === 'needs-review') progress.match?.candidates.forEach((id) => reserveLine(state, id, progress.record.id));
  }
  return state;
}

const setProgress = (progress: RecordProgress, record: LedgerRecord, match: LedgerMatch | null) => { progress.record = record; progress.match = match; progress.changed = true; };
const reserveLine = (state: MatchState, lineId: string, recordId: string) => { state.reserved.set(lineId, (state.reserved.get(lineId) ?? new Set()).add(recordId)); };
const reservedByOther = (state: MatchState, lineId: string, recordId: string) => [...(state.reserved.get(lineId) ?? [])].some((id) => id !== recordId);

/** How a statement line fits a purchase record. `rows` are the PayPal rows that could stand behind a `PAYPAL *` line. */
function lineFit(record: LedgerRecord, entry: LineEntry, rows: readonly PayPalActivityRow[]): Candidate {
  const { line } = entry;
  if (!isPayPalDescriptor(line.descriptor)) return { entry, fit: merchantTextMatches(record.merchantHost, line.descriptor) ? 'strong' : 'weak', row: null };
  const named = rowsNamingMerchant(record.merchantHost, rows);
  if (named.length > 1) return { entry, fit: 'ambiguous', row: null };
  if (named.length === 1) return { entry, fit: 'strong', row: named[0] };
  if (merchantTextMatches(record.merchantHost, stripPayPalPrefix(line.descriptor))) return { entry, fit: 'strong', row: rows.length === 1 ? rows[0] : null };
  if (rows.length === 0 && record.path === 'paypal') return { entry, fit: 'strong', row: null };
  return { entry, fit: 'weak', row: null };
}

/** Sends a record to review. Whatever the record was linked to before is dropped, so a record reached from a link looks exactly like one reached from a draft. */
function sendToReview(state: MatchState, progress: RecordProgress, reason: MatchReason, lines: LineEntry[], detail: string) {
  lines.forEach((e) => reserveLine(state, e.line.id, progress.record.id));
  setProgress(progress, transitionThrough(progress.record, ['needs-review']),
    { ...blankMatch(progress.record.id), rejected: progress.match?.rejected ?? [], reason, detail, ...candidatesOf(lines) });
}
const paypalRowAmbiguousDetail = (record: LedgerRecord) => `The PayPal line fits more than one PayPal payment of ${formatUsd(record.amountMinor)} that names this merchant; choose to confirm.`;
const merchantMismatchDetail = (record: LedgerRecord, count: number) => `${plural(count, 'statement line')} match this ${formatUsd(record.amountMinor)} purchase in amount and date, but the merchant text does not agree.`;

// --- Step 1: records that are already linked ----------------------------------------------------------------------------------------
/**
 * A linked record whose line appears again keeps the link, and a pending line that has posted moves forward. Returns the records whose
 * pending line is gone from the files.
 */
function followLinkedRecords(ctx: MatchContext, state: MatchState): VanishedLink[] {
  const vanished: VanishedLink[] = [];
  for (const progress of state.progress.values()) {
    if (progress.record.state === 'refunded' && progress.match?.line) attachPayPalToRefunded(ctx, progress, progress.match as LinkedMatch);
    if (!progress.match?.line || !LINKED_STATES.has(progress.record.state)) continue;
    const linked = judgeDescriptorLinkAgain(ctx, state, progress, progress.match as LinkedMatch);
    if (!linked) continue;
    if (!refreshLinkedLine(ctx, progress, linked) && linked.line.pending) vanished.push({ progress, linked });
  }
  return vanished;
}

/**
 * A `PAYPAL *` line linked on amount and date alone, before any PayPal row was known, is judged again once rows arrive, exactly as a fresh
 * match would. Returns the match to carry on with, or null when the record went to review instead.
 */
function judgeDescriptorLinkAgain(ctx: MatchContext, state: MatchState, progress: RecordProgress, match: LinkedMatch): LinkedMatch | null {
  const { record } = progress;
  if (match.basis !== 'amount-date-paypal-descriptor' || match.paypal !== null || !isPayPalDescriptor(match.line.descriptor)) return match;
  const entry = ctx.entries.get(match.line.id) ?? storedEntry(record, match.line);
  const rows = paypalRowsForLine(ctx.payRows, entry.line);
  if (rows.length === 0) return match;
  const verdict = lineFit(record, entry, rows);
  if (verdict.fit !== 'strong') {
    state.claimed.delete(entry.line.id);
    if (verdict.fit === 'ambiguous') sendToReview(state, progress, 'paypal-row-ambiguous', [entry], paypalRowAmbiguousDetail(record));
    else sendToReview(state, progress, 'merchant-mismatch', [entry], merchantMismatchDetail(record, 1));
    return null;
  }
  if (!verdict.row) return match;
  const outcome = linkOutcome(record, entry, verdict.row, 'amount-date-paypal-descriptor', match);
  setProgress(progress, record, outcome.match);
  return outcome.match as LinkedMatch;
}

/**
 * A purchase linked on a `PAYPAL *` line and refunded before any PayPal row was known gets the same PayPal details as if the rows had come first:
 * when exactly one row fits and it names the merchant. The refund, the state and the rest of the match are left as they are, and nothing about a
 * refunded purchase is sent back to review.
 */
function attachPayPalToRefunded(ctx: MatchContext, progress: RecordProgress, match: LinkedMatch) {
  if (match.basis !== 'amount-date-paypal-descriptor' || match.paypal !== null || !isPayPalDescriptor(match.line.descriptor)) return;
  const { record } = progress;
  const entry = ctx.entries.get(match.line.id) ?? storedEntry(record, match.line);
  const rows = paypalRowsForLine(ctx.payRows, entry.line);
  if (rows.length === 0) return;
  const verdict = lineFit(record, entry, rows);
  if (verdict.fit !== 'strong' || !verdict.row) return;
  setProgress(progress, record, { ...match, paypal: asLinkedPayPal(verdict.row), realMerchant: verdict.row.name ?? null });
}

/** Updates the stored line from the current file and moves a pending link to posted. False when the line is no longer in the files. */
function refreshLinkedLine(ctx: MatchContext, progress: RecordProgress, linked: LinkedMatch): boolean {
  const { record } = progress;
  const current = ctx.entries.get(linked.line.id);
  if (!current) return false;
  const refreshed: LedgerMatch = { ...linked, line: asLinkedLine(current) };
  const posted = linked.line.pending && !current.line.pending;
  if (posted && record.state === 'matched') setProgress(progress, transitionThrough(record, ['posted']), { ...refreshed, detail: `${formatUsd(current.line.amountMinor)} has posted ${linked.actual?.path === 'paypal' ? 'through PayPal' : 'directly'} on ${current.cardLabel}.` });
  else if (JSON.stringify(refreshed.line) !== JSON.stringify(linked.line)) setProgress(progress, record, refreshed);
  return true;
}

// --- Step 2: pending lines that vanished ----------------------------------------------------------------------------------------------
/** The posted lines that could be a vanished pending charge: same card and amount, same merchant, posted 0 to 7 days after the pending date. */
const postedSuccessorsOf = (ctx: MatchContext, state: MatchState, linked: LinkedLine): LineEntry[] => ctx.purchases.filter((e) => !e.line.pending && e.cardId === linked.cardId
  && !state.claimed.has(e.line.id) && e.line.amountMinor === linked.amountMinor && sameDescriptor(e.line.descriptor, linked.descriptor)
  && withinDays(linked.postedDate, e.line.postedDate, MATCH_WINDOW_DAYS));

/**
 * A pending id that is gone: look for the same charge posted under a new id. Every such record is looked at before any posted line is claimed, so a line
 * that could be either of two charges (or one that a purchase in review is already waiting on) is offered to both and given to neither, whichever record comes first.
 */
function followVanishedPending(ctx: MatchContext, state: MatchState, vanished: readonly VanishedLink[]) {
  const vanishedWithSuccessors = vanished.map(({ progress, linked }) => ({ progress, linked, successors: postedSuccessorsOf(ctx, state, linked.line) }));
  const wantedBy = new Map<string, number>();
  for (const { successors } of vanishedWithSuccessors) for (const s of successors) wantedBy.set(s.line.id, (wantedBy.get(s.line.id) ?? 0) + 1);
  for (const { progress, linked, successors } of vanishedWithSuccessors) {
    const heldByReview = successors.length === 1 && reservedByOther(state, successors[0].line.id, progress.record.id);
    if (successors.length === 1 && wantedBy.get(successors[0].line.id) === 1 && !heldByReview) linkPostedSuccessor(ctx, state, progress, linked, successors[0]);
    else if (successors.length > 0) askWhichSuccessor(state, progress, linked, successors);
  }
}

function linkPostedSuccessor(ctx: MatchContext, state: MatchState, progress: RecordProgress, linked: LinkedMatch, next: LineEntry) {
  const { record } = progress;
  state.claimed.add(next.line.id);
  const row = linked.paypal ? ctx.payRows.find((r) => r.transactionId === linked.paypal!.transactionId) ?? null : null;
  const outcome = linkOutcome(record, next, row, 'pending-posted', linked);
  const to: LedgerState = record.state === 'mismatch' ? 'mismatch' : 'posted';
  setProgress(progress, to === record.state ? record : transitionThrough(record, [to]), { ...outcome.match, reason: linked.reason, detail: `The pending ${formatUsd(next.line.amountMinor)} charge posted under a new id.` });
}

function askWhichSuccessor(state: MatchState, progress: RecordProgress, linked: LinkedMatch, successors: readonly LineEntry[]) {
  successors.forEach((s) => { reserveLine(state, s.line.id, progress.record.id); });
  setProgress(progress, transitionThrough(progress.record, ['needs-review']), { ...linked, reason: 'successor-ambiguous', ...candidatesOf(successors),
    detail: successors.length === 1
      ? `The pending ${formatUsd(linked.line.amountMinor)} charge disappeared and the one posted line that could be it could also be another purchase; choose which one it belongs to.`
      : `The pending ${formatUsd(linked.line.amountMinor)} charge disappeared and ${plural(successors.length, 'posted line')} could be it.` });
}

// --- Step 3: draft records ----------------------------------------------------------------------------------------------------------------
/** For each draft record, the unclaimed purchase lines that fit it in amount and date, and for each line the drafts that fit it strongly or ambiguously. */
function collectDraftCandidates(ctx: MatchContext, state: MatchState, utcOffsetMinutes: number) {
  const byRecord = new Map<string, Candidate[]>();
  const strongBy = new Map<string, string[]>();
  for (const progress of state.progress.values()) {
    const { record } = progress;
    if (record.state !== 'draft') continue;
    const day = recordDay(record, utcOffsetMinutes);
    const rejected = new Set(progress.match?.rejected ?? []);
    const found = ctx.purchases.filter((e) => !state.claimed.has(e.line.id) && !rejected.has(e.line.id) && e.line.amountMinor === record.amountMinor
      && withinDays(day, e.line.postedDate, MATCH_WINDOW_DAYS))
      .map((e) => lineFit(record, e, ctx.rowsByLine.get(e.line.id) ?? []));
    byRecord.set(record.id, found);
    for (const candidate of found) if (candidate.fit !== 'weak') strongBy.set(candidate.entry.line.id, [...(strongBy.get(candidate.entry.line.id) ?? []), record.id]);
  }
  return { byRecord, strongBy };
}

function matchDrafts(ctx: MatchContext, state: MatchState, utcOffsetMinutes: number) {
  const { byRecord, strongBy } = collectDraftCandidates(ctx, state, utcOffsetMinutes);
  const isContested = (lineId: string, recordId: string) => (strongBy.get(lineId) ?? []).some((id) => id !== recordId) || reservedByOther(state, lineId, recordId);

  // Records with several fitting lines, or a contested one, go to review now (which reserves their lines for the checks that follow); the rest wait to be linked.
  const linkNow: Array<{ progress: RecordProgress; candidate: Candidate }> = []; const weakOnly: Array<{ progress: RecordProgress; weak: Candidate[] }> = [];
  for (const progress of state.progress.values()) {
    const { record } = progress;
    const found = byRecord.get(record.id);
    if (!found) continue;
    const strong = found.filter((c) => c.fit !== 'weak'); const weak = found.filter((c) => c.fit === 'weak');
    if (strong.length > 1) sendToReview(state, progress, 'multiple-candidates', strong.map((c) => c.entry), `${plural(strong.length, 'statement line')} fit this ${formatUsd(record.amountMinor)} purchase; choose the right one.`);
    else if (strong.length === 1) {
      const only = strong[0];
      if (isContested(only.entry.line.id, record.id)) sendToReview(state, progress, 'line-contested', [only.entry], `The only fitting ${formatUsd(record.amountMinor)} line also fits another purchase; choose which one it belongs to.`);
      else if (only.fit === 'ambiguous') sendToReview(state, progress, 'paypal-row-ambiguous', [only.entry], paypalRowAmbiguousDetail(record));
      else linkNow.push({ progress, candidate: only });
    } else if (weak.length > 0) weakOnly.push({ progress, weak });
  }
  for (const { progress, candidate } of linkNow) {
    state.claimed.add(candidate.entry.line.id);
    const basis: MatchBasis = isPayPalDescriptor(candidate.entry.line.descriptor) ? 'amount-date-paypal-descriptor' : 'amount-date-merchant';
    const outcome = linkOutcome(progress.record, candidate.entry, candidate.row, basis, progress.match);
    setProgress(progress, transitionThrough(progress.record, linkSteps(outcome.to)), outcome.match);
  }
  for (const { progress, weak } of weakOnly) {
    const unclaimedWeakLines = weak.map((c) => c.entry).filter((e) => !state.claimed.has(e.line.id));
    if (unclaimedWeakLines.length > 0) sendToReview(state, progress, 'merchant-mismatch', unclaimedWeakLines, merchantMismatchDetail(progress.record, unclaimedWeakLines.length));
  }
}

// --- Step 4: refunds ------------------------------------------------------------------------------------------------------------------------
/** The record whose purchase line this is: linked, or waiting on a refund question about it. */
const ownerOf = (state: MatchState, lineId: string): RecordProgress | undefined => [...state.progress.values()].find((p) => p.match?.line?.id === lineId
  && (LINKED_STATES.has(p.record.state) || (p.record.state === 'needs-review' && p.match.reason === 'refund-ambiguous')));

/** The purchase lines a refund could belong to: same card and amount within 90 days, naming the same merchant; a PayPal reference can narrow the choice. */
function originalsOfRefund(ctx: MatchContext, state: MatchState, refund: LineEntry): LineEntry[] {
  const amount = -refund.line.amountMinor;
  const sameCard = ctx.purchases.filter((e) => e.cardId === refund.cardId && e.line.amountMinor === amount
    && withinDays(e.line.postedDate, refund.line.postedDate, REFUND_WINDOW_DAYS));
  const originals = sameCard.filter((e) => sameDescriptor(e.line.descriptor, refund.line.descriptor));
  if (!isPayPalDescriptor(refund.line.descriptor)) return originals;
  const refs = ctx.refundRows.filter((r) => r.grossMinor === amount && r.referenceTxnId !== null && withinDays(r.date, refund.line.postedDate, PAYPAL_WINDOW_DAYS));
  const original = refs.length === 1 ? ctx.payRowById.get(refs[0].referenceTxnId!) : undefined;
  if (!original) return originals;
  const byReference = sameCard.filter((e) => (ctx.rowsByLine.get(e.line.id) ?? []).some((r) => r.transactionId === original.transactionId)
    || ownerOf(state, e.line.id)?.match?.paypal?.transactionId === original.transactionId);
  // The reference picks among the charges that already read as this merchant's; it never moves a refund onto a charge of another name.
  const narrowed = originals.filter((e) => byReference.includes(e));
  return narrowed.length > 0 ? narrowed : originals;
}

function linkRefund(state: MatchState, owner: RecordProgress, refund: LineEntry) {
  state.claimed.add(refund.line.id);
  setProgress(owner, transitionThrough(owner.record, ['refunded']), { ...owner.match!, reason: 'refunded',
    refund: { lineId: refund.line.id, postedDate: refund.line.postedDate, amountMinor: refund.line.amountMinor },
    detail: `${formatUsd(-refund.line.amountMinor)} was refunded on ${refund.cardLabel} (${refund.line.postedDate}).` });
}

/** The refund fits several purchases: every owner is asked which one it is. */
function askWhichPurchase(state: MatchState, owner: RecordProgress, refund: LineEntry, purchaseCount: number) {
  reserveLine(state, refund.line.id, owner.record.id);
  const earlier = owner.record.state === 'needs-review' ? owner.match : undefined;
  const candidates = [...new Set([...(earlier?.candidates ?? []), refund.line.id])];
  // The stored lines follow the ids; if an earlier question was saved without its lines, the lines are left out rather than half-filled.
  const known = [...(earlier?.candidateLines ?? []), asLinkedLine(refund)];
  const lines = candidates.map((id) => known.find((l) => l.id === id));
  const { candidateLines: _stale, ...base } = owner.match!;
  setProgress(owner, owner.record.state === 'needs-review' ? owner.record : transitionThrough(owner.record, ['needs-review']), { ...base, reason: 'refund-ambiguous', candidates,
    ...(lines.every((l) => l !== undefined) ? { candidateLines: lines as LinkedLine[] } : {}),
    detail: `A ${formatUsd(-refund.line.amountMinor)} refund fits ${plural(purchaseCount, 'purchase')} equally; choose which one it belongs to.` });
}

/** Links each refund line to its purchase, oldest refund first. Returns the refund lines that could not be linked. */
function matchRefunds(ctx: MatchContext, state: MatchState): string[] {
  const unmatchedRefunds: string[] = [];
  const oldestFirst = [...ctx.refundLines].sort((a, b) => a.line.postedDate.localeCompare(b.line.postedDate) || a.line.id.localeCompare(b.line.id));
  for (const refund of oldestFirst) {
    if (state.claimed.has(refund.line.id) || state.reserved.has(refund.line.id)) continue;
    const originals = originalsOfRefund(ctx, state, refund);
    const owners = originals.map((e) => ownerOf(state, e.line.id)).filter((p): p is RecordProgress => p !== undefined);
    if (originals.length === 0) unmatchedRefunds.push(refund.line.id);
    else if (originals.length > 1) {
      // Only a purchase a single refund could link to is asked (or one already under review), as in the
      // single-original case: a pending, draft or already refunded purchase is never moved by a refund question.
      const askable = owners.filter((o) => REFUNDABLE_STATES.has(o.record.state) || o.record.state === 'needs-review');
      for (const owner of askable) askWhichPurchase(state, owner, refund, originals.length);
      if (askable.length === 0) unmatchedRefunds.push(refund.line.id);
    } else if (owners[0] && REFUNDABLE_STATES.has(owners[0].record.state)) linkRefund(state, owners[0], refund);
    else unmatchedRefunds.push(refund.line.id);
  }
  return unmatchedRefunds;
}

function collectResult(ctx: MatchContext, state: MatchState, unmatchedRefunds: string[]): MatchResult {
  const all = [...state.progress.values()];
  const matches = all.map((p) => p.match).filter((m): m is LedgerMatch => m !== null);
  const used = new Set<string>();
  for (const m of matches) { if (m.line) used.add(m.line.id); m.candidates.forEach((id) => used.add(id)); }
  return {
    records: all.map((p) => p.record), matches, changed: all.filter((p) => p.changed).map((p) => p.record.id),
    lineLinks: ctx.lineLinks, excluded: ctx.excluded, unmatchedLines: ctx.purchases.filter((e) => !used.has(e.line.id)).map((e) => e.line.id), unmatchedRefunds,
  };
}

export function matchStatements(input: MatchInput, options: MatchOptions = {}): MatchResult {
  const ctx = readStatementFacts(input);
  const state = startProgress(input);
  followVanishedPending(ctx, state, followLinkedRecords(ctx, state));
  matchDrafts(ctx, state, options.utcOffsetMinutes ?? 0);
  return collectResult(ctx, state, matchRefunds(ctx, state));
}

// --- Resolving a review ----------------------------------------------------------------------------------------------------
export type ReviewDecision =
  | { kind: 'pick'; lineId: string }
  /** The listed candidates (all of them by default) are not this purchase. */
  | { kind: 'unrelated'; lineIds?: string[] };
export type ResolveFailure = 'not-in-review' | 'not-a-candidate' | 'candidate-taken' | 'line-missing';
export type ResolveResult = { ok: true; record: LedgerRecord; match: LedgerMatch } | { ok: false; reason: ResolveFailure };
export type ResolveInput = {
  record: LedgerRecord;
  match: LedgerMatch;
  /** Every stored match, so a line another record already holds cannot be taken twice. */
  matches: readonly LedgerMatch[];
  files: readonly StatementFile[];
  paypal?: readonly PayPalActivityRow[];
  decision: ReviewDecision;
  /** Card names by card id, for the sentence about a stored candidate line whose statement file is not loaded. */
  cardLabels?: Readonly<Record<string, string>>;
};

/**
 * Applies the shopper's choice to a `needs-review` record. Choosing a line links it exactly like an automatic match,
 * including `mismatch` when the paying card or path differs. Marking lines unrelated removes them from this record for
 * good; when none are left a purchase goes back to `draft`, and a refund question goes back to the state the purchase had.
 */
export function resolveNeedsReview(input: ResolveInput): ResolveResult {
  const { record, match, decision } = input;
  if (record.state !== 'needs-review' || match.recordId !== record.id) return { ok: false, reason: 'not-in-review' };
  return decision.kind === 'unrelated' ? markCandidatesUnrelated(record, match, decision.lineIds ?? match.candidates) : chooseCandidate(input, decision.lineId);
}

/** The listed candidates are not this purchase. What is left of the question stays; with nothing left the record leaves review. */
function markCandidatesUnrelated(record: LedgerRecord, match: LedgerMatch, lineIds: readonly string[]): ResolveResult {
  const dropped = new Set(lineIds);
  if (![...dropped].every((id) => match.candidates.includes(id))) return { ok: false, reason: 'not-a-candidate' };
  const candidates = match.candidates.filter((id) => !dropped.has(id));
  const rejected = [...new Set([...match.rejected, ...dropped])];
  if (candidates.length > 0) return { ok: true, record, match: { ...match, candidates, rejected, ...(match.candidateLines ? { candidateLines: match.candidateLines.filter((l) => !dropped.has(l.id)) } : {}) } };
  if (match.reason === 'refund-ambiguous' && match.line && match.actual) {
    // No refund line fits: the purchase goes back to the state it was linked in.
    const reason = mismatchReason(match.actual.cardId !== record.card.id, match.actual.path !== record.path);
    return { ok: true, record: transitionThrough(record, linkSteps(reason === 'linked' ? 'posted' : 'mismatch')),
      match: { ...withoutCandidates(match), reason, detail: 'The refund candidates were marked as not this purchase.', rejected } };
  }
  return { ok: true, record: transitionThrough(record, ['draft']), match: { ...withoutCandidates(match), reason: 'linked', detail: 'The candidate lines were marked as not this purchase.', basis: null, line: null, paypal: null,
    realMerchant: null, actual: null, followedRecommendation: null, rejected } };
}

/** The shopper picked one candidate line. It is linked like an automatic match, or recorded as the refund when the question was about a refund. */
function chooseCandidate(input: ResolveInput, lineId: string): ResolveResult {
  const { record, match } = input;
  if (!match.candidates.includes(lineId)) return { ok: false, reason: 'not-a-candidate' };
  const holder = input.matches.find((m) => m.recordId !== record.id && (m.line?.id === lineId || m.refund?.lineId === lineId));
  if (holder) return { ok: false, reason: 'candidate-taken' };
  // A line from a file loaded in this session wins; otherwise the line stored with the candidate is used.
  const files = input.files.flatMap((f) => f.lines.map((line) => ({ line, cardId: f.cardId, cardLabel: f.cardLabel ?? f.cardId })));
  const stored = match.candidateLines?.find((l) => l.id === lineId);
  const entry = files.find((e) => e.line.id === lineId) ?? (stored ? storedEntry(record, stored, input.cardLabels) : undefined);
  if (!entry) return { ok: false, reason: 'line-missing' };
  if (match.reason === 'refund-ambiguous') {
    return { ok: true, record: transitionThrough(record, ['matched', 'posted', 'refunded']),
      match: { ...withoutCandidates(match), reason: 'refunded', detail: `${formatUsd(Math.abs(entry.line.amountMinor))} was refunded on ${entry.cardLabel} (${entry.line.postedDate}).`,
        refund: { lineId: entry.line.id, postedDate: entry.line.postedDate, amountMinor: entry.line.amountMinor } } };
  }
  // The shopper's choice settles the merchant question, so unlike an automatic match a lone PayPal row is attached even when it names another merchant.
  const rows = paypalRowsForLine(paypalPaymentRows(input.paypal ?? []), entry.line);
  const named = rowsNamingMerchant(record.merchantHost, rows);
  const row = named.length === 1 ? named[0] : rows.length === 1 ? rows[0] : null;
  const outcome = linkOutcome(record, entry, row, 'chosen-by-user', match);
  return { ok: true, record: transitionThrough(record, linkSteps(outcome.to)), match: outcome.match };
}

// --- Stored form -----------------------------------------------------------------------------------------------------------
export const LEDGER_MATCH_STORAGE_VERSION = 1;
const shortText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
const nullableText = (value: unknown, max: number) => value === null || shortText(value, max);
const idList = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 200 && value.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 300);
const isoDay = (value: unknown) => typeof value === 'string' && isCalendarDate(value);
const isMoneyMinor = (value: unknown) => Number.isSafeInteger(value) && Math.abs(value as number) <= MAX_MONEY_MINOR;

const isLinkedLine = (value: unknown): value is LinkedLine => hasExactKeys(value, ['id', 'cardId', 'postedDate', 'amountMinor', 'pending', 'descriptor'])
  && shortText(value.id, 300) && !!value.id && shortText(value.cardId, 200) && !!value.cardId && isoDay(value.postedDate) && isMoneyMinor(value.amountMinor)
  && typeof value.pending === 'boolean' && shortText(value.descriptor, 200);

/** True only for a match holding exactly the documented fields with valid values. Stored data is never trusted. */
export function isLedgerMatch(value: unknown): value is LedgerMatch {
  const keys = ['recordId', 'reason', 'detail', 'basis', 'line', 'paypal', 'realMerchant', 'actual', 'followedRecommendation', 'candidates', 'rejected', 'refund'];
  if (!hasExactKeys(value, keys) && !hasExactKeys(value, [...keys, 'candidateLines'])) return false;
  const { recordId, reason, detail, basis, line, paypal, realMerchant, actual, followedRecommendation, candidates, rejected, refund } = value as Record<string, unknown>;
  if (!shortText(recordId, 100) || !recordId || !MATCH_REASONS.includes(reason as MatchReason) || !shortText(detail, 400)) return false;
  if (basis !== null && !MATCH_BASES.includes(basis as MatchBasis)) return false;
  if (line !== null && !isLinkedLine(line)) return false;
  if (paypal !== null) {
    if (!hasExactKeys(paypal, ['transactionId', 'date', 'name', 'itemTitle'])) return false;
    if (!shortText(paypal.transactionId, 200) || !paypal.transactionId || !isoDay(paypal.date) || !nullableText(paypal.name, 200) || !nullableText(paypal.itemTitle, 200)) return false;
  }
  if (!nullableText(realMerchant, 200)) return false;
  if (actual !== null && (!hasExactKeys(actual, ['cardId', 'path']) || !shortText(actual.cardId, 200) || !actual.cardId || (actual.path !== 'direct' && actual.path !== 'paypal'))) return false;
  if (followedRecommendation !== null && typeof followedRecommendation !== 'boolean') return false;
  if (!idList(candidates) || !idList(rejected)) return false;
  if (Object.hasOwn(value, 'candidateLines')) {
    const lines = (value as Record<string, unknown>).candidateLines;
    if (!Array.isArray(lines) || lines.length !== candidates.length || !lines.every((l, i) => isLinkedLine(l) && l.id === candidates[i])) return false;
  }
  if (refund !== null && (!hasExactKeys(refund, ['lineId', 'postedDate', 'amountMinor']) || !shortText(refund.lineId, 300) || !refund.lineId || !isoDay(refund.postedDate) || !isMoneyMinor(refund.amountMinor))) return false;
  return true;
}
export const ledgerMatchesDocument = (matches: readonly LedgerMatch[]) => ({ version: LEDGER_MATCH_STORAGE_VERSION, matches });
/** Reads stored matches. Missing data is an empty list; damaged data throws rather than silently losing results. */
export function parseLedgerMatches(value: unknown): LedgerMatch[] {
  if (value === undefined || value === null) return [];
  const damaged = () => new Error('Saved match results could not be read.');
  if (!hasExactKeys(value, ['version', 'matches']) || value.version !== LEDGER_MATCH_STORAGE_VERSION || !Array.isArray(value.matches)) throw damaged();
  const seen = new Set<string>();
  for (const match of value.matches) {
    if (!isLedgerMatch(match) || seen.has(match.recordId)) throw damaged();
    seen.add(match.recordId);
  }
  return value.matches as LedgerMatch[];
}
