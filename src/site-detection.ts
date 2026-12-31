import { withoutWww } from './merchant-host';
import type { Category } from './reward-calculations';

// Conservative merchant suggestions, not a guarantee of issuer reward eligibility.
// Canada, UK and Australia additions reviewed against official merchant websites
// (https://www.<domain>/) on 2026-10-30. Keep regional domains explicit: neither a
// brand-name match nor another country suffix is evidence of the same business.
// Germany, France and Japan: official-source review and exclusions are recorded
// in artifacts/cardwise-optimizer/docs/merchant-market-review.md (2026-10-30).
// Broad marketplaces and multi-category delivery services stay unclassified.
// Maintainer evidence and the offline audit: artifacts/cardwise-optimizer/docs/merchant-review-process.md.
export const siteCategoryRules: { domains: string[]; category: Category; scope?: 'exact' }[] = [
  // Independently reviewed legacy consumer hosts (2026-10-30). Do not extend
  // approval to corporate, marketplace, account or arbitrary checkout children.
  {
    domains: ['chipotle.com', 'mcdonalds.com', 'starbucks.com', 'dominos.com',
      'panerabread.com', 'sweetgreen.com', 'order.sweetgreen.com'],
    category: 'Dining', scope: 'exact',
  },
  { domains: ['cvs.com', 'walgreens.com'], category: 'Drugstores', scope: 'exact' },
  {
    domains: ['wholefoodsmarket.com', 'kroger.com', 'publix.com', 'albertsons.com',
      'safeway.com', 'traderjoes.com', 'aldi.us', 'foodlion.com', 'heb.com',
      'sprouts.com', 'shop.sprouts.com', 'shoprite.com'],
    category: 'Groceries', scope: 'exact',
  },
  {
    domains: ['delta.com', 'united.com', 'alaskaair.com', 'jetblue.com',
      'flyfrontier.com', 'booking.com', 'hotels.com', 'expedia.com',
      'priceline.com', 'hilton.com', 'marriott.com', 'hyatt.com', 'vrbo.com'],
    category: 'Travel', scope: 'exact',
  },
  { domains: ['sunoco.com', '76.com', 'texaco.com'], category: 'Gas', scope: 'exact' },
  {
    domains: [
      'nike.com', 'wayfair.com', 'chewy.com', 'asos.com',
      'amazon.com', 'walmart.com', 'target.com', 'ebay.com', 'etsy.com',
      'bestbuy.com', 'homedepot.com', 'shein.com', 'nordstrom.com',
    ],
    category: 'Online shopping', scope: 'exact',
  },
  // Live-event and movie ticket merchants: excluded from U.S. Online Retail bonuses (e.g. Amex BCE 3%).
  {
    domains: [
      'ticketmaster.com', 'livenation.com', 'stubhub.com', 'seatgeek.com',
      'vividseats.com', 'amctheatres.com', 'regmovies.com', 'fandango.com',
    ],
    category: 'Other', scope: 'exact',
  },
  {
    domains: [
      'pizzapizza.ca', // Canada
      'dominos.co.uk', // UK
      'dominos.com.au', // Australia
      'dominos.de', // Germany
      'dominos.fr', // France
      'dominos.jp', // Japan
    ],
    category: 'Dining',
  },
  {
    domains: [
      'rexall.ca', // Canada
      'pharmacy2u.co.uk', // UK: https://www.pharmacy2u.co.uk/about
      'chemistwarehouse.com.au', 'priceline.com.au', // Australia
      'shop-apotheke.com', // Germany
      'pharmacielafayette.com', // France
      'kusurinofukutaro.co.jp', // Japan
    ],
    category: 'Drugstores',
  },
  {
    domains: [
      'loblaws.ca', 'metro.ca', // Canada
      'ocado.com', 'waitrose.com', // UK
      'coles.com.au', // Australia
      'rewe.de', // Germany
      'grandfrais.com', // France
      'yaoko-net.com', // Japan
    ],
    category: 'Groceries',
  },
  { domains: ['travel.chase.com'], category: 'Chase Travel', scope: 'exact' },
  {
    domains: [
      'aircanada.com', 'westjet.com', // Canada
      'britishairways.com', 'easyjet.com', // UK
      'qantas.com', 'jetstar.com', // Australia
      'lufthansa.com', // Germany
      'airfrance.fr', // France (booking site: wwws.airfrance.fr)
      'ana.co.jp', // Japan
    ],
    category: 'Travel',
  },
  {
    domains: [
      'petro-canada.ca', // Canada
      'esso.co.uk', // UK
      'ampol.com.au', // Australia
      'aral.de', // Germany
      'avia-france.fr', // France
      'eneos-ss.com', // Japan: dedicated service-station site, not eneos.co.jp
    ],
    category: 'Gas',
  },
  {
    domains: [
      'aritzia.com', // Canada
      'zalando.co.uk', // UK
      'theiconic.com.au', // Australia
      'zalando.de', // Germany
      'zalando.fr', // France
      'zozo.jp', // Japan
    ],
    category: 'Online shopping',
  },
];

// Denials take precedence over all positive rules, including parent domains.
// Keep tombstones when retiring rules so a later broad rule cannot revive them.
export const retiredMerchantDomains = [
  'doordash.com', 'ubereats.com', 'instacart.com',
  // Wholesale clubs excluded from blanket category suggestions.
  'costco.com', 'samsclub.com', 'bjs.com',
  // Mixed-purpose, repurposed, corporate, or currently unverifiable legacy hosts.
  // A tombstone is not a claim that the business closed.
  'grubhub.com', 'riteaid.com', 'aa.com', 'southwest.com', 'spirit.com',
  'airbnb.com', 'shell.com', 'shell.us', 'chevron.com', 'exxon.com', 'bp.com',
  'mobil.com', 'valero.com', 'phillips66.com',
];

export function suggestCategoryFromHost(hostname: string): Category | undefined {
  const host = withoutWww(hostname);
  // This API accepts hostnames, not URLs, paths, ports or user information.
  if (!/^[a-z\d-]+(?:\.[a-z\d-]+)+$/.test(host)) return undefined;
  const within = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (retiredMerchantDomains.some(within)) return undefined;
  return siteCategoryRules.find(({ domains, scope }) =>
    domains.some((domain) => host === domain || (scope !== 'exact' && within(domain))),
  )?.category;
}

/**
 * The host of whatever the shopper typed or the tab holds: a bare host, a host with a port or a path, or a full URL. Its only step from the
 * shared merchant-host rule (`normalizedMerchantHost` in core) is `withoutWww`. It deliberately does not require a valid merchant host, so the
 * popup can show a local test page (`localhost`, an IP address) or a name still being typed; a caller that needs a valid merchant host asks
 * `normalizedMerchantHost`, which answers null for those. An IDN comes back in its punycode form, a trailing dot is kept.
 */
export function normalizeSiteInput(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const firstToken = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : trimmed.split(/[\s/?#]/, 1)[0];
  if (!firstToken) return '';
  try {
    return withoutWww(new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(firstToken) ? firstToken : `https://${firstToken}`).hostname);
  } catch {
    return '';
  }
}
