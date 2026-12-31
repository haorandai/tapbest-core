import assert from 'node:assert/strict';
import test from 'node:test';
import { CATEGORIES, cashPurchaseBinding, canTransition, exportLedgerJson, isLedgerRecord, LEDGER_STATES, parseLedger, recordFromSelection,
  removeLedgerRecords, transitionLedgerRecord, type Card, type CashSelectionInput, type LedgerRecord, type LedgerState, type Rates, compareText } from '../src/index';

// Synthetic fixture shared with the payment-path tests: card A is a made-up 3%-at-PayPal / 1.5%-elsewhere flat card,
// card B is a made-up grocery card (4% Groceries, 1% everywhere else). $120 at an invented demo store.
const now = new Date('2026-11-03T20:00:00.000Z');
const review = (id: string) => ({ reference: `Synthetic source ${id} v1`, checkedOn: '2026-11-03', confirmed: true });
const cardA = (): Card => ({ id: 'A', nickname: 'Synthetic A', rates: {}, rewardUnit: 'cash-percent', comparisonEnabled: true,
  rateBasis: 'flat', flatRate: 1.5, paypalRate: { rateBasis: 'flat', flatRate: 3 }, paypalLinked: true, rateReview: review('A') });
const cardB = (): Card => {
  const rates: Rates = Object.fromEntries(CATEGORIES.map((c) => [c, c === 'Groceries' ? 4 : 1]));
  return { id: 'B', nickname: 'Synthetic B', rates, rewardUnit: 'cash-percent', comparisonEnabled: true, rateBasis: 'category', paypalLinked: true, rateReview: review('B') };
};
function facts(category: CashSelectionInput['purchase']['category'] = 'Other', categoryConfirmed = true): CashSelectionInput {
  return { cards: [cardA(), cardB()], offers: [],
    purchase: { revision: 1, amount: '120', merchantHost: 'hardware.localhost', paymentChannel: 'direct-online-card',
      category, categoryConfirmed, qualifyingSpend: {},
      cardFacts: { A: { accepted: 'yes', extraFee: '0' }, B: { accepted: 'yes', extraFee: '0' } },
      paypal: { available: 'yes', extraFee: '0' } } };
}
const confirmed = (input: CashSelectionInput, at = now): CashSelectionInput => {
  input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: at.toISOString() }; return input;
};
const opts = (extra: Partial<Parameters<typeof recordFromSelection>[1]> = {}) => ({ now, id: 'rec-1', categorySource: 'local-list' as const, ...extra });

test('judge fixture: $120, Other, A via PayPal records the recommendation with a $3.60 expected reward', () => {
  const out = recordFromSelection(confirmed(facts('Other')), opts());
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.deepEqual(out.record, {
    id: 'rec-1', state: 'draft', recordedAt: '2026-11-03T20:00:00.000Z',
    merchantHost: 'hardware.localhost', amountMinor: 12000,
    category: { name: 'Other', source: 'local-list', confirmed: true },
    card: { id: 'A', nickname: 'Synthetic A' }, path: 'paypal', selection: 'recommended',
    expectedReward: { lowerMinor: 360, upperMinor: 360 },
  });
});

test('recording is impossible without a current confirmation', () => {
  const none = recordFromSelection(facts('Other'), opts());
  assert.deepEqual(none, { ok: false, reason: 'confirmation-not-current' });
  // Confirmed 31 minutes before: the 30-minute policy has expired.
  const old = recordFromSelection(confirmed(facts('Other'), new Date('2026-11-03T19:29:00.000Z')), opts());
  assert.deepEqual(old, { ok: false, reason: 'confirmation-not-current' });
  // Confirmed for $120, then the amount was edited to $80.
  const edited = confirmed(facts('Other')); edited.purchase.amount = '80';
  assert.deepEqual(recordFromSelection(edited, opts()), { ok: false, reason: 'confirmation-not-current' });
  // A confirmation dated after "now" is not current either.
  assert.deepEqual(recordFromSelection(confirmed(facts('Other'), new Date('2026-11-03T20:05:00.000Z')), opts()), { ok: false, reason: 'confirmation-not-current' });
});

test('a blank or invalid amount or host cannot be recorded', () => {
  const blank = facts('Other'); blank.purchase.amount = '';
  assert.deepEqual(recordFromSelection(confirmed(blank), opts()), { ok: false, reason: 'invalid-purchase' });
  const zero = facts('Other'); zero.purchase.amount = '0';
  assert.deepEqual(recordFromSelection(confirmed(zero), opts()), { ok: false, reason: 'invalid-purchase' });
  const host = facts('Other'); host.purchase.merchantHost = '';
  assert.deepEqual(recordFromSelection(confirmed(host), opts()), { ok: false, reason: 'invalid-purchase' });
});

