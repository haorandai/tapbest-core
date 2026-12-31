import { MAX_MONEY_MINOR } from './decision-primitives';
import { chooseRewardRange } from './reward-ranges';
import { compareText, formatUsd, hasExactKeys } from './shared-helpers';
/** Local acceptance of a Decisions proposal. No transport, key access or cloud serialization. */
export const CARD_CHOICES = ['A', 'B', 'C', 'TIE_AB', 'TIE_AC', 'TIE_BC', 'TIE_ABC', 'UNKNOWN'] as const;
export type CardChoice = typeof CARD_CHOICES[number];
export type DecisionCandidate = Readonly<{
  id: 'A' | 'B' | 'C'; accepted: boolean;
  baseMinor: number; offerMinMinor: number; offerMaxMinor: number; extraFeeMinor: number;
  sources: Readonly<{ base: string; offer: string; fee: string; acceptance: string }>;
}>;
export type DecisionSnapshot = Readonly<{
  contextRevision: string; orderTotalMinor: number;
  candidates: readonly DecisionCandidate[];
  /** Entirely local, includes private facts. Never include this binding in an API request. */
  binding: string;
}>;
export type DecisionProposal = Readonly<{
  binding: string; choice: CardChoice | null; confidence: number | null;
}>;
export type DecisionAdvice =
  | { status: 'verified'; choice: CardChoice; selectedCardIds: string[]; explanation: string; sourceRefs: string[] }
  | { status: 'unknown' | 'review' | 'stale'; code: string; explanation: string };

const minor = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_MONEY_MINOR;
const reference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9:_-]{1,120}$/.test(value);
const fail = (): never => { throw new Error('Invalid local decision facts'); };

/** Caller supplies locally confirmed amounts/ranges, with references to their evidence.
 * Unknown or unsupported terms must stay unresolved upstream; a model never confirms them.
 * contextRevision must change on navigation, tab/context changes, or any other relevant local input.
 */
export function createDecisionSnapshot(input: {
  contextRevision: string; orderTotalMinor: number; candidates: readonly DecisionCandidate[];
}): DecisionSnapshot {
  if (!hasExactKeys(input, ['contextRevision', 'orderTotalMinor', 'candidates'])
    || !reference(input.contextRevision) || !minor(input.orderTotalMinor)
    || input.orderTotalMinor === 0 || !Array.isArray(input.candidates)
    || input.candidates.length < 1 || input.candidates.length > 3) fail();
  const candidates: DecisionCandidate[] = input.candidates.map((c) => {
    if (!hasExactKeys(c, ['id', 'accepted', 'baseMinor', 'offerMinMinor', 'offerMaxMinor', 'extraFeeMinor', 'sources'])
      || !['A', 'B', 'C'].includes(c.id) || typeof c.accepted !== 'boolean'
      || ![c.baseMinor, c.offerMinMinor, c.offerMaxMinor, c.extraFeeMinor].every(minor)
      || c.offerMinMinor > c.offerMaxMinor
      || !hasExactKeys(c.sources, ['base', 'offer', 'fee', 'acceptance'])
      || !Object.values(c.sources).every(reference)) fail();
    return Object.freeze({ id: c.id, accepted: c.accepted, baseMinor: c.baseMinor,
      offerMinMinor: c.offerMinMinor, offerMaxMinor: c.offerMaxMinor, extraFeeMinor: c.extraFeeMinor,
      sources: Object.freeze({ base: c.sources.base, offer: c.sources.offer, fee: c.sources.fee, acceptance: c.sources.acceptance }) });
  }).sort((a, b) => a.id.localeCompare(b.id));
  if (new Set(candidates.map((c) => c.id)).size !== candidates.length) fail();
  const facts = { contextRevision: input.contextRevision, orderTotalMinor: input.orderTotalMinor, candidates: Object.freeze(candidates) };
  return Object.freeze({ ...facts, binding: JSON.stringify(facts) });
}

/** Strip provider output to the one named choice. Bind it using LOCAL dispatch context,
 * never a token supplied by the model. No model-written explanation is accepted.
 */
