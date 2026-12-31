import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calculateRecommendations,
  cashPurchaseBinding,
  cashRateFor,
  deriveQuietReminder,
  earnRateFor,
  isCard,
  isRotatingBonus,
  parseWalletStore,
  pathRateBounds,
  selectCashCards,
  type Card,
  type CashSelectionInput,
  type RotatingBonus,
} from '../src/selection';

const reviewedCard = (id: string, nickname: string, extra: Partial<Card> = {}): Card => ({
  id,
  nickname,
  rates: { Dining: 3, Groceries: 1, Gas: 1, Other: 1 },
  comparisonEnabled: true,
  rewardUnit: 'cash-percent',
  rateBasis: 'category',
  rateReview: { reference: `https://example.com/${id}`, checkedOn: '2026-11-04', confirmed: true },
  ...extra,
});

const q4Bonus = (extra: Partial<RotatingBonus> = {}): RotatingBonus => ({
  categories: ['Groceries', 'Gas'],
  ratePercent: 5,
  startsAt: '2026-10-01',
  expiresAt: '2026-12-31',
  activated: true,
  capUsd: 1500,
  ...extra,
});

describe('rotatingBonus validation (wallet.ts)', () => {
  it('accepts valid rotatingBonus with and without capUsd', () => {
    const withCap = reviewedCard('flex', 'Flex', { rotatingBonus: q4Bonus() });
    const withoutCap = reviewedCard('disc', 'Discover', {
      rotatingBonus: { categories: ['Gas'], ratePercent: 5.25, startsAt: '2026-10-01', expiresAt: '2026-10-01', activated: false },
    });
    assert.equal(isRotatingBonus(withCap.rotatingBonus), true);
    assert.equal(isRotatingBonus(withoutCap.rotatingBonus), true);
    assert.equal(isCard(withCap), true);
    assert.equal(isCard(withoutCap), true);
    assert.deepEqual(parseWalletStore({ cards: [withCap, withoutCap], offers: [] }), { cards: [withCap, withoutCap], offers: [] });
  });

  it('rejects malformed rotatingBonus values', () => {
    const badBonuses: unknown[] = [
      null,
      '5%',
      { ...q4Bonus(), categories: [] },
      { ...q4Bonus(), categories: ['Space'] },
      { ...q4Bonus(), ratePercent: 0 },
      { ...q4Bonus(), ratePercent: -5 },
      { ...q4Bonus(), ratePercent: 101 },
      { ...q4Bonus(), ratePercent: 5.125 },
      { ...q4Bonus(), startsAt: '2026-02-30' },
      { ...q4Bonus(), expiresAt: 'not-a-date' },
      { ...q4Bonus(), startsAt: '2026-12-31', expiresAt: '2026-10-01' },
      { ...q4Bonus(), activated: 'yes' },
      { ...q4Bonus(), capUsd: 0 },
      { ...q4Bonus(), capUsd: -100 },
      { ...q4Bonus(), capUsd: 1.001 },
      { ...q4Bonus(), capUsd: 1_000_000 },
      { ...q4Bonus(), capUsd: Number.NaN },
    ];
    for (const rotatingBonus of badBonuses) {
      assert.equal(isRotatingBonus(rotatingBonus), false, `expected reject ${JSON.stringify(rotatingBonus)}`);
      const badCard = { ...reviewedCard('bad', 'Bad'), rotatingBonus };
      assert.equal(isCard(badCard), false);
      assert.throws(() => parseWalletStore({ cards: [badCard], offers: [] }), /^Error: Saved wallet could not be read\.$/);
    }
  });
});

