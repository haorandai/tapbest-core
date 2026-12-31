import assert from 'node:assert/strict';
import test from 'node:test';
import { compactText, daysBetween, descriptorHead, formatUsd, hasExactKeys, isPayPalDescriptor, lineDuplicateKey, stripPayPalPrefix, withinDays } from '../src/index';

// The helpers every ledger file shares. Expected values are written by hand.
test('formatUsd: integer cents as dollars, with thousands separators and a leading minus', () => {
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(5), '$0.05');
  assert.equal(formatUsd(360), '$3.60');
  assert.equal(formatUsd(99999), '$999.99');
  assert.equal(formatUsd(123450), '$1,234.50');
  assert.equal(formatUsd(100000000), '$1,000,000.00');
  assert.equal(formatUsd(-360), '-$3.60');
  assert.equal(formatUsd(-5), '-$0.05');
});

test('withinDays: the later date is 0 to max days after the earlier one, both ends included, across month and year ends', () => {
  assert.equal(daysBetween('2026-10-01', '2026-10-08'), 7);
  assert.equal(withinDays('2026-10-01', '2026-10-01', 7), true);
  assert.equal(withinDays('2026-10-01', '2026-10-08', 7), true);
  assert.equal(withinDays('2026-10-01', '2026-10-09', 7), false);
  assert.equal(withinDays('2026-10-02', '2026-10-01', 7), false, 'a date before the start is outside the window');
  assert.equal(withinDays('2026-10-28', '2026-11-04', 7), true);
  assert.equal(withinDays('2026-12-28', '2027-01-04', 7), true);
  assert.equal(withinDays('2026-02-28', '2026-03-01', 1), true, '2026 is not a leap year');
});

test('statement text helpers: letters before the store number, the PAYPAL * prefix, and the key two exports of one line share', () => {
  assert.equal(compactText('Demo-Market #12'), 'demomarket12');
  assert.equal(descriptorHead('DEMO MARKET #12'), 'demomarket');
  assert.equal(descriptorHead('PAYPAL *DMHRDWRE 4029357733'), 'paypaldmhrdwre');
  assert.equal(isPayPalDescriptor('PAYPAL *DMHRDWRE 4029357733'), true);
  assert.equal(isPayPalDescriptor('  paypal * Shop'), true);
  assert.equal(isPayPalDescriptor('PAYPAL'), false);
  assert.equal(isPayPalDescriptor('DEMO MARKET'), false);
  assert.equal(stripPayPalPrefix('PAYPAL *DMHRDWRE 4029357733'), 'DMHRDWRE 4029357733');
  assert.equal(stripPayPalPrefix('DEMO MARKET #12'), 'DEMO MARKET #12');
  const line = (descriptor: string, amountMinor = 2500) => lineDuplicateKey({ postedDate: '2026-10-17', amountMinor, descriptor });
  assert.equal(line('DEMO MARKET #12'), '2026-10-17|2500|demomarket');
  assert.equal(line('Demo Market 0042'), line('DEMO MARKET #12'));
  assert.notEqual(line('DEMO MARKET #12', 2501), line('DEMO MARKET #12'));
  assert.equal(line('12345 STORE'), '2026-10-17|2500|12345store', 'a descriptor with no letters before its number falls back to all of its letters and digits');
});

test('hasExactKeys: a plain object with exactly these keys and no others', () => {
  assert.equal(hasExactKeys({ a: 1, b: 2 }, ['a', 'b']), true);
  assert.equal(hasExactKeys({ a: 1 }, ['a', 'b']), false);
  assert.equal(hasExactKeys({ a: 1, b: 2, c: 3 }, ['a', 'b']), false);
  assert.equal(hasExactKeys({ a: 1, c: 3 }, ['a', 'b']), false);
  for (const not of [null, undefined, [], 'ab', 3]) assert.equal(hasExactKeys(not, ['a']), false);
});
