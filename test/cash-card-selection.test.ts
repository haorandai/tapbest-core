import assert from 'node:assert/strict';
import test from 'node:test';
import { cashPurchaseBinding, selectCashCards, summarizeSelection, chooseRewardRange, PURCHASE_CONFIRMATION_MS,
  type Card, type Offer, type CashSelectionInput } from '../src/index';

const now = new Date('2026-10-30T20:00:00.000Z');
function facts(): CashSelectionInput {
  const card = (id: string, rate: number): Card => ({ id, nickname: `Synthetic ${id}`, rates: {},
    rewardUnit: 'cash-percent', comparisonEnabled: true, rateBasis: 'flat', flatRate: rate,
    rateReview: { reference: `Synthetic source ${id} v1`, checkedOn: '2026-10-30', confirmed: true } });
  return { cards: [card('A',2),card('B',1.5)], offers: [{ id: 'offer', cardId: 'B', name: 'Synthetic Nike $15', type: 'cash', value: 15,
    minSpend: 100, category: 'Any category', expiry: '2026-12-31', expiryStatus: 'date', stacking: 'stackable', remainingCap: 15,
    localReview: { reference: 'Synthetic terms v1', merchantHost: 'nike.com', reviewedForCardId: 'B', reviewedAt: now.toISOString(),
      conditionsConfirmed: true, activationConfirmed: true, remainingUseConfirmed: true } }],
    purchase: { revision: 1, amount: '120', merchantHost: 'nike.com', paymentChannel: 'direct-online-card',
      category: 'Online shopping', categoryConfirmed: false, qualifyingSpend: { offer: '120' },
      cardFacts: { A: { accepted: 'yes', extraFee: '0' }, B: { accepted: 'yes', extraFee: '0' } } } };
}
const confirm = (input: CashSelectionInput, date = now) => { input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: date.toISOString() }; return input; };
const result = (input = facts()) => selectCashCards(confirm(input), now);
test('$120 is B $16.80; $99 eligible is A $2.40, with no invented tax policy', () => {
  const input = facts(), r = result(input);
  assert.equal(r.status, 'recommend'); assert.deepEqual(r.selectedIds,['B']);
  const b = r.candidates.find((c) => c.id === 'B')!;
  assert.equal(b.lowerMinor,1680); assert.equal(b.upperMinor,1680);
  assert.equal(b.calculation.base,1.8); assert.equal(b.calculation.counted[0]!.amount,15);
  input.purchase.qualifyingSpend.offer = '99';
  assert.deepEqual(result(input).selectedIds,['A']);
});
test('ties are explicit and cents are conservative', () => {
  const input = facts(); input.offers = []; input.cards[1]!.flatRate = 2;
  assert.equal(result(input).status,'tie'); assert.deepEqual(result(input).selectedIds,['A','B']);
  input.purchase.amount = '0.29'; input.cards[0]!.flatRate = 10; input.cards[1]!.flatRate = 9;
  const r = result(input); assert.equal(r.status,'tie'); assert.equal(r.candidates[0]!.lowerMinor,2);
});
test('a consequential unknown activation blocks choosing the base-rate leader', () => {
  const input = facts(); input.offers[0]!.localReview!.activationConfirmed = false;
  const r = result(input); assert.equal(r.status,'needs-confirmation'); assert.deepEqual(r.selectedIds,[]);
  assert.equal(r.candidates[1]!.lowerMinor,180); assert.equal(r.candidates[1]!.upperMinor,1680);
  assert.match(r.issues.join(' '),/activation/);
});
test('a dominated unknown does not block a defensible winner', () => {
  const input = facts(); input.offers[0]!.value = 0.1; input.offers[0]!.remainingCap = 0.1;
  input.offers[0]!.localReview!.activationConfirmed = false;
  const r = result(input); assert.equal(r.status,'recommend'); assert.deepEqual(r.selectedIds,['A']);
  assert.equal(r.candidates[1]!.upperMinor,190); assert.ok(r.candidates[1]!.issues.length);
});
test('unknown acceptance includes the possibility of the card being accepted', () => {
  const input = facts(); input.purchase.cardFacts.B!.accepted = 'unknown';
  assert.equal(result(input).status,'needs-confirmation');
  input.purchase.cardFacts.B!.accepted = 'no'; assert.deepEqual(result(input).selectedIds,['A']);
  input.purchase.cardFacts.A!.accepted = 'no'; assert.equal(result(input).status,'needs-confirmation');
});
test('an unknown fee can defeat the leader; known fee changes the net result', () => {
  const input = facts(); input.purchase.cardFacts.B!.extraFee = '';
  const r = result(input); assert.equal(r.status,'needs-confirmation'); assert.equal(r.candidates[1]!.lowerMinor,null);
  input.purchase.cardFacts.B!.extraFee = '15'; assert.equal(result(input).status,'needs-confirmation');
  input.purchase.cardFacts.B!.feeDoesNotChangeRewards = true; assert.deepEqual(result(input).selectedIds,['A']);
  input.purchase.cardFacts.B!.extraFee = '14.40'; assert.equal(result(input).status,'tie');
});
test('a losing card with unknown nonnegative fee cannot beat its zero-fee upper bound', () => {
  const input = facts(); input.purchase.cardFacts.A!.extraFee = '';
  assert.deepEqual(result(input).selectedIds,['B']);
});
test('unbounded or unreviewed conditions never receive a fabricated upper bound', () => {
  const input = facts(); input.offers[0]!.localReview!.conditionsConfirmed = false;
  let r = result(input); assert.equal(r.status,'needs-confirmation'); assert.equal(r.candidates[1]!.upperMinor,null);
  input.offers[0]!.localReview!.conditionsConfirmed = true; delete input.offers[0]!.localReview;
  r = result(input); assert.equal(r.status,'needs-confirmation'); assert.equal(r.candidates[1]!.upperMinor,null);
});
test('unknown eligible spend, expiry, stacking and cap retain only reviewed maximum reward', () => {
  for (const field of ['spend','expiry','stacking','cap','use'] as const) {
    const input = facts(), offer = input.offers[0]!;
    if (field === 'spend') input.purchase.qualifyingSpend.offer = '';
    if (field === 'expiry') offer.expiryStatus = 'unknown';
    if (field === 'stacking') offer.stacking = 'unknown';
    if (field === 'cap') offer.remainingCap = null;
    if (field === 'use') offer.localReview!.remainingUseConfirmed = false;
    const r = result(input); assert.equal(r.status,'needs-confirmation',field);
    assert.equal(r.candidates[1]!.lowerMinor,180,field); assert.equal(r.candidates[1]!.upperMinor,1680,field);
  }
});
test('known expired, exhausted or wrong-merchant offers cannot add a reward', () => {
  for (const field of ['expiry','cap','host'] as const) {
    const input = facts(), offer = input.offers[0]!;
    if (field === 'expiry') offer.expiry = '2026-10-29';
    if (field === 'cap') offer.remainingCap = 0;
    if (field === 'host') offer.localReview!.merchantHost = 'wayfair.com';
    const r = result(input); assert.deepEqual(r.selectedIds,['A'],field); assert.equal(r.candidates[1]!.upperMinor,180,field);
  }
});
test('an unconfirmed old remaining cap cannot be used as a current zero or small upper bound', () => {
  const input=facts(), offer=input.offers[0]!; offer.remainingCap=0; offer.localReview!.remainingUseConfirmed=false;
  const r=result(input); assert.equal(r.status,'needs-confirmation'); assert.equal(r.candidates[1]!.upperMinor,1680);
  offer.remainingCap=1; offer.sharedLimit={group:'old',remaining:0};
  assert.equal(result(input).candidates[1]!.upperMinor,1680);
});
test('before current-use confirmation, displayed bounds retain the potential offer', () => {
  const r=selectCashCards(facts(),now); assert.equal(r.status,'needs-confirmation');
  assert.equal(r.candidates[1]!.upperMinor,1680); assert.equal(r.candidates[1]!.lowerMinor,180);
});
test('domain category suggestions cannot confirm issuer MCC; flat rates need no category confirmation', () => {
  const input = facts(); input.offers = [];
  assert.deepEqual(result(input).selectedIds,['A']);
  input.cards[1]!.rateBasis = 'category'; input.cards[1]!.rates = { 'Online shopping': 3, Other: 1 };
  assert.equal(result(input).status,'needs-confirmation');
  input.purchase.categoryConfirmed = true; assert.deepEqual(result(input).selectedIds,['B']);
});
test('a category-specific offer also depends on category confirmation when it changes the choice', () => {
  const input = facts(); input.offers[0]!.category = 'Online shopping';
  assert.equal(result(input).status,'needs-confirmation');
  input.purchase.categoryConfirmed = true; assert.deepEqual(result(input).selectedIds,['B']);
});
test('points and conditional profiles are visibly unpriced, not alleged losers', () => {
  const input = facts(); input.cards.push({ id:'P',nickname:'Points',rates:{},comparisonEnabled:true,rewardUnit:'points' });
  const r = result(input); assert.deepEqual(r.selectedIds,['B']); assert.equal(r.selectedCount,3);
  assert.equal(r.uncompared[0]!.card.id,'P'); assert.match(r.uncompared[0]!.reason,/valuation/);
});
test('only explicitly selected cards affect the comparison or binding; no full-wallet disclosure is required', () => {
  const input = facts(), before = cashPurchaseBinding(input);
  input.cards.push({ id:'private',nickname:'Unselected private',rates:{ Other:100 } });
  assert.equal(cashPurchaseBinding(input),before); assert.equal(result(input).candidates.length,2);
  input.cards.forEach((c) => { c.comparisonEnabled = false; }); assert.equal(result(input).status,'empty');
});
test('source review dates are a stated product policy; future/stale/unconfirmed sources remain unknown', () => {
  for (const checkedOn of ['2026-09-30','2026-10-31','invalid']) {
    const input = facts(); input.cards[0]!.rateReview!.checkedOn = checkedOn;
    const r = result(input); assert.equal(r.status,'needs-confirmation'); assert.equal(r.candidates[0]!.upperMinor,null);
  }
});
test('reviewing the source earlier does not create current-purchase consent', () => {
  const input = facts(); let r = selectCashCards(input,now);
  assert.equal(r.status,'needs-confirmation'); assert.equal(r.confirmationCurrent,false);
  confirm(input); assert.equal(selectCashCards(input,now).status,'recommend');
  r = selectCashCards(input,new Date(now.getTime()+PURCHASE_CONFIRMATION_MS));
  assert.equal(r.status,'needs-confirmation'); assert.equal(r.confirmationCurrent,false);
  assert.equal(selectCashCards(input,new Date(now.getTime()-1)).confirmationCurrent,false);
});
test('amount, eligible spend, host, channel, category, revision, source and selection changes invalidate the same confirmation', () => {
  const changes: ((i: CashSelectionInput)=>void)[] = [
    (i)=>{i.purchase.amount='240';}, (i)=>{i.purchase.qualifyingSpend.offer='99';},
    (i)=>{i.purchase.merchantHost='wayfair.com';},(i)=>{i.purchase.paymentChannel='other';},
    (i)=>{i.purchase.category='Other';},(i)=>{i.purchase.revision++;},
    (i)=>{i.cards[0]!.rateReview!.reference+=' v2';},(i)=>{i.offers[0]!.localReview!.reference+=' v2';},
    (i)=>{i.cards[0]!.comparisonEnabled=false;},(i)=>{i.purchase.cardFacts.A!.extraFee='1';},
  ];
  for (const change of changes) { const i=confirm(facts()); change(i); assert.equal(selectCashCards(i,now).confirmationCurrent,false); }
});
test('source-version changes are bound even when arithmetic is unchanged; key order does not affect the binding', () => {
  const i=facts(), before=cashPurchaseBinding(i);
  i.purchase.cardFacts={ B:i.purchase.cardFacts.B!, A:i.purchase.cardFacts.A! }; assert.equal(cashPurchaseBinding(i),before);
  i.offers[0]!.localReview!.reviewedAt='2026-10-30T19:59:00Z'; assert.notEqual(cashPurchaseBinding(i),before);
});
test('no amount produces rates only; unsupported channel never gets a direct-card recommendation', () => {
  const input=facts(); input.purchase.amount=''; assert.equal(result(input).status,'rates-only');
  input.purchase.amount='120'; input.purchase.paymentChannel='other'; assert.equal(result(input).status,'needs-confirmation');
});
test('stacking and shared caps reuse the integer calculator, including uncertain sibling cap records', () => {
  const i=facts(); const offer=i.offers[0]!; offer.sharedLimit={group:'cap',remaining:10};
  const sibling: Offer={...structuredClone(offer),id:'sibling',value:5,sharedLimit:{group:'cap',remaining:3}};
  i.offers.push(sibling); i.purchase.qualifyingSpend.sibling='120';
  let r=result(i); assert.equal(r.candidates[1]!.lowerMinor,480); assert.equal(r.candidates[1]!.upperMinor,480);
  sibling.localReview!.activationConfirmed=false; r=result(i);
  assert.equal(r.candidates[1]!.lowerMinor,480); assert.ok(r.candidates[1]!.upperMinor!>=480);
  sibling.localReview!.remainingUseConfirmed=false; r=result(i);
  assert.equal(r.candidates[1]!.lowerMinor,180); assert.equal(r.status,'needs-confirmation');
});
test('shared interval rule handles a possible tie and never treats missing bounds as zero', () => {
  assert.equal(chooseRewardRange([{id:'A',accepted:'yes',lowerMinor:100,upperMinor:100},
    {id:'B',accepted:'unknown',lowerMinor:0,upperMinor:100}]).status,'needs-confirmation');
  assert.equal(chooseRewardRange([{id:'A',accepted:'yes',lowerMinor:100,upperMinor:100},
    {id:'B',accepted:'yes',lowerMinor:null,upperMinor:null}]).status,'needs-confirmation');
});
test('finite intervals agree with exhaustive possible-world winners before recommending', () => {
  for (const accepted of ['yes','unknown'] as const) for (let lo=0;lo<=3;lo++) for(let hi=lo;hi<=3;hi++) {
    const choice=chooseRewardRange([{id:'A',accepted:'yes',lowerMinor:2,upperMinor:2},{id:'B',accepted,lowerMinor:lo,upperMinor:hi}]);
    if(choice.status==='recommend') for(let reward=lo;reward<=hi;reward++) {
      const worlds=accepted==='unknown'?[false,true]:[true];
      for(const present of worlds) assert.deepEqual(choice.ids,present ? reward>2?['B']:reward<2?['A']:['A','B'] : ['A']);
    }
  }
});

