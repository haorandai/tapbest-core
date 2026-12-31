import { isCalendarDate, isValidCentsPerPoint, MAX_MONEY_MINOR, pointsRewardMinor, rewardMinor, toCentsPerPointHundredths, toMoneyMinor, toRateBps } from './decision-primitives';
import { bankOfferExclusion, localOfferExclusion, type BankOfferReview, type LocalOfferReview, type PurchaseContext } from './bank-offer-review';
import { formatUsd, localTodayIso } from './shared-helpers';
/** The one list of reward categories; `Category` is read off it, so a category added here needs no second edit. */
export const CATEGORIES = ['Dining', 'Drugstores', 'Groceries', 'Travel', 'Chase Travel', 'Gas', 'Online shopping', 'Other'] as const;
export type Category = typeof CATEGORIES[number];
/** What a picker shows for a category. The stored key 'Chase Travel' stays as saved; only its display text is neutral. */
export const categoryLabel = (category: Category): string => category === 'Chase Travel' ? 'Issuer travel portal' : category;
export type OfferType = 'percent' | 'cash' | 'points';
export type Rates = Partial<Record<Category, number>>;
export type RotatingBonus = {
  categories: Category[];
  ratePercent: number;
  startsAt: string;
  expiresAt: string;
  activated: boolean;
  capUsd?: number;
  /** False when populated from a starter template until the user verifies this quarter's issuer categories. */
  categoryVerified?: boolean;
};
export type BrandRate = {
  brandName: string;
  domains: string[];
  rate: number;
  note?: string;
};
export type Card = {
  id: string; nickname: string; rates: Rates;
  /** Optional starter template slug (e.g. 'amex-gold') for deterministic visual skinning without nickname/ID guessing. */
  templateId?: string;
  /** UTC calendar date when this card was added to the local wallet (separate from source check and user review dates). */
  addedOn?: string;
  comparisonEnabled?: boolean; rewardUnit?: 'cash-percent' | 'points' | 'unknown';
  /** Optional local user-entered redemption valuation for points cards (0.1..20 cents per point). Never issuer cash. */
  centsPerPoint?: number;
  rateBasis?: 'flat' | 'category'; flatRate?: number;
  rateReview?: { reference: string; checkedOn: string; confirmed: boolean };
  source?: { issuer: string; url: string; checkedAt: string };
  caveat?: string; demo?: boolean;
  /** Earn rate when this card funds a PayPal checkout; covered by the same rateReview. */
  paypalRate?: { rateBasis: 'flat'; flatRate: number } | { rateBasis: 'category'; rates: Rates };
  /** One-time wallet fact: this card is linked in the shopper's PayPal wallet. */
  paypalLinked?: boolean;
  /** Optional quarterly/seasonal rotating category bonus; auto-ignored outside [startsAt, expiresAt] or when unactivated. */
  rotatingBonus?: RotatingBonus;
  /** Optional co-brand merchant-specific earn multipliers (matched by exact/subdomain hostname only). */
  brandRates?: BrandRate[];
};
export type Offer = {
  id: string; cardId: string; name: string; type: OfferType; value: number;
  minSpend: number | null; category: Category | 'Any category' | ''; expiry: string;
  expiryStatus?: 'date' | 'none' | 'unknown'; stacking?: 'stackable' | 'exclusive' | 'unknown';
  remainingCap?: number | null; sharedLimit?: { group: string; remaining: number | null }; demo?: boolean;
  /** Optional merchant domain for instant offer-stacking matching (falls back to `bankReview`/`localReview` host). */
  merchantHost?: string;
  /** Optional maximum dollar benefit cap for percentage offers. */
  maxBenefit?: number;
  bankReview?: BankOfferReview;
  localReview?: LocalOfferReview;
};
export type Recommendation = {
  card: Card; rate: number | undefined; hasRate: boolean; base: number;
  counted: { offer: Offer; amount: number }[]; excluded: string[]; adjustments: string[];
  total: number; totalMinor: number; hasKnown: boolean;
};
const offerTypes: OfferType[] = ['percent', 'cash', 'points'];
const expiryStatuses = ['date', 'none', 'unknown'] as const;
const moneyNumber = (value: unknown) => typeof value === 'number' ? toMoneyMinor(value) : null;
const todayLocal = () => localTodayIso();
const rotatingInWindow = (rb: RotatingBonus | undefined, today: string): rb is RotatingBonus =>
  !!rb && isCalendarDate(today) && isCalendarDate(rb.startsAt) && isCalendarDate(rb.expiresAt)
  && rb.startsAt <= today && today <= rb.expiresAt && toRateBps(rb.ratePercent) !== null && rb.ratePercent > 0;
