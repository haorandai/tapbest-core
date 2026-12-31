import { isCalendarDate, isValidCentsPerPoint, rewardMinor, toMoneyMinor, toRateBps } from './decision-primitives';
import { isBankOfferReview, isLocalOfferReview, purchaseConfirmationIsCurrent,
  type BankOfferReview, type LocalOfferReview, type PurchaseConfirmation, type PurchaseContext } from './bank-offer-review';
import { normalizedMerchantHost } from './merchant-host';
import { activeRotatingCapFor, baseEarnRateFor, buildRecommendation, cardBaseRewardMinor, CATEGORIES, earnRateFor, formatCardRateValue, hasUnactivatedRotatingBonus, pointsValuationLabel, priceOffersMinor, segmentedRotatingBaseMinor, type Card, type Category, type Offer, type Recommendation } from './reward-calculations';
import { formatUsd, localTodayIso } from './shared-helpers';
import { chooseRewardRange, type RewardRange } from './reward-ranges';
import { candidateId, dominatedPath, pathLabel, pathRateBounds, paypalAcceptance,
  type PathRow, type PaymentPath, type PayPalFacts, type PricedPath } from './payment-paths';

/** Explicit product review policy, not a guarantee from an issuer. */
export const SOURCE_REVIEW_DAYS = 30;
export type PurchaseCardFacts = { accepted: 'yes' | 'no' | 'unknown'; extraFee: string; feeDoesNotChangeRewards?: boolean };
export type CashPurchase = {
  revision: number; amount: string; merchantHost: string; paymentChannel: PurchaseContext['paymentChannel'];
  category: Category | ''; categoryConfirmed: boolean;
  qualifyingSpend: Record<string, string>; cardFacts: Record<string, PurchaseCardFacts>;
  /** Present only when the checkout may offer PayPal; absent keeps the direct-only comparison. */
  paypal?: PayPalFacts;
};
export type CashSelectionInput = { cards: Card[]; offers: Offer[]; purchase: CashPurchase; confirmation?: PurchaseConfirmation };
export type CashCandidate = RewardRange & { card: Card; path: PaymentPath; rate?: number; calculation: Recommendation; issues: string[]; sourceRefs: string[] };
export type CashSelection = {
  status: 'recommend' | 'tie' | 'needs-confirmation' | 'rates-only' | 'empty';
  selectedIds: string[]; candidates: CashCandidate[]; selectedCount: number;
  uncompared: { card: Card; reason: string }[]; issues: string[];
  /** Paths removed because the other path of the same card is never worse. */
  dominated: { candidate: CashCandidate; by: string }[];
  binding: string; confirmationCurrent: boolean;
};
const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([,v]) => v !== undefined)
    .sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => [k,stable(v)])) : value;
/** Every priced path, including ones pruned in favour of the same card's other path. */
export const allPathCandidates = (selection: Pick<CashSelection, 'candidates' | 'dominated'>): CashCandidate[] =>
  [...selection.candidates, ...selection.dominated.map((d) => d.candidate)];
/** Private local contents, never an API payload. Excludes unselected wallet contents. */
export function cashPurchaseBinding(input: CashSelectionInput): string {
  const cards = input.cards.filter((c) => c.comparisonEnabled === true).sort((a,b) => a.id.localeCompare(b.id));
  const ids = new Set(cards.map((c) => c.id));
  const offers = input.offers.filter((o) => ids.has(o.cardId)).sort((a,b) => a.id.localeCompare(b.id));
  const offerIds = new Set(offers.map((o) => o.id));
  const purchase = { ...input.purchase,
    merchantHost: normalizedMerchantHost(input.purchase.merchantHost) ?? input.purchase.merchantHost,
    qualifyingSpend: Object.fromEntries(Object.entries(input.purchase.qualifyingSpend).filter(([id]) => offerIds.has(id))),
    cardFacts: Object.fromEntries(Object.entries(input.purchase.cardFacts).filter(([id]) => ids.has(id))) };
  return JSON.stringify(stable({ cards, offers, purchase }));
}
const DAY_MS = 86_400_000;
/**
 * The one 30-day rule for every source the comparison relies on: a base-rate check date or an offer review time.
 * A date-only value reads as UTC midnight, so the rule is the same whether the source gives a day or a moment.
 */
