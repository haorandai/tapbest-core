import { isCalendarDate } from './decision-primitives';
import { daysBetween } from './shared-helpers';

/**
 * Pure Sign-Up Bonus (SUB) minimum-spend tracker and deterministic merge/evaluation engine.
 * Zero external dependencies; mirrored identically by `CardwiseCoreSwift/SubTracker.swift`.
 */

export const MAX_SUB_TRACKERS = 30;
export const MAX_SUB_SPEND_DOLLARS = 1_000_000;
export const MAX_SUB_BONUS_DOLLARS = 100_000;
const MAX_CARD_ID_CHARS = 120;
const MAX_UPDATED_AT_CHARS = 40;

export type SubTracker = {
  cardId: string;
  targetSpendDollars: number;
  spentDollars: number;
  deadlineIso?: string | null;
  bonusValueDollars?: number | null;
  enabled: boolean;
  updatedAt?: string | null;
  deletedAt?: string | null;
};

export const isSubTrackerDeleted = (t: SubTracker): boolean => Boolean(t.deletedAt?.trim());

export const activeSubTrackers = (list: readonly SubTracker[] | null | undefined): SubTracker[] =>
  Array.isArray(list) ? list.filter((t) => !isSubTrackerDeleted(t)) : [];

export type SubTrackerStatus = {
  cardId: string;
  isActive: boolean;
  isCompleted: boolean;
  isExpired: boolean;
  remainingDollars: number;
  progressRatio: number;
  daysLeft: number | null;
  effectiveSubBoostPercent: number | null;
  isPriorityApplied: boolean;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

const parseUpdatedAtEpochMs = (raw: string | null | undefined): number | null => {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length < 10 || trimmed.length > MAX_UPDATED_AT_CHARS) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
};

const compareSubUtf8 = (a: string, b: string): number => {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.min(ab.length, bb.length);
  for (let i = 0; i < len; i++) {
    if (ab[i]! < bb[i]!) return -1;
    if (ab[i]! > bb[i]!) return 1;
  }
  return ab.length < bb.length ? -1 : ab.length > bb.length ? 1 : 0;
};

/** Validates and sanitizes a single untrusted `SubTracker` record; returns `null` if invalid. */
export function sanitizeSubTracker(raw: unknown): SubTracker | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  if (typeof obj.cardId !== 'string') return null;
  const cardId = obj.cardId.trim();
  if (cardId.length < 1 || cardId.length > MAX_CARD_ID_CHARS) return null;

  const target = obj.targetSpendDollars;
  if (typeof target !== 'number' || !Number.isFinite(target) || target <= 0 || target > MAX_SUB_SPEND_DOLLARS) {
    return null;
  }

  const spent = obj.spentDollars;
  if (typeof spent !== 'number' || !Number.isFinite(spent) || spent < 0 || spent > MAX_SUB_SPEND_DOLLARS) {
    return null;
  }

  if (typeof obj.enabled !== 'boolean') return null;

  let deadlineIso: string | null | undefined;
  if (obj.deadlineIso !== undefined && obj.deadlineIso !== null && obj.deadlineIso !== '') {
    if (typeof obj.deadlineIso !== 'string') return null;
    const trimmedDeadline = obj.deadlineIso.trim();
    if (!isCalendarDate(trimmedDeadline)) return null;
    deadlineIso = trimmedDeadline;
  } else if (obj.deadlineIso === null) {
    deadlineIso = null;
  }

  let bonusValueDollars: number | null | undefined;
  if (obj.bonusValueDollars !== undefined && obj.bonusValueDollars !== null) {
    if (
      typeof obj.bonusValueDollars !== 'number'
      || !Number.isFinite(obj.bonusValueDollars)
      || obj.bonusValueDollars < 0
      || obj.bonusValueDollars > MAX_SUB_BONUS_DOLLARS
    ) {
      return null;
    }
    bonusValueDollars = round2(obj.bonusValueDollars);
  } else if (obj.bonusValueDollars === null) {
    bonusValueDollars = null;
  }

  const out: SubTracker = {
    cardId,
    targetSpendDollars: round2(target),
    spentDollars: round2(spent),
    enabled: obj.enabled,
  };
  if (deadlineIso !== undefined) out.deadlineIso = deadlineIso;
  if (bonusValueDollars !== undefined) out.bonusValueDollars = bonusValueDollars;
  if (obj.updatedAt !== undefined && obj.updatedAt !== '') {
    if (obj.updatedAt === null) out.updatedAt = null;
    else if (parseUpdatedAtEpochMs(obj.updatedAt as string) === null) return null;
    else out.updatedAt = (obj.updatedAt as string).trim();
  }
  if (obj.deletedAt !== undefined && obj.deletedAt !== null && obj.deletedAt !== '') {
    if (parseUpdatedAtEpochMs(obj.deletedAt as string) === null) return null;
    out.deletedAt = (obj.deletedAt as string).trim();
  }
  return out;
}

const effMs = (t: SubTracker): number =>
  Math.max(parseUpdatedAtEpochMs(t.updatedAt) ?? -1, parseUpdatedAtEpochMs(t.deletedAt) ?? -1);

