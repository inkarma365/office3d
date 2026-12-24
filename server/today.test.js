// «Oggi»: what is listed, what leaves the list by itself, the sums, and that only the admin can read it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { loadTeam } from './tenants.js';
import { config } from './config.js';
import { createApp } from './server.js';
import { fakeModel, quiet as quietly } from './fake-model.js';

const DAY = 24 * 60 * 60 * 1000, NOW = Date.UTC(2026, 11, 24, 12);
const quiet = { log() {}, error() {}, warn() {} }, admin = { Authorization: 'Bearer admin-secret' };

async function setup(t, fetchImpl = async () => { throw new Error('the page must not call anyone'); }) {
  const db = openDb(':memory:'), raw = db.raw, team = loadTeam();
  const cfg = config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', OPENROUTER_API_KEY: 'k', ADMIN_TOKEN: 'admin-secret' });
  const app = createApp({ cfg, db, team, mailer: { configured: true, send: async () => ({ sent: true }) }, log: quiet, now: () => NOW, fetchImpl });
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
  return { app, db, raw, call, office, meeting, quote, pay, spend, read: async () => (await call('GET', '/api/admin/today')).body };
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
  assert.equal(d.agents.length, 10);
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
  assert.equal(d.waiting[0].question, true);
  for (let i = 0; i < 5; i++) assert.equal((await o.call('POST', `/api/s/${id}/contact`, { message: 'Ciao' }, key)).status, 201);
  assert.equal((await o.call('POST', `/api/s/${id}/contact`, { message: 'Ciao' }, key)).status, 429);
  for (const x of (await o.call('GET', '/api/admin/contacts')).body.requests) await o.call('POST', `/api/admin/contacts/${x.id}`, { done: true });
  d = await o.read();
  assert.deepEqual(d.waiting, []);
});

test('a deposit paid on a replaced quote waits for a person, who can start the work', async t => {
  const o = await setup(t, async () => ({ ok: false, status: 400, text: async () => 'no', json: async () => ({}) })), id = o.office('Sostituito', 'quote');
  o.meeting(id); o.raw.prepare('UPDATE meetings SET procedure = ? WHERE session_id = ?').run(JSON.stringify({ fasi: [{ titolo: 'Design', responsabile: 'marta', attivita: 'x', consegna: 'y', ore: 3 }], tempi: '' }), id);
  const old = o.quote(id, 'superseded'); o.quote(id, 'sent', { version: 2 });
  assert.equal((await o.read()).money.deposits.n, 1);
  o.pay(id, old, 'deposit', NOW - DAY);
  let d = await o.read();
  assert.deepEqual(d.waiting.map(x => [x.kind, x.amount_cents, x.office.id]), [['paid', 61000, id]]);
  assert.deepEqual(d.money.deposits, { n: 0, cents: 0 }, 'the money is already here');
  assert.equal((await o.call('POST', `/api/admin/sessions/${id}/retry`)).status, 200);
  await quietly(o.app.pipeline, id);                               // the model does not answer here: the work stops, and says so
  d = await o.read();
  assert.deepEqual([d.waiting, d.stopped.map(x => x.kind)], [[], ['work']]);
  assert.equal(o.db.getSession(id).stage, 'working');
});

test('the drafts and the questions of the agents at work wait for a person, and leave once they are sent', async t => {
  const o = await setup(t), id = o.office('Al lavoro', 'working'); o.meeting(id, { work: 'running' });
  const task = Number(o.raw.prepare("INSERT INTO tasks (session_id, n, title, owner_id, goal, done_when, status, created_at, updated_at) VALUES (?, 1, 'Home', 'marta', 'x', 'y', 'admin', ?, ?)").run(id, NOW, NOW).lastInsertRowid);
  const draft = (version, status, at) => Number(o.raw.prepare("INSERT INTO drafts (task_id, version, kind, title, summary, body, status, created_at) VALUES (?, ?, 'testo', 'Home', 's', 'b', ?, ?)").run(task, version, status, at).lastInsertRowid);
  draft(1, 'superseded', NOW - 4 * DAY); const n = draft(2, 'admin', NOW - 2 * DAY);
  const q = Number(o.raw.prepare("INSERT INTO client_questions (session_id, question, agent_id, created_at) VALUES (?, 'Che logo usi?', 'marta', ?)").run(id, NOW - DAY).lastInsertRowid);
  assert.deepEqual((await o.read()).waiting.map(x => [x.kind, x.at, x.n]), [['drafts', NOW - 2 * DAY, 1], ['questions', NOW - DAY, 1]]);
  assert.equal((await o.call('POST', `/api/admin/sessions/${id}/drafts/${n}/approve`, {})).status, 200);
  assert.equal((await o.call('POST', `/api/admin/sessions/${id}/team-questions`, { questions: [{ id: q, text: 'Che logo usi?' }] })).status, 200);
  assert.deepEqual((await o.read()).waiting, []);
});

