import { isCalendarDate } from './decision-primitives';
import { CATEGORIES, type Card, type Category } from './reward-calculations';

/**
 * Zero-trust cloud hot-update catalog feed schema & validator (`CatalogFeedV1`).
 * Strictly rejects unknown keys (including executable/URL fields), HTML/XSS/control chars,
 * oversized arrays, invalid dates/rates, and non-v1 schemas.
 * Automatically filters out expired hot offers when `todayIso` is supplied.
 *
 * Mirrored identically by `CardwiseCoreSwift/CatalogFeed.swift`.
 */

export const CATALOG_FEED_SCHEMA_VERSION = 1 as const;
export const DEFAULT_CATALOG_FEED_TTL_HOURS = 12;
export const MIN_CATALOG_FEED_TTL_HOURS = 1;
export const MAX_CATALOG_FEED_TTL_HOURS = 168;
export const MAX_ROTATING_OVERRIDES = 40;
export const MAX_HOT_OFFERS = 50;
export const MAX_MERCHANT_CATEGORY_OVERRIDES = 200;

export const HOT_OFFER_BENEFIT_TYPES = ['fixed_back', 'percent_back', 'bonus_points'] as const;
export type HotOfferBenefitType = typeof HOT_OFFER_BENEFIT_TYPES[number];

export type CatalogRotatingOverrideV1 = {
  cardTemplateId: string;
  startsOn: string;
  endsOn: string;
  rate: number;
  categories: Category[];
  label: string;
  capDollars?: number;
};

export type CatalogHotOfferV1 = {
  id: string;
  issuer: string;
  merchant: string;
  merchantKey: string;
  summary: string;
  benefitType: HotOfferBenefitType;
  benefitValue: number;
  minSpend: number;
  maxBenefit: number;
  expiresOn: string | null;
  verifiedOn: string;
};

export type CatalogMerchantCategoryOverrideV1 = {
  domainOrKey: string;
  category: Category;
};

export type CatalogFeedV1 = {
  schemaVersion: typeof CATALOG_FEED_SCHEMA_VERSION;
  publishedAt: string;
  ttlHours: number;
  rotatingOverrides: CatalogRotatingOverrideV1[];
  hotOffers: CatalogHotOfferV1[];
  merchantCategoryOverrides: CatalogMerchantCategoryOverrideV1[];
};

export type CatalogFeedValidationResult =
  | { ok: true; feed: CatalogFeedV1 }
  | { ok: false; error: string };

const ROOT_KEYS = new Set([
  'schemaVersion',
  'publishedAt',
  'ttlHours',
  'rotatingOverrides',
  'hotOffers',
  'merchantCategoryOverrides',
]);

const ROTATING_OVERRIDE_KEYS = new Set([
  'cardTemplateId',
  'startsOn',
  'endsOn',
  'rate',
  'categories',
  'label',
  'capDollars',
]);

const HOT_OFFER_KEYS = new Set([
  'id',
  'issuer',
  'merchant',
  'merchantKey',
  'summary',
  'benefitType',
  'benefitValue',
  'minSpend',
  'maxBenefit',
  'expiresOn',
  'verifiedOn',
]);

const MERCHANT_OVERRIDE_KEYS = new Set(['domainOrKey', 'category']);

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const UNSAFE_TEXT_RE = /[<>]|javascript:|vbscript:|data:/i;
const SAFE_ID_RE = /^[A-Za-z0-9._:-]+$/;
const SAFE_TEMPLATE_ID_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_MERCHANT_KEY_RE = /^[a-z0-9._-]+$/;
const SAFE_DOMAIN_KEY_RE = /^[a-z0-9.-]+$/;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

const isCategory = (v: unknown): v is Category =>
  typeof v === 'string' && (CATEGORIES as readonly string[]).includes(v);

