import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { addImportedRewardCredits, addStatementPeriods, CATEGORIES, cashPurchaseBinding, expectedRewardForRecord, exportRewardCreditsJson, isRewardCreditDescriptor, matchStatements, parseLedger,
  parseRewardCredits, parseStatementCsv, periodKeyFor, recordFromSelection, removeEnteredRewardTotal, rewardCreditsDocument, rewardCreditsFromStatement, setEnteredRewardTotal,
  summarizeRewards, type Card, type CashSelectionInput, type EnteredRewardTotal, type ImportedRewardCredit, type LedgerMatch, type LedgerRecord, type Rates, type StatementLine } from '../src/index';

// Synthetic fixture shared with the ledger tests: card A is a made-up 3%-at-PayPal / 1.5%-elsewhere flat card, card B a made-up grocery
// card (4% Groceries, 1% everywhere else). Every expected value below is worked by hand from those rates: $120 x 3% = $3.60,
// $120 x 1.5% = $1.80, $120 x 1% = $1.20.
const now = new Date('2026-11-03T20:00:00.000Z');
const review = (id: string) => ({ reference: `Synthetic source ${id} v1`, checkedOn: '2026-11-03', confirmed: true });
const cardA = (): Card => ({ id: 'A', nickname: 'Synthetic A', rates: {}, rewardUnit: 'cash-percent', comparisonEnabled: true,
  rateBasis: 'flat', flatRate: 1.5, paypalRate: { rateBasis: 'flat', flatRate: 3 }, paypalLinked: true, rateReview: review('A') });
const cardB = (): Card => {
  const rates: Rates = Object.fromEntries(CATEGORIES.map((c) => [c, c === 'Groceries' ? 4 : 1]));
  return { id: 'B', nickname: 'Synthetic B', rates, rewardUnit: 'cash-percent', comparisonEnabled: true, rateBasis: 'category', paypalLinked: true, rateReview: review('B') };
};
const wallet = { cards: [cardA(), cardB()], offers: [] };
const A = { id: 'A', nickname: 'Synthetic A' };

const rec = (id: string, extra: Partial<LedgerRecord> = {}): LedgerRecord => ({ id, state: 'posted', recordedAt: '2026-10-05T15:00:00.000Z', merchantHost: 'hardware.localhost',
  amountMinor: 12000, category: { name: 'Other', source: 'local-list', confirmed: true }, card: A, path: 'paypal', selection: 'recommended',
  expectedReward: { lowerMinor: 360, upperMinor: 360 }, ...extra });
const linked = (recordId: string, postedDate: string, actual: LedgerMatch['actual'], extra: Partial<LedgerMatch> = {}): LedgerMatch => ({ recordId, reason: 'linked', detail: 'synthetic', basis: 'exact-id',
  line: { id: `L-${recordId}`, cardId: actual?.cardId ?? 'A', postedDate, amountMinor: 12000, pending: false, descriptor: 'HARDWARE STORE 0042' },
  paypal: null, realMerchant: null, actual, followedRecommendation: null, candidates: [], rejected: [], refund: null, ...extra });
const entered = (cardId: string, period: string, amountMinor: number): EnteredRewardTotal => ({ cardId, period, amountMinor, enteredAt: '2026-11-03T20:00:00.000Z' });
const credit = (lineId: string, cardId: string, postedDate: string, amountMinor: number): ImportedRewardCredit => ({ lineId, cardId, postedDate, amountMinor, descriptor: 'CASH BACK REWARD' });
const summarize = (records: LedgerRecord[], opts: { matches?: LedgerMatch[]; imported?: ImportedRewardCredit[]; entered?: EnteredRewardTotal[] } = {}) =>
  summarizeRewards({ records, matches: opts.matches ?? [], wallet, imported: opts.imported ?? [], entered: opts.entered ?? [], asOf: now });
const only = <T,>(list: T[]): T => { assert.equal(list.length, 1); return list[0]!; };

