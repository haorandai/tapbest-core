import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeInstantSavingsDelta,
  createCardFromTemplate,
  formatEffectivePercent,
  formatInstantPayoutFormula,
  formatRateNumber,
  knownCategoryCapUsd,
  localTodayIso,
  quarterLabel,
  rankInstantCards,
  resolveRotatingBonusUpdate,
  type Card,
  type Offer,
} from '../src/selection';
import { createCardFromAnyTemplate } from '../src/extended-cards';

const Q4_TODAY = '2026-12-19';

describe('rankInstantCards (0-click instant Best Card ranking)', () => {
  it('ranks valued points cards and cash cards accurately for a category using exact integer math', () => {
    const gold = createCardFromTemplate('amex-gold', Q4_TODAY); // 4x Dining @ 1.5cpp = 6.0%
    const csp = createCardFromTemplate('chase-sapphire-preferred', Q4_TODAY); // 3x Dining @ 1.25cpp = 3.75%
    const cfu = createCardFromTemplate('chase-freedom-unlimited', Q4_TODAY); // 3% Dining = 3.0%
    const bilt = createCardFromTemplate('bilt-mastercard', Q4_TODAY); // 3x Dining @ 1.5cpp = 4.5%

    const res = rankInstantCards([cfu, csp, bilt, gold], 'Dining', Q4_TODAY);
    assert.equal(res.isEveryday, false);
    assert.equal(res.category, 'Dining');
    assert.equal(res.isTie, false);
    assert.equal(res.winners.length, 1);
    assert.equal(res.winners[0]!.card.nickname, 'Amex Gold');
    assert.equal(res.winners[0]!.rate, 4);
    assert.equal(res.winners[0]!.effectiveTenThousandths, 60_000);
    assert.equal(res.winners[0]!.isPoints, true);
    assert.equal(res.winners[0]!.centsPerPoint, 1.5);
    assert.deepEqual(
      res.runnersUp.map((e) => [e.card.nickname, e.effectiveTenThousandths]),
      [
        ['Bilt Obsidian (2.0)', 45_000],
        ['Chase Sapphire Preferred', 37_500],
        ['Chase Freedom Unlimited', 30_000],
      ],
    );
  });

  it('detects exact ties without picking an arbitrary winner and supports everyday (empty category) mode', () => {
    const doubleCash = createCardFromTemplate('citi-double-cash', Q4_TODAY); // 2% flat
    const activeCash = createCardFromTemplate('wells-fargo-active-cash', Q4_TODAY); // 2% flat
    const cfu = createCardFromTemplate('chase-freedom-unlimited', Q4_TODAY); // 1.5% Other

    const res = rankInstantCards([cfu, doubleCash, activeCash], '', Q4_TODAY);
    assert.equal(res.isEveryday, true);
    assert.equal(res.category, 'Other');
    assert.equal(res.isTie, true);
    assert.deepEqual(res.winners.map((w) => w.card.nickname), ['Citi Double Cash', 'Wells Fargo Active Cash']);
    assert.deepEqual(res.runnersUp.map((r) => r.card.nickname), ['Chase Freedom Unlimited']);
  });

  it('surfaces unactivated in-window rotating challenger when it beats current winner, and promotes it once activated', () => {
    const flex = createCardFromTemplate('chase-freedom-flex', Q4_TODAY); // 5% rotating Groceries/Gas Q4, initially inactive
    const cfu = createCardFromTemplate('chase-freedom-unlimited', Q4_TODAY); // 1.5% Groceries

    const before = rankInstantCards([flex, cfu], 'Groceries', Q4_TODAY);
    assert.equal(before.winners[0]!.card.nickname, 'Chase Freedom Unlimited');
    assert.equal(before.unactivatedChallengers.length, 1);
    assert.equal(before.unactivatedChallengers[0]!.card.nickname, 'Chase Freedom Flex');
    assert.equal(before.unactivatedChallengers[0]!.ratePercent, 5);
    assert.equal(before.unactivatedChallengers[0]!.quarter, 'Q4');

    const activatedFlex: Card = { ...flex, rotatingBonus: { ...flex.rotatingBonus!, activated: true } };
    const after = rankInstantCards([activatedFlex, cfu], 'Groceries', Q4_TODAY);
    assert.equal(after.winners[0]!.card.nickname, 'Chase Freedom Flex');
    assert.equal(after.winners[0]!.rate, 5);
    assert.equal(after.winners[0]!.rotatingApplied, true);
    assert.equal(after.winners[0]!.rotatingQuarter, 'Q4');
    assert.equal(after.unactivatedChallengers.length, 0);
  });

  it('does not alert on unactivated rotating bonus when current winner already beats it or rotating window expired', () => {
    const flex = createCardFromTemplate('chase-freedom-flex', Q4_TODAY); // 5% Groceries Q4
    const bcp = createCardFromTemplate('amex-blue-cash-preferred', Q4_TODAY); // 6% Groceries
    const res = rankInstantCards([flex, bcp], 'Groceries', Q4_TODAY);
    assert.equal(res.winners[0]!.card.nickname, 'Amex Blue Cash Preferred');
    assert.equal(res.unactivatedChallengers.length, 0);

    // After Q4 expiry (Jan 1 2027), expired Q4 bonus stays inactive (base 1%), while official Q1 2027 Groceries rolls forward unactivated as a challenger.
    const expired = rankInstantCards([{ ...flex, rotatingBonus: { ...flex.rotatingBonus!, activated: true } }], 'Groceries', '2027-01-01');
    assert.equal(expired.winners[0]!.rate, 1);
    assert.equal(expired.winners[0]!.rotatingApplied, false);
    assert.equal(expired.unactivatedChallengers.length, 1);
    assert.equal(expired.unactivatedChallengers[0]!.quarter, 'Q1');
    assert.equal(expired.unactivatedChallengers[0]!.ratePercent, 5);
  });

  it('rolls forward saved Q4 2026 rotating cards into unactivated Q1 2027 challengers without auto-activating', () => {
    const discoverQ4 = createCardFromTemplate('discover-it-cash-back', '2026-12-29');
    const flexQ4 = createCardFromTemplate('chase-freedom-flex', '2026-12-29');
    const cfu = createCardFromTemplate('chase-freedom-unlimited', '2026-12-29');

    // Sanity check saved Q4 window from 2026-12-29.
    assert.equal(discoverQ4.rotatingBonus?.expiresAt, '2026-12-31');
    assert.equal(flexQ4.rotatingBonus?.expiresAt, '2026-12-31');

    // On 2027-01-01 for $100 Groceries: neither auto-activates; both appear as unactivated Q1 5% challengers.
    const discoverQ4Active: Card = { ...discoverQ4, rotatingBonus: { ...discoverQ4.rotatingBonus!, activated: true } };
    const flexQ4Active: Card = { ...flexQ4, rotatingBonus: { ...flexQ4.rotatingBonus!, activated: true } };
    const rolled = rankInstantCards([discoverQ4Active, flexQ4Active, cfu], 'Groceries', '2027-01-01', { amountMinor: 10_000 });
    assert.deepEqual(rolled.winners.map((w) => w.card.id), [cfu.id]);
    assert.equal(rolled.winners[0]!.estimatedRewardMinor, 150);
    assert.equal(rolled.unactivatedChallengers.length, 2);
    assert.deepEqual(
      new Set(rolled.unactivatedChallengers.map((c) => c.card.id)),
      new Set([discoverQ4.id, flexQ4.id]),
    );
    for (const ch of rolled.unactivatedChallengers) {
      assert.equal(ch.ratePercent, 5);
      assert.equal(ch.quarter, 'Q1');
      assert.equal(ch.potentialRewardMinor, 500);
    }

    // One-click activation on 2027-01-01 rolls BOTH saved Q4 cards (whether Q4 was active or not) into persisted Q1 2027 activated:true.
    const discoverQ1Rb = resolveRotatingBonusUpdate(discoverQ4Active, '2027-01-01');
    const flexQ1Rb = resolveRotatingBonusUpdate(flexQ4, '2027-01-01');
    assert.ok(discoverQ1Rb);
    assert.ok(flexQ1Rb);
    for (const rb of [discoverQ1Rb, flexQ1Rb]) {
      assert.equal(rb.startsAt, '2027-01-01');
      assert.equal(rb.expiresAt, '2027-03-31');
      assert.deepEqual(rb.categories, ['Groceries']);
      assert.equal(rb.ratePercent, 5);
      assert.equal(rb.capUsd, 1500);
      assert.equal(rb.activated, true);
      assert.equal(rb.categoryVerified, false);
    }
    const discoverRolled: Card = { ...discoverQ4Active, rotatingBonus: discoverQ1Rb };
    const flexRolled: Card = { ...flexQ4, rotatingBonus: flexQ1Rb };
    const activated = rankInstantCards([discoverRolled, flexRolled, cfu], 'Groceries', '2027-01-01', { amountMinor: 10_000 });
    assert.equal(activated.isTie, true);
    assert.deepEqual(
      new Set(activated.winners.map((w) => w.card.id)),
      new Set([discoverQ4.id, flexQ4.id]),
    );
    for (const w of activated.winners) {
      assert.equal(w.rate, 5);
      assert.equal(w.rotatingApplied, true);
      assert.equal(w.rotatingQuarter, 'Q1');
      assert.equal(w.estimatedRewardMinor, 500);
    }
    assert.equal(activated.unactivatedChallengers.length, 0);

    // Expired window with no covering template schedule (Q2 2027) must refuse activation.
    assert.equal(resolveRotatingBonusUpdate(flexQ4, '2027-04-01'), null);
    assert.equal(resolveRotatingBonusUpdate(flexQ4, '2027-04-01', true), null);

    // Must never override a user's manually updated covering Q1 2027 rotating bonus (e.g. Dining activated).
    const customQ1: Card = {
      ...flexQ4,
      rotatingBonus: { categories: ['Dining'], ratePercent: 5, startsAt: '2027-01-01', expiresAt: '2027-03-31', activated: true, capUsd: 1500, categoryVerified: true },
    };
    const preserved = rankInstantCards([customQ1, cfu], 'Groceries', '2027-01-01', { amountMinor: 10_000 });
    assert.equal(preserved.unactivatedChallengers.length, 0);
  });

  it('ignores non-compared cards and segregates unvalued points cards into unrated', () => {
    const unvaluedPoints: Card = {
      id: 'pts-none', nickname: 'Unvalued Points', rewardUnit: 'points', rateBasis: 'flat', flatRate: 5,
      rates: {}, comparisonEnabled: true,
    };
    const disabledCard = { ...createCardFromTemplate('amex-gold', Q4_TODAY), comparisonEnabled: false };
    const cfu = createCardFromTemplate('chase-freedom-unlimited', Q4_TODAY);

    const res = rankInstantCards([unvaluedPoints, disabledCard, cfu], 'Dining', Q4_TODAY);
    assert.equal(res.comparedCount, 2);
    assert.deepEqual(res.winners.map((w) => w.card.nickname), ['Chase Freedom Unlimited']);
    assert.deepEqual(res.unrated.map((c) => c.nickname), ['Unvalued Points']);
  });

  it('formats rates, effective percentages, and quarters cleanly', () => {
    assert.equal(quarterLabel('2026-01-01'), 'Q1');
    assert.equal(quarterLabel('2026-04-01'), 'Q2');
    assert.equal(quarterLabel('2026-07-01'), 'Q3');
    assert.equal(quarterLabel('2026-10-01'), 'Q4');
    assert.equal(formatRateNumber(4), '4');
    assert.equal(formatRateNumber(1.5), '1.5');
    assert.equal(formatEffectivePercent(60_000, 1), '6.0%');
    assert.equal(formatEffectivePercent(37_500, 1), '3.75%');
    assert.equal(formatEffectivePercent(30_000, 0), '3%');
  });

  it('#14: isolates demo cards from user cards in rankInstantCards and flags isDemoOnly when only demo cards exist', () => {
    const userCard = createCardFromTemplate('citi-double-cash', Q4_TODAY); // 2% Dining
    const highDemo: Card = {
      id: 'demo-high',
      nickname: 'Sample 10% Dining',
      rates: { Dining: 10, Other: 1 },
      comparisonEnabled: true,
      rewardUnit: 'cash-percent',
      rateBasis: 'category',
      demo: true,
    };

    // Mixed wallet: demo card MUST be excluded so it never beats or mixes with real user cards
    const mixed = rankInstantCards([userCard, highDemo], 'Dining', Q4_TODAY);
    assert.equal(mixed.isDemoOnly, false);
    assert.equal(mixed.excludedDemoCount, 1);
    assert.equal(mixed.comparedCount, 1);
    assert.deepEqual(mixed.winners.map((w) => w.card.id), [userCard.id]);
    assert.equal(mixed.runnersUp.some((r) => r.card.demo), false);

    // Pure demo wallet: ranks demo cards ONLY with explicit isDemoOnly: true scope marker
    const demoOnly = rankInstantCards([highDemo], 'Dining', Q4_TODAY);
    assert.equal(demoOnly.isDemoOnly, true);
    assert.equal(demoOnly.excludedDemoCount, 0);
    assert.deepEqual(demoOnly.winners.map((w) => w.card.id), ['demo-high']);
  });

  it('Item 85: scores Apple Card at 1% for direct card & amazon.com (even for legacy flatRate: 2 copies) and 2% for Apple Pay tap', () => {
    const apple = createCardFromTemplate('apple-card', Q4_TODAY);
    const legacyApple: Card = { ...apple, id: 'card-apple-card-legacy1-1', flatRate: 2 };
    const gold = createCardFromTemplate('amex-gold', Q4_TODAY);
    const cfu = createCardFromTemplate('chase-freedom-unlimited', Q4_TODAY);
    const discover = createCardFromTemplate('discover-it-cash-back', Q4_TODAY);
    const bce = createCardFromTemplate('amex-blue-cash-everyday', Q4_TODAY);

    // On amazon.com (Online shopping, direct card default): Amex BCE 3% wins, Apple Card is strictly 1%
    const amazon = rankInstantCards([apple, gold, cfu, discover, bce], 'Online shopping', Q4_TODAY, {
      paymentMode: 'direct-card',
      hostname: 'amazon.com',
      channel: 'online',
    });
    assert.equal(amazon.applePayUnavailable, true);
    assert.equal(amazon.applePayUnavailableReason, 'Not accepted on Amazon');
    assert.equal(amazon.paypalUnavailable, true);
    assert.equal(amazon.paypalUnavailableReason, 'Not accepted on Amazon');
    assert.equal(amazon.winners[0]!.card.nickname, 'Amex Blue Cash Everyday');
    assert.equal(amazon.winners[0]!.effectiveTenThousandths, 30_000);
    const appleAmazon = amazon.runnersUp.find((e) => e.card.id === apple.id)!;
    assert.equal(appleAmazon.rate, 1);
    assert.equal(appleAmazon.effectiveTenThousandths, 10_000);
    assert.equal(appleAmazon.channelNote, '1% direct card (Apple Pay not accepted)');
    // Discover it Q4 2026 is Dining only (NOT Online shopping), so zero bogus challenger on amazon.com
    assert.equal(amazon.unactivatedChallengers.length, 0);

    // Even if caller requests apple-pay on amazon.com or has a legacy flatRate: 2 saved Apple Card, it stays 1%
    const amazonForceApplePay = rankInstantCards([legacyApple, cfu], 'Other', Q4_TODAY, {
      paymentMode: 'apple-pay',
      hostname: 'www.amazon.com',
      channel: 'online',
    });
    assert.equal(amazonForceApplePay.paymentMode, 'direct-card');
    assert.equal(amazonForceApplePay.winners[0]!.card.id, cfu.id);
    const legacyAppleEntry = amazonForceApplePay.runnersUp.find((e) => e.card.id === legacyApple.id)!;
    assert.equal(legacyAppleEntry.rate, 1);
    assert.equal(legacyAppleEntry.effectiveTenThousandths, 10_000);

    // Apple Pay enabled in-store tap (e.g. Trader Joe's / Chipotle): Apple Card earns 2%
    const tapEnabled = rankInstantCards([apple, cfu], 'Other', Q4_TODAY, {
      paymentMode: 'apple-pay',
      channel: 'in-store',
      merchantName: 'Chipotle',
    });
    assert.equal(tapEnabled.applePayUnavailable, false);
    assert.equal(tapEnabled.paymentMode, 'apple-pay');
    assert.equal(tapEnabled.winners[0]!.card.id, apple.id);
    assert.equal(tapEnabled.winners[0]!.rate, 2);
    assert.equal(tapEnabled.winners[0]!.effectiveTenThousandths, 20_000);
    assert.equal(tapEnabled.winners[0]!.channelNote, '2% with Apple Pay');

    // Walmart & Home Depot in-store do not accept Apple Pay -> Apple Card falls back to 1%
    for (const storeName of ['Walmart Supercenter', 'The Home Depot']) {
      const noTap = rankInstantCards([apple, cfu], 'Other', Q4_TODAY, {
        paymentMode: 'apple-pay',
        channel: 'in-store',
        merchantName: storeName,
      });
      assert.equal(noTap.applePayUnavailable, true, storeName);
      assert.equal(noTap.paymentMode, 'direct-card', storeName);
      assert.equal(noTap.winners[0]!.card.id, cfu.id, storeName);
      assert.equal(noTap.runnersUp.find((e) => e.card.id === apple.id)?.rate, 1, storeName);
    }

    // PayPal mode applies PayPal Cashback Mastercard 3% while keeping Apple Card at 1%
    const paypalCard = createCardFromTemplate('paypal-cashback-mastercard', Q4_TODAY);
    const paypalMode = rankInstantCards([apple, paypalCard, cfu], 'Other', Q4_TODAY, {
      paymentMode: 'paypal',
      hostname: 'ebay.com',
      channel: 'online',
    });
    assert.equal(paypalMode.winners[0]!.card.id, paypalCard.id);
    assert.equal(paypalMode.winners[0]!.rate, 3);
    assert.equal(paypalMode.winners[0]!.channelNote, '3% via PayPal');
    assert.equal(paypalMode.runnersUp.find((e) => e.card.id === apple.id)?.rate, 1);
  });

  it('Item 86: computes strictly cap-aware dollar rewards, savings deltas, and cap-overflow ranking flips on $2,099 and $5,000', () => {
    const bce = createCardFromTemplate('amex-blue-cash-everyday', Q4_TODAY); // 3% Online shopping up to $6,000/yr
    // Explicit verified 5% Online shopping rotating fixture ($1,500 cap) to exercise exact cap-overflow math
    const baseDiscover = createCardFromTemplate('discover-it-cash-back', Q4_TODAY);
    const discover: Card = {
      ...baseDiscover,
      rotatingBonus: {
        ...baseDiscover.rotatingBonus!,
        categories: ['Online shopping'],
        categoryVerified: true,
      },
    };
    const cfu = createCardFromTemplate('chase-freedom-unlimited', Q4_TODAY); // 1.5% Online shopping
    const gold = createCardFromTemplate('amex-gold', Q4_TODAY); // 1x @ 1.5cpp = 1.5%
    const apple = createCardFromTemplate('apple-card', Q4_TODAY); // 1% direct card

    assert.equal(knownCategoryCapUsd(bce, 'Online shopping'), 6000);
    assert.equal(knownCategoryCapUsd(cfu, 'Online shopping'), undefined);

    // 1) $2,099 with Discover UNACTIVATED: BCE $62.97 wins; runners $31.48 / $20.99; delta +$31.49; Discover nudge +$80.99 (NOT $104.95!)
    const unactivated2099 = rankInstantCards([bce, discover, cfu, gold, apple], 'Online shopping', Q4_TODAY, {
      paymentMode: 'direct-card',
      hostname: 'bestbuy.com',
      channel: 'online',
      amountMinor: 209_900,
    });
    assert.equal(unactivated2099.winners.length, 1);
    assert.equal(unactivated2099.winners[0]!.card.id, bce.id);
    assert.equal(unactivated2099.winners[0]!.estimatedRewardMinor, 6297);
    assert.equal(unactivated2099.winners[0]!.capApplied, undefined);
    assert.equal(unactivated2099.runnersUp[0]!.estimatedRewardMinor, 3148);
    assert.deepEqual(computeInstantSavingsDelta(unactivated2099, 209_900), { deltaMinor: 3149, vs: 'next-best' });
    assert.equal(unactivated2099.unactivatedChallengers.length, 1);
    assert.equal(unactivated2099.unactivatedChallengers[0]!.card.id, discover.id);
    assert.equal(unactivated2099.unactivatedChallengers[0]!.potentialRewardMinor, 8099);

    // 2) $2,099 with Discover ACTIVATED: Discover $80.99 ($1,500*5% + $599*1%) beats BCE $62.97; delta +$18.02
    const activeDiscover: Card = { ...discover, rotatingBonus: { ...discover.rotatingBonus!, activated: true } };
    const activated2099 = rankInstantCards([bce, activeDiscover, cfu, apple], 'Online shopping', Q4_TODAY, {
      paymentMode: 'direct-card',
      hostname: 'bestbuy.com',
      channel: 'online',
      amountMinor: 209_900,
    });
    assert.equal(activated2099.winners[0]!.card.id, activeDiscover.id);
    assert.equal(activated2099.winners[0]!.estimatedRewardMinor, 8099);
    assert.equal(activated2099.winners[0]!.capApplied, true);
    assert.equal(activated2099.winners[0]!.appliedCapUsd, 1500);
    assert.equal(activated2099.runnersUp[0]!.card.id, bce.id);
    assert.equal(activated2099.runnersUp[0]!.estimatedRewardMinor, 6297);
    assert.deepEqual(computeInstantSavingsDelta(activated2099, 209_900), { deltaMinor: 1802, vs: 'next-best' });

    // 3) $5,000 with Discover ACTIVATED: BCE $150.00 beats Discover $110.00 ($75 + $35)!
    const activated5000 = rankInstantCards([bce, activeDiscover, cfu], 'Online shopping', Q4_TODAY, {
      paymentMode: 'direct-card',
      hostname: 'bestbuy.com',
      channel: 'online',
      amountMinor: 500_000,
    });
    assert.equal(activated5000.winners[0]!.card.id, bce.id);
    assert.equal(activated5000.winners[0]!.estimatedRewardMinor, 15_000);
    const discoverRunner5000 = activated5000.runnersUp.find((r) => r.card.id === activeDiscover.id)!;
    assert.equal(discoverRunner5000.estimatedRewardMinor, 11_000);
    assert.equal(discoverRunner5000.capApplied, true);
    assert.deepEqual(computeInstantSavingsDelta(activated5000, 500_000), { deltaMinor: 4_000, vs: 'next-best' });

    // 4) $5,000 with Discover UNACTIVATED: Discover ($110) does NOT beat BCE ($150), so no misleading nudge
    const unactivated5000 = rankInstantCards([bce, discover, cfu], 'Online shopping', Q4_TODAY, {
      paymentMode: 'direct-card',
      hostname: 'bestbuy.com',
      channel: 'online',
      amountMinor: 500_000,
    });
    assert.equal(unactivated5000.winners[0]!.card.id, bce.id);
    assert.equal(unactivated5000.unactivatedChallengers.length, 0);

    // 5) $15,000: Amex BCE hits its $6,000/yr cap ($180 + $90 = $270), losing to uncapped 2% Citi Double Cash ($300)
    const doubleCash = createCardFromTemplate('citi-double-cash', Q4_TODAY);
    const capped15000 = rankInstantCards([bce, doubleCash], 'Online shopping', Q4_TODAY, {
      paymentMode: 'direct-card',
      amountMinor: 1_500_000,
    });
    assert.equal(capped15000.winners[0]!.card.id, doubleCash.id);
    assert.equal(capped15000.winners[0]!.estimatedRewardMinor, 30_000);
    assert.equal(capped15000.runnersUp[0]!.card.id, bce.id);
    assert.equal(capped15000.runnersUp[0]!.estimatedRewardMinor, 27_000);
    assert.equal(capped15000.runnersUp[0]!.capApplied, true);
    assert.equal(capped15000.runnersUp[0]!.appliedCapUsd, 6000);

    // 6) Tied winners at $2,099 compare savings delta against 1% baseline (+$41.98)
    const bceClone: Card = { ...bce, id: 'bce-2', nickname: 'Other 3% Online' };
    const tied2099 = rankInstantCards([bce, bceClone, cfu], 'Online shopping', Q4_TODAY, {
      amountMinor: 209_900,
    });
    assert.equal(tied2099.isTie, true);
    assert.deepEqual(computeInstantSavingsDelta(tied2099, 209_900), { deltaMinor: 4198, vs: 'baseline-1pct' });
  });

  it('Item 104: Apple Card unconditional 3% at Apple, 3% select Apple Pay partners, and founder apple.com $899 scenario', () => {
    const apple = createCardFromTemplate('apple-card', Q4_TODAY);
    const legacyApple: Card = {
      ...apple,
      id: 'card-apple-card-legacy2-1',
      flatRate: 2,
      brandRates: undefined,
    };
    const gold = createCardFromTemplate('amex-gold', Q4_TODAY);
    const cfu = createCardFromTemplate('chase-freedom-unlimited', Q4_TODAY);
    const discover = createCardFromTemplate('discover-it-cash-back', Q4_TODAY);
    const legacyDiscover: Card = {
      ...discover,
      id: 'card-discover-legacy-q4',
      rotatingBonus: {
        categories: ['Gas', 'Online shopping'],
        ratePercent: 5,
        startsAt: '2026-10-01',
        expiresAt: '2026-12-31',
        activated: false,
        capUsd: 1500,
        categoryVerified: false,
      },
    };
    const bce = createCardFromTemplate('amex-blue-cash-everyday', Q4_TODAY);

    // 1. Founder exact bug scenario: apple.com ($899 Mac mini) with direct-card default
    const appleCom899 = rankInstantCards([gold, cfu, legacyDiscover, bce, legacyApple], 'Online shopping', Q4_TODAY, {
      paymentMode: 'direct-card',
      hostname: 'apple.com',
      channel: 'online',
      amountMinor: 89_900,
    });
    assert.equal(appleCom899.isTie, true);
    assert.deepEqual(appleCom899.winners.map((w) => w.card.id), [legacyApple.id, bce.id]);
    assert.equal(appleCom899.winners[0]!.rate, 3);
    assert.equal(appleCom899.winners[0]!.estimatedRewardMinor, 2697);
    assert.equal(appleCom899.winners[0]!.brandRateApplied, true);
    assert.equal(appleCom899.winners[0]!.channelNote, '3% at Apple');
    assert.equal(appleCom899.winners[1]!.estimatedRewardMinor, 2697);
    // Legacy unverified Discover Q4 must be auto-healed to Dining-only -> ZERO bogus Discover 5% banner on apple.com!
    assert.equal(appleCom899.unactivatedChallengers.length, 0);

    // 2. All Apple subdomains & icloud.com earn unconditional 3% on both direct-card and apple-pay (even if applePayUnavailableOverride=true)
    for (const host of ['apple.com', 'store.apple.com', 'apps.apple.com', 'music.apple.com', 'tv.apple.com', 'icloud.com', ' Store.Apple.COM ']) {
      for (const mode of ['direct-card', 'apple-pay'] as const) {
        const res = rankInstantCards([legacyApple, cfu], 'Online shopping', Q4_TODAY, {
          paymentMode: mode,
          hostname: host,
          channel: 'online',
          applePayUnavailableOverride: host === 'icloud.com' || host === 'tv.apple.com',
        });
        assert.equal(res.winners[0]!.card.id, legacyApple.id, `${host} ${mode}`);
        assert.equal(res.winners[0]!.rate, 3, `${host} ${mode}`);
        assert.equal(res.winners[0]!.brandRateApplied, true, `${host} ${mode}`);
        assert.equal(res.winners[0]!.channelNote, '3% at Apple', `${host} ${mode}`);
      }
    }

    // PayPal mode on apple.com does NOT give Apple Card 3% (remains 1%)
    const applePaypal = rankInstantCards([apple, cfu], 'Online shopping', Q4_TODAY, {
      paymentMode: 'paypal',
      hostname: 'apple.com',
      channel: 'online',
    });
    assert.equal(applePaypal.winners[0]!.card.id, cfu.id);
    assert.equal(applePaypal.runnersUp.find((e) => e.card.id === apple.id)?.rate, 1);

    // 3. Verified 2026 Apple Card 3% select partners: 3% with Apple Pay, 1% direct-card with crisp hint
    for (const partner of ['nike.com', 'uber.com', 'ubereats.com', 'walgreens.com', 'duanereade.com', 'acehardware.com', 'exxon.com', 'mobil.com', 'chargepoint.com', 'hertz.com', 'booking.com']) {
      const direct = rankInstantCards([apple, cfu], 'Online shopping', Q4_TODAY, {
        paymentMode: 'direct-card',
        hostname: partner,
        channel: 'online',
      });
      const directApple = direct.runnersUp.find((e) => e.card.id === apple.id)!;
      assert.equal(directApple.rate, 1, `${partner} direct`);
      assert.equal(directApple.channelNote, '1% card · 3% with Apple Pay', `${partner} direct note`);

      const ap = rankInstantCards([apple, cfu], 'Online shopping', Q4_TODAY, {
        paymentMode: 'apple-pay',
        hostname: partner,
        channel: 'online',
      });
      assert.equal(ap.winners[0]!.card.id, apple.id, `${partner} apple-pay`);
      assert.equal(ap.winners[0]!.rate, 3, `${partner} apple-pay rate`);
      assert.equal(ap.winners[0]!.brandRateApplied, true, `${partner} apple-pay brandRateApplied`);
      assert.equal(ap.winners[0]!.channelNote, '3% with Apple Pay', `${partner} apple-pay note`);
    }

    // 4. Standard Apple Pay merchant (bestbuy.com): 1% direct / 2% Apple Pay
    const bbDirect = rankInstantCards([apple, cfu], 'Online shopping', Q4_TODAY, {
      paymentMode: 'direct-card',
      hostname: 'bestbuy.com',
      channel: 'online',
    });
    assert.equal(bbDirect.runnersUp.find((e) => e.card.id === apple.id)?.rate, 1);
    assert.equal(bbDirect.runnersUp.find((e) => e.card.id === apple.id)?.channelNote, '1% without Apple Pay');
    const bbAp = rankInstantCards([apple, cfu], 'Online shopping', Q4_TODAY, {
      paymentMode: 'apple-pay',
      hostname: 'bestbuy.com',
      channel: 'online',
    });
    assert.equal(bbAp.winners[0]!.card.id, apple.id);
    assert.equal(bbAp.winners[0]!.rate, 2);
    assert.equal(bbAp.winners[0]!.channelNote, '2% with Apple Pay');
  });

  it('Item 104: Costco network acceptance, superstore/wholesale exclusions, airline/hotel direct guards, PayPal restriction, and Citi Custom Cash cap', () => {
    const gold = createCardFromTemplate('amex-gold', Q4_TODAY);
    const plat = createCardFromTemplate('amex-platinum', Q4_TODAY);
    const bce = createCardFromTemplate('amex-blue-cash-everyday', Q4_TODAY);
    const bcp = createCardFromTemplate('amex-blue-cash-preferred', Q4_TODAY);
    const csr = createCardFromTemplate('chase-sapphire-reserve', Q4_TODAY);
    const cfu = createCardFromTemplate('chase-freedom-unlimited', Q4_TODAY);
    const flex = createCardFromTemplate('chase-freedom-flex', Q4_TODAY);
    const discover = createCardFromTemplate('discover-it-cash-back', Q4_TODAY);
    const doubleCash = createCardFromTemplate('citi-double-cash', Q4_TODAY);
    const customCash = createCardFromTemplate('citi-custom-cash', Q4_TODAY);
    const paypalCard = createCardFromTemplate('paypal-cashback-mastercard', Q4_TODAY);
    const prime = createCardFromTemplate('amazon-prime-visa', Q4_TODAY);
    const costcoVisa = createCardFromAnyTemplate('costco-anywhere-visa', Q4_TODAY);

    // 1. costco.com (online): Amex & Discover rejected; Visa & Mastercard accepted; PayPal unavailable
    const costcoOnline = rankInstantCards([gold, bce, discover, doubleCash, cfu, costcoVisa, paypalCard], 'Other', Q4_TODAY, {
      paymentMode: 'paypal',
      hostname: 'sameday.costco.com',
      channel: 'online',
    });
    assert.equal(costcoOnline.paypalUnavailable, true);
    assert.equal(costcoOnline.paymentMode, 'direct-card');
    assert.equal(costcoOnline.isTie, true);
    assert.deepEqual(costcoOnline.winners.map((w) => w.card.id), [costcoVisa.id, doubleCash.id]);
    for (const rejectedId of [gold.id, bce.id, discover.id]) {
      const entry = costcoOnline.runnersUp.find((e) => e.card.id === rejectedId)!;
      assert.equal(entry.notAccepted, true, `${rejectedId} must be marked notAccepted on costco.com`);
      assert.match(entry.channelNote ?? '', /not accepted at Costco/i);
    }
    assert.equal(costcoOnline.unactivatedChallengers.length, 0);

    // 2. Costco Warehouse (in-store): Amex, Discover, AND Mastercard rejected; Visa wins!
    const costcoStore = rankInstantCards([gold, doubleCash, cfu, costcoVisa], 'Groceries', Q4_TODAY, {
      paymentMode: 'direct-card',
      channel: 'in-store',
      merchantName: 'Costco Wholesale',
    });
    assert.deepEqual(costcoStore.winners.map((w) => w.card.id), [costcoVisa.id]);
    assert.equal(costcoStore.runnersUp.find((e) => e.card.id === doubleCash.id)?.notAccepted, true);
    assert.equal(costcoStore.runnersUp.find((e) => e.card.id === doubleCash.id)?.channelNote, 'Mastercard not accepted in-store at Costco');

    // 3. Superstore / wholesale club exclusions on Online shopping & Groceries (walmart.com, target.com, samsclub.com, bjs.com)
    for (const host of ['walmart.com', 'grocery.walmart.com', 'target.com', 'samsclub.com', 'bjs.com']) {
      const online = rankInstantCards([bce, cfu], 'Online shopping', Q4_TODAY, { hostname: host });
      assert.equal(online.winners[0]!.card.id, cfu.id, `Amex BCE must NOT win Online shopping on ${host}`);
      const bceEntry = online.runnersUp.find((e) => e.card.id === bce.id)!;
      assert.equal(bceEntry.rate, 1, `Amex BCE must drop to 1% on ${host}`);
      assert.equal(bceEntry.channelNote, '1% · superstores/clubs excluded');

      const activeFlex: Card = { ...flex, rotatingBonus: { ...flex.rotatingBonus!, activated: true } };
      const groc = rankInstantCards([gold, bcp, bce, activeFlex, doubleCash], 'Groceries', Q4_TODAY, { hostname: host });
      assert.equal(groc.winners[0]!.card.id, doubleCash.id, `Supermarket bonuses must NOT apply on ${host}`);
      assert.equal(groc.runnersUp.find((e) => e.card.id === bcp.id)?.rate, 1);
      assert.equal(groc.runnersUp.find((e) => e.card.id === gold.id)?.rate, 1);
      assert.equal(groc.runnersUp.find((e) => e.card.id === activeFlex.id)?.rate, 1);
      assert.equal(groc.runnersUp.find((e) => e.card.id === activeFlex.id)?.rotatingApplied, false);

      // Unactivated Freedom Flex Groceries challenger must also NOT trigger on Walmart/Target/clubs
      const grocUnact = rankInstantCards([flex, cfu], 'Groceries', Q4_TODAY, { hostname: host });
      assert.equal(grocUnact.unactivatedChallengers.length, 0, `Flex challenger must not trigger on ${host}`);
    }

    // 4. Airline-only / direct-only Travel guards (Amex Platinum 5x flights, Amex Gold 3x flights, CSR 4x direct flights/hotels)
    for (const host of ['marriott.com', 'hilton.com', 'expedia.com', 'airbnb.com', 'hertz.com', 'uber.com']) {
      const tr = rankInstantCards([plat, gold, doubleCash], 'Travel', Q4_TODAY, { hostname: host });
      assert.equal(tr.winners[0]!.card.id, doubleCash.id, `Amex Plat/Gold must NOT win on ${host}`);
      assert.equal(tr.runnersUp.find((e) => e.card.id === plat.id)?.rate, 1, `Plat 1x on ${host}`);
      assert.equal(tr.runnersUp.find((e) => e.card.id === gold.id)?.rate, 1, `Gold 1x on ${host}`);
    }
    // Direct airlines DO earn 5x Plat / 3x Gold / 4x CSR
    const delta = rankInstantCards([plat, gold, csr, doubleCash], 'Travel', Q4_TODAY, { hostname: 'delta.com' });
    assert.equal(delta.winners[0]!.card.id, plat.id);
    assert.equal(delta.winners[0]!.rate, 5);
    assert.equal(delta.runnersUp.find((e) => e.card.id === csr.id)?.rate, 4);
    assert.equal(delta.runnersUp.find((e) => e.card.id === gold.id)?.rate, 3);
    // Direct hotel earns 4x CSR (NOT 1x), while OTAs/rentals drop CSR to 1x
    const marriottCsr = rankInstantCards([csr, doubleCash], 'Travel', Q4_TODAY, { hostname: 'marriott.com' });
    assert.equal(marriottCsr.winners[0]!.card.id, csr.id);
    assert.equal(marriottCsr.winners[0]!.rate, 4);
    const expediaCsr = rankInstantCards([csr, doubleCash], 'Travel', Q4_TODAY, { hostname: 'expedia.com' });
    assert.equal(expediaCsr.winners[0]!.card.id, doubleCash.id);
    assert.equal(expediaCsr.runnersUp.find((e) => e.card.id === csr.id)?.rate, 1);

    // 5. Legacy Prime Visa without stored brandRates still earns 5% at amazon.com / smile.amazon.com / wholefoodsmarket.com / primevideo.com
    const legacyPrime: Card = { ...prime, id: 'card-amazon-prime-visa-legacy-1', brandRates: undefined };
    for (const host of ['smile.amazon.com', 'wholefoodsmarket.com', 'primevideo.com']) {
      const res = rankInstantCards([legacyPrime, doubleCash], 'Online shopping', Q4_TODAY, { hostname: host });
      assert.equal(res.winners[0]!.card.id, legacyPrime.id, `legacy Prime Visa must win on ${host}`);
      assert.equal(res.winners[0]!.rate, 5);
    }

    // 6. PayPal unavailable on amazon.com: PayPal Cashback Mastercard stays 1.5%, NOT 3%
    const amzPaypal = rankInstantCards([paypalCard, doubleCash], 'Other', Q4_TODAY, {
      paymentMode: 'paypal',
      hostname: 'amazon.com',
      channel: 'online',
    });
    assert.equal(amzPaypal.paypalUnavailable, true);
    assert.equal(amzPaypal.paymentMode, 'direct-card');
    assert.equal(amzPaypal.winners[0]!.card.id, doubleCash.id);
    assert.equal(amzPaypal.runnersUp.find((e) => e.card.id === paypalCard.id)?.rate, 1.5);

    // 7. Citi Custom Cash $500/mo cap split: $899 = $500*5% + $399*1% = $28.99 (2899 minor), NOT $44.95!
    const customCashOnline: Card = { ...customCash, rates: { ...customCash.rates, 'Online shopping': 5 } };
    const cc899 = rankInstantCards([customCashOnline, doubleCash], 'Online shopping', Q4_TODAY, {
      hostname: 'bestbuy.com',
      amountMinor: 89_900,
    });
    assert.equal(cc899.winners[0]!.card.id, customCashOnline.id);
    assert.equal(cc899.winners[0]!.estimatedRewardMinor, 2899);
    assert.equal(cc899.winners[0]!.capApplied, true);
    assert.equal(cc899.winners[0]!.appliedCapUsd, 500);
    assert.equal(knownCategoryCapUsd(customCash, 'Gas'), 500);
    assert.equal(knownCategoryCapUsd(customCash, 'Online shopping'), 500);
  });

  it('Item 116: live Offer-stacking ranking flips winner on bestbuy.com $299 and respects expiry, minSpend, host, caps, points, and best-single-offer policy', () => {
    const bce = createCardFromTemplate('amex-blue-cash-everyday', Q4_TODAY); // 3% Online shopping = $8.97
    const goldCash: Card = {
      id: 'gold-cash-test',
      nickname: 'Amex Gold (1.5% eff)',
      templateId: 'amex-gold',
      rates: { 'Online shopping': 1.5, Other: 1.5 },
      comparisonEnabled: true,
      rewardUnit: 'cash-percent',
      rateBasis: 'category',
    };
    const bestBuyOffer: Offer = {
      id: 'offer-bb-25',
      cardId: goldCash.id,
      name: '$25 back on $250+ at Best Buy',
      type: 'cash',
      value: 25,
      minSpend: 250,
      category: 'Any category',
      expiry: '2026-12-31',
      merchantHost: 'bestbuy.com',
    };

    // 1) bestbuy.com $299.00: Amex Gold base $4.48 (floor) + $25 Offer = $29.48 beats Amex BCE $8.97 by +$20.51
    const stacked = rankInstantCards([bce, goldCash], 'Online shopping', Q4_TODAY, {
      hostname: 'www.bestbuy.com',
      amountMinor: 29_900,
      offers: [bestBuyOffer],
    });
    assert.equal(stacked.winners[0]!.card.id, goldCash.id);
    assert.equal(stacked.winners[0]!.baseRewardMinor, 448);
    assert.equal(stacked.winners[0]!.appliedOffer?.id, bestBuyOffer.id);
    assert.equal(stacked.winners[0]!.appliedOffer?.bonusMinor, 2500);
    assert.equal(stacked.winners[0]!.estimatedRewardMinor, 2948);
    assert.equal(stacked.runnersUp[0]!.card.id, bce.id);
    assert.equal(stacked.runnersUp[0]!.estimatedRewardMinor, 897);
    assert.deepEqual(computeInstantSavingsDelta(stacked, 29_900), { deltaMinor: 2051, vs: 'next-best' });
    assert.equal(
      formatInstantPayoutFormula(stacked.winners[0]!, 29_900, 'Online shopping'),
      '$299 × 1.5% ($4.48) + $25 Offer = $29.48',
    );

    // 2) Wrong host (amazon.com) or below minSpend ($200) or expired -> BCE wins cleanly
    const wrongHost = rankInstantCards([bce, goldCash], 'Online shopping', Q4_TODAY, {
      hostname: 'amazon.com',
      amountMinor: 29_900,
      offers: [bestBuyOffer],
    });
    assert.equal(wrongHost.winners[0]!.card.id, bce.id);
    assert.equal(wrongHost.runnersUp[0]!.appliedOffer, undefined);

    const belowMin = rankInstantCards([bce, goldCash], 'Online shopping', Q4_TODAY, {
      hostname: 'bestbuy.com',
      amountMinor: 20_000,
      offers: [bestBuyOffer],
    });
    assert.equal(belowMin.winners[0]!.card.id, bce.id);

    const expiredOffer: Offer = { ...bestBuyOffer, id: 'offer-bb-exp', expiry: '2026-12-01' };
    const expired = rankInstantCards([bce, goldCash], 'Online shopping', Q4_TODAY, {
      hostname: 'bestbuy.com',
      amountMinor: 29_900,
      offers: [expiredOffer],
    });
    assert.equal(expired.winners[0]!.card.id, bce.id);

    // 3) Multiple offers on same card -> picks single highest bonus (no double-stacking)
    const pctCappedOffer: Offer = {
      id: 'offer-bb-20pct',
      cardId: goldCash.id,
      name: '20% back up to $40',
      type: 'percent',
      value: 20,
      minSpend: 100,
      maxBenefit: 40,
      category: 'Online shopping',
      expiry: '',
      bankReview: {
        version: 1,
        source: {
          issuer: 'Amex',
          origin: 'https://www.americanexpress.com',
          capturedAt: '2026-12-01T00:00:00.000Z',
          reader: 'test',
          merchant: 'Best Buy',
          terms: '20% back up to $40',
          expiryText: '',
          enrollmentObserved: 'added',
        },
        merchantHost: 'bestbuy.com',
        reviewedForCardId: goldCash.id,
        paymentChannel: 'direct-online-card',
        activationConfirmed: true,
        conditionsConfirmed: true,
        remainingUseConfirmed: true,
      },
    };
    const exhaustedOffer: Offer = { ...bestBuyOffer, id: 'offer-exhausted', value: 100, remainingCap: 0 };
    const bestSingle = rankInstantCards([bce, goldCash], 'Online shopping', Q4_TODAY, {
      hostname: 'bestbuy.com',
      amountMinor: 29_900,
      offers: [bestBuyOffer, pctCappedOffer, exhaustedOffer],
    });
    assert.equal(bestSingle.winners[0]!.appliedOffer?.id, pctCappedOffer.id);
    assert.equal(bestSingle.winners[0]!.appliedOffer?.bonusMinor, 4000); // capped at $40 instead of $59.80
    assert.equal(bestSingle.winners[0]!.estimatedRewardMinor, 4448);

    // 4) General category points offer uses card's centsPerPoint valuation
    const goldPts = createCardFromTemplate('amex-gold', Q4_TODAY); // 1x @ 1.5cpp
    const ptsOffer: Offer = {
      id: 'offer-pts-2000',
      cardId: goldPts.id,
      name: '2,000 bonus pts on Online shopping',
      type: 'points',
      value: 2000,
      minSpend: null,
      category: 'Online shopping',
      expiry: '',
    };
    const ptsStacked = rankInstantCards([bce, goldPts], 'Online shopping', Q4_TODAY, {
      amountMinor: 29_900,
      offers: [ptsOffer],
    });
    assert.equal(ptsStacked.winners[0]!.card.id, goldPts.id);
    assert.equal(ptsStacked.winners[0]!.appliedOffer?.bonusMinor, 3000); // 2000 * 1.5 cents = $30.00
    assert.equal(ptsStacked.winners[0]!.estimatedRewardMinor, 3448);
    assert.equal(
      formatInstantPayoutFormula(ptsStacked.winners[0]!, 29_900, 'Online shopping'),
      '$299 × 1x × 1.5¢/pt ($4.48) + $30 Offer = $34.48',
    );
  });

  it('localTodayIso uses local calendar date instead of flipping early to UTC on New Year Eve', () => {
    const fakeLocalDec31 = {
      getFullYear: () => 2026,
      getMonth: () => 11,
      getDate: () => 31,
      toISOString: () => '2027-01-01T01:30:00.000Z',
    } as unknown as Date;
    assert.equal(localTodayIso(fakeLocalDec31), '2026-12-31');

    const localObj = new Date(2026, 11, 31, 20, 30, 0);
    assert.equal(localTodayIso(localObj), '2026-12-31');
  });
});
