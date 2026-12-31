import { isCalendarDate, isValidCentsPerPoint, MAX_MONEY_MINOR, toMoneyMinor, toRateBps } from './decision-primitives';
import type { LedgerRecord } from './ledger';
import { baselineOnePercentCents } from './recorded-savings';
import { CATEGORIES, type Card, type Category, type Offer, type OfferType, type Rates, type RotatingBonus } from './reward-calculations';
import { activeSubTrackers, isSubTrackerDeleted, MAX_SUB_TRACKERS, mergeSubTrackers, normalizeSubTrackers, sanitizeSubTracker, type SubTracker } from './sub-tracker';
export { activeSubTrackers, evaluateSubTracker, isSubTrackerDeleted, MAX_SUB_TRACKERS, mergeSubTrackers, normalizeSubTrackers, sanitizeSubTracker, type SubTracker, type SubTrackerStatus } from './sub-tracker';

/**
 * Canonical Sync v2 schema, strict privacy whitelist, and pure per-record LWW merge engine.
 * Zero network calls, zero storage side effects, deterministic byte-stable serialization.
 *
 * Parity target: `CardwiseCoreSwift/SyncDoc.swift`.
 * Shared invariants:
 * - Only 3 collections: `cards`, `offers`, `recordedUses`.
 * - Strictly forbids `places`, coordinates, `alertsEnabled`, `detailedNotifications`,
 *   `extraFields`, `extraRateFields`, and raw offer review text (`bankReview`,
 *   `rawBankReview`, `localReview`, `rawLocalReview`).
 * - Merge is a join-semilattice: commutative, associative, and idempotent.
 */

export const SYNC_DOC_FORMAT = 'cardwise.sync' as const;
export const SYNC_DOC_SCHEMA_VERSION = 2 as const;
export const SYNC_META_STORAGE_KEY = 'cardwise-sync-meta-v1' as const;
/** Upper clock bound with headroom so monotonic increments never overflow IEEE-754 safe integers. */
export const MAX_SYNC_CLOCK = Number.MAX_SAFE_INTEGER - 1000;

export const SYNC_PLATFORMS = ['ios', 'chrome'] as const;
export type SyncPlatform = typeof SYNC_PLATFORMS[number];

export const SYNC_COLLECTIONS = ['cards', 'offers', 'recordedUses'] as const;
export type SyncEntityCollection = typeof SYNC_COLLECTIONS[number];

export const FORBIDDEN_SYNC_KEYS = [
  'places',
  'latitude',
  'longitude',
  'alertsEnabled',
  'detailedNotifications',
  'bankReview',
  'rawBankReview',
  'localReview',
  'rawLocalReview',
  'extraFields',
  'extraRateFields',
] as const;

export type SyncOrigin = {
  platform: SyncPlatform;
  deviceId: string;
};

export type SyncRecord<T> = {
  id: string;
  clock: number;
  deviceId: string;
  deleted: boolean;
  body: T | null;
};

export type SyncRateReview = {
  reference: string;
  checkedOn: string;
  confirmed: boolean;
};

export type SyncPayPalRate =
  | { rateBasis: 'flat'; flatRate: number }
  | { rateBasis: 'category'; rates: Rates };

export type SyncCardBody = {
  nickname: string;
  templateId?: string;
  addedOn?: string;
  comparisonEnabled: boolean;
  rewardUnit: 'cash-percent' | 'points' | 'unknown';
  centsPerPoint?: number;
  rateBasis?: 'flat' | 'category';
  flatRate?: number;
  rates: Rates;
  paypalRate?: SyncPayPalRate;
  paypalLinked?: boolean;
  rotatingBonus?: RotatingBonus;
  rateReview?: SyncRateReview;
  issuer?: string;
  caveat?: string;
};

export type SyncSharedLimit = {
  group: string;
  remaining: number | null;
};

export type SyncOfferBody = {
  cardId: string;
  name: string;
  type: OfferType;
  value: number;
  minSpend: number | null;
  category: Category | 'Any category' | '';
  expiry: string;
  expiryStatus: 'date' | 'none' | 'unknown';
  stacking?: 'stackable' | 'exclusive' | 'unknown';
  remainingCap?: number | null;
  sharedLimit?: SyncSharedLimit;
  conditionsConfirmed?: boolean;
  activationConfirmed?: boolean;
  remainingUseConfirmed?: boolean;
  reviewedAt?: string;
  sourceHost?: string;
  needsLocalReconfirmation?: boolean;
};

export type SyncRecordedUseBody = {
  recordedAtIso: string;
  cardId: string;
  cardName: string;
  category: Category | '';
  amountMinor: number;
  rewardLowerMinor: number | null;
  rewardUpperMinor: number | null;
  baselineMinor: number;
  note?: string;
};

export type SyncDocRecords = {
  cards: SyncRecord<SyncCardBody>[];
  offers: SyncRecord<SyncOfferBody>[];
  recordedUses: SyncRecord<SyncRecordedUseBody>[];
};

export type SyncDoc = {
  format: typeof SYNC_DOC_FORMAT;
  schemaVersion: typeof SYNC_DOC_SCHEMA_VERSION;
  exportedAt: string;
  origin: SyncOrigin;
  clock: number;
  records: SyncDocRecords;
  /** Optional sign-up bonus minimum-spend trackers (omitted when empty for backward compatibility). */
  subTrackers?: SubTracker[];
};

export type SyncRecordMeta = {
  clock: number;
  deviceId: string;
  deleted: boolean;
};

export type SyncMeta = {
  version: typeof SYNC_DOC_SCHEMA_VERSION;
  deviceId: string;
  knownRemoteMaxClock: number;
  localMaxClock: number;
  records: {
    cards: Record<string, SyncRecordMeta>;
    offers: Record<string, SyncRecordMeta>;
    recordedUses: Record<string, SyncRecordMeta>;
  };
};

export type SyncCollectionDiff = {
  added: number;
  updated: number;
  deleted: number;
};

export type SyncDocDiff = {
  cards: SyncCollectionDiff;
  offers: SyncCollectionDiff;
  recordedUses: SyncCollectionDiff;
  total: SyncCollectionDiff;
};

