import { CATEGORIES, type BrandRate, type Card, type Category, type Rates } from './reward-calculations';
import {
  createCardFromTemplateData,
  STARTER_CARD_TEMPLATES,
  type CardFamily,
  type CardNetwork,
  type StarterCardTemplate,
} from './starter-cards';

export const EXTENDED_CARD_COUNT = 70;

const ISSUERS: readonly string[] = ["American Express", "Bank of America", "Barclays", "Capital One", "Chase", "Citi", "Discover", "Other", "Target", "U.S. Bank", "Wells Fargo"];
const ISSUER_URLS: readonly string[] = ["https://www.americanexpress.com/us/credit-cards/", "https://www.bankofamerica.com/credit-cards/", "https://cards.barclaycardus.com/", "https://www.capitalone.com/credit-cards/", "https://creditcards.chase.com/", "https://www.citi.com/credit-cards/", "https://www.discover.com/credit-cards/", "https://www.consumerfinance.gov/credit-cards/", "https://www.target.com/circlecard", "https://www.usbank.com/credit-cards/", "https://creditcards.wellsfargo.com/"];
const NET_MAP: Record<string, CardNetwork> = { v: 'visa', m: 'mastercard', a: 'amex', d: 'discover', u: 'unknown' };
const FAM_MAP: Record<string, CardFamily> = { h: 'hotel', a: 'airline', b: 'business', c: 'cashback', f: 'flexible_points', r: 'retail' };
const CAT_MAP: Record<string, Category> = {
  D: 'Dining', R: 'Drugstores', G: 'Groceries', T: 'Travel',
  P: 'Chase Travel', S: 'Gas', O: 'Online shopping', X: 'Other',
};

const decodeDomain = (t: string): string => (t.includes('.') ? t : `${t}.com`);
const fillRates = (base: number, overrides: Rates): Rates =>
  Object.fromEntries(CATEGORIES.map((c) => [c, overrides[c] ?? base]));

