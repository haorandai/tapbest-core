import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isLedgerMatch, ledgerMatchesDocument, LEDGER_STATES, matchStatements, mergeStatementLines, merchantTextMatches, parseLedgerMatches, parsePayPalActivityCsv, parseStatementCsv, parseStatementOfx,
  resolveNeedsReview, type LedgerMatch, type LedgerRecord, type MatchResult, type PayPalActivityRow, type StatementFile, type StatementLine, compareText } from '../src/index';

// Synthetic fixtures (cardwise-core/fixtures/ledger-import/README.md). Card A is the made-up 3%-at-PayPal card and card B the made-up grocery card
// used by the ledger tests. Every expected state and reason below is written by hand from the case it exercises.
const fixture = (name: string) => readFileSync(new URL(`../fixtures/ledger-import/${name}`, import.meta.url), 'utf8');
const rows = <T,>(r: { ok: boolean; rows?: T[] }): T[] => { assert.equal(r.ok, true); return (r as { rows: T[] }).rows; };
const cardA = (name = 'statement-card-a.csv'): StatementFile => ({ cardId: 'A', cardLabel: 'Synthetic A', lines: rows(parseStatementCsv(fixture(name), { idPrefix: 'card-a', amountConvention: 'charges-positive' })) });
const cardBOfx = (): StatementFile => ({ cardId: 'B', cardLabel: 'Synthetic B', lines: rows(parseStatementOfx(fixture('statement-card-b.ofx'), { idPrefix: 'card-b' })) });
const cardBCsv = (): StatementFile => ({ cardId: 'B', cardLabel: 'Synthetic B', lines: rows(parseStatementCsv(fixture('statement-card-b.csv'), { idPrefix: 'card-b', amountConvention: 'charges-negative' })) });
const paypal = (): PayPalActivityRow[] => rows(parsePayPalActivityCsv(fixture('paypal-activity.csv')));
const A = { id: 'A', nickname: 'Synthetic A' }; const B = { id: 'B', nickname: 'Synthetic B' };

const rec = (id: string, host: string, amountMinor: number, recordedAt: string, extra: Partial<LedgerRecord> = {}): LedgerRecord => ({
  id, state: 'draft', recordedAt, merchantHost: host, amountMinor, category: { name: 'Other', source: 'local-list', confirmed: true },
  card: A, path: 'direct', selection: 'recommended', expectedReward: { lowerMinor: null, upperMinor: null }, ...extra });
const records = (): LedgerRecord[] => [
  rec('r-grocer', 'demo-grocer.example', 6437, '2026-10-05T15:00:00.000Z', { card: B }),
  rec('r-hardware-paypal', 'demo-hardware.example', 12000, '2026-10-08T17:00:00.000Z', { path: 'paypal' }),
  rec('r-outfitters', 'example-outfitters.example', 8500, '2026-10-12T16:00:00.000Z', { path: 'paypal' }),
  rec('r-books', 'sample-bookshop.example', 4218, '2026-10-14T16:00:00.000Z'),
  rec('r-market-1', 'demo-market.example', 2500, '2026-10-15T15:00:00.000Z', { card: B }),
  rec('r-market-2', 'demo-market.example', 2500, '2026-10-16T15:00:00.000Z', { card: B }),
  rec('r-weekend', 'demo-grocer.example', 3850, '2026-10-16T22:00:00.000Z', { card: B }),
  rec('r-parts', 'demo-hardware.example', 1999, '2026-10-20T18:00:00.000Z', { path: 'paypal' }),
  rec('r-cafe', 'placeholder-cafe.example', 1575, '2026-10-22T14:00:00.000Z'),
  rec('r-hardware-30', 'demo-hardware.example', 3000, '2026-10-25T14:00:00.000Z'),
  rec('r-no-line', 'sample-bookshop.example', 999, '2026-10-28T14:00:00.000Z'),
];
const byId = (result: MatchResult) => {
  const state = (id: string) => result.records.find((r) => r.id === id)!.state;
  const match = (id: string) => result.matches.find((m) => m.recordId === id);
  return { state, match };
};
const run = (recs: LedgerRecord[], files: StatementFile[], pp: PayPalActivityRow[] = [], matches: LedgerMatch[] = [], utcOffsetMinutes = 0) =>
  matchStatements({ records: recs, matches, files, paypal: pp }, { utcOffsetMinutes });
const L = (id: string, postedDate: string, amountMinor: number, descriptor: string, extra: Partial<StatementLine> = {}): StatementLine =>
  ({ id, postedDate, amountMinor, descriptor, kind: 'purchase', pending: false, currency: 'USD', ...extra });
const file = (cardId: string, ...lines: StatementLine[]): StatementFile => ({ cardId, cardLabel: `Card ${cardId}`, lines });

// --- The fixture world --------------------------------------------------------------------------------------------------------
test('fixture world: every case lands in its documented state', () => {
  const result = run(records(), [cardA(), cardBOfx()], paypal());
  const { state, match } = byId(result);
  // A plain match, later refunded by a credit line on the same card.
  assert.equal(state('r-grocer'), 'refunded');
  assert.deepEqual(match('r-grocer')!.refund, { lineId: 'card-b#B-2006', postedDate: '2026-10-20', amountMinor: -6437 });
  assert.equal(match('r-grocer')!.line!.id, 'card-b#B-2001');
  // Weekend: bought Friday evening, posted Monday, three days later.
  assert.equal(state('r-weekend'), 'posted');
  assert.deepEqual(match('r-weekend')!.line, { id: 'card-b#B-2005', cardId: 'B', postedDate: '2026-10-19', amountMinor: 3850, pending: false, descriptor: 'DEMO GROCER 0042' });
  assert.equal(match('r-weekend')!.basis, 'amount-date-merchant');
  assert.equal(match('r-weekend')!.followedRecommendation, true);
  // Three-way: PAYPAL * line on card A, PayPal row names the real merchant, two PayPal rows share the amount but only one names this host.
  assert.equal(state('r-hardware-paypal'), 'posted');
  assert.deepEqual(match('r-hardware-paypal'), {
    recordId: 'r-hardware-paypal', reason: 'linked', basis: 'amount-date-paypal-descriptor',
    detail: '$120.00 posted through PayPal on Synthetic A, as recorded; PayPal shows the merchant as Demo Hardware.',
    line: { id: 'card-a#A-1001', cardId: 'A', postedDate: '2026-10-09', amountMinor: 12000, pending: false, descriptor: 'PAYPAL *DMHRDWRE 4029357733' },
    paypal: { transactionId: 'TXN-DEMO-0001', date: '2026-10-08', name: 'Demo Hardware', itemTitle: 'Garden tool set (synthetic)' },
    realMerchant: 'Demo Hardware', actual: { cardId: 'A', path: 'paypal' }, followedRecommendation: true, candidates: [], rejected: [], refund: null });
  // PayPal refund with Reference Txn ID back to the $19.99 payment.
  assert.equal(state('r-parts'), 'refunded');
  assert.equal(match('r-parts')!.paypal!.transactionId, 'TXN-DEMO-0002');
  assert.equal(match('r-parts')!.refund!.lineId, 'card-a#A-1010');
  // Recommended through PayPal, paid directly.
  assert.equal(state('r-outfitters'), 'mismatch');
  assert.equal(match('r-outfitters')!.reason, 'path-differs');
  assert.deepEqual(match('r-outfitters')!.actual, { cardId: 'A', path: 'direct' });
  assert.equal(match('r-outfitters')!.followedRecommendation, false);
  assert.equal(match('r-outfitters')!.detail, '$85.00 was paid directly on Synthetic A, but the recommendation was Synthetic A through PayPal.');
  // Recommended for card A, paid with card B (the line is in B's statement).
  assert.equal(state('r-books'), 'mismatch');
  assert.equal(match('r-books')!.reason, 'card-differs');
  assert.deepEqual(match('r-books')!.actual, { cardId: 'B', path: 'direct' });
  assert.equal(match('r-books')!.detail, '$42.18 was paid directly on Synthetic B, but the recommendation was Synthetic A directly.');
  // Two charges with the same amount and two lines that fit both: neither is guessed.
  for (const id of ['r-market-1', 'r-market-2']) {
    assert.equal(state(id), 'needs-review');
    assert.equal(match(id)!.reason, 'multiple-candidates');
    assert.deepEqual(match(id)!.candidates, ['card-b#B-2003', 'card-b#B-2004']);
    assert.equal(match(id)!.line, null);
  }
  // A merchant that does not agree.
  assert.equal(state('r-hardware-30'), 'needs-review');
  assert.equal(match('r-hardware-30')!.reason, 'merchant-mismatch');
  assert.deepEqual(match('r-hardware-30')!.candidates, ['card-a#A-1008']);
  // Nothing in the files fits: still a draft, with no match entry.
  assert.equal(state('r-no-line'), 'draft');
  assert.equal(match('r-no-line'), undefined);
  // The cafe charge is in the full card A file only as a posted line.
  assert.equal(state('r-cafe'), 'posted');
  assert.equal(match('r-cafe')!.line!.id, 'card-a#A-1007');
});

