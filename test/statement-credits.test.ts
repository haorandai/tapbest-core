import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  STATEMENT_CREDITS_CATALOG,
  createCardFromTemplate,
  evaluateWalletStatementCredits,
  getCreditPeriodKey,
  getDaysRemainingInPeriod,
  statementCreditUsageKey,
  type Card,
} from '../src/selection';
import { createCardFromAnyTemplate, getAllCardTemplates } from '../src/extended-cards';

describe('Statement Credits catalog & expiration engine', () => {
  it('cross-references every credit cleanly to the 90-card catalog with valid unique entries', () => {
    const templateIds = new Set(getAllCardTemplates().map((t) => t.id));
    const seenIds = new Set<string>();

    assert.ok(STATEMENT_CREDITS_CATALOG.length >= 115, `expected >=115 credits, got ${STATEMENT_CREDITS_CATALOG.length}`);
    for (const credit of STATEMENT_CREDITS_CATALOG) {
      assert.equal(seenIds.has(credit.id), false, `duplicate credit id: ${credit.id}`);
      seenIds.add(credit.id);
      assert.equal(templateIds.has(credit.templateId), true, `unknown templateId: ${credit.templateId}`);
      assert.ok(credit.name.trim().length > 0, `empty name for ${credit.id}`);
      assert.ok(Number.isFinite(credit.amountUsd) && credit.amountUsd > 0, `invalid amountUsd for ${credit.id}`);
      assert.ok(['monthly', 'quarterly', 'semiannual', 'annual'].includes(credit.cadence));
      for (const domain of credit.merchantDomains) {
        assert.equal(domain, domain.trim().toLowerCase(), `non-normalized domain ${domain} in ${credit.id}`);
        assert.equal(domain.startsWith('www.'), false, `domain should exclude www.: ${domain}`);
      }
    }
  });

  it('computes exact period keys for monthly, quarterly, semiannual, annual, and invalid dates', () => {
    assert.equal(getCreditPeriodKey('monthly', '2026-12-24'), '2026-12');
    assert.equal(getCreditPeriodKey('monthly', '2026-01-05'), '2026-01');
    assert.equal(getCreditPeriodKey('quarterly', '2026-02-10'), '2026-Q1');
    assert.equal(getCreditPeriodKey('quarterly', '2026-05-10'), '2026-Q2');
    assert.equal(getCreditPeriodKey('quarterly', '2026-08-10'), '2026-Q3');
    assert.equal(getCreditPeriodKey('quarterly', '2026-12-24'), '2026-Q4');
    assert.equal(getCreditPeriodKey('semiannual', '2026-06-30'), '2026-H1');
    assert.equal(getCreditPeriodKey('semiannual', '2026-07-01'), '2026-H2');
    assert.equal(getCreditPeriodKey('annual', '2026-12-24'), '2026');
    assert.equal(getCreditPeriodKey('monthly', 'not-a-date'), '');
  });

  it('computes exact UTC calendar days remaining including leap years and Dec 31', () => {
    assert.equal(getDaysRemainingInPeriod('monthly', '2026-12-24'), 7);
    assert.equal(getDaysRemainingInPeriod('quarterly', '2026-12-24'), 7);
    assert.equal(getDaysRemainingInPeriod('semiannual', '2026-12-24'), 7);
    assert.equal(getDaysRemainingInPeriod('annual', '2026-12-24'), 7);
    assert.equal(getDaysRemainingInPeriod('monthly', '2026-12-31'), 0);
    assert.equal(getDaysRemainingInPeriod('monthly', '2024-02-20'), 9); // leap year
    assert.equal(getDaysRemainingInPeriod('monthly', '2025-02-20'), 8); // non-leap year
    assert.equal(getDaysRemainingInPeriod('quarterly', '2026-03-01'), 30);
    assert.equal(getDaysRemainingInPeriod('semiannual', '2026-06-20'), 10);
    assert.equal(getDaysRemainingInPeriod('annual', '2026-12-20'), 11);
    assert.equal(getDaysRemainingInPeriod('monthly', '2025-02-29'), 0); // invalid date
  });

  it('evaluates wallet statement credits with site matching, usage toggles, sorting, and exact payback totals', () => {
    const gold = createCardFromTemplate('amex-gold', '2026-12-24');
    const plat = createCardFromTemplate('amex-platinum', '2026-12-24');
    const usedKey = statementCreditUsageKey(gold.id, 'amex-gold:uber-monthly', '2026-12');

    const summary = evaluateWalletStatementCredits([gold, plat], { [usedKey]: true }, '2026-12-24', 'www.ubereats.com');
    // Amex Gold annual: $10*12 + $10*12 + $7*12 + $50*2 = $424
    // Amex Platinum annual: $15*12 + $20 + $20*12 + $50*2 + $200 + $200 + $199 + $12.95*12 + $300 = $1,594.40
    assert.equal(summary.totalAnnualPotentialUsd, 2018.4);
    assert.equal(summary.usedThisPeriodUsd, 10);
    // Period sum: Gold (10+10+7+50 = 77) + Plat (15+20+20+50+200+200+199+12.95+300 = 1016.95) = 1093.95; minus used $10 = 1083.95
    assert.equal(summary.remainingThisPeriodUsd, 1083.95);
    assert.equal(summary.expiringSoonCount, 12); // 13 total credits, 1 marked used, all 12 remaining expire in 7 days (<=10)
    assert.equal(summary.matchingSiteCredits.length, 3); // Gold Uber, Plat Uber, Plat Uber Dec Bonus

    // Matching unused site credits appear first, then matching used credit
    assert.equal(summary.items[0]!.matchesCurrentSite, true);
    assert.equal(summary.items[0]!.used, false);
    assert.equal(summary.items[1]!.matchesCurrentSite, true);
    assert.equal(summary.items[1]!.used, false);
    assert.equal(summary.items[2]!.credit.id, 'amex-gold:uber-monthly');
    assert.equal(summary.items[2]!.used, true);
    assert.equal(summary.items[2]!.expiringSoon, false);
  });

  it('supports legacy wallets without templateId, isolates demo/disabled cards, and handles duplicate held cards cleanly', () => {
    const legacyGold: Card = {
      id: 'legacy-1',
      nickname: 'American Express Gold Card',
      rates: { Dining: 4, Groceries: 4, Other: 1 },
      comparisonEnabled: true,
      rewardUnit: 'points',
      centsPerPoint: 1.5,
    };
    const demoPlat: Card = { ...createCardFromTemplate('amex-platinum', '2026-12-24'), demo: true };
    const disabledAspire: Card = { ...createCardFromAnyTemplate('hilton-honors-american-express-aspire-card', '2026-12-24'), comparisonEnabled: false };
    const noFeeCard = createCardFromTemplate('citi-double-cash', '2026-12-24');

    const res = evaluateWalletStatementCredits([legacyGold, demoPlat, disabledAspire, noFeeCard], {}, '2026-06-15');
    assert.equal(res.items.length, 4);
    assert.equal(res.totalAnnualPotentialUsd, 424);
    assert.equal(res.expiringSoonCount, 0); // June 15 -> 15 days left (>10)

    // Duplicate cards maintain independent checkoffs
    const goldA: Card = { ...legacyGold, id: 'gold-a' };
    const goldB: Card = { ...legacyGold, id: 'gold-b' };
    const keyA = statementCreditUsageKey('gold-a', 'amex-gold:dunkin-monthly', '2026-12');
    const dup = evaluateWalletStatementCredits([goldA, goldB], { [keyA]: true }, '2026-12-24');
    assert.equal(dup.items.length, 8);
    assert.equal(dup.usedThisPeriodUsd, 7);
    assert.equal(dup.remainingThisPeriodUsd, 147);
  });
});
