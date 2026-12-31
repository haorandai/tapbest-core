import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyCatalogFeedRotatingOverrides,
  createCardFromTemplate,
  MAX_HOT_OFFERS,
  MAX_MERCHANT_CATEGORY_OVERRIDES,
  MAX_ROTATING_OVERRIDES,
  parseCatalogFeedV1,
  resolveActiveHotOffers,
  validateCatalogFeedV1,
  type CatalogHotOfferV1,
} from 'tapbest-core/selection';

const VALID_FEED = {
  schemaVersion: 1,
  publishedAt: '2026-12-30T08:00:00.000Z',
  ttlHours: 24,
  rotatingOverrides: [
    {
      cardTemplateId: 'discover-it-cash-back',
      startsOn: '2027-01-01',
      endsOn: '2027-03-31',
      rate: 5,
      categories: ['Groceries'],
      label: 'Grocery Stores, Home Improvement Stores & Department Stores',
      capDollars: 1500,
    },
  ],
  hotOffers: [
    {
      id: 'offer-active',
      issuer: 'Chase',
      merchant: 'Chewy',
      merchantKey: 'chewy',
      summary: 'Spend $75, get $15 back',
      benefitType: 'fixed_back',
      benefitValue: 15,
      minSpend: 75,
      maxBenefit: 15,
      expiresOn: '2027-01-31',
      verifiedOn: '2026-12-30',
    },
    {
      id: 'offer-expired',
      issuer: 'Amex',
      merchant: 'OldShop',
      merchantKey: 'oldshop',
      summary: 'Spend $50, get $10 back',
      benefitType: 'fixed_back',
      benefitValue: 10,
      minSpend: 50,
      maxBenefit: 10,
      expiresOn: '2026-12-20',
      verifiedOn: '2026-12-01',
    },
  ],
  merchantCategoryOverrides: [
    { domainOrKey: 'wholefoodsmarket.com', category: 'Groceries' },
  ],
};

