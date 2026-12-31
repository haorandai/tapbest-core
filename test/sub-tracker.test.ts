import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createCardFromTemplate,
  evaluateSubTracker,
  MAX_SUB_TRACKERS,
  mergeSubTrackers,
  normalizeSubTrackers,
  rankInstantCards,
  sanitizeSubTracker,
  type SubTracker,
} from 'tapbest-core/selection';
import {
  canonicalizeSyncDoc,
  createEmptySyncDoc,
  mergeSyncDocs,
  serializeSyncDoc,
  validateSyncDoc,
} from 'tapbest-core/sync-doc';

describe('SubTracker normalization, merge, and evaluation', () => {
  it('validates bounds and drops invalid entries', () => {
    assert.equal(sanitizeSubTracker(null), null);
    assert.equal(sanitizeSubTracker({ cardId: '', targetSpendDollars: 4000, spentDollars: 0, enabled: true }), null);
    assert.equal(sanitizeSubTracker({ cardId: 'a', targetSpendDollars: 0, spentDollars: 0, enabled: true }), null);
    assert.equal(sanitizeSubTracker({ cardId: 'a', targetSpendDollars: 1_000_001, spentDollars: 0, enabled: true }), null);
    assert.equal(sanitizeSubTracker({ cardId: 'a', targetSpendDollars: 4000, spentDollars: -1, enabled: true }), null);
    assert.equal(sanitizeSubTracker({ cardId: 'a', targetSpendDollars: 4000, spentDollars: 100, deadlineIso: '2027-99-99', enabled: true }), null);
    assert.equal(sanitizeSubTracker({ cardId: 'a', targetSpendDollars: 4000, spentDollars: 100, bonusValueDollars: 100_001, enabled: true }), null);
    assert.equal(sanitizeSubTracker({ cardId: 'a', targetSpendDollars: 4000, spentDollars: 100, updatedAt: 'not-a-date', enabled: true }), null);
    assert.equal(sanitizeSubTracker({ cardId: 'a'.repeat(121), targetSpendDollars: 4000, spentDollars: 0, enabled: true }), null);

    const clean = sanitizeSubTracker({
      cardId: '  card-csp  ',
      targetSpendDollars: 4000,
      spentDollars: 1234.567,
      deadlineIso: '2027-03-31',
      bonusValueDollars: 600,
      enabled: true,
      updatedAt: '2026-12-30T10:00:00.000Z',
    });
    assert.deepEqual(clean, {
      cardId: 'card-csp',
      targetSpendDollars: 4000,
      spentDollars: 1234.57,
      deadlineIso: '2027-03-31',
      bonusValueDollars: 600,
      enabled: true,
      updatedAt: '2026-12-30T10:00:00.000Z',
    });
  });

  it('normalizes max 30 entries and merges deterministically (newer updatedAt, then larger spentDollars)', () => {
    const many: SubTracker[] = Array.from({ length: 35 }, (_, i) => ({
      cardId: `card-${String(i).padStart(2, '0')}`,
      targetSpendDollars: 3000,
      spentDollars: i * 10,
      enabled: true,
    }));
    const norm = normalizeSubTrackers(many);
    assert.equal(norm.length, MAX_SUB_TRACKERS);
    assert.equal(norm[0]!.cardId, 'card-00');
    assert.equal(norm[29]!.cardId, 'card-29');

    const older: SubTracker = { cardId: 'c1', targetSpendDollars: 4000, spentDollars: 3000, enabled: true, updatedAt: '2026-12-20T00:00:00.000Z' };
    const newer: SubTracker = { cardId: 'c1', targetSpendDollars: 4000, spentDollars: 1500, enabled: true, updatedAt: '2026-12-25T00:00:00.000Z' };
    assert.deepEqual(mergeSubTrackers([older], [newer]), [newer]);
    assert.deepEqual(mergeSubTrackers([newer], [older]), [newer]); // commutative
    assert.deepEqual(mergeSubTrackers([newer], [newer]), [newer]); // idempotent

    // Equal updatedAt -> larger spentDollars wins
    const tieLow: SubTracker = { cardId: 'c1', targetSpendDollars: 4000, spentDollars: 1200, enabled: true, updatedAt: '2026-12-25T00:00:00.000Z' };
    const tieHigh: SubTracker = { cardId: 'c1', targetSpendDollars: 4000, spentDollars: 2400, enabled: true, updatedAt: '2026-12-25T00:00:00.000Z' };
    assert.deepEqual(mergeSubTrackers([tieLow], [tieHigh]), [tieHigh]);
    assert.deepEqual(mergeSubTrackers([tieHigh], [tieLow]), [tieHigh]);
  });

  it('evaluates active, completed, expired, and disabled states accurately', () => {
    const active = evaluateSubTracker(
      { cardId: 'c1', targetSpendDollars: 4000, spentDollars: 1000, deadlineIso: '2027-01-10', bonusValueDollars: 600, enabled: true },
      '2027-01-01',
    );
    assert.equal(active.isActive, true);
    assert.equal(active.isCompleted, false);
    assert.equal(active.isExpired, false);
    assert.equal(active.remainingDollars, 3000);
    assert.equal(active.progressRatio, 0.25);
    assert.equal(active.daysLeft, 9);
    assert.equal(active.effectiveSubBoostPercent, 15);
    assert.equal(active.isPriorityApplied, true);

    const completed = evaluateSubTracker(
      { cardId: 'c1', targetSpendDollars: 4000, spentDollars: 4000, deadlineIso: '2027-01-10', enabled: true },
      '2027-01-01',
    );
    assert.equal(completed.isActive, false);
    assert.equal(completed.isCompleted, true);
    assert.equal(completed.remainingDollars, 0);
    assert.equal(completed.progressRatio, 1);

    const expired = evaluateSubTracker(
      { cardId: 'c1', targetSpendDollars: 4000, spentDollars: 1000, deadlineIso: '2026-12-31', enabled: true },
      '2027-01-01',
    );
    assert.equal(expired.isActive, false);
    assert.equal(expired.isExpired, true);
    assert.equal(expired.daysLeft, 0);

    const disabled = evaluateSubTracker(
      { cardId: 'c1', targetSpendDollars: 4000, spentDollars: 1000, deadlineIso: '2027-01-10', enabled: false },
      '2027-01-01',
    );
    assert.equal(disabled.isActive, false);
    assert.equal(disabled.isPriorityApplied, false);
  });

  it('round-trips and merges subTrackers inside SyncDoc v2 while omitting empty arrays', () => {
    const empty = canonicalizeSyncDoc(createEmptySyncDoc({ platform: 'ios', deviceId: 'dev-a' }, '2026-12-30T00:00:00.000Z'));
    assert.equal(empty.subTrackers, undefined);
    assert.equal(serializeSyncDoc(empty).includes('subTrackers'), false);

    const docA = {
      ...createEmptySyncDoc({ platform: 'ios', deviceId: 'dev-a' }, '2026-12-30T00:00:00.000Z'),
      subTrackers: [{ cardId: 'c1', targetSpendDollars: 4000, spentDollars: 1000, deadlineIso: '2027-03-31', bonusValueDollars: 600, enabled: true, updatedAt: '2026-12-28T00:00:00.000Z' }],
    };
    const docB = {
      ...createEmptySyncDoc({ platform: 'chrome', deviceId: 'dev-b' }, '2026-12-30T00:05:00.000Z'),
      subTrackers: [{ cardId: 'c1', targetSpendDollars: 4000, spentDollars: 1800, deadlineIso: '2027-03-31', bonusValueDollars: 600, enabled: true, updatedAt: '2026-12-29T00:00:00.000Z' }],
    };

    const validatedA = validateSyncDoc(docA);
    assert.equal(validatedA.subTrackers?.length, 1);
    const mergedAB = mergeSyncDocs(docA, docB);
    const mergedBA = mergeSyncDocs(docB, docA);
    assert.equal(serializeSyncDoc(mergedAB), serializeSyncDoc(mergedBA));
    assert.equal(mergedAB.subTrackers?.[0]?.spentDollars, 1800);

    // Reject invalid subTracker entry in validateSyncDoc
    assert.throws(() => validateSyncDoc({
      ...empty,
      subTrackers: [{ cardId: 'c1', targetSpendDollars: -10, spentDollars: 0, enabled: true }],
    }));
  });

  it('prioritizes active SUB cards in rankInstantCards while preserving true base returns', () => {
    const bcp = createCardFromTemplate('amex-blue-cash-preferred', '2027-01-15'); // 6% groceries
    const csp = createCardFromTemplate('chase-sapphire-preferred', '2027-01-15'); // 1x @ 1.25cpp = 1.25% groceries
    const cfu = createCardFromTemplate('chase-freedom-unlimited', '2027-01-15'); // 1.5% groceries

    // Without SUB trackers -> BCP wins at 6%
    const normal = rankInstantCards([bcp, csp, cfu], 'Groceries', '2027-01-15', { amountMinor: 10_000 });
    assert.equal(normal.winners[0]!.card.id, bcp.id);
    assert.equal(normal.winners[0]!.estimatedRewardMinor, 600);

    // Active SUB on CSP -> CSP wins, true base return stays 1.25% ($1.25)
    const subCsp: SubTracker = { cardId: csp.id, targetSpendDollars: 4000, spentDollars: 1000, deadlineIso: '2027-03-01', bonusValueDollars: 600, enabled: true };
    const prioritized = rankInstantCards([bcp, csp, cfu], 'Groceries', '2027-01-15', {
      amountMinor: 10_000,
      subTrackers: [subCsp],
    });
    assert.equal(prioritized.isTie, false);
    assert.equal(prioritized.winners[0]!.card.id, csp.id);
    assert.equal(prioritized.winners[0]!.rate, 1);
    assert.equal(prioritized.winners[0]!.effectiveTenThousandths, 12_500);
    assert.equal(prioritized.winners[0]!.estimatedRewardMinor, 125);
    assert.equal(prioritized.winners[0]!.subStatus?.isPriorityApplied, true);
    assert.equal(prioritized.winners[0]!.subStatus?.effectiveSubBoostPercent, 15);
    assert.equal(prioritized.runnersUp[0]!.card.id, bcp.id);

    // prioritizeSub: false disables override while still exposing subStatus
    const off = rankInstantCards([bcp, csp, cfu], 'Groceries', '2027-01-15', {
      amountMinor: 10_000,
      subTrackers: [subCsp],
      prioritizeSub: false,
    });
    assert.equal(off.winners[0]!.card.id, bcp.id);
    const cspEntry = off.runnersUp.find((e) => e.card.id === csp.id);
    assert.equal(cspEntry?.subStatus?.isActive, true);
    assert.equal(cspEntry?.subStatus?.isPriorityApplied, false);

    // Completed, expired, and disabled SUBs stop prioritizing
    for (const stoppedSub of [
      { ...subCsp, spentDollars: 4000 },
      { ...subCsp, deadlineIso: '2027-01-14' },
      { ...subCsp, enabled: false },
    ]) {
      const r = rankInstantCards([bcp, csp, cfu], 'Groceries', '2027-01-15', {
        amountMinor: 10_000,
        subTrackers: [stoppedSub],
      });
      assert.equal(r.winners[0]!.card.id, bcp.id);
    }

    // Two active SUB cards: soonest non-null deadline wins ahead of later or null deadline
    const subCfuSooner: SubTracker = { cardId: cfu.id, targetSpendDollars: 500, spentDollars: 100, deadlineIso: '2027-02-01', enabled: true };
    const subBcpNone: SubTracker = { cardId: bcp.id, targetSpendDollars: 3000, spentDollars: 500, deadlineIso: null, enabled: true };
    const tie = rankInstantCards([bcp, csp, cfu], 'Groceries', '2027-01-15', {
      amountMinor: 10_000,
      subTrackers: [subBcpNone, subCsp, subCfuSooner],
    });
    assert.equal(tie.winners[0]!.card.id, cfu.id);
    assert.equal(tie.runnersUp[0]!.card.id, csp.id);
    assert.equal(tie.runnersUp[1]!.card.id, bcp.id);

    // Unaccepted network at Costco stays rejected even with an active SUB
    const atCostco = rankInstantCards([bcp, csp], 'Groceries', '2027-01-15', {
      hostname: 'costco.com',
      channel: 'in-store',
      subTrackers: [{ cardId: bcp.id, targetSpendDollars: 3000, spentDollars: 0, deadlineIso: '2027-02-01', enabled: true }],
    });
    assert.equal(atCostco.winners[0]!.card.id, csp.id);
    const rejectedBcp = atCostco.runnersUp.find((e) => e.card.id === bcp.id);
    assert.equal(rejectedBcp?.notAccepted, true);
    assert.equal(rejectedBcp?.subStatus?.isPriorityApplied, false);
  });
});
