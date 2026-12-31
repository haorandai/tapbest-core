import { BANK_READER_ID, issuerForUrl } from './bank-issuers';
import { normalizedMerchantHost } from './merchant-host';
import { hasExactKeys } from './shared-helpers';
/** Device-local review. These references and raw bank terms are never an outbound payload. */
export type BankOfferSource = {
  issuer: 'Chase' | 'Amex'; origin: string; capturedAt: string; reader: string;
  merchant: string; terms: string; expiryText: string; enrollmentObserved: 'added' | 'available' | 'unknown';
};
export type BankOfferReview = {
  version: 1; source: BankOfferSource; merchantHost: string; reviewedForCardId: string;
  paymentChannel: 'direct-online-card';
  activationConfirmed: boolean; conditionsConfirmed: boolean; remainingUseConfirmed: boolean;
  reviewedAt?: string;
};
export type PurchaseConfirmation = { binding: string; confirmedAt: string };
export type LocalOfferReview = { reference: string; merchantHost: string; reviewedForCardId: string; reviewedAt: string;
  conditionsConfirmed: boolean; activationConfirmed: boolean; remainingUseConfirmed: boolean };
/** Product freshness policy, not an issuer guarantee or bank rule. Kept in memory only. */
export const PURCHASE_CONFIRMATION_MS = 30 * 60 * 1000;
export function purchaseConfirmationIsCurrent(binding: string | undefined, confirmation: PurchaseConfirmation | undefined, asOf: Date): boolean {
  if (!binding || confirmation?.binding !== binding) return false;
  const when = Date.parse(confirmation.confirmedAt), age = asOf.getTime() - when;
  return Number.isFinite(age) && age >= 0 && age < PURCHASE_CONFIRMATION_MS;
}
export type PurchaseContext = { merchantHost: string; paymentChannel: 'direct-online-card' | 'other' | 'unknown'; qualifyingSpendByOffer?: Record<string, number | null>;
  purchaseBinding?: string; purchaseConfirmation?: PurchaseConfirmation };
export function isLocalOfferReview(value: unknown): value is LocalOfferReview {
  if (!hasExactKeys(value, ['reference','merchantHost','reviewedForCardId','reviewedAt','conditionsConfirmed','activationConfirmed','remainingUseConfirmed'])) return false;
  const r = value as unknown as LocalOfferReview;
  return typeof r.reference === 'string' && r.reference.trim().length > 0 && r.reference.length <= 500
    && normalizedMerchantHost(r.merchantHost) === r.merchantHost
    && typeof r.reviewedForCardId === 'string' && r.reviewedForCardId.length > 0
    && typeof r.reviewedAt === 'string' && Number.isFinite(Date.parse(r.reviewedAt))
    && [r.conditionsConfirmed, r.activationConfirmed, r.remainingUseConfirmed].every((v) => typeof v === 'boolean');
}
export function localOfferExclusion(review: unknown, cardId: string, context?: PurchaseContext, asOf = new Date()): string | null {
  if (!isLocalOfferReview(review)) return 'local offer source or review is missing';
  if (review.reviewedForCardId !== cardId) return 'card assignment changed; review the offer again';
  if (!context || normalizedMerchantHost(context.merchantHost) !== review.merchantHost) return 'merchant does not match the reviewed offer';
  if (context.paymentChannel !== 'direct-online-card') return 'direct online card payment is unconfirmed';
  if (!review.conditionsConfirmed || !review.activationConfirmed || !review.remainingUseConfirmed) return 'offer conditions, activation or remaining use are unconfirmed';
  return purchaseConfirmationIsCurrent(context.purchaseBinding, context.purchaseConfirmation, asOf) ? null : 'confirm the current purchase facts';
}

export function isBankOfferReview(value: unknown): value is BankOfferReview {
  const keys = ['version','source','merchantHost','reviewedForCardId','paymentChannel','activationConfirmed','conditionsConfirmed','remainingUseConfirmed'];
  if (!hasExactKeys(value, keys) && !hasExactKeys(value, [...keys, 'reviewedAt'])) return false;
  const r = value as unknown as BankOfferReview;
  if (r.version !== 1 || r.paymentChannel !== 'direct-online-card' || normalizedMerchantHost(r.merchantHost) !== r.merchantHost
    || typeof r.reviewedForCardId !== 'string' || !r.reviewedForCardId || r.reviewedForCardId.length > 120
    || ![r.activationConfirmed, r.conditionsConfirmed, r.remainingUseConfirmed].every((v) => typeof v === 'boolean')
    || !hasExactKeys(r.source, ['issuer','origin','capturedAt','reader','merchant','terms','expiryText','enrollmentObserved'])) return false;
  if (r.reviewedAt !== undefined && (typeof r.reviewedAt !== 'string' || !Number.isFinite(Date.parse(r.reviewedAt)))) return false;
  const s = r.source;
  if (s.reader !== BANK_READER_ID
    || typeof s.merchant !== 'string' || !s.merchant.trim() || s.merchant.length > 200
    || typeof s.terms !== 'string' || !s.terms.trim() || s.terms.length > 4000
    || typeof s.expiryText !== 'string' || s.expiryText.length > 200
    || !['added','available','unknown'].includes(s.enrollmentObserved)
    || typeof s.capturedAt !== 'string' || !Number.isFinite(Date.parse(s.capturedAt))) return false;
  try {
    if (new Date(s.capturedAt).toISOString() !== s.capturedAt) return false;
    const url = new URL(s.origin);
    // The origin must be a Chase or Amex page and the issuer the stored one; a null here (not an issuer's page) must never equal the stored value.
    const issuer = issuerForUrl(url);
    if (s.origin !== url.origin || issuer === null || issuer !== s.issuer) return false;
  } catch { return false; }
  return true;
}
export function bankOfferExclusion(review: unknown, cardId: string, context?: PurchaseContext, asOf = new Date()): string | null {
  if (!isBankOfferReview(review)) return 'captured offer source or local review is invalid';
  if (review.reviewedForCardId !== cardId) return 'card assignment changed; review activation and terms again';
  if (!context || normalizedMerchantHost(context.merchantHost) !== review.merchantHost) return 'merchant does not match the reviewed offer';
  if (context.paymentChannel !== review.paymentChannel) return 'direct online card payment is not confirmed for this purchase';
  if (!review.activationConfirmed) return 'activation on this card is unconfirmed';
  if (!review.conditionsConfirmed) return 'complete terms and purchase restrictions are unconfirmed';
  if (!review.remainingUseConfirmed) return 'remaining use and reward limits are unconfirmed';
  if (!purchaseConfirmationIsCurrent(context.purchaseBinding, context.purchaseConfirmation, asOf)) return 'confirm the current purchase facts; the earlier review is not a current-use confirmation';
  return null;
}