describe('CatalogFeedV1 validator & helpers', () => {
  it('parses a valid v1 feed, clamps ttlHours, and filters expired offers', () => {
    const feed = parseCatalogFeedV1(JSON.stringify(VALID_FEED), '2026-12-30');
    assert.ok(feed);
    assert.equal(feed.schemaVersion, 1);
    assert.equal(feed.ttlHours, 24);
    assert.equal(feed.hotOffers.length, 1);
    assert.equal(feed.hotOffers[0]!.id, 'offer-active');

    const clampedHigh = parseCatalogFeedV1({ ...VALID_FEED, ttlHours: 999 }, '2026-12-30');
    assert.equal(clampedHigh?.ttlHours, 168);
    const clampedLow = parseCatalogFeedV1({ ...VALID_FEED, ttlHours: -5 }, '2026-12-30');
    assert.equal(clampedLow?.ttlHours, 1);
    const defaulted = parseCatalogFeedV1({ ...VALID_FEED, ttlHours: undefined }, '2026-12-30');
    assert.equal(defaulted?.ttlHours, 12);
  });

  it('rejects malformed JSON, wrong schemaVersion, oversized arrays, bad rates, URL keys, and XSS/control chars', () => {
    assert.equal(validateCatalogFeedV1('{bad json').ok, false);
    assert.equal(validateCatalogFeedV1({ ...VALID_FEED, schemaVersion: 2 }).ok, false);
    assert.equal(validateCatalogFeedV1({ ...VALID_FEED, schemaVersion: '1' }).ok, false);
    assert.equal(validateCatalogFeedV1({ ...VALID_FEED, url: 'https://evil.example' }).ok, false);
    assert.equal(validateCatalogFeedV1({ ...VALID_FEED, ttlHours: Number.NaN }).ok, false);

    // Oversized arrays
    assert.equal(validateCatalogFeedV1({
      ...VALID_FEED,
      rotatingOverrides: Array.from({ length: MAX_ROTATING_OVERRIDES + 1 }, () => VALID_FEED.rotatingOverrides[0]),
    }).ok, false);
    assert.equal(validateCatalogFeedV1({
      ...VALID_FEED,
      hotOffers: Array.from({ length: MAX_HOT_OFFERS + 1 }, (_, i) => ({ ...VALID_FEED.hotOffers[0], id: `o-${i}` })),
    }).ok, false);
    assert.equal(validateCatalogFeedV1({
      ...VALID_FEED,
      merchantCategoryOverrides: Array.from({ length: MAX_MERCHANT_CATEGORY_OVERRIDES + 1 }, () => VALID_FEED.merchantCategoryOverrides[0]),
    }).ok, false);

    // Bad rates & dates
    for (const badRate of [-1, 0, 21, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(validateCatalogFeedV1({
        ...VALID_FEED,
        rotatingOverrides: [{ ...VALID_FEED.rotatingOverrides[0], rate: badRate }],
      }).ok, false);
    }
    assert.equal(validateCatalogFeedV1({
      ...VALID_FEED,
      rotatingOverrides: [{ ...VALID_FEED.rotatingOverrides[0], startsOn: '2027-04-01', endsOn: '2027-03-01' }],
    }).ok, false);

    // Forbidden executable/URL field on hotOffer
    assert.equal(validateCatalogFeedV1({
      ...VALID_FEED,
      hotOffers: [{ ...VALID_FEED.hotOffers[0], actionUrl: 'https://evil.example' }],
    }).ok, false);

    // XSS & control chars
    assert.equal(validateCatalogFeedV1({
      ...VALID_FEED,
      rotatingOverrides: [{ ...VALID_FEED.rotatingOverrides[0], label: '<script>alert(1)</script>' }],
    }).ok, false);
    assert.equal(validateCatalogFeedV1({
      ...VALID_FEED,
      hotOffers: [{ ...VALID_FEED.hotOffers[0], summary: 'javascript:alert(1)' }],
    }).ok, false);
    assert.equal(validateCatalogFeedV1({
      ...VALID_FEED,
      hotOffers: [{ ...VALID_FEED.hotOffers[0], summary: 'Bad\x00summary' }],
    }).ok, false);
  });

  it('applies rotating overrides safely and merges hot offers over bundled defaults', () => {
    const discover = createCardFromTemplate('discover-it-cash-back', '2027-01-10');
    const cfu = createCardFromTemplate('chase-freedom-unlimited', '2027-01-10');
    const activatedDiscover = {
      ...discover,
      rotatingBonus: { ...discover.rotatingBonus!, activated: true, categoryVerified: false },
    };
    const feed = parseCatalogFeedV1({
      ...VALID_FEED,
      rotatingOverrides: [{
        ...VALID_FEED.rotatingOverrides[0],
        rate: 5,
        categories: ['Groceries', 'Dining'],
      }],
    }, '2027-01-10')!;

    // Preserves activated flag for same window and never touches non-matching cards
    const updated = applyCatalogFeedRotatingOverrides([activatedDiscover, cfu], feed, '2027-01-10');
    assert.deepEqual(updated[0]!.rotatingBonus?.categories, ['Groceries', 'Dining']);
    assert.equal(updated[0]!.rotatingBonus?.activated, true);
    assert.equal(updated[1]!.id, cfu.id);

    // Graceful fallback on null feed
    assert.deepEqual(applyCatalogFeedRotatingOverrides([discover], null, '2027-01-10'), [discover]);

    // Does not overwrite user-verified rotating bonus
    const verified = {
      ...discover,
      rotatingBonus: { ...discover.rotatingBonus!, categories: ['Gas' as const], categoryVerified: true },
    };
    const kept = applyCatalogFeedRotatingOverrides([verified as typeof discover], feed, '2027-01-10');
    assert.deepEqual(kept[0]!.rotatingBonus?.categories, ['Gas']);

    // resolveActiveHotOffers prefers feed on duplicate id and filters expired
    const bundled: CatalogHotOfferV1[] = [
      { ...VALID_FEED.hotOffers[0], benefitType: 'fixed_back' as const, benefitValue: 5, summary: 'Bundled old summary' },
      { ...VALID_FEED.hotOffers[0], benefitType: 'fixed_back' as const, id: 'bundled-only', summary: 'Bundled active' },
      { ...VALID_FEED.hotOffers[1], benefitType: 'percent_back' as const, id: 'bundled-expired', expiresOn: '2026-12-01' },
    ];
    const resolved = resolveActiveHotOffers(bundled, feed, '2027-01-10');
    assert.deepEqual(resolved.map((o) => o.id), ['offer-active', 'bundled-only']);
    assert.equal(resolved[0]!.benefitValue, 15);
  });
});
