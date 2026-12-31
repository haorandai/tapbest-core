import assert from 'node:assert/strict';
import test from 'node:test';
import { LEDGER_STATES, LEDGER_TRANSITIONS, isLedgerMatch, isPayPalDescriptor, lineDuplicateKey, matchStatements, mergeStatementLines, parseStatementCsv, parseStatementOfx,
  withinDays, type LedgerMatch, type LedgerRecord, type LedgerState, type MatchResult, type PayPalActivityRow, type StatementFile, type StatementLine, compareText } from '../src/index';
import { MERCHANTS, addDays, directDescriptor, genCsvStyle, genOfxStyle, genStatementLines, paypalDescriptor, statementToCsv, statementToOfx } from './property-statement-text';
import { SKIP, createRng, describeStats, forAll, runsFor, type Rng } from './property-testing';

// Seeded generated tests for matchStatements (docs/TESTING_PLAN.md, P0-5). A world is a handful of purchase records, statement lines on two
// cards (sometimes split over two files) and PayPal rows, drawn from three made-up merchants, a few amounts and a short run of days, so that
// ties, twins, contested lines and refunds are common rather than rare. The expected outcomes come from how the world is built, or from
// running the same world in another order; they are never recomputed with the matcher's own rules.

type World = {
  records: LedgerRecord[];
  files: StatementFile[];
  paypal: PayPalActivityRow[];
  /** Which merchant (an index into MERCHANTS) printed each statement line. This is the oracle for "a refund never follows another merchant's charge". */
  merchantOf: Record<string, number>;
  utcOffsetMinutes: number;
};
const CARDS = ['A', 'B'] as const;
const AMOUNTS = [1250, 2500, 2500, 4218, 9900];
/** More distinct amounts, so fewer purchases tie and fewer end in review: for properties that are only about worlds where something gets linked. */
const WIDE_AMOUNTS = [1250, 2500, 4218, 9900, 3333, 5150, 7425, 8800, 6060, 1999];
const BASE_DAY = '2026-10-05';
const card = (id: string) => ({ id, nickname: `Synthetic ${id}` });

const makeRecord = (rng: Rng, id: string, merchant: number, amountMinor: number, day: string, over: Partial<LedgerRecord> = {}): LedgerRecord => ({
  id, state: 'draft', recordedAt: `${day}T${String(rng.int(8, 20)).padStart(2, '0')}:00:00.000Z`, merchantHost: MERCHANTS[merchant].host, amountMinor,
  category: { name: 'Other', source: 'local-list', confirmed: true }, card: card(rng.pick(CARDS)), path: rng.pick(['direct', 'paypal'] as const), selection: 'recommended',
  expectedReward: { lowerMinor: null, upperMinor: null }, ...over });

/** Builds statement lines and PayPal rows one at a time, with ids that name nothing about the order they were made in beyond being unique. */
class Ledgerbook {
  readonly lines: Array<{ cardId: string; line: StatementLine }> = [];
  readonly paypal: PayPalActivityRow[] = [];
  readonly merchantOf: Record<string, number> = {};
  readonly rowOf = new Map<string, PayPalActivityRow>();
  private lineCount = 0; private rowCount = 0;
  /** When true, a PayPal row names the merchant the `PAYPAL *` line is for, or nothing; otherwise it may name another merchant (a decoy, to test ambiguity). */
  constructor(private readonly rng: Rng, private readonly honestRows = false) {}

  line(cardId: string, merchant: number, date: string, amountMinor: number, kind: StatementLine['kind'], form: 'direct' | 'paypal', over: Partial<StatementLine> = {}): StatementLine {
    const m = MERCHANTS[merchant];
    const line: StatementLine = { id: `${cardId.toLowerCase()}#L${String(++this.lineCount).padStart(3, '0')}`, postedDate: date, amountMinor, kind, pending: false,
      currency: this.rng.pick([null, 'USD', 'USD']), descriptor: form === 'paypal' ? paypalDescriptor(this.rng, m) : directDescriptor(this.rng, m), ...over };
    this.lines.push({ cardId, line });
    this.merchantOf[line.id] = merchant;
    return line;
  }
  /** PayPal payment rows behind a `PAYPAL *` line: none, one, or two; each names the real merchant, another one, or nothing. */
  rowsFor(line: StatementLine, merchant: number): void {
    const { rng } = this;
    for (let k = rng.pick([0, 1, 1, 1, 2]); k > 0; k--) {
      const name = rng.chance(0.7) ? MERCHANTS[merchant].name : !this.honestRows && rng.chance(0.6) ? MERCHANTS[rng.int(0, 3)].name : null;
      const row: PayPalActivityRow = { transactionId: `TXN-${String(++this.rowCount).padStart(3, '0')}`, referenceTxnId: null, date: addDays(line.postedDate, -rng.int(0, 7)), time: null,
        name, itemTitle: rng.chance(0.2) ? MERCHANTS[merchant].name : null, type: 'Website Payment', kind: 'payment', status: rng.chance(0.9) ? 'completed' : rng.pick(['pending', 'void'] as const),
        currency: rng.chance(0.95) ? 'USD' : 'EUR', grossMinor: -line.amountMinor, feeMinor: null, netMinor: null, paymentSource: null, cardType: null };
      this.paypal.push(row);
      if (!this.rowOf.has(line.id)) this.rowOf.set(line.id, row);
    }
  }
  refundRow(refund: StatementLine, original: PayPalActivityRow | undefined): void {
    const { rng } = this;
    this.paypal.push({ transactionId: `TXN-${String(++this.rowCount).padStart(3, '0')}`, referenceTxnId: original && rng.chance(0.75) ? original.transactionId : null, date: addDays(refund.postedDate, -rng.int(0, 3)),
      time: null, name: null, itemTitle: null, type: 'Payment Refund', kind: 'refund', status: 'completed', currency: 'USD', grossMinor: -refund.amountMinor, feeMinor: null, netMinor: null, paymentSource: null, cardType: null });
  }
  /** One file per card; sometimes a card's lines are split over two files, keeping every group of look-alike lines together (a split through such a group is the CSV-plus-OFX case, tested apart). */
  files(rng: Rng): StatementFile[] {
    const files: StatementFile[] = [];
    for (const cardId of CARDS) {
      const mine = this.lines.filter((l) => l.cardId === cardId).map((l) => l.line);
      if (mine.length === 0 && rng.chance(0.7)) continue;
      const groups = new Map<string, StatementLine[]>();
      for (const line of mine) groups.set(lineDuplicateKey(line), [...(groups.get(lineDuplicateKey(line)) ?? []), line]);
      const keys = [...groups.keys()];
      const label = `Card ${cardId}`;
      if (keys.length >= 2 && rng.chance(0.3)) {
        const cut = rng.int(1, keys.length - 1);
        files.push({ cardId, cardLabel: label, lines: keys.slice(0, cut).flatMap((k) => groups.get(k)!) }, { cardId, cardLabel: label, lines: keys.slice(cut).flatMap((k) => groups.get(k)!) });
      } else files.push({ cardId, cardLabel: label, lines: mine });
    }
    return files;
  }
}