const isIsoDateOrTimestamp = (v: unknown): v is string => {
  if (typeof v !== 'string') return false;
  const trimmed = v.trim();
  if (trimmed.length < 10 || trimmed.length > 40) return false;
  if (CONTROL_CHAR_RE.test(trimmed)) return false;
  if (isCalendarDate(trimmed)) return true;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) return false;
  return Number.isFinite(Date.parse(trimmed));
};

function sanitizePlainText(raw: unknown, minLen: number, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  if (CONTROL_CHAR_RE.test(raw)) return null;
  if (UNSAFE_TEXT_RE.test(raw)) return null;
  const cleaned = raw.trim();
  if (cleaned.length < minLen || cleaned.length > maxLen) return null;
  return cleaned;
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

function validateRotatingOverride(raw: unknown, idx: number): CatalogRotatingOverrideV1 | string {
  if (!isPlainObject(raw)) return `rotatingOverrides[${idx}] must be an object`;
  const badKey = hasOnlyKeys(raw, ROTATING_OVERRIDE_KEYS);
  if (badKey) return `rotatingOverrides[${idx}] has forbidden key "${badKey}"`;

  const cardTemplateId = sanitizePlainText(raw.cardTemplateId, 1, 80);
  if (!cardTemplateId || !SAFE_TEMPLATE_ID_RE.test(cardTemplateId)) {
    return `rotatingOverrides[${idx}].cardTemplateId is invalid`;
  }
  if (typeof raw.startsOn !== 'string' || !isCalendarDate(raw.startsOn)) {
    return `rotatingOverrides[${idx}].startsOn is invalid`;
  }
  if (typeof raw.endsOn !== 'string' || !isCalendarDate(raw.endsOn)) {
    return `rotatingOverrides[${idx}].endsOn is invalid`;
  }
  if (raw.startsOn > raw.endsOn) {
    return `rotatingOverrides[${idx}].startsOn must be <= endsOn`;
  }
  if (typeof raw.rate !== 'number' || !Number.isFinite(raw.rate) || raw.rate <= 0 || raw.rate > 20) {
    return `rotatingOverrides[${idx}].rate must be finite in (0, 20]`;
  }
  if (!Array.isArray(raw.categories) || raw.categories.length < 1 || raw.categories.length > 10) {
    return `rotatingOverrides[${idx}].categories must have 1..10 items`;
  }
  const categories: Category[] = [];
  for (const c of raw.categories) {
    if (!isCategory(c)) return `rotatingOverrides[${idx}].categories contains invalid category`;
    if (!categories.includes(c)) categories.push(c);
  }
  const label = sanitizePlainText(raw.label, 1, 140);
  if (!label) return `rotatingOverrides[${idx}].label is invalid`;

  const out: CatalogRotatingOverrideV1 = {
    cardTemplateId,
    startsOn: raw.startsOn,
    endsOn: raw.endsOn,
    rate: raw.rate,
    categories,
    label,
  };
  if (raw.capDollars !== undefined && raw.capDollars !== null) {
    if (
      typeof raw.capDollars !== 'number'
      || !Number.isFinite(raw.capDollars)
      || raw.capDollars < 1
      || raw.capDollars > 100_000
    ) {
      return `rotatingOverrides[${idx}].capDollars must be finite in [1, 100000]`;
    }
    out.capDollars = raw.capDollars;
  }
  return out;
}

function validateHotOffer(raw: unknown, idx: number): CatalogHotOfferV1 | string {
  if (!isPlainObject(raw)) return `hotOffers[${idx}] must be an object`;
  const badKey = hasOnlyKeys(raw, HOT_OFFER_KEYS);
  if (badKey) return `hotOffers[${idx}] has forbidden key "${badKey}"`;

  const id = sanitizePlainText(raw.id, 1, 100);
  if (!id || !SAFE_ID_RE.test(id)) return `hotOffers[${idx}].id is invalid`;
  const issuer = sanitizePlainText(raw.issuer, 1, 60);
  if (!issuer) return `hotOffers[${idx}].issuer is invalid`;
  const merchant = sanitizePlainText(raw.merchant, 1, 80);
  if (!merchant) return `hotOffers[${idx}].merchant is invalid`;
  const merchantKey = sanitizePlainText(raw.merchantKey, 1, 64);
  if (!merchantKey || !SAFE_MERCHANT_KEY_RE.test(merchantKey)) {
    return `hotOffers[${idx}].merchantKey is invalid`;
  }
  const summary = sanitizePlainText(raw.summary, 1, 140);
  if (!summary) return `hotOffers[${idx}].summary is invalid`;

  if (typeof raw.benefitType !== 'string' || !(HOT_OFFER_BENEFIT_TYPES as readonly string[]).includes(raw.benefitType)) {
    return `hotOffers[${idx}].benefitType is invalid`;
  }
  if (typeof raw.benefitValue !== 'number' || !Number.isFinite(raw.benefitValue) || raw.benefitValue <= 0 || raw.benefitValue > 5_000) {
    return `hotOffers[${idx}].benefitValue must be finite in (0, 5000]`;
  }
  if (typeof raw.minSpend !== 'number' || !Number.isFinite(raw.minSpend) || raw.minSpend < 0 || raw.minSpend > 100_000) {
    return `hotOffers[${idx}].minSpend must be finite in [0, 100000]`;
  }
  if (typeof raw.maxBenefit !== 'number' || !Number.isFinite(raw.maxBenefit) || raw.maxBenefit < 0 || raw.maxBenefit > 5_000) {
    return `hotOffers[${idx}].maxBenefit must be finite in [0, 5000]`;
  }
  let expiresOn: string | null = null;
  if (raw.expiresOn !== null && raw.expiresOn !== undefined) {
    if (typeof raw.expiresOn !== 'string' || !isCalendarDate(raw.expiresOn)) {
      return `hotOffers[${idx}].expiresOn is invalid`;
    }
    expiresOn = raw.expiresOn;
  }
  if (typeof raw.verifiedOn !== 'string' || !isCalendarDate(raw.verifiedOn)) {
    return `hotOffers[${idx}].verifiedOn is invalid`;
  }

  return {
    id,
    issuer,
    merchant,
    merchantKey,
    summary,
    benefitType: raw.benefitType as HotOfferBenefitType,
    benefitValue: raw.benefitValue,
    minSpend: raw.minSpend,
    maxBenefit: raw.maxBenefit,
    expiresOn,
    verifiedOn: raw.verifiedOn,
  };
}

function validateMerchantOverride(raw: unknown, idx: number): CatalogMerchantCategoryOverrideV1 | string {
  if (!isPlainObject(raw)) return `merchantCategoryOverrides[${idx}] must be an object`;
  const badKey = hasOnlyKeys(raw, MERCHANT_OVERRIDE_KEYS);
  if (badKey) return `merchantCategoryOverrides[${idx}] has forbidden key "${badKey}"`;

  const domainOrKey = sanitizePlainText(raw.domainOrKey, 1, 80);
  if (!domainOrKey || !SAFE_DOMAIN_KEY_RE.test(domainOrKey)) {
    return `merchantCategoryOverrides[${idx}].domainOrKey is invalid`;
  }
  if (!isCategory(raw.category)) {
    return `merchantCategoryOverrides[${idx}].category is invalid`;
  }
  return { domainOrKey, category: raw.category };
}

/** Validates an untrusted JSON string or parsed object as `CatalogFeedV1`. */
export function validateCatalogFeedV1(
  input: unknown,
  todayIso?: string,
): CatalogFeedValidationResult {
  let parsed: unknown = input;
  if (typeof input === 'string') {
    try {
      parsed = JSON.parse(input);
    } catch {
      return { ok: false, error: 'Malformed JSON' };
    }
  }
  if (!isPlainObject(parsed)) return { ok: false, error: 'Feed root must be an object' };
  const badRootKey = hasOnlyKeys(parsed, ROOT_KEYS);
  if (badRootKey) return { ok: false, error: `Forbidden root key "${badRootKey}"` };

  if (parsed.schemaVersion !== CATALOG_FEED_SCHEMA_VERSION) {
    return { ok: false, error: `Unsupported schemaVersion: expected ${CATALOG_FEED_SCHEMA_VERSION}` };
  }
  if (!isIsoDateOrTimestamp(parsed.publishedAt)) {
    return { ok: false, error: 'publishedAt must be a valid ISO date or timestamp' };
  }

  let ttlHours = DEFAULT_CATALOG_FEED_TTL_HOURS;
  if (parsed.ttlHours !== undefined && parsed.ttlHours !== null) {
    if (typeof parsed.ttlHours !== 'number' || !Number.isFinite(parsed.ttlHours)) {
      return { ok: false, error: 'ttlHours must be a finite number' };
    }
    ttlHours = Math.min(MAX_CATALOG_FEED_TTL_HOURS, Math.max(MIN_CATALOG_FEED_TTL_HOURS, parsed.ttlHours));
  }

  const rawRotating = parsed.rotatingOverrides ?? [];
  if (!Array.isArray(rawRotating)) return { ok: false, error: 'rotatingOverrides must be an array' };
  if (rawRotating.length > MAX_ROTATING_OVERRIDES) {
    return { ok: false, error: `rotatingOverrides exceeds max length ${MAX_ROTATING_OVERRIDES}` };
  }
  const rotatingOverrides: CatalogRotatingOverrideV1[] = [];
  for (let i = 0; i < rawRotating.length; i++) {
    const res = validateRotatingOverride(rawRotating[i], i);
    if (typeof res === 'string') return { ok: false, error: res };
    rotatingOverrides.push(res);
  }

  const rawHotOffers = parsed.hotOffers ?? [];
  if (!Array.isArray(rawHotOffers)) return { ok: false, error: 'hotOffers must be an array' };
  if (rawHotOffers.length > MAX_HOT_OFFERS) {
    return { ok: false, error: `hotOffers exceeds max length ${MAX_HOT_OFFERS}` };
  }
  const checkExpiry = typeof todayIso === 'string' && isCalendarDate(todayIso);
  const hotOffers: CatalogHotOfferV1[] = [];
  for (let i = 0; i < rawHotOffers.length; i++) {
    const res = validateHotOffer(rawHotOffers[i], i);
    if (typeof res === 'string') return { ok: false, error: res };
    if (checkExpiry && res.expiresOn !== null && res.expiresOn < todayIso) continue;
    hotOffers.push(res);
  }

  const rawMerchantOverrides = parsed.merchantCategoryOverrides ?? [];
  if (!Array.isArray(rawMerchantOverrides)) {
    return { ok: false, error: 'merchantCategoryOverrides must be an array' };
  }
  if (rawMerchantOverrides.length > MAX_MERCHANT_CATEGORY_OVERRIDES) {
    return { ok: false, error: `merchantCategoryOverrides exceeds max length ${MAX_MERCHANT_CATEGORY_OVERRIDES}` };
  }
  const merchantCategoryOverrides: CatalogMerchantCategoryOverrideV1[] = [];
  for (let i = 0; i < rawMerchantOverrides.length; i++) {
    const res = validateMerchantOverride(rawMerchantOverrides[i], i);
    if (typeof res === 'string') return { ok: false, error: res };
    merchantCategoryOverrides.push(res);
  }

  return {
    ok: true,
    feed: {
      schemaVersion: CATALOG_FEED_SCHEMA_VERSION,
      publishedAt: parsed.publishedAt.trim(),
      ttlHours,
      rotatingOverrides,
      hotOffers,
      merchantCategoryOverrides,
    },
  };
}

/** Parses and validates a `CatalogFeedV1` JSON string or object; returns `null` on any error. */
export function parseCatalogFeedV1(input: unknown, todayIso?: string): CatalogFeedV1 | null {
  const result = validateCatalogFeedV1(input, todayIso);
  return result.ok ? result.feed : null;
}

function cardTemplateSlugForFeed(card: Pick<Card, 'id' | 'templateId'>): string | null {
  if (typeof card.templateId === 'string' && card.templateId.trim()) {
    return card.templateId.trim().toLowerCase();
  }
  const s = card.id.trim().toLowerCase();
  if (!s) return null;
  return s.startsWith('card-') ? s.slice(5).replace(/-[0-9a-z]+-[0-9a-z]+$/, '') : s;
}

/**
 * Applies active `CatalogFeedV1` rotating bonus overrides to matching cards for `todayIso`.
 * Gracefully returns a shallow copy of `cards` if `feed` is null/empty or `todayIso` is invalid.
 * Preserves the user's `activated` flag when the override matches the card's current window.
 */
export function applyCatalogFeedRotatingOverrides(
  cards: readonly Card[],
  feed: CatalogFeedV1 | null | undefined,
  todayIso: string,
): Card[] {
  if (!feed || !feed.rotatingOverrides.length || !isCalendarDate(todayIso)) {
    return [...cards];
  }
  const activeBySlug = new Map<string, CatalogRotatingOverrideV1>();
  for (const ov of feed.rotatingOverrides) {
    if (ov.startsOn <= todayIso && todayIso <= ov.endsOn) {
      activeBySlug.set(ov.cardTemplateId.toLowerCase(), ov);
    }
  }
  if (activeBySlug.size === 0) return [...cards];

  return cards.map((card) => {
    const slug = cardTemplateSlugForFeed(card);
    if (!slug) return card;
    const ov = activeBySlug.get(slug);
    if (!ov) return card;
    const existing = card.rotatingBonus;
    // Do not overwrite a user-verified rotating window.
    if (existing && existing.categoryVerified === true && existing.startsAt <= todayIso && todayIso <= existing.expiresAt) {
      return card;
    }
    const sameWindow = !!existing && existing.startsAt === ov.startsOn && existing.expiresAt === ov.endsOn;
    return {
      ...card,
      rotatingBonus: {
        categories: [...ov.categories],
        ratePercent: ov.rate,
        startsAt: ov.startsOn,
        expiresAt: ov.endsOn,
        activated: sameWindow ? existing!.activated : false,
        categoryVerified: false,
        ...(ov.capDollars !== undefined ? { capUsd: ov.capDollars } : {}),
      },
    };
  });
}

/**
 * Resolves active (non-expired) hot offers by merging `feed.hotOffers` over `bundledOffers`.
 * Feed offers take precedence on matching `id`. Automatically filters out `expiresOn < todayIso`.
 */
export function resolveActiveHotOffers(
  bundledOffers: readonly CatalogHotOfferV1[],
  feed: CatalogFeedV1 | null | undefined,
  todayIso: string,
): CatalogHotOfferV1[] {
  const validToday = isCalendarDate(todayIso);
  const isUnexpired = (offer: CatalogHotOfferV1): boolean => {
    if (!validToday || offer.expiresOn === null) return true;
    return isCalendarDate(offer.expiresOn) && offer.expiresOn >= todayIso;
  };

  const out: CatalogHotOfferV1[] = [];
  const seen = new Set<string>();

  if (feed && feed.hotOffers.length > 0) {
    for (const offer of feed.hotOffers) {
      if (!isUnexpired(offer) || seen.has(offer.id)) continue;
      seen.add(offer.id);
      out.push(offer);
    }
  }
  for (const offer of bundledOffers) {
    if (!isUnexpired(offer) || seen.has(offer.id)) continue;
    seen.add(offer.id);
    out.push(offer);
  }
  return out;
}