test('IMP-10: points card with valid user centsPerPoint participates with local valuation disclosure', () => {
  const input = facts();
  input.offers = [];
  input.purchase.category = 'Dining';
  input.purchase.categoryConfirmed = true;
  const pointsCard: Card = {
    id: 'P', nickname: 'Synthetic Points', rates: { Dining: 3, Other: 1 },
    rewardUnit: 'points', centsPerPoint: 1.5, comparisonEnabled: true, rateBasis: 'category',
    rateReview: { reference: 'Synthetic points source v1', checkedOn: '2026-10-30', confirmed: true },
  };
  input.cards = [input.cards[0]!, pointsCard];
  input.purchase.cardFacts = { A: { accepted: 'yes', extraFee: '0' }, P: { accepted: 'yes', extraFee: '0' } };
  const r = result(input);
  assert.equal(r.status, 'recommend');
  assert.deepEqual(r.selectedIds, ['P']);
  assert.equal(r.uncompared.length, 0);
  const p = r.candidates.find((c) => c.id === 'P')!;
  // $120 * 3 pts/$ = 360 pts; 360 * 1.5¢/pt = 540¢ = $5.40
  assert.equal(p.lowerMinor, 540);
  assert.equal(p.upperMinor, 540);
  assert.ok(p.sourceRefs.some((ref) => /User valuation: 1\.5¢\/pt, not cash/.test(ref)), `expected valuation disclosure in sourceRefs: ${JSON.stringify(p.sourceRefs)}`);
  const summary = summarizeSelection(r);
  assert.equal(summary.tone, 'choice');
  assert.match(summary.text, /Synthetic Points/);
  assert.match(summary.text, /\$5\.40/);
  assert.match(summary.text, /User valuation: 1\.5¢\/pt, not cash/);
});

