import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AI_PROVENANCE_LABEL,
  CLASSIFIER_ROUTE,
  classifierRequestBody,
  classifyMerchant,
  createAnswerCache,
  isClassifiableHost,
  parseClassifierResponse,
  type AiAnswer,
  type FetchLike,
} from '../src/merchant-classifier';

const ORIGIN = 'https://classifier.example';
const VALID_RESPONSE = {
  category: 'Groceries',
  flags: ['multi-category-retailer'],
  provider: 'openai-decisions',
  model: 'gpt-6-luna',
  at: '2026-11-04T01:02:03Z',
  source: 'recorded',
};

type RecordedCall = { url: string; init: Parameters<FetchLike>[1] };

function makeFetch(body: unknown = VALID_RESPONSE, status = 200): { fetch: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    };
  };
  return { fetch, calls };
}

test('privacy egress contract: classifierRequestBody emits ONLY exact keys { purpose, domain, merchantConsent }', () => {
  const raw = classifierRequestBody('grocer.localhost');
  assert.equal(
    raw,
    '{"purpose":"public_merchant_category","domain":"grocer.localhost","merchantConsent":true}',
  );
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsed), ['purpose', 'domain', 'merchantConsent']);
  assert.deepEqual(parsed, {
    purpose: 'public_merchant_category',
    domain: 'grocer.localhost',
    merchantConsent: true,
  });

  // Never includes wallet, card, offer, amount, URL path/query, or cookie keys
  for (const forbidden of [
    'card', 'cards', 'cardId', 'cardName', 'nickname', 'wallet', 'offer', 'offers',
    'amount', 'total', 'url', 'path', 'query', 'cookie', 'cookies', 'authorization',
  ]) {
    assert.equal(Object.hasOwn(parsed, forbidden), false, `must never emit key ${forbidden}`);
  }
});

test('privacy egress contract: classifyMerchant enforces credentials omit, no-referrer, redirect error, and exact zero-wallet body', async () => {
  const { fetch, calls } = makeFetch();
  const result = await classifyMerchant({
    host: 'grocer.localhost',
    origins: [ORIGIN, 'https://secondary.example'],
    fetch,
    isCurrent: () => true,
    timeoutMs: 200,
  });

  assert.equal(result.kind, 'answer');
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.url, `${ORIGIN}${CLASSIFIER_ROUTE}`);
  assert.equal(call.init.method, 'POST');
  assert.deepEqual(call.init.headers, { 'Content-Type': 'application/json' });
  assert.equal(call.init.credentials, 'omit');
  assert.equal(call.init.cache, 'no-store');
  assert.equal(call.init.referrerPolicy, 'no-referrer');
  assert.equal(call.init.redirect, 'error');
  assert.equal(call.init.body, classifierRequestBody('grocer.localhost'));
  assert.deepEqual(Object.keys(JSON.parse(call.init.body)), ['purpose', 'domain', 'merchantConsent']);
  assert.match(AI_PROVENANCE_LABEL, /AI-inferred, not issuer MCC/);
});

test('privacy egress contract: refuses localhost, IP addresses, URLs, paths, queries, cookies/userinfo, and non-hostnames with zero fetch calls', async () => {
  const rejectedHosts: unknown[] = [
    '',
    'localhost',
    'LOCALHOST',
    '127.0.0.1',
    '10.0.0.1',
    '192.168.1.1',
    '::1',
    '[::1]',
    'shop.example:443',
    'https://shop.example',
    'http://shop.example/checkout',
    'shop.example/cart?amount=120&card=SYNTHETIC_CARD_A',
    'shop.example#SYNTHETIC_OFFER',
    'user:SYNTHETIC_COOKIE@shop.example',
    'shop .example',
    'Shop.Example',
    'www.com',
    'intranet',
    'shop.example.',
    'shop.ex4mple',
    null,
    undefined,
    123,
    { domain: 'shop.example' },
    ['shop.example'],
  ];

  for (const host of rejectedHosts) {
    assert.equal(isClassifiableHost(host), false, `isClassifiableHost must reject ${JSON.stringify(host)}`);
    const { fetch, calls } = makeFetch();
    const res = await classifyMerchant({
      host: host as string,
      origins: [ORIGIN],
      fetch,
      isCurrent: () => true,
      timeoutMs: 200,
    });
    assert.deepEqual(res, { kind: 'error', code: 'invalid-host' }, `classifyMerchant must reject ${JSON.stringify(host)}`);
    assert.equal(calls.length, 0, `must make zero fetch calls for ${JSON.stringify(host)}`);
  }
});

