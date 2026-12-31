import assert from 'node:assert/strict';
import test from 'node:test';
import { CATEGORIES, cashPurchaseBinding, categoryWhatIf, selectCashCards, compareText,
  type Card, type CashSelectionInput, type Rates } from '../src/index';
import { forAll, runsFor, type Rng } from './property-testing';

// Synthetic fixture for ticket #51 (selected cash cards are all compared; the cap was lifted in #54). Expected values are hand-worked in the ticket.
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
function facts(cards: Card[], category: CashSelectionInput['purchase']['category'] = 'Other', confirmed = true): CashSelectionInput {
  return { cards, offers: [], purchase: { revision: 1, amount: '120', merchantHost: 'hardware.localhost', paymentChannel: 'direct-online-card',
    category, categoryConfirmed: confirmed, qualifyingSpend: {},
    cardFacts: Object.fromEntries(cards.map((c) => [c.id, { accepted: 'yes' as const, extraFee: '0' }])), paypal: { available: 'yes', extraFee: '0' } } };
}
const run = (input: CashSelectionInput) => { input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: now.toISOString() }; return selectCashCards(input, now); };
const minor = (r: ReturnType<typeof selectCashCards>, id: string) => r.candidates.find((c) => c.id === id)?.lowerMinor;

test('A, B, C Groceries: B wins at $4.80', () => {
  const r = run(facts([A(), B(), C()], 'Groceries'));
  assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['B']); assert.equal(minor(r, 'B'), 480);
});
test('A, B, C Other: A through PayPal wins at $3.60', () => {
  const r = run(facts([A(), B(), C()]));
  assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['A@paypal']); assert.equal(minor(r, 'A@paypal'), 360);
});
test('A, B, C, D Other: D wins at $4.20', () => {
  const r = run(facts([A(), B(), C(), D()]));
  assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['D']); assert.equal(minor(r, 'D'), 420);
});
test('A, B, E Other: A through PayPal ties E direct at $3.60; E PayPal is dominated by direct', () => {
  const r = run(facts([A(), B(), E()]));
  assert.equal(r.status, 'tie'); assert.deepEqual([...r.selectedIds].sort(compareText), ['A@paypal', 'E']);
  assert.equal(minor(r, 'A@paypal'), 360); assert.equal(minor(r, 'E'), 360);
  assert.ok(r.dominated.some((d) => d.candidate.id === 'E@paypal' && d.by === 'E'));
});
test('C with unknown acceptance cannot win: A through PayPal still wins', () => {
  const input = facts([A(), B(), C()]); input.purchase.cardFacts.C!.accepted = 'unknown';
  const r = run(input);
  assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['A@paypal']);
});
test('unconfirmed category: needs-confirmation, and the what-if line equals the two-card one', () => {
  const three = run(facts([A(), B(), C()], 'Other', false));
  assert.equal(three.status, 'needs-confirmation');
  const shape = (cards: Card[]) => categoryWhatIf(facts(cards, 'Other', false), CATEGORIES, now).map((e) => [e.category, e.status, e.winners.map((w) => w.candidateId)]);
  assert.deepEqual(shape([A(), B(), C()]), shape([A(), B()]));
});
test('five and six supported cards are all compared, with no refusal', () => {
  const five = run(facts([A(), B(), C(), D(), E()]));
  assert.equal(five.status, 'recommend'); assert.deepEqual(five.selectedIds, ['D']);
  const six = run(facts([A(), B(), C(), D(), E(), { ...C(), id: 'F', nickname: 'Synthetic F', flatRate: 1 }]));
  assert.equal(six.status, 'recommend'); assert.deepEqual(six.selectedIds, ['D']); assert.equal(minor(six, 'D'), 420);
  assert.ok(six.candidates.some((c) => c.id === 'F'));
});
test('empty selection asks for the cards to compare', () => {
  const cards = [A(), B()].map((c) => ({ ...c, comparisonEnabled: false }));
  const r = selectCashCards(facts(cards), now);
  assert.equal(r.status, 'empty');
  assert.ok(r.issues.includes('Select the cash cards to compare. You do not need to list your full wallet.'));
});

// Independent brute-force oracle: no engine helpers. Whole dollars and whole percents so every reward is a whole number of cents.
type Spec = { rate: number; paypal: number | null };
type World = { amount: number; paypalAvailable: boolean; specs: Spec[] };
const NAMES = ['A', 'B', 'C', 'D'];
function oracle(w: World): string[] {
  const best: Array<{ id: string; cents: number }> = [];
  w.specs.forEach((s, i) => {
    let id = NAMES[i]!; let cents = w.amount * s.rate; // dollars * percent = cents
    if (w.paypalAvailable && s.paypal !== null && w.amount * s.paypal > cents) { id = `${id}@paypal`; cents = w.amount * s.paypal; }
    best.push({ id, cents });
  });
  const top = Math.max(...best.map((b) => b.cents));
  return best.filter((b) => b.cents === top).map((b) => b.id);
}
const genWorld = (rng: Rng): World => ({ amount: rng.int(1, 400), paypalAvailable: rng.chance(0.7),
  specs: Array.from({ length: rng.int(3, 4) }, () => ({ rate: rng.int(0, 8), paypal: rng.chance(0.5) ? rng.int(0, 8) : null })) });
test('property: winner set equals an independent brute-force oracle for three or four flat cards', () => {
  forAll('four-card winner oracle', genWorld, (w) => {
    const cards = w.specs.map((s, i) => flat(NAMES[i]!, s.rate, s.paypal ?? undefined));
    const input = facts(cards); input.purchase.amount = String(w.amount); input.purchase.paypal!.available = w.paypalAvailable ? 'yes' : 'no';
    const r = run(input); const expected = oracle(w).sort(compareText);
    assert.deepEqual([...r.selectedIds].sort(compareText), expected);
    assert.equal(r.status, expected.length === 1 ? 'recommend' : 'tie');
  }, { runs: runsFor(400) });
});