test('choosing another candidate stores that card and path with its own expected reward', () => {
  const direct = recordFromSelection(confirmed(facts('Other')), opts({ candidateId: 'B' }));
  assert.equal(direct.ok, true);
  if (direct.ok) {
    assert.equal(direct.record.card.id, 'B'); assert.equal(direct.record.path, 'direct'); assert.equal(direct.record.selection, 'chosen-other');
    assert.deepEqual(direct.record.expectedReward, { lowerMinor: 120, upperMinor: 120 });
  }
  // A priced path pruned from the list (A paid directly, 1.5% of $120 = $1.80) can still be what the shopper uses.
  const pruned = recordFromSelection(confirmed(facts('Other')), opts({ candidateId: 'A' }));
  assert.equal(pruned.ok, true);
  if (pruned.ok) { assert.equal(pruned.record.path, 'direct'); assert.deepEqual(pruned.record.expectedReward, { lowerMinor: 180, upperMinor: 180 }); assert.equal(pruned.record.selection, 'chosen-other'); }
  // Naming the recommended candidate explicitly still counts as following the recommendation.
  const same = recordFromSelection(confirmed(facts('Other')), opts({ candidateId: 'A@paypal' }));
  assert.equal(same.ok && same.record.selection, 'recommended');
});

test('an unknown candidate, a card the store does not accept, or no winner and no choice cannot be recorded', () => {
  assert.deepEqual(recordFromSelection(confirmed(facts('Other')), opts({ candidateId: 'Z' })), { ok: false, reason: 'candidate-not-found' });
  const refused = facts('Other'); refused.purchase.cardFacts.B = { accepted: 'no', extraFee: '0' };
  assert.deepEqual(recordFromSelection(confirmed(refused), opts({ candidateId: 'B' })), { ok: false, reason: 'candidate-not-accepted' });
  // Category not confirmed: A via PayPal and B direct both remain possible, so there is no single winner.
  const open = confirmed(facts('Other', false));
  assert.deepEqual(recordFromSelection(open, opts()), { ok: false, reason: 'no-candidate' });
  const picked = recordFromSelection(open, opts({ candidateId: 'B' }));
  assert.equal(picked.ok, true);
  if (picked.ok) assert.deepEqual(picked.record.category, { name: 'Other', source: 'local-list', confirmed: false });
});

test('a tie records either tied candidate as recommended', () => {
  const tie = facts('Other'); tie.cards = [cardA(), { ...cardA(), id: 'A2', nickname: 'Synthetic A2' }];
  tie.purchase.cardFacts = { A: { accepted: 'yes', extraFee: '0' }, A2: { accepted: 'yes', extraFee: '0' } };
  const out = recordFromSelection(confirmed(tie), opts({ candidateId: 'A2@paypal' }));
  assert.equal(out.ok && out.record.selection, 'recommended');
  assert.equal(out.ok && out.record.expectedReward.lowerMinor, 360);
});

test('a purchase the shopper chose against the recommendation also stores what was recommended; following it stores nothing extra', () => {
  // $120, Other: A via PayPal is the recommendation ($3.60). B directly pays $1.20 and is another choice.
  const other = recordFromSelection(confirmed(facts('Other')), opts({ candidateId: 'B' }));
  assert.equal(other.ok && other.record.selection, 'chosen-other');
  assert.deepEqual(other.ok && other.record.recommended, { card: { id: 'A', nickname: 'Synthetic A' }, path: 'paypal' });
  assert.deepEqual(other.ok && [other.record.card.id, other.record.path], ['B', 'direct']);
  const followed = recordFromSelection(confirmed(facts('Other')), opts());
  assert.equal(followed.ok && Object.hasOwn(followed.record, 'recommended'), false);
  // Two tied recommendations: there is no single recommended card, so none is stored and none is guessed.
  // The comparison prices two cards: A and an identical A2 tie through PayPal, and A paid directly (1.5%) is the other choice.
  const tie = facts('Other'); tie.cards = [cardA(), { ...cardA(), id: 'A2', nickname: 'Synthetic A2' }];
  tie.purchase.cardFacts = { A: { accepted: 'yes', extraFee: '0' }, A2: { accepted: 'yes', extraFee: '0' } };
  const tied = recordFromSelection(confirmed(tie), opts({ candidateId: 'A' }));
  assert.equal(tied.ok && tied.record.selection, 'chosen-other');
  assert.equal(tied.ok && Object.hasOwn(tied.record, 'recommended'), false);
});

test('the recommended field is optional for old records, and strictly checked when present', () => {
  const chosen = (extra: object = {}) => ({ ...sample('draft'), selection: 'chosen-other', ...extra });
  const rec = { card: { id: 'A', nickname: 'Synthetic A' }, path: 'paypal' };
  assert.equal(isLedgerRecord(chosen()), true, 'a record saved before the field existed');
  assert.equal(isLedgerRecord(chosen({ recommended: rec })), true);
  assert.deepEqual(parseLedger({ version: 1, records: [chosen({ recommended: rec })] }), [chosen({ recommended: rec })]);
  for (const bad of [{ recommended: { ...rec, path: 'wallet' } }, { recommended: { ...rec, extra: 1 } }, { recommended: { card: { id: '', nickname: 'x' }, path: 'direct' } },
    { recommended: { card: { id: 'A', nickname: 'x', number: '4111' }, path: 'direct' } }, { recommended: null }, { recommended: 'A' },
    // A purchase that followed the recommendation has nothing to store.
    { selection: 'recommended', recommended: rec }]) assert.equal(isLedgerRecord(chosen(bad)), false, JSON.stringify(bad));
});

