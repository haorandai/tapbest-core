import { formatUsd, localTodayIso } from './shared-helpers';
import { cashCardUnsupportedReason, rateReviewIsCurrent } from './cash-card-selection';
import type { LedgerRecord, LedgerState } from './ledger';
import { recordDay, type LedgerMatch } from './ledger-match';
import { pathRateBounds, type PaymentPath } from './payment-paths';
import { cardBaseRewardMinor, CATEGORIES, type Card, type Category, type Offer } from './reward-calculations';
import { periodKeyFor, type EnteredRewardTotal, type ImportedRewardCredit, type RewardCreditSource, type StatementPeriod } from './reward-credits';

/**
 * Expected versus credited rewards for the local ledger. Pure and platform-free: integer cents, no storage, clock or network.
 *
 * What it can and cannot say:
 *  - An expected reward is an estimate from the rates you entered. It starts from what the recommendation stored on the record,
 *    and is recomputed from the card's own rates when the statement match shows a different card or way of paying.
 *  - A credit is something that was imported (a statement line that looks like a reward credit) or typed in by the shopper.
 *    Neither is proof from the bank that a reward was paid, and the wording here never says so.
 *  - The comparison is per card and statement period, in total. It never says which purchase earned which credit.
 *  - Unknown stays unknown. A missing bound is never read as zero. A known lower bound is floored at zero where bounds are added up (a
 *    credit cannot be negative, so a negative estimate after fees adds nothing), both in the period totals and in the "at least this much
 *    was expected" test behind `short`.
 */

// --- Expected reward per record --------------------------------------------------------------------------------------------
/** `confirmed`: the purchase is on a posted statement line. `unconfirmed`: not on a statement yet, or the match is undecided. `refunded`: excluded. */
export type ExpectationStanding = 'confirmed' | 'unconfirmed' | 'refunded';
export type RecordExpectation = {
  recordId: string;
  /** The card and way of paying the expected reward is for: the actual ones when the match shows they differ from the record. */
  cardId: string;
  path: PaymentPath;
  /** Net bounds in cents, null when unknown. Recomputed bounds are gross: base rate only, before any fee or offer. */
  lowerMinor: number | null;
  upperMinor: number | null;
  basis: 'recorded' | 'recomputed';
  /** What the recommendation said when the purchase was recorded; always kept for comparison. */
  recommended: { cardId: string; path: PaymentPath; lowerMinor: number | null; upperMinor: number | null };
  /** True when the match shows a different paying card or way of paying (the record is in the `mismatch` state). */
  mismatch: boolean;
  standing: ExpectationStanding;
  /** The day that places the purchase in a period: its posted line when linked, otherwise the day it was recorded. */
  date: string;
  state: LedgerState;
  note: string;
};
export type WalletPricing = { cards: readonly Card[]; offers: readonly Offer[] };
const unknownBounds = { lowerMinor: null, upperMinor: null } as const;

/**
 * Base-rate reward bounds for a card and way of paying, using the same rules and functions as the comparison: the card must be a
 * supported cash card with a current rate review, and the rates come from `pathRateBounds`. A category that is not confirmed is
 * priced across all categories. Offers and fees are not known after the fact and are not included, which keeps the lower bound valid.
 */
function recomputeBounds(record: LedgerRecord, cardId: string, path: PaymentPath, wallet: WalletPricing, asOf: Date): { lowerMinor: number | null; upperMinor: number | null; note: string } {
  const card = wallet.cards.find((c) => c.id === cardId);
  if (!card) return { ...unknownBounds, note: 'The card that paid is no longer in your wallet, so its reward cannot be recomputed.' };
  if (cashCardUnsupportedReason(card, wallet.offers)) return { ...unknownBounds, note: `${card.nickname} has no supported cash reward profile, so its reward cannot be recomputed.` };
  if (!rateReviewIsCurrent(card, asOf)) return { ...unknownBounds, note: `${card.nickname} has no current rate review, so its reward cannot be recomputed.` };
  const categories: readonly Category[] = record.category.confirmed && record.category.name ? [record.category.name] : CATEGORIES;
  const todayIso = localTodayIso(asOf);
  const rows = categories.map((category) => {
    const bounds = pathRateBounds(card, category, path, todayIso);
    return bounds.lowerBps === null || bounds.upperBps === null ? null
      : { lower: cardBaseRewardMinor(card, record.amountMinor, bounds.lowerBps), upper: cardBaseRewardMinor(card, record.amountMinor, bounds.upperBps) };
  });
  if (rows.some((r) => r === null)) return { ...unknownBounds, note: `${card.nickname} has no confirmed rate for this purchase's category.` };
  const known = rows as { lower: number; upper: number }[];
  return { lowerMinor: Math.min(...known.map((r) => r.lower)), upperMinor: Math.max(...known.map((r) => r.upper)),
    note: `Recomputed from ${card.nickname}'s base rates ${path === 'paypal' ? 'through PayPal' : 'paid directly'}; offers and fees are not included.` };
}

