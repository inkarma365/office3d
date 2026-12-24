// "Parla con una persona": the two routes, what they refuse, who can read the requests, and that nothing depends on
// the mail or reaches the language model. Also what Nina may promise when quotes leave without a person.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { loadTeam } from './tenants.js';
import { createApp } from './server.js';
import { config } from './config.js';
import { validPhone } from './contacts.js';
import { addressBlock } from './lib.js';
import { GREETING, PERSON_CHECKS, NINA_SYSTEM_PROMPT } from './prompts.js';

const lines = [];
const log = { log: (...a) => lines.push(a.join(' ')), error: (...a) => lines.push(a.join(' ')), warn() {} };
const admin = { Authorization: 'Bearer admin-secret' };
let app, base, db, sent, modelCalls, mail, clock;
let ipCount = 0;

async function start(env = {}) {
  await app?.close();
  sent = []; modelCalls = []; lines.length = 0; clock = Date.now();
  mail = async m => { sent.push(m); return { sent: true }; };
  db = openDb(':memory:');
  const cfg = config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', OPENROUTER_API_KEY: 'test', ADMIN_TOKEN: 'admin-secret', ADMIN_PASSWORD: 'parola-segreta-lunga', ADMIN_EMAIL: 'admin@example.com', ...env });
  app = createApp({ cfg, db, team: loadTeam(), mailer: { configured: true, send: m => mail(m) }, log, now: () => clock,
    fetchImpl: async (_, init) => { modelCalls.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ choices: [{ message: { content: 'Ok!' } }] }) }; } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
}
beforeEach(() => start());
after(() => app.close());

// Each call comes from a new address unless the test names one, so the limits of one test never touch another call.
const call = async (method, p, body, headers = {}) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Real-IP': `203.0.113.${++ipCount % 250}`, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) };
};
const good = { name: 'Anna Verdi', email: 'anna@example.com', message: 'Vorrei parlare di un sito' };
const list = async () => (await call('GET', '/api/admin/contacts', undefined, admin)).body;
const newOffice = () => db.createSession({ clientName: 'Marco', email: 'marco@example.com', project: 'Sito Bianchi', brief: { descrizione: 'x' } });

test('a request from the lobby is saved, mailed to the admin and never sent to the model', async () => {
  const r = await call('POST', '/api/contact', { ...good, phone: '+39 02 1234567' });
  assert.equal(r.status, 201); assert.deepEqual(r.body, { ok: true });
  const { open, requests } = await list();
  assert.equal(open, 1);
  assert.deepEqual({ ...requests[0], id: 0 }, { id: 0, name: 'Anna Verdi', email: 'anna@example.com', phone: '+39 02 1234567', message: 'Vorrei parlare di un sito', createdAt: clock, doneAt: null, office: null });
  assert.equal(sent.length, 1); assert.equal(sent[0].to, 'admin@example.com');
  for (const part of ['Anna Verdi', 'anna@example.com', '+39 02 1234567', 'Vorrei parlare di un sito']) assert.ok(sent[0].text.includes(part));
  assert.equal(modelCalls.length, 0);
});

test('the mail to the admin escapes what the visitor wrote', async () => {
  await call('POST', '/api/contact', { ...good, name: '<b>Anna</b>', message: '<img src=x onerror=alert(1)>' });
  assert.ok(!sent[0].html.includes('<img') && !sent[0].html.includes('<b>Anna'));
  assert.ok(sent[0].html.includes('&lt;img'));
});

test('without ADMIN_EMAIL, or when the mail fails, the request is still saved and confirmed', async () => {
  mail = async () => { throw new Error('SMTP giù'); };
  assert.equal((await call('POST', '/api/contact', good)).status, 201);
  assert.equal((await list()).open, 1);
  assert.ok(lines.some(l => l.includes('SMTP giù')));
  assert.ok(!lines.some(l => l.includes('Anna') || l.includes('anna@')), 'the log holds no personal data');
  // A mail server that never answers does not hold the visitor either.
  mail = () => new Promise(() => {});
  assert.equal((await call('POST', '/api/contact', good)).status, 201);
  await start({ ADMIN_EMAIL: '' });
  assert.equal((await call('POST', '/api/contact', good)).status, 201);
  assert.equal((await list()).open, 1); assert.equal(sent.length, 0);
});

