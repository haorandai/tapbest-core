import { isCalendarDate } from './decision-primitives';
import { withoutWww } from './merchant-host';
import type { Card } from './reward-calculations';
import { daysBetween } from './shared-helpers';

export type CreditCadence = 'monthly' | 'quarterly' | 'semiannual' | 'annual';

export type StatementCredit = {
  /** Stable deterministic identifier, e.g. `amex-gold:uber-monthly`. */
  id: string;
  /** Matching template slug from our 90-card catalog. */
  templateId: string;
  /** Concise display label, e.g. `Uber Cash`. */
  name: string;
  /** Dollar credit amount available per cadence period. */
  amountUsd: number;
  cadence: CreditCadence;
  /** Lowercase normalized merchant domains triggering live checkout reminders. */
  merchantDomains: readonly string[];
  /** Short honest eligibility note (e.g. `Enrollment required`). */
  note?: string;
};

export type StatementCreditEvaluation = {
  credit: StatementCredit;
  cardId: string;
  cardNickname: string;
  periodKey: string;
  daysLeft: number;
  used: boolean;
  matchesCurrentSite: boolean;
  expiringSoon: boolean;
};

export type WalletStatementCreditsSummary = {
  items: StatementCreditEvaluation[];
  totalAnnualPotentialUsd: number;
  usedThisPeriodUsd: number;
  remainingThisPeriodUsd: number;
  expiringSoonCount: number;
  matchingSiteCredits: StatementCreditEvaluation[];
};

const D_UBER = ['uber.com', 'ubereats.com'] as const;
const D_LYFT = ['lyft.com'] as const;
const D_RIDESHARE = ['uber.com', 'lyft.com'] as const;
const D_DOORDASH = ['doordash.com'] as const;
const D_INSTACART = ['instacart.com'] as const;
const D_RESY = ['resy.com'] as const;
const D_DINING_GOLD = ['grubhub.com', 'cheesecakefactory.com', 'fiveguys.com', 'goldbelly.com', 'wine.com'] as const;
const D_DISNEY = ['disneyplus.com', 'hulu.com', 'espn.com'] as const;
const D_DIGITAL_PLAT = ['disneyplus.com', 'hulu.com', 'espn.com', 'nytimes.com', 'peacocktv.com', 'wsj.com'] as const;
const D_CLEAR = ['clearme.com'] as const;
const D_WALMART = ['walmart.com'] as const;
const D_AIRLINES = ['delta.com', 'united.com', 'aa.com', 'southwest.com', 'jetblue.com', 'alaskaair.com'] as const;
const D_TRAVEL_CSR = ['delta.com', 'united.com', 'aa.com', 'marriott.com', 'hilton.com', 'hyatt.com', 'uber.com', 'lyft.com', 'expedia.com', 'airbnb.com'] as const;
const D_AVIS_BUDGET = ['avis.com', 'budget.com'] as const;
const D_DELTA = ['delta.com'] as const;
const D_UNITED = ['united.com'] as const;
const D_HILTON = ['hilton.com'] as const;
const D_HYATT = ['hyatt.com'] as const;
const D_IHG = ['ihg.com'] as const;
const D_AA = ['aa.com', 'aavacations.com'] as const;
const D_JSX = ['jsx.com'] as const;
const D_MEAL_DELIVERY = ['doordash.com', 'ubereats.com', 'grubhub.com'] as const;
const D_NONE = [] as const;

type RawCredit = readonly [
  id: string,
  templateId: string,
  name: string,
  amountUsd: number,
  cadence: CreditCadence,
  merchantDomains: readonly string[],
  note?: string,
];

