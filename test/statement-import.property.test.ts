import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_MONEY_MINOR, STATEMENT_LINE_KINDS, classifyStatementLine, isCalendarDate, parsePayPalActivityCsv, parseStatementCsv, parseStatementOfx,
  type ImportResult, type PayPalActivityRow, type StatementLine, compareText } from '../src/index';
import { OFX_ACCOUNT_ID, PAYPAL_STATUSES, PAYPAL_TYPES, PLAIN_CSV, genCsvStyle, genOfxStyle, genPayPalRows, genPayPalStyle, genStatementLines, mutate, paypalToCsv,
  randomBytesText, randomText, statementToCsv, statementToOfx, type CsvDefect, type CsvStyle, type GenStatementLine, type PayPalDefect } from './property-statement-text';
import { createRng, describeStats, forAll, heavyRunsFor, runsFor, type Rng } from './property-testing';

// Seeded generated tests for the three file readers (docs/TESTING_PLAN.md, P0-5). The writers in property-statement-text.ts know nothing about the
// readers: they write a statement or an activity file in some style and remember what is in it, so what comes back is checked against what was
// written. Damaged and random text is checked for the properties that must hold for any input at all. Replay one case with the command a failure prints.

const READ_BUDGET_MS = 1000; // A reader that needs longer than this on a few hundred kilobytes has a runaway pattern in it (linear reading takes milliseconds).
const FAILURE_TEXT = new Set([
  'This file is not valid CSV.',
  'The file needs a date column, a description column and an Amount column (or Debit and Credit columns).',
  'Say whether charges are positive or negative in this file; the Amount column does not say.',
  'This file is not an OFX or QFX statement.',
  'This OFX file could not be read.',
  'A PayPal activity file needs at least the Date, Gross and Transaction ID columns.',
]);
const SKIP_REASONS = new Set(['bad-date', 'bad-amount', 'missing-description', 'missing-id', 'both-debit-and-credit', 'not-a-transaction']);
const FAILURES = new Set(['unreadable', 'missing-columns', 'amount-convention-required', 'not-ofx']);
const CONTROL = /[\u0000-\u001f\u007f]/;
const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 200);
const keysOf = (value: object): string => Object.keys(value).sort(compareText).join(',');

