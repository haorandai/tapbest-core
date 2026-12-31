import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { demoData, calculateRecommendations, getRecommendationLeaders, type Card, type Category, type Offer, compareText } from '../src/index';

const asOf = new Date('2026-10-30T12:00:00');

function makeCard(id: string, rates: Card['rates'] = {}, caveat?: string): Card {
  return { id, nickname: id, rates, caveat };
}

function makeOffer(overrides: Partial<Offer> = {}): Offer {
  return {
    id: 'offer',
    cardId: 'card',
    name: 'Test offer',
    type: 'cash',
    value: 5,
    minSpend: 0,
    category: 'Any category',
    expiry: '',
    expiryStatus: 'none',
    stacking: 'stackable',
    ...overrides,
  };
}

function recommend(
  cards: Card[],
  offers: Offer[],
  category: Category | '',
  amount = 120,
) {
  return calculateRecommendations(cards, offers, category, amount, asOf);
}

describe('reward calculations', () => {
  it('excludes a stored offer that has no name instead of throwing', () => {
    // The wallet parser tolerates a missing name, so the calculator must not assume one.
    const nameless = { ...makeOffer(), name: undefined } as unknown as Offer;
    const result = recommend([makeCard('card', { Dining: 1 })], [nameless], 'Dining');
    assert.equal(result[0]!.counted.length, 0);
    assert.ok(result[0]!.excluded.some((reason) => reason.startsWith('Unnamed offer has missing terms')), String(result[0]!.excluded));
    assert.equal(result[0]!.totalMinor, 120);
  });

  it('returns all best whole-cent estimates instead of a fractional-cent winner', () => {
    const cards = [makeCard('a', { Dining: 1.5 }), makeCard('b', { Dining: 1.6 })];
    for (const order of [cards, [...cards].reverse()]) {
      const result = recommend(order, [], 'Dining', 1.01);
      assert.deepEqual(result.map((item) => item.totalMinor), [1, 1]);
      assert.deepEqual(getRecommendationLeaders(result).map(({ card }) => card.id).sort(compareText), ['a', 'b']);
    }
  });

  it('keeps a known zero estimate ahead of an unknown card, without inventing a zero tie', () => {
    const result = recommend([makeCard('unknown'), makeCard('zero', { Dining: 0 })], [], 'Dining');
    assert.deepEqual(result.map(({ card }) => card.id), ['zero', 'unknown']);
    assert.deepEqual(getRecommendationLeaders(result).map(({ card }) => card.id), ['zero']);
    assert.deepEqual(getRecommendationLeaders(recommend([makeCard('unknown')], [], 'Dining')), []);
  });

  it('rejects invalid purchase precision, excessive amounts and invalid rates', () => {
    for (const amount of [0, -1, 1.001, 1_000_000, NaN, Infinity]) {
      const result = recommend([makeCard('card', { Dining: 1.5 })], [makeOffer()], 'Dining', amount);
      assert.equal(result[0]!.hasKnown, false);
      assert.equal(result[0]!.counted.length, 0);
      assert.deepEqual(getRecommendationLeaders(result), []);
    }
    for (const rate of [NaN, Infinity, -1, 100.01, 1.001]) {
      assert.equal(recommend([makeCard('card', { Dining: rate })], [], 'Dining')[0]!.hasRate, false);
    }
  });

  it('uses cents for exact threshold boundaries and non-mutating cap allocation', () => {
    const offer = makeOffer({ type: 'percent', value: 100, minSpend: 0.29, remainingCap: 0.27, sharedLimit: { group: 'g', remaining: 0.26 } });
    const before = structuredClone(offer);
    assert.equal(recommend([makeCard('card')], [offer], 'Dining', 0.28)[0]!.counted.length, 0);
    const result = recommend([makeCard('card', { Dining: 100 })], [offer], 'Dining', 0.29)[0]!;
    assert.equal(result.base, 0.29);
    assert.equal(result.counted[0]!.amount, 0.26);
    assert.equal(result.totalMinor, 55);
    assert.equal(result.total, 0.55);
    assert.deepEqual(offer, before);
    assert.match(result.adjustments[0]!, /\$0\.26/);
  });

  it('excludes rollover expiry dates and fractional-cent offer terms', () => {
    const result = recommend([makeCard('card')], [
      makeOffer({ expiryStatus: 'date', expiry: '2026-02-30' }),
      makeOffer({ id: 'minimum', minSpend: 1.001 }),
      makeOffer({ id: 'cash', value: 0.001 }),
      makeOffer({ id: 'cap', remainingCap: 0.001 }),
    ], 'Dining')[0]!;
    assert.equal(result.counted.length, 0);
    assert.equal(result.excluded.length, 4);
    assert.match(result.excluded[0]!, /unreadable expiry/);
  });

  it('explains sub-cent rewards without falsely reporting an exhausted cap', () => {
    const result = recommend([makeCard('card')], [makeOffer({ type: 'percent', value: 1 })], 'Dining', 0.01)[0]!;
    assert.match(result.excluded[0]!, /below one cent/);
    assert.doesNotMatch(result.excluded[0]!, /cap is exhausted/);
  });

  it('compares the whole compatible set against exclusive offers regardless of order', () => {
    const cards = [makeCard('card', { Dining: 2 })];
    const offers = [
      makeOffer({ id: 'a', value: 6 }),
      makeOffer({ id: 'b', value: 6 }),
      makeOffer({ id: 'exclusive', value: 10, stacking: 'exclusive' }),
    ];
    for (const order of [offers, [...offers].reverse()]) {
      const result = recommend(cards, order, 'Dining', 100)[0]!;
      assert.equal(result.total, 14);
      assert.equal(result.counted.length, 2);
      assert.match(result.excluded.join(), /stacking restrictions/);
    }
    const result = recommend(cards, [...offers, makeOffer({ id: 'best', value: 15, stacking: 'exclusive' })], 'Dining', 100)[0]!;
    assert.equal(result.total, 17);
    assert.deepEqual(result.counted.map(({ offer }) => offer.id), ['best']);
  });

  it('applies individual and shared caps to offer rewards, without capping base rewards', () => {
    const offers = [
      makeOffer({ id: 'percent', type: 'percent', value: 20, remainingCap: 8, sharedLimit: { group: 'promo', remaining: 10 } }),
      makeOffer({ id: 'cash', value: 9, sharedLimit: { group: 'promo', remaining: 10 } }),
    ];
    for (const order of [offers, [...offers].reverse()]) {
      const result = recommend([makeCard('card', { Dining: 2 })], order, 'Dining', 100)[0]!;
      assert.equal(result.total, 12);
      assert.equal(result.counted.reduce((sum, item) => sum + item.amount, 0), 10);
      assert.ok(result.adjustments.length > 0);
    }
    assert.equal(offers[0]!.sharedLimit!.remaining, 10);
  });

  it('chooses an exclusive alternative after capping the stackable set', () => {
    const offers = [
      makeOffer({ id: 'a', value: 10, sharedLimit: { group: 'promo', remaining: 6 } }),
      makeOffer({ id: 'b', value: 10, sharedLimit: { group: 'promo', remaining: 6 } }),
      makeOffer({ id: 'c', value: 9, stacking: 'exclusive' }),
    ];
    assert.equal(recommend([makeCard('card')], offers, 'Dining')[0]!.total, 9);
  });

  it('uses the lowest shared balance even from an ineligible offer, scoped to its card', () => {
    const offers = [
      makeOffer({ id: 'a', value: 10, sharedLimit: { group: 'promo', remaining: 8 } }),
      makeOffer({ id: 'b', category: 'Gas', sharedLimit: { group: 'promo', remaining: 3 } }),
      makeOffer({ id: 'c', cardId: 'other', sharedLimit: { group: 'promo', remaining: 1 } }),
    ];
    assert.equal(recommend([makeCard('card')], offers, 'Dining')[0]!.total, 3);
  });

  it('excludes unknown stacking terms, exhausted caps and invalid caps', () => {
    for (const terms of [
      { stacking: undefined }, { stacking: 'unknown' as const },
      { remainingCap: null }, { remainingCap: -1 }, { remainingCap: NaN }, { remainingCap: Infinity }, { remainingCap: 0 },
      { sharedLimit: { group: '', remaining: 10 } },
      { sharedLimit: { group: 'promo', remaining: null } },
      { sharedLimit: { group: 'promo', remaining: 0 } },
      { sharedLimit: { group: 'promo', remaining: -1 } },
    ]) {
      const result = recommend([makeCard('card')], [makeOffer(terms)], 'Dining')[0]!;
      assert.equal(result.total, 0);
      assert.equal(result.counted.length, 0);
      assert.equal(result.excluded.length, 1);
    }
  });

  it('does not estimate a shared group with an unknown remaining balance', () => {
    const offers = [
      makeOffer({ id: 'a', sharedLimit: { group: 'promo', remaining: 10 } }),
      makeOffer({ id: 'b', category: 'Gas', sharedLimit: { group: 'promo', remaining: null } }),
    ];
    assert.equal(recommend([makeCard('card')], offers, 'Dining')[0]!.total, 0);
  });

  it('shows the seeded $120 Nike demo estimate of $1.80 for Freedom Unlimited', () => {
    const results = recommend(demoData.cards, demoData.offers, 'Online shopping', 120);
    const freedomUnlimited = results.find(({ card }) => card.id === 'card-cedar');

    assert.equal(freedomUnlimited?.base, 1.8);
    assert.equal(freedomUnlimited?.total, 1.8);
    assert.equal(results[0]?.card.id, 'card-cedar');
  });

  it('calculates percentage and fixed-cash offers, then ranks highest total first', () => {
    const cards = [makeCard('lower', { Dining: 1 }), makeCard('higher', { Dining: 2 })];
    const offers = [
      makeOffer({ id: 'percent', cardId: 'lower', type: 'percent', value: 2, category: 'Dining' }),
      makeOffer({ id: 'cash', cardId: 'higher', type: 'cash', value: 4 }),
    ];
    const results = recommend(cards, offers, 'Dining', 100);

    assert.deepEqual(results.map(({ card }) => card.id), ['higher', 'lower']);
    assert.equal(results[0]?.total, 6);
    assert.equal(results[1]?.total, 3);
  });

  it('treats zero rates as known and keeps missing category rates unestimated', () => {
    const results = recommend([
      makeCard('known-zero', { Dining: 0 }),
      makeCard('missing', { Groceries: 3 }),
    ], [], 'Dining');

    const knownZero = results.find(({ card }) => card.id === 'known-zero');
    const missing = results.find(({ card }) => card.id === 'missing');
    assert.equal(knownZero?.hasRate, true);
    assert.equal(knownZero?.hasKnown, true);
    assert.equal(knownZero?.total, 0);
    assert.equal(missing?.hasRate, false);
    assert.equal(missing?.hasKnown, false);
    assert.equal(missing?.total, 0);
  });

  it('requires the minimum spend and matching category before counting an offer', () => {
    const offer = makeOffer({ minSpend: 50, category: 'Dining' });

    assert.equal(recommend([makeCard('card')], [offer], 'Dining', 49)[0]?.counted.length, 0);
    assert.equal(recommend([makeCard('card')], [offer], 'Travel', 100)[0]?.counted.length, 0);
    assert.equal(recommend([makeCard('card')], [offer], 'Dining', 50)[0]?.total, 5);
    assert.equal(recommend([makeCard('card')], [makeOffer({ ...offer, category: 'Any category' })], 'Travel')[0]?.total, 5);
  });

  it('includes unexpired and no-expiry offers but excludes unknown, malformed, and expired dates', () => {
    const cards = [makeCard('card')];
    const offers = [
      makeOffer({ id: 'current', value: 2, expiry: '2026-10-30', expiryStatus: 'date' }),
      makeOffer({ id: 'no-expiry', value: 3, expiry: '', expiryStatus: 'none' }),
      makeOffer({ id: 'expired', expiry: '2026-10-29', expiryStatus: 'date' }),
      makeOffer({ id: 'unknown', expiry: '', expiryStatus: 'unknown' }),
      makeOffer({ id: 'unreadable', expiry: 'not-a-date', expiryStatus: 'date' }),
      makeOffer({ id: 'missing-date', expiry: '', expiryStatus: 'date' }),
    ];
    const result = recommend(cards, offers, 'Dining')[0];

    assert.equal(result?.total, 5);
    assert.deepEqual(result?.counted.map(({ offer }) => offer.id), ['current', 'no-expiry']);
    assert.equal(result?.excluded.length, 4);
  });

  it('counts offers only for their assigned card', () => {
    const results = recommend(
      [makeCard('card-a'), makeCard('card-b')],
      [makeOffer({ cardId: 'card-a', value: 7 })],
      'Dining',
    );

    assert.equal(results.find(({ card }) => card.id === 'card-a')?.total, 7);
    assert.equal(results.find(({ card }) => card.id === 'card-b')?.total, 0);
  });

  it('does not convert points or conditional caveats into guaranteed cash', () => {
    const card = makeCard('card', { Dining: 1.5 }, 'A conditional bonus requires activation.');
    const results = recommend(
      [card],
      [makeOffer({ type: 'points', value: 1200 })],
      'Dining',
      120,
    );
    const result = results[0];

    assert.equal(result?.base, 1.8);
    assert.equal(result?.total, 1.8);
    assert.equal(result?.counted.length, 0);
    assert.match(result?.excluded[0] ?? '', /no redemption value/);
    assert.equal(card.caveat, 'A conditional bonus requires activation.');
  });

  it('rejects incomplete terms and invalid minimum-spend values', () => {
    const results = recommend([makeCard('card')], [
      makeOffer({ id: 'missing-minimum', minSpend: null }),
      makeOffer({ id: 'not-a-number', minSpend: Number.NaN }),
      makeOffer({ id: 'negative-minimum', minSpend: -1 }),
      makeOffer({ id: 'missing-expiry', expiry: '', expiryStatus: undefined }),
    ], 'Dining');

    assert.equal(results[0]?.counted.length, 0);
    assert.equal(results[0]?.excluded.length, 4);
  });
});
