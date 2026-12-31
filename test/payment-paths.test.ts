import assert from 'node:assert/strict';
import test from 'node:test';
import { allPathCandidates, cashPurchaseBinding, chooseRewardRange, purchaseConfirmationIsCurrent, selectCashCards, CATEGORIES, type Card, type CashSelectionInput, type Offer, type Rates, compareText } from '../src/index';

// Synthetic fixture. Card A uses the public PayPal Cashback Mastercard rates (3% when chosen at
// PayPal checkout, 1.5% elsewhere; https://www.paypal.com/us/digital-wallet/manage-money/paypal-cashback-mastercard, checked
// 2026-11-03); card B is a made-up grocery card (4% Groceries, 1% everywhere else).
const now = new Date('2026-11-03T20:00:00.000Z');
const review = (id: string) => ({ reference: `Synthetic source ${id} v1`, checkedOn: '2026-11-03', confirmed: true });
function cardA(): Card {
  return { id: 'A', nickname: 'Synthetic A', rates: {}, rewardUnit: 'cash-percent', comparisonEnabled: true,
    rateBasis: 'flat', flatRate: 1.5, paypalRate: { rateBasis: 'flat', flatRate: 3 }, paypalLinked: true, rateReview: review('A') };
}
function cardB(): Card {
  const rates: Rates = Object.fromEntries(CATEGORIES.map((c) => [c, c === 'Groceries' ? 4 : 1]));
  return { id: 'B', nickname: 'Synthetic B', rates, rewardUnit: 'cash-percent', comparisonEnabled: true,
    rateBasis: 'category', paypalLinked: true, rateReview: review('B') };
}
function facts(category: CashSelectionInput['purchase']['category'] = 'Other', categoryConfirmed = true): CashSelectionInput {
  return { cards: [cardA(), cardB()], offers: [],
    purchase: { revision: 1, amount: '120', merchantHost: 'hardware.localhost', paymentChannel: 'direct-online-card',
      category, categoryConfirmed, qualifyingSpend: {},
      cardFacts: { A: { accepted: 'yes', extraFee: '0' }, B: { accepted: 'yes', extraFee: '0' } },
      paypal: { available: 'yes', extraFee: '0' } } };
}
const result = (input: CashSelectionInput) => {
  input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: now.toISOString() };
  return selectCashCards(input, now);
};
const row = (r: ReturnType<typeof selectCashCards>, id: string) => r.candidates.find((c) => c.id === id);
/** A synthetic "$15 back on $100+" offer, reviewed for paying card `cardId` directly. */
const offerFor = (cardId: string): Offer => ({ id: `offer-${cardId}`, cardId, name: 'Synthetic $15 back', type: 'cash', value: 15,
  minSpend: 100, category: 'Any category', expiry: '2026-12-31', expiryStatus: 'date', stacking: 'stackable', remainingCap: 15,
  localReview: { reference: 'Synthetic terms v1', merchantHost: 'hardware.localhost', reviewedForCardId: cardId,
    reviewedAt: now.toISOString(), conditionsConfirmed: true, activationConfirmed: true, remainingUseConfirmed: true } });
const withOffer = (input: CashSelectionInput, cardId: string) => {
  input.offers = [offerFor(cardId)]; input.purchase.qualifyingSpend = { [`offer-${cardId}`]: '120' }; return input;
};

test('Other confirmed: paying A through PayPal wins at $3.60', () => {
  const r = result(facts('Other'));
  assert.equal(r.status, 'recommend');
  assert.deepEqual(r.selectedIds, ['A@paypal']);
  const a = row(r, 'A@paypal')!;
  assert.equal(a.path, 'paypal');
  assert.equal(a.lowerMinor, 360); assert.equal(a.upperMinor, 360);
});

test('Groceries confirmed: paying B directly wins at $4.80; dominated paths are pruned per card', () => {
  const r = result(facts('Groceries'));
  assert.equal(r.status, 'recommend');
  assert.deepEqual(r.selectedIds, ['B']);
  assert.equal(row(r, 'B')!.lowerMinor, 480);
  assert.deepEqual(r.candidates.map((c) => c.id).sort(compareText), ['A@paypal', 'B']);
  assert.deepEqual(r.dominated.map((d) => [d.candidate.id, d.by]).sort((a, b) => compareText(String(a), String(b))), [['A', 'A@paypal'], ['B@paypal', 'B']]);
});

