// The outbox and WhatsApp together, with a fake Meta and a fake mail server: no network and no real keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from './db.js';
import { config } from './config.js';
import { loadTeam } from './tenants.js';
import { createApp } from './server.js';
import { createOutbox } from './outbox.js';
import { createWhatsapp, createWhatsappInbox, isStop } from './whatsapp.js';
import { createClientContacts, toE164, CONSENT_TEXT } from './client-contacts.js';

const SECRET = 'app-secret', MINUTE = 60_000, HOUR = 60 * MINUTE;
const WA = { token: 'tok-segreto', phoneNumberId: '555', appSecret: SECRET, verifyToken: 'parola' };
const sign = body => 'sha256=' + crypto.createHmac('sha256', SECRET).update(body).digest('hex');
const ok = data => ({ ok: true, status: 200, json: async () => data });
const refused = (status, code) => ({ ok: false, status, json: async () => ({ error: { code, message: 'numero +393331234567' } }) });
const netError = code => Object.assign(new TypeError('fetch failed'), { cause: { code } });
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.from('immagine')]);

function setup({ wa = WA, smtp = true, onIncoming } = {}) {
  const db = openDb(':memory:'), clock = { t: 1_800_000_000_000 }, now = () => clock.t, logs = [], calls = [], mails = [], incoming = [];
  const log = { log: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')), warn() {} };
  const meta = { next: [] };                                       // answers in order: a value, or a function that may throw
  let n = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init, json: typeof init.body === 'string' ? JSON.parse(init.body) : null });
    const next = meta.next.shift(), r = typeof next === 'function' ? await next() : next;
    return r || ok(url.endsWith('/media') ? { id: 'MEDIA' } : { contacts: [{ wa_id: '393331234567' }], messages: [{ id: `wamid.${++n}` }] });
  };
  const post = { next: [] };
  const mailer = { configured: smtp, async send(m) { mails.push(m); const e = post.next.shift(); if (e) throw e; return { sent: true }; } };
  const whatsapp = createWhatsapp({ ...wa, fetchImpl }), contacts = createClientContacts(db.raw, { now });
  const make = () => createOutbox({ db, mailer, whatsapp, contacts, cfg: { publicUrl: 'https://office.example.test' }, log, now });
  const outbox = make();
  const inbox = createWhatsappInbox({ db, whatsapp, outbox, contacts, log, now, onIncoming: onIncoming || (m => { incoming.push(m); }) });
  const office = (project = 'Sito Rossi') => db.createSession({ clientName: 'Mario Rossi', email: 'mario@example.com', project, brief: {} }).id;
  const agree = (id, phone = '333 123 4567') => contacts.save(id, { phone, consent: CONSENT_TEXT });
  const hook = value => { const body = Buffer.from(JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '555' }, ...value } }] }] })); return inbox.receive(body, sign(body)); };
  const says = (text, o = {}) => hook({ messages: [{ from: '393331234567', id: `in.${++n}`, timestamp: String(clock.t / 1000), type: 'text', text: { body: text }, ...o }] });
  const row = (id, channel) => outbox.list(id).find(r => r.channel === channel);
  return { db, clock, logs, calls, mails, incoming, meta, post, outbox, make, inbox, contacts, whatsapp, office, agree, hook, says, row };
}

test('the same key leaves once, on each channel, and a message lives and dies with the transaction of its event', async () => {
  const s = setup(), id = s.office(); s.agree(id);
  const a = s.outbox.notifyClient(id, 'quote_ready', { key: 1 }), b = s.outbox.notifyClient(id, 'quote_ready', { key: 1 });
  assert.deepEqual(a, b); assert.ok(a.email && a.whatsapp);
  await Promise.all([s.outbox.run(), s.outbox.run()]); await s.outbox.run();
  s.outbox.notifyClient(id, 'quote_ready', { key: 1 }); await s.outbox.run();
  assert.equal(s.mails.length, 1); assert.equal(s.calls.length, 1);
  assert.equal(s.outbox.put({ office: id, channel: 'email', kind: 'quote_ready', key: 'quote_ready:1' }).added, false);
  s.db.raw.exec('BEGIN'); s.outbox.notifyClient(id, 'quote_ready', { key: 2 }); s.db.raw.exec('ROLLBACK');
  await s.outbox.run();
  assert.equal(s.mails.length, 1, 'the event was undone, so was its message');
  assert.throws(() => s.outbox.notifyClient(id, 'question', { key: 1 }), /dati mancanti/);
  assert.throws(() => s.outbox.notifyClient(id, 'quote_ready', {}), /data.key/);
  assert.throws(() => s.outbox.notifyClient(id, 'altro', { key: 1 }), /sconosciuto/);
});

