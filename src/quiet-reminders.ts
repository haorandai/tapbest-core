import { parseCategoryOverrides, resolveSiteCategory } from './category-overrides';
import { toRateBps } from './decision-primitives';
import { normalizedMerchantHost } from './merchant-host';
import { CATEGORIES, earnRateFor, type Card, type Category } from './reward-calculations';
import { hasExactKeys, localTodayIso } from './shared-helpers';
import { parseWalletStore } from './wallet';

export const reminderSites = ['nike.com', 'wayfair.com', 'chewy.com'] as const;
export type ReminderSite = string;
export type ReminderPreferences = { version: 1; sites: ReminderSite[] };
export type ReminderSnapshot = { preferences: unknown; wallet: unknown; overrides: unknown };
const MAX_REMINDER_SITES = 100;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function reminderOrigins(site: ReminderSite): string[] {
  return [`https://${site}/*`, `https://www.${site}/*`];
}
export function reminderSite(value: unknown): ReminderSite | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hostname.endsWith('.')) return null;
    return normalizedMerchantHost(url.hostname);
  } catch { return null; }
}
export function parseReminderPreferences(value: unknown): ReminderPreferences {
  if (value === undefined) return { version: 1, sites: [] };
  if (!hasExactKeys(value, ['version', 'sites'])
    || value.version !== 1 || !Array.isArray(value.sites) || value.sites.length > MAX_REMINDER_SITES
    || value.sites.some((site) => typeof site !== 'string' || normalizedMerchantHost(site) !== site)
    || new Set(value.sites).size !== value.sites.length) {
    throw new Error('Quiet reminder settings could not be read.');
  }
  return { version: 1, sites: [...value.sites] };
}

/** Only the presence of a known rate leaves this calculation, never a card name or amount. */
export function deriveQuietReminder(url: unknown, snapshot: ReminderSnapshot, asOf = new Date()): boolean {
  try {
    const site = reminderSite(url);
    if (!site || !parseReminderPreferences(snapshot.preferences).sites.includes(site)) return false;
    // The wallet is read by the same parser as the popup; a wallet it refuses throws and the reminder stays off.
    const wallet = parseWalletStore(snapshot.wallet);
    // The worker's own, stricter limits (they do not apply to the popup): at most 100 cards, and every rate a valid percentage of a known category.
    if (wallet.cards.length > 100) return false;
    const ratesAreValid = (card: Card) => Object.entries(card.rates).every(([category, rate]) => CATEGORIES.includes(category as Category) && toRateBps(rate) !== null);
    if (!wallet.cards.every(ratesAreValid)) return false;
    const overrides = snapshot.overrides === undefined ? {} : snapshot.overrides;
    if (!record(overrides)) return false;
    const parsed = parseCategoryOverrides(overrides);
    if (Object.keys(parsed).length !== Object.keys(overrides).length) return false;
    const { category } = resolveSiteCategory(site, parsed);
    const todayIso = localTodayIso(asOf);
    return !!category && wallet.cards.some((card) => card.comparisonEnabled === true && card.demo !== true
      && !card.caveat && toRateBps(earnRateFor(card, category, todayIso)) !== null);
  } catch { return false; }
}

export type ReminderPorts = {
  tab: (id: number) => Promise<{ url?: string }>;
  tabs: () => Promise<number[]>;
  access: (site: ReminderSite) => Promise<boolean>;
  snapshot: () => Promise<ReminderSnapshot>;
  paint: (id: number, visible: boolean) => Promise<void>;
};
export function createQuietReminderController(ports: ReminderPorts) {
  const pending = new Map<number, object>(); let revision = 0;
  const outputs = new Map<number, Promise<void>>();
  const paint = (id: number, visible: boolean, current: () => boolean = () => true) => {
    const result = (outputs.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (current()) await ports.paint(id, visible);
    });
    outputs.set(id, result);
    void result.finally(() => { if (outputs.get(id) === result) outputs.delete(id); }).catch(() => {});
    return result;
  };
  const refresh = async (id: number): Promise<void> => {
    const token = {}; pending.set(id, token); const version = revision;
    const current = () => pending.get(id) === token && revision === version;
    let visible = false;
    try {
      const tab = await ports.tab(id);
      const site = reminderSite(tab.url);
      if (current() && site && await ports.access(site) && current()) {
        const local = await ports.snapshot();
        if (current() && deriveQuietReminder(tab.url, local)) {
          const latest = await ports.tab(id);
          visible = current() && reminderSite(latest.url) === site;
        }
      }
    } catch { /* A closed tab or a failed local read must not expose an upstream error. */ }
    if (current()) await paint(id, visible, current).catch(() => {});
  };
  const invalidate = async (): Promise<void> => {
    ++revision;
    await Promise.all([...pending.keys()].map((id) => paint(id, false).catch(() => {})));
    try { await Promise.all((await ports.tabs()).map(refresh)); } catch { /* Keep the badges cleared. */ }
  };
  return { refresh, invalidate, remove: (id: number) => { pending.delete(id); } };
}
