/**
 * Adapted from the earlier private prototype repository: decision-fields.js,
 * advisor.js and manual-input-gate.js. Shared by Chrome and iPhone.
 * No transport, permissions or private-state serialization.
 */
export const MAX_MONEY_MINOR = 99_999_999;
export const MIN_CENTS_PER_POINT = 0.1;
export const MAX_CENTS_PER_POINT = 20;
function decimalMinor(value: unknown, maximum: number): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(minor) && minor >= 0 && minor <= maximum ? minor : null;
}
export const toMoneyMinor = (value: unknown): number | null => decimalMinor(value, MAX_MONEY_MINOR);
export const toRateBps = (value: unknown): number | null => decimalMinor(value, 10_000);
/** Parses a local user-entered cents-per-point valuation (0.1..20 cpp, up to 2 decimals) into integer hundredths of a cent (10..2000). */
export function toCentsPerPointHundredths(value: unknown): number | null {
  const hundredths = decimalMinor(value, MAX_CENTS_PER_POINT * 100);
  return hundredths !== null && hundredths >= MIN_CENTS_PER_POINT * 100 ? hundredths : null;
}
export const isValidCentsPerPoint = (value: unknown): value is number =>
  typeof value === 'number' && toCentsPerPointHundredths(value) !== null;
export function rewardMinor(basisMinor: number, rateBps: number): number {
  if (!Number.isSafeInteger(basisMinor) || basisMinor < 0 || basisMinor > MAX_MONEY_MINOR
    || !Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > 10_000) throw new Error('Invalid local reward calculation');
  return Math.floor(basisMinor * rateBps / 10_000);
}
/** Conservative whole-cent dollar value of a points earn rate (pointsRateBps = pts/$ * 100, cppHundredths = cents/pt * 100). */
export function pointsRewardMinor(basisMinor: number, pointsRateBps: number, cppHundredths: number): number {
  if (!Number.isSafeInteger(basisMinor) || basisMinor < 0 || basisMinor > MAX_MONEY_MINOR
    || !Number.isSafeInteger(pointsRateBps) || pointsRateBps < 0 || pointsRateBps > 10_000
    || !Number.isSafeInteger(cppHundredths) || cppHundredths < MIN_CENTS_PER_POINT * 100 || cppHundredths > MAX_CENTS_PER_POINT * 100) {
    throw new Error('Invalid local points reward calculation');
  }
  return Math.floor((basisMinor * pointsRateBps * cppHundredths) / 1_000_000);
}
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
