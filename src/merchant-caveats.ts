import { isCalendarDate, toMoneyMinor, toRateBps } from './decision-primitives';
import { normalizedMerchantHost } from './merchant-host';
import {
  activeRotatingCapFor,
  baseEarnRateFor,
  cardBaseRewardMinor,
  earnRateFor,
  segmentedRotatingBaseMinor,
  type Card,
  type Category,
} from './reward-calculations';
import { chooseRewardRange, type RangeChoice, type RewardRange } from './reward-ranges';
import { compareText } from './shared-helpers';
import {
  resolveCardNetwork,
  STARTER_CARD_TEMPLATES,
  type CardNetwork,
  type StarterCardTemplate,
} from './starter-cards';

export type MerchantCaveatChannel = 'in-store' | 'online' | 'both';

export type CaveatEffect =
  | { kind: 'network-acceptance'; acceptedNetworks: readonly CardNetwork[] }
  | { kind: 'category-uncertain'; possible: readonly Category[] }
  | { kind: 'portal-vs-direct'; portalCategory: Category; directCategory: Category };

export type MerchantCaveat = {
  id: string;
  displayName: string;
  names: readonly string[];
  hosts: readonly string[];
  channel: MerchantCaveatChannel;
  effects: readonly CaveatEffect[];
  /** Honest, non-claiming phrasing. Never guarantees an issuer MCC. */
  message: string;
  /** Concise non-URL provenance summary. Maintainer URLs live in scripts/merchant-reviews.ts only. */
  evidenceNote: string;
};

const ISSUER_DECIDES = 'Your issuer decides.';
const REVIEW_1030 = ' in merchant-reviews.ts (2026-10-30): ';
const IND_1030 = `Independent maintainer review${REVIEW_1030}`;
const RET_1030 = (kind: string) => `Retired ${kind} review${REVIEW_1030}`;
const REVIEW_1222 = 'Official-source review in merchant-reviews.ts (2026-12-22): ';
const CLUB_GROCERY = `Wholesale clubs are excluded from most Grocery/Supermarket bonuses. ${ISSUER_DECIDES}`;
const SUPERSTORE_GROCERY = `Superstores are excluded from most Grocery/Supermarket bonuses and span multiple departments. ${ISSUER_DECIDES}`;
const DELIVERY_MULTI = `Multi-merchant delivery platform covering restaurants, grocery, and retail. ${ISSUER_DECIDES}`;

const unc = (
  id: string,
  displayName: string,
  names: readonly string[],
  hosts: readonly string[],
  channel: MerchantCaveatChannel,
  possible: readonly Category[],
  message: string,
  evidenceNote: string,
): MerchantCaveat => ({
  id, displayName, names, hosts, channel,
  effects: [{ kind: 'category-uncertain', possible }],
  message, evidenceNote,
});

/**
 * Verified repo-evidence merchant caveats only (zero external URLs bundled).
 * Every host listed here is backed by an existing dated record in
 * `artifacts/cardwise-optimizer/scripts/merchant-reviews.ts` (and checked offline by
 * `scripts/check-merchant-reviews.ts`).
 */