test('fixture world: payments, transfers, fees and reward credits are excluded; the line nothing fits is listed as unmatched', () => {
  const result = run(records(), [cardA(), cardBOfx()], paypal());
  assert.deepEqual([...result.excluded].sort((a, b) => a.lineId.localeCompare(b.lineId)), [
    { lineId: 'card-a#A-1002', reason: 'payment' }, { lineId: 'card-a#A-1004', reason: 'transfer' }, { lineId: 'card-a#A-1005', reason: 'reward-credit' },
    { lineId: 'card-a#A-1011', reason: 'fee' }, { lineId: 'card-b#B-2007', reason: 'payment' }]);
  assert.deepEqual(result.unmatchedLines, ['card-a#A-1009']);
  assert.deepEqual(result.unmatchedRefunds, []);
  assert.deepEqual([...result.changed].sort(compareText), ['r-books', 'r-cafe', 'r-grocer', 'r-hardware-30', 'r-hardware-paypal', 'r-market-1', 'r-market-2', 'r-outfitters', 'r-parts', 'r-weekend']);
});

test('fixture world: the PAYPAL * line is tied to PayPal rows by amount and date, and two same-amount rows stay ambiguous at line level', () => {
  const links = run(records(), [cardA(), cardBOfx()], paypal()).lineLinks;
  assert.deepEqual(links, [
    { lineId: 'card-a#A-1001', status: 'ambiguous', transactionIds: ['TXN-DEMO-0010', 'TXN-DEMO-0001'] },
    { lineId: 'card-a#A-1006', status: 'linked', transactionIds: ['TXN-DEMO-0002'] },
  ]);
});

test('the CSV and OFX versions of one statement give the same outcomes', () => {
  const ofx = run(records(), [cardA(), cardBOfx()], paypal());
  const csv = run(records(), [cardA(), cardBCsv()], paypal());
  assert.deepEqual(ofx.records.map((r) => [r.id, r.state]), csv.records.map((r) => [r.id, r.state]));
  assert.deepEqual(ofx.matches.map((m) => [m.recordId, m.reason, m.line?.postedDate, m.candidates.length]), csv.matches.map((m) => [m.recordId, m.reason, m.line?.postedDate, m.candidates.length]));
});

test('the CSV and the OFX export of one statement loaded together are read once: the same outcome, candidates and unmatched lines as either file alone', () => {
  const alone = run(records(), [cardA(), cardBOfx()], paypal());
  const both = run(records(), [cardA(), cardBOfx(), cardBCsv()], paypal());
  assert.deepEqual(both.records, alone.records);
  assert.deepEqual(both.matches, alone.matches);
  assert.deepEqual(both.unmatchedLines, alone.unmatchedLines);
  assert.deepEqual(both.excluded, alone.excluded);
  // The two market charges still have their two candidates, not four.
  assert.deepEqual(both.matches.find((m) => m.recordId === 'r-market-1')!.candidates, ['card-b#B-2003', 'card-b#B-2004']);
  // The file loaded first keeps its ids, so a link made earlier is not disturbed by the other export.
  const csvFirst = run(records(), [cardA(), cardBCsv(), cardBOfx()], paypal());
  const csvAlone = run(records(), [cardA(), cardBCsv()], paypal());
  assert.deepEqual(csvFirst.records, csvAlone.records);
  assert.deepEqual(csvFirst.matches, csvAlone.matches);
});

test('merging statement files: lines match on card, date, amount and descriptor head; the larger count from any one file is kept; other cards are never merged', () => {
  const coffee = (id: string) => L(id, '2026-10-02', 450, 'COFFEE SHOP 12');
  const merged = (...files: StatementFile[]) => mergeStatementLines(files).map((e) => e.line.id);
  // Same two charges in both exports: two lines, from the file loaded first.
  assert.deepEqual(merged(file('A', coffee('c1'), coffee('c2')), file('A', coffee('o1'), coffee('o2'))), ['c1', 'c2']);
  // One export has a third identical charge: that export's three lines win.
  assert.deepEqual(merged(file('A', coffee('c1'), coffee('c2')), file('A', coffee('o1'), coffee('o2'), coffee('o3'))), ['o1', 'o2', 'o3']);
  // Store numbers do not matter, a different amount, day or merchant does.
  assert.deepEqual(merged(file('A', coffee('c1')), file('A', L('o1', '2026-10-02', 450, 'COFFEE SHOP 99'))), ['c1']);
  assert.deepEqual(merged(file('A', coffee('c1')), file('A', L('o1', '2026-10-02', 451, 'COFFEE SHOP 12'), L('o2', '2026-10-03', 450, 'COFFEE SHOP 12'), L('o3', '2026-10-02', 450, 'TEA HOUSE 12'))), ['c1', 'o1', 'o2', 'o3']);
  // The same text on another card is another charge.
  assert.deepEqual(merged(file('A', coffee('c1')), file('B', coffee('b1'))), ['c1', 'b1']);
  // The same id in two files is one line, the later file's.
  assert.deepEqual(mergeStatementLines([file('A', L('same', '2026-10-02', 450, 'COFFEE SHOP 12')), file('A', L('same', '2026-10-02', 450, 'COFFEE SHOP 12', { pending: true }))]).map((e) => e.line.pending), [true]);
});

test('running again with the same files changes nothing, and the inputs are never modified', () => {
  const recs = records(); const files = [cardA(), cardBOfx()]; const pp = paypal();
  const before = structuredClone({ recs, files, pp });
  const first = run(recs, files, pp);
  assert.deepEqual({ recs, files, pp }, before);
  const second = run(first.records, files, pp, first.matches);
  assert.deepEqual(second.records, first.records);
  assert.deepEqual(second.matches, first.matches);
  assert.deepEqual(second.changed, []);
});

test('every state reached is allowed by the ledger table, and every stored match validates', () => {
  const result = run(records(), [cardA(), cardBOfx()], paypal());
  for (const r of result.records) assert.ok(LEDGER_STATES.includes(r.state));
  for (const m of result.matches) assert.equal(isLedgerMatch(m), true);
  assert.deepEqual(parseLedgerMatches(JSON.parse(JSON.stringify({ version: 1, matches: result.matches }))), result.matches);
});
test('the result holds statement text the ledger page needs but never an account number', () => {
  const text = JSON.stringify(run(records(), [cardA(), cardBOfx()], paypal()));
  assert.equal(text.includes('SYNTHETIC-0000'), false);
});

