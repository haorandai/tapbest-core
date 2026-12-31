import { isMerchantHostName, withoutWww } from './merchant-host';
import { CATEGORIES, type Category } from './reward-calculations';
import { hasExactKeys } from './shared-helpers';

/**
 * Client for the public merchant classifier (classifier/README.md, "Frozen contract").
 *
 * The only thing that can leave the device is the bare host name of the store the shopper is looking
 * at, and only inside a call the shopper started. The answer is an inference from public information,
 * never an issuer merchant category code: it ranks below the shopper's own choice and below the
 * reviewed local merchant list, it is never confirmed on the shopper's behalf, and its `flags` are
 * checked for shape but not exposed, because the recorded run showed they depend on option order.
 */
export const AI_PROVENANCE_LABEL = 'AI-inferred, not issuer MCC';
export const CLASSIFIER_ROUTE = '/classify-merchant';
export const CLASSIFIER_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_CHARS = 2048;
const PURPOSE = 'public_merchant_category';

/**
 * The one place the outbound body is built: the fixed purpose, the bare host and the consent flag, in that key order.
 * Every caller (the popup, the ledger page, mobile) reaches the network through `classifyMerchant`, which sends exactly this.
 */
export function classifierRequestBody(host: string): string {
  return JSON.stringify({ purpose: PURPOSE, domain: host, merchantConsent: true });
}

/** The contract's categories except UNKNOWN (which carries no category). */
export type AiCategory = Exclude<Category, 'Chase Travel'>;
export const AI_CATEGORIES: readonly AiCategory[] = CATEGORIES.filter((c): c is AiCategory => c !== 'Chase Travel');
export const AI_FLAGS = ['multi-category-retailer', 'marketplace'];
export const AI_SOURCES = ['live', 'recorded', 'catalog'] as const;
export type AiSource = (typeof AI_SOURCES)[number];

/** What is kept and shown about an AI answer. Holds nothing about the shopper. */
export type AiAnswer = { host: string; category: AiCategory; provider: string; model: string; at: string; source: AiSource };

/**
 * Compact, auditable local denylist of high-privacy domains that must never leave the device
 * to any external merchant classifier API, even when remote origins are configured.
 */
const SENSITIVE_TLDS = new Set(['gov', 'mil']);
const SENSITIVE_APEX_DOMAINS = new Set([
  // Major banking, issuer, brokerage, and payment authentication domains
  'chase.com', 'americanexpress.com', 'bankofamerica.com', 'wellsfargo.com', 'citi.com',
  'capitalone.com', 'discover.com', 'usbank.com', 'pnc.com', 'td.com',
  'paypal.com', 'venmo.com', 'zellepay.com',
  'fidelity.com', 'schwab.com', 'vanguard.com', 'etrade.com', 'robinhood.com',
  // Healthcare and patient portals
  'kaiserpermanente.org', 'cvshealth.com', 'myuhc.com', 'questdiagnostics.com', 'labcorp.com',
  'mychart.com', 'mychart.org',
]);

/** True when a bare lowercase host belongs to a high-privacy government, financial, payment, or healthcare domain. */
export function isSensitiveHost(host: string): boolean {
  const bare = withoutWww(host);
  const labels = bare.split('.');
  const tld = labels[labels.length - 1] ?? '';
  if (SENSITIVE_TLDS.has(tld)) return true;
  if (labels.some((label) => label === 'mychart')) return true;
  for (let i = 0; i < labels.length - 1; i++) {
    if (SENSITIVE_APEX_DOMAINS.has(labels.slice(i).join('.'))) return true;
  }
  return false;
}

/**
 * Same rule as the classifier's `domain`: a bare host with at least two labels and a letters-only top level. It is core's merchant-host shape
 * (`isMerchantHostName`) applied to the text exactly as given: no trim, no case folding, `www.` kept, because the classifier receives this
 * text and must judge the same bytes. Capitals therefore fail here although the server would lower-case them (the contract's one deliberate asymmetry).
 * High-privacy / sensitive domains (government, banking, brokerage, payment, healthcare) are hard-blocked locally before any network call.
 */
export function isClassifiableHost(value: unknown): value is string {
  // `www.com` is a valid-looking host, but the merchant rule strips `www.` and is left with `com`: both rules must agree.
  return typeof value === 'string' && isMerchantHostName(value) && withoutWww(value).includes('.') && !isSensitiveHost(value);
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const isTime = (v: unknown): v is string => typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v));
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
/** Strict check of the frozen 200 response. Returns undefined on any deviation; `UNKNOWN` returns 'UNKNOWN'. */
export function parseClassifierResponse(value: unknown, host: string): AiAnswer | 'UNKNOWN' | undefined {
  if (!hasExactKeys(value, ['category', 'flags', 'provider', 'model', 'at', 'source'])) return undefined;
  const { category, flags, provider, model, at, source } = value;
  if (!Array.isArray(flags) || !flags.every((f) => AI_FLAGS.includes(f as string)) || new Set(flags).size !== flags.length) return undefined;
  if (!isText(provider) || !isText(model) || !isTime(at) || !AI_SOURCES.includes(source as AiSource)) return undefined;
  if (category === 'UNKNOWN') return 'UNKNOWN';
  if (!AI_CATEGORIES.includes(category as AiCategory)) return undefined;
  return { host, category: category as AiCategory, provider, model, at, source: source as AiSource };
}