// --- What every result must look like, whatever went in --------------------------------------------------------------------
const validMinor = (value: unknown, label: string): void => {
  assert.equal(typeof value, 'number', `${label} is a number`);
  assert.ok(Number.isSafeInteger(value), `${label} is a safe integer, got ${String(value)}`);
  assert.ok(Math.abs(value as number) <= MAX_MONEY_MINOR, `${label} is within the money limit, got ${String(value)}`);
  assert.ok(!Object.is(value, -0), `${label} is 0, not minus zero`);
};
const validDay = (value: unknown, label: string): void => {
  assert.equal(typeof value, 'string', `${label} is text`);
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(value as string) && isCalendarDate(value as string), `${label} is a calendar day, got ${String(value)}`);
};
const validText = (value: unknown, label: string, nullable: boolean): void => {
  if (nullable && value === null) return;
  assert.equal(typeof value, 'string', `${label} is text`);
  assert.ok((value as string).length >= 1 && (value as string).length <= 200, `${label} holds 1 to 200 characters`);
  assert.ok(!CONTROL.test(value as string), `${label} holds no control character`);
};
function checkStatementLine(line: StatementLine): void {
  assert.equal(keysOf(line), 'amountMinor,currency,descriptor,id,kind,pending,postedDate');
  validText(line.id, 'id', false); validDay(line.postedDate, 'postedDate'); validMinor(line.amountMinor, 'amountMinor');
  assert.notEqual(line.amountMinor, 0);
  validText(line.descriptor, 'descriptor', false);
  assert.ok((STATEMENT_LINE_KINDS as readonly string[]).includes(line.kind), `kind ${line.kind}`);
  assert.equal(typeof line.pending, 'boolean');
  assert.ok(line.currency === null || /^[A-Z]{3}$/.test(line.currency), `currency ${String(line.currency)}`);
}
function checkPayPalRow(row: PayPalActivityRow): void {
  assert.equal(keysOf(row), 'cardType,currency,date,feeMinor,grossMinor,itemTitle,kind,name,netMinor,paymentSource,referenceTxnId,status,time,transactionId,type');
  validText(row.transactionId, 'transactionId', false); validDay(row.date, 'date'); validMinor(row.grossMinor, 'grossMinor');
  for (const key of ['feeMinor', 'netMinor'] as const) if (row[key] !== null) validMinor(row[key], key);
  for (const key of ['referenceTxnId', 'time', 'name', 'itemTitle', 'type', 'currency', 'paymentSource', 'cardType'] as const) validText(row[key], key, true);
  assert.ok(['payment', 'refund', 'transfer', 'other'].includes(row.kind));
  assert.ok(['completed', 'pending', 'void', 'unknown'].includes(row.status));
}
/** The checks that hold for any input: the shape of the result, the numbers in it, and that a failure is a fixed sentence with nothing of the input. */
function checkResult<T>(result: ImportResult<T>, checkRow: (row: T) => void): void {
  assert.ok(result && typeof result === 'object' && typeof result.ok === 'boolean');
  if (!result.ok) {
    assert.equal(keysOf(result), 'detail,ok,reason');
    assert.ok(FAILURES.has(result.reason), `failure reason ${result.reason}`);
    assert.ok(FAILURE_TEXT.has(result.detail), 'a failure explains itself in one of the fixed sentences and never quotes the file');
    return;
  }
  assert.ok(Array.isArray(result.rows) && Array.isArray(result.skipped));
  result.rows.forEach(checkRow);
  const seen = new Set<number>(); let previous = 0;
  for (const skip of result.skipped) {
    assert.equal(keysOf(skip), 'reason,row', 'a skipped row is its number and a reason, nothing of the row');
    assert.ok(Number.isInteger(skip.row) && skip.row > previous, 'skipped rows are numbered from 1, in order, once each');
    assert.ok(SKIP_REASONS.has(skip.reason), `skip reason ${skip.reason}`);
    seen.add(skip.row); previous = skip.row;
  }
  assert.ok(previous <= result.rows.length + result.skipped.length, 'a skipped row number never exceeds the count of rows read');
  JSON.stringify(result); // A result must be storable.
  assert.deepEqual(JSON.parse(JSON.stringify(result.rows)), result.rows, 'rows survive a trip through JSON unchanged');
}
const timed = <T,>(label: string, read: () => T): T => {
  const start = performance.now();
  const out = read();
  const ms = performance.now() - start;
  assert.ok(ms < READ_BUDGET_MS, `${label} took ${ms.toFixed(0)} ms; a reader must stay linear in the size of the file`);
  return out;
};
const readsWell = <T,>(label: string, read: () => ImportResult<T>, checkRow: (row: T) => void): void => {
  const first = timed(label, read);
  checkResult(first, checkRow);
  assert.deepEqual(read(), first, `${label} gives the same result when read again`);
};
const readEverything = (text: string): void => {
  readsWell('statement CSV (charges positive, month first)', () => parseStatementCsv(text, { idPrefix: 'p', amountConvention: 'charges-positive' }), checkStatementLine);
  readsWell('statement CSV (charges negative, day first)', () => parseStatementCsv(text, { idPrefix: 'p', amountConvention: 'charges-negative', dateOrder: 'dmy' }), checkStatementLine);
  readsWell('statement CSV (no convention)', () => parseStatementCsv(text, { idPrefix: 'p' }), checkStatementLine);
  readsWell('statement OFX', () => parseStatementOfx(text, { idPrefix: 'p' }), checkStatementLine);
  readsWell('PayPal CSV', () => parsePayPalActivityCsv(text), checkPayPalRow);
};

