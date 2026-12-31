import assert from 'node:assert/strict';
import test from 'node:test';
import { bindDecisionsAnswer, createDecisionSnapshot, verifyDecisionAdvice, type DecisionCandidate } from '../src/index';

const card = (id: 'A' | 'B' | 'C', baseMinor: number, offerMinMinor = 0, offerMaxMinor = offerMinMinor): DecisionCandidate => ({
  id, accepted: true, baseMinor, offerMinMinor, offerMaxMinor, extraFeeMinor: 0,
  sources: { base: `toy:card:${id}`, offer: `toy:offer:${id}`, fee: `toy:fee:${id}`, acceptance: `toy:accepted:${id}` },
});
const facts = () => ({ contextRevision: 'tab1:page1:revision1', orderTotalMinor: 12000, candidates: [card('A', 240), card('B', 180, 1500), card('C', 120)] });
const answer = (choice: string, confidence = 1) => ({ model: 'gpt-6-luna', answers: [{ name: 'best_card', type: 'choice', choice, confidence }] });

test('$120 choice B produces a local English explanation and retains comparison evidence', () => {
  const snapshot = createDecisionSnapshot(facts());
  const result = verifyDecisionAdvice(snapshot, bindDecisionsAnswer(snapshot, answer('B')));
  assert.equal(result.status, 'verified');
  if (result.status !== 'verified') throw new Error('Expected verified advice');
  assert.deepEqual(result.selectedCardIds, ['B']);
  assert.match(result.explanation, /\$1\.80 base rewards \+ \$15\.00 offers/);
  assert.match(result.explanation, /\$16\.80 estimated net rewards/);
  assert.ok(result.sourceRefs.includes('toy:offer:B'));
  assert.ok(result.sourceRefs.includes('toy:accepted:C'));
});

test('the observed wrong A is blocked even with confidence 1; it is not silently rewritten to B', () => {
  const snapshot = createDecisionSnapshot(facts());
  for (const confidence of [0.42, 1]) {
    const result = verifyDecisionAdvice(snapshot, bindDecisionsAnswer(snapshot, answer('A', confidence)));
    assert.equal(result.status, 'review');
    if (result.status === 'review') assert.equal(result.code, 'MODEL_DISAGREEMENT');
    assert.equal(Object.hasOwn(result, 'selectedCardIds'), false);
  }
});

test('amount, context, offer and source changes all invalidate the earlier answer', () => {
  const snapshot = createDecisionSnapshot(facts());
  const proposal = bindDecisionsAnswer(snapshot, answer('B'));
  const amount = facts(); amount.orderTotalMinor += 1;
  const context = facts(); context.contextRevision = 'tab2:page1:revision1';
  const offer = facts(); offer.candidates[1] = card('B', 180, 0);
  const source = facts(); source.candidates[1] = { ...source.candidates[1]!, sources: { ...source.candidates[1]!.sources, offer: 'toy:offer:B:updated' } };
  for (const changed of [amount, context, offer, source]) {
    const result = verifyDecisionAdvice(createDecisionSnapshot(changed), proposal);
    assert.equal(result.status, 'stale');
    assert.equal(Object.hasOwn(result, 'selectedCardIds'), false);
  }
});

test('snapshot copies and freezes local facts; candidate order alone does not change its binding', () => {
  const input = facts(), snapshot = createDecisionSnapshot(input);
  const reversed = facts(); reversed.candidates.reverse();
  assert.equal(createDecisionSnapshot(reversed).binding, snapshot.binding);
  Reflect.set(input.candidates[1]!.sources, 'offer', 'toy:changed');
  assert.notEqual(input.candidates[1]!.sources.offer, snapshot.candidates[1]!.sources.offer);
  assert.ok(Object.isFrozen(snapshot.candidates[1]!.sources));
});