export type SyncDocErrorCode =
  | 'invalid-format'
  | 'unsupported-version'
  | 'invalid-shape'
  | 'forbidden-field'
  | 'invalid-record'
  | 'duplicate-id'
  | 'invalid-body';

export class SyncDocValidationError extends Error {
  readonly code: SyncDocErrorCode;

  constructor(code: SyncDocErrorCode, message: string) {
    super(message);
    this.name = 'SyncDocValidationError';
    this.code = code;
  }
}

/** Local-only offer review sidecar; never included in `SyncDoc`. */
export type LocalOfferReviewSidecar = {
  bankReview?: Offer['bankReview'];
  rawBankReview?: unknown;
  localReview?: Offer['localReview'];
  rawLocalReview?: unknown;
};

export type MergedOfferWithReviewState = {
  id: string;
  body: SyncOfferBody;
  localSidecar?: LocalOfferReviewSidecar;
  needsLocalReconfirmation: boolean;
};

export type MergeOffersResult = {
  offers: MergedOfferWithReviewState[];
  preservedSidecars: Record<string, LocalOfferReviewSidecar>;
  needsReconfirmationOfferIds: string[];
  deletedOfferIds: string[];
};

const utf8Encoder = new TextEncoder();

/** Deterministic UTF-8 byte-order comparison identical across TS and Swift. */
export function compareUtf8(a: string, b: string): number {
  const ab = utf8Encoder.encode(a);
  const bb = utf8Encoder.encode(b);
  const len = Math.min(ab.length, bb.length);
  for (let i = 0; i < len; i++) {
    if (ab[i] < bb[i]) return -1;
    if (ab[i] > bb[i]) return 1;
  }
  return ab.length < bb.length ? -1 : ab.length > bb.length ? 1 : 0;
}

const URL_RE = /(?:https?|ftp):\/\/\S+|\bwww\.\S+/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gi;
const PAN_RE = /(?<!\d)(?!(?:19|20)\d{2} \d(?:[ -]?\d){11,}(?!\d))\d(?:[ -]?\d){11,}(?!\d)/g;
const EDGE_TRIM_RE = /^[\s\-–—·:/•]+|[\s\-–—·:/•]+$/gu;

/**
 * Unified nickname/text sanitizer matched identically with `CardwiseCoreSwift.sanitizeSyncText`.
 * Strips URLs, emails, and 12–19 digit card-number-like sequences WITHOUT stripping 4-digit years
 * such as `"Costco 2025"`.
 */
export function sanitizeSyncText(raw: string, maxLength: number, fallback: string): string {
  let text = raw.trim();
  if (!text) return fallback;

  text = text
    .replace(URL_RE, ' ')
    .replace(EMAIL_RE, ' ')
    .replace(PAN_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(EDGE_TRIM_RE, '');

  if (!text) return fallback;
  const scalars = Array.from(text);
  if (scalars.length > maxLength) {
    text = scalars.slice(0, maxLength).join('').replace(EDGE_TRIM_RE, '');
  }
  return text || fallback;
}

/** Validates and normalizes a bare merchant hostname (`example.com`), rejecting URLs, paths, or emails. */
export function normalizeSyncSourceHost(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 200) return undefined;
  if (/[:/@?#\s]/.test(trimmed)) return undefined;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(trimmed)) return undefined;
  return trimmed;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isNonNegativeSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isValidClock = (value: unknown): value is number =>
  isNonNegativeSafeInt(value) && value <= MAX_SYNC_CLOCK;

const scalarLength = (value: string): number => [...value].length;

function nextSafeClock(baseClock: number): number {
  if (!Number.isSafeInteger(baseClock) || baseClock < 0 || baseClock >= MAX_SYNC_CLOCK) {
    throw new SyncDocValidationError('invalid-record', `Sync clock ${baseClock} exceeds safe maximum.`);
  }
  return baseClock + 1;
}

const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 10 && value.length <= 40 && Number.isFinite(Date.parse(value));

const isAllowedCategory = (value: unknown): value is Category =>
  typeof value === 'string' && (CATEGORIES as readonly string[]).includes(value);

const isAllowedOfferCategory = (value: unknown): value is Category | 'Any category' | '' =>
  value === '' || value === 'Any category' || isAllowedCategory(value);

const FORBIDDEN_SET = new Set<string>(FORBIDDEN_SYNC_KEYS);

function assertNoForbiddenKeys(obj: Record<string, unknown>, context: string): void {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_SET.has(key)) {
      throw new SyncDocValidationError('forbidden-field', `Forbidden field "${key}" in ${context}.`);
    }
  }
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, context: string): void {
  assertNoForbiddenKeys(obj, context);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new SyncDocValidationError('invalid-shape', `Unexpected field "${key}" in ${context}.`);
    }
  }
}

function sortKeysDeep<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => sortKeysDeep(item)) as unknown as T;
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort(compareUtf8)) {
      const entry = value[key];
      if (entry !== undefined) out[key] = sortKeysDeep(entry);
    }
    return out as T;
  }
  return value;
}

function fail(code: SyncDocErrorCode, msg: string): never {
  throw new SyncDocValidationError(code, msg);
}
const reqObj = (v: unknown, ctx: string, code: SyncDocErrorCode = 'invalid-body'): Record<string, unknown> =>
  isPlainObject(v) ? v : fail(code, `${ctx} must be an object.`);
const reqStr = (v: unknown, max: number, ctx: string, nonEmpty = false, code: SyncDocErrorCode = 'invalid-body'): string =>
  typeof v === 'string' && (!nonEmpty || v.length > 0) && scalarLength(v) <= max ? v : fail(code, `${ctx} is invalid.`);
const reqBool = (v: unknown, ctx: string, code: SyncDocErrorCode = 'invalid-body'): boolean =>
  typeof v === 'boolean' ? v : fail(code, `${ctx} must be a boolean.`);
const reqNum = (v: unknown, ctx: string): number =>
  isFiniteNumber(v) ? v : fail('invalid-body', `${ctx} must be a finite number.`);
const reqEnum = <T extends string>(v: unknown, allowed: readonly T[], ctx: string, code: SyncDocErrorCode = 'invalid-body'): T =>
  typeof v === 'string' && allowed.includes(v as T) ? v as T : fail(code, `${ctx} is invalid.`);

