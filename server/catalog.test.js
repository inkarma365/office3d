import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { openDb } from './db.js';
import { createCatalog, seedDemo, ROBOT_MODELS, CatalogError } from './catalog.js';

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
  assert.throws(sql(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,status,updated_at) VALUES ('osm:w123',7,'Z','ufficio',5,5,'libero',1)`));
  assert.throws(sql(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,status,updated_at) VALUES ('osm:none',0,'Z','ufficio',5,5,'libero',1)`));
  assert.throws(sql(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,status,updated_at) VALUES ('osm:w123',0,'Z','ufficio',5,5,'affittato',1)`));
  assert.throws(sql(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,status,tenant_name,tenant_avatar,updated_at) VALUES ('osm:w123',0,'Z','ufficio',5,5,'libero','Ada','orbita',1)`));
  assert.throws(sql(`INSERT INTO units (building_id,floor,label,kind,area_m2,price_cents,status,tenant_name,tenant_avatar,updated_at) VALUES ('osm:w123',0,'Z','ufficio',5,5,'affittato','Ada','cat',1)`));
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
  assert.equal(seedDemo(a.raw, true), 5);
  const cat = createCatalog(a.raw), pub = cat.publicCatalog('milan');
  assert.equal(pub.buildings.length, 5);
  for (const b of pub.buildings) { assert.match(b.id, /^demo:milan-\d$/); assert.ok(b.units.length >= 3 && b.units.length <= 8); }
  const all = pub.buildings.flatMap(b => b.units);
  assert.deepEqual([...new Set(all.map(u => u.status))].sort(), ['affittato', 'libero', 'riservato']);
  assert.ok(new Set(all.filter(u => u.tenant).map(u => u.tenant.avatar)).size >= 3);
  assert.equal(seedDemo(a.raw, true), 0);                                      // not empty any more
  const b = openDb(':memory:'); createCatalog(b.raw).createBuilding({ id: 'osm:w1', city: 'milan', name: 'A', address: 'B', floors: 1 });
  assert.equal(seedDemo(b.raw, true), 0);                                      // one real building is enough to skip it
});
