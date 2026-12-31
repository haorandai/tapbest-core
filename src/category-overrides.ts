import { CATEGORIES, type Category } from './reward-calculations';
import { normalizeSiteInput, suggestCategoryFromHost } from './site-detection';

export type CategoryOverrides = Partial<Record<string, Category>>;
const categories = new Set<Category>(CATEGORIES);

// Only hostnames and categories belong here, never URLs or purchase details.
export function parseCategoryOverrides(value: unknown): CategoryOverrides {
  const result: CategoryOverrides = Object.create(null);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [hostname, category] of Object.entries(value)) {
    if (hostname.includes('.') && normalizeSiteInput(hostname) === hostname && categories.has(category as Category)) {
      result[hostname] = category as Category;
    }
  }
  return result;
}

export function resolveSiteCategory(hostname: string, overrides: CategoryOverrides) {
  const host = normalizeSiteInput(hostname);
  const saved = Object.hasOwn(overrides, host) ? overrides[host] : undefined;
  const category = saved ?? suggestCategoryFromHost(host);
  return { hostname: host || undefined, category, status: saved ? 'saved' as const : category ? 'matched' as const : 'unknown' as const };
}