function validateRates(value: unknown, context: string): Rates {
  const obj = reqObj(value, context);
  assertNoForbiddenKeys(obj, context);
  const out: Rates = {};
  for (const key of Object.keys(obj).sort(compareUtf8)) {
    if (!isAllowedCategory(key)) fail('invalid-body', `Unknown category "${key}" in ${context}.`);
    out[key] = reqNum(obj[key], `${context}.${key}`);
  }
  return out;
}

const PAYPAL_FLAT_KEYS = new Set(['rateBasis', 'flatRate']);
const PAYPAL_CAT_KEYS = new Set(['rateBasis', 'rates']);
const ROTATING_KEYS = new Set(['categories', 'ratePercent', 'startsAt', 'expiresAt', 'activated', 'capUsd', 'categoryVerified']);
const RATE_REVIEW_KEYS = new Set(['reference', 'checkedOn', 'confirmed']);
const SHARED_LIMIT_KEYS = new Set(['group', 'remaining']);
const ROOT_KEYS = new Set(['format', 'schemaVersion', 'exportedAt', 'origin', 'clock', 'records', 'subTrackers']);
const ORIGIN_KEYS = new Set(['platform', 'deviceId']);
const COLLECTION_KEYS = new Set<string>(SYNC_COLLECTIONS);

function validatePayPalRate(value: unknown, context: string): SyncPayPalRate {
  const obj = reqObj(value, context);
  assertNoForbiddenKeys(obj, context);
  if (obj.rateBasis === 'flat') {
    assertAllowedKeys(obj, PAYPAL_FLAT_KEYS, context);
    return { rateBasis: 'flat', flatRate: reqNum(obj.flatRate, `${context}.flatRate`) };
  }
  if (obj.rateBasis === 'category') {
    assertAllowedKeys(obj, PAYPAL_CAT_KEYS, context);
    return { rateBasis: 'category', rates: validateRates(obj.rates, `${context}.rates`) };
  }
  return fail('invalid-body', `${context}.rateBasis is invalid.`);
}

function validateRotatingBonus(value: unknown, context: string): RotatingBonus {
  const obj = reqObj(value, context);
  assertAllowedKeys(obj, ROTATING_KEYS, context);
  if (!Array.isArray(obj.categories) || obj.categories.length === 0 || !obj.categories.every(isAllowedCategory)) {
    fail('invalid-body', `${context}.categories is invalid.`);
  }
  const ratePercent = reqNum(obj.ratePercent, `${context}.ratePercent`);
  if (ratePercent <= 0 || toRateBps(ratePercent) === null) fail('invalid-body', `${context}.ratePercent is invalid.`);
  if (typeof obj.startsAt !== 'string' || !isCalendarDate(obj.startsAt)
    || typeof obj.expiresAt !== 'string' || !isCalendarDate(obj.expiresAt)
    || obj.startsAt > obj.expiresAt) {
    fail('invalid-body', `${context} date range is invalid.`);
  }
  const out: RotatingBonus = {
    categories: Array.from(new Set(obj.categories)).sort(compareUtf8) as Category[],
    ratePercent,
    startsAt: obj.startsAt,
    expiresAt: obj.expiresAt,
    activated: reqBool(obj.activated, `${context}.activated`),
  };
  if (obj.capUsd !== undefined) {
    const capMinor = isFiniteNumber(obj.capUsd) ? toMoneyMinor(obj.capUsd) : null;
    if (capMinor === null || capMinor <= 0) fail('invalid-body', `${context}.capUsd is invalid.`);
    out.capUsd = obj.capUsd as number;
  }
  if (obj.categoryVerified !== undefined) out.categoryVerified = reqBool(obj.categoryVerified, `${context}.categoryVerified`);
  return out;
}

const CARD_BODY_KEYS = new Set([
  'nickname', 'templateId', 'addedOn', 'comparisonEnabled', 'rewardUnit',
  'centsPerPoint', 'rateBasis', 'flatRate', 'rates', 'paypalRate',
  'paypalLinked', 'rotatingBonus', 'rateReview', 'issuer', 'caveat',
]);

function validateCardBody(value: unknown, context: string): SyncCardBody {
  const obj = reqObj(value, context);
  assertAllowedKeys(obj, CARD_BODY_KEYS, context);
  const out: SyncCardBody = {
    nickname: reqStr(obj.nickname, 48, `${context}.nickname`),
    comparisonEnabled: reqBool(obj.comparisonEnabled, `${context}.comparisonEnabled`),
    rewardUnit: reqEnum(obj.rewardUnit, ['cash-percent', 'points', 'unknown'] as const, `${context}.rewardUnit`),
    rates: validateRates(obj.rates, `${context}.rates`),
  };
  if (obj.templateId !== undefined) out.templateId = reqStr(obj.templateId, 120, `${context}.templateId`);
  if (obj.addedOn !== undefined) {
    if (typeof obj.addedOn !== 'string' || !isCalendarDate(obj.addedOn)) fail('invalid-body', `${context}.addedOn is invalid.`);
    out.addedOn = obj.addedOn;
  }
  if (obj.centsPerPoint !== undefined) {
    if (!isValidCentsPerPoint(obj.centsPerPoint)) fail('invalid-body', `${context}.centsPerPoint is invalid.`);
    out.centsPerPoint = obj.centsPerPoint;
  }
  if (obj.rateBasis !== undefined) out.rateBasis = reqEnum(obj.rateBasis, ['flat', 'category'] as const, `${context}.rateBasis`);
  if (obj.flatRate !== undefined) out.flatRate = reqNum(obj.flatRate, `${context}.flatRate`);
  if (obj.paypalRate !== undefined) out.paypalRate = validatePayPalRate(obj.paypalRate, `${context}.paypalRate`);
  if (obj.paypalLinked !== undefined) out.paypalLinked = reqBool(obj.paypalLinked, `${context}.paypalLinked`);
  if (obj.rotatingBonus !== undefined) out.rotatingBonus = validateRotatingBonus(obj.rotatingBonus, `${context}.rotatingBonus`);
  if (obj.rateReview !== undefined) {
    const rr = reqObj(obj.rateReview, `${context}.rateReview`);
    assertAllowedKeys(rr, RATE_REVIEW_KEYS, `${context}.rateReview`);
    out.rateReview = {
      reference: reqStr(rr.reference, 160, `${context}.rateReview.reference`),
      checkedOn: reqStr(rr.checkedOn, 40, `${context}.rateReview.checkedOn`),
      confirmed: reqBool(rr.confirmed, `${context}.rateReview.confirmed`),
    };
  }
  if (obj.issuer !== undefined) out.issuer = reqStr(obj.issuer, 60, `${context}.issuer`);
  if (obj.caveat !== undefined) out.caveat = reqStr(obj.caveat, 240, `${context}.caveat`);
  return out;
}