// id|issuerIdx|nickname|net|fam|cpp|flat|rates|brandRates|note
const TOK_KEYS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP";
const TOKENS = "american-express-^|Marriott Bonvoy^card|^ewards^usiness^-visa-signature^ Airlines=^marriott-bonvoy-b^-credit-^ Card|^dvantage^outhwest^nited^|a|1.3|1|^0|Hilton Honors Amex^-world-elite-master^0|Delta SkyMiles ^|1.5|^=marriott^ Amex|a|a|1.2|1|^|Delta Air Lines=delta=^bank-of-america-^Lyft=lyft=^9|U.S. Bank ^|Hilton=hilton=^delta-skymiles-^hilton-honors-^|h|0.^nlimited^us-bank-altitude-^yndham^otels^latinum^0|Amex ^4|Chase ^|v|f|1^|Capital One ^|a|1.4|1|^|c||1^ Credit^remier^acation^; edit category rates ^;Peloton=onepeloton=^|D3,G3,S^ Visa^chase-ink-b^|1|BofA ^capital-one-venture^irways^ eligible ^ravel".split("^");
const RAW_EXTENDED_CARDS = "world-of-hyatt~8~24|World of Hyatt~D~9v|h|1.7|1|D2|Hyatt=hyatt=4~H5\nworld-of-hyatt-b~4~8~24|World of Hyatt B~4~9v|b|1.7|1||Hyatt=hyatt=4\n~q~0~2~e|a~r5|3|D5,G5,S5~o7\n~q~0surpass-~2~e Surpass|a~r5|3|D6,G6,S6,O4~o12\n~q~0aspire-~2~e Aspire|a~r5|3|D7~o14\n~q~0b~4-~2~e B~4|a|b|0.5|3|~o12\n~7oundless~8~24~1 Boundless|v~r7|2~I3~1~i=6\n~7old~8~24~1 Bold|v~r7|1|G2~1~i=3;DoorDash=doordash=2;Caviar=trycaviar=2;Uber Eats=ubereats=2;Postmates=postmates=2;Grubhub=grubhub=2;Seamless=seamless=2;Delivery.com=delivery=2\n~7ountiful~8~24~1 Bountiful|v~r7|2|D4,G4~1~i=6\n~7evy-~0~20~1 Bevy Amex|a~r7|2|D4,G4~1~i=6\n~7rilliant-~0~20~1 Brilliant Amex|a~r7|2|D3~1~i=6\n~7~4-~0~20~1 B~4 Amex|a|b|0.7|2|D4,S4~1~i=6\nchase-ritz-carlton~8~2~yRitz-Carlton~9v~r7|2|D3~1~i,ritzcarlton=6\nihg-one-r~3-p~E~8~24|IHG One R~3 P~E|m~r5|3|D5,G5,S5,T5|IHG H~v & Resorts=ihg=10\nihg-one-r~3~8~24|IHG One R~3 T~Per|m~r5|2~I3|IHG H~v & Resorts=ihg=5\nw~u-r~3-earner-plus-~22|W~u R~3 Earner Plus|v~r9|1|D4,G4,S4,T4|H~v by W~u=w~uh~v=6;W~u V~F Clubs=clubw~u.w~udestinations.com,worldmark.w~udestinations.com,margaritavillev~Fclub,shellv~Fsclub=4\nchoice-privileges-select-master~210|Choice Privileges Select|m~r6|1|G5,S5|Choice H~v=choiceh~v=10\nu~c-explorer-~24|U~c Explorer~9v~dD2|U~c~6u~c=3;U~c Card Events=u~ccardevents=3\nu~c-quest-~24|U~c Quest~9v~dD2,T2,P5|U~c~6u~c=4\nu~c-club-infinite-~24|U~c Club~9v~dD2,T2|U~c~6u~c=5;Renowned H~v and Resorts=renownedh~v=5;U~c Card Events=u~ccardevents=5\nu~c-gateway-~24|U~c Gateway~9v~dS2|U~c~6u~c=2\n~pblue-~0~2~gBlue~jD2|Delta=delta=2\n~pgold-~0~2~gGold~jD2,G2~k2\n~pp~w-~0~2~gP~w~jD2,G2~k3\n~preserve-~0~2~gReserve~j~k3\nciti-aa~a-p~w-select~f~25|Citi / AA~a P~w Select|m~BD2,S2|American~6aa=2\nciti-aa~a-executive-world-legend-master~25|Citi / AA~a Executive|m~B|American~6aa=4;AA~a H~v=aa~ah~v=12;AA~a Cars=aa~acars=12\naa~a-aviator-red~f~22|AA~a Aviator Red Master~2m~B|American~6aa=2\ns~b-rapid-r~3-plus~8~24|S~b Rapid R~3 Plus|v~dG2,S2|S~b~6s~b=2;~m2\ns~b-rapid-r~3-p~E~8~24|S~b Rapid R~3 P~E|v~dD2,G2|S~b~6s~b=3\ns~b-rapid-r~3-priority~8~24|S~b Rapid R~3 Priority|v~dD2,S2|S~b~6s~b=4;~m5\natmos-r~3-ascent~5|1|Atmos R~3 Ascent (Alaska)|v~BS2|Alaska~6alaskaair=3;Hawaiian~6hawaiianairlines=3\njetblue-plus-~22|JetBlue Plus~9m~dD2,G2|JetBlue=jetblue=6;JetBlue V~Fs=jetbluev~Fs=6;TrueBlue T~P=truebluet~P=6\nair-canada-aeroplan-~24|Air Canada Aeroplan~9m|a~h1~I2,T3|Air Canada=aircanada=3\nbritish-a~N~5-~24|British A~N~J Signature|v~d|British A~N=britisha~N,ba=3;Aer Lingus=aerlingus=3;Iberia=iberia=3;LEVEL=flylevel=3\nair-france-klm~f~21|Air France KLM Master~2m|a|1.3~hD3|Air France / KLM=airfrance,airfrance.us,klm,klm.us,aerolineas,aeromexico,aireuropa,china-airlines,ceair,delta,garuda-indonesia,kenya-a~N,koreanair,mea.com.lb,saudia,flysas,tarom.ro,vietnamairlines,virginatlantic,xiamenair=3\n~K~4-cash|~yInk B~4 Cash|v|b||1|D2,S2|~m5\n~K~4-u~s|~yInk B~4 U~s|v|b|~h|~m5\n~K~4-preferred|~yInk B~4 Preferred|v|b~h1|T3|~m5\nchase-freedom-rise|~yFreedom Rise~D~9v|c|~h|~m2\n~0classic-green-~2~xGreen~9a|f~h1|D3,T3\namex-b~4-p~w|~xB~4 P~w|a|b~h1|P5\n~0b~4-gold-~2~xB~4 Gold|a|b~h1|P3\namex-blue-b~4-plus|~xBlue B~4 Plus|a|b~h1|P2\n~0cash-magnet-~2~xCash Magnet|a~C.5\n~M-r~3|3~AVenture R~3~D~9d|f~h2|P5~AEntertainment=entertainment.capitalone.com=5\n~Mone-r~3|3~AVentureOne R~3~D~9d|f~h1.25|P5\nciti-strata-p~E-~25|Citi Strata P~E~9m|f~h1~I3,P10\nciti-r~3-plus-~25|Citi R~3+~9m|f~h1|G2,S2\n~lu~s-cash-r~3~LU~s Cash R~3|v~C.5\n~lt~P-r~3~LT~P R~3~z~hP3\n~lpremium-r~3~LPremium R~3~z~hD2,T2\n~lpremium-r~3-elite~LPremium R~3 Elite~z~hD2,T2\nwells-fargo-autograph-journey|10|Wells Fargo Autograph Journey~z|1|D3,T3\nwells-fargo-attune~f~210|Wells Fargo Attune|m~C\n~treserve-visa-infinite|~nAltitude Reserve~z|1|T3,P5\n~tconnect~5|~nAltitude Connect~z|1|D2,G2,S4,T4,P5\n~tgo~5-~2~nAltitude Go~z|1|D4,G2,S2\nus-bank-cash-plus~5|~nCash+|v~C|P5\nus-bank-smartly~5-~2~nSmartly~J|v|c||2|P6\nrobinhood-gold-~27|Robinhood Gold~9v|c|1|3\nfidelity-r~3~5-~27|Fidelity R~3~J Signature|v|c|1|2\nsofi-u~s-2-percent~8~27|SoFi U~s 2%|m|c|1|2|P3\nvenmo~8~27|Venmo~D~9v~C|||3% on your top~Ospend category, 2% on next, 1% other~Gto match your spend.\naaa-daily-a~a~5|7|AAA Daily A~a~J|v~C|G5,S3,R3|AAA=aaa=3\ndiscover-it-chrome|6|Discover it Chrome|d~C|D2,S2\nmy-best-buy-visa-~25|My Best Buy~J~9v|r||1||Best Buy=bestbuy=5|5% back at Best Buy, 1% elsewhere~Gif~J Gold.\ntarget-circle-~28|Target Circle~9m|r||1||Target=target=5|5% at Target & Target.com; 2% dining & gas and 1% elsewhere on Mastercard.\ncostco-anywhere-visa|5|Costco Anywhere~J|v~C|D3,T3,S4|Costco=costco=2|4%~Ogas/EV (5% Costco gas up to $7k/yr), 3% dining & t~P, 2% Costco, 1% other.\namex-blue-b~4-cash|~xBlue B~4 Cash|a|b||2|||2% cash back on~Opurchases up to $50,000/yr, then 1%.";

