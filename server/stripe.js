// Stripe Checkout with plain fetch and node:crypto, so the server needs no SDK (docs/design/2026-12-03-nina-preventivi.md,
// package C). Two things only: open a Checkout Session for one amount in euro, and check that a webhook call really
// comes from Stripe. Keys come from the caller (cfg.stripe); nothing here logs a key, a signature or a payload.
import crypto from 'node:crypto';
import { isObject } from './lib.js';

const SESSIONS_URL = 'https://api.stripe.com/v1/checkout/sessions';
const TOLERANCE_S = 5 * 60;                                       // Stripe's own default for webhook timestamps

export class StripeError extends Error {
  constructor(status, code) { super(`Stripe ${status}${code ? ` (${code})` : ''}`); this.name = 'StripeError'; this.status = status; this.code = code; }
}

/** Stripe's form encoding of nested values: { a: [{ b: 1 }] } -> a[0][b]=1. Empty values are left out. */
export function formOf(value, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || v === null || v === '') continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') formOf(v, key, out); else out.append(key, String(v));
  }
  return out;
}

/** The parts of a Stripe-Signature header: t=<seconds>,v1=<hex>,v1=<hex>,v0=… -> { t, v1: [hex] }. */
function signatureParts(header) {
  let t = null; const v1 = [];
  for (const part of String(header || '').split(',')) {
    const i = part.indexOf('='); if (i < 1) continue;
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === 't' && t === null && /^\d{1,12}$/.test(v)) t = Number(v);
    else if (k === 'v1' && /^[0-9a-f]{64}$/i.test(v)) v1.push(v.toLowerCase());
  }
  return { t, v1 };
}

export function createStripe({ secretKey = '', webhookSecret = '', fetchImpl = fetch, now = () => Date.now() } = {}) {
  return {
    configured: !!secretKey,
    webhookConfigured: !!webhookSecret,

    /**
     * One Checkout Session in payment mode for one line in euro. The same idempotencyKey gives back the same session
     * (Stripe keeps keys for at least 24 hours), so a double click does not open two payments. -> { id, url }.
     */
    async checkout({ amountCents, description, email, reference, successUrl, cancelUrl, metadata = {}, idempotencyKey }) {
      if (!secretKey) throw new StripeError(0, 'not_configured');
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new StripeError(0, 'bad_amount');
      const body = formOf({
        mode: 'payment',
        line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: amountCents, product_data: { name: String(description).slice(0, 250) } } }],
        customer_email: email, client_reference_id: reference, success_url: successUrl, cancel_url: cancelUrl, metadata,
      });
      const headers = { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded' };
      if (idempotencyKey) headers['Idempotency-Key'] = String(idempotencyKey).slice(0, 255);
      const r = await fetchImpl(SESSIONS_URL, { method: 'POST', headers, body: body.toString(), signal: AbortSignal.timeout(20_000) });
      const data = await r.json().catch(() => null);
      // Only Stripe's error code goes into the message: never the request, the key or the whole answer.
      if (!r.ok) throw new StripeError(r.status, typeof data?.error?.code === 'string' ? data.error.code.slice(0, 60) : typeof data?.error?.type === 'string' ? data.error.type.slice(0, 60) : '');
      if (typeof data?.id !== 'string' || !data.id || data.id.length > 255 || typeof data.url !== 'string' || !data.url.startsWith('https://'))
        throw new StripeError(r.status, 'bad_answer');
      return { id: data.id, url: data.url };
    },

    /**
     * The event of a webhook call, or null when the call cannot be trusted. The HMAC-SHA256 is computed on the bytes
     * exactly as received, before any parsing; the timestamp may be at most 5 minutes off, so an old call cannot be
     * replayed; every v1 signature is tried (Stripe sends two while a secret is being rolled).
     */
    verify(rawBody, signatureHeader) {
      if (!webhookSecret) return null;
      const { t, v1 } = signatureParts(signatureHeader);
      if (t === null || !v1.length || Math.abs(now() / 1000 - t) > TOLERANCE_S) return null;
      const raw = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ''), 'utf8');
      const expected = crypto.createHmac('sha256', webhookSecret).update(`${t}.`).update(raw).digest();
      if (!v1.some(sig => crypto.timingSafeEqual(Buffer.from(sig, 'hex'), expected))) return null;
      try { const event = JSON.parse(raw.toString('utf8')); return isObject(event) ? event : null; } catch { return null; }
    },
  };
}