export const MERCHANT_CAVEATS: readonly MerchantCaveat[] = [
  unc('airbnb', 'Airbnb', ['airbnb'], ['airbnb.com'], 'online', ['Travel', 'Other'],
    'Airbnb lists both lodging and non-lodging services on the same host. Your issuer decides how each charge codes.',
    `${RET_1030('mixed-purpose')}lodging and personal services share the hostname.`),
  unc('albertsons', 'Albertsons', ['albertsons'], ['albertsons.com'], 'both', ['Groceries', 'Drugstores', 'Other'],
    'Albertsons includes separate health, pharmacy, and business offerings alongside groceries. Your issuer decides the category.',
    `${IND_1030}supermarket with separate health, pharmacy, and business offerings.`),
  unc('aldi-us', 'ALDI', ['aldi', 'aldi us', 'aldi shop'], ['aldi.us'], 'both', ['Groceries', 'Other'],
    'ALDI sells groceries alongside non-food seasonal items. Your issuer decides whether a purchase codes as Groceries.',
    `${IND_1030}supermarket including non-food ALDI Finds.`),
  {
    id: 'chase-travel-portal', displayName: 'Chase Travel',
    names: ['chase travel', 'chase travel portal', 'issuer travel portal'], hosts: ['travel.chase.com'], channel: 'online',
    effects: [{ kind: 'portal-vs-direct', portalCategory: 'Chase Travel', directCategory: 'Travel' }],
    message: 'Portal bookings and direct bookings can earn different rates on the same card. Confirm whether you are checking out through the issuer travel portal or directly with the provider.',
    evidenceNote: 'Scope-only portal review in merchant-reviews.ts (2026-10-30) and Chase starter-template portal vs Travel earn structure.',
  },
  unc('chewy', 'Chewy', ['chewy'], ['chewy.com'], 'online', ['Online shopping', 'Drugstores', 'Other'],
    'Chewy sells pet supplies alongside pharmacy, vet, and insurance links. Your issuer decides how each charge codes.',
    `${IND_1030}pet retail with pharmacy, vet, and insurance services.`),
  unc('cvs', 'CVS', ['cvs', 'cvs pharmacy'], ['cvs.com'], 'both', ['Drugstores', 'Other'],
    'CVS mixes pharmacy prescriptions, health services, and general front-store goods. Your issuer decides whether a purchase codes as Drugstores.',
    `${IND_1030}pharmacy retailer with health services and general front-store goods.`),
  unc('ebay', 'eBay', ['ebay'], ['ebay.com'], 'online', ['Online shopping', 'Other'],
    'eBay is a multi-seller marketplace across unrelated merchandise categories. Your issuer decides how a specific seller codes.',
    `${RET_1030('marketplace')}general multi-seller marketplace across unrelated categories.`),
  unc('etsy', 'Etsy', ['etsy'], ['etsy.com'], 'online', ['Online shopping', 'Other'],
    'Etsy hosts independent sellers across gifts, crafts, home goods, and clothing. Your issuer decides how a specific seller codes.',
    `${RET_1030('marketplace')}independent-seller marketplace across mixed goods.`),
  unc('food-lion', 'Food Lion', ['food lion', 'foodlion'], ['foodlion.com'], 'both', ['Groceries', 'Drugstores', 'Other'],
    'Food Lion combines supermarket shopping with pharmacy and ancillary goods. Your issuer decides the category.',
    `${IND_1030}supermarket plus pharmacy and ancillary goods.`),
  unc('grubhub', 'Grubhub', ['grubhub'], ['grubhub.com'], 'online', ['Dining', 'Other'],
    `Grubhub is a multi-merchant delivery platform; the hostname alone does not guarantee Dining coding. ${ISSUER_DECIDES}`,
    `${RET_1030('delivery-platform')}multi-merchant delivery platform.`),
  unc('heb', 'H-E-B', ['heb', 'h-e-b', 'h e b'], ['heb.com'], 'both', ['Groceries', 'Other'],
    'H-E-B sells groceries alongside household, beauty, and pet items. Your issuer decides whether a purchase codes as Groceries.',
    `${IND_1030}supermarket also selling household, beauty, and pet items.`),
  unc('kroger', 'Kroger', ['kroger'], ['kroger.com'], 'both', ['Groceries', 'Drugstores', 'Other'],
    'Kroger mixes groceries, pharmacy, and household goods. Your issuer decides whether a purchase codes as Groceries.',
    `${IND_1030}supermarket with pharmacy and household goods.`),
  unc('publix', 'Publix', ['publix', 'publix super markets'], ['publix.com'], 'both', ['Groceries', 'Dining', 'Drugstores', 'Other'],
    'Publix includes supermarket aisles, deli, liquor, and pharmacy services. Your issuer decides how each transaction codes.',
    `${IND_1030}supermarket with deli, liquor, and pharmacy.`),
  unc('safeway', 'Safeway', ['safeway'], ['safeway.com'], 'both', ['Groceries', 'Drugstores', 'Other'],
    'Safeway includes pharmacy, health, and business offerings alongside groceries. Your issuer decides the category.',
    `${IND_1030}supermarket with pharmacy, health, and business offerings.`),
  unc('shein', 'SHEIN', ['shein'], ['shein.com'], 'online', ['Online shopping', 'Groceries', 'Other'],
    'SHEIN spans fashion, electronics, appliances, automotive, pet supplies, and food. Your issuer decides how an order codes.',
    `${RET_1030('general-merchandise')}broad departments including electronics, automotive, and food.`),
  unc('shoprite', 'ShopRite', ['shoprite', 'shop rite'], ['shoprite.com'], 'both', ['Groceries', 'Other'],
    'ShopRite sells groceries alongside gift cards and seasonal non-food goods. Your issuer decides the category.',
    `${IND_1030}supermarket with gift cards and seasonal non-food products.`),
  unc('sprouts', 'Sprouts Farmers Market', ['sprouts', 'sprouts farmers market'], ['sprouts.com'], 'both', ['Groceries', 'Dining', 'Other'],
    'Sprouts offers groceries alongside supplements and catering. Your issuer decides how each charge codes.',
    `${IND_1030}food supermarket including supplements and catering.`),
  unc('starbucks', 'Starbucks', ['starbucks', 'starbucks coffee'], ['starbucks.com'], 'both', ['Dining', 'Other'],
    `Starbucks offers food and drinks as well as stored-value gift cards; gift-card coding may differ. ${ISSUER_DECIDES}`,
    `${IND_1030}coffeehouse brand plus stored-value gift cards.`),
  unc('sunoco', 'Sunoco', ['sunoco'], ['sunoco.com'], 'in-store', ['Gas', 'Other'],
    `Sunoco offers motor fuel and ancillary station purchases; pump versus inside-store coding can differ. ${ISSUER_DECIDES}`,
    `${IND_1030}motor-fuel brand noting ancillary purchases can differ.`),
  unc('walgreens', 'Walgreens', ['walgreens'], ['walgreens.com'], 'both', ['Drugstores', 'Other'],
    'Walgreens sells prescriptions alongside cosmetics, candy, photos, and general goods. Your issuer decides whether a purchase codes as Drugstores.',
    `${IND_1030}pharmacy retailer also selling cosmetics, candy, photos, and other goods.`),
  {
    id: 'costco-online', displayName: 'Costco.com (Online)', names: ['costco online', 'costco.com', 'costco'],
    hosts: ['costco.com'], channel: 'online',
    effects: [
      { kind: 'network-acceptance', acceptedNetworks: ['visa', 'mastercard'] },
      { kind: 'category-uncertain', possible: ['Online shopping', 'Groceries', 'Other'] },
    ],
    message: `Costco.com accepts Visa and Mastercard online (Amex and Discover excluded). ${CLUB_GROCERY}`,
    evidenceNote: `${REVIEW_1222}Costco.com accepts Visa and Mastercard online; wholesale clubs excluded from Grocery bonuses.`,
  },
  {
    id: 'costco-warehouse', displayName: 'Costco Warehouse (In-Store)', names: ['costco warehouse', 'costco in-store', 'costco'],
    hosts: ['costco.com'], channel: 'in-store',
    effects: [
      { kind: 'network-acceptance', acceptedNetworks: ['visa'] },
      { kind: 'category-uncertain', possible: ['Groceries', 'Gas', 'Other'] },
    ],
    message: `US Costco warehouses accept Visa credit cards only. ${CLUB_GROCERY}`,
    evidenceNote: `${REVIEW_1222}US Costco warehouses accept Visa credit cards only; wholesale clubs excluded from Grocery bonuses.`,
  },
  unc('walmart', 'Walmart', ['walmart', 'walmart supercenter'], ['walmart.com'], 'both', ['Groceries', 'Online shopping', 'Drugstores', 'Other'],
    `Walmart ${SUPERSTORE_GROCERY}`, `${REVIEW_1222}superstore mixing groceries, pharmacy, general retail, and 3P marketplace.`),
  unc('target', 'Target', ['target'], ['target.com'], 'both', ['Groceries', 'Online shopping', 'Drugstores', 'Other'],
    `Target ${SUPERSTORE_GROCERY}`, `${REVIEW_1222}superstore mixing groceries, pharmacy, general retail, and marketplace sellers.`),
  unc('sams-club', "Sam's Club", ["sam's club", 'sams club', 'samsclub'], ['samsclub.com'], 'both', ['Groceries', 'Gas', 'Online shopping', 'Other'],
    `Sam's Club: ${CLUB_GROCERY}`, `${REVIEW_1222}wholesale club with groceries, fuel, and general merchandise.`),
  unc('bjs-wholesale', "BJ's Wholesale Club", ["bj's", 'bjs', 'bjs wholesale'], ['bjs.com'], 'both', ['Groceries', 'Gas', 'Online shopping', 'Other'],
    `BJ's Wholesale Club: ${CLUB_GROCERY}`, `${REVIEW_1222}wholesale club with groceries, fuel, and general merchandise.`),
  unc('amazon', 'Amazon', ['amazon', 'amazon.com'], ['amazon.com'], 'online', ['Online shopping', 'Groceries', 'Other'],
    `No Apple Pay (Apple Card 1%); Fresh/3P coding may vary. ${ISSUER_DECIDES}`,
    `${REVIEW_1222}online retail marketplace without Apple Pay; Fresh and 3P seller coding can vary.`),
  unc('doordash', 'DoorDash', ['doordash'], ['doordash.com'], 'online', ['Dining', 'Groceries', 'Other'],
    `DoorDash: ${DELIVERY_MULTI}`, `${REVIEW_1222}delivery platform spanning restaurants, grocery, convenience, and retail.`),
  unc('ubereats', 'Uber Eats', ['uber eats', 'ubereats'], ['ubereats.com'], 'online', ['Dining', 'Groceries', 'Other'],
    `Uber Eats: ${DELIVERY_MULTI}`, `${REVIEW_1222}delivery platform spanning restaurants, grocery, pharmacy, and retail.`),
  unc('instacart', 'Instacart', ['instacart'], ['instacart.com'], 'online', ['Groceries', 'Drugstores', 'Other'],
    `Instacart: ${DELIVERY_MULTI}`, `${REVIEW_1222}delivery platform spanning supermarkets, wholesale clubs, drugstores, and retail.`),
];

