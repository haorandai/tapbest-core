import { isCalendarDate, isValidCentsPerPoint, MAX_MONEY_MINOR, rewardMinor, toCentsPerPointHundredths, toMoneyMinor, toRateBps } from './decision-primitives';
import { withoutWww } from './merchant-host';
import { cardBaseRewardMinor, earnRateFor, hasUnactivatedRotatingBonus, segmentedRotatingBaseMinor, type Card, type Category, type Offer, type RotatingBonus } from './reward-calculations';
import { isAppleCard, resolveCardNetwork, STARTER_CARD_TEMPLATES, type CardNetwork, type StarterRotatingTemplate } from './starter-cards';
import { formatUsd, localTodayIso } from './shared-helpers';
import { activeSubTrackers, evaluateSubTracker, normalizeSubTrackers, type SubTracker, type SubTrackerStatus } from './sub-tracker';
export { localTodayIso };

export type InstantPaymentMode = 'direct-card' | 'apple-pay' | 'paypal';

export type InstantRankingOptions = {
  /** Payment channel for instant ranking. Defaults to `'direct-card'` (web direct card checkout). */
  paymentMode?: InstantPaymentMode;
  /** Optional merchant host (e.g. `amazon.com`, `walmart.com`) used to detect Apple Pay unavailability. */
  hostname?: string;
  /** Optional channel context (`'online'` vs `'in-store'`, e.g. Home Depot in-store lacks Apple Pay). */
  channel?: 'online' | 'in-store';
  /** Optional merchant display name (e.g. saved iOS store name like `"Walmart Supercenter"` or `"Home Depot"`). */
  merchantName?: string;
  /** Optional purchase amount in integer cents. When positive, ranks strictly by cap-aware dollar rewards. */
  amountMinor?: number;
  /** Optional catalog override when the extended merchant catalog reports `applePayOnline: "no"`. */
  applePayUnavailableOverride?: boolean;
  /** Optional saved offers for live offer-stacking ranking when `amountMinor > 0`. */
  offers?: readonly Offer[];
  /** Optional sign-up bonus minimum-spend trackers for SUB priority ranking. */
  subTrackers?: readonly SubTracker[];
  /** When true, active SUB cards rank ahead of non-SUB cards. Defaults to true when `subTrackers` is non-empty. */
  prioritizeSub?: boolean;
};

export type AppliedInstantOffer = {
  id: string;
  name: string;
  bonusMinor: number;
};

export type InstantCardEntry = {
  card: Card;
  rate: number;
  /** Exact cash-equivalent return in ten-thousandths of a percent (6.0% => 60_000, 3.75% => 37_500). */
  effectiveTenThousandths: number;
  isPoints: boolean;
  centsPerPoint?: number;
  rotatingApplied: boolean;
  rotatingQuarter?: string;
  rotatingCapUsd?: number;
  /** True when a co-brand `card.brandRates` domain match boosted this card's rate for `options.hostname`. */
  brandRateApplied?: boolean;
  /** Matched co-brand name when `brandRateApplied` is true (e.g. `"Hilton"`, `"Amazon"`). */
  brandName?: string;
  /** Cap-aware whole-cent dollar reward for `options.amountMinor` when a positive amount is provided (includes `appliedOffer.bonusMinor` when stacked). */
  estimatedRewardMinor?: number;
  /** Base card reward in minor units before any stacked offer bonus (set when `options.amountMinor > 0`). */
  baseRewardMinor?: number;
  /** Best single applicable offer stacked onto this card when `options.amountMinor > 0`. */
  appliedOffer?: AppliedInstantOffer;
  /** True when `options.amountMinor` exceeded a known rotating/category cap and overflow was priced at the base rate. */
  capApplied?: boolean;
  /** Spend cap in USD applied to `estimatedRewardMinor` when `capApplied` is true. */
  appliedCapUsd?: number;
  /** Subtle channel note when rate depends on payment method (e.g. Apple Card 1% direct card vs 2% Apple Pay, PayPal 3%, or co-brand rate). */
  channelNote?: string;
  /** True when the card's network is known not accepted at `options.hostname` / `options.merchantName` (e.g. Amex/Discover at Costco). */
  notAccepted?: boolean;
  /** Transparent sign-up bonus tracker status when a matching `SubTracker` was supplied. */
  subStatus?: SubTrackerStatus;
};

export type UnactivatedRotatingChallenger = {
  card: Card;
  ratePercent: number;
  effectiveTenThousandths: number;
  quarter: string;
  isPoints: boolean;
  capUsd?: number;
  /** Cap-aware whole-cent dollar reward if activated for `options.amountMinor`. */
  potentialRewardMinor?: number;
};

export type InstantSavingsDelta = {
  deltaMinor: number;
  vs: 'next-best' | 'baseline-1pct';
};

export type InstantRanking = {
  category: Category;
  isEveryday: boolean;
  comparedCount: number;
  /** True only when no user-owned cards are compared and results come exclusively from synthetic demo cards. */
  isDemoOnly: boolean;
  /** Number of enabled demo cards excluded because real user-owned cards are present. */
  excludedDemoCount: number;
  paymentMode: InstantPaymentMode;
  applePayUnavailable: boolean;
  applePayUnavailableReason?: string;
  paypalUnavailable?: boolean;
  paypalUnavailableReason?: string;
  winners: InstantCardEntry[];
  runnersUp: InstantCardEntry[];
  isTie: boolean;
  unrated: Card[];
  unactivatedChallengers: UnactivatedRotatingChallenger[];
};

