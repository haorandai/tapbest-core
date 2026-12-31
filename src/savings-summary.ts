import { isCalendarDate } from './decision-primitives';
import type { Card } from './reward-calculations';
import { evaluateWalletStatementCredits } from './statement-credits';
import { evaluateSubTracker, type SubTracker } from './sub-tracker';

/**
 * Honest Savings & Value Summary engine across recurring statement credits,
 * logged purchase decisions, and active SUB minimum-spend trackers.
 * Zero inflated projections; mirrored identically by `CardwiseCoreSwift/SavingsSummary.swift`.
 */

export type LoggedDecisionValueInput = {
  amountDollars: number;
  earnedDollars?: number | null;
  effectiveRatePercent?: number | null;
};

export type SavingsValueSummary = {
  creditsRescuedYearDollars: number;
  creditsRescuedCount: number;
  creditsAvailableRemainingDollars: number;
  loggedExtraValueDollars: number;
  loggedDecisionsCount: number;
  activeSubCount: number;
  activeSubSpentDollars: number;
  activeSubTargetDollars: number;
  totalTrackedValueDollars: number;
};

export type ComputeSavingsSummaryInput = {
  cards: readonly Card[];
  usedCredits: Readonly<Record<string, boolean>> | ReadonlySet<string>;
  todayIso: string;
  loggedDecisions?: readonly LoggedDecisionValueInput[];
  subTrackers?: readonly SubTracker[];
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

function isValidPeriodKeyForYear(periodKey: string, year: string): boolean {
  if (periodKey === year) return true;
  if (!periodKey.startsWith(`${year}-`)) return false;
  const suffix = periodKey.slice(5);
  return /^(?:0[1-9]|1[0-2]|Q[1-4]|H[12])$/.test(suffix);
}

function toUsedCreditsRecord(
  usedCredits: Readonly<Record<string, boolean>> | ReadonlySet<string>,
): Record<string, boolean> {
  if (usedCredits instanceof Set) {
    const out: Record<string, boolean> = {};
    for (const key of usedCredits) out[key] = true;
    return out;
  }
  return usedCredits as Record<string, boolean>;
}

/**
 * Computes strictly verifiable, non-inflated tracked value across:
 * - recurring statement credits marked used in the current calendar year (`YYYY`)
 * - currently unused active-period statement credits
 * - logged purchase decisions (`sum(max(0, earnedDollars - amountDollars * 0.01))`)
 * - active SUB minimum-spend progress
 */
export function computeSavingsSummary(input: ComputeSavingsSummaryInput): SavingsValueSummary {
  const { cards, usedCredits, todayIso, loggedDecisions, subTrackers } = input;
  const usedMap = toUsedCreditsRecord(usedCredits);
  const year = isCalendarDate(todayIso) ? todayIso.slice(0, 4) : '';

  const creditEval = evaluateWalletStatementCredits(cards, usedMap, todayIso);
  const creditsAvailableRemainingDollars = round2(creditEval.remainingThisPeriodUsd);

  // Sum ALL verified credit usages recorded for the current calendar year (not only the current month/quarter).
  let creditsRescuedYearMinor = 0;
  let creditsRescuedCount = 0;
  if (year) {
    const creditValueByPrefix = new Map<string, number>();
    for (const item of creditEval.items) {
      creditValueByPrefix.set(`${item.cardId}::${item.credit.id}::`, Math.round(item.credit.amountUsd * 100));
    }
    for (const [key, isUsed] of Object.entries(usedMap)) {
      if (!isUsed) continue;
      const lastSep = key.lastIndexOf('::');
      if (lastSep <= 0) continue;
      const prefix = key.slice(0, lastSep + 2);
      const periodKey = key.slice(lastSep + 2);
      const amountMinor = creditValueByPrefix.get(prefix);
      if (amountMinor === undefined) continue;
      if (!isValidPeriodKeyForYear(periodKey, year)) continue;
      creditsRescuedYearMinor += amountMinor;
      creditsRescuedCount += 1;
    }
  }

  let loggedExtraMinor = 0;
  let loggedDecisionsCount = 0;
  if (loggedDecisions?.length) {
    for (const d of loggedDecisions) {
      if (typeof d.amountDollars !== 'number' || !Number.isFinite(d.amountDollars) || d.amountDollars < 0) continue;
      let earnedDollars: number | null = null;
      if (typeof d.earnedDollars === 'number' && Number.isFinite(d.earnedDollars) && d.earnedDollars >= 0) {
        earnedDollars = d.earnedDollars;
      } else if (
        typeof d.effectiveRatePercent === 'number'
        && Number.isFinite(d.effectiveRatePercent)
        && d.effectiveRatePercent >= 0
      ) {
        earnedDollars = d.amountDollars * (d.effectiveRatePercent / 100);
      }
      if (earnedDollars === null) continue;
      const baselineDollars = d.amountDollars * 0.01;
      const extraMinor = Math.max(0, Math.round((earnedDollars - baselineDollars) * 100));
      loggedExtraMinor += extraMinor;
      loggedDecisionsCount += 1;
    }
  }

  let activeSubCount = 0;
  let activeSubSpentMinor = 0;
  let activeSubTargetMinor = 0;
  if (subTrackers?.length) {
    for (const tracker of subTrackers) {
      const status = evaluateSubTracker(tracker, todayIso);
      if (!status.isActive) continue;
      activeSubCount += 1;
      activeSubSpentMinor += Math.round(tracker.spentDollars * 100);
      activeSubTargetMinor += Math.round(tracker.targetSpendDollars * 100);
    }
  }

  const creditsRescuedYearDollars = creditsRescuedYearMinor / 100;
  const loggedExtraValueDollars = loggedExtraMinor / 100;
  const totalTrackedValueDollars = (creditsRescuedYearMinor + loggedExtraMinor) / 100;

  return {
    creditsRescuedYearDollars,
    creditsRescuedCount,
    creditsAvailableRemainingDollars,
    loggedExtraValueDollars,
    loggedDecisionsCount,
    activeSubCount,
    activeSubSpentDollars: activeSubSpentMinor / 100,
    activeSubTargetDollars: activeSubTargetMinor / 100,
    totalTrackedValueDollars,
  };
}