let cachedExtended: readonly StarterCardTemplate[] | null = null;
let cachedAll: readonly StarterCardTemplate[] | null = null;

function parseExtendedCards(): readonly StarterCardTemplate[] {
  return RAW_EXTENDED_CARDS.replace(/~([0-9a-zA-Z])/g, (_, k) => TOKENS[TOK_KEYS.indexOf(k)]!).split('\n').map((line): StarterCardTemplate => {
    const cols = line.split('|');
    const id = cols[0]!;
    const issIdx = Number(cols[1]!);
    const issuer = ISSUERS[issIdx]!;
    const nickname = cols[2]!;
    const network = NET_MAP[cols[3]!] ?? 'unknown';
    const family = FAM_MAP[cols[4]!] ?? 'cashback';
    const cpp = cols[5] ? Number(cols[5]) : 0;
    const flat = Number(cols[6]!);
    const ratesCol = cols[7] ?? '';
    const brandCol = cols[8] ?? '';
    const note = cols[9] || undefined;

    const overrides: Rates = {};
    let hasOverrides = false;
    if (ratesCol) {
      for (const token of ratesCol.split(',')) {
        const cat = CAT_MAP[token[0]!];
        const val = Number(token.slice(1));
        if (cat && Number.isFinite(val)) {
          overrides[cat] = val;
          hasOverrides = true;
        }
      }
    }

    const brandRates: BrandRate[] = [];
    if (brandCol) {
      for (const item of brandCol.split(';')) {
        const [brandName, domsStr, rateStr] = item.split('=');
        if (!brandName || !domsStr || !rateStr) continue;
        const rate = Number(rateStr);
        const domains = domsStr.split(',').filter(Boolean).map(decodeDomain);
        if (domains.length > 0 && Number.isFinite(rate) && rate > 0) {
          brandRates.push({ brandName, domains, rate });
        }
      }
    }

    return {
      id,
      issuer,
      nickname,
      network,
      family,
      rewardUnit: cpp > 0 ? 'points' : 'cash-percent',
      ...(cpp > 0 ? { centsPerPoint: cpp } : {}),
      rateBasis: hasOverrides ? 'category' : 'flat',
      ...(hasOverrides ? {} : { flatRate: flat }),
      rates: hasOverrides ? fillRates(flat, overrides) : {},
      sourceUrl: ISSUER_URLS[issIdx]!,
      ...(note ? { note } : {}),
      ...(brandRates.length > 0 ? { brandRates } : {}),
    };
  });
}

export function getExtendedCardTemplates(): readonly StarterCardTemplate[] {
  if (!cachedExtended) cachedExtended = parseExtendedCards();
  return cachedExtended;
}

export function getAllCardTemplates(): readonly StarterCardTemplate[] {
  if (!cachedAll) cachedAll = [...STARTER_CARD_TEMPLATES, ...getExtendedCardTemplates()];
  return cachedAll;
}

export function findCardTemplate(templateId: string): StarterCardTemplate | undefined {
  return getAllCardTemplates().find((t) => t.id === templateId);
}

export function createCardFromAnyTemplate(
  templateId: string,
  todayIso = new Date().toISOString().slice(0, 10),
): Card {
  const tpl = findCardTemplate(templateId);
  if (!tpl) throw new Error(`Unknown card template: ${templateId}`);
  return createCardFromTemplateData(tpl, todayIso);
}
