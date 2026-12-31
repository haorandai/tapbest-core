import { isCalendarDate } from './decision-primitives';
import { CATEGORIES, type BrandRate, type Card, type Category, type Rates, type RotatingBonus } from './reward-calculations';

export const CARD_NETWORKS = ['visa', 'mastercard', 'amex', 'discover', 'unknown'] as const;
export type CardNetwork = typeof CARD_NETWORKS[number];

export type CardFamily = 'popular' | 'hotel' | 'airline' | 'business' | 'cashback' | 'flexible_points' | 'retail';

export type StarterRotatingTemplate = Pick<RotatingBonus, 'categories' | 'ratePercent' | 'startsAt' | 'expiresAt' | 'capUsd'> & {
  /** Optional issuer-verified human-readable category summary for UI display (not persisted onto Card.rotatingBonus). */
  label?: string;
};
export type StarterCardTemplate = {
  id: string;
  issuer: string;
  nickname: string;
  network: CardNetwork;
  family?: CardFamily;
  rewardUnit: 'cash-percent' | 'points';
  centsPerPoint?: number;
  rateBasis: 'flat' | 'category';
  flatRate?: number;
  rates: Rates;
  sourceUrl: string;
  note?: string;
  paypalFlatRate?: number;
  applePayFlatRate?: number;
  rotatingBonus?: StarterRotatingTemplate;
  rotatingSchedules?: readonly StarterRotatingTemplate[];
  brandRates?: BrandRate[];
};

type RawRotating = [Category[], number, number | undefined, string, string, string?];
type RawTpl = [
  id: string,
  issuer: string,
  nickname: string,
  network: CardNetwork,
  /** Positive = points centsPerPoint; 0 = cash-percent. */
  cpp: number,
  /** Base rate (flatRate when overrides is null; fallback rate for all 8 categories otherwise). */
  base: number,
  overrides: Rates | null,
  sourceUrl: string,
  paypalFlatRate?: number,
  rotatingSchedules?: readonly RawRotating[],
  note?: string,
  applePayFlatRate?: number,
  brandRates?: readonly BrandRate[],
];

const CHASE_URL = 'https://creditcards.chase.com/';
const AMEX_URL = 'https://www.americanexpress.com/us/credit-cards/card/';
const CAP1_URL = 'https://www.capitalone.com/credit-cards/';
const CITI_URL = 'https://www.citi.com/credit-cards/';
const WF_URL = 'https://creditcards.wellsfargo.com/';
const CHASE = 'Chase', AMEX = 'American Express', CAP1 = 'Capital One', CITI = 'Citi', WF = 'Wells Fargo';
const Q4_2026_START = '2026-10-01', Q4_2026_END = '2026-12-31';
const Q1_2027_START = '2027-01-01', Q1_2027_END = '2027-03-31';
const CFF_Q1_2027_LABEL = 'Grocery Stores (excl. Walmart/Target/wholesale clubs) & Top Streaming Services · Activate by Mar 14, 2027';
const DISCOVER_Q1_2027_LABEL = 'Grocery Stores, Home Improvement Stores & Department Stores (excl. Walmart/Target/wholesale clubs)';

const fillRates = (base: number, overrides: Rates): Rates =>
  Object.fromEntries(CATEGORIES.map((c) => [c, overrides[c] ?? base]));

