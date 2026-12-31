import assert from 'node:assert/strict';
import test from 'node:test';
import type { Card, Category, Offer } from '../src/reward-calculations';
import type { LedgerRecord } from '../src/ledger';
import {
  applyLocalEdit,
  canonicalizeSyncDoc,
  createEmptySyncDoc,
  createEmptySyncMeta,
  diffSyncDocs,
  FORBIDDEN_SYNC_KEYS,
  MAX_SYNC_CLOCK,
  mergeOffersPreservingLocalReviews,
  mergeSyncDocs,
  projectLocalWalletToSyncDoc,
  sanitizeSyncText,
  serializeSyncDoc,
  SYNC_DOC_FORMAT,
  SYNC_DOC_SCHEMA_VERSION,
  SYNC_META_STORAGE_KEY,
  SyncDocValidationError,
  tombstoneAllRecords,
  tombstoneRecord,
  validateSyncDoc,
  type LocalOfferReviewSidecar,
  type SyncCardBody,
  type SyncDoc,
  type SyncOfferBody,
  type SyncRecordedUseBody,
} from '../src/sync-doc';

const T0 = '2026-12-21T08:00:00.000Z';
const T1 = '2026-12-21T08:05:00.000Z';
const T2 = '2026-12-21T08:10:00.000Z';

function makeCardBody(nickname: string, flatRate = 2): SyncCardBody {
  return {
    nickname,
    comparisonEnabled: true,
    rewardUnit: 'cash-percent',
    rateBasis: 'flat',
    flatRate,
    rates: { Other: flatRate },
  };
}

function makeOfferBody(cardId: string, name: string, value = 10): SyncOfferBody {
  return {
    cardId,
    name,
    type: 'cash',
    value,
    minSpend: 50,
    category: 'Dining',
    expiry: '2026-12-31',
    expiryStatus: 'date',
  };
}

function makeUseBody(cardId: string, cardName: string, amountMinor = 10000): SyncRecordedUseBody {
  return {
    recordedAtIso: T1,
    cardId,
    cardName,
    category: 'Dining',
    amountMinor,
    rewardLowerMinor: 400,
    rewardUpperMinor: 400,
    baselineMinor: Math.floor((amountMinor + 50) / 100),
  };
}

// --- Schema constants & strict validation ------------------------------------------------------------------------