export function bindDecisionsAnswer(snapshot: DecisionSnapshot, body: unknown): DecisionProposal {
  const invalid = (): never => { throw new Error('Invalid Decisions answer'); };
  if (!body || typeof body !== 'object') return invalid();
  const data = body as Record<string, unknown>;
  if (typeof data.model !== 'string' || !/^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/.test(data.model)
    || !Array.isArray(data.answers) || data.answers.length !== 1) return invalid();
  const answer = data.answers[0] as Record<string, unknown> | null;
  if (!answer || typeof answer !== 'object' || answer.name !== 'best_card') return invalid();
  if (answer.type === 'refusal') return Object.freeze({ binding: snapshot.binding, choice: null, confidence: null });
  if (answer.type !== 'choice' || !CARD_CHOICES.includes(answer.choice as CardChoice)
    || typeof answer.confidence !== 'number' || !Number.isFinite(answer.confidence)
    || answer.confidence < 0 || answer.confidence > 1) return invalid();
  return Object.freeze({ binding: snapshot.binding, choice: answer.choice as CardChoice, confidence: answer.confidence });
}

const lower = (c: DecisionCandidate) => c.baseMinor + c.offerMinMinor - c.extraFeeMinor;
const upper = (c: DecisionCandidate) => c.baseMinor + c.offerMaxMinor - c.extraFeeMinor;

/** Do not silently replace a model's wrong answer with a locally selected card. */
export function verifyDecisionAdvice(current: DecisionSnapshot, proposal: DecisionProposal): DecisionAdvice {
  if (current.binding !== proposal.binding) return { status: 'stale', code: 'SNAPSHOT_CHANGED',
    explanation: 'The shopping details changed. Prepare a new recommendation.' };
  if (proposal.choice === null || proposal.choice === 'UNKNOWN') return { status: 'unknown', code: 'MODEL_UNCERTAIN',
    explanation: 'No card was selected. Confirm the missing terms before relying on a recommendation.' };
  const accepted = current.candidates.filter((c) => c.accepted);
  if (!accepted.length) return { status: 'unknown', code: 'NO_ACCEPTED_CARD', explanation: 'No accepted card is confirmed for this purchase.' };
  const selection = chooseRewardRange(current.candidates.map((c) => ({ id: c.id,
    accepted: c.accepted ? 'yes' : 'no', lowerMinor: lower(c), upperMinor: upper(c) })));
  if (selection.status === 'needs-confirmation') return { status: 'review', code: 'CONSEQUENTIAL_UNCERTAINTY',
    explanation: 'Unconfirmed terms could change the best card or create a tie. Confirm those terms first.' };
  const ids = selection.ids.sort(compareText);
  const possible = accepted.filter((c) => ids.includes(c.id));
  const expected = ids.length === 1 ? ids[0] : `TIE_${ids.join('')}`;
  if (proposal.choice !== expected) return { status: 'review', code: 'MODEL_DISAGREEMENT',
    explanation: 'The model choice does not match the local reward calculation. Review the facts before choosing a card.' };
  const lines = possible.map((c) => c.offerMinMinor === c.offerMaxMinor
    ? `${c.id}: ${formatUsd(c.baseMinor)} base rewards + ${formatUsd(c.offerMinMinor)} offers - ${formatUsd(c.extraFeeMinor)} extra fees = ${formatUsd(lower(c))} estimated net rewards.`
    : `${c.id}: ${formatUsd(lower(c))} to ${formatUsd(upper(c))} estimated net rewards; some offer terms remain unconfirmed.`);
  const uncertainOthers = accepted.some((c) => !ids.includes(c.id) && lower(c) !== upper(c));
  return { status: 'verified', choice: proposal.choice, selectedCardIds: ids,
    explanation: `${ids.length > 1 ? 'These cards tie. ' : ''}${lines.join(' ')}${uncertainOthers ? ' Unconfirmed offers on other cards cannot change this comparison.' : ''}`,
    sourceRefs: [...new Set(current.candidates.flatMap((c) => Object.values(c.sources)))] };
}