/**
 * The expected reward for one record. `match` is what the statement import learned about it (if anything). The result keeps the
 * recommendation's own bounds in `recommended` whether or not the expectation was recomputed.
 */
export function expectedRewardForRecord(record: LedgerRecord, match: LedgerMatch | undefined, wallet: WalletPricing, asOf: Date, utcOffsetMinutes = 0): RecordExpectation {
  const recommended = { cardId: record.card.id, path: record.path, ...record.expectedReward };
  const actual = match?.actual ?? null;
  const differs = actual !== null && (actual.cardId !== record.card.id || actual.path !== record.path);
  // A record in the mismatch state whose match details are missing says the paying card or way differs but not which: unknown.
  const mismatchWithoutDetails = record.state === 'mismatch' && actual === null;
  const mismatch = differs || mismatchWithoutDetails;
  const standing: ExpectationStanding = record.state === 'refunded' ? 'refunded'
    : ['draft', 'needs-review'].includes(record.state) || match?.line?.pending === true ? 'unconfirmed' : 'confirmed';
  const date = match?.line ? match.line.postedDate : recordDay(record, utcOffsetMinutes);
  const base = { recordId: record.id, recommended, mismatch, standing, date, state: record.state };
  if (differs) {
    const out = recomputeBounds(record, actual.cardId, actual.path, wallet, asOf);
    return { ...base, cardId: actual.cardId, path: actual.path, lowerMinor: out.lowerMinor, upperMinor: out.upperMinor, basis: 'recomputed', note: out.note };
  }
  if (mismatchWithoutDetails) {
    return { ...base, cardId: record.card.id, path: record.path, ...unknownBounds, basis: 'recomputed',
      note: 'The paying card or way of paying differs from the recommendation, but the match details are missing, so the reward is unknown.' };
  }
  return { ...base, cardId: record.card.id, path: record.path, lowerMinor: record.expectedReward.lowerMinor, upperMinor: record.expectedReward.upperMinor, basis: 'recorded',
    note: 'The estimate stored when the purchase was recorded.' };
}

// --- Expected versus credited, per card and period -------------------------------------------------------------------------
export type RewardStatus = 'expected' | 'credited' | 'short' | 'unknown';
export type PeriodCredit = {
  /** The amount compared: the larger of the two sources, so a shortfall is only reported when neither source covers the expectation. */
  totalMinor: number;
  /** Which source supplied `totalMinor` (the statement import when both are equal). */
  source: RewardCreditSource;
  importedMinor: number | null;
  enteredMinor: number | null;
};
export type PeriodRewardSummary = {
  cardId: string;
  /** `YYYY-MM`, or a statement's own dates when the statement gave a period. */
  period: string;
  status: RewardStatus;
  /** Sums over the period's purchases (refunded ones excluded). Null when any purchase has an unknown bound on that side. */
  expectedLowerMinor: number | null;
  expectedUpperMinor: number | null;
  /** The dollars known to be missing: at least this much was expected from posted purchases and was not credited. Only for `short`. */
  gapMinor: number | null;
  credited: PeriodCredit | null;
  purchases: number;
  unknownPurchases: number;
  unconfirmedPurchases: number;
  mismatchedPurchases: number;
  refundedPurchases: number;
  records: RecordExpectation[];
  /** Plain-language summary for the ledger. It states what was compared and never claims a reward was proven to arrive. */
  text: string;
};

