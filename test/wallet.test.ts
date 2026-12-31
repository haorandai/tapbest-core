import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isCard, parseWalletStore } from '../src/index';

const baseCard = { id: 'card-1', nickname: 'Cash Card', rates: { Dining: 3 } };

describe('wallet source URL validation (IMP-12a)', () => {
  it('accepts valid https:// source URLs', () => {
    const valid = { ...baseCard, source: { issuer: 'Example Bank', url: 'https://example.com/terms', checkedAt: '2026-11-04' } };
    assert.equal(isCard(valid), true);
    assert.deepEqual(parseWalletStore({ cards: [valid], offers: [] }), { cards: [valid], offers: [] });
  });

  it('rejects javascript:, data:, file:, http://, and malformed source URLs', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'http://example.com/terms',
      'HTTPS://example.com/terms',
      'https://',
      'not-a-url',
      '',
    ]) {
      const bad = { ...baseCard, source: { issuer: 'Example Bank', url, checkedAt: '2026-11-04' } };
      assert.equal(isCard(bad), false, `expected isCard to reject ${url}`);
      assert.throws(() => parseWalletStore({ cards: [bad], offers: [] }), /^Error: Saved wallet could not be read\.$/, url);
    }
  });
});

describe('wallet centsPerPoint validation (IMP-10)', () => {
  it('accepts finite positive centsPerPoint within 0.1..20 with up to 2 decimals', () => {
    for (const cpp of [0.1, 0.5, 1, 1.25, 1.5, 2, 10.75, 20]) {
      const valid = { ...baseCard, rewardUnit: 'points', centsPerPoint: cpp };
      assert.equal(isCard(valid), true, `expected isCard to accept centsPerPoint=${cpp}`);
      assert.deepEqual(parseWalletStore({ cards: [valid], offers: [] }), { cards: [valid], offers: [] });
    }
  });

  it('rejects out-of-range, non-finite, over-precise, or non-numeric centsPerPoint', () => {
    for (const cpp of [0, 0.05, -1, 20.01, 25, Number.NaN, Number.POSITIVE_INFINITY, 1.234, '1.5', null]) {
      const bad = { ...baseCard, rewardUnit: 'points', centsPerPoint: cpp };
      assert.equal(isCard(bad), false, `expected isCard to reject centsPerPoint=${String(cpp)}`);
      assert.throws(() => parseWalletStore({ cards: [bad], offers: [] }), /^Error: Saved wallet could not be read\.$/, String(cpp));
    }
  });
});