const hostMatches = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

const hasHost = (h: string, list: string): boolean =>
  !!h && list.split(' ').some((d) => hostMatches(h, d.includes('.') ? d : `${d}.com`));

const APPLE_DIRECT = 'apple icloud';
const APPLE_3PCT = 'nike uber ubereats walgreens duanereade acehardware exxon mobil chargepoint hertz booking';
const SUPERSTORES = 'walmart target';
const CLUBS = 'costco samsclub bjs';
const HOTELS = 'marriott hilton hyatt ihg wyndhamhotels choicehotels accor bestwestern fourseasons loewshotels omnihotels ritzcarlton caesars mgmresorts';
const OTA_OTHER = 'airbnb vrbo expedia booking hotels priceline orbitz travelocity hotwire agoda trip hopper kayak uber lyft hertz avis budget enterprise nationalcar alamo sixt turo zipcar amtrak carnival royalcaribbean ncl princess celebritycruises disneycruise.disney.go.com getyourguide viator klook';

const normHost = (hostname?: string): string => (hostname ? withoutWww(hostname.trim()).toLowerCase() : '');
const hostOrName = (host: string, name: string, domain: string, re: RegExp): boolean =>
  (!!host && hostMatches(host, domain)) || re.test(name);

/**
 * Returns a concise human-readable reason when a merchant is known not to accept Apple Pay
 * in the active channel (`amazon.com`, `walmart.com` online & in-store, `homedepot.com` in-store).
 */
export function applePayUnavailableReason(
  options?: Pick<InstantRankingOptions, 'hostname' | 'channel' | 'merchantName'>,
): string | undefined {
  if (!options) return undefined;
  const host = normHost(options.hostname);
  const name = (options.merchantName ?? '').trim().toLowerCase();
  if (hostOrName(host, name, 'amazon.com', /\bamazon\b/)) return 'Not accepted on Amazon';
  if (hostOrName(host, name, 'walmart.com', /\bwalmart\b/)) return 'Not accepted at Walmart';
  if (options.channel === 'in-store' && hostOrName(host, name, 'homedepot.com', /\bhome\s*depot\b/)) {
    return 'Not accepted in-store at Home Depot';
  }
  return undefined;
}

/** Returns a concise reason when a merchant is known not to accept PayPal (`amazon.com`, `costco.com`). */
export function paypalUnavailableReason(
  options?: Pick<InstantRankingOptions, 'hostname' | 'merchantName'>,
): string | undefined {
  if (!options) return undefined;
  const host = normHost(options.hostname);
  const name = (options.merchantName ?? '').trim().toLowerCase();
  if (hostOrName(host, name, 'amazon.com', /\bamazon\b/)) return 'Not accepted on Amazon';
  if (hostOrName(host, name, 'costco.com', /\bcostco\b/)) return 'Not accepted at Costco';
  return undefined;
}

/** True when Apple Pay is known unavailable for the given merchant/channel context. */
export function isApplePayUnavailable(
  options?: Pick<InstantRankingOptions, 'hostname' | 'channel' | 'merchantName'>,
): boolean {
  return applePayUnavailableReason(options) !== undefined;
}

function costcoRejectionReason(card: Card, isInStore: boolean): string | undefined {
  let net: CardNetwork = resolveCardNetwork(card);
  if (net === 'unknown') {
    const t = `${card.source?.issuer ?? ''} ${card.templateId ?? ''} ${card.nickname}`.toLowerCase();
    net = /\b(?:amex|american[- ]express)\b/.test(t) ? 'amex'
      : /\bdiscover\b/.test(t) ? 'discover'
        : /\bmastercard\b/.test(t) ? 'mastercard'
          : /\bvisa\b/.test(t) ? 'visa' : 'unknown';
  }
  if (net === 'amex') return 'Amex not accepted at Costco';
  if (net === 'discover') return 'Discover not accepted at Costco';
  return isInStore && net === 'mastercard' ? 'Mastercard not accepted in-store at Costco' : undefined;
}

export function quarterLabel(isoDate: string): string {
  const month = Number(isoDate.slice(5, 7));
  if (!Number.isInteger(month) || month < 1 || month > 12) return '';
  return `Q${Math.floor((month - 1) / 3) + 1}`;
}

export function formatRateNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

export function formatEffectivePercent(tenThousandths: number, minDecimals = 0): string {
  const pct = tenThousandths / 10_000;
  const fixed = pct.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  if (minDecimals === 1 && !fixed.includes('.')) return `${fixed}.0%`;
  return `${fixed}%`;
}

function formatFormulaUsd(minor: number): string {
  if (minor % 100 === 0) {
    const whole = String(Math.floor(minor / 100));
    return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  }
  return formatUsd(minor);
}

/**
 * Transparent payout calculation formula for an `InstantCardEntry`, including
 * cap splits and stacked `appliedOffer` bonuses:
 * e.g. `"$299 × 1.5% ($4.48) + $25 Offer = $29.48"`.
 */
