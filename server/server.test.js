import { test, before, after } from 'node:test';
import { DEFAULT_SERVICES } from './services.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { openDb } from './db.js';
import { loadTeam } from './tenants.js';
import { createApp, inlineScriptHashes } from './server.js';
import { config } from './config.js';
import { checkBrief, validEmail } from './onboarding.js';
import { Store } from './store.js';
import { fakeModel, ANSWERS, stepOf, used, approveAll, quiet as settled } from './fake-model.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const quiet = { log() {}, error() {}, warn() {} };
let app, base, host, db, sent = [], modelReplies = [];

const SERVICES = [{ id: 'siti', nome: 'Siti', sommario: 'Siti chiari.', voci: [{ codice: 'design', nome: 'Design', prezzo_cents: 60000, unita: 'progetto', ore: 10, compreso: 'Bozze e mockup.' }] }];
// The agents' steps: a fitting answer for each one.
const STEPS = { ...ANSWERS,
  riunione: call => used(call.body, 'convoca') && call.user.includes('Domanda segreta') ? { sintesi: 'Ci siamo quasi.', decisioni: [], domande_cliente: ['Quante foto hai?', 'Quanti dolci?'] } : ANSWERS.riunione(call),
  piano: () => ({ fasi: [{ titolo: 'Design', responsabile: 'marta', attivita: 'Bozze', consegna: 'Mockup', ore: 10, dopo: [] }], tempi: '3 settimane' }),
  preventivo: () => ({ voci: [{ codice: 'design', quantita: 1 }], fuori_catalogo: [], tempi: '3 settimane', note: '' }),
  risposta: () => ({ risposta: 'Certo, è incluso.', chiede_modifiche: false }) };
const agents = fakeModel({ answers: STEPS, cost: 0.005 });
// A fake OpenRouter: Nina's chat answers with whatever the test queued next; the agents' steps get STEPS
// and stay out of Nina's queue and call list, since they run in the background. The list of models answers the picker.
const USAGE = { prompt_tokens: 1000, completion_tokens: 300, cost: 0.005 };   // the price of a real mid-size model
const fakeFetch = async (url, init = {}) => {
  if (String(url).endsWith('/models')) { fakeFetch.modelCalls++; return { ok: true, json: async () => ({ data: [{ id: 'acme/fast-1', name: 'Acme Fast' }, { id: 'bad id!' }, { id: 'acme/smart-2' },
    { id: 'acme/tools-3', name: 'Acme Tools', pricing: { prompt: '0.000003', completion: '0.000015' }, supported_parameters: ['tools', 'temperature'] }, { id: 'acme/auto', pricing: { prompt: '-1', completion: '-1' }, supported_parameters: [] }] }) }; }
  const body = JSON.parse(init.body);
  if (stepOf(body)) return agents(url, init);
  fakeFetch.calls.push(body);
  const next = modelReplies.shift() || { content: 'Ok!' };
  return { ok: true, json: async () => ({ choices: [{ message: next }], usage: USAGE }), text: async () => '' };
};
fakeFetch.calls = []; fakeFetch.modelCalls = 0;

before(async () => {
  db = openDb(':memory:');
  const cfg = config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', OPENROUTER_API_KEY: 'test', ADMIN_TOKEN: 'admin-secret', ADMIN_PASSWORD: 'parola-segreta-lunga', LIMIT_CHATS_PER_IP_DAY: '3' });
  const mailer = { configured: true, send: async m => { sent.push(m); return { sent: true }; } };
  app = createApp({ cfg, db, team: loadTeam(), mailer, fetchImpl: fakeFetch, log: quiet });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  host = `127.0.0.1:${app.server.address().port}`; base = `http://${host}`;
});
after(() => app.close());

const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const brief = { nome: 'Mario Rossi', azienda: 'Pasticceria Rossi', email: 'mario@example.com', progetto: 'E-commerce Rossi', descrizione: 'Un negozio online per i dolci', servizi: ['e-commerce'] };
function newOffice(project = 'Prova') {
  const s = db.createSession({ clientName: 'Cliente', email: 'c@example.com', project, brief: { descrizione: 'x' } });
  return s;
}
function watch(id, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${host}/s/${id}/ws`, ['office3d', 'office3d.token.' + token]);
    const msgs = []; ws.on('message', d => msgs.push(JSON.parse(d)));
    ws.on('open', () => resolve({ ws, msgs })); ws.on('error', reject); ws.on('unexpected-response', (_, r) => reject(new Error('HTTP ' + r.statusCode)));
  });
}
const tick = (ms = 80) => new Promise(r => setTimeout(r, ms));

test('the office page is served for / and /s/<id>, with a policy that allows its own WebSocket', async () => {
  for (const p of ['/', '/s/abcdefghijklmnop1234']) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), new RegExp(`wss://${host.replace(/\./g, '\\.')}`));
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
  }
  // Only the builds used by the normal and experimental pages are served.
  const v = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies.three;
  for (const f of ['three.module.js', 'three.core.js', 'three.webgpu.js', 'three.tsl.js']) {
    const r = await fetch(base + `/vendor/three-${v}/` + f);
    assert.equal(r.status, 200, f);
    assert.match(r.headers.get('content-type'), /^text\/javascript/);
    assert.equal(r.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  }
  // Old unversioned paths, a wrong version, files outside the list and traversal all answer 404.
  for (const f of ['three.module.js', 'three.core.js', 'three-0.0.1/three.module.js', `three-${v}/three.min.js`, `three-${v}/three.webgpu.nodes.js`, `three-${v}/..%2fpackage.json`, `three-${v}/%2e%2e/package.json`, `three-${v}/`, `three-${v}/x/three.core.js`, '..%2fpackage.json'])
    assert.equal((await fetch(base + '/vendor/' + f)).status, 404, f);
  // A raw path that climbs out of web/ (fetch would tidy it up first, so send it by hand).
  const raw = await new Promise(r => http.get({ host: '127.0.0.1', port: app.server.address().port, path: '/js/..%2f..%2fpackage.json' }, res => { res.resume(); r(res.statusCode); }));
  assert.equal(raw, 403);
});

test('only an explicit renderer flag changes the office page bytes', async () => {
  const index = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
  for (const page of ['/', '/index.html', '/s/abcdefghijklmnop1234']) {
    for (const query of ['', '?gpu=off', '?demo']) {
      assert.equal(await (await fetch(base + page + query)).text(), index);
    }
    for (const gpu of ['webgpu', 'webgl2']) {
      const response = await fetch(base + page + '?gpu=' + gpu);
      assert.equal(await response.text(), index.replace('src="js/three-global.js"', 'src="/js/three-gpu-eval.js"'));
      assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
    }
  }
  assert.match(await (await fetch(base + '/atelier.html?gpu=webgpu')).text(), /src="\/js\/three-global\.js"/);
  const loader = await (await fetch(base + '/js/three-gpu-eval.js')).text();
  const pinned = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies.three;
  assert.ok(loader.includes(`from '/vendor/three-${pinned}/three.webgpu.js'`));
  assert.ok(loader.includes(`from '/vendor/three-${pinned}/three.module.js'`));
});

