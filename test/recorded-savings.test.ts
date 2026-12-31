import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  baselineOnePercentCents,
  computeEntryExtraCents,
  formatRecordSavingsDelta,
  formatSavingsAmountRange,
  formatSavingsExtraRange,
  formatSignedUsd,
  summarizeLedgerSavings,
  summarizeRecordedSavings,
  type LedgerRecord,
} from '../src/index';

function makeRecord(overrides: Partial<LedgerRecord> & Pick<LedgerRecord, 'id' | 'amountMinor' | 'expectedReward'>): LedgerRecord {
  return {
    state: 'draft',
    recordedAt: '2026-12-20T12:00:00.000Z',
    merchantHost: 'shop.example',
    category: { name: 'Dining', source: 'manual', confirmed: true },
    card: { id: 'card-a', nickname: 'Card A' },
    path: 'direct',
    selection: 'recommended',
    ...overrides,
  };
}

test('baselineOnePercentCents rounds half-up to the nearest cent', () => {
  assert.equal(baselineOnePercentCents(0), 0);
  assert.equal(baselineOnePercentCents(49), 0);
  assert.equal(baselineOnePercentCents(50), 1);
  assert.equal(baselineOnePercentCents(99), 1);
  assert.equal(baselineOnePercentCents(149), 1);
  assert.equal(baselineOnePercentCents(150), 2);
  assert.equal(baselineOnePercentCents(10000), 100);
  assert.equal(baselineOnePercentCents(12000), 120);
  assert.equal(baselineOnePercentCents(12349), 123);
  assert.equal(baselineOnePercentCents(12350), 124);
});

test('empty recorded list produces all zeros and hasRangeEstimate=false', () => {
  assert.deepEqual(summarizeRecordedSavings([]), {
    recordedCount: 0,
    skippedUnknownCount: 0,
    totalSpendCents: 0,
    totalRewardMinCents: 0,
    totalRewardMaxCents: 0,
    totalExtraMinCents: 0,
    totalExtraMaxCents: 0,
    hasRangeEstimate: false,
  });
});

test('exact multi-entry savings sums integer cents penny-for-penny', () => {
  // $120.00 at 3% = $3.60 (baseline $1.20, extra +$2.40)
  // $50.50 at 4% = $2.02 (baseline floor(5100/100) = 51¢, extra +$1.51)
  // $123.50 at 2% = $2.47 (baseline floor(12400/100) = 124¢, extra +$1.23)
  const summary = summarizeRecordedSavings([
    { amountCents: 12000, rewardMinCents: 360, rewardMaxCents: 360 },
    { amountCents: 5050, rewardMinCents: 202, rewardMaxCents: 202 },
    { amountCents: 12350, rewardMinCents: 247, rewardMaxCents: 247 },
  ]);
  assert.deepEqual(summary, {
    recordedCount: 3,
    skippedUnknownCount: 0,
    totalSpendCents: 29400,
    totalRewardMinCents: 809,
    totalRewardMaxCents: 809,
    totalExtraMinCents: 514,
    totalExtraMaxCents: 514,
    hasRangeEstimate: false,
  });
  assert.equal(formatSavingsAmountRange(summary.totalRewardMinCents, summary.totalRewardMaxCents), '$8.09');
  assert.equal(formatSavingsExtraRange(summary.totalExtraMinCents, summary.totalExtraMaxCents), '+$5.14');
});

test('range estimates preserve honest bounds without inventing a midpoint', () => {
  // Entry 1: $100.00, $1.00–$4.00 (baseline $1.00, extra $0.00 to +$3.00)
  // Entry 2: $50.00, $2.00 exact (baseline $0.50, extra +$1.50)
  const summary = summarizeRecordedSavings([
    { amountCents: 10000, rewardMinCents: 100, rewardMaxCents: 400 },
    { amountCents: 5000, rewardMinCents: 200, rewardMaxCents: 200 },
  ]);
  assert.deepEqual(summary, {
    recordedCount: 2,
    skippedUnknownCount: 0,
    totalSpendCents: 15000,
    totalRewardMinCents: 300,
    totalRewardMaxCents: 600,
    totalExtraMinCents: 150,
    totalExtraMaxCents: 450,
    hasRangeEstimate: true,
  });
  assert.equal(formatSavingsAmountRange(summary.totalRewardMinCents, summary.totalRewardMaxCents), '$3.00–$6.00');
  assert.equal(formatSavingsExtraRange(summary.totalExtraMinCents, summary.totalExtraMaxCents), '+$1.50–$4.50');
});