test('the templates have the names, the fields and the buttons that docs/deploy.md asks for', async () => {
  const s = setup(), id = s.office(); s.agree(id);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bozza-')), 'a.png'); fs.writeFileSync(file, PNG);
  s.outbox.notifyClient(id, 'quote_ready', { key: 1 });
  s.outbox.notifyClient(id, 'payment_received', { key: 1, payment: 'deposit', amountCents: 5000 });
  s.outbox.notifyClient(id, 'draft_ready', { key: 7, ref: '7', title: 'Home', image: file });
  s.outbox.notifyClient(id, 'draft_ready', { key: 8, ref: '8', title: 'Menu', image: '/non/esiste.png' });
  s.outbox.notifyClient(id, 'question', { key: 1, text: 'Hai\nun logo?', from: 'Marta' });
  s.outbox.notifyClient(id, 'work_done', { key: 1 });
  await s.outbox.run();
  assert.ok(s.outbox.list(id).every(r => r.status === 'sent'));
  const sent = s.calls.filter(c => c.json).map(c => c.json);
  assert.deepEqual(sent.map(x => x.template.name), ['preventivo_pronto', 'pagamento_ricevuto', 'bozza_pronta', 'bozza_pronta_testo', 'domanda_squadra', 'lavoro_pronto']);
  assert.equal(s.calls[0].url, 'https://graph.facebook.com/v27.0/555/messages');
  assert.equal(s.calls[0].headers.Authorization, 'Bearer tok-segreto');
  const link = { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: id }] };
  assert.equal(sent[0].to, '+393331234567');
  assert.deepEqual(sent[0].template, { name: 'preventivo_pronto', language: { code: 'it' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Mario' }] }, link] });
  assert.deepEqual(sent[2].template.components, [{ type: 'header', parameters: [{ type: 'image', image: { id: 'MEDIA' } }] }, { type: 'body', parameters: [{ type: 'text', text: 'Mario' }] }, link,
    { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: 'approva:7' }] }, { type: 'button', sub_type: 'quick_reply', index: '2', parameters: [{ type: 'payload', payload: 'modifiche:7' }] }]);
  assert.deepEqual(sent[4].template.components[0].parameters.map(p => p.text), ['Mario', 'Sito Rossi', 'Hai un logo?'], 'Meta refuses a new line in a field');
  const upload = s.calls.find(c => c.url.endsWith('/media')).body;
  assert.equal(upload.get('messaging_product'), 'whatsapp'); assert.equal(upload.get('type'), 'image/png'); assert.equal(upload.get('file').size, PNG.length);
  const draft = s.mails.find(m => m.subject.includes('bozza') && m.attachments);
  assert.match(draft.html, /cid:anteprima/); assert.equal(draft.attachments[0].cid, 'anteprima');
  assert.match(s.mails.at(-1).text, /link personale/);
});

