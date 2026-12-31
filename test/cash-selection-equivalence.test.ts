import assert from 'node:assert/strict';
import test from 'node:test';
import { CATEGORIES, bankOfferExclusion, cashCardUnsupportedReason, cashPurchaseBinding, cashRateFor, calculateRecommendations, chooseRewardRange,
  dominatedPath, formatUsd, isBankOfferReview, isCalendarDate, isLocalOfferReview, localOfferExclusion, normalizedMerchantHost, candidateId, pathLabel,
  pathRateBounds, paypalAcceptance, purchaseConfirmationIsCurrent, rewardMinor, selectCashCards, toMoneyMinor, toRateBps,
  type BankOfferReview, type CashCandidate, type CashPurchase, type CashSelection, type CashSelectionInput, type Card, type Category, type LocalOfferReview, type Offer,
  type OfferType, type PathRow, type PurchaseCardFacts, type PurchaseContext, type Recommendation, type PaymentPath, type RewardRange } from '../src/index';
import { createRng, describeStats, forAll, runsFor, type Rng } from './property-testing';

/*
 * Differential test for the cash comparison engine (selectCashCards) and the dollar calculator (calculateRecommendations).
 *
 * The engine was refactored to price its bounds in integer cents instead of building stand-in cards and converting cents to dollars
 * and back. This file keeps a frozen copy of the engine as it stood before that change (the oracle, below) and runs both over a
 * deterministic set of generated small scenarios. Statuses, winners, bounds, issue messages, source lines, dominated paths and the
 * exact calculation figures must be identical. It stays so the equivalence remains documented and any later change to the engine
 * is held to the same behaviour.
 *
 * The only differences ignored are the calculation record's stand-ins: `card`, `rate`, `hasRate`, `hasKnown`, `excluded`. The oracle
 * filled them from the stand-in card it fabricated (a copy of the card with a one-entry rate table); nothing outside the engine reads them.
 * The new engine reports the real card, and a missing rate as missing. Those are asserted separately below.
 *
 * Replay one failing case: PROPERTY_SEED=<seed> PROPERTY_RUNS=1 tsx --test src/lib/cash-selection-equivalence.test.ts
 */