// --- Exact ids ------------------------------------------------------------------------------------------------------------------
test('an exact id keeps a link, and a linked line is never offered to another identical purchase', () => {
  const first = run([rec('one', 'demo-grocer.example', 3850, '2026-10-16T22:00:00.000Z', { card: B })], [cardBOfx()]);
  assert.equal(first.records[0].state, 'posted');
  const both = [first.records[0], rec('two', 'demo-grocer.example', 3850, '2026-10-16T23:00:00.000Z', { card: B })];
  const second = run(both, [cardBOfx()], [], first.matches);
  assert.deepEqual(second.records.map((r) => r.state), ['posted', 'draft']);
  assert.equal(second.matches.find((m) => m.recordId === 'two'), undefined);
  // Without the stored link, the same two records compete for the one line and neither is chosen.
  const fresh = run([rec('one', 'demo-grocer.example', 3850, '2026-10-16T22:00:00.000Z', { card: B }), both[1]], [cardBOfx()]);
  assert.deepEqual(fresh.records.map((r) => r.state), ['needs-review', 'needs-review']);
  assert.deepEqual(fresh.matches.map((m) => m.reason), ['line-contested', 'line-contested']);
});

// --- Pending to posted ---------------------------------------------------------------------------------------------------------
test('pending to posted: the posted line has a new id, the same charge is followed, and the record moves from matched to posted', () => {
  const cafe = rec('r-cafe', 'placeholder-cafe.example', 1575, '2026-10-22T14:00:00.000Z');
  const pending = run([cafe], [cardA('statement-card-a-early.csv')]);
  assert.equal(pending.records[0].state, 'matched');
  assert.deepEqual(pending.matches[0].line, { id: 'card-a#2026-10-22|1575|placeholdercafe|1', cardId: 'A', postedDate: '2026-10-22', amountMinor: 1575, pending: true, descriptor: 'PLACEHOLDER CAFE' });
  assert.equal(pending.matches[0].detail, '$15.75 is pending directly on Synthetic A, as recorded.');
  const posted = run(pending.records, [cardA()], [], pending.matches);
  assert.equal(posted.records[0].state, 'posted');
  assert.equal(posted.matches[0].line!.id, 'card-a#A-1007');
  assert.equal(posted.matches[0].line!.postedDate, '2026-10-24');
  assert.equal(posted.matches[0].line!.pending, false);
  assert.equal(posted.matches[0].basis, 'pending-posted');
  assert.deepEqual(posted.changed, ['r-cafe']);
  assert.deepEqual(posted.unmatchedLines.includes('card-a#A-1007'), false);
});
test('pending to posted with the same id: the flag flips and the record moves forward', () => {
  const pendingFile = file('A', L('A#1', '2026-10-22', 1575, 'PLACEHOLDER CAFE', { pending: true }));
  const postedFile = file('A', L('A#1', '2026-10-23', 1575, 'PLACEHOLDER CAFE'));
  const cafe = rec('r-cafe', 'placeholder-cafe.example', 1575, '2026-10-22T14:00:00.000Z');
  const one = run([cafe], [pendingFile]);
  const two = run(one.records, [postedFile], [], one.matches);
  assert.equal(two.records[0].state, 'posted');
  assert.equal(two.matches[0].line!.postedDate, '2026-10-23');
});
test('pending to posted: two posted lines could be the same charge, so the record goes to needs-review', () => {
  const pendingFile = file('A', L('A#p', '2026-10-22', 1575, 'PLACEHOLDER CAFE', { pending: true }));
  const cafe = rec('r-cafe', 'placeholder-cafe.example', 1575, '2026-10-22T14:00:00.000Z');
  const one = run([cafe], [pendingFile]);
  const two = run(one.records, [file('A', L('A#q', '2026-10-23', 1575, 'PLACEHOLDER CAFE'), L('A#r', '2026-10-24', 1575, 'PLACEHOLDER CAFE'))], [], one.matches);
  assert.equal(two.records[0].state, 'needs-review');
  assert.equal(two.matches[0].reason, 'successor-ambiguous');
  assert.deepEqual(two.matches[0].candidates, ['A#q', 'A#r']);
});
test('pending to posted: one posted line that could be either of two pending charges is not given to one of them, whichever record is looked at first', () => {
  // Two $25.00 purchases at the same store eight days apart, each linked to its own pending line (Oct 10 and Oct 13). Both pending ids are gone from the next
  // statement. Its Oct 12 line can only be the first charge; its Oct 14 line can be either (0 to 7 days after Oct 10, and after Oct 13).
  const first = rec('r-first', 'demo-market.example', 2500, '2026-10-05T15:00:00.000Z');
  const second = rec('r-second', 'demo-market.example', 2500, '2026-10-13T15:00:00.000Z');
  const pendingFile = file('A', L('A#p1', '2026-10-10', 2500, 'DEMO MARKET #12', { pending: true }), L('A#p2', '2026-10-13', 2500, 'DEMO MARKET #12', { pending: true }));
  const one = run([first, second], [pendingFile]);
  assert.deepEqual(one.records.map((r) => r.state), ['matched', 'matched']);
  const postedFile = file('A', L('A#s1', '2026-10-12', 2500, 'DEMO MARKET #12'), L('A#s2', '2026-10-14', 2500, 'DEMO MARKET #12'));
  for (const order of [[0, 1], [1, 0]]) {
    const two = run(order.map((i) => one.records[i]), [postedFile], [], order.map((i) => one.matches[i]));
    const { state, match } = byId(two);
    // The Oct 14 line is wanted by both, so it is linked to neither and offered to both; the first charge cannot take the Oct 12 line by elimination.
    assert.equal(state('r-first'), 'needs-review', `order ${order}`);
    assert.equal(match('r-first')!.reason, 'successor-ambiguous');
    assert.deepEqual(match('r-first')!.candidates, ['A#s1', 'A#s2']);
    assert.equal(state('r-second'), 'needs-review', `order ${order}`);
    assert.equal(match('r-second')!.reason, 'successor-ambiguous');
    assert.deepEqual(match('r-second')!.candidates, ['A#s2']);
    assert.deepEqual(two.matches.filter((m) => m.line?.id === 'A#s1' || m.line?.id === 'A#s2'), [], 'neither posted line is linked to anyone');
  }
});
test('a pending line that is simply absent from the new file, with no posted look-alike, leaves the record matched', () => {
  const one = run([rec('r-cafe', 'placeholder-cafe.example', 1575, '2026-10-22T14:00:00.000Z')], [file('A', L('A#p', '2026-10-22', 1575, 'PLACEHOLDER CAFE', { pending: true }))]);
  const two = run(one.records, [file('A')], [], one.matches);
  assert.equal(two.records[0].state, 'matched');
  assert.deepEqual(two.changed, []);
});