test('format constants and strict validation reject bad format, version, and forbidden keys', () => {
  assert.equal(SYNC_DOC_FORMAT, 'cardwise.sync');
  assert.equal(SYNC_DOC_SCHEMA_VERSION, 2);
  assert.equal(SYNC_META_STORAGE_KEY, 'cardwise-sync-meta-v1');

  const empty = createEmptySyncDoc({ platform: 'ios', deviceId: 'dev-ios-1' }, T0);
  const validated = validateSyncDoc(JSON.parse(serializeSyncDoc(empty)));
  assert.deepEqual(validated, empty);

  assert.throws(
    () => validateSyncDoc({ ...empty, format: 'cardwise.other' }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'invalid-format',
  );
  assert.throws(
    () => validateSyncDoc({ ...empty, schemaVersion: 1 }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'unsupported-version',
  );
  assert.throws(
    () => validateSyncDoc({ ...empty, places: [] }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'forbidden-field',
  );
  assert.throws(
    () => validateSyncDoc({ ...empty, alertsEnabled: true }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'forbidden-field',
  );
  assert.throws(
    () => validateSyncDoc({ ...empty, detailedNotifications: true }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'forbidden-field',
  );
  assert.throws(
    () => validateSyncDoc({ ...empty, records: { ...empty.records, places: [] } }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'forbidden-field',
  );
  assert.throws(
    () => validateSyncDoc({
      ...empty,
      records: {
        ...empty.records,
        cards: [{ id: 'c1', clock: 1, deviceId: 'd1', deleted: false, body: { ...makeCardBody('A'), extraFields: { x: 1 } } }],
      },
    }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'forbidden-field',
  );
  assert.throws(
    () => validateSyncDoc({
      ...empty,
      records: {
        ...empty.records,
        offers: [{ id: 'o1', clock: 1, deviceId: 'd1', deleted: false, body: { ...makeOfferBody('c1', 'Deal'), bankReview: {} } }],
      },
    }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'forbidden-field',
  );
  assert.throws(
    () => validateSyncDoc({
      ...empty,
      records: {
        ...empty.records,
        cards: [
          { id: 'c1', clock: 1, deviceId: 'd1', deleted: false, body: makeCardBody('A') },
          { id: 'c1', clock: 2, deviceId: 'd2', deleted: false, body: makeCardBody('B') },
        ],
      },
    }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'duplicate-id',
  );
  assert.throws(
    () => validateSyncDoc({
      ...empty,
      records: {
        ...empty.records,
        cards: [{ id: 'c1', clock: 1, deviceId: 'd1', deleted: true, body: makeCardBody('A') }],
      },
    }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'invalid-record',
  );
});

// --- L1–L7 Regressions -------------------------------------------------------------------------------------------

test('L1: iOS adds a card while Chrome records a purchase -> merged result keeps BOTH (legacy scalar revision loses one)', () => {
  // Legacy scalar-revision winner-takes-all simulation: higher scalar revision drops the other device's disjoint write.
  const legacyLoserWins = (localRev: number, remoteRev: number) => (remoteRev > localRev ? 'remote-only' : 'local-only');
  assert.notEqual(legacyLoserWins(5, 6), 'both');

  const iosMeta = createEmptySyncMeta('dev-ios');
  const { record: iosCard } = applyLocalEdit(iosMeta, 'cards', 'card-new', makeCardBody('Travel Card', 3), 'dev-ios');
  const iosDoc = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T1,
    origin: { platform: 'ios', deviceId: 'dev-ios' },
    clock: iosCard.clock,
    records: { cards: [iosCard], offers: [], recordedUses: [] },
  });

  const chromeMeta = { ...createEmptySyncMeta('dev-chrome'), localMaxClock: 5 };
  const { record: chromeUse } = applyLocalEdit(chromeMeta, 'recordedUses', 'use-1', makeUseBody('card-old', 'Daily Card', 5000), 'dev-chrome');
  const chromeDoc = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T2,
    origin: { platform: 'chrome', deviceId: 'dev-chrome' },
    clock: chromeUse.clock,
    records: { cards: [], offers: [], recordedUses: [chromeUse] },
  });

  const merged = mergeSyncDocs(iosDoc, chromeDoc);
  assert.equal(merged.records.cards.length, 1);
  assert.equal(merged.records.cards[0].id, 'card-new');
  assert.equal(merged.records.recordedUses.length, 1);
  assert.equal(merged.records.recordedUses[0].id, 'use-1');
  assert.equal(serializeSyncDoc(merged), serializeSyncDoc(mergeSyncDocs(chromeDoc, iosDoc)));
});

test('L2: skewed edit counts across devices do not overwrite disjoint entities', () => {
  const docA = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T2,
    origin: { platform: 'ios', deviceId: 'dev-a' },
    clock: 42,
    records: {
      cards: [{ id: 'card-a', clock: 42, deviceId: 'dev-a', deleted: false, body: makeCardBody('Card A', 3) }],
      offers: [],
      recordedUses: [],
    },
  });

  const metaB = { ...createEmptySyncMeta('dev-b'), knownRemoteMaxClock: 8 };
  const { record: offerB } = applyLocalEdit(metaB, 'offers', 'offer-b', makeOfferBody('card-a', 'Cafe $10'), 'dev-b');
  assert.equal(offerB.clock, 9);
  const docB = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T1,
    origin: { platform: 'chrome', deviceId: 'dev-b' },
    clock: offerB.clock,
    records: { cards: [], offers: [offerB], recordedUses: [] },
  });

  const merged = mergeSyncDocs(docA, docB);
  assert.equal(merged.records.cards.length, 1);
  assert.equal(merged.records.offers.length, 1);
  assert.equal(merged.clock, 42);
});

test('L3: deleted card tombstone never resurrects when merged with older snapshot having unrelated edits', () => {
  let metaA = createEmptySyncMeta('dev-a');
  const step1 = applyLocalEdit(metaA, 'cards', 'card-del', makeCardBody('Old Card'), 'dev-a');
  metaA = step1.meta;
  const step2 = tombstoneRecord<SyncCardBody>(metaA, 'cards', 'card-del', 'dev-a');
  metaA = step2.meta;

  const docA = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T2,
    origin: { platform: 'ios', deviceId: 'dev-a' },
    clock: metaA.localMaxClock,
    records: { cards: [step2.record], offers: [], recordedUses: [] },
  });

  const docB = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T1,
    origin: { platform: 'chrome', deviceId: 'dev-b' },
    clock: 1,
    records: {
      cards: [{ id: 'card-del', clock: 1, deviceId: 'dev-a', deleted: false, body: makeCardBody('Old Card') }],
      offers: [{ id: 'offer-unrelated', clock: 1, deviceId: 'dev-b', deleted: false, body: makeOfferBody('card-other', 'Bonus') }],
      recordedUses: [],
    },
  });

  const merged = mergeSyncDocs(docA, docB);
  const card = merged.records.cards.find((c) => c.id === 'card-del');
  assert.equal(card?.deleted, true);
  assert.equal(card?.body, null);
  assert.equal(merged.records.offers.length, 1);
  assert.equal(merged.records.offers[0].id, 'offer-unrelated');
});