test('negative extra vs 1% is never clamped to zero', () => {
  // $100.00 with 0.5% ($0.50) => extra -$0.50
  assert.deepEqual(computeEntryExtraCents({ amountCents: 10000, rewardMinCents: 50, rewardMaxCents: 50 }), {
    baselineCents: 100,
    extraMinCents: -50,
    extraMaxCents: -50,
  });
  // $100.00 where fee exceeds reward => net -$1.50, extra -$2.50
  const feeLoss = summarizeRecordedSavings([
    { amountCents: 10000, rewardMinCents: -150, rewardMaxCents: -150 },
  ]);
  assert.equal(feeLoss.totalExtraMinCents, -250);
  assert.equal(feeLoss.totalExtraMaxCents, -250);
  assert.equal(formatSignedUsd(-250), '-$2.50');
  assert.equal(formatSavingsExtraRange(-250, -250), '-$2.50');
  assert.equal(formatSavingsExtraRange(-40, 140), '-$0.40 to +$1.40');
  assert.equal(formatSavingsExtraRange(-120, -40), '-$1.20 to -$0.40');
  assert.equal(formatSignedUsd(0), '$0.00');
});

test('invalid entries and unknown bounds are skipped honestly, never counted as zero', () => {
  const summary = summarizeRecordedSavings([
    { amountCents: 10000, rewardMinCents: 200, rewardMaxCents: 200 },
    { amountCents: -100, rewardMinCents: 0, rewardMaxCents: 0 },
    { amountCents: 10000, rewardMinCents: 300, rewardMaxCents: 200 },
    { amountCents: 100.5, rewardMinCents: 1, rewardMaxCents: 1 },
  ]);
  assert.equal(summary.recordedCount, 1);
  assert.equal(summary.skippedUnknownCount, 3);
  assert.equal(summary.totalSpendCents, 10000);
  assert.equal(summary.totalRewardMinCents, 200);
  assert.equal(summary.totalExtraMinCents, 100);
});

test('summarizeLedgerSavings excludes refunded entries and counts unknown bounds separately', () => {
  const records: LedgerRecord[] = [
    makeRecord({ id: 'r1', amountMinor: 12000, expectedReward: { lowerMinor: 360, upperMinor: 360 } }),
    makeRecord({ id: 'r2', state: 'posted', amountMinor: 8000, expectedReward: { lowerMinor: 40, upperMinor: 40 } }),
    makeRecord({ id: 'r3', state: 'refunded', amountMinor: 50000, expectedReward: { lowerMinor: 2000, upperMinor: 2000 } }),
    makeRecord({ id: 'r4', amountMinor: 4000, expectedReward: { lowerMinor: null, upperMinor: 160 } }),
  ];
  const summary = summarizeLedgerSavings(records);
  assert.deepEqual(summary, {
    recordedCount: 2,
    skippedUnknownCount: 1,
    totalSpendCents: 20000,
    totalRewardMinCents: 400,
    totalRewardMaxCents: 400,
    totalExtraMinCents: 200, // (360 - 120) + (40 - 80) = 240 - 40 = 200
    totalExtraMaxCents: 200,
    hasRangeEstimate: false,
  });
  assert.equal(formatRecordSavingsDelta(records[0]!), '+$2.40 vs 1%');
  assert.equal(formatRecordSavingsDelta(records[1]!), '-$0.40 vs 1%');
  assert.equal(formatRecordSavingsDelta(records[3]!), 'reward estimate unknown');
});

test('empty after delete/reset returns zero state', () => {
  const cleared = summarizeLedgerSavings([]);
  assert.equal(cleared.recordedCount, 0);
  assert.equal(cleared.totalSpendCents, 0);
  assert.equal(cleared.totalExtraMinCents, 0);
  assert.equal(cleared.skippedUnknownCount, 0);
});

test('RS-04: $0.00 recorded purchase is counted as valid with zero totals', () => {
  const summary = summarizeRecordedSavings([
    { amountCents: 0, rewardMinCents: 0, rewardMaxCents: 0 },
  ]);
  assert.deepEqual(summary, {
    recordedCount: 1,
    skippedUnknownCount: 0,
    totalSpendCents: 0,
    totalRewardMinCents: 0,
    totalRewardMaxCents: 0,
    totalExtraMinCents: 0,
    totalExtraMaxCents: 0,
    hasRangeEstimate: false,
  });
});

test('RS-08: formatSavingsExtraRange(0, 240) formats cleanly as +$0.00–$2.40', () => {
  assert.equal(formatSavingsExtraRange(0, 240), '+$0.00–$2.40');
});
