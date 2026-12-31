import { withoutWww } from './merchant-host';
import { CATEGORIES, type Category } from './reward-calculations';

export const EXTENDED_MERCHANT_COUNT = 539;
export const NO_APPLE_PAY_HOST_COUNT = 130;

// Order matches CATEGORIES; leading '!' marks applePayOnline="no"; bare stems imply '.com'.
const RAW_BY_CATEGORY: readonly string[] = ["chichasanchen culvers haidilao in-n-out kurasushi mollytea raisingcanes|85cbakerycafe applebees arbys baskinrobbins bk blazepizza bluebottlecoffee bonchon buffalowildwings cariboucoffee cava cheesecakefactory chick-fil-a chilis chopt chownow crumblcookies dairyqueen diginn dintaifungusa doordash dunkindonuts dutchbros exploretock firehousesubs fiveguys giordanos gongchausa grubhub gyu-kaku halalguys heytea insomniacookies jackinthebox jamba jerseymikes jimmyjohns kfc littlecaesars longhornsteakhouse loumalnatis mendocinofarms modpizza moes nandosperiperi noodles olivegarden opentable order.online outback pandaexpress papajohns parisbaguette peets pfchangs philzcoffee pizzahut popeyes portillos postmates potbelly qdoba redlobster resy seamless shakeshack slicelife smoothieking sonicdrivein subway tacobell tendergreens texasroadhouse toasttab touslesjours trycaviar ubereats wendys whataburger wingstop zaxbys", "riteaid", "99ranch mitsuwa wincofoods|centralmarket erewhon freshdirect frysfood giantfood gopuff groceryoutlet hannaford harristeeter hmart hungryroot hy-vee imperfectfoods instacart jewelosco kingsoopers lidl marianos misfitsmarket qfc ralphs sayweee shipt smithsfoodanddrug staterbros stopandshop thrivemarket vons wegmans", "bart.gov bayareafastrak.org carnival celebritycruises disneycruise.disney.go.com ezpassny mbta ncl princess prioritypass royalcaribbean transitchicago ttp.dhs.gov|aa accor agoda airbnb airfrance.us alamo allegiantair amtrak aveloair avis bestwestern breezeairways budget caesars cathaypacific choicehotels clearme clippercard emirates enterprise evaair flixbus fourseasons getyourguide gobrightline greyhound hawaiianairlines hertz hopper hotwire iberia ihg jal.co.jp kayak klm.us klook koreanair loewshotels lyft mgmresorts mta.info nationalcar omnihotels orbitz parkwhiz qatarairways singaporeair sixt southwest spirit spothero travelocity trip turo uber ventrachicago viator virginatlantic wmata wyndhamhotels zipair.net zipcar", "amextravel cititravel travel.capitalone.com|", "buc-ees marathonpetroleum tesla|7-eleven blinkcharging bp chargepoint chevron circlek conoco electrifyamerica evgo exxon getupside loves mobil phillips66 pilotflyingj quiktrip racetrac shell.us valero", "bambulab daiso dell hobbylobby hp lenovo menards microcenter miniso monoprice prusa3d rh|1800contacts 1800flowers abercrombie academy acehardware adidas adorama ae aliexpress allbirds aloyoga anker anthropologie apple arcteryx awaytravel backcountry bananarepublic.gap.com barnesandnoble basspro bathandbodyworks bellroy bhphotovideo birkenstock bloomingdales bombas bonobos bookshop.org bose bouqs breville brooklinen brooksbrothers cabelas carhartt casper cb2 coach columbia corsair cos crateandbarrel crocs depop dickssportinggoods dsw dyson eddiebauer ediblearrangements everlane evo express eyebuydirect fanatics farfetch footlocker framebridge freepeople gamestop gap glassesusa glossier gnc goat guitarcenter gymshark harryanddavid hm hoka hollisterco hydroflask iherb ikea jcpenney jcrew katespade kohls landsend lego levi llbean logitech lowes lululemon macys madewell mango marshalls mercari michaels microsoft mlbshop monos muji.us neimanmarcus net-a-porter newbalance newegg nflshop nintendo nordstromrack officedepot oldnavy.gap.com on-running patagonia peakdesign petco petsmart poshmark potterybarn purple ralphlauren razer redbubble reformation rei revolve ridge rimowa saksfifthavenue samsonite samsung sephora sharkclean shutterfly sierra skims society6 sonos ssense stanley1913 staples stockx store.nba.com sweetwater temu thenorthface therealreal timberland tjmaxx toryburch tumi ugg ulta uncommongoods uniqlo urbanoutfitters victoriassecret vitaminshoppe vitamix vuoriclothing warbyparker westelm williams-sonoma yeti zappos zara zennioptical", "1password adobe allstate alto anthropic audible aws.amazon.com azure.microsoft.com barrys biltrewards blueapron canva capsule chatgpt classpass claude.ai cloud.google.com cloudflare cookunity coursera.org crunchyroll cursor digitalocean dropbox duolingo elevenlabs.io equinox extraspace factor75 fi.google.com figma geico github goodrx grammarly hellofresh homechef icloud irs.gov labcorp lemonade libertymutual lifetime.life linear.app masterclass medium midjourney mintmobile music.apple.com netflix netlify notion.so openai orangetheory overleaf payusatax perplexity.ai planetfitness plastiq printful progressive proton.me publicstorage questdiagnostics runwayml siriusxm skillshare slack soul-cycle spotify starlink statefarm steampowered store.playstation.com supabase tv.apple.com udemy usmobile vercel visible wawa xbox yamibuy zocdoc zoom.us|att axs bevmo bjs cash.app cinemark comed coned containerstore costco cox dhl dice.fm disneyland.disney.go.com disneyplus disneyworld.disney.go.com drafthouse duke-energy economist espn eventbrite fedex forhers fredmeyer goldbelly hims hrblock hulu max meijer nytimes onepeloton paramountplus patreon paypal peacocktv peoplesgasdelivery pge ro.co samsclub sce sheetz sixflags smartandfinal spectrum substack t-mobile theatlantic totalwine turbotax.intuit.com twitch.tv uhaul universalorlando ups usaa usps venmo verizon vistaprint washingtonpost wsj xfinity youtube"];
// Curated domains (not repeated above) that also report applePayOnline="no".
const EXTRA_NO_APPLE_PAY = "amazon traderjoes travel.chase.com walmart";

