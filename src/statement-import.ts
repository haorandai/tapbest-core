// `csv-parse/sync` needs a global Node `Buffer`; the package's own browser build carries a small polyfill instead, so it
// also runs inside the extension and the iPhone app. `ofx-js` is plain JavaScript with no dependencies.
import { parse as parseCsvSync } from 'csv-parse/browser/esm/sync';
import { parseSync as parseOfxSync } from 'ofx-js';
import { MAX_MONEY_MINOR, isCalendarDate } from './decision-primitives';

/**
 * Parsers for the files a shopper downloads: a card statement (CSV or OFX/QFX) and a PayPal Activity Download CSV.
 * Platform-free and pure: they take the file's text and return rows. Nothing is stored or sent from here, and parse
 * results never copy raw file content into error messages. Amounts are integer cents.
 *
 * Statement lines use one sign everywhere: positive = a charge to the card, negative = a credit to the cardholder
 * (refund, payment, reward). OFX files state charges as negative, so the OFX reader flips them. A CSV with a single
 * Amount column says nothing about its own convention, so the caller must say which one it uses.
 */

// --- Shared helpers -------------------------------------------------------------------------------------------------------
export type DateOrder = 'mdy' | 'dmy';
export type SkipReason = 'bad-date' | 'bad-amount' | 'missing-description' | 'missing-id' | 'both-debit-and-credit' | 'not-a-transaction';
export type SkippedRow = { row: number; reason: SkipReason };
export type ImportFailure = 'unreadable' | 'missing-columns' | 'amount-convention-required' | 'not-ofx';
/** The dates an OFX statement states for itself, both ends included. */
export type StatementDates = { start: string; end: string };
export type ImportResult<T> =
  | { ok: true; rows: T[]; skipped: SkippedRow[]; period?: StatementDates }
  | { ok: false; reason: ImportFailure; detail: string };
const fail = (reason: ImportFailure, detail: string): { ok: false; reason: ImportFailure; detail: string } => ({ ok: false, reason, detail });

/** Dates become YYYY-MM-DD. Slashed dates are read in the stated order and never swapped; one that is not a real calendar day in that order is rejected. */
export function parseImportDate(text: string, order: DateOrder = 'mdy'): string | null {
  const value = text.trim();
  let year: string; let month: string; let day: string;
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(value);
  if (m) [, year, month, day] = m;
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(value))) { [, month, day, year] = order === 'mdy' ? m : [m[0], m[2], m[1], m[3]]; }
  else if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(value))) [, year, month, day] = m;
  else return null;
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return isCalendarDate(iso) ? iso : null;
}

/** `(-$ 999,999.99)` is 15 characters; 40 leaves room for padding and still keeps a runaway cell out of the pattern. */
const MAX_AMOUNT_TEXT = 40;
/**
 * Signed dollars text to integer cents: `-12.30`, `$1,234.50`, `(12.00)`. Fractions of a cent, other symbols and huge values are rejected, and
 * zero is always `0`, never minus zero. Text longer than any amount that fits the money limit is refused before the pattern runs: the pattern
 * backtracks in quadratic time on a long run of spaces, and a file may put a megabyte of them in one cell.
 */
export function parseSignedMinor(text: string): number | null {
  let value = text.trim();
  if (value === '' || value.length > MAX_AMOUNT_TEXT) return null;
  let negative = false;
  if (/^\(.*\)$/.test(value)) { negative = true; value = value.slice(1, -1).trim(); }
  const m = /^([+-])?\s*\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!m) return null;
  const whole = m[2].replace(/,/g, '');
  const minor = Number(whole) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(minor) || minor > MAX_MONEY_MINOR) return null;
  if (m[1] === '-') negative = !negative;
  return negative && minor !== 0 ? -minor : minor;
}

const cleanText = (value: unknown, max = 200): string =>
  String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const norm = (header: string) => header.replace(/^﻿/, '').trim().toLowerCase().replace(/\s+/g, ' ');
const firstColumn = (headers: string[], names: readonly string[]): number => {
  for (const name of names) { const at = headers.indexOf(name); if (at >= 0) return at; }
  return -1;
};
const readCsv = (content: string): string[][] | null => {
  try { return parseCsvSync(content, { bom: true, relax_column_count: true, skip_empty_lines: true, trim: true }) as string[][]; }
  catch { return null; }
};