// ---- Frozen oracle: the engine exactly as it stood at f8a2708, before the cents-native refactor. Do not edit. ----
const OFFER_TYPES: OfferType[] = ['percent', 'cash', 'points'];
const EXPIRY_STATUSES = ['date', 'none', 'unknown'] as const;
const moneyNumber = (value: unknown) => typeof value === 'number' ? toMoneyMinor(value) : null;
const SOURCE_REVIEW_DAYS = 30;
function oracleRateReviewIsCurrent(card: Card, asOf: Date): boolean {
  const r = card.rateReview;
  if (!r || r.confirmed !== true || typeof r.reference !== 'string' || !r.reference.trim()
    || !isCalendarDate(r.checkedOn)) return false;
  // Compare calendar dates, avoiding a claim of an issuer-specific cache duration.
  const days = (Date.parse(`${asOf.toISOString().slice(0,10)}T00:00:00Z`) - Date.parse(`${r.checkedOn}T00:00:00Z`)) / 86_400_000;
  return days >= 0 && days < SOURCE_REVIEW_DAYS;
}
const reviewedRecently = (date: string | undefined, now: Date) => {
  const age = date === undefined ? NaN : now.getTime() - Date.parse(date);
  return Number.isFinite(age) && age >= 0 && age < SOURCE_REVIEW_DAYS * 86_400_000;
};
type OfferRange = { upper: number | null; exact: boolean; issue?: string };
function inspectOffer(offer: Offer, card: Card, category: Category, amountMinor: number, p: CashPurchase, asOf: Date): OfferRange {
  const review = offer.bankReview ?? offer.localReview;
  const validReview = offer.bankReview !== undefined ? isBankOfferReview(offer.bankReview) : isLocalOfferReview(offer.localReview);
  const unknown = (issue: string, upper: number | null = null): OfferRange => ({ upper, exact: false, issue: `${offer.name || 'Offer'}: ${issue}` });
  if (!validReview || !review) return unknown('review the source, exact website and complete terms');
  if (review.reviewedForCardId !== card.id) return unknown('card assignment changed; review the source again');
  if (normalizedMerchantHost(p.merchantHost) !== review.merchantHost) return { upper: 0, exact: true };
  if (!review.conditionsConfirmed || !reviewedRecently(review.reviewedAt, asOf)) return unknown('complete terms review is missing or older than the 30-day product policy');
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
export function oracleSelectCashCards(input: CashSelectionInput, asOf = new Date()): CashSelection {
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
  const amount = toMoneyMinor(p.amount);
  const rateOnly = p.amount.trim() === '';
  if (!rateOnly && (amount === null || amount <= 0)) result.issues.push('Enter a valid purchase amount from $0.01 to $999,999.99.');
  if (!rateOnly && !normalizedMerchantHost(p.merchantHost)) result.issues.push('Enter the exact merchant website.');
  if (!rateOnly && p.paymentChannel !== 'direct-online-card') result.issues.push('This comparison requires confirmed direct online card payment.');
  if (!rateOnly && !current) result.issues.push('Confirm the entered facts for this purchase. Confirmation expires after 30 minutes or when relevant details change.');
  const context: PurchaseContext = { merchantHost: p.merchantHost, paymentChannel: p.paymentChannel,
    purchaseBinding: binding, purchaseConfirmation: input.confirmation,
    qualifyingSpendByOffer: Object.fromEntries(Object.entries(p.qualifyingSpend).map(([id,raw]) => { const v = toMoneyMinor(raw); return [id,v === null ? null : v / 100]; })) };
  const categories = p.categoryConfirmed && p.category ? [p.category] : CATEGORIES;
  const paths: PaymentPath[] = p.paypal && !rateOnly ? ['direct', 'paypal'] : ['direct'];
  for (const card of supported) {
    const cardOffers = offers.filter((o) => o.cardId === card.id);
    const uncertainSharedGroups = new Set(cardOffers.filter((o) => {
      const r=o.bankReview ?? o.localReview;
      return o.sharedLimit && (!(o.bankReview ? isBankOfferReview(o.bankReview) : isLocalOfferReview(o.localReview))
        || !r?.remainingUseConfirmed || !r.conditionsConfirmed || !reviewedRecently(r.reviewedAt,asOf));
    }).map((o) => o.sharedLimit!.group.trim()));
    const rateTrusted = oracleRateReviewIsCurrent(card, asOf);
    const priced = paths.map((path) => {
      const issues: string[] = [];
      if (!rateTrusted) issues.push('Review the base rate source and check date (30-day product policy).');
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
      const pathContext: PurchaseContext = paypal ? { ...context, paymentChannel: 'other' } : context;
      const rows = categories.map((category) => {
        const bounds = rateTrusted ? pathRateBounds(card, category, path) : { lowerBps: null, upperBps: null, categoryMayNotApply: false };
        if (bounds.upperBps === null && rateTrusted) issues.push(`No confirmed base rate for ${category}.`);
        if (bounds.categoryMayNotApply) issues.push('Category rewards may not apply when paying through PayPal; the lower estimate uses the card’s Other rate, or 0 if none is entered.');
        const inspected = cardOffers.map((offer) => inspectOffer(offer, card, category, amount ?? 0, p, asOf));
        inspected.forEach((r) => { if (r.issue) issues.push(r.issue); });
        // Offers are reviewed for paying the card directly, so on the PayPal path they only raise the upper estimate.
        if (paypal) cardOffers.forEach((offer, i) => {
          if (inspected[i]!.upper !== 0) issues.push(`${offer.name || 'Offer'}: may not apply via PayPal. It was reviewed for paying the card directly, so it counts only toward the upper estimate.`);
        });
        // Keep every shared-cap record. Removing an uncertain sibling could otherwise inflate a known reward.
        const knownOffers = cardOffers.map((offer,i) => ({ ...offer,
          minSpend: inspected[i]!.exact ? offer.minSpend : null,
          sharedLimit: offer.sharedLimit && uncertainSharedGroups.has(offer.sharedLimit.group.trim())
            ? { ...offer.sharedLimit, remaining:null } : offer.sharedLimit }));
        const pricedCard: Card = { ...card, rewardUnit: 'cash-percent', rateBasis: 'category',
          rates: { [category]: bounds.lowerBps === null ? 0 : bounds.lowerBps / 100 } };
        const calculation = oracleCalculate([pricedCard], knownOffers, category, (amount ?? 0) / 100, asOf, pathContext)[0]!;
        const allExact = inspected.every((o) => o.exact);
        let upper: number | null = bounds.upperBps === null ? null : rewardMinor(amount ?? 0, bounds.upperBps);
        for (const o of inspected) upper = upper === null || o.upper === null ? null : upper + o.upper;
        // Only the direct path may collapse to the exact calculation. On the PayPal path the calculation
        // excludes offers reviewed for direct payment, which must still count toward the upper bound.
        if (path === 'direct' && allExact && bounds.upperBps !== null && current) upper = calculation.totalMinor;
        return { calculation, lower: calculation.totalMinor, upper };
      });
      if (!p.categoryConfirmed && (card.rateBasis !== 'flat' || cardOffers.some((o) => o.category !== 'Any category'))
        && (rows.some((r) => r.lower !== rows[0]!.lower || r.upper !== rows[0]!.upper))) {
        issues.push('The site category is a suggestion, not issuer MCC. Confirm the category if it can change the choice.');
      }
      const net = (lowerRaw: number, upperRaw: number | null): PathRow => ({
        lowerMinor: fee === null ? null : (feeImpactUnknown ? 0 : lowerRaw) - fee,
        upperMinor: feeImpactUnknown || upperRaw === null ? null : upperRaw - (fee ?? 0) });
      const lower = Math.min(...rows.map((r) => r.lower));
      const upper = rows.some((r) => r.upper === null) ? null : Math.max(...rows.map((r) => r.upper!));
      const calculation = rows.reduce((a,b) => a.lower < b.lower ? a : b).calculation;
      // `rate` is shown only in rates-only mode, where the PayPal path is never built.
      const candidate: CashCandidate = { id: candidateId(card.id, path), path, card, accepted, ...net(lower, upper),
        calculation, rate: cashRateFor(card,p.category), issues: [...new Set(issues)],
        sourceRefs: [card.rateReview ? `${card.rateReview.reference} · checked ${card.rateReview.checkedOn}` : 'Base rate source missing',
          paypal ? `PayPal availability, wallet link and extra fee: user-entered for this purchase · current confirmation ${current ? input.confirmation!.confirmedAt : 'missing'}`
            : `Merchant acceptance and extra fee: user-entered for this purchase · current confirmation ${current ? input.confirmation!.confirmedAt : 'missing'}`,
          ...cardOffers.map((o) => o.bankReview ? `${o.bankReview.source.origin} · captured ${o.bankReview.source.capturedAt} · reviewed ${o.bankReview.reviewedAt ?? 'unknown'}`
            : `${o.localReview?.reference ?? 'Offer source missing'} · reviewed ${o.localReview?.reviewedAt ?? 'unknown'}`)] };
      return { candidate, path: { accepted, rows: rows.map((r) => net(r.lower, r.upper)) } };
    });
    const drop = priced.length === 2 ? dominatedPath(priced[0]!.path, priced[1]!.path) : null;
    for (const entry of priced) {
      if (entry.candidate.path === drop) {
        const keeper = priced.find((e) => e !== entry)!;
        result.dominated.push({ candidate: entry.candidate, by: keeper.candidate.id });
      } else result.candidates.push(entry.candidate);
    }
  }
  if (rateOnly) { result.status = 'rates-only'; return result; }
  if (result.issues.length) return result;
  const choice = chooseRewardRange(result.candidates);
  result.status = choice.status; result.selectedIds = choice.status === 'needs-confirmation' ? [] : choice.ids;
  if (choice.status === 'needs-confirmation') {
    result.issues.push('Missing facts could change the best card or create a tie.');
    const possible = result.candidates.filter((c) => !choice.ids.length || choice.ids.includes(c.id));
    for (const row of possible) result.issues.push(...row.issues.map((issue) => `${pathLabel(row.card.nickname, row.path, paths.length === 2)}: ${issue}`));
    if (!result.candidates.some((c) => c.accepted === 'yes')) result.issues.push('No accepted card is confirmed.');
  }
  return result;
}

export function oracleCalculate(cards: Card[], offers: Offer[], category: Category | '', amount: number, asOf = new Date(), context?: PurchaseContext): Recommendation[] {
  const amountMinor = moneyNumber(amount);
  const validAmount = amountMinor !== null && amountMinor > 0;
  return cards.map((card) => {
    const rate = cashRateFor(card, category);
    const rateBps = typeof rate === 'number' ? toRateBps(rate) : null;
    const hasRate = rateBps !== null;
    const base = rateBps !== null && validAmount ? rewardMinor(amountMinor, rateBps) : 0;
    // All working amounts are cents; convert only at the result boundary.
    let counted: Recommendation['counted'] = [];
    const eligible: Recommendation['counted'] = [];
    const excluded: string[] = [];
    const adjustments: string[] = [];
    const cardOffers = offers.filter((item) => item.cardId === card.id);
    const sharedCaps = new Map<string, number>();
    for (const offer of cardOffers) {
      if (!offer.sharedLimit) continue;
      const key = offer.sharedLimit.group.trim();
      const cap = moneyNumber(offer.sharedLimit.remaining) ?? 0;
      sharedCaps.set(key, Math.min(sharedCaps.get(key) ?? Infinity, cap));
    }
    for (const offer of cardOffers) {
      let qualifyingMinor = amountMinor;
      if (offer.bankReview !== undefined || offer.localReview !== undefined) {
        const reason = offer.bankReview !== undefined ? bankOfferExclusion(offer.bankReview, card.id, context, asOf)
          : localOfferExclusion(offer.localReview, card.id, context, asOf);
        if (reason) { excluded.push(`${offer.name || 'Captured offer'}: ${reason}`); continue; }
        qualifyingMinor = moneyNumber(context?.qualifyingSpendByOffer?.[offer.id]);
        if (qualifyingMinor === null || amountMinor === null || qualifyingMinor > amountMinor) {
          excluded.push(`${offer.name}: eligible spend for this offer is unknown or exceeds the purchase amount`); continue;
        }
      }
      const minimumMinor = moneyNumber(offer.minSpend);
      const valueMinor = offer.type === 'percent' ? toRateBps(offer.value) : toMoneyMinor(offer.value);
      if (!offer.name.trim() || !OFFER_TYPES.includes(offer.type) || typeof offer.value !== 'number'
        || valueMinor === null || valueMinor <= 0 || minimumMinor === null || !offer.category) {
        excluded.push(`${offer.name || 'Unnamed offer'} has missing terms or invalid numeric values`);
        continue;
      }
      const expiryStatus = offer.expiryStatus ?? (offer.expiry ? 'date' : 'unknown');
      if (!EXPIRY_STATUSES.includes(expiryStatus)) { excluded.push(`${offer.name} has invalid expiry information`); continue; }
      if (expiryStatus === 'unknown') { excluded.push(`${offer.name} expiry information is missing`); continue; }
      if (expiryStatus === 'date' && !offer.expiry) { excluded.push(`${offer.name} expiry date is missing`); continue; }
      if (expiryStatus === 'date' && !isCalendarDate(offer.expiry)) { excluded.push(`${offer.name} has an unreadable expiry date`); continue; }
      if (expiryStatus === 'date' && new Date(`${offer.expiry}T23:59:59`) < asOf) { excluded.push(`${offer.name} has expired`); continue; }
      if (!category && offer.category !== 'Any category') continue;
      if (offer.category !== 'Any category' && offer.category !== category) continue;
      if (!validAmount || qualifyingMinor === null || qualifyingMinor < minimumMinor) continue;
      if (offer.type === 'points') { excluded.push(`${offer.name} is in points; no redemption value was entered`); continue; }
      if (offer.stacking !== 'stackable' && offer.stacking !== 'exclusive') { excluded.push(`${offer.name} stacking terms are unknown`); continue; }
      const individualCap = offer.remainingCap === undefined ? undefined : moneyNumber(offer.remainingCap);
      if (individualCap === null) { excluded.push(`${offer.name} remaining reward cap is unknown or invalid`); continue; }
      if (offer.sharedLimit && (!offer.sharedLimit.group.trim() || !sharedCaps.get(offer.sharedLimit.group.trim()))) {
        excluded.push(`${offer.name} shared reward cap is exhausted, unknown, or invalid`); continue;
      }
      const offerAmount = offer.type === 'percent' ? rewardMinor(qualifyingMinor, valueMinor) : valueMinor;
      if (offerAmount === 0) { excluded.push(`${offer.name} is below one cent under the conservative estimate policy`); continue; }
      const capped = Math.min(offerAmount, individualCap ?? Infinity);
      if (capped === 0) { excluded.push(`${offer.name} reward cap is exhausted`); continue; }
      eligible.push({ offer, amount: capped });
    }
    const applySharedCaps = (items: Recommendation['counted']) => {
      const remaining = new Map(sharedCaps);
      return items.map((item) => {
        const group = item.offer.sharedLimit?.group.trim();
        if (!group) return { ...item };
        const cap = remaining.get(group) ?? 0;
        const amount = Math.min(item.amount, cap);
        remaining.set(group, cap - amount);
        return { offer: item.offer, amount };
      }).filter((item) => item.amount > 0);
    };
    counted = applySharedCaps(eligible.filter((item) => item.offer.stacking === 'stackable'));
    const sum = (items: Recommendation['counted']) => items.reduce((total, item) => total + item.amount, 0);
    for (const item of eligible.filter((item) => item.offer.stacking === 'exclusive')) {
      const alternative = applySharedCaps([item]);
      if (sum(alternative) > sum(counted)) counted = alternative;
    }
    for (const item of eligible) {
      const selected = counted.find((entry) => entry.offer === item.offer);
      if (!selected) excluded.push(`${item.offer.name} not counted because of stacking restrictions or a shared reward cap`);
      else {
        const basis = item.offer.bankReview || item.offer.localReview ? moneyNumber(context?.qualifyingSpendByOffer?.[item.offer.id])! : amountMinor!;
        const uncapped = item.offer.type === 'percent' ? rewardMinor(basis, toRateBps(item.offer.value)!) : toMoneyMinor(item.offer.value)!;
        if (selected.amount < uncapped) adjustments.push(`${item.offer.name} reduced to ${formatUsd(selected.amount)} by a remaining reward cap`);
      }
    }
    const total = base + counted.reduce((sum, item) => sum + item.amount, 0);
    return {
      card, rate, hasRate, base: base / 100,
      counted: counted.map((item) => ({ offer: item.offer, amount: item.amount / 100 })),
      excluded, adjustments, total: total / 100, totalMinor: total,
      hasKnown: validAmount && (hasRate || counted.length > 0),
    };
  }).sort((a, b) => Number(b.hasKnown) - Number(a.hasKnown) || b.totalMinor - a.totalMinor);
}

// ---- Generator: small synthetic scenarios drawn so that every branch of the engine is common rather than rare. ----
const HOST = 'shop.example';
const NOW = new Date('2026-11-04T12:00:00.000Z');
/** Several clocks, so review ages and expiry dates land on both sides of their boundaries. */
const AS_OFS = [NOW, NOW, NOW, new Date('2026-11-04T00:00:00.000Z'), new Date('2026-11-04T23:59:59.999Z'), new Date('2026-11-05T00:00:00.000Z'), new Date('2026-11-03T12:00:00.000Z')];
const REVIEWED_AT = ['2026-11-04T11:00:00.000Z', '2026-11-04T11:00:00.000Z', '2026-11-04T11:00:00.000Z', '2026-10-20T08:00:00.000Z', '2026-10-05T12:00:00.000Z',
  '2026-10-05T12:00:00.001Z', '2026-10-05T11:59:59.999Z', '2026-10-06T00:00:00.000Z', '2026-10-05T00:00:00.000Z', '2026-11-05T09:00:00.000Z', '2026-09-01T00:00:00.000Z'];
const CHECKED_ON = ['2026-11-04', '2026-11-04', '2026-11-04', '2026-11-03', '2026-10-20', '2026-10-06', '2026-10-05', '2026-10-04', '2026-11-05', '2026-02-30', 'not-a-date'];
/** How often a scenario is perturbed away from a clean, fully reviewed purchase: 1 is everything at once, near 0 is almost nothing. Each scenario picks its own. */
let chaos = 1;
const odd = (probability: number) => probability * chaos;
const weighted = <T,>(rng: Rng, items: ReadonlyArray<readonly [number, T]>): T => {
  let roll = rng.next() * items.reduce((total, [w]) => total + w, 0);
  for (const [w, item] of items) { roll -= w; if (roll < 0) return item; }
  return items[items.length - 1]![1];
};

const genReview = (rng: Rng, cardId: string, host: string): Pick<Offer, 'bankReview' | 'localReview'> => {
  const flag = () => !rng.chance(odd(0.12));
  const reviewedForCardId = rng.chance(odd(0.07)) ? 'someone-else' : cardId;
  const flags = { activationConfirmed: flag(), conditionsConfirmed: flag(), remainingUseConfirmed: !rng.chance(Math.max(odd(0.12), 0.05)) };
  const reviewedAt = rng.chance(odd(1)) ? rng.pick(REVIEWED_AT) : REVIEWED_AT[0]!;
  const kind = weighted(rng, [[40, 'bank'], [42, 'local'], [odd(8), 'none'], [odd(5), 'bank-bad'], [odd(5), 'local-bad']] as const);
  if (kind === 'none') return {};
  if (kind.startsWith('bank')) {
    const review: BankOfferReview = { version: 1, merchantHost: host, reviewedForCardId, paymentChannel: 'direct-online-card', ...flags,
      source: { issuer: 'Chase', origin: 'https://www.chase.com', capturedAt: '2026-10-20T10:00:00.000Z', reader: 'uoh-3.0.0-cardwise-readonly-1',
        merchant: 'Synthetic Shop', terms: 'Synthetic terms.', expiryText: '', enrollmentObserved: 'added' },
      ...(rng.chance(odd(0.1)) ? {} : { reviewedAt }) };
    return { bankReview: kind === 'bank-bad' ? ({ ...review, version: 2 } as unknown as BankOfferReview) : review };
  }
  const review: LocalOfferReview = { reference: 'Synthetic terms v1', merchantHost: host, reviewedForCardId, reviewedAt, ...flags };
  return { localReview: kind === 'local-bad' ? ({ ...review, extra: true } as unknown as LocalOfferReview) : review };
};

let offerCount = 0;
const genOffer = (rng: Rng, cardId: string): Offer => {
  const type: OfferType = weighted(rng, [[52, 'percent'], [42, 'cash'], [odd(6), 'points']] as const);
  const status = weighted(rng, [[55, 'date'], [20, 'none'], [odd(8), 'unknown'], [odd(12), undefined], [odd(5), 'bogus']] as const);
  const group = rng.pick(['g1', 'g1', ' g1 ', 'g2', ...(chaos < 1 ? [] : [' '])]);
  const offer: Offer = {
    id: `offer-${++offerCount}`, cardId, name: rng.chance(odd(0.05)) ? '' : `Synthetic offer ${offerCount}`, type,
    value: type === 'percent' ? rng.pick(rng.chance(odd(1)) ? [1, 2, 5, 10, 12.5, 0, 0.005] : [1, 2, 5, 10]) : rng.pick(rng.chance(odd(1)) ? [5, 10, 15, 20, 100, 0, 0.001] : [5, 10, 15, 20]),
    minSpend: rng.pick(rng.chance(odd(1)) ? [0, 0, 50, 100, 120, 99.99, 100.01, null] : [0, 0, 50, 100]),
    category: weighted(rng, [[58, 'Any category'], [30, rng.pick(CATEGORIES)], [odd(6), ''], [odd(6), 'Bogus']] as const) as Offer['category'],
    expiry: rng.pick(rng.chance(odd(1)) ? ['2026-12-31', '2026-12-31', '2026-11-04', '2026-11-03', 'garbage', ''] : ['2026-12-31']),
    ...(status === undefined ? {} : { expiryStatus: status as Offer['expiryStatus'] }),
    stacking: weighted(rng, [[40, 'stackable'], [38, 'exclusive'], [odd(10), 'unknown'], [odd(12), undefined]] as const),
    ...(rng.chance(0.6) ? { remainingCap: rng.pick(rng.chance(odd(1)) ? [null, 0, 5, 10, 15, 100, 0.001] : [5, 10, 15, 100]) } : {}),
    ...(rng.chance(0.4) ? { sharedLimit: { group, remaining: rng.pick(rng.chance(odd(1)) ? [null, 0, 5, 10, 20, 100] : [10, 20, 100]) } } : {}),
    ...genReview(rng, cardId, rng.chance(odd(0.08)) ? 'other.example' : HOST),
  };
  return offer;
};

const genCard = (rng: Rng, id: string): Card => {
  const flat = rng.chance(0.5);
  const categoryRates = (): Card['rates'] => Object.fromEntries(CATEGORIES.filter(() => !rng.chance(odd(0.45))).map((c) => [c, rng.pick([1, 1.5, 2, 3, 5, 0.25])]));
  const card: Card = { id, nickname: `Synthetic ${id}`, rates: flat ? {} : categoryRates(),
    ...(rng.chance(odd(0.15)) ? (rng.chance(0.5) ? { comparisonEnabled: false } : {}) : { comparisonEnabled: true }),
    ...(rng.chance(0.5) ? { rewardUnit: weighted(rng, [[90, 'cash-percent'], [odd(5), 'points'], [odd(5), 'unknown']] as const) as Card['rewardUnit'] } : {}),
    rateBasis: flat ? 'flat' : 'category', ...(flat ? { flatRate: rng.pick(rng.chance(odd(1)) ? [1, 1.5, 2, 3, 0, 0.005] : [1, 1.5, 2, 3]) } : {}),
    ...(rng.chance(odd(0.13)) ? {} : { rateReview: { reference: 'Synthetic source v1', checkedOn: rng.chance(odd(1)) ? rng.pick(CHECKED_ON) : CHECKED_ON[0]!, confirmed: !rng.chance(odd(0.07)) } }),
    ...(rng.chance(odd(0.05)) ? { caveat: 'Conditional.' } : {}), ...(rng.chance(odd(0.03)) ? { demo: true } : {}),
    ...(rng.chance(0.25) ? { paypalRate: rng.chance(0.5) ? { rateBasis: 'flat' as const, flatRate: rng.pick([1, 2, 3, 0]) } : { rateBasis: 'category' as const, rates: categoryRates() } } : {}),
    ...(rng.chance(0.7) ? { paypalLinked: rng.chance(0.8) } : {}) };
  return card;
};

type Scenario = { input: CashSelectionInput; asOf: Date };
const genScenario = (rng: Rng): Scenario => {
  offerCount = 0;
  chaos = rng.chance(0.5) ? 0.1 : 1;
  const asOf = rng.chance(odd(1)) ? rng.pick(AS_OFS) : NOW;
  const cards = Array.from({ length: weighted(rng, [[odd(8), 1], [78, 2], [odd(8), 3], [odd(6), 0]] as const) }, (_, i) => genCard(rng, `card-${i + 1}`));
  // Twins (the same rates, so the choice can tie) are common enough to matter.
  if (cards.length === 2 && rng.chance(0.2)) cards[1] = { ...cards[0]!, id: 'card-2', nickname: 'Synthetic card-2' };
  const offers = cards.flatMap((card) => Array.from({ length: weighted(rng, [[30, 0], [40, 1], [25, 2], [5, 3]] as const) }, () => genOffer(rng, card.id)));
  const amount = weighted(rng, [[55, '120'], [10, '99.99'], [8, '100'], [6, '50'], [4, '0.29'], [odd(5), ''], [odd(3), '0'], [odd(3), 'abc'], [odd(3), '-5'], [odd(3), '1000000'], [odd(3), '12.345'], [3, '240']] as const);
  const spend = () => rng.pick(rng.chance(odd(1)) ? [amount, amount, '99', '100', '120', '500', '', 'abc', '0.5'] : [amount, amount, '99', '100']);
  const purchase: CashPurchase = { revision: 1, amount,
    merchantHost: weighted(rng, [[86, HOST], [8, `www.${HOST}`], [odd(3), 'not a host'], [odd(3), '']] as const),
    paymentChannel: weighted(rng, [[84, 'direct-online-card'], [odd(10), 'other'], [odd(6), 'unknown']] as const),
    category: rng.chance(odd(0.1)) ? '' : rng.pick(CATEGORIES), categoryConfirmed: rng.chance(0.6),
    qualifyingSpend: Object.fromEntries(offers.filter(() => !rng.chance(odd(0.18))).map((o) => [o.id, spend()])),
    cardFacts: Object.fromEntries(cards.filter(() => !rng.chance(odd(0.08))).map((c): [string, PurchaseCardFacts] => [c.id, {
      accepted: weighted(rng, [[70, 'yes'], [odd(10), 'no'], [odd(20), 'unknown']] as const), extraFee: rng.pick(rng.chance(odd(1)) ? ['0', '0', '0', '', '1.50', 'abc', '-1', '14.40', '3'] : ['0']),
      ...(rng.chance(0.4) ? { feeDoesNotChangeRewards: rng.chance(0.7) } : {}) }])),
    ...(rng.chance(0.38) ? { paypal: { available: weighted(rng, [[70, 'yes'], [odd(10), 'no'], [odd(20), 'unknown']] as const),
      extraFee: rng.pick(rng.chance(odd(1)) ? ['0', '0', '', '2.00', 'abc', '0.30', '5'] : ['0', '0', '2.00']), ...(rng.chance(0.4) ? { feeDoesNotChangeRewards: rng.chance(0.7) } : {}) } } : {}) };
  const input: CashSelectionInput = { cards, offers, purchase };
  const confirmation = weighted(rng, [[72, 'current'], [odd(8), 'stale'], [odd(8), 'other-binding'], [odd(12), 'none']] as const);
  if (confirmation === 'current') input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: new Date(asOf.getTime() - 5 * 60_000).toISOString() };
  if (confirmation === 'stale') input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: new Date(asOf.getTime() - 31 * 60_000).toISOString() };
  if (confirmation === 'other-binding') input.confirmation = { binding: 'not-this-purchase', confirmedAt: asOf.toISOString() };
  return { input, asOf };
};

