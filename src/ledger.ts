import { MAX_MONEY_MINOR, toMoneyMinor } from './decision-primitives';
import { normalizedMerchantHost } from './merchant-host';
import { CATEGORIES, type Category } from './reward-calculations';
import { allPathCandidates, selectCashCards, type CashSelectionInput } from './cash-card-selection';
import type { PaymentPath } from './payment-paths';
import { hasExactKeys } from './shared-helpers';

/**
 * Local purchase ledger. Platform-free: no storage, clock or randomness of its own, so the extension and the iPhone app
 * can share it. Amounts are integer cents. Nothing here is ever sent anywhere.
 *
 * States, in the order a purchase normally moves through them:
 *   draft           recorded on this device, not yet linked to any statement line
 *   matched         linked to a statement line (possibly still pending)
 *   posted          the statement line has posted
 *   reward-credited RESERVED. No code assigns it to a record: a credit is compared with expected rewards only in total, per card and
 *                   statement period (see `summarizeRewards`), never attributed to one purchase, so no single record can honestly be
 *                   called credited. The state stays in the table and the validators so a future per-purchase credit can use it.
 * Side states: `refunded` (a refund was linked), `needs-review` (a match is ambiguous and nothing was guessed) and
 * `mismatch` (the card or path that paid differs from the recommendation).
 */
export const LEDGER_STATES = ['draft', 'matched', 'posted', 'reward-credited', 'refunded', 'needs-review', 'mismatch'] as const;
export type LedgerState = typeof LEDGER_STATES[number];

/** Every allowed move. A state not listed here may not be reached from that state; `refunded` is final. */
export const LEDGER_TRANSITIONS: Readonly<Record<LedgerState, readonly LedgerState[]>> = {
  'draft': ['matched', 'needs-review', 'mismatch'],
  'matched': ['posted', 'needs-review', 'mismatch'],
  'posted': ['reward-credited', 'refunded', 'needs-review', 'mismatch'],
  'reward-credited': ['refunded', 'needs-review'],
  // A rejected candidate sends the record back to draft; an accepted one matches it.
  'needs-review': ['draft', 'matched', 'mismatch'],
  // A mismatch is a finding about the paying card or path; the purchase itself keeps moving.
  'mismatch': ['posted', 'reward-credited', 'refunded', 'needs-review'],
  'refunded': [],
};
export const canTransition = (from: LedgerState, to: LedgerState): boolean => LEDGER_TRANSITIONS[from]?.includes(to) === true;
export function transitionLedgerRecord(record: LedgerRecord, to: LedgerState): LedgerRecord {
  if (!canTransition(record.state, to)) throw new Error(`A ledger record cannot move from ${record.state} to ${to}.`);
  return { ...record, state: to };
}

/** How the category was obtained: the reviewed local list, a choice saved for the store, picked by hand, or an AI suggestion. */
export const CATEGORY_SOURCES = ['local-list', 'saved', 'manual', 'ai', 'unknown'] as const;
export type CategorySource = typeof CATEGORY_SOURCES[number];
/** Reward bounds in cents after fees. Null means unknown, never zero. */
export type LedgerExpectedReward = { lowerMinor: number | null; upperMinor: number | null };
/**
 * The only fields a record holds. `card` and `path` are the card and way of paying chosen for the purchase;
 * `selection` says whether that was the comparison's recommendation or another candidate the shopper picked.
 * `recommended` is stored only when the shopper picked another candidate and the comparison named one single recommendation: it
 * keeps what was recommended beside what was chosen. Records saved before the field existed simply lack it.
 */
export type LedgerRecord = {
  id: string; state: LedgerState; recordedAt: string;
  merchantHost: string; amountMinor: number;
  category: { name: Category | null; source: CategorySource; confirmed: boolean };
  card: { id: string; nickname: string }; path: PaymentPath; selection: 'recommended' | 'chosen-other';
  recommended?: { card: { id: string; nickname: string }; path: PaymentPath };
  expectedReward: LedgerExpectedReward;
};

export type RecordFailure = 'invalid-purchase' | 'confirmation-not-current' | 'no-candidate' | 'candidate-not-found' | 'candidate-not-accepted';
export type RecordOutcome = { ok: true; record: LedgerRecord } | { ok: false; reason: RecordFailure };
export type RecordOptions = {
  now: Date; id: string; categorySource: CategorySource;
  /** A candidate id from the comparison (`candidateId`). Required unless exactly one candidate is recommended. */
  candidateId?: string;
};

/**
 * Builds a draft record from the current comparison, or says why it cannot. The comparison is recomputed from `input`,
 * so a stale on-screen result cannot be recorded: the purchase must have a current confirmation for exactly these facts.
 */
