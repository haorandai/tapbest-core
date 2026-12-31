import type { Store } from './demo-data';
import { isCalendarDate, isValidCentsPerPoint, toMoneyMinor, toRateBps } from './decision-primitives';
import { CATEGORIES, type BrandRate, type Card, type Category, type Offer, type RotatingBonus } from './reward-calculations';

/**
 * The persisted wallet (`Store`, `Card`, `Offer`) has one reader here, built like the ledger parsers: a guard per item and a parser
 * that throws rather than hand back something the calculators cannot read.
 *
 * It is deliberately NOT an exact-shape check, unlike the ledger parsers. A wallet that loads today must never turn into a "damaged" one,
 * because damage offers a reset and a reset loses the shopper's cards. So it:
 *   - requires only what every calculation reads: a card's id, nickname and rates table, an offer's id and card id, and unique ids;
 *   - checks the type of every other known field that is present (a missing or `undefined` field is fine);
 *   - tolerates keys it does not know, on the store, a card, an offer and the rates table, so a newer or older release's extras survive.
 * Deeper rules stay with their owners: `isBankOfferReview` and `isLocalOfferReview` judge a review (an offer whose review they reject is
 * simply left out of a comparison, with a reason), and a rate that is not a valid percentage is read as unknown by the calculators.
 */

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isText = (v: unknown): v is string => typeof v === 'string';
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isFlag = (v: unknown): v is boolean => typeof v === 'boolean';
const oneOf = <T extends string>(allowed: readonly T[]) => (v: unknown): v is T => allowed.includes(v as T);
const opt = (r: Record<string, unknown>, k: string, fn: (v: unknown) => boolean): boolean => r[k] === undefined || fn(r[k]);
const isRatesTable = (v: unknown): v is Record<string, unknown> => isRecord(v) && CATEGORIES.every((c) => opt(v, c, isNumber));
const isHttpsUrl = (v: unknown): v is string => {
  if (!isText(v) || !v.startsWith('https://')) return false;
  try { return new URL(v).protocol === 'https:'; } catch { return false; }
};
const isRateReview = (v: unknown) => isRecord(v) && isText(v.reference) && isText(v.checkedOn) && isFlag(v.confirmed);
const isSource = (v: unknown) => isRecord(v) && isText(v.issuer) && isHttpsUrl(v.url) && isText(v.checkedAt);
const isPayPalRate = (v: unknown) => isRecord(v)
  && ((v.rateBasis === 'flat' && isNumber(v.flatRate)) || (v.rateBasis === 'category' && isRatesTable(v.rates)));
const isDate = (v: unknown): v is string => isText(v) && isCalendarDate(v);
const isNonEmpty = (v: unknown): v is string => isText(v) && !!v.trim();
const isArr = (v: unknown, fn: (x: unknown) => boolean) => Array.isArray(v) && v.length > 0 && v.every(fn);
export const isRotatingBonus = (v: unknown): v is RotatingBonus => isRecord(v)
  && isArr(v.categories, (c) => isText(c) && CATEGORIES.includes(c as Category))
  && isNumber(v.ratePercent) && toRateBps(v.ratePercent) !== null && v.ratePercent > 0
  && isDate(v.startsAt) && isDate(v.expiresAt) && v.startsAt <= v.expiresAt
  && isFlag(v.activated) && opt(v, 'capUsd', (x) => isNumber(x) && (toMoneyMinor(x) ?? 0) > 0) && opt(v, 'categoryVerified', isFlag);
export const isBrandRate = (v: unknown): v is BrandRate => isRecord(v)
  && isNonEmpty(v.brandName) && isArr(v.domains, isNonEmpty)
  && isNumber(v.rate) && toRateBps(v.rate) !== null && v.rate > 0 && opt(v, 'note', isText);

const rewardUnits = oneOf(['cash-percent', 'points', 'unknown']);
const rateBases = oneOf(['flat', 'category']);
const offerTypes = oneOf(['percent', 'cash', 'points']);
const offerCats = oneOf<string>([...CATEGORIES, 'Any category', '']);
const expStatuses = oneOf(['date', 'none', 'unknown']);
const stackings = oneOf(['stackable', 'exclusive', 'unknown']);
const isNumOrNull = (v: unknown) => v === null || isNumber(v);
const isSharedLimit = (v: unknown) => isRecord(v) && isText(v.group) && isNumOrNull(v.remaining);

export function isCard(v: unknown): v is Card {
  return isRecord(v) && isId(v.id) && isText(v.nickname) && isRatesTable(v.rates)
    && opt(v, 'templateId', isText) && opt(v, 'addedOn', isDate)
    && opt(v, 'comparisonEnabled', isFlag) && opt(v, 'rewardUnit', rewardUnits)
    && opt(v, 'centsPerPoint', isValidCentsPerPoint) && opt(v, 'rateBasis', rateBases)
    && opt(v, 'flatRate', isNumber) && opt(v, 'rateReview', isRateReview) && opt(v, 'source', isSource)
    && opt(v, 'caveat', isText) && opt(v, 'demo', isFlag) && opt(v, 'paypalRate', isPayPalRate)
    && opt(v, 'paypalLinked', isFlag) && opt(v, 'rotatingBonus', isRotatingBonus)
    && opt(v, 'brandRates', (x) => Array.isArray(x) && x.every(isBrandRate));
}

export function isOffer(v: unknown): v is Offer {
  return isRecord(v) && isId(v.id) && isId(v.cardId) && opt(v, 'name', isText)
    && opt(v, 'type', offerTypes) && opt(v, 'value', isNumber) && opt(v, 'minSpend', isNumOrNull)
    && opt(v, 'category', offerCats) && opt(v, 'expiry', isText) && opt(v, 'expiryStatus', expStatuses)
    && opt(v, 'stacking', stackings) && opt(v, 'remainingCap', isNumOrNull)
    && opt(v, 'sharedLimit', isSharedLimit) && opt(v, 'demo', isFlag)
    && opt(v, 'merchantHost', isText) && opt(v, 'maxBenefit', isNumber)
    && opt(v, 'bankReview', isRecord) && opt(v, 'localReview', isRecord);
}

const hasUniqueIds = (items: readonly { id: string }[]) => new Set(items.map((item) => item.id)).size === items.length;

/**
 * Reads a stored wallet. Damaged data throws rather than silently losing cards. The value comes back as it was read, unknown keys included,
 * so saving it again does not strip them. Missing data is the caller's decision (the popup starts from the demo wallet), not this parser's.
 */
export function parseWalletStore(value: unknown): Store {
  if (!isRecord(value) || !Array.isArray(value.cards) || !Array.isArray(value.offers) || !opt(value, 'demoVersion', isNumber)
    || !value.cards.every(isCard) || !value.offers.every(isOffer) || !hasUniqueIds(value.cards) || !hasUniqueIds(value.offers)) {
    throw new Error('Saved wallet could not be read.');
  }
  return value as unknown as Store;
}
