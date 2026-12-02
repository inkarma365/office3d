import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { openDb } from './db.js';
import { loadTeam } from './tenants.js';
import { createApp } from './server.js';
import { config } from './config.js';
import { checkBrief, validEmail } from './onboarding.js';
import { Store } from './store.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const quiet = { log() {}, error() {}, warn() {} };
let app, base, host, db, sent = [], modelReplies = [];

// A fake OpenRouter: answers with whatever the test queued next.
const fakeFetch = async (url, init) => {
  const body = JSON.parse(init.body); fakeFetch.calls.push(body);
  const next = modelReplies.shift() || { content: 'Ok!' };
  return { ok: true, json: async () => ({ choices: [{ message: next }] }), text: async () => '' };
};
fakeFetch.calls = [];

before(async () => {
  db = openDb(':memory:');
  const cfg = config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', OPENROUTER_API_KEY: 'test', ADMIN_TOKEN: 'admin-secret', LIMIT_CHATS_PER_IP_DAY: '3' });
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
  assert.equal(snap.sessions.length, 8);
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
