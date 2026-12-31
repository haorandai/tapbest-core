import { MAX_MONEY_MINOR, isCalendarDate } from './decision-primitives';
import { hasExactKeys, lineDuplicateKey } from './shared-helpers';
import type { StatementLine } from './statement-import';

/**
 * Reward credits, the second half of the expected-versus-credited comparison. Platform-free and pure, like the ledger.
 *
 * A credit reaches the comparison in exactly two ways, and each keeps its label:
 *  - `statement-import`: a line in an imported card statement that looks like a reward credit (see `isRewardCreditDescriptor`);
 *  - `user-entered`: a monthly total the shopper typed in.
 * Credits are compared with expected rewards for a whole card and statement period, never for a single purchase.
 */
export const REWARD_CREDIT_SOURCES = ['statement-import', 'user-entered'] as const;
export type RewardCreditSource = typeof REWARD_CREDIT_SOURCES[number];

/** A statement credit line recognised as a reward credit. Holds only these fields; the rest of the statement is never kept. */
export type ImportedRewardCredit = { lineId: string; cardId: string; postedDate: string; amountMinor: number; descriptor: string };
/** A monthly (or statement-period) total typed in by the shopper for one card. Amount 0 is a stated fact, not an unknown. */
export type EnteredRewardTotal = { cardId: string; period: string; amountMinor: number; enteredAt: string };
/** `periods` are the statement dates that imported OFX files stated, kept so a purchase and its credit fall in the same period after a reload. Absent until one is imported. */
export type RewardCredits = { imported: ImportedRewardCredit[]; entered: EnteredRewardTotal[]; periods?: StatementPeriod[] };

// --- Which statement lines count ------------------------------------------------------------------------------------------
/**
 * Every word of the descriptor (ignoring numbers) must come from this small vocabulary. A word outside it, such as a
 * merchant, "refund", "bonus" or "adjustment", means the line is not recognised: anything unclear is not a reward credit.
 */
const REWARD_WORDS = new Set(['cash', 'back', 'cashback', 'reward', 'rewards', 'credit', 'redemption', 'statement', 'earned', 'monthly', 'your', 'automatic', 'auto', 'applied']);
/**
 * True only for text such as "CASH BACK REWARD", "CASHBACK", "REWARDS CREDIT" or "REWARD REDEMPTION". A bare "STATEMENT CREDIT"
 * or "REWARDS" is not enough, because those also describe refunds, promotions and fee waivers.
 */
export function isRewardCreditDescriptor(descriptor: string): boolean {
  const words = descriptor.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== '' && !/^\d+$/.test(w));
  if (words.length === 0 || words.length > 6 || !words.every((w) => REWARD_WORDS.has(w))) return false;
  const has = (w: string) => words.includes(w);
  const cashBack = has('cashback') || words.some((w, i) => w === 'cash' && words[i + 1] === 'back');
  const rewardCredit = (has('reward') || has('rewards')) && (has('credit') || has('redemption'));
  return cashBack || rewardCredit;
}

/**
 * The reward credits in one card's statement lines. A line counts only when the importer read it as a credit to the cardholder,
 * it is posted (not pending), it is in US dollars or states no currency, and its text passes `isRewardCreditDescriptor`.
 */
export function rewardCreditsFromStatement(file: { cardId: string; lines: readonly StatementLine[] }): ImportedRewardCredit[] {
  return file.lines
    .filter((l) => l.kind === 'reward-credit' && l.amountMinor < 0 && !l.pending && (l.currency === null || l.currency === 'USD') && isRewardCreditDescriptor(l.descriptor))
    .map((l) => ({ lineId: l.id, cardId: file.cardId, postedDate: l.postedDate, amountMinor: -l.amountMinor, descriptor: l.descriptor }));
}

