/**
 * Generators and writers of synthetic statement text for the property tests: card statements as CSV and OFX, PayPal Activity
 * Download as CSV, and mutations that damage them. Everything is invented (made-up merchants, amounts and ids); nothing here
 * reads a file or touches storage. The writers know nothing about the parsers, so what they write is the oracle for what the
 * parsers must return.
 */
import type { Rng } from './property-testing';
import { compareText } from '../src/index';

// --- Dates and money -------------------------------------------------------------------------------------------------------
export const addDays = (iso: string, days: number): string => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
const two = (n: number) => String(n).padStart(2, '0');
/** Whole cents as plain dollars text: 1230 becomes "12.30", -5 becomes "-0.05". */
export const dollars = (minor: number): string => `${minor < 0 ? '-' : ''}${Math.floor(Math.abs(minor) / 100)}.${two(Math.abs(minor) % 100)}`;

// --- Synthetic merchants ---------------------------------------------------------------------------------------------------
export type SyntheticMerchant = { host: string; name: string; text: string; code: string };
/** Three merchants that purchases are recorded for, then one that only ever appears on the statement. `code` is how PayPal truncates the name. */
export const MERCHANTS: readonly SyntheticMerchant[] = [
  { host: 'alpha-store.example', name: 'Alpha Store', text: 'ALPHA STORE', code: 'ALPHASTOR' },
  { host: 'beta-shop.example', name: 'Beta Shop', text: 'BETA SHOP', code: 'BETASHO' },
  { host: 'gamma-mart.example', name: 'Gamma Mart', text: 'GAMMA MART', code: 'GAMMAMA' },
  { host: 'delta-depot.example', name: 'Delta Depot', text: 'DELTA DEPOT', code: 'DELTADEP' },
];
export const directDescriptor = (rng: Rng, merchant: SyntheticMerchant): string =>
  rng.chance(0.5) ? `${merchant.text} ${String(rng.int(1, 9999)).padStart(4, '0')}` : `${merchant.text.replace(' ', '')} #${rng.int(1, 99)}`;
export const paypalDescriptor = (rng: Rng, merchant: SyntheticMerchant): string => `PAYPAL *${merchant.code} ${rng.int(1_000_000_000, 9_999_999_999)}`;

// --- Card statements ---------------------------------------------------------------------------------------------------------
export type GenStatementLine = {
  date: string;
  descriptor: string;
  /** Positive = a charge to the card, negative = a credit to the cardholder (the parsers' own convention). */
  amountMinor: number;
  /** A bank reference, unique in the file. */
  ref: string;
  /** The file's own type column, or null when it has none. */
  type: string | null;
  /** Which of MERCHANTS printed the line. Not written to any file; tests use it to build purchases that belong to the line. */
  merchant: number;
};
export type StatementOptions = { count: number; firstDay?: string; days?: number; amounts?: readonly number[]; refunds?: boolean };

export function genStatementLines(rng: Rng, options: StatementOptions): GenStatementLine[] {
  const first = options.firstDay ?? '2026-10-01';
  const amounts = options.amounts ?? [1250, 2500, 2500, 4218, 9900];
  return Array.from({ length: options.count }, (_, i) => {
    const merchantIndex = rng.int(0, MERCHANTS.length - 1);
    const merchant = MERCHANTS[merchantIndex];
    const credit = (options.refunds ?? true) && rng.chance(0.12);
    const magnitude = rng.chance(0.85) ? rng.pick(amounts) : rng.int(1, 250_000);
    return {
      date: addDays(first, rng.int(0, options.days ?? 40)),
      descriptor: rng.chance(0.25) ? paypalDescriptor(rng, merchant) : directDescriptor(rng, merchant),
      amountMinor: credit ? -magnitude : magnitude,
      ref: `R${String(i + 1).padStart(5, '0')}`,
      type: rng.chance(0.2) ? rng.pick(['Sale', 'Payment', 'Return']) : null,
      merchant: merchantIndex,
    };
  });
}