// --- State machine: hand-written expectation for all 49 ordered pairs. -------------------------------------------------
const ALLOWED: Record<LedgerState, LedgerState[]> = {
  'draft': ['matched', 'needs-review', 'mismatch'],
  'matched': ['posted', 'needs-review', 'mismatch'],
  'posted': ['reward-credited', 'refunded', 'needs-review', 'mismatch'],
  'reward-credited': ['refunded', 'needs-review'],
  'needs-review': ['draft', 'matched', 'mismatch'],
  'mismatch': ['posted', 'reward-credited', 'refunded', 'needs-review'],
  'refunded': [],
};
const sample = (state: LedgerState): LedgerRecord => ({ id: 'r', state, recordedAt: '2026-11-03T20:00:00.000Z', merchantHost: 'hardware.localhost', amountMinor: 12000,
  category: { name: 'Other', source: 'manual', confirmed: true }, card: { id: 'A', nickname: 'Synthetic A' }, path: 'paypal', selection: 'recommended',
  expectedReward: { lowerMinor: 360, upperMinor: 360 } });

test('the state list is exactly the seven documented states', () => {
  assert.deepEqual([...LEDGER_STATES].sort(compareText), ['draft', 'matched', 'mismatch', 'needs-review', 'posted', 'refunded', 'reward-credited']);
});
for (const from of Object.keys(ALLOWED) as LedgerState[]) for (const to of Object.keys(ALLOWED) as LedgerState[]) {
  const allowed = ALLOWED[from].includes(to);
  test(`${from} -> ${to} is ${allowed ? 'allowed' : 'rejected'}`, () => {
    assert.equal(canTransition(from, to), allowed);
    if (allowed) {
      const next = transitionLedgerRecord(sample(from), to);
      assert.equal(next.state, to);
      assert.deepEqual({ ...next, state: from }, sample(from), 'only the state changes');
    } else assert.throws(() => transitionLedgerRecord(sample(from), to), /cannot move/);
  });
}

// --- Validation, export and removal. ---------------------------------------------------------------------------------------
test('only a record with exactly the documented fields is valid', () => {
  assert.equal(isLedgerRecord(sample('draft')), true);
  assert.equal(isLedgerRecord({ ...sample('draft'), expectedReward: { lowerMinor: null, upperMinor: 500 } }), true, 'unknown bounds stay null');
  for (const bad of [
    { ...sample('draft'), note: 'extra field' }, { ...sample('draft'), amountMinor: 120.5 }, { ...sample('draft'), amountMinor: 0 },
    { ...sample('draft'), state: 'paid' }, { ...sample('draft'), path: 'wallet' }, { ...sample('draft'), recordedAt: 'yesterday' },
    { ...sample('draft'), category: { name: 'Other', source: 'manual' } }, { ...sample('draft'), card: { id: 'A', nickname: 'x', number: '4111' } },
    { ...sample('draft'), expectedReward: { lowerMinor: 3.6, upperMinor: 3.6 } }, { ...sample('draft'), merchantHost: 'https://x.test/path' }, null, 'text',
  ]) assert.equal(isLedgerRecord(bad), false, JSON.stringify(bad));
});

test('parseLedger rejects damaged data instead of dropping records', () => {
  assert.deepEqual(parseLedger(undefined), []);
  assert.deepEqual(parseLedger({ version: 1, records: [sample('draft')] }), [sample('draft')]);
  assert.throws(() => parseLedger({ version: 1, records: [sample('draft'), { id: 'x' }] }), /could not be read/);
  assert.throws(() => parseLedger({ version: 2, records: [] }), /could not be read/);
  assert.throws(() => parseLedger([sample('draft')]), /could not be read/);
  assert.throws(() => parseLedger({ version: 1, records: [sample('draft'), sample('posted')] }), /could not be read/, 'duplicate ids');
});

test('export is a self-describing JSON document of the records only', () => {
  const text = exportLedgerJson([sample('draft')], new Date('2026-11-04T01:02:03.000Z'));
  assert.deepEqual(JSON.parse(text), { format: 'cardwise-ledger', version: 1, exportedAt: '2026-11-04T01:02:03.000Z', records: [sample('draft')] });
});

test('removing records deletes only the targeted ids', () => {
  const a = { ...sample('draft'), id: 'a' }, b = { ...sample('posted'), id: 'b' }, c = { ...sample('draft'), id: 'c' };
  assert.deepEqual(removeLedgerRecords([a, b, c], ['b']).map((r) => r.id), ['a', 'c']);
  assert.deepEqual(removeLedgerRecords([a, b, c], ['b', 'c']).map((r) => r.id), ['a']);
  assert.deepEqual(removeLedgerRecords([a, b, c], ['missing']).map((r) => r.id), ['a', 'b', 'c']);
});