test('L4: tombstoneAllRecords increments clock instead of resetting to 0 so erased data never resurrects', () => {
  const doc = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T1,
    origin: { platform: 'ios', deviceId: 'dev-ios' },
    clock: 10,
    records: {
      cards: [{ id: 'c1', clock: 10, deviceId: 'dev-ios', deleted: false, body: makeCardBody('Sapphire') }],
      offers: [{ id: 'o1', clock: 8, deviceId: 'dev-ios', deleted: false, body: makeOfferBody('c1', 'Deal') }],
      recordedUses: [{ id: 'u1', clock: 9, deviceId: 'dev-ios', deleted: false, body: makeUseBody('c1', 'Sapphire') }],
    },
  });

  const wiped = tombstoneAllRecords(doc, 'dev-ios', T2, 'ios');
  assert.ok(wiped.clock > doc.clock);
  assert.equal(wiped.clock, 11);
  assert.ok(wiped.records.cards.every((r) => r.deleted && r.body === null && r.clock === 11));
  assert.ok(wiped.records.offers.every((r) => r.deleted && r.body === null && r.clock === 11));
  assert.ok(wiped.records.recordedUses.every((r) => r.deleted && r.body === null && r.clock === 11));

  // Merging with the pre-wipe snapshot keeps everything deleted.
  const merged = mergeSyncDocs(wiped, doc);
  assert.ok(merged.records.cards.every((r) => r.deleted));
  assert.ok(merged.records.offers.every((r) => r.deleted));
  assert.ok(merged.records.recordedUses.every((r) => r.deleted));
});

test('L5: concurrent edits at same base clock merge cleanly (disjoint kept; same id deterministic deviceId tie-break)', () => {
  const docA = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T1,
    origin: { platform: 'chrome', deviceId: 'dev-alpha' },
    clock: 5,
    records: {
      cards: [
        { id: 'c-shared', clock: 5, deviceId: 'dev-alpha', deleted: false, body: makeCardBody('Alpha Edit', 2) },
        { id: 'c-alpha', clock: 5, deviceId: 'dev-alpha', deleted: false, body: makeCardBody('Alpha Only', 3) },
      ],
      offers: [],
      recordedUses: [],
    },
  });

  const docB = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T1,
    origin: { platform: 'ios', deviceId: 'dev-zeta' },
    clock: 5,
    records: {
      cards: [
        { id: 'c-shared', clock: 5, deviceId: 'dev-zeta', deleted: false, body: makeCardBody('Zeta Edit', 4) },
        { id: 'c-zeta', clock: 5, deviceId: 'dev-zeta', deleted: false, body: makeCardBody('Zeta Only', 5) },
      ],
      offers: [],
      recordedUses: [],
    },
  });

  const ab = mergeSyncDocs(docA, docB);
  const ba = mergeSyncDocs(docB, docA);
  assert.equal(serializeSyncDoc(ab), serializeSyncDoc(ba));
  assert.deepEqual(ab.records.cards.map((c) => c.id), ['c-alpha', 'c-shared', 'c-zeta']);
  assert.equal(ab.records.cards.find((c) => c.id === 'c-shared')?.body?.nickname, 'Zeta Edit');
});

