// Payments through the real routes, with a fake fetch that plays OpenRouter and Stripe (told apart by the URL):
// the deposit from /pay to the signed webhook to the work, replays, wrong amounts and signatures, the balance,
// the admin's "received by hand", and the key of every new route.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from './db.js';
import { loadTeam } from './tenants.js';
import { createApp } from './server.js';
import { config } from './config.js';

const quiet = { log() {}, error() {}, warn() {} };
const WHSEC = 'whsec_fake_for_tests', ADMIN = { Authorization: 'Bearer admin-secret' };
const CLIENT = 'mario@example.com';
let app, base, db, sent = [], stripeCalls = [], plain;
let mailDown = false;                       // true: the mail server refuses every mail

const SERVICES = [{ id: 'siti', nome: 'Siti', sommario: 'Siti chiari.', voci: [{ codice: 'design', nome: 'Design', prezzo_cents: 60000, unita: 'progetto', ore: 10, compreso: 'Bozze e mockup.' }] }];
// The pipeline's JSON steps, as in server.test.js: one phase, one item of 600 € (total 732 €, deposit 366 €).
function stepAnswer(body) {
  const u = body.messages.at(-1).content;
  if (u.includes('convocare la riunione')) return { esperti: ['marta', 'paolo', 'giulio'], ordine_del_giorno: ['Pagine'] };
  if (u.includes('Sei in riunione')) return { attivita: [{ titolo: 'Analisi', ore: 4 }], rischi: [], domande: [] };
  if (u.includes('Scrivi la procedura')) return { fasi: [{ titolo: 'Design', responsabile: 'marta', attivita: 'Bozze', consegna: 'Mockup', ore: 10 }], tempi: '3 settimane' };
  if (u.includes('Scrivi il preventivo')) return { voci: [{ codice: 'design', quantita: 1 }], tempi: '3 settimane', note: '' };
  if (u.includes('decidi quali testi legali servono')) return { testi: [] };
  return { titolo: 'Documento', testo: 'Testo' };
}
// Stripe gives back the same session for the same idempotency key, as the real one does.
const sessionsByKey = new Map();
const fakeFetch = async (url, init = {}) => {
  if (String(url).startsWith('https://api.stripe.com/')) {
    const key = init.headers['Idempotency-Key'];
    stripeCalls.push({ url, headers: init.headers, form: Object.fromEntries(new URLSearchParams(init.body)) });
    if (fakeFetch.stripeDown) return { ok: false, status: 500, json: async () => ({ error: { type: 'api_error' } }) };
    if (!sessionsByKey.has(key)) sessionsByKey.set(key, `cs_test_${sessionsByKey.size + 1}`);
    const id = sessionsByKey.get(key);
    return { ok: true, status: 200, json: async () => ({ id, url: `https://checkout.stripe.com/c/pay/${id}` }) };
  }
  const body = JSON.parse(init.body);
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(stepAnswer(body)) } }], usage: { prompt_tokens: 1000, completion_tokens: 300, cost: 0.005 } }), text: async () => '' };
};

async function start(env) {
  const cfg = config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', OPENROUTER_API_KEY: 'test', ADMIN_TOKEN: 'admin-secret',
    ADMIN_PASSWORD: 'parola-segreta-lunga', ADMIN_EMAIL: 'admin@example.test', ...env });
  const d = openDb(':memory:');
  const a = createApp({ cfg, db: d, team: loadTeam(), mailer: { configured: true, send: async m => { if (mailDown) throw new Error('posta ferma'); sent.push(m); return { sent: true }; } }, fetchImpl: fakeFetch, log: quiet });
  a.settings.set('services', SERVICES);
  await new Promise(r => a.server.listen(0, '127.0.0.1', r));
  return { a, d, base: `http://127.0.0.1:${a.server.address().port}` };
}
before(async () => {
  ({ a: app, d: db, base } = await start({ STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: WHSEC }));
  plain = await start({});
});
after(async () => { await app.close(); await plain.a.close(); });

const call = async (method, p, body, headers = {}, at = base) => {
  const r = await fetch(at + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const key = s => ({ Authorization: 'Bearer ' + s.viewer });
const pay = (s, kind, at) => call('POST', `/api/s/${s.id}/pay`, { kind }, key(s), at);
const view = s => app.pipeline.view(s.id);
const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));