// --- Card statements -------------------------------------------------------------------------------------------------------
export const STATEMENT_LINE_KINDS = ['purchase', 'refund', 'payment', 'transfer', 'fee', 'reward-credit'] as const;
/** purchase/refund can be matched to a purchase record; the rest are card payments, transfers, fees and reward credits. */
export type StatementLineKind = typeof STATEMENT_LINE_KINDS[number];
export type StatementLine = {
  /** `<idPrefix>#<bank's transaction id>` when the line has a unique one; otherwise a stable id built from date, amount and text. */
  id: string;
  postedDate: string;
  /** Positive = charge to the card, negative = credit to the cardholder. */
  amountMinor: number;
  /** The merchant text the bank printed, cleaned of control characters and capped at 200 characters. */
  descriptor: string;
  kind: StatementLineKind;
  pending: boolean;
  /** Null when the file does not say. The matcher only uses USD lines. */
  currency: string | null;
};
export type AmountConvention = 'charges-positive' | 'charges-negative';
export type StatementCsvOptions = { idPrefix: string; amountConvention?: AmountConvention; dateOrder?: DateOrder };
export type StatementOfxOptions = { idPrefix: string };

const PAYMENT_TEXT = /\b(autopay|auto pay|payment thank you|thank you for your payment|online payment|mobile payment|payment received)\b|^payment\b/i;
const TRANSFER_TEXT = /\b(transfer|xfer)\b/i;
const FEE_TEXT = /\b(interest charge|finance charge|annual fee|late fee|membership fee|foreign transaction fee)\b/i;
const REWARD_TEXT = /\b(cash ?back|rewards?( redemption| credit)?|statement credit)\b/i;
/** Decides what a line is from its sign, the file's own type column (if any) and its text. */
export function classifyStatementLine(amountMinor: number, descriptor: string, typeHint: string): StatementLineKind {
  const type = typeHint.trim().toLowerCase();
  if (/^(xfer|transfer)$/.test(type) || TRANSFER_TEXT.test(descriptor)) return 'transfer';
  if (/^(fee|srvchg|int|interest)$/.test(type) || FEE_TEXT.test(descriptor)) return 'fee';
  if (amountMinor < 0) {
    if (/^(payment|pmt|pymt)$/.test(type) || PAYMENT_TEXT.test(descriptor)) return 'payment';
    if (/^(reward|rewards|cashback|cash back)$/.test(type) || REWARD_TEXT.test(descriptor)) return 'reward-credit';
    return 'refund';
  }
  return 'purchase';
}

type Draft = Omit<StatementLine, 'id'> & { nativeId: string };
const compactForId = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24);
/**
 * A line keeps its bank-assigned id when it has one that is unique in the file; otherwise it gets a stable id built from
 * date, amount and text plus an occurrence counter. The prefix names the card account, not the file, so two exports of
 * the same card produce the same id for the same line and a re-import is recognised.
 */
function finishLines(drafts: Draft[], idPrefix: string): StatementLine[] {
  const counts = new Map<string, number>();
  for (const d of drafts) counts.set(d.nativeId, (counts.get(d.nativeId) ?? 0) + 1);
  const seen = new Map<string, number>();
  return drafts.map(({ nativeId, ...line }) => {
    if (nativeId !== '' && counts.get(nativeId) === 1) return { id: `${idPrefix}#${nativeId}`, ...line };
    const key = `${line.postedDate}|${line.amountMinor}|${compactForId(line.descriptor)}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return { id: `${idPrefix}#${key}|${n}`, ...line };
  });
}

const DATE_NAMES = ['posted date', 'post date', 'posting date', 'date', 'transaction date', 'trans date'] as const;
const DESCRIPTION_NAMES = ['description', 'merchant', 'name', 'payee', 'details', 'memo'] as const;
const TYPE_NAMES = ['type', 'transaction type'] as const;
const STATUS_NAMES = ['status', 'state'] as const;
const REFERENCE_NAMES = ['reference', 'reference number', 'reference id', 'transaction id', 'fitid', 'id'] as const;

