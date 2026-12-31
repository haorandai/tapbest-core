import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseImportDate, parsePayPalActivityCsv, parseSignedMinor, parseStatementCsv, parseStatementOfx, type PayPalActivityRow, type StatementLine } from '../src/index';

// Every file here is synthetic (see cardwise-core/fixtures/ledger-import/README.md). Expected rows are written out by hand.
const fixture = (name: string) => readFileSync(new URL(`../fixtures/ledger-import/${name}`, import.meta.url), 'utf8');
const line = (id: string, postedDate: string, amountMinor: number, descriptor: string, kind: StatementLine['kind'], extra: Partial<StatementLine> = {}): StatementLine =>
  ({ id, postedDate, amountMinor, descriptor, kind, pending: false, currency: null, ...extra });

test('card A CSV: 11 lines, charges positive, payment/transfer/reward/fee/refund classified, bank references become ids', () => {
  const result = parseStatementCsv(fixture('statement-card-a.csv'), { idPrefix: 'card-a', amountConvention: 'charges-positive' });
  assert.deepEqual(result, { ok: true, skipped: [], rows: [
    line('card-a#A-1001', '2026-10-09', 12000, 'PAYPAL *DMHRDWRE 4029357733', 'purchase'),
    line('card-a#A-1002', '2026-10-12', -50000, 'PAYMENT THANK YOU - WEB', 'payment'),
    line('card-a#A-1003', '2026-10-13', 8500, 'EXAMPLE OUTFITTERS 877-555-0142', 'purchase'),
    line('card-a#A-1004', '2026-10-15', 20000, 'BALANCE TRANSFER FROM EXAMPLE BANK', 'transfer'),
    line('card-a#A-1005', '2026-10-20', -360, 'CASH BACK REWARD', 'reward-credit'),
    line('card-a#A-1006', '2026-10-22', 1999, 'PAYPAL *DMHRDWRE 4029357733', 'purchase'),
    line('card-a#A-1007', '2026-10-24', 1575, 'PLACEHOLDER CAFE', 'purchase'),
    line('card-a#A-1008', '2026-10-26', 3000, 'DEMO GROCER 0042', 'purchase'),
    line('card-a#A-1009', '2026-10-28', 1250, 'SAMPLE BOOKSHOP 0003', 'purchase'),
    line('card-a#A-1010', '2026-10-30', -1999, 'PAYPAL *DMHRDWRE 4029357733', 'refund'),
    line('card-a#A-1011', '2026-10-31', 412, 'INTEREST CHARGE ON PURCHASES', 'fee'),
  ] });
});

test('card A early export: a pending line without a bank id gets a content-based id; lines with ids keep them', () => {
  const result = parseStatementCsv(fixture('statement-card-a-early.csv'), { idPrefix: 'card-a', amountConvention: 'charges-positive' });
  assert.deepEqual(result, { ok: true, skipped: [], rows: [
    line('card-a#A-1001', '2026-10-09', 12000, 'PAYPAL *DMHRDWRE 4029357733', 'purchase'),
    line('card-a#A-1003', '2026-10-13', 8500, 'EXAMPLE OUTFITTERS 877-555-0142', 'purchase'),
    line('card-a#A-1006', '2026-10-22', 1999, 'PAYPAL *DMHRDWRE 4029357733', 'purchase'),
    line('card-a#2026-10-22|1575|placeholdercafe|1', '2026-10-22', 1575, 'PLACEHOLDER CAFE', 'purchase', { pending: true }),
  ] });
});