// --- Expected reward per record: the literal values from the ticket --------------------------------------------------------
test('literal: $120 via PayPal with card A gives a $3.60 expected reward, taken from the recommendation', () => {
  const input: CashSelectionInput = { cards: [cardA(), cardB()], offers: [], purchase: { revision: 1, amount: '120', merchantHost: 'hardware.localhost', paymentChannel: 'direct-online-card',
    category: 'Other', categoryConfirmed: true, qualifyingSpend: {}, cardFacts: { A: { accepted: 'yes', extraFee: '0' }, B: { accepted: 'yes', extraFee: '0' } }, paypal: { available: 'yes', extraFee: '0' } } };
  input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: now.toISOString() };
  const out = recordFromSelection(input, { now, id: 'r1', categorySource: 'local-list' });
  assert.equal(out.ok, true);
  if (!out.ok) return;
  const e = expectedRewardForRecord({ ...out.record, state: 'posted' }, linked('r1', '2026-11-04', { cardId: 'A', path: 'paypal' }), wallet, now);
  assert.deepEqual([e.lowerMinor, e.upperMinor, e.basis, e.mismatch, e.cardId, e.path], [360, 360, 'recorded', false, 'A', 'paypal']);
});

test('literal: the same $120 paid directly with card A becomes $1.80 expected, shows mismatch, and keeps the $3.60 recommendation visible', () => {
  const e = expectedRewardForRecord(rec('r1', { state: 'mismatch' }), linked('r1', '2026-11-04', { cardId: 'A', path: 'direct' }, { reason: 'path-differs' }), wallet, now);
  assert.equal(e.lowerMinor, 180);
  assert.equal(e.upperMinor, 180);
  assert.equal(e.basis, 'recomputed');
  assert.equal(e.mismatch, true);
  assert.equal(e.state, 'mismatch');
  assert.deepEqual(e.recommended, { cardId: 'A', path: 'paypal', lowerMinor: 360, upperMinor: 360 });
  assert.match(e.note, /offers and fees are not included/);
});

test('end to end: a PayPal-path record, a statement line that shows a direct charge, and the matcher give the same $1.80', () => {
  const lines: StatementLine[] = [{ id: 'a#1', postedDate: '2026-10-07', amountMinor: 12000, descriptor: 'HARDWARE STORE 0042', kind: 'purchase', pending: false, currency: 'USD' }];
  const result = matchStatements({ records: [rec('r1', { state: 'draft' })], matches: [], files: [{ cardId: 'A', lines }] });
  const record = only(result.records);
  assert.equal(record.state, 'mismatch');
  const e = expectedRewardForRecord(record, result.matches[0], wallet, now);
  assert.deepEqual([e.lowerMinor, e.upperMinor, e.mismatch, e.date], [180, 180, true, '2026-10-07']);
});

test('paid with a different card: priced from that card\'s own rate (card B, 1% outside groceries = $1.20)', () => {
  const e = expectedRewardForRecord(rec('r1', { state: 'mismatch', path: 'direct' }), linked('r1', '2026-11-04', { cardId: 'B', path: 'direct' }, { reason: 'card-differs' }), wallet, now);
  assert.deepEqual([e.cardId, e.lowerMinor, e.upperMinor, e.recommended.lowerMinor], ['B', 120, 120, 360]);
});

test('an unconfirmed category is priced across all categories, giving a range', () => {
  const unconfirmed = rec('r1', { state: 'mismatch', path: 'direct', category: { name: null, source: 'unknown', confirmed: false } });
  const e = expectedRewardForRecord(unconfirmed, linked('r1', '2026-11-04', { cardId: 'B', path: 'direct' }), wallet, now);
  assert.deepEqual([e.lowerMinor, e.upperMinor], [120, 480]); // 1% to 4% of $120
});

