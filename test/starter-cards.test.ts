import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cashPurchaseBinding,
  createCardFromTemplate,
  earnRateFor,
  isCard,
  parseWalletStore,
  quarterBounds,
  rankInstantCards,
  rateReviewIsCurrent,
  selectCashCards,
  STARTER_CARD_TEMPLATES,
  STARTER_TEMPLATE_BASELINE_CHECKED_ON,
  type CashSelectionInput,
} from '../src/selection';

describe('STARTER_CARD_TEMPLATES and createCardFromTemplate (IMP-15)', () => {
  it('provides 20 valid popular US starter card templates across major issuers', () => {
    assert.equal(STARTER_CARD_TEMPLATES.length, 20);
    const ids = new Set(STARTER_CARD_TEMPLATES.map((t) => t.id));
    assert.equal(ids.size, 20, 'all template IDs must be unique');
    const issuers = new Set(STARTER_CARD_TEMPLATES.map((t) => t.issuer));
    assert.ok(issuers.size >= 7, `expected major issuers, got ${[...issuers].join(', ')}`);

    for (const tpl of STARTER_CARD_TEMPLATES) {
      assert.ok(tpl.nickname.length > 0 && tpl.nickname.length <= 48, `nickname length invalid: ${tpl.nickname}`);
      assert.ok(tpl.sourceUrl.startsWith('https://'), `non-https URL on ${tpl.id}: ${tpl.sourceUrl}`);
      assert.ok(tpl.rewardUnit === 'cash-percent' || tpl.rewardUnit === 'points');
      if (tpl.rewardUnit === 'points') {
        assert.ok(typeof tpl.centsPerPoint === 'number' && tpl.centsPerPoint >= 0.1 && tpl.centsPerPoint <= 20, `missing/bad cpp on ${tpl.id}`);
      }
    }

    // Must include rotating bonus templates (Chase Freedom Flex, Discover it Cash Back) and PayPal Cashback Mastercard
    assert.ok(STARTER_CARD_TEMPLATES.find((t) => t.id === 'chase-freedom-flex')?.rotatingBonus);
    assert.ok(STARTER_CARD_TEMPLATES.find((t) => t.id === 'discover-it-cash-back')?.rotatingBonus);
    assert.equal(STARTER_CARD_TEMPLATES.find((t) => t.id === 'paypal-cashback-mastercard')?.paypalFlatRate, 3);
  });

  it('encodes verified 2026 official issuer earn structures for the 5 flagship starter cards', () => {
    const byId = new Map(STARTER_CARD_TEMPLATES.map((t) => [t.id, t]));

    const csr = byId.get('chase-sapphire-reserve')!;
    assert.equal(csr.rates['Chase Travel'], 8);
    assert.equal(csr.rates.Travel, 4);
    assert.equal(csr.rates.Dining, 3);
    assert.equal(csr.rates.Other, 1);
    assert.match(csr.note ?? '', /8x Chase Travel.*4x direct flights\/hotels.*1x/i);

    const bcp = byId.get('amex-blue-cash-preferred')!;
    assert.equal(bcp.rates.Groceries, 6);
    assert.equal(bcp.rates.Gas, 3);
    assert.equal(bcp.rates.Travel, 1, 'BCP earns 3% only on transit, not flights/hotels');
    assert.equal(bcp.rates.Other, 1);
    assert.match(bcp.note ?? '', /\$6k\/yr.*streaming.*transit/i);

    const bilt = byId.get('bilt-mastercard')!;
    assert.equal(bilt.nickname, 'Bilt Obsidian (2.0)');
    assert.equal(bilt.sourceUrl, 'https://www.bilt.com/card');
    assert.equal(bilt.rates.Dining, 3);
    assert.equal(bilt.rates.Travel, 2);
    assert.equal(bilt.rates.Other, 1);
    assert.match(bilt.note ?? '', /Bilt 2\.0 Obsidian.*Blue.*Palladium/i);

    const prime = byId.get('amazon-prime-visa')!;
    assert.equal(prime.rates['Chase Travel'], 5);
    assert.equal(prime.rates.Dining, 2);
    assert.equal(prime.rates.Gas, 2);
    assert.equal(prime.rates.Drugstores, 1, 'Prime Visa no longer earns 2% at drugstores');
    assert.equal(prime.rates.Groceries, 1, 'do not over-credit general groceries as 5%');
    assert.equal(prime.rates['Online shopping'], 1, 'do not over-credit non-Amazon online shopping as 5%');
    assert.match(prime.note ?? '', /Amazon\.com.*Whole Foods.*Chase Travel.*Prime/i);

    const csp = byId.get('chase-sapphire-preferred')!;
    assert.equal(csp.rates['Chase Travel'], 5);
    assert.equal(csp.rates.Dining, 3);
    assert.equal(csp.rates.Gas, 3);
    assert.equal(csp.rates.Travel, 2);
    assert.equal(csp.rates.Other, 1);
    assert.match(csp.note ?? '', /5x Chase Travel.*gas\/EV/i);

    assert.match(byId.get('citi-custom-cash')?.note ?? '', /Closed to new applicants.*May 2026.*5%.*\$500\/cycle/i);
    assert.match(byId.get('amex-gold')?.note ?? '', /4x dining \(\$50k\/yr\).*4x US supermarkets \(\$25k\/yr\).*5x prepaid Amex Travel hotels/i);
    assert.match(byId.get('amex-platinum')?.note ?? '', /5x flights direct\/Amex Travel.*\$500k\/yr.*prepaid Amex Travel hotels/i);
    assert.match(byId.get('apple-card')?.note ?? '', /3% at Apple \(direct or Apple Pay\) & select partners via Apple Pay.*2% Apple Pay.*1% titanium card/i);
    assert.deepEqual(byId.get('apple-card')?.brandRates, [{ brandName: 'Apple', domains: ['apple.com', 'icloud.com'], rate: 3 }]);
    assert.ok(prime.brandRates?.[0]?.domains.includes('primevideo.com'), 'Prime Visa brandRates includes primevideo.com');
    assert.deepEqual(byId.get('discover-it-cash-back')?.rotatingBonus?.categories, ['Dining']);
    assert.deepEqual(byId.get('chase-freedom-flex')?.rotatingBonus?.categories, ['Groceries', 'Dining']);
  });

  it('#13: separates addedOn, template baseline checkedAt, and user confirmation (confirmed: false, categoryVerified: false)', () => {
    const today = '2026-11-15';
    const asOf = new Date(`${today}T12:00:00Z`);
    const created = STARTER_CARD_TEMPLATES.map((tpl) => createCardFromTemplate(tpl.id, today));

    assert.equal(new Set(created.map((c) => c.id)).size, created.length, 'generated IDs must be unique');
    const second = createCardFromTemplate(STARTER_CARD_TEMPLATES[0]!.id, today);
    assert.notEqual(second.id, created[0]!.id);

    for (const card of created) {
      assert.equal(isCard(card), true, `isCard failed for ${card.nickname}`);
      assert.equal(card.comparisonEnabled, true);
      assert.equal(card.addedOn, today, 'addedOn tracks when user added the template');
      assert.equal(card.source?.checkedAt, STARTER_TEMPLATE_BASELINE_CHECKED_ON, 'source.checkedAt keeps template baseline date, not fabricated todayIso');
      assert.equal(card.rateReview?.checkedOn, STARTER_TEMPLATE_BASELINE_CHECKED_ON, 'rateReview.checkedOn keeps template baseline date');
      assert.equal(card.rateReview?.confirmed, false, 'adding a template must NOT mark rates user-confirmed');
      assert.equal(rateReviewIsCurrent(card, asOf), false, `unconfirmed template ${card.nickname} must not pass rateReviewIsCurrent`);
      if (card.rotatingBonus) {
        assert.equal(card.rotatingBonus.startsAt, '2026-10-01');
        assert.equal(card.rotatingBonus.expiresAt, '2026-12-31');
        assert.equal(card.rotatingBonus.activated, false, 'rotating bonus starts unactivated until user confirms');
        assert.equal(card.rotatingBonus.categoryVerified, false, 'template rotating categories start unverified for the current quarter');
      }
    }

    assert.doesNotThrow(() => parseWalletStore({ cards: created, offers: [] }));

    // selectCashCards refuses to trust an unreviewed starter card against a confirmed card until user reviews/confirms rates
    const dc = createCardFromTemplate('citi-double-cash', today);
    const confirmedBase = {
      ...createCardFromTemplate('chase-freedom-unlimited', today),
      rateReview: { reference: 'https://creditcards.chase.com/cash-back-credit-cards/freedom/unlimited', checkedOn: today, confirmed: true },
    };
    const input: CashSelectionInput = {
      cards: [dc, confirmedBase],
      offers: [],
      purchase: {
        revision: 1, amount: '100', merchantHost: 'shop.example', paymentChannel: 'direct-online-card',
        category: 'Other', categoryConfirmed: true, qualifyingSpend: {},
        cardFacts: {
          [dc.id]: { accepted: 'yes', extraFee: '0' },
          [confirmedBase.id]: { accepted: 'yes', extraFee: '0' },
        },
      },
    };
    input.confirmation = { binding: cashPurchaseBinding(input), confirmedAt: asOf.toISOString() };
    const unreviewedRes = selectCashCards(input, asOf);
    assert.equal(unreviewedRes.status, 'needs-confirmation');
    const dcCand = unreviewedRes.candidates.find((c) => c.id === dc.id)!;
    assert.equal(dcCand.lowerMinor, 0);
    assert.equal(dcCand.upperMinor, null);
    assert.ok(dcCand.issues.some((i) => /Review the base rate source/i.test(i)));

    // Even after confirming base rates, an activated template rotating bonus with categoryVerified: false cannot claim guaranteed 5%
    const flex = createCardFromTemplate('chase-freedom-flex', today);
    const flexUnverifiedQuarter = {
      ...flex,
      rateReview: { reference: flex.rateReview!.reference, checkedOn: today, confirmed: true },
      rotatingBonus: { ...flex.rotatingBonus!, activated: true, capUsd: undefined }, // still categoryVerified: false
    };
    const flat2 = {
      ...dc,
      rateReview: { reference: dc.rateReview!.reference, checkedOn: today, confirmed: true },
    };
    const qInput: CashSelectionInput = {
      cards: [flexUnverifiedQuarter, flat2],
      offers: [],
      purchase: {
        revision: 1, amount: '100', merchantHost: 'grocer.example', paymentChannel: 'direct-online-card',
        category: 'Groceries', categoryConfirmed: true, qualifyingSpend: {},
        cardFacts: {
          [flexUnverifiedQuarter.id]: { accepted: 'yes', extraFee: '0' },
          [flat2.id]: { accepted: 'yes', extraFee: '0' },
        },
      },
    };
    qInput.confirmation = { binding: cashPurchaseBinding(qInput), confirmedAt: asOf.toISOString() };
    const qRes = selectCashCards(qInput, asOf);
    assert.equal(qRes.status, 'needs-confirmation', 'unverified template quarter categories must not silently declare rotating winner');
    const flexCand = qRes.candidates.find((c) => c.id === flexUnverifiedQuarter.id)!;
    assert.equal(flexCand.lowerMinor, 100, 'lower bound stays at base 1% when quarter categories are unverified');
    assert.equal(flexCand.upperMinor, 500, 'upper bound reflects potential 5%');
    assert.ok(flexCand.issues.some((i) => /verify.*quarter|rotating calendar/i.test(i)));
  });

  it('computes calendar quarter boundaries accurately across Q1-Q4 and rejects bad inputs', () => {
    assert.deepEqual(quarterBounds('2026-02-14'), { startsAt: '2026-01-01', expiresAt: '2026-03-31' });
    assert.deepEqual(quarterBounds('2026-05-01'), { startsAt: '2026-04-01', expiresAt: '2026-06-30' });
    assert.deepEqual(quarterBounds('2026-08-20'), { startsAt: '2026-07-01', expiresAt: '2026-09-30' });
    assert.deepEqual(quarterBounds('2026-12-31'), { startsAt: '2026-10-01', expiresAt: '2026-12-31' });
    assert.deepEqual(quarterBounds('2027-01-01'), { startsAt: '2027-01-01', expiresAt: '2027-03-31' });
    assert.deepEqual(quarterBounds('2027-04-01'), { startsAt: '2027-04-01', expiresAt: '2027-06-30' });
    assert.throws(() => createCardFromTemplate('nonexistent-card', '2026-11-15'), /Unknown starter card/);
    assert.throws(() => createCardFromTemplate('citi-double-cash', '2026-99-99'), /Invalid date/);
  });

  it('2027 quarter rollover: Q4 2026 on 2026-12-31, official Q1 2027 on 2027-01-01, and omitted on 2027-04-01+', () => {
    for (const templateId of ['chase-freedom-flex', 'discover-it-cash-back'] as const) {
      const tpl = STARTER_CARD_TEMPLATES.find((t) => t.id === templateId)!;
      assert.equal(tpl.rotatingBonus?.startsAt, '2026-10-01');
      assert.equal(tpl.rotatingBonus?.expiresAt, '2026-12-31');
      assert.equal(tpl.rotatingSchedules?.length, 2);
      const q1Schedule = tpl.rotatingSchedules![1]!;
      if (templateId === 'discover-it-cash-back') {
        assert.match(q1Schedule.label ?? '', /Grocery Stores.*Home Improvement Stores.*Department Stores/i);
        assert.match(tpl.note ?? '', /Grocery Stores.*Home Improvement Stores.*Department Stores/i);
      } else {
        assert.match(q1Schedule.label ?? '', /Grocery Stores.*Top Streaming Services.*Mar 14, 2027/i);
        assert.match(tpl.note ?? '', /Mar 14, 2027.*Grocery Stores.*Top Streaming Services/i);
      }

      // On the last day of Q4 2026 (2026-12-31), the Q4 rotating bonus window is attached (unactivated & unverified)
      const q4Card = createCardFromTemplate(templateId, '2026-12-31');
      assert.ok(q4Card.rotatingBonus, `${templateId} should include Q4 2026 rotating bonus on 2026-12-31`);
      assert.equal(q4Card.rotatingBonus.startsAt, '2026-10-01');
      assert.equal(q4Card.rotatingBonus.expiresAt, '2026-12-31');
      assert.equal(q4Card.rotatingBonus.activated, false);
      assert.equal(q4Card.rotatingBonus.categoryVerified, false);

      // Crossing into official Q1 2027 (2027-01-01 .. 2027-03-31): official Groceries 5% ($1,500 cap), unactivated
      const q1Card = createCardFromTemplate(templateId, '2027-01-01');
      assert.ok(q1Card.rotatingBonus, `${templateId} should include official Q1 2027 rotating bonus on 2027-01-01`);
      assert.deepEqual(q1Card.rotatingBonus.categories, ['Groceries']);
      assert.equal(q1Card.rotatingBonus.ratePercent, 5);
      assert.equal(q1Card.rotatingBonus.capUsd, 1500);
      assert.equal(q1Card.rotatingBonus.startsAt, '2027-01-01');
      assert.equal(q1Card.rotatingBonus.expiresAt, '2027-03-31');
      assert.equal(q1Card.rotatingBonus.activated, false);
      assert.equal(q1Card.rotatingBonus.categoryVerified, false);
      assert.equal(isCard(q1Card), true);

      // Crossing into unverified Q2 2027 (2027-04-01+): MUST still omit rotatingBonus
      const q2Card = createCardFromTemplate(templateId, '2027-04-01');
      assert.equal(
        q2Card.rotatingBonus,
        undefined,
        `${templateId} on 2027-04-01 must omit unverified Q2 2027 rotatingBonus`,
      );
      assert.equal(isCard(q2Card), true);
      assert.equal(q2Card.addedOn, '2027-04-01');
    }

    // On 2027-01-01: Freedom Flex Q1 2027 Groceries (unactivated) surfaces as challenger, while Q4 Gas/Online shopping do NOT
    const flexJan1 = createCardFromTemplate('chase-freedom-flex', '2027-01-01');
    const discoverJan1 = createCardFromTemplate('discover-it-cash-back', '2027-01-01');
    const cfuJan1 = createCardFromTemplate('chase-freedom-unlimited', '2027-01-01');

    assert.equal(earnRateFor(flexJan1, 'Groceries', '2027-01-01'), 1); // unactivated stays at base 1%
    assert.equal(earnRateFor(discoverJan1, 'Online shopping', '2027-01-01'), 1);

    const instantGroceries = rankInstantCards([flexJan1, cfuJan1], 'Groceries', '2027-01-01');
    assert.deepEqual(instantGroceries.winners.map((w) => w.card.id), [cfuJan1.id]);
    assert.equal(instantGroceries.unactivatedChallengers.length, 1, 'Q1 2027 Groceries 5% challenger appears');

    const instantOnline = rankInstantCards([discoverJan1, cfuJan1], 'Online shopping', '2027-01-01');
    assert.deepEqual(instantOnline.winners.map((w) => w.card.id), [cfuJan1.id]);
    assert.equal(instantOnline.unactivatedChallengers.length, 0, 'must not prompt Q1 2027 activation for stale Q4 Online shopping');

    // On 2027-04-01 (unverified Q2 2027): zero rotating bonus & zero challengers
    const flexApr1 = createCardFromTemplate('chase-freedom-flex', '2027-04-01');
    const cfuApr1 = createCardFromTemplate('chase-freedom-unlimited', '2027-04-01');
    const instantApr1 = rankInstantCards([flexApr1, cfuApr1], 'Groceries', '2027-04-01');
    assert.deepEqual(instantApr1.winners.map((w) => w.card.id), [cfuApr1.id]);
    assert.equal(instantApr1.unactivatedChallengers.length, 0);

    // Exact cash selection on 2027-04-01 with confirmed base rates: Freedom Flex stays at 1% ($1.00), CFU wins at 1.5% ($1.50)
    const asOfApr1 = new Date('2027-04-01T12:00:00Z');
    const confirmedFlex = {
      ...flexApr1,
      rateReview: { reference: flexApr1.rateReview!.reference, checkedOn: '2027-04-01', confirmed: true },
    };
    const confirmedCfu = {
      ...cfuApr1,
      rateReview: { reference: cfuApr1.rateReview!.reference, checkedOn: '2027-04-01', confirmed: true },
    };
    const apr1Input: CashSelectionInput = {
      cards: [confirmedFlex, confirmedCfu],
      offers: [],
      purchase: {
        revision: 1,
        amount: '100',
        merchantHost: 'grocer.example',
        paymentChannel: 'direct-online-card',
        category: 'Groceries',
        categoryConfirmed: true,
        qualifyingSpend: {},
        cardFacts: {
          [confirmedFlex.id]: { accepted: 'yes', extraFee: '0' },
          [confirmedCfu.id]: { accepted: 'yes', extraFee: '0' },
        },
      },
    };
    apr1Input.confirmation = { binding: cashPurchaseBinding(apr1Input), confirmedAt: asOfApr1.toISOString() };
    const apr1Res = selectCashCards(apr1Input, asOfApr1);
    assert.equal(apr1Res.status, 'recommend');
    assert.deepEqual(apr1Res.selectedIds, [confirmedCfu.id]);
    const flexCand = [...apr1Res.candidates, ...apr1Res.dominated.map((d) => d.candidate)].find((c) => c.id === confirmedFlex.id)!;
    assert.equal(flexCand.lowerMinor, 100);
    assert.equal(flexCand.upperMinor, 100);

    // Existing card created on 2026-12-31 with activated Q4 bonus also cleanly expires on 2027-01-01
    const flexDec31 = createCardFromTemplate('chase-freedom-flex', '2026-12-31');
    const flexDec31Active = { ...flexDec31, rotatingBonus: { ...flexDec31.rotatingBonus!, activated: true, categoryVerified: true } };
    assert.equal(earnRateFor(flexDec31Active, 'Groceries', '2026-12-31'), 5);
    assert.equal(earnRateFor(flexDec31Active, 'Groceries', '2027-01-01'), 1);
    assert.equal(earnRateFor(flexDec31Active, 'Groceries', '2027-04-01'), 1);
  });
});
