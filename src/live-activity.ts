import { isCalendarDate } from './decision-primitives';
import {
  formatEffectivePercent,
  formatRateNumber,
  rankInstantCards,
  type InstantCardEntry,
} from './instant-ranking';
import { CATEGORIES, categoryLabel, type Card, type Category } from './reward-calculations';
import { STARTER_CARD_TEMPLATES } from './starter-cards';

export const LIVE_ACTIVITY_SCHEMA_VERSION = 1 as const;

const KNOWN_CARD_SKIN_IDS: ReadonlySet<string> = new Set(STARTER_CARD_TEMPLATES.map((tpl) => tpl.id));
const LEGACY_TEMPLATE_ID_PATTERNS: readonly { id: string; pattern: RegExp }[] = STARTER_CARD_TEMPLATES.map((tpl) => ({
  id: tpl.id,
  // Matches exact template IDs or `createCardFromTemplate` IDs (`card-<slug>-<ts36>-<seq36>`), never arbitrary custom IDs.
  pattern: new RegExp(`^(?:card-)?${tpl.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:-[0-9a-z]+-[0-9a-z]+)?$`),
}));

/**
 * Resolves a controlled visual skin slug from an explicit `templateId` first, falling back only to
 * legacy starter-generated card IDs (never matching arbitrary nicknames or free-form custom IDs).
 * Always returns one of the 20 known starter slugs or 'default'.
 */
export function resolveCardSkin(card: Pick<Card, 'id' | 'nickname' | 'templateId'> | null | undefined): string {
  if (!card) return 'default';
  if (typeof card.templateId === 'string') {
    const slug = card.templateId.trim().toLowerCase();
    return KNOWN_CARD_SKIN_IDS.has(slug) ? slug : 'default';
  }
  const idLower = card.id.trim().toLowerCase();
  for (const entry of LEGACY_TEMPLATE_ID_PATTERNS) {
    if (entry.pattern.test(idLower)) return entry.id;
  }
  return 'default';
}

export const LIVE_ACTIVITY_BUNDLE_CATEGORIES = [
  'Groceries',
  'Dining',
  'Gas',
  'Travel',
  'Online shopping',
  'Drugstores',
  'Other',
] as const;

export type LiveActivityBundleCategory = (typeof LIVE_ACTIVITY_BUNDLE_CATEGORIES)[number];

export const LIVE_ACTIVITY_LIMITS = {
  compactLeadingMax: 14,
  compactTrailingMax: 10,
  minimalMax: 6,
  titleMax: 36,
  subtitleMax: 64,
  badgeMax: 24,
  alertMax: 72,
  runnerNameMax: 28,
  contextLabelMax: 24,
  maxRunnersUp: 2,
} as const;

export type LiveActivityStatus = 'ready' | 'tie' | 'empty-wallet' | 'no-rates';

export type LiveActivityRunnerUp = {
  shortName: string;
  rateLabel: string;
  effectiveLabel: string;
  effectiveTenThousandths: number;
  isPoints: boolean;
};

export type LiveActivityRotatingAlert = {
  kind: 'activate' | 'active-cap';
  cardShortName: string;
  quarter: string;
  ratePercent: number;
  capUsd?: number;
  message: string;
};

export type LiveActivityQuickCategory = {
  category: Category | '';
  label: string;
  topCardShortName: string;
  topRateBadge: string;
  effectiveTenThousandths: number;
  hasUnactivatedBonus: boolean;
  selected: boolean;
};

export type LiveActivityDynamicIsland = {
  compactLeading: string;
  compactTrailing: string;
  minimal: string;
  expanded: {
    eyebrow: string;
    title: string;
    rateBadge: string;
    effectiveLabel: string;
    reason: string;
    rotatingAlert: LiveActivityRotatingAlert | null;
    runnersUp: LiveActivityRunnerUp[];
  };
};

export type LiveActivityBestCard = {
  shortName: string;
  rateLabel: string;
  effectiveLabel: string;
  effectiveTenThousandths: number;
  isPoints: boolean;
  centsPerPoint?: number;
  isTie: boolean;
  tiedCount: number;
  rotatingApplied: boolean;
  rotatingQuarter?: string;
  rotatingCapUsd?: number;
};

