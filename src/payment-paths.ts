import { toRateBps } from './decision-primitives';
import { earnRateFor, type Card, type Category } from './reward-calculations';

/** How the purchase is paid: the card directly, or the card funding a PayPal checkout. */
export type PaymentPath = 'direct' | 'paypal';
export type PayPalFacts = { available: 'yes' | 'no' | 'unknown'; extraFee: string; feeDoesNotChangeRewards?: boolean };
/** Rate bounds in basis points. Null means no evidence-backed rate, not zero. */
export type PathRateBounds = { lowerBps: number | null; upperBps: number | null; categoryMayNotApply: boolean };
/** Net reward bounds for one category row, after fees. */
export type PathRow = { lowerMinor: number | null; upperMinor: number | null };
export type PricedPath = { accepted: 'yes' | 'no' | 'unknown'; rows: PathRow[] };

const PAYPAL_ID_SUFFIX = '@paypal';
/** The direct path keeps the card id so existing selections and tests stay stable. */
export const candidateId = (cardId: string, path: PaymentPath) => path === 'direct' ? cardId : `${cardId}${PAYPAL_ID_SUFFIX}`;
/** One label for issues and results, so the same fact is never listed under two names. */
export const pathLabel = (nickname: string, path: PaymentPath, showPath: boolean) =>
  !showPath ? nickname : path === 'paypal' ? `${nickname} via PayPal` : `${nickname} paid directly`;

/**
 * A card without a PayPal-specific rate may lose its category bonus through a third-party
 * payment account, so the lower bound falls back to the card's Other rate (0 when none is
 * entered) and the upper bound keeps the better of the two. Flat cards keep their single rate.
 * Source checked 2026-11-03: the Chase rewards category FAQ says purchases through third-party
 * payment accounts or digital wallets may not qualify in a category unless the technology
 * processes them in that category (https://www.chase.com/personal/credit-cards/rewards-category-faq).
 */
export function pathRateBounds(card: Card, category: Category, path: PaymentPath, todayIso?: string): PathRateBounds {
  if (path === 'direct') {
    const bps = toRateBps(earnRateFor(card, category, todayIso));
    return { lowerBps: bps, upperBps: bps, categoryMayNotApply: false };
  }
  if (card.paypalRate) {
    // Stored wallet data is not schema-validated; malformed shapes read as unknown rates.
    const raw = card.paypalRate.rateBasis === 'flat' ? card.paypalRate.flatRate : card.paypalRate.rates?.[category];
    const bps = toRateBps(raw);
    return { lowerBps: bps, upperBps: bps, categoryMayNotApply: false };
  }
  const categoryBps = toRateBps(earnRateFor(card, category, todayIso));
  if (categoryBps === null) return { lowerBps: null, upperBps: null, categoryMayNotApply: false };
  const otherBps = toRateBps(earnRateFor(card, 'Other', todayIso));
  const lowerBps = otherBps === null ? 0 : Math.min(categoryBps, otherBps);
  const upperBps = otherBps === null ? categoryBps : Math.max(categoryBps, otherBps);
  return { lowerBps, upperBps, categoryMayNotApply: lowerBps !== upperBps };
}

/** PayPal acceptance needs both the checkout offering PayPal and the card being in the PayPal wallet. */
export function paypalAcceptance(card: Card, paypal: PayPalFacts): 'yes' | 'no' | 'unknown' {
  if (paypal.available === 'no' || card.paypalLinked === false) return 'no';
  return paypal.available === 'yes' && card.paypalLinked === true ? 'yes' : 'unknown';
}

/**
 * Same-card pruning. A path is dropped only when the other path of the same card is accepted
 * and its worst case is at least the dropped path's best case in every evaluated category.
 * An exact tie keeps the direct path. Never applied across different cards.
 */
export function dominatedPath(direct: PricedPath, paypal: PricedPath): PaymentPath | null {
  const dominates = (winner: PricedPath, loser: PricedPath) => winner.accepted === 'yes'
    && winner.rows.length === loser.rows.length && winner.rows.length > 0
    && winner.rows.every((w, i) => {
      const l = loser.rows[i]!;
      return w.lowerMinor !== null && l.upperMinor !== null && w.lowerMinor >= l.upperMinor;
    });
  if (dominates(direct, paypal)) return 'paypal';
  if (dominates(paypal, direct)) return 'direct';
  return null;
}