// --- Inputs ------------------------------------------------------------------------------------------------------------------
const ODD_DESCRIPTORS = ['=HYPERLINK("http://example.invalid","x")', '+1+1 SHOP', '-2+3', '@SUM(1)', 'A,B "quoted" SHOP', 'two\nline SHOP', '  padded   SHOP  ', 'tab\there', `LONG ${'x'.repeat(250)}`];
const withOdd = (rng: Rng, lines: GenStatementLine[]): GenStatementLine[] => lines.map((l) => rng.chance(0.2) ? { ...l, descriptor: rng.pick(ODD_DESCRIPTORS) } : l);
const plantDefects = <D extends string>(rng: Rng, count: number, kinds: readonly D[]): Map<number, D> => {
  const map = new Map<number, D>();
  if (count === 0) return map;
  for (let i = rng.int(0, 3); i > 0; i--) map.set(rng.int(1, count), rng.pick(kinds));
  return map;
};
type StatementCase = { lines: GenStatementLine[]; style: CsvStyle; defects: Array<[number, CsvDefect]>; seed: number };
const genStatementCase = (rng: Rng): StatementCase => {
  const lines = withOdd(rng, genStatementLines(rng, { count: rng.int(0, 30) }));
  const style = genCsvStyle(rng, rng.chance(0.2) ? { dateFormat: 'dmy' } : {});
  const kinds: CsvDefect[] = style.convention === 'split' ? ['bad-date', 'missing-description', 'bad-amount', 'both-debit-and-credit'] : ['bad-date', 'missing-description', 'bad-amount'];
  return { lines, style, defects: [...plantDefects(rng, lines.length, kinds)], seed: rng.int(0, 2 ** 31) };
};
const optionsFor = (style: CsvStyle) => ({ idPrefix: 'card-x', ...(style.convention === 'split' ? {} : { amountConvention: style.convention }), ...(style.dateFormat === 'dmy' ? { dateOrder: 'dmy' as const } : {}) });

test('statement CSV: whatever the style (BOM, line endings, quoting, column order and names, date and amount forms, extra columns), the lines written are the lines read, and planted bad rows are skipped by number', (t) => {
  t.diagnostic(describeStats(forAll('statement CSV style invariance', genStatementCase, ({ lines, style, defects, seed }, rng) => {
    const defectMap = new Map(defects);
    const written = statementToCsv(lines, style, createRng(seed), defectMap);
    const result = parseStatementCsv(written.text, optionsFor(style));
    assert.ok(result.ok, 'a well-formed statement is read');
    if (!result.ok) return;
    // The oracle is the list written, in order. The kind comes from classifyStatementLine (tested on its own by hand-written cases).
    const expected = lines.flatMap((l, i) => defectMap.has(i + 1) ? [] : [{ postedDate: l.date, amountMinor: l.amountMinor, descriptor: collapse(l.descriptor),
      kind: classifyStatementLine(l.amountMinor, collapse(l.descriptor), l.type ?? ''), pending: false, currency: null }]);
    assert.deepEqual(result.rows.map(({ id: _id, ...rest }) => rest), expected, `columns: ${written.columns.join(' | ')}`);
    assert.deepEqual(result.skipped, [...defectMap].sort(([a], [b]) => a - b).map(([row, reason]) => ({ row, reason })));
    result.rows.forEach(checkStatementLine);
    // With a bank reference column the bank's ids are kept; without one, ids are made up and still unique.
    const ids = result.rows.map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length, 'line ids are unique');
    if (style.reference) assert.deepEqual(ids, lines.flatMap((l, i) => defectMap.has(i + 1) ? [] : [`card-x#${l.ref}`]));
    // Every style gives exactly what the plainest style gives for the same lines and the same defects.
    const plain: CsvStyle = { ...PLAIN_CSV, convention: style.convention, reference: style.reference, status: style.status, dateFormat: style.dateFormat === 'dmy' ? 'dmy' : 'iso' };
    const canonical = parseStatementCsv(statementToCsv(lines, plain, createRng(seed), defectMap).text, optionsFor(plain));
    assert.deepEqual(result, canonical, 'formatting alone changes nothing');
  })));
});