test('what can pass is tried again, later each time; a real refusal is final', async () => {
  const s = setup(), id = s.office(); s.agree(id);
  s.outbox.notifyClient(id, 'work_done', { key: 1 });
  s.meta.next = [refused(429, 130429), refused(503), () => { throw netError('ECONNREFUSED'); }, null];
  s.post.next = [Object.assign(new Error('busy'), { code: 'EENVELOPE', responseCode: 451 }), Object.assign(new Error('x'), { code: 'ESOCKET', originalCode: 'ECONNREFUSED' }), Object.assign(new Error('x'), { code: 'EAUTH', responseCode: 535 })];
  await s.outbox.run(); await s.outbox.run();
  assert.equal(s.calls.length, 1, 'not before its time');
  assert.deepEqual([s.row(id, 'whatsapp').status, s.row(id, 'whatsapp').error, s.row(id, 'email').error], ['queued', 'meta_130429', 'smtp_451']);
  for (const wait of [1, 5, 15]) { s.clock.t += wait * MINUTE; await s.outbox.run(); }
  for (const c of ['whatsapp', 'email']) assert.deepEqual([s.row(id, c).status, s.row(id, c).attempts, s.row(id, c).error], ['sent', 4, null], c);

  s.outbox.notifyClient(id, 'work_done', { key: 2 });
  s.meta.next = [refused(400, 132001)]; s.post.next = [Object.assign(new Error('no such user mario@example.com'), { code: 'EENVELOPE', responseCode: 550 })];
  await s.outbox.run(); s.clock.t += 100 * HOUR; await s.outbox.run();
  assert.equal(s.calls.length, 5); assert.deepEqual(s.outbox.list(id).slice(2).map(r => [r.status, r.error]), [['failed', 'smtp_550'], ['failed', 'meta_132001']]);
  assert.equal(s.outbox.failures(), 2);

  s.outbox.notifyClient(id, 'work_done', { key: 3 }); s.meta.next = Array(20).fill(refused(500));
  for (let i = 0; i < 12; i++) { await s.outbox.run(); s.clock.t += 24 * HOUR; }
  assert.deepEqual([s.outbox.list(id).at(-1).status, s.outbox.list(id).at(-1).attempts], ['failed', 8], 'it gives up');
  assert.doesNotMatch(s.logs.join('\n'), /333|mario|tok-segreto/i, 'no number, address or key in the logs');
});

test('when nobody knows whether it left, it does not leave again; Meta’s status can solve the doubt', async () => {
  const s = setup(), id = s.office(); s.agree(id);
  s.outbox.notifyClient(id, 'quote_ready', { key: 1 });
  s.meta.next = [() => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); }]; s.post.next = [Object.assign(new Error('x'), { code: 'ETIMEDOUT', timeoutType: 'SOCKET_TIMEOUT' })];
  await s.outbox.run(); s.clock.t += 100 * HOUR; await s.outbox.run();
  assert.equal(s.calls.length, 1); assert.equal(s.mails.length, 1);
  assert.deepEqual(s.outbox.list(id).map(r => r.error), ['uncertain', 'uncertain']);
  s.hook({ statuses: [{ id: 'wamid.X', status: 'delivered', biz_opaque_callback_data: s.calls[0].json.biz_opaque_callback_data }] });
  assert.deepEqual([s.row(id, 'whatsapp').status, s.row(id, 'whatsapp').error], ['delivered', null]);

  // The server dies while a message is leaving: the row stays «sending», and the next start does not repeat it.
  s.outbox.put({ office: id, channel: 'email', kind: 'work_done', key: 'morto' });
  s.db.raw.exec("UPDATE outbox SET status = 'sending', attempts = 1 WHERE key = 'morto'");
  const again = s.make(); again.start(); await again.run(); await again.stop();
  assert.equal(s.mails.length, 1); assert.deepEqual([again.list(id).at(-1).status, again.list(id).at(-1).error], ['failed', 'uncertain']);
  // What was only waiting leaves as usual after a restart.
  s.outbox.notifyClient(id, 'work_done', { key: 9 });
  const third = s.make(); third.start(); await third.run(); await third.stop();
  assert.equal(third.list(id).at(-1).status, 'sent');
});