test('IMP-10: fractional centsPerPoint uses conservative whole-cent rounding and handles ties with cash cards', () => {
  const input = facts();
  input.offers = [];
  input.purchase.amount = '10';
  const pointsCard: Card = {
    id: 'P', nickname: 'Synthetic Points', rates: {},
    rewardUnit: 'points', centsPerPoint: 1.25, comparisonEnabled: true, rateBasis: 'flat', flatRate: 1.5,
    rateReview: { reference: 'Synthetic points source v1', checkedOn: '2026-10-30', confirmed: true },
  };
  input.cards = [input.cards[0]!, pointsCard];
  input.purchase.cardFacts = { A: { accepted: 'yes', extraFee: '0' }, P: { accepted: 'yes', extraFee: '0' } };
  // $10 * 1.5 pts/$ = 15 pts; 15 * 1.25¢ = 18.75¢ -> floor = 18¢ ($0.18) vs A 2% = 20¢ ($0.20)
  let r = result(input);
  assert.equal(r.status, 'recommend');
  assert.deepEqual(r.selectedIds, ['A']);
  assert.equal(r.candidates.find((c) => c.id === 'P')!.lowerMinor, 18);

  // Tie case: 2x points at 1¢/pt on $120 = $2.40 == 2% cash card A = $2.40
  input.purchase.amount = '120';
  pointsCard.flatRate = 2;
  pointsCard.centsPerPoint = 1;
  r = result(input);
  assert.equal(r.status, 'tie');
  assert.deepEqual(r.selectedIds, ['A', 'P']);
  assert.match(summarizeSelection(r).text, /User valuation: 1¢\/pt, not cash/);
});