test('statement CSV and statement OFX of one statement read as the same lines, in SGML or XML, in any currency the file states', (t) => {
  t.diagnostic(describeStats(forAll('CSV and OFX of one statement', (rng) => {
    const lines = genStatementLines(rng, { count: rng.int(1, 25) });
    return { lines, csv: genCsvStyle(rng, { convention: rng.pick(['charges-positive', 'charges-negative', 'split'] as const), dateFormat: rng.pick(['iso', 'mdy', 'compact'] as const) }),
      ofx: genOfxStyle(rng, { currency: rng.pick(['USD', 'usd', 'EUR', 'GBP']) }), seed: rng.int(0, 2 ** 31) };
  }, ({ lines, csv, ofx, seed }) => {
    const csvText = statementToCsv(lines, csv, createRng(seed)).text;
    const ofxText = statementToOfx(lines, ofx);
    const fromCsv = parseStatementCsv(csvText, optionsFor(csv));
    const fromOfx = parseStatementOfx(ofxText, { idPrefix: 'card-x' });
    assert.ok(fromCsv.ok && fromOfx.ok);
    if (!fromCsv.ok || !fromOfx.ok) return;
    assert.deepEqual(fromCsv.skipped, []); assert.deepEqual(fromOfx.skipped, []);
    const currency = ofx.currency.toUpperCase();
    assert.deepEqual(fromOfx.rows, fromCsv.rows.map((row) => csv.reference ? { ...row, currency } : { ...row, id: fromOfx.rows[fromCsv.rows.indexOf(row)].id, currency }),
      'the OFX file reads as the CSV file does, with only the currency it states and the ids it names');
    const days = lines.map((l) => l.date).sort(compareText);
    assert.deepEqual(fromOfx.period, ofx.period ? { start: days[0], end: days[days.length - 1] } : undefined);
    assert.equal(Object.hasOwn(fromCsv, 'period'), false, 'a CSV states no period');
    assert.equal(JSON.stringify(fromOfx).includes(OFX_ACCOUNT_ID), false, 'the account number in the file never reaches a row');
  })));
});

test('PayPal activity CSV: optional columns that are absent or blank read as null, never zero; column order, BOM and line endings change nothing; planted bad rows are skipped by number', (t) => {
  t.diagnostic(describeStats(forAll('PayPal CSV optional columns', (rng) => {
    const rows = genPayPalRows(rng, rng.int(0, 25));
    return { rows, style: genPayPalStyle(rng), defects: [...plantDefects<PayPalDefect>(rng, rows.length, ['bad-date', 'bad-amount', 'missing-id'])], seed: rng.int(0, 2 ** 31) };
  }, ({ rows, style, defects, seed }) => {
    const defectMap = new Map(defects);
    const written = paypalToCsv(rows, style, createRng(seed), defectMap);
    const result = parsePayPalActivityCsv(written.text);
    assert.ok(result.ok);
    if (!result.ok) return;
    const has = (column: (typeof style.columns)[number]) => style.columns.includes(column);
    const expected: PayPalActivityRow[] = rows.flatMap((r, i) => defectMap.has(i + 1) ? [] : [{
      transactionId: r.transactionId, referenceTxnId: has('Reference Txn ID') ? r.referenceTxnId : null, date: r.date, time: has('Time') ? r.time : null,
      name: has('Name') ? r.name : null, itemTitle: has('Item Title') ? r.itemTitle : null, type: has('Type') ? r.type : null,
      kind: has('Type') && r.type !== null ? PAYPAL_TYPES.find((x) => x.text === r.type)!.kind : 'other',
      status: has('Status') && r.status !== null ? PAYPAL_STATUSES.find((x) => x.text === r.status)!.status : 'unknown',
      currency: has('Currency') && r.currency !== null ? r.currency.toUpperCase() : null, grossMinor: r.grossMinor,
      feeMinor: has('Fee') ? r.feeMinor : null, netMinor: has('Net') ? r.netMinor : null,
      paymentSource: has('Payment Source') ? r.paymentSource : null, cardType: has('Card Type') ? r.cardType : null }]);
    assert.deepEqual(result.rows, expected, `columns: ${written.columns.join(' | ')}`);
    assert.deepEqual(result.skipped, [...defectMap].sort(([a], [b]) => a - b).map(([row, reason]) => ({ row, reason })));
    result.rows.forEach(checkPayPalRow);
    const plain = paypalToCsv(rows, { ...style, bom: false, eol: '\n', shuffleColumns: false, quote: 'minimal', dateFormat: 'iso', extraColumns: 0, leadingLine: false }, createRng(seed), defectMap);
    assert.deepEqual(result, parsePayPalActivityCsv(plain.text), 'column order, BOM, line endings and quoting change nothing');
  })));
});