test('L6: offer sync without raw review text preserves source sidecar and flags receiver for local re-confirmation', () => {
  const sourceSidecars: Record<string, LocalOfferReviewSidecar> = {
    'off-1': {
      bankReview: {
        version: 1,
        source: {
          issuer: 'Chase',
          origin: 'https://secure.chase.com',
          capturedAt: T0,
          reader: 'uoh-v3',
          merchant: 'Sample Cafe',
          terms: 'Spend $50 earn $10 statement credit.',
          expiryText: '12/31/2026',
          enrollmentObserved: 'added',
        },
        merchantHost: 'cafe.example',
        reviewedForCardId: 'c1',
        paymentChannel: 'direct-online-card',
        activationConfirmed: true,
        conditionsConfirmed: true,
        remainingUseConfirmed: true,
        reviewedAt: T0,
      },
    },
  };

  const remoteOffers = [
    {
      id: 'off-1',
      clock: 3,
      deviceId: 'dev-ios',
      deleted: false,
      body: {
        ...makeOfferBody('c1', 'Cafe $10'),
        conditionsConfirmed: true,
        activationConfirmed: true,
        remainingUseConfirmed: true,
        reviewedAt: T0,
        sourceHost: 'cafe.example',
        needsLocalReconfirmation: true,
      },
    },
  ];

  // On source device: local sidecar is preserved verbatim and does not require re-confirmation.
  const onSource = mergeOffersPreservingLocalReviews(remoteOffers, sourceSidecars);
  assert.equal(onSource.offers[0].needsLocalReconfirmation, false);
  assert.deepEqual(onSource.preservedSidecars['off-1'], sourceSidecars['off-1']);
  assert.deepEqual(onSource.needsReconfirmationOfferIds, []);

  // On receiving device (no sidecar): offer is flagged as needing local re-confirmation.
  const onReceiver = mergeOffersPreservingLocalReviews(remoteOffers, {});
  assert.equal(onReceiver.offers[0].needsLocalReconfirmation, true);
  assert.deepEqual(onReceiver.needsReconfirmationOfferIds, ['off-1']);
});

test('L7: sanitizer preserves 4-digit years like "Costco 2025" while scrubbing PANs, emails, and URLs', () => {
  assert.equal(sanitizeSyncText('Costco 2025', 48, 'Card'), 'Costco 2025');
  assert.equal(sanitizeSyncText('Sapphire 2024–2026', 48, 'Card'), 'Sapphire 2024–2026');
  assert.equal(sanitizeSyncText('Visa 4111-2222-3333-4444 Costco 2025', 48, 'Card'), 'Visa Costco 2025');
  assert.equal(sanitizeSyncText('Amex 3782 822463 10005 user@example.com', 48, 'Card'), 'Amex');
  assert.equal(sanitizeSyncText('Check https://example.com/offer?id=99 deal', 60, ''), 'Check deal');
  assert.equal(sanitizeSyncText('4111222233334444', 48, 'Card'), 'Card');
  assert.equal(sanitizeSyncText('2025 4111-2222-3333-4444', 48, 'Card'), '2025');
  assert.equal(sanitizeSyncText('2025 4111 2222 3333 4444', 48, 'Card'), '2025');
  assert.equal(sanitizeSyncText('1234-5678-9012-3456-7890', 48, 'Card'), 'Card');
  assert.equal(sanitizeSyncText('4111 2222-3333-4444', 48, 'Card'), 'Card');
});