export type FetchLike = (url: string, init: {
  method: 'POST'; headers: Record<string, string>; body: string; credentials: 'omit'; cache: 'no-store';
  referrerPolicy: 'no-referrer'; redirect: 'error'; signal: AbortSignal;
}) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export type ClassifyResult =
  | { kind: 'answer'; answer: AiAnswer }
  | { kind: 'unknown' }
  | { kind: 'discarded'; reason: 'stale' | 'late' }
  | { kind: 'error'; code: 'not-configured' | 'invalid-host' | 'unreachable' | 'rejected' | 'invalid-response' };

/**
 * One classification call for `host`. `isCurrent` reports whether the shopper is still on that host
 * (no navigation, tab switch or host edit since the click); an answer that arrives otherwise, or after
 * the deadline, is dropped without being parsed into state.
 */
export async function classifyMerchant({ host, origins, fetch, isCurrent, timeoutMs = CLASSIFIER_TIMEOUT_MS }: {
  host: string; origins: readonly string[]; fetch: FetchLike; isCurrent: () => boolean; timeoutMs?: number;
}): Promise<ClassifyResult> {
  const origin = origins[0];
  if (!origin) return { kind: 'error', code: 'not-configured' };
  if (!isClassifiableHost(host)) return { kind: 'error', code: 'invalid-host' };
  const controller = new AbortController();
  let timedOut = false, timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'late'>((resolve) => { timer = setTimeout(() => { timedOut = true; controller.abort(); resolve('late'); }, timeoutMs); });
  const work = (async () => {
    const response = await fetch(`${origin}${CLASSIFIER_ROUTE}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: classifierRequestBody(host),
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error', signal: controller.signal,
    });
    return { ok: response.ok, status: response.status, text: response.ok ? await response.text() : '' };
  })();
  work.catch(() => undefined);
  let outcome: Awaited<typeof work> | 'late' | 'unreachable';
  try { outcome = await Promise.race([work, deadline]); } catch { outcome = 'unreachable'; } finally { clearTimeout(timer); }
  if (timedOut || outcome === 'late') return { kind: 'discarded', reason: 'late' };
  if (!isCurrent()) return { kind: 'discarded', reason: 'stale' };
  if (outcome === 'unreachable') return { kind: 'error', code: 'unreachable' };
  if (!outcome.ok) return { kind: 'error', code: 'rejected' };
  let body: unknown;
  try { if (outcome.text.length > MAX_RESPONSE_CHARS) throw new Error('too long'); body = JSON.parse(outcome.text); } catch { return { kind: 'error', code: 'invalid-response' }; }
  const parsed = parseClassifierResponse(body, host);
  if (parsed === undefined) return { kind: 'error', code: 'invalid-response' };
  return parsed === 'UNKNOWN' ? { kind: 'unknown' } : { kind: 'answer', answer: parsed };
}

// ---- Local answer cache -----------------------------------------------------------------------------
// Public host -> public inference, plus the provenance needed to show it. Invalidated by nothing private;
// the shopper can clear an entry, and the oldest entries go first.
export const MAX_CACHED_ANSWERS = 200;
/** `exclusive`, when given, runs a read-modify-write with every other context's turn on the same storage held back. */
export type CacheStorage = { read(): Promise<unknown>; write(value: unknown): Promise<void>; exclusive?<T>(work: () => Promise<T>): Promise<T> };

const ANSWER_KEYS = ['host', 'category', 'provider', 'model', 'at', 'source'];
function parseCachedAnswer(key: string, value: unknown): AiAnswer | undefined {
  if (!hasExactKeys(value, ANSWER_KEYS) || value.host !== key || !isClassifiableHost(key)) return undefined;
  const { category, provider, model, at, source } = value;
  if (!AI_CATEGORIES.includes(category as AiCategory) || !isText(provider) || !isText(model) || !isTime(at) || !AI_SOURCES.includes(source as AiSource)) return undefined;
  return { host: key, category: category as AiCategory, provider, model, at, source: source as AiSource };
}
function readEntries(value: unknown): AiAnswer[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value).flatMap(([key, entry]) => { const parsed = parseCachedAnswer(key, entry); return parsed ? [parsed] : []; });
}

export function createAnswerCache(storage: CacheStorage, max = MAX_CACHED_ANSWERS) {
  const write = (entries: AiAnswer[]) => storage.write(Object.fromEntries(entries.slice(-max).map((a) => [a.host, a])));
  // Multiple surfaces can store answers: each change reads the latest cache under the lock instead of overwriting another context's answer.
  const exclusive = <T>(work: () => Promise<T>) => (storage.exclusive ? storage.exclusive(work) : work());
  return {
    async get(host: string): Promise<AiAnswer | undefined> { return readEntries(await storage.read()).find((a) => a.host === host); },
    /** Every valid cached answer, oldest first. Lets a page group by category without asking the classifier. */
    async all(): Promise<AiAnswer[]> { return readEntries(await storage.read()); },
    async put(answer: AiAnswer): Promise<void> {
      const parsed = parseCachedAnswer(answer.host, answer);
      if (!parsed) return;
      await exclusive(async () => write([...readEntries(await storage.read()).filter((a) => a.host !== answer.host), parsed]));
    },
    async remove(host: string): Promise<void> { await exclusive(async () => write(readEntries(await storage.read()).filter((a) => a.host !== host))); },
  };
}