test('no reader throws, hangs or leaks on damaged files: truncated, wrong delimiter, BOM, CR or CRLF, quotes lost or unbalanced, huge cells, formula-looking cells, bad dates, other currencies, random text', (t) => {
  t.diagnostic(describeStats(forAll('readers on damaged input', (rng) => {
    const lines = genStatementLines(rng, { count: rng.int(1, 12) });
    const sources = [
      () => statementToCsv(lines, genCsvStyle(rng), rng).text,
      () => statementToOfx(lines, genOfxStyle(rng, { currency: rng.pick(['USD', 'EUR', '', 'US']) })),
      () => paypalToCsv(genPayPalRows(rng, rng.int(1, 12)), genPayPalStyle(rng), rng).text,
    ];
    switch (rng.int(0, 5)) {
      case 0: return randomText(rng, rng.int(0, 400));
      case 1: return randomBytesText(rng, rng.int(0, 400));
      case 2: return rng.pick(['', ' ', '\n', '﻿', ',', '"', '<OFX>', '<OFX></OFX>', 'Date,Gross,Transaction ID', 'Date,Description,Amount']);
      default: return mutate(rng, rng.pick(sources)());
    }
  }, (text) => readEverything(text), { runs: runsFor(400) })));
});

test('no reader leaks the text of the file into a failure or a skipped row: a canary in every cell of every kind of broken file never comes back out', (t) => {
  t.diagnostic(describeStats(forAll('canary never leaves in a failure', (rng) => {
    const canary = `zq${rng.int(100000, 999999)}canary`;
    const cells = (n: number) => Array.from({ length: n }, () => `${canary}${rng.int(0, 9)}`);
    const shapes = [
      () => `${cells(4).join(',')}\n${cells(4).join(',')}\n`, // no known columns
      () => `Date,Description,Amount\n"${canary} unterminated,5\n${canary}`, // broken quotes
      () => `Date,Description,Amount\n${canary},${canary},${canary}\n`, // every cell bad
      () => `Date,Gross,Transaction ID\n${canary},${canary},${canary}\n`, // every PayPal cell bad
      () => `<OFX><STMTTRN><DTPOSTED>${canary}<TRNAMT>${canary}<NAME>${canary}</STMTTRN>`, // OFX with bad fields, unclosed
      () => `<OFX>${canary}<<<${canary}>>>`, // OFX nonsense
      () => `${canary}\n${canary}`,
    ];
    return { canary, text: rng.pick(shapes)() };
  }, ({ canary, text }) => {
    const results = [parseStatementCsv(text, { idPrefix: 'p', amountConvention: 'charges-positive' }), parseStatementCsv(text, { idPrefix: 'p' }), parseStatementOfx(text, { idPrefix: 'p' }), parsePayPalActivityCsv(text)];
    for (const result of results) {
      if (!result.ok) assert.equal(JSON.stringify(result).includes(canary), false, 'a failure holds none of the input');
      else assert.equal(JSON.stringify(result.skipped).includes(canary), false, 'a skipped row holds none of the input');
    }
  })));
});