test('IMP-10: points card without valid centsPerPoint stays uncompared fail-closed', () => {
  for (const cpp of [undefined, 0, -1, 25, Number.NaN] as Array<number | undefined>) {
    const input = facts();
    input.offers = [];
    input.cards.push({
      id: 'P', nickname: 'Unpriced Points', rates: {}, rewardUnit: 'points',
      ...(cpp !== undefined ? { centsPerPoint: cpp } : {}),
      comparisonEnabled: true, rateBasis: 'flat', flatRate: 5,
      rateReview: { reference: 'Synthetic source', checkedOn: '2026-10-30', confirmed: true },
    });
    const r = result(input);
    assert.deepEqual(r.selectedIds, ['A'], `cpp=${String(cpp)}`);
    assert.equal(r.uncompared.length, 1, `cpp=${String(cpp)}`);
    assert.equal(r.uncompared[0]!.card.id, 'P');
    assert.match(r.uncompared[0]!.reason, /valuation/);
  }
});

test('IMP-10: unpriced points offer attached to a valid cash card does NOT exclude the cash card', () => {
  const input = facts();
  input.offers = [{
    id: 'pts-offer', cardId: 'A', name: 'Synthetic 1200 bonus points', type: 'points', value: 1200,
    minSpend: 50, category: 'Any category', expiry: '', expiryStatus: 'none', stacking: 'stackable',
  }];
  const r = result(input);
  assert.equal(r.status, 'recommend');
  assert.deepEqual(r.selectedIds, ['A']);
  assert.equal(r.uncompared.length, 0);
  const a = r.candidates.find((c) => c.id === 'A')!;
  assert.equal(a.lowerMinor, 240);
  assert.equal(a.upperMinor, 240);
  assert.ok(a.issues.some((msg) => /points offer/i.test(msg)), `expected points offer note in issues: ${JSON.stringify(a.issues)}`);
});