export const hasUnactivatedRotatingBonus = (card: Card, category: Category | '', todayIso = todayLocal()): boolean =>
  category !== '' && rotatingInWindow(card.rotatingBonus, todayIso) && !card.rotatingBonus.activated && card.rotatingBonus.categories.includes(category);
export function cashRateFor(card: Card, category: Category | '', todayIso?: string): number | undefined {
  if (card.rewardUnit === 'points' || card.rewardUnit === 'unknown') return undefined;
  return earnRateFor(card, category, todayIso);
}
/** Formats a card rate number with its honest unit (`x` for points, `%` for cash, explicit unknown note when rewardUnit is unknown). */
export function formatCardRateValue(rate: number, rewardUnit: Card['rewardUnit']): string {
  if (rewardUnit === 'points') return `${rate}x`;
  if (rewardUnit === 'unknown') return `${rate} (unit unknown)`;
  return `${rate}%`;
}
/** Disclosure label for a points card carrying a valid user-entered valuation, or null otherwise. */
export function pointsValuationLabel(card: Pick<Card, 'rewardUnit' | 'centsPerPoint'>): string | null {
  if (card.rewardUnit !== 'points' || !isValidCentsPerPoint(card.centsPerPoint)) return null;
  return `User valuation: ${card.centsPerPoint}¢/pt, not cash`;
}
/** Numeric base earn rate excluding any quarterly rotating bonus. */
export function baseEarnRateFor(card: Card, category: Category | ''): number | undefined {
  if (card.rewardUnit === 'unknown') return undefined;
  if (card.rewardUnit === 'points' && !isValidCentsPerPoint(card.centsPerPoint)) return undefined;
  return card.rateBasis === 'flat' ? card.flatRate : category ? card.rates[category] : undefined;
}
export type ActiveRotatingCap = {
  bonus: RotatingBonus;
  rotBps: number;
  baseBps: number | null;
  capMinor: number;
};
/** Returns active rotating bonus cap details when an activated rotating bonus beats the base rate and carries a positive spend cap. */
export function activeRotatingCapFor(card: Card, category: Category | '', todayIso = todayLocal()): ActiveRotatingCap | null {
  if (!category || card.rewardUnit === 'unknown') return null;
  if (card.rewardUnit === 'points' && !isValidCentsPerPoint(card.centsPerPoint)) return null;
  const rb = card.rotatingBonus;
  if (!rotatingInWindow(rb, todayIso) || !rb.activated || !rb.categories.includes(category)) return null;
  const capMinor = rb.capUsd === undefined ? null : toMoneyMinor(rb.capUsd);
  if (capMinor === null || capMinor <= 0) return null;
  const rotBps = toRateBps(rb.ratePercent);
  if (rotBps === null || rotBps <= 0) return null;
  const base = baseEarnRateFor(card, category);
  const baseBps = typeof base === 'number' ? toRateBps(base) : null;
  if (baseBps !== null && rotBps <= baseBps) return null;
  return { bonus: rb, rotBps, baseBps, capMinor };
}
/**
 * Exact integer segmented base reward for a rotating spend cap.
 * Combines capped and overflow integer numerators before a single floor division so
 * segmented upper bounds are always monotonic (`>=` unsegmented base reward).
 */