/** An office with its quote sent to the client (stage quote), on app `a`. */
async function quoted(a = app, d = db) {
  const s = d.createSession({ clientName: 'Mario', email: CLIENT, project: 'Sito Rossi', brief: { descrizione: 'Un sito' } });
  await a.pipeline.start(s.id);
  await a.pipeline.approveQuote(s.id);
  return s;
}
/** Stripe's webhook call, signed with `secret` (the right one unless told), for a Checkout Session of an office. */
let events = 0;
function paidEvent(s, cs, amount, extra = {}) {
  return { id: `evt_${++events}`, type: 'checkout.session.completed',
    data: { object: { id: cs, object: 'checkout.session', payment_status: 'paid', amount_total: amount, currency: 'eur', client_reference_id: s.id, ...extra } } };
}
async function webhook(event, { secret = WHSEC, at = base, signature } = {}) {
  const body = JSON.stringify(event), t = Math.floor(Date.now() / 1000);
  const sig = signature ?? `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
  const r = await fetch(at + '/api/stripe/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': sig }, body });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const csOf = r => /cs_test_\d+$/.exec(r.body.url)[0];
const mailsTo = (to, re) => sent.filter(m => m.to === to && re.test(m.subject));

test('deposit: /pay opens one Stripe session with only email, project and amount; the signed webhook starts the work', async () => {
  const s = await quoted(); sent = []; stripeCalls = [];
  const t = app.tenants.get(s.id), msgs = [];
  t.clients.add({ readyState: 1, send: m => msgs.push(JSON.parse(m)) });
  const r = await pay(s, 'deposit');
  assert.equal(r.status, 200); assert.match(r.body.url, /^https:\/\/checkout\.stripe\.com\//);
  const [c] = stripeCalls;
  assert.deepEqual([c.form['line_items[0][price_data][unit_amount]'], c.form['line_items[0][price_data][currency]'], c.form.customer_email, c.form.client_reference_id, c.form.mode],
    ['36600', 'eur', CLIENT, s.id, 'payment']);
  assert.equal(c.form['line_items[0][price_data][product_data][name]'], 'Acconto 50% – Sito Rossi');
  assert.equal(c.form.success_url, `https://office.example.test/s/${s.id}?pagato=1`); assert.equal(c.form.cancel_url, `https://office.example.test/s/${s.id}?pagato=0`);
  assert.ok(!JSON.stringify(c).includes(s.viewer) && !JSON.stringify(c).includes(s.orch), 'no key of the office goes to Stripe');
  assert.ok(!JSON.stringify(c.form).includes('Mario'), 'the name stays here');
  // Asking twice the same day gives the same session and keeps one pending row.
  assert.equal((await pay(s, 'deposit')).body.url, r.body.url);
  assert.equal(stripeCalls[1].headers['Idempotency-Key'], c.headers['Idempotency-Key']);
  assert.deepEqual(view(s).payments.map(p => [p.kind, p.method, p.status, p.amount_cents]), [['deposit', 'stripe', 'pending', 36600]]);
  assert.ok(msgs.some(m => m.type === 'office'));

  const w = await webhook(paidEvent(s, csOf(r), 36600));
  assert.deepEqual([w.status, w.body], [200, { received: true }]);
  await app.pipeline.running(s.id);
  const v = view(s);
  assert.equal(v.session.stage, 'working'); assert.equal(v.quotes[0].status, 'accepted');
  assert.deepEqual(v.payments.map(p => p.status), ['paid']); assert.equal(v.documents.length, 2, 'the document of the phase and the conditions');
  assert.equal(mailsTo(CLIENT, /Acconto ricevuto/).length, 1);
  const p = app.pipeline.publicView(s.id);
  assert.deepEqual([p.payments, p.canPay], [{ deposit: 'paid', balance: 'none' }, { deposit: false, balance: false, online: true }]);
  assert.ok(msgs.some(m => m.type === 'office' && m.office.brief.stage === 'working'));
  assert.equal((await pay(s, 'deposit')).status, 409, 'paid once');
});

test('a replayed webhook, or another event for the same session, changes nothing and still answers 200', async () => {
  const s = await quoted(); sent = [];
  const cs = csOf(await pay(s, 'deposit')), event = paidEvent(s, cs, 36600);
  await webhook(event); await app.pipeline.running(s.id);
  const before = JSON.stringify(view(s));
  assert.equal((await webhook(event)).status, 200);
  assert.equal((await webhook({ ...paidEvent(s, cs, 36600), type: 'checkout.session.async_payment_succeeded' })).status, 200);
  await tick();
  assert.equal(JSON.stringify(view(s)), before);
  assert.equal(mailsTo(CLIENT, /Acconto ricevuto/).length, 1, 'the work started once');
});

test('a wrong amount, currency or office is not marked paid: 200 for Stripe, a mail for the admin', async () => {
  const s = await quoted(); sent = [];
  const cs = csOf(await pay(s, 'deposit'));
  for (const extra of [{ amount_total: 100 }, { currency: 'usd' }, { client_reference_id: 'another-office-0000' }]) {
    assert.equal((await webhook(paidEvent(s, cs, 36600, extra))).status, 200);
  }
  await tick();
  assert.deepEqual(view(s).payments.map(p => p.status), ['pending']); assert.equal(view(s).session.stage, 'quote');
  assert.equal(mailsTo('admin@example.test', /da controllare/).length, 3);
  assert.equal(app.pipeline.publicView(s.id).canPay.deposit, true, 'the client can still pay');
});