test('CS-13: shared-cap offer with stale review (>30 days) is treated as untrusted even when checkboxes are true', () => {
  const i = facts();
  const offer = i.offers[0]!;
  offer.sharedLimit = { group: 'cap', remaining: 10 };
  const sibling: Offer = {
    ...structuredClone(offer),
    id: 'sibling',
    name: 'Synthetic stale sibling',
    value: 5,
    sharedLimit: { group: 'cap', remaining: 3 },
    localReview: {
      ...offer.localReview!,
      conditionsConfirmed: true,
      activationConfirmed: true,
      remainingUseConfirmed: true,
      reviewedAt: new Date(now.getTime() - 31 * 86_400_000).toISOString(),
    },
  };
  i.offers.push(sibling);
  i.purchase.qualifyingSpend.sibling = '120';
  const r = result(i);
  assert.equal(r.status, 'needs-confirmation');
  const b = r.candidates.find((c) => c.id === 'B')!;
  assert.equal(b.lowerMinor, 180);
  assert.equal(b.upperMinor, null);
  assert.ok(b.issues.some((issue) => /older than the 30-day/i.test(issue)), `expected stale review issue: ${JSON.stringify(b.issues)}`);
});

test('RR-02: chooseRewardRange never lets accepted=unknown set the bestLower baseline', () => {
  const onlyUnknown = chooseRewardRange([
    { id: 'A', accepted: 'unknown', lowerMinor: 500, upperMinor: 500 },
  ]);
  assert.deepEqual(onlyUnknown, { status: 'needs-confirmation', ids: [] });

  const mixed = chooseRewardRange([
    { id: 'A', accepted: 'unknown', lowerMinor: 500, upperMinor: 500 },
    { id: 'B', accepted: 'yes', lowerMinor: 100, upperMinor: 100 },
  ]);
  assert.deepEqual(mixed, { status: 'needs-confirmation', ids: ['A', 'B'] });
});

test('RR-06: chooseRewardRange returns needs-confirmation (never tie) when upper bounds differ', () => {
  const choice = chooseRewardRange([
    { id: 'A', accepted: 'yes', lowerMinor: 100, upperMinor: 100 },
    { id: 'B', accepted: 'yes', lowerMinor: 100, upperMinor: 500 },
  ]);
  assert.deepEqual(choice, { status: 'needs-confirmation', ids: ['A', 'B'] });
});