const normalizeAlias = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Exact normalized-hostname lookup against verified caveat hosts (strips `www.` and lowercases;
 * rejects URLs, paths, ports, and userinfo; never inherits across unreviewed subdomains).
 * When multiple channel-specific caveats share a host (e.g. Costco online vs warehouse), passing
 * `channel` selects the matching channel first.
 */
export function findMerchantCaveatByHost(
  host: string,
  caveats: readonly MerchantCaveat[] = MERCHANT_CAVEATS,
  channel?: CaveatChannelChoice,
): MerchantCaveat | undefined {
  const normalized = normalizedMerchantHost(host);
  if (!normalized) return undefined;
  const matches = caveats.filter((caveat) => caveat.hosts.includes(normalized));
  if (!matches.length) return undefined;
  if (channel) {
    const channelMatch = matches.find((caveat) => channelMatchesCaveat(caveat.channel, channel));
    if (channelMatch) return channelMatch;
  }
  return matches[0];
}

/** Case-insensitive search across display name, ID, aliases, and hosts. Empty query returns `[]`. */
export function searchMerchantCaveats(
  query: string,
  caveats: readonly MerchantCaveat[] = MERCHANT_CAVEATS,
): MerchantCaveat[] {
  const needle = normalizeAlias(query);
  if (!needle) return [];
  const scored: { caveat: MerchantCaveat; rank: number }[] = [];
  for (const caveat of caveats) {
    const terms = [caveat.id, caveat.displayName, ...caveat.names, ...caveat.hosts].map(normalizeAlias);
    let best = Number.POSITIVE_INFINITY;
    for (const term of terms) {
      if (term === needle) best = Math.min(best, 0);
      else if (term.startsWith(needle)) best = Math.min(best, 1);
      else if (term.includes(needle)) best = Math.min(best, 2);
    }
    if (Number.isFinite(best)) scored.push({ caveat, rank: best });
  }
  return scored
    .sort((a, b) => a.rank - b.rank || compareText(a.caveat.id, b.caveat.id))
    .map((entry) => entry.caveat);
}

