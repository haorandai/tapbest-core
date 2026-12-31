import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isCalendarDate, MAX_MONEY_MINOR, rewardMinor, toMoneyMinor, toRateBps } from '../src/index';

describe('upstream decision safeguards adapted for USD', () => {
  it('parses cents without binary floating-point truncation', () => {
    assert.equal(toMoneyMinor(0.29), 29);
    assert.equal(toMoneyMinor('120.00'), 12_000);
    assert.equal(toMoneyMinor('0'), 0);
    assert.equal(toMoneyMinor('999999.99'), MAX_MONEY_MINOR);
    assert.equal(rewardMinor(29, 10_000), 29);
  });

  it('rejects unsafe, fractional-cent and nondecimal input instead of guessing', () => {
    for (const value of ['', ' ', '-1', '1e2', '$120', '1,200', '1.001', '1000000', NaN, Infinity, null, {}, true]) {
      assert.equal(toMoneyMinor(value), null, String(value));
    }
  });

  it('uses bounded basis points and conservative whole-cent percentage math', () => {
    assert.equal(toRateBps(1.5), 150);
    assert.equal(toRateBps('1.01'), 101);
    assert.equal(toRateBps(0), 0);
    assert.equal(toRateBps(100), 10_000);
    assert.equal(toRateBps(100.01), null);
    assert.equal(toRateBps(1.001), null);
    assert.equal(rewardMinor(12_000, 150), 180);
    assert.equal(rewardMinor(101, 150), 1);
    for (const pair of [[-1, 150], [0.5, 150], [100, 150.5], [MAX_MONEY_MINOR + 1, 150], [100, 10_001]]) {
      assert.throws(() => rewardMinor(pair[0]!, pair[1]!));
    }
  });

  it('round-trips calendar dates so rollover dates do not become valid terms', () => {
    assert.equal(isCalendarDate('2028-02-29'), true);
    assert.equal(isCalendarDate('2026-10-30'), true);
    for (const date of ['2026-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '10/30/2026', '2026-10-30T12:00:00Z', '']) {
      assert.equal(isCalendarDate(date), false, date);
    }
  });
});