// --- Periods ---------------------------------------------------------------------------------------------------------------
/** A period key is a calendar month (`2026-10`) or a statement's own dates (`2026-10-05..2026-11-04`, both ends included). */
export const monthKey = (date: string): string => date.slice(0, 7);
export const statementPeriodKey = (start: string, end: string): string => `${start}..${end}`;
export function isPeriodKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return true;
  const m = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(value);
  return !!m && isCalendarDate(m[1]) && isCalendarDate(m[2]) && m[1] <= m[2];
}
/** A period the statement itself states for one card. */
export type StatementPeriod = { cardId: string; start: string; end: string };
/** The statement's own period when exactly one covers the date; otherwise the calendar month. */
export function periodKeyFor(cardId: string, date: string, statementPeriods: readonly StatementPeriod[] = []): string {
  const hits = statementPeriods.filter((p) => p.cardId === cardId && isCalendarDate(p.start) && isCalendarDate(p.end) && p.start <= date && date <= p.end);
  return hits.length === 1 ? statementPeriodKey(hits[0]!.start, hits[0]!.end) : monthKey(date);
}

// --- Stored form -----------------------------------------------------------------------------------------------------------
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const isoTime = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

export function isImportedRewardCredit(value: unknown): value is ImportedRewardCredit {
  return hasExactKeys(value, ['lineId', 'cardId', 'postedDate', 'amountMinor', 'descriptor'])
    && text(value.lineId, 300) && text(value.cardId, 200) && typeof value.postedDate === 'string' && isCalendarDate(value.postedDate)
    && Number.isSafeInteger(value.amountMinor) && (value.amountMinor as number) >= 1 && (value.amountMinor as number) <= MAX_MONEY_MINOR
    && typeof value.descriptor === 'string' && value.descriptor.length <= 200;
}
export function isEnteredRewardTotal(value: unknown): value is EnteredRewardTotal {
  return hasExactKeys(value, ['cardId', 'period', 'amountMinor', 'enteredAt'])
    && text(value.cardId, 200) && isPeriodKey(value.period)
    && Number.isSafeInteger(value.amountMinor) && (value.amountMinor as number) >= 0 && (value.amountMinor as number) <= MAX_MONEY_MINOR
    && isoTime(value.enteredAt);
}

export const REWARD_CREDITS_STORAGE_VERSION = 1;
export const rewardCreditsDocument = (credits: RewardCredits) => ({ version: REWARD_CREDITS_STORAGE_VERSION, imported: credits.imported, entered: credits.entered,
  ...(credits.periods && credits.periods.length > 0 ? { periods: credits.periods } : {}) });
export function isStatementPeriod(value: unknown): value is StatementPeriod {
  return hasExactKeys(value, ['cardId', 'start', 'end']) && text(value.cardId, 200) && typeof value.start === 'string' && typeof value.end === 'string'
    && isCalendarDate(value.start) && isCalendarDate(value.end) && value.start <= value.end;
}
const periodId = (p: StatementPeriod) => `${p.cardId}\u0000${p.start}\u0000${p.end}`;
/** Reads stored credits. Missing data is empty; damaged data throws rather than silently losing entries. */
export function parseRewardCredits(value: unknown): RewardCredits {
  if (value === undefined || value === null) return { imported: [], entered: [] };
  const damaged = () => new Error('Saved reward credits could not be read.');
  if ((!hasExactKeys(value, ['version', 'imported', 'entered']) && !hasExactKeys(value, ['version', 'imported', 'entered', 'periods'])) || value.version !== REWARD_CREDITS_STORAGE_VERSION
    || !Array.isArray(value.imported) || !Array.isArray(value.entered) || (Object.hasOwn(value, 'periods') && !Array.isArray(value.periods))) throw damaged();
  const lineIds = new Set<string>(); const totals = new Set<string>();
  for (const credit of value.imported) {
    if (!isImportedRewardCredit(credit) || lineIds.has(credit.lineId)) throw damaged();
    lineIds.add(credit.lineId);
  }
  for (const total of value.entered) {
    if (!isEnteredRewardTotal(total) || totals.has(`${total.cardId}|${total.period}`)) throw damaged();
    totals.add(`${total.cardId}|${total.period}`);
  }
  const periods = (value.periods ?? []) as unknown[]; const seenPeriods = new Set<string>();
  for (const period of periods) {
    if (!isStatementPeriod(period) || seenPeriods.has(periodId(period))) throw damaged();
    seenPeriods.add(periodId(period));
  }
  return { imported: value.imported as ImportedRewardCredit[], entered: value.entered as EnteredRewardTotal[], ...(periods.length > 0 ? { periods: periods as StatementPeriod[] } : {}) };
}