export type SummarizeInput = {
  records: readonly LedgerRecord[];
  matches: readonly LedgerMatch[];
  wallet: WalletPricing;
  imported: readonly ImportedRewardCredit[];
  entered: readonly EnteredRewardTotal[];
  /** Periods that statements stated; anything else falls into its calendar month. */
  statementPeriods?: readonly StatementPeriod[];
  asOf: Date;
  utcOffsetMinutes?: number;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const range = (low: number | null, high: number | null) => low === null || high === null ? 'an unknown amount' : low === high ? formatUsd(low) : `${formatUsd(low)} to ${formatUsd(high)}`;

export function summarizeRewards(input: SummarizeInput): PeriodRewardSummary[] {
  const matchById = new Map(input.matches.map((m) => [m.recordId, m]));
  type Group = { cardId: string; period: string; records: RecordExpectation[]; imported: number | null; entered: number | null };
  const groups = new Map<string, Group>();
  const group = (cardId: string, period: string): Group => {
    const key = `${cardId}\u0000${period}`;
    let g = groups.get(key);
    if (!g) { g = { cardId, period, records: [], imported: null, entered: null }; groups.set(key, g); }
    return g;
  };
  for (const record of input.records) {
    const e = expectedRewardForRecord(record, matchById.get(record.id), input.wallet, input.asOf, input.utcOffsetMinutes ?? 0);
    group(e.cardId, periodKeyFor(e.cardId, e.date, input.statementPeriods)).records.push(e);
  }
  for (const c of input.imported) {
    const g = group(c.cardId, periodKeyFor(c.cardId, c.postedDate, input.statementPeriods));
    g.imported = (g.imported ?? 0) + c.amountMinor;
  }
  for (const t of input.entered) group(t.cardId, t.period).entered = t.amountMinor;

  const out: PeriodRewardSummary[] = [];
  for (const g of groups.values()) {
    const counted = g.records.filter((r) => r.standing !== 'refunded');
    const refunded = g.records.length - counted.length;
    if (counted.length === 0 && g.imported === null && g.entered === null) continue;
    const confirmed = counted.filter((r) => r.standing === 'confirmed');
    const unknown = counted.filter((r) => r.lowerMinor === null || r.upperMinor === null);
    const unconfirmed = counted.length - confirmed.length;
    const sum = (pick: (r: RecordExpectation) => number | null) => counted.some((r) => pick(r) === null) ? null : counted.reduce((n, r) => n + Math.max(0, pick(r)!), 0);
    const expectedLowerMinor = sum((r) => r.lowerMinor);
    const expectedUpperMinor = sum((r) => r.upperMinor);
    // What is certain to be owed: only posted purchases with a known lower bound, floored at zero (a credit cannot be negative).
    const floor = confirmed.reduce((n, r) => n + Math.max(0, r.lowerMinor ?? 0), 0);
    const credited: PeriodCredit | null = g.imported === null && g.entered === null ? null
      : (g.entered !== null && (g.imported === null || g.entered > g.imported))
        ? { totalMinor: g.entered, source: 'user-entered', importedMinor: g.imported, enteredMinor: g.entered }
        : { totalMinor: g.imported!, source: 'statement-import', importedMinor: g.imported, enteredMinor: g.entered };
    let status: RewardStatus; let gapMinor: number | null = null;
    if (credited === null) status = unknown.length > 0 ? 'unknown' : 'expected';
    else if (credited.totalMinor < floor) { status = 'short'; gapMinor = floor - credited.totalMinor; }
    else status = unknown.length > 0 || unconfirmed > 0 ? 'unknown' : 'credited';
    const summary: PeriodRewardSummary = { cardId: g.cardId, period: g.period, status, expectedLowerMinor, expectedUpperMinor, gapMinor, credited, purchases: counted.length,
      unknownPurchases: unknown.length, unconfirmedPurchases: unconfirmed, mismatchedPurchases: counted.filter((r) => r.mismatch).length, refundedPurchases: refunded,
      records: g.records, text: '' };
    summary.text = describePeriod(summary);
    out.push(summary);
  }
  return out.sort((a, b) => a.period.localeCompare(b.period) || a.cardId.localeCompare(b.cardId));
}

const creditSentence = (c: PeriodCredit): string => c.source === 'user-entered'
  ? `A credit total of ${formatUsd(c.totalMinor)} was entered by you`
  : `Statement lines that look like reward credits total ${formatUsd(c.totalMinor)} (read from their text, not confirmed by the bank)`;

/** The one place the wording lives, so every screen says the same thing and none of it claims a reward was proven to arrive. */
export function describePeriod(s: Omit<PeriodRewardSummary, 'text'>): string {
  const expected = range(s.expectedLowerMinor, s.expectedUpperMinor);
  const uncertain = [s.unknownPurchases > 0 ? `${plural(s.unknownPurchases, 'purchase')} with an unknown reward estimate` : '',
    s.unconfirmedPurchases > 0 ? `${plural(s.unconfirmedPurchases, 'purchase')} not yet on a posted statement` : ''].filter(Boolean).join(' and ');
  if (s.status === 'expected') return `Expected ${expected} for ${plural(s.purchases, 'recorded purchase')}. No reward credit has been imported or entered for this period.`;
  if (s.status === 'short') {
    // The gap is measured against posted purchases only; when others are unknown or not yet posted the text says so instead of quoting the full range.
    const complete = s.unknownPurchases === 0 && s.unconfirmedPurchases === 0;
    const exact = complete && s.expectedLowerMinor === s.expectedUpperMinor;
    const against = complete ? `the expected ${expected}` : `at least ${formatUsd(s.credited!.totalMinor + s.gapMinor!)} expected from posted purchases (${uncertain} not counted)`;
    return `${creditSentence(s.credited!)}, which is short by ${exact ? '' : 'at least '}${formatUsd(s.gapMinor!)} against ${against}. This compares totals only; it does not say which purchase is missing a reward.`;
  }
  if (s.status === 'credited') return `${creditSentence(s.credited!)}, against ${expected} expected. This compares totals only and is not proof that any reward was paid.`;
  return s.credited === null
    ? `Cannot compare yet: ${uncertain}. Nothing is counted as zero.`
    : `${creditSentence(s.credited)}, but it cannot be compared with the expectation yet: ${uncertain}. Nothing is counted as zero.`;
}