test('category not confirmed: A via PayPal and B direct both remain possible', () => {
  const r = result(facts('Other', false));
  assert.equal(r.status, 'needs-confirmation');
  assert.deepEqual([...r.selectedIds].sort(compareText), []);
  assert.deepEqual(r.candidates.map((c) => c.id).sort(compareText), ['A@paypal', 'B']);
  const b = row(r, 'B')!; assert.equal(b.lowerMinor, 120); assert.equal(b.upperMinor, 480);
  assert.equal(row(r, 'A@paypal')!.lowerMinor, 360);
  assert.match(r.issues.join(' '), /category/i);
});

test('PayPal not offered: Other picks A direct at $1.80, Groceries still picks B direct at $4.80', () => {
  const other = facts('Other'); other.purchase.paypal!.available = 'no';
  const r = result(other);
  assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['A']);
  assert.equal(row(r, 'A')!.lowerMinor, 180);
  const groceries = facts('Groceries'); groceries.purchase.paypal!.available = 'no';
  const g = result(groceries);
  assert.deepEqual(g.selectedIds, ['B']); assert.equal(row(g, 'B')!.lowerMinor, 480);
});

test('a card without a PayPal rate shows a category-may-not-apply range on the PayPal path', () => {
  const input = facts('Groceries'); input.purchase.cardFacts.B!.accepted = 'unknown';
  const r = result(input);
  const bp = row(r, 'B@paypal')!;
  assert.equal(bp.lowerMinor, 120); assert.equal(bp.upperMinor, 480);
  assert.match(bp.issues.join(' '), /may not apply when paying through PayPal/);
});

test('the direct candidate keeps the card id and the purchase without PayPal facts stays direct-only', () => {
  const input = facts('Other'); delete input.purchase.paypal;
  const r = result(input);
  assert.deepEqual(r.candidates.map((c) => c.id), ['A', 'B']);
  assert.ok(r.candidates.every((c) => c.path === 'direct'));
  assert.deepEqual(r.selectedIds, ['A']); assert.deepEqual(r.dominated, []);
});

test('changing PayPal facts or a card PayPal setting invalidates the confirmation', () => {
  const base = facts('Other');
  const binding = cashPurchaseBinding(base);
  const edits: ((i: CashSelectionInput) => void)[] = [
    (i) => { i.purchase.paypal!.available = 'unknown'; },
    (i) => { i.purchase.paypal!.extraFee = '1'; },
    (i) => { i.cards[0]!.paypalLinked = false; },
    (i) => { i.cards[0]!.paypalRate = { rateBasis: 'flat', flatRate: 2 }; },
  ];
  for (const edit of edits) { const next = facts('Other'); edit(next); assert.notEqual(cashPurchaseBinding(next), binding); }
});

test('a direct-reviewed offer still counts toward the PayPal upper bound, so that path is not pruned', () => {
  // Regression from review: the PayPal path used to collapse its upper bound to the exact calculation,
  // which excludes the offer, so A via PayPal was pruned although it could reach $18.60.
  const r = result(withOffer(facts('Other'), 'A'));
  const a = row(r, 'A')!, ap = row(r, 'A@paypal')!;
  assert.equal(a.lowerMinor, 1680); assert.equal(a.upperMinor, 1680);
  assert.equal(ap.lowerMinor, 360); assert.equal(ap.upperMinor, 1860);
  assert.equal(r.status, 'needs-confirmation');
  assert.ok(!r.dominated.some((d) => d.candidate.id === 'A@paypal'));
});

test('issue prefixes name the path once both paths are compared', () => {
  const input = facts('Other', false);
  const r = result(input);
  assert.ok(r.issues.some((i) => i.startsWith('Synthetic B paid directly: ')), r.issues.join('\n'));
  assert.ok(!r.issues.some((i) => i.startsWith('Synthetic B: ')));
});

// Offers (#2). Fixture as above plus a reviewed "$15 back on $100+" offer on card B.
test('with the B offer, Groceries: B direct wins at $19.80', () => {
  const r = result(withOffer(facts('Groceries'), 'B'));
  assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['B']);
  const b = row(r, 'B')!; assert.equal(b.lowerMinor, 1980); assert.equal(b.upperMinor, 1980);
});