export type CaveatCandidateInput = {
  card: Card;
  baseline: RewardRange;
  /** Non-negative extra fee in minor units (defaults to 0). */
  extraFeeMinor?: number;
  /** Known guaranteed offer reward in minor units (defaults to 0). */
  offerMinMinor?: number;
  /** Maximum possible offer reward in minor units; null = unbounded (defaults to offerMinMinor). */
  offerMaxMinor?: number | null;
};

export type CaveatChannelChoice = 'in-store' | 'online' | 'portal' | 'direct';

export type CaveatEvaluationInput = {
  caveat: MerchantCaveat;
  candidates: readonly CaveatCandidateInput[];
  amountMinor: number;
  baseCategory: Category;
  channel?: CaveatChannelChoice;
  todayIso?: string;
  templates?: readonly StarterCardTemplate[];
};

export type CaveatCardStatus = 'eligible' | 'excluded' | 'needs-confirmation';

export type EvaluatedCaveatCard = RewardRange & {
  cardId: string;
  network: CardNetwork;
  status: CaveatCardStatus;
  baselineLowerMinor: number | null;
  baselineUpperMinor: number | null;
  appliedEffects: readonly CaveatEffect['kind'][];
  reasons: readonly string[];
  winnerAffecting: boolean;
};

export type CaveatEvaluationResult = {
  caveatId: string;
  choice: RangeChoice;
  cards: readonly EvaluatedCaveatCard[];
  warnings: readonly string[];
};

