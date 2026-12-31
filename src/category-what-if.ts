import { purchaseConfirmationIsCurrent } from './bank-offer-review';
import { cashPurchaseBinding, selectCashCards, type CashSelection, type CashSelectionInput } from './cash-card-selection';
import type { PaymentPath } from './payment-paths';
import { CATEGORIES, categoryLabel, type Category } from './reward-calculations';
import { compareText, formatUsd } from './shared-helpers';

export type WhatIfWinner = { candidateId: string; cardId: string; nickname: string; path: PaymentPath; lowerMinor: number | null; upperMinor: number | null };
/** The comparison outcome if the purchase were in `category`. Hypothetical: never a confirmed category. */
export type CategoryWhatIf = { category: Category; status: CashSelection['status']; winners: WhatIfWinner[] };

/**
 * Re-runs the normal comparison once per hypothetical category. Every other fact, including the
 * shopper's current-use confirmation, is carried over unchanged; only the category differs, so the
 * confirmation is re-bound to each hypothetical purchase only while it is still current for the real
 * one. Without a current confirmation the normal rules apply and no category gets a winner.
 */
export function categoryWhatIf(input: CashSelectionInput, categories: readonly Category[], asOf = new Date()): CategoryWhatIf[] {
  const carried = purchaseConfirmationIsCurrent(cashPurchaseBinding(input), input.confirmation, asOf) ? input.confirmation : undefined;
  return categories.map((category) => {
    const hypothetical: CashSelectionInput = { ...input, confirmation: undefined,
      purchase: { ...input.purchase, category, categoryConfirmed: true } };
    if (carried) hypothetical.confirmation = { binding: cashPurchaseBinding(hypothetical), confirmedAt: carried.confirmedAt };
    const result = selectCashCards(hypothetical, asOf);
    const winners = result.status === 'recommend' || result.status === 'tie'
      ? result.candidates.filter((c) => result.selectedIds.includes(c.id)).map((c): WhatIfWinner => ({
        candidateId: c.id, cardId: c.card.id, nickname: c.card.nickname, path: c.path, lowerMinor: c.lowerMinor, upperMinor: c.upperMinor }))
      : [];
    return { category, status: result.status, winners };
  });
}

const action = (w: WhatIfWinner) => w.path === 'paypal' ? `PayPal with ${w.nickname}` : `pay ${w.nickname} directly`;
const range = (lower: number | null, upper: number | null) => lower === null ? ''
  : upper === null || upper === lower ? ` ${formatUsd(lower)}` : ` ${formatUsd(lower)} to ${formatUsd(upper)}`;

/** Categories that share one recommendation: the same status and the same winning candidates. */
export type WhatIfGroup = { categories: Category[]; status: CashSelection['status']; winners: WhatIfWinner[]; lowerMinor: number | null; upperMinor: number | null };

const groupKey = (e: CategoryWhatIf) => e.winners.length ? e.winners.map((w) => w.candidateId).sort(compareText).join('|') : 'none';

/**
 * Groups the hypothetical categories by recommendation, keeping the order of `entries`. The amount of a
 * group spans the lowest lower and the highest upper estimate of its first winner across its categories.
 */
export function groupWhatIf(entries: readonly CategoryWhatIf[]): WhatIfGroup[] {
  const groups = new Map<string, WhatIfGroup>();
  for (const entry of entries) {
    const first = entry.winners[0];
    const key = groupKey(entry);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { categories: [entry.category], status: entry.status, winners: entry.winners, lowerMinor: first?.lowerMinor ?? null, upperMinor: first?.upperMinor ?? null });
    } else {
      group.categories.push(entry.category);
      group.lowerMinor = group.lowerMinor === null || first?.lowerMinor == null ? null : Math.min(group.lowerMinor, first.lowerMinor);
      group.upperMinor = group.upperMinor === null || first?.upperMinor == null ? null : Math.max(group.upperMinor, first.upperMinor);
    }
  }
  return [...groups.values()];
}

const list = (categories: readonly Category[]) => categories.length === 1 ? categoryLabel(categories[0]!)
  : `${categories.slice(0, -1).map(categoryLabel).join(', ')} or ${categoryLabel(categories.at(-1)!)}`;

/**
 * One English line built only from the numbers above. Empty when every category gets the same
 * recommendation, since then the category cannot change the choice. When `entries` cover every category,
 * the largest group is called "Any other category" and the smaller groups are named explicitly.
 */
export function describeWhatIf(entries: readonly CategoryWhatIf[]): string {
  const groups = groupWhatIf(entries);
  if (groups.length < 2) return '';
  const coversAll = CATEGORIES.every((c) => entries.some((e) => e.category === c));
  // Largest group last; on a tie the one holding "Other", else the later one.
  const largest = coversAll ? groups.reduce((best, g) => g.categories.length > best.categories.length
    || (g.categories.length === best.categories.length && g.categories.includes('Other')) ? g : best) : undefined;
  const ordered = largest ? [...groups.filter((g) => g !== largest), largest] : groups;
  return ordered.map((g) => {
    const who = g === largest ? 'Any other category' : `If ${list(g.categories)}`;
    if (!g.winners.length) return `${who}: no clear winner from the facts confirmed so far.`;
    if (g.winners.length === 1) return `${who}: ${action(g.winners[0]!)}${range(g.lowerMinor, g.upperMinor)}.`;
    return `${who}: tie between ${g.winners.map(action).join(' and ')}${range(g.lowerMinor, g.upperMinor)}.`;
  }).join(' ');
}