/** `calm` worlds have mostly one fitting line per purchase and few look-alikes, so most purchases end linked rather than in review. */
function genWorld(rng: Rng, options: { pending?: number; honestRows?: boolean; calm?: boolean } = {}): World {
  const amounts = options.calm ? WIDE_AMOUNTS : AMOUNTS;
  const book = new Ledgerbook(rng, options.honestRows ?? false);
  const records: LedgerRecord[] = [];
  const pendingChance = options.pending ?? 0.15;
  const paypalAmounts = new Set<number>();
  const makeLine = (cardId: string, merchant: number, date: string, amount: number, wanted: 'direct' | 'paypal'): StatementLine => {
    // In a calm world no two PAYPAL * purchases share an amount, so a PayPal row can only ever stand behind its own line (rows are matched to lines by amount and date alone).
    const form = options.calm && wanted === 'paypal' && paypalAmounts.has(amount) ? 'direct' : wanted;
    if (options.calm && form === 'paypal') paypalAmounts.add(amount);
    const pending = rng.chance(pendingChance);
    const kind = options.calm ? 'purchase' : rng.pick(['purchase', 'purchase', 'purchase', 'purchase', 'purchase', 'purchase', 'purchase', 'purchase', 'purchase', 'payment', 'fee'] as const);
    const line = book.line(cardId, merchant, date, amount, kind, form, { pending, ...(rng.chance(0.04) ? { currency: 'EUR' } : {}) });
    if (form === 'paypal') book.rowsFor(line, merchant);
    if (kind === 'purchase' && !pending && rng.chance(0.3)) { // a refund of it, sometimes of another merchant, sometimes late
      const otherMerchant = rng.chance(0.75) ? merchant : rng.int(0, 3);
      const refundForm = form === 'paypal' && rng.chance(0.8) ? 'paypal' : form;
      const refund = book.line(rng.chance(0.85) ? cardId : rng.pick(CARDS), otherMerchant, addDays(date, rng.int(1, 100)), -amount, 'refund', refundForm);
      if (refundForm === 'paypal') book.refundRow(refund, otherMerchant === merchant ? book.rowOf.get(line.id) : undefined);
    }
    return line;
  };
  for (let i = rng.int(1, 6); i > 0; i--) {
    const merchant = rng.int(0, 2);
    const amount = rng.chance(0.85) ? rng.pick(amounts) : rng.int(500, 20_000);
    const day = addDays(BASE_DAY, rng.int(0, 12));
    const record = makeRecord(rng, `r${records.length + 1}`, merchant, amount, day);
    records.push(record);
    const fits = options.calm ? rng.pick([0, 1, 1, 1, 1, 1, 1, 2]) : rng.pick([0, 0, 1, 1, 1, 1, 2, 2, 3]);
    for (let k = 0; k < fits; k++) {
      const form = record.path === 'paypal' ? (rng.chance(0.6) ? 'paypal' : 'direct') : (rng.chance(0.8) ? 'direct' : 'paypal');
      makeLine(rng.chance(0.8) ? record.card.id : rng.pick(CARDS), rng.chance(0.88) ? merchant : rng.int(0, 3), addDays(day, rng.chance(0.9) ? rng.int(0, 7) : rng.pick([-1, 8])), amount, form);
    }
  }
  if (!options.calm && rng.chance(0.3)) { // the same purchase made again a week or two later: its refund, if any, could belong to either
    const again = rng.pick(records);
    const second = makeRecord(rng, `r${records.length + 1}`, MERCHANTS.findIndex((m) => m.host === again.merchantHost), again.amountMinor, addDays(again.recordedAt.slice(0, 10), rng.int(8, 14)), { card: again.card });
    records.push(second);
    makeLine(second.card.id, MERCHANTS.findIndex((m) => m.host === second.merchantHost), addDays(second.recordedAt.slice(0, 10), rng.int(0, 7)), second.amountMinor, 'direct');
  }
  for (let i = rng.int(0, options.calm ? 1 : 3); i > 0; i--) makeLine(rng.pick(CARDS), rng.int(0, 3), addDays(BASE_DAY, rng.int(0, 25)), rng.pick(amounts), rng.chance(0.3) ? 'paypal' : 'direct');
  if (rng.chance(0.3)) book.line(rng.pick(CARDS), 0, addDays(BASE_DAY, rng.int(0, 20)), -rng.pick(AMOUNTS), 'payment', 'direct', { descriptor: 'AUTOPAY PAYMENT' });
  return { records, files: book.files(rng), paypal: book.paypal, merchantOf: book.merchantOf, utcOffsetMinutes: rng.pick([0, 0, 0, -300, 330]) };
}

// --- Running a world and comparing outcomes ----------------------------------------------------------------------------------
const opts = (w: World) => ({ utcOffsetMinutes: w.utcOffsetMinutes });
const run = (w: World, prior?: { records: LedgerRecord[]; matches: LedgerMatch[] }): MatchResult =>
  matchStatements({ records: prior?.records ?? w.records, matches: prior?.matches ?? [], files: w.files, paypal: w.paypal }, opts(w));
const by = <T,>(key: (item: T) => string) => (a: T, b: T) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
/** Everything a result says, with the lists that have no meaningful order sorted, so two results can be compared whatever order the inputs came in. */
const canonical = (r: MatchResult) => ({
  records: [...r.records].sort(by((x) => x.id)),
  matches: [...r.matches].sort(by((x) => x.recordId)),
  changed: [...r.changed].sort(compareText),
  lineLinks: r.lineLinks.map((l) => ({ ...l, transactionIds: [...l.transactionIds].sort(compareText) })).sort(by((x) => x.lineId)),
  excluded: [...r.excluded].sort(by((x) => x.lineId)),
  unmatchedLines: [...r.unmatchedLines].sort(compareText), unmatchedRefunds: [...r.unmatchedRefunds].sort(compareText),
});
const sameOutcome = (expected: MatchResult, actual: MatchResult, what: string) => {
  const a = canonical(expected); const b = canonical(actual);
  for (const key of Object.keys(a) as Array<keyof typeof a>) assert.deepEqual(b[key], a[key], `${what}: ${key} differ`);
};
/**
 * The comparison for statement-then-PayPal against both together. Every purchase must end in the same state with the same link, refund and PayPal row. A purchase in review in
 * both must offer, in the staged run, only lines the other run offers too: the explanation may differ (a record whose only line also fits another purchase, and whose PayPal
 * row is also ambiguous, gets whichever reason the pass that sent it checks first), and a review made by judging a link again lists the line that was linked, not every other
 * line that would have fitted (a documented limit, pinned below). Lines in neither state, PayPal ties and exclusions must agree exactly.
 */
function sameStagedOutcome(together: MatchResult, staged: MatchResult): void {
  const a = canonical(together); const b = canonical(staged);
  assert.deepEqual(b.records, a.records, 'records');
  assert.deepEqual(b.matches.map((m) => m.recordId), a.matches.map((m) => m.recordId), 'the same purchases have a match');
  for (const [i, expected] of a.matches.entries()) {
    const actual = b.matches[i];
    if (a.records.find((r) => r.id === expected.recordId)!.state !== 'needs-review') { assert.deepEqual(actual, expected, `${expected.recordId}: match`); continue; }
    assert.ok(actual.candidates.length >= 1 && actual.candidates.every((id) => expected.candidates.includes(id)), `${expected.recordId}: the review offers ${actual.candidates} but importing both together offers ${expected.candidates}`);
    assert.deepEqual(actual.line, expected.line);
  }
  assert.deepEqual(b.lineLinks, a.lineLinks, 'lineLinks'); assert.deepEqual(b.excluded, a.excluded, 'excluded'); assert.deepEqual(b.unmatchedRefunds, a.unmatchedRefunds, 'unmatchedRefunds');
}
const reorder = (rng: Rng, w: World, what: { records?: boolean; lines?: boolean; files?: boolean; paypal?: boolean }): World => ({ ...w,
  records: what.records ? rng.shuffle(w.records) : w.records,
  files: (what.files ? rng.shuffle(w.files) : w.files).map((f) => what.lines ? { ...f, lines: rng.shuffle(f.lines) } : f),
  paypal: what.paypal ? rng.shuffle(w.paypal) : w.paypal });