test('finished work waits to be delivered, but not while a draft is open', async t => {
  const o = await setup(t), id = o.office('Finito', 'working'); o.meeting(id, { work: 'done' }); o.pay(id, o.quote(id, 'accepted'), 'deposit', NOW - 5 * DAY);
  o.raw.prepare("INSERT INTO documents (session_id, phase, member_id, title, body, status, created_at) VALUES (?, 0, 'marta', 'T', 'B', 'draft', ?)").run(id, NOW - 2 * DAY);
  assert.deepEqual(seen(await o.read()), [['documents', 'Finito']]);
  await o.call('POST', `/api/admin/sessions/${id}/documents/1/approve`, {});
  const d = await o.read();
  assert.deepEqual(d.waiting.map(x => [x.kind, x.at]), [['deliver', NOW]]);
  await o.call('POST', `/api/admin/sessions/${id}/stage`, { stage: 'done' });
  const after = await o.read();
  assert.deepEqual([after.waiting, after.money.balances.n], [[], 1]);
});

test('a change is closed with «Fatto» and keeps its place while the client asks again', async t => {
  const o = await setup(t), id = o.office('Modifica', 'quote'), other = o.office('Altro', 'quote'), quote = o.quote(id, 'sent');
  const add = (at, wants = 1) => Number(o.raw.prepare("INSERT INTO quote_questions (session_id, quote_id, question, answer, wants_change, created_at) VALUES (?, ?, 'Meno?', 'Chiedo', ?, ?)").run(id, quote, wants, at).lastInsertRowid);
  const a = add(NOW - 9 * DAY), b = add(NOW - DAY), plain = add(NOW - DAY, 0);
  assert.deepEqual((await o.read()).waiting.map(x => [x.kind, x.at, x.n]), [['change', NOW - 9 * DAY, 2]]);
  const done = (office, q, body = { done: true }, headers) => o.call('POST', `/api/admin/sessions/${office}/questions/${q}`, body, headers);
  assert.equal((await done(id, a, { done: true }, {})).status, 401);
  assert.equal((await done(other, a)).status, 404, 'the question of another office');
  assert.equal((await done(id, plain)).status, 404, 'nothing was asked to change');
  for (const body of [{}, { done: 1 }, { done: true, x: 1 }]) assert.equal((await done(id, a, body)).status, 400);
  const view = await done(id, a);
  assert.deepEqual(view.body.questions.map(x => x.handled), [true, false, false]);
  assert.deepEqual((await o.read()).waiting.map(x => [x.kind, x.at, x.n]), [['change', NOW - DAY, 1]]);
  await done(id, b); assert.deepEqual((await o.read()).waiting, []);
  await done(id, b, { done: false }); assert.equal((await o.read()).waiting.length, 1);
});

test('the answers of the client wait until the quote takes them in: written again, approved or replaced', async t => {
  const o = await setup(t), draft = o.office('Bozza', 'quote_draft'), sent = o.office('Inviato', 'quote');
  const ask = (id, answered, at = NOW - 3 * DAY) => o.raw.prepare("INSERT INTO client_questions (session_id, question, answer, created_at, sent_at, answered_at) VALUES (?, 'Foto?', ?, ?, ?, ?)").run(id, answered ? 'Sì' : null, at, answered ? at : null, answered);
  o.meeting(draft); o.quote(draft, 'draft', { at: NOW - 2 * DAY }); ask(draft, null); ask(draft, NOW - DAY);
  o.meeting(sent); const q = o.quote(sent, 'sent', { at: NOW - 2 * DAY }); ask(sent, NOW - DAY + 1); ask(sent, NOW - DAY + 2); ask(sent, NOW - 3 * DAY);
  const rows = async () => (await o.read()).waiting.map(x => [x.kind, x.office.project, x.questions ?? x.n]);
  assert.deepEqual(await rows(), [['quote', 'Bozza', 1], ['answers', 'Bozza', 1], ['answers', 'Inviato', 2]], 'an answer older than the quote is already in it');
  o.raw.prepare('UPDATE meetings SET procedure = ? WHERE session_id = ?').run(JSON.stringify({ fasi: [], letto: NOW }), draft);     // written again after the answer
  o.raw.prepare("UPDATE quotes SET status = 'superseded' WHERE id = ?").run(q); o.quote(sent, 'sent', { version: 2, at: NOW });
  assert.deepEqual(await rows(), [['quote', 'Bozza', 1]]);
});