/** Adds the statement periods an imported file stated; one already stored (same card and dates) is kept once. */
export function addStatementPeriods(credits: RewardCredits, added: readonly StatementPeriod[]): RewardCredits {
  const seen = new Set((credits.periods ?? []).map(periodId));
  const fresh: StatementPeriod[] = [];
  for (const period of added) {
    if (!isStatementPeriod(period)) throw new Error('A statement period could not be saved.');
    if (!seen.has(periodId(period))) { seen.add(periodId(period)); fresh.push(period); }
  }
  return fresh.length === 0 && credits.periods === undefined ? credits : { ...credits, periods: [...(credits.periods ?? []), ...fresh] };
}

/** Sets the user-entered total for one card and period, replacing an earlier entry for the same card and period. */
export function setEnteredRewardTotal(credits: RewardCredits, total: EnteredRewardTotal): RewardCredits {
  if (!isEnteredRewardTotal(total)) throw new Error('This reward total could not be saved.');
  return { ...credits, entered: [...credits.entered.filter((e) => e.cardId !== total.cardId || e.period !== total.period), total] };
}
export const removeEnteredRewardTotal = (credits: RewardCredits, cardId: string, period: string): RewardCredits =>
  ({ ...credits, entered: credits.entered.filter((e) => e.cardId !== cardId || e.period !== period) });
/**
 * Adds the credit lines of one imported file. A line already stored (same line id) is kept as it was, so importing a file twice changes
 * nothing. The CSV and the OFX export of one statement name the same credit differently, so a credit with the same card, date, amount and
 * descriptor head as a stored one is the same credit: per such credit the larger count from any one file is kept, and two genuine identical
 * credits in one file stay two.
 */
export function addImportedRewardCredits(credits: RewardCredits, added: readonly ImportedRewardCredit[]): RewardCredits {
  const keyOf = (c: ImportedRewardCredit) => `${c.cardId}\u0000${lineDuplicateKey(c)}`;
  const count = (list: readonly ImportedRewardCredit[]) => list.reduce((m, c) => m.set(keyOf(c), (m.get(keyOf(c)) ?? 0) + 1), new Map<string, number>());
  const known = new Set(credits.imported.map((c) => c.lineId));
  const batch: ImportedRewardCredit[] = []; const seen = new Set<string>();
  for (const credit of added) {
    if (!isImportedRewardCredit(credit)) throw new Error('A reward credit line could not be saved.');
    if (!seen.has(credit.lineId)) { seen.add(credit.lineId); batch.push(credit); }
  }
  const room = count(batch); const stored = count(credits.imported);
  const fresh: ImportedRewardCredit[] = [];
  for (const credit of batch) {
    if (known.has(credit.lineId)) continue;
    const key = keyOf(credit);
    const allowed = (room.get(key) ?? 0) - (stored.get(key) ?? 0) - fresh.filter((f) => keyOf(f) === key).length;
    if (allowed > 0) fresh.push(credit);
  }
  return { ...credits, imported: [...credits.imported, ...fresh] };
}
export const removeImportedRewardCredits = (credits: RewardCredits, lineIds: readonly string[]): RewardCredits =>
  ({ ...credits, imported: credits.imported.filter((c) => !lineIds.includes(c.lineId)) });

export function exportRewardCreditsJson(credits: RewardCredits, exportedAt: Date): string {
  return JSON.stringify({ format: 'cardwise-reward-credits', version: REWARD_CREDITS_STORAGE_VERSION, exportedAt: exportedAt.toISOString(),
    imported: credits.imported, entered: credits.entered, ...(credits.periods && credits.periods.length > 0 ? { periods: credits.periods } : {}) }, null, 2);
}