// Public baseline earn structures (editable starter templates; never live bank terms).
// Card `network` values (19/20) and 5 flagship starter earn structures (`chase-sapphire-reserve`,
// `amex-blue-cash-preferred`, `bilt-mastercard`, `amazon-prime-visa`, `chase-sapphire-preferred`)
// were verified against official issuer pages on 2026-12-22.
// `capital-one-quicksilver` intentionally stays `'unknown'` due to mixed legacy Visa/Discover
// and new Mastercard issuance across cardholders.
const RAW_TEMPLATES: readonly RawTpl[] = [
  ['chase-freedom-unlimited', CHASE, 'Chase Freedom Unlimited', 'visa', 0, 1.5, { Dining: 3, Drugstores: 3, 'Chase Travel': 5 }, `${CHASE_URL}cash-back-credit-cards/freedom/unlimited`],
  ['chase-freedom-flex', CHASE, 'Chase Freedom Flex', 'mastercard', 0, 1, { Dining: 3, Drugstores: 3, 'Chase Travel': 5 }, `${CHASE_URL}cash-back-credit-cards/freedom/flex`, undefined, [
    [['Groceries', 'Dining'], 5, 1500, Q4_2026_START, Q4_2026_END],
    [['Groceries'], 5, 1500, Q1_2027_START, Q1_2027_END, CFF_Q1_2027_LABEL],
  ], 'Q1 2027 (activate by Mar 14, 2027): 5% on Grocery Stores (excl. Walmart/Target/wholesale clubs) & Top Streaming Services, up to $1,500. Year-round: 5x Chase Travel, 3x dining & drugstores.'],
  ['chase-sapphire-preferred', CHASE, 'Chase Sapphire Preferred', 'visa', 1.25, 1, { Dining: 3, Gas: 3, Travel: 2, 'Chase Travel': 5 }, `${CHASE_URL}rewards-credit-cards/sapphire/preferred`, undefined, undefined, '5x Chase Travel; 3x dining, gas/EV, online grocery, streaming & vacation homes; 2x other travel.'],
  ['chase-sapphire-reserve', CHASE, 'Chase Sapphire Reserve', 'visa', 1.5, 1, { Dining: 3, Travel: 4, 'Chase Travel': 8 }, `${CHASE_URL}rewards-credit-cards/sapphire/reserve`, undefined, undefined, '8x Chase Travel; 4x direct flights/hotels (general transit/other travel 1x); $300 travel credit earns 0x.'],
  ['amex-gold', AMEX, 'Amex Gold', 'amex', 1.5, 1, { Dining: 4, Groceries: 4, Travel: 3 }, `${AMEX_URL}gold-card/`, undefined, undefined, '4x dining ($50k/yr), 4x US supermarkets ($25k/yr), 3x flights, 5x prepaid Amex Travel hotels.'],
  ['amex-platinum', AMEX, 'Amex Platinum', 'amex', 1.5, 1, { Travel: 5 }, `${AMEX_URL}platinum/`, undefined, undefined, '5x flights direct/Amex Travel (up to $500k/yr) & prepaid Amex Travel hotels.'],
  ['amex-blue-cash-preferred', AMEX, 'Amex Blue Cash Preferred', 'amex', 0, 1, { Groceries: 6, Gas: 3 }, `${AMEX_URL}blue-cash-preferred/`, undefined, undefined, '6% US supermarkets ($6k/yr, then 1%) & select streaming; 3% US gas & transit (flights/hotels 1%).'],
  ['amex-blue-cash-everyday', AMEX, 'Amex Blue Cash Everyday', 'amex', 0, 1, { Groceries: 3, Gas: 3, 'Online shopping': 3 }, `${AMEX_URL}blue-cash-everyday/`],
  ['capital-one-savor', CAP1, 'Capital One Savor', 'mastercard', 0, 1, { Dining: 3, Groceries: 3 }, `${CAP1_URL}savor/`],
  ['capital-one-venture-x', CAP1, 'Capital One Venture X', 'visa', 1, 2, null, `${CAP1_URL}venture-x/`],
  ['capital-one-quicksilver', CAP1, 'Capital One Quicksilver', 'unknown', 0, 1.5, null, `${CAP1_URL}quicksilver/`],
  ['citi-double-cash', CITI, 'Citi Double Cash', 'mastercard', 0, 2, null, `${CITI_URL}citi-double-cash-credit-card`],
  ['citi-custom-cash', CITI, 'Citi Custom Cash', 'mastercard', 0, 1, { Dining: 5 }, `${CITI_URL}citi-custom-cash-credit-card`, undefined, undefined, 'Closed to new applicants (May 2026); existing cardholders still earn 5% top category up to $500/cycle.'],
  ['discover-it-cash-back', 'Discover', 'Discover it Cash Back', 'discover', 0, 1, {}, 'https://www.discover.com/credit-cards/cash-back/it-card.html', undefined, [
    [['Dining'], 5, 1500, Q4_2026_START, Q4_2026_END],
    [['Groceries'], 5, 1500, Q1_2027_START, Q1_2027_END, DISCOVER_Q1_2027_LABEL],
  ], 'Q1 2027 (activation req.): 5% on Grocery Stores, Home Improvement Stores & Department Stores (excl. Walmart/Target/wholesale clubs), up to $1,500.'],
  ['bilt-mastercard', 'Bilt', 'Bilt Obsidian (2.0)', 'mastercard', 1.5, 1, { Dining: 3, Travel: 2 }, 'https://www.bilt.com/card', undefined, undefined, 'Bilt 2.0 Obsidian default (3x chosen dining or groceries up to $25k/yr, 2x travel); edit for Blue (1x) or Palladium (2x flat).'],
  ['wells-fargo-active-cash', WF, 'Wells Fargo Active Cash', 'visa', 0, 2, null, `${WF_URL}active-cash-credit-card/`],
  ['wells-fargo-autograph', WF, 'Wells Fargo Autograph', 'visa', 1, 1, { Dining: 3, Travel: 3, Gas: 3 }, `${WF_URL}autograph-visa-credit-card/`],
  ['paypal-cashback-mastercard', 'PayPal', 'PayPal Cashback Mastercard', 'mastercard', 0, 1.5, null, 'https://www.paypal.com/us/digital-wallet/manage-money/paypal-cashback-mastercard', 3],
  ['apple-card', 'Apple', 'Apple Card', 'mastercard', 0, 1, null, 'https://www.apple.com/apple-card/', undefined, undefined, '3% at Apple (direct or Apple Pay) & select partners via Apple Pay, 2% Apple Pay, 1% titanium card.', 2, [
    { brandName: 'Apple', domains: ['apple.com', 'icloud.com'], rate: 3 },
  ]],
  ['amazon-prime-visa', CHASE, 'Amazon Prime Visa', 'visa', 0, 1, { Dining: 2, Gas: 2, 'Chase Travel': 5 }, 'https://www.chase.com/personal/credit-cards/amazon', undefined, undefined, '5% at Amazon.com, Whole Foods, Prime Video & Chase Travel (Prime req.); 2% dining, gas & local transit; 1% other online/groceries.', undefined, [
    { brandName: 'Amazon', domains: ['amazon.com', 'wholefoodsmarket.com', 'primevideo.com'], rate: 5 },
  ]],
];