test('an office put aside leaves the page until something new happens; a quote that expired is listed', async t => {
  const o = await setup(t), a = o.office('Abbandonato', 'quote'), b = o.office('Fermo', 'meeting');
  o.quote(a, 'sent', { until: NOW - 1 }); o.meeting(b, { status: 'waiting' });
  const late = o.office('In corso', 'quote'); o.quote(late, 'sent');
  assert.deepEqual(seen(await o.read()), [['meeting', 'Fermo'], ['expired', 'Abbandonato']]);
  const aside = (id, body, headers) => o.call('POST', `/api/admin/sessions/${id}/aside`, body, headers);
  assert.equal((await aside(a, { aside: true }, {})).status, 401);
  assert.equal((await aside(a, { aside: 'sì' })).status, 400);
  for (const id of [a, b, late]) assert.equal((await aside(id, { aside: true })).body.session.set_aside_at, NOW);
  let d = await o.read();
  assert.deepEqual([d.waiting, d.money.deposits.n], [[], 0]);
  o.pay(a, 1, 'deposit', NOW + 1);                                 // the client comes back: money is never hidden
  assert.deepEqual(seen(await o.read()), [['paid', 'Abbandonato']]);
  await aside(b, { aside: false });
  assert.deepEqual(seen(await o.read()), [['meeting', 'Fermo'], ['paid', 'Abbandonato']]);
});

test('who is at work is shown for as long as the run lasts, even when nobody has the office open', async t => {
  let release; const gate = new Promise(r => { release = r; }), model = fakeModel();
  let calls = 0;
  const o = await setup(t, async (url, init) => { if (++calls === 1) return model(url, init); await gate; return { ok: false, status: 400, text: async () => 'basta così', json: async () => ({}) }; });
  const id = o.office('Sito', 'brief'), quiet = o.office('Senza lavoro', 'quote');
  o.app.tenants.get(quiet);                                        // Giulio walks in "working" on the quote: no run, so not at work
  assert.deepEqual((await o.read()).agents.filter(a => a.working.length), []);
  const run = o.app.pipeline.start(id);
  while (calls < 2) await new Promise(r => setTimeout(r, 5));
  const busy = async () => (await o.read()).agents.filter(a => a.working.length).map(a => [a.id, a.working[0].project]);
  const before = await busy();
  assert.ok(before.some(([who, project]) => who === 'marta' && project === 'Sito'), JSON.stringify(before));
  for (const x of o.app.tenants.open.values()) { clearTimeout(x.timer); x.timer = null; x.lastSeen = 0; }
  o.app.tenants.sweep(0, o.app.pipeline.busy);
  assert.deepEqual(await busy(), before); assert.equal(o.app.tenants.open.has(quiet), false);
  release(); await run; await quietly(o.app.pipeline, id);
  assert.deepEqual(await busy(), []);
  assert.equal(o.app.pipeline.busy(id), false);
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
  o.quote(o.office('In attesa', 'quote'), 'sent'); o.quote(o.office('Accettato a voce', 'accepted'), 'sent'); o.quote(o.office('Scaduto', 'quote'), 'sent', { until: NOW - 1 });
  const c = o.office('Caro', 'meeting');
  o.spend(c, 'paolo', 0.41, NOW - 2 * DAY); o.spend(c, 'marta', 0.02, NOW - 1000); o.spend(null, 'nina', 0.01, NOW - 1000); o.spend(c, 'paolo', 9, NOW - 31 * DAY);
  o.spend(o.office('Chiaro', 'meeting'), 'marta', 0.1, NOW - 1000);
  const d = await o.read(), agent = id => d.agents.find(x => x.id === id);
  assert.deepEqual(d.money, { received: { n: 2, cents: 122000 }, deposits: { n: 2, cents: 122000 }, balances: { n: 1, cents: 61000 } });
  assert.equal(d.cost.day.calls, 3); assert.equal(d.cost.month.calls, 4);
  assert.deepEqual(d.cost.near.map(x => x.office.project), ['Caro']);
  assert.equal(agent('paolo').calls, 1); assert.equal(agent('marta').calls, 2); assert.equal(agent('nina').calls, 1);
});
