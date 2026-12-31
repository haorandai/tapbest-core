import { compareText } from './shared-helpers';
/** A null endpoint means there is no evidence-backed bound, not zero. */
export type RewardRange = {
  id: string; accepted: 'yes' | 'no' | 'unknown';
  lowerMinor: number | null; upperMinor: number | null;
};
export type RangeChoice = { status: 'recommend' | 'tie' | 'needs-confirmation'; ids: string[] };

/** One ranking rule for private local purchases and synthetic model verification. */
export function chooseRewardRange(rows: readonly RewardRange[]): RangeChoice {
  const available = rows.filter((r) => r.accepted !== 'no');
  const guaranteed = available.filter((r) => r.accepted === 'yes' && r.lowerMinor !== null);
  if (!guaranteed.length) return { status: 'needs-confirmation', ids: [] };
  const bestLower = Math.max(...guaranteed.map((r) => r.lowerMinor!));
  const possible = available.filter((r) => r.upperMinor === null || r.upperMinor >= bestLower);
  if (possible.length === 1 && possible[0]!.accepted === 'yes') {
    return { status: 'recommend', ids: [possible[0]!.id] };
  }
  if (possible.length > 1 && possible.every((r) => r.accepted === 'yes'
    && r.lowerMinor === bestLower && r.upperMinor === bestLower)) {
    return { status: 'tie', ids: possible.map((r) => r.id).sort(compareText) };
  }
  return { status: 'needs-confirmation', ids: possible.map((r) => r.id) };
}
