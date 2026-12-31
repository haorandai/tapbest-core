import type { LedgerRecord } from './ledger';
import { formatUsd } from './shared-helpers';

/**
 * Pure integer-cent cumulative savings helper over user-recorded / user-confirmed purchases ONLY.
 * Never counts unpurchased popup views, browsing, or refunded entries.
 *
 * Shared formula (matched penny-for-penny with iOS SwiftUI):
 *   baselineCents = Math.floor((amountCents + 50) / 100)  // 1% flat base rounded half-up to nearest cent
 *   extraMinCents = rewardMinCents - baselineCents
 *   extraMaxCents = rewardMaxCents - baselineCents
 *
 * Honesty rules:
 * - Unknown reward bounds (`null`) are excluded from dollar sums rather than counted as $0.00.
 * - Negative extra vs 1% is never clamped to 0.
 * - Range estimates keep exact min..max bounds instead of inventing a midpoint.
 */
export type RecordedSavingsEntry = {
  amountCents: number;
  rewardMinCents: number;
  rewardMaxCents: number;
};

export type EntryExtraCents = {
  baselineCents: number;
  extraMinCents: number;
  extraMaxCents: number;
};

export type RecordedSavingsSummary = {
  /** Number of valid, priced, active (non-refunded) recorded purchases included in the totals. */
  recordedCount: number;
  /** Number of active (non-refunded) recorded purchases skipped because reward bounds were unknown or invalid. */
  skippedUnknownCount: number;
  totalSpendCents: number;
  totalRewardMinCents: number;
  totalRewardMaxCents: number;
  totalExtraMinCents: number;
  totalExtraMaxCents: number;
  /** True when the summed reward estimate is a range rather than a single exact value. */
  hasRangeEstimate: boolean;
};

/** 1% flat baseline in cents, rounded half-up to the nearest cent for non-negative integer cents. */
export function baselineOnePercentCents(amountCents: number): number {
  return Math.floor((amountCents + 50) / 100);
}

/** True only when an entry has integer amountCents >= 0 and integer rewardMinCents <= rewardMaxCents. */
export function isValidRecordedSavingsEntry(entry: RecordedSavingsEntry): boolean {
  return (
    Number.isSafeInteger(entry.amountCents) &&
    entry.amountCents >= 0 &&
    Number.isSafeInteger(entry.rewardMinCents) &&
    Number.isSafeInteger(entry.rewardMaxCents) &&
    entry.rewardMinCents <= entry.rewardMaxCents
  );
}

/** Per-entry baseline and signed extra cents vs a 1% flat base card. Never clamps negative values. */
export function computeEntryExtraCents(entry: RecordedSavingsEntry): EntryExtraCents {
  const baselineCents = baselineOnePercentCents(entry.amountCents);
  return {
    baselineCents,
    extraMinCents: entry.rewardMinCents - baselineCents,
    extraMaxCents: entry.rewardMaxCents - baselineCents,
  };
}

/** Aggregates valid recorded purchase entries into exact integer-cent totals. */
export function summarizeRecordedSavings(entries: readonly RecordedSavingsEntry[]): RecordedSavingsSummary {
  let recordedCount = 0;
  let skippedUnknownCount = 0;
  let totalSpendCents = 0;
  let totalRewardMinCents = 0;
  let totalRewardMaxCents = 0;
  let totalExtraMinCents = 0;
  let totalExtraMaxCents = 0;

  for (const entry of entries) {
    if (!isValidRecordedSavingsEntry(entry)) {
      skippedUnknownCount += 1;
      continue;
    }
    const { extraMinCents, extraMaxCents } = computeEntryExtraCents(entry);
    recordedCount += 1;
    totalSpendCents += entry.amountCents;
    totalRewardMinCents += entry.rewardMinCents;
    totalRewardMaxCents += entry.rewardMaxCents;
    totalExtraMinCents += extraMinCents;
    totalExtraMaxCents += extraMaxCents;
  }

  return {
    recordedCount,
    skippedUnknownCount,
    totalSpendCents,
    totalRewardMinCents,
    totalRewardMaxCents,
    totalExtraMinCents,
    totalExtraMaxCents,
    hasRangeEstimate: totalRewardMinCents !== totalRewardMaxCents,
  };
}

/** Summarizes active (non-refunded) local ledger records without treating unknown bounds as zero. */
export function summarizeLedgerSavings(records: readonly LedgerRecord[]): RecordedSavingsSummary {
  let skippedUnknownCount = 0;
  const priced: RecordedSavingsEntry[] = [];

  for (const record of records) {
    if (record.state === 'refunded') continue;
    const { lowerMinor, upperMinor } = record.expectedReward;
    if (lowerMinor === null || upperMinor === null) {
      skippedUnknownCount += 1;
      continue;
    }
    priced.push({
      amountCents: record.amountMinor,
      rewardMinCents: lowerMinor,
      rewardMaxCents: upperMinor,
    });
  }

  const summary = summarizeRecordedSavings(priced);
  return {
    ...summary,
    skippedUnknownCount: summary.skippedUnknownCount + skippedUnknownCount,
  };
}

/** Signed USD string: `+$2.40`, `-$0.40`, `$0.00`. Never clamps negative values. */
export function formatSignedUsd(cents: number): string {
  if (cents > 0) return `+${formatUsd(cents)}`;
  return formatUsd(cents);
}

/** Unsigned USD amount or honest range: `$3.60` or `$1.20–$3.60`. */
export function formatSavingsAmountRange(minCents: number, maxCents: number): string {
  return minCents === maxCents ? formatUsd(minCents) : `${formatUsd(minCents)}–${formatUsd(maxCents)}`;
}

/**
 * Signed extra-vs-1% USD value or honest range without inventing a midpoint:
 * - exact: `+$2.40`, `-$0.40`, `$0.00`
 * - non-negative range: `+$1.20–$2.40`
 * - range crossing or below zero: `-$0.40 to +$1.40`, `-$1.20 to -$0.40`
 */
export function formatSavingsExtraRange(minCents: number, maxCents: number): string {
  if (minCents === maxCents) return formatSignedUsd(minCents);
  if (minCents >= 0) return `+${formatUsd(minCents)}–${formatUsd(maxCents)}`;
  return `${formatSignedUsd(minCents)} to ${formatSignedUsd(maxCents)}`;
}

/** Quiet single-line delta label for inline post-record confirmation (e.g. `+$2.40 vs 1%`). */
export function formatRecordSavingsDelta(record: Pick<LedgerRecord, 'amountMinor' | 'expectedReward'>): string {
  const { lowerMinor, upperMinor } = record.expectedReward;
  if (
    lowerMinor === null ||
    upperMinor === null ||
    !isValidRecordedSavingsEntry({ amountCents: record.amountMinor, rewardMinCents: lowerMinor, rewardMaxCents: upperMinor })
  ) {
    return 'reward estimate unknown';
  }
  const { extraMinCents, extraMaxCents } = computeEntryExtraCents({
    amountCents: record.amountMinor,
    rewardMinCents: lowerMinor,
    rewardMaxCents: upperMinor,
  });
  return `${formatSavingsExtraRange(extraMinCents, extraMaxCents)} vs 1%`;
}