test('the webhook: a bad or missing signature is 400; unpaid, unknown and other events are 200 and change nothing', async () => {
  const s = await quoted();
  const cs = csOf(await pay(s, 'deposit')), event = paidEvent(s, cs, 36600);
  assert.equal((await webhook(event, { secret: 'whsec_wrong' })).status, 400);
  assert.equal((await webhook(event, { signature: '' })).status, 400);
  assert.equal((await webhook(event, { signature: `t=${Math.floor(Date.now() / 1000) - 600},v1=${'0'.repeat(64)}` })).status, 400);
  for (const e of [paidEvent(s, cs, 36600, { payment_status: 'unpaid' }), paidEvent(s, 'cs_unknown', 36600), { ...paidEvent(s, cs, 36600), type: 'payment_intent.succeeded' }, { id: 'evt_x', type: 'ping' }])
    assert.equal((await webhook(e)).status, 200, e.type);
  assert.deepEqual(view(s).payments.map(p => p.status), ['pending']);
  assert.equal((await fetch(base + '/api/stripe/webhook')).status, 405);
});

test('without Stripe keys: /pay answers 503 with a sentence for the client, the webhook 503, and the page knows it is offline', async () => {
  const s = await quoted(plain.a, plain.d);
  const r = await pay(s, 'deposit', plain.base);
  assert.equal(r.status, 503); assert.equal(r.body.error, 'Il pagamento online non è ancora attivo: ti scriviamo noi per accordarci.');
  assert.equal((await webhook(paidEvent(s, 'cs_x', 36600), { at: plain.base })).status, 503);
  assert.deepEqual(plain.a.pipeline.publicView(s.id).canPay, { deposit: true, balance: false, online: false });
});

test('pay refuses in Italian: wrong kind, extra field, no quote yet, balance before delivery, expired quote, Stripe down', async () => {
  const s = await quoted();
  assert.equal((await pay(s, 'tutto')).status, 400);
  assert.equal((await call('POST', `/api/s/${s.id}/pay`, { kind: 'deposit', amount: 1 }, key(s))).status, 400);
  const balance = await pay(s, 'balance');
  assert.equal(balance.status, 409); assert.match(balance.body.error, /saldo si paga quando il lavoro è consegnato/);
  const draft = db.createSession({ clientName: 'Anna', email: 'a@example.com', project: 'Bozza', brief: { descrizione: 'x' } });
  await app.pipeline.start(draft.id);
  const early = await pay(draft, 'deposit');
  assert.equal(early.status, 409); assert.match(early.body.error, /non è ancora pronto/);
  fakeFetch.stripeDown = true;
  try { const down = await pay(s, 'deposit'); assert.equal(down.status, 502); assert.match(down.body.error, /riprova/); } finally { fakeFetch.stripeDown = false; }
  db.raw.prepare("UPDATE quotes SET valid_until = ? WHERE session_id = ? AND status = 'sent'").run(Date.now() - 1000, s.id);
  const expired = await pay(s, 'deposit');
  assert.equal(expired.status, 409); assert.match(expired.body.error, /scaduto/);
  const p = app.pipeline.publicView(s.id);
  assert.deepEqual([p.quote.expired, p.canPay.deposit], [true, false]);
});

test('balance: delivery mails the client once, /pay balance, the webhook settles the office with two mails', async () => {
  const s = await quoted();
  await webhook(paidEvent(s, csOf(await pay(s, 'deposit')), 36600)); await app.pipeline.running(s.id);
  sent = [];
  const stage = st => call('POST', `/api/admin/sessions/${s.id}/stage`, { stage: st }, ADMIN);
  assert.equal((await stage('done')).status, 200); await stage('done'); await tick();
  const due = mailsTo(CLIENT, /consegnato/);
  assert.equal(due.length, 1); assert.match(due[0].text, /saldo di 366,00 €/); assert.match(due[0].text, /Paga il saldo/);
  assert.equal(app.pipeline.publicView(s.id).canPay.balance, true);
  stripeCalls = [];
  const r = await pay(s, 'balance');
  assert.equal(r.status, 200);
  assert.deepEqual([stripeCalls[0].form['line_items[0][price_data][unit_amount]'], stripeCalls[0].form['line_items[0][price_data][product_data][name]']], ['36600', 'Saldo – Sito Rossi']);
  assert.equal((await webhook({ ...paidEvent(s, csOf(r), 36600), type: 'checkout.session.async_payment_succeeded' })).status, 200);
  await tick();
  const v = view(s);
  assert.equal(v.session.stage, 'settled'); assert.deepEqual(v.payments.filter(p => p.status === 'paid').map(p => p.kind), ['deposit', 'balance']);
  assert.equal(mailsTo(CLIENT, /Saldo ricevuto/).length, 1); assert.equal(mailsTo('admin@example.test', /saldo ricevuto/).length, 1);
  assert.deepEqual(app.pipeline.publicView(s.id).canPay, { deposit: false, balance: false, online: true });
  await stage('done'); await tick();
  assert.equal(mailsTo(CLIENT, /consegnato/).length, 1, 'no balance mail once it is paid');
});