function sourceReviewIsCurrent(reviewed: string | undefined, asOf: Date): boolean {
  const age = reviewed === undefined ? NaN : asOf.getTime() - Date.parse(reviewed);
  return Number.isFinite(age) && age >= 0 && age < SOURCE_REVIEW_DAYS * DAY_MS;
}
export function rateReviewIsCurrent(card: Card, asOf: Date): boolean {
  const r = card.rateReview;
  if (!r || r.confirmed !== true || typeof r.reference !== 'string' || !r.reference.trim() || !isCalendarDate(r.checkedOn)) return false;
  return sourceReviewIsCurrent(r.checkedOn, asOf);
}
/** The offer's review when it is well formed; null when it is missing or malformed. */
const offerReview = (offer: Offer): BankOfferReview | LocalOfferReview | null =>
  offer.bankReview !== undefined ? (isBankOfferReview(offer.bankReview) ? offer.bankReview : null)
    : (isLocalOfferReview(offer.localReview) ? offer.localReview : null);
const termsReviewIsCurrent = (review: BankOfferReview | LocalOfferReview, asOf: Date) =>
  review.conditionsConfirmed && sourceReviewIsCurrent(review.reviewedAt, asOf);
/** A shared reward cap cannot be trusted when the review that states it is missing, partial or out of date. */
const sharedCapIsUntrusted = (offer: Offer, asOf: Date) => {
  const review = offerReview(offer);
  return !review || !review.remainingUseConfirmed || !termsReviewIsCurrent(review, asOf);
};
type OfferRange = { upper: number | null; exact: boolean; issue?: string };
function inspectOffer(offer: Offer, card: Card, category: Category, amountMinor: number, p: CashPurchase, asOf: Date): OfferRange {
  const review = offerReview(offer);
  // Unpriced points offers never exclude or block a valid card; note and ignore cleanly.
  if (offer.type === 'points') {
    if (review && normalizedMerchantHost(p.merchantHost) !== review.merchantHost) return { upper: 0, exact: true };
    return { upper: 0, exact: true, issue: `${offer.name || 'Offer'}: unpriced points offer ignored in this comparison (no redemption value entered)` };
  }
  const unknown = (issue: string, upper: number | null = null): OfferRange => ({ upper, exact: false, issue: `${offer.name || 'Offer'}: ${issue}` });
  if (!review) return unknown('review the source, exact website and complete terms');
  if (review.reviewedForCardId !== card.id) return unknown('card assignment changed; review the source again');
  if (normalizedMerchantHost(p.merchantHost) !== review.merchantHost) return { upper: 0, exact: true };
  if (!termsReviewIsCurrent(review, asOf)) return unknown('complete terms review is missing or older than the 30-day product policy');
  if (offer.category !== 'Any category' && !CATEGORIES.includes(offer.category as Category)) return unknown('eligible category is unknown');
  if (offer.category !== 'Any category' && offer.category !== category) return { upper: 0, exact: true };
  const value = offer.type === 'percent' ? toRateBps(offer.value) : toMoneyMinor(offer.value);
  const minimum = toMoneyMinor(offer.minSpend);
  if (!['percent','cash'].includes(offer.type) || value === null || value <= 0 || minimum === null) return unknown('reward amount, unit or minimum spend is unconfirmed');
  const expiry = offer.expiryStatus ?? (offer.expiry ? 'date' : 'unknown');
  if (expiry === 'date' && isCalendarDate(offer.expiry) && new Date(`${offer.expiry}T23:59:59`) < asOf) return { upper: 0, exact: true };
  const qualified = toMoneyMinor(p.qualifyingSpend[offer.id]);
  if (qualified !== null && qualified <= amountMinor && qualified < minimum) return { upper: 0, exact: true };
  if (minimum > amountMinor) return { upper: 0, exact: true };
  const basis = qualified !== null && qualified <= amountMinor ? qualified : amountMinor;
  let upper = offer.type === 'percent' ? rewardMinor(basis, value) : value;
  const cap = offer.remainingCap === undefined ? undefined : toMoneyMinor(offer.remainingCap);
  // An unknown remaining cap can only reduce a reviewed reward, so it needs no invented bound.
  if (review.remainingUseConfirmed && typeof cap === 'number') upper = Math.min(upper, cap);
  const sharedCap = offer.sharedLimit ? toMoneyMinor(offer.sharedLimit.remaining) : undefined;
  if (review.remainingUseConfirmed && typeof sharedCap === 'number') upper = Math.min(upper, sharedCap);
  if (!upper) return { upper: 0, exact: true };
  if (qualified === null || qualified > amountMinor) return unknown('eligible spend is unknown or exceeds the purchase amount', upper);
  if (expiry !== 'none' && (expiry !== 'date' || !isCalendarDate(offer.expiry))) return unknown('expiry information is missing or invalid', upper);
  if (!review.activationConfirmed) return unknown('activation on this card is unconfirmed', upper);
  if (!review.remainingUseConfirmed) return unknown('remaining use and reward limits are unconfirmed', upper);
  if (cap === null || sharedCap === null || (offer.sharedLimit && !offer.sharedLimit.group.trim())) return unknown('remaining reward cap is unknown', upper);
  if (!['stackable','exclusive'].includes(offer.stacking ?? '')) return unknown('stacking terms are unknown', upper);
  return { upper, exact: true };
}

