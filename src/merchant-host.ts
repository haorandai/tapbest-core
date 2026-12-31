/**
 * The one rule for what a merchant host is. Three seams build on it and keep only the extra constraint each one names:
 *   - `normalizedMerchantHost` (here): trims, folds case, drops one leading `www.`, and refuses anything that is not a valid dotted host.
 *     Every stored merchant host (offer reviews, ledger records) must equal its own normalized form.
 *   - `normalizeSiteInput` (site-detection): reads the host out of what the shopper typed or the tab holds, and applies only `withoutWww`;
 *     it never refuses a shape, so the popup can show a local test page (`localhost`, an IP) or a name still being typed.
 *   - `isClassifiableHost` (merchant-classifier): the classifier's `domain` field must already be in its final form, so it applies only
 *     `isMerchantHostName` and changes nothing (no trim, no case folding, `www.` kept).
 */

/** Lower case with one leading `www.` and one trailing `.` removed (`nike.com.` is `nike.com`). The text step shared by the host seams; it neither trims nor checks the shape. */
export const withoutWww = (host: string): string => host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');

/**
 * True for a bare host name of at least two labels and a letters-only top level of 2 to 63 letters: lower-case letters, digits and hyphens,
 * no hyphen at a label's ends, a label of at most 63 characters, 253 in all. No port, path, user information, trailing dot, space or capitals (the seams that call `withoutWww` drop one trailing dot first).
 * `hardware.localhost` is valid (a demo store); `localhost` and an IP address are not.
 */
export const isMerchantHostName = (host: string): boolean =>
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host);

export function normalizedMerchantHost(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const host = withoutWww(value.trim());
  return isMerchantHostName(host) ? host : null;
}