test('UNKNOWN and refusals remain unresolved, without a forced card or another model', () => {
  const snapshot = createDecisionSnapshot(facts());
  for (const body of [answer('UNKNOWN'), { model: 'gpt-6-luna', answers: [{ name: 'best_card', type: 'refusal' }] }]) {
    const result = verifyDecisionAdvice(snapshot, bindDecisionsAnswer(snapshot, body));
    assert.equal(result.status, 'unknown');
    assert.equal(Object.hasOwn(result, 'selectedCardIds'), false);
  }
});

test('consequential uncertainty blocks a confident choice; dominated uncertainty still permits A', () => {
  const consequential = createDecisionSnapshot({ ...facts(), candidates: [card('A', 240), card('B', 180, 0, 1500)] });
  const result = verifyDecisionAdvice(consequential, bindDecisionsAnswer(consequential, answer('A')));
  assert.equal(result.status, 'review');
  if (result.status === 'review') assert.equal(result.code, 'CONSEQUENTIAL_UNCERTAINTY');
  const dominated = createDecisionSnapshot({ ...facts(), candidates: [card('A', 240), card('C', 120, 0, 50)] });
  const safe = verifyDecisionAdvice(dominated, bindDecisionsAnswer(dominated, answer('A')));
  assert.equal(safe.status, 'verified');
  assert.match(safe.explanation, /Unconfirmed offers on other cards cannot change/);
});

test('ties must be returned as ties; an unaccepted card cannot win and fees reduce rewards', () => {
  const tie = createDecisionSnapshot({ ...facts(), candidates: [card('A', 240), card('B', 240)] });
  assert.equal(verifyDecisionAdvice(tie, bindDecisionsAnswer(tie, answer('TIE_AB'))).status, 'verified');
  assert.equal(verifyDecisionAdvice(tie, bindDecisionsAnswer(tie, answer('A'))).status, 'review');
  const fees = createDecisionSnapshot({ ...facts(), candidates: [card('A', 240), { ...card('B', 360), extraFeeMinor: 200 }, { ...card('C', 600), accepted: false }] });
  assert.equal(verifyDecisionAdvice(fees, bindDecisionsAnswer(fees, answer('A'))).status, 'verified');
  assert.equal(verifyDecisionAdvice(fees, bindDecisionsAnswer(fees, answer('C'))).status, 'review');
});

test('wrong models, unexpected choices, answer bindings and malformed confidence are rejected without echoing data', () => {
  const snapshot = createDecisionSnapshot(facts());
  const bad = [answer('PRIVATE_VALUE'), answer('B', NaN), answer('B', 2), { ...answer('B'), model: 'other-model' },
    { ...answer('B'), answers: [{ ...answer('B').answers[0], name: 'another_question' }] },
    { ...answer('B'), answers: [...answer('B').answers, ...answer('A').answers] }];
  for (const body of bad) assert.throws(() => bindDecisionsAnswer(snapshot, body), /^Error: Invalid Decisions answer$/);
  const withText = { ...answer('B'), explanation: 'PRIVATE_VALUE', metadata: { cardNumber: 'PRIVATE_VALUE' } };
  assert.equal(JSON.stringify(bindDecisionsAnswer(snapshot, withText)).includes('PRIVATE_VALUE'), false);
});

test('invalid amounts and missing references never become a supported local snapshot', () => {
  for (const baseMinor of [NaN, -1, 1.5, 1e10]) {
    assert.throws(() => createDecisionSnapshot({ ...facts(), candidates: [card('A', baseMinor)] }), /Invalid local decision facts/);
  }
  assert.throws(() => createDecisionSnapshot({ ...facts(), candidates: [{ ...card('A', 240), offerMinMinor: 100, offerMaxMinor: 50 }] }), /Invalid local decision facts/);
  assert.throws(() => createDecisionSnapshot({ ...facts(), candidates: [{ ...card('A', 240), sources: { ...card('A', 240).sources, offer: '' } }] }), /Invalid local decision facts/);
});