const safeRange = (v: number, max: number) => Number.isSafeInteger(v) && v >= 0 && v <= max;

export function segmentedRotatingBaseMinor(
  card: Pick<Card, 'rewardUnit' | 'centsPerPoint'>,
  amountMinor: number,
  rotBps: number,
  baseBps: number,
  capMinor: number,
): number {
  if (!safeRange(amountMinor, MAX_MONEY_MINOR) || !safeRange(capMinor, MAX_MONEY_MINOR)
    || !safeRange(rotBps, 10_000) || !safeRange(baseBps, 10_000)) {
    throw new Error('Invalid local segmented reward calculation');
  }
  const capped = Math.min(amountMinor, capMinor);
  const excess = Math.max(0, amountMinor - capped);
  const weightedRate = capped * rotBps + excess * baseBps;
  if (card.rewardUnit === 'points') {
    const cpp = toCentsPerPointHundredths(card.centsPerPoint);
    if (cpp === null) throw new Error('Invalid local points reward calculation');
    const numerator = weightedRate * cpp;
    if (!Number.isSafeInteger(numerator)) throw new Error('Invalid local points reward calculation');
    return Math.floor(numerator / 1_000_000);
  }
  return Math.floor(weightedRate / 10_000);
}
/** Numeric earn rate: cash percentage for cash cards, or points-per-dollar for points cards with a valid local centsPerPoint. */
export function earnRateFor(card: Card, category: Category | '', todayIso = todayLocal()): number | undefined {
  const base = baseEarnRateFor(card, category);
  if (card.rewardUnit === 'unknown') return undefined;
  if (card.rewardUnit === 'points' && !isValidCentsPerPoint(card.centsPerPoint)) return undefined;
  if (category && rotatingInWindow(card.rotatingBonus, todayIso) && card.rotatingBonus.activated && card.rotatingBonus.categories.includes(category)) {
    const rotBps = toRateBps(card.rotatingBonus.ratePercent)!;
    const baseBps = base === undefined ? null : toRateBps(base);
    if (base === undefined || baseBps !== null) return Math.max(baseBps ?? 0, rotBps) / 100;
  }
  return base;
}
/** Conservative whole-cent base reward for a card from its raw rate in bps (% * 100 for cash; pts/$ * 100 for valued points). */
export function cardBaseRewardMinor(card: Pick<Card, 'rewardUnit' | 'centsPerPoint'>, amountMinor: number, rawRateBps: number): number {
  if (card.rewardUnit === 'points') {
    const cpp = toCentsPerPointHundredths(card.centsPerPoint);
    if (cpp === null) throw new Error('Invalid local points reward calculation');
    return pointsRewardMinor(amountMinor, rawRateBps, cpp);
  }
  return rewardMinor(amountMinor, rawRateBps);
}

/** What the offer pricing needs to know about one purchase. All money is integer cents. */
export type OfferPricingOptions = {
  category: Category | '';
  /** Purchase amount; null or zero prices no offer. */
  amountMinor: number | null;
  asOf: Date;
  /** The merchant, payment channel and purchase confirmation that reviewed offers are checked against. */
  context?: PurchaseContext;
  /** Eligible spend the shopper entered for a reviewed offer; null when absent or unreadable. */
  qualifyingMinor: (offerId: string) => number | null;
  /** Offers the caller has already judged not priceable. They are left out without a reason but still count toward their shared cap. */
  skipOffers?: ReadonlySet<Offer>;
  /** Shared-cap groups (trimmed names) whose remaining amount cannot be trusted: they count as exhausted. */
  unknownCapGroups?: ReadonlySet<string>;
};
export type PricedOffers = { counted: { offer: Offer; amountMinor: number }[]; excluded: string[]; adjustments: string[]; totalMinor: number };
type EligibleOffer = { offer: Offer; amountMinor: number; uncappedMinor: number };

