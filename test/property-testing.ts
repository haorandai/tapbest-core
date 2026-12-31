/**
 * A small seeded property-test runner for the ledger matcher and the statement parsers. Node built-ins only, no dependency.
 *
 * Every property runs a fixed number of generated cases. Each case gets its own seed, so a failure prints one number that
 * rebuilds exactly that case:
 *
 *     PROPERTY_SEED=<seed> PROPERTY_RUNS=1 tsx --test src/lib/<file>.test.ts
 *
 * Defaults are pinned (a seed derived from the property's name), so the suite is deterministic. To explore more:
 * `PROPERTY_SEED=<n>` moves every property to another start seed and `PROPERTY_RUNS=<n>` sets the number of cases. A failure shows the first
 * 1200 characters of the generated input; `PROPERTY_INPUT_CHARS=<n>` shows more.
 */

export type Rng = {
  /** The seed this generator started from. */
  readonly seed: number;
  /** A float in [0, 1). */
  next(): number;
  /** An integer in [min, max], both ends included. */
  int(min: number, max: number): number;
  chance(probability: number): boolean;
  pick<T>(items: readonly T[]): T;
  /** A new array with the same items in a random order. */
  shuffle<T>(items: readonly T[]): T[];
  /** A random subset of the items, in their original order. */
  subset<T>(items: readonly T[], probability: number): T[];
};

/** mulberry32: 32 bits of state, passes the usual small-scale statistical tests, and is fully determined by its seed. */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    seed: seed >>> 0, next, int,
    chance: (probability) => next() < probability,
    pick: (items) => items[int(0, items.length - 1)],
    shuffle: (items) => {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) { const j = int(0, i); [out[i], out[j]] = [out[j], out[i]]; }
      return out;
    },
    subset: (items, probability) => items.filter(() => next() < probability),
  };
}

/** FNV-1a: turns a property's name into its default start seed, so different properties explore different inputs. */
const hashName = (name: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
};
const envNumber = (name: string): number | undefined => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer, got "${raw}".`);
  return value;
};
/** The number of cases to run: `PROPERTY_RUNS` when set, otherwise the default. */
export const runsFor = (defaultRuns: number): number => Math.max(1, envNumber('PROPERTY_RUNS') ?? defaultRuns);
/** For expensive properties: the default, never more, unless `PROPERTY_RUNS` asks for fewer. */
export const heavyRunsFor = (defaultRuns: number): number => Math.min(defaultRuns, runsFor(defaultRuns));

/** The seed of case `index`. Case 0 is the start seed itself, so a printed case seed replays as `PROPERTY_SEED=<it> PROPERTY_RUNS=1`. */
export const caseSeed = (start: number, index: number): number => index === 0 ? start >>> 0 : (Math.imul(start ^ index, 0x9e3779b1) + index * 0x85ebca6b) >>> 0;

export type PropertyOptions = {
  runs?: number;
  /** Cases the check may decline with `skip`; each declined case is replaced by a new one until `runs` have been checked. */
  maxSkipRatio?: number;
};
export type PropertyStats = { name: string; startSeed: number; checked: number; skipped: number };
/** Returned by a check to decline a generated case that falls in a documented, deliberately excluded corner. */
export const SKIP = Symbol('skip');

const describe = (value: unknown): string => {
  let text: string;
  try { text = JSON.stringify(value, (_k, v) => typeof v === 'bigint' ? String(v) : v) ?? String(value); } catch { text = String(value); }
  const limit = envNumber('PROPERTY_INPUT_CHARS') ?? 1200;
  return text.length > limit ? `${text.slice(0, limit)}... (${text.length} characters in all; PROPERTY_INPUT_CHARS=<n> shows more)` : text;
};

/**
 * Runs `check` on `runs` generated cases. A case that throws fails the property with the case seed, the replay command and the
 * generated input (cut to 3000 characters). A check may return `SKIP` for a case in an excluded corner; skips are counted and
 * must stay under `maxSkipRatio` of the attempts (default one half), so an exclusion cannot quietly swallow the property.
 */
export function forAll<T>(name: string, generate: (rng: Rng) => T, check: (value: T, rng: Rng) => void | typeof SKIP, options: PropertyOptions = {}): PropertyStats {
  const runs = options.runs ?? runsFor(300);
  const startSeed = envNumber('PROPERTY_SEED') ?? hashName(name);
  const maxSkips = Math.floor(runs * (options.maxSkipRatio ?? 1));
  let checked = 0; let skipped = 0; let attempt = 0;
  while (checked < runs) {
    const seed = caseSeed(startSeed, attempt++);
    const rng = createRng(seed);
    const value = generate(rng);
    try {
      if (check(value, rng) === SKIP) {
        skipped++;
        if (skipped > maxSkips) throw new Error(`${skipped} generated cases were declined for the documented exclusion while only ${checked} were checked; the generator no longer reaches the property.`);
        continue;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Property "${name}" failed on case ${attempt - 1} with seed ${seed}.\n  Replay: PROPERTY_SEED=${seed} PROPERTY_RUNS=1\n  Input: ${describe(value)}\n  ${message}`, { cause: error });
    }
    checked++;
  }
  return { name, startSeed, checked, skipped };
}

export const describeStats = (stats: PropertyStats): string =>
  `${stats.name}: ${stats.checked} cases checked${stats.skipped ? `, ${stats.skipped} declined for the documented exclusion` : ''}, start seed ${stats.startSeed}`;