test('the admin marks the deposit by hand, even on an expired quote; a later Stripe payment of it is flagged, not counted', async () => {
  const s = await quoted(); sent = [];
  const cs = csOf(await pay(s, 'deposit'));
  db.raw.prepare("UPDATE quotes SET valid_until = ? WHERE session_id = ? AND status = 'sent'").run(Date.now() - 1000, s.id);
  assert.equal((await call('POST', `/api/admin/sessions/${s.id}/payments`, { kind: 'balance' }, ADMIN)).status, 409);
  assert.equal((await call('POST', `/api/admin/sessions/${s.id}/payments`, { kind: 'deposit', extra: 1 }, ADMIN)).status, 400);
  const r = await call('POST', `/api/admin/sessions/${s.id}/payments`, { kind: 'deposit' }, ADMIN);
  assert.equal(r.status, 200); assert.ok(r.body.session && r.body.quotes, 'the whole admin view');
  const paid = r.body.payments.find(p => p.status === 'paid');
  assert.deepEqual([paid.kind, paid.method, paid.amount_cents], ['deposit', 'manual', 36600]);
  await app.pipeline.running(s.id);
  assert.equal(view(s).session.stage, 'working'); assert.equal(view(s).quotes[0].status, 'accepted');
  assert.equal((await call('POST', `/api/admin/sessions/${s.id}/payments`, { kind: 'deposit' }, ADMIN)).status, 409);
  assert.equal((await webhook(paidEvent(s, cs, 36600))).status, 200);
  await tick();
  assert.equal(view(s).payments.filter(p => p.status === 'paid').length, 1);
  assert.equal(mailsTo('admin@example.test', /pagato due volte/).length, 1);
});

test('every new route checks its key; /pay allows 6 requests a minute per office', async () => {
  const a = await quoted(), b = await quoted();
  for (const h of [{}, { Authorization: 'Bearer ' + b.viewer }, { Authorization: 'Bearer ' + a.orch }, { 'X-Office-Token': a.orch }])
    assert.equal((await call('POST', `/api/s/${a.id}/pay`, { kind: 'deposit' }, h)).status, 401);
  for (const h of [{}, { Authorization: 'Bearer nope' }, { Authorization: 'Bearer ' + a.viewer }])
    assert.equal((await call('POST', `/api/admin/sessions/${a.id}/payments`, { kind: 'deposit' }, h)).status, 401);
  const login = await fetch(base + '/api/admin/login', { method: 'POST', body: JSON.stringify({ password: 'parola-segreta-lunga' }) });
  const cookie = { Cookie: /^(o3d_admin=[^;]+)/.exec(login.headers.get('set-cookie'))[1] };
  assert.equal((await call('POST', `/api/admin/sessions/${a.id}/payments`, { kind: 'deposit' }, cookie)).status, 403, 'a cookie write needs Origin');
  assert.equal((await call('GET', `/api/admin/sessions/${a.id}/payments`, undefined, ADMIN)).status, 405);
  assert.equal(view(a).payments.length, 0);
  assert.equal((await call('GET', `/api/s/${a.id}/pay`, undefined, key(a))).status, 405);
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await pay(a, 'balance')).status);
  assert.deepEqual(codes, [409, 409, 409, 409, 409, 409, 429]);
});

test('back to review and delivered again: the client is not asked for the balance twice; a mail that failed is tried again', async () => {
  const s = await quoted();
  await webhook(paidEvent(s, csOf(await pay(s, 'deposit')), 36600)); await app.pipeline.running(s.id);
  sent = [];
  const stage = st => call('POST', `/api/admin/sessions/${s.id}/stage`, { stage: st }, ADMIN);
  // The mail server refuses the first one: nothing left, so the next delivery must try again.
  mailDown = true;
  try { await stage('done'); await tick(); } finally { mailDown = false; }
  assert.equal(mailsTo(CLIENT, /consegnato/).length, 0);
  await stage('review'); await stage('done'); await tick();
  assert.equal(mailsTo(CLIENT, /consegnato/).length, 1, 'tried again');
  await stage('review'); await stage('done'); await tick();
  assert.equal(mailsTo(CLIENT, /consegnato/).length, 1, 'sent once');
});