export function formatInstantPayoutFormula(
  entry: InstantCardEntry,
  amountMinor: number,
  category: Category,
): string | null {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || entry.estimatedRewardMinor === undefined) {
    return null;
  }
  const totalStr = formatUsd(entry.estimatedRewardMinor);
  const rt = entry.isPoints && entry.centsPerPoint !== undefined
    ? `${formatRateNumber(entry.rate)}x × ${formatRateNumber(entry.centsPerPoint)}¢/pt`
    : `${formatRateNumber(entry.rate)}${entry.isPoints ? 'x' : '%'}`;
  const offerSuffix = entry.appliedOffer ? ` + ${formatFormulaUsd(entry.appliedOffer.bonusMinor)} Offer` : '';
  const baseMinor = entry.baseRewardMinor ?? (entry.estimatedRewardMinor - (entry.appliedOffer?.bonusMinor ?? 0));

  if (entry.capApplied && entry.appliedCapUsd !== undefined) {
    const capMinor = toMoneyMinor(entry.appliedCapUsd);
    const activeBps = toRateBps(entry.rate);
    if (capMinor && capMinor > 0 && amountMinor > capMinor && activeBps !== null) {
      const capRew = cardBaseRewardMinor(entry.card, capMinor, activeBps);
      const overRew = Math.max(0, baseMinor - capRew);
      const rawOver = entry.card.rateBasis === 'flat'
        ? entry.card.flatRate
        : entry.rotatingApplied
          ? entry.card.rates[category]
          : entry.card.rates.Other;
      const overRate = typeof rawOver === 'number' && Number.isFinite(rawOver) && rawOver >= 0 ? rawOver : 0;
      const overRt = entry.isPoints && entry.centsPerPoint !== undefined
        ? `${formatRateNumber(overRate)}x × ${formatRateNumber(entry.centsPerPoint)}¢/pt`
        : `${formatRateNumber(overRate)}${entry.isPoints ? 'x' : '%'}`;
      return `${formatFormulaUsd(capMinor)} × ${rt} (${formatUsd(capRew)}) + ${formatFormulaUsd(amountMinor - capMinor)} × ${overRt} (${formatUsd(overRew)})${offerSuffix} = ${totalStr}`;
    }
  }
  if (entry.appliedOffer) {
    return `${formatFormulaUsd(amountMinor)} × ${rt} (${formatUsd(baseMinor)})${offerSuffix} = ${totalStr}`;
  }
  return `${formatFormulaUsd(amountMinor)} × ${rt} = ${totalStr}`;
}

function effectiveForRate(card: Card, rateBps: number): number | null {
  if (card.rewardUnit === 'points') {
    const cpp = toCentsPerPointHundredths(card.centsPerPoint);
    return cpp === null ? null : rateBps * cpp;
  }
  return rateBps * 100;
}

const CCC_CAPS: Readonly<Partial<Record<Category, number>>> = {
  Dining: 500, Drugstores: 500, Groceries: 500, Travel: 500, Gas: 500, 'Online shopping': 500,
};
const KNOWN_TEMPLATE_CATEGORY_CAPS_USD: Readonly<Record<string, Readonly<Partial<Record<Category, number>>>>> = {
  'amex-blue-cash-everyday': { Groceries: 6000, Gas: 6000, 'Online shopping': 6000 },
  'amex-blue-cash-preferred': { Groceries: 6000 },
  'citi-custom-cash': CCC_CAPS,
  'amex-gold': { Dining: 50000, Groceries: 25000 },
  'amex-platinum': { Travel: 500000 },
  'bilt-mastercard': { Dining: 25000, Groceries: 25000 },
  'costco-anywhere-visa': { Gas: 7000 },
};

function resolvedTemplateSlug(card: Pick<Card, 'id' | 'templateId'>): string | null {
  if (typeof card.templateId === 'string' && card.templateId.trim()) return card.templateId.trim().toLowerCase();
  const s = card.id.trim().toLowerCase();
  if (!s) return null;
  return s.startsWith('card-') ? s.slice(5).replace(/-[0-9a-z]+-[0-9a-z]+$/, '') : s;
}

function coveringRotatingSchedule(
  rb: RotatingBonus,
  slug: string | null,
  todayIso: string,
): StarterRotatingTemplate | null {
  if (!isCalendarDate(todayIso) || !isCalendarDate(rb.expiresAt) || !(rb.expiresAt < todayIso) || !slug) {
    return null;
  }
  const tpl = STARTER_CARD_TEMPLATES.find((t) => t.id === slug);
  const schedules = tpl?.rotatingSchedules ?? (tpl?.rotatingBonus ? [tpl.rotatingBonus] : []);
  return schedules.find((entry) => entry.startsAt <= todayIso && todayIso <= entry.expiresAt) ?? null;
}

function rolledRotatingBonus(next: StarterRotatingTemplate, activated: boolean): RotatingBonus {
  return {
    categories: [...next.categories],
    ratePercent: next.ratePercent,
    startsAt: next.startsAt,
    expiresAt: next.expiresAt,
    activated,
    categoryVerified: false,
    ...(next.capUsd !== undefined ? { capUsd: next.capUsd } : {}),
  };
}

/**
 * Resolves a one-click rotating bonus activation/toggle for `todayIso`.
 * - Expired window with a covering starter template schedule: rolls forward to the new quarter window with `activated: true` and `categoryVerified: false` (unless `targetActivated === false`).
 * - Expired window without a covering schedule: refuses activation (returns `null`).
 * - Active or undated window: flips or sets `activated` on the existing object without dropping extra fields.
 */