test('with the B offer, Other: B direct wins at $16.20 and the offer flips the path away from A via PayPal', () => {
  const without = result(facts('Other'));
  assert.deepEqual(without.selectedIds, ['A@paypal']);
  const r = result(withOffer(facts('Other'), 'B'));
  assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['B']);
  const b = row(r, 'B')!; assert.equal(b.lowerMinor, 1620); assert.equal(b.upperMinor, 1620);
});

test('with the B offer, category not confirmed: B direct is still recommended', () => {
  const r = result(withOffer(facts('Other', false), 'B'));
  assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds, ['B']);
  const b = row(r, 'B')!; assert.equal(b.lowerMinor, 1620); assert.equal(b.upperMinor, 1980);
});

test('with the B offer, Other: unknown PayPal availability or unknown PayPal fee cannot change the winner', () => {
  const availability = withOffer(facts('Other'), 'B'); availability.purchase.paypal!.available = 'unknown';
  const a = result(availability);
  assert.equal(a.status, 'recommend'); assert.deepEqual(a.selectedIds, ['B']); assert.equal(row(a, 'B')!.lowerMinor, 1620);
  const fee = withOffer(facts('Other'), 'B'); fee.purchase.paypal!.extraFee = '';
  const f = result(fee);
  assert.equal(f.status, 'recommend'); assert.deepEqual(f.selectedIds, ['B']); assert.equal(row(f, 'B')!.lowerMinor, 1620);
});

test('without the offer, Other: unknown PayPal availability or unknown PayPal fee needs confirmation', () => {
  const availability = facts('Other'); availability.purchase.paypal!.available = 'unknown';
  const a = result(availability);
  assert.equal(a.status, 'needs-confirmation'); assert.deepEqual(a.selectedIds, []);
  assert.match(a.issues.join(' '), /Whether this checkout offers PayPal is unknown/);
  const fee = facts('Other'); fee.purchase.paypal!.extraFee = '';
  const f = result(fee);
  assert.equal(f.status, 'needs-confirmation'); assert.deepEqual(f.selectedIds, []);
  assert.match(f.issues.join(' '), /PayPal extra fee is unknown/);
});

test('an offer reviewed for direct payment is flagged "may not apply via PayPal" and stays in the upper bound', () => {
  const r = result(withOffer(facts('Other'), 'A'));
  const ap = row(r, 'A@paypal')!;
  assert.ok(ap.issues.some((i) => /Synthetic \$15 back: may not apply via PayPal/.test(i)), ap.issues.join('\n'));
  assert.equal(ap.lowerMinor, 360); assert.equal(ap.upperMinor, 1860);
  assert.ok(!row(r, 'A')!.issues.some((i) => /via PayPal/.test(i)));
  // Even when the PayPal path is pruned from the list, its record still carries the reason.
  const pruned = result(withOffer(facts('Groceries'), 'B'));
  const bp = allPathCandidates(pruned).find((c) => c.id === 'B@paypal')!;
  assert.ok(bp.issues.some((i) => /may not apply via PayPal/.test(i)));
  // An offer for another merchant cannot apply anywhere, so it is not flagged.
  const other = withOffer(facts('Other'), 'A'); other.offers[0]!.localReview!.merchantHost = 'elsewhere.localhost';
  assert.ok(!row(result(other), 'A@paypal')!.issues.some((i) => /via PayPal/.test(i)));
});

test('PayPal fees must be non-negative dollar amounts; invalid input is flagged and never priced', () => {
  for (const bad of ['-1', '-0.01', '1.005', 'abc', '1e2']) {
    const input = facts('Other'); input.purchase.paypal!.extraFee = bad;
    const ap = row(result(input), 'A@paypal')!;
    assert.equal(ap.lowerMinor, null, `fee ${bad}`);
    assert.match(ap.issues.join(' '), /PayPal extra fee must be 0 or more dollars/, `fee ${bad}`);
    assert.equal(result(input).status, 'needs-confirmation', `fee ${bad}`);
  }
  const ok = facts('Other'); ok.purchase.paypal!.extraFee = '0.00';
  assert.equal(row(result(ok), 'A@paypal')!.lowerMinor, 360);
  const real = facts('Other'); real.purchase.paypal!.extraFee = '1.00'; real.purchase.paypal!.feeDoesNotChangeRewards = true;
  assert.equal(row(result(real), 'A@paypal')!.lowerMinor, 260);
});