const cardBRows = (ids: string[], currency: string | null): StatementLine[] => [
  line(ids[0], '2026-10-06', 6437, 'DEMO GROCER 0042', 'purchase', { currency }),
  line(ids[1], '2026-10-15', 4218, 'SAMPLE BOOKSHOP 0003', 'purchase', { currency }),
  line(ids[2], '2026-10-17', 2500, 'DEMO MARKET #12', 'purchase', { currency }),
  line(ids[3], '2026-10-19', 2500, 'DEMO MARKET #12', 'purchase', { currency }),
  line(ids[4], '2026-10-19', 3850, 'DEMO GROCER 0042', 'purchase', { currency }),
  line(ids[5], '2026-10-20', -6437, 'DEMO GROCER 0042', 'refund', { currency }),
  line(ids[6], '2026-10-21', -50000, 'AUTOPAY PAYMENT', 'payment', { currency }),
];
test('card B OFX (SGML): FITID ids, USD currency, charges flipped to positive, CREDIT and PAYMENT types classified', () => {
  const result = parseStatementOfx(fixture('statement-card-b.ofx'), { idPrefix: 'card-b' });
  assert.deepEqual(result, { ok: true, skipped: [], period: { start: '2026-10-01', end: '2026-10-22' },
    rows: cardBRows(['card-b#B-2001', 'card-b#B-2002', 'card-b#B-2003', 'card-b#B-2004', 'card-b#B-2005', 'card-b#B-2006', 'card-b#B-2007'], 'USD') });
});
test('card B CSV variant: same seven lines as the OFX, charges negative, ISO dates, content-based ids (two identical lines get counters 1 and 1 on different days)', () => {
  const result = parseStatementCsv(fixture('statement-card-b.csv'), { idPrefix: 'card-b', amountConvention: 'charges-negative' });
  assert.deepEqual(result, { ok: true, skipped: [], rows: cardBRows([
    'card-b#2026-10-06|6437|demogrocer0042|1', 'card-b#2026-10-15|4218|samplebookshop0003|1', 'card-b#2026-10-17|2500|demomarket12|1',
    'card-b#2026-10-19|2500|demomarket12|1', 'card-b#2026-10-19|3850|demogrocer0042|1', 'card-b#2026-10-20|-6437|demogrocer0042|1',
    'card-b#2026-10-21|-50000|autopaypayment|1'], null) });
});
test('an OFX file in XML form with a single transaction parses the same way', () => {
  const xml = '<?xml version="1.0"?><OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD</CURDEF><BANKTRANLIST>'
    + '<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261006</DTPOSTED><TRNAMT>-5.25</TRNAMT><FITID>X1</FITID><NAME>EXAMPLE CAFE</NAME></STMTTRN>'
    + '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';
  assert.deepEqual(parseStatementOfx(xml, { idPrefix: 'x' }), { ok: true, skipped: [], rows: [line('x#X1', '2026-10-06', 525, 'EXAMPLE CAFE', 'purchase', { currency: 'USD' })] });
});
test('an OFX statement period is read only when the file states exactly one start and one end that are real dates in order', () => {
  const ofx = (...tranList: string[]) => `<?xml version="1.0"?><OFX><CREDITCARDMSGSRSV1>${tranList.map((t) => `<CCSTMTTRNRS><CCSTMTRS><CURDEF>USD</CURDEF><BANKTRANLIST>${t}</BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS>`).join('')}</CREDITCARDMSGSRSV1></OFX>`;
  const periodOf = (text: string) => { const r = parseStatementOfx(text, { idPrefix: 'x' }); return r.ok ? r.period : 'failed'; };
  assert.deepEqual(periodOf(ofx('<DTSTART>20260905120000</DTSTART><DTEND>20261004000000</DTEND>')), { start: '2026-09-05', end: '2026-10-04' });
  assert.equal(periodOf(ofx('<DTSTART>20260905</DTSTART>')), undefined, 'a start without an end');
  assert.equal(periodOf(ofx('<DTEND>20261004</DTEND>')), undefined, 'an end without a start');
  assert.equal(periodOf(ofx('<DTSTART>20261004</DTSTART><DTEND>20260905</DTEND>')), undefined, 'an end before the start');
  assert.equal(periodOf(ofx('<DTSTART>20260231</DTSTART><DTEND>20261004</DTEND>')), undefined, 'not a calendar day');
  assert.equal(periodOf(ofx('<DTSTART>20260905</DTSTART><DTEND>20261004</DTEND>', '<DTSTART>20260801</DTSTART><DTEND>20260904</DTEND>')), undefined, 'two statements in one file');
  assert.equal(periodOf(ofx('')), undefined);
  // A CSV states no period at all.
  const csv = parseStatementCsv(fixture('statement-card-b.csv'), { idPrefix: 'b', amountConvention: 'charges-negative' });
  assert.equal(csv.ok && Object.hasOwn(csv, 'period'), false);
});

