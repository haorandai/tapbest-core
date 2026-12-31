import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeSavingsSummary,
  createCardFromTemplate,
  statementCreditUsageKey,
} from 'tapbest-core/selection';

describe('computeSavingsSummary', () => {
  it('computes identical honest credit, decision, and SUB totals', () => {
    const gold = createCardFromTemplate('amex-gold', '2026-12-15');
    // Amex Gold credits in Dec 2026: Uber $10/mo, Dining $10/mo, Dunkin $7/mo, Resy $50/H2 (total active period = $77)
    const usedCredits = {
      // Current year previous months (should count toward rescued year!)
      [statementCreditUsageKey(gold.id, 'amex-gold:uber-monthly', '2026-01')]: true,
      [statementCreditUsageKey(gold.id, 'amex-gold:uber-monthly', '2026-12')]: true,
      [statementCreditUsageKey(gold.id, 'amex-gold:dining-monthly', '2026-12')]: true,
      [statementCreditUsageKey(gold.id, 'amex-gold:resy-semiannual', '2026-H1')]: true,
      // Prior year (MUST be excluded!)
      [statementCreditUsageKey(gold.id, 'amex-gold:uber-monthly', '2025-12')]: true,
      // Invalid period suffix (MUST be excluded!)
      [statementCreditUsageKey(gold.id, 'amex-gold:uber-monthly', '2026-invalid')]: true,
    };

    const summary = computeSavingsSummary({
      cards: [gold],
      usedCredits,
      todayIso: '2026-12-15',
      loggedDecisions: [
        { amountDollars: 100, earnedDollars: 5 }, // extra = $4.00
        { amountDollars: 200, effectiveRatePercent: 4 }, // earned $8, base $2 -> extra = $6.00
        { amountDollars: 50, earnedDollars: 0.25 }, // below 1% ($0.50) -> clamped to $0.00
        { amountDollars: 100 }, // missing earned/rate -> skipped
      ],
      subTrackers: [
        { cardId: gold.id, targetSpendDollars: 4000, spentDollars: 1500, deadlineIso: '2027-02-01', enabled: true },
        { cardId: 'done', targetSpendDollars: 3000, spentDollars: 3000, enabled: true }, // completed
        { cardId: 'old', targetSpendDollars: 3000, spentDollars: 500, deadlineIso: '2026-12-01', enabled: true }, // expired
        { cardId: 'off', targetSpendDollars: 3000, spentDollars: 500, enabled: false }, // disabled
      ],
    });

    assert.equal(summary.creditsRescuedYearDollars, 80); // $10 + $10 + $10 + $50
    assert.equal(summary.creditsRescuedCount, 4);
    assert.equal(summary.creditsAvailableRemainingDollars, 57); // Dunkin $7 + Resy H2 $50
    assert.equal(summary.loggedExtraValueDollars, 10); // $4 + $6 + $0
    assert.equal(summary.loggedDecisionsCount, 3);
    assert.equal(summary.activeSubCount, 1);
    assert.equal(summary.activeSubSpentDollars, 1500);
    assert.equal(summary.activeSubTargetDollars, 4000);
    assert.equal(summary.totalTrackedValueDollars, 90); // $80 + $10

    // Set<string> input yields identical output
    const setSummary = computeSavingsSummary({
      cards: [gold],
      usedCredits: new Set(Object.keys(usedCredits)),
      todayIso: '2026-12-15',
      loggedDecisions: [
        { amountDollars: 100, earnedDollars: 5 },
        { amountDollars: 200, effectiveRatePercent: 4 },
        { amountDollars: 50, earnedDollars: 0.25 },
      ],
      subTrackers: [
        { cardId: gold.id, targetSpendDollars: 4000, spentDollars: 1500, deadlineIso: '2027-02-01', enabled: true },
      ],
    });
    assert.deepEqual(setSummary, summary);
  });
});