export function resolveRotatingBonusUpdate(
  card: Card,
  todayIso: string,
  targetActivated?: boolean,
): RotatingBonus | null {
  const rb = card.rotatingBonus;
  if (!rb) return null;
  const expired = isCalendarDate(todayIso) && isCalendarDate(rb.expiresAt) && rb.expiresAt < todayIso;
  if (expired) {
    const next = coveringRotatingSchedule(rb, resolvedTemplateSlug(card), todayIso);
    if (next) {
      return targetActivated === false ? null : rolledRotatingBonus(next, true);
    }
    const wantActivated = targetActivated ?? !rb.activated;
    return wantActivated ? null : { ...rb, activated: false };
  }
  const wantActivated = targetActivated ?? !rb.activated;
  return wantActivated === rb.activated ? null : { ...rb, activated: wantActivated };
}

function effectiveCardForRanking(card: Card, slug: string | null, todayIso: string): Card {
  const rb = card.rotatingBonus;
  // Heal legacy unverified Discover Q4 2026 starter copies that erroneously mapped Online shopping/Gas.
  if (
    rb && slug === 'discover-it-cash-back' && rb.categoryVerified === false
    && rb.startsAt === '2026-10-01' && rb.expiresAt === '2026-12-31'
    && rb.categories.length === 2 && rb.categories.includes('Gas') && rb.categories.includes('Online shopping')
  ) {
    return { ...card, rotatingBonus: { ...rb, categories: ['Dining'] } };
  }
  // Roll forward an expired rotating bonus window to a covering template schedule (never auto-activating).
  if (rb) {
    const next = coveringRotatingSchedule(rb, slug, todayIso);
    if (next) return { ...card, rotatingBonus: rolledRotatingBonus(next, false) };
  }
  return card;
}

/** Known annual/cycle spend cap in USD for verified starter card templates (never alters stored Card schema). */
export function knownCategoryCapUsd(card: Pick<Card, 'id' | 'templateId'>, category: Category): number | undefined {
  const slug = resolvedTemplateSlug(card);
  return slug ? KNOWN_TEMPLATE_CATEGORY_CAPS_USD[slug]?.[category] : undefined;
}

function capAwareRewardMinor(
  card: Card,
  amountMinor: number,
  activeRateBps: number,
  overflowRateBps: number | null,
  capUsd: number | undefined,
): { rewardMinor: number; capApplied: boolean; appliedCapUsd?: number } {
  const capMinor = capUsd !== undefined ? toMoneyMinor(capUsd) : null;
  if (capMinor !== null && capMinor > 0 && amountMinor > capMinor) {
    const overflow = overflowRateBps !== null ? overflowRateBps : 0;
    if (activeRateBps > overflow) {
      return {
        rewardMinor: segmentedRotatingBaseMinor(card, amountMinor, activeRateBps, overflow, capMinor),
        capApplied: true,
        appliedCapUsd: capUsd,
      };
    }
  }
  return {
    rewardMinor: cardBaseRewardMinor(card, amountMinor, activeRateBps),
    capApplied: false,
  };
}

function resolveBestInstantOffer(
  card: Card,
  offers: readonly Offer[] | undefined,
  amountMinor: number,
  evalCategory: Category,
  isEveryday: boolean,
  matchHost: string,
  todayIso: string,
): AppliedInstantOffer | undefined {
  if (!offers?.length) return undefined;
  let best: AppliedInstantOffer | undefined;
  for (const offer of offers) {
    if (offer.cardId !== card.id) continue;
    if (offer.demo === true && card.demo !== true) continue;
    if (!offer.name || !offer.name.trim()) continue;
    if (typeof offer.value !== 'number' || !Number.isFinite(offer.value) || offer.value <= 0) continue;
    if (offer.expiry) {
      if (!isCalendarDate(offer.expiry) || offer.expiry < todayIso) continue;
    }
    const rawOfferHost = offer.bankReview?.merchantHost ?? offer.localReview?.merchantHost ?? offer.merchantHost;
    const offerHost = normHost(rawOfferHost);
    if (offerHost) {
      if (!matchHost || !hostMatches(matchHost, offerHost)) continue;
    } else if (offer.category !== 'Any category') {
      if (isEveryday || offer.category !== evalCategory) continue;
    }
    const minSpendMinor = offer.minSpend === null || offer.minSpend === undefined ? 0 : toMoneyMinor(offer.minSpend);
    if (minSpendMinor === null || amountMinor < minSpendMinor) continue;
    if (offer.remainingCap === 0) continue;

    let bonusMinor = 0;
    if (offer.type === 'cash') {
      bonusMinor = Math.round(offer.value * 100);
    } else if (offer.type === 'percent') {
      bonusMinor = Math.round(amountMinor * (offer.value / 100));
    } else if (offer.type === 'points') {
      const cpp = isValidCentsPerPoint(card.centsPerPoint) ? card.centsPerPoint : 1;
      bonusMinor = Math.round(offer.value * cpp);
    } else {
      continue;
    }

    if (typeof offer.maxBenefit === 'number' && Number.isFinite(offer.maxBenefit) && offer.maxBenefit > 0) {
      bonusMinor = Math.min(bonusMinor, Math.round(offer.maxBenefit * 100));
    } else if (typeof offer.remainingCap === 'number' && Number.isFinite(offer.remainingCap) && offer.remainingCap > 0) {
      bonusMinor = Math.min(bonusMinor, Math.round(offer.remainingCap * 100));
    }
    if (!Number.isSafeInteger(bonusMinor) || bonusMinor <= 0) continue;

    if (!best || bonusMinor > best.bonusMinor || (bonusMinor === best.bonusMinor && offer.id.localeCompare(best.id) < 0)) {
      best = { id: offer.id, name: offer.name, bonusMinor };
    }
  }
  return best;
}