// --- Ambiguity never picks a winner --------------------------------------------------------------------------------------------
test('distinct date windows are not ambiguous: two same-amount purchases weeks apart each match their own line', () => {
  const recs = [rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z'), rec('y', 'demo-market.example', 2500, '2026-10-20T15:00:00.000Z')];
  const result = run(recs, [file('A', L('A#1', '2026-10-03', 2500, 'DEMO MARKET #12'), L('A#2', '2026-10-22', 2500, 'DEMO MARKET #12'))]);
  assert.deepEqual(result.records.map((r) => r.state), ['posted', 'posted']);
  assert.deepEqual(result.matches.map((m) => m.line!.id), ['A#1', 'A#2']);
});
test('two same-amount purchases, one fitting line: both go to review as line-contested, neither takes it', () => {
  const recs = [rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z'), rec('y', 'demo-market.example', 2500, '2026-10-02T15:00:00.000Z')];
  const result = run(recs, [file('A', L('A#1', '2026-10-03', 2500, 'DEMO MARKET #12'))]);
  assert.deepEqual(result.records.map((r) => r.state), ['needs-review', 'needs-review']);
  assert.deepEqual(result.matches.map((m) => [m.reason, m.candidates]), [['line-contested', ['A#1']], ['line-contested', ['A#1']]]);
});
test('a second purchase whose only fitting line is already waiting in someone else\'s review is not matched silently', () => {
  const first = run([rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z'), rec('y', 'demo-market.example', 2500, '2026-10-02T15:00:00.000Z')], [file('A', L('A#1', '2026-10-03', 2500, 'DEMO MARKET #12'))]);
  const third = rec('z', 'demo-market.example', 2500, '2026-10-02T18:00:00.000Z');
  const second = run([...first.records, third], [file('A', L('A#1', '2026-10-03', 2500, 'DEMO MARKET #12'))], [], first.matches);
  assert.equal(second.records[2].state, 'needs-review');
  assert.equal(second.matches.find((m) => m.recordId === 'z')!.reason, 'line-contested');
});
test('the same merchant is not required to be unique in the file: a coincidence of amount at another merchant does not block the real match', () => {
  const result = run([rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z')], [file('A', L('A#1', '2026-10-02', 2500, 'DEMO GROCER 0042'), L('A#2', '2026-10-03', 2500, 'DEMO MARKET #12'))]);
  assert.equal(result.records[0].state, 'posted');
  assert.equal(result.matches[0].line!.id, 'A#2');
});
test('a lookalike merchant that shares only a word is a merchant mismatch, sent to review', () => {
  assert.equal(merchantTextMatches('demo-market.example', 'DEMO GROCER 0042'), false);
  assert.equal(merchantTextMatches('demo-market.example', 'DEMO MARKET #12'), true);
  assert.equal(merchantTextMatches('demo-market.example', 'DEMO MARKE'), true);
  assert.equal(merchantTextMatches('demo-market.example', 'DEMO'), false);
  assert.equal(merchantTextMatches('hardware.localhost', 'ACME HARDWARE 5'), true);
  const result = run([rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z')], [file('A', L('A#1', '2026-10-02', 2500, 'DEMO GROCER 0042'))]);
  assert.equal(result.records[0].state, 'needs-review');
  assert.equal(result.matches[0].reason, 'merchant-mismatch');
});
test('a weak line already taken by another purchase is not offered', () => {
  const recs = [rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z'), rec('y', 'demo-grocer.example', 2500, '2026-10-01T15:00:00.000Z')];
  const result = run(recs, [file('A', L('A#1', '2026-10-02', 2500, 'DEMO MARKET #12'))]);
  assert.deepEqual(result.records.map((r) => r.state), ['posted', 'draft']);
});
test('the date window is 0 to 7 days after the purchase: day 7 matches; day 8, a line before the purchase, and an amount a cent off do not', () => {
  const r = rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z');
  const state = (line: StatementLine) => run([r], [file('A', line)]).records[0].state;
  assert.equal(state(L('A#1', '2026-10-01', 2500, 'DEMO MARKET #12')), 'posted');
  assert.equal(state(L('A#1', '2026-10-08', 2500, 'DEMO MARKET #12')), 'posted');
  assert.equal(state(L('A#1', '2026-10-09', 2500, 'DEMO MARKET #12')), 'draft');
  assert.equal(state(L('A#1', '2026-09-30', 2500, 'DEMO MARKET #12')), 'draft');
  assert.equal(state(L('A#1', '2026-10-02', 2501, 'DEMO MARKET #12')), 'draft');
});
test('the record date uses the supplied UTC offset, so an evening purchase keeps its local day', () => {
  const r = rec('x', 'demo-market.example', 2500, '2026-10-17T02:00:00.000Z');
  const line = file('A', L('A#1', '2026-10-16', 2500, 'DEMO MARKET #12'));
  assert.equal(run([r], [line]).records[0].state, 'draft');
  assert.equal(run([r], [line], [], [], -300).records[0].state, 'posted');
});
test('lines in other currencies are excluded and never matched', () => {
  const result = run([rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z')], [file('A', L('A#1', '2026-10-02', 2500, 'DEMO MARKET #12', { currency: 'EUR' }))]);
  assert.equal(result.records[0].state, 'draft');
  assert.deepEqual(result.excluded, [{ lineId: 'A#1', reason: 'foreign-currency' }]);
});
test('card payments are never matched, even when the amount equals a purchase', () => {
  const pay = L('A#1', '2026-10-02', 12000, 'PAYMENT THANK YOU', { kind: 'payment' });
  assert.equal(run([rec('x', 'payment-thank-you.example', 12000, '2026-10-01T15:00:00.000Z')], [file('A', pay)]).records[0].state, 'draft');
});

// --- PayPal paths --------------------------------------------------------------------------------------------------------------
const pay = (over: Partial<PayPalActivityRow>): PayPalActivityRow => ({ transactionId: 'T', referenceTxnId: null, date: '2026-10-01', time: null, name: 'Demo Hardware', itemTitle: null,
  type: 'Express Checkout Payment', kind: 'payment', status: 'completed', currency: 'USD', grossMinor: -6000, feeMinor: null, netMinor: null, paymentSource: null, cardType: null, ...over });
const ppLine = L('A#1', '2026-10-03', 6000, 'PAYPAL *DMHRDWRE 4029357733');
test('PAYPAL * line with no PayPal rows: a PayPal-path purchase matches on the descriptor alone, with no merchant recovered', () => {
  const result = run([rec('x', 'demo-hardware.example', 6000, '2026-10-01T15:00:00.000Z', { path: 'paypal' })], [file('A', ppLine)]);
  assert.equal(result.records[0].state, 'posted');
  assert.equal(result.matches[0].realMerchant, null);
  assert.equal(result.matches[0].paypal, null);
});
test('PAYPAL * line, two purchases on the PayPal path with the same amount: both go to review', () => {
  const recs = [rec('x', 'demo-hardware.example', 6000, '2026-10-01T15:00:00.000Z', { path: 'paypal' }), rec('y', 'sample-bookshop.example', 6000, '2026-10-01T16:00:00.000Z', { path: 'paypal' })];
  const result = run(recs, [file('A', ppLine)]);
  assert.deepEqual(result.records.map((r) => r.state), ['needs-review', 'needs-review']);
});
test('PAYPAL * line with one PayPal row naming a different merchant: the other merchant\'s purchase is matched and this one is left alone', () => {
  const recs = [rec('x', 'demo-hardware.example', 6000, '2026-10-01T15:00:00.000Z', { path: 'paypal' }), rec('y', 'sample-bookshop.example', 6000, '2026-10-01T16:00:00.000Z', { path: 'paypal' })];
  const result = run(recs, [file('A', ppLine)], [pay({ name: 'Sample Bookshop' })]);
  assert.deepEqual(result.records.map((r) => r.state), ['draft', 'posted']);
  assert.equal(result.matches[0].realMerchant, 'Sample Bookshop');
});
test('PAYPAL * line whose PayPal row names another merchant and nothing else fits: review, merchant mismatch', () => {
  const result = run([rec('x', 'demo-hardware.example', 6000, '2026-10-01T15:00:00.000Z', { path: 'paypal' })], [file('A', ppLine)], [pay({ name: 'Sample Bookshop' })]);
  assert.equal(result.records[0].state, 'needs-review');
  assert.equal(result.matches[0].reason, 'merchant-mismatch');
});
test('PAYPAL * line with two PayPal rows that both name this merchant: the row cannot be chosen, so review', () => {
  const rows2 = [pay({ transactionId: 'T1', date: '2026-10-01' }), pay({ transactionId: 'T2', date: '2026-10-02' })];
  const result = run([rec('x', 'demo-hardware.example', 6000, '2026-10-01T15:00:00.000Z', { path: 'paypal' })], [file('A', ppLine)], rows2);
  assert.equal(result.records[0].state, 'needs-review');
  assert.equal(result.matches[0].reason, 'paypal-row-ambiguous');
  assert.equal(result.lineLinks[0].status, 'ambiguous');
});
test('PayPal rows that are pending, denied, in euros, positive or a different amount do not stand behind a card line', () => {
  const rows2 = [pay({ transactionId: 'a', status: 'pending' }), pay({ transactionId: 'b', status: 'void' }), pay({ transactionId: 'c', currency: 'EUR' }),
    pay({ transactionId: 'd', grossMinor: 6000 }), pay({ transactionId: 'e', grossMinor: -6001 }), pay({ transactionId: 'f', date: '2026-09-25' })];
  assert.deepEqual(run([], [file('A', ppLine)], rows2).lineLinks, [{ lineId: 'A#1', status: 'none', transactionIds: [] }]);
});
test('a direct-path purchase and an unrelated PAYPAL * line of the same amount: review, never a silent match', () => {
  const result = run([rec('x', 'demo-market.example', 6000, '2026-10-01T15:00:00.000Z')], [file('A', ppLine)]);
  assert.equal(result.records[0].state, 'needs-review');
  assert.equal(result.matches[0].reason, 'merchant-mismatch');
});
test('recommended directly, paid through PayPal (the descriptor names the merchant): mismatch with path-differs', () => {
  const result = run([rec('x', 'demo-hardware.example', 6000, '2026-10-01T15:00:00.000Z')], [file('A', ppLine)], [pay({})]);
  assert.equal(result.records[0].state, 'mismatch');
  assert.equal(result.matches[0].reason, 'path-differs');
  assert.deepEqual(result.matches[0].actual, { cardId: 'A', path: 'paypal' });
  assert.equal(result.matches[0].detail, '$60.00 was paid through PayPal on Card A, but the recommendation was Synthetic A directly.');
});

// --- Import order --------------------------------------------------------------------------------------------------------------
// The statement first and the PayPal file later must end exactly where the PayPal file first and the statement later ends.
const hardware = () => rec('x', 'demo-hardware.example', 6000, '2026-10-01T15:00:00.000Z', { path: 'paypal' });
const ppFile = () => file('A', ppLine);
const statementThenPayPal = (rowsLater: PayPalActivityRow[], keepFile = true): MatchResult => {
  const first = run([hardware()], [ppFile()]);
  return run(first.records, keepFile ? [ppFile()] : [], rowsLater, first.matches);
};
test('import order: a statement imported first links a PAYPAL * line on amount and date alone; the PayPal row that names the merchant is attached later', () => {
  const fresh = run([hardware()], [ppFile()], [pay({})]);
  const later = statementThenPayPal([pay({})]);
  assert.equal(later.records[0].state, 'posted');
  assert.equal(later.matches[0].paypal!.transactionId, 'T');
  assert.equal(later.matches[0].realMerchant, 'Demo Hardware');
  assert.deepEqual(later.records, fresh.records);
  assert.deepEqual(later.matches, fresh.matches);
  assert.deepEqual(later.changed, ['x']);
  // Nothing more happens on a third run.
  assert.deepEqual(run(later.records, [ppFile()], [pay({})], later.matches).changed, []);
});
test('import order: the PayPal file alone is enough, without the statement file in this session', () => {
  const fresh = run([hardware()], [ppFile()], [pay({})]);
  const later = statementThenPayPal([pay({})], false);
  assert.equal(later.records[0].state, 'posted');
  assert.equal(later.matches[0].paypal!.transactionId, 'T');
  assert.equal(later.matches[0].realMerchant, 'Demo Hardware');
  assert.deepEqual(later.matches[0].line, fresh.matches[0].line);
});
test('import order: PayPal rows that name a different merchant send the linked purchase to review in both orders (merchant-mismatch)', () => {
  const rows2 = [pay({ name: 'Sample Bookshop' })];
  const fresh = run([hardware()], [ppFile()], rows2);
  const later = statementThenPayPal(rows2);
  assert.equal(fresh.records[0].state, 'needs-review');
  assert.equal(fresh.matches[0].reason, 'merchant-mismatch');
  assert.deepEqual(later.records, fresh.records);
  assert.deepEqual(later.matches, fresh.matches);
  assert.deepEqual(later.matches[0].candidates, ['A#1']);
  assert.equal(later.matches[0].line, null);
  assert.equal(later.matches[0].paypal, null);
  assert.equal(later.matches[0].actual, null);
});
test('import order: two PayPal rows that both name the merchant send the linked purchase to review in both orders (paypal-row-ambiguous)', () => {
  const rows2 = [pay({ transactionId: 'T1', date: '2026-10-01' }), pay({ transactionId: 'T2', date: '2026-10-02' })];
  const fresh = run([hardware()], [ppFile()], rows2);
  const later = statementThenPayPal(rows2);
  assert.equal(fresh.matches[0].reason, 'paypal-row-ambiguous');
  assert.deepEqual(later.records, fresh.records);
  assert.deepEqual(later.matches, fresh.matches);
});
test('import order: PayPal rows that do not stand behind the line, or a link the shopper chose, leave the link alone', () => {
  const far = [pay({ name: 'Sample Bookshop', date: '2026-09-20' })];
  const unchanged = statementThenPayPal(far);
  assert.equal(unchanged.records[0].state, 'posted');
  assert.deepEqual(unchanged.changed, []);
  const first = run([hardware()], [ppFile()]);
  const chosen = first.matches.map((m) => ({ ...m, basis: 'chosen-by-user' as const }));
  const kept = run(first.records, [ppFile()], [pay({ name: 'Sample Bookshop' })], chosen);
  assert.equal(kept.records[0].state, 'posted');
  assert.deepEqual(kept.changed, []);
});

// --- Mismatch ----------------------------------------------------------------------------------------------------------------------
test('card and path both differ: mismatch with card-and-path-differ', () => {
  const result = run([rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z', { path: 'paypal' })], [file('B', L('B#1', '2026-10-02', 2500, 'DEMO MARKET #12'))]);
  assert.equal(result.records[0].state, 'mismatch');
  assert.equal(result.matches[0].reason, 'card-and-path-differ');
});
test('selection says whether the recommendation was followed: a picked alternative that was paid as picked is not "followed", and is not a mismatch', () => {
  const result = run([rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z', { selection: 'chosen-other' })], [file('A', L('A#1', '2026-10-02', 2500, 'DEMO MARKET #12'))]);
  assert.equal(result.records[0].state, 'posted');
  assert.equal(result.matches[0].followedRecommendation, false);
  const wrong = run([rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z', { selection: 'chosen-other' })], [file('B', L('B#1', '2026-10-02', 2500, 'DEMO MARKET #12'))]);
  assert.equal(wrong.matches[0].detail, '$25.00 was paid directly on Card B, but the option you picked was Synthetic A directly.');
});
test('a pending line on the wrong card is already a mismatch, and stays one when it posts', () => {
  const r = rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z');
  const one = run([r], [file('B', L('B#p', '2026-10-02', 2500, 'DEMO MARKET #12', { pending: true }))]);
  assert.equal(one.records[0].state, 'mismatch');
  const two = run(one.records, [file('B', L('B#q', '2026-10-03', 2500, 'DEMO MARKET #12'))], [], one.matches);
  assert.equal(two.records[0].state, 'mismatch');
  assert.equal(two.matches[0].line!.id, 'B#q');
  assert.equal(two.matches[0].reason, 'card-differs');
});

// --- Refunds -------------------------------------------------------------------------------------------------------------------------
test('a refund of a different amount is not linked (partial refunds are left for the shopper)', () => {
  const r = rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z');
  const result = run([r], [file('A', L('A#1', '2026-10-02', 2500, 'DEMO MARKET #12'), L('A#2', '2026-10-10', -1000, 'DEMO MARKET #12', { kind: 'refund' }))]);
  assert.equal(result.records[0].state, 'posted');
  assert.deepEqual(result.unmatchedRefunds, ['A#2']);
});
test('a refund on another card than the purchase is not linked', () => {
  const r = rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z');
  const result = run([r], [file('A', L('A#1', '2026-10-02', 2500, 'DEMO MARKET #12')), file('B', L('B#2', '2026-10-10', -2500, 'DEMO MARKET #12', { kind: 'refund' }))]);
  assert.equal(result.records[0].state, 'posted');
  assert.deepEqual(result.unmatchedRefunds, ['B#2']);
});
test('a refund for a purchase with no record is listed as unmatched and changes nothing', () => {
  const result = run([], [file('A', L('A#1', '2026-10-02', 2500, 'DEMO MARKET #12'), L('A#2', '2026-10-10', -2500, 'DEMO MARKET #12', { kind: 'refund' }))]);
  assert.deepEqual(result.unmatchedRefunds, ['A#2']);
});
test('one refund, two identical purchases: both records go to review with the refund as the open question; nothing is refunded', () => {
  const recs = [rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z'), rec('y', 'demo-market.example', 2500, '2026-10-20T15:00:00.000Z')];
  const files = [file('A', L('A#1', '2026-10-03', 2500, 'DEMO MARKET #12'), L('A#2', '2026-10-22', 2500, 'DEMO MARKET #12'), L('A#3', '2026-10-25', -2500, 'DEMO MARKET #12', { kind: 'refund' }))];
  const result = run(recs, files);
  assert.deepEqual(result.records.map((r) => r.state), ['needs-review', 'needs-review']);
  assert.deepEqual(result.matches.map((m) => [m.reason, m.candidates, m.line!.id]), [['refund-ambiguous', ['A#3'], 'A#1'], ['refund-ambiguous', ['A#3'], 'A#2']]);
  // Running again does not touch them.
  const again = run(result.records, files, [], result.matches);
  assert.deepEqual(again.changed, []);
});
test('a PayPal Reference Txn ID decides which of two identical purchases a refund belongs to', () => {
  const recs = [rec('x', 'demo-hardware.example', 1999, '2026-10-01T15:00:00.000Z', { path: 'paypal' }), rec('y', 'demo-hardware.example', 1999, '2026-10-15T15:00:00.000Z', { path: 'paypal' })];
  const files = [file('A', L('A#1', '2026-10-03', 1999, 'PAYPAL *DMHRDWRE'), L('A#2', '2026-10-17', 1999, 'PAYPAL *DMHRDWRE'), L('A#3', '2026-10-30', -1999, 'PAYPAL *DMHRDWRE', { kind: 'refund' }))];
  const rows2 = [pay({ transactionId: 'PA', date: '2026-10-01', grossMinor: -1999 }), pay({ transactionId: 'PB', date: '2026-10-15', grossMinor: -1999 }),
    pay({ transactionId: 'RF', date: '2026-10-29', kind: 'refund', type: 'Payment Refund', grossMinor: 1999, referenceTxnId: 'PA' })];
  const result = run(recs, files, rows2);
  assert.deepEqual(result.records.map((r) => r.state), ['refunded', 'posted']);
  assert.equal(result.matches[0].refund!.lineId, 'A#3');
  // Without the PayPal rows the same refund is ambiguous.
  assert.deepEqual(run(recs, files).records.map((r) => r.state), ['needs-review', 'needs-review']);
});
test('a PayPal Reference Txn ID cannot move a refund onto another merchant\'s charge: the refund line names a different store, so it stays unmatched', () => {
  const x = rec('x', 'demo-hardware.example', 1999, '2026-10-01T15:00:00.000Z', { path: 'paypal' });
  // PA is the PayPal payment behind the Demo Hardware charge (same amount, two days before). The refund row points at PA, but the refund line on the statement
  // reads PAYPAL *EXMPLOUT (Example Outfitters), not Demo Hardware, so the two lines are not the same merchant's.
  const files = [file('A', L('A#1', '2026-10-03', 1999, 'PAYPAL *DMHRDWRE'), L('A#3', '2026-10-30', -1999, 'PAYPAL *EXMPLOUT', { kind: 'refund' }))];
  const rows2 = [pay({ transactionId: 'PA', date: '2026-10-01', name: 'Demo Hardware', grossMinor: -1999 }),
    pay({ transactionId: 'RF', date: '2026-10-29', kind: 'refund', type: 'Payment Refund', grossMinor: 1999, referenceTxnId: 'PA' })];
  const result = run([x], files, rows2);
  assert.equal(result.records[0].state, 'posted', 'the purchase is not marked refunded');
  assert.equal(result.matches[0].refund, null);
  assert.deepEqual(result.unmatchedRefunds, ['A#3']);
});
test('pending to posted: a posted line that another purchase is already waiting on in review is not taken by the pending charge that could also be it', () => {
  // r-a is linked to a pending line (Oct 17). r-b (Oct 21) has two posted lines that fit (Oct 24 and Oct 26) and is in review. When the pending id disappears, the Oct 24
  // line could be r-a's posted charge (7 days later) or r-b's purchase. It is offered to both and linked to neither.
  const a = rec('r-a', 'demo-market.example', 2500, '2026-10-12T15:00:00.000Z');
  const b = rec('r-b', 'demo-market.example', 2500, '2026-10-21T15:00:00.000Z');
  const one = run([a, b], [file('A', L('A#p', '2026-10-17', 2500, 'DEMO MARKET #12', { pending: true }), L('A#q', '2026-10-24', 2500, 'DEMO MARKET #12'), L('A#x', '2026-10-26', 2500, 'DEMO MARKET #12'))]);
  assert.deepEqual(one.records.map((r) => r.state), ['matched', 'needs-review']);
  assert.deepEqual(one.matches.find((m) => m.recordId === 'r-b')!.candidates, ['A#q', 'A#x']);
  for (const order of [[0, 1], [1, 0]]) {
    const two = run(order.map((i) => one.records[i]), [file('A', L('A#q', '2026-10-24', 2500, 'DEMO MARKET #12'), L('A#x', '2026-10-26', 2500, 'DEMO MARKET #12'))], [], order.map((i) => one.matches[i]));
    const { state, match } = byId(two);
    assert.equal(state('r-a'), 'needs-review', `order ${order}`);
    assert.equal(match('r-a')!.reason, 'successor-ambiguous');
    assert.deepEqual(match('r-a')!.candidates, ['A#q']);
    assert.equal(state('r-b'), 'needs-review');
    assert.deepEqual(match('r-b')!.candidates, ['A#q', 'A#x']);
    assert.deepEqual(two.matches.filter((m) => m.line?.id === 'A#q'), [], 'the contested line is linked to nobody');
  }
});
test('a refund line arriving before its purchase is posted does nothing to a matched (pending) record', () => {
  const one = run([rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z')], [file('A', L('A#1', '2026-10-02', 2500, 'DEMO MARKET #12', { pending: true }))]);
  const two = run(one.records, [file('A', L('A#1', '2026-10-02', 2500, 'DEMO MARKET #12', { pending: true }), L('A#2', '2026-10-05', -2500, 'DEMO MARKET #12', { kind: 'refund' }))], [], one.matches);
  assert.equal(two.records[0].state, 'matched');
  assert.deepEqual(two.unmatchedRefunds, ['A#2']);
});

test('one refund, two identical purchases, one still pending: the pending record is left alone, the posted one is asked; with both pending the refund stays unmatched', () => {
  const recs = [rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z'), rec('y', 'demo-market.example', 2500, '2026-10-20T15:00:00.000Z')];
  const mixed = [file('A', L('A#1', '2026-10-03', 2500, 'DEMO MARKET #12'), L('A#2', '2026-10-22', 2500, 'DEMO MARKET #12', { pending: true }), L('A#3', '2026-10-25', -2500, 'DEMO MARKET #12', { kind: 'refund' }))];
  const result = run(recs, mixed);
  assert.deepEqual(result.records.map((r) => r.state), ['needs-review', 'matched']);
  assert.equal(result.matches[1].reason, 'linked');
  assert.deepEqual(result.matches[1].candidates, []);
  const bothPending = [file('A', L('A#1', '2026-10-03', 2500, 'DEMO MARKET #12', { pending: true }), L('A#2', '2026-10-22', 2500, 'DEMO MARKET #12', { pending: true }), L('A#3', '2026-10-25', -2500, 'DEMO MARKET #12', { kind: 'refund' }))];
  const none = run(recs, bothPending);
  assert.deepEqual(none.records.map((r) => r.state), ['matched', 'matched']);
  assert.deepEqual(none.unmatchedRefunds, ['A#3']);
});

// --- Resolving a review -----------------------------------------------------------------------------------------------------------
const review = () => {
  const result = run(records(), [cardA(), cardBOfx()], paypal());
  const get = (id: string) => ({ record: result.records.find((r) => r.id === id)!, match: result.matches.find((m) => m.recordId === id)! });
  return { result, get, files: [cardA(), cardBOfx()] };
};
test('picking a candidate links it like an automatic match; the other record cannot take the same line', () => {
  const { result, get, files } = review();
  const picked = resolveNeedsReview({ ...get('r-market-1'), matches: result.matches, files, decision: { kind: 'pick', lineId: 'card-b#B-2003' } });
  assert.equal(picked.ok, true);
  if (!picked.ok) return;
  assert.equal(picked.record.state, 'posted');
  assert.equal(picked.match.basis, 'chosen-by-user');
  assert.equal(picked.match.line!.id, 'card-b#B-2003');
  assert.deepEqual(picked.match.candidates, []);
  const matches = result.matches.map((m) => m.recordId === 'r-market-1' ? picked.match : m);
  assert.deepEqual(resolveNeedsReview({ ...get('r-market-2'), matches, files, decision: { kind: 'pick', lineId: 'card-b#B-2003' } }), { ok: false, reason: 'candidate-taken' });
  const other = resolveNeedsReview({ ...get('r-market-2'), matches, files, decision: { kind: 'pick', lineId: 'card-b#B-2004' } });
  assert.equal(other.ok && other.record.state, 'posted');
});
test('picking a line on another card becomes a mismatch, not a quiet link', () => {
  const recs = [rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z')];
  const files = [file('A', L('A#1', '2026-10-02', 2500, 'DEMO MARKET #12')), file('B', L('B#1', '2026-10-03', 2500, 'DEMO MARKET #12'))];
  const result = run(recs, files);
  assert.equal(result.records[0].state, 'needs-review');
  const picked = resolveNeedsReview({ record: result.records[0], match: result.matches[0], matches: result.matches, files, decision: { kind: 'pick', lineId: 'B#1' } });
  assert.equal(picked.ok && picked.record.state, 'mismatch');
  assert.equal(picked.ok && picked.match.reason, 'card-differs');
});
test('marking candidates unrelated removes them for good; the record returns to draft and later runs do not offer them again', () => {
  const { result, get, files } = review();
  const first = resolveNeedsReview({ ...get('r-market-2'), matches: result.matches, files, decision: { kind: 'unrelated', lineIds: ['card-b#B-2003'] } });
  assert.equal(first.ok && first.record.state, 'needs-review');
  assert.deepEqual(first.ok && first.match.candidates, ['card-b#B-2004']);
  if (!first.ok) return;
  const second = resolveNeedsReview({ record: first.record, match: first.match, matches: result.matches, files, decision: { kind: 'unrelated' } });
  assert.equal(second.ok && second.record.state, 'draft');
  if (!second.ok) return;
  assert.deepEqual(second.match.rejected, ['card-b#B-2003', 'card-b#B-2004']);
  assert.equal(second.match.line, null);
  const again = run([second.record], files, [], [second.match]);
  assert.equal(again.records[0].state, 'draft');
  assert.deepEqual(again.matches[0].rejected, ['card-b#B-2003', 'card-b#B-2004']);
});
test('a record that is not in review, or a line that is not a candidate, is refused', () => {
  const { result, get, files } = review();
  assert.deepEqual(resolveNeedsReview({ ...get('r-weekend'), matches: result.matches, files, decision: { kind: 'pick', lineId: 'card-b#B-2005' } }), { ok: false, reason: 'not-in-review' });
  assert.deepEqual(resolveNeedsReview({ ...get('r-market-1'), matches: result.matches, files, decision: { kind: 'pick', lineId: 'card-b#B-2005' } }), { ok: false, reason: 'not-a-candidate' });
  // A match saved before candidate lines were kept names its lines by id only, so the file has to be loaded again.
  const { candidateLines: _gone, ...oldShape } = get('r-market-1').match;
  assert.deepEqual(resolveNeedsReview({ record: get('r-market-1').record, match: oldShape, matches: result.matches, files: [cardA()], decision: { kind: 'pick', lineId: 'card-b#B-2003' } }), { ok: false, reason: 'line-missing' });
});
test('resolving a refund question: picking the refund refunds the purchase; calling it unrelated returns the purchase to posted', () => {
  const recs = [rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z'), rec('y', 'demo-market.example', 2500, '2026-10-20T15:00:00.000Z')];
  const files = [file('A', L('A#1', '2026-10-03', 2500, 'DEMO MARKET #12'), L('A#2', '2026-10-22', 2500, 'DEMO MARKET #12'), L('A#3', '2026-10-25', -2500, 'DEMO MARKET #12', { kind: 'refund' }))];
  const result = run(recs, files);
  const pick = resolveNeedsReview({ record: result.records[0], match: result.matches[0], matches: result.matches, files, decision: { kind: 'pick', lineId: 'A#3' } });
  assert.equal(pick.ok && pick.record.state, 'refunded');
  assert.deepEqual(pick.ok && pick.match.refund, { lineId: 'A#3', postedDate: '2026-10-25', amountMinor: -2500 });
  const taken = result.matches.map((m, i) => i === 0 && pick.ok ? pick.match : m);
  assert.deepEqual(resolveNeedsReview({ record: result.records[1], match: result.matches[1], matches: taken, files, decision: { kind: 'pick', lineId: 'A#3' } }), { ok: false, reason: 'candidate-taken' });
  const unrelated = resolveNeedsReview({ record: result.records[1], match: result.matches[1], matches: taken, files, decision: { kind: 'unrelated' } });
  assert.equal(unrelated.ok && unrelated.record.state, 'posted');
  assert.equal(unrelated.ok && unrelated.match.line!.id, 'A#2');
});

// --- Candidate lines survive a reload ---------------------------------------------------------------------------------------------
const MARKET_LINES = [
  { id: 'card-b#B-2003', cardId: 'B', postedDate: '2026-10-17', amountMinor: 2500, pending: false, descriptor: 'DEMO MARKET #12' },
  { id: 'card-b#B-2004', cardId: 'B', postedDate: '2026-10-19', amountMinor: 2500, pending: false, descriptor: 'DEMO MARKET #12' }];
test('a review keeps each candidate line in the stored line shape, so it can be resolved after a reload without the file', () => {
  const { result, get } = review();
  assert.deepEqual(get('r-market-1').match.candidateLines, MARKET_LINES);
  assert.deepEqual(get('r-hardware-30').match.candidateLines, [{ id: 'card-a#A-1008', cardId: 'A', postedDate: '2026-10-26', amountMinor: 3000, pending: false, descriptor: 'DEMO GROCER 0042' }]);
  // Stored and read back, as after a page reload: no files, no PayPal rows.
  const reloaded = parseLedgerMatches(JSON.parse(JSON.stringify(ledgerMatchesDocument(result.matches))));
  const record = result.records.find((r) => r.id === 'r-market-1')!;
  const match = reloaded.find((m) => m.recordId === 'r-market-1')!;
  const picked = resolveNeedsReview({ record, match, matches: reloaded, files: [], decision: { kind: 'pick', lineId: 'card-b#B-2003' }, cardLabels: { B: 'Synthetic B' } });
  assert.equal(picked.ok && picked.record.state, 'posted');
  if (!picked.ok) return;
  assert.deepEqual(picked.match.line, MARKET_LINES[0]);
  assert.equal(picked.match.basis, 'chosen-by-user');
  assert.equal(picked.match.detail, '$25.00 posted directly on Synthetic B, as recorded.');
  assert.equal(Object.hasOwn(picked.match, 'candidateLines'), false);
  assert.deepEqual(picked.match.candidates, []);
  assert.equal(isLedgerMatch(picked.match), true);
});
test('marking one candidate unrelated drops its stored line too; marking all of them clears the lines', () => {
  const { result, get } = review();
  const first = resolveNeedsReview({ ...get('r-market-2'), matches: result.matches, files: [], decision: { kind: 'unrelated', lineIds: ['card-b#B-2003'] } });
  assert.deepEqual(first.ok && first.match.candidateLines, [MARKET_LINES[1]]);
  if (!first.ok) return;
  const second = resolveNeedsReview({ record: first.record, match: first.match, matches: result.matches, files: [], decision: { kind: 'unrelated' } });
  assert.equal(second.ok && Object.hasOwn(second.match, 'candidateLines'), false);
  assert.equal(second.ok && isLedgerMatch(second.match), true);
});
test('successor and refund questions keep their candidate lines as well', () => {
  const pendingFile = file('A', L('A#p', '2026-10-22', 1575, 'PLACEHOLDER CAFE', { pending: true }));
  const one = run([rec('r-cafe', 'placeholder-cafe.example', 1575, '2026-10-22T14:00:00.000Z')], [pendingFile]);
  const two = run(one.records, [file('A', L('A#q', '2026-10-23', 1575, 'PLACEHOLDER CAFE'), L('A#r', '2026-10-24', 1575, 'PLACEHOLDER CAFE'))], [], one.matches);
  assert.deepEqual(two.matches[0].candidateLines!.map((l) => [l.id, l.postedDate]), [['A#q', '2026-10-23'], ['A#r', '2026-10-24']]);
  const recs = [rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z'), rec('y', 'demo-market.example', 2500, '2026-10-20T15:00:00.000Z')];
  const refundFile = file('A', L('A#1', '2026-10-03', 2500, 'DEMO MARKET #12'), L('A#2', '2026-10-22', 2500, 'DEMO MARKET #12'), L('A#3', '2026-10-25', -2500, 'DEMO MARKET #12', { kind: 'refund' }));
  const refund = run(recs, [refundFile]);
  assert.deepEqual(refund.matches[0].candidateLines, [{ id: 'A#3', cardId: 'A', postedDate: '2026-10-25', amountMinor: -2500, pending: false, descriptor: 'DEMO MARKET #12' }]);
  const pick = resolveNeedsReview({ record: refund.records[0], match: refund.matches[0], matches: refund.matches, files: [], decision: { kind: 'pick', lineId: 'A#3' } });
  assert.equal(pick.ok && pick.record.state, 'refunded');
  assert.deepEqual(pick.ok && pick.match.refund, { lineId: 'A#3', postedDate: '2026-10-25', amountMinor: -2500 });
  assert.equal(pick.ok && pick.match.detail, '$25.00 was refunded on Synthetic A (2026-10-25).');
});
test('stored candidate lines are validated: optional for old matches, but when present they must be valid and agree with the candidate ids', () => {
  const { get } = review();
  const good = get('r-market-1').match;
  const { candidateLines: _gone, ...old } = good;
  assert.equal(isLedgerMatch(old), true, 'a match saved before the field existed');
  assert.equal(isLedgerMatch(good), true);
  for (const bad of [{ candidateLines: [MARKET_LINES[0]] }, { candidateLines: [MARKET_LINES[1], MARKET_LINES[0]] }, { candidateLines: [{ ...MARKET_LINES[0] }, { ...MARKET_LINES[1], postedDate: '2026-02-30' }] },
    { candidateLines: [{ ...MARKET_LINES[0], account: '4111' }, MARKET_LINES[1]] }, { candidateLines: null }, { candidateLines: 'x' }]) assert.equal(isLedgerMatch({ ...good, ...bad }), false, JSON.stringify(bad));
});

// --- Stored form -----------------------------------------------------------------------------------------------------------------------
test('stored matches are validated: unknown fields, bad values, and duplicate records are rejected', () => {
  const good = run(records(), [cardA(), cardBOfx()], paypal()).matches[0];
  assert.equal(isLedgerMatch(good), true);
  assert.equal(isLedgerMatch({ ...good, extra: 1 }), false);
  assert.equal(isLedgerMatch({ ...good, reason: 'made-up' }), false);
  assert.equal(isLedgerMatch({ ...good, line: { ...good.line, postedDate: '2026-02-30' } }), false);
  assert.equal(isLedgerMatch({ ...good, candidates: [''] }), false);
  assert.deepEqual(parseLedgerMatches(undefined), []);
  assert.throws(() => parseLedgerMatches({ version: 2, matches: [] }), /could not be read/);
  assert.throws(() => parseLedgerMatches({ version: 1, matches: [good, good] }), /could not be read/);
  assert.throws(() => parseLedgerMatches({ version: 1, matches: [{ ...good, detail: 'x'.repeat(401) }] }), /could not be read/);
});
test('matches for records that no longer exist are dropped from the result', () => {
  const first = run([rec('x', 'demo-market.example', 2500, '2026-10-01T15:00:00.000Z')], [file('A', L('A#1', '2026-10-02', 2500, 'DEMO MARKET #12'))]);
  const second = run([], [file('A', L('A#1', '2026-10-02', 2500, 'DEMO MARKET #12'))], [], first.matches);
  assert.deepEqual(second.matches, []);
  assert.deepEqual(second.unmatchedLines, ['A#1']);
});
test('the same line id on two different cards is refused', () => {
  assert.throws(() => run([], [file('A', L('same', '2026-10-02', 2500, 'X')), file('B', L('same', '2026-10-02', 2500, 'X'))]), /must not repeat across different cards/);
});
