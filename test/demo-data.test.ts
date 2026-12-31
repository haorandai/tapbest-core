import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CATEGORIES, categoryLabel, demoData } from '../src/index';

const REAL_BRANDS = /\b(chase|freedom|field notes|costco|walmart|nike)\b/i;

describe('seeded demo wallet', () => {
  it('is version 3 and names no real issuer, card, store or issuer URL', () => {
    assert.equal(demoData.demoVersion, 3);
    assert.doesNotMatch(JSON.stringify(demoData).replaceAll('"Chase Travel"', ''), REAL_BRANDS, 'only the stored category key may keep the old name');
    assert(demoData.cards.every((card) => card.source === undefined), 'no issuer links on invented cards');
  });
  it('keeps the card ids, so saved references and offers still resolve', () => {
    assert.deepEqual(demoData.cards.map((card) => card.id), ['card-cedar', 'card-flex', 'card-field']);
    assert(demoData.cards.every((card) => card.demo === true));
  });
});

describe('categoryLabel', () => {
  it('shows a neutral name for the issuer-portal category and leaves the stored key alone', () => {
    assert.equal(categoryLabel('Chase Travel'), 'Issuer travel portal');
    assert(CATEGORIES.includes('Chase Travel'));
  });
  it('is the identity for every other category and never shows a brand', () => {
    for (const category of CATEGORIES.filter((c) => c !== 'Chase Travel')) assert.equal(categoryLabel(category), category);
    assert(CATEGORIES.every((category) => !REAL_BRANDS.test(categoryLabel(category))));
  });
});
