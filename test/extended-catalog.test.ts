import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createCardFromTemplate,
  isCard,
  parseWalletStore,
  rankInstantCards,
  STARTER_CARD_TEMPLATES,
  suggestCategoryFromHost,
  type Category,
} from '../src/selection';
import {
  EXTENDED_MERCHANT_COUNT,
  isExtendedApplePayUnavailable,
  lookupExtendedMerchant,
  NO_APPLE_PAY_HOST_COUNT,
} from '../src/extended-merchants';
import {
  createCardFromAnyTemplate,
  EXTENDED_CARD_COUNT,
  findCardTemplate,
  getAllCardTemplates,
  getExtendedCardTemplates,
} from '../src/extended-cards';

const TODAY = '2026-12-23';

function resolveCuratedOrExtended(host: string): Category | undefined {
  return suggestCategoryFromHost(host) ?? lookupExtendedMerchant(host).category;
}

describe('Extended 600-merchant US lookup & guardrails (Item 92)', () => {
  it('exposes ~500+ extended domains beyond curated rules and 130 applePayOnline=no domains', () => {
    assert.ok(EXTENDED_MERCHANT_COUNT >= 500, `expected >=500 extended domains, got ${EXTENDED_MERCHANT_COUNT}`);
    assert.ok(NO_APPLE_PAY_HOST_COUNT >= 100, `expected >=100 no-Apple-Pay domains, got ${NO_APPLE_PAY_HOST_COUNT}`);
  });

  it('enforces all strict exclusion and category guardrails across curated + extended lookup', () => {
    const expected: Record<Category, readonly string[]> = {
      Other: [
        'ticketmaster.com', 'stubhub.com', 'openai.com', 'chatgpt.com',
        'netflix.com', 'verizon.com', 'geico.com', 'irs.gov',
        'costco.com', 'samsclub.com', 'hims.com', 'printful.com', 'vistaprint.com',
      ],
      'Online shopping': [
        'uniqlo.com', 'sephora.com', 'nike.com', 'ikea.com', 'chewy.com', 'apple.com',
      ],
      Groceries: [
        'sayweee.com', 'hmart.com', 'kroger.com', 'publix.com', 'traderjoes.com',
      ],
      Dining: [
        'starbucks.com', 'sweetgreen.com', 'doordash.com', 'resy.com',
      ],
      Travel: [
        'delta.com', 'hilton.com', 'marriott.com', 'hyatt.com',
        'united.com', 'airbnb.com', 'ventrachicago.com',
      ],
      'Chase Travel': [
        'travel.chase.com', 'amextravel.com', 'travel.capitalone.com', 'cititravel.com',
      ],
      Gas: ['chargepoint.com', 'shell.us'],
      Drugstores: ['cvs.com', 'walgreens.com'],
    };

    for (const [cat, domains] of Object.entries(expected) as [Category, readonly string[]][]) {
      for (const d of domains) {
        assert.equal(resolveCuratedOrExtended(d), cat, `${d} must resolve to ${cat}`);
        assert.equal(resolveCuratedOrExtended(`www.${d}`), cat, `www.${d} must resolve to ${cat}`);
      }
    }
    // Subdomain match on extended merchant
    assert.equal(lookupExtendedMerchant('shop.uniqlo.com').category, 'Online shopping');
    assert.equal(lookupExtendedMerchant('billing.openai.com').category, 'Other');
  });

  it('honors applePayOnline=no domains so Apple Card scores 1% there', () => {
    for (const host of ['amazon.com', 'walmart.com', 'openai.com', 'chatgpt.com', 'netflix.com', 'geico.com', 'irs.gov']) {
      assert.equal(isExtendedApplePayUnavailable(host), true, `${host} must report applePayOnlineNo`);
      assert.equal(lookupExtendedMerchant(host).applePayOnlineNo, true);
    }
    const apple = createCardFromTemplate('apple-card', TODAY);
    const ranked = rankInstantCards([apple], 'Other', TODAY, {
      paymentMode: 'apple-pay',
      hostname: 'openai.com',
      channel: 'online',
      applePayUnavailableOverride: isExtendedApplePayUnavailable('openai.com'),
    });
    assert.equal(ranked.applePayUnavailable, true);
    assert.equal(ranked.paymentMode, 'direct-card');
    assert.equal(ranked.winners[0]!.rate, 1);
  });
});

