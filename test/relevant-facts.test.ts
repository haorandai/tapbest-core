import assert from 'node:assert/strict';
import test from 'node:test';
import { CATEGORIES, cardFactNeeds, cashPurchaseBinding, compareText, selectCashCards,
  type Card, type CashSelectionInput, type PurchaseCardFacts, type Rates } from '../src/index';
import { forAll, runsFor, type Rng } from './property-testing';

// Ticket #54. Synthetic cards; every expected value below is hand-worked in the ticket, not recomputed from the engine.
const now = new Date('2026-11-04T20:00:00.000Z');
const review = (id: string) => ({ reference: `Synthetic source ${id} v1`, checkedOn: '2026-11-04', confirmed: true });
const flat = (id: string, rate: number, paypal?: number): Card => ({ id, nickname: `Synthetic ${id}`, rates: {}, rewardUnit: 'cash-percent',
  comparisonEnabled: true, rateBasis: 'flat', flatRate: rate, paypalLinked: true, rateReview: review(id),
  ...(paypal === undefined ? {} : { paypalRate: { rateBasis: 'flat' as const, flatRate: paypal } }) });
const A = () => flat('A', 1.5, 3);
const B = (): Card => { const rates: Rates = Object.fromEntries(CATEGORIES.map((c) => [c, c === 'Groceries' ? 4 : 1]));
  return { id: 'B', nickname: 'Synthetic B', rates, rewardUnit: 'cash-percent', comparisonEnabled: true, rateBasis: 'category', paypalLinked: true, rateReview: review('B') }; };
const C = () => flat('C', 2);
const D = () => flat('D', 3.5);
const E = () => flat('E', 3, 3);
const F = () => flat('F', 1);
const SIX = () => [A(), B(), C(), D(), E(), F()];
/** Nothing is entered about any card; PayPal is not offered unless the test says so. */
function blank(cards: Card[], paypal: { available: 'yes' | 'no'; extraFee: string } = { available: 'no', extraFee: '' }, categoryConfirmed = true): CashSelectionInput {
  return { cards, offers: [], purchase: { revision: 1, amount: '120', merchantHost: 'hardware.localhost', paymentChannel: 'direct-online-card',
    category: 'Other', categoryConfirmed, qualifyingSpend: {}, cardFacts: {}, paypal } };
}
const enter = (input: CashSelectionInput, id: string, facts: PurchaseCardFacts) => { input.purchase.cardFacts[id] = facts; return input; };
const run = (input: CashSelectionInput) => { input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: now.toISOString() }; return selectCashCards(input, now); };
const askedIds = (input: CashSelectionInput) => cardFactNeeds(input, now).cards.filter((c) => c.asked).map((c) => c.cardId).sort(compareText);
const skippedIds = (input: CashSelectionInput) => cardFactNeeds(input, now).cards.filter((c) => !c.asked).map((c) => c.cardId).sort(compareText);
const yes0: PurchaseCardFacts = { accepted: 'yes', extraFee: '0' };

test('row 1: six cards, nothing entered: only D is asked; the rest are skipped behind D at $4.20', () => {
  const input = blank(SIX());
  assert.deepEqual(askedIds(input), ['D']); assert.deepEqual(skippedIds(input), ['A', 'B', 'C', 'E', 'F']);
  const needs = cardFactNeeds(input, now);
  assert.equal(needs.thresholdMinor, 420); assert.equal(needs.leader?.cardId, 'D'); assert.equal(needs.leader?.lowerMinor, 420);
  assert.equal(needs.cards.find((c) => c.cardId === 'A')!.bestCaseMinor, 180);
  assert.equal(needs.cards.find((c) => c.cardId === 'E')!.bestCaseMinor, 360);
  assert.equal(run(input).status, 'needs-confirmation');
});
test('row 2: D accepted with no fee: still only D asked; recommend D at $4.20', () => {
  const input = enter(blank(SIX()), 'D', yes0);
  assert.deepEqual(askedIds(input), ['D']); assert.deepEqual(skippedIds(input), ['A', 'B', 'C', 'E', 'F']);
  const r = run(input); assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['D']);
  assert.equal(r.candidates.find((c) => c.id === 'D')!.lowerMinor, 420);
});
test('row 3: D not accepted: D (entered) and E are asked; E at $3.60 leads', () => {
  const input = enter(blank(SIX()), 'D', { accepted: 'no', extraFee: '' });
  assert.deepEqual(askedIds(input), ['D', 'E']); assert.deepEqual(skippedIds(input), ['A', 'B', 'C', 'F']);
  const needs = cardFactNeeds(input, now); assert.equal(needs.leader?.cardId, 'E'); assert.equal(needs.leader?.lowerMinor, 360);
  assert.equal(run(input).status, 'needs-confirmation');
});
test('row 4: D not accepted, E accepted with no fee: recommend E at $3.60', () => {
  const input = enter(enter(blank(SIX()), 'D', { accepted: 'no', extraFee: '' }), 'E', yes0);
  assert.deepEqual(askedIds(input), ['D', 'E']); assert.deepEqual(skippedIds(input), ['A', 'B', 'C', 'F']);
  const r = run(input); assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['E']);
  assert.equal(r.candidates.find((c) => c.id === 'E')!.lowerMinor, 360);
});
test('row 5: category not confirmed: B is asked too, because it can reach $4.80 on Groceries', () => {
  const input = blank(SIX(), undefined, false);
  assert.deepEqual(askedIds(input), ['B', 'D']); assert.deepEqual(skippedIds(input), ['A', 'C', 'E', 'F']);
  assert.equal(run(input).status, 'needs-confirmation');
});
test('row 6: two cards, both entered: both asked, none skipped; recommend A at $1.80', () => {
  const input = enter(enter(blank([A(), C()]), 'C', { accepted: 'no', extraFee: '' }), 'A', yes0);
  assert.deepEqual(askedIds(input), ['A', 'C']); assert.deepEqual(skippedIds(input), []);
  const r = run(input); assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['A']);
  assert.equal(r.candidates.find((c) => c.id === 'A')!.lowerMinor, 180);
});
test('row 7: PayPal offered with no fee: D is asked, the others skipped; recommend D through PayPal at $4.20', () => {
  const input = blank(SIX(), { available: 'yes', extraFee: '0' });
  assert.deepEqual(askedIds(input), ['D']); assert.deepEqual(skippedIds(input), ['A', 'B', 'C', 'E', 'F']);
  const r = run(input); assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['D@paypal']);
  assert.equal(r.candidates.find((c) => c.id === 'D@paypal')!.lowerMinor, 420);
});
test('a typed fee alone marks a card as entered, so it is asked', () => {
  const input = enter(blank(SIX()), 'F', { accepted: 'unknown', extraFee: '0.50' });
  assert.deepEqual(askedIds(input), ['D', 'F']);
});
test('no candidate with a lower bound: every card is asked', () => {
  const input = blank([A(), C()]); input.purchase.amount = '';
  assert.deepEqual(askedIds(input), ['A', 'C']);
  const none = blank([A(), C()]); none.cards.forEach((c) => { delete c.rateReview; });
  assert.deepEqual(askedIds(none), ['A', 'C']);
});
test('unsupported cards are not listed', () => {
  const points: Card = { ...C(), id: 'P', nickname: 'Synthetic P', rewardUnit: 'points' };
  assert.deepEqual(cardFactNeeds(blank([A(), points]), now).cards.map((c) => c.cardId), ['A']);
});