test('privacy invariant: projected SyncDoc contains zero forbidden keys or raw review text', () => {
  const cards: Card[] = [
    {
      id: 'c1',
      nickname: 'Costco 2025 4111-2222-3333-4444',
      rates: { Groceries: 3, Other: 1 },
      rewardUnit: 'cash-percent',
      comparisonEnabled: true,
      rateBasis: 'category',
      source: { issuer: 'Visa', url: 'https://example.com/private-ref', checkedAt: T0 },
      caveat: 'See user@example.com for details',
    },
    {
      id: 'c-demo',
      nickname: 'Demo Card',
      rates: { Other: 1 },
      demo: true,
    },
  ];
  const offers: Offer[] = [
    {
      id: 'o1',
      cardId: 'c1',
      name: 'Market 2025 https://example.com/deal',
      type: 'cash',
      value: 15,
      minSpend: 100,
      category: 'Groceries',
      expiry: '2026-12-31',
      expiryStatus: 'date',
      localReview: {
        reference: 'RAW_LOCAL_SECRET_TEXT_NEVER_SYNC',
        merchantHost: 'market.example',
        reviewedForCardId: 'c1',
        reviewedAt: T0,
        conditionsConfirmed: true,
        activationConfirmed: true,
        remainingUseConfirmed: true,
      },
    },
  ];
  const uses: LedgerRecord[] = [
    {
      id: 'u1',
      state: 'draft',
      recordedAt: T1,
      merchantHost: 'secret-merchant.example',
      amountMinor: 12000,
      category: { name: 'Groceries', source: 'manual', confirmed: true },
      card: { id: 'c1', nickname: 'Costco 2025 4111222233334444' },
      path: 'direct',
      selection: 'recommended',
      expectedReward: { lowerMinor: 360, upperMinor: 360 },
    },
  ];

  const doc = projectLocalWalletToSyncDoc({
    origin: { platform: 'chrome', deviceId: 'dev-chrome' },
    exportedAt: T1,
    cards,
    offers,
    recordedUses: uses,
  });

  const json = serializeSyncDoc(doc);
  validateSyncDoc(JSON.parse(json));
  for (const forbidden of FORBIDDEN_SYNC_KEYS) {
    assert.ok(!json.includes(`"${forbidden}"`), `Serialized SyncDoc leaked forbidden key "${forbidden}"`);
  }
  assert.ok(!json.includes('RAW_LOCAL_SECRET_TEXT_NEVER_SYNC'));
  assert.ok(!json.includes('secret-merchant.example'));
  assert.ok(!json.includes('user@example.com'));
  assert.ok(!json.includes('4111-2222-3333-4444'));
  assert.ok(!json.includes('4111222233334444'));
  assert.ok(json.includes('Costco 2025'));
  assert.ok(!json.includes('c-demo'));
});

test('diffSyncDocs counts added, updated, and deleted records accurately', () => {
  const base = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T0,
    origin: { platform: 'ios', deviceId: 'dev-a' },
    clock: 2,
    records: {
      cards: [
        { id: 'c1', clock: 1, deviceId: 'dev-a', deleted: false, body: makeCardBody('One', 1) },
        { id: 'c2', clock: 2, deviceId: 'dev-a', deleted: false, body: makeCardBody('Two', 2) },
      ],
      offers: [],
      recordedUses: [],
    },
  });

  const incoming = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T1,
    origin: { platform: 'chrome', deviceId: 'dev-b' },
    clock: 5,
    records: {
      cards: [
        { id: 'c1', clock: 3, deviceId: 'dev-b', deleted: false, body: makeCardBody('One Updated', 3) },
        { id: 'c2', clock: 4, deviceId: 'dev-b', deleted: true, body: null },
        { id: 'c3', clock: 5, deviceId: 'dev-b', deleted: false, body: makeCardBody('Three', 4) },
      ],
      offers: [],
      recordedUses: [{ id: 'u1', clock: 5, deviceId: 'dev-b', deleted: false, body: makeUseBody('c3', 'Three', 2500) }],
    },
  });

  const diff = diffSyncDocs(base, incoming);
  assert.deepEqual(diff, {
    cards: { added: 1, updated: 1, deleted: 1 },
    offers: { added: 0, updated: 0, deleted: 0 },
    recordedUses: { added: 1, updated: 0, deleted: 0 },
    total: { added: 2, updated: 1, deleted: 1 },
  });
});