test('the policy hash of an inline script is the same for Windows and Unix line ends', () => {
  const lf = 'var a = 1;\nvar b = 2;\n';
  const want = `'sha256-${crypto.createHash('sha256').update(lf).digest('base64')}'`;
  // A browser reads CRLF and a lone CR as LF, so all three pages must give the hash of the LF text.
  for (const text of [lf, lf.replace(/\n/g, '\r\n'), lf.replace(/\n/g, '\r')]) {
    assert.deepEqual(inlineScriptHashes(`<html><script>${text}</script></html>`), [want]);
  }
});

test('three-global.js imports the three.js version that package.json pins', () => {
  const pinned = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies.three;
  assert.match(pinned, /^\d+\.\d+\.\d+$/, 'three must be pinned to an exact version');
  const src = fs.readFileSync(path.join(root, 'web', 'js', 'three-global.js'), 'utf8');
  const m = /from '\/vendor\/three-([^/]+)\/three\.module\.js'/.exec(src);
  assert.ok(m, 'three-global.js must import /vendor/three-<version>/three.module.js');
  assert.equal(m[1], pinned);
  const installed = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'three', 'package.json'), 'utf8')).version;
  assert.equal(installed, pinned, 'run npm ci: the installed three differs from package.json');
});

test('a foreign Host or Origin is refused', async () => {
  const r = await fetch(base + '/api/team', { headers: { Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  assert.equal((await fetch(base + '/api/team', { headers: { Origin: base } })).status, 200);
});

test('the team is public and fixed', async () => {
  const t = await (await fetch(base + '/api/team')).json();
  assert.deepEqual(t.members.map(m => m.name).slice(0, 4), ['Paolo', 'Giulio', 'Sara', 'Alessi']);
  assert.equal(t.reception.name, 'Nina');
});

test('a new office starts with the whole team, Giulio on the quote', async () => {
  const s = newOffice('Sito Bianchi');
  const r = await fetch(`${base}/api/s/${s.id}/state`, { headers: { Authorization: 'Bearer ' + s.viewer } });
  assert.equal(r.status, 200);
  const snap = await r.json();
  assert.equal(snap.sessions.length, 9);
  const giulio = snap.sessions.find(x => x.member === 'giulio');
  assert.equal(giulio.name, 'Giulio'); assert.equal(giulio.status, 'working'); assert.equal(giulio.project, 'Sito Bianchi');
  assert.equal(snap.office.brief.progetto, 'Sito Bianchi');
  assert.equal(snap.office.brief.email, undefined, 'the page never gets the client email');
});

test('an office opens only with its own link; the orchestrator key is not a viewer key', async () => {
  const a = newOffice(), b = newOffice();
  for (const token of ['', 'wrong', b.viewer, a.orch]) assert.equal((await fetch(`${base}/api/s/${a.id}/state`, { headers: { Authorization: 'Bearer ' + token } })).status, 401);
  await assert.rejects(watch(a.id, b.viewer));
  await assert.rejects(watch(a.id, a.orch));
});

test('events reach only the viewers of their own office', async () => {
  const a = newOffice('A'), b = newOffice('B');
  const va = await watch(a.id, a.viewer), vb = await watch(b.id, b.viewer);
  await tick();
  assert.equal(va.msgs[0].type, 'snapshot'); assert.equal(vb.msgs[0].type, 'snapshot');
  for (const k of ['music', 'musicSupported', 'approvals', 'outdatedHooks']) assert.ok(!(k in va.msgs[0]), 'the snapshot no longer carries ' + k);
  const r = await post(`/api/s/${a.id}/hook`, { hook_event_name: 'UserPromptSubmit', session_id: 'sara', prompt: 'Analisi dei concorrenti' }, { 'X-Office-Token': a.orch });
  assert.equal(r.status, 200);
  await tick();
  const ev = va.msgs.find(m => m.type === 'event');
  assert.equal(ev.event.session.name, 'Sara'); assert.equal(ev.event.session.status, 'thinking');
  assert.equal(vb.msgs.filter(m => m.type === 'event').length, 0);
  va.ws.close(); vb.ws.close();
});

test('only the orchestrator key may post events, and junk is refused without stopping the office', async () => {
  const a = newOffice(), b = newOffice();
  assert.equal((await post(`/api/s/${a.id}/hook`, { hook_event_name: 'Stop', session_id: 'sara' }, { 'X-Office-Token': b.orch })).status, 401);
  assert.equal((await post(`/api/s/${a.id}/hook`, { hook_event_name: 'Stop', session_id: 'sara' }, { 'X-Office-Token': a.viewer })).status, 401);
  assert.equal((await post(`/api/s/${a.id}/hook`, { nope: 1 }, { 'X-Office-Token': a.orch })).status, 400);
  const bad = await fetch(`${base}/api/s/${a.id}/hook`, { method: 'POST', headers: { 'X-Office-Token': a.orch }, body: '{not json' });
  assert.equal(bad.status, 400);
  assert.equal((await fetch(base + '/healthz')).status, 200);
});

test('a T3 delegate shows up as an extra hand with its own name, and subagents work', async () => {
  const a = newOffice();
  const h = { 'X-Office-Token': a.orch };
  await post(`/api/s/${a.id}/hook`, { hook_event_name: 'SessionStart', session_id: 'thread:abc', office_name: 'Grafico esterno', office_role: 'Illustrazioni' }, h);
  await post(`/api/s/${a.id}/hook`, { hook_event_name: 'PreToolUse', session_id: 'luca', tool_name: 'Task', tool_input: { subagent_type: 'ricerca', description: 'Cerca un tema' } }, h);
  await post(`/api/s/${a.id}/hook`, { hook_event_name: 'SubagentStart', session_id: 'luca', agent_id: 'sub1', agent_type: 'ricerca' }, h);
  const snap = await (await fetch(`${base}/api/s/${a.id}/state`, { headers: { Authorization: 'Bearer ' + a.viewer } })).json();
  assert.equal(snap.sessions.find(s => s.id === 'thread:abc').name, 'Grafico esterno');
  assert.equal(snap.sessions.find(s => s.id === 'luca').subagents[0].task, 'Cerca un tema');
});

test('the office survives a restart: state is saved and restored', async () => {
  const a = newOffice();
  await post(`/api/s/${a.id}/hook`, { hook_event_name: 'Stop', session_id: 'giulio', office_activity: 'Preventivo pronto' }, { 'X-Office-Token': a.orch });
  app.tenants.flush(); app.tenants.open.delete(a.id);
  const snap = await (await fetch(`${base}/api/s/${a.id}/state`, { headers: { Authorization: 'Bearer ' + a.viewer } })).json();
  const g = snap.sessions.find(s => s.id === 'giulio');
  assert.equal(g.status, 'done'); assert.equal(g.activity, 'Preventivo pronto');
});

test('Nina greets, talks, saves the brief, opens the office and mails the link', async () => {
  sent = []; fakeFetch.calls = [];
  const first = await (await post('/api/onboarding/chat', {})).json();
  assert.match(first.reply, /Nina/); assert.ok(first.chatId);
  modelReplies.push({ content: 'Bello! Mi dici la tua email?' });
  const r1 = await (await post('/api/onboarding/chat', { chatId: first.chatId, text: 'Mi serve un e-commerce' })).json();
  assert.equal(r1.reply, 'Bello! Mi dici la tua email?'); assert.equal(r1.done, false);
  assert.equal(fakeFetch.calls[0].messages[0].role, 'system');
  assert.equal(fakeFetch.calls[0].tools[0].function.name, 'salva_brief');
  // First the model sends a bad email: it is told so and asks again; then the real save.
  modelReplies.push({ content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'salva_brief', arguments: JSON.stringify({ ...brief, email: 'mario@' }) } }] });
  modelReplies.push({ content: 'Mi ripeti l\'email?' });
  const r2 = await (await post('/api/onboarding/chat', { chatId: first.chatId, text: 'mario@' })).json();
  assert.equal(r2.done, false); assert.equal(sent.length, 0);
  modelReplies.push({ content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'salva_brief', arguments: JSON.stringify(brief) } }] });
  modelReplies.push({ content: 'Perfetto, ti ho scritto!' });
  const r3 = await (await post('/api/onboarding/chat', { chatId: first.chatId, text: 'mario@example.com, confermo' })).json();
  assert.equal(r3.done, true); assert.equal(r3.reply, 'Perfetto, ti ho scritto!'); assert.equal(r3.mailed, true);
  assert.match(r3.sessionUrl, /^https:\/\/office\.example\.test\/s\/[A-Za-z0-9_-]{22}#k=/);
  assert.equal(sent[0].to, 'mario@example.com'); assert.ok(sent[0].text.includes(r3.sessionUrl));
  const [, id, key] = /\/s\/([^#]+)#k=(.+)$/.exec(r3.sessionUrl);
  const snap = await (await fetch(`${base}/api/s/${id}/state`, { headers: { Authorization: 'Bearer ' + key } })).json();
  assert.equal(snap.office.brief.progetto, 'E-commerce Rossi');
  const again = await (await post('/api/onboarding/chat', { chatId: first.chatId, text: 'ciao' })).json();
  assert.equal(again.done, true, 'a finished chat does not call the model again');
});

test('chats per visitor are limited', async () => {
  const ip = { 'X-Real-IP': '203.0.113.9' };
  for (let i = 0; i < 3; i++) assert.equal((await post('/api/onboarding/chat', {}, ip)).status, 200);
  assert.equal((await post('/api/onboarding/chat', {}, ip)).status, 429);
});

test('admin can hand out an orchestrator token and a new client link', async () => {
  const a = newOffice();
  assert.equal((await post(`/api/admin/sessions/${a.id}/orchestrator-token`, {}, { Authorization: 'Bearer nope' })).status, 401);
  const t = await (await post(`/api/admin/sessions/${a.id}/orchestrator-token`, {}, { Authorization: 'Bearer admin-secret' })).json();
  assert.equal((await post(`/api/s/${a.id}/hook`, { hook_event_name: 'Stop', session_id: 'sara' }, { 'X-Office-Token': a.orch })).status, 401);
  assert.equal((await post(`/api/s/${a.id}/hook`, { hook_event_name: 'Stop', session_id: 'sara' }, { 'X-Office-Token': t.token })).status, 200);
  const link = await (await post(`/api/admin/sessions/${a.id}/viewer-link`, {}, { Authorization: 'Bearer admin-secret' })).json();
  const key = link.url.split('#k=')[1];
  assert.equal((await fetch(`${base}/api/s/${a.id}/state`, { headers: { Authorization: 'Bearer ' + a.viewer } })).status, 401);
  assert.equal((await fetch(`${base}/api/s/${a.id}/state`, { headers: { Authorization: 'Bearer ' + key } })).status, 200);
});

test('brief checks: required fields and a real email', () => {
  assert.ok(checkBrief(brief).brief);
  assert.match(checkBrief({ ...brief, nome: '' }).error, /nome/);
  assert.match(checkBrief({ ...brief, email: 'x@y' }).error, /email/i);
  assert.ok(checkBrief(JSON.stringify(brief)).brief);
  assert.equal(validEmail('a.b+c@sub.example.it'), true);
  assert.equal(validEmail('a b@example.it'), false);
});

test('the store never reads files: a transcript path in an event is ignored', () => {
  const s = new Store({ tenantId: 't', project: 'P' });
  const e = s.ingest({ hook_event_name: 'UserPromptSubmit', session_id: 'x', prompt: 'ciao', transcript_path: '/etc/passwd' });
  assert.equal(e.session.messages[0].text, 'ciao');
  assert.equal(e.session.cwd, '/clienti/t/x');
});

// ---- Admin access (password and cookie) and the admin API of package A ----

const admin = { Authorization: 'Bearer admin-secret' };
const call = async (method, p, body, headers = {}) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) };
};
let ipCount = 0;
const login = async (password = 'parola-segreta-lunga', ip = `198.51.100.${++ipCount}`) => call('POST', '/api/admin/login', { password }, { 'X-Real-IP': ip });
const cookieOf = r => /^(o3d_admin=[^;]+)/.exec(r.headers.get('set-cookie') || '')?.[1];

