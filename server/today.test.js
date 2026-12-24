// «Oggi»: what is listed, what leaves the list by itself, the sums, and that only the admin can read it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { loadTeam } from './tenants.js';
import { config } from './config.js';
import { createApp } from './server.js';

const DAY = 24 * 60 * 60 * 1000, NOW = Date.UTC(2026, 11, 24, 12);
const quiet = { log() {}, error() {}, warn() {} }, admin = { Authorization: 'Bearer admin-secret' };

async function setup(t) {
  const db = openDb(':memory:'), raw = db.raw, team = loadTeam();
  const cfg = config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', OPENROUTER_API_KEY: 'k', ADMIN_TOKEN: 'admin-secret' });
  const app = createApp({ cfg, db, team, mailer: { configured: true, send: async () => ({ sent: true }) }, log: quiet, now: () => NOW, fetchImpl: async () => { throw new Error('the page must not call anyone'); } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, p, body, headers = admin) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const office = (project, stage) => { const s = db.createSession({ clientName: 'Marco', company: 'Bianchi', email: 'marco@example.com', project, brief: {} }); db.setStage(s.id, stage); return s.id; };
  const meeting = (id, over = {}) => raw.prepare('INSERT INTO meetings (session_id, status, error, work_status, work_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, over.status || 'done', over.error || null, over.work || 'idle', over.workError || null, NOW - DAY, NOW - DAY);
  const quote = (id, status, { version = 1, at = NOW - DAY, until = NOW + DAY } = {}) => Number(raw.prepare(`INSERT INTO quotes (session_id, version, status, items, net_cents, vat_percent, vat_cents, total_cents, deposit_cents, valid_until, created_at, sent_at)
    VALUES (?, ?, ?, '[]', 100000, 22, 22000, 122000, 61000, ?, ?, ?)`).run(id, version, status, until, at, status === 'draft' ? null : at).lastInsertRowid);
  const pay = (id, q, kind, at) => raw.prepare("INSERT INTO payments (session_id, quote_id, kind, amount_cents, method, status, created_at, paid_at) VALUES (?, ?, ?, 61000, 'manual', 'paid', ?, ?)").run(id, q, kind, at, at);
  const spend = (id, agent, usd, at) => raw.prepare("INSERT INTO model_calls (session_id, agent_id, step, model, prompt_tokens, completion_tokens, cost_usd, created_at) VALUES (?, ?, 'lavoro', 'm/x', 100, 100, ?, ?)").run(id, agent, usd, at);
  return { db, raw, call, office, meeting, quote, pay, spend, read: async () => (await call('GET', '/api/admin/today')).body };
}
const seen = d => d.waiting.map(x => [x.kind, x.office?.project ?? null]);

test('only the admin reads the page, and it can only be read', async t => {
  const o = await setup(t);
  assert.equal((await o.call('GET', '/api/admin/today', undefined, {})).status, 401);
  assert.equal((await o.call('POST', '/api/admin/today', {})).status, 405);
  assert.equal((await o.call('GET', '/api/admin/today/x')).status, 404);
  const d = await o.read();
  assert.deepEqual([d.waiting, d.stopped, d.held, d.cost.near], [[], [], 0, []]);
  assert.deepEqual(d.agents.map(a => a.id).slice(0, 2), ['nina', 'paolo']);
  assert.equal(d.agents.length, 9);
});

test('what waits for a person is listed, the oldest first, and leaves when it is done', async t => {
  const o = await setup(t);
  const a = o.office('Da approvare', 'quote_draft'); o.quote(a, 'draft', { at: NOW - 5 * DAY });
  const b = o.office('Con bozze', 'working'); const paid = o.quote(b, 'accepted'); o.pay(b, paid, 'deposit', NOW - DAY);
  for (const phase of [0, 1]) o.raw.prepare("INSERT INTO documents (session_id, phase, member_id, title, body, status, created_at) VALUES (?, ?, 'marta', 'T', 'B', 'draft', ?)").run(b, phase, NOW - 3 * DAY + phase);
  const c = o.office('Modifica', 'quote'), sent = o.quote(c, 'sent');
  o.raw.prepare("INSERT INTO quote_questions (session_id, quote_id, question, answer, wants_change, created_at) VALUES (?, ?, 'Meno?', 'Chiedo', 1, ?)").run(c, sent, NOW - 2 * DAY);
  const e = o.office('Limite', 'brief'); o.meeting(e, { status: 'waiting' });
  const old = o.office('Vecchia bozza', 'quote'); o.quote(old, 'draft'); o.quote(old, 'sent', { version: 2 });       // replaced: nothing to do
  const r = await o.call('POST', '/api/contact', { name: 'Anna', email: 'anna@example.com', message: 'Ciao' }, {});
  assert.equal(r.status, 201);
  let d = await o.read();
  assert.deepEqual(seen(d), [['quote', 'Da approvare'], ['documents', 'Con bozze'], ['change', 'Modifica'], ['meeting', 'Limite'], ['contact', null]]);
  assert.equal(d.waiting[0].total_cents, 122000); assert.equal(d.waiting[1].n, 2);
  assert.doesNotMatch(JSON.stringify(d), /marco@example|anna@example/, 'no address on a page that stays open on a screen');
  // Done, one after the other.
  const { requests } = (await o.call('GET', '/api/admin/contacts')).body;
  await o.call('POST', `/api/admin/contacts/${requests[0].id}`, { done: true });
  for (const n of [1, 2]) await o.call('POST', `/api/admin/sessions/${b}/documents/${n}/approve`, {});
  o.raw.prepare("UPDATE quotes SET status = 'superseded' WHERE id = ?").run(sent);
  d = await o.read();
  assert.deepEqual(seen(d), [['quote', 'Da approvare'], ['meeting', 'Limite']]);
});

test('a question that the agents cannot answer waits in «Oggi» until «Fatto», and uses up none of the client\'s messages', async t => {
  const o = await setup(t), id = o.office('Sito', 'quote'); o.meeting(id); o.quote(id, 'sent');
  await o.call('PUT', '/api/admin/settings', { agents_paused: true });
  const key = { Authorization: `Bearer ${o.db.rotateViewer(id)}` };
  const r = await o.call('POST', `/api/s/${id}/quote/questions`, { text: 'Quanto dura?' }, key);
  assert.deepEqual([r.status, r.body.answer], [201, null]);
  let d = await o.read();
  assert.deepEqual(d.waiting.map(x => [x.kind, x.name, x.text, x.office.id]), [['contact', 'Marco', 'Domanda sul preventivo: Quanto dura?', id]]);
  for (let i = 0; i < 5; i++) assert.equal((await o.call('POST', `/api/s/${id}/contact`, { message: 'Ciao' }, key)).status, 201);
  assert.equal((await o.call('POST', `/api/s/${id}/contact`, { message: 'Ciao' }, key)).status, 429);
  for (const x of (await o.call('GET', '/api/admin/contacts')).body.requests) await o.call('POST', `/api/admin/contacts/${x.id}`, { done: true });
  d = await o.read();
  assert.deepEqual(d.waiting, []);
});

test('what is stopped says why; a closed project is not listed; «Ferma tutti» says how many wait', async t => {
  const o = await setup(t);
  o.meeting(o.office('Riunione', 'meeting'), { status: 'error', error: 'Il modello non risponde' });
  o.meeting(o.office('Lavoro', 'working'), { work: 'error', workError: 'Tetto di spesa raggiunto' });
  o.meeting(o.office('Chiuso', 'settled'), { work: 'error', workError: 'vecchio' });
  await o.call('PUT', '/api/admin/settings', { agents_paused: true });
  o.meeting(o.office('In pausa', 'meeting'), { status: 'pending' });
  const d = await o.read();
  assert.deepEqual(d.stopped.map(x => [x.kind, x.office.project, x.reason]), [['meeting', 'Riunione', 'Il modello non risponde'], ['work', 'Lavoro', 'Tetto di spesa raggiunto']]);
  assert.deepEqual([d.paused, d.held], [true, 1]);
});

test('the money and the costs: only what counts, in the right window', async t => {
  const o = await setup(t);
  const a = o.office('Consegnato', 'done'), qa = o.quote(a, 'accepted'); o.pay(a, qa, 'deposit', NOW - 40 * DAY);
  const b = o.office('Chiuso', 'settled'), qb = o.quote(b, 'accepted'); o.pay(b, qb, 'deposit', NOW - 10 * DAY); o.pay(b, qb, 'balance', NOW - DAY);
  o.quote(o.office('In attesa', 'quote'), 'sent'); o.quote(o.office('Scaduto', 'quote'), 'sent', { until: NOW - 1 });
  const c = o.office('Caro', 'meeting');
  o.spend(c, 'paolo', 0.41, NOW - 2 * DAY); o.spend(c, 'marta', 0.02, NOW - 1000); o.spend(null, 'nina', 0.01, NOW - 1000); o.spend(c, 'paolo', 9, NOW - 31 * DAY);
  o.spend(o.office('Chiaro', 'meeting'), 'marta', 0.1, NOW - 1000);
  const d = await o.read(), agent = id => d.agents.find(x => x.id === id);
  assert.deepEqual(d.money, { received: { n: 2, cents: 122000 }, deposits: { n: 1, cents: 61000 }, balances: { n: 1, cents: 61000 } });
  assert.equal(d.cost.day.calls, 3); assert.equal(d.cost.month.calls, 4);
  assert.deepEqual(d.cost.near.map(x => x.office.project), ['Caro']);
  assert.equal(agent('paolo').calls, 1); assert.equal(agent('marta').calls, 2); assert.equal(agent('nina').calls, 1);
});