/** Why a card cannot be priced in the comparison, or an empty string when it can. Shared by the comparison and by the ledger's reward estimates. */
export function cashCardUnsupportedReason(card: Card, _offers?: readonly Offer[]): string {
  return card.demo ? 'Demo card: enter your own reviewed cash profile.'
    : card.rewardUnit === 'points' && !isValidCentsPerPoint(card.centsPerPoint) ? 'Points have no local cash valuation.'
    : card.rewardUnit === 'unknown' ? 'Reward unit is unknown.'
    : card.caveat ? 'Conditional base rewards need a supported cash profile.' : '';
}

/** What one comparison shares across its cards, payment paths and categories. */
type Run = {
  purchase: CashPurchase; asOf: Date; todayIso: string; confirmation?: PurchaseConfirmation;
  /** Purchase amount in cents; null when it is blank or unreadable. */
  amount: number | null;
  rateOnly: boolean; current: boolean;
  categories: readonly Category[];
  /** Offers are reviewed for paying the card directly; this is the context for that. */
  context: PurchaseContext;
  /** Eligible spend per offer in cents; null when it is unreadable. */
  qualifying: ReadonlyMap<string, number | null>;
};
/** One selected card with everything that does not change from path to path. */
type CardPricing = { card: Card; offers: Offer[]; rateTrusted: boolean; unknownCapGroups: ReadonlySet<string> };
type CategoryRow = { calculation: Recommendation; lower: number; upper: number | null };
type PathFacts = { accepted: PurchaseCardFacts['accepted']; fee: number | null; feeImpactUnknown: boolean; issues: string[] };

/** Checks on the purchase itself; the comparison stays unresolved while any is open. */
function purchaseIssues(run: Run): string[] {
  const { purchase: p, amount, rateOnly } = run, issues: string[] = [];
  if (rateOnly) return issues;
  if (amount === null || amount <= 0) issues.push('Enter a valid purchase amount from $0.01 to $999,999.99.');
  if (!normalizedMerchantHost(p.merchantHost)) issues.push('Enter the exact merchant website.');
  if (p.paymentChannel !== 'direct-online-card') issues.push('This comparison requires confirmed direct online card payment.');
  if (!run.current) issues.push('Confirm the entered facts for this purchase. Confirmation expires after 30 minutes or when relevant details change.');
  return issues;
}

/** Whether the merchant takes the card on this path, the extra fee, and what is still unknown about both. */
function pathFacts(card: Card, path: PaymentPath, p: CashPurchase): PathFacts {
  const issues: string[] = [];
  const paypal = path === 'paypal' ? p.paypal! : undefined;
  const facts: PurchaseCardFacts | undefined = paypal
    ? { accepted: paypalAcceptance(card, paypal), extraFee: paypal.extraFee, feeDoesNotChangeRewards: paypal.feeDoesNotChangeRewards }
    : p.cardFacts[card.id];
  const accepted: PurchaseCardFacts['accepted'] = facts?.accepted === 'yes' || facts?.accepted === 'no' ? facts.accepted : 'unknown';
  const fee = toMoneyMinor(facts?.extraFee);
  const feeImpactUnknown = fee !== null && fee > 0 && facts?.feeDoesNotChangeRewards !== true;
  if (paypal) {
    if (paypal.available === 'unknown') issues.push('Whether this checkout offers PayPal is unknown.');
    if (paypal.available !== 'no' && card.paypalLinked === undefined) issues.push('Confirm whether this card is linked in your PayPal wallet.');
    if (fee === null) {
      // Fees cannot be negative; a non-blank value that does not parse is invalid, not merely unknown.
      issues.push(String(facts?.extraFee ?? '').trim() !== ''
        ? 'PayPal extra fee must be 0 or more dollars with up to two decimals.'
        : 'PayPal extra fee is unknown. Enter 0 only when no fee is confirmed.');
    }
  } else {
    if (accepted === 'unknown') issues.push('Merchant acceptance of this card is unknown.');
    if (fee === null) issues.push('Extra card fee is unknown. Enter 0 only when no fee is confirmed.');
  }
  if (feeImpactUnknown) issues.push('Confirm that the extra fee does not change the entered reward amounts; fee-related rewards are not inferred.');
  return { accepted, fee, feeImpactUnknown, issues };
}