function channelMatchesCaveat(caveatChannel: MerchantCaveatChannel, choice: CaveatChannelChoice | undefined): boolean {
  if (!choice || caveatChannel === 'both') return true;
  if (choice === 'portal' || choice === 'direct') return caveatChannel === 'online';
  return caveatChannel === choice;
}

function baseRewardBoundsForCategory(
  card: Card,
  category: Category,
  amountMinor: number,
  todayIso: string,
): { lowerMinor: number; upperMinor: number | null } {
  const rotCap = activeRotatingCapFor(card, category, todayIso);
  const rb = card.rotatingBonus;
  const activeRotating = !!rb && rb.activated && isCalendarDate(todayIso) && isCalendarDate(rb.startsAt)
    && isCalendarDate(rb.expiresAt) && rb.startsAt <= todayIso && todayIso <= rb.expiresAt
    && rb.categories.includes(category);
  const unverifiedQuarter = activeRotating && rb?.categoryVerified === false;

  if (rotCap) {
    if (rotCap.baseBps === null) return { lowerMinor: 0, upperMinor: null };
    return {
      lowerMinor: cardBaseRewardMinor(card, amountMinor, rotCap.baseBps),
      upperMinor: segmentedRotatingBaseMinor(card, amountMinor, rotCap.rotBps, rotCap.baseBps, rotCap.capMinor),
    };
  }
  if (unverifiedQuarter && rb) {
    const rotBps = toRateBps(rb.ratePercent);
    const base = baseEarnRateFor(card, category);
    const baseBps = typeof base === 'number' ? toRateBps(base) : null;
    if (rotBps !== null && (baseBps === null || rotBps > baseBps)) {
      if (baseBps === null) return { lowerMinor: 0, upperMinor: null };
      return {
        lowerMinor: cardBaseRewardMinor(card, amountMinor, baseBps),
        upperMinor: cardBaseRewardMinor(card, amountMinor, rotBps),
      };
    }
  }
  const bps = toRateBps(earnRateFor(card, category, todayIso));
  if (bps === null) return { lowerMinor: 0, upperMinor: null };
  const exact = cardBaseRewardMinor(card, amountMinor, bps);
  return { lowerMinor: exact, upperMinor: exact };
}

function safeMinor(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 0) return fallback;
  return value;
}

function categorySetNetBounds(
  card: Card,
  categories: readonly Category[],
  amountMinor: number,
  todayIso: string,
  offerMinMinor: number,
  offerMaxMinor: number | null,
  extraFeeMinor: number,
): { lowerMinor: number; upperMinor: number | null } {
  if (!categories.length) return { lowerMinor: 0 - extraFeeMinor, upperMinor: null };
  const rows = categories.map((cat) => baseRewardBoundsForCategory(card, cat, amountMinor, todayIso));
  const minBase = Math.min(...rows.map((r) => r.lowerMinor));
  const maxBase = rows.some((r) => r.upperMinor === null) ? null : Math.max(...rows.map((r) => r.upperMinor!));
  const lowerMinor = minBase + offerMinMinor - extraFeeMinor;
  const upperMinor = maxBase === null || offerMaxMinor === null ? null : maxBase + offerMaxMinor - extraFeeMinor;
  return { lowerMinor, upperMinor };
}

/**
 * Pure conservative caveat evaluation engine.
 * Hard monotonicity invariant: a caveat can ONLY exclude a card, mark an unknown-network card
 * `needs-confirmation`, or widen/lower a card's reward interval. It NEVER raises any card's
 * `upperMinor` above its baseline upper bound.
 */