describe('Extended 70-card catalog (90 total) and brandRates ranking parity (Item 92)', () => {
  it('provides 70 unique extended cards (90 total) passing wallet validation & spot-audit fixes', () => {
    const ext = getExtendedCardTemplates();
    const all = getAllCardTemplates();
    assert.equal(EXTENDED_CARD_COUNT, 70);
    assert.equal(ext.length, 70);
    assert.equal(all.length, 90);
    assert.equal(STARTER_CARD_TEMPLATES.length, 20);

    const ids = new Set(all.map((t) => t.id));
    assert.equal(ids.size, 90, 'all 90 card template IDs must be unique');

    const created = ext.map((t) => createCardFromAnyTemplate(t.id, TODAY));
    for (const card of created) {
      assert.equal(isCard(card), true, `isCard failed for ${card.nickname}`);
      assert.ok(card.nickname.length <= 48, `nickname exceeds 48 chars: ${card.nickname}`);
      assert.ok(card.source?.url.startsWith('https://'), `non-https url on ${card.nickname}`);
    }
    assert.doesNotThrow(() => parseWalletStore({ cards: created, offers: [] }));

    // Backward compatibility: legacy wallet without brandRates loads cleanly
    const legacyJson = {
      cards: [{
        id: 'legacy-1',
        nickname: 'Legacy Cash',
        rates: { Dining: 3, Other: 1 },
        comparisonEnabled: true,
        rewardUnit: 'cash-percent',
        rateBasis: 'category',
      }],
      offers: [],
    };
    assert.doesNotThrow(() => parseWalletStore(legacyJson));

    // Spot-audit #1: Venmo Credit Card
    const venmo = findCardTemplate('venmo-credit-card')!;
    assert.equal(venmo.rateBasis, 'flat');
    assert.equal(venmo.flatRate, 1);
    assert.deepEqual(venmo.rates, {});
    assert.match(venmo.note ?? '', /3% on your top eligible spend category.*2% on next.*1% other/i);

    // Spot-audit #2: My Best Buy Visa Card
    const bestBuy = findCardTemplate('my-best-buy-visa-card')!;
    assert.equal(bestBuy.rateBasis, 'flat');
    assert.equal(bestBuy.flatRate, 1);
    assert.deepEqual(bestBuy.rates, {});
    assert.equal(bestBuy.brandRates?.[0]?.brandName, 'Best Buy');
    assert.deepEqual(bestBuy.brandRates?.[0]?.domains, ['bestbuy.com']);
    assert.equal(bestBuy.brandRates?.[0]?.rate, 5);

    // Item 104 90-card brandRates integrity audit: clean domains, no duplicate brand entries
    for (const tpl of all) {
      if (!tpl.brandRates) continue;
      const seenDomains = new Set<string>();
      for (const br of tpl.brandRates) {
        assert.ok(br.brandName.length > 0, `empty brandName on ${tpl.id}`);
        assert.ok(br.domains.length > 0, `empty domains on ${tpl.id}`);
        assert.ok(br.rate > 0, `non-positive brandRate on ${tpl.id}`);
        for (const d of br.domains) {
          assert.equal(d, d.toLowerCase(), `non-lowercase domain ${d} on ${tpl.id}`);
          assert.equal(d.startsWith('www.'), false, `www prefix in ${d} on ${tpl.id}`);
          assert.equal(d.includes('/'), false, `path in domain ${d} on ${tpl.id}`);
          assert.equal(seenDomains.has(d), false, `duplicate brand domain ${d} on ${tpl.id}`);
          seenDomains.add(d);
        }
      }
    }
    const hyatt = findCardTemplate('world-of-hyatt-credit-card')!;
    assert.equal(hyatt.brandRates?.filter((b) => b.brandName === 'Peloton').length, 1);
    const afKlm = findCardTemplate('air-france-klm-world-elite-mastercard')!;
    assert.ok(afKlm.brandRates?.[0]?.domains.includes('klm.us'));
  });

  it('ranks brandRates accurately on hilton.com, marriott.com, expedia.com, united.com, amazon.com, target.com, costco.com', () => {
    const hiltonAspire = createCardFromAnyTemplate('hilton-honors-american-express-aspire-card', TODAY);
    const marriottBrilliant = createCardFromAnyTemplate('marriott-bonvoy-brilliant-american-express-card', TODAY);
    const unitedQuest = createCardFromAnyTemplate('united-quest-card', TODAY);
    const doubleCash = createCardFromTemplate('citi-double-cash', TODAY);

    // 1. hilton.com & www.hilton.com -> Hilton Aspire 14x (7%) wins!
    for (const host of ['hilton.com', 'www.hilton.com', 'reservations.hilton.com']) {
      const r = rankInstantCards([hiltonAspire, marriottBrilliant, doubleCash], 'Travel', TODAY, { hostname: host });
      assert.equal(r.winners[0]!.card.id, hiltonAspire.id, `Hilton Aspire must win on ${host}`);
      assert.equal(r.winners[0]!.rate, 14);
      assert.equal(r.winners[0]!.effectiveTenThousandths, 70_000);
      assert.equal(r.winners[0]!.brandRateApplied, true);
      assert.equal(r.winners[0]!.brandName, 'Hilton');
      assert.equal(r.winners[0]!.channelNote, '14x at Hilton (≈7%)');
    }

    // 2. CRITICAL NEGATIVE TEST: marriott.com -> Hilton Aspire MUST NOT get 14x (falls back to 3x = 1.5%); Marriott Brilliant 6x (4.2%) wins!
    const marriottRank = rankInstantCards([hiltonAspire, marriottBrilliant, doubleCash], 'Travel', TODAY, { hostname: 'marriott.com' });
    assert.equal(marriottRank.winners[0]!.card.id, marriottBrilliant.id);
    assert.equal(marriottRank.winners[0]!.rate, 6);
    assert.equal(marriottRank.winners[0]!.effectiveTenThousandths, 42_000);
    assert.equal(marriottRank.winners[0]!.brandRateApplied, true);
    assert.equal(marriottRank.winners[0]!.channelNote, '6x at Marriott Bonvoy (≈4.2%)');
    const hiltonOnMarriott = marriottRank.runnersUp.find((e) => e.card.id === hiltonAspire.id)!;
    assert.equal(hiltonOnMarriott.rate, 3);
    assert.equal(hiltonOnMarriott.effectiveTenThousandths, 15_000);
    assert.equal(hiltonOnMarriott.brandRateApplied, undefined);

    // 3. CRITICAL NEGATIVE TEST: expedia.com -> Neither Hilton nor Marriott applies brandRate; Citi Double Cash 2% wins!
    const expediaRank = rankInstantCards([hiltonAspire, marriottBrilliant, doubleCash], 'Travel', TODAY, { hostname: 'expedia.com' });
    assert.equal(expediaRank.winners[0]!.card.id, doubleCash.id);
    const hiltonOnExpedia = expediaRank.runnersUp.find((e) => e.card.id === hiltonAspire.id)!;
    assert.equal(hiltonOnExpedia.rate, 3);
    assert.equal(hiltonOnExpedia.effectiveTenThousandths, 15_000);

    // 4. united.com -> United Quest 4x (5.2% @ 1.3cpp) wins!
    const unitedRank = rankInstantCards([unitedQuest, hiltonAspire, doubleCash], 'Travel', TODAY, { hostname: 'united.com' });
    assert.equal(unitedRank.winners[0]!.card.id, unitedQuest.id);
    assert.equal(unitedRank.winners[0]!.rate, 4);
    assert.equal(unitedRank.winners[0]!.effectiveTenThousandths, 52_000);
    assert.equal(unitedRank.winners[0]!.channelNote, '4x at United Airlines (≈5.2%)');

    // 5. Starter & retail co-brand cards: amazon.com, target.com, costco.com
    const prime = createCardFromTemplate('amazon-prime-visa', TODAY);
    const targetCard = createCardFromAnyTemplate('target-circle-card', TODAY);
    const costcoCard = createCardFromAnyTemplate('costco-anywhere-visa', TODAY);

    const amz = rankInstantCards([prime, doubleCash], 'Online shopping', TODAY, { hostname: 'amazon.com' });
    assert.equal(amz.winners[0]!.card.id, prime.id);
    assert.equal(amz.winners[0]!.rate, 5);
    assert.equal(amz.winners[0]!.channelNote, '5% at Amazon');

    const tgt = rankInstantCards([targetCard, doubleCash], 'Online shopping', TODAY, { hostname: 'target.com' });
    assert.equal(tgt.winners[0]!.card.id, targetCard.id);
    assert.equal(tgt.winners[0]!.rate, 5);
    assert.equal(tgt.winners[0]!.channelNote, '5% at Target');

    const cst = rankInstantCards([costcoCard], 'Other', TODAY, { hostname: 'costco.com' });
    assert.equal(cst.winners[0]!.rate, 2);
    assert.equal(cst.winners[0]!.channelNote, '2% at Costco');
  });
});
