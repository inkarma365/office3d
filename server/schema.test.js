// The upgrade path production takes: a database made by the schema of `main` before Karma, opened by this server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from './db.js';
import { SCHEMA_VERSION, migrate } from './schema.js';
import { createKarma } from './karma.js';
import { createCatalog } from './catalog.js';

const OLD = fs.readFileSync(new URL('./fixtures/main-schema.sql', import.meta.url), 'utf8');
const plain = rows => rows.map(r => ({ ...r }));

function oldDatabase() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'schema-')), 'old.sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(OLD);
  db.exec(`
    INSERT INTO sessions (id, created_at, updated_at, client_name, company, email, project, brief, viewer_hash, orch_hash, stage, state)
      VALUES ('sessione-di-prova-0001', 1, 2, 'Mario', 'Rossi Srl', 'm@example.com', 'Sito', '{"a":1}', 'vh', 'oh', 'brief', '{"sessions":[]}');
    INSERT INTO chats (id, created_at, updated_at, ip_hash, messages, turns, session_id) VALUES ('chat-1', 1, 2, 'ip', '[]', 3, 'sessione-di-prova-0001');
    INSERT INTO buildings (id, city, name, address, floors) VALUES ('osm:w1', 'milan', 'Palazzo', 'Via 1', 3);
    INSERT INTO units (id, building_id, floor, label, kind, area_m2, price_cents, status, updated_at) VALUES (5, 'osm:w1', 0, 'N1', 'negozio', 85, 520000, 'libero', 7);
    INSERT INTO units (id, building_id, floor, label, kind, area_m2, price_cents, status, updated_at) VALUES (9, 'osm:w1', 1, 'U1', 'ufficio', 83, 300000, 'riservato', 7);
    INSERT INTO units (id, building_id, floor, label, kind, area_m2, price_cents, status, tenant_name, tenant_avatar, updated_at)
      VALUES (12, 'osm:w1', 2, 'U2', 'ufficio', 140, 450000, 'affittato', 'Studio Verde', 'prisma', 7);
  `);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
  const before = { sessions: plain(db.prepare('SELECT * FROM sessions').all()), chats: plain(db.prepare('SELECT * FROM chats').all()) };
  db.close();
  return { file, before };
}

test('a database from the old main schema upgrades in place, keeping sessions, chats and units', () => {
  const { file, before } = oldDatabase();
  const db = openDb(file);
  assert.equal(db.raw.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.deepEqual(plain(db.raw.prepare('SELECT * FROM sessions').all()), before.sessions);
  assert.deepEqual(plain(db.raw.prepare('SELECT * FROM chats').all()), before.chats);
  assert.deepEqual(plain(db.raw.prepare('SELECT id, label, price_cents, rent_karma, status, tenant_name, tenant_avatar, lease_id FROM units ORDER BY id').all()), [
    { id: 5, label: 'N1', price_cents: 520000, rent_karma: 510, status: 'libero', tenant_name: null, tenant_avatar: null, lease_id: null },
    { id: 9, label: 'U1', price_cents: 300000, rent_karma: 330, status: 'riservato', tenant_name: null, tenant_avatar: null, lease_id: null },
    { id: 12, label: 'U2', price_cents: 450000, rent_karma: 560, status: 'affittato', tenant_name: 'Studio Verde', tenant_avatar: 'prisma', lease_id: null },
  ]);
  assert.deepEqual(plain(db.raw.prepare('PRAGMA foreign_key_check').all()), []);
  assert.equal(db.raw.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  // The catalogue rules came back with the new table...
  assert.throws(() => db.raw.exec("UPDATE units SET floor = 5 WHERE id = 5"), /floor out of range/);
  assert.throws(() => db.raw.exec("UPDATE units SET status = 'affittato', tenant_name = 'X', tenant_avatar = 'round' WHERE id = 5"), /status change/);
  // ...a new unit does not reuse an old id, and Karma works on the old data.
  const cat = createCatalog(db.raw);
  assert.ok(cat.createUnit({ buildingId: 'osm:w1', floor: 0, label: 'N2', kind: 'negozio', areaM2: 10 }).id > 12);
  const karma = createKarma(db.raw);
  const { lease } = karma.rent({ officeId: 'sessione-di-prova-0001', unitId: 5, tenantName: 'Caffè Luna', robot: 'orbita', rentKarma: 510, idempotencyKey: 'first-rent-1', actor: 'visitor' });
  assert.equal(lease.rentKarma, 510);
  assert.equal(karma.walletOf('sessione-di-prova-0001').balance, 2000 - 510);
  assert.deepEqual(karma.audit(), []);
  db.close();
  // Opening it again changes nothing.
  const again = openDb(file);
  assert.equal(again.raw.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.equal(again.raw.prepare("SELECT status FROM units WHERE id = 5").get().status, 'affittato');
  assert.equal(again.raw.prepare('SELECT COUNT(*) AS n FROM wallets').get().n, 3);
  again.close();
});

test('a new database gets the same schema as an upgraded one', () => {
  const { file } = oldDatabase(), up = openDb(file), fresh = openDb(':memory:');
  const shape = d => plain(d.raw.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all())
    .map(r => ({ ...r, sql: String(r.sql).replace(/\s+/g, ' ').replace(/CREATE TABLE "units"/, 'CREATE TABLE units') }));
  assert.deepEqual(shape(up), shape(fresh));
  up.close();
});

test('a database newer than this server is refused, and a failed step leaves the old version', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA user_version = 99');
  assert.throws(() => migrate(db), /più nuova/);
  const old = new DatabaseSync(':memory:');
  old.exec(OLD);
  old.exec("CREATE TABLE wallets (id INTEGER)");                    // step 2 cannot create its table: it must roll back whole
  assert.throws(() => migrate(old));
  assert.equal(old.prepare('PRAGMA user_version').get().user_version, 1);
  assert.equal(old.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name = 'units_new'").get().n, 0);
  assert.equal(old.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name = 'units_floor_ins'").get().n, 1);   // old triggers back
  assert.equal(old.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
});

test('F: the upgrade keeps the id counter of units, so the id of a unit deleted before it is never given again', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'schema-')), 'seq.sqlite');
  const old = new DatabaseSync(file);
  old.exec(OLD);
  old.exec(`INSERT INTO buildings (id, city, name, address, floors) VALUES ('osm:w1', 'milan', 'P', 'V', 2);
    INSERT INTO units (id, building_id, floor, label, kind, area_m2, price_cents, status, updated_at) VALUES (3, 'osm:w1', 0, 'A', 'ufficio', 50, 1, 'libero', 1);
    INSERT INTO units (id, building_id, floor, label, kind, area_m2, price_cents, status, updated_at) VALUES (20, 'osm:w1', 0, 'B', 'ufficio', 50, 1, 'libero', 1);
    DELETE FROM units WHERE id = 20;`);
  old.close();
  const db = openDb(file);
  assert.equal(createCatalog(db.raw).createUnit({ buildingId: 'osm:w1', floor: 1, label: 'C', kind: 'ufficio', areaM2: 10 }).id, 21);
  db.close();
});