describe('rotatingBonus rate calculation (earnRateFor, cashRateFor, pathRateBounds)', () => {
  it('applies Math.max(base, rotating) during active inclusive window when activated', () => {
    const card = reviewedCard('flex', 'Flex', { rates: { Groceries: 1, Dining: 6, Other: 1 }, rotatingBonus: q4Bonus({ categories: ['Groceries', 'Dining'] }) });
    // Inclusive boundaries
    assert.equal(earnRateFor(card, 'Groceries', '2026-10-01'), 5);
    assert.equal(earnRateFor(card, 'Groceries', '2026-11-15'), 5);
    assert.equal(earnRateFor(card, 'Groceries', '2026-12-31'), 5);
    assert.equal(cashRateFor(card, 'Groceries', '2026-11-15'), 5);
    // Higher base rate wins over lower rotating rate
    assert.equal(earnRateFor(card, 'Dining', '2026-11-15'), 6);
    // Non-matching category keeps base rate
    assert.equal(earnRateFor(card, 'Other', '2026-11-15'), 1);
    // Missing base rate for matching category uses rotating rate
    const sparse = reviewedCard('sparse', 'Sparse', { rates: { Other: 1 }, rotatingBonus: q4Bonus({ categories: ['Gas'] }) });
    assert.equal(earnRateFor(sparse, 'Gas', '2026-11-15'), 5);
  });

  it('auto-drops expired and upcoming rotatingBonus and ignores unactivated rotatingBonus', () => {
    const active = reviewedCard('flex', 'Flex', { rotatingBonus: q4Bonus() });
    assert.equal(earnRateFor(active, 'Groceries', '2026-09-30'), 1); // before startsAt
    assert.equal(earnRateFor(active, 'Groceries', '2027-01-01'), 1); // after expiresAt
    const unactivated = reviewedCard('flex', 'Flex', { rotatingBonus: q4Bonus({ activated: false }) });
    assert.equal(earnRateFor(unactivated, 'Groceries', '2026-11-15'), 1);
  });

  it('bounds PayPal path cleanly when a flat card has an active rotatingBonus', () => {
    const flatWithRotating = reviewedCard('flat-rot', 'Flat + Rotating', {
      rateBasis: 'flat',
      flatRate: 2,
      rates: {},
      rotatingBonus: q4Bonus({ categories: ['Groceries'], ratePercent: 5, activated: true }),
    });
    assert.deepEqual(pathRateBounds(flatWithRotating, 'Groceries', 'direct', '2026-11-15'), {
      lowerBps: 500,
      upperBps: 500,
      categoryMayNotApply: false,
    });
    assert.deepEqual(pathRateBounds(flatWithRotating, 'Groceries', 'paypal', '2026-11-15'), {
      lowerBps: 200,
      upperBps: 500,
      categoryMayNotApply: true,
    });
    // After expiry, flat rate stays 2% on both paths
    assert.deepEqual(pathRateBounds(flatWithRotating, 'Groceries', 'paypal', '2027-01-05'), {
      lowerBps: 200,
      upperBps: 200,
      categoryMayNotApply: false,
    });
  });
});