// --- The checks that hold for every result -------------------------------------------------------------------------------------
const reachableFrom = (from: LedgerState): Set<LedgerState> => {
  const seen = new Set<LedgerState>([from]); const queue: LedgerState[] = [from];
  while (queue.length > 0) for (const next of LEDGER_TRANSITIONS[queue.shift()!]) if (!seen.has(next)) { seen.add(next); queue.push(next); }
  return seen;
};
const NO_LINE_REVIEWS = new Set(['multiple-candidates', 'merchant-mismatch', 'line-contested', 'paypal-row-ambiguous']);
const MISMATCH_REASONS = new Set(['card-differs', 'path-differs', 'card-and-path-differ']);

/** What must be true of any result: states allowed, matches valid and consistent with their record, no line linked twice or offered to a second record, every line in one place. */
function checkResult(input: { records: readonly LedgerRecord[]; matches: readonly LedgerMatch[]; files: readonly StatementFile[]; paypal: readonly PayPalActivityRow[] }, result: MatchResult, checkWindow: boolean, offset: number): void {
  assert.deepEqual(result.records.map((r) => r.id), input.records.map((r) => r.id), 'records come back in the order given');
  const before = new Map(input.records.map((r) => [r.id, r] as const));
  const priorMatch = new Map(input.matches.map((m) => [m.recordId, m] as const));
  const records = new Map(result.records.map((r) => [r.id, r] as const));
  const changed = new Set(result.changed);
  for (const record of result.records) {
    const old = before.get(record.id)!;
    assert.deepEqual({ ...record, state: old.state }, old, `${record.id}: only the state of a record can change`);
    assert.ok((LEDGER_STATES as readonly string[]).includes(record.state));
    assert.ok(reachableFrom(old.state).has(record.state), `${record.id}: ${old.state} to ${record.state} is allowed by the transition table`);
    if (!changed.has(record.id)) {
      assert.equal(record.state, old.state, `${record.id}: not reported as changed, so its state is the same`);
      assert.deepEqual(result.matches.find((m) => m.recordId === record.id), priorMatch.get(record.id), `${record.id}: not reported as changed, so its match is the same`);
    }
  }
  const seenMatch = new Set<string>();
  for (const m of result.matches) {
    assert.ok(isLedgerMatch(m), `${m.recordId}: the match passes the stored-data validator`);
    assert.ok(!seenMatch.has(m.recordId) && records.has(m.recordId), 'one match per record, and only for a record that exists');
    seenMatch.add(m.recordId);
    const record = records.get(m.recordId)!;
    if (m.line) {
      assert.equal(m.line.amountMinor, record.amountMinor, `${record.id}: a linked line has the record's amount`);
      assert.deepEqual(m.actual, { cardId: m.line.cardId, path: isPayPalDescriptor(m.line.descriptor) ? 'paypal' : 'direct' }, `${record.id}: the paying card and path come from the line`);
      if (checkWindow && record.state !== 'needs-review') assert.ok(withinDays(new Date(Date.parse(record.recordedAt) + offset * 60_000).toISOString().slice(0, 10), m.line.postedDate, 7), `${record.id}: the line posted 0 to 7 days after the purchase`);
    }
    switch (record.state) {
      case 'draft': assert.equal(m.line, null); assert.deepEqual(m.candidates, []); break;
      case 'needs-review':
        assert.ok(m.candidates.length >= 1, `${record.id}: a review lists at least one line`);
        assert.deepEqual(m.candidateLines?.map((l) => l.id), m.candidates, `${record.id}: the stored lines follow the candidate ids`);
        assert.ok(m.candidates.every((id) => !m.rejected.includes(id)) && new Set(m.candidates).size === m.candidates.length);
        if (NO_LINE_REVIEWS.has(m.reason)) assert.equal(m.line, null, `${record.id}: ${m.reason} links nothing`);
        else { assert.ok(m.reason === 'refund-ambiguous' || m.reason === 'successor-ambiguous', `${record.id}: review reason ${m.reason}`); assert.notEqual(m.line, null); }
        break;
      case 'matched': assert.ok(m.line?.pending, `${record.id}: matched means linked to a pending line`); assert.equal(m.reason, 'linked'); assert.equal(m.refund, null); break;
      case 'posted': assert.ok(m.line && !m.line.pending, `${record.id}: posted means linked to a posted line`); assert.equal(m.reason, 'linked'); assert.equal(m.refund, null); break;
      case 'mismatch': {
        assert.ok(m.line && MISMATCH_REASONS.has(m.reason) && m.actual, `${record.id}: mismatch has a line and a reason`);
        const card = m.actual!.cardId !== record.card.id; const path = m.actual!.path !== record.path;
        assert.equal(m.reason, card && path ? 'card-and-path-differ' : card ? 'card-differs' : 'path-differs', `${record.id}: the reason names what differs`);
        assert.equal(m.refund, null); break;
      }
      case 'refunded':
        assert.ok(m.line && m.refund && m.reason === 'refunded', `${record.id}: refunded means a purchase line and a refund line`);
        assert.equal(m.refund!.amountMinor, -record.amountMinor, `${record.id}: only a full refund is linked`); break;
      default: assert.fail(`unexpected state ${record.state}`);
    }
    if (record.state === 'posted' || record.state === 'matched') assert.equal(m.followedRecommendation, record.selection === 'recommended');
  }
  for (const record of result.records) if (record.state !== 'draft') assert.ok(seenMatch.has(record.id), `${record.id}: a record that left draft has a match`);

  // One line, one purchase: no line (or refund line) is held by two records, and a line held by one is never offered to another.
  const holder = new Map<string, string>();
  const hold = (lineId: string, recordId: string) => { assert.ok(!holder.has(lineId), `${lineId} is held by both ${holder.get(lineId)} and ${recordId}`); holder.set(lineId, recordId); };
  for (const m of result.matches) { if (m.line) hold(m.line.id, m.recordId); if (m.refund) hold(m.refund.lineId, m.recordId); }
  for (const m of result.matches) for (const id of m.candidates) assert.ok(!holder.has(id) || holder.get(id) === m.recordId, `${id} is held by ${holder.get(id)} and also offered to ${m.recordId}`);

  // Every line of the files is in exactly one place: excluded, linked, waiting in a review, or listed as unmatched.
  const excluded = new Set(result.excluded.map((e) => e.lineId));
  const offered = new Set(result.matches.flatMap((m) => m.candidates));
  for (const { line } of mergeStatementLines(input.files)) {
    const places = [excluded.has(line.id), holder.has(line.id), offered.has(line.id) && !holder.has(line.id), result.unmatchedLines.includes(line.id), result.unmatchedRefunds.includes(line.id)].filter(Boolean).length;
    assert.equal(places, 1, `${line.id} (${line.kind}) must be in exactly one place`);
  }
}

const inputOf = (w: World) => ({ records: w.records, matches: [] as LedgerMatch[], files: w.files, paypal: w.paypal });
const clone = <T,>(value: T): T => structuredClone(value);
/** The properties over whole random worlds run twice the minimum number of cases: a world has many ways to be unusual, and a case costs well under a millisecond. */
const forAllWorlds = <T,>(name: string, generate: (rng: Rng) => T, check: (value: T, rng: Rng) => void | typeof SKIP) => forAll(name, generate, check, { runs: runsFor(600) });

test('order invariance: the same records, lines and PayPal rows in any order, and the files in any order, give the same states, links, candidates and reasons (the matcher never takes the first of several)', (t) => {
  t.diagnostic(describeStats(forAllWorlds('matcher order invariance', (rng) => ({ world: genWorld(rng), seed: rng.int(0, 2 ** 31) }), ({ world, seed }) => {
    const rng = createRng(seed);
    const base = run(world);
    const variants: Array<[string, World]> = [
      ['records shuffled', reorder(rng, world, { records: true })], ['lines within each file shuffled', reorder(rng, world, { lines: true })],
      ['files in another order', reorder(rng, world, { files: true })], ['PayPal rows shuffled', reorder(rng, world, { paypal: true })],
      ['everything shuffled', reorder(rng, world, { records: true, lines: true, files: true, paypal: true })],
      ['everything shuffled again', reorder(rng, world, { records: true, lines: true, files: true, paypal: true })],
    ];
    for (const [what, other] of variants) sameOutcome(base, run(other), what);
  })));
});