// Curated verified recurring cash statement credits across our 90-card catalog:
// - 20 starter flagship cards (official issuer benefit terms cross-checked 2026-12-22)
// - 70 extended cards audited from `card_catalog_top70_gpt56_2026.json`
// Non-cash awards ($0 free nights, companion certificates, % inflight rebates), per-stay
// property credits, one-time bonuses, and 4-year Global Entry fees are intentionally excluded
// from the periodic expiration engine so annual payback totals remain strictly honest.
const RAW_CREDITS: readonly RawCredit[] = [
  // --- Flagship Starter 20 Cards ---
  ['amex-gold:uber-monthly', 'amex-gold', 'Uber Cash', 10, 'monthly', D_UBER, 'Valid on US Uber & Uber Eats'],
  ['amex-gold:dining-monthly', 'amex-gold', 'Dining Credit', 10, 'monthly', D_DINING_GOLD, 'Enrollment required'],
  ['amex-gold:dunkin-monthly', 'amex-gold', "Dunkin' Credit", 7, 'monthly', ['dunkindonuts.com'], 'Enrollment required; US Dunkin'],
  ['amex-gold:resy-semiannual', 'amex-gold', 'Resy Credit', 50, 'semiannual', D_RESY, 'Enrollment required; US Resy'],

  ['amex-platinum:uber-monthly', 'amex-platinum', 'Uber Cash', 15, 'monthly', D_UBER, 'US Uber & Uber Eats'],
  ['amex-platinum:uber-dec-annual', 'amex-platinum', 'Uber Cash Dec Bonus', 20, 'annual', D_UBER, 'December bonus Uber Cash'],
  ['amex-platinum:digital-ent-monthly', 'amex-platinum', 'Digital Entertainment', 20, 'monthly', D_DIGITAL_PLAT, 'Enrollment required'],
  ['amex-platinum:saks-semiannual', 'amex-platinum', 'Saks Credit', 50, 'semiannual', ['saksfifthavenue.com'], 'Enrollment required'],
  ['amex-platinum:airline-annual', 'amex-platinum', 'Airline Fee Credit', 200, 'annual', D_AIRLINES, 'Selected airline incidentals; enroll'],
  ['amex-platinum:fhr-annual', 'amex-platinum', 'Fine Hotels Credit', 200, 'annual', ['amextravel.com'], 'Prepaid FHR or THC bookings'],
  ['amex-platinum:clear-annual', 'amex-platinum', 'CLEAR+ Credit', 199, 'annual', D_CLEAR, 'Annual CLEAR+ membership'],
  ['amex-platinum:walmart-plus-monthly', 'amex-platinum', 'Walmart+ Credit', 12.95, 'monthly', D_WALMART, 'Enrollment required; monthly plan'],
  ['amex-platinum:equinox-annual', 'amex-platinum', 'Equinox Credit', 300, 'annual', ['equinox.com'], 'Enrollment required'],

  ['chase-sapphire-reserve:travel-annual', 'chase-sapphire-reserve', 'Travel Credit', 300, 'annual', D_TRAVEL_CSR, 'Automatic on eligible travel'],
  ['chase-sapphire-reserve:doordash-monthly', 'chase-sapphire-reserve', 'DoorDash Credit', 5, 'monthly', D_DOORDASH, 'DashPass activation required'],
  ['chase-sapphire-reserve:lyft-monthly', 'chase-sapphire-reserve', 'Lyft Credit', 10, 'monthly', D_LYFT, 'In-app credit with linked Lyft'],
  ['chase-sapphire-reserve:instacart-monthly', 'chase-sapphire-reserve', 'Instacart Credit', 15, 'monthly', D_INSTACART, 'Active Instacart+ required'],

  ['chase-sapphire-preferred:hotel-annual', 'chase-sapphire-preferred', 'Hotel Credit', 50, 'annual', ['chase.com'], 'Chase Travel hotel booking'],
  ['chase-sapphire-preferred:doordash-monthly', 'chase-sapphire-preferred', 'DoorDash Promo', 10, 'monthly', D_DOORDASH, 'Non-restaurant w/ DashPass'],

  ['capital-one-venture-x:travel-annual', 'capital-one-venture-x', 'Travel Portal Credit', 300, 'annual', ['capitalone.com'], 'Capital One Travel bookings'],

  ['amex-blue-cash-preferred:disney-monthly', 'amex-blue-cash-preferred', 'Disney Bundle', 7, 'monthly', D_DISNEY, 'Enrollment req.; $9.99+/mo'],
  ['amex-blue-cash-everyday:disney-monthly', 'amex-blue-cash-everyday', 'Disney Bundle', 7, 'monthly', D_DISNEY, 'Enrollment req.; $9.99+/mo'],
  ['amex-blue-cash-everyday:home-chef-monthly', 'amex-blue-cash-everyday', 'Home Chef Credit', 15, 'monthly', ['homechef.com'], 'Enrollment required'],

  // --- Extended 70 Cards (audited recurring positive cash credits) ---
  ['world-of-hyatt-credit-card:doordash-monthly', 'world-of-hyatt-credit-card', 'DoorDash Promo', 10, 'monthly', D_DOORDASH, 'Non-restaurant w/ DashPass'],
  ['world-of-hyatt-business-credit-card:hyatt-semiannual', 'world-of-hyatt-business-credit-card', 'Hyatt Credit', 50, 'semiannual', D_HYATT, 'Two $50 credits/yr on $50+ stays'],
  ['world-of-hyatt-business-credit-card:doordash-monthly', 'world-of-hyatt-business-credit-card', 'DoorDash Promo', 10, 'monthly', D_DOORDASH, 'Non-restaurant w/ DashPass'],

  ['hilton-honors-american-express-card:venue-annual', 'hilton-honors-american-express-card', 'Venue Concessions', 250, 'annual', D_NONE, '10% back; enrollment required'],
  ['hilton-honors-american-express-surpass-card:hilton-quarterly', 'hilton-honors-american-express-surpass-card', 'Hilton Credit', 50, 'quarterly', D_HILTON, 'Direct Hilton purchases'],
  ['hilton-honors-american-express-aspire-card:resort-semiannual', 'hilton-honors-american-express-aspire-card', 'Hilton Resort Credit', 200, 'semiannual', D_HILTON, 'Participating Hilton Resorts'],
  ['hilton-honors-american-express-aspire-card:flight-quarterly', 'hilton-honors-american-express-aspire-card', 'Flight Credit', 50, 'quarterly', D_AIRLINES, 'Direct airlines or Amex Travel'],
  ['hilton-honors-american-express-aspire-card:clear-annual', 'hilton-honors-american-express-aspire-card', 'CLEAR+ Credit', 219, 'annual', D_CLEAR, 'CLEAR+ membership'],
  ['hilton-honors-american-express-aspire-card:venue-annual', 'hilton-honors-american-express-aspire-card', 'Venue Concessions', 250, 'annual', D_NONE, '10% back; enrollment required'],
  ['hilton-honors-american-express-business-card:hilton-quarterly', 'hilton-honors-american-express-business-card', 'Hilton Property Credit', 60, 'quarterly', D_HILTON, 'Direct Hilton portfolio spend'],

  ['marriott-bonvoy-boundless-credit-card:airline-semiannual', 'marriott-bonvoy-boundless-credit-card', 'Airline Credit', 50, 'semiannual', D_AIRLINES, 'After $250 direct airline spend'],
  ['marriott-bonvoy-brilliant-american-express-card:dining-monthly', 'marriott-bonvoy-brilliant-american-express-card', 'Brilliant Dining', 25, 'monthly', D_NONE, 'Eligible restaurants worldwide'],
  ['chase-ritz-carlton-credit-card:airline-annual', 'chase-ritz-carlton-credit-card', 'Airline Incidental', 300, 'annual', D_AIRLINES, 'Call to apply within 4 cycles'],

  ['ihg-one-rewards-premier-credit-card:fb-quarterly', 'ihg-one-rewards-premier-credit-card', 'IHG F&B Reward', 25, 'quarterly', D_IHG, 'Room-bill dining at IHG'],
  ['ihg-one-rewards-premier-credit-card:airline-annual', 'ihg-one-rewards-premier-credit-card', 'Airline Credit', 100, 'annual', D_AIRLINES, 'After $250 direct airline spend'],
  ['ihg-one-rewards-premier-credit-card:travelbank-semiannual', 'ihg-one-rewards-premier-credit-card', 'United TravelBank', 25, 'semiannual', D_UNITED, 'Link MileagePlus account'],
  ['ihg-one-rewards-premier-credit-card:instacart-monthly', 'ihg-one-rewards-premier-credit-card', 'Instacart Credit', 10, 'monthly', D_INSTACART, 'Active Instacart+ required'],
  ['ihg-one-rewards-premier-credit-card:doordash-monthly', 'ihg-one-rewards-premier-credit-card', 'DoorDash Promo', 10, 'monthly', D_DOORDASH, 'Non-restaurant w/ DashPass'],
  ['wyndham-rewards-earner-plus-card:meal-semiannual', 'wyndham-rewards-earner-plus-card', 'Meal Delivery Credit', 25, 'semiannual', D_MEAL_DELIVERY, 'Third-party meal delivery'],

  ['united-explorer-card:travel-annual', 'united-explorer-card', 'United Travel Credit', 100, 'annual', D_UNITED, 'After $10k annual spend'],
  ['united-explorer-card:hotels-annual', 'united-explorer-card', 'United Hotels Credit', 100, 'annual', D_UNITED, 'Two $50 prepaid bookings'],
  ['united-explorer-card:rideshare-monthly', 'united-explorer-card', 'Rideshare Credit', 5, 'monthly', D_RIDESHARE, 'Enrollment required'],
  ['united-explorer-card:avis-budget-annual', 'united-explorer-card', 'Avis/Budget Credit', 50, 'annual', D_AVIS_BUDGET, 'Via MileagePlus Travel'],
  ['united-explorer-card:instacart-monthly', 'united-explorer-card', 'Instacart Credit', 10, 'monthly', D_INSTACART, 'Active Instacart+ required'],
  ['united-explorer-card:jsx-annual', 'united-explorer-card', 'JSX Credit', 100, 'annual', D_JSX, 'Direct JSX purchases'],

  ['united-quest-card:travelbank-annual', 'united-quest-card', 'United TravelBank', 200, 'annual', D_UNITED, 'Anniversary TravelBank cash'],
  ['united-quest-card:hotels-annual', 'united-quest-card', 'Renowned Hotels', 150, 'annual', D_UNITED, 'Prepaid Pay Now bookings'],
  ['united-quest-card:rideshare-monthly', 'united-quest-card', 'Rideshare Credit', 8, 'monthly', D_RIDESHARE, 'Enroll; $8 Jan-Nov, $12 Dec'],
  ['united-quest-card:avis-budget-annual', 'united-quest-card', 'Avis/Budget Credit', 80, 'annual', D_AVIS_BUDGET, 'Two $40 MileagePlus rentals'],
  ['united-quest-card:instacart-monthly', 'united-quest-card', 'Instacart Credits', 15, 'monthly', D_INSTACART, '$10 + $5/mo w/ Instacart+'],
  ['united-quest-card:jsx-annual', 'united-quest-card', 'JSX Credit', 150, 'annual', D_JSX, 'Direct JSX flights'],

  ['united-club-infinite-card:hotels-annual', 'united-club-infinite-card', 'Renowned Hotels', 200, 'annual', D_UNITED, 'Prepaid Pay Now bookings'],
  ['united-club-infinite-card:rideshare-monthly', 'united-club-infinite-card', 'Rideshare Credit', 12, 'monthly', D_RIDESHARE, 'Enroll; $12 Jan-Nov, $18 Dec'],
  ['united-club-infinite-card:avis-budget-semiannual', 'united-club-infinite-card', 'Avis/Budget Credit', 50, 'semiannual', D_AVIS_BUDGET, 'Two 2+ day MileagePlus rentals'],
  ['united-club-infinite-card:instacart-monthly', 'united-club-infinite-card', 'Instacart Credit', 20, 'monthly', D_INSTACART, 'Two $10 credits/mo w/ Instacart+'],
  ['united-club-infinite-card:jsx-annual', 'united-club-infinite-card', 'JSX Credit', 200, 'annual', D_JSX, 'Direct JSX purchases'],

  ['delta-skymiles-blue-american-express-card:venue-annual', 'delta-skymiles-blue-american-express-card', 'Venue Concessions', 250, 'annual', D_NONE, '10% back; enrollment required'],
  ['delta-skymiles-gold-american-express-card:flight-annual', 'delta-skymiles-gold-american-express-card', 'Delta Flight Credit', 200, 'annual', D_DELTA, 'After $10k annual spend'],
  ['delta-skymiles-gold-american-express-card:rideshare-monthly', 'delta-skymiles-gold-american-express-card', 'Rideshare Credit', 10, 'monthly', D_RIDESHARE, 'Enroll; US Uber/Lyft/Curb/Alto'],
  ['delta-skymiles-gold-american-express-card:stays-annual', 'delta-skymiles-gold-american-express-card', 'Delta Stays Credit', 100, 'annual', D_DELTA, 'Prepaid on delta.com'],
  ['delta-skymiles-platinum-american-express-card:stays-annual', 'delta-skymiles-platinum-american-express-card', 'Delta Stays Credit', 150, 'annual', D_DELTA, 'Prepaid on delta.com'],
  ['delta-skymiles-platinum-american-express-card:rideshare-monthly', 'delta-skymiles-platinum-american-express-card', 'Rideshare Credit', 10, 'monthly', D_RIDESHARE, 'Enrollment required'],
  ['delta-skymiles-platinum-american-express-card:resy-monthly', 'delta-skymiles-platinum-american-express-card', 'Resy Credit', 10, 'monthly', D_RESY, 'Enrollment required; US Resy'],
  ['delta-skymiles-platinum-american-express-card:venue-annual', 'delta-skymiles-platinum-american-express-card', 'Venue Concessions', 250, 'annual', D_NONE, '10% back; enrollment required'],
  ['delta-skymiles-reserve-american-express-card:resy-monthly', 'delta-skymiles-reserve-american-express-card', 'Resy Credit', 20, 'monthly', D_RESY, 'Enrollment required; US Resy'],
  ['delta-skymiles-reserve-american-express-card:rideshare-monthly', 'delta-skymiles-reserve-american-express-card', 'Rideshare Credit', 10, 'monthly', D_RIDESHARE, 'Enrollment required'],
  ['delta-skymiles-reserve-american-express-card:stays-annual', 'delta-skymiles-reserve-american-express-card', 'Delta Stays Credit', 200, 'annual', D_DELTA, 'Prepaid on delta.com'],
  ['delta-skymiles-reserve-american-express-card:venue-annual', 'delta-skymiles-reserve-american-express-card', 'Venue Concessions', 250, 'annual', D_NONE, '10% back; enrollment required'],

  ['citi-aadvantage-platinum-select-world-elite-mastercard:turo-annual', 'citi-aadvantage-platinum-select-world-elite-mastercard', 'Turo Rental Credits', 180, 'annual', ['turo.com'], 'Up to $30 per eligible trip'],
  ['citi-aadvantage-executive-world-legend-mastercard:vacations-semiannual', 'citi-aadvantage-executive-world-legend-mastercard', 'AA Vacations Credit', 250, 'semiannual', D_AA, 'Via aavacations.com'],
  ['citi-aadvantage-executive-world-legend-mastercard:inkind-semiannual', 'citi-aadvantage-executive-world-legend-mastercard', 'inKind Dining Credit', 100, 'semiannual', ['inkind.com'], 'Link card in inKind app'],
  ['citi-aadvantage-executive-world-legend-mastercard:lyft-monthly', 'citi-aadvantage-executive-world-legend-mastercard', 'Lyft Credit', 15, 'monthly', D_LYFT, '3 eligible Lyft rides/mo'],
  ['citi-aadvantage-executive-world-legend-mastercard:avis-budget-annual', 'citi-aadvantage-executive-world-legend-mastercard', 'Avis/Budget Credit', 120, 'annual', D_AVIS_BUDGET, 'Prepaid direct rentals'],
  ['citi-aadvantage-executive-world-legend-mastercard:inflight-annual', 'citi-aadvantage-executive-world-legend-mastercard', 'Inflight & Club Credit', 100, 'annual', D_AA, 'Inflight & Admirals Club'],
  ['aadvantage-aviator-red-world-elite-mastercard:wifi-annual', 'aadvantage-aviator-red-world-elite-mastercard', 'Inflight Wi-Fi Credit', 25, 'annual', D_AA, 'Anniversary year legacy perk'],

  ['southwest-rapid-rewards-plus-credit-card:instacart-monthly', 'southwest-rapid-rewards-plus-credit-card', 'Instacart Credit', 10, 'monthly', D_INSTACART, 'Active Instacart+ required'],
  ['southwest-rapid-rewards-plus-credit-card:doordash-monthly', 'southwest-rapid-rewards-plus-credit-card', 'DoorDash Promo', 10, 'monthly', D_DOORDASH, 'Non-restaurant w/ DashPass'],
  ['southwest-rapid-rewards-priority-credit-card:instacart-monthly', 'southwest-rapid-rewards-priority-credit-card', 'Instacart Credit', 10, 'monthly', D_INSTACART, 'Active Instacart+ required'],
  ['southwest-rapid-rewards-priority-credit-card:doordash-monthly', 'southwest-rapid-rewards-priority-credit-card', 'DoorDash Promo', 10, 'monthly', D_DOORDASH, 'Non-restaurant w/ DashPass'],

  ['atmos-rewards-ascent-visa-signature:lounge-annual', 'atmos-rewards-ascent-visa-signature', 'Alaska Lounge+ Discount', 100, 'annual', ['alaskaair.com'], 'Annual membership discount'],
  ['jetblue-plus-card:vacations-annual', 'jetblue-plus-card', 'JetBlue Vacations', 100, 'annual', ['jetblue.com'], 'Package $100+ required'],
  ['jetblue-plus-card:mosaic-annual', 'jetblue-plus-card', 'Mosaic 1 Credit', 99, 'annual', ['jetblue.com'], 'Selectable at Mosaic 1'],
  ['air-canada-aeroplan-card:aircanada-semiannual', 'air-canada-aeroplan-card', 'Air Canada Credit', 50, 'semiannual', ['aircanada.com'], 'Direct Air Canada purchases'],
  ['air-canada-aeroplan-card:doordash-monthly', 'air-canada-aeroplan-card', 'DoorDash Promo', 10, 'monthly', D_DOORDASH, 'Non-restaurant w/ DashPass'],
  ['british-airways-visa-signature-card:flight-annual', 'british-airways-visa-signature-card', 'BA Reward Flight Credit', 600, 'annual', ['britishairways.com', 'ba.com'], 'Up to 3 reward bookings/yr'],

  ['chase-ink-business-cash:instacart-monthly', 'chase-ink-business-cash', 'Instacart Credit', 20, 'monthly', D_INSTACART, 'Active Instacart+ required'],
  ['chase-ink-business-unlimited:instacart-monthly', 'chase-ink-business-unlimited', 'Instacart Credit', 20, 'monthly', D_INSTACART, 'Active Instacart+ required'],
  ['chase-ink-business-preferred:doordash-monthly', 'chase-ink-business-preferred', 'DoorDash Promo', 10, 'monthly', D_DOORDASH, 'Non-restaurant w/ DashPass'],
  ['chase-freedom-rise:doordash-quarterly', 'chase-freedom-rise', 'DoorDash Promo', 10, 'quarterly', D_DOORDASH, 'Non-restaurant w/ DashPass'],

  ['american-express-classic-green-card:clear-annual', 'american-express-classic-green-card', 'CLEAR+ Credit', 219, 'annual', D_CLEAR, 'Enrollment required'],

  ['amex-business-platinum:hotel-semiannual', 'amex-business-platinum', 'Amex Travel Hotel', 300, 'semiannual', ['amextravel.com'], 'Prepaid FHR or THC bookings'],
  ['amex-business-platinum:airline-annual', 'amex-business-platinum', 'Airline Fee Credit', 200, 'annual', D_AIRLINES, 'Selected airline incidentals'],
  ['amex-business-platinum:hilton-quarterly', 'amex-business-platinum', 'Hilton Credit', 50, 'quarterly', D_HILTON, 'Hilton for Business req.'],
  ['amex-business-platinum:clear-annual', 'amex-business-platinum', 'CLEAR+ Credit', 219, 'annual', D_CLEAR, 'Auto-renewing membership'],
  ['amex-business-platinum:dell-annual', 'amex-business-platinum', 'Dell Credit', 150, 'annual', ['dell.com'], 'Direct US Dell; enroll'],
  ['amex-business-platinum:dell-bonus-annual', 'amex-business-platinum', 'Dell Bonus Credit', 1000, 'annual', ['dell.com'], 'After $5k US Dell spend'],
  ['amex-business-platinum:chatgpt-annual', 'amex-business-platinum', 'ChatGPT Business', 300, 'annual', ['openai.com', 'chatgpt.com'], '2+ seats in 1 txn; enroll'],
  ['amex-business-platinum:adobe-annual', 'amex-business-platinum', 'Adobe Credit', 250, 'annual', ['adobe.com'], 'After $600 US Adobe spend'],
  ['amex-business-platinum:indeed-quarterly', 'amex-business-platinum', 'Indeed Credit', 90, 'quarterly', ['indeed.com'], 'Enrollment required'],
  ['amex-business-platinum:wireless-monthly', 'amex-business-platinum', 'Wireless Credit', 10, 'monthly', D_NONE, 'US wireless carrier; enroll'],
  ['amex-business-platinum:zo-annual', 'amex-business-platinum', 'Amex ZO Credit', 500, 'annual', D_NONE, 'ZO Membership bookings'],
  ['amex-business-platinum:one-ap-annual', 'amex-business-platinum', 'Amex One AP Credit', 2400, 'annual', D_NONE, 'After $250k annual spend'],

  ['american-express-business-gold-card:flex-monthly', 'american-express-business-gold-card', 'Flexible Business', 20, 'monthly', ['grubhub.com', 'staples.com', 'officedepot.com', 'ups.com'], 'Grubhub/office/UPS; enroll'],
  ['american-express-business-gold-card:chatgpt-annual', 'american-express-business-gold-card', 'ChatGPT Business', 300, 'annual', ['openai.com', 'chatgpt.com'], '2+ seats in 1 txn; enroll'],
  ['american-express-business-gold-card:squarespace-annual', 'american-express-business-gold-card', 'Squarespace Credit', 150, 'annual', ['squarespace.com'], 'Enrollment required'],
  ['american-express-business-gold-card:walmart-plus-monthly', 'american-express-business-gold-card', 'Walmart+ Credit', 12.95, 'monthly', D_WALMART, 'Enrollment required'],

  ['citi-strata-premier-card:hotel-annual', 'citi-strata-premier-card', 'Annual Hotel Benefit', 100, 'annual', ['cititravel.com', 'citi.com'], '$100 off $500+ Citi Travel'],
  ['bank-of-america-premium-rewards:airline-annual', 'bank-of-america-premium-rewards', 'Airline Incidental', 100, 'annual', D_AIRLINES, 'US domestic airline fees'],
  ['bank-of-america-premium-rewards-elite:airline-annual', 'bank-of-america-premium-rewards-elite', 'Airline Incidental', 300, 'annual', D_AIRLINES, 'Upgrades, bags & lounges'],
  ['bank-of-america-premium-rewards-elite:lifestyle-annual', 'bank-of-america-premium-rewards-elite', 'Lifestyle Credit', 150, 'annual', D_MEAL_DELIVERY, 'Streaming, delivery & rides'],
  ['wells-fargo-autograph-journey:airline-annual', 'wells-fargo-autograph-journey', 'Airline Credit', 50, 'annual', D_AIRLINES, 'First $50+ airline purchase'],
  ['us-bank-altitude-reserve-visa-infinite:travel-annual', 'us-bank-altitude-reserve-visa-infinite', 'Travel Center Credit', 325, 'annual', ['usbank.com'], 'U.S. Bank Travel Center'],
  ['us-bank-altitude-go-visa-signature-card:streaming-annual', 'us-bank-altitude-go-visa-signature-card', 'Streaming Credit', 15, 'annual', D_NONE, 'After 11 consecutive months'],

  ['sofi-unlimited-2-percent-credit-card:peacock-monthly', 'sofi-unlimited-2-percent-credit-card', 'Peacock Credit', 3, 'monthly', ['peacocktv.com'], 'World Elite MC perk'],
  ['sofi-unlimited-2-percent-credit-card:transit-monthly', 'sofi-unlimited-2-percent-credit-card', 'Transit Credit', 2.5, 'monthly', D_NONE, '$10+ contactless transit'],
  ['sofi-unlimited-2-percent-credit-card:lyft-monthly', 'sofi-unlimited-2-percent-credit-card', 'Lyft Credit', 5, 'monthly', D_LYFT, '3 qualifying US rides/mo'],
  ['sofi-unlimited-2-percent-credit-card:instacart-monthly', 'sofi-unlimited-2-percent-credit-card', 'Instacart Credit', 10, 'monthly', D_INSTACART, '2nd order/mo w/ Instacart+'],
];

