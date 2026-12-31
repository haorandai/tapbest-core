/**
 * Small helpers the ledger files share, so each has one definition. Pure and platform-free.
 */

/** True for a plain object holding exactly these keys and no others; the first check of every stored-data validator. */
export const hasExactKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

/** Integer cents as dollars: `$1,234.50`, `-$3.60`. No Intl, so the extension, the page and the phone app print the same text. */
export function formatUsd(minor: number): string {
  const cents = Math.abs(Math.trunc(minor));
  const dollars = String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${minor < 0 ? '-' : ''}$${dollars}.${String(cents % 100).padStart(2, '0')}`;
}

const dayNumber = (iso: string): number => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86_400_000; };
/** Whole days from one `YYYY-MM-DD` to another; negative when `to` is earlier. */
export const daysBetween = (from: string, to: string): number => dayNumber(to) - dayNumber(from);
/** True when `to` is on `from` or up to `max` days after it. Every date-window rule of the matcher goes through here. */
export const withinDays = (from: string, to: string, max: number): boolean => { const days = daysBetween(from, to); return days >= 0 && days <= max; };

/** Lower case letters and digits only. */
export const compactText = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');
/** The part of a descriptor before any store number, as letters only: "DEMO MARKET #12" becomes "demomarket". */
export const descriptorHead = (text: string): string => text.toLowerCase().replace(/[\d#].*$/s, '').replace(/[^a-z]/g, '');

/** Statement text that PayPal prints for a payment made through it: `PAYPAL *DMHRDWRE 4029357733`. */
const PAYPAL_PREFIX = /^\s*paypal\s*\*\s*/i;
export const isPayPalDescriptor = (descriptor: string): boolean => PAYPAL_PREFIX.test(descriptor);
/** The descriptor without its `PAYPAL *` prefix, trimmed; unchanged text otherwise. */
export const stripPayPalPrefix = (descriptor: string): string => descriptor.replace(PAYPAL_PREFIX, '').trim();

/**
 * What two exports of one statement have in common for a line: its posted date, amount and descriptor head. The CSV and the OFX of one
 * statement give the same lines different ids, so this is how they are recognised as the same lines. Callers keep lines of different cards apart.
 */
export function lineDuplicateKey(line: { postedDate: string; amountMinor: number; descriptor: string }): string {
  return `${line.postedDate}|${line.amountMinor}|${descriptorHead(line.descriptor) || compactText(line.descriptor)}`;
}

/** Orders text by UTF-16 code unit, the order `sort()` with no comparator gives. */
export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Returns the local calendar date (`YYYY-MM-DD`) so year/quarter rollovers follow the user's wall clock. */
export function localTodayIso(now: Date = new Date()): string {
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