test('validity: every state allowed, every match valid and consistent with its record, no line linked twice or offered to a second record, every line in exactly one place, inputs untouched', (t) => {
  t.diagnostic(describeStats(forAllWorlds('matcher results are valid', (rng) => genWorld(rng), (world) => {
    const before = clone(world);
    const result = run(world);
    assert.deepEqual(world, before, 'matchStatements does not modify what it is given');
    checkResult(inputOf(world), result, true, world.utcOffsetMinutes);
  })));
});

test('idempotence: running again on its own output changes nothing and reports nothing changed', (t) => {
  t.diagnostic(describeStats(forAllWorlds('matcher is idempotent', (rng) => genWorld(rng), (world) => {
    const first = run(world);
    const again = run(world, { records: first.records, matches: first.matches });
    assert.deepEqual(again.changed, [], 'a second run reports no change');
    sameOutcome({ ...first, changed: [] }, again, 'second run');
    checkResult({ records: first.records, matches: first.matches, files: world.files, paypal: world.paypal }, again, true, world.utcOffsetMinutes);
  })));
});

// --- Never first-wins: built-in expectations -----------------------------------------------------------------------------------
type Fit = { world: World; record: LedgerRecord; line: StatementLine; lineCard: string };
/** One purchase, one line that fits it, and noise that cannot fit: other amounts and days, a payment, a euro charge, another merchant's charge, unrelated records. */
function genUniqueFit(rng: Rng): Fit {
  const book = new Ledgerbook(rng);
  const merchant = rng.int(0, 2);
  const amount = rng.pick(AMOUNTS);
  const day = addDays(BASE_DAY, rng.int(0, 12));
  const record = makeRecord(rng, 'target', merchant, amount, day);
  const lineCard = rng.pick(CARDS);
  const line = book.line(lineCard, merchant, addDays(day, rng.int(0, 7)), amount, 'purchase', rng.pick(['direct', 'paypal'] as const), { currency: rng.pick([null, 'USD']), pending: rng.chance(0.2) });
  const noise: Array<() => void> = [
    () => book.line(rng.pick(CARDS), merchant, addDays(day, rng.int(0, 7)), amount + rng.pick([-1, 1]), 'purchase', 'direct'),
    () => book.line(rng.pick(CARDS), merchant, addDays(day, 8 + rng.int(0, 5)), amount, 'purchase', 'direct'),
    () => book.line(rng.pick(CARDS), merchant, addDays(day, -rng.int(1, 4)), amount, 'purchase', 'direct'),
    () => book.line(rng.pick(CARDS), merchant, addDays(day, rng.int(0, 7)), amount, 'payment', 'direct', { descriptor: 'AUTOPAY PAYMENT' }),
    () => book.line(rng.pick(CARDS), merchant, addDays(day, rng.int(0, 7)), amount, 'purchase', 'direct', { currency: 'EUR' }),
    () => book.line(rng.pick(CARDS), (merchant + 1) % 3, addDays(day, rng.int(0, 7)), amount, 'purchase', 'direct'), // another merchant, same amount and days: fits only weakly
  ];
  for (const add of rng.subset(noise, 0.5)) add();
  const records = [record];
  for (let i = rng.int(0, 2); i > 0; i--) records.push(makeRecord(rng, `other${i}`, rng.int(0, 2), 31_000 + i * 101, addDays(BASE_DAY, rng.int(0, 12))));
  return { world: { records, files: book.files(rng), paypal: [], merchantOf: book.merchantOf, utcOffsetMinutes: 0 }, record, line, lineCard };
}
const stateAndMatch = (result: MatchResult, id: string) => ({ record: result.records.find((r) => r.id === id)!, match: result.matches.find((m) => m.recordId === id) });
/** Adds lines to a card's statement, into the file that already holds look-alike lines when there is one (look-alikes split over two files are read as one export twice, by design). */
const addToFile = (w: World, cardId: string, ...lines: StatementLine[]): World => {
  const files = w.files.map((f) => ({ ...f, lines: [...f.lines] }));
  for (const line of lines) {
    const mine = files.filter((f) => f.cardId === cardId);
    const target = mine.find((f) => f.lines.some((l) => lineDuplicateKey(l) === lineDuplicateKey(line))) ?? mine[0];
    if (target) target.lines.push(line); else files.push({ cardId, cardLabel: `Card ${cardId}`, lines: [line] });
  }
  return { ...w, files };
};
const byDateThenId = (a: StatementLine, b: StatementLine) => a.postedDate.localeCompare(b.postedDate) || a.id.localeCompare(b.id);

test('never first-wins (a line): one purchase and the one line that fits it are linked; add a second line that fits equally and the purchase goes to review with both listed and no link', (t) => {
  t.diagnostic(describeStats(forAll('a second fitting line sends the purchase to review', genUniqueFit, ({ world, record, line }, rng) => {
    const base = stateAndMatch(run(world), record.id);
    assert.ok(base.match?.line?.id === line.id && ['matched', 'posted', 'mismatch'].includes(base.record.state), 'precondition: the only fitting line is linked');
    const merchant = MERCHANTS.find((m) => m.host === record.merchantHost)!;
    const extras: Array<{ cardId: string; line: StatementLine }> = Array.from({ length: rng.int(1, 3) }, (_, i) => ({ cardId: rng.pick(CARDS), line: {
      id: `twin-${i}`, postedDate: addDays(record.recordedAt.slice(0, 10), rng.int(0, 7)), amountMinor: record.amountMinor, kind: 'purchase', pending: rng.chance(0.2),
      currency: rng.pick([null, 'USD']), descriptor: rng.chance(0.5) ? directDescriptor(rng, merchant) : paypalDescriptor(rng, merchant) } }));
    let more = world;
    for (const twin of extras) more = addToFile(more, twin.cardId, twin.line);
    const result = run(more);
    const { record: after, match } = stateAndMatch(result, record.id);
    assert.equal(after.state, 'needs-review');
    assert.equal(match?.reason, 'multiple-candidates');
    assert.equal(match?.line, null, 'nothing is linked');
    const expected = [line, ...extras.map((e) => e.line)].sort(byDateThenId).map((l) => l.id);
    assert.deepEqual(match?.candidates, expected, 'every fitting line is listed, earliest first');
    assert.deepEqual(result.matches.filter((m) => m.line?.id !== undefined && expected.includes(m.line.id)), [], 'none of them is linked to anyone');
    checkResult(inputOf(more), result, true, 0);
  })));
});

test('never first-wins (a purchase): add a second purchase that fits the same line equally and both go to review as contested, with the line offered to both and linked to neither', (t) => {
  t.diagnostic(describeStats(forAll('a second fitting purchase sends both to review', genUniqueFit, ({ world, record, line }, rng) => {
    // The twin is the same purchase made again: same merchant, amount and day. The card and way of paying may differ, as they do not take part in fitting.
    const twin: LedgerRecord = { ...record, id: 'twin', recordedAt: `${record.recordedAt.slice(0, 10)}T${String(rng.int(8, 20)).padStart(2, '0')}:00:00.000Z`,
      ...(rng.chance(0.5) ? { card: card(rng.pick(CARDS)), path: rng.pick(['direct', 'paypal'] as const) } : {}) };
    const withTwin = { ...world, records: rng.shuffle([...world.records, twin]) };
    const result = run(withTwin);
    for (const id of ['target', 'twin']) {
      const { record: after, match } = stateAndMatch(result, id);
      assert.equal(after.state, 'needs-review', `${id} is in review`);
      assert.equal(match?.reason, 'line-contested');
      assert.deepEqual(match?.candidates, [line.id]);
      assert.equal(match?.line, null);
    }
    assert.deepEqual(result.matches.filter((m) => m.line !== null), [], 'the contested line is linked to nobody');
    checkResult(inputOf(withTwin), result, true, 0);
  })));
});