/** Prices one card's offers for one purchase: which count, what each is worth after caps and stacking, and why the rest do not. */
export function priceOffersMinor(card: Card, cardOffers: readonly Offer[], options: OfferPricingOptions): PricedOffers {
  const { category, amountMinor, asOf, context, qualifyingMinor: qualifyingFor, skipOffers, unknownCapGroups } = options;
  const validAmount = amountMinor !== null && amountMinor > 0;
  const eligible: EligibleOffer[] = [];
  const excluded: string[] = [];
  const adjustments: string[] = [];
  const sharedCaps = new Map<string, number>();
  for (const offer of cardOffers) {
    if (!offer.sharedLimit) continue;
    const key = offer.sharedLimit.group.trim();
    const cap = unknownCapGroups?.has(key) ? 0 : moneyNumber(offer.sharedLimit.remaining) ?? 0;
    sharedCaps.set(key, Math.min(sharedCaps.get(key) ?? Infinity, cap));
  }
  for (const offer of cardOffers) {
    if (skipOffers?.has(offer)) continue;
    let qualifyingMinor = amountMinor;
    if (offer.bankReview !== undefined || offer.localReview !== undefined) {
      const reason = offer.bankReview !== undefined ? bankOfferExclusion(offer.bankReview, card.id, context, asOf)
        : localOfferExclusion(offer.localReview, card.id, context, asOf);
      if (reason) { excluded.push(`${offer.name || 'Captured offer'}: ${reason}`); continue; }
      qualifyingMinor = qualifyingFor(offer.id);
      if (qualifyingMinor === null || amountMinor === null || qualifyingMinor > amountMinor) {
        excluded.push(`${offer.name}: eligible spend for this offer is unknown or exceeds the purchase amount`); continue;
      }
    }
    const minimumMinor = moneyNumber(offer.minSpend);
    const valueMinor = offer.type === 'percent' ? toRateBps(offer.value) : toMoneyMinor(offer.value);
    if (typeof offer.name !== 'string' || !offer.name.trim() || !offerTypes.includes(offer.type) || typeof offer.value !== 'number'
      || valueMinor === null || valueMinor <= 0 || minimumMinor === null || !offer.category) {
      excluded.push(`${offer.name || 'Unnamed offer'} has missing terms or invalid numeric values`);
      continue;
    }
    const expiryStatus = offer.expiryStatus ?? (offer.expiry ? 'date' : 'unknown');
    if (!expiryStatuses.includes(expiryStatus)) { excluded.push(`${offer.name} has invalid expiry information`); continue; }
    if (expiryStatus === 'unknown') { excluded.push(`${offer.name} expiry information is missing`); continue; }
    if (expiryStatus === 'date' && !offer.expiry) { excluded.push(`${offer.name} expiry date is missing`); continue; }
    if (expiryStatus === 'date' && !isCalendarDate(offer.expiry)) { excluded.push(`${offer.name} has an unreadable expiry date`); continue; }
    if (expiryStatus === 'date' && new Date(`${offer.expiry}T23:59:59`) < asOf) { excluded.push(`${offer.name} has expired`); continue; }
    // The missing-terms check above rules out an empty offer category, so only a category mismatch is left to test.
    if (offer.category !== 'Any category' && offer.category !== category) continue;
    if (!validAmount || qualifyingMinor === null || qualifyingMinor < minimumMinor) continue;
    if (offer.type === 'points') { excluded.push(`${offer.name} is in points; no redemption value was entered`); continue; }
    if (offer.stacking !== 'stackable' && offer.stacking !== 'exclusive') { excluded.push(`${offer.name} stacking terms are unknown`); continue; }
    const individualCap = offer.remainingCap === undefined ? undefined : moneyNumber(offer.remainingCap);
    if (individualCap === null) { excluded.push(`${offer.name} remaining reward cap is unknown or invalid`); continue; }
    if (offer.sharedLimit && (!offer.sharedLimit.group.trim() || !sharedCaps.get(offer.sharedLimit.group.trim()))) {
      excluded.push(`${offer.name} shared reward cap is exhausted, unknown, or invalid`); continue;
    }
    const uncappedMinor = offer.type === 'percent' ? rewardMinor(qualifyingMinor, valueMinor) : valueMinor;
    if (uncappedMinor === 0) { excluded.push(`${offer.name} is below one cent under the conservative estimate policy`); continue; }
    const capped = Math.min(uncappedMinor, individualCap ?? Infinity);
    if (capped === 0) { excluded.push(`${offer.name} reward cap is exhausted`); continue; }
    eligible.push({ offer, amountMinor: capped, uncappedMinor });
  }
  const sum = (items: readonly { amountMinor: number }[]) => items.reduce((total, item) => total + item.amountMinor, 0);
  const applySharedCaps = (items: readonly { offer: Offer; amountMinor: number }[]) => {
    const remaining = new Map(sharedCaps);
    return items.map((item) => {
      const group = item.offer.sharedLimit?.group.trim();
      if (!group) return { offer: item.offer, amountMinor: item.amountMinor };
      const cap = remaining.get(group) ?? 0;
      const amountMinor = Math.min(item.amountMinor, cap);
      remaining.set(group, cap - amountMinor);
      return { offer: item.offer, amountMinor };
    }).filter((item) => item.amountMinor > 0);
  };
  let counted = applySharedCaps(eligible.filter((item) => item.offer.stacking === 'stackable'));
  for (const item of eligible.filter((item) => item.offer.stacking === 'exclusive')) {
    const alternative = applySharedCaps([item]);
    if (sum(alternative) > sum(counted)) counted = alternative;
  }
  for (const item of eligible) {
    const selected = counted.find((entry) => entry.offer === item.offer);
    if (!selected) excluded.push(`${item.offer.name} not counted because of stacking restrictions or a shared reward cap`);
    else if (selected.amountMinor < item.uncappedMinor) adjustments.push(`${item.offer.name} reduced to ${formatUsd(selected.amountMinor)} by a remaining reward cap`);
  }
  return { counted, excluded, adjustments, totalMinor: sum(counted) };
}