export type CsvStyle = {
  bom: boolean;
  eol: '\n' | '\r\n';
  finalNewline: boolean;
  quote: 'minimal' | 'all' | 'random';
  /** 'iso' 2026-10-09, 'mdy' 10/09/2026 or 10/9/2026, 'compact' 20261009, 'slash-ymd' 2026/10/09, 'dmy' 09/10/2026 (read with dateOrder dmy). */
  dateFormat: 'iso' | 'mdy' | 'compact' | 'slash-ymd' | 'dmy';
  convention: 'charges-positive' | 'charges-negative' | 'split';
  /** Write the amount with a dollar sign, thousands separators, a plus sign or brackets where the format allows it. */
  decorateAmounts: boolean;
  /** Whether the file has a bank reference column (and so keeps the bank's ids). */
  reference: boolean;
  status: boolean;
  /** Column positions are the writer's order shuffled by this seedless permutation. */
  shuffleColumns: boolean;
  extraColumns: number;
  leadingLines: number;
  blankLinesBetween: boolean;
  headerCase: 'plain' | 'upper' | 'spaced';
};
export const PLAIN_CSV: CsvStyle = { bom: false, eol: '\n', finalNewline: true, quote: 'minimal', dateFormat: 'iso', convention: 'charges-positive', decorateAmounts: false,
  reference: true, status: false, shuffleColumns: false, extraColumns: 0, leadingLines: 0, blankLinesBetween: false, headerCase: 'plain' };
export const genCsvStyle = (rng: Rng, over: Partial<CsvStyle> = {}): CsvStyle => ({
  bom: rng.chance(0.3), eol: rng.pick(['\n', '\r\n'] as const), finalNewline: rng.chance(0.7), quote: rng.pick(['minimal', 'all', 'random'] as const),
  dateFormat: rng.pick(['iso', 'mdy', 'compact', 'slash-ymd'] as const), convention: rng.pick(['charges-positive', 'charges-negative', 'split'] as const),
  decorateAmounts: rng.chance(0.5), reference: rng.chance(0.7), status: rng.chance(0.3), shuffleColumns: rng.chance(0.6), extraColumns: rng.int(0, 2),
  leadingLines: rng.int(0, 3), blankLinesBetween: rng.chance(0.3), headerCase: rng.pick(['plain', 'upper', 'spaced'] as const), ...over });