const OFFER_BODY_KEYS = new Set([
  'cardId', 'name', 'type', 'value', 'minSpend', 'category', 'expiry', 'expiryStatus',
  'stacking', 'remainingCap', 'sharedLimit',
  'conditionsConfirmed', 'activationConfirmed', 'remainingUseConfirmed',
  'reviewedAt', 'sourceHost', 'needsLocalReconfirmation',
]);

function validateOfferBody(value: unknown, context: string): SyncOfferBody {
  const obj = reqObj(value, context);
  assertAllowedKeys(obj, OFFER_BODY_KEYS, context);
  if (obj.minSpend !== null && !isFiniteNumber(obj.minSpend)) fail('invalid-body', `${context}.minSpend is invalid.`);
  if (!isAllowedOfferCategory(obj.category)) fail('invalid-body', `${context}.category is invalid.`);
  const out: SyncOfferBody = {
    cardId: reqStr(obj.cardId, 200, `${context}.cardId`, true),
    name: reqStr(obj.name, 60, `${context}.name`),
    type: reqEnum(obj.type, ['percent', 'cash', 'points'] as const, `${context}.type`),
    value: reqNum(obj.value, `${context}.value`),
    minSpend: obj.minSpend,
    category: obj.category,
    expiry: reqStr(obj.expiry, 40, `${context}.expiry`),
    expiryStatus: reqEnum(obj.expiryStatus, ['date', 'none', 'unknown'] as const, `${context}.expiryStatus`),
  };
  if (obj.stacking !== undefined) out.stacking = reqEnum(obj.stacking, ['stackable', 'exclusive', 'unknown'] as const, `${context}.stacking`);
  if (obj.remainingCap !== undefined) {
    if (obj.remainingCap !== null && !isFiniteNumber(obj.remainingCap)) fail('invalid-body', `${context}.remainingCap is invalid.`);
    out.remainingCap = obj.remainingCap as number | null;
  }
  if (obj.sharedLimit !== undefined) {
    const sl = reqObj(obj.sharedLimit, `${context}.sharedLimit`);
    assertAllowedKeys(sl, SHARED_LIMIT_KEYS, `${context}.sharedLimit`);
    if (sl.remaining !== null && !isFiniteNumber(sl.remaining)) fail('invalid-body', `${context}.sharedLimit is invalid.`);
    out.sharedLimit = { group: reqStr(sl.group, 60, `${context}.sharedLimit.group`), remaining: sl.remaining };
  }
  for (const flagKey of ['conditionsConfirmed', 'activationConfirmed', 'remainingUseConfirmed', 'needsLocalReconfirmation'] as const) {
    if (obj[flagKey] !== undefined) out[flagKey] = reqBool(obj[flagKey], `${context}.${flagKey}`);
  }
  if (obj.reviewedAt !== undefined) out.reviewedAt = reqStr(obj.reviewedAt, 40, `${context}.reviewedAt`);
  if (obj.sourceHost !== undefined) {
    const normalized = normalizeSyncSourceHost(typeof obj.sourceHost === 'string' ? obj.sourceHost : undefined);
    if (!normalized) fail('invalid-body', `${context}.sourceHost is invalid.`);
    out.sourceHost = normalized;
  }
  return out;
}

const RECORDED_USE_BODY_KEYS = new Set([
  'recordedAtIso', 'cardId', 'cardName', 'category',
  'amountMinor', 'rewardLowerMinor', 'rewardUpperMinor', 'baselineMinor', 'note',
]);

function validateRecordedUseBody(value: unknown, context: string): SyncRecordedUseBody {
  const obj = reqObj(value, context);
  assertAllowedKeys(obj, RECORDED_USE_BODY_KEYS, context);
  if (!isIsoTimestamp(obj.recordedAtIso)) fail('invalid-body', `${context}.recordedAtIso is invalid.`);
  if (obj.category !== '' && !isAllowedCategory(obj.category)) fail('invalid-body', `${context}.category is invalid.`);
  if (!isNonNegativeSafeInt(obj.amountMinor) || obj.amountMinor > MAX_MONEY_MINOR) fail('invalid-body', `${context}.amountMinor is invalid.`);
  const checkBound = (v: unknown, name: string): number | null => {
    if (v === null) return null;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || Math.abs(v) > MAX_MONEY_MINOR) fail('invalid-body', `${context}.${name} is invalid.`);
    return v;
  };
  const lower = checkBound(obj.rewardLowerMinor, 'rewardLowerMinor');
  const upper = checkBound(obj.rewardUpperMinor, 'rewardUpperMinor');
  if (lower !== null && upper !== null && lower > upper) fail('invalid-body', `${context} bounds invalid.`);
  if (!isNonNegativeSafeInt(obj.baselineMinor) || obj.baselineMinor > Math.ceil(MAX_MONEY_MINOR / 100) + 1) fail('invalid-body', `${context}.baselineMinor is invalid.`);
  const out: SyncRecordedUseBody = {
    recordedAtIso: obj.recordedAtIso,
    cardId: reqStr(obj.cardId, 200, `${context}.cardId`, true),
    cardName: reqStr(obj.cardName, 60, `${context}.cardName`),
    category: obj.category,
    amountMinor: obj.amountMinor,
    rewardLowerMinor: lower,
    rewardUpperMinor: upper,
    baselineMinor: obj.baselineMinor,
  };
  if (obj.note !== undefined) out.note = reqStr(obj.note, 48, `${context}.note`);
  return out;
}