test('never first-wins (many lines): every line that fits a purchase is listed, none that does not fit is, and nothing is linked, whatever the order', (t) => {
  t.diagnostic(describeStats(forAll('all fitting lines are listed', (rng) => {
    const book = new Ledgerbook(rng);
    const merchant = rng.int(0, 2); const amount = rng.pick(AMOUNTS); const day = addDays(BASE_DAY, rng.int(0, 12));
    const record = makeRecord(rng, 'only', merchant, amount, day);
    const fitting: StatementLine[] = [];
    for (let i = rng.int(2, 5); i > 0; i--) {
      fitting.push(book.line(rng.pick(CARDS), merchant, addDays(day, rng.int(0, 7)), amount, 'purchase', rng.pick(['direct', 'paypal'] as const), { pending: rng.chance(0.3), currency: rng.pick([null, 'USD']) }));
    }
    const notFitting = [book.line('A', merchant, addDays(day, 8), amount, 'purchase', 'direct'), book.line('B', merchant, addDays(day, -1), amount, 'purchase', 'direct'),
      book.line('A', merchant, addDays(day, 3), amount + 1, 'purchase', 'direct'), book.line('B', merchant, addDays(day, 3), amount, 'fee', 'direct'), book.line('A', merchant, addDays(day, 3), amount, 'purchase', 'direct', { currency: 'EUR' })];
    return { world: { records: [record], files: book.files(rng), paypal: [], merchantOf: book.merchantOf, utcOffsetMinutes: 0 } as World, fitting, notFitting, seed: rng.int(0, 2 ** 31) };
  }, ({ world, fitting, notFitting, seed }) => {
    const rng = createRng(seed);
    for (const w of [world, reorder(rng, world, { lines: true, files: true })]) {
      const result = run(w);
      const { record, match } = stateAndMatch(result, 'only');
      assert.equal(record.state, 'needs-review');
      assert.equal(match?.reason, 'multiple-candidates');
      assert.equal(match?.line, null);
      assert.deepEqual(match?.candidates, [...fitting].sort(byDateThenId).map((l) => l.id));
      assert.deepEqual(match?.candidates.filter((id) => notFitting.some((l) => l.id === id)), []);
      checkResult(inputOf(w), result, true, 0);
    }
  })));
});

// --- Import order and incremental runs ------------------------------------------------------------------------------------------
/**
 * What a statement-first import cannot undo when the PayPal rows arrive later (the documented corners, each pinned by a named test below):
 * a record already in review is not judged again, whatever the new rows say, and a purchase already refunded can neither be sent back to
 * review nor be given its PayPal row. Everything else (a link made on the descriptor alone, a draft, a pending line) is judged again.
 */
const notJudgedAgain = (r: MatchResult): boolean => r.records.some((x) => x.state === 'needs-review')
  || r.matches.some((m) => r.records.find((x) => x.id === m.recordId)?.state === 'refunded' && m.basis === 'amount-date-paypal-descriptor' && m.paypal === null);
// The rows in these worlds are honest (a row names the merchant its PAYPAL * line is for, or nothing) and no two PAYPAL * purchases share an amount: otherwise a row
// can stand behind a second line too and give an already linked purchase a second fitting line. A link, once made, is kept (the shopper may have seen it), so that
// case is not one this property claims.
test('import order: the statement first and the PayPal file after gives the same result as both together (except two documented corners: a record already in review, and a purchase already refunded)', (t) => {
  t.diagnostic(describeStats(forAll('statement first, then PayPal', (rng) => genWorld(rng, { pending: 0, honestRows: true, calm: true }), (world) => {
    const together = run(world);
    const statementOnly = matchStatements({ records: world.records, matches: [], files: world.files, paypal: [] }, opts(world));
    if (notJudgedAgain(statementOnly)) return SKIP;
    const staged = run(world, { records: statementOnly.records, matches: statementOnly.matches });
    sameStagedOutcome(together, staged);
    checkResult({ records: statementOnly.records, matches: statementOnly.matches, files: world.files, paypal: world.paypal }, staged, true, world.utcOffsetMinutes);
    // PayPal file first changes nothing for a purchase that has no statement line yet: the statement then arrives alone with the rows.
    const paypalOnly = matchStatements({ records: world.records, matches: [], files: [], paypal: world.paypal }, opts(world));
    assert.deepEqual(paypalOnly.records, world.records); assert.deepEqual(paypalOnly.matches, []);
    sameOutcome({ ...together, changed: [] }, { ...run(world, { records: paypalOnly.records, matches: paypalOnly.matches }), changed: [] }, 'PayPal file first');
    return undefined;
  }, { runs: runsFor(300), maxSkipRatio: 1.5 })));
});

/** Statements as exported before and after a charge posts: pending lines come back later under a new id, or the same id, or not at all. */
function postedLater(rng: Rng, w: World): World {
  const files = w.files.map((f) => ({ ...f, lines: f.lines.flatMap((line): StatementLine[] => {
    if (!line.pending) return [line];
    switch (rng.pick(['new-id', 'new-id', 'same-id', 'gone', 'still-pending'] as const)) {
      case 'new-id': return [{ ...line, id: `${line.id}-posted`, pending: false, postedDate: addDays(line.postedDate, rng.int(0, 3)) }];
      case 'same-id': return [{ ...line, pending: false }];
      case 'still-pending': return [line];
      default: return [];
    }
  }) }));
  // One file per card: look-alike lines split over two files are read as one export twice (by design), which would make the file order matter.
  const merged = CARDS.flatMap((cardId) => { const lines = files.filter((f) => f.cardId === cardId).flatMap((f) => f.lines); return lines.length ? [{ cardId, cardLabel: `Card ${cardId}`, lines }] : []; });
  return { ...w, files: merged };
}
/**
 * Two purchases at one merchant for one amount, a week or so apart, each seen first as a pending line and later as a posted line under a new id,
 * with the days chosen so that the second purchase's posted line is also a possible posting of the first purchase's pending charge.
 */
function genPendingPairs(rng: Rng): { world: World; later: World } {
  const merchant = rng.int(0, 2); const amount = rng.pick(AMOUNTS); const card_ = rng.pick(CARDS);
  const day = rng.int(0, 4); const gap = rng.int(8, 11);
  const descriptor = directDescriptor(rng, MERCHANTS[merchant]);
  const records = [makeRecord(rng, 'first', merchant, amount, addDays(BASE_DAY, day), { card: card(card_), path: 'direct' }), makeRecord(rng, 'second', merchant, amount, addDays(BASE_DAY, day + gap), { card: card(card_), path: 'direct' })];
  const pendingDates = [addDays(BASE_DAY, day + rng.int(4, 7)), addDays(BASE_DAY, day + gap + rng.int(0, 2))];
  const line = (id: string, date: string, pending: boolean): StatementLine => ({ id, postedDate: date, amountMinor: amount, descriptor, kind: 'purchase', pending, currency: 'USD' });
  const world: World = { records, files: [{ cardId: card_, cardLabel: `Card ${card_}`, lines: pendingDates.map((d, i) => line(`pending-${i}`, d, true)) }], paypal: [], merchantOf: {}, utcOffsetMinutes: 0 };
  const posted = pendingDates.map((d, i) => line(`posted-${i}`, addDays(d, rng.int(0, 4)), false));
  if (rng.chance(0.3)) posted.push(line('posted-extra', addDays(pendingDates[1], rng.int(0, 7)), false));
  return { world, later: { ...world, files: [{ cardId: card_, cardLabel: `Card ${card_}`, lines: posted }] } };
}