export function parseStatementCsv(content: string, options: StatementCsvOptions): ImportResult<StatementLine> {
  const table = readCsv(content);
  if (!table) return fail('unreadable', 'This file is not valid CSV.');
  let headerAt = -1; let h: string[] = [];
  for (let i = 0; i < Math.min(table.length, 25) && headerAt < 0; i++) {
    const cells = table[i].map(norm);
    const hasMoney = cells.includes('amount') || (cells.includes('debit') && cells.includes('credit'));
    if (firstColumn(cells, DATE_NAMES) >= 0 && firstColumn(cells, DESCRIPTION_NAMES) >= 0 && hasMoney) { headerAt = i; h = cells; }
  }
  if (headerAt < 0) return fail('missing-columns', 'The file needs a date column, a description column and an Amount column (or Debit and Credit columns).');
  const date = firstColumn(h, DATE_NAMES); const desc = firstColumn(h, DESCRIPTION_NAMES);
  const amount = h.indexOf('amount'); const debit = h.indexOf('debit'); const credit = h.indexOf('credit');
  const useSplit = amount < 0;
  if (!useSplit && options.amountConvention === undefined) {
    return fail('amount-convention-required', 'Say whether charges are positive or negative in this file; the Amount column does not say.');
  }
  const type = firstColumn(h, TYPE_NAMES); const status = firstColumn(h, STATUS_NAMES); const ref = firstColumn(h, REFERENCE_NAMES);
  const drafts: Draft[] = []; const skipped: SkippedRow[] = [];
  table.slice(headerAt + 1).forEach((cells, index) => {
    const row = index + 1;
    const postedDate = parseImportDate(cells[date] ?? '', options.dateOrder);
    if (!postedDate) return void skipped.push({ row, reason: 'bad-date' });
    const descriptor = cleanText(cells[desc]);
    if (!descriptor) return void skipped.push({ row, reason: 'missing-description' });
    let amountMinor: number | null;
    if (!useSplit) {
      amountMinor = parseSignedMinor(cells[amount] ?? '');
      if (amountMinor !== null && options.amountConvention === 'charges-negative') amountMinor = -amountMinor;
    } else {
      const d = (cells[debit] ?? '').trim(); const c = (cells[credit] ?? '').trim();
      if (d !== '' && c !== '') return void skipped.push({ row, reason: 'both-debit-and-credit' });
      const value = parseSignedMinor(d !== '' ? d : c);
      amountMinor = value === null ? null : (d !== '' ? Math.abs(value) : -Math.abs(value));
    }
    if (amountMinor === null || amountMinor === 0) return void skipped.push({ row, reason: 'bad-amount' });
    const typeHint = type >= 0 ? cells[type] ?? '' : '';
    drafts.push({ postedDate, amountMinor, descriptor, kind: classifyStatementLine(amountMinor, descriptor, typeHint),
      pending: status >= 0 && /pend/i.test(cells[status] ?? ''), currency: null, nativeId: ref >= 0 ? cleanText(cells[ref], 80) : '' });
  });
  return { ok: true, rows: finishLines(drafts, options.idPrefix), skipped };
}

type Tree = Record<string, unknown>;
const isTree = (value: unknown): value is Tree => !!value && typeof value === 'object' && !Array.isArray(value);
/** Every value stored under `name`, wherever it sits (credit card and bank statements nest it differently); single entries become one-item lists. */
function collectAll(node: unknown, name: string, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) node.forEach((child) => collectAll(child, name, out));
  else if (isTree(node)) for (const [key, value] of Object.entries(node)) {
    if (key === name) (Array.isArray(value) ? value : [value]).forEach((v) => out.push(v));
    else collectAll(value, name, out);
  }
  return out;
}
const text = (value: unknown): string => typeof value === 'string' ? value : '';

export function parseStatementOfx(content: string, options: StatementOfxOptions): ImportResult<StatementLine> {
  if (!content.includes('<OFX>')) return fail('not-ofx', 'This file is not an OFX or QFX statement.');
  let parsed: { OFX: Record<string, unknown> };
  try { parsed = parseOfxSync(content); } catch { return fail('unreadable', 'This OFX file could not be read.'); }
  const currency = collectAll(parsed.OFX, 'CURDEF').map(text).find((c) => /^[A-Za-z]{3}$/.test(c.trim()));
  const drafts: Draft[] = []; const skipped: SkippedRow[] = [];
  collectAll(parsed.OFX, 'STMTTRN').forEach((entry, index) => {
    const row = index + 1;
    if (!isTree(entry)) return void skipped.push({ row, reason: 'not-a-transaction' });
    const postedDate = parseImportDate(text(entry.DTPOSTED).slice(0, 8));
    if (!postedDate) return void skipped.push({ row, reason: 'bad-date' });
    const raw = parseSignedMinor(text(entry.TRNAMT));
    if (raw === null || raw === 0) return void skipped.push({ row, reason: 'bad-amount' });
    const descriptor = cleanText(text(entry.NAME) || text(entry.MEMO));
    if (!descriptor) return void skipped.push({ row, reason: 'missing-description' });
    const amountMinor = -raw; // OFX states charges as negative.
    drafts.push({ postedDate, amountMinor, descriptor, kind: classifyStatementLine(amountMinor, descriptor, text(entry.TRNTYPE)),
      pending: false, currency: currency ? currency.trim().toUpperCase() : null, nativeId: cleanText(text(entry.FITID), 80) });
  });
  const period = statedPeriod(parsed.OFX);
  return { ok: true, rows: finishLines(drafts, options.idPrefix), skipped, ...(period ? { period } : {}) };
}