test('admin login: wrong password 401, right one gives a strict session cookie, logout ends it', async () => {
  const wrong = await login('nope');
  assert.equal(wrong.status, 401); assert.match(wrong.body.error, /Password/); assert.equal(wrong.headers.get('set-cookie'), null);
  const ok = await login();
  assert.equal(ok.status, 200);
  const set = ok.headers.get('set-cookie');
  for (const part of ['HttpOnly', 'SameSite=Strict', 'Secure', 'Path=/api/admin', 'Max-Age=43200']) assert.ok(set.includes(part), part);
  const cookie = { Cookie: cookieOf(ok) };
  assert.deepEqual((await call('GET', '/api/admin/me', undefined, cookie)).body, { admin: true, via: 'cookie' });
  assert.deepEqual((await call('GET', '/api/admin/me', undefined, admin)).body, { admin: true, via: 'token' });
  assert.equal((await call('GET', '/api/admin/me')).status, 401);
  assert.equal((await call('GET', '/api/admin/me', undefined, { Cookie: 'o3d_admin=made-up-value' })).status, 401);
  const out = await call('POST', '/api/admin/logout', undefined, { ...cookie, Origin: base });
  assert.equal(out.status, 200); assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await call('GET', '/api/admin/me', undefined, cookie)).status, 401);
});

test('the pages take their fonts from us, and may not ask another site for them', async () => {
  for (const page of ['/', '/admin.html']) {
    const r = await fetch(base + page), policy = r.headers.get('content-security-policy');
    assert.match(policy, /style-src 'self' 'unsafe-inline';/); assert.match(policy, /font-src 'self';/);
    const html = await r.text();
    assert.match(html, /href="fonts\/fonts\.css"/); assert.doesNotMatch(html, /googleapis|gstatic/);
  }
  const css = await (await fetch(base + '/fonts/fonts.css')).text();
  const files = new Set([...css.matchAll(/url\((.*?)\)/g)].map(m => m[1]));
  assert.equal(files.size, 10);
  for (const f of files) {
    const r = await fetch(`${base}/fonts/${f}`);
    assert.equal(r.status, 200, f); assert.equal(r.headers.get('content-type'), 'font/woff2');
    assert.equal(Buffer.from(await r.arrayBuffer()).toString('latin1', 0, 4), 'wOF2', f);
  }
});