/**
 * Deterministic total precedence between two `SubTracker` entries for the same `cardId`.
 * Returns `> 0` if `a` wins, `< 0` if `b` wins, `0` if identical.
 * Order: newer effective mutation timestamp (`max(updatedAt, deletedAt)`) -> tombstone wins on tie ->
 * larger `spentDollars` -> `enabled: true` -> larger `targetSpendDollars` -> lexicographic canonical fields.
 */
export function compareSubTrackerPrecedence(a: SubTracker, b: SubTracker): number {
  const aMs = effMs(a);
  const bMs = effMs(b);
  if (aMs !== bMs) return aMs > bMs ? 1 : -1;
  const aDel = isSubTrackerDeleted(a);
  if (aDel !== isSubTrackerDeleted(b)) return aDel ? 1 : -1;
  if (a.spentDollars !== b.spentDollars) return a.spentDollars > b.spentDollars ? 1 : -1;
  if (a.enabled !== b.enabled) return a.enabled ? 1 : -1;
  if (a.targetSpendDollars !== b.targetSpendDollars) return a.targetSpendDollars > b.targetSpendDollars ? 1 : -1;
  return compareSubUtf8(a.deadlineIso ?? '', b.deadlineIso ?? '')
    || ((a.bonusValueDollars ?? -1) - (b.bonusValueDollars ?? -1))
    || compareSubUtf8(a.updatedAt ?? '', b.updatedAt ?? '')
    || compareSubUtf8(a.deletedAt ?? '', b.deletedAt ?? '');
}

/**
 * Sanitizes, deduplicates (keeping deterministic winner per `cardId`), sorts by UTF-8 `cardId`,
 * and caps to `MAX_SUB_TRACKERS` (30). Non-array inputs return `[]`.
 */
export function normalizeSubTrackers(raw: unknown): SubTracker[] {
  if (!Array.isArray(raw)) return [];
  const byCardId = new Map<string, SubTracker>();
  for (const item of raw) {
    const clean = sanitizeSubTracker(item);
    if (!clean) continue;
    const prev = byCardId.get(clean.cardId);
    if (!prev || compareSubTrackerPrecedence(clean, prev) > 0) {
      byCardId.set(clean.cardId, clean);
    }
  }
  return Array.from(byCardId.values())
    .sort((a, b) => compareSubUtf8(a.cardId, b.cardId))
    .slice(0, MAX_SUB_TRACKERS);
}

/**
 * Commutative, associative, idempotent merge of two `SubTracker` lists by `cardId`.
 * Keeps newer `updatedAt`, falling back to larger `spentDollars` on tie, capped at 30 entries.
 */
export function mergeSubTrackers(
  local: readonly SubTracker[] | null | undefined,
  remote: readonly SubTracker[] | null | undefined,
): SubTracker[] {
  const combined: unknown[] = [];
  if (Array.isArray(local)) combined.push(...local);
  if (Array.isArray(remote)) combined.push(...remote);
  return normalizeSubTrackers(combined);
}

/**
 * Evaluates a `SubTracker` against `todayIso`.
 * Active rule: `enabled && spentDollars < targetSpendDollars && (!deadlineIso || todayIso <= deadlineIso)`.
 */
export function evaluateSubTracker(
  tracker: SubTracker,
  todayIso: string,
  priorityApplied?: boolean,
): SubTrackerStatus {
  const validToday = isCalendarDate(todayIso);
  const validDeadline = typeof tracker.deadlineIso === 'string' && isCalendarDate(tracker.deadlineIso)
    ? tracker.deadlineIso
    : null;
  const isDeleted = isSubTrackerDeleted(tracker);
  const isCompleted = tracker.spentDollars >= tracker.targetSpendDollars;
  const isExpired = validDeadline !== null && validToday && todayIso > validDeadline;
  const isActive = !isDeleted && tracker.enabled && !isCompleted && !isExpired;
  const remainingDollars = Math.max(0, round2(tracker.targetSpendDollars - tracker.spentDollars));
  const progressRatio = tracker.targetSpendDollars > 0
    ? Math.min(1, Math.max(0, tracker.spentDollars / tracker.targetSpendDollars))
    : 0;
  const daysLeft = validDeadline !== null && validToday
    ? (todayIso <= validDeadline ? Math.max(0, daysBetween(todayIso, validDeadline)) : 0)
    : null;
  const effectiveSubBoostPercent =
    typeof tracker.bonusValueDollars === 'number'
    && Number.isFinite(tracker.bonusValueDollars)
    && tracker.bonusValueDollars > 0
    && tracker.targetSpendDollars > 0
      ? round2((tracker.bonusValueDollars / tracker.targetSpendDollars) * 100)
      : null;

  return {
    cardId: tracker.cardId,
    isActive,
    isCompleted,
    isExpired,
    remainingDollars,
    progressRatio,
    daysLeft,
    effectiveSubBoostPercent,
    isPriorityApplied: isDeleted ? false : (priorityApplied ?? isActive),
  };
}