const formatDate = (iso: string, format: CsvStyle['dateFormat'], rng: Rng): string => {
  const [y, m, d] = iso.split('-');
  switch (format) {
    case 'iso': return iso;
    case 'compact': return `${y}${m}${d}`;
    case 'slash-ymd': return `${y}/${m}/${d}`;
    case 'dmy': return `${d}/${m}/${y}`;
    case 'mdy': return rng.chance(0.5) ? `${m}/${d}/${y}` : `${Number(m)}/${Number(d)}/${y}`;
    default: { const unreachable: never = format; throw new Error(`Unknown date format ${String(unreachable)}`); }
  }
};
/** One amount cell. `negative` text uses a minus sign or brackets; large values get thousands separators. */
const formatAmount = (minor: number, decorate: boolean, rng: Rng): string => {
  const abs = Math.abs(minor);
  const plain = dollars(abs);
  if (!decorate) return minor < 0 ? `-${plain}` : plain;
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const text = `${rng.chance(0.5) ? '$' : ''}${whole}.${two(abs % 100)}`;
  if (minor < 0) return rng.chance(0.5) ? `-${text}` : `(${text})`;
  return rng.chance(0.15) ? `+${text}` : text;
};
/** Writes one cell, quoting it when it must be (or when the style says so). */
const cell = (value: string, style: CsvStyle, rng: Rng): string => {
  const needs = /[",\r\n]/.test(value) || value !== value.trim();
  if (needs || style.quote === 'all' || (style.quote === 'random' && rng.chance(0.5))) return `"${value.replace(/"/g, '""')}"`;
  return value;
};
const HEADERS = {
  date: ['Date', 'Posted Date', 'Transaction Date', 'Post Date', 'Posting Date'],
  description: ['Description', 'Merchant', 'Payee', 'Details', 'Memo'],
} as const;
const styledHeader = (name: string, style: CsvStyle, rng: Rng): string =>
  style.headerCase === 'upper' ? name.toUpperCase() : style.headerCase === 'spaced' ? `  ${name.replace(' ', rng.chance(0.5) ? '  ' : ' ')} ` : name;

/**
 * Writes a statement as CSV. `defects` plants one broken cell per listed data row (1-based): the parser must skip exactly those rows, with the
 * reason that defect names. The result carries the column order used so a test can show it did not matter.
 */
export type CsvDefect = 'bad-date' | 'missing-description' | 'bad-amount' | 'both-debit-and-credit';
export function statementToCsv(lines: readonly GenStatementLine[], style: CsvStyle, rng: Rng, defects: ReadonlyMap<number, CsvDefect> = new Map()): { text: string; columns: string[] } {
  type Col = { header: string; value: (line: GenStatementLine, row: number) => string };
  const dateHeader = rng.pick(HEADERS.date); const descHeader = rng.pick(HEADERS.description);
  const split = style.convention === 'split';
  const sign = style.convention === 'charges-negative' ? -1 : 1;
  const cols: Col[] = [
    { header: dateHeader, value: (l, row) => defects.get(row) === 'bad-date' ? rng.pick(['13/45/2026', '2026-02-30', 'not a date', '=TODAY()', '']) : formatDate(l.date, style.dateFormat, rng) },
    { header: descHeader, value: (l, row) => defects.get(row) === 'missing-description' ? rng.pick(['', '   ', '\n']) : l.descriptor },
  ];
  if (!split) cols.push({ header: 'Amount', value: (l, row) => defects.get(row) === 'bad-amount' ? rng.pick(['abc', '0.00', '=1+1', '12.345', '1e3', '$', '--5', '99999999999999999999.99']) : formatAmount(sign * l.amountMinor, style.decorateAmounts, rng) });
  else {
    const money = (l: GenStatementLine, row: number, debit: boolean) => {
      const defect = defects.get(row);
      if (defect === 'both-debit-and-credit') return '1.00';
      if (defect === 'bad-amount') return debit ? rng.pick(['abc', '0.00', '=1+1']) : '';
      const isDebit = l.amountMinor > 0;
      if (isDebit !== debit) return '';
      return formatAmount(Math.abs(l.amountMinor), style.decorateAmounts, rng);
    };
    cols.push({ header: 'Debit', value: (l, row) => money(l, row, true) }, { header: 'Credit', value: (l, row) => money(l, row, false) });
  }
  if (style.reference) cols.push({ header: 'Reference', value: (l) => l.ref });
  if (lines.some((l) => l.type !== null)) cols.push({ header: 'Type', value: (l) => l.type ?? '' });
  if (style.status) cols.push({ header: 'Status', value: () => 'Posted' });
  // Extra columns carry names the parser does not know (none of them is a synonym of a column it reads).
  ['Category', 'Card Last Four', 'Notes'].slice(0, style.extraColumns).forEach((header, i) => cols.push({ header, value: (_l, row) => `extra ${i} row ${row}` }));
  const ordered = style.shuffleColumns ? rng.shuffle(cols) : cols;
  const out: string[] = [];
  for (let i = 0; i < style.leadingLines; i++) out.push(['Account statement (synthetic)', 'Generated for testing', 'Card ending 0000 (synthetic)'][i]!);
  out.push(ordered.map((c) => cell(styledHeader(c.header, style, rng), style, rng)).join(','));
  lines.forEach((line, index) => {
    if (style.blankLinesBetween && rng.chance(0.2)) out.push('');
    out.push(ordered.map((c) => cell(c.value(line, index + 1), style, rng)).join(','));
  });
  const body = out.join(style.eol) + (style.finalNewline ? style.eol : '');
  return { text: (style.bom ? '﻿' : '') + body, columns: ordered.map((c) => c.header) };
}

export type OfxStyle = { sgml: boolean; currency: string; period: boolean; longDates: boolean };
export const genOfxStyle = (rng: Rng, over: Partial<OfxStyle> = {}): OfxStyle => ({ sgml: rng.chance(0.6), currency: 'USD', period: rng.chance(0.7), longDates: rng.chance(0.5), ...over });
export const OFX_ACCOUNT_ID = 'ACCT-SYNTHETIC-7731';
/** Writes a statement as OFX, charges negative as the format has it. Descriptors must not hold `<` or `&`. */
export function statementToOfx(lines: readonly GenStatementLine[], style: OfxStyle): string {
  const compact = (iso: string) => iso.replace(/-/g, '') + (style.longDates ? '120000.000[0:GMT]' : '');
  const tag = (name: string, value: string) => style.sgml ? `<${name}>${value}` : `<${name}>${value}</${name}>`;
  const dates = lines.map((l) => l.date).sort(compareText);
  const rows = lines.map((l) => `<STMTTRN>${tag('TRNTYPE', l.type === 'Payment' ? 'PAYMENT' : l.amountMinor > 0 ? 'DEBIT' : 'CREDIT')}${tag('DTPOSTED', compact(l.date))}`
    + `${tag('TRNAMT', dollars(-l.amountMinor))}${tag('FITID', l.ref)}${tag('NAME', l.descriptor)}</STMTTRN>`);
  const period = style.period && dates.length > 0 ? `${tag('DTSTART', compact(dates[0]))}${tag('DTEND', compact(dates[dates.length - 1]))}\n` : '';
  const body = `<OFX>\n<CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS>\n${tag('CURDEF', style.currency)}\n<CCACCTFROM>${tag('ACCTID', OFX_ACCOUNT_ID)}</CCACCTFROM>\n<BANKTRANLIST>\n${period}${rows.join('\n')}\n</BANKTRANLIST>\n</CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1>\n</OFX>\n`;
  return style.sgml ? `OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nSECURITY:NONE\nENCODING:USASCII\nCHARSET:1252\nCOMPRESSION:NONE\nOLDFILEUID:NONE\nNEWFILEUID:NONE\n\n${body}`
    : `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

// --- PayPal Activity Download -----------------------------------------------------------------------------------------------
export type GenPayPalRow = {
  date: string; transactionId: string; grossMinor: number;
  time: string | null; name: string | null; itemTitle: string | null; type: string | null; status: string | null; currency: string | null;
  feeMinor: number | null; netMinor: number | null; referenceTxnId: string | null; paymentSource: string | null; cardType: string | null;
};
export const PAYPAL_TYPES: ReadonlyArray<{ text: string; kind: 'payment' | 'refund' | 'transfer' | 'other' }> = [
  { text: 'Express Checkout Payment', kind: 'payment' }, { text: 'Website Payment', kind: 'payment' }, { text: 'Payment Refund', kind: 'refund' },
  { text: 'General Withdrawal', kind: 'transfer' }, { text: 'Bank Deposit to PP Account', kind: 'transfer' }, { text: 'Payment Hold', kind: 'other' },
];
export const PAYPAL_STATUSES: ReadonlyArray<{ text: string; status: 'completed' | 'pending' | 'void' | 'unknown' }> = [
  { text: 'Completed', status: 'completed' }, { text: 'Pending', status: 'pending' }, { text: 'Denied', status: 'void' }, { text: 'Canceled', status: 'void' }, { text: 'Placed', status: 'unknown' },
];
/** Every optional column of the activity file, as the parser reads it. */
export const PAYPAL_OPTIONAL = ['Time', 'Name', 'Item Title', 'Type', 'Status', 'Currency', 'Fee', 'Net', 'Reference Txn ID', 'Payment Source', 'Card Type'] as const;
export type PayPalOptional = typeof PAYPAL_OPTIONAL[number];

export function genPayPalRows(rng: Rng, count: number): GenPayPalRow[] {
  const maybe = <T,>(value: T, p = 0.8): T | null => rng.chance(p) ? value : null;
  return Array.from({ length: count }, (_, i) => {
    const merchant = rng.pick(MERCHANTS);
    const gross = -(rng.chance(0.8) ? rng.pick([1250, 2500, 4218, 9900]) : rng.int(1, 250_000)) * (rng.chance(0.15) ? -1 : 1);
    return {
      date: addDays('2026-10-01', rng.int(0, 40)), transactionId: `TXN-${String(i + 1).padStart(5, '0')}`, grossMinor: gross,
      time: maybe(`${two(rng.int(0, 23))}:${two(rng.int(0, 59))}:${two(rng.int(0, 59))}`), name: maybe(merchant.name), itemTitle: maybe(`${merchant.name} item ${i} (synthetic)`, 0.5),
      type: maybe(rng.pick(PAYPAL_TYPES).text, 0.9), status: maybe(rng.pick(PAYPAL_STATUSES).text, 0.9), currency: maybe(rng.pick(['USD', 'USD', 'usd', 'EUR'])),
      feeMinor: maybe(0 - rng.int(0, 300)), netMinor: maybe(gross), referenceTxnId: maybe(`TXN-${String(rng.int(1, count)).padStart(5, '0')}`, 0.2),
      paymentSource: maybe(rng.pick(['Credit Card', 'PayPal Balance']), 0.4), cardType: maybe(rng.pick(['VISA', 'MASTERCARD']), 0.3),
    };
  });
}
export type PayPalCsvStyle = { bom: boolean; eol: '\n' | '\r\n'; columns: readonly PayPalOptional[]; shuffleColumns: boolean; quote: CsvStyle['quote']; dateFormat: CsvStyle['dateFormat']; extraColumns: number; leadingLine: boolean };
export const genPayPalStyle = (rng: Rng, over: Partial<PayPalCsvStyle> = {}): PayPalCsvStyle => ({
  bom: rng.chance(0.3), eol: rng.pick(['\n', '\r\n'] as const), columns: PAYPAL_OPTIONAL.filter(() => rng.chance(0.55)), shuffleColumns: rng.chance(0.6),
  quote: rng.pick(['minimal', 'all', 'random'] as const), dateFormat: rng.pick(['iso', 'mdy', 'compact', 'slash-ymd'] as const), extraColumns: rng.int(0, 2), leadingLine: rng.chance(0.3), ...over });

export type PayPalDefect = 'bad-date' | 'bad-amount' | 'missing-id';
export function paypalToCsv(rows: readonly GenPayPalRow[], style: PayPalCsvStyle, rng: Rng, defects: ReadonlyMap<number, PayPalDefect> = new Map()): { text: string; columns: string[] } {
  const csvStyle = { ...PLAIN_CSV, quote: style.quote } as CsvStyle;
  const value = (r: GenPayPalRow, column: PayPalOptional): string => {
    switch (column) {
      case 'Time': return r.time ?? ''; case 'Name': return r.name ?? ''; case 'Item Title': return r.itemTitle ?? ''; case 'Type': return r.type ?? ''; case 'Status': return r.status ?? '';
      case 'Currency': return r.currency ?? ''; case 'Fee': return r.feeMinor === null ? '' : dollars(r.feeMinor); case 'Net': return r.netMinor === null ? '' : dollars(r.netMinor);
      case 'Reference Txn ID': return r.referenceTxnId ?? ''; case 'Payment Source': return r.paymentSource ?? ''; case 'Card Type': return r.cardType ?? '';
      default: { const unreachable: never = column; throw new Error(`Unknown PayPal column ${String(unreachable)}`); }
    }
  };
  type Col = { header: string; get: (r: GenPayPalRow, row: number) => string };
  const cols: Col[] = [
    { header: 'Date', get: (r, row) => defects.get(row) === 'bad-date' ? rng.pick(['13/45/2026', '2026-02-30', 'soon', '=TODAY()', '']) : formatDate(r.date, style.dateFormat, rng) },
    { header: 'Gross', get: (r, row) => defects.get(row) === 'bad-amount' ? rng.pick(['abc', '', '=1+1', '12.345', '99999999999999999999.99']) : dollars(r.grossMinor) },
    { header: 'Transaction ID', get: (r, row) => defects.get(row) === 'missing-id' ? rng.pick(['', '   ']) : r.transactionId },
    ...style.columns.map((column): Col => ({ header: column, get: (r) => value(r, column) })),
  ];
  ['Balance Impact', 'Shipping Address'].slice(0, style.extraColumns).forEach((header, i) => cols.push({ header, get: (_r, row) => `extra ${i} row ${row}` }));
  const ordered = style.shuffleColumns ? rng.shuffle(cols) : cols;
  const out = [...(style.leadingLine ? ['PayPal activity (synthetic)'] : []), ordered.map((c) => cell(c.header, csvStyle, rng)).join(','),
    ...rows.map((r, i) => ordered.map((c) => cell(c.get(r, i + 1), csvStyle, rng)).join(','))];
  return { text: (style.bom ? '﻿' : '') + out.join(style.eol) + style.eol, columns: ordered.map((c) => c.header) };
}

// --- Damage ---------------------------------------------------------------------------------------------------------------
/** A string of random characters drawn from an alphabet that stresses CSV, SGML and number readers. */
export function randomText(rng: Rng, length: number): string {
  const alphabet = ['a', 'B', '7', '0', ' ', ',', ';', '\t', '"', "'", '\n', '\r', '<', '>', '/', '&', '=', '+', '-', '@', '*', '#', '$', '(', ')', '.', '\u0000', '\u001f', '\u007f', '﻿', 'é', '‮', '٣', '😀', '\ud83d', '\ude00'];
  return Array.from({ length }, () => rng.pick(alphabet)).join('');
}
export function randomBytesText(rng: Rng, length: number): string {
  return Buffer.from(Array.from({ length }, () => rng.int(0, 255))).toString('utf8');
}
const FORMULAS = ['=1+1', '+SUM(A1:A2)', '-2+3', '@SUM(1)', '=cmd|\' /C calc\'!A0', '=HYPERLINK("http://example.invalid","x")', '\t=1', '\r=1'];
/** Damages valid statement text the way real files go wrong. Several mutations may stack. */
export function mutate(rng: Rng, text: string): string {
  let out = text;
  const steps = rng.int(1, 3);
  for (let i = 0; i < steps; i++) {
    const at = out.length === 0 ? 0 : rng.int(0, out.length - 1);
    switch (rng.int(0, 13)) {
      case 0: out = out.slice(0, at); break; // truncated file
      case 1: out = out.slice(0, at) + out.slice(at + rng.int(1, 40)); break; // a piece missing
      case 2: out = out.slice(0, at) + randomText(rng, rng.int(1, 12)) + out.slice(at); break;
      case 3: out = out.replace(/,/g, rng.pick([';', '\t', '|'])); break; // wrong delimiter
      case 4: out = out.replace(/\r?\n/g, rng.pick(['\r', '\r\n', '\n\n', '\n\r'])); break; // other line endings
      case 5: out = `﻿${out}`; break;
      case 6: out = out.slice(0, at) + rng.pick(FORMULAS) + out.slice(at); break; // formula-looking cells
      case 7: out = out.slice(0, at) + 'X'.repeat(rng.pick([300, 5_000, 120_000])) + out.slice(at); break; // a huge cell
      case 8: out = out.replace(/\d/g, (d) => rng.chance(0.2) ? '٣' : d); break; // non-ASCII digits
      case 9: out = out.replace(/"/g, ''); break; // quotes lost
      case 10: out = out.slice(0, at) + '"' + out.slice(at); break; // an unbalanced quote
      case 11: out = out.split('\n').slice(rng.int(0, 2)).join('\n'); break; // the header or first lines gone
      case 12: out = out.replace(/(\d{4})-(\d{2})-(\d{2})/g, (_m, y, mo, d) => rng.chance(0.3) ? `${y}-${mo}-${rng.pick(['31', '00', '99'])}` : `${y}-${mo}-${d}`); break; // invalid dates
      case 13: out = out.replace(/USD|EUR/g, () => rng.pick(['EUR', 'GBP', 'XXX', '', 'USDX'])); break; // other currencies
      default: break; // rng.int(0, 13) never lands here
    }
  }
  return out;
}