test('a wrong request says which field to correct, and is not saved', async () => {
  const cases = [
    [{ ...good, name: '  ' }, 'name'], [{ ...good, name: 7 }, 'name'], [{ ...good, message: '' }, 'message'], [{ ...good, message: '\0' }, 'message'],
    [{ ...good, message: 'x'.repeat(2001) }, 'message'], [{ ...good, email: 'anna@' }, 'email'], [{ name: 'Anna', message: 'Ciao' }, 'email'],
    [{ name: 'Anna', phone: '123', message: 'Ciao' }, 'phone'], [{ ...good, phone: 'chiamami' }, 'phone'], [{ ...good, extra: 1 }, undefined],
  ];
  for (const [body, field] of cases) {
    const r = await call('POST', '/api/contact', body);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80)); assert.equal(r.body.field, field); assert.ok(r.body.error);
  }
  const raw = await fetch(base + '/api/contact', { method: 'POST', body: '[1]', headers: { 'X-Real-IP': '192.0.2.77' } });
  assert.equal(raw.status, 400);
  assert.equal((await list()).requests.length, 0); assert.equal(sent.length, 0);
  // One valid contact is enough, and the longest message fits.
  assert.equal((await call('POST', '/api/contact', { name: 'Anna', phone: '02 1234567', message: 'x'.repeat(2000) })).status, 201);
  assert.ok(validPhone('+39 (02) 123.45-67')); assert.ok(!validPhone('12345')); assert.ok(!validPhone('+39 02 1234567 int. 5'));
});

test('limits: per address and per day, for the whole lobby, and a few tries a minute', async () => {
  await start({ LIMIT_CONTACTS_PER_IP_DAY: '2', LIMIT_CONTACTS_PER_DAY: '3' });
  const ip = { 'X-Real-IP': '192.0.2.1' };
  assert.equal((await call('POST', '/api/contact', good, ip)).status, 201);
  assert.equal((await call('POST', '/api/contact', good, ip)).status, 201);
  const third = await call('POST', '/api/contact', good, ip);
  assert.equal(third.status, 429); assert.match(third.body.error, /info@inkarma\.it/);
  assert.equal((await call('POST', '/api/contact', good)).status, 201);
  assert.equal((await call('POST', '/api/contact', good)).status, 503, 'the lobby has its own ceiling');
  // A full lobby does not close the door to a client, who has a limit of their own.
  const o = newOffice(), key = { Authorization: 'Bearer ' + o.viewer };
  for (const status of [201, 201, 429]) assert.equal((await call('POST', `/api/s/${o.id}/contact`, { message: 'Ciao' }, key)).status, status);
  clock += 25 * 60 * 60 * 1000;
  assert.equal((await call('POST', '/api/contact', good, ip)).status, 201, 'the next day is a new day');
  // Wrong tries count for the minute, so nobody can hammer the route.
  const busy = { 'X-Real-IP': '192.0.2.2' };
  for (let i = 0; i < 10; i++) assert.equal((await call('POST', '/api/contact', {}, busy)).status, 400);
  const more = await call('POST', '/api/contact', {}, busy);
  assert.equal(more.status, 429); assert.equal(more.headers.get('retry-after'), '60');
});