// --- 200-case property tests: commutativity, associativity, idempotency -----------------------------------------

const DEVICE_IDS = ['dev-a', 'dev-b', 'dev-c', 'dev-d'] as const;
const PLATFORMS = ['ios', 'chrome'] as const;
const CARD_IDS = ['c1', 'c2', 'c3', 'c4'] as const;
const OFFER_IDS = ['o1', 'o2', 'o3'] as const;
const USE_IDS = ['u1', 'u2', 'u3'] as const;
const CATS: readonly Category[] = ['Dining', 'Groceries', 'Travel', 'Gas', 'Other'];
const TIMESTAMPS = [T0, T1, T2] as const;

type Rng = {
  next(): number;
  int(min: number, max: number): number;
  chance(probability: number): boolean;
  pick<T>(items: readonly T[]): T;
  subset<T>(items: readonly T[], probability: number): T[];
};

function createRng(seed: number): Rng {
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
    next,
    int,
    chance: (probability) => next() < probability,
    pick: (items) => items[int(0, items.length - 1)],
    subset: (items, probability) => items.filter(() => next() < probability),
  };
}

function randomDoc(rng: Rng): SyncDoc {
  const origin = { platform: rng.pick(PLATFORMS), deviceId: rng.pick(DEVICE_IDS) };
  const cards = rng.subset(CARD_IDS, 0.7).map((id) => {
    const deleted = rng.chance(0.3);
    const clock = rng.int(0, 8);
    const deviceId = rng.pick(DEVICE_IDS);
    return deleted
      ? { id, clock, deviceId, deleted: true, body: null }
      : { id, clock, deviceId, deleted: false, body: makeCardBody(`Card ${id} ${rng.int(2020, 2026)}`, rng.int(1, 5)) };
  });
  const offers = rng.subset(OFFER_IDS, 0.6).map((id) => {
    const deleted = rng.chance(0.3);
    const clock = rng.int(0, 8);
    const deviceId = rng.pick(DEVICE_IDS);
    return deleted
      ? { id, clock, deviceId, deleted: true, body: null }
      : { id, clock, deviceId, deleted: false, body: makeOfferBody(rng.pick(CARD_IDS), `Offer ${id}`, rng.int(5, 25)) };
  });
  const recordedUses = rng.subset(USE_IDS, 0.6).map((id) => {
    const deleted = rng.chance(0.2);
    const clock = rng.int(0, 8);
    const deviceId = rng.pick(DEVICE_IDS);
    const amount = rng.int(100, 50000);
    return deleted
      ? { id, clock, deviceId, deleted: true, body: null }
      : {
          id,
          clock,
          deviceId,
          deleted: false,
          body: {
            recordedAtIso: rng.pick(TIMESTAMPS),
            cardId: rng.pick(CARD_IDS),
            cardName: `Card ${rng.int(1, 4)}`,
            category: rng.pick(CATS),
            amountMinor: amount,
            rewardLowerMinor: rng.chance(0.2) ? null : rng.int(0, 2000),
            rewardUpperMinor: rng.chance(0.2) ? null : rng.int(2000, 4000),
            baselineMinor: Math.floor((amount + 50) / 100),
          },
        };
  });
  return canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: rng.pick(TIMESTAMPS),
    origin,
    clock: rng.int(0, 10),
    records: { cards, offers, recordedUses },
  });
}

