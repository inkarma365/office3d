// Karma over HTTP: who may call what, the status codes and the Italian errors, and the events an office page gets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { openDb } from './db.js';
import { loadTeam } from './tenants.js';
import { createApp } from './server.js';
import { config } from './config.js';

const DAY = 86_400_000;

async function withApp(fn, env = {}) {
  const db = openDb(':memory:'), quiet = { log() {}, error() {}, warn() {} }, clock = { t: Date.now() };
  const app = createApp({ cfg: config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', ADMIN_TOKEN: 'admin-secret', ...env }), db, team: loadTeam(),
    mailer: { send: async () => ({ sent: false }) }, fetchImpl: fetch, log: quiet, now: () => clock.t });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${app.server.address().port}`, base = `http://${host}`;
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const admin = { Authorization: 'Bearer admin-secret' };
  const office = () => { const s = db.createSession({ project: 'P', brief: {} }); return { ...s, visitor: { Authorization: 'Bearer ' + s.viewer }, orch: { 'X-Office-Token': s.orch } }; };
  const watch = (s) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${host}/s/${s.id}/ws`, ['office3d', 'office3d.token.' + s.viewer]), msgs = [];
    ws.on('message', d => msgs.push(JSON.parse(d))); ws.on('open', () => resolve({ ws, msgs })); ws.on('error', reject);
  });
  await call('POST', '/api/admin/catalog/buildings', { id: 'osm:w1', city: 'milan', name: 'Palazzo', address: 'Via 1', floors: 3 }, admin);
  const unit = async (label, o = {}) => (await call('POST', '/api/admin/catalog/units', { buildingId: 'osm:w1', floor: 1, label, kind: 'ufficio', areaM2: 120, ...o }, admin)).body.id;
  try { await fn({ app, db, call, admin, office, unit, watch, clock }); } finally { await app.close(); db.close(); }
}
const tick = (ms = 80) => new Promise(r => setTimeout(r, ms));
const rentBody = (unitId, o = {}) => ({ unitId, tenantName: 'Bottega Uno', robot: 'orbita', rentKarma: 480, idempotencyKey: 'rent-' + Math.random().toString(36).slice(2, 12), ...o });

test('every Karma route checks its token: no token, a wrong one, another office, the wrong kind', () => withApp(async ({ call, admin, office, unit }) => {
  const a = office(), b = office(), u = await unit('A');
  const routes = [['GET', `/api/s/${a.id}/karma`], ['POST', `/api/s/${a.id}/karma/rent`, rentBody(u)], ['POST', `/api/s/${a.id}/karma/leases/1/cancel`, {}]];
  const wrong = [{}, { Authorization: 'Bearer nope' }, b.visitor, b.orch, admin, { 'X-Office-Token': 'nope', ...a.visitor }, { 'X-Office-Token': a.viewer }, { Authorization: 'Bearer ' + a.orch }];
  for (const [m, p, body] of routes) for (const h of wrong) {
    const r = await call(m, p, body, h);
    assert.equal(r.status, 401, `${m} ${p} ${JSON.stringify(h)}`); assert.match(r.body.error, /chiave/);
  }
  assert.equal((await call('GET', '/api/s/nessun-ufficio-con-questo-id/karma', undefined, a.visitor)).status, 401);
  assert.equal((await call('GET', `/api/s/${a.id}/karma`, undefined, a.visitor)).body.balance, 2000);   // nothing was charged
  const adminRoutes = [['POST', '/api/admin/karma/grant', { officeId: a.id, amount: 5, idempotencyKey: 'grant-0001' }], ['GET', '/api/admin/karma/wallets'],
    ['GET', '/api/admin/karma/ledger'], ['GET', '/api/admin/karma/leases'], ['POST', '/api/admin/karma/leases/1/end'], ['GET', '/api/admin/karma/audit']];
  for (const [m, p, body] of adminRoutes) for (const h of [{}, { Authorization: 'Bearer nope' }, a.visitor, a.orch, { Authorization: 'Bearer ' + a.orch }]) {
    const r = await call(m, p, body, h);
    assert.equal(r.status, 401, `${m} ${p}`); assert.match(r.body.error, /Token amministratore/);
  }
  assert.equal((await call('GET', `/api/s/${a.id}/karma`, undefined, a.visitor)).body.balance, 2000);
}));

test('admin Karma routes are closed when the server has no admin token', () => withApp(async ({ call }) => {
  const r = await call('GET', '/api/admin/karma/wallets', undefined, { Authorization: 'Bearer ' });
  assert.equal(r.status, 403); assert.match(r.body.error, /amministrazione/);
}, { ADMIN_TOKEN: '' }));

test('renting over HTTP: 201, a replay, 409 for the second office, 402 with what is missing, events on the page', () => withApp(async ({ call, office, unit, watch, db }) => {
  const a = office(), b = office(), u = await unit('A'), big = await unit('B', { rentKarma: 5000 });
  const page = await watch(a), other = await watch(b);
  const body = rentBody(u);
  const r = await call('POST', `/api/s/${a.id}/karma/rent`, body, a.orch);
  assert.equal(r.status, 201); assert.equal(r.body.balance, 1520); assert.equal(r.body.lease.tenantName, 'Bottega Uno');
  assert.equal(db.raw.prepare("SELECT actor FROM ledger WHERE kind = 'rent'").get().actor, 'orchestrator');
  const again = await call('POST', `/api/s/${a.id}/karma/rent`, body, a.visitor);
  assert.equal(again.status, 200); assert.equal(again.body.replayed, true); assert.equal(again.body.balance, 1520);
  const taken = await call('POST', `/api/s/${b.id}/karma/rent`, rentBody(u), b.visitor);
  assert.equal(taken.status, 409); assert.match(taken.body.error, /non è più libera/);
  const poor = await call('POST', `/api/s/${a.id}/karma/rent`, rentBody(big, { rentKarma: 5000 }), a.visitor);
  assert.equal(poor.status, 402); assert.deepEqual([poor.body.missing, poor.body.balance, poor.body.price], [3480, 1520, 5000]); assert.match(poor.body.error, /Karma insufficienti/);
  for (const [bad, re] of [['{ nope', /JSON/], [[1], /JSON/], [{ ...rentBody(big, { rentKarma: 5000 }), extra: 1 }, /Campo non previsto/], [rentBody(big, { rentKarma: 5000, tenantName: 'x@y.it' }), /nome/],
    [rentBody(big, { rentKarma: 5000, robot: 'gatto' }), /robot/], [rentBody(big, { rentKarma: 5000, unitId: '1' }), /unità/]]) {
    const x = await call('POST', `/api/s/${a.id}/karma/rent`, bad, a.visitor);
    assert.equal(x.status, 400, JSON.stringify(bad)); assert.match(x.body.error, re);
    assert.doesNotMatch(x.body.error, /SQL|constraint|lease_id|undefined/i);
  }
  assert.equal((await call('PUT', `/api/s/${a.id}/karma`, {}, a.visitor)).status, 405);
  assert.equal((await call('GET', `/api/s/${a.id}/karma/rent`, undefined, a.visitor)).status, 405);
  await tick();
  const started = page.msgs.filter(m => m.type === 'karma');
  assert.deepEqual(started.map(m => m.event.type), ['LeaseStarted']);
  assert.equal(started[0].event.lease.unitId, u); assert.equal('officeId' in started[0].event, false);
  assert.equal(other.msgs.filter(m => m.type === 'karma').length, 0);            // the other office hears nothing
  // The wallet view and the cancel.
  const view = (await call('GET', `/api/s/${a.id}/karma`, undefined, a.visitor)).body;
  assert.equal(view.currency, 'Karma'); assert.equal(view.leases.length, 1);
  const leaseId = view.leases[0].id;
  assert.equal((await call('POST', `/api/s/${b.id}/karma/leases/${leaseId}/cancel`, {}, b.orch)).status, 404);
  const c = await call('POST', `/api/s/${a.id}/karma/leases/${leaseId}/cancel`, {}, a.visitor);
  assert.equal(c.status, 200); assert.equal(c.body.lease.state, 'ending');
  await tick();
  assert.deepEqual(page.msgs.filter(m => m.type === 'karma').map(m => m.event.type), ['LeaseStarted', 'LeaseEnding']);
  // The public catalogue shows the tenant's chosen name and robot, nothing about the office.
  const pub = (await call('GET', '/api/catalog?city=milan')).body;
  const shown = pub.buildings[0].units.find(x => x.id === u);
  assert.deepEqual(shown.tenant, { name: 'Bottega Uno', avatar: 'orbita' });
  assert.ok(!JSON.stringify(pub).includes(a.id));
  page.ws.close(); other.ws.close();
}));

test('admin Karma routes: grant, wallets, ledger, leases, end with refund, audit', () => withApp(async ({ call, admin, office, unit, watch, clock }) => {
  const a = office(), u = await unit('A');
  const g = { officeId: a.id, amount: 300, idempotencyKey: 'topup-0001', note: 'Regalo' };
  const first = await call('POST', '/api/admin/karma/grant', g, admin);
  assert.equal(first.status, 201); assert.equal(first.body.balance, 2300); assert.equal(first.body.entry.actor, 'admin');
  const again = await call('POST', '/api/admin/karma/grant', g, admin);
  assert.equal(again.status, 200); assert.equal(again.body.balance, 2300);
  assert.equal((await call('POST', '/api/admin/karma/grant', { ...g, amount: 301 }, admin)).status, 409);
  assert.equal((await call('POST', '/api/admin/karma/grant', { ...g, amount: 1.5, idempotencyKey: 'topup-0002' }, admin)).status, 400);
  assert.equal((await call('POST', '/api/admin/karma/grant', { ...g, officeId: 'nessun-ufficio-con-questo-id', idempotencyKey: 'topup-0003' }, admin)).status, 404);
  const wallets = (await call('GET', '/api/admin/karma/wallets', undefined, admin)).body.wallets;
  assert.equal(wallets.reduce((s, w) => s + w.balance, 0), 0);
  const mine = wallets.find(w => w.ownerId === a.id);
  const ledger = (await call('GET', `/api/admin/karma/ledger?wallet=${mine.id}&limit=10`, undefined, admin)).body.entries;
  assert.deepEqual(ledger.map(e => e.kind), ['grant', 'grant']);
  assert.equal((await call('GET', '/api/admin/karma/ledger?wallet=abc', undefined, admin)).status, 400);
  const page = await watch(a);
  await call('POST', `/api/s/${a.id}/karma/rent`, rentBody(u), a.visitor);
  const leases = (await call('GET', '/api/admin/karma/leases?state=active', undefined, admin)).body.leases;
  assert.equal(leases.length, 1); assert.equal(leases[0].officeId, a.id);
  assert.equal((await call('GET', '/api/admin/karma/leases?state=boh', undefined, admin)).status, 400);
  // The admin cannot just free the unit: it has a lease.
  const free = await call('POST', `/api/admin/catalog/units/${u}/status`, { from: 'affittato', to: 'libero' }, admin);
  assert.equal(free.status, 409); assert.match(free.body.error, /contratto/);
  assert.equal((await call('DELETE', `/api/admin/catalog/units/${u}`, undefined, admin)).status, 409);
  clock.t += 15 * DAY;                                                // half the period unused: 240 of 480 back
  const end = await call('POST', `/api/admin/karma/leases/${leases[0].id}/end`, undefined, admin);
  assert.equal(end.status, 200); assert.equal(end.body.refund, 240); assert.equal(end.body.lease.endReason, 'admin');
  assert.equal((await call('POST', `/api/admin/karma/leases/${leases[0].id}/end`, undefined, admin)).status, 409);
  assert.equal((await call('GET', `/api/admin/karma/leases/${leases[0].id}/end`, undefined, admin)).status, 405);
  assert.equal((await call('POST', '/api/admin/karma/wallets/3/end', undefined, admin)).status, 404);
  assert.equal((await call('GET', `/api/s/${a.id}/karma`, undefined, a.visitor)).body.balance, 2300 - 480 + 240);
  assert.deepEqual((await call('GET', '/api/admin/karma/audit', undefined, admin)).body.problems, []);
  await tick();
  const ended = page.msgs.filter(m => m.type === 'karma').map(m => m.event).find(e => e.type === 'LeaseEnded');
  assert.deepEqual([ended.reason, ended.refund], ['admin', 240]);
  page.ws.close();
}));

test('the renewal job runs on the server clock and tells the office page', () => withApp(async ({ app, call, office, unit, watch, clock }) => {
  const a = office(), u = await unit('A', { rentKarma: 900 });
  await call('POST', `/api/s/${a.id}/karma/rent`, rentBody(u, { rentKarma: 900 }), a.visitor);           // 2000 -> 1100
  const page = await watch(a);
  clock.t += 30 * DAY; app.renewLeases();                                            // 1100 -> 200
  clock.t += 30 * DAY; app.renewLeases();                                            // 200 < 900: ends
  await tick();
  assert.deepEqual(page.msgs.filter(m => m.type === 'karma').map(m => [m.event.type, m.event.reason ?? null]), [['LeaseRenewed', null], ['LeaseEnded', 'unpaid']]);
  assert.equal((await call('GET', `/api/s/${a.id}/karma`, undefined, a.visitor)).body.balance, 200);
  page.ws.close();
}));

test('an office gets a limited number of Karma writes a minute', () => withApp(async ({ call, office }) => {
  const a = office();
  for (let i = 0; i < 20; i++) assert.equal((await call('POST', `/api/s/${a.id}/karma/leases/99/cancel`, {}, a.visitor)).status, 404);
  const r = await call('POST', `/api/s/${a.id}/karma/leases/99/cancel`, {}, a.visitor);
  assert.equal(r.status, 429); assert.match(r.body.error, /Troppe richieste/);
}));

test('Karma settings must be whole numbers in range', () => {
  assert.deepEqual(config({}).karma, { welcome: 2000, periodDays: 30, maxLeases: 3, renewMinutes: 10 });
  assert.equal(config({ KARMA_WELCOME: '0' }).karma.welcome, 0);
  for (const [k, v] of [['KARMA_WELCOME', '1.5'], ['KARMA_WELCOME', '-1'], ['KARMA_RENT_PERIOD_DAYS', '0'], ['KARMA_MAX_LEASES', 'tre'], ['KARMA_RENEW_MINUTES', '1e9']])
    assert.throws(() => config({ [k]: v }), new RegExp(k));
});

test('A over HTTP: rentKarma is required, and a changed price answers 409 with the new price', () => withApp(async ({ call, admin, office, unit }) => {
  const a = office(), u = await unit('A');
  const seen = (await call('GET', '/api/catalog?city=milan')).body.buildings[0].units.find(x => x.id === u).rentKarma;
  await call('PUT', `/api/admin/catalog/units/${u}`, { rentKarma: seen + 100 }, admin);
  const r = await call('POST', `/api/s/${a.id}/karma/rent`, rentBody(u, { rentKarma: seen }), a.visitor);
  assert.equal(r.status, 409); assert.equal(r.body.price, seen + 100); assert.match(r.body.error, /prezzo è cambiato/);
  const { rentKarma, ...noPrice } = rentBody(u);
  assert.equal((await call('POST', `/api/s/${a.id}/karma/rent`, noPrice, a.visitor)).status, 400);
  assert.equal((await call('GET', `/api/s/${a.id}/karma`, undefined, a.visitor)).body.balance, 2000);
  const body = rentBody(u, { rentKarma: seen + 100 });
  assert.equal((await call('POST', `/api/s/${a.id}/karma/rent`, body, a.visitor)).status, 201);
  const other = await call('POST', `/api/s/${a.id}/karma/rent`, { ...body, rentKarma: seen }, a.visitor);   // the price is part of the key's details
  assert.equal(other.status, 409); assert.match(other.body.error, /chiave/);
  assert.equal((await call('GET', `/api/s/${a.id}/karma`, undefined, a.visitor)).body.balance, 2000 - seen - 100);
}));

test('J: KARMA_* settings take plain digits only', () => {
  for (const v of [' ', '2.0000000000000001', ' 5', '5 ', '+5', '0x10', '1e3']) assert.throws(() => config({ KARMA_MAX_LEASES: v }), /KARMA_MAX_LEASES/, JSON.stringify(v));
  assert.equal(config({ KARMA_MAX_LEASES: '007' }).karma.maxLeases, 7);
});
