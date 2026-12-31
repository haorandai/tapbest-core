/**
 * The one place that says which bank pages Cardwise may read and which reader produced a capture. The popup-side reader, the capture
 * validator, the draft inbox and the stored-review validator (`isBankOfferReview`) use it. `captureVisibleBankOffers` keeps a self-contained
 * copy of the host rule because Chrome serializes that function into the tab (a test asserts the copy agrees with `issuerForUrl`).
 */
export const BANK_READER_ID = 'uoh-3.0.0-cardwise-readonly-1' as const;
export const ISSUER_DOMAINS = { Chase: 'chase.com', Amex: 'americanexpress.com' } as const;
export type BankIssuer = keyof typeof ISSUER_DOMAINS;

/** The issuer whose page this is: HTTPS, the default port, and the issuer's domain or one of its subdomains. Anything else is null. */
export function issuerForUrl(url: URL): BankIssuer | null {
  if (url.protocol !== 'https:' || url.port) return null;
  for (const issuer of Object.keys(ISSUER_DOMAINS) as BankIssuer[]) {
    const domain = ISSUER_DOMAINS[issuer];
    if (url.hostname === domain || url.hostname.endsWith(`.${domain}`)) return issuer;
  }
  return null;
}