const toRotating = (r: RawRotating): StarterRotatingTemplate => ({
  categories: [...r[0]],
  ratePercent: r[1],
  startsAt: r[3],
  expiresAt: r[4],
  ...(r[2] ? { capUsd: r[2] } : {}),
  ...(r[5] ? { label: r[5] } : {}),
});

export const STARTER_CARD_TEMPLATES: readonly StarterCardTemplate[] = RAW_TEMPLATES.map(
  ([id, issuer, nickname, network, cpp, base, overrides, sourceUrl, paypalFlatRate, rotatingSchedules, note, applePayFlatRate, brandRates]): StarterCardTemplate => {
    const schedules = rotatingSchedules?.map(toRotating);
    return {
      id,
      issuer,
      nickname,
      network,
      family: 'popular',
      rewardUnit: cpp > 0 ? 'points' : 'cash-percent',
      ...(cpp > 0 ? { centsPerPoint: cpp } : {}),
      rateBasis: overrides === null ? 'flat' : 'category',
      ...(overrides === null ? { flatRate: base } : {}),
      rates: overrides === null ? {} : fillRates(base, overrides),
      sourceUrl,
      ...(note ? { note } : {}),
      ...(paypalFlatRate !== undefined ? { paypalFlatRate } : {}),
      ...(applePayFlatRate !== undefined ? { applePayFlatRate } : {}),
      ...(schedules?.length ? { rotatingBonus: schedules[0], rotatingSchedules: schedules } : {}),
      ...(brandRates?.length ? { brandRates: brandRates.map((b) => ({ ...b, domains: [...b.domains] })) } : {}),
    };
  },
);

const APPLE_CARD_ID_PATTERN = /^(?:card-)?apple-card(?:-[0-9a-z]+-[0-9a-z]+)?$/;

/**
 * True when a card corresponds to the bundled Apple Card template (explicit `templateId` or exact
 * legacy `createCardFromTemplate` ID format), regardless of whether an older local copy stored `flatRate: 2`.
 */
export function isAppleCard(card: Pick<Card, 'id' | 'templateId'> | null | undefined): boolean {
  if (!card) return false;
  if (typeof card.templateId === 'string') {
    return card.templateId.trim().toLowerCase() === 'apple-card';
  }
  return APPLE_CARD_ID_PATTERN.test(card.id.trim().toLowerCase());
}

/**
 * Resolves a card's verified payment network from `StarterCardTemplate.network` without changing
 * the persisted `Card` schema. Matches explicit `templateId` first, then only the exact legacy
 * `createCardFromTemplate` ID format (`card-<slug>-<ts36>-<seq36>` or exact `<slug>`).
 * Returns `'unknown'` for custom cards or templates whose network is not verified in this repo.
 */