export const STATEMENT_CREDITS_CATALOG: readonly StatementCredit[] = RAW_CREDITS.map(
  ([id, templateId, name, amountUsd, cadence, merchantDomains, note]): StatementCredit => ({
    id,
    templateId,
    name,
    amountUsd,
    cadence,
    merchantDomains: [...merchantDomains],
    ...(note ? { note } : {}),
  }),
);

const CREDITS_BY_TEMPLATE = new Map<string, StatementCredit[]>();
for (const credit of STATEMENT_CREDITS_CATALOG) {
  const existing = CREDITS_BY_TEMPLATE.get(credit.templateId);
  if (existing) existing.push(credit);
  else CREDITS_BY_TEMPLATE.set(credit.templateId, [credit]);
}

// Safe normalized nickname aliases for legacy wallets created before `templateId` was persisted.
const NICKNAME_TEMPLATE_ALIASES: Readonly<Record<string, string>> = {
  'amex gold': 'amex-gold',
  'american express gold': 'amex-gold',
  'american express gold card': 'amex-gold',
  'amex platinum': 'amex-platinum',
  'amex plat': 'amex-platinum',
  'american express platinum': 'amex-platinum',
  'the platinum card': 'amex-platinum',
  'chase sapphire reserve': 'chase-sapphire-reserve',
  csr: 'chase-sapphire-reserve',
  'chase sapphire preferred': 'chase-sapphire-preferred',
  csp: 'chase-sapphire-preferred',
  'capital one venture x': 'capital-one-venture-x',
  'venture x': 'capital-one-venture-x',
  'amex blue cash preferred': 'amex-blue-cash-preferred',
  bcp: 'amex-blue-cash-preferred',
  'amex blue cash everyday': 'amex-blue-cash-everyday',
  bce: 'amex-blue-cash-everyday',
  'hilton honors amex aspire': 'hilton-honors-american-express-aspire-card',
  'hilton aspire': 'hilton-honors-american-express-aspire-card',
  'hilton honors amex surpass': 'hilton-honors-american-express-surpass-card',
  'hilton surpass': 'hilton-honors-american-express-surpass-card',
  'marriott bonvoy brilliant amex': 'marriott-bonvoy-brilliant-american-express-card',
  'marriott brilliant': 'marriott-bonvoy-brilliant-american-express-card',
  'delta skymiles reserve amex': 'delta-skymiles-reserve-american-express-card',
  'delta reserve': 'delta-skymiles-reserve-american-express-card',
  'delta skymiles platinum amex': 'delta-skymiles-platinum-american-express-card',
  'delta platinum': 'delta-skymiles-platinum-american-express-card',
  'delta skymiles gold amex': 'delta-skymiles-gold-american-express-card',
  'delta gold': 'delta-skymiles-gold-american-express-card',
  'united quest card': 'united-quest-card',
  'united club card': 'united-club-infinite-card',
  'united club infinite': 'united-club-infinite-card',
  'united explorer card': 'united-explorer-card',
  'amex business platinum': 'amex-business-platinum',
  'amex business gold': 'american-express-business-gold-card',
  'world of hyatt card': 'world-of-hyatt-credit-card',
  'ihg one rewards premier': 'ihg-one-rewards-premier-credit-card',
  'southwest rapid rewards priority': 'southwest-rapid-rewards-priority-credit-card',
  'citi strata premier': 'citi-strata-premier-card',
  'amex green': 'american-express-classic-green-card',
  'ritz-carlton card': 'chase-ritz-carlton-credit-card',
};