type BaseRewardRange = {
  lowerMinor: number;
  upperMinor: number | null;
  lowerBps: number | null;
  capUncertain: boolean;
  missingRate: boolean;
};

/**
 * Prices a single category's base reward with full rotating-cap interval honesty.
 * When an active rotating bonus carries a spend cap, remaining quarterly cap is untracked:
 * for ALL positive amounts (including `amount <= cap`), lower assumes cap exhausted (base rate)
 * and upper segments `min(amount, cap)` at the rotating rate plus any overflow at the base rate.
 */
function priceSingleCategoryBase(
  card: Card,
  category: Category,
  amountMinor: number,
  todayIso: string,
  issues: string[],
): BaseRewardRange {
  const rotCap = activeRotatingCapFor(card, category, todayIso);
  const rb = card.rotatingBonus;
  const activeRotating = !!rb && rb.activated && isCalendarDate(todayIso) && isCalendarDate(rb.startsAt) && isCalendarDate(rb.expiresAt)
    && rb.startsAt <= todayIso && todayIso <= rb.expiresAt && rb.categories.includes(category);
  const unverifiedQuarter = activeRotating && rb?.categoryVerified === false;

  if (rotCap) {
    const rateText = formatCardRateValue(rotCap.bonus.ratePercent, card.rewardUnit);
    if (unverifiedQuarter) {
      issues.push(`Verify that ${category} is in this quarter’s issuer rotating calendar (${rb!.startsAt} to ${rb!.expiresAt}).`);
    }
    if (rotCap.baseBps === null) {
      issues.push(`No confirmed base rate for ${category} when the ${formatUsd(rotCap.capMinor)} quarterly spend cap is reached or exhausted.`);
      return { lowerMinor: 0, upperMinor: null, lowerBps: null, capUncertain: true, missingRate: false };
    }
    issues.push(`Quarterly ${rateText} bonus for ${category} is capped at ${formatUsd(rotCap.capMinor)} spend; remaining quarterly cap is not tracked.`);
    const lowerMinor = cardBaseRewardMinor(card, amountMinor, rotCap.baseBps);
    const upperMinor = segmentedRotatingBaseMinor(card, amountMinor, rotCap.rotBps, rotCap.baseBps, rotCap.capMinor);
    if (upperMinor < lowerMinor) {
      throw new Error(`Invalid segmented base reward bounds: ${upperMinor} < ${lowerMinor}`);
    }
    return { lowerMinor, upperMinor, lowerBps: rotCap.baseBps, capUncertain: true, missingRate: false };
  }
  if (unverifiedQuarter && rb) {
    const rotBps = toRateBps(rb.ratePercent);
    const base = baseEarnRateFor(card, category);
    const baseBps = typeof base === 'number' ? toRateBps(base) : null;
    if (rotBps !== null && (baseBps === null || rotBps > baseBps)) {
      issues.push(`Verify that ${category} is in this quarter’s issuer rotating calendar (${rb.startsAt} to ${rb.expiresAt}).`);
      if (baseBps === null) {
        return { lowerMinor: 0, upperMinor: null, lowerBps: null, capUncertain: true, missingRate: false };
      }
      const lowerMinor = cardBaseRewardMinor(card, amountMinor, baseBps);
      const upperMinor = cardBaseRewardMinor(card, amountMinor, rotBps);
      return { lowerMinor, upperMinor, lowerBps: baseBps, capUncertain: true, missingRate: false };
    }
  }
  const bps = toRateBps(earnRateFor(card, category, todayIso));
  if (bps === null) {
    return { lowerMinor: 0, upperMinor: null, lowerBps: null, capUncertain: false, missingRate: true };
  }
  const exact = cardBaseRewardMinor(card, amountMinor, bps);
  return { lowerMinor: exact, upperMinor: exact, lowerBps: bps, capUncertain: false, missingRate: false };
}