test('literal: unknown facts stay unknown and are never turned into zero', () => {
  const cases: [string, LedgerRecord, LedgerMatch | undefined, WalletOverride?][] = [
    ['unknown stored estimate', rec('r1', { expectedReward: { lowerMinor: null, upperMinor: null } }), undefined],
    ['card no longer in the wallet', rec('r1', { state: 'mismatch' }), linked('r1', '2026-11-04', { cardId: 'GONE', path: 'direct' })],
    ['mismatch whose match details are missing', rec('r1', { state: 'mismatch' }), undefined],
  ];
  for (const [name, record, match] of cases) {
    const e = expectedRewardForRecord(record, match, wallet, now);
    assert.deepEqual([e.lowerMinor, e.upperMinor], [null, null], name);
  }
  // A card whose rate review is older than the 30-day policy cannot be used to recompute.
  const stale = { cards: [{ ...cardA(), rateReview: { reference: 'Old source', checkedOn: '2026-09-01', confirmed: true } }], offers: [] };
  const e = expectedRewardForRecord(rec('r1', { state: 'mismatch' }), linked('r1', '2026-11-04', { cardId: 'A', path: 'direct' }), stale, now);
  assert.deepEqual([e.lowerMinor, e.upperMinor], [null, null]);
  // A points card has no cash valuation.
  const points = { cards: [{ ...cardB(), rewardUnit: 'points' as const }], offers: [] };
  const p = expectedRewardForRecord(rec('r1', { state: 'mismatch' }), linked('r1', '2026-11-04', { cardId: 'B', path: 'direct' }), points, now);
  assert.deepEqual([p.lowerMinor, p.upperMinor], [null, null]);
});
type WalletOverride = typeof wallet;

// --- Expected versus credited per card and period ----------------------------------------------------------------------------
test('literal: a monthly credited total below the expected total is short by the gap', () => {
  const s = only(summarize([rec('r1')], { entered: [entered('A', '2026-10', 200)] }));
  assert.deepEqual([s.status, s.expectedLowerMinor, s.expectedUpperMinor, s.gapMinor], ['short', 360, 360, 160]);
  assert.equal(s.credited?.source, 'user-entered');
  assert.match(s.text, /entered by you/);
  assert.match(s.text, /short by \$1\.60/);
  assert.match(s.text, /expected \$3\.60/);
});

test('statuses: expected, credited (at or above the expectation) and a user-entered zero', () => {
  assert.equal(only(summarize([rec('r1')])).status, 'expected');
  assert.equal(only(summarize([rec('r1')])).gapMinor, null);
  assert.equal(only(summarize([rec('r1')], { entered: [entered('A', '2026-10', 360)] })).status, 'credited');
  assert.equal(only(summarize([rec('r1')], { entered: [entered('A', '2026-10', 500)] })).status, 'credited');
  // An entered 0 is a stated fact ("nothing arrived"), not an unknown.
  const zero = only(summarize([rec('r1')], { entered: [entered('A', '2026-10', 0)] }));
  assert.deepEqual([zero.status, zero.gapMinor], ['short', 360]);
});

test('credits from the statement import count, and both sources never add up (the larger is compared)', () => {
  const imported = only(summarize([rec('r1')], { imported: [credit('c1', 'A', '2026-10-20', 100), credit('c2', 'A', '2026-10-21', 100)] }));
  assert.deepEqual([imported.status, imported.gapMinor, imported.credited?.totalMinor, imported.credited?.source], ['short', 160, 200, 'statement-import']);
  assert.match(imported.text, /Statement lines that look like reward credits total \$2\.00/);
  const both = only(summarize([rec('r1')], { imported: [credit('c1', 'A', '2026-10-20', 360)], entered: [entered('A', '2026-10', 100)] }));
  assert.deepEqual([both.status, both.credited?.source, both.credited?.importedMinor, both.credited?.enteredMinor], ['credited', 'statement-import', 360, 100]);
  const higherEntered = only(summarize([rec('r1')], { imported: [credit('c1', 'A', '2026-10-20', 100)], entered: [entered('A', '2026-10', 360)] }));
  assert.deepEqual([higherEntered.status, higherEntered.credited?.source], ['credited', 'user-entered']);
});