/** What the new engine is held to. The calculation record's stand-in fields are replaced by one marker; see the header. */
const comparable = (selection: CashSelection) => {
  const strip = <C extends { calculation: Recommendation }>(c: C) => {
    const { card: _card, rate: _rate, hasRate: _hasRate, hasKnown: _hasKnown, excluded: _excluded, ...figures } = c.calculation;
    // The oracle counted copies of the offers (a spread, which leaves explicit `undefined` keys); the new engine counts the offers themselves.
    const counted = figures.counted.map((item) => ({ ...item, offer: Object.fromEntries(Object.entries(item.offer).filter(([, v]) => v !== undefined)) }));
    return { ...c, calculation: { ...figures, counted } };
  };
  return { ...selection, candidates: selection.candidates.map(strip), dominated: selection.dominated.map((d) => ({ ...d, candidate: strip(d.candidate) })) };
};
const allCandidates = (s: CashSelection) => [...s.candidates, ...s.dominated.map((d) => d.candidate)];

const tally = { runs: 0, statuses: new Map<string, number>(), withOffers: 0, withPaypal: 0, dominated: 0, adjusted: 0, multiCategory: 0, nullBounds: 0, issues: 0 };

test('selectCashCards matches the frozen engine over generated scenarios', () => {
  const stats = forAll('cash selection equals the frozen engine', genScenario, ({ input, asOf }) => {
    // IMP-10 intentionally changed unpriced points offers from excluding the whole card to non-blocking ignore/note;
    // keep the pre-IMP-10 oracle comparison scoped to cash/percent offers (points offers are covered in cash-card-selection.test.ts).
    const cashOfferInput: CashSelectionInput = input.offers.some((o) => o.type === 'points')
      ? (() => {
        const filtered: CashSelectionInput = { ...input, offers: input.offers.filter((o) => o.type !== 'points') };
        if (input.confirmation && input.confirmation.binding === cashPurchaseBinding(input)) {
          filtered.confirmation = { ...input.confirmation, binding: cashPurchaseBinding(filtered) };
        }
        return filtered;
      })()
      : input;
    const expected = oracleSelectCashCards(structuredClone(cashOfferInput), asOf);
    const actual = selectCashCards(structuredClone(cashOfferInput), asOf);
    assert.deepStrictEqual(comparable(actual), comparable(expected));
    // The stand-in fields: the real card, and a missing rate reported as missing rather than as zero.
    for (const c of allCandidates(actual)) {
      assert.equal(c.calculation.card.id, c.card.id);
      assert.equal(c.calculation.hasRate, c.calculation.rate !== undefined);
    }
    tally.runs++; tally.statuses.set(actual.status, (tally.statuses.get(actual.status) ?? 0) + 1);
    if (allCandidates(actual).some((c) => c.calculation.counted.length)) tally.withOffers++;
    if (allCandidates(actual).some((c) => c.path === 'paypal')) tally.withPaypal++;
    if (actual.dominated.length) tally.dominated++;
    if (allCandidates(actual).some((c) => c.calculation.adjustments.length)) tally.adjusted++;
    if (!input.purchase.categoryConfirmed) tally.multiCategory++;
    if (actual.candidates.some((c) => c.lowerMinor === null || c.upperMinor === null)) tally.nullBounds++;
    if (actual.issues.length) tally.issues++;
  }, { runs: runsFor(3000) });
  console.log(describeStats(stats));
  // A generator that stopped reaching the interesting branches would make the comparison empty; keep it honest.
  const ran = tally.runs;
  for (const status of ['recommend', 'tie', 'needs-confirmation', 'rates-only', 'empty'] as const) assert.ok((tally.statuses.get(status) ?? 0) >= ran * 0.003, `status ${status} is too rare (${tally.statuses.get(status) ?? 0} of ${ran})`);
  for (const [name, count] of Object.entries({ withOffers: tally.withOffers, withPaypal: tally.withPaypal, dominated: tally.dominated, adjusted: tally.adjusted,
    multiCategory: tally.multiCategory, nullBounds: tally.nullBounds })) assert.ok(count >= ran * 0.02, `${name} is too rare (${count} of ${ran})`);
  console.log(`coverage over ${ran} scenarios: ${[...tally.statuses].map(([s, n]) => `${s} ${n}`).join(', ')}; counted offers ${tally.withOffers}, PayPal paths ${tally.withPaypal}, dominated ${tally.dominated}, cap adjustments ${tally.adjusted}, unconfirmed category ${tally.multiCategory}, null bounds ${tally.nullBounds}`);
});