test('the statuses never go back, whatever their order, and can come before the answer', async () => {
  const s = setup(), id = s.office(); s.agree(id);
  s.outbox.notifyClient(id, 'quote_ready', { key: 1 });
  s.meta.next = [() => { s.hook({ statuses: [{ id: 'wamid.E', status: 'read', biz_opaque_callback_data: 'o3d:2' }] }); return ok({ messages: [{ id: 'wamid.E' }] }); }];
  await s.outbox.run();
  assert.equal(s.row(id, 'whatsapp').status, 'read');
  s.hook({ statuses: [{ id: 'wamid.E', status: 'sent' }, { id: 'wamid.E', status: 'failed', errors: [{ code: 131026 }] }, { id: 'wamid.altro', status: 'read' }] });
  assert.equal(s.row(id, 'whatsapp').status, 'read');
  s.outbox.notifyClient(id, 'quote_ready', { key: 2 }); await s.outbox.run();
  const provider = s.db.raw.prepare('SELECT provider_id FROM outbox WHERE id = 4').get().provider_id;
  s.hook({ statuses: [{ id: provider, status: 'failed', errors: [{ code: 131026 }] }] });
  assert.deepEqual([s.outbox.list(id)[3].status, s.outbox.list(id)[3].error], ['failed', 'meta_131026']);
});

test('free text leaves only inside the 24 hours: 131047 is final', async () => {
  const s = setup(), id = s.office(); s.agree(id);
  const reply = key => s.outbox.put({ office: id, channel: 'whatsapp', kind: 'reply', key, payload: { text: 'Certo!' } });
  reply('a'); await s.outbox.run();
  assert.equal(s.calls.length, 0); assert.equal(s.row(id, 'whatsapp').error, 'window_closed');
  s.says('Avete visto il logo?');
  reply('b'); await s.outbox.run();
  assert.deepEqual(s.calls[0].json.text, { body: 'Certo!', preview_url: false }); assert.equal(s.calls[0].json.type, 'text');
  s.meta.next = [refused(400, 131047)]; reply('c'); await s.outbox.run(); s.clock.t += 2 * HOUR; await s.outbox.run();
  assert.equal(s.calls.length, 2); assert.deepEqual([s.outbox.list(id)[2].status, s.outbox.list(id)[2].error], ['failed', 'window_closed']);
  s.clock.t += 23 * HOUR; reply('d'); await s.outbox.run();
  assert.equal(s.calls.length, 2);
});

test('no consent, not configured, no SMTP: nothing leaves on that channel', async () => {
  const s = setup(), id = s.office();
  assert.equal(s.outbox.notifyClient(id, 'quote_ready', { key: 1 }).whatsapp, null);
  s.outbox.put({ office: id, channel: 'whatsapp', kind: 'quote_ready', key: 'x' }); await s.outbox.run();
  assert.equal(s.calls.length, 0); assert.equal(s.mails.length, 1); assert.equal(s.row(id, 'whatsapp').error, 'no_consent');
  s.agree(id); s.outbox.notifyClient(id, 'quote_ready', { key: 2 }); s.contacts.remove(id); await s.outbox.run();
  assert.equal(s.calls.length, 0, 'the number was taken away while the message waited');

  for (const missing of Object.keys(WA)) {
    const off = setup({ wa: { ...WA, [missing]: '' }, smtp: false }), o = off.office(); off.agree(o);
    assert.equal(off.whatsapp.configured, false, missing);
    assert.equal(off.outbox.notifyClient(o, 'quote_ready', { key: 1 }).whatsapp, null);
    off.outbox.put({ office: o, channel: 'whatsapp', kind: 'quote_ready', key: 'x' }); await off.outbox.run();
    assert.equal(off.calls.length + off.mails.length, 0); assert.ok(off.outbox.list(o).every(r => r.error === 'not_configured'));
    assert.equal(off.inbox.receive(Buffer.from('{}'), sign('{}')), 401);
  }
});