test('a period with an unknown purchase is unknown, unless the known purchases already prove a shortfall', () => {
  const known = rec('r1');
  const unknown = rec('r2', { expectedReward: { lowerMinor: null, upperMinor: null } });
  const none = only(summarize([known, unknown]));
  assert.deepEqual([none.status, none.expectedLowerMinor, none.expectedUpperMinor, none.unknownPurchases], ['unknown', null, null, 1]);
  assert.equal(only(summarize([known, unknown], { entered: [entered('A', '2026-10', 360)] })).status, 'unknown');
  assert.equal(only(summarize([known, unknown], { entered: [entered('A', '2026-10', 5000)] })).status, 'unknown');
  const proven = only(summarize([known, unknown], { entered: [entered('A', '2026-10', 200)] }));
  assert.deepEqual([proven.status, proven.gapMinor], ['short', 160]);
  assert.match(proven.text, /short by at least \$1\.60/);
  assert.match(only(summarize([unknown], { entered: [entered('A', '2026-10', 0)] })).text, /Nothing is counted as zero/);
});

test('purchases that are not on a posted statement cannot prove a shortfall and keep the period unknown', () => {
  const draft = rec('r1', { state: 'draft' });
  assert.equal(only(summarize([draft])).status, 'expected');
  assert.equal(only(summarize([draft], { entered: [entered('A', '2026-10', 0)] })).status, 'unknown');
  const pending = linked('r1', '2026-10-06', { cardId: 'A', path: 'paypal' }, { line: { id: 'L', cardId: 'A', postedDate: '2026-10-06', amountMinor: 12000, pending: true, descriptor: 'X' } });
  assert.equal(only(summarize([rec('r1', { state: 'matched' })], { matches: [pending], entered: [entered('A', '2026-10', 0)] })).status, 'unknown');
  const review = rec('r1', { state: 'needs-review' });
  assert.equal(only(summarize([review, rec('r2')], { entered: [entered('A', '2026-10', 360)] })).status, 'unknown');
  // A posted purchase next to a draft still proves a shortfall on its own.
  const withDraft = only(summarize([rec('r2'), draft], { entered: [entered('A', '2026-10', 100)] }));
  assert.equal(withDraft.gapMinor, 260);
  assert.match(withDraft.text, /short by at least \$2\.60 against at least \$3\.60 expected from posted purchases \(1 purchase not yet on a posted statement not counted\)/);
});

test('refunded purchases are left out of the expectation', () => {
  const s = only(summarize([rec('r1'), rec('r2', { state: 'refunded' })], { entered: [entered('A', '2026-10', 360)] }));
  assert.deepEqual([s.status, s.expectedLowerMinor, s.purchases, s.refundedPurchases], ['credited', 360, 1, 1]);
  assert.deepEqual(summarize([rec('r2', { state: 'refunded' })]), []);
});

test('periods: calendar months by posted date, separate cards, and a statement\'s own period when one is given', () => {
  const nov = rec('r2', { recordedAt: '2026-10-31T23:00:00.000Z' });
  const result = summarize([rec('r1'), nov, rec('r3', { card: { id: 'B', nickname: 'Synthetic B' } })], { matches: [linked('r2', '2026-11-02', { cardId: 'A', path: 'paypal' })] });
  assert.deepEqual(result.map((s) => [s.period, s.cardId, s.expectedLowerMinor]), [['2026-10', 'A', 360], ['2026-10', 'B', 360], ['2026-11', 'A', 360]]);
  const period = { cardId: 'A', start: '2026-10-05', end: '2026-11-04' };
  assert.equal(periodKeyFor('A', '2026-11-02', [period]), '2026-10-05..2026-11-04');
  assert.equal(periodKeyFor('B', '2026-11-02', [period]), '2026-11');
  assert.equal(periodKeyFor('A', '2026-11-05', [period]), '2026-11');
  const withPeriod = summarizeRewards({ records: [rec('r1'), nov], matches: [linked('r2', '2026-11-02', { cardId: 'A', path: 'paypal' })], wallet, imported: [credit('c', 'A', '2026-11-03', 720)],
    entered: [], statementPeriods: [period], asOf: now });
  assert.deepEqual([withPeriod.length, withPeriod[0]!.period, withPeriod[0]!.expectedLowerMinor, withPeriod[0]!.status], [1, '2026-10-05..2026-11-04', 720, 'credited']);
});