export function resolveCardNetwork(
  card: Pick<Card, 'id' | 'templateId'> | null | undefined,
  templates: readonly StarterCardTemplate[] = STARTER_CARD_TEMPLATES,
): CardNetwork {
  if (!card) return 'unknown';
  if (typeof card.templateId === 'string') {
    const slug = card.templateId.trim().toLowerCase();
    const match = templates.find((tpl) => tpl.id.toLowerCase() === slug);
    return match?.network ?? 'unknown';
  }
  const idLower = card.id.trim().toLowerCase();
  for (const tpl of templates) {
    const escaped = tpl.id.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`^(?:card-)?${escaped}(?:-[0-9a-z]+-[0-9a-z]+)?$`);
    if (pattern.test(idLower)) return tpl.network;
  }
  return 'unknown';
}

const QUARTER_ENDS: readonly [string, string][] = [
  ['01-01', '03-31'],
  ['04-01', '06-30'],
  ['07-01', '09-30'],
  ['10-01', '12-31'],
];

export function quarterBounds(todayIso: string): { startsAt: string; expiresAt: string } {
  const year = todayIso.slice(0, 4);
  const [start, end] = QUARTER_ENDS[Math.floor((Number(todayIso.slice(5, 7)) - 1) / 3)]!;
  return { startsAt: `${year}-${start}`, expiresAt: `${year}-${end}` };
}

/** Date the bundled public starter templates were checked (never fabricated as the day a user clicks Add). */
export const STARTER_TEMPLATE_BASELINE_CHECKED_ON = '2026-10-01';

let seq = 0;

/** Builds an editable Card directly from a resolved StarterCardTemplate (starter 20 or extended 70). */
export function createCardFromTemplateData(tpl: StarterCardTemplate, todayIso = new Date().toISOString().slice(0, 10)): Card {
  if (!isCalendarDate(todayIso)) throw new Error(`Invalid date: ${todayIso}`);
  const card: Card = {
    id: `card-${tpl.id}-${Date.now().toString(36)}-${(++seq).toString(36)}`,
    templateId: tpl.id,
    addedOn: todayIso,
    nickname: tpl.nickname,
    rates: { ...tpl.rates },
    comparisonEnabled: true,
    rewardUnit: tpl.rewardUnit,
    ...(tpl.centsPerPoint !== undefined ? { centsPerPoint: tpl.centsPerPoint } : {}),
    rateBasis: tpl.rateBasis,
    ...(tpl.flatRate !== undefined ? { flatRate: tpl.flatRate } : {}),
    source: { issuer: tpl.issuer, url: tpl.sourceUrl, checkedAt: STARTER_TEMPLATE_BASELINE_CHECKED_ON },
    rateReview: { reference: tpl.sourceUrl, checkedOn: STARTER_TEMPLATE_BASELINE_CHECKED_ON, confirmed: false },
    ...(tpl.paypalFlatRate !== undefined ? { paypalRate: { rateBasis: 'flat', flatRate: tpl.paypalFlatRate } } : {}),
    ...(tpl.brandRates?.length ? { brandRates: tpl.brandRates.map((b) => ({ ...b, domains: [...b.domains] })) } : {}),
  };
  const schedules = tpl.rotatingSchedules ?? (tpl.rotatingBonus ? [tpl.rotatingBonus] : []);
  const rb = schedules.find((entry) => entry.startsAt <= todayIso && todayIso <= entry.expiresAt);
  if (rb) {
    card.rotatingBonus = {
      categories: [...rb.categories],
      ratePercent: rb.ratePercent,
      startsAt: rb.startsAt,
      expiresAt: rb.expiresAt,
      activated: false,
      categoryVerified: false,
      ...(rb.capUsd !== undefined ? { capUsd: rb.capUsd } : {}),
    };
  }
  return card;
}

/**
 * Creates an editable Card from a starter template while strictly separating:
 * - `addedOn`: `todayIso` (when the user added the template to their wallet)
 * - `source.checkedAt` / `rateReview.checkedOn`: `STARTER_TEMPLATE_BASELINE_CHECKED_ON` (template baseline date)
 * - `rateReview.confirmed`: `false` (requires explicit user review before exact comparisons trust the rates)
 * - `rotatingBonus.categoryVerified`: `false` (requires verifying the issuer's current quarterly categories)
 */
export function createCardFromTemplate(
  templateId: string,
  todayIso = new Date().toISOString().slice(0, 10),
  extraTemplates?: readonly StarterCardTemplate[],
): Card {
  if (!isCalendarDate(todayIso)) throw new Error(`Invalid date: ${todayIso}`);
  const tpl = STARTER_CARD_TEMPLATES.find((t) => t.id === templateId)
    ?? extraTemplates?.find((t) => t.id === templateId);
  if (!tpl) throw new Error(`Unknown starter card template: ${templateId}`);
  return createCardFromTemplateData(tpl, todayIso);
}