/**
 * A purchase linked to a pending line, and a second purchase of the same thing a little later that is already in review over two posted lines, one of which
 * is also a possible posting of the pending charge. The pending line is gone from the second statement.
 */
function genPendingBesideReview(rng: Rng): { world: World; later: World } {
  const merchant = rng.int(0, 2); const amount = rng.pick(AMOUNTS); const cardId = rng.pick(CARDS);
  const day = rng.int(0, 4); const pendingOn = day + rng.int(6, 7); const second = day + rng.int(8, 10);
  const descriptor = directDescriptor(rng, MERCHANTS[merchant]);
  const line = (id: string, date: string, pending: boolean): StatementLine => ({ id, postedDate: date, amountMinor: amount, descriptor, kind: 'purchase', pending, currency: 'USD' });
  const posted = [line('posted-q', addDays(BASE_DAY, second + rng.int(0, pendingOn + 7 - second)), false), line('posted-x', addDays(BASE_DAY, second + rng.int(0, 7)), false)];
  const records = [makeRecord(rng, 'first', merchant, amount, addDays(BASE_DAY, day), { card: card(cardId), path: 'direct' }), makeRecord(rng, 'again', merchant, amount, addDays(BASE_DAY, second), { card: card(cardId), path: 'direct' })];
  const world: World = { records, files: [{ cardId, cardLabel: `Card ${cardId}`, lines: [line('pending', addDays(BASE_DAY, pendingOn), true), ...posted] }], paypal: [], merchantOf: {}, utcOffsetMinutes: 0 };
  return { world, later: { ...world, files: [{ cardId, cardLabel: `Card ${cardId}`, lines: posted }] } };
}

test('pending to posted, and purchases recorded since: the second statement, in any order of records, matches, lines, files and PayPal rows, gives one outcome, and it is valid and idempotent', (t) => {
  t.diagnostic(describeStats(forAllWorlds('posted statement after a pending one', (rng) => {
    if (rng.chance(0.25)) return { ...genPendingBesideReview(rng), seed: rng.int(0, 2 ** 31) };
    if (rng.chance(0.4)) return { ...genPendingPairs(rng), seed: rng.int(0, 2 ** 31) };
    const world = genWorld(rng, { pending: 0.5 });
    return { world, later: postedLater(rng, world), seed: rng.int(0, 2 ** 31) };
  }, ({ world, later, seed }) => {
    const rng = createRng(seed);
    const first = run(world);
    // Purchases recorded after the first import: some are the same purchase again, which must not take a line another purchase already holds.
    const late: LedgerRecord[] = rng.chance(0.5) ? Array.from({ length: rng.int(1, 2) }, (_, i) => ({ ...rng.pick(first.records), id: `late${i}`, state: 'draft' as const,
      ...(rng.chance(0.5) ? { recordedAt: addDays(rng.pick(first.records).recordedAt.slice(0, 10), rng.int(0, 6)) + 'T12:00:00.000Z' } : {}) })) : [];
    const prior = { records: [...first.records, ...late], matches: first.matches };
    const base = run(later, prior);
    checkResult({ ...prior, files: later.files, paypal: later.paypal }, base, false, later.utcOffsetMinutes);
    for (let i = 0; i < 4; i++) {
      const other = reorder(rng, later, { records: false, lines: true, files: true, paypal: true });
      const shuffledPrior = { records: rng.shuffle(prior.records), matches: rng.shuffle(first.matches) };
      sameOutcome(base, run(other, shuffledPrior), 'second statement in another order');
    }
    const again = run(later, { records: base.records, matches: base.matches });
    assert.deepEqual(again.changed, [], 'running the second statement again changes nothing');
  })));
});

// --- Refunds and the two statement formats -----------------------------------------------------------------------------------------
test('refunds: a refund is only ever linked to a charge of the same merchant, on the same card, for the full amount, within 90 days; another merchant\'s charge of the same amount is never taken', (t) => {
  t.diagnostic(describeStats(forAllWorlds('a refund never follows another merchant\'s charge', (rng) => genWorld(rng, { pending: 0 }), (world) => {
    const cardOf = new Map(world.files.flatMap((f) => f.lines.map((l) => [l.id, f.cardId] as const)));
    const lineOf = new Map(world.files.flatMap((f) => f.lines.map((l) => [l.id, l] as const)));
    const result = run(world);
    for (const m of result.matches) {
      if (!m.refund) continue;
      const refund = lineOf.get(m.refund.lineId)!; const charge = lineOf.get(m.line!.id)!;
      assert.equal(world.merchantOf[refund.id], world.merchantOf[charge.id], `${m.recordId}: the refund ${refund.descriptor} follows a charge of ${charge.descriptor}`);
      assert.equal(cardOf.get(refund.id), cardOf.get(charge.id), `${m.recordId}: the refund is on the card that paid`);
      assert.equal(refund.amountMinor, -charge.amountMinor);
      assert.ok(withinDays(charge.postedDate, refund.postedDate, 90), `${m.recordId}: the refund is within 90 days`);
    }
    // Refund lines that fit two charges equally are offered to both, not given to one.
    for (const m of result.matches) if (m.reason === 'refund-ambiguous') {
      assert.ok(m.candidates.length >= 1 && m.candidates.every((id) => lineOf.get(id)!.amountMinor < 0));
    }
  })));
});

test('refunds: a PayPal refund row that points at one merchant\'s payment never carries a refund line onto another merchant\'s charge, even when the payment row also fits that charge by amount and date', (t) => {
  t.diagnostic(describeStats(forAll('a refund reference never crosses merchants', (rng) => {
    const book = new Ledgerbook(rng, true);
    const [x, y] = rng.shuffle([0, 1, 2]); const amount = rng.pick(AMOUNTS); const day = addDays(BASE_DAY, rng.int(0, 5));
    // Merchant X's charge is on card A. Merchant Y's charge is on card B, and X's payment row (named X) falls inside Y's PayPal window too, so by amount and date it could stand behind Y's line.
    const chargeX = book.line('A', x, addDays(day, rng.int(1, 3)), amount, 'purchase', 'paypal');
    const rowX: PayPalActivityRow = { transactionId: 'PAY-X', referenceTxnId: null, date: day, time: null, name: MERCHANTS[x].name, itemTitle: null, type: 'Website Payment', kind: 'payment', status: 'completed', currency: 'USD', grossMinor: -amount, feeMinor: null, netMinor: null, paymentSource: null, cardType: null };
    const chargeY = book.line('B', y, addDays(day, rng.int(1, 3)), amount, 'purchase', 'paypal');
    const refundLine = book.line('B', x, addDays(day, rng.int(10, 60)), -amount, 'refund', 'paypal');
    const refundRow: PayPalActivityRow = { ...rowX, transactionId: 'REF-X', referenceTxnId: 'PAY-X', kind: 'refund', type: 'Payment Refund', date: addDays(refundLine.postedDate, -1), grossMinor: amount };
    const records = [makeRecord(rng, 'buy-y', y, amount, day, { card: card('B'), path: 'paypal' })];
    return { world: { records, files: book.files(rng), paypal: rng.shuffle([rowX, refundRow]), merchantOf: book.merchantOf, utcOffsetMinutes: 0 } as World, chargeX, chargeY, refundLine };
  }, ({ world, chargeY, refundLine }) => {
    const result = run(world);
    const { record, match } = stateAndMatch(result, 'buy-y');
    assert.ok(record.state !== 'refunded' && match?.refund == null, 'merchant Y\'s purchase is not refunded by merchant X\'s refund');
    assert.ok(!result.matches.some((m) => m.recordId === 'buy-y' && m.candidates.includes(refundLine.id)), 'and it is not even offered that refund');
    assert.equal(world.merchantOf[refundLine.id] === world.merchantOf[chargeY.id], false);
    checkResult(inputOf(world), result, true, 0);
  })));
});
test('refunds of look-alike merchants stay apart: the same amount refunded by merchant B is never attached to merchant A\'s purchase', (t) => {
  t.diagnostic(describeStats(forAll('look-alike refund', (rng) => {
    const book = new Ledgerbook(rng);
    const [a, b] = rng.shuffle([0, 1, 2]); const amount = rng.pick(AMOUNTS); const day = addDays(BASE_DAY, rng.int(0, 5));
    const record = makeRecord(rng, 'buy-a', a, amount, day, { card: card('A'), path: 'direct' });
    const form = rng.pick(['direct', 'paypal'] as const);
    book.line('A', a, addDays(day, rng.int(0, 7)), amount, 'purchase', form);
    book.line('A', b, addDays(day, rng.int(0, 7)), amount, 'purchase', form); // merchant B's charge of the same amount
    const refundB = book.line('A', b, addDays(day, rng.int(10, 40)), -amount, 'refund', form);
    return { world: { records: [record], files: book.files(rng), paypal: [], merchantOf: book.merchantOf, utcOffsetMinutes: 0 } as World, refundB };
  }, ({ world, refundB }) => {
    const result = run(world);
    const { record, match } = stateAndMatch(result, 'buy-a');
    assert.notEqual(match?.refund?.lineId, refundB.id, 'the other merchant\'s refund is not attached');
    assert.ok(record.state !== 'refunded', 'the purchase is not marked refunded');
    assert.ok(result.unmatchedRefunds.includes(refundB.id), 'the refund is listed as one nothing was found for');
  })));
});