const normName = (raw: string): string =>
  raw.trim().toLowerCase().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, ' ');

function resolveCreditTemplateId(card: Pick<Card, 'id' | 'templateId' | 'nickname'>): string | null {
  if (typeof card.templateId === 'string') {
    const slug = card.templateId.trim().toLowerCase();
    if (slug && CREDITS_BY_TEMPLATE.has(slug)) return slug;
  }
  const idLower = card.id.trim().toLowerCase();
  if (CREDITS_BY_TEMPLATE.has(idLower)) return idLower;
  if (idLower.startsWith('card-')) {
    const slug = idLower.slice(5).replace(/-[0-9a-z]+-[0-9a-z]+$/, '');
    if (CREDITS_BY_TEMPLATE.has(slug)) return slug;
  }
  const alias = NICKNAME_TEMPLATE_ALIASES[normName(card.nickname)];
  return alias && CREDITS_BY_TEMPLATE.has(alias) ? alias : null;
}

export const statementCreditUsageKey = (cardId: string, creditId: string, periodKey: string): string =>
  `${cardId}::${creditId}::${periodKey}`;

export function getCreditPeriodKey(cadence: CreditCadence, asOfIsoDate: string): string {
  if (!isCalendarDate(asOfIsoDate)) return '';
  const year = asOfIsoDate.slice(0, 4);
  const month = Number(asOfIsoDate.slice(5, 7));
  if (cadence === 'monthly') return `${year}-${asOfIsoDate.slice(5, 7)}`;
  if (cadence === 'quarterly') return `${year}-Q${Math.floor((month - 1) / 3) + 1}`;
  if (cadence === 'semiannual') return `${year}-H${month <= 6 ? 1 : 2}`;
  return year;
}