test('a mismatched purchase is counted under the card that actually paid', () => {
  const r = rec('r1', { state: 'mismatch', path: 'direct' });
  const result = summarize([r], { matches: [linked('r1', '2026-10-07', { cardId: 'B', path: 'direct' })] });
  assert.deepEqual(result.map((s) => [s.cardId, s.expectedLowerMinor, s.mismatchedPurchases]), [['B', 120, 1]]);
});

test('a period with credits and no recorded purchases compares nothing against zero expected', () => {
  const s = only(summarize([], { entered: [entered('A', '2026-10', 100)] }));
  assert.deepEqual([s.status, s.purchases, s.expectedLowerMinor, s.gapMinor], ['credited', 0, 0, null]);
});

test('wording never claims a reward was proven to arrive', () => {
  const texts = [
    summarize([rec('r1')]), summarize([rec('r1')], { entered: [entered('A', '2026-10', 360)] }), summarize([rec('r1')], { entered: [entered('A', '2026-10', 100)] }),
    summarize([rec('r1')], { imported: [credit('c', 'A', '2026-10-20', 360)] }), summarize([rec('r1', { expectedReward: { lowerMinor: null, upperMinor: null } })]),
  ].flatMap((r) => r.map((s) => s.text));
  assert.equal(texts.length, 5);
  for (const text of texts) {
    assert.doesNotMatch(text, /\b(proven|proves|verified|guaranteed|received|arrived)\b/i, text);
    assert.doesNotMatch(text.replace(/not proof that any reward was paid/g, ''), /\bproof\b/i, text);
  }
  assert.match(texts[1]!, /not proof that any reward was paid/);
  assert.match(texts[3]!, /not confirmed by the bank/);
});

// --- Which statement lines count as reward credits ---------------------------------------------------------------------------
test('descriptor rule: only clear reward-credit text counts; anything else is not a reward credit', () => {
  for (const yes of ['CASH BACK REWARD', 'Cashback', 'REWARDS CREDIT', 'Reward Redemption 20261020', 'STATEMENT CREDIT CASH BACK', 'Monthly cash back earned']) {
    assert.equal(isRewardCreditDescriptor(yes), true, yes);
  }
  for (const no of ['STATEMENT CREDIT', 'REWARDS', 'CREDIT', 'MERCHANT REFUND', 'DEMO HARDWARE CASH BACK', 'CASH BACK BONUS', 'PROMO CREDIT CASH BACK', 'REWARD ADJUSTMENT',
    'PAYMENT THANK YOU', 'CASH BACK REWARD REVERSAL', 'ANNUAL FEE CREDIT', '', '12345']) {
    assert.equal(isRewardCreditDescriptor(no), false, no);
  }
});

const fixture = (name: string) => readFileSync(new URL(`../fixtures/ledger-import/${name}`, import.meta.url), 'utf8');
const line = (extra: Partial<StatementLine>): StatementLine => ({ id: 'x#1', postedDate: '2026-10-20', amountMinor: -360, descriptor: 'CASH BACK REWARD', kind: 'reward-credit', pending: false, currency: null, ...extra });

test('statement credits: only a posted USD credit line with a reward descriptor is imported, from the synthetic fixture and from edge cases', () => {
  const parsed = parseStatementCsv(fixture('statement-card-a.csv'), { idPrefix: 'card-a', amountConvention: 'charges-positive' });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(rewardCreditsFromStatement({ cardId: 'A', lines: parsed.rows }), [{ lineId: 'card-a#A-1005', cardId: 'A', postedDate: '2026-10-20', amountMinor: 360, descriptor: 'CASH BACK REWARD' }]);
  const edge = (extra: Partial<StatementLine>) => rewardCreditsFromStatement({ cardId: 'A', lines: [line(extra)] }).length;
  assert.equal(edge({}), 1);
  assert.equal(edge({ pending: true }), 0);
  assert.equal(edge({ currency: 'EUR' }), 0);
  assert.equal(edge({ currency: 'USD' }), 1);
  assert.equal(edge({ amountMinor: 360, kind: 'purchase' }), 0);
  assert.equal(edge({ descriptor: 'STATEMENT CREDIT' }), 0);
  assert.equal(edge({ kind: 'refund' }), 0);
});