const RECORD_KEYS = new Set(['id', 'clock', 'deviceId', 'deleted', 'body']);

function validateRecordArray<T>(
  raw: unknown,
  collection: SyncEntityCollection,
  validateBody: (value: unknown, context: string) => T,
): SyncRecord<T>[] {
  if (!Array.isArray(raw)) fail('invalid-shape', `records.${collection} must be an array.`);
  const seen = new Set<string>();
  const out: SyncRecord<T>[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ctx = `records.${collection}[${i}]`;
    const entry = reqObj(raw[i], ctx, 'invalid-record');
    assertAllowedKeys(entry, RECORD_KEYS, ctx);
    const id = reqStr(entry.id, 200, `${ctx}.id`, true, 'invalid-record');
    if (seen.has(id)) fail('duplicate-id', `Duplicate id "${id}" in records.${collection}.`);
    seen.add(id);
    if (!isValidClock(entry.clock)) fail('invalid-record', `${ctx}.clock is invalid.`);
    const deviceId = reqStr(entry.deviceId, 200, `${ctx}.deviceId`, true, 'invalid-record');
    const deleted = reqBool(entry.deleted, `${ctx}.deleted`, 'invalid-record');
    if (deleted) {
      if (entry.body !== null) fail('invalid-record', `${ctx}.body must be null.`);
      out.push({ id, clock: entry.clock, deviceId, deleted: true, body: null });
    } else {
      if (entry.body === null || entry.body === undefined) fail('invalid-record', `${ctx}.body is required.`);
      out.push({ id, clock: entry.clock, deviceId, deleted: false, body: validateBody(entry.body, `${ctx}.body`) });
    }
  }
  return out.sort((a, b) => compareUtf8(a.id, b.id));
}

/** Validates an untrusted value as a strict canonical `cardwise.sync` v2 document. */
export function validateSyncDoc(raw: unknown): SyncDoc {
  const obj = reqObj(raw, 'root', 'invalid-shape');
  assertNoForbiddenKeys(obj, 'root');
  if (obj.format !== SYNC_DOC_FORMAT) fail('invalid-format', 'Unsupported sync format.');
  if (obj.schemaVersion !== SYNC_DOC_SCHEMA_VERSION) fail('unsupported-version', 'Unsupported sync schemaVersion.');
  assertAllowedKeys(obj, ROOT_KEYS, 'root');
  if (!isIsoTimestamp(obj.exportedAt)) fail('invalid-shape', 'exportedAt is invalid.');
  const originObj = reqObj(obj.origin, 'origin', 'invalid-shape');
  assertAllowedKeys(originObj, ORIGIN_KEYS, 'origin');
  const platform = reqEnum(originObj.platform, SYNC_PLATFORMS, 'origin.platform', 'invalid-shape');
  const deviceId = reqStr(originObj.deviceId, 200, 'origin.deviceId', true, 'invalid-shape');
  if (!isValidClock(obj.clock)) fail('invalid-shape', 'clock is invalid.');
  const recsObj = reqObj(obj.records, 'records', 'invalid-shape');
  assertAllowedKeys(recsObj, COLLECTION_KEYS, 'records');

  const records: SyncDocRecords = {
    cards: validateRecordArray(recsObj.cards, 'cards', validateCardBody),
    offers: validateRecordArray(recsObj.offers, 'offers', validateOfferBody),
    recordedUses: validateRecordArray(recsObj.recordedUses, 'recordedUses', validateRecordedUseBody),
  };

  let subTrackers: SubTracker[] | undefined;
  if (obj.subTrackers !== undefined && obj.subTrackers !== null) {
    if (!Array.isArray(obj.subTrackers)) fail('invalid-shape', 'subTrackers must be an array.');
    if (obj.subTrackers.length > MAX_SUB_TRACKERS) {
      fail('invalid-shape', `subTrackers exceeds max length ${MAX_SUB_TRACKERS}.`);
    }
    for (let i = 0; i < obj.subTrackers.length; i++) {
      if (!sanitizeSubTracker(obj.subTrackers[i])) {
        fail('invalid-body', `subTrackers[${i}] is invalid.`);
      }
    }
    const normalized = normalizeSubTrackers(obj.subTrackers);
    if (normalized.length > 0) subTrackers = normalized;
  }

  return {
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: obj.exportedAt,
    origin: { platform, deviceId },
    clock: Math.max(obj.clock, maxRecordClock(records)),
    records,
    ...(subTrackers ? { subTrackers } : {}),
  };
}

function maxRecordClock(records: SyncDocRecords): number {
  let max = 0;
  for (const col of SYNC_COLLECTIONS) {
    for (const rec of records[col]) {
      if (rec.clock > max) max = rec.clock;
    }
  }
  return max;
}

function maxMetaClock(meta: SyncMeta): number {
  let max = Math.max(meta.localMaxClock, meta.knownRemoteMaxClock);
  for (const col of SYNC_COLLECTIONS) {
    for (const entry of Object.values(meta.records[col])) {
      if (entry.clock > max) max = entry.clock;
    }
  }
  return max;
}

export function createEmptySyncMeta(deviceId: string): SyncMeta {
  return {
    version: SYNC_DOC_SCHEMA_VERSION,
    deviceId,
    knownRemoteMaxClock: 0,
    localMaxClock: 0,
    records: {
      cards: {},
      offers: {},
      recordedUses: {},
    },
  };
}

export function createEmptySyncDoc(origin: SyncOrigin, exportedAt: string): SyncDoc {
  return {
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt,
    origin: { platform: origin.platform, deviceId: origin.deviceId },
    clock: 0,
    records: { cards: [], offers: [], recordedUses: [] },
  };
}

const copyRates = (src: Rates): Rates => {
  const out: Rates = {};
  for (const cat of [...CATEGORIES].sort(compareUtf8)) {
    const val = src[cat];
    if (isFiniteNumber(val)) out[cat] = val;
  }
  return out;
};

