import assert from 'node:assert/strict';
import test from 'node:test';
import { categoryWhatIf, cashPurchaseBinding, describeWhatIf, CATEGORIES, PURCHASE_CONFIRMATION_MS,
  type Card, type CashSelectionInput, type Rates } from '../src/index';

// Same synthetic wallet as payment-paths.test.ts: A pays 3% through PayPal and 1.5% elsewhere,
// B pays 4% on Groceries and 1% elsewhere. On $120: Groceries -> B direct $4.80, Other -> A via PayPal $3.60.
const now = new Date('2026-11-03T20:00:00.000Z');
const review = (id: string) => ({ reference: `Synthetic source ${id} v1`, checkedOn: '2026-11-03', confirmed: true });
const cardA = (): Card => ({ id: 'A', nickname: 'Synthetic A', rates: {}, rewardUnit: 'cash-percent', comparisonEnabled: true,
  rateBasis: 'flat', flatRate: 1.5, paypalRate: { rateBasis: 'flat', flatRate: 3 }, paypalLinked: true, rateReview: review('A') });
const cardB = (): Card => {
  const rates: Rates = Object.fromEntries(CATEGORIES.map((c) => [c, c === 'Groceries' ? 4 : 1]));
  return { id: 'B', nickname: 'Synthetic B', rates, rewardUnit: 'cash-percent', comparisonEnabled: true,
    rateBasis: 'category', paypalLinked: true, rateReview: review('B') };
};
/** The shopper confirmed every fact except the category. */
function input(confirmed = true): CashSelectionInput {
  const i: CashSelectionInput = { cards: [cardA(), cardB()], offers: [],
    purchase: { revision: 1, amount: '120', merchantHost: 'hardware.localhost', paymentChannel: 'direct-online-card',
      category: 'Groceries', categoryConfirmed: false, qualifyingSpend: {},
      cardFacts: { A: { accepted: 'yes', extraFee: '0' }, B: { accepted: 'yes', extraFee: '0' } },
      paypal: { available: 'yes', extraFee: '0' } } };
  if (confirmed) i.confirmation = { binding: cashPurchaseBinding(i), confirmedAt: now.toISOString() };
  return i;
}

test('Groceries and Other give different winners from the same confirmed facts', () => {
  const [g, o] = categoryWhatIf(input(), ['Groceries', 'Other'], now);
  assert.equal(g!.category, 'Groceries'); assert.equal(g!.status, 'recommend');
  assert.deepEqual(g!.winners.map((w) => [w.cardId, w.path, w.lowerMinor, w.upperMinor]), [['B', 'direct', 480, 480]]);
  assert.equal(o!.category, 'Other'); assert.equal(o!.status, 'recommend');
  assert.deepEqual(o!.winners.map((w) => [w.cardId, w.path, w.lowerMinor, w.upperMinor]), [['A', 'paypal', 360, 360]]);
});

test('over every category the winners group into a named category and "Any other category"', () => {
  assert.equal(describeWhatIf(categoryWhatIf(input(), CATEGORIES, now)),
    'If Groceries: pay Synthetic B directly $4.80. Any other category: PayPal with Synthetic A $3.60.');
});

test('categories that share a recommendation are named together, in the order of the category list', () => {
  const i = input(false);
  i.cards = [cardA(), { ...cardB(), rates: Object.fromEntries(CATEGORIES.map((c) => [c, c === 'Groceries' || c === 'Dining' || c === 'Gas' ? 4 : 1])) }];
  i.confirmation = { binding: cashPurchaseBinding(i), confirmedAt: now.toISOString() };
  assert.equal(describeWhatIf(categoryWhatIf(i, CATEGORIES, now)),
    'If Dining, Groceries or Gas: pay Synthetic B directly $4.80. Any other category: PayPal with Synthetic A $3.60.');
});

test('the same winner at different amounts stays one group and shows the range', () => {
  const i = input(false);
  i.cards = [cardA(), { ...cardB(), rates: Object.fromEntries(CATEGORIES.map((c) => [c, c === 'Groceries' ? 4 : c === 'Dining' ? 3.5 : 1])) }];
  i.confirmation = { binding: cashPurchaseBinding(i), confirmedAt: now.toISOString() };
  assert.equal(describeWhatIf(categoryWhatIf(i, CATEGORIES, now)),
    'If Dining or Groceries: pay Synthetic B directly $4.20 to $4.80. Any other category: PayPal with Synthetic A $3.60.');
});