describe('rotatingBonus in selectCashCards, calculateRecommendations, and deriveQuietReminder', () => {
  const flat2 = reviewedCard('flat', 'Flat 2%', { rateBasis: 'flat', flatRate: 2, rates: {} });

  const makeInput = (cards: Card[], asOf: Date): CashSelectionInput => {
    const input: CashSelectionInput = {
      cards,
      offers: [],
      purchase: {
        revision: 1,
        amount: '120',
        merchantHost: 'grocer.example',
        paymentChannel: 'direct-online-card',
        category: 'Groceries',
        categoryConfirmed: true,
        qualifyingSpend: {},
        cardFacts: Object.fromEntries(cards.map((c) => [c.id, { accepted: 'yes' as const, extraFee: '0' }])),
      },
    };
    input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: asOf.toISOString() };
    return input;
  };

  it('recommends uncapped rotating card during active window and switches back to flat card after expiry', () => {
    const flex = reviewedCard('flex', 'Flex', {
      rateReview: { reference: 'https://example.com/flex', checkedOn: '2026-12-20', confirmed: true },
      rotatingBonus: q4Bonus({ activated: true, capUsd: undefined }),
    });
    const flatRecent = reviewedCard('flat', 'Flat 2%', {
      rateBasis: 'flat',
      flatRate: 2,
      rates: {},
      rateReview: { reference: 'https://example.com/flat', checkedOn: '2026-12-20', confirmed: true },
    });

    const activeDate = new Date('2026-12-25T12:00:00Z');
    const activeResult = selectCashCards(makeInput([flex, flatRecent], activeDate), activeDate);
    assert.equal(activeResult.status, 'recommend');
    assert.deepEqual(activeResult.selectedIds, ['flex']);
    assert.equal(activeResult.candidates.find((c) => c.id === 'flex')!.lowerMinor, 600);

    const expiredDate = new Date('2027-01-02T12:00:00Z');
    const expiredResult = selectCashCards(makeInput([flex, flatRecent], expiredDate), expiredDate);
    assert.equal(expiredResult.status, 'recommend');
    assert.deepEqual(expiredResult.selectedIds, ['flat']);
    assert.equal(expiredResult.candidates.find((c) => c.id === 'flex')!.lowerMinor, 120);

    // calculateRecommendations also respects asOf
    const activeRecs = calculateRecommendations([flex, flatRecent], [], 'Groceries', 120, activeDate);
    assert.equal(activeRecs[0]!.card.id, 'flex');
    assert.equal(activeRecs[0]!.totalMinor, 600);
    const expiredRecs = calculateRecommendations([flex, flatRecent], [], 'Groceries', 120, expiredDate);
    assert.equal(expiredRecs[0]!.card.id, 'flat');
    assert.equal(expiredRecs[0]!.totalMinor, 240);
  });

  it('keeps base rate and adds a non-blocking hint when rotatingBonus is in window but not activated', () => {
    const flex = reviewedCard('flex', 'Flex', { rotatingBonus: q4Bonus({ activated: false }) });
    const asOf = new Date('2026-11-15T12:00:00Z');
    const result = selectCashCards(makeInput([flex, flat2], asOf), asOf);
    assert.equal(result.status, 'recommend');
    assert.deepEqual(result.selectedIds, ['flat']);
    const flexCandidate = result.candidates.find((c) => c.id === 'flex')!;
    assert.equal(flexCandidate.lowerMinor, 120);
    assert.equal(flexCandidate.upperMinor, 120);
    assert.ok(flexCandidate.issues.some((i) => /not activated/i.test(i)), `expected unactivated hint, got ${JSON.stringify(flexCandidate.issues)}`);
  });

  it('deriveQuietReminder respects active vs expired rotatingBonus when no base rate is entered for the site category', () => {
    const rotatingOnly = reviewedCard('rot', 'Rotating Online', {
      rates: { Other: 1 },
      rotatingBonus: q4Bonus({ categories: ['Online shopping'], activated: true }),
    });
    const snapshot = {
      preferences: { version: 1, sites: ['nike.com'] },
      wallet: { cards: [rotatingOnly], offers: [] },
      overrides: {},
    };
    assert.equal(deriveQuietReminder('https://www.nike.com/cart', snapshot, new Date('2026-11-15T12:00:00Z')), true);
    assert.equal(deriveQuietReminder('https://www.nike.com/cart', snapshot, new Date('2027-01-15T12:00:00Z')), false);
  });

  it('P0-6: segments rotating spend cap when purchase exceeds capUsd and reverses winner ($1,000 + $100 5% cap vs 2% flat)', () => {
    const asOf = new Date('2026-11-15T12:00:00Z');
    const cardA = reviewedCard('rot-a', 'Rotating 5%', {
      rates: { Groceries: 1, Other: 1 },
      rotatingBonus: q4Bonus({ categories: ['Groceries'], ratePercent: 5, activated: true, capUsd: 100 }),
    });
    const cardB = reviewedCard('flat-b', 'Flat 2%', {
      rateBasis: 'flat',
      flatRate: 2,
      rates: {},
    });

    const input: CashSelectionInput = {
      cards: [cardA, cardB],
      offers: [],
      purchase: {
        revision: 1,
        amount: '1000',
        merchantHost: 'grocer.example',
        paymentChannel: 'direct-online-card',
        category: 'Groceries',
        categoryConfirmed: true,
        qualifyingSpend: {},
        cardFacts: {
          'rot-a': { accepted: 'yes', extraFee: '0' },
          'flat-b': { accepted: 'yes', extraFee: '0' },
        },
      },
    };
    input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: asOf.toISOString() };

    const result = selectCashCards(input, asOf);
    // Card A: upper = $100*5% + $900*1% = $14.00 (1400¢); lower (cap exhausted) = $1000*1% = $10.00 (1000¢).
    // Card B: $1000*2% = $20.00 (2000¢) > $14.00 -> Card B MUST win!
    assert.equal(result.status, 'recommend');
    assert.deepEqual(result.selectedIds, ['flat-b']);
    const candA = result.candidates.find((c) => c.id === 'rot-a')!;
    const candB = result.candidates.find((c) => c.id === 'flat-b')!;
    assert.equal(candA.lowerMinor, 1000);
    assert.equal(candA.upperMinor, 1400);
    assert.equal(candB.lowerMinor, 2000);
    assert.equal(candB.upperMinor, 2000);
    assert.ok(candA.issues.some((i) => /cap/i.test(i)), `expected cap note in issues, got ${JSON.stringify(candA.issues)}`);

    // calculateRecommendations must also segment at $100 cap ($14.00, never $50.00)
    const recs = calculateRecommendations([cardA, cardB], [], 'Groceries', 1000, asOf);
    assert.equal(recs[0]!.card.id, 'flat-b');
    assert.equal(recs[0]!.totalMinor, 2000);
    assert.equal(recs[1]!.card.id, 'rot-a');
    assert.equal(recs[1]!.totalMinor, 1400);

    // When a flat rival sits inside [1000, 1400] (e.g. 1.2% = $12.00), honest uncertainty -> needs-confirmation
    const flat12 = reviewedCard('flat-12', 'Flat 1.2%', { rateBasis: 'flat', flatRate: 1.2, rates: {} });
    const overlapInput: CashSelectionInput = {
      ...input,
      cards: [cardA, flat12],
      purchase: {
        ...input.purchase,
        cardFacts: {
          'rot-a': { accepted: 'yes', extraFee: '0' },
          'flat-12': { accepted: 'yes', extraFee: '0' },
        },
      },
    };
    overlapInput.confirmation = { binding: cashPurchaseBinding(overlapInput), confirmedAt: asOf.toISOString() };
    const overlapResult = selectCashCards(overlapInput, asOf);
    assert.equal(overlapResult.status, 'needs-confirmation');
    assert.deepEqual(overlapResult.selectedIds, []);

    // PayPal path must also respect the $100 cap on its upper bound ($14.00, not $50.00)
    const paypalInput: CashSelectionInput = {
      cards: [{ ...cardA, paypalLinked: true }],
      offers: [],
      purchase: {
        ...input.purchase,
        cardFacts: { 'rot-a': { accepted: 'yes', extraFee: '0' } },
        paypal: { available: 'yes', extraFee: '0' },
      },
    };
    paypalInput.confirmation = { binding: cashPurchaseBinding(paypalInput), confirmedAt: asOf.toISOString() };
    const paypalResult = selectCashCards(paypalInput, asOf);
    const allCands = [...paypalResult.candidates, ...paypalResult.dominated.map((d) => d.candidate)];
    const ppCand = allCands.find((c) => c.path === 'paypal')!;
    assert.equal(ppCand.upperMinor, 1400);
    assert.equal(ppCand.lowerMinor, 1000);
  });

  it('P0-6: handles sparse card (missing base rate) and valued points card exceeding rotating spend cap', () => {
    const asOf = new Date('2026-11-15T12:00:00Z');
    const sparseRot = reviewedCard('sparse-rot', 'Sparse Rotating', {
      rates: { Other: 1 },
      rotatingBonus: q4Bonus({ categories: ['Groceries'], ratePercent: 5, activated: true, capUsd: 100 }),
    });
    const sparseInput: CashSelectionInput = {
      cards: [sparseRot],
      offers: [],
      purchase: {
        revision: 1,
        amount: '1000',
        merchantHost: 'grocer.example',
        paymentChannel: 'direct-online-card',
        category: 'Groceries',
        categoryConfirmed: true,
        qualifyingSpend: {},
        cardFacts: { 'sparse-rot': { accepted: 'yes', extraFee: '0' } },
      },
    };
    sparseInput.confirmation = { binding: cashPurchaseBinding(sparseInput), confirmedAt: asOf.toISOString() };
    const sparseResult = selectCashCards(sparseInput, asOf);
    const sparseCand = sparseResult.candidates[0]!;
    assert.equal(sparseCand.upperMinor, null);
    assert.equal(sparseCand.lowerMinor, 0);

    const pointsRot = reviewedCard('pts-rot', 'Points Rotating', {
      rewardUnit: 'points',
      centsPerPoint: 1.5,
      rates: { Groceries: 1, Other: 1 },
      rotatingBonus: q4Bonus({ categories: ['Groceries'], ratePercent: 5, activated: true, capUsd: 100 }),
    });
    const ptsInput: CashSelectionInput = {
      cards: [pointsRot],
      offers: [],
      purchase: {
        ...sparseInput.purchase,
        cardFacts: { 'pts-rot': { accepted: 'yes', extraFee: '0' } },
      },
    };
    ptsInput.confirmation = { binding: cashPurchaseBinding(ptsInput), confirmedAt: asOf.toISOString() };
    const ptsResult = selectCashCards(ptsInput, asOf);
    // $100 * 5x * 1.5c = $7.50 (750c) + $900 * 1x * 1.5c = $13.50 (1350c) => upper 2100c; lower = $1000 * 1x * 1.5c = 1500c
    assert.equal(ptsResult.candidates[0]!.upperMinor, 2100);
    assert.equal(ptsResult.candidates[0]!.lowerMinor, 1500);
  });

  it('#7: expands rotating cap bounds for ALL positive amounts (including amount <= capUsd) for both cash and valued points cards', () => {
    const asOf = new Date('2026-11-15T12:00:00Z');
    const cardA = reviewedCard('rot-a', 'Rotating 5%', {
      rates: { Groceries: 1, Other: 1 },
      rotatingBonus: q4Bonus({ categories: ['Groceries'], ratePercent: 5, activated: true, capUsd: 100 }),
    });
    const cardB = reviewedCard('flat-b', 'Flat 2%', {
      rateBasis: 'flat',
      flatRate: 2,
      rates: {},
    });

    const input: CashSelectionInput = {
      cards: [cardA, cardB],
      offers: [],
      purchase: {
        revision: 1,
        amount: '100',
        merchantHost: 'grocer.example',
        paymentChannel: 'direct-online-card',
        category: 'Groceries',
        categoryConfirmed: true,
        qualifyingSpend: {},
        cardFacts: {
          'rot-a': { accepted: 'yes', extraFee: '0' },
          'flat-b': { accepted: 'yes', extraFee: '0' },
        },
      },
    };
    input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: asOf.toISOString() };

    const result = selectCashCards(input, asOf);
    // $100 with $100 cap: upper $5 (500c), lower $1 (100c if cap exhausted) overlaps $2 (200c) -> needs-confirmation
    assert.equal(result.status, 'needs-confirmation');
    assert.deepEqual(result.selectedIds, []);
    const candA = result.candidates.find((c) => c.id === 'rot-a')!;
    assert.equal(candA.lowerMinor, 100);
    assert.equal(candA.upperMinor, 500);

    // Same for valued points card (5x @ 1.5cpp = $7.50 upper, 1x @ 1.5cpp = $1.50 lower vs 2% flat = $2.00)
    const ptsA = reviewedCard('pts-a', 'Points Rot 5x', {
      rewardUnit: 'points',
      centsPerPoint: 1.5,
      rates: { Groceries: 1, Other: 1 },
      rotatingBonus: q4Bonus({ categories: ['Groceries'], ratePercent: 5, activated: true, capUsd: 100 }),
    });
    const ptsInput: CashSelectionInput = {
      ...input,
      cards: [ptsA, cardB],
      purchase: {
        ...input.purchase,
        cardFacts: {
          'pts-a': { accepted: 'yes', extraFee: '0' },
          'flat-b': { accepted: 'yes', extraFee: '0' },
        },
      },
    };
    ptsInput.confirmation = { binding: cashPurchaseBinding(ptsInput), confirmedAt: asOf.toISOString() };
    const ptsResult = selectCashCards(ptsInput, asOf);
    assert.equal(ptsResult.status, 'needs-confirmation');
    assert.equal(ptsResult.candidates.find((c) => c.id === 'pts-a')!.lowerMinor, 150);
    assert.equal(ptsResult.candidates.find((c) => c.id === 'pts-a')!.upperMinor, 750);

    // calculateRecommendations must disclose untracked cap assumption even when amount <= capUsd
    const recs = calculateRecommendations([cardA], [], 'Groceries', 100, asOf);
    assert.ok(recs[0]!.adjustments.some((a) => /cap/i.test(a) && /not tracked|upper/i.test(a)), `expected cap disclosure, got ${JSON.stringify(recs[0]!.adjustments)}`);
  });

  it('#8: PayPal path segments current category and Other independently before taking their interval union', () => {
    const asOf = new Date('2026-11-15T12:00:00Z');
    const makePayPalInput = (card: Card): CashSelectionInput => {
      const input: CashSelectionInput = {
        cards: [{ ...card, paypalLinked: true }],
        offers: [],
        purchase: {
          revision: 1,
          amount: '1000',
          merchantHost: 'grocer.example',
          paymentChannel: 'direct-online-card',
          category: 'Groceries',
          categoryConfirmed: true,
          qualifyingSpend: {},
          cardFacts: { [card.id]: { accepted: 'yes', extraFee: '0' } },
          paypal: { available: 'yes', extraFee: '0' },
        },
      };
      input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: asOf.toISOString() };
      return input;
    };

    // Case 1: Only Other has 5% rotating ($1,000, $100 cap, 1% base); Groceries base is 1%.
    // Upper bound via PayPal MUST be $14 (1400c), NOT $50 (5000c).
    const otherRot = reviewedCard('other-rot', 'Other Rotating', {
      rates: { Groceries: 1, Other: 1 },
      rotatingBonus: q4Bonus({ categories: ['Other'], ratePercent: 5, activated: true, capUsd: 100 }),
    });
    const res1 = selectCashCards(makePayPalInput(otherRot), asOf);
    const all1 = [...res1.candidates, ...res1.dominated.map((d) => d.candidate)];
    const pp1 = all1.find((c) => c.path === 'paypal')!;
    assert.equal(pp1.lowerMinor, 1000);
    assert.equal(pp1.upperMinor, 1400);

    // Case 2: Groceries has 5% rotating ($1,000, $100 cap, 1% base) + Other has fixed 6%.
    // Upper bound via PayPal MUST reach $60 (6000c), NOT compressed to $59 (5900c).
    const catRotOtherHigh = reviewedCard('cat-rot-other-6', 'Cat Rot + Other 6%', {
      rates: { Groceries: 1, Other: 6 },
      rotatingBonus: q4Bonus({ categories: ['Groceries'], ratePercent: 5, activated: true, capUsd: 100 }),
    });
    const res2 = selectCashCards(makePayPalInput(catRotOtherHigh), asOf);
    const all2 = [...res2.candidates, ...res2.dominated.map((d) => d.candidate)];
    const pp2 = all2.find((c) => c.path === 'paypal')!;
    assert.equal(pp2.lowerMinor, 1000);
    assert.equal(pp2.upperMinor, 6000);

    // Case 3: Explicit paypalRate still takes priority over category/Other union.
    const explicitPp = reviewedCard('explicit-pp', 'Explicit PayPal 3%', {
      rates: { Groceries: 1, Other: 6 },
      rotatingBonus: q4Bonus({ categories: ['Groceries'], ratePercent: 5, activated: true, capUsd: 100 }),
      paypalRate: { rateBasis: 'flat', flatRate: 3 },
    });
    const res3 = selectCashCards(makePayPalInput(explicitPp), asOf);
    const all3 = [...res3.candidates, ...res3.dominated.map((d) => d.candidate)];
    const pp3 = all3.find((c) => c.path === 'paypal')!;
    assert.equal(pp3.lowerMinor, 3000);
    assert.equal(pp3.upperMinor, 3000);
  });

  it('#9: segmented integer numerator rounding keeps upperMinor >= lowerMinor ($2 / $1 cap / 1.6% vs 1.5%)', () => {
    const asOf = new Date('2026-11-15T12:00:00Z');
    const rotCard = reviewedCard('rot-16', 'Rot 1.6%', {
      rates: { Groceries: 1.5, Other: 1.5 },
      rotatingBonus: q4Bonus({ categories: ['Groceries'], ratePercent: 1.6, activated: true, capUsd: 1 }),
    });
    const flat15 = reviewedCard('flat-15', 'Flat 1.5%', {
      rateBasis: 'flat',
      flatRate: 1.5,
      rates: {},
    });
    const input: CashSelectionInput = {
      cards: [rotCard, flat15],
      offers: [],
      purchase: {
        revision: 1,
        amount: '2',
        merchantHost: 'grocer.example',
        paymentChannel: 'direct-online-card',
        category: 'Groceries',
        categoryConfirmed: true,
        qualifyingSpend: {},
        cardFacts: {
          'rot-16': { accepted: 'yes', extraFee: '0' },
          'flat-15': { accepted: 'yes', extraFee: '0' },
        },
      },
    };
    input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: asOf.toISOString() };
    const result = selectCashCards(input, asOf);
    const candRot = result.candidates.find((c) => c.id === 'rot-16')!;
    assert.equal(candRot.lowerMinor, 3);
    assert.ok(candRot.upperMinor !== null && candRot.upperMinor >= candRot.lowerMinor, `expected upper >= lower, got [${candRot.lowerMinor}, ${candRot.upperMinor}]`);
    assert.equal(candRot.upperMinor, 3);
    // Both cards earn 3c -> tie (never sole-win for flat15!)
    assert.equal(result.status, 'tie');
    assert.deepEqual(result.selectedIds.sort(), ['flat-15', 'rot-16']);
  });

  it('#10: unactivated rotating bonus hint on points card uses x unit instead of %', () => {
    const asOf = new Date('2026-11-15T12:00:00Z');
    const ptsCard = reviewedCard('pts-unact', 'Points Flex', {
      rewardUnit: 'points',
      centsPerPoint: 1.5,
      rates: { Groceries: 1, Other: 1 },
      rotatingBonus: q4Bonus({ categories: ['Groceries'], ratePercent: 5, activated: false }),
    });
    const result = selectCashCards(makeInput([ptsCard], asOf), asOf);
    const cand = result.candidates[0]!;
    assert.ok(cand.issues.some((i) => /5x/.test(i) && !/5%/.test(i)), `expected 5x unit in unactivated hint, got ${JSON.stringify(cand.issues)}`);
  });
});