/** Converts a local `Card` into a strict, sanitized `SyncCardBody` (no `extraFields`, no source URL). */
export function toSyncCardBody(card: Card): SyncCardBody {
  const out: SyncCardBody = {
    nickname: sanitizeSyncText(card.nickname, 48, 'Card'),
    comparisonEnabled: card.comparisonEnabled === true,
    rewardUnit: card.rewardUnit ?? 'unknown',
    rates: copyRates(card.rates),
  };
  if (card.templateId) out.templateId = sanitizeSyncText(card.templateId, 120, '');
  if (card.addedOn && isCalendarDate(card.addedOn)) out.addedOn = card.addedOn;
  if (isValidCentsPerPoint(card.centsPerPoint)) out.centsPerPoint = card.centsPerPoint;
  if (card.rateBasis === 'flat' || card.rateBasis === 'category') out.rateBasis = card.rateBasis;
  if (isFiniteNumber(card.flatRate)) out.flatRate = card.flatRate;
  if (card.paypalRate) {
    if (card.paypalRate.rateBasis === 'flat' && isFiniteNumber(card.paypalRate.flatRate)) {
      out.paypalRate = { rateBasis: 'flat', flatRate: card.paypalRate.flatRate };
    } else if (card.paypalRate.rateBasis === 'category') {
      out.paypalRate = { rateBasis: 'category', rates: copyRates(card.paypalRate.rates) };
    }
  }
  if (typeof card.paypalLinked === 'boolean') out.paypalLinked = card.paypalLinked;
  if (card.rotatingBonus) {
    out.rotatingBonus = {
      categories: Array.from(new Set(card.rotatingBonus.categories)).sort(compareUtf8),
      ratePercent: card.rotatingBonus.ratePercent,
      startsAt: card.rotatingBonus.startsAt,
      expiresAt: card.rotatingBonus.expiresAt,
      activated: card.rotatingBonus.activated,
      ...(isFiniteNumber(card.rotatingBonus.capUsd) && card.rotatingBonus.capUsd > 0 ? { capUsd: card.rotatingBonus.capUsd } : {}),
      ...(typeof card.rotatingBonus.categoryVerified === 'boolean' ? { categoryVerified: card.rotatingBonus.categoryVerified } : {}),
    };
  }
  if (card.rateReview) {
    out.rateReview = {
      reference: sanitizeSyncText(card.rateReview.reference, 160, ''),
      checkedOn: card.rateReview.checkedOn,
      confirmed: card.rateReview.confirmed,
    };
  }
  if (card.source?.issuer) {
    const issuer = sanitizeSyncText(card.source.issuer, 60, '');
    if (issuer) out.issuer = issuer;
  }
  if (card.caveat) {
    const caveat = sanitizeSyncText(card.caveat, 240, '');
    if (caveat) out.caveat = caveat;
  }
  return out;
}

/**
 * Converts a local `Offer` into a strict, sanitized `SyncOfferBody`.
 * NEVER includes raw `bankReview`, `rawBankReview`, `localReview`, or `rawLocalReview` text.
 */
export function toSyncOfferBody(offer: Offer): SyncOfferBody {
  const out: SyncOfferBody = {
    cardId: offer.cardId,
    name: sanitizeSyncText(offer.name, 60, ''),
    type: offer.type,
    value: offer.value,
    minSpend: offer.minSpend,
    category: offer.category,
    expiry: sanitizeSyncText(offer.expiry, 40, ''),
    expiryStatus: offer.expiryStatus ?? (offer.expiry ? 'date' : 'unknown'),
  };
  if (offer.stacking) out.stacking = offer.stacking;
  if (offer.remainingCap !== undefined) out.remainingCap = offer.remainingCap;
  if (offer.sharedLimit) {
    out.sharedLimit = {
      group: sanitizeSyncText(offer.sharedLimit.group, 60, ''),
      remaining: offer.sharedLimit.remaining,
    };
  }
  // Extract structured confirmation status ONLY — never raw review text or source terms.
  const review = offer.bankReview ?? offer.localReview;
  if (review) {
    out.conditionsConfirmed = review.conditionsConfirmed;
    out.activationConfirmed = review.activationConfirmed;
    out.remainingUseConfirmed = review.remainingUseConfirmed;
    if (review.reviewedAt) out.reviewedAt = review.reviewedAt;
    const host = normalizeSyncSourceHost(review.merchantHost);
    if (host) out.sourceHost = host;
    out.needsLocalReconfirmation = true;
  }
  return out;
}

/**
 * Converts a local `LedgerRecord` into a strict, integer-cent `SyncRecordedUseBody`.
 * Omits raw `merchantHost`, URLs, emails, and PAN-like digit strings.
 */
export function toSyncRecordedUseBody(record: LedgerRecord, note?: string): SyncRecordedUseBody {
  const out: SyncRecordedUseBody = {
    recordedAtIso: record.recordedAt,
    cardId: record.card.id,
    cardName: sanitizeSyncText(record.card.nickname, 60, 'Card'),
    category: record.category.name ?? '',
    amountMinor: record.amountMinor,
    rewardLowerMinor: record.expectedReward.lowerMinor,
    rewardUpperMinor: record.expectedReward.upperMinor,
    baselineMinor: baselineOnePercentCents(record.amountMinor),
  };
  if (note !== undefined) {
    const cleaned = sanitizeSyncText(note, 48, '');
    if (cleaned) out.note = cleaned;
  }
  return out;
}

/**
 * Projects a local wallet into a canonical `cardwise.sync` v2 document.
 * Excludes demo cards/offers, places/coordinates, notification prefs, `extraFields`, and raw reviews.
 */