export function evaluateMerchantCaveats(input: CaveatEvaluationInput): CaveatEvaluationResult {
  const {
    caveat,
    candidates,
    amountMinor,
    channel,
    todayIso = new Date().toISOString().slice(0, 10),
    templates = STARTER_CARD_TEMPLATES,
  } = input;
  const safeAmount = Number.isSafeInteger(amountMinor) && amountMinor >= 0 ? amountMinor : 0;
  const applies = channelMatchesCaveat(caveat.channel, channel);
  const warnings: string[] = applies ? [caveat.message] : [];

  const evaluated: EvaluatedCaveatCard[] = candidates.map((entry) => {
    const { card, baseline } = entry;
    const network = resolveCardNetwork(card, templates);
    const feeMinor = safeMinor(entry.extraFeeMinor, 0);
    const offerMinMinor = safeMinor(entry.offerMinMinor, 0);
    const offerMaxMinor = entry.offerMaxMinor === undefined
      ? offerMinMinor
      : entry.offerMaxMinor === null
        ? null
        : safeMinor(entry.offerMaxMinor, offerMinMinor);

    let accepted: RewardRange['accepted'] = baseline.accepted;
    let lowerMinor: number | null = baseline.lowerMinor;
    let upperMinor: number | null = baseline.upperMinor;
    const appliedEffects: CaveatEffect['kind'][] = [];
    const reasons: string[] = [];

    if (applies) {
      for (const effect of caveat.effects) {
        if (effect.kind === 'network-acceptance') {
          appliedEffects.push('network-acceptance');
          if (network !== 'unknown' && !effect.acceptedNetworks.includes(network)) {
            accepted = 'no';
            reasons.push(`${caveat.displayName} does not accept ${network} for this channel.`);
          } else if (network === 'unknown' && accepted !== 'no') {
            accepted = 'unknown';
            reasons.push(
              `Card network is unknown; confirm acceptance at ${caveat.displayName} (accepted: ${effect.acceptedNetworks.join(', ')}).`,
            );
          }
        } else if (effect.kind === 'category-uncertain') {
          appliedEffects.push('category-uncertain');
          const next = categorySetNetBounds(card, effect.possible, safeAmount, todayIso, offerMinMinor, offerMaxMinor, feeMinor);
          const prevLower = lowerMinor;
          const prevUpper = upperMinor;
          if (lowerMinor !== null) lowerMinor = Math.min(lowerMinor, next.lowerMinor);
          // Strict monotonicity: never raise upperMinor or replace a finite upper bound with null.
          if (upperMinor !== null && next.upperMinor !== null) upperMinor = Math.min(upperMinor, next.upperMinor);
          if (lowerMinor !== prevLower || upperMinor !== prevUpper || effect.possible.length > 1) {
            reasons.push(
              `Possible issuer categories (${effect.possible.join(', ')}) may lower rewards; your issuer decides.`,
            );
          }
        } else if (effect.kind === 'portal-vs-direct') {
          appliedEffects.push('portal-vs-direct');
          const cats: readonly Category[] = channel === 'portal'
            ? [effect.portalCategory]
            : channel === 'direct'
              ? [effect.directCategory]
              : [effect.portalCategory, effect.directCategory];
          const next = categorySetNetBounds(card, cats, safeAmount, todayIso, offerMinMinor, offerMaxMinor, feeMinor);
          const prevLower = lowerMinor;
          const prevUpper = upperMinor;
          if (lowerMinor !== null) lowerMinor = Math.min(lowerMinor, next.lowerMinor);
          // Strict monotonicity: never raise upperMinor or replace a finite upper bound with null.
          if (upperMinor !== null && next.upperMinor !== null) upperMinor = Math.min(upperMinor, next.upperMinor);
          if (lowerMinor !== prevLower || upperMinor !== prevUpper || cats.length > 1) {
            reasons.push(
              channel === 'portal'
                ? `Evaluated for portal category (${effect.portalCategory}).`
                : channel === 'direct'
                  ? `Evaluated for direct category (${effect.directCategory}).`
                  : `Channel unspecified: range spans ${effect.portalCategory} and ${effect.directCategory}.`,
            );
          }
        }
      }
    }

    const status: CaveatCardStatus = accepted === 'no'
      ? 'excluded'
      : accepted === 'unknown'
        ? 'needs-confirmation'
        : 'eligible';

    return {
      id: baseline.id,
      cardId: card.id,
      network,
      accepted,
      lowerMinor,
      upperMinor,
      baselineLowerMinor: baseline.lowerMinor,
      baselineUpperMinor: baseline.upperMinor,
      status,
      appliedEffects: [...new Set(appliedEffects)],
      reasons,
      winnerAffecting: false,
    };
  });

  const choice = chooseRewardRange(evaluated);
  const cardsWithFlags = evaluated.map((row) => ({
    ...row,
    winnerAffecting:
      row.status === 'needs-confirmation'
      && choice.status === 'needs-confirmation'
      && (choice.ids.length === 0 || choice.ids.includes(row.id)),
  }));

  return {
    caveatId: caveat.id,
    choice,
    cards: cardsWithFlags,
    warnings,
  };
}