test('one IPv6 connection is one visitor, whatever address it takes', async () => {
  const from = ip => call('POST', '/api/contact', good, { 'X-Real-IP': ip });
  for (let i = 1; i <= 5; i++) assert.equal((await from(`2001:db8:1:2::${i}`)).status, 201);
  assert.equal((await from('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).status, 429, 'same block');
  assert.equal((await from('2001:db8:1:3::1')).status, 201, 'another block');
  assert.deepEqual(['203.0.113.7', '::ffff:203.0.113.7', '2001:DB8:1:2::9', '::1', 'fe80::1%eth0', '', 'boh:'].map(addressBlock),
    ['203.0.113.7', '203.0.113.7', '2001:db8:1:2::/64', '0:0:0:0::/64', 'fe80:0:0:0::/64', '', 'boh:']);
});

test('many messages from the lobby do not fill the admin\'s mailbox, and all of them are kept', async () => {
  for (let i = 0; i < 25; i++) assert.equal((await call('POST', '/api/contact', good)).status, 201);
  assert.equal(sent.length, 20);
  assert.doesNotMatch(sent[18].text, /non arrivano per email/); assert.match(sent[19].text, /le prossime non arrivano per email/);
  assert.equal((await list()).open, 25);
  const o = newOffice();                                             // a client is never held back by the lobby
  await call('POST', `/api/s/${o.id}/contact`, { message: 'Ciao' }, { Authorization: 'Bearer ' + o.viewer });
  assert.equal(sent.length, 21);
  clock += 25 * 60 * 60 * 1000;
  await call('POST', '/api/contact', good);
  assert.equal(sent.length, 22, 'the next day is a new day');
});

test('a client writes from their office with their key: the server knows who they are', async () => {
  const a = newOffice(), b = newOffice(), path = `/api/s/${a.id}/contact`;
  for (const h of [{}, { Authorization: 'Bearer ' + b.viewer }, { Authorization: 'Bearer ' + a.orch }, { 'X-Office-Token': a.orch }, admin])
    assert.equal((await call('POST', path, { message: 'Ciao' }, h)).status, 401);
  const key = { Authorization: 'Bearer ' + a.viewer };
  assert.equal((await call('GET', path, undefined, key)).status, 405);
  assert.equal((await call('POST', path, { message: '' }, key)).body.field, 'message');
  assert.equal((await call('POST', path, { message: 'Ciao', phone: 'boh' }, key)).body.field, 'phone');
  assert.equal((await call('POST', path, { message: 'Mi richiamate?', phone: '333 1234567' }, key)).status, 201);
  const [r] = (await list()).requests;
  assert.deepEqual([r.name, r.email, r.phone, r.office], ['Marco', 'marco@example.com', '333 1234567', { id: a.id, project: 'Sito Bianchi' }]);
  assert.ok(sent[0].text.includes('Sito Bianchi') && sent[0].text.includes('marco@example.com'));
  assert.equal(modelCalls.length, 0);
});

test('another site cannot post the form, and only the admin reads and closes the requests', async () => {
  assert.equal((await call('POST', '/api/contact', good, { Origin: 'https://altro.example' })).status, 403);
  assert.equal((await call('GET', '/api/contact')).status, 405);
  await call('POST', '/api/contact', { ...good, message: 'Prima' }); clock += 1000;
  await call('POST', '/api/contact', { ...good, message: 'Seconda' });
  const [first, second] = (await list()).requests, path = `/api/admin/contacts/${second.id}`;
  assert.deepEqual([first.message, second.message], ['Prima', 'Seconda'], 'who has waited longest comes first');
  for (const [m, p] of [['GET', '/api/admin/contacts'], ['POST', path]]) for (const h of [{}, { Authorization: 'Bearer nope' }])
    assert.equal((await call(m, p, m === 'POST' ? { done: true } : undefined, h)).status, 401);
  // With the cookie of the page, a write must come from a page of this site.
  const cookie = { Cookie: /^[^;]+/.exec((await call('POST', '/api/admin/login', { password: 'parola-segreta-lunga' })).headers.get('set-cookie'))[0] };
  assert.equal((await call('GET', '/api/admin/contacts', undefined, cookie)).status, 200);
  assert.equal((await call('POST', path, { done: true }, cookie)).status, 403);
  const done = await call('POST', path, { done: true }, { ...cookie, Origin: base });
  assert.equal(done.status, 200); assert.equal(done.body.open, 1);
  assert.deepEqual(done.body.requests.map(r => [r.message, !!r.doneAt]), [['Prima', false], ['Seconda', true]], 'the open ones come first');
  const back = await call('POST', path, { done: false }, admin);
  assert.deepEqual(back.body.requests.map(r => [r.message, r.doneAt]), [['Prima', null], ['Seconda', null]]);
  for (const body of [{}, { done: 'sì' }, { done: true, extra: 1 }]) assert.equal((await call('POST', path, body, admin)).status, 400);
  assert.equal((await call('POST', '/api/admin/contacts/9999', { done: true }, admin)).status, 404);
});

test('Nina says she is an AI, and promises that a person checks the quotes only while it is true', async () => {
  const hello = async () => (await call('POST', '/api/onboarding/chat', {})).body;
  const talk = async () => { modelCalls = []; await call('POST', '/api/onboarding/chat', { chatId: (await hello()).chatId, text: 'Sei umana?' }); return modelCalls[0].messages.filter(m => m.role === 'system').map(m => m.content); };
  assert.match(GREETING, /assistente AI/); assert.ok(GREETING.includes(PERSON_CHECKS));
  assert.equal((await hello()).reply, GREETING);
  assert.deepEqual((await call('GET', '/api/onboarding/info')).body, { personChecks: true });
  let [prompt, honesty] = await talk();
  assert.equal(prompt, NINA_SYSTEM_PROMPT); assert.match(honesty, /Non dire mai .*umana/); assert.match(honesty, /una persona di inKarma li controlla/);
  // Quotes leave by themselves: no promise in the greeting, in the prompt or for the page. She is still an AI.
  await call('PUT', '/api/admin/settings', { quote_auto_send: true }, admin);
  const auto = (await hello()).reply;
  assert.match(auto, /assistente AI/); assert.doesNotMatch(auto, /persona/); assert.doesNotMatch(auto, / {2}/);
  assert.deepEqual((await call('GET', '/api/onboarding/info')).body, { personChecks: false });
  [prompt, honesty] = await talk();
  assert.match(honesty, /non dire che una persona li controlla/); assert.match(honesty, /assistente AI, non una persona/);
});

test('the admin\'s own greeting and prompt are kept; honesty travels next to them and is not stored', async () => {
  const mine = `Benvenuti.\n\n${PERSON_CHECKS} Dimmi  tutto.`;
  await call('PUT', '/api/admin/agents/nina', { system_prompt: 'Sei Nina. Sii breve.', prompts: { saluto: mine } }, admin);
  const first = (await call('POST', '/api/onboarding/chat', {})).body;
  assert.equal(first.reply, mine);
  await call('PUT', '/api/admin/settings', { quote_auto_send: true }, admin);
  assert.equal((await call('POST', '/api/onboarding/chat', {})).body.reply, 'Benvenuti.\n\nDimmi  tutto.', 'only the promise goes');
  await call('POST', '/api/onboarding/chat', { chatId: first.chatId, text: 'Ciao' });
  assert.deepEqual(modelCalls[0].messages.slice(0, 1), [{ role: 'system', content: 'Sei Nina. Sii breve.' }]);
  assert.match(modelCalls[0].messages[1].content, /assistente AI, non una persona/);
  assert.deepEqual(db.getChat(first.chatId).messages.map(m => m.role), ['assistant', 'user', 'assistant']);
  const nina = (await call('GET', '/api/admin/agents', undefined, admin)).body.agents.find(a => a.id === 'nina');
  assert.equal(nina.system_prompt, 'Sei Nina. Sii breve.'); assert.equal(nina.steps.find(s => s.step === 'saluto').text, mine);
});