test('property: mergeSyncDocs is commutative, associative, and idempotent (200 cases)', () => {
  const runs = 200;
  const startSeed = 0x51a7c201;
  for (let i = 0; i < runs; i++) {
    const seed = i === 0 ? startSeed : (Math.imul(startSeed ^ i, 0x9e3779b1) + i * 0x85ebca6b) >>> 0;
    const rng = createRng(seed);
    const a = randomDoc(rng);
    const b = randomDoc(rng);
    const c = randomDoc(rng);

    // Idempotency
    assert.equal(serializeSyncDoc(mergeSyncDocs(a, a)), serializeSyncDoc(a), `idempotency failed at case ${i} (seed ${seed})`);
    // Commutativity
    assert.equal(serializeSyncDoc(mergeSyncDocs(a, b)), serializeSyncDoc(mergeSyncDocs(b, a)), `commutativity failed at case ${i} (seed ${seed})`);
    // Associativity
    const left = mergeSyncDocs(mergeSyncDocs(a, b), c);
    const right = mergeSyncDocs(a, mergeSyncDocs(b, c));
    assert.equal(serializeSyncDoc(left), serializeSyncDoc(right), `associativity failed at case ${i} (seed ${seed})`);
    // Validity of merged output
    validateSyncDoc(JSON.parse(serializeSyncDoc(left)));
  }
});

test('emoji Unicode scalar lengths match between sanitizeSyncText and validateSyncDoc', () => {
  const thirtyEmoji = '💳'.repeat(30); // 60 UTF-16 code units, 30 Unicode scalars
  const fortyEightEmoji = '💳'.repeat(48); // 96 UTF-16 code units, 48 Unicode scalars
  const fortyNineEmoji = '💳'.repeat(49); // 49 Unicode scalars -> must be rejected

  const sanitized = sanitizeSyncText(thirtyEmoji, 48, 'Card');
  assert.equal([...sanitized].length, 30);

  const doc = projectLocalWalletToSyncDoc({
    origin: { platform: 'chrome', deviceId: 'chrome-emoji-1' },
    exportedAt: T0,
    cards: [{
      id: 'c-emoji',
      nickname: thirtyEmoji,
      comparisonEnabled: true,
      rewardUnit: 'cash-percent',
      rateBasis: 'flat',
      flatRate: 2,
      rates: { Other: 2 },
    }],
    offers: [],
    recordedUses: [],
  });
  const validated = validateSyncDoc(JSON.parse(serializeSyncDoc(doc)));
  assert.equal(validated.records.cards[0]?.body?.nickname, thirtyEmoji);

  const doc48 = {
    ...validated,
    records: {
      ...validated.records,
      cards: [{ ...validated.records.cards[0]!, body: { ...validated.records.cards[0]!.body!, nickname: fortyEightEmoji } }],
    },
  };
  assert.equal(validateSyncDoc(doc48).records.cards[0]?.body?.nickname, fortyEightEmoji);

  const doc49 = {
    ...validated,
    records: {
      ...validated.records,
      cards: [{ ...validated.records.cards[0]!, body: { ...validated.records.cards[0]!.body!, nickname: fortyNineEmoji } }],
    },
  };
  assert.throws(
    () => validateSyncDoc(doc49),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'invalid-body',
  );
});

