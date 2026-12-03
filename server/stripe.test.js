// Stripe without the SDK: the webhook signature check on the exact bytes, and the form that opens a Checkout Session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createStripe, StripeError } from './stripe.js';

const SECRET = 'whsec_test_only', T = 1_800_000_000;
const sign = (body, t = T, secret = SECRET) => crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
const stripe = (opts = {}) => createStripe({ secretKey: 'sk_test_only', webhookSecret: SECRET, now: () => T * 1000, ...opts });
const BODY = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed', data: { object: { id: 'cs_1', note: 'caffè' } } });

test('verify: a good signature gives the event, on the bytes as received', () => {
  const s = stripe();
  assert.equal(s.verify(Buffer.from(BODY), `t=${T},v1=${sign(BODY)}`).id, 'evt_1');
  assert.equal(s.verify(BODY, `t=${T},v1=${sign(BODY)},v0=abc`).data.object.note, 'caffè');
  assert.equal(stripe({ now: () => (T + 299) * 1000 }).verify(BODY, `t=${T},v1=${sign(BODY)}`).id, 'evt_1', 'inside 5 minutes');
});

test('verify: a wrong secret, a tampered body, an old timestamp or a junk header give null', () => {
  const s = stripe();
  assert.equal(s.verify(BODY, `t=${T},v1=${sign(BODY, T, 'whsec_other')}`), null);
  assert.equal(s.verify(BODY.replace('cs_1', 'cs_2'), `t=${T},v1=${sign(BODY)}`), null);
  assert.equal(s.verify(BODY + ' ', `t=${T},v1=${sign(BODY)}`), null, 'one byte more');
  assert.equal(stripe({ now: () => (T + 301) * 1000 }).verify(BODY, `t=${T},v1=${sign(BODY)}`), null, 'too old');
  assert.equal(stripe({ now: () => (T - 301) * 1000 }).verify(BODY, `t=${T},v1=${sign(BODY)}`), null, 'from the future');
  assert.equal(s.verify(BODY, `t=${T + 1},v1=${sign(BODY)}`), null, 'the timestamp is signed too');
  for (const h of [undefined, '', `v1=${sign(BODY)}`, `t=${T}`, `t=${T},v1=zz`, `t=${T},v0=${sign(BODY)}`]) assert.equal(s.verify(BODY, h), null, String(h));
  assert.equal(stripe({ webhookSecret: '' }).verify(BODY, `t=${T},v1=${sign(BODY)}`), null, 'no secret, no trust');
  assert.equal(s.verify('not json', `t=${T},v1=${sign('not json')}`), null);
});

test('verify: with several v1 signatures (a secret being rolled), one good one is enough', () => {
  const s = stripe();
  assert.equal(s.verify(BODY, `t=${T},v1=${sign(BODY, T, 'whsec_old')},v1=${sign(BODY)}`).id, 'evt_1');
  assert.equal(s.verify(BODY, `t=${T},v1=${sign(BODY, T, 'whsec_old')},v1=${sign(BODY, T, 'whsec_older')}`), null);
});

test('checkout: one form-encoded line in euro, the key as Bearer, the idempotency key; Stripe errors never carry the key', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, json: async () => ({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' }) }; };
  const out = await stripe({ fetchImpl }).checkout({ amountCents: 36600, description: 'Acconto 50% – Sito', email: 'c@example.com', reference: 'office1',
    successUrl: 'https://o.test/s/x?pagato=1', cancelUrl: 'https://o.test/s/x?pagato=0', metadata: { office: 'office1', kind: 'deposit' }, idempotencyKey: 'k-1' });
  assert.deepEqual(out, { id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
  assert.equal(seen.url, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(seen.init.headers.Authorization, 'Bearer sk_test_only'); assert.equal(seen.init.headers['Idempotency-Key'], 'k-1');
  assert.equal(seen.init.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(seen.init.body)), {
    mode: 'payment', 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'eur', 'line_items[0][price_data][unit_amount]': '36600',
    'line_items[0][price_data][product_data][name]': 'Acconto 50% – Sito', customer_email: 'c@example.com', client_reference_id: 'office1',
    success_url: 'https://o.test/s/x?pagato=1', cancel_url: 'https://o.test/s/x?pagato=0', 'metadata[office]': 'office1', 'metadata[kind]': 'deposit',
  });
  const failing = stripe({ fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 'parameter_invalid', message: 'secret stuff' } }) }) });
  await assert.rejects(failing.checkout({ amountCents: 100 }), e => e instanceof StripeError && e.status === 400 && !/sk_test|secret/.test(e.message));
  await assert.rejects(stripe({ secretKey: '' }).checkout({ amountCents: 100 }), StripeError);
  assert.equal(stripe({ secretKey: '' }).configured, false);
});
