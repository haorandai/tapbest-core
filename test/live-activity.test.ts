import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildLiveActivityCategoryBundle,
  buildLiveActivitySnapshot,
  createCardFromTemplate,
  isLiveActivityRuleValid,
  LIVE_ACTIVITY_BUNDLE_CATEGORIES,
  LIVE_ACTIVITY_LIMITS,
  LIVE_ACTIVITY_SCHEMA_VERSION,
  resolveCardSkin,
  sanitizeLiveActivityText,
  type Card,
} from '../src/selection';

const Q4_TODAY = '2026-12-19';

describe('Live Activity compact snapshot contract (tapbest-core/selection)', () => {
  it('builds a deterministic Dynamic Island & Lock Screen snapshot with valued points, runners-up (max 2), and quick categories', () => {
    const gold = createCardFromTemplate('amex-gold', Q4_TODAY); // 4x Dining @ 1.5cpp = 6.0%
    const bilt = createCardFromTemplate('bilt-mastercard', Q4_TODAY); // 3x Dining @ 1.5cpp = 4.5%
    const csp = createCardFromTemplate('chase-sapphire-preferred', Q4_TODAY); // 3x Dining @ 1.25cpp = 3.75%
    const cfu = createCardFromTemplate('chase-freedom-unlimited', Q4_TODAY); // 3% Dining = 3.0%

    const snap = buildLiveActivitySnapshot([cfu, csp, bilt, gold], {
      category: 'Dining',
      todayIso: Q4_TODAY,
    });

    assert.equal(snap.schemaVersion, LIVE_ACTIVITY_SCHEMA_VERSION);
    assert.equal(snap.asOfDate, Q4_TODAY);
    assert.equal(snap.status, 'ready');
    assert.equal(snap.category, 'Dining');
    assert.equal(snap.isEveryday, false);
    assert.equal(snap.categoryLabel, 'Dining');
    assert.deepEqual(snap.privacy, {
      localOnly: true,
      structuredIdentifiersScrubbed: true,
      containsAccountNumbers: false,
    });

    assert.ok(snap.bestCard);
    assert.equal(snap.cardSkin, 'amex-gold');
    assert.equal(snap.bestCard.shortName, 'Amex Gold');
    assert.equal(snap.bestCard.rateLabel, '4x');
    assert.equal(snap.bestCard.effectiveLabel, '≈ 6.0%');
    assert.equal(snap.bestCard.effectiveTenThousandths, 60_000);
    assert.equal(snap.bestCard.isPoints, true);
    assert.equal(snap.bestCard.centsPerPoint, 1.5);
    assert.equal(snap.bestCard.isTie, false);
    assert.equal(snap.bestCard.tiedCount, 1);

    // Strictly capped at 2 runner-ups even when 3 exist
    assert.equal(snap.runnersUp.length, 2);
    assert.deepEqual(
      snap.runnersUp.map((r) => [r.shortName, r.rateLabel, r.effectiveTenThousandths]),
      [
        ['Bilt Obsidian (2.0)', '3x', 45_000],
        ['Chase Sapphire Preferred', '3x', 37_500],
      ],
    );

    // Dynamic Island slot length limits
    const di = snap.dynamicIsland;
    assert.ok(di.compactLeading.length > 0 && di.compactLeading.length <= LIVE_ACTIVITY_LIMITS.compactLeadingMax);
    assert.ok(di.compactTrailing.length > 0 && di.compactTrailing.length <= LIVE_ACTIVITY_LIMITS.compactTrailingMax);
    assert.ok(di.minimal.length > 0 && di.minimal.length <= LIVE_ACTIVITY_LIMITS.minimalMax);
    assert.equal(di.compactLeading, 'Amex Gold');
    assert.equal(di.minimal, '4x');
    assert.match(di.compactTrailing, /4x/);
    assert.match(di.expanded.reason, /1\.5¢\/pt/);
    assert.equal(di.expanded.runnersUp.length, 2);

    // Quick categories support fast switching without recomputation
    assert.ok(snap.quickCategories.length >= 6);
    const diningQuick = snap.quickCategories.find((q) => q.category === 'Dining');
    assert.ok(diningQuick);
    assert.equal(diningQuick.selected, true);
    assert.equal(diningQuick.topCardShortName, 'Amex Gold');
    assert.equal(diningQuick.effectiveTenThousandths, 60_000);

    // Pure determinism: repeated invocation with same inputs yields deep-equal JSON
    const snap2 = buildLiveActivitySnapshot([cfu, csp, bilt, gold], {
      category: 'Dining',
      todayIso: Q4_TODAY,
    });
    assert.deepEqual(snap2, snap);
  });

  it('surfaces quarterly 5% activation alert before activation and active cap reminder after activation', () => {
    const flex = createCardFromTemplate('chase-freedom-flex', Q4_TODAY); // 5% Q4 Groceries/Gas, $1500 cap, unactivated
    const cfu = createCardFromTemplate('chase-freedom-unlimited', Q4_TODAY); // 1.5% Groceries

    const before = buildLiveActivitySnapshot([flex, cfu], { category: 'Groceries', todayIso: Q4_TODAY });
    assert.equal(before.status, 'ready');
    assert.equal(before.bestCard?.shortName, 'Chase Freedom Unlimited');
    assert.ok(before.rotatingAlert);
    assert.equal(before.rotatingAlert.kind, 'activate');
    assert.equal(before.rotatingAlert.quarter, 'Q4');
    assert.equal(before.rotatingAlert.ratePercent, 5);
    assert.equal(before.rotatingAlert.capUsd, 1500);
    assert.match(before.rotatingAlert.message, /Activate.*Q4.*5%/i);
    assert.match(before.rotatingAlert.message, /\$1,500/);
    assert.ok(before.rotatingAlert.message.length <= LIVE_ACTIVITY_LIMITS.alertMax);

    const groceriesQuick = before.quickCategories.find((q) => q.category === 'Groceries');
    assert.equal(groceriesQuick?.hasUnactivatedBonus, true);

    const activatedFlex: Card = { ...flex, rotatingBonus: { ...flex.rotatingBonus!, activated: true } };
    const after = buildLiveActivitySnapshot([activatedFlex, cfu], { category: 'Groceries', todayIso: Q4_TODAY });
    assert.equal(after.bestCard?.shortName, 'Chase Freedom Flex');
    assert.equal(after.bestCard?.rotatingApplied, true);
    assert.equal(after.bestCard?.rotatingQuarter, 'Q4');
    assert.equal(after.bestCard?.rotatingCapUsd, 1500);
    assert.ok(after.rotatingAlert);
    assert.equal(after.rotatingAlert.kind, 'active-cap');
    assert.match(after.rotatingAlert.message, /Q4.*5%/);
    assert.match(after.rotatingAlert.message, /\$1,500/);
    assert.equal(after.dynamicIsland.compactTrailing, '5% Q4');
    assert.equal(after.dynamicIsland.minimal, '5%');
  });

  it('handles exact ties and empty/unrated wallets gracefully without fabricating a winner', () => {
    const empty = buildLiveActivitySnapshot([], { category: 'Dining', todayIso: Q4_TODAY });
    assert.equal(empty.status, 'empty-wallet');
    assert.equal(empty.cardSkin, 'default');
    assert.equal(empty.bestCard, null);
    assert.deepEqual(empty.runnersUp, []);
    assert.equal(empty.rotatingAlert, null);
    assert.equal(empty.dynamicIsland.minimal, '--');
    assert.equal(empty.dynamicIsland.compactTrailing, '--');
    assert.ok(empty.dynamicIsland.compactLeading.length > 0 && empty.dynamicIsland.compactLeading.length <= LIVE_ACTIVITY_LIMITS.compactLeadingMax);
    assert.match(empty.reason, /Add cards/i);

    const unvaluedPoints: Card = {
      id: 'pts-only',
      nickname: 'Mystery Points',
      rates: {},
      comparisonEnabled: true,
      rewardUnit: 'points',
      rateBasis: 'flat',
      flatRate: 4,
    };
    const noRates = buildLiveActivitySnapshot([unvaluedPoints], { category: 'Dining', todayIso: Q4_TODAY });
    assert.equal(noRates.status, 'no-rates');
    assert.equal(noRates.bestCard, null);
    assert.equal(noRates.dynamicIsland.minimal, '--');

    const doubleCash = createCardFromTemplate('citi-double-cash', Q4_TODAY);
    const activeCash = createCardFromTemplate('wells-fargo-active-cash', Q4_TODAY);
    const tied = buildLiveActivitySnapshot([doubleCash, activeCash], { category: '', todayIso: Q4_TODAY });
    assert.equal(tied.status, 'tie');
    assert.equal(tied.isEveryday, true);
    assert.equal(tied.bestCard?.isTie, true);
    assert.equal(tied.bestCard?.tiedCount, 2);
    assert.match(tied.dynamicIsland.compactLeading, /2 tied/i);
    assert.equal(tied.dynamicIsland.minimal, '2%');
  });

  it('enforces privacy guardrails: strips card numbers, last-4 digits, emails, phones, SSNs, and clips long text', () => {
    const leakyCards: Card[] = [
      {
        id: 'card-secret-4111222233334444',
        nickname: 'Sapphire 4111-2222-3333-4444 ending in 9876 alice@example.com',
        rates: { Dining: 4, Other: 1 },
        comparisonEnabled: true,
        rewardUnit: 'cash-percent',
        rateBasis: 'category',
      },
      {
        id: 'card-runner-ssn',
        nickname: 'Everyday •••• 5555 (312-555-0199) SSN 123-45-6789 acct #998877',
        rates: { Dining: 2, Other: 2 },
        comparisonEnabled: true,
        rewardUnit: 'cash-percent',
        rateBasis: 'category',
      },
      {
        id: 'card-pure-digits',
        nickname: '4111 1111 1111 1111 x4321',
        rates: { Dining: 1, Other: 1 },
        comparisonEnabled: true,
        rewardUnit: 'cash-percent',
        rateBasis: 'category',
      },
    ];

    const snap = buildLiveActivitySnapshot(leakyCards, {
      category: 'Dining',
      todayIso: Q4_TODAY,
      contextLabel: 'Merchant 4111 2222 3333 4444 bob@corp.test',
      includeContextLabel: true,
    });

    const serialized = JSON.stringify(snap);
    assert.doesNotMatch(serialized, /4111/);
    assert.doesNotMatch(serialized, /9876/);
    assert.doesNotMatch(serialized, /5555/);
    assert.doesNotMatch(serialized, /4321/);
    assert.doesNotMatch(serialized, /alice@example\.com|bob@corp\.test/);
    assert.doesNotMatch(serialized, /312-555-0199|123-45-6789|998877/);

    // Pure-digit nickname falls back cleanly to a neutral label rather than empty string
    assert.equal(sanitizeLiveActivityText('4111 1111 1111 1111', 20, 'Selected card'), 'Selected card');
    // Bare trailing last-4 digits without prefix markers are also scrubbed
    assert.equal(sanitizeLiveActivityText('Chase Sapphire 4242', 36, 'Card'), 'Chase Sapphire');
    assert.equal(sanitizeLiveActivityText('Amex Gold 1008', 36, 'Card'), 'Amex Gold');

    // Context label is omitted unless explicitly opted in (privacy-by-default Lock Screen)
    const privateDefault = buildLiveActivitySnapshot(leakyCards, {
      category: 'Dining',
      todayIso: Q4_TODAY,
      contextLabel: 'Private Neighborhood Cafe',
    });
    assert.doesNotMatch(JSON.stringify(privateDefault), /Private Neighborhood Cafe/);

    // Strict length clipping invariant across long nicknames
    const longCard: Card = {
      id: 'long-1',
      nickname: 'Extremely Long Custom Card Nickname Exceeding Every Slot Limit',
      rates: { Dining: 3 },
      comparisonEnabled: true,
      rewardUnit: 'cash-percent',
      rateBasis: 'category',
    };
    const clipped = buildLiveActivitySnapshot([longCard], { category: 'Dining', todayIso: Q4_TODAY });
    assert.ok(clipped.dynamicIsland.compactLeading.length <= LIVE_ACTIVITY_LIMITS.compactLeadingMax);
    assert.ok(clipped.dynamicIsland.compactTrailing.length <= LIVE_ACTIVITY_LIMITS.compactTrailingMax);
    assert.ok(clipped.dynamicIsland.minimal.length <= LIVE_ACTIVITY_LIMITS.minimalMax);
    assert.ok(clipped.dynamicIsland.expanded.title.length <= LIVE_ACTIVITY_LIMITS.titleMax);
    assert.ok(clipped.dynamicIsland.expanded.reason.length <= LIVE_ACTIVITY_LIMITS.subtitleMax);
    assert.ok(clipped.bestCard!.shortName.length <= LIVE_ACTIVITY_LIMITS.titleMax);
  });

  it('precomputes a 7-category scrubbed Live Activity bundle for zero-latency Widget Extension switching', () => {
    const gold = createCardFromTemplate('amex-gold', Q4_TODAY); // 4x Dining & Groceries
    const flex = createCardFromTemplate('chase-freedom-flex', Q4_TODAY); // Q4 5% Groceries/Gas (unactivated)
    const activatedFlex: Card = { ...flex, rotatingBonus: { ...flex.rotatingBonus!, activated: true } };
    const bce = createCardFromTemplate('amex-blue-cash-everyday', Q4_TODAY); // 3% Online shopping / Gas / Groceries
    const doubleCash = createCardFromTemplate('citi-double-cash', Q4_TODAY); // 2% flat

    const bundle = buildLiveActivityCategoryBundle([gold, activatedFlex, bce, doubleCash], {
      todayIso: Q4_TODAY,
      nowEpochMs: 1_797_724_800_000,
    });

    assert.equal(bundle.schemaVersion, LIVE_ACTIVITY_SCHEMA_VERSION);
    assert.equal(bundle.asOfDate, Q4_TODAY);
    assert.equal(bundle.generatedAtEpochMs, 1_797_724_800_000);
    assert.deepEqual(bundle.privacy, {
      localOnly: true,
      structuredIdentifiersScrubbed: true,
      containsAccountNumbers: false,
    });

    // Exactly the 7 core spending categories
    assert.deepEqual(
      [...LIVE_ACTIVITY_BUNDLE_CATEGORIES],
      ['Groceries', 'Dining', 'Gas', 'Travel', 'Online shopping', 'Drugstores', 'Other'],
    );
    assert.deepEqual(Object.keys(bundle.categories), [...LIVE_ACTIVITY_BUNDLE_CATEGORIES]);

    // Each category has its own ranked winner & privacy metadata
    assert.equal(bundle.categories.Dining.bestCard?.shortName, 'Amex Gold');
    assert.equal(bundle.categories.Dining.bestCard?.rateLabel, '4x');
    assert.equal(bundle.categories.Groceries.bestCard?.shortName, 'Amex Gold'); // 4x @ 1.5cpp = 6.0% > 5% cash
    assert.equal(bundle.categories.Gas.bestCard?.shortName, 'Amex Blue Cash Everyday'); // 3% Gas (Freedom Flex Q4 2026 is Groceries/Dining)
    assert.equal(bundle.categories['Online shopping'].bestCard?.shortName, 'Amex Blue Cash Everyday');
    assert.equal(bundle.categories['Online shopping'].bestCard?.rateLabel, '3%');
    assert.equal(bundle.categories.Other.bestCard?.shortName, 'Citi Double Cash');
    assert.equal(bundle.categories.Other.bestCard?.rateLabel, '2%');

    // Without Amex Gold, activated Freedom Flex Q4 5% wins Groceries & Dining with rotatingApplied: true
    const flexBundle = buildLiveActivityCategoryBundle([activatedFlex, bce, doubleCash], {
      todayIso: Q4_TODAY,
      nowEpochMs: 1_797_724_800_000,
    });
    assert.equal(flexBundle.categories.Groceries.bestCard?.shortName, 'Chase Freedom Flex');
    assert.equal(flexBundle.categories.Groceries.bestCard?.rotatingApplied, true);
    assert.equal(flexBundle.categories.Dining.bestCard?.shortName, 'Chase Freedom Flex');
    assert.equal(flexBundle.categories.Dining.bestCard?.rotatingApplied, true);

    for (const cat of LIVE_ACTIVITY_BUNDLE_CATEGORIES) {
      const snap = bundle.categories[cat];
      assert.equal(snap.schemaVersion, LIVE_ACTIVITY_SCHEMA_VERSION);
      assert.equal(snap.category, cat);
      assert.deepEqual(snap.privacy, {
        localOnly: true,
        structuredIdentifiersScrubbed: true,
        containsAccountNumbers: false,
      });
    }

    // Deterministic output for identical inputs
    const bundle2 = buildLiveActivityCategoryBundle([gold, activatedFlex, bce, doubleCash], {
      todayIso: Q4_TODAY,
      nowEpochMs: 1_797_724_800_000,
    });
    assert.deepEqual(bundle2, bundle);
  });

  it('scrubs all PII and card numbers across every category in the precomputed Live Activity bundle', () => {
    const leakyCard: Card = {
      id: 'pan-4111222233334444',
      nickname: 'Sapphire 4111-2222-3333-4444 ending in 9876 user@example.com (312-555-0199)',
      rates: {
        Groceries: 4,
        Dining: 4,
        Gas: 3,
        Travel: 5,
        'Online shopping': 3,
        Drugstores: 3,
        Other: 2,
      },
      comparisonEnabled: true,
      rewardUnit: 'cash-percent',
      rateBasis: 'category',
    };

    const bundle = buildLiveActivityCategoryBundle([leakyCard], {
      todayIso: Q4_TODAY,
      nowEpochMs: 1_797_724_800_000,
      contextLabel: 'Secret Store 5555 alice@corp.test',
    });

    const serialized = JSON.stringify(bundle);
    assert.doesNotMatch(serialized, /4111|9876|5555|user@example\.com|alice@corp\.test|312-555-0199|Secret Store/);
    assert.equal(bundle.categories.Dining.cardSkin, 'default');
  });

  it('maps cardSkin strictly to known starter slugs or default without leaking custom IDs or PII', () => {
    const flex = createCardFromTemplate('chase-freedom-flex', Q4_TODAY);
    const gold = createCardFromTemplate('amex-gold', Q4_TODAY);
    const custom: Card = {
      id: 'card-secret-pan-4111222233334444',
      nickname: 'My Custom Card 9876',
      rates: { Dining: 4 },
      comparisonEnabled: true,
      rewardUnit: 'cash-percent',
      rateBasis: 'category',
    };
    assert.equal(resolveCardSkin(flex), 'chase-freedom-flex');
    assert.equal(resolveCardSkin(gold), 'amex-gold');
    assert.equal(resolveCardSkin(custom), 'default');
    assert.equal(resolveCardSkin(null), 'default');
    // Boundary check: prefix without hyphen must not falsely match
    assert.equal(resolveCardSkin({ id: 'card-chase-freedom-flex2-abc', nickname: 'Flex 2' }), 'default');
    // P1-B: explicit templateId takes precedence; custom cards with starter nickname or legacy custom ID must NOT falsely match
    assert.equal(resolveCardSkin({ id: 'custom-random-1', nickname: 'Amex Gold' }), 'default');
    assert.equal(resolveCardSkin({ id: 'card-amex-gold-custom', nickname: 'My Gold' }), 'default');
    assert.equal(resolveCardSkin({ id: 'custom-random-2', nickname: 'My Dining Card', templateId: 'amex-gold' }), 'amex-gold');
    assert.equal(resolveCardSkin({ id: 'card-amex-gold-123-1', nickname: 'My Card', templateId: 'unknown-slug' }), 'default');
  });

  it('P0-3 & #6: records exclusive UTC midnight upper bound (min next-day, rule-expiry next-day) and stays valid at 23:59:59.500Z', () => {
    const flex = createCardFromTemplate('chase-freedom-flex', '2026-12-31');
    const activatedFlex: Card = { ...flex, rotatingBonus: { ...flex.rotatingBonus!, activated: true } };
    const snap = buildLiveActivitySnapshot([activatedFlex], {
      category: 'Gas',
      todayIso: '2026-12-31',
      nowEpochMs: Date.parse('2026-12-31T20:00:00.000Z'),
    });
    assert.equal(snap.computedOn, '2026-12-31');
    assert.equal(snap.computedAtEpochMs, Date.parse('2026-12-31T20:00:00.000Z'));
    assert.equal(snap.rulesValidThrough, '2026-12-31');
    assert.equal(snap.rulesValidThroughEpochMs, Date.parse('2027-01-01T00:00:00.000Z'));

    // #6: Last 999 ms of the day must remain valid; exact next-day 00:00:00.000Z is expired.
    assert.equal(isLiveActivityRuleValid('2026-12-31', '2026-12-31', Date.parse('2026-12-31T23:59:59.500Z')), true);
    assert.equal(isLiveActivityRuleValid('2026-12-31', '2026-12-31', Date.parse('2026-12-31T23:59:59.999Z')), true);
    assert.equal(isLiveActivityRuleValid('2026-12-31', '2026-12-31', Date.parse('2027-01-01T00:00:00.000Z')), false);

    // #6: Computed on Dec 20 with Q4 bonus expiring Dec 31 -> exclusive upper bound caps at Dec 21 00:00:00.000Z.
    const dec20Snap = buildLiveActivitySnapshot([activatedFlex], {
      category: 'Gas',
      todayIso: '2026-12-20',
      nowEpochMs: Date.parse('2026-12-20T23:55:00.000Z'),
    });
    assert.equal(dec20Snap.computedOn, '2026-12-20');
    assert.equal(dec20Snap.rulesValidThrough, '2026-12-31');
    assert.equal(dec20Snap.rulesValidThroughEpochMs, Date.parse('2026-12-21T00:00:00.000Z'));
    assert.equal(isLiveActivityRuleValid('2026-12-20', '2026-12-31', Date.parse('2026-12-20T23:59:59.500Z')), true);
    assert.equal(isLiveActivityRuleValid('2026-12-20', '2026-12-31', Date.parse('2026-12-21T00:00:00.000Z')), false);

    const bundle = buildLiveActivityCategoryBundle([activatedFlex], {
      todayIso: '2026-12-31',
      nowEpochMs: Date.parse('2026-12-31T20:00:00.000Z'),
      walletRevision: 7,
    });
    assert.equal(bundle.computedOn, '2026-12-31');
    assert.equal(bundle.rulesValidThrough, '2026-12-31');
    assert.equal(bundle.rulesValidThroughEpochMs, Date.parse('2027-01-01T00:00:00.000Z'));
    assert.equal(bundle.walletRevision, 7);
    assert.equal(bundle.categories.Gas.computedAtEpochMs, Date.parse('2026-12-31T20:00:00.000Z'));
  });

  it('#2: narrows privacy metadata to structuredIdentifiersScrubbed without over-claiming zero PII on user nicknames', () => {
    const custom = createCardFromTemplate('amex-gold', Q4_TODAY);
    const snap = buildLiveActivitySnapshot([custom], { category: 'Dining', todayIso: Q4_TODAY });
    assert.deepEqual(snap.privacy, {
      localOnly: true,
      structuredIdentifiersScrubbed: true,
      containsAccountNumbers: false,
    });
    assert.equal('containsPii' in snap.privacy, false);
  });

  it('P1-B: deduplicates unactivated challenger from runnersUp, formats points rotating as x, and keeps mixed-unit ties order-independent', () => {
    // 1. Challenger dedup: Flex (1% base, 5% unactivated Q4 Groceries) must not appear in runnersUp when shown in rotatingAlert
    const cfu = createCardFromTemplate('chase-freedom-unlimited', Q4_TODAY); // 1.5% Groceries
    const flex = createCardFromTemplate('chase-freedom-flex', Q4_TODAY); // 1% base, 5% unactivated
    const other = createCardFromTemplate('discover-it-cash-back', Q4_TODAY); // 1% Groceries
    const dedupSnap = buildLiveActivitySnapshot([cfu, flex, other], { category: 'Groceries', todayIso: Q4_TODAY });
    assert.equal(dedupSnap.rotatingAlert?.kind, 'activate');
    assert.equal(dedupSnap.runnersUp.some((r) => r.shortName.includes('Freedom Flex')), false);

    // 2. Points rotating card renders `x` and effective %, never `%`
    const ptsRotating: Card = {
      id: 'pts-rot-1',
      nickname: 'Points Flex',
      rates: { Gas: 1, Other: 1 },
      comparisonEnabled: true,
      rewardUnit: 'points',
      centsPerPoint: 1.5,
      rateBasis: 'category',
      rotatingBonus: { categories: ['Gas'], ratePercent: 5, startsAt: '2026-10-01', expiresAt: '2026-12-31', activated: true, capUsd: 1500 },
    };
    const ptsSnap = buildLiveActivitySnapshot([ptsRotating], { category: 'Gas', todayIso: Q4_TODAY });
    assert.equal(ptsSnap.bestCard?.rateLabel, '5x');
    assert.match(ptsSnap.dynamicIsland.compactTrailing, /5x/);
    assert.doesNotMatch(ptsSnap.reason, /(?<!\.)\b5%/);
    assert.match(ptsSnap.reason, /5x.*7\.5%/);
    assert.doesNotMatch(ptsSnap.rotatingAlert?.message ?? '', /5%/);
    assert.match(ptsSnap.rotatingAlert?.message ?? '', /5x/);

    // 3. Mixed-unit tie (2x @ 1.5c = 3% vs 3% cash) is order-independent and uses effective % + default skin
    const pts3: Card = {
      id: 'pts-tie',
      nickname: 'Points TwoX',
      rates: { Dining: 2, Other: 1 },
      comparisonEnabled: true,
      rewardUnit: 'points',
      centsPerPoint: 1.5,
      rateBasis: 'category',
      templateId: 'amex-gold',
    };
    const cash3: Card = {
      id: 'cash-tie',
      nickname: 'Cash ThreePct',
      rates: { Dining: 3, Other: 1 },
      comparisonEnabled: true,
      rewardUnit: 'cash-percent',
      rateBasis: 'category',
      templateId: 'capital-one-savor',
    };
    const tieAB = buildLiveActivitySnapshot([pts3, cash3], { category: 'Dining', todayIso: Q4_TODAY });
    const tieBA = buildLiveActivitySnapshot([cash3, pts3], { category: 'Dining', todayIso: Q4_TODAY });
    assert.equal(tieAB.status, 'tie');
    assert.equal(tieAB.bestCard?.rateLabel, '3%');
    assert.equal(tieBA.bestCard?.rateLabel, '3%');
    assert.equal(tieAB.dynamicIsland.minimal, '3%');
    assert.equal(tieBA.dynamicIsland.minimal, '3%');
    assert.equal(tieAB.cardSkin, 'default');
    assert.equal(tieBA.cardSkin, 'default');
  });
});