function periodEndIsoDate(cadence: CreditCadence, asOfIsoDate: string): string | null {
  if (!isCalendarDate(asOfIsoDate)) return null;
  const year = Number(asOfIsoDate.slice(0, 4));
  const month = Number(asOfIsoDate.slice(5, 7));
  if (cadence === 'monthly') {
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${asOfIsoDate.slice(0, 4)}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }
  if (cadence === 'quarterly') {
    const q = Math.floor((month - 1) / 3) + 1;
    const endMd = q === 1 ? '03-31' : q === 2 ? '06-30' : q === 3 ? '09-30' : '12-31';
    return `${asOfIsoDate.slice(0, 4)}-${endMd}`;
  }
  if (cadence === 'semiannual') {
    return `${asOfIsoDate.slice(0, 4)}-${month <= 6 ? '06-30' : '12-31'}`;
  }
  return `${asOfIsoDate.slice(0, 4)}-12-31`;
}

export function getDaysRemainingInPeriod(cadence: CreditCadence, asOfIsoDate: string): number {
  const endIso = periodEndIsoDate(cadence, asOfIsoDate);
  if (!endIso) return 0;
  return Math.max(0, daysBetween(asOfIsoDate, endIso));
}

function periodsPerYear(cadence: CreditCadence): number {
  if (cadence === 'monthly') return 12;
  if (cadence === 'quarterly') return 4;
  if (cadence === 'semiannual') return 2;
  return 1;
}