test('editing PayPal availability, a card PayPal link, a PayPal rate or the PayPal fee leaves an old confirmation not current', () => {
  const edits: [string, (i: CashSelectionInput) => void][] = [
    ['availability', (i) => { i.purchase.paypal!.available = 'unknown'; }],
    ['paypal link', (i) => { i.cards[0]!.paypalLinked = false; }],
    ['paypal rate', (i) => { i.cards[0]!.paypalRate = { rateBasis: 'flat', flatRate: 2 }; }],
    ['paypal fee', (i) => { i.purchase.paypal!.extraFee = '1'; }],
  ];
  for (const [name, edit] of edits) {
    const confirmed = facts('Other');
    const current = result(confirmed);
    assert.equal(current.confirmationCurrent, true, name); assert.equal(current.status, 'recommend', name);
    const confirmation = confirmed.confirmation!;
    const next = facts('Other'); edit(next); next.confirmation = confirmation;
    const after = selectCashCards(next, now);
    assert.equal(purchaseConfirmationIsCurrent(cashPurchaseBinding(next), confirmation, now), false, name);
    assert.equal(after.confirmationCurrent, false, name);
    assert.equal(after.status, 'needs-confirmation', name);
    assert.match(after.issues.join(' '), /Confirm the entered facts for this purchase/, name);
  }
});

// Property: pruning never changes the true best choice. Brute force over small integer rates,
// acceptance, PayPal facts, fees, offers (known and unknown eligible spend) and category confirmation;
// compare against choosing over every path row without pruning.
type Row = ReturnType<typeof selectCashCards>['candidates'][number];
const best = (rows: Row[], pick: (c: Row) => boolean, value: (c: Row) => number | null) =>
  Math.max(-1, ...rows.filter((c) => pick(c) && value(c) !== null).map((c) => value(c)!));
/**
 * A card-level reference decision: a card is worth its best accepted path (guaranteed) and its best
 * possible path (upper), whatever pruning did to the list of paths. It is independent of the pruning
 * only; it reads the same ranked rows (lower and upper estimates) as the code under test, so it is not
 * an independent check of the ranking or of the estimates themselves.
 */
function decision(rows: Row[]) {
  const byCard = new Map<string, Row[]>();
  for (const row of rows) byCard.set(row.card.id, [...(byCard.get(row.card.id) ?? []), row]);
  const cardRows = [...byCard].map(([id, paths]) => {
    const live = paths.filter((p) => p.accepted !== 'no');
    const lowers = paths.filter((p) => p.accepted === 'yes' && p.lowerMinor !== null).map((p) => p.lowerMinor!);
    return { id, accepted: (paths.some((p) => p.accepted === 'yes') ? 'yes' : live.length ? 'unknown' : 'no') as 'yes' | 'no' | 'unknown',
      lowerMinor: lowers.length ? Math.max(...lowers) : null,
      upperMinor: live.length && live.every((p) => p.upperMinor !== null) ? Math.max(...live.map((p) => p.upperMinor!)) : null };
  });
  return chooseRewardRange(cardRows);
}
const accept: ('yes' | 'no' | 'unknown')[] = ['yes', 'no', 'unknown'];
const offerChoices = [undefined, 'A', 'B', 'A?', 'B?'] as const;
const feeChoices: { extraFee: string; neutral: boolean }[] = [
  { extraFee: '0', neutral: false }, { extraFee: '2', neutral: true }, { extraFee: '2', neutral: false }, { extraFee: '', neutral: false }];

function checkPruning(input: CashSelectionInput, where: string) {
  const r = result(input);
  const all = allPathCandidates(r);
  assert.equal(best(r.candidates, (c) => c.accepted === 'yes', (c) => c.lowerMinor),
    best(all, (c) => c.accepted === 'yes', (c) => c.lowerMinor), `guaranteed best changed for ${where}`);
  assert.equal(best(r.candidates, (c) => c.accepted !== 'no', (c) => c.upperMinor),
    best(all, (c) => c.accepted !== 'no', (c) => c.upperMinor), `possible best changed for ${where}`);
  // Pruning must not change which card wins, ties, or still needs confirmation.
  assert.deepEqual(decision(r.candidates), decision(all), `decision changed for ${where}`);
  for (const d of r.dominated) {
    const keeper = r.candidates.find((c) => c.id === d.by)!;
    assert.equal(keeper.accepted, 'yes', where); assert.equal(keeper.card.id, d.candidate.card.id, where);
  }
  if (r.status === 'recommend' || r.status === 'tie') {
    // A decided result must beat every other possible path's best case, so unknowns could not change it.
    const winners = r.candidates.filter((c) => r.selectedIds.includes(c.id));
    for (const w of winners) for (const other of all.filter((c) => c.card.id !== w.card.id && c.accepted !== 'no')) {
      assert.ok(w.lowerMinor !== null && other.upperMinor !== null && w.lowerMinor >= other.upperMinor, `decided too early for ${where}`);
    }
  } else if (r.status === 'needs-confirmation' && r.candidates.length && !r.issues.some((i) => /Confirm the entered facts/.test(i))) {
    // Blocking needs a real open question: an unknown acceptance, an unknown amount, or a range.
    assert.ok(r.candidates.some((c) => c.accepted !== 'no' && (c.accepted === 'unknown' || c.lowerMinor === null || c.lowerMinor !== c.upperMinor)), `blocked without cause for ${where}`);
  }
  return r;
}