/**
 * Concrete extra dollar savings of the top instant winner for a given purchase amount:
 * - Compares against the runner-up card when there is a sole winner and at least one runner-up.
 * - Compares against a 1% baseline when multiple cards tie for first or no runner-up exists.
 */
export function computeInstantSavingsDelta(
  ranking: InstantRanking,
  amountMinor: number | null | undefined,
): InstantSavingsDelta | null {
  if (amountMinor === null || amountMinor === undefined || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > MAX_MONEY_MINOR) {
    return null;
  }
  const top = ranking.winners[0];
  if (!top || top.estimatedRewardMinor === undefined) return null;
  if (!ranking.isTie && ranking.runnersUp.length > 0 && ranking.runnersUp[0]!.estimatedRewardMinor !== undefined) {
    const delta = top.estimatedRewardMinor - ranking.runnersUp[0]!.estimatedRewardMinor;
    return delta > 0 ? { deltaMinor: delta, vs: 'next-best' } : null;
  }
  const baseline = rewardMinor(amountMinor, 100);
  const delta = top.estimatedRewardMinor - baseline;
  return delta > 0 ? { deltaMinor: delta, vs: 'baseline-1pct' } : null;
}

/**
 * Pure 0-click instant card ranking for the standard popup's Best Card hero.
 * Respects comparisonEnabled, active rotatingBonus windows, local centsPerPoint valuations,
 * channel-aware payment modes (Apple Card 1% direct card vs 2% Apple Pay; PayPal rates),
 * and strictly cap-aware dollar ranking when `options.amountMinor` is positive.
 */