export function projectLocalWalletToSyncDoc(input: {
  origin: SyncOrigin;
  exportedAt: string;
  existingMeta?: SyncMeta;
  cards: readonly Card[];
  offers: readonly Offer[];
  recordedUses: readonly LedgerRecord[];
}): SyncDoc {
  const meta = input.existingMeta;
  const fallbackClock = meta ? Math.max(1, maxMetaClock(meta)) : 1;
  const realCards = input.cards.filter((c) => c.demo !== true);
  const realCardIds = new Set(realCards.map((c) => c.id));
  const realOffers = input.offers.filter((o) => o.demo !== true && realCardIds.has(o.cardId));

  const projectCol = <TIn extends { id: string }, TOut>(
    col: SyncEntityCollection,
    items: readonly TIn[],
    toBody: (item: TIn) => TOut,
  ): SyncRecord<TOut>[] => {
    const liveIds = new Set(items.map((x) => x.id));
    const records: SyncRecord<TOut>[] = items.map((item) => {
      const m = meta?.records[col][item.id] ?? { clock: fallbackClock, deviceId: input.origin.deviceId, deleted: false };
      return { id: item.id, clock: m.clock, deviceId: m.deviceId, deleted: false, body: toBody(item) };
    });
    for (const [id, m] of Object.entries(meta?.records[col] ?? {})) {
      if (m.deleted && !liveIds.has(id)) records.push({ id, clock: m.clock, deviceId: m.deviceId, deleted: true, body: null });
    }
    return records;
  };

  return canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: input.exportedAt,
    origin: { platform: input.origin.platform, deviceId: input.origin.deviceId },
    clock: meta ? Math.max(meta.localMaxClock, meta.knownRemoteMaxClock) : 0,
    records: {
      cards: projectCol('cards', realCards, toSyncCardBody),
      offers: projectCol('offers', realOffers, toSyncOfferBody),
      recordedUses: projectCol('recordedUses', input.recordedUses, toSyncRecordedUseBody),
    },
  });
}

function recordMutation<T>(
  existingMeta: SyncMeta,
  collection: SyncEntityCollection,
  entityId: string,
  deviceId: string,
  deleted: boolean,
  body: T | null,
): { meta: SyncMeta; record: SyncRecord<T> } {
  const nextClock = nextSafeClock(maxMetaClock(existingMeta));
  return {
    meta: {
      ...existingMeta,
      localMaxClock: nextClock,
      records: {
        ...existingMeta.records,
        [collection]: { ...existingMeta.records[collection], [entityId]: { clock: nextClock, deviceId, deleted } },
      },
    },
    record: { id: entityId, clock: nextClock, deviceId, deleted, body },
  };
}

/** Records a local create/update with strictly monotonic clock `max(local, remote) + 1`. */
export const applyLocalEdit = <T>(
  existingMeta: SyncMeta,
  collection: SyncEntityCollection,
  entityId: string,
  body: T,
  deviceId: string,
): { meta: SyncMeta; record: SyncRecord<T> } => recordMutation(existingMeta, collection, entityId, deviceId, false, body);

/** Records a local deletion tombstone with strictly monotonic clock `max(local, remote) + 1`. */
export const tombstoneRecord = <T = never>(
  existingMeta: SyncMeta,
  collection: SyncEntityCollection,
  entityId: string,
  deviceId: string,
): { meta: SyncMeta; record: SyncRecord<T> } => recordMutation<T>(existingMeta, collection, entityId, deviceId, true, null);

/**
 * Converts every live record in `doc` to a deletion tombstone at a strictly incremented clock.
 * Fixes L4: wiping a signed-in wallet NEVER resets revision to 0.
 */
export function tombstoneAllRecords(
  doc: SyncDoc,
  deviceId: string,
  exportedAt: string = doc.exportedAt,
  platform: SyncPlatform = doc.origin.platform,
): SyncDoc {
  const baseClock = Math.max(doc.clock, maxRecordClock(doc.records));
  const nextClock = nextSafeClock(baseClock);

  const wipe = <T>(items: readonly SyncRecord<T>[]): SyncRecord<T>[] =>
    items
      .map((item) =>
        item.deleted
          ? { id: item.id, clock: item.clock, deviceId: item.deviceId, deleted: true, body: null }
          : { id: item.id, clock: nextClock, deviceId, deleted: true, body: null },
      )
      .sort((a, b) => compareUtf8(a.id, b.id));

  return {
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt,
    origin: { platform, deviceId },
    clock: nextClock,
    records: {
      cards: wipe(doc.records.cards),
      offers: wipe(doc.records.offers),
      recordedUses: wipe(doc.records.recordedUses),
    },
  };
}

/** Canonical compact JSON string with UTF-8 sorted object keys and no whitespace. */
export function canonicalJsonString(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value));
}

/**
 * Total deterministic precedence order between two records with the same `id`:
 * - Returns `> 0` if `a` wins, `< 0` if `b` wins, `0` if identical.
 * - Order: higher `clock`, then higher UTF-8 `deviceId`, then `deleted: true` over `false`,
 *   then higher canonical body JSON (so even corrupt ties remain commutative/associative).
 */
export function compareRecordPrecedence<T>(a: SyncRecord<T>, b: SyncRecord<T>): number {
  if (a.clock !== b.clock) return a.clock > b.clock ? 1 : -1;
  const deviceCmp = compareUtf8(a.deviceId, b.deviceId);
  if (deviceCmp !== 0) return deviceCmp;
  if (a.deleted !== b.deleted) return a.deleted ? 1 : -1;
  return compareUtf8(canonicalJsonString(a.body), canonicalJsonString(b.body));
}

const sortById = <T extends { id: string }>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => compareUtf8(a.id, b.id));

function mergeCollection<T>(local: readonly SyncRecord<T>[], remote: readonly SyncRecord<T>[]): SyncRecord<T>[] {
  const byId = new Map<string, SyncRecord<T>>();
  for (const rec of [...local, ...remote]) {
    const prev = byId.get(rec.id);
    if (!prev || compareRecordPrecedence(rec, prev) > 0) byId.set(rec.id, rec);
  }
  return sortById(Array.from(byId.values()));
}

/** Sorts record arrays and updates `clock` to `>= max(record clocks)`. */
export function canonicalizeSyncDoc(doc: SyncDoc): SyncDoc {
  const records: SyncDocRecords = {
    cards: sortById(doc.records.cards),
    offers: sortById(doc.records.offers),
    recordedUses: sortById(doc.records.recordedUses),
  };
  const subTrackers = normalizeSubTrackers(doc.subTrackers);
  return {
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: doc.exportedAt,
    origin: { platform: doc.origin.platform, deviceId: doc.origin.deviceId },
    clock: Math.max(doc.clock, maxRecordClock(records)),
    records,
    ...(subTrackers.length > 0 ? { subTrackers } : {}),
  };
}

/** Deterministic canonical JSON serialization of a `SyncDoc`. */
export function serializeSyncDoc(doc: SyncDoc): string {
  return canonicalJsonString(canonicalizeSyncDoc(doc));
}