/** The reward range for one card, path and category, with the issues found on the way appended to `issues`. */
function priceCategory(cp: CardPricing, path: PaymentPath, category: Category, run: Run, issues: string[]): CategoryRow {
  const { card, offers } = cp, { purchase: p, asOf, todayIso } = run, paypal = path === 'paypal';
  const amount = run.amount ?? 0;
  if (cp.rateTrusted && hasUnactivatedRotatingBonus(card, category, todayIso)) {
    const rb = card.rotatingBonus!;
    issues.push(`Quarterly ${formatCardRateValue(rb.ratePercent, card.rewardUnit)} bonus for ${category} (${rb.startsAt} to ${rb.expiresAt}) is not activated; using base rate.`);
  }

  let baseRange: BaseRewardRange;
  let categoryMayNotApply = false;
  if (!cp.rateTrusted) {
    baseRange = { lowerMinor: 0, upperMinor: null, lowerBps: null, capUncertain: false, missingRate: false };
  } else if (amount <= 0) {
    const bounds = pathRateBounds(card, category, path, todayIso);
    categoryMayNotApply = bounds.categoryMayNotApply;
    if (bounds.upperBps === null) issues.push(`No confirmed base rate for ${category}.`);
    baseRange = { lowerMinor: 0, upperMinor: bounds.upperBps === null ? null : 0, lowerBps: bounds.lowerBps, capUncertain: false, missingRate: bounds.upperBps === null };
  } else if (!paypal) {
    baseRange = priceSingleCategoryBase(card, category, amount, todayIso, issues);
    if (baseRange.missingRate) issues.push(`No confirmed base rate for ${category}.`);
  } else if (card.paypalRate) {
    const raw = card.paypalRate.rateBasis === 'flat' ? card.paypalRate.flatRate : card.paypalRate.rates?.[category];
    const bps = toRateBps(raw);
    if (bps === null) {
      issues.push(`No confirmed base rate for ${category}.`);
      baseRange = { lowerMinor: 0, upperMinor: null, lowerBps: null, capUncertain: false, missingRate: true };
    } else {
      const exact = cardBaseRewardMinor(card, amount, bps);
      baseRange = { lowerMinor: exact, upperMinor: exact, lowerBps: bps, capUncertain: false, missingRate: false };
    }
  } else {
    // PayPal without an explicit PayPal rate may code under `category` or fall back to `Other`:
    // segment each branch independently and take the interval union [min(low), max(high)].
    const catRange = priceSingleCategoryBase(card, category, amount, todayIso, issues);
    if (catRange.missingRate) {
      issues.push(`No confirmed base rate for ${category}.`);
      baseRange = catRange;
    } else if (category === 'Other') {
      baseRange = catRange;
    } else {
      const otherRange = priceSingleCategoryBase(card, 'Other', amount, todayIso, issues);
      if (otherRange.missingRate) {
        // Other rate not entered: worst case falls back to 0 while upper stays bounded by `category`.
        baseRange = {
          lowerMinor: 0,
          upperMinor: catRange.upperMinor,
          lowerBps: 0,
          capUncertain: catRange.capUncertain,
          missingRate: false,
        };
        categoryMayNotApply = catRange.lowerBps !== 0 || catRange.upperMinor === null || catRange.upperMinor !== 0;
      } else {
        const lowerMinor = Math.min(catRange.lowerMinor, otherRange.lowerMinor);
        const upperMinor = catRange.upperMinor === null || otherRange.upperMinor === null
          ? null
          : Math.max(catRange.upperMinor, otherRange.upperMinor);
        const lowerBps = catRange.lowerBps === null || otherRange.lowerBps === null
          ? null
          : Math.min(catRange.lowerBps, otherRange.lowerBps);
        baseRange = {
          lowerMinor,
          upperMinor,
          lowerBps,
          capUncertain: catRange.capUncertain || otherRange.capUncertain,
          missingRate: false,
        };
        categoryMayNotApply =
          catRange.lowerBps !== otherRange.lowerBps ||
          catRange.lowerMinor !== otherRange.lowerMinor ||
          catRange.upperMinor !== otherRange.upperMinor;
      }
    }
  }

  if (categoryMayNotApply) issues.push('Category rewards may not apply when paying through PayPal; the lower estimate uses the card’s Other rate, or 0 if none is entered.');
  const inspected = offers.map((offer) => inspectOffer(offer, card, category, amount, p, asOf));
  inspected.forEach((r) => { if (r.issue) issues.push(r.issue); });
  // Offers are reviewed for paying the card directly, so on the PayPal path they only raise the upper estimate.
  if (paypal) offers.forEach((offer, i) => {
    if (inspected[i]!.upper !== 0) issues.push(`${offer.name || 'Offer'}: may not apply via PayPal. It was reviewed for paying the card directly, so it counts only toward the upper estimate.`);
  });
  // Only offers that were inspected exactly are priced; the rest are in `issues` and bound the upper estimate only.
  const priced = priceOffersMinor(card, offers, { category, amountMinor: amount, asOf, qualifyingMinor: (id) => run.qualifying.get(id) ?? null,
    context: paypal ? { ...run.context, paymentChannel: 'other' } : run.context,
    skipOffers: new Set(offers.filter((_, i) => !inspected[i]!.exact)), unknownCapGroups: cp.unknownCapGroups });

  const calculation = buildRecommendation(
    card,
    baseRange.lowerBps === null ? undefined : baseRange.lowerBps / 100,
    baseRange.lowerBps,
    amount,
    priced,
  );
  const lower = calculation.totalMinor;
  let upper: number | null = baseRange.upperMinor;
  for (const o of inspected) upper = upper === null || o.upper === null ? null : upper + o.upper;
  // Only the direct path may collapse to the exact calculation when rotating cap uncertainty is not in play.
  if (path === 'direct' && !baseRange.capUncertain && inspected.every((o) => o.exact) && baseRange.upperMinor !== null && run.current) upper = lower;
  if (upper !== null && upper < lower) {
    throw new Error(`Invalid reward bounds for ${card.id}: upper (${upper}) < lower (${lower})`);
  }
  return { calculation, lower, upper };
}