test('STOP counts for every office with that number, is confirmed once, and stops what was waiting', async () => {
  const s = setup(), a = s.office('Uno'), b = s.office('Due'); s.agree(a); s.agree(b);
  s.outbox.notifyClient(a, 'quote_ready', { key: 1 });
  assert.equal(s.says('Basta messaggi, grazie!'), 200); assert.equal(s.says('STOP'), 200);
  await s.outbox.run();
  assert.equal(s.calls.length, 1); assert.match(s.calls[0].json.text.body, /non ti scriviamo più/);
  assert.equal(s.row(a, 'whatsapp').error, 'opted_out'); assert.equal(s.mails.length, 1);
  assert.equal(s.contacts.view(b).optedOut, true); assert.equal(s.outbox.notifyClient(b, 'quote_ready', { key: 1 }).whatsapp, null);
  assert.equal(s.incoming.length, 0);
  s.agree(b); assert.ok(s.outbox.notifyClient(b, 'quote_ready', { key: 2 }).whatsapp, 'a new consent opens again');
  for (const t of ['stop', ' Basta. ', 'CANCELLA', 'cancella il mio numero', 'Non scrivetemi più', 'basta whatsapp']) assert.ok(isStop(t), t);
  for (const t of ['basta una pagina sola', 'cancella la foto in alto', 'non stop', 'Approva', '']) assert.ok(!isStop(t), t);
});

test('the webhook: the signature is of the raw body, a repeated call does nothing, a failure asks Meta to call again', async () => {
  let broken = true; const got = [];
  const s = setup({ onIncoming: m => { if (broken) throw new Error('database occupato'); got.push(m); } }), a = s.office('Uno'), b = s.office('Due'); s.agree(a); s.agree(b);
  s.outbox.notifyClient(a, 'draft_ready', { key: 7, ref: '7', title: 'Home' }); s.outbox.notifyClient(b, 'quote_ready', { key: 1 }); await s.outbox.run();
  const body = Buffer.from('{ "entry": [] }');
  assert.equal(s.inbox.receive(body, sign(body)), 200);
  for (const bad of [undefined, '', 'sha256=00', sign('{"entry":[]}'), sign(body).replace('sha256=', 'sha1=')]) assert.equal(s.inbox.receive(body, bad), 401);
  assert.equal(s.inbox.receive(Buffer.from('non json'), sign('non json')), 401);
  const tap = () => s.says('', { id: 'in.TAP', type: 'button', text: undefined, context: { id: s.db.raw.prepare("SELECT provider_id AS p FROM outbox WHERE session_id = ? AND channel = 'whatsapp'").get(a).p }, button: { payload: 'approva:7', text: 'Approva' } });
  assert.equal(tap(), 500); broken = false; assert.equal(tap(), 200); assert.equal(tap(), 200);
  assert.deepEqual(got, [{ office: a, text: 'Approva', payload: 'approva:7' }], 'the office of the message they answered, once');
  s.says('Ciao'); assert.deepEqual(got[1], { office: b, text: 'Ciao', payload: null }, 'else the office we wrote to last');
  s.says('Chi sono?', { from: '447700900000' }); s.says('Foto', { type: 'image' });
  s.hook({ metadata: { phone_number_id: '999' }, messages: [{ from: '393331234567', id: 'in.Z', type: 'text', text: { body: 'altro numero' } }] });
  assert.equal(got.length, 2);
  // Who hides the number on WhatsApp is known by the user id seen before.
  s.hook({ contacts: [{ wa_id: '393331234567', user_id: 'IT.1' }], messages: [{ from: '393331234567', id: 'in.U1', type: 'text', text: { body: 'uno' } }] });
  s.hook({ contacts: [{ user_id: 'IT.1' }], messages: [{ from_user_id: 'IT.1', id: 'in.U2', type: 'text', text: { body: 'stop' } }] });
  assert.equal(got.length, 3); assert.equal(s.contacts.view(a).optedOut, true);
  assert.doesNotMatch(s.logs.join('\n'), /39333|4477|Chi sono/);
  const ask = q => s.inbox.check(new URLSearchParams(q));
  assert.deepEqual(ask({ 'hub.mode': 'subscribe', 'hub.challenge': '12345', 'hub.verify_token': 'parola' }), { status: 200, text: '12345' });
  for (const q of [{ 'hub.mode': 'subscribe', 'hub.challenge': '1', 'hub.verify_token': 'no' }, { 'hub.challenge': '1', 'hub.verify_token': 'parola' }, {}]) assert.equal(ask(q).status, 403);
});