type StatementCase = { lines: ReturnType<typeof genStatementLines>; records: LedgerRecord[]; csv: ReturnType<typeof genCsvStyle>; ofx: ReturnType<typeof genOfxStyle>; seed: number };
function genStatementCase(rng: Rng): StatementCase {
  const lines = genStatementLines(rng, { count: rng.int(2, 14), days: 20, amounts: [1250, 2500, 4218] });
  const records: LedgerRecord[] = [];
  for (const l of lines) if (l.amountMinor > 0 && rng.chance(0.55)) records.push(makeRecord(rng, `r${records.length + 1}`, l.merchant, l.amountMinor, addDays(l.date, -rng.int(0, 6)), { card: card('A') }));
  return { lines, records, csv: genCsvStyle(rng, { reference: rng.chance(0.2), bom: false }), ofx: genOfxStyle(rng, { currency: 'USD' }), seed: rng.int(0, 2 ** 31) };
}
/** A result with line ids replaced by what the line is (date, amount, descriptor head), so the same statement read from CSV and from OFX can be compared. */
function byLineContent(result: MatchResult, files: readonly StatementFile[]) {
  const key = new Map(files.flatMap((f) => f.lines.map((l) => [l.id, `${f.cardId}|${lineDuplicateKey(l)}`] as const)));
  const keys = (ids: readonly string[]) => ids.map((id) => key.get(id) ?? `unknown:${id}`).sort(compareText);
  return {
    records: [...result.records].sort(by((r) => r.id)),
    matches: [...result.matches].sort(by((m) => m.recordId)).map((m) => ({ ...m, line: m.line && { ...m.line, id: key.get(m.line.id) }, candidates: keys(m.candidates), candidateLines: undefined, rejected: keys(m.rejected),
      refund: m.refund && { ...m.refund, lineId: key.get(m.refund.lineId) } })),
    unmatchedLines: keys(result.unmatchedLines), unmatchedRefunds: keys(result.unmatchedRefunds), excluded: result.excluded.map((e) => `${key.get(e.lineId)}:${e.reason}`).sort(compareText),
  };
}
test('the CSV and the OFX export of one statement loaded together give the outcome of one file alone, in either order, and the two exports alone agree on states, reasons and which lines', (t) => {
  t.diagnostic(describeStats(forAll('CSV plus OFX equals one file', genStatementCase, ({ lines, records, csv, ofx, seed }) => {
    const fromCsv = parseStatementCsv(statementToCsv(lines, csv, createRng(seed)).text, { idPrefix: 'acct', ...(csv.convention === 'split' ? {} : { amountConvention: csv.convention }) });
    const fromOfx = parseStatementOfx(statementToOfx(lines, ofx), { idPrefix: 'acct' });
    assert.ok(fromCsv.ok && fromOfx.ok);
    if (!fromCsv.ok || !fromOfx.ok) return;
    const csvFile: StatementFile = { cardId: 'A', cardLabel: 'Card A', lines: fromCsv.rows };
    const ofxFile: StatementFile = { cardId: 'A', cardLabel: 'Card A', lines: fromOfx.rows };
    const matchFiles = (files: StatementFile[]) => matchStatements({ records, matches: [], files, paypal: [] });
    sameOutcome(matchFiles([csvFile]), matchFiles([csvFile, ofxFile]), 'CSV then OFX equals the CSV alone');
    sameOutcome(matchFiles([ofxFile]), matchFiles([ofxFile, csvFile]), 'OFX then CSV equals the OFX alone');
    assert.deepEqual(byLineContent(matchFiles([csvFile]), [csvFile]), byLineContent(matchFiles([ofxFile]), [ofxFile]), 'the two exports tell the same story about every purchase');
    const both = matchFiles([csvFile, ofxFile]);
    checkResult({ records, matches: [], files: [csvFile, ofxFile], paypal: [] }, both, true, 0);
  })));
});

// --- Known limits, pinned ---------------------------------------------------------------------------------------------------------
// A statement imported first and the PayPal file imported later are judged again only for purchases that were linked on a `PAYPAL *` line (the #14 review
// fix). A purchase already waiting in review is a decision for the shopper and is not revisited when new rows arrive; a purchase already refunded cannot be
// sent back to review at all. Each test states today's outcome for statement-then-PayPal and, beside it, the outcome of importing both together, which is what a fix would
// make the first equal. When someone changes that, the staged assertions below are the ones to flip.
const plain = (id: string, host: string, amountMinor: number, recordedAt: string, over: Partial<LedgerRecord> = {}): LedgerRecord => ({ id, state: 'draft', recordedAt, merchantHost: host, amountMinor,
  category: { name: 'Other', source: 'local-list', confirmed: true }, card: card('A'), path: 'paypal', selection: 'recommended', expectedReward: { lowerMinor: null, upperMinor: null }, ...over });
const statementLine = (id: string, postedDate: string, amountMinor: number, descriptor: string, kind: StatementLine['kind'] = 'purchase'): StatementLine => ({ id, postedDate, amountMinor, descriptor, kind, pending: false, currency: 'USD' });
const payment = (transactionId: string, date: string, name: string, grossMinor: number): PayPalActivityRow => ({ transactionId, referenceTxnId: null, date, time: null, name, itemTitle: null,
  type: 'Website Payment', kind: 'payment', status: 'completed', currency: 'USD', grossMinor, feeMinor: null, netMinor: null, paymentSource: null, cardType: null });
const cardA = (...lines: StatementLine[]): StatementFile[] => [{ cardId: 'A', cardLabel: 'Synthetic A', lines }];
const statementThenPayPal = (records: LedgerRecord[], files: StatementFile[], paypal: PayPalActivityRow[]) => {
  const first = matchStatements({ records, matches: [], files, paypal: [] });
  return { first, staged: matchStatements({ records: first.records, matches: first.matches, files, paypal }), together: matchStatements({ records, matches: [], files, paypal }) };
};
const outcome = (r: MatchResult, id: string) => ({ state: r.records.find((x) => x.id === id)!.state, reason: r.matches.find((m) => m.recordId === id)?.reason, line: r.matches.find((m) => m.recordId === id)?.line?.id ?? null });