test('amount cells: runaway text (long runs of spaces, digits, brackets or separators) is refused quickly, and zero is 0 whichever way it is written', (t) => {
  t.diagnostic(describeStats(forAll('amount cells are read in linear time', (rng) => {
    const filler = rng.pick([' ', '0', '9', ',000', '(', '$', '.', ' $ ', '\t']);
    return { text: `${rng.pick(['', '-', '+', '(', '$', '-$'])}${filler.repeat(rng.int(30_000, 100_000) / Math.max(1, filler.length) | 0)}${rng.pick(['', 'x', '1', '.5', ')'])}`, zero: rng.pick(['0', '0.00', '-0.00', '(0.00)', '+0', '$0.00', '-$0']) };
  }, ({ text, zero }) => {
    const csv = `Date,Description,Amount\n10/01/2026,SHOP,${JSON.stringify(text)}\n`;
    const result = timed('amount cell', () => parseStatementCsv(csv, { idPrefix: 'p', amountConvention: 'charges-positive' }));
    checkResult(result, checkStatementLine);
    const paypal = parsePayPalActivityCsv(`Date,Gross,Transaction ID,Fee,Net\n10/01/2026,${zero},T1,${zero},${zero}\n`);
    assert.ok(paypal.ok);
    if (paypal.ok) { assert.equal(paypal.rows.length, 1); for (const key of ['grossMinor', 'feeMinor', 'netMinor'] as const) assert.ok(Object.is(paypal.rows[0][key], 0), `${zero} reads as 0 in ${key}`); }
  }, { runs: heavyRunsFor(300) })));
});

test('ten thousand rows: every row of a large statement or activity file is returned or skipped with a number and a reason, and the readers stay fast', (t) => {
  t.diagnostic(describeStats(forAll('ten thousand rows', (rng) => {
    const count = rng.pick([9_999, 10_000]);
    return { count, seed: rng.int(0, 2 ** 31), bad: Array.from({ length: rng.int(0, 5) }, () => rng.int(1, count)) };
  }, ({ count, seed, bad }) => {
    const rng = createRng(seed);
    const defects = new Map(bad.map((row) => [row, 'bad-amount'] as const));
    const lines = genStatementLines(rng, { count, amounts: [1250, 2500, 4218] });
    const expectedSkips = [...defects.keys()].sort((a, b) => a - b).map((row) => ({ row, reason: 'bad-amount' }));
    const csv = parseStatementCsv(statementToCsv(lines, genCsvStyle(rng, { convention: 'charges-positive' }), rng, defects).text, { idPrefix: 'big', amountConvention: 'charges-positive' });
    assert.ok(csv.ok);
    if (csv.ok) { assert.equal(csv.rows.length + csv.skipped.length, count); assert.deepEqual(csv.skipped, expectedSkips); }
    const ofx = parseStatementOfx(statementToOfx(lines, genOfxStyle(rng)), { idPrefix: 'big' });
    assert.ok(ofx.ok);
    if (ofx.ok) { assert.equal(ofx.rows.length + ofx.skipped.length, count); assert.deepEqual(ofx.skipped, []); }
    const paypalRows = genPayPalRows(rng, count);
    const paypal = parsePayPalActivityCsv(paypalToCsv(paypalRows, genPayPalStyle(rng), rng, new Map(bad.map((row) => [row, 'missing-id'] as const))).text);
    assert.ok(paypal.ok);
    if (paypal.ok) { assert.equal(paypal.rows.length + paypal.skipped.length, count); assert.deepEqual(paypal.skipped, expectedSkips.map(({ row }) => ({ row, reason: 'missing-id' }))); }
  }, { runs: heavyRunsFor(3) })));
});