test('clock overflow guard rejects clocks above MAX_SYNC_CLOCK and prevents unsafe increments', () => {
  const empty = createEmptySyncDoc({ platform: 'chrome', deviceId: 'chrome-clk-1' }, T0);
  assert.throws(
    () => validateSyncDoc({ ...empty, clock: MAX_SYNC_CLOCK + 1 }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'invalid-shape',
  );
  assert.throws(
    () => validateSyncDoc({ ...empty, clock: Number.MAX_SAFE_INTEGER }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'invalid-shape',
  );
  assert.throws(
    () => validateSyncDoc({
      ...empty,
      records: {
        ...empty.records,
        cards: [{ id: 'c1', clock: MAX_SYNC_CLOCK + 1, deviceId: 'd1', deleted: false, body: makeCardBody('A') }],
      },
    }),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'invalid-record',
  );

  const maxedMeta = createEmptySyncMeta('chrome-clk-1');
  maxedMeta.localMaxClock = MAX_SYNC_CLOCK;
  assert.throws(
    () => applyLocalEdit(maxedMeta, 'cards', 'c1', makeCardBody('A'), 'chrome-clk-1'),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'invalid-record',
  );
  assert.throws(
    () => tombstoneRecord(maxedMeta, 'cards', 'c1', 'chrome-clk-1'),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'invalid-record',
  );
  assert.throws(
    () => tombstoneAllRecords({ ...empty, clock: MAX_SYNC_CLOCK }, 'chrome-clk-1'),
    (err: unknown) => err instanceof SyncDocValidationError && err.code === 'invalid-record',
  );
});

test('E2E roundtrip regression: Chrome edit 2->1, delete card, delete recordedUse -> export -> merge -> re-import', () => {
  // Start with iPhone state: card-1 (2%), card-2 (3%), use-1 ($50)
  const iosMeta0 = createEmptySyncMeta('ios-1');
  const step1 = applyLocalEdit(iosMeta0, 'cards', 'card-1', makeCardBody('Card One', 2), 'ios-1');
  const step2 = applyLocalEdit(step1.meta, 'cards', 'card-2', makeCardBody('Card Two', 3), 'ios-1');
  const step3 = applyLocalEdit(step2.meta, 'recordedUses', 'use-1', makeUseBody('card-1', 'Card One', 5000), 'ios-1');
  const iosDocV1: SyncDoc = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T0,
    origin: { platform: 'ios', deviceId: 'ios-1' },
    clock: step3.meta.localMaxClock,
    records: {
      cards: [step1.record, step2.record],
      offers: [],
      recordedUses: [step3.record],
    },
  });

  // Chrome imports iosDocV1, edits card-1 2->1, deletes card-2, deletes use-1
  let chromeMeta = createEmptySyncMeta('chrome-1');
  chromeMeta.knownRemoteMaxClock = iosDocV1.clock;
  chromeMeta.records.cards['card-1'] = { clock: step1.record.clock, deviceId: 'ios-1', deleted: false };
  chromeMeta.records.cards['card-2'] = { clock: step2.record.clock, deviceId: 'ios-1', deleted: false };
  chromeMeta.records.recordedUses['use-1'] = { clock: step3.record.clock, deviceId: 'ios-1', deleted: false };

  const editCard1 = applyLocalEdit(chromeMeta, 'cards', 'card-1', makeCardBody('Card One', 1), 'chrome-1');
  const delCard2 = tombstoneRecord<SyncCardBody>(editCard1.meta, 'cards', 'card-2', 'chrome-1');
  const delUse1 = tombstoneRecord<SyncRecordedUseBody>(delCard2.meta, 'recordedUses', 'use-1', 'chrome-1');

  const chromeExport: SyncDoc = canonicalizeSyncDoc({
    format: SYNC_DOC_FORMAT,
    schemaVersion: SYNC_DOC_SCHEMA_VERSION,
    exportedAt: T1,
    origin: { platform: 'chrome', deviceId: 'chrome-1' },
    clock: delUse1.meta.localMaxClock,
    records: {
      cards: [editCard1.record, delCard2.record],
      offers: [],
      recordedUses: [delUse1.record],
    },
  });

  // Merge on iPhone
  const mergedOnIos = mergeSyncDocs(iosDocV1, validateSyncDoc(JSON.parse(serializeSyncDoc(chromeExport))));
  assert.equal(mergedOnIos.records.cards.find((r) => r.id === 'card-1')?.body?.flatRate, 1);
  assert.equal(mergedOnIos.records.cards.find((r) => r.id === 'card-2')?.deleted, true);
  assert.equal(mergedOnIos.records.recordedUses.find((r) => r.id === 'use-1')?.deleted, true);

  // Re-import older iosDocV1: nothing reverts or resurrects
  const reimported = mergeSyncDocs(mergedOnIos, iosDocV1);
  assert.equal(reimported.records.cards.find((r) => r.id === 'card-1')?.body?.flatRate, 1);
  assert.equal(reimported.records.cards.find((r) => r.id === 'card-2')?.deleted, true);
  assert.equal(reimported.records.recordedUses.find((r) => r.id === 'use-1')?.deleted, true);
});