test('numbers are kept in one form, and only clear ones', () => {
  for (const [v, e] of [['333 123 4567', '+393331234567'], ['+39 333-123-4567', '+393331234567'], ['0039 3331234567', '+393331234567'], ['+44 7700 900000', '+447700900000'], ['02 1234567', null], ['abc', null], ['+39', null], ['333 123 4567 int. 2', null], [null, null]]) assert.equal(toE164(v), e, String(v));
});

test('over HTTP: the client’s number needs their key and the exact consent; the webhook exists only when it is set up', async () => {
  const open = async env => {
    const db = openDb(':memory:'), cfg = config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', ADMIN_TOKEN: 'admin', ...env });
    const app = createApp({ cfg, db, team: loadTeam(), mailer: { configured: false, send: async () => ({ sent: false }) }, fetchImpl: async () => { throw new Error('no network'); }, log: { log() {}, error() {}, warn() {} } });
    await new Promise(r => app.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${app.server.address().port}`, s = db.createSession({ clientName: 'Mario', email: 'm@example.com', project: 'P', brief: {} });
    const call = async (method, p, body, headers = { Authorization: `Bearer ${s.viewer}` }) => { const r = await fetch(base + p, { method, headers, body: body && (typeof body === 'string' ? body : JSON.stringify(body)) }); const t = await r.text(); let j = t; try { j = JSON.parse(t); } catch {} return { status: r.status, body: j }; };
    return { app, db, s, call, at: `/api/s/${s.id}/whatsapp` };
  };
  const on = await open({ WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '555', WHATSAPP_APP_SECRET: SECRET, WHATSAPP_VERIFY_TOKEN: 'parola' });
  try {
    const { call, at, s, db } = on, good = { phone: '3331234567', consent: CONSENT_TEXT };
    for (const h of [{}, { Authorization: 'Bearer no' }, { 'X-Office-Token': s.orch }]) for (const m of ['GET', 'PUT', 'DELETE']) assert.equal((await call(m, at, m === 'PUT' ? good : undefined, h)).status, 401);
    assert.deepEqual((await call('GET', at)).body, { available: true, phone: null, consentAt: null, optedOut: false, consentText: CONSENT_TEXT });
    assert.equal((await call('PUT', at, { phone: '3331234567' })).body.field, 'consent');
    assert.equal((await call('PUT', at, { ...good, consent: 'sì' })).status, 409);
    assert.equal((await call('PUT', at, { ...good, phone: '12' })).body.field, 'phone');
    const saved = await call('PUT', at, good);
    assert.equal(saved.status, 200); assert.equal(saved.body.phone, '+39 ••• 567'); assert.ok(saved.body.consentAt);
    const hook = Buffer.from(JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '555' }, messages: [{ from: '393331234567', id: 'in.1', timestamp: '1800000000', type: 'text', text: { body: 'Quando iniziate?' } }] } }] }] })).toString();
    assert.equal((await call('POST', '/api/whatsapp/webhook', hook, { 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) })).status, 401);
    assert.equal((await call('POST', '/api/whatsapp/webhook', hook, { 'X-Hub-Signature-256': sign(hook) })).status, 200);
    const asked = (await call('GET', '/api/admin/contacts', undefined, { Authorization: 'Bearer admin' })).body.requests;
    assert.equal(asked.length, 1); assert.equal(asked[0].message, 'Da WhatsApp: Quando iniziate?'); assert.equal(asked[0].phone, null);
    assert.deepEqual(await call('GET', '/api/whatsapp/webhook?hub.mode=subscribe&hub.challenge=12345&hub.verify_token=parola', undefined, {}), { status: 200, body: 12345 });
    assert.equal((await call('DELETE', at)).body.phone, null);
    assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM client_contacts').get().n, 0);
    assert.equal((await call('GET', '/api/admin/settings', undefined, { Authorization: 'Bearer admin' })).body.status.whatsapp, true);
  } finally { await on.app.close(); }
  const off = await open({});
  try {
    assert.equal((await off.call('PUT', off.at, { phone: '3331234567', consent: CONSENT_TEXT })).status, 503);
    assert.equal((await off.call('GET', off.at)).body.available, false);
    assert.equal((await off.call('GET', '/api/whatsapp/webhook')).status, 404);
  } finally { await off.app.close(); }
});
