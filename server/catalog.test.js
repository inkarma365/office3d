import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { openDb } from './db.js';
import { createCatalog, seedDemo, readDemo, rentKarmaFor, ROBOT_MODELS, CatalogError } from './catalog.js';
import os from 'node:os';
import path from 'node:path';

const fresh = () => { const db = openDb(':memory:'), cat = createCatalog(db.raw); cat.createBuilding({ id: 'osm:w123', city: 'milan', name: 'Palazzo Prova', address: 'Via Prova 1', floors: 3 }); return { db, cat }; };
const unit = (o = {}) => ({ buildingId: 'osm:w123', floor: 1, label: 'U1', kind: 'ufficio', areaM2: 80, priceCents: 250000, ...o });
const refuses = (fn, status) => assert.throws(fn, e => e instanceof CatalogError && e.status === status && /[a-z]{3}/.test(e.message), `expected ${status}`);

test('robot models for tenants are the bodies of the office page', () => {
  const src = fs.readFileSync(new URL('../web/js/characters.js', import.meta.url), 'utf8');
  const grab = name => Object.keys(vm.runInNewContext('(' + src.match(new RegExp(`const ${name} = (\\{[\\s\\S]*?\\});\\r?\\n`))[1] + ')'));
  assert.deepEqual([...grab('CLASSIC_BODIES'), ...grab('ROBOT_BODIES')].sort(), [...ROBOT_MODELS].sort());
});

test('a building id is opaque but has a fixed shape', () => {
  const { cat } = fresh();
  for (const id of ['x', 'OSM:w1', 'osm:', 'osm:a b', 'osm:' + 'a'.repeat(41), 'osm:w1:2', 3]) refuses(() => cat.createBuilding({ id, city: 'milan', name: 'A', address: 'B', floors: 1 }), 400);
  cat.createBuilding({ id: 'demo:milan-1', city: 'milan', name: 'A', address: 'B', floors: 1 });
  refuses(() => cat.createBuilding({ id: 'demo:milan-1', city: 'milan', name: 'A', address: 'B', floors: 1 }), 409);
});

