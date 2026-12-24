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

const V4 = fs.readFileSync(new URL('./fixtures/schema-v4.sql', import.meta.url), 'utf8');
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
  assert.deepEqual(plain(db.raw.prepare('SELECT * FROM sessions').all()), before.sessions.map(s => ({ ...s, set_aside_at: null })));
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

test('from version 4: the documents the client could already read are approved, a new one starts as a draft', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'schema-')), 'v4.sqlite'), old = new DatabaseSync(file);
  old.exec(V4);
  old.exec(`INSERT INTO sessions (id, created_at, updated_at, project, brief, viewer_hash, orch_hash) VALUES ('sessione-di-prova-0001', 1, 2, 'Sito', '{}', 'vh', 'oh');
    INSERT INTO documents (session_id, phase, member_id, title, body, created_at) VALUES ('sessione-di-prova-0001', 0, 'marta', 'Design', 'Testo uno', 100), ('sessione-di-prova-0001', 1, 'luca', 'Pagine', 'Testo due', 200);`);
  assert.equal(old.prepare('PRAGMA user_version').get().user_version, 4);
  const before = plain(old.prepare('SELECT * FROM documents ORDER BY id').all());
  old.close();
  const db = openDb(file), raw = db.raw;
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.deepEqual(plain(raw.prepare('SELECT * FROM documents ORDER BY id').all()), before.map(d => ({ ...d, status: 'approved', approved_at: d.created_at, review: null })));
  raw.exec("INSERT INTO documents (session_id, phase, member_id, title, body, created_at) VALUES ('sessione-di-prova-0001', 2, 'luca', 'T', 'B', 300)");
  assert.deepEqual(plain(raw.prepare('SELECT status, approved_at FROM documents WHERE phase = 2').all()), [{ status: 'draft', approved_at: null }]);
  assert.throws(() => raw.exec("UPDATE documents SET status = 'approved' WHERE phase = 2"), /CHECK/, 'an approved document has its time');
  assert.throws(() => raw.exec("UPDATE documents SET status = 'letto' WHERE phase = 2"), /CHECK/);
  db.close();
});

test('a question for the client is answered only after it was sent, and the answer has its time', () => {
  const { raw } = openDb(':memory:');
  raw.exec("INSERT INTO sessions (id, created_at, updated_at, project, brief, viewer_hash, orch_hash) VALUES ('sessione-di-prova-0001', 1, 2, 'Sito', '{}', 'vh', 'oh')");
  const add = (answer, sent, answered) => raw.prepare("INSERT INTO client_questions (session_id, question, answer, created_at, sent_at, answered_at) VALUES ('sessione-di-prova-0001', 'Foto?', ?, 1, ?, ?)").run(answer, sent, answered);
  add(null, null, null); add('Sì', 2, 3);
  for (const x of [['Sì', null, 3], ['Sì', 2, null], [null, 2, 3], ['', 2, 3]]) assert.throws(() => add(...x), /CHECK/);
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

test('step 3 holds the rules of quotes and payments: whole cents, known states, one live quote, one payment of each kind', () => {
  const db = openDb(':memory:'), raw = db.raw, { id } = db.createSession({ project: 'P', brief: {} });
  const quote = (version, status, net = 100000, o = {}) => raw.prepare(`INSERT INTO quotes (session_id, version, status, items, net_cents, vat_percent, vat_cents, total_cents, deposit_cents, created_at, sent_at)
    VALUES (?, ?, ?, '[]', ?, 22, ?, ?, ?, 1, ?)`).run(id, version, status, net, o.vat ?? net * 0.22, o.total ?? net * 1.22, o.deposit ?? net * 0.61, status === 'draft' ? null : 1).lastInsertRowid;
  const q1 = quote(1, 'sent');
  assert.throws(() => quote(2, 'sent'), /UNIQUE/, 'one sent quote per office');
  assert.throws(() => quote(2, 'draft', -100), /CHECK/, 'no negative money');
  assert.throws(() => quote(2, 'draft', 100.5), /CHECK/, 'whole cents only');
  assert.throws(() => quote(2, 'draft', 100000, { total: 1 }), /CHECK/, 'total = net + VAT');
  assert.throws(() => quote(2, 'inviato'), /CHECK/);
  quote(2, 'draft');
  assert.throws(() => raw.exec(`INSERT INTO meetings (session_id, status, created_at, updated_at) VALUES ('${id}', 'boh', 1, 1)`), /CHECK/);
  const pay = (status, kind = 'deposit') => raw.prepare(`INSERT INTO payments (session_id, quote_id, kind, amount_cents, method, status, created_at, paid_at) VALUES (?, ?, ?, 61000, 'manual', ?, 1, ?)`)
    .run(id, q1, kind, status, status === 'paid' ? 2 : null);
  pay('paid');
  assert.throws(() => pay('paid'), /UNIQUE/, 'the deposit is paid once');
  assert.throws(() => pay('paid', 'tip'), /CHECK/);
  pay('pending');
  assert.throws(() => raw.exec(`INSERT INTO documents (session_id, phase, member_id, title, body, created_at) VALUES ('nessuna-sessione', 0, 'luca', 'T', 'B', 1)`), /FOREIGN KEY/);
  raw.prepare(`INSERT INTO documents (session_id, phase, member_id, title, body, created_at) VALUES (?, 0, 'luca', 'T', 'B', 1)`).run(id);
  assert.throws(() => raw.prepare(`INSERT INTO documents (session_id, phase, member_id, title, body, created_at) VALUES (?, 0, 'marta', 'T', 'B', 1)`).run(id), /UNIQUE/, 'one document per phase');
  db.close();
});