test('privacy egress contract: empty origins makes zero fetch calls and errors never expose server payload', async () => {
  const { fetch: noOriginFetch, calls } = makeFetch();
  const notConfigured = await classifyMerchant({
    host: 'grocer.localhost',
    origins: [],
    fetch: noOriginFetch,
    isCurrent: () => true,
  });
  assert.deepEqual(notConfigured, { kind: 'error', code: 'not-configured' });
  assert.equal(calls.length, 0);

  const { fetch: errFetch } = makeFetch({ error: 'SECRET_UPSTREAM_DETAILS' }, 500);
  const rejected = await classifyMerchant({
    host: 'grocer.localhost',
    origins: [ORIGIN],
    fetch: errFetch,
    isCurrent: () => true,
  });
  assert.deepEqual(rejected, { kind: 'error', code: 'rejected' });
  assert.equal(JSON.stringify(rejected).includes('SECRET_UPSTREAM_DETAILS'), false);
});

test('privacy egress contract: response parser and answer cache reject private or extra fields', async () => {
  assert.equal(
    parseClassifierResponse({ ...VALID_RESPONSE, cardId: 'SYNTHETIC_CARD_A' }, 'grocer.localhost'),
    undefined,
  );
  assert.equal(
    parseClassifierResponse({ ...VALID_RESPONSE, amount: 120 }, 'grocer.localhost'),
    undefined,
  );

  let stored: unknown = {
    'polluted.example': {
      host: 'polluted.example',
      category: 'Groceries',
      provider: 'openai-decisions',
      model: 'gpt-6-luna',
      at: '2026-11-04T01:02:03Z',
      source: 'recorded',
      walletCardId: 'SYNTHETIC_PRIVATE_CARD',
    },
  };
  const cache = createAnswerCache({
    read: async () => stored,
    write: async (v) => { stored = v; },
  });
  assert.equal(await cache.get('polluted.example'), undefined);

  const cleanAnswer: AiAnswer = {
    host: 'grocer.localhost',
    category: 'Groceries',
    provider: 'openai-decisions',
    model: 'gpt-6-luna',
    at: '2026-11-04T01:02:03Z',
    source: 'recorded',
  };
  await cache.put(cleanAnswer);
  assert.deepEqual(await cache.all(), [cleanAnswer]);
});

test('privacy egress contract: sensitive government, banking, brokerage, payment, and healthcare domains are hard-blocked with zero fetch calls', async () => {
  const blockedSensitiveHosts = [
    // Government & military TLDs
    'irs.gov',
    'www.irs.gov',
    'login.gov',
    'ssa.gov',
    'army.mil',
    'portal.navy.mil',
    // Major banking, issuer, brokerage, and payment auth domains
    'chase.com',
    'www.chase.com',
    'secure.chase.com',
    'travel.chase.com',
    'americanexpress.com',
    'global.americanexpress.com',
    'bankofamerica.com',
    'wellsfargo.com',
    'citi.com',
    'online.citi.com',
    'capitalone.com',
    'discover.com',
    'paypal.com',
    'www.paypal.com',
    'venmo.com',
    'fidelity.com',
    'schwab.com',
    'vanguard.com',
    // Healthcare & patient portals
    'mychart.org',
    'mychart.com',
    'mychart.hospital.org',
    'portal.mychart.health.edu',
    'kaiserpermanente.org',
    'healthy.kaiserpermanente.org',
    'cvshealth.com',
    'myuhc.com',
    'questdiagnostics.com',
    'labcorp.com',
  ];

  for (const host of blockedSensitiveHosts) {
    assert.equal(isClassifiableHost(host), false, `isClassifiableHost must block sensitive host ${host}`);
    const { fetch, calls } = makeFetch();
    const res = await classifyMerchant({
      host,
      origins: [ORIGIN],
      fetch,
      isCurrent: () => true,
      timeoutMs: 200,
    });
    assert.deepEqual(res, { kind: 'error', code: 'invalid-host' }, `classifyMerchant must refuse sensitive host ${host}`);
    assert.equal(calls.length, 0, `must make zero fetch calls for sensitive host ${host}`);
  }

  // Ordinary retail merchants (including lookalikes) must remain classifiable
  for (const allowed of ['nike.com', 'cvs.com', 'grocer.localhost', 'mychaseblog.example.com', 'notgov.com']) {
    assert.equal(isClassifiableHost(allowed), true, `ordinary merchant ${allowed} should remain classifiable`);
  }
});