test('known limit (#14 review): two purchases contesting one PAYPAL * line stay in review when the PayPal file arrives after the statement; a fix would let the row settle them as importing both together does', () => {
  const records = [plain('alpha', 'alpha-store.example', 2500, '2026-10-05T15:00:00.000Z'), plain('beta', 'beta-shop.example', 2500, '2026-10-05T15:00:00.000Z')];
  const files = cardA(statementLine('A#1', '2026-10-06', 2500, 'PAYPAL *ALPHASTOR 4029357733'));
  const rows = [payment('TXN-1', '2026-10-05', 'Alpha Store', -2500)];
  const { first, staged, together } = statementThenPayPal(records, files, rows);
  // With no PayPal row yet, both purchases fit the one line (a PayPal-path purchase fits any PAYPAL * line), so neither takes it.
  for (const id of ['alpha', 'beta']) assert.deepEqual(outcome(first, id), { state: 'needs-review', reason: 'line-contested', line: null });
  // Today: the rows arrive and nothing is judged again.
  for (const id of ['alpha', 'beta']) assert.deepEqual(outcome(staged, id), { state: 'needs-review', reason: 'line-contested', line: null }, 'today, staged: still in review');
  // Importing both together: the row names Alpha Store, so Alpha links to the line and Beta (whose merchant the row does not name) has no fitting line.
  assert.deepEqual(outcome(together, 'alpha'), { state: 'posted', reason: 'linked', line: 'A#1' });
  assert.deepEqual(outcome(together, 'beta'), { state: 'draft', reason: undefined, line: null });
});

test('known limit (#14 review): a purchase in review for a merchant mismatch stays there when a PayPal row that names its merchant arrives later; a fix would link it as importing both together does', () => {
  const records = [plain('hardware', 'demo-hardware.example', 12000, '2026-10-08T17:00:00.000Z', { path: 'direct' })];
  const files = cardA(statementLine('A#1', '2026-10-09', 12000, 'PAYPAL *DMHRDWRE 4029357733'));
  const rows = [payment('TXN-1', '2026-10-08', 'Demo Hardware', -12000)];
  const { first, staged, together } = statementThenPayPal(records, files, rows);
  assert.deepEqual(outcome(first, 'hardware'), { state: 'needs-review', reason: 'merchant-mismatch', line: null }, 'the descriptor alone does not name the merchant');
  assert.deepEqual(outcome(staged, 'hardware'), { state: 'needs-review', reason: 'merchant-mismatch', line: null }, 'today, staged: still in review');
  assert.deepEqual(outcome(together, 'hardware'), { state: 'mismatch', reason: 'path-differs', line: 'A#1' }, 'together: the row names Demo Hardware, so the line is its (paid through PayPal, not directly)');
});

test('known limit (#14 review): a link judged again when PayPal rows arrive becomes a review that lists only the line that was linked, not every other line that would have fitted', () => {
  const records = [plain('alpha', 'alpha-store.example', 2500, '2026-10-05T15:00:00.000Z')];
  // The PayPal line fits (a PayPal-path purchase fits any PAYPAL * line while no row says otherwise); the direct line at another store fits the amount and days only weakly.
  const files = cardA(statementLine('A#1', '2026-10-06', 2500, 'PAYPAL *DMHRDWRE 4029357733'), statementLine('A#2', '2026-10-07', 2500, 'EXAMPLE OUTFITTERS 877'));
  const rows = [payment('TXN-1', '2026-10-05', 'Demo Hardware', -2500)];
  const { first, staged, together } = statementThenPayPal(records, files, rows);
  assert.equal(first.records[0].state, 'posted');
  assert.deepEqual(staged.matches[0].candidates, ['A#1'], 'today, staged: only the line that had been linked');
  assert.deepEqual(together.matches[0].candidates, ['A#1', 'A#2'], 'together: every line that fits in amount and days, so the shopper can pick the right one');
});

test('a purchase refunded in the same statement import is given its PayPal row when the PayPal file arrives later, and stays refunded (#52)', () => {
  const records = [plain('hardware', 'demo-hardware.example', 1999, '2026-10-20T18:00:00.000Z')];
  const files = cardA(statementLine('A#1', '2026-10-21', 1999, 'PAYPAL *DMHRDWRE 4029357733'), statementLine('A#2', '2026-10-30', -1999, 'PAYPAL *DMHRDWRE 4029357733', 'refund'));
  const rows = [payment('TXN-1', '2026-10-20', 'Demo Hardware', -1999)];
  const { first, staged, together } = statementThenPayPal(records, files, rows);
  assert.equal(first.records[0].state, 'refunded');
  assert.equal(first.matches[0].paypal, null);
  assert.equal(staged.records[0].state, 'refunded');
  assert.equal(staged.matches[0].paypal?.transactionId, 'TXN-1', 'staged: the PayPal row is attached, as when importing both together');
  assert.equal(staged.matches[0].realMerchant, 'Demo Hardware');
  assert.equal(staged.matches[0].reason, 'refunded', 'the refund and the state are left as they were');
  assert.deepEqual(staged.matches[0], together.matches[0]);
  assert.equal(together.matches[0].paypal?.transactionId, 'TXN-1', 'together: the row is attached');
});

// --- Generator coverage --------------------------------------------------------------------------------------------------------
test('the generated worlds reach every outcome the properties are about (so a passing property is not a property of easy cases only)', () => {
  const seen = new Map<string, number>();
  const bump = (name: string) => seen.set(name, (seen.get(name) ?? 0) + 1);
  const stats = forAll('generator coverage', (rng) => genWorld(rng), (world) => {
    const result = run(world);
    for (const m of result.matches) { bump(`state:${result.records.find((r) => r.id === m.recordId)!.state}`); bump(`reason:${m.reason}`); if (m.basis) bump(`basis:${m.basis}`); if (m.paypal) bump('three-way link'); }
    if (world.files.length > 2) bump('card split over two files');
    if (result.records.some((r) => r.state === 'draft')) bump('some purchase stays draft');
    if (result.lineLinks.some((l) => l.status === 'ambiguous')) bump('PayPal rows ambiguous at line level');
  }, { runs: 300 });
  const required = ['state:posted', 'state:matched', 'state:mismatch', 'state:refunded', 'state:needs-review', 'reason:multiple-candidates', 'reason:line-contested', 'reason:merchant-mismatch',
    'reason:paypal-row-ambiguous', 'reason:refund-ambiguous', 'reason:card-differs', 'reason:path-differs', 'basis:amount-date-merchant', 'basis:amount-date-paypal-descriptor', 'three-way link',
    'card split over two files', 'some purchase stays draft', 'PayPal rows ambiguous at line level'];
  const stagedSeen = { rejudged: 0, runs: 0 };
  forAll('staged coverage', (rng) => genWorld(rng, { pending: 0, honestRows: true, calm: true }), (world) => {
    const statementOnly = matchStatements({ records: world.records, matches: [], files: world.files, paypal: [] }, opts(world));
    if (notJudgedAgain(statementOnly)) return;
    stagedSeen.runs++;
    if (run(world, { records: statementOnly.records, matches: statementOnly.matches }).changed.length > 0) stagedSeen.rejudged++;
  }, { runs: 300 });
  assert.ok(stagedSeen.rejudged >= 20, `the PayPal file changed something after the statement in only ${stagedSeen.rejudged} of ${stagedSeen.runs} staged worlds`);
  for (const name of required) assert.ok((seen.get(name) ?? 0) >= 10, `${name} appears in only ${seen.get(name) ?? 0} of ${stats.checked} worlds`);
});