test('a partial category list is named category by category, never as "any other category"', () => {
  assert.equal(describeWhatIf(categoryWhatIf(input(), ['Groceries', 'Other'], now)),
    'If Groceries: pay Synthetic B directly $4.80. If Other: PayPal with Synthetic A $3.60.');
});

test('no line when every category has the same winner', () => {
  const i = input(false);
  i.cards = [{ ...cardA(), paypalLinked: false, paypalRate: undefined }, { ...cardB(), rates: Object.fromEntries(CATEGORIES.map((c) => [c, 1])) }];
  i.purchase.paypal = undefined;
  i.confirmation = { binding: cashPurchaseBinding(i), confirmedAt: now.toISOString() };
  assert.equal(describeWhatIf(categoryWhatIf(i, CATEGORIES, now)), '');
});

test('the what-if leaves the shopper input untouched and never marks the category confirmed', () => {
  const i = input();
  const before = JSON.stringify(i);
  categoryWhatIf(i, ['Groceries'], now);
  assert.equal(JSON.stringify(i), before);
  assert.equal(i.purchase.categoryConfirmed, false);
});

test('without a current purchase confirmation no category gets a winner', () => {
  const entries = categoryWhatIf(input(false), ['Groceries', 'Other'], now);
  assert.deepEqual(entries.map((e) => [e.status, e.winners.length]), [['needs-confirmation', 0], ['needs-confirmation', 0]]);
  assert.equal(describeWhatIf(categoryWhatIf(input(false), CATEGORIES, now)), '');
});

test('an expired confirmation gives no winner either', () => {
  const later = new Date(now.getTime() + PURCHASE_CONFIRMATION_MS + 1);
  assert.ok(categoryWhatIf(input(), ['Groceries'], later).every((e) => e.winners.length === 0));
});

test('a tie lists both choices once', () => {
  const i = input(false);
  i.cards = [{ ...cardA(), paypalLinked: false, flatRate: 2, paypalRate: undefined },
    { ...cardB(), rates: Object.fromEntries(CATEGORIES.map((c) => [c, c === 'Dining' ? 2 : 1])) }];
  i.purchase.paypal = undefined;
  i.confirmation = { binding: cashPurchaseBinding(i), confirmedAt: now.toISOString() };
  const [e] = categoryWhatIf(i, ['Dining'], now);
  assert.equal(e!.status, 'tie');
  assert.equal(describeWhatIf(categoryWhatIf(i, CATEGORIES, now)),
    'If Dining: tie between pay Synthetic A directly and pay Synthetic B directly $2.40. Any other category: pay Synthetic A directly $2.40.');
});

test('a confirmed fee larger than the reward prints as a negative amount, never as "$-1.-90"', () => {
  // Hand-worked on $120 with a $5.00 confirmed fee on every direct path and no PayPal:
  // Groceries: B 4% = $4.80 - $5.00 = -$0.20 (A 1.5% = $1.80 - $5.00 = -$3.20). Other: A 1.5% = -$3.20 (B 1% = $1.20 - $5.00 = -$3.80).
  const i = input(false);
  i.cards = [{ ...cardA(), paypalLinked: false, paypalRate: undefined }, { ...cardB(), paypalLinked: false }];
  i.purchase.paypal = undefined;
  i.purchase.cardFacts = { A: { accepted: 'yes', extraFee: '5.00', feeDoesNotChangeRewards: true }, B: { accepted: 'yes', extraFee: '5.00', feeDoesNotChangeRewards: true } };
  i.confirmation = { binding: cashPurchaseBinding(i), confirmedAt: now.toISOString() };
  const [g, o] = categoryWhatIf(i, ['Groceries', 'Other'], now);
  assert.deepEqual(g!.winners.map((w) => [w.cardId, w.lowerMinor, w.upperMinor]), [['B', -20, -20]]);
  assert.deepEqual(o!.winners.map((w) => [w.cardId, w.lowerMinor, w.upperMinor]), [['A', -320, -320]]);
  assert.equal(describeWhatIf(categoryWhatIf(i, CATEGORIES, now)),
    'If Groceries: pay Synthetic B directly -$0.20. Any other category: pay Synthetic A directly -$3.20.');
});