test('units: building, floor, label, numbers', () => {
  const { cat, db } = fresh();
  refuses(() => cat.createUnit(unit({ buildingId: 'osm:nope' })), 404);
  refuses(() => cat.createUnit(unit({ floor: 3 })), 400);
  refuses(() => cat.createUnit(unit({ floor: -1 })), 400);
  refuses(() => cat.createUnit(unit({ areaM2: 0 })), 400);
  refuses(() => cat.createUnit(unit({ priceCents: 12.5 })), 400);
  refuses(() => cat.createUnit(unit({ kind: 'garage' })), 400);
  const u = cat.createUnit(unit());
  assert.equal(u.status, 'libero');
  refuses(() => cat.createUnit(unit({ floor: 2 })), 409);                     // same label in the same building
  cat.createBuilding({ id: 'osm:w9', city: 'milan', name: 'B', address: 'Via B', floors: 2 });
  cat.createUnit(unit({ buildingId: 'osm:w9' }));                              // the same label elsewhere is fine
  refuses(() => cat.updateUnit(u.id, { floor: 9 }), 400);
  refuses(() => cat.updateBuilding('osm:w123', { floors: 1 }), 400);          // a unit would end above the roof
  refuses(() => cat.deleteBuilding('osm:w123'), 409);                          // it still has units
  // The database refuses the same things when the code is bypassed.
  const sql = s => () => db.raw.exec(s);
  assert.throws(sql(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,rent_karma,status,updated_at) VALUES ('osm:w123',7,'Z','ufficio',5,5,10,'libero',1)`));
  assert.throws(sql(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,rent_karma,status,updated_at) VALUES ('osm:none',0,'Z','ufficio',5,5,10,'libero',1)`));
  assert.throws(sql(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,rent_karma,status,updated_at) VALUES ('osm:w123',0,'Z','ufficio',5,5,10,'affittato',1)`));
  assert.throws(sql(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,rent_karma,status,tenant_name,tenant_avatar,updated_at) VALUES ('osm:w123',0,'Z','ufficio',5,5,10,'libero','Ada','orbita',1)`));
  assert.throws(sql(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,rent_karma,status,tenant_name,tenant_avatar,updated_at) VALUES ('osm:w123',0,'Z','ufficio',5,5,10,'affittato','Ada','cat',1)`));
  assert.throws(sql(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,rent_karma,status,updated_at) VALUES ('osm:w123',0,'Z','ufficio',5,5,10.5,'libero',1)`));   // Karma are whole
  db.raw.exec(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,rent_karma,status,updated_at) VALUES ('osm:w123',0,'Z','ufficio',5,NULL,10,'libero',1)`);   // the euro price may be empty
  assert.throws(sql(`UPDATE units SET status='affittato', tenant_name='Ada', tenant_avatar='orbita' WHERE id=${u.id}`));   // libero -> affittato
  cat.deleteUnit(u.id); refuses(() => cat.deleteUnit(u.id), 404);
});

test('status flow, tenant rules and the two-admins conflict', () => {
  const { cat } = fresh();
  const { id } = cat.createUnit(unit());
  const rent = { from: 'riservato', to: 'affittato', tenantName: 'Ada Srl', tenantAvatar: 'prisma' };
  refuses(() => cat.changeStatus(id, { from: 'libero', to: 'affittato', tenantName: 'A', tenantAvatar: 'prisma' }), 400);
  refuses(() => cat.changeStatus(id, { from: 'libero', to: 'riservato', tenantName: 'A' }), 400);
  refuses(() => cat.changeStatus(id, { from: 'zzz', to: 'riservato' }), 400);
  refuses(() => cat.changeStatus(9999, { from: 'libero', to: 'riservato' }), 404);
  assert.equal(cat.changeStatus(id, { from: 'libero', to: 'riservato' }).status, 'riservato');
  // Two admins both saw "libero" and both want to reserve it: the second finds it changed and nothing moves.
  refuses(() => cat.changeStatus(id, { from: 'libero', to: 'riservato' }), 409);
  refuses(() => cat.changeStatus(id, { ...rent, tenantName: '' }), 400);
  refuses(() => cat.changeStatus(id, { ...rent, tenantAvatar: 'dragon' }), 400);
  const rented = cat.changeStatus(id, rent);
  assert.equal(rented.tenant.name, 'Ada Srl');
  refuses(() => cat.changeStatus(id, rent), 409);                              // already rented: the second admin loses
  assert.equal(cat.changeStatus(id, { from: 'affittato', to: 'libero' }).tenant, undefined);
  refuses(() => cat.changeStatus(id, { from: 'riservato', to: 'riservato' }), 400);
});

test('demo seed: only when asked and only into an empty catalogue', () => {
  const a = openDb(':memory:');
  assert.equal(seedDemo(a.raw, false), 0);
  assert.equal(a.raw.prepare('SELECT COUNT(*) n FROM buildings').get().n, 0);
  // the shipped listing (scripts/demo-street.mjs writes it): every building in it goes in
  const count = readDemo().buildings.length;
  assert.equal(seedDemo(a.raw, true), count);
  const cat = createCatalog(a.raw), pub = cat.publicCatalog('milan');
  assert.equal(pub.buildings.length, count);
  for (const b of pub.buildings) { assert.match(b.id, /^osm:[wr][0-9]+$/); assert.ok(b.units.length >= 1 && b.units.length <= 8); }   // a kiosk has one shop
  // Real pilot buildings, in at least three tiles; the floor count is at most the one the city draws (3.2 m a floor,
  // at least 1): a kiosk-sized footprint is listed as one shop on one floor.
  const pilot = new Map(), dir = new URL('../web/cities/milan/', import.meta.url);
  for (const f of fs.readdirSync(dir).filter(f => /^tile-.*\.json$/.test(f))) {
    const t = JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8')); for (const x of t.buildings) pilot.set(x.id, { ...x, tile: t.tile });
  }
  for (const b of pub.buildings) {
    const p = pilot.get(b.id); assert.ok(p, `${b.id} is not a pilot building`); assert.ok(p.h > 12, `${b.id} is too low to click`);
    assert.ok(b.floors >= 1 && b.floors <= Math.max(1, Math.round(p.h / 3.2)), b.id);
  }
  assert.ok(new Set(pub.buildings.map(b => pilot.get(b.id).tile)).size >= 3);
  const all = pub.buildings.flatMap(b => b.units);
  assert.deepEqual([...new Set(all.map(u => u.status))].sort(), ['affittato', 'libero', 'riservato']);
  assert.ok(new Set(all.filter(u => u.tenant).map(u => u.tenant.avatar)).size >= 3);
  // Prices in Karma: computed where the file says null.
  for (const u of all) assert.equal(u.rentKarma, rentKarmaFor(u.kind, u.areaM2));
  assert.equal(seedDemo(a.raw, true), 0);                                      // not empty any more
  const b = openDb(':memory:'); createCatalog(b.raw).createBuilding({ id: 'osm:w1', city: 'milan', name: 'A', address: 'B', floors: 1 });
  assert.equal(seedDemo(b.raw, true), 0);                                      // one real building is enough to skip it
  const c = openDb(':memory:'); createCatalog(c.raw).createBuilding({ id: 'demo:milan-1', city: 'milan', name: 'A', address: 'B', floors: 1 });
  assert.equal(seedDemo(c.raw, true), 0);                                      // an old demo id: kept, no second listing on top
});

test('demo listing file: the format is checked on load, with clear errors, and a bad file adds nothing', () => {
  assert.equal(readDemo().city, 'milan');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-')), file = path.join(dir, 'demo.json');
  // A small listing of its own, so the errors below do not depend on the shipped one.
  const unit = (code, kind, floor, status = 'libero', tenant = null, robot = null) => ({ floor, code, kind, sqm: 50, status, tenant, robot, rentKarma: null });
  const good = { city: 'milan', buildings: [
    { id: 'osm:w11', name: 'Via Prova 1', address: 'Via Prova 1', floors: 3, units: [unit('N1', 'negozio', 0, 'affittato', 'Bar Uno', 'round'), unit('N2', 'negozio', 0)] },
    { id: 'osm:w12', name: 'Via Prova 2', address: 'Via Prova 2', floors: 2, units: [unit('N1', 'negozio', 0), unit('U1', 'ufficio', 1)] },
    { id: 'osm:r13', name: 'Via Prova 3', address: 'Via Prova 3', floors: 2, units: [unit('N1', 'negozio', 0)] }] };
  fs.writeFileSync(file, JSON.stringify(good)); assert.equal(readDemo(file).buildings.length, 3);
  assert.equal(seedDemo(openDb(':memory:').raw, true, file), 3);
  const tryWith = (mutate, re) => {
    const d = structuredClone(good); mutate(d); fs.writeFileSync(file, typeof d === 'string' ? d : JSON.stringify(d));
    assert.throws(() => readDemo(file), re);
    const db = openDb(':memory:');
    assert.throws(() => seedDemo(db.raw, true, file));
    assert.equal(db.raw.prepare('SELECT (SELECT COUNT(*) FROM buildings) + (SELECT COUNT(*) FROM units) AS n').get().n, 0);
  };
  fs.writeFileSync(file, '{ nope'); assert.throws(() => readDemo(file), /JSON/);
  tryWith(d => { d.city = 'Milano'; }, /city/);
  tryWith(d => { d.buildings = []; }, /almeno un edificio/);
  tryWith(d => { d.buildings[1].extra = 1; }, /edificio 2 \(osm:w12\): campo non previsto "extra"/);
  tryWith(d => { d.buildings[0].units[1].status = 'venduto'; }, /unità 2 \(N2\): "status"/);
  tryWith(d => { d.buildings[0].units[0].tenant = null; }, /"tenant"/);
  tryWith(d => { d.buildings[0].units[1].robot = 'orbita'; }, /"robot"/);
  tryWith(d => { d.buildings[0].units[1].rentKarma = 12.5; }, /"rentKarma"/);
  tryWith(d => { d.buildings[0].units[1].sqft = 3; }, /campo non previsto "sqft"/);
  // Errors the catalogue finds (floor above the roof) also name the building and the unit, and roll everything back.
  const d = structuredClone(good); d.buildings[2].units[0].floor = 99; fs.writeFileSync(file, JSON.stringify(d));
  const db = openDb(':memory:');
  assert.throws(() => seedDemo(db.raw, true, file), /edificio 3 \(osm:r13\), unità N1: Piano/);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM buildings').get().n, 0);
  // An explicit Karma rent and an empty euro price are kept as given.
  const e = structuredClone(good); e.buildings[0].units[1].rentKarma = 999; delete e.buildings[0].units[1].priceCents; fs.writeFileSync(file, JSON.stringify(e));
  const db2 = openDb(':memory:'); seedDemo(db2.raw, true, file);
  const n2 = createCatalog(db2.raw).publicCatalog('milan').buildings.flatMap(b => b.units).find(u => u.rentKarma === 999);
  assert.equal(n2.priceCents, null);
});

// ---- the HTTP side: tokens, status codes, public fields ----
import { loadTeam } from './tenants.js';
import { createApp } from './server.js';
import { config } from './config.js';

async function withApp(fn) {
  const db = openDb(':memory:'), quiet = { log() {}, error() {}, warn() {} };
  const app = createApp({ cfg: config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', ADMIN_TOKEN: 'admin-secret' }), db, team: loadTeam(), mailer: { send: async () => ({ sent: false }) }, fetchImpl: fetch, log: quiet });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, path, body, token = 'admin-secret') => {
    const r = await fetch(base + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
  };
  try { await fn({ call, db }); } finally { await app.close(); }
}

test('admin routes need the admin token, with a clear message', () => withApp(async ({ call }) => {
  const b = { id: 'osm:w1', city: 'milan', name: 'A', address: 'B', floors: 2 };
  for (const [m, p, body] of [['POST', '/api/admin/catalog/buildings', b], ['PUT', '/api/admin/catalog/buildings/osm%3Aw1', {}], ['DELETE', '/api/admin/catalog/buildings/osm%3Aw1'],
    ['POST', '/api/admin/catalog/units', {}], ['PUT', '/api/admin/catalog/units/1', {}], ['DELETE', '/api/admin/catalog/units/1'], ['POST', '/api/admin/catalog/units/1/status', {}]]) {
    for (const token of [null, 'wrong']) { const r = await call(m, p, body, token); assert.equal(r.status, 401, `${m} ${p}`); assert.match(r.body.error, /Token/); }
  }
  assert.equal((await call('POST', '/api/admin/catalog/buildings', b)).status, 201);
  assert.equal((await call('GET', '/api/admin/catalog/buildings')).status, 405);
}));

test('admin routes answer 400, 404 and 409 in Italian; deleting a building with units is refused', () => withApp(async ({ call }) => {
  await call('POST', '/api/admin/catalog/buildings', { id: 'osm:w1', city: 'milan', name: 'A', address: 'B', floors: 2 });
  assert.equal((await call('POST', '/api/admin/catalog/buildings', { id: 'osm:w1', city: 'milan', name: 'A', address: 'B', floors: 2 })).status, 409);
  assert.equal((await call('POST', '/api/admin/catalog/buildings', { id: 'bad', city: 'milan', name: 'A', address: 'B', floors: 2 })).status, 400);
  assert.equal((await call('POST', '/api/admin/catalog/buildings', { id: 'osm:w2', city: 'milan', name: 'A', address: 'B', floors: 2, extra: 1 })).status, 400);
  assert.equal((await call('PUT', '/api/admin/catalog/buildings/osm%3Aw9', { name: 'X' })).status, 404);
  const u = await call('POST', '/api/admin/catalog/units', { buildingId: 'osm:w1', floor: 1, label: 'U1', kind: 'ufficio', areaM2: 50, priceCents: 90000 });
  assert.equal(u.status, 201);
  const bad = await call('POST', '/api/admin/catalog/units', { buildingId: 'osm:w1', floor: 5, label: 'U2', kind: 'ufficio', areaM2: 50, priceCents: 90000 });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /Piano/);
  const del = await call('DELETE', '/api/admin/catalog/buildings/osm%3Aw1'); assert.equal(del.status, 409); assert.match(del.body.error, /unità/);
  const st = `/api/admin/catalog/units/${u.body.id}/status`;
  assert.equal((await call('POST', st, { from: 'libero', to: 'riservato' })).status, 200);
  assert.equal((await call('POST', st, { from: 'libero', to: 'riservato' })).status, 409);
  assert.equal((await call('POST', '/api/admin/catalog/units/777/status', { from: 'libero', to: 'riservato' })).status, 404);
  assert.equal((await call('DELETE', `/api/admin/catalog/units/${u.body.id}`)).status, 200);
  assert.equal((await call('DELETE', '/api/admin/catalog/buildings/osm%3Aw1')).status, 200);
}));

test('the public catalogue shows only public fields and is cacheable', () => withApp(async ({ call }) => {
  await call('POST', '/api/admin/catalog/buildings', { id: 'osm:w1', city: 'milan', name: 'Palazzo <b>X</b>', address: 'Via Prova 1', floors: 3 });
  const mk = async label => (await call('POST', '/api/admin/catalog/units', { buildingId: 'osm:w1', floor: 0, label, kind: 'negozio', areaM2: 40, priceCents: 100000 })).body.id;
  const [, b, c] = [await mk('A'), await mk('B'), await mk('C')];
  await call('POST', `/api/admin/catalog/units/${b}/status`, { from: 'libero', to: 'riservato' });
  await call('POST', `/api/admin/catalog/units/${c}/status`, { from: 'libero', to: 'riservato' });
  await call('POST', `/api/admin/catalog/units/${c}/status`, { from: 'riservato', to: 'affittato', tenantName: 'Ada Srl', tenantAvatar: 'modulo' });
  const r = await call('GET', '/api/catalog?city=milan', undefined, null);                // no token: the lobby is anonymous
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control'), /public, max-age=\d+/);
  const [bld] = r.body.buildings;
  assert.deepEqual(Object.keys(bld).sort(), ['address', 'city', 'floors', 'id', 'name', 'units']);
  const by = Object.fromEntries(bld.units.map(u => [u.label, u]));
  assert.deepEqual(Object.keys(by.A).sort(), ['areaM2', 'floor', 'id', 'kind', 'label', 'priceCents', 'rentKarma', 'status']);
  assert.equal(by.A.rentKarma, 240);                                           // negozio, 40 m², 6 Karma a m²
  assert.deepEqual(by.B, { ...by.B, status: 'riservato' }); assert.equal('tenant' in by.B, false);
  assert.deepEqual(by.C.tenant, { name: 'Ada Srl', avatar: 'modulo' });
  assert.deepEqual((await call('GET', '/api/catalog?city=roma', undefined, null)).body.buildings, []);
  assert.equal((await call('GET', '/api/catalog?city=../x', undefined, null)).status, 400);
  assert.equal((await call('POST', '/api/catalog', {}, null)).status, 405);
}));