test('end to end with the synthetic fixture: the $3.60 PayPal purchase on card A and the CASH BACK REWARD line of $3.60 give a credited October', () => {
  const parsed = parseStatementCsv(fixture('statement-card-a.csv'), { idPrefix: 'card-a', amountConvention: 'charges-positive' });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const files = [{ cardId: 'A', lines: parsed.rows }];
  const matched = matchStatements({ records: [rec('r1', { merchantHost: 'demo-hardware.example', state: 'draft', recordedAt: '2026-10-08T17:00:00.000Z' })], matches: [], files,
    paypal: [{ transactionId: 'TXN-DEMO-0001', referenceTxnId: null, date: '2026-10-08', time: null, name: 'Demo Hardware', itemTitle: null, type: 'Express Checkout Payment', kind: 'payment',
      status: 'completed', currency: 'USD', grossMinor: -12000, feeMinor: 0, netMinor: -12000, paymentSource: null, cardType: null }] });
  assert.equal(only(matched.records).state, 'posted');
  const s = only(summarizeRewards({ records: matched.records, matches: matched.matches, wallet, imported: rewardCreditsFromStatement(files[0]!), entered: [], asOf: now }));
  assert.deepEqual([s.period, s.status, s.expectedLowerMinor, s.credited?.totalMinor], ['2026-10', 'credited', 360, 360]);
});

test('credits from the CSV and the OFX of one statement are stored once; a larger count from one file is kept; another card or day is another credit', () => {
  const c = (lineId: string, cardId = 'A', postedDate = '2026-10-20') => ({ ...credit(lineId, cardId, postedDate, 360), descriptor: 'CASH BACK REWARD 0042' });
  let credits = addImportedRewardCredits({ imported: [], entered: [] }, [c('csv-1')]);
  credits = addImportedRewardCredits(credits, [c('ofx-1')]);
  assert.deepEqual(credits.imported.map((x) => x.lineId), ['csv-1']);
  // Two genuine credits on one day in one export: both are kept, and the other export's pair adds nothing.
  credits = addImportedRewardCredits({ imported: [], entered: [] }, [c('a-1'), c('a-2')]);
  credits = addImportedRewardCredits(credits, [c('b-1'), c('b-2')]);
  assert.deepEqual(credits.imported.map((x) => x.lineId), ['a-1', 'a-2']);
  credits = addImportedRewardCredits(credits, [c('b-1'), c('b-2'), c('b-3')]);
  assert.deepEqual(credits.imported.map((x) => x.lineId), ['a-1', 'a-2', 'b-1']);
  // Another card, another day, another amount.
  credits = addImportedRewardCredits(credits, [c('x-1', 'B'), c('x-2', 'A', '2026-10-21'), { ...c('x-3'), amountMinor: 361 }]);
  assert.deepEqual(credits.imported.map((x) => x.lineId), ['a-1', 'a-2', 'b-1', 'x-1', 'x-2', 'x-3']);
});