/** Where each figure of a candidate came from. */
function sourceRefs(cp: CardPricing, path: PaymentPath, run: Run): string[] {
  const { card } = cp, confirmed = run.current ? run.confirmation!.confirmedAt : 'missing';
  const valuation = pointsValuationLabel(card);
  const rb = card.rotatingBonus;
  const rbCapMinor = rb?.capUsd !== undefined ? toMoneyMinor(rb.capUsd) : null;
  const rotatingRef = rb && rb.activated && rb.startsAt <= run.todayIso && run.todayIso <= rb.expiresAt
    ? [`${formatCardRateValue(rb.ratePercent, card.rewardUnit)} rotating bonus (${rb.startsAt} to ${rb.expiresAt}${rbCapMinor !== null ? `, ${formatUsd(rbCapMinor)} spend cap` : ''})`] : [];
  return [card.rateReview ? `${card.rateReview.reference} · checked ${card.rateReview.checkedOn}` : 'Base rate source missing',
    ...(valuation ? [valuation] : []), ...rotatingRef,
    path === 'paypal' ? `PayPal availability, wallet link and extra fee: user-entered for this purchase · current confirmation ${confirmed}`
      : `Merchant acceptance and extra fee: user-entered for this purchase · current confirmation ${confirmed}`,
    ...cp.offers.map((o) => o.type === 'points'
      ? `${o.name || 'Offer'}: unpriced points offer (not counted)`
      : o.bankReview ? `${o.bankReview.source.origin} · captured ${o.bankReview.source.capturedAt} · reviewed ${o.bankReview.reviewedAt ?? 'unknown'}`
      : `${o.localReview?.reference ?? 'Offer source missing'} · reviewed ${o.localReview?.reviewedAt ?? 'unknown'}`)];
}

/** One card paid one way: its candidate across the categories in play, and the net rows used to compare its two paths. */
function pricePath(cp: CardPricing, path: PaymentPath, run: Run): { candidate: CashCandidate; priced: PricedPath } {
  const { card } = cp, p = run.purchase, issues: string[] = [];
  if (!cp.rateTrusted) issues.push('Review the base rate source and check date (30-day product policy).');
  const facts = pathFacts(card, path, p);
  issues.push(...facts.issues);
  const rows = run.categories.map((category) => priceCategory(cp, path, category, run, issues));
  if (!p.categoryConfirmed && (card.rateBasis !== 'flat' || !!card.rotatingBonus || cp.offers.some((o) => o.category !== 'Any category'))
    && (rows.some((r) => r.lower !== rows[0]!.lower || r.upper !== rows[0]!.upper))) {
    issues.push('The site category is a suggestion, not issuer MCC. Confirm the category if it can change the choice.');
  }
  const net = (lowerRaw: number, upperRaw: number | null): PathRow => ({
    lowerMinor: facts.fee === null ? null : (facts.feeImpactUnknown ? 0 : lowerRaw) - facts.fee,
    upperMinor: facts.feeImpactUnknown || upperRaw === null ? null : upperRaw - (facts.fee ?? 0) });
  const lower = Math.min(...rows.map((r) => r.lower));
  const upper = rows.some((r) => r.upper === null) ? null : Math.max(...rows.map((r) => r.upper!));
  const calculation = rows.reduce((a, b) => a.lower < b.lower ? a : b).calculation;
  // `rate` is shown only in rates-only mode, where the PayPal path is never built.
  const candidate: CashCandidate = { id: candidateId(card.id, path), path, card, accepted: facts.accepted, ...net(lower, upper),
    calculation, rate: earnRateFor(card, p.category, run.todayIso), issues: [...new Set(issues)], sourceRefs: sourceRefs(cp, path, run) };
  return { candidate, priced: { accepted: facts.accepted, rows: rows.map((r) => net(r.lower, r.upper)) } };
}