test('the account number in an OFX file never reaches a parsed row', () => {
  assert.equal(JSON.stringify(parseStatementOfx(fixture('statement-card-b.ofx'), { idPrefix: 'card-b' })).includes('SYNTHETIC-0000'), false);
});

test('statement CSV: a single Amount column without a stated convention is refused, never guessed', () => {
  const r = parseStatementCsv(fixture('statement-card-b.csv'), { idPrefix: 'b' });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, 'amount-convention-required');
});
test('statement CSV: Debit and Credit columns need no convention; a row with both is skipped by number', () => {
  const csv = 'Transaction Date,Description,Debit,Credit\n2026-10-01,EXAMPLE SHOP,12.30,\n2026-10-02,EXAMPLE SHOP,,"1,000.00"\n2026-10-03,EXAMPLE SHOP,1.00,2.00\n';
  assert.deepEqual(parseStatementCsv(csv, { idPrefix: 'd' }), { ok: true, skipped: [{ row: 3, reason: 'both-debit-and-credit' }], rows: [
    line('d#2026-10-01|1230|exampleshop|1', '2026-10-01', 1230, 'EXAMPLE SHOP', 'purchase'),
    line('d#2026-10-02|-100000|exampleshop|1', '2026-10-02', -100000, 'EXAMPLE SHOP', 'refund'),
  ] });
});
test('statement CSV: bad dates, bad amounts and blank descriptions are skipped with the row number and a reason, not copied', () => {
  const csv = 'Date,Description,Amount\n13/45/2026,A SHOP,5.00\n10/02/2026,,5.00\n10/03/2026,A SHOP,five\n10/04/2026,A SHOP,0.00\n10/05/2026,A SHOP,(7.50)\n';
  assert.deepEqual(parseStatementCsv(csv, { idPrefix: 'z', amountConvention: 'charges-positive' }), { ok: true,
    skipped: [{ row: 1, reason: 'bad-date' }, { row: 2, reason: 'missing-description' }, { row: 3, reason: 'bad-amount' }, { row: 4, reason: 'bad-amount' }],
    rows: [line('z#2026-10-05|-750|ashop|1', '2026-10-05', -750, 'A SHOP', 'refund')] });
});
test('statement CSV: identical lines on one day get counters 1 and 2; a day-first file reads 03/04 as 3 April', () => {
  const csv = '﻿Date,Description,Amount\n03/04/2026,A SHOP,5.00\n03/04/2026,A SHOP,5.00\n';
  assert.deepEqual(parseStatementCsv(csv, { idPrefix: 'z', amountConvention: 'charges-positive', dateOrder: 'dmy' }), { ok: true, skipped: [], rows: [
    line('z#2026-04-03|500|ashop|1', '2026-04-03', 500, 'A SHOP', 'purchase'), line('z#2026-04-03|500|ashop|2', '2026-04-03', 500, 'A SHOP', 'purchase')] });
});
test('statement CSV: files without the needed columns, or that are not CSV at all, fail with a reason', () => {
  assert.deepEqual(parseStatementCsv('Foo,Bar\n1,2\n', { idPrefix: 'z', amountConvention: 'charges-positive' }), { ok: false, reason: 'missing-columns', detail: 'The file needs a date column, a description column and an Amount column (or Debit and Credit columns).' });
  assert.equal(parseStatementCsv('Date,Description,Amount\n"unterminated,5\n', { idPrefix: 'z', amountConvention: 'charges-positive' }).ok, false);
});
test('OFX: text that is not OFX fails; a transaction without an amount is skipped by number; a euro statement carries its currency', () => {
  assert.deepEqual(parseStatementOfx('hello', { idPrefix: 'z' }), { ok: false, reason: 'not-ofx', detail: 'This file is not an OFX or QFX statement.' });
  const xml = '<OFX><STMTRS><CURDEF>EUR</CURDEF><BANKTRANLIST><STMTTRN><DTPOSTED>20261006</DTPOSTED><NAME>X</NAME><FITID>1</FITID></STMTTRN>'
    + '<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261007</DTPOSTED><TRNAMT>-1.00</TRNAMT><FITID>2</FITID><NAME>Y SHOP</NAME></STMTTRN></BANKTRANLIST></STMTRS></OFX>';
  assert.deepEqual(parseStatementOfx(xml, { idPrefix: 'z' }), { ok: true, skipped: [{ row: 1, reason: 'bad-amount' }], rows: [line('z#2', '2026-10-07', 100, 'Y SHOP', 'purchase', { currency: 'EUR' })] });
});

