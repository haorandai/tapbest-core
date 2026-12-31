import { allPathCandidates, type CashCandidate, type CashSelection } from './cash-card-selection';
import { pathLabel } from './payment-paths';
import { pointsValuationLabel } from './reward-calculations';
import { formatUsd } from './shared-helpers';

/** A reward range in words. Shared by the full comparison and the one-line summary so both always agree. */
export const rewardRange = (low: number | null, high: number | null) => low === high && low !== null ? formatUsd(low)
  : low === null && high === null ? 'Amount unknown'
  : low === null ? `At most ${formatUsd(high!)}` : high === null ? `At least ${formatUsd(low)}` : `${formatUsd(low)} to ${formatUsd(high)}`;

/** What to do with a winning candidate; only meaningful when the PayPal path is part of the comparison. */
export const paymentInstruction = (c: CashCandidate) => c.path === 'paypal'
  ? `Pay with PayPal and choose ${c.card.nickname} in PayPal.` : `Pay directly with ${c.card.nickname}, not through PayPal.`;

export type SelectionSummary = { tone: 'choice' | 'tie' | 'needs-confirmation' | 'idle'; text: string };

/** The one line shown above the purchase form. It restates the comparison below it and never adds a claim of its own. */
export function summarizeSelection(result: CashSelection): SelectionSummary {
  if (result.status === 'needs-confirmation') return { tone: 'needs-confirmation', text: 'Needs confirmation' };
  const winners = result.candidates.filter((c) => result.selectedIds.includes(c.id));
  if (winners.length === 0) return { tone: 'idle', text: result.status === 'rates-only' ? 'Enter the purchase amount and category to compare.' : 'Load the judge scenario or select cards to compare.' };
  const showPath = allPathCandidates(result).some((c) => c.path === 'paypal');
  const amount = rewardRange(winners[0]!.lowerMinor, winners[0]!.upperMinor);
  const what = showPath ? winners.map(paymentInstruction).join(' Or: ')
    : `${result.status === 'tie' ? 'Tie' : 'Best estimate'}: ${winners.map((c) => pathLabel(c.card.nickname, c.path, false)).join(' / ')}.`;
  const valuations = [...new Set(winners.map((c) => pointsValuationLabel(c.card)).filter((v): v is string => v !== null))];
  const disclosure = valuations.length ? ` (${valuations.join('; ')})` : '';
  return { tone: result.status === 'tie' ? 'tie' : 'choice', text: `${what} Estimated net rewards ${amount}${winners.length > 1 ? ' per card' : ''}.${disclosure}` };
}