export type LiveActivitySnapshot = {
  schemaVersion: typeof LIVE_ACTIVITY_SCHEMA_VERSION;
  asOfDate: string;
  /** UTC calendar date (YYYY-MM-DD) on which this snapshot's rules were evaluated. */
  computedOn: string;
  /** Epoch ms when this snapshot was computed (never overwritten by storage save or category switching). */
  computedAtEpochMs: number;
  /** Earliest inclusive UTC calendar date through which rotating/calendar rules remain valid. */
  rulesValidThrough: string;
  /** Exclusive UTC midnight epoch ms upper bound: min(next day after computedOn, next day after rulesValidThrough). */
  rulesValidThroughEpochMs: number;
  /** Optional monotonic wallet revision for stale-cache rejection. */
  walletRevision?: number;
  /** True whenever user-entered card nicknames or context labels appear in this snapshot (gated by Lock Screen privacy). */
  containsUserNicknames: boolean;
  status: LiveActivityStatus;
  category: Category;
  isEveryday: boolean;
  categoryLabel: string;
  /** Controlled visual card skin slug (one of 20 starter slugs or 'default'). */
  cardSkin?: string;
  bestCard: LiveActivityBestCard | null;
  reason: string;
  rotatingAlert: LiveActivityRotatingAlert | null;
  runnersUp: LiveActivityRunnerUp[];
  quickCategories: LiveActivityQuickCategory[];
  dynamicIsland: LiveActivityDynamicIsland;
  /** Local-only contract flags. Structured identifiers (PAN/SSN/email/phone/last-4) are scrubbed; arbitrary user nicknames remain user-controlled and are gated by Lock Screen detail settings. */
  privacy: {
    localOnly: true;
    structuredIdentifiersScrubbed: true;
    containsAccountNumbers: false;
  };
};

export type LiveActivityOptions = {
  category?: Category | '';
  todayIso?: string;
  nowEpochMs?: number;
  walletRevision?: number;
  quickCategories?: readonly (Category | '')[];
  /** Optional local store/context label; omitted by default unless includeContextLabel is true. */
  contextLabel?: string;
  /** Mirrors Lock Screen detailed-content opt-in. Defaults to false for privacy-first output. */
  includeContextLabel?: boolean;
};

export type LiveActivityBundleOptions = {
  todayIso?: string;
  nowEpochMs?: number;
  walletRevision?: number;
  /** Optional local store/context label; omitted by default unless includeContextLabel is true. */
  contextLabel?: string;
  /** Mirrors Lock Screen detailed-content opt-in. Defaults to false for privacy-first output. */
  includeContextLabel?: boolean;
};

export type LiveActivityCategoryBundle = {
  schemaVersion: typeof LIVE_ACTIVITY_SCHEMA_VERSION;
  asOfDate: string;
  computedOn: string;
  generatedAtEpochMs: number;
  rulesValidThrough: string;
  rulesValidThroughEpochMs: number;
  walletRevision?: number;
  categories: Record<LiveActivityBundleCategory, LiveActivitySnapshot>;
  privacy: {
    localOnly: true;
    structuredIdentifiersScrubbed: true;
    containsAccountNumbers: false;
  };
};

const ISSUER_PREFIXES = [
  'American Express ',
  'Bank of America ',
  'Capital One ',
  'Wells Fargo ',
  'Chase ',
  'Citi ',
] as const;

const todayUtc = () => new Date().toISOString().slice(0, 10);

function utcDayStartEpochMs(isoDate: string): number {
  return Date.parse(`${isoDate}T00:00:00.000Z`);
}

function nextUtcDayStartEpochMs(isoDate: string): number {
  return utcDayStartEpochMs(isoDate) + 86_400_000;
}