test('admin login: 5 tries a minute per address', async () => {
  const ip = '203.0.113.77';
  for (let i = 0; i < 5; i++) assert.equal((await login('nope', ip)).status, 401);
  const r = await login(undefined, ip);
  assert.equal(r.status, 429); assert.equal(r.headers.get('retry-after'), '60');
  assert.equal((await login()).status, 200, 'another address can still log in');
});

test('admin login: a visitor cannot get more tries by writing another address in the headers', async () => {
  const tries = (n, headers) => Promise.all(Array.from({ length: n }, (_, i) => call('POST', '/api/admin/login', { password: 'nope' }, headers(i)).then(r => r.status)));
  const count = (list, s) => list.filter(x => x === s).length;
  const cf = await tries(7, i => ({ 'X-Real-IP': '203.0.113.90', 'CF-Connecting-IP': `198.18.0.${i}` }));
  assert.deepEqual([count(cf, 401), count(cf, 429)], [5, 2]);
  const xff = await tries(7, i => ({ 'X-Forwarded-For': `198.18.1.${i}, 203.0.113.91` }));
  assert.deepEqual([count(xff, 401), count(xff, 429)], [5, 2]);
});

test('admin login: 20 wrong passwords a minute from everybody together, then nobody can try', async () => {
  const other = createApp({ cfg: config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', ADMIN_PASSWORD: 'parola-segreta-lunga' }), db: openDb(':memory:'), team: loadTeam(),
    mailer: { send: async () => ({ sent: false }) }, fetchImpl: fakeFetch, log: quiet });
  await new Promise(r => other.server.listen(0, '127.0.0.1', r));
  try {
    let n = 0;
    const attempt = async password => (await fetch(`http://127.0.0.1:${other.server.address().port}/api/admin/login`, { method: 'POST', body: JSON.stringify({ password }), headers: { 'X-Real-IP': `198.18.2.${++n}` } })).status;
    for (let i = 0; i < 25; i++) assert.equal(await attempt('parola-segreta-lunga'), 200, 'right passwords do not count');
    for (let i = 0; i < 20; i++) assert.equal(await attempt('nope'), 401);
    assert.equal(await attempt('nope'), 429);
    assert.equal(await attempt('parola-segreta-lunga'), 429);
  } finally { await other.close(); }
});