// ---- Property: resolving the facts of every skipped card never changes the result. The generator and check use only the public engine.
type Scenario = { cards: Card[]; amount: number; paypal: 'yes' | 'no'; category: 'Other' | 'Groceries'; confirmed: boolean;
  entered: Array<PurchaseCardFacts | null>; resolutions: PurchaseCardFacts[] };
const RESOLUTIONS: PurchaseCardFacts[] = [yes0, { accepted: 'no', extraFee: '' }, { accepted: 'no', extraFee: '0' },
  { accepted: 'yes', extraFee: '1', feeDoesNotChangeRewards: true }, { accepted: 'yes', extraFee: '0.37', feeDoesNotChangeRewards: true },
  { accepted: 'unknown', extraFee: '0' }, { accepted: 'unknown', extraFee: '2', feeDoesNotChangeRewards: true }];
const genScenario = (rng: Rng): Scenario => {
  const n = rng.int(2, 7);
  const cards = Array.from({ length: n }, (_, i): Card => {
    const id = `P${i}`;
    if (rng.chance(0.35)) {
      const rates: Rates = Object.fromEntries(CATEGORIES.map((c) => [c, c === 'Groceries' ? rng.int(0, 8) : rng.int(0, 3)]));
      return { id, nickname: `Synthetic ${id}`, rates, rewardUnit: 'cash-percent', comparisonEnabled: true, rateBasis: 'category',
        paypalLinked: rng.chance(0.85), rateReview: review(id), ...(rng.chance(0.3) ? { paypalRate: { rateBasis: 'flat' as const, flatRate: rng.int(0, 5) } } : {}) };
    }
    return { ...flat(id, rng.int(0, 8), rng.chance(0.4) ? rng.int(0, 8) : undefined), paypalLinked: rng.chance(0.85) };
  });
  return { cards, amount: rng.int(1, 300), paypal: rng.chance(0.5) ? 'yes' : 'no', category: rng.chance(0.5) ? 'Other' : 'Groceries', confirmed: rng.chance(0.7),
    entered: cards.map(() => rng.chance(0.3) ? rng.pick([yes0, { accepted: 'no', extraFee: '' } as PurchaseCardFacts, { accepted: 'yes', extraFee: '' } as PurchaseCardFacts]) : null),
    resolutions: cards.map(() => rng.pick(RESOLUTIONS)) };
};
const build = (s: Scenario, resolve: (id: string) => PurchaseCardFacts | null) => {
  const input = blank(s.cards, { available: s.paypal, extraFee: '0' }, s.confirmed);
  input.purchase.amount = String(s.amount); input.purchase.category = s.category;
  s.cards.forEach((c, i) => { const f = s.entered[i] ?? resolve(c.id); if (f) input.purchase.cardFacts[c.id] = { ...f }; });
  return input;
};
test('property: resolving every skipped card’s facts never changes the status or the winners', () => {
  forAll('relevant facts', genScenario, (s) => {
    const base = build(s, () => null);
    const skipped = new Set(skippedIds(base));
    const before = run(base);
    const after = run(build(s, (id) => skipped.has(id) ? s.resolutions[s.cards.findIndex((c) => c.id === id)]! : null));
    assert.equal(after.status, before.status);
    assert.deepEqual([...after.selectedIds].sort(compareText), [...before.selectedIds].sort(compareText));
  }, { runs: runsFor(1500) });
});