test('statement periods are kept per card without repeats, stored beside the credits, and read back; old documents without them still read', () => {
  const p = (cardId: string, start: string, end: string) => ({ cardId, start, end });
  let credits = addStatementPeriods({ imported: [], entered: [] }, [p('A', '2026-10-05', '2026-11-04')]);
  credits = addStatementPeriods(credits, [p('A', '2026-10-05', '2026-11-04'), p('B', '2026-10-05', '2026-11-04'), p('A', '2026-11-05', '2026-12-04')]);
  assert.deepEqual(credits.periods, [p('A', '2026-10-05', '2026-11-04'), p('B', '2026-10-05', '2026-11-04'), p('A', '2026-11-05', '2026-12-04')]);
  assert.deepEqual(parseRewardCredits(JSON.parse(JSON.stringify(rewardCreditsDocument(credits)))), credits);
  // Without any periods the document is the one that was always written.
  assert.deepEqual(rewardCreditsDocument({ imported: [], entered: [] }), { version: 1, imported: [], entered: [] });
  assert.deepEqual(parseRewardCredits({ version: 1, imported: [], entered: [] }), { imported: [], entered: [] });
  assert.throws(() => addStatementPeriods(credits, [p('A', '2026-11-04', '2026-10-05')]), /could not be saved/);
  assert.throws(() => addStatementPeriods(credits, [p('A', '2026-02-30', '2026-03-04')]), /could not be saved/);
  for (const bad of [[p('A', '2026-10-05', 'x')], [{ ...p('A', '2026-10-05', '2026-11-04'), extra: 1 }], [p('', '2026-10-05', '2026-11-04')], [p('A', '2026-10-05', '2026-11-04'), p('A', '2026-10-05', '2026-11-04')], 'x']) {
    assert.throws(() => parseRewardCredits({ version: 1, imported: [], entered: [], periods: bad }), /could not be read/, JSON.stringify(bad));
  }
  // The period a statement states is what groups a purchase and its credit, even when they fall in different calendar months.
  const statementPeriods = credits.periods!;
  assert.equal(periodKeyFor('A', '2026-10-10', statementPeriods), '2026-10-05..2026-11-04');
  assert.equal(periodKeyFor('A', '2026-11-02', statementPeriods), '2026-10-05..2026-11-04');
  assert.equal(periodKeyFor('C', '2026-11-02', statementPeriods), '2026-11');
});

// --- Stored form ---------------------------------------------------------------------------------------------------------------
test('stored credits: validated, replaced per card and period, deduplicated by line id, and damaged data throws', () => {
  assert.deepEqual(parseRewardCredits(undefined), { imported: [], entered: [] });
  let credits = setEnteredRewardTotal({ imported: [], entered: [] }, entered('A', '2026-10', 200));
  credits = setEnteredRewardTotal(credits, entered('A', '2026-10', 360));
  credits = setEnteredRewardTotal(credits, entered('B', '2026-10', 0));
  assert.deepEqual(credits.entered.map((e) => [e.cardId, e.amountMinor]), [['A', 360], ['B', 0]]);
  credits = addImportedRewardCredits(credits, [credit('c1', 'A', '2026-10-20', 360)]);
  credits = addImportedRewardCredits(credits, [credit('c1', 'A', '2026-10-20', 999), credit('c2', 'A', '2026-10-21', 5)]);
  assert.deepEqual(credits.imported.map((c) => [c.lineId, c.amountMinor]), [['c1', 360], ['c2', 5]]);
  assert.deepEqual(parseRewardCredits(JSON.parse(JSON.stringify(rewardCreditsDocument(credits)))), credits);
  assert.deepEqual(removeEnteredRewardTotal(credits, 'B', '2026-10').entered.map((e) => e.cardId), ['A']);
  for (const bad of [{ version: 2, imported: [], entered: [] }, { version: 1, imported: [], entered: [{ ...entered('A', '2026-13', 1) }] }, { version: 1, imported: [], entered: [{ ...entered('A', '2026-10', -1) }] },
    { version: 1, imported: [], entered: [{ ...entered('A', '2026-10', 1.5) }] }, { version: 1, imported: [], entered: [entered('A', '2026-10', 1), entered('A', '2026-10', 2)] },
    { version: 1, imported: [credit('c', 'A', '2026-10-20', 0)], entered: [] }, { version: 1, imported: [credit('c', 'A', '2026-10-20', 1), credit('c', 'A', '2026-10-21', 1)], entered: [] },
    { version: 1, imported: [], entered: [{ ...entered('A', '2026-10', 1), extra: true }] }, { version: 1, entered: [] }, 'x']) {
    assert.throws(() => parseRewardCredits(bad), /could not be read/);
  }
  assert.throws(() => setEnteredRewardTotal(credits, entered('A', 'October', 1)), /could not be saved/);
  assert.equal(parseLedger(undefined).length, 0);
  const exported = JSON.parse(exportRewardCreditsJson(credits, now));
  assert.deepEqual([exported.format, exported.exportedAt, exported.entered.length, exported.imported.length], ['cardwise-reward-credits', now.toISOString(), 2, 2]);
});