test('without ADMIN_PASSWORD the login says so with 403; ADMIN_TOKEN still works', async () => {
  const other = createApp({ cfg: config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', ADMIN_TOKEN: 'admin-secret' }), db: openDb(':memory:'), team: loadTeam(),
    mailer: { send: async () => ({ sent: false }) }, fetchImpl: fakeFetch, log: quiet });
  await new Promise(r => other.server.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${other.server.address().port}`;
    const r = await fetch(url + '/api/admin/login', { method: 'POST', body: JSON.stringify({ password: '' }) });
    assert.equal(r.status, 403); assert.match((await r.json()).error, /password/);
    assert.equal((await fetch(url + '/api/admin/agents', { headers: admin })).status, 200);
  } finally { await other.close(); }
});

test('the cookie opens every admin route, but a write needs this site as Origin', async () => {
  const cookie = { Cookie: cookieOf(await login()) }, a = newOffice();
  assert.equal((await call('GET', '/api/admin/sessions', undefined, cookie)).status, 200);
  assert.equal((await call('GET', '/api/admin/karma/wallets', undefined, cookie)).status, 200);
  assert.equal((await call('GET', '/api/admin/settings', undefined, cookie)).status, 200);
  // A write without Origin is refused on old and new routes alike; with this site's Origin it goes through.
  for (const [m, p, body] of [['PUT', '/api/admin/settings', { vat_percent: 22 }], ['POST', `/api/admin/sessions/${a.id}/orchestrator-token`, {}],
    ['POST', '/api/admin/catalog/buildings', { id: 'osm:w9', city: 'milan', name: 'A', address: 'B', floors: 2 }], ['POST', '/api/admin/karma/grant', { officeId: a.id, amount: 1, idempotencyKey: 'grant-cookie-1' }]]) {
    assert.ok([401, 403].includes((await call(m, p, body, cookie)).status), `${m} ${p} without Origin`);
    assert.equal((await call(m, p, body, { ...cookie, Origin: 'https://evil.example' })).status, 403, `${m} ${p} foreign Origin`);
    assert.ok([200, 201].includes((await call(m, p, body, { ...cookie, Origin: base })).status), `${m} ${p} with Origin`);
  }
  // Every new route is closed without the token or the cookie.
  for (const [m, p] of [['GET', '/api/admin/agents'], ['PUT', '/api/admin/agents/nina'], ['POST', '/api/admin/agents/nina/reset'], ['GET', '/api/admin/models'],
    ['GET', '/api/admin/settings'], ['PUT', '/api/admin/settings'], ['POST', '/api/admin/test-mail'], ['GET', '/api/admin/tools'], ['GET', '/api/admin/skills'],
    ['PUT', '/api/admin/skills/mia'], ['DELETE', '/api/admin/skills/mia'], ['GET', `/api/admin/sessions/${a.id}/runs`], ['GET', `/api/admin/sessions/${a.id}/runs/1`]]) {
    for (const h of [{}, { Authorization: 'Bearer nope' }, { Authorization: 'Bearer ' + a.viewer }]) assert.equal((await call(m, p, m === 'GET' ? undefined : {}, h)).status, 401, `${m} ${p}`);
  }
});

test('admin agents API: list, change, refuse in Italian, reset', async () => {
  const list = await call('GET', '/api/admin/agents', undefined, admin);
  assert.equal(list.body.agents.length, 10);
  assert.deepEqual(list.body.agents[0].steps.map(s => s.step), ['saluto', 'accoglienza', 'riunione', 'messaggio']);
  const put = await call('PUT', '/api/admin/agents/sara', { model: 'acme/fast-1', prompts: { stima: 'Parla di {{richiesta}}' } }, admin);
  assert.equal(put.status, 200); assert.equal(put.body.agent.model, 'acme/fast-1'); assert.equal(put.body.agent.custom, true);
  const bad = await call('PUT', '/api/admin/agents/sara', { temperature: 9 }, admin);
  assert.equal(bad.status, 400); assert.match(bad.body.error, /temperatura/);
  assert.equal((await call('PUT', '/api/admin/agents/nessuno', {}, admin)).status, 404);
  assert.equal((await call('POST', '/api/admin/agents/nessuno/reset', {}, admin)).status, 404);
  assert.equal((await call('GET', '/api/admin/agents/sara', undefined, admin)).status, 405);
  const reset = await call('POST', '/api/admin/agents/sara/reset', {}, admin);
  assert.equal(reset.body.agent.custom, false); assert.notEqual(reset.body.agent.model, 'acme/fast-1');
});

test('admin agents API: tools, skills, effort and steps, with the defaults to go back to; a name that does not exist is refused', async () => {
  const { tools } = (await call('GET', '/api/admin/tools', undefined, admin)).body, { skills } = (await call('GET', '/api/admin/skills', undefined, admin)).body;
  assert.ok(tools.length > 3 && tools.every(t => t.name && t.label && t.what));
  assert.ok(skills.length > 3 && skills.every(s => s.shipped && !s.custom && s.agents.length));
  const patch = { tools: [tools[0].name], skills: [skills[0].id], effort: 'high', max_steps: 20 };
  const a = (await call('PUT', '/api/admin/agents/sara', { ...patch, temperature: 1, prompts: { stima: 'Mio' } }, admin)).body.agent;
  assert.deepEqual({ tools: a.tools, skills: a.skills, effort: a.effort, max_steps: a.max_steps }, patch);
  assert.equal(a.defaults.temperature, 0.4);
  const step = a.steps.find(s => s.step === 'stima');
  assert.equal(step.text, 'Mio'); assert.match(step.base, new RegExp('compito|stima', 'i')); assert.equal(a.steps.find(s => s.step === 'bozza').base, undefined);
  for (const bad of [{ tools: ['volare'] }, { skills: ['volare'] }]) {
    const r = await call('PUT', '/api/admin/agents/sara', bad, admin);
    assert.equal(r.status, 400); assert.match(r.body.error, /«volare» non esiste/);
  }
  assert.equal((await call('POST', '/api/admin/agents/sara/reset', {}, admin)).body.agent.custom, false);
});

test('admin skills API: write one, change one of ours and take ours back, refuse in Italian', async () => {
  const mine = { title: 'Scrivere una mail', use_when: 'Quando serve una mail.', body: 'Frasi corte.' }, at = id => '/api/admin/skills/' + id;
  assert.deepEqual((await call('PUT', at('mail'), mine, admin)).body.skill, { id: 'mail', ...mine, agents: [], shipped: false, custom: true });
  assert.equal((await call('PUT', at('mail'), { body: '' }, admin)).status, 400);
  assert.match((await call('PUT', at('Mail!'), mine, admin)).body.error, /nome breve/);
  const ours = (await call('GET', '/api/admin/skills', undefined, admin)).body.skills.find(s => s.shipped);
  assert.equal((await call('PUT', at(ours.id), { title: 'Altro titolo' }, admin)).body.skill.custom, true);
  assert.deepEqual((await call('DELETE', at(ours.id), undefined, admin)).body.skill, ours);
  await call('PUT', '/api/admin/agents/sara', { skills: ['mail', ours.id] }, admin);
  assert.equal((await call('DELETE', at('mail'), undefined, admin)).body.skill, null);
  assert.deepEqual((await call('GET', '/api/admin/agents', undefined, admin)).body.agents.find(a => a.id === 'sara').skills, [ours.id], 'a skill that is gone leaves the agents');
  await call('POST', '/api/admin/agents/sara/reset', {}, admin);
  assert.equal((await call('DELETE', at('mail'), undefined, admin)).status, 404);
  assert.equal((await call('POST', at('mail'), mine, admin)).status, 405);
  assert.equal((await call('POST', at('mail') + '/reset', {}, admin)).status, 404);
});

test('the log of the agents: the runs of an office without their texts, one run in full, never from another office', async () => {
  const a = newOffice(), b = newOffice(), at = (o, n = '') => `/api/admin/sessions/${o.id}/runs${n}`;
  const add = db.raw.prepare("INSERT INTO runs (session_id, agent_id, kind, parent_id, status, steps, error, data, result, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, '{\"nota\":\"testo privato\"}', '\"testo privato\"', 1, 2)");
  const first = Number(add.run(a.id, 'paolo', 'lavoro', null, 'waiting', 2, null).lastInsertRowid), second = Number(add.run(a.id, 'luca', 'tipo_nuovo', first, 'failed', 1, 'Credito finito').lastInsertRowid);
  const event = db.raw.prepare('INSERT INTO run_events (run_id, seq, at, type, data) VALUES (?, ?, 1, ?, ?)');
  event.run(first, 1, 'message', JSON.stringify({ role: 'user', content: 'testo privato' }));
  event.run(first, 2, 'message', JSON.stringify({ role: 'assistant', content: 'Ecco', reasoning_details: [{ data: 'cifrato' }] }));
  const list = await call('GET', at(a), undefined, admin);
  assert.deepEqual(list.body.runs, [
    { id: first, agent: 'paolo', name: 'Paolo', kind: 'lavoro', parent: null, status: 'waiting', steps: 2, error: null, created_at: 1, updated_at: 2 },
    { id: second, agent: 'luca', name: 'Luca', kind: 'tipo_nuovo', parent: first, status: 'failed', steps: 1, error: 'Credito finito', created_at: 1, updated_at: 2 }]);
  const one = (await call('GET', at(a, '/' + first), undefined, admin)).body;
  assert.equal(one.run.id, first);
  assert.deepEqual(one.events, [{ seq: 1, at: 1, type: 'message', data: { role: 'user', content: 'testo privato' } }, { seq: 2, at: 1, type: 'message', data: { role: 'assistant', content: 'Ecco' } }]);
  assert.deepEqual((await call('GET', at(b), undefined, admin)).body.runs, []);
  assert.equal((await call('GET', at(b, '/' + first), undefined, admin)).status, 404, 'the run of another office');
  assert.equal((await call('GET', at(a, '/999999'), undefined, admin)).status, 404);
  assert.equal((await call('GET', at({ id: 'abcdefghijklmnop1234' }), undefined, admin)).status, 404);
  assert.equal((await call('POST', at(a), {}, admin)).status, 405);
  assert.equal((await call('GET', at(a, '/' + first), undefined, { Authorization: 'Bearer ' + a.viewer })).status, 401, 'the client never reads it');
});

test('admin settings: values and only yes/no for the services; models from OpenRouter, kept for an hour; test mail', async () => {
  const r = await call('GET', '/api/admin/settings', undefined, admin);
  assert.deepEqual(r.body.status, { openrouter: true, smtp: true, stripe: false, stripeWebhook: false, whatsapp: false });
  assert.deepEqual(r.body.messages, { failed: 0 });
  assert.equal(r.body.settings.vat_percent, 22);
  const put = await call('PUT', '/api/admin/settings', { quote_auto_send: true, price_list: 'Ora: 60 €' }, admin);
  assert.equal(put.body.settings.quote_auto_send, true);
  const bad = await call('PUT', '/api/admin/settings', { vat_percent: 'tanto' }, admin);
  assert.equal(bad.status, 400); assert.match(bad.body.error, /IVA/);
  await call('PUT', '/api/admin/settings', { quote_auto_send: false, price_list: '' }, admin);
  fakeFetch.modelCalls = 0;
  const models = await call('GET', '/api/admin/models', undefined, admin);
  assert.deepEqual(models.body.models, [{ id: 'acme/fast-1', name: 'Acme Fast' }, { id: 'acme/smart-2', name: 'acme/smart-2' },
    { id: 'acme/tools-3', name: 'Acme Tools', usd_in: 3, usd_out: 15, tools: true, reasoning: false }, { id: 'acme/auto', name: 'acme/auto', tools: false, reasoning: false }],
  'dollars for a million tokens; no price when it is missing or depends');
  await call('GET', '/api/admin/models', undefined, admin);
  assert.equal(fakeFetch.modelCalls, 1);
  sent = [];
  assert.deepEqual((await call('POST', '/api/admin/test-mail', { to: 'admin@example.com' }, admin)).body, { sent: true });
  assert.equal(sent[0].to, 'admin@example.com');
  assert.equal((await call('POST', '/api/admin/test-mail', { to: 'non-una-mail' }, admin)).status, 400);
});

test('Nina takes her model, greeting and message template from the admin settings; the chat keeps the raw text', async () => {
  await call('PUT', '/api/admin/agents/nina', { model: 'acme/nina-3', temperature: 0.7, prompts: { saluto: 'Salve, sono Nina!', accoglienza: 'Messaggio del cliente: {{messaggio}}' } }, admin);
  try {
    fakeFetch.calls = [];
    const first = await (await post('/api/onboarding/chat', {}, { 'X-Real-IP': '192.0.2.50' })).json();
    assert.equal(first.reply, 'Salve, sono Nina!');
    modelReplies.push({ content: 'Che bello!' });
    await post('/api/onboarding/chat', { chatId: first.chatId, text: 'Vorrei un sito' });
    const req = fakeFetch.calls[0];
    assert.equal(req.model, 'acme/nina-3'); assert.equal(req.temperature, 0.7);
    assert.match(req.messages[0].content, /^Sei Nina/);
    assert.equal(req.messages[1].role, 'system'); assert.match(req.messages[1].content, /assistente AI, non una persona/);
    assert.deepEqual(req.messages.slice(2), [{ role: 'assistant', content: 'Salve, sono Nina!' }, { role: 'user', content: 'Messaggio del cliente: Vorrei un sito' }]);
    assert.deepEqual(db.getChat(first.chatId).messages.map(m => m.content), ['Salve, sono Nina!', 'Vorrei un sito', 'Che bello!']);
  } finally { await call('POST', '/api/admin/agents/nina/reset', {}, admin); }
});

// ---- Package B: the meeting, the quote, the client's questions and documents ----

test('every route of the project path checks its key', async () => {
  const a = newOffice(), b = newOffice();
  for (const [m, p] of [['GET', ''], ['GET', '/documents/1'], ['POST', '/documents/1/save'], ['POST', '/documents/1/approve'], ['POST', '/retry'], ['POST', '/quote/approve'], ['POST', '/quote/revise'], ['POST', '/quote/redo'], ['POST', '/team-questions'], ['GET', '/drafts/1'], ['POST', '/drafts/1/approve'], ['POST', '/drafts/1/changes']])
    for (const h of [{}, { Authorization: 'Bearer nope' }, { Authorization: 'Bearer ' + a.viewer }])
      assert.equal((await call(m, `/api/admin/sessions/${a.id}${p}`, m === 'GET' ? undefined : {}, h)).status, 401, `${m} admin ${p}`);
  for (const [m, p] of [['GET', 'project'], ['GET', 'documents/1'], ['POST', 'quote/questions'], ['POST', 'answers'], ['GET', 'drafts/1'], ['POST', 'drafts/1/approve'], ['POST', 'drafts/1/changes'], ['POST', 'messages']])
    for (const h of [{}, { Authorization: 'Bearer ' + b.viewer }, { Authorization: 'Bearer ' + a.orch }, { 'X-Office-Token': a.orch }])
      assert.equal((await call(m, `/api/s/${a.id}/${p}`, m === 'GET' ? undefined : { text: 'Ciao?' }, h)).status, 401, `${m} client ${p}`);
  assert.equal((await call('GET', '/api/admin/sessions/abcdefghijklmnop1234', undefined, admin)).status, 404);
  const fresh = await call('GET', `/api/s/${a.id}/project`, undefined, { Authorization: 'Bearer ' + a.viewer });
  assert.equal(fresh.status, 200); assert.equal(fresh.body.meeting, null); assert.equal(fresh.body.quote, null);
});

test('from the brief to a sent quote: the meeting runs by itself, the client never sees the draft, then asks Giulio', async () => {
  await call('PUT', '/api/admin/settings', { services: SERVICES }, admin);
  try {
    sent = [];
    const s = (await call('POST', '/api/admin/sessions', { brief, mail: false, meeting: true }, admin)).body;
    const key = { Authorization: 'Bearer ' + s.url.split('#k=')[1] };
    await app.pipeline.running(s.id);
    let p = (await call('GET', `/api/s/${s.id}/project`, undefined, key)).body;
    assert.equal(p.stage, 'quote_draft'); assert.equal(p.quote, null, 'the draft is not shown'); assert.equal(p.meeting.status, 'done');
    assert.deepEqual(p.meeting.attendees.map(x => x.id), ['marta', 'luca', 'paolo', 'giulio']);
    const v = (await call('GET', `/api/admin/sessions/${s.id}`, undefined, admin)).body;
    assert.equal(v.session.email, 'mario@example.com'); assert.equal(v.quotes[0].status, 'draft'); assert.equal(v.meeting.contributions.length, 2);
    assert.equal((await call('POST', `/api/admin/sessions/${s.id}/quote/revise`, undefined, admin)).status, 400);
    const ok = await call('POST', `/api/admin/sessions/${s.id}/quote/approve`, {}, admin);
    assert.equal(ok.status, 200); assert.equal(ok.body.quotes[0].status, 'sent');
    assert.equal((await call('POST', `/api/admin/sessions/${s.id}/quote/approve`, {}, admin)).status, 409);
    assert.equal((await call('POST', `/api/admin/sessions/${s.id}/retry`, undefined, admin)).status, 409);
    p = (await call('GET', `/api/s/${s.id}/project`, undefined, key)).body;
    assert.deepEqual([p.stage, p.quote.total_cents, p.quote.deposit_cents, p.canPay.deposit, p.questionsLeft], ['quote', 73200, 36600, true, 10]);
    assert.ok(!JSON.stringify(p).includes('mario@'));
    assert.ok(sent.some(m => m.to === 'mario@example.com' && /preventivo/.test(m.subject)));
    // Questions: 201 with the answer; checked; at most 3 a minute per office.
    const q = await call('POST', `/api/s/${s.id}/quote/questions`, { text: 'Il dominio è incluso?' }, key);
    assert.equal(q.status, 201);
    assert.deepEqual([q.body.question, q.body.answer, q.body.questionsLeft, typeof q.body.at], ['Il dominio è incluso?', 'Certo, è incluso.', 9, 'number']);
    assert.equal((await call('POST', `/api/s/${s.id}/quote/questions`, { text: 'x'.repeat(1001) }, key)).status, 400);
    assert.equal((await call('POST', `/api/s/${s.id}/quote/questions`, { text: 'Ok?', extra: 1 }, key)).status, 400);
    const busy = await call('POST', `/api/s/${s.id}/quote/questions`, { text: 'E i tempi?' }, key);
    assert.equal(busy.status, 429); assert.equal(busy.headers.get('retry-after'), '60');
    assert.deepEqual((await call('GET', `/api/s/${s.id}/project`, undefined, key)).body.questions.map(x => x.question), ['Il dominio è incluso?']);
    assert.equal((await call('GET', `/api/s/${s.id}/documents/1`, undefined, key)).status, 404);
    assert.equal((await call('GET', `/api/admin/sessions/${s.id}/documents/1`, undefined, admin)).status, 404);
  } finally { await call('PUT', '/api/admin/settings', { services: DEFAULT_SERVICES }, admin); }
});

test('the team’s questions: a person sends them, the client answers with their key, and the quote is written again', async () => {
  await call('PUT', '/api/admin/settings', { services: SERVICES }, admin);
  try {
    const s = (await call('POST', '/api/admin/sessions', { brief: { ...brief, note: 'Domanda segreta' }, mail: false, meeting: true }, admin)).body;
    const key = { Authorization: 'Bearer ' + s.url.split('#k=')[1] }, at = `/api/admin/sessions/${s.id}`, mine = `/api/s/${s.id}`;
    await app.pipeline.running(s.id);
    assert.deepEqual((await call('GET', `${mine}/project`, undefined, key)).body.teamQuestions, []);
    const [q] = (await call('GET', at, undefined, admin)).body.teamQuestions;
    for (const body of [undefined, {}, { questions: [] }, { questions: 'x' }, { questions: [{ id: q.id, text: 'Ok?' }], extra: 1 }]) assert.equal((await call('POST', `${at}/team-questions`, body, admin)).status, 400);
    assert.equal((await call('POST', `${at}/quote/redo`, {}, admin)).status, 409, 'no answers yet');
    assert.equal((await call('POST', `${at}/team-questions`, { questions: [{ id: q.id, text: q.question }] }, admin)).status, 200);
    assert.deepEqual((await call('GET', `${mine}/project`, undefined, key)).body.teamQuestions.map(x => [x.id, x.question, x.answer]), [[q.id, 'Quante foto hai?', null]]);
    assert.equal((await call('GET', `${mine}/answers`, undefined, key)).status, 405);
    assert.equal((await call('POST', `${mine}/answers`, { answers: [{ id: q.id, text: 'Trenta' }], extra: 1 }, key)).status, 400);
    const ok = await call('POST', `${mine}/answers`, { answers: [{ id: q.id, text: 'Trenta' }] }, key);
    assert.deepEqual([ok.status, ok.body.teamQuestions[0].answer, ok.body.quote], [200, 'Trenta', null]);
    // Another office cannot answer it, and somebody who insists has to wait.
    const other = newOffice();
    assert.equal((await call('POST', `/api/s/${other.id}/answers`, { answers: [{ id: q.id, text: 'Io' }] }, { Authorization: 'Bearer ' + other.viewer })).status, 404);
    for (let i = 0; i < 4; i++) assert.equal((await call('POST', `${mine}/answers`, { answers: [{ id: q.id, text: 'Ancora' }] }, key)).status, 409);
    assert.equal((await call('POST', `${mine}/answers`, { answers: [{ id: q.id, text: 'Ancora' }] }, key)).status, 429);
    assert.equal((await call('POST', `${at}/quote/redo`, undefined, admin)).status, 200);
    await app.pipeline.running(s.id);
    assert.deepEqual((await call('GET', at, undefined, admin)).body.quotes.map(x => [x.version, x.status]), [[2, 'draft'], [1, 'superseded']]);
  } finally { await call('PUT', '/api/admin/settings', { services: DEFAULT_SERVICES }, admin); }
});

test('a draft reaches the client only when a person sends it; the client asks for changes, then approves, and writes to who made it', async () => {
  await call('PUT', '/api/admin/settings', { services: SERVICES }, admin);
  try {
    const s = (await call('POST', '/api/admin/sessions', { brief, mail: false, meeting: true }, admin)).body;
    const key = { Authorization: 'Bearer ' + s.url.split('#k=')[1] }, at = `/api/admin/sessions/${s.id}`, mine = `/api/s/${s.id}`;
    await app.pipeline.running(s.id);
    assert.equal((await call('POST', `${mine}/messages`, { to: 'marta', text: 'Ciao' }, key)).status, 409, 'before the work there is Giulio');
    await call('POST', `${at}/quote/approve`, {}, admin);
    await call('POST', `${at}/payments`, { kind: 'deposit' }, admin);
    await settled(app.pipeline, s.id);
    const [d] = (await call('GET', at, undefined, admin)).body.drafts;
    assert.deepEqual([d.status, (await call('GET', `${at}/drafts/${d.id}`, undefined, admin)).body.body], ['admin', 'Testo della bozza']);
    // Not sent yet: for the client it does not exist, and cannot be approved.
    const none = await call('GET', `${mine}/drafts/999999`, undefined, key);
    const hidden = await call('GET', `${mine}/drafts/${d.id}`, undefined, key);
    assert.deepEqual([hidden.status, hidden.body], [404, none.body]);
    assert.ok([404, 409].includes((await call('POST', `${mine}/drafts/${d.id}/approve`, {}, key)).status));
    assert.ok(!JSON.stringify((await call('GET', `${mine}/project`, undefined, key)).body).includes('Testo della bozza'));
    // The routes check the method, the fields and the number.
    assert.equal((await call('GET', `${at}/drafts/${d.id}/approve`, undefined, admin)).status, 405);
    assert.equal((await call('POST', `${at}/drafts/${d.id}`, {}, admin)).status, 405);
    assert.equal((await call('POST', `${at}/drafts/${d.id}/changes`, { comments: [{ text: 'No' }], action: 'approve' }, admin)).status, 400);
    assert.equal((await call('POST', `${at}/drafts/999999/approve`, {}, admin)).status, 404);
    sent = [];
    const ok = await call('POST', `${at}/drafts/${d.id}/approve`, { title: 'La tua home' }, admin);
    assert.deepEqual([ok.status, ok.body.drafts[0].status, ok.body.drafts[0].title], [200, 'client', 'La tua home']);
    assert.ok(sent.some(m => m.to === 'mario@example.com'), 'the client is told');
    const read = await call('GET', `${mine}/drafts/${d.id}`, undefined, key);
    assert.deepEqual([read.status, read.body.title, read.body.body, 'review' in read.body], [200, 'La tua home', 'Testo della bozza', false]);
    // Another office, with its own good key, finds nothing.
    const other = newOffice(), theirs = { Authorization: 'Bearer ' + other.viewer };
    assert.equal((await call('GET', `/api/s/${other.id}/drafts/${d.id}`, undefined, theirs)).status, 404);
    assert.ok([404, 409].includes((await call('POST', `/api/s/${other.id}/drafts/${d.id}/approve`, {}, theirs)).status));
    // Changes: the author writes a new version, and that one waits for a person again.
    assert.equal((await call('GET', `${mine}/drafts/${d.id}/changes`, undefined, key)).status, 405);
    for (const body of [undefined, {}, { comments: [] }, { comments: [{ text: '' }] }, { comments: [{ text: 'x', x: 2, y: 0 }] }, { comments: [{ text: 'x' }], extra: 1 }])
      assert.equal((await call('POST', `${mine}/drafts/${d.id}/changes`, body, key)).status, 400, JSON.stringify(body));
    assert.equal((await call('POST', `${mine}/drafts/${d.id}/changes`, { comments: [{ text: 'Più grande', x: 0.5, y: 0.1 }] }, key)).status, 200);
    await settled(app.pipeline, s.id);
    assert.equal((await call('POST', `${mine}/drafts/${d.id}/approve`, {}, key)).status, 409, 'the old version can no longer be approved');
    const second = (await call('GET', at, undefined, admin)).body.drafts.find(x => x.status === 'admin');
    assert.equal(second.version, 2);
    await call('POST', `${at}/drafts/${second.id}/approve`, undefined, admin);
    // A message to Marta: 201 at once, the answer comes later on the page.
    assert.equal((await call('GET', `${mine}/messages`, undefined, key)).status, 405);
    assert.equal((await call('POST', `${mine}/messages`, { to: 'marta', text: 'Ciao', from: 'admin' }, key)).status, 400);
    assert.equal((await call('POST', `${mine}/messages`, { to: 'nessuno', text: 'Ciao' }, key)).status, 404);
    assert.equal((await call('POST', `${mine}/messages`, { to: 'marta', text: 'Si può fare blu?', draft: second.id }, key)).status, 201);
    await settled(app.pipeline, s.id);
    assert.deepEqual((await call('GET', `${mine}/project`, undefined, key)).body.chat.map(x => x.text), ['Si può fare blu?', 'Certo, lo facciamo così.']);
    assert.equal((await call('POST', `${mine}/drafts/${second.id}/approve`, {}, key)).status, 200);
    let last; for (let i = 0; i < 6; i++) last = await call('POST', `${mine}/messages`, { to: 'marta', text: '' }, key);
    assert.deepEqual([last.status, last.headers.get('retry-after')], [429, '60']);
  } finally { await call('PUT', '/api/admin/settings', { services: DEFAULT_SERVICES }, admin); }
});

test('a document stays a draft until the admin approves it: the client gets the same answer as for a number that does not exist', async () => {
  await call('PUT', '/api/admin/settings', { services: SERVICES }, admin);
  try {
    const s = (await call('POST', '/api/admin/sessions', { brief, mail: false, meeting: true }, admin)).body, viewer = s.url.split('#k=')[1];
    const key = { Authorization: 'Bearer ' + viewer }, at = `/api/admin/sessions/${s.id}`;
    await app.pipeline.running(s.id);
    await call('POST', `${at}/quote/approve`, {}, admin);
    assert.equal((await call('POST', `${at}/payments`, { kind: 'deposit' }, admin)).status, 200);
    await approveAll(app.pipeline, s.id);                          // the pieces are approved: Livia writes the last papers
    const n = (await call('GET', at, undefined, admin)).body.documents.find(d => d.status === 'draft').n, one = v => v.body.documents.find(d => d.n === n);
    assert.equal(one(await call('POST', `${at}/documents/${n}/save`, { title: 'Zibellino', body: 'Lo zafferano segreto' }, admin)).title, 'Zibellino');
    const hidden = await call('GET', `/api/s/${s.id}/documents/${n}`, undefined, key), none = await call('GET', `/api/s/${s.id}/documents/99`, undefined, key);
    assert.deepEqual([hidden.status, hidden.body], [404, { error: 'Documento non trovato.' }]); assert.deepEqual([hidden.status, hidden.body], [none.status, none.body]);
    // Every answer the client's key and the orchestrator's token can get, and the first message of the WebSocket.
    const w = await watch(s.id, viewer); await tick();
    const hook = await call('POST', `/api/s/${s.id}/hook`, { hook_event_name: 'Notification', session_id: 'paolo' }, { 'X-Office-Token': s.orchestratorToken });
    assert.equal(hook.status, 200);
    const all = JSON.stringify([w.msgs, hook.body, (await call('GET', `/api/s/${s.id}/project`, undefined, key)).body, (await call('GET', `/api/s/${s.id}/state`, undefined, key)).body]);
    assert.match(all, /"documentsWaiting":1/); assert.match(all, /una persona lo controlla/);
    for (const word of ['Zibellino', 'zafferano']) assert.ok(!all.includes(word), word);
    // The routes check their method, their body and the number.
    assert.equal((await call('GET', `${at}/documents/${n}/approve`, undefined, admin)).status, 405);
    assert.equal((await call('POST', `${at}/documents/${n}`, {}, admin)).status, 405);
    assert.equal((await call('POST', `${at}/documents/${n}/save`, undefined, admin)).status, 400);
    assert.equal((await call('POST', `${at}/documents/${n}/save`, { body: 'x'.repeat(20001) }, admin)).status, 400);
    assert.equal((await call('POST', `${at}/documents/99/approve`, {}, admin)).status, 404);
    const ok = await call('POST', `${at}/documents/${n}/approve`, undefined, admin);
    assert.equal(ok.status, 200); assert.equal(one(ok).status, 'approved');
    assert.equal((await call('POST', `${at}/documents/${n}/approve`, undefined, admin)).status, 409);
    const read = await call('GET', `/api/s/${s.id}/documents/${n}`, undefined, key);
    assert.deepEqual([read.status, read.body.title, read.body.body], [200, 'Zibellino', 'Lo zafferano segreto']);
    await tick(); w.ws.close();
    assert.ok(w.msgs.some(m => m.type === 'event' && m.event.session.activity === 'Documento consegnato: Zibellino'));
  } finally { await call('PUT', '/api/admin/settings', { services: DEFAULT_SERVICES }, admin); }
});

test('an office made by the admin has no meeting unless the body asks for one', async () => {
  const s = (await call('POST', '/api/admin/sessions', { brief, mail: false }, admin)).body;
  await app.pipeline.running(s.id);
  const key = { Authorization: 'Bearer ' + s.url.split('#k=')[1] };
  const p = (await call('GET', `/api/s/${s.id}/project`, undefined, key)).body;
  assert.equal(p.meeting, null); assert.equal(p.quote, null);
});

test('the price list is public without our hours, and a changed price shows at once', async () => {
  const list = (await call('GET', '/api/services')).body.services;
  assert.deepEqual(list.map(x => x.nome), DEFAULT_SERVICES.map(x => x.nome));
  assert.ok(!JSON.stringify(list).includes('"ore"') && !JSON.stringify(list).includes('"codice"'));
  assert.equal((await call('PUT', '/api/admin/settings', { services: SERVICES })).status, 401);
  try {
    await call('PUT', '/api/admin/settings', { services: SERVICES }, admin);
    assert.deepEqual((await call('GET', '/api/services')).body.services, [{ id: 'siti', nome: 'Siti', sommario: 'Siti chiari.', voci: [{ nome: 'Design', compreso: 'Bozze e mockup.', unita: 'progetto', prezzo_cents: 60000 }] }]);
    const bad = await call('PUT', '/api/admin/settings', { services: [{ ...SERVICES[0], voci: [{ ...SERVICES[0].voci[0], prezzo_cents: 0 }] }] }, admin);
    assert.equal(bad.status, 400); assert.match(bad.body.error, /prezzo di «Design»/);
  } finally { await call('PUT', '/api/admin/settings', { services: DEFAULT_SERVICES }, admin); }
});