function pickOrigin(a: SyncOrigin, b: SyncOrigin): SyncOrigin {
  const deviceCmp = compareUtf8(a.deviceId, b.deviceId);
  if (deviceCmp !== 0) return deviceCmp > 0 ? { ...a } : { ...b };
  return compareUtf8(a.platform, b.platform) >= 0 ? { ...a } : { ...b };
}

/**
 * Pure per-record LWW merge with tombstones.
 * Strictly commutative, associative, and idempotent across canonically sorted `SyncDoc` values.
 */
export function mergeSyncDocs(local: SyncDoc, remote: SyncDoc): SyncDoc {
  const cards = mergeCollection(local.records.cards, remote.records.cards);
  const offers = mergeCollection(local.records.offers, remote.records.offers);
  const recordedUses = mergeCollection(local.records.recordedUses, remote.records.recordedUses);
  const records: SyncDocRecords = { cards, offers, recordedUses };
  const exportedAt = compareUtf8(local.exportedAt, remote.exportedAt) >= 0 ? local.exportedAt : remote.exportedAt;
  const origin = pickOrigin(local.origin, remote.origin);
  const clock = Math.max(local.clock, remote.clock, maxRecordClock(records));
  const deletedCardIds = new Set(cards.filter((c) => c.deleted).map((c) => c.id));
  const subTrackers = mergeSubTrackers(local.subTrackers, remote.subTrackers).map((sub) => {
    if (!deletedCardIds.has(sub.cardId) || isSubTrackerDeleted(sub)) return sub;
    const stamp = sub.updatedAt ?? exportedAt;
    return { ...sub, enabled: false, updatedAt: stamp, deletedAt: stamp };
  });
  return {
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt,
    origin,
    clock,
    records,
    ...(subTrackers.length > 0 ? { subTrackers } : {}),
  };
}

function diffCollection<T>(current: readonly SyncRecord<T>[], incoming: readonly SyncRecord<T>[]): SyncCollectionDiff {
  const currentById = new Map(current.map((r) => [r.id, r]));
  let added = 0;
  let updated = 0;
  let deleted = 0;

  for (const inc of incoming) {
    const cur = currentById.get(inc.id);
    if (!cur) {
      if (!inc.deleted) added += 1;
      continue;
    }
    if (compareRecordPrecedence(inc, cur) <= 0) continue;
    if (inc.deleted && !cur.deleted) {
      deleted += 1;
    } else if (!inc.deleted && cur.deleted) {
      added += 1;
    } else if (!inc.deleted && !cur.deleted) {
      if (canonicalJsonString(inc.body) !== canonicalJsonString(cur.body)) {
        updated += 1;
      }
    }
  }

  return { added, updated, deleted };
}

/** Computes `{ added, updated, deleted }` preview counts per collection when merging `incoming` into `current`. */
export function diffSyncDocs(current: SyncDoc, incoming: SyncDoc): SyncDocDiff {
  const cards = diffCollection(current.records.cards, incoming.records.cards);
  const offers = diffCollection(current.records.offers, incoming.records.offers);
  const recordedUses = diffCollection(current.records.recordedUses, incoming.records.recordedUses);
  return {
    cards,
    offers,
    recordedUses,
    total: {
      added: cards.added + offers.added + recordedUses.added,
      updated: cards.updated + offers.updated + recordedUses.updated,
      deleted: cards.deleted + offers.deleted + recordedUses.deleted,
    },
  };
}

function hasAnyRawReview(sidecar: LocalOfferReviewSidecar | undefined): boolean {
  if (!sidecar) return false;
  return (
    sidecar.bankReview !== undefined ||
    sidecar.rawBankReview !== undefined ||
    sidecar.localReview !== undefined ||
    sidecar.rawLocalReview !== undefined
  );
}

/**
 * Merges synced offers (which never contain raw review text) while preserving device-local raw review sidecars.
 * Fixes L6:
 * - Source device keeps its local raw review sidecar untouched (never wiped by remote `nil`).
 * - Receiving device without a local sidecar flags the offer `needsLocalReconfirmation: true`.
 */
export function mergeOffersPreservingLocalReviews(
  remoteSyncOffers: readonly SyncRecord<SyncOfferBody>[],
  localSidecars: Readonly<Record<string, LocalOfferReviewSidecar>>,
): MergeOffersResult {
  const offers: MergedOfferWithReviewState[] = [];
  const preservedSidecars: Record<string, LocalOfferReviewSidecar> = {};
  const needsReconfirmationOfferIds: string[] = [];
  const deletedOfferIds: string[] = [];

  for (const [id, sidecar] of Object.entries(localSidecars)) {
    if (hasAnyRawReview(sidecar)) {
      preservedSidecars[id] = { ...sidecar };
    }
  }

  const sorted = [...remoteSyncOffers].sort((a, b) => compareUtf8(a.id, b.id));
  for (const rec of sorted) {
    if (rec.deleted || !rec.body) {
      deletedOfferIds.push(rec.id);
      continue;
    }
    const sidecar = preservedSidecars[rec.id];
    const hasSidecar = hasAnyRawReview(sidecar);
    let needsReconfirm = !hasSidecar;
    if (hasSidecar && sidecar) {
      const reviewedCardId = sidecar.bankReview?.reviewedForCardId ?? sidecar.localReview?.reviewedForCardId;
      const reviewedHost = sidecar.bankReview?.merchantHost ?? sidecar.localReview?.merchantHost;
      if (reviewedCardId && reviewedCardId !== rec.body.cardId) needsReconfirm = true;
      if (reviewedHost && rec.body.sourceHost && normalizeSyncSourceHost(reviewedHost) !== rec.body.sourceHost) {
        needsReconfirm = true;
      }
    }
    if (needsReconfirm) needsReconfirmationOfferIds.push(rec.id);

    offers.push({
      id: rec.id,
      body: { ...rec.body, needsLocalReconfirmation: needsReconfirm },
      ...(sidecar ? { localSidecar: sidecar } : {}),
      needsLocalReconfirmation: needsReconfirm,
    });
  }

  return {
    offers,
    preservedSidecars,
    needsReconfirmationOfferIds,
    deletedOfferIds,
  };
}