/**
 * The dollar-facing result for one card: the base reward plus the priced offers. `rate` is the percent to show and
 * `rateBps` the same rate in basis points, or null when there is no usable rate.
 */
export function buildRecommendation(card: Card, rate: number | undefined, rateBps: number | null, amountMinor: number | null, priced: PricedOffers): Recommendation {
  const validAmount = amountMinor !== null && amountMinor > 0;
  const hasRate = rateBps !== null;
  const base = hasRate && validAmount ? cardBaseRewardMinor(card, amountMinor, rateBps) : 0;
  const total = base + priced.totalMinor;
  return {
    card, rate, hasRate, base: base / 100,
    counted: priced.counted.map((item) => ({ offer: item.offer, amount: item.amountMinor / 100 })),
    excluded: priced.excluded, adjustments: priced.adjustments, total: total / 100, totalMinor: total,
    hasKnown: validAmount && (hasRate || priced.counted.length > 0),
  };
}

/**
 * Single-value reward estimate per card. When an active rotating bonus carries a spend cap,
 * this helper returns an upper estimate assuming the quarterly cap has not yet been used
 * (segmenting any spend above the cap at the base rate) and appends an adjustment note;
 * use `selectCashCards` for conservative lower/upper bounds and confirmation gating.
 */
export function calculateRecommendations(cards: Card[], offers: Offer[], category: Category | '', amount: number, asOf = new Date(), context?: PurchaseContext): Recommendation[] {
  const amountMinor = moneyNumber(amount);
  const todayIso = localTodayIso(asOf);
  const qualifyingMinor = (offerId: string) => moneyNumber(context?.qualifyingSpendByOffer?.[offerId]);
  return cards.map((card) => {
    const rate = earnRateFor(card, category, todayIso);
    const rateBps = typeof rate === 'number' ? toRateBps(rate) : null;
    const priced = priceOffersMinor(card, offers.filter((item) => item.cardId === card.id), { category, amountMinor, asOf, context, qualifyingMinor });
    const rotCap = amountMinor !== null && amountMinor > 0 ? activeRotatingCapFor(card, category, todayIso) : null;
    if (rotCap && amountMinor !== null) {
      const rateText = formatCardRateValue(rotCap.bonus.ratePercent, card.rewardUnit);
      if (amountMinor > rotCap.capMinor) {
        const excessMinor = amountMinor - rotCap.capMinor;
        const baseMinor = rotCap.baseBps !== null
          ? segmentedRotatingBaseMinor(card, amountMinor, rotCap.rotBps, rotCap.baseBps, rotCap.capMinor)
          : cardBaseRewardMinor(card, rotCap.capMinor, rotCap.rotBps);
        const capNote = rotCap.baseBps !== null
          ? `Quarterly ${rateText} bonus capped at ${formatUsd(rotCap.capMinor)} spend (remaining cap not tracked; upper estimate uses ${formatCardRateValue(rotCap.baseBps / 100, card.rewardUnit)} for remaining ${formatUsd(excessMinor)})`
          : `Quarterly ${rateText} bonus capped at ${formatUsd(rotCap.capMinor)} spend (remaining cap not tracked; base rate for remaining ${formatUsd(excessMinor)} is unknown)`;
        const total = baseMinor + priced.totalMinor;
        return {
          card, rate, hasRate: true, base: baseMinor / 100,
          counted: priced.counted.map((item) => ({ offer: item.offer, amount: item.amountMinor / 100 })),
          excluded: priced.excluded, adjustments: [...priced.adjustments, capNote], total: total / 100, totalMinor: total,
          hasKnown: true,
        };
      }
      const capNote = `Quarterly ${rateText} bonus capped at ${formatUsd(rotCap.capMinor)} spend (remaining quarterly cap is not tracked; upper estimate assumes cap available)`;
      const rec = buildRecommendation(card, rate, rateBps, amountMinor, priced);
      return { ...rec, adjustments: [...rec.adjustments, capNote] };
    }
    return buildRecommendation(card, rate, rateBps, amountMinor, priced);
  }).sort((a, b) => Number(b.hasKnown) - Number(a.hasKnown) || b.totalMinor - a.totalMinor);
}
export function getRecommendationLeaders(recommendations: Recommendation[]): Recommendation[] {
  const known = recommendations.filter((item) => item.hasKnown);
  if (!known.length) return [];
  const maximum = Math.max(...known.map((item) => item.totalMinor));
  return known.filter((item) => item.totalMinor === maximum);
}

/** With no order amount, compare only entered base rates; never invent offer eligibility or dollar rewards. */
export function getBaseRateLeaders(cards: Card[], category: Category | '', todayIso?: string): { cards: Card[]; rate: number | null; missing: boolean } {
  if (!cards.length) return { cards: [], rate: null, missing: true };
  const effectiveTenThousandths = (card: Card): number | null => {
    const rawBps = toRateBps(earnRateFor(card, category, todayIso));
    if (rawBps === null) return null;
    if (card.rewardUnit === 'points') {
      const cpp = toCentsPerPointHundredths(card.centsPerPoint);
      return cpp === null ? null : rawBps * cpp;
    }
    return rawBps * 100;
  };
  const known = cards.filter((card) => effectiveTenThousandths(card) !== null);
  const maximum = known.length ? Math.max(...known.map((card) => effectiveTenThousandths(card)!)) : null;
  return {
    cards: maximum === null ? [] : known.filter((card) => effectiveTenThousandths(card) === maximum),
    rate: maximum === null ? null : maximum / 10_000, missing: known.length < cards.length,
  };
}