const hostMatchesDomain = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

const minorToUsd = (minor: number): number => minor / 100;

/**
 * Evaluates all recurring statement credits belonging to active (non-demo, non-disabled) cards
 * in the user's wallet for `asOfIsoDate`, computing expiration countdowns, optional current-site
 * matches, and exact integer-cent annual payback / remaining period totals.
 */
export function evaluateWalletStatementCredits(
  cards: readonly Card[],
  usedCreditMap: Readonly<Record<string, boolean>>,
  asOfIsoDate: string,
  hostname?: string,
): WalletStatementCreditsSummary {
  const host = hostname ? withoutWww(hostname.trim()).toLowerCase() : '';
  const items: StatementCreditEvaluation[] = [];
  let totalAnnualMinor = 0;
  let usedMinor = 0;
  let remainingMinor = 0;
  let expiringSoonCount = 0;

  for (const card of cards) {
    if (card.comparisonEnabled === false || card.demo === true) continue;
    const templateId = resolveCreditTemplateId(card);
    if (!templateId) continue;
    const credits = CREDITS_BY_TEMPLATE.get(templateId);
    if (!credits) continue;

    for (const credit of credits) {
      const periodKey = getCreditPeriodKey(credit.cadence, asOfIsoDate);
      const daysLeft = getDaysRemainingInPeriod(credit.cadence, asOfIsoDate);
      const used = Boolean(usedCreditMap[statementCreditUsageKey(card.id, credit.id, periodKey)]);
      const matchesCurrentSite = !!host && credit.merchantDomains.some((d) => hostMatchesDomain(host, d));
      const expiringSoon = daysLeft <= 10 && !used;
      const amountMinor = Math.round(credit.amountUsd * 100);

      totalAnnualMinor += amountMinor * periodsPerYear(credit.cadence);
      if (used) usedMinor += amountMinor;
      else remainingMinor += amountMinor;
      if (expiringSoon) expiringSoonCount += 1;

      items.push({
        credit,
        cardId: card.id,
        cardNickname: card.nickname,
        periodKey,
        daysLeft,
        used,
        matchesCurrentSite,
        expiringSoon,
      });
    }
  }

  items.sort((a, b) =>
    Number(b.matchesCurrentSite) - Number(a.matchesCurrentSite)
    || Number(a.used) - Number(b.used)
    || Number(b.expiringSoon) - Number(a.expiringSoon)
    || a.daysLeft - b.daysLeft
    || b.credit.amountUsd - a.credit.amountUsd
    || a.credit.id.localeCompare(b.credit.id)
    || a.cardId.localeCompare(b.cardId),
  );

  return {
    items,
    totalAnnualPotentialUsd: minorToUsd(totalAnnualMinor),
    usedThisPeriodUsd: minorToUsd(usedMinor),
    remainingThisPeriodUsd: minorToUsd(remainingMinor),
    expiringSoonCount,
    matchingSiteCredits: items.filter((item) => item.matchesCurrentSite),
  };
}