/** A card's own candidates; the path another path of the same card never loses to is kept, the other is recorded as dominated. */
function priceCard(card: Card, offers: readonly Offer[], paths: readonly PaymentPath[], run: Run, result: CashSelection): void {
  const cardOffers = offers.filter((o) => o.cardId === card.id);
  const cp: CardPricing = { card, offers: cardOffers, rateTrusted: rateReviewIsCurrent(card, run.asOf),
    unknownCapGroups: new Set(cardOffers.filter((o) => o.sharedLimit && sharedCapIsUntrusted(o, run.asOf)).map((o) => o.sharedLimit!.group.trim())) };
  const entries = paths.map((path) => pricePath(cp, path, run));
  const drop = entries.length === 2 ? dominatedPath(entries[0]!.priced, entries[1]!.priced) : null;
  for (const entry of entries) {
    if (entry.candidate.path === drop) {
      const keeper = entries.find((e) => e !== entry)!;
      result.dominated.push({ candidate: entry.candidate, by: keeper.candidate.id });
    } else result.candidates.push(entry.candidate);
  }
}

/** Picks the winner from the priced candidates, or says what is missing. */
function conclude(result: CashSelection, paths: readonly PaymentPath[]): void {
  const choice = chooseRewardRange(result.candidates);
  result.status = choice.status; result.selectedIds = choice.status === 'needs-confirmation' ? [] : choice.ids;
  if (choice.status !== 'needs-confirmation') return;
  result.issues.push('Missing facts could change the best card or create a tie.');
  const possible = result.candidates.filter((c) => !choice.ids.length || choice.ids.includes(c.id));
  for (const row of possible) result.issues.push(...row.issues.map((issue) => `${pathLabel(row.card.nickname, row.path, paths.length === 2)}: ${issue}`));
  if (!result.candidates.some((c) => c.accepted === 'yes')) result.issues.push('No accepted card is confirmed.');
}

/** Only trusted arithmetic runs here. The model cannot promote a local unknown to a fact. */
export function selectCashCards(input: CashSelectionInput, asOf = new Date()): CashSelection {
  const { cards, offers, purchase: p } = input;
  const binding = cashPurchaseBinding(input);
  const current = purchaseConfirmationIsCurrent(binding, input.confirmation, asOf);
  const selected = cards.filter((c) => c.comparisonEnabled === true);
  const uncompared: CashSelection['uncompared'] = [];
  const supported = selected.filter((card) => {
    const reason = cashCardUnsupportedReason(card, offers);
    if (reason) uncompared.push({ card, reason });
    return !reason;
  });
  const result: CashSelection = { status: 'needs-confirmation', selectedIds: [], candidates: [], selectedCount: selected.length,
    uncompared, issues: [], dominated: [], binding, confirmationCurrent: current };
  if (!selected.length) { result.status = 'empty'; result.issues.push('Select the cash cards to compare. You do not need to list your full wallet.'); return result; }
  if (!supported.length) {
    result.issues.push('No supported cash card is selected.'); return result;
  }
  const rateOnly = p.amount.trim() === '';
  const run: Run = { purchase: p, asOf, todayIso: localTodayIso(asOf), confirmation: input.confirmation, amount: toMoneyMinor(p.amount), rateOnly, current,
    categories: p.categoryConfirmed && p.category ? [p.category] : CATEGORIES,
    context: { merchantHost: p.merchantHost, paymentChannel: p.paymentChannel, purchaseBinding: binding, purchaseConfirmation: input.confirmation },
    qualifying: new Map(Object.entries(p.qualifyingSpend).map(([id, raw]) => [id, toMoneyMinor(raw)])) };
  result.issues.push(...purchaseIssues(run));
  const paths: PaymentPath[] = p.paypal && !rateOnly ? ['direct', 'paypal'] : ['direct'];
  for (const card of supported) priceCard(card, offers, paths, run, result);
  if (rateOnly) { result.status = 'rates-only'; return result; }
  if (result.issues.length) return result;
  conclude(result, paths);
  return result;
}