const decodeDomain = (t: string): string => (t.includes('.') ? t : `${t}.com`);

let catMap: Map<string, Category> | null = null;
let noAp: Set<string> | null = null;

function ensureMaps() {
  if (!catMap) {
    catMap = new Map<string, Category>();
    noAp = new Set<string>();
    for (let i = 0; i < RAW_BY_CATEGORY.length; i++) {
      const cat = CATEGORIES[i]!;
      const raw = RAW_BY_CATEGORY[i];
      if (!raw) continue;
      const [noList, yesList = ''] = raw.includes('|') ? raw.split('|') : ['', raw];
      for (const t of noList ? noList.split(' ') : []) {
        const d = decodeDomain(t);
        catMap.set(d, cat);
        noAp.add(d);
      }
      for (const t of yesList ? yesList.split(' ') : []) {
        catMap.set(decodeDomain(t), cat);
      }
    }
    for (const t of EXTRA_NO_APPLE_PAY.split(' ')) {
      if (t) noAp.add(decodeDomain(t));
    }
  }
  return { catMap, noAp: noAp! };
}

function matchDomain<T>(hostname: string, lookup: (d: string) => T | undefined): T | undefined {
  const host = withoutWww(hostname).toLowerCase();
  if (!/^[a-z\d-]+(?:\.[a-z\d-]+)+$/.test(host)) return undefined;
  const direct = lookup(host);
  if (direct !== undefined) return direct;
  let dot = host.indexOf('.');
  while (dot > 0) {
    const parent = host.slice(dot + 1);
    if (!parent.includes('.')) break;
    const hit = lookup(parent);
    if (hit !== undefined) return hit;
    dot = host.indexOf('.', dot + 1);
  }
  return undefined;
}

export type ExtendedMerchantLookup = { category?: Category; applePayOnlineNo: boolean };

export function lookupExtendedMerchant(hostname: string): ExtendedMerchantLookup {
  const { catMap: m, noAp: s } = ensureMaps();
  const category = matchDomain(hostname, (d) => m.get(d));
  const applePayOnlineNo = matchDomain(hostname, (d) => (s.has(d) ? true : undefined)) === true;
  return { ...(category ? { category } : {}), applePayOnlineNo };
}

export function isExtendedApplePayUnavailable(hostname: string): boolean {
  const { noAp: s } = ensureMaps();
  return matchDomain(hostname, (d) => (s.has(d) ? true : undefined)) === true;
}