export function recordFromSelection(input: CashSelectionInput, options: RecordOptions): RecordOutcome {
  const p = input.purchase;
  const amountMinor = p.amount.trim() === '' ? null : toMoneyMinor(p.amount);
  const merchantHost = normalizedMerchantHost(p.merchantHost);
  if (amountMinor === null || amountMinor <= 0 || !merchantHost || p.paymentChannel !== 'direct-online-card') return { ok: false, reason: 'invalid-purchase' };
  const selection = selectCashCards(input, options.now);
  if (!selection.confirmationCurrent) return { ok: false, reason: 'confirmation-not-current' };
  const id = options.candidateId ?? (selection.selectedIds.length === 1 ? selection.selectedIds[0] : undefined);
  if (id === undefined) return { ok: false, reason: 'no-candidate' };
  const candidate = allPathCandidates(selection).find((c) => c.id === id);
  if (!candidate) return { ok: false, reason: 'candidate-not-found' };
  if (candidate.accepted === 'no') return { ok: false, reason: 'candidate-not-accepted' };
  const name = p.category === '' ? null : p.category;
  const followed = selection.selectedIds.includes(candidate.id);
  // With a tie there is no single recommendation to keep, so none is stored.
  const recommendation = followed || selection.selectedIds.length !== 1 ? undefined : allPathCandidates(selection).find((c) => c.id === selection.selectedIds[0]);
  return { ok: true, record: {
    id: options.id, state: 'draft', recordedAt: options.now.toISOString(), merchantHost, amountMinor,
    category: { name, source: name === null ? 'unknown' : options.categorySource, confirmed: name !== null && p.categoryConfirmed },
    card: { id: candidate.card.id, nickname: candidate.card.nickname }, path: candidate.path,
    selection: followed ? 'recommended' : 'chosen-other',
    ...(recommendation ? { recommended: { card: { id: recommendation.card.id, nickname: recommendation.card.nickname }, path: recommendation.path } } : {}),
    expectedReward: { lowerMinor: candidate.lowerMinor, upperMinor: candidate.upperMinor },
  } };
}

// --- Validation and serialization ------------------------------------------------------------------------------------------
const bound = (value: unknown) => value === null || (Number.isSafeInteger(value) && Math.abs(value as number) <= MAX_MONEY_MINOR);

/** True only for a record holding exactly the documented fields with valid values. Stored data is never trusted. */
export function isLedgerRecord(value: unknown): value is LedgerRecord {
  const keys = ['id', 'state', 'recordedAt', 'merchantHost', 'amountMinor', 'category', 'card', 'path', 'selection', 'expectedReward'];
  if (!hasExactKeys(value, keys) && !hasExactKeys(value, [...keys, 'recommended'])) return false;
  const { id, state, recordedAt, merchantHost, amountMinor, category, card, path, selection, expectedReward } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !id || id.length > 100 || !LEDGER_STATES.includes(state as LedgerState)) return false;
  if (typeof recordedAt !== 'string' || !Number.isFinite(Date.parse(recordedAt)) || new Date(recordedAt).toISOString() !== recordedAt) return false;
  if (typeof merchantHost !== 'string' || normalizedMerchantHost(merchantHost) !== merchantHost) return false;
  if (!Number.isSafeInteger(amountMinor) || (amountMinor as number) < 1 || (amountMinor as number) > MAX_MONEY_MINOR) return false;
  if (!hasExactKeys(category, ['name', 'source', 'confirmed']) || typeof category.confirmed !== 'boolean'
    || !(category.name === null || CATEGORIES.includes(category.name as Category)) || !CATEGORY_SOURCES.includes(category.source as CategorySource)) return false;
  if (!hasExactKeys(card, ['id', 'nickname']) || typeof card.id !== 'string' || !card.id || card.id.length > 200
    || typeof card.nickname !== 'string' || card.nickname.length > 200) return false;
  if (path !== 'direct' && path !== 'paypal') return false;
  if (selection !== 'recommended' && selection !== 'chosen-other') return false;
  if (Object.hasOwn(value, 'recommended')) {
    const recommended = (value as Record<string, unknown>).recommended;
    if (selection !== 'chosen-other' || !hasExactKeys(recommended, ['card', 'path']) || (recommended.path !== 'direct' && recommended.path !== 'paypal')) return false;
    const rc = recommended.card;
    if (!hasExactKeys(rc, ['id', 'nickname']) || typeof rc.id !== 'string' || !rc.id || rc.id.length > 200 || typeof rc.nickname !== 'string' || rc.nickname.length > 200) return false;
  }
  if (!hasExactKeys(expectedReward, ['lowerMinor', 'upperMinor']) || !bound(expectedReward.lowerMinor) || !bound(expectedReward.upperMinor)) return false;
  const { lowerMinor: low, upperMinor: high } = expectedReward as LedgerExpectedReward;
  return low === null || high === null || low <= high;
}

export const LEDGER_STORAGE_VERSION = 1;
/** Reads a stored ledger. Missing data is an empty ledger; damaged data throws rather than silently losing records. */
export function parseLedger(value: unknown): LedgerRecord[] {
  if (value === undefined || value === null) return [];
  const damaged = () => new Error('Saved ledger could not be read.');
  if (!hasExactKeys(value, ['version', 'records']) || value.version !== LEDGER_STORAGE_VERSION || !Array.isArray(value.records)) throw damaged();
  const ids = new Set<string>();
  for (const record of value.records) {
    if (!isLedgerRecord(record) || ids.has(record.id)) throw damaged();
    ids.add(record.id);
  }
  return value.records as LedgerRecord[];
}
export const ledgerDocument = (records: LedgerRecord[]) => ({ version: LEDGER_STORAGE_VERSION, records });

export function exportLedgerJson(records: readonly LedgerRecord[], exportedAt: Date): string {
  return JSON.stringify({ format: 'cardwise-ledger', version: LEDGER_STORAGE_VERSION, exportedAt: exportedAt.toISOString(), records }, null, 2);
}
/** Removes only the records whose ids are listed. */
export const removeLedgerRecords = (records: readonly LedgerRecord[], ids: readonly string[]): LedgerRecord[] => {
  const doomed = new Set(ids);
  return records.filter((record) => !doomed.has(record.id));
};