function previousUtcDate(isoDate: string): string {
  const ms = utcDayStartEpochMs(isoDate) - 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Computes the earliest inclusive UTC date through which the wallet's calendar/rotating rules stay valid.
 * Never extends past an active rotating bonus's `expiresAt` or into an upcoming bonus's `startsAt`.
 */
export function computeRulesValidThrough(cards: readonly Card[], computedOn: string): { date: string; epochMs: number } {
  let earliest = computedOn;
  let foundBoundary = false;
  for (const card of cards) {
    if (card.comparisonEnabled !== true) continue;
    const rb = card.rotatingBonus;
    if (!rb || !isCalendarDate(rb.startsAt) || !isCalendarDate(rb.expiresAt)) continue;
    let boundary: string | null = null;
    if (rb.startsAt <= computedOn && computedOn <= rb.expiresAt) {
      boundary = rb.expiresAt;
    } else if (rb.startsAt > computedOn) {
      boundary = previousUtcDate(rb.startsAt);
    }
    if (boundary && (!foundBoundary || boundary < earliest)) {
      earliest = boundary;
      foundBoundary = true;
    }
  }
  const date = foundBoundary && earliest >= computedOn ? earliest : computedOn;
  const exclusiveLimitMs = Math.min(nextUtcDayStartEpochMs(computedOn), nextUtcDayStartEpochMs(date));
  return { date, epochMs: exclusiveLimitMs };
}

/**
 * Checks whether a cached Live Activity snapshot or bundle is still rule-valid at `nowEpochMs`.
 * Uses an exclusive UTC midnight upper bound `min(nextDay(computedOn), nextDay(rulesValidThrough))`
 * so the final 999 ms of the UTC day stay valid while `00:00:00.000Z` the next day expires immediately.
 */
export function isLiveActivityRuleValid(
  computedOn: string,
  rulesValidThrough: string,
  nowEpochMs: number = Date.now(),
): boolean {
  if (!isCalendarDate(computedOn) || !isCalendarDate(rulesValidThrough) || !Number.isFinite(nowEpochMs)) {
    return false;
  }
  const currentUtcDate = new Date(nowEpochMs).toISOString().slice(0, 10);
  if (currentUtcDate !== computedOn) return false;
  const exclusiveLimitMs = Math.min(
    nextUtcDayStartEpochMs(computedOn),
    nextUtcDayStartEpochMs(rulesValidThrough),
  );
  return nowEpochMs < exclusiveLimitMs;
}

function clipText(text: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;
  if (maxLength === 1) return text.slice(0, 1);
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

function formatWholeUsd(amount: number): string {
  const whole = Math.max(0, Math.round(amount));
  return `$${String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

/**
 * Defense-in-depth text scrubber: strips structured sensitive tokens (PANs, last-4 / masked suffixes,
 * emails, phone numbers, SSNs, and explicit account/holder tokens) and clips to maxLength.
 * Note: regex cannot guarantee arbitrary user-chosen nicknames (e.g. a person's name) are PII-free;
 * Lock Screen display of nicknames must still be gated by the user's Lock Screen privacy preference.
 */
export function sanitizeLiveActivityText(raw: string, maxLength: number, fallback = ''): string {
  let cleaned = raw
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, ' ')
    .replace(/\b(?:\d[\s-]?){12,18}\d\b/g, ' ')
    .replace(/\b\d{3}[-.\s]\d{2}[-.\s]\d{4}\b/g, ' ')
    .replace(/(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g, ' ')
    .replace(/\b(?:account|acct|routing|ssn|cvv|cvc|pin|holder|owner)(?:\s*(?:no\.?|num(?:ber)?|#|:))?\s*[A-Za-z0-9._-]*\d+[A-Za-z0-9._-]*\b/gi, ' ')
    .replace(/\b(?:account|acct|routing|ssn|cvv|cvc|pin)\b/gi, ' ')
    .replace(/(?:ending\s+in|ends?\s+in|last\s*4(?:\s*digits?)?|card\s*#|x{1,4}|\*{2,4}|•{2,4}|\.{3,4}|#)\s*[-]?\s*\d{4}\b/gi, ' ')
    .replace(/\(\s*\d{4,}\s*\)/g, ' ')
    .replace(/[-–—]\s*\d{4,}\b/g, ' ')
    .replace(/\b\d{4,}\b/g, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) cleaned = fallback.trim();
  return clipText(cleaned, maxLength);
}

function compactCardName(rawNickname: string, maxLength: number, fallback = 'Card'): string {
  const clean = sanitizeLiveActivityText(rawNickname, 80, fallback);
  if (clean.length <= maxLength) return clean;
  for (const prefix of ISSUER_PREFIXES) {
    if (clean.toLowerCase().startsWith(prefix.toLowerCase())) {
      const stripped = clean.slice(prefix.length).trim();
      if (stripped.length > 0) return clipText(stripped, maxLength);
    }
  }
  return clipText(clean, maxLength);
}

function entryRateLabel(entry: InstantCardEntry): string {
  return `${formatRateNumber(entry.rate)}${entry.isPoints ? 'x' : '%'}`;
}

function entryEffectiveLabel(entry: InstantCardEntry): string {
  return entry.isPoints
    ? `≈ ${formatEffectivePercent(entry.effectiveTenThousandths, 1)}`
    : `${formatEffectivePercent(entry.effectiveTenThousandths)} cash`;
}

function entryCompactTrailing(entry: InstantCardEntry): string {
  const unit = entry.isPoints ? 'x' : '%';
  if (entry.rotatingApplied && entry.rotatingQuarter) {
    return clipText(`${formatRateNumber(entry.rate)}${unit} ${entry.rotatingQuarter}`, LIVE_ACTIVITY_LIMITS.compactTrailingMax);
  }
  if (entry.isPoints) {
    const combined = `${formatRateNumber(entry.rate)}x·${formatEffectivePercent(entry.effectiveTenThousandths)}`;
    if (combined.length <= LIVE_ACTIVITY_LIMITS.compactTrailingMax) return combined;
    return clipText(`${formatRateNumber(entry.rate)}x`, LIVE_ACTIVITY_LIMITS.compactTrailingMax);
  }
  const withCash = `${formatRateNumber(entry.rate)}% cash`;
  return withCash.length <= LIVE_ACTIVITY_LIMITS.compactTrailingMax
    ? withCash
    : clipText(`${formatRateNumber(entry.rate)}%`, LIVE_ACTIVITY_LIMITS.compactTrailingMax);
}

function entryMinimalLabel(entry: InstantCardEntry): string {
  return clipText(entryRateLabel(entry), LIVE_ACTIVITY_LIMITS.minimalMax);
}

function tieSummaryLabels(winners: readonly InstantCardEntry[]): {
  rateLabel: string;
  effectiveLabel: string;
  compactTrailing: string;
  minimal: string;
  rateBadge: string;
  allPoints: boolean;
} {
  const first = winners[0]!;
  const allSameUnitAndRate = winners.every((w) => w.isPoints === first.isPoints && w.rate === first.rate);
  if (allSameUnitAndRate) {
    const rateLabel = entryRateLabel(first);
    const effectiveLabel = entryEffectiveLabel(first);
    return {
      rateLabel,
      effectiveLabel,
      compactTrailing: entryCompactTrailing(first),
      minimal: entryMinimalLabel(first),
      rateBadge: clipText(first.isPoints ? `${rateLabel} (${effectiveLabel})` : `${rateLabel} cash back`, LIVE_ACTIVITY_LIMITS.badgeMax),
      allPoints: first.isPoints,
    };
  }
  const effPct = formatEffectivePercent(first.effectiveTenThousandths);
  const effMin1 = formatEffectivePercent(first.effectiveTenThousandths, 1);
  return {
    rateLabel: effPct,
    effectiveLabel: `≈ ${effMin1} eff.`,
    compactTrailing: clipText(`${effPct} tie`, LIVE_ACTIVITY_LIMITS.compactTrailingMax),
    minimal: clipText(effPct, LIVE_ACTIVITY_LIMITS.minimalMax),
    rateBadge: clipText(`${effPct} eff. tie`, LIVE_ACTIVITY_LIMITS.badgeMax),
    allPoints: false,
  };
}

function buildQuickCategories(
  cards: readonly Card[],
  activeCategory: Category | '',
  asOfDate: string,
  requested?: readonly (Category | '')[],
  rankingCache?: ReadonlyMap<Category | '', ReturnType<typeof rankInstantCards>>,
): LiveActivityQuickCategory[] {
  const baseList: (Category | '')[] = requested
    ? [...requested]
    : (activeCategory === '' ? ['', ...CATEGORIES] : [...CATEGORIES]);
  const seen = new Set<Category | ''>();
  const ordered: (Category | '')[] = [];
  for (const cat of baseList) {
    if (!seen.has(cat)) {
      seen.add(cat);
      ordered.push(cat);
    }
  }
  if (!seen.has(activeCategory)) ordered.unshift(activeCategory);

  return ordered.map((cat) => {
    const r = rankingCache?.get(cat) ?? rankInstantCards(cards, cat, asOfDate);
    const top = r.winners[0];
    const label = cat === '' ? 'Everyday' : categoryLabel(cat);
    const topRateBadge = top
      ? (r.isTie ? tieSummaryLabels(r.winners).minimal : entryMinimalLabel(top))
      : '--';
    return {
      category: cat,
      label,
      topCardShortName: top
        ? (r.isTie ? `${r.winners.length} tied` : compactCardName(top.card.nickname, LIVE_ACTIVITY_LIMITS.compactLeadingMax))
        : (r.comparedCount === 0 ? 'Add card' : 'No rate'),
      topRateBadge,
      effectiveTenThousandths: top ? top.effectiveTenThousandths : 0,
      hasUnactivatedBonus: r.unactivatedChallengers.length > 0,
      selected: cat === activeCategory,
    };
  });
}

function buildSnapshotInternal(
  cards: readonly Card[],
  options: LiveActivityOptions,
  rankingCache?: ReadonlyMap<Category | '', ReturnType<typeof rankInstantCards>>,
  sharedRules?: { date: string; epochMs: number },
): LiveActivitySnapshot {
  const requestedCategory = options.category ?? '';
  const asOfDate = options.todayIso && isCalendarDate(options.todayIso) ? options.todayIso : todayUtc();
  const computedAtEpochMs = typeof options.nowEpochMs === 'number' && Number.isFinite(options.nowEpochMs)
    ? options.nowEpochMs
    : utcDayStartEpochMs(asOfDate);
  const rules = sharedRules ?? computeRulesValidThrough(cards, asOfDate);
  const ranking = rankingCache?.get(requestedCategory) ?? rankInstantCards(cards, requestedCategory, asOfDate);
  const catLabel = ranking.isEveryday ? 'Everyday' : categoryLabel(ranking.category);
  const safeContext = options.includeContextLabel && options.contextLabel
    ? sanitizeLiveActivityText(options.contextLabel, LIVE_ACTIVITY_LIMITS.contextLabelMax)
    : '';
  const quickCategories = buildQuickCategories(cards, requestedCategory, asOfDate, options.quickCategories, rankingCache);
  const walletRevisionField = typeof options.walletRevision === 'number' && Number.isFinite(options.walletRevision)
    ? { walletRevision: options.walletRevision }
    : {};

  const top = ranking.winners[0];
  if (!top) {
    const isEmpty = ranking.comparedCount === 0;
    const status: LiveActivityStatus = isEmpty ? 'empty-wallet' : 'no-rates';
    const title = isEmpty ? 'No cards added yet' : `No rate for ${catLabel}`;
    const reason = clipText(
      isEmpty
        ? 'Add cards in Cardwise for instant picks'
        : `Add a ${catLabel} rate or valuation in Cardwise`,
      LIVE_ACTIVITY_LIMITS.subtitleMax,
    );
    const compactLeading = isEmpty ? 'Add a card' : 'Add rate';
    return {
      schemaVersion: LIVE_ACTIVITY_SCHEMA_VERSION,
      asOfDate,
      computedOn: asOfDate,
      computedAtEpochMs,
      rulesValidThrough: rules.date,
      rulesValidThroughEpochMs: rules.epochMs,
      ...walletRevisionField,
      containsUserNicknames: Boolean(safeContext),
      status,
      category: ranking.category,
      isEveryday: ranking.isEveryday,
      categoryLabel: catLabel,
      cardSkin: 'default',
      bestCard: null,
      reason,
      rotatingAlert: null,
      runnersUp: [],
      quickCategories,
      dynamicIsland: {
        compactLeading: clipText(compactLeading, LIVE_ACTIVITY_LIMITS.compactLeadingMax),
        compactTrailing: '--',
        minimal: '--',
        expanded: {
          eyebrow: clipText(isEmpty ? 'CARDWISE WALLET' : catLabel.toUpperCase(), LIVE_ACTIVITY_LIMITS.badgeMax),
          title: clipText(title, LIVE_ACTIVITY_LIMITS.titleMax),
          rateBadge: '--',
          effectiveLabel: isEmpty ? 'On-device only' : 'Rate needed',
          reason,
          rotatingAlert: null,
          runnersUp: [],
        },
      },
      privacy: {
        localOnly: true,
        structuredIdentifiersScrubbed: true,
        containsAccountNumbers: false,
      },
    };
  }

  const rotatingWinner = ranking.winners.find((w) => w.rotatingApplied);
  const status: LiveActivityStatus = ranking.isTie ? 'tie' : 'ready';
  const shortName = ranking.isTie
    ? sanitizeLiveActivityText(
      ranking.winners.map((w) => sanitizeLiveActivityText(w.card.nickname, 16, 'Card')).join(' / '),
      LIVE_ACTIVITY_LIMITS.titleMax,
      `${ranking.winners.length} cards tied`,
    )
    : sanitizeLiveActivityText(top.card.nickname, LIVE_ACTIVITY_LIMITS.titleMax, 'Selected card');

  const tieLabels = ranking.isTie ? tieSummaryLabels(ranking.winners) : null;
  const rateLabel = tieLabels ? tieLabels.rateLabel : entryRateLabel(top);
  const effectiveLabel = tieLabels ? tieLabels.effectiveLabel : entryEffectiveLabel(top);
  const bestIsPoints = tieLabels ? tieLabels.allPoints : top.isPoints;
  const rotatingCapUsd = rotatingWinner?.card.rotatingBonus?.capUsd;

  const bestCard: LiveActivityBestCard = {
    shortName,
    rateLabel,
    effectiveLabel,
    effectiveTenThousandths: top.effectiveTenThousandths,
    isPoints: bestIsPoints,
    ...(!ranking.isTie && top.centsPerPoint !== undefined ? { centsPerPoint: top.centsPerPoint } : {}),
    isTie: ranking.isTie,
    tiedCount: ranking.winners.length,
    rotatingApplied: Boolean(rotatingWinner),
    ...(rotatingWinner?.rotatingQuarter ? { rotatingQuarter: rotatingWinner.rotatingQuarter } : {}),
    ...(rotatingCapUsd !== undefined ? { rotatingCapUsd } : {}),
  };

  let rawReason: string;
  if (ranking.isTie) {
    rawReason = `${ranking.winners.length} cards tied at ${formatEffectivePercent(top.effectiveTenThousandths)} for ${catLabel}`;
  } else if (rotatingWinner?.rotatingQuarter) {
    const rotUnit = rotatingWinner.isPoints ? 'x' : '%';
    rawReason = rotatingWinner.isPoints
      ? `${rotatingWinner.rotatingQuarter} ${formatRateNumber(rotatingWinner.rate)}x rotating (${entryEffectiveLabel(rotatingWinner)}) for ${catLabel}`
      : `${rotatingWinner.rotatingQuarter} ${formatRateNumber(rotatingWinner.rate)}${rotUnit} rotating active for ${catLabel}`;
  } else if (top.isPoints && top.centsPerPoint !== undefined) {
    rawReason = `${rateLabel} ${catLabel} at ${top.centsPerPoint}¢/pt (${effectiveLabel})`;
  } else {
    rawReason = ranking.isEveryday
      ? `${rateLabel} everyday cash back`
      : `${rateLabel} cash back for ${catLabel}`;
  }
  const reason = clipText(
    safeContext ? `${safeContext} · ${rawReason}` : rawReason,
    LIVE_ACTIVITY_LIMITS.subtitleMax,
  );

  let rotatingAlert: LiveActivityRotatingAlert | null = null;
  const challenger = ranking.unactivatedChallengers[0];
  if (challenger) {
    const challengerShort = compactCardName(challenger.card.nickname, LIVE_ACTIVITY_LIMITS.runnerNameMax, 'Card');
    const capUsd = challenger.card.rotatingBonus?.capUsd;
    const chUnit = challenger.isPoints ? 'x' : '%';
    const msg = capUsd !== undefined
      ? `Activate ${challenger.quarter} ${formatRateNumber(challenger.ratePercent)}${chUnit} on ${challengerShort} (${formatWholeUsd(capUsd)} cap)`
      : `Activate ${challenger.quarter} ${formatRateNumber(challenger.ratePercent)}${chUnit} on ${challengerShort} for ${catLabel}`;
    rotatingAlert = {
      kind: 'activate',
      cardShortName: challengerShort,
      quarter: challenger.quarter,
      ratePercent: challenger.ratePercent,
      ...(capUsd !== undefined ? { capUsd } : {}),
      message: clipText(msg, LIVE_ACTIVITY_LIMITS.alertMax),
    };
  } else if (rotatingWinner?.rotatingQuarter) {
    const winnerShort = compactCardName(rotatingWinner.card.nickname, LIVE_ACTIVITY_LIMITS.runnerNameMax, 'Card');
    const capUsd = rotatingWinner.card.rotatingBonus?.capUsd;
    const winUnit = rotatingWinner.isPoints ? 'x' : '%';
    const msg = capUsd !== undefined
      ? `${rotatingWinner.rotatingQuarter} ${formatRateNumber(rotatingWinner.rate)}${winUnit} active · up to ${formatWholeUsd(capUsd)}/qtr cap`
      : `${rotatingWinner.rotatingQuarter} ${formatRateNumber(rotatingWinner.rate)}${winUnit} rotating bonus active`;
    rotatingAlert = {
      kind: 'active-cap',
      cardShortName: winnerShort,
      quarter: rotatingWinner.rotatingQuarter,
      ratePercent: rotatingWinner.rate,
      ...(capUsd !== undefined ? { capUsd } : {}),
      message: clipText(msg, LIVE_ACTIVITY_LIMITS.alertMax),
    };
  }

  // Filter out the unactivated challenger so it is never shown both in rotatingAlert and in runnersUp.
  const filteredRunners = challenger
    ? ranking.runnersUp.filter((entry) => entry.card.id !== challenger.card.id)
    : ranking.runnersUp;

  const runnersUp: LiveActivityRunnerUp[] = filteredRunners
    .slice(0, LIVE_ACTIVITY_LIMITS.maxRunnersUp)
    .map((entry) => ({
      shortName: sanitizeLiveActivityText(entry.card.nickname, LIVE_ACTIVITY_LIMITS.runnerNameMax, 'Card'),
      rateLabel: entryRateLabel(entry),
      effectiveLabel: entryEffectiveLabel(entry),
      effectiveTenThousandths: entry.effectiveTenThousandths,
      isPoints: entry.isPoints,
    }));

  const eyebrow = clipText(
    ranking.isEveryday
      ? (ranking.isTie ? 'TOP EVERYDAY TIE' : 'BEST EVERYDAY CARD')
      : (ranking.isTie ? `TOP TIE · ${catLabel.toUpperCase()}` : `BEST FOR ${catLabel.toUpperCase()}`),
    LIVE_ACTIVITY_LIMITS.badgeMax,
  );
  const compactLeading = ranking.isTie
    ? clipText(`${ranking.winners.length} tied`, LIVE_ACTIVITY_LIMITS.compactLeadingMax)
    : compactCardName(top.card.nickname, LIVE_ACTIVITY_LIMITS.compactLeadingMax, 'Card');

  const cardSkin = ranking.isTie ? 'default' : resolveCardSkin(top.card);

  return {
    schemaVersion: LIVE_ACTIVITY_SCHEMA_VERSION,
    asOfDate,
    computedOn: asOfDate,
    computedAtEpochMs,
    rulesValidThrough: rules.date,
    rulesValidThroughEpochMs: rules.epochMs,
    ...walletRevisionField,
    containsUserNicknames: true,
    status,
    category: ranking.category,
    isEveryday: ranking.isEveryday,
    categoryLabel: catLabel,
    cardSkin,
    bestCard,
    reason,
    rotatingAlert,
    runnersUp,
    quickCategories,
    dynamicIsland: {
      compactLeading,
      compactTrailing: tieLabels ? tieLabels.compactTrailing : entryCompactTrailing(top),
      minimal: tieLabels ? tieLabels.minimal : entryMinimalLabel(top),
      expanded: {
        eyebrow,
        title: shortName,
        rateBadge: tieLabels
          ? tieLabels.rateBadge
          : clipText(top.isPoints ? `${rateLabel} (${effectiveLabel})` : `${rateLabel} cash back`, LIVE_ACTIVITY_LIMITS.badgeMax),
        effectiveLabel,
        reason,
        rotatingAlert,
        runnersUp,
      },
    },
    privacy: {
      localOnly: true,
      structuredIdentifiersScrubbed: true,
      containsAccountNumbers: false,
    },
  };
}

/**
 * Pure, zero-dependency compact snapshot contract for iOS Dynamic Island, Lock Screen Widgets,
 * and future Android notifications/Quick Settings tiles. Powered by rankInstantCards.
 */
export function buildLiveActivitySnapshot(
  cards: readonly Card[],
  options: LiveActivityOptions = {},
): LiveActivitySnapshot {
  return buildSnapshotInternal(cards, options);
}

/**
 * Precomputes compact Live Activity snapshots for all 7 core spending categories
 * so the iOS WidgetKit Extension can switch categories offline without launching the main app.
 * Ranks each category once (7 calls total) and reuses the cached rankings across quickCategories.
 */
export function buildLiveActivityCategoryBundle(
  cards: readonly Card[],
  options: LiveActivityBundleOptions = {},
): LiveActivityCategoryBundle {
  const asOfDate = options.todayIso && isCalendarDate(options.todayIso) ? options.todayIso : todayUtc();
  const generatedAtEpochMs = typeof options.nowEpochMs === 'number' && Number.isFinite(options.nowEpochMs)
    ? options.nowEpochMs
    : Date.now();
  const rules = computeRulesValidThrough(cards, asOfDate);
  const rankingCache = new Map<Category | '', ReturnType<typeof rankInstantCards>>();
  for (const cat of LIVE_ACTIVITY_BUNDLE_CATEGORIES) {
    rankingCache.set(cat, rankInstantCards(cards, cat, asOfDate));
  }

  const categories = {} as Record<LiveActivityBundleCategory, LiveActivitySnapshot>;
  for (const cat of LIVE_ACTIVITY_BUNDLE_CATEGORIES) {
    categories[cat] = buildSnapshotInternal(
      cards,
      {
        category: cat,
        todayIso: asOfDate,
        nowEpochMs: generatedAtEpochMs,
        walletRevision: options.walletRevision,
        quickCategories: LIVE_ACTIVITY_BUNDLE_CATEGORIES,
        contextLabel: options.contextLabel,
        includeContextLabel: options.includeContextLabel,
      },
      rankingCache,
      rules,
    );
  }
  return {
    schemaVersion: LIVE_ACTIVITY_SCHEMA_VERSION,
    asOfDate,
    computedOn: asOfDate,
    generatedAtEpochMs,
    rulesValidThrough: rules.date,
    rulesValidThroughEpochMs: rules.epochMs,
    ...(typeof options.walletRevision === 'number' && Number.isFinite(options.walletRevision)
      ? { walletRevision: options.walletRevision }
      : {}),
    categories,
    privacy: {
      localOnly: true,
      structuredIdentifiersScrubbed: true,
      containsAccountNumbers: false,
    },
  };
}