test('same-card pruning never changes the true best choice (rates, acceptance, PayPal link, offers, category)', () => {
  const values = [0, 1, 3];
  let checked = 0;
  for (const aDirect of values) for (const aPaypal of values) for (const bCat of values) for (const bOther of values)
    for (const paypalAvailable of accept) for (const bAccepted of accept)
    for (const confirmed of [true, false]) for (const aAccepted of ['yes', 'unknown'] as const)
    for (const aLinked of [true, undefined]) for (const offerOn of offerChoices) {
      const input = facts('Groceries', confirmed);
      if (offerOn) { withOffer(input, offerOn[0]!); if (offerOn.endsWith('?')) input.purchase.qualifyingSpend = {}; }
      input.purchase.cardFacts.A!.accepted = aAccepted; input.cards[0]!.paypalLinked = aLinked;
      input.cards[0]!.flatRate = aDirect; input.cards[0]!.paypalRate = { rateBasis: 'flat', flatRate: aPaypal };
      input.cards[1]!.rates = Object.fromEntries(CATEGORIES.map((c) => [c, c === 'Groceries' ? bCat : bOther]));
      input.purchase.paypal!.available = paypalAvailable;
      input.purchase.cardFacts.B!.accepted = bAccepted;
      checkPruning(input, JSON.stringify({ aDirect, aPaypal, bCat, bOther, paypalAvailable, bAccepted, confirmed, aAccepted, aLinked, offerOn }));
      checked++;
    }
  assert.equal(checked, 3 ** 4 * 9 * 2 * 2 * 2 * 5);
});

test('same-card pruning with PayPal fees, unknown fees, reviewed offers and unknown PayPal facts', () => {
  const values = [0, 1, 3];
  let checked = 0;
  for (const aPaypal of values) for (const bCat of values) for (const paypalAvailable of accept)
    for (const fee of feeChoices) for (const category of ['Groceries', 'Other'] as const) for (const confirmed of [true, false])
    for (const aLinked of [true, false, undefined]) for (const bLinked of [true, undefined]) for (const bPaypalRate of [undefined, 2])
    for (const offerOn of offerChoices) for (const bAccepted of accept) {
      const input = facts(category, confirmed);
      if (offerOn) { withOffer(input, offerOn[0]!); if (offerOn.endsWith('?')) input.purchase.qualifyingSpend = {}; }
      input.cards[0]!.paypalRate = { rateBasis: 'flat', flatRate: aPaypal }; input.cards[0]!.paypalLinked = aLinked;
      input.cards[1]!.rates = Object.fromEntries(CATEGORIES.map((c) => [c, c === 'Groceries' ? bCat : 1]));
      input.cards[1]!.paypalLinked = bLinked;
      if (bPaypalRate !== undefined) input.cards[1]!.paypalRate = { rateBasis: 'flat', flatRate: bPaypalRate };
      input.purchase.paypal = { available: paypalAvailable, extraFee: fee.extraFee, feeDoesNotChangeRewards: fee.neutral };
      input.purchase.cardFacts.B!.accepted = bAccepted;
      checkPruning(input, JSON.stringify({ aPaypal, bCat, paypalAvailable, fee, category, confirmed, aLinked, bLinked, bPaypalRate, offerOn, bAccepted }));
      checked++;
    }
  assert.equal(checked, 3 * 3 * 3 * 4 * 2 * 2 * 3 * 2 * 2 * 5 * 3);
});