/** The statement's own dates (DTSTART and DTEND), only when the file states exactly one of each, as real days in order. */
function statedPeriod(root: unknown): StatementDates | null {
  const days = (name: string) => collectAll(root, name).map((v) => parseImportDate(text(v).trim().slice(0, 8)));
  const starts = days('DTSTART'); const ends = days('DTEND');
  if (starts.length !== 1 || ends.length !== 1 || !starts[0] || !ends[0] || starts[0] > ends[0]) return null;
  return { start: starts[0], end: ends[0] };
}

// --- PayPal Activity Download ----------------------------------------------------------------------------------------------
export type PayPalRowKind = 'payment' | 'refund' | 'transfer' | 'other';
export type PayPalRowStatus = 'completed' | 'pending' | 'void' | 'unknown';
/**
 * One row of the activity file. Optional columns that the file lacks, or that are blank, are null: unknown, never zero
 * and never guessed. `grossMinor` is signed from the account holder's side (negative = money paid out).
 */
export type PayPalActivityRow = {
  transactionId: string;
  referenceTxnId: string | null;
  date: string;
  time: string | null;
  name: string | null;
  itemTitle: string | null;
  type: string | null;
  kind: PayPalRowKind;
  status: PayPalRowStatus;
  currency: string | null;
  grossMinor: number;
  feeMinor: number | null;
  netMinor: number | null;
  /** Funding source and card brand, when the file has those columns. A brand does not identify which card. */
  paymentSource: string | null;
  cardType: string | null;
};
export type PayPalCsvOptions = { dateOrder?: DateOrder };

export function classifyPayPalType(type: string | null): PayPalRowKind {
  if (!type) return 'other';
  if (/refund/i.test(type)) return 'refund';
  if (/(withdrawal|deposit|transfer|conversion|funding|add funds|bank)/i.test(type)) return 'transfer';
  if (/\b(payment|checkout|purchase)\b/i.test(type) && !/(reversal|hold|release|chargeback)/i.test(type)) return 'payment';
  return 'other';
}
export function classifyPayPalStatus(status: string | null): PayPalRowStatus {
  if (!status) return 'unknown';
  if (/^completed$/i.test(status)) return 'completed';
  if (/^(pending|processing|in progress)$/i.test(status)) return 'pending';
  if (/(denied|cancel|reversed|failed|expired|refused|declined|voided)/i.test(status)) return 'void';
  return 'unknown';
}

export function parsePayPalActivityCsv(content: string, options: PayPalCsvOptions = {}): ImportResult<PayPalActivityRow> {
  const table = readCsv(content);
  if (!table) return fail('unreadable', 'This file is not valid CSV.');
  // PayPal's own file starts with the header row; a few leading lines (such as a label) are tolerated.
  const headerAt = table.slice(0, 10).findIndex((cells) => { const n = cells.map(norm); return n.includes('date') && n.includes('gross') && n.includes('transaction id'); });
  if (headerAt < 0) return fail('missing-columns', 'A PayPal activity file needs at least the Date, Gross and Transaction ID columns.');
  const h = table[headerAt].map(norm);
  const col = (name: string) => h.indexOf(name);
  const date = col('date'); const gross = col('gross'); const id = col('transaction id');
  const cell = (cells: string[], at: number) => at < 0 ? null : (cleanText(cells[at]) || null);
  const money = (cells: string[], at: number) => { const v = cell(cells, at); return v === null ? null : parseSignedMinor(v); };
  const rows: PayPalActivityRow[] = []; const skipped: SkippedRow[] = [];
  table.slice(headerAt + 1).forEach((cells, index) => {
    const row = index + 1;
    const day = parseImportDate(cells[date] ?? '', options.dateOrder);
    if (!day) return void skipped.push({ row, reason: 'bad-date' });
    const grossMinor = parseSignedMinor(cells[gross] ?? '');
    if (grossMinor === null) return void skipped.push({ row, reason: 'bad-amount' });
    const transactionId = cell(cells, id);
    if (!transactionId) return void skipped.push({ row, reason: 'missing-id' });
    const type = cell(cells, col('type')); const status = cell(cells, col('status')); const currency = cell(cells, col('currency'));
    rows.push({
      transactionId, referenceTxnId: cell(cells, col('reference txn id')), date: day, time: cell(cells, col('time')),
      name: cell(cells, col('name')), itemTitle: cell(cells, col('item title')), type, kind: classifyPayPalType(type),
      status: classifyPayPalStatus(status), currency: currency ? currency.toUpperCase() : null, grossMinor,
      feeMinor: money(cells, col('fee')), netMinor: money(cells, col('net')),
      paymentSource: cell(cells, col('payment source')), cardType: cell(cells, col('card type')),
    });
  });
  return { ok: true, rows, skipped };
}
