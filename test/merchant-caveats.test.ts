import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateMerchantCaveats,
  findMerchantCaveatByHost,
  MERCHANT_CAVEATS,
  searchMerchantCaveats,
  type MerchantCaveat,
} from '../src/merchant-caveats';
import { CATEGORIES, cardBaseRewardMinor, earnRateFor, type Card, type Category } from '../src/reward-calculations';
import { toRateBps } from '../src/decision-primitives';
import {
  createCardFromTemplate,
  resolveCardNetwork,
  STARTER_CARD_TEMPLATES,
} from '../src/starter-cards';

const TODAY = '2026-11-15';

// Synthetic test-only network-acceptance fixture (NOT in the active MERCHANT_CAVEATS table).
// Real merchants like Costco remain omitted from MERCHANT_CAVEATS until official source URLs are verified.
const SYNTHETIC_VISA_ONLY_CAVEAT: MerchantCaveat = {
  id: 'synthetic-visa-only-club',
  displayName: 'Synthetic Visa-Only Club',
  names: ['synthetic club', 'visa only club'],
  hosts: ['club.example'],
  channel: 'in-store',
  effects: [{ kind: 'network-acceptance', acceptedNetworks: ['visa'] }],
  message: 'Synthetic in-store test rule: only Visa cards are accepted.',
  evidenceNote: 'Synthetic fixture used only by unit tests and Swift parity vectors.',
};

function makeCardFromTemplate(templateId: string, overrides: Partial<Card> = {}): Card {
  return {
    ...createCardFromTemplate(templateId, TODAY),
    ...overrides,
  };
}

function baselineFor(card: Card, category: Category, amountMinor: number) {
  const bps = toRateBps(earnRateFor(card, category, TODAY));
  const exact = bps === null ? null : cardBaseRewardMinor(card, amountMinor, bps);
  return {
    id: card.id,
    accepted: 'yes' as const,
    lowerMinor: exact === null ? 0 : exact,
    upperMinor: exact,
  };
}

describe('StarterCardTemplate.network and resolveCardNetwork', () => {
  it('assigns 19/20 official-source-verified networks and keeps capital-one-quicksilver unknown', () => {
    const byId = new Map(STARTER_CARD_TEMPLATES.map((t) => [t.id, t]));
    assert.equal(byId.get('chase-freedom-unlimited')?.network, 'visa');
    assert.equal(byId.get('chase-freedom-flex')?.network, 'mastercard');
    assert.equal(byId.get('chase-sapphire-preferred')?.network, 'visa');
    assert.equal(byId.get('chase-sapphire-reserve')?.network, 'visa');
    assert.equal(byId.get('amex-gold')?.network, 'amex');
    assert.equal(byId.get('amex-platinum')?.network, 'amex');
    assert.equal(byId.get('amex-blue-cash-preferred')?.network, 'amex');
    assert.equal(byId.get('amex-blue-cash-everyday')?.network, 'amex');
    assert.equal(byId.get('capital-one-savor')?.network, 'mastercard');
    assert.equal(byId.get('capital-one-venture-x')?.network, 'visa');
    assert.equal(byId.get('capital-one-quicksilver')?.network, 'unknown');
    assert.equal(byId.get('citi-double-cash')?.network, 'mastercard');
    assert.equal(byId.get('citi-custom-cash')?.network, 'mastercard');
    assert.equal(byId.get('discover-it-cash-back')?.network, 'discover');
    assert.equal(byId.get('bilt-mastercard')?.network, 'mastercard');
    assert.equal(byId.get('wells-fargo-active-cash')?.network, 'visa');
    assert.equal(byId.get('wells-fargo-autograph')?.network, 'visa');
    assert.equal(byId.get('paypal-cashback-mastercard')?.network, 'mastercard');
    assert.equal(byId.get('apple-card')?.network, 'mastercard');
    assert.equal(byId.get('amazon-prime-visa')?.network, 'visa');
  });

  it('resolves templateId, legacy starter IDs, and returns unknown for custom cards', () => {
    const gold = createCardFromTemplate('amex-gold', TODAY);
    assert.equal(resolveCardNetwork(gold), 'amex');
    assert.equal(resolveCardNetwork({ id: 'card-amazon-prime-visa-ab12-1' }), 'visa');
    assert.equal(resolveCardNetwork({ id: 'my-custom-amex-gold-card' }), 'unknown');
    assert.equal(resolveCardNetwork({ id: 'custom-1', templateId: 'not-a-template' }), 'unknown');
    assert.equal(resolveCardNetwork(null), 'unknown');
  });
});