type CalcScenario = { cards: Card[]; offers: Offer[]; category: Category | ''; amount: number; asOf: Date; context?: PurchaseContext };
const genCalc = (rng: Rng): CalcScenario => {
  const { input, asOf } = genScenario(rng);
  const amount = rng.pick(chaos < 1 ? [120, 120, 99.99, 100, 50] : [120, 120, 99.99, 100, 50, 0.29, 0, -5, 0.001, 1e9, 12.345, Number.NaN, 240]);
  const context: PurchaseContext | undefined = rng.chance(odd(0.15)) ? undefined : {
    merchantHost: input.purchase.merchantHost, paymentChannel: rng.pick(chaos < 1 ? ['direct-online-card'] as const : ['direct-online-card', 'direct-online-card', 'other', 'unknown'] as const),
    purchaseBinding: input.confirmation?.binding, purchaseConfirmation: input.confirmation,
    qualifyingSpendByOffer: Object.fromEntries(Object.entries(input.purchase.qualifyingSpend).map(([id, raw]) => {
      const v = toMoneyMinor(raw); return [id, v === null ? null : v / 100]; })) };
  return { cards: input.cards.slice(0, 2), offers: input.offers, category: rng.chance(0.1) ? '' : rng.pick(CATEGORIES), amount, asOf, context };
};
test('calculateRecommendations matches the frozen calculator over generated scenarios', () => {
  let offersCounted = 0, adjusted = 0, excludedSome = 0;
  const stats = forAll('calculator equals the frozen calculator', genCalc, (s) => {
    const expected = oracleCalculate(structuredClone(s.cards), structuredClone(s.offers), s.category, s.amount, s.asOf, structuredClone(s.context));
    const actual = calculateRecommendations(structuredClone(s.cards), structuredClone(s.offers), s.category, s.amount, s.asOf, structuredClone(s.context));
    assert.deepStrictEqual(actual, expected);
    if (actual.some((r) => r.counted.length)) offersCounted++;
    if (actual.some((r) => r.adjustments.length)) adjusted++;
    if (actual.some((r) => r.excluded.length)) excludedSome++;
  }, { runs: runsFor(3000) });
  console.log(describeStats(stats));
  assert.ok(offersCounted >= stats.checked * 0.05, `counted offers are too rare (${offersCounted})`);
  assert.ok(adjusted >= stats.checked * 0.01, `cap adjustments are too rare (${adjusted})`);
  assert.ok(excludedSome >= stats.checked * 0.2, `exclusions are too rare (${excludedSome})`);
  console.log(`coverage over ${stats.checked} scenarios: counted offers ${offersCounted}, cap adjustments ${adjusted}, exclusions ${excludedSome}`);
});