/** Whether one selected card's own purchase facts (acceptance, extra fee, fee-impact box) could still change the result. */
export type CardFactNeed = {
  cardId: string;
  /** True when the shopper should be asked: the card could still win or tie, or a fact is already entered. */
  asked: boolean;
  /** True when the shopper has already entered an acceptance answer or an extra fee for this card. */
  entered: boolean;
  /** The most the card could earn on any path if its unknown facts all go its way; null when it has no evidence-backed bound. */
  bestCaseMinor: number | null;
};
export type CardFactNeeds = {
  cards: CardFactNeed[];
  /** The best guaranteed amount if every unknown card fact went its way; null when no candidate has one. */
  thresholdMinor: number | null;
  /** The candidate that sets the threshold, with a path label shown to the shopper. */
  leader: { cardId: string; candidateId: string; label: string; lowerMinor: number } | null;
};
/**
 * Which selected cards need purchase facts. Every candidate is priced by the engine itself in a copy of the input in which each
 * card's unknown acceptance reads "yes" and its blank extra fee reads 0; facts the shopper entered stay as entered. The threshold
 * is the largest lower bound among candidates that are not ruled out. A card is asked when some candidate of it could still reach
 * the threshold (equal counts, since a tie also needs its facts) or has no upper bound, or when the shopper already entered a fact.
 */
export function cardFactNeeds(input: CashSelectionInput, asOf = new Date()): CardFactNeeds {
  const supported = input.cards.filter((c) => c.comparisonEnabled === true && !cashCardUnsupportedReason(c, input.offers));
  const isEntered = (card: Card) => { const f = input.purchase.cardFacts[card.id];
    return (f?.accepted === 'yes' || f?.accepted === 'no') || String(f?.extraFee ?? '').trim() !== ''; };
  const askAll = (): CardFactNeeds => ({ thresholdMinor: null, leader: null,
    cards: supported.map((card) => ({ cardId: card.id, asked: true, entered: isEntered(card), bestCaseMinor: null })) });
  const amount = toMoneyMinor(input.purchase.amount);
  if (!supported.length || amount === null || amount <= 0) return askAll();
  const cardFacts: Record<string, PurchaseCardFacts> = { ...input.purchase.cardFacts };
  for (const card of supported) {
    const f = input.purchase.cardFacts[card.id];
    cardFacts[card.id] = { ...f, accepted: f?.accepted === 'no' ? 'no' : 'yes', extraFee: String(f?.extraFee ?? '').trim() === '' ? '0' : f!.extraFee };
  }
  const best: CashSelectionInput = { ...input, purchase: { ...input.purchase, cardFacts } };
  // The question is which facts matter, not whether the shopper has confirmed them yet, so the copy is priced as confirmed.
  best.confirmation = { binding: cashPurchaseBinding(best), confirmedAt: asOf.toISOString() };
  const priced = selectCashCards(best, asOf);
  const paths = priced.candidates.some((c) => c.path === 'paypal');
  const live = priced.candidates.filter((c) => c.accepted !== 'no');
  let lead: CashCandidate | null = null;
  for (const c of live) if (c.lowerMinor !== null && (lead === null || c.lowerMinor > lead.lowerMinor!)) lead = c;
  if (!lead) return askAll();
  const threshold = lead.lowerMinor!;
  return { thresholdMinor: threshold,
    leader: { cardId: lead.card.id, candidateId: lead.id, label: pathLabel(lead.card.nickname, lead.path, paths), lowerMinor: threshold },
    cards: supported.map((card) => {
      const mine = live.filter((c) => c.card.id === card.id);
      const bestCaseMinor = mine.some((c) => c.upperMinor === null) || !mine.length ? null : Math.max(...mine.map((c) => c.upperMinor!));
      const entered = isEntered(card);
      return { cardId: card.id, entered, bestCaseMinor, asked: entered || mine.some((c) => c.upperMinor === null || c.upperMinor >= threshold) };
    }) };
}