const pp = (over: Partial<PayPalActivityRow>): PayPalActivityRow => ({ transactionId: '', referenceTxnId: null, date: '', time: null, name: null, itemTitle: null, type: null,
  kind: 'payment', status: 'completed', currency: 'USD', grossMinor: 0, feeMinor: 0, netMinor: 0, paymentSource: null, cardType: null, ...over });
test('PayPal activity CSV: nine rows with types, statuses and currencies classified; blank Fee and Net are unknown, not zero; missing optional columns are null', () => {
  const result = parsePayPalActivityCsv(fixture('paypal-activity.csv'));
  assert.deepEqual(result, { ok: true, skipped: [], rows: [
    pp({ transactionId: 'TXN-DEMO-0010', date: '2026-10-07', time: '09:15:00', name: 'Demo Market', itemTitle: 'Gift basket (synthetic)', type: 'Express Checkout Payment', grossMinor: -12000, feeMinor: 0, netMinor: -12000 }),
    pp({ transactionId: 'TXN-DEMO-0001', date: '2026-10-08', time: '12:01:09', name: 'Demo Hardware', itemTitle: 'Garden tool set (synthetic)', type: 'Express Checkout Payment', grossMinor: -12000, feeMinor: 0, netMinor: -12000 }),
    pp({ transactionId: 'TXN-DEMO-0004', date: '2026-10-09', time: '08:30:00', type: 'General Withdrawal', kind: 'transfer', grossMinor: -20000, feeMinor: 0, netMinor: -20000 }),
    pp({ transactionId: 'TXN-DEMO-0005', date: '2026-10-12', time: '10:00:00', type: 'Bank Deposit to PP Account', kind: 'transfer', grossMinor: 15000, feeMinor: 0, netMinor: 15000 }),
    pp({ transactionId: 'TXN-DEMO-0006', date: '2026-10-14', time: '14:45:10', name: 'Sample Bookshop', itemTitle: 'Paperback (synthetic)', type: 'Website Payment', status: 'void', grossMinor: -4500, feeMinor: 0, netMinor: -4500 }),
    pp({ transactionId: 'TXN-DEMO-0007', date: '2026-10-16', time: '16:20:00', name: 'Demo Market', itemTitle: 'Imported tea (synthetic)', type: 'Website Payment', currency: 'EUR', grossMinor: -3000, feeMinor: 0, netMinor: -3000 }),
    pp({ transactionId: 'TXN-DEMO-0008', date: '2026-10-18', time: '11:11:11', name: 'Placeholder Cafe', itemTitle: 'Coffee beans (synthetic)', type: 'Website Payment', grossMinor: -700, feeMinor: null, netMinor: null }),
    pp({ transactionId: 'TXN-DEMO-0002', date: '2026-10-20', time: '13:05:00', name: 'Demo Hardware', itemTitle: 'Spare parts (synthetic)', type: 'Website Payment', grossMinor: -1999, feeMinor: 0, netMinor: -1999 }),
    pp({ transactionId: 'TXN-DEMO-0003', referenceTxnId: 'TXN-DEMO-0002', date: '2026-10-29', time: '09:40:00', name: 'Demo Hardware', itemTitle: 'Spare parts (synthetic)', type: 'Payment Refund', kind: 'refund', grossMinor: 1999, feeMinor: 0, netMinor: 1999 }),
  ] });
});
test('PayPal activity CSV with Payment Source and Card Type columns: values read as given; a blank cell is null', () => {
  const result = parsePayPalActivityCsv(fixture('paypal-activity-with-source.csv'));
  assert.deepEqual(result, { ok: true, skipped: [], rows: [
    pp({ transactionId: 'TXN-DEMO-0011', date: '2026-11-01', time: '10:00:00', name: 'Demo Hardware', itemTitle: 'Work gloves (synthetic)', type: 'Express Checkout Payment', grossMinor: -5000, feeMinor: 0, netMinor: -5000, paymentSource: 'Credit Card', cardType: 'VISA' }),
    pp({ transactionId: 'TXN-DEMO-0012', date: '2026-11-02', time: '10:05:00', name: 'Demo Market', itemTitle: 'Jam (synthetic)', type: 'Website Payment', grossMinor: -1200, feeMinor: 0, netMinor: -1200, paymentSource: 'PayPal Balance', cardType: null }),
  ] });
});
test('PayPal activity CSV with only the required columns: everything else is unknown', () => {
  const csv = 'Date,Gross,Transaction ID\n10/01/2026,"-1,234.56",T1\n';
  assert.deepEqual(parsePayPalActivityCsv(csv), { ok: true, skipped: [], rows: [pp({ transactionId: 'T1', date: '2026-10-01', grossMinor: -123456, feeMinor: null, netMinor: null, currency: null, type: null, kind: 'other', status: 'unknown' })] });
});
test('PayPal activity CSV: a file without Date, Gross or Transaction ID fails; bad rows are skipped by number', () => {
  assert.equal(parsePayPalActivityCsv('Date,Name\n10/01/2026,x\n').ok, false);
  const csv = 'Date,Gross,Transaction ID\n99/99/2026,-1.00,T1\n10/01/2026,abc,T2\n10/01/2026,-1.00,\n';
  assert.deepEqual(parsePayPalActivityCsv(csv), { ok: true, rows: [], skipped: [{ row: 1, reason: 'bad-date' }, { row: 2, reason: 'bad-amount' }, { row: 3, reason: 'missing-id' }] });
});