describe('MERCHANT_CAVEATS integrity and lookup', () => {
  it('contains 30 official-source-verified caveats with no raw URLs and channel-split Costco rules', () => {
    assert.equal(MERCHANT_CAVEATS.length, 30);
    const ids = new Set<string>();
    const hostChannelPairs = new Set<string>();
    for (const caveat of MERCHANT_CAVEATS) {
      assert.equal(ids.has(caveat.id), false, `duplicate id ${caveat.id}`);
      ids.add(caveat.id);
      assert.ok(caveat.hosts.length > 0, `${caveat.id} missing hosts`);
      assert.doesNotMatch(caveat.message, /https?:\/\//i, `${caveat.id} message must not embed URLs`);
      assert.doesNotMatch(caveat.evidenceNote, /https?:\/\//i, `${caveat.id} evidenceNote must not embed URLs`);
      for (const host of caveat.hosts) {
        const pair = `${host}|${caveat.channel}`;
        assert.equal(hostChannelPairs.has(pair), false, `duplicate host+channel ${pair}`);
        hostChannelPairs.add(pair);
        assert.match(host, /^[a-z\d-]+(?:\.[a-z\d-]+)+$/);
        assert.equal(host.startsWith('www.'), false);
      }
    }
    // Official-source-verified high-traffic merchants are now present.
    assert.equal(findMerchantCaveatByHost('costco.com', MERCHANT_CAVEATS, 'in-store')?.id, 'costco-warehouse');
    assert.equal(findMerchantCaveatByHost('costco.com', MERCHANT_CAVEATS, 'online')?.id, 'costco-online');
    for (const host of ['walmart.com', 'target.com', 'samsclub.com', 'bjs.com', 'amazon.com', 'doordash.com', 'ubereats.com', 'instacart.com']) {
      assert.ok(findMerchantCaveatByHost(host), `${host} must be present in MERCHANT_CAVEATS`);
    }
  });

  it('matches normalized exact hosts only and searches aliases case-insensitively', () => {
    assert.equal(findMerchantCaveatByHost('kroger.com')?.id, 'kroger');
    assert.equal(findMerchantCaveatByHost('WWW.KROGER.COM')?.id, 'kroger');
    assert.equal(findMerchantCaveatByHost('sub.kroger.com'), undefined, 'must not inherit onto unreviewed subdomain');
    assert.equal(findMerchantCaveatByHost('https://kroger.com/cart'), undefined, 'hostnames only, not full URLs');

    assert.deepEqual(searchMerchantCaveats(''), []);
    assert.equal(searchMerchantCaveats('H-E-B')[0]?.id, 'heb');
    assert.equal(searchMerchantCaveats('chase travel')[0]?.id, 'chase-travel-portal');
    assert.ok(searchMerchantCaveats('cvs').some((c) => c.id === 'cvs'));
  });
});

describe('evaluateMerchantCaveats behavioral contracts', () => {
  it('network-acceptance excludes non-accepted known networks and flags winner-affecting unknown networks', () => {
    const amexGold = makeCardFromTemplate('amex-gold', { id: 'amex-1' });
    const primeVisa = makeCardFromTemplate('amazon-prime-visa', { id: 'visa-1' });
    const customUnknown = makeCardFromTemplate('capital-one-quicksilver', { id: 'unknown-1' });
    const lowUnknown: Card = {
      id: 'unknown-low',
      nickname: 'Custom CU 1%',
      rates: { Groceries: 1, Other: 1 },
      comparisonEnabled: true,
      rewardUnit: 'cash-percent',
      rateBasis: 'flat',
      flatRate: 1,
    };
    const amount = 10_000;

    // Case 1: Amex Gold (4% -> 600¢) excluded, Visa (1% -> 100¢) ties 1% unknown card -> needs-confirmation.
    const r1 = evaluateMerchantCaveats({
      caveat: SYNTHETIC_VISA_ONLY_CAVEAT,
      candidates: [
        { card: amexGold, baseline: baselineFor(amexGold, 'Groceries', amount) },
        { card: primeVisa, baseline: baselineFor(primeVisa, 'Groceries', amount) },
        { card: lowUnknown, baseline: baselineFor(lowUnknown, 'Groceries', amount) },
      ],
      amountMinor: amount,
      baseCategory: 'Groceries',
      channel: 'in-store',
      todayIso: TODAY,
    });
    assert.equal(r1.cards.find((c) => c.id === 'amex-1')?.status, 'excluded');
    assert.equal(r1.cards.find((c) => c.id === 'amex-1')?.accepted, 'no');
    assert.equal(r1.choice.status, 'needs-confirmation', '1% unknown card ties 1% Visa so it is winner-affecting');
    assert.equal(r1.cards.find((c) => c.id === 'unknown-low')?.winnerAffecting, true);

    // Case 2: Visa (2% dining -> 200¢) beats unknown-network Quicksilver (1.5% -> 150¢), so unknown is NOT winner-affecting.
    const r2 = evaluateMerchantCaveats({
      caveat: SYNTHETIC_VISA_ONLY_CAVEAT,
      candidates: [
        { card: amexGold, baseline: baselineFor(amexGold, 'Groceries', amount) },
        { card: primeVisa, baseline: baselineFor(primeVisa, 'Dining', amount) },
        { card: customUnknown, baseline: baselineFor(customUnknown, 'Other', amount) },
      ],
      amountMinor: amount,
      baseCategory: 'Dining',
      channel: 'in-store',
      todayIso: TODAY,
    });
    assert.equal(r2.cards.find((c) => c.id === 'amex-1')?.status, 'excluded');
    assert.equal(r2.choice.status, 'recommend');
    assert.deepEqual(r2.choice.ids, ['visa-1']);
    assert.equal(r2.cards.find((c) => c.id === 'unknown-1')?.status, 'needs-confirmation');
    assert.equal(r2.cards.find((c) => c.id === 'unknown-1')?.winnerAffecting, false);

    // Case 3: Real Costco Warehouse (in-store) excludes Mastercard & Amex, recommends Visa; Costco Online allows Visa + Mastercard.
    const doubleCashMc = makeCardFromTemplate('citi-double-cash', { id: 'mc-2' });
    const costcoWarehouse = findMerchantCaveatByHost('costco.com', MERCHANT_CAVEATS, 'in-store')!;
    const costcoOnline = findMerchantCaveatByHost('costco.com', MERCHANT_CAVEATS, 'online')!;
    const cwRes = evaluateMerchantCaveats({
      caveat: costcoWarehouse,
      candidates: [
        { card: amexGold, baseline: baselineFor(amexGold, 'Groceries', amount) },
        { card: doubleCashMc, baseline: baselineFor(doubleCashMc, 'Groceries', amount) },
        { card: primeVisa, baseline: baselineFor(primeVisa, 'Groceries', amount) },
      ],
      amountMinor: amount,
      baseCategory: 'Groceries',
      channel: 'in-store',
      todayIso: TODAY,
    });
    assert.equal(cwRes.cards.find((c) => c.id === 'amex-1')?.status, 'excluded');
    assert.equal(cwRes.cards.find((c) => c.id === 'mc-2')?.status, 'excluded');
    assert.equal(cwRes.choice.status, 'recommend');
    assert.deepEqual(cwRes.choice.ids, ['visa-1']);

    const coRes = evaluateMerchantCaveats({
      caveat: costcoOnline,
      candidates: [
        { card: amexGold, baseline: baselineFor(amexGold, 'Groceries', amount) },
        { card: doubleCashMc, baseline: baselineFor(doubleCashMc, 'Other', amount) },
        { card: primeVisa, baseline: baselineFor(primeVisa, 'Other', amount) },
      ],
      amountMinor: amount,
      baseCategory: 'Other',
      channel: 'online',
      todayIso: TODAY,
    });
    assert.equal(coRes.cards.find((c) => c.id === 'amex-1')?.status, 'excluded');
    assert.equal(coRes.cards.find((c) => c.id === 'mc-2')?.status, 'eligible');
    assert.equal(coRes.choice.status, 'recommend');
    assert.deepEqual(coRes.choice.ids, ['mc-2']);

    // Case 4: In-store caveat does NOT apply when channel is explicitly 'online'.
    const r3 = evaluateMerchantCaveats({
      caveat: SYNTHETIC_VISA_ONLY_CAVEAT,
      candidates: [
        { card: amexGold, baseline: baselineFor(amexGold, 'Groceries', amount) },
        { card: primeVisa, baseline: baselineFor(primeVisa, 'Groceries', amount) },
      ],
      amountMinor: amount,
      baseCategory: 'Groceries',
      channel: 'online',
      todayIso: TODAY,
    });
    assert.equal(r3.choice.status, 'recommend');
    assert.deepEqual(r3.choice.ids, ['amex-1']);
    assert.equal(r3.warnings.length, 0);
  });

  it('category-uncertain widens/lowers interval without raising upper bound', () => {
    const kroger = findMerchantCaveatByHost('kroger.com')!;
    const amexGold = makeCardFromTemplate('amex-gold', { id: 'amex-g' }); // Groceries 4x*1.5=6%, Drugstores 1x=1.5%, Other 1x=1.5%
    const flat2 = makeCardFromTemplate('citi-double-cash', { id: 'flat-2' }); // Flat 2%
    const amount = 10_000;

    const result = evaluateMerchantCaveats({
      caveat: kroger,
      candidates: [
        { card: amexGold, baseline: baselineFor(amexGold, 'Groceries', amount) },
        { card: flat2, baseline: baselineFor(flat2, 'Groceries', amount) },
      ],
      amountMinor: amount,
      baseCategory: 'Groceries',
      todayIso: TODAY,
    });
    const goldRow = result.cards.find((c) => c.id === 'amex-g')!;
    const flatRow = result.cards.find((c) => c.id === 'flat-2')!;
    assert.equal(goldRow.lowerMinor, 150);
    assert.equal(goldRow.upperMinor, 600);
    assert.equal(flatRow.lowerMinor, 200);
    assert.equal(flatRow.upperMinor, 200);
    assert.equal(result.choice.status, 'needs-confirmation');
    assert.deepEqual(result.choice.ids.sort(), ['amex-g', 'flat-2']);
  });

  it('portal-vs-direct distinguishes portal, direct, and unspecified channel', () => {
    const portal = findMerchantCaveatByHost('travel.chase.com')!;
    const csp = makeCardFromTemplate('chase-sapphire-preferred', { id: 'csp' }); // Chase Travel 5x*1.25=6.25%, Travel 2x*1.25=2.5%
    const amount = 10_000;

    const unspecified = evaluateMerchantCaveats({
      caveat: portal,
      candidates: [{ card: csp, baseline: baselineFor(csp, 'Chase Travel', amount) }],
      amountMinor: amount,
      baseCategory: 'Chase Travel',
      todayIso: TODAY,
    });
    assert.equal(unspecified.cards[0]!.lowerMinor, 250);
    assert.equal(unspecified.cards[0]!.upperMinor, 625);

    const directOnly = evaluateMerchantCaveats({
      caveat: portal,
      candidates: [{ card: csp, baseline: baselineFor(csp, 'Chase Travel', amount) }],
      amountMinor: amount,
      baseCategory: 'Chase Travel',
      channel: 'direct',
      todayIso: TODAY,
    });
    assert.equal(directOnly.cards[0]!.lowerMinor, 250);
    assert.equal(directOnly.cards[0]!.upperMinor, 250);

    const portalOnly = evaluateMerchantCaveats({
      caveat: portal,
      candidates: [{ card: csp, baseline: baselineFor(csp, 'Chase Travel', amount) }],
      amountMinor: amount,
      baseCategory: 'Chase Travel',
      channel: 'portal',
      todayIso: TODAY,
    });
    assert.equal(portalOnly.cards[0]!.lowerMinor, 625);
    assert.equal(portalOnly.cards[0]!.upperMinor, 625);
  });
});

describe('Property test: strict monotonicity invariant across all caveats × all starter templates', () => {
  it('never raises any card upper bound or replaces a finite upper bound with null', () => {
    const allCaveats: readonly MerchantCaveat[] = [...MERCHANT_CAVEATS, SYNTHETIC_VISA_ONLY_CAVEAT];
    const wallet = STARTER_CARD_TEMPLATES.map((tpl, idx) => makeCardFromTemplate(tpl.id, { id: `tpl-${idx}-${tpl.id}` }));
    const channels = [undefined, 'in-store', 'online', 'portal', 'direct'] as const;
    const amounts = [100, 12_000, 200_000];

    let checks = 0;
    for (const caveat of allCaveats) {
      for (const baseCategory of CATEGORIES) {
        for (const amountMinor of amounts) {
          const candidates = wallet.map((card) => ({
            card,
            baseline: baselineFor(card, baseCategory, amountMinor),
          }));
          for (const channel of channels) {
            const result = evaluateMerchantCaveats({
              caveat,
              candidates,
              amountMinor,
              baseCategory,
              channel,
              todayIso: TODAY,
            });
            for (const row of result.cards) {
              checks += 1;
              if (row.baselineUpperMinor !== null) {
                assert.notEqual(row.upperMinor, null, `${caveat.id}/${row.id}: turned finite upper bound into null`);
                assert.ok(
                  row.upperMinor! <= row.baselineUpperMinor,
                  `${caveat.id}/${row.id}: upperMinor ${row.upperMinor} exceeded baseline ${row.baselineUpperMinor}`,
                );
              }
              if (row.baselineLowerMinor !== null && row.lowerMinor !== null) {
                assert.ok(
                  row.lowerMinor <= row.baselineLowerMinor,
                  `${caveat.id}/${row.id}: lowerMinor ${row.lowerMinor} exceeded baseline ${row.baselineLowerMinor}`,
                );
              }
              if (row.lowerMinor !== null && row.upperMinor !== null) {
                assert.ok(row.lowerMinor <= row.upperMinor, `${caveat.id}/${row.id}: inverted interval`);
              }
            }
          }
        }
      }
    }
    assert.ok(checks > 20_000, `expected broad coverage, checked ${checks} rows`);
  });
});