export function rankInstantCards(
  cards: readonly Card[],
  category: Category | '',
  todayIso = localTodayIso(),
  options?: InstantRankingOptions,
): InstantRanking {
  const isEveryday = category === '';
  const evalCategory: Category = category || 'Other';
  const builtInUnavailableReason = applePayUnavailableReason(options);
  const unavailableReason = builtInUnavailableReason
    ?? (options?.applePayUnavailableOverride ? 'Not accepted online here' : undefined);
  const applePayUnavailable = unavailableReason !== undefined;
  const ppUnavailableReason = paypalUnavailableReason(options);
  const paypalUnavailable = ppUnavailableReason !== undefined;
  const matchHost = normHost(options?.hostname);
  const merchantNameLower = (options?.merchantName ?? '').trim().toLowerCase();
  const isInStore = options?.channel === 'in-store';
  const isCostco = (matchHost && hostMatches(matchHost, 'costco.com')) || /\bcostco\b/.test(merchantNameLower);
  const isSuperstore = hasHost(matchHost, SUPERSTORES) || /\b(?:walmart|target)\b/.test(merchantNameLower);
  const isWholesaleClub = hasHost(matchHost, CLUBS) || /\b(?:costco|sam'?s\s*club|bj'?s)\b/.test(merchantNameLower);
  const isSuperstoreOrClub = isSuperstore || isWholesaleClub;
  const isHotelHost = hasHost(matchHost, HOTELS);
  const isOtaOtherTravelHost = hasHost(matchHost, OTA_OTHER);
  const requestedMode: InstantPaymentMode = options?.paymentMode ?? 'direct-card';
  const paymentMode: InstantPaymentMode =
    (requestedMode === 'apple-pay' && applePayUnavailable) || (requestedMode === 'paypal' && paypalUnavailable)
      ? 'direct-card'
      : requestedMode;
  const rawAmountMinor = options?.amountMinor;
  const activeAmountMinor =
    typeof rawAmountMinor === 'number' && Number.isSafeInteger(rawAmountMinor) && rawAmountMinor > 0 && rawAmountMinor <= MAX_MONEY_MINOR
      ? rawAmountMinor
      : null;

  const enabled = cards.filter((c) => c.comparisonEnabled === true);
  const realEnabled = enabled.filter((c) => c.demo !== true);
  const demoEnabled = enabled.filter((c) => c.demo === true);
  // #14: Never mix demo/sample cards with user-owned cards in instant ranking.
  const isDemoOnly = realEnabled.length === 0 && demoEnabled.length > 0;
  const excludedDemoCount = realEnabled.length > 0 ? demoEnabled.length : 0;
  const compared = realEnabled.length > 0 ? realEnabled : demoEnabled;
  const normalizedSubs = activeSubTrackers(normalizeSubTrackers(options?.subTrackers));
  const subByCardId = new Map<string, SubTracker>(normalizedSubs.map((s) => [s.cardId, s]));
  const prioritizeSubEnabled = normalizedSubs.length > 0 && (options?.prioritizeSub ?? true);
  const rated: InstantCardEntry[] = [];
  const rejected: InstantCardEntry[] = [];
  const unrated: Card[] = [];

  for (const card of compared) {
    const matchedSub = subByCardId.get(card.id);
    if (isCostco) {
      const rejectReason = costcoRejectionReason(card, isInStore);
      if (rejectReason) {
        const isPoints = card.rewardUnit === 'points' && isValidCentsPerPoint(card.centsPerPoint);
        rejected.push({
          card,
          rate: 0,
          effectiveTenThousandths: 0,
          isPoints,
          ...(isPoints ? { centsPerPoint: card.centsPerPoint } : {}),
          rotatingApplied: false,
          ...(activeAmountMinor !== null ? { estimatedRewardMinor: 0 } : {}),
          channelNote: rejectReason,
          notAccepted: true,
          ...(matchedSub ? { subStatus: evaluateSubTracker(matchedSub, todayIso, false) } : {}),
        });
        continue;
      }
    }

    const slug = resolvedTemplateSlug(card);
    const effCard = effectiveCardForRanking(card, slug, todayIso);

    let rate = earnRateFor(effCard, evalCategory, todayIso);
    let channelNote: string | undefined;
    let channelOverrideApplied = false;
    let brandRateApplied = false;
    let brandName: string | undefined;
    let merchantExclusionApplied = false;

    if (isAppleCard(card)) {
      const isDirectApple = hasHost(matchHost, APPLE_DIRECT);
      const isApple3PctPartner = !isDirectApple && hasHost(matchHost, APPLE_3PCT);
      if (isDirectApple && paymentMode !== 'paypal') {
        rate = 3;
        brandRateApplied = true;
        brandName = 'Apple';
        channelNote = '3% at Apple';
      } else if (paymentMode === 'apple-pay') {
        if (isApple3PctPartner) {
          rate = 3;
          brandRateApplied = true;
          brandName = 'Apple Pay partner';
          channelNote = '3% with Apple Pay';
        } else {
          rate = 2;
          channelNote = '2% with Apple Pay';
        }
      } else {
        rate = 1;
        channelNote = applePayUnavailable
          ? '1% direct card (Apple Pay not accepted)'
          : isApple3PctPartner && paymentMode === 'direct-card'
            ? '1% card · 3% with Apple Pay'
            : '1% without Apple Pay';
      }
      channelOverrideApplied = true;
    } else if (paymentMode === 'paypal' && card.paypalRate) {
      const ppRate = card.paypalRate.rateBasis === 'flat'
        ? card.paypalRate.flatRate
        : card.paypalRate.rates[evalCategory];
      if (typeof ppRate === 'number' && toRateBps(ppRate) !== null) {
        rate = ppRate;
        channelNote = `${formatRateNumber(ppRate)}${card.rewardUnit === 'points' ? 'x' : '%'} via PayPal`;
        channelOverrideApplied = true;
      }
    }

    // Merchant-specific category exclusions (superstores/wholesale clubs; flights-only & direct-only travel cards).
    if (!channelOverrideApplied && typeof rate === 'number') {
      const unit = card.rewardUnit === 'points' ? 'x' : '%';
      const otherRate = card.rateBasis === 'flat' ? card.flatRate : card.rates.Other;
      const downgradeToOther = (reason: string) => {
        if (typeof otherRate === 'number' && otherRate < rate!) {
          rate = otherRate;
          channelNote = `${formatRateNumber(otherRate)}${unit} · ${reason}`;
          merchantExclusionApplied = true;
        }
      };
      if (isSuperstoreOrClub && evalCategory === 'Online shopping' && (slug === 'amex-blue-cash-everyday' || slug === 'hilton-honors-american-express-surpass-card')) {
        downgradeToOther('superstores/clubs excluded');
      } else if (isSuperstoreOrClub && evalCategory === 'Groceries' && !(isWholesaleClub && slug === 'aaa-daily-advantage-visa-signature')) {
        downgradeToOther('superstores/clubs excluded');
      } else if (evalCategory === 'Travel' && matchHost) {
        if ((isHotelHost || isOtaOtherTravelHost) && (slug === 'amex-platinum' || slug === 'amex-gold')) {
          downgradeToOther('flights only');
        } else if (isOtaOtherTravelHost && slug === 'chase-sapphire-reserve') {
          downgradeToOther('direct flights/hotels only');
        }
      }
    }

    const effectiveBrandRates = card.brandRates !== undefined
      ? card.brandRates
      : slug
        ? STARTER_CARD_TEMPLATES.find((t) => t.id === slug)?.brandRates
        : undefined;

    const brandHost = matchHost || (isCostco ? 'costco.com' : '');
    if (!channelOverrideApplied && brandHost && effectiveBrandRates?.length) {
      let bestBrand: { brandName: string; rate: number } | null = null;
      for (const br of effectiveBrandRates) {
        if (toRateBps(br.rate) === null || br.rate <= 0) continue;
        if (!br.domains.some((d) => hostMatches(brandHost, withoutWww(d).toLowerCase()))) continue;
        if (!bestBrand || br.rate > bestBrand.rate) {
          bestBrand = { brandName: br.brandName, rate: br.rate };
        }
      }
      if (bestBrand && (rate === undefined || bestBrand.rate > rate)) {
        rate = bestBrand.rate;
        brandRateApplied = true;
        brandName = bestBrand.brandName;
      }
    }

    const rawBps = typeof rate === 'number' ? toRateBps(rate) : null;
    const effective = rawBps !== null ? effectiveForRate(card, rawBps) : null;
    if (rate === undefined || rawBps === null || effective === null) {
      unrated.push(card);
      continue;
    }
    const rb = effCard.rotatingBonus;
    const baseRate = card.rateBasis === 'flat' ? card.flatRate : card.rates[evalCategory];
    const baseBps = typeof baseRate === 'number' ? toRateBps(baseRate) : null;
    const rotBps = rb ? toRateBps(rb.ratePercent) : null;
    const rotatingApplied = !channelOverrideApplied && !brandRateApplied && !merchantExclusionApplied
      && !!rb && rb.activated && isCalendarDate(todayIso)
      && isCalendarDate(rb.startsAt) && isCalendarDate(rb.expiresAt)
      && rb.startsAt <= todayIso && todayIso <= rb.expiresAt
      && rb.categories.includes(evalCategory)
      && rotBps !== null && rotBps > 0 && (baseBps === null || rotBps > baseBps);
    const isPoints = card.rewardUnit === 'points' && isValidCentsPerPoint(card.centsPerPoint);

    if (brandRateApplied && brandName && !channelOverrideApplied) {
      channelNote = isPoints
        ? `${formatRateNumber(rate)}x at ${brandName} (≈${formatEffectivePercent(effective)})`
        : `${formatRateNumber(rate)}% at ${brandName}`;
    }

    let estimatedRewardMinor: number | undefined;
    let baseRewardMinor: number | undefined;
    let appliedOffer: AppliedInstantOffer | undefined;
    let capApplied: boolean | undefined;
    let appliedCapUsd: number | undefined;
    if (activeAmountMinor !== null) {
      if (brandRateApplied || merchantExclusionApplied) {
        baseRewardMinor = cardBaseRewardMinor(card, activeAmountMinor, rawBps);
      } else if (rotatingApplied && rb?.capUsd !== undefined) {
        const calc = capAwareRewardMinor(card, activeAmountMinor, rawBps, baseBps, rb.capUsd);
        baseRewardMinor = calc.rewardMinor;
        if (calc.capApplied) {
          capApplied = true;
          appliedCapUsd = calc.appliedCapUsd;
        }
      } else if (!channelOverrideApplied) {
        const catCap = knownCategoryCapUsd(card, evalCategory);
        const fallbackRate = card.rateBasis === 'flat' ? card.flatRate : card.rates.Other;
        const fallbackBps = typeof fallbackRate === 'number' ? toRateBps(fallbackRate) : null;
        const calc = capAwareRewardMinor(card, activeAmountMinor, rawBps, fallbackBps, catCap);
        baseRewardMinor = calc.rewardMinor;
        if (calc.capApplied) {
          capApplied = true;
          appliedCapUsd = calc.appliedCapUsd;
        }
      } else {
        baseRewardMinor = cardBaseRewardMinor(card, activeAmountMinor, rawBps);
      }
      appliedOffer = resolveBestInstantOffer(card, options?.offers, activeAmountMinor, evalCategory, isEveryday, matchHost, todayIso);
      estimatedRewardMinor = baseRewardMinor + (appliedOffer?.bonusMinor ?? 0);
    }

    const subStatus = matchedSub
      ? evaluateSubTracker(matchedSub, todayIso, prioritizeSubEnabled && evaluateSubTracker(matchedSub, todayIso).isActive)
      : undefined;

    rated.push({
      card,
      rate,
      effectiveTenThousandths: effective,
      isPoints,
      ...(isPoints ? { centsPerPoint: card.centsPerPoint } : {}),
      rotatingApplied,
      ...(rotatingApplied && rb ? { rotatingQuarter: quarterLabel(rb.startsAt) } : {}),
      ...(rotatingApplied && rb?.capUsd !== undefined ? { rotatingCapUsd: rb.capUsd } : {}),
      ...(brandRateApplied ? { brandRateApplied, brandName } : {}),
      ...(estimatedRewardMinor !== undefined ? { estimatedRewardMinor } : {}),
      ...(baseRewardMinor !== undefined ? { baseRewardMinor } : {}),
      ...(appliedOffer ? { appliedOffer } : {}),
      ...(capApplied ? { capApplied, appliedCapUsd } : {}),
      ...(channelNote ? { channelNote } : {}),
      ...(subStatus ? { subStatus } : {}),
    });
  }

  const tiePref = (a: InstantCardEntry, b: InstantCardEntry) =>
    Number(b.brandRateApplied === true) - Number(a.brandRateApplied === true);

  const subDeadlineKey = (entry: InstantCardEntry): string => {
    const dl = subByCardId.get(entry.card.id)?.deadlineIso;
    return dl && isCalendarDate(dl) ? dl : '9999-99-99';
  };

  const compareSubPriority = (a: InstantCardEntry, b: InstantCardEntry): number => {
    if (!prioritizeSubEnabled) return 0;
    const aActive = a.subStatus?.isPriorityApplied === true;
    const bActive = b.subStatus?.isPriorityApplied === true;
    if (aActive !== bActive) return aActive ? -1 : 1;
    if (aActive && bActive) {
      const aDl = subDeadlineKey(a);
      const bDl = subDeadlineKey(b);
      if (aDl !== bDl) return aDl < bDl ? -1 : 1;
    }
    return 0;
  };

  let winners: InstantCardEntry[];
  let runnersUp: InstantCardEntry[];
  let topEffective: number;
  let topReward: number;

  if (activeAmountMinor !== null) {
    rated.sort(
      (a, b) =>
        compareSubPriority(a, b)
        || (b.estimatedRewardMinor ?? -1) - (a.estimatedRewardMinor ?? -1)
        || b.effectiveTenThousandths - a.effectiveTenThousandths
        || tiePref(a, b),
    );
    const first = rated[0];
    topReward = first?.estimatedRewardMinor ?? -1;
    topEffective = first?.effectiveTenThousandths ?? -1;
    if (prioritizeSubEnabled && first?.subStatus?.isPriorityApplied) {
      const firstDl = subDeadlineKey(first);
      winners = rated.filter((entry) =>
        entry.subStatus?.isPriorityApplied === true
        && subDeadlineKey(entry) === firstDl
        && entry.estimatedRewardMinor === topReward,
      );
      const winnerIds = new Set(winners.map((w) => w.card.id));
      runnersUp = [...rated.filter((entry) => !winnerIds.has(entry.card.id)), ...rejected];
    } else {
      winners = rated.filter((entry) => entry.estimatedRewardMinor === topReward);
      runnersUp = [...rated.filter((entry) => (entry.estimatedRewardMinor ?? -1) < topReward), ...rejected];
    }
  } else {
    rated.sort((a, b) => compareSubPriority(a, b) || b.effectiveTenThousandths - a.effectiveTenThousandths || tiePref(a, b));
    const first = rated[0];
    topEffective = first?.effectiveTenThousandths ?? -1;
    topReward = -1;
    if (prioritizeSubEnabled && first?.subStatus?.isPriorityApplied) {
      const firstDl = subDeadlineKey(first);
      winners = rated.filter((entry) =>
        entry.subStatus?.isPriorityApplied === true
        && subDeadlineKey(entry) === firstDl
        && entry.effectiveTenThousandths === topEffective,
      );
      const winnerIds = new Set(winners.map((w) => w.card.id));
      runnersUp = [...rated.filter((entry) => !winnerIds.has(entry.card.id)), ...rejected];
    } else {
      winners = rated.filter((entry) => entry.effectiveTenThousandths === topEffective);
      runnersUp = [...rated.filter((entry) => entry.effectiveTenThousandths < topEffective), ...rejected];
    }
  }

  const unactivatedChallengers: UnactivatedRotatingChallenger[] = [];
  for (const card of compared) {
    if (isCostco && costcoRejectionReason(card, isInStore)) continue;
    if (isSuperstoreOrClub && evalCategory === 'Groceries') continue;
    const effCard = effectiveCardForRanking(card, resolvedTemplateSlug(card), todayIso);
    if (!hasUnactivatedRotatingBonus(effCard, evalCategory, todayIso) || !effCard.rotatingBonus) continue;
    const rb = effCard.rotatingBonus;
    const rotBps = toRateBps(rb.ratePercent);
    if (rotBps === null) continue;
    const potential = effectiveForRate(card, rotBps);
    if (potential === null) continue;
    if (activeAmountMinor !== null) {
      const baseRate = card.rateBasis === 'flat' ? card.flatRate : card.rates[evalCategory];
      const baseBps = typeof baseRate === 'number' ? toRateBps(baseRate) : null;
      const calc = capAwareRewardMinor(card, activeAmountMinor, rotBps, baseBps, rb.capUsd);
      const offerBonus = resolveBestInstantOffer(card, options?.offers, activeAmountMinor, evalCategory, isEveryday, matchHost, todayIso)?.bonusMinor ?? 0;
      const totalPotential = calc.rewardMinor + offerBonus;
      if (totalPotential <= topReward) continue;
      unactivatedChallengers.push({
        card,
        ratePercent: rb.ratePercent,
        effectiveTenThousandths: potential,
        quarter: quarterLabel(rb.startsAt),
        isPoints: card.rewardUnit === 'points' && isValidCentsPerPoint(card.centsPerPoint),
        ...(rb.capUsd !== undefined ? { capUsd: rb.capUsd } : {}),
        potentialRewardMinor: totalPotential,
      });
    } else {
      if (potential <= topEffective) continue;
      unactivatedChallengers.push({
        card,
        ratePercent: rb.ratePercent,
        effectiveTenThousandths: potential,
        quarter: quarterLabel(rb.startsAt),
        isPoints: card.rewardUnit === 'points' && isValidCentsPerPoint(card.centsPerPoint),
        ...(rb.capUsd !== undefined ? { capUsd: rb.capUsd } : {}),
      });
    }
  }
  unactivatedChallengers.sort((a, b) =>
    activeAmountMinor !== null
      ? (b.potentialRewardMinor ?? -1) - (a.potentialRewardMinor ?? -1) || b.effectiveTenThousandths - a.effectiveTenThousandths
      : b.effectiveTenThousandths - a.effectiveTenThousandths,
  );

  return {
    category: evalCategory,
    isEveryday,
    comparedCount: compared.length,
    isDemoOnly,
    excludedDemoCount,
    paymentMode,
    applePayUnavailable,
    ...(unavailableReason ? { applePayUnavailableReason: unavailableReason } : {}),
    ...(paypalUnavailable ? { paypalUnavailable: true, paypalUnavailableReason: ppUnavailableReason } : {}),
    winners,
    runnersUp,
    isTie: winners.length > 1,
    unrated,
    unactivatedChallengers,
  };
}