test('amount and date readers: accepted and rejected forms', () => {
  assert.deepEqual(['12', '12.3', '$1,234.50', '-$5.00', '(5.00)', '+0.07'].map(parseSignedMinor), [1200, 1230, 123450, -500, -500, 7]);
  assert.deepEqual(['', 'abc', '1.234', '12,5', '1e3', '99999999.99', '1,000,000.00'].map(parseSignedMinor), [null, null, null, null, null, null, null]);
  assert.deepEqual(['2026-10-09', '10/9/2026', '10/09/2026', '20261009', '2026/10/09'].map((d) => parseImportDate(d)), ['2026-10-09', '2026-10-09', '2026-10-09', '2026-10-09', '2026-10-09']);
  assert.deepEqual(['13/09/2026', '2026-02-30', '10/09/26', ''].map((d) => parseImportDate(d)), [null, null, null, null]);
  assert.equal(parseImportDate('13/09/2026', 'dmy'), '2026-09-13');
});

test('amount reader: zero is 0 however it is written, never minus zero', () => {
  for (const text of ['0', '0.00', '-0.00', '(0.00)', '+0', '-$0']) assert.ok(Object.is(parseSignedMinor(text), 0), `${text} reads as 0`);
  const csv = 'Date,Gross,Transaction ID,Fee\n10/01/2026,-0.00,T1,-0.00\n';
  const result = parsePayPalActivityCsv(csv);
  assert.ok(result.ok && Object.is(result.rows[0].grossMinor, 0) && Object.is(result.rows[0].feeMinor, 0));
});
test('amount reader: a cell far longer than any amount is refused at once, not run through a pattern that is quadratic in its length', () => {
  const started = performance.now();
  // 200,000 spaces after a minus sign took the old pattern about ten seconds; a 5 MB file could hold a cell of that size.
  assert.equal(parseSignedMinor(`-${' '.repeat(200_000)}5`), null);
  const csv = `Date,Description,Amount\n10/01/2026,SHOP,"-${' '.repeat(200_000)}x"\n10/02/2026,SHOP,5.00\n`;
  assert.deepEqual(parseStatementCsv(csv, { idPrefix: 'z', amountConvention: 'charges-positive' }).ok && parseStatementCsv(csv, { idPrefix: 'z', amountConvention: 'charges-positive' }), { ok: true, skipped: [{ row: 1, reason: 'bad-amount' }],
    rows: [line('z#2026-10-02|500|shop|1', '2026-10-02', 500, 'SHOP', 'purchase')] });
  assert.ok(performance.now() - started < 1000, 'both reads finished in well under a second');
  // The longest real amount still reads: padded, bracketed and with a currency sign.
  assert.equal(parseSignedMinor('  ( $ 999,999.99 )  '), -99_999_999);
});
