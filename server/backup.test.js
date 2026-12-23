import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from './db.js';
import { createBackup } from './backup.js';

const DAY = 86_400_000, start = Date.UTC(2026, 11, 1, 9);
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'o3d-backup-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const quiet = () => { const errors = []; return { errors, log() {}, error: (...a) => errors.push(a.join(' ')) }; };

test('one whole copy a day, that opens and holds the data, readable only by us', t => {
  const dbFile = path.join(tmp(t), 'office3d.sqlite'), db = openDb(dbFile), log = quiet();
  t.after(() => db.close());
  const s = db.createSession({ clientName: 'Anna', company: '', email: 'anna@example.test', project: 'Sito', brief: {} });
  let at = start; const backup = createBackup(db.raw, { dbFile, now: () => at, log });
  const file = backup.run();
  assert.equal(path.basename(file), 'office3d-2026-12-01.sqlite');
  assert.equal(backup.run(), null, 'today is done');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const copy = new DatabaseSync(file, { readOnly: true });
  assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(copy.prepare('SELECT project FROM sessions WHERE id = ?').get(s.id).project, 'Sito');
  copy.close();
  at += DAY; assert.ok(backup.run());
  assert.deepEqual(log.errors, []);
});

test('keeps the last copies and never touches other files', t => {
  const dbFile = path.join(tmp(t), 'office3d.sqlite'), db = openDb(dbFile);
  t.after(() => db.close());
  let at = start; const backup = createBackup(db.raw, { dbFile, keep: 3, now: () => at, log: quiet() });
  backup.run(); fs.writeFileSync(path.join(backup.dir, 'mia-copia.sqlite'), 'x');
  for (let i = 0; i < 5; i++) { at += DAY; backup.run(); }
  assert.deepEqual(fs.readdirSync(backup.dir).sort(), ['mia-copia.sqlite', 'office3d-2026-12-04.sqlite', 'office3d-2026-12-05.sqlite', 'office3d-2026-12-06.sqlite']);
});

test('a copy cut short does not count, and a failure does not stop the office', t => {
  const dbFile = path.join(tmp(t), 'office3d.sqlite'), db = openDb(dbFile), log = quiet();
  const backup = createBackup(db.raw, { dbFile, now: () => start, log });
  fs.mkdirSync(backup.dir); fs.writeFileSync(path.join(backup.dir, 'office3d-2026-12-01.sqlite.part'), 'half');
  assert.ok(backup.run()); assert.equal(fs.readdirSync(backup.dir).length, 1);
  fs.rmSync(backup.dir, { recursive: true }); db.close();
  assert.equal(backup.run(), null); assert.equal(log.errors.length, 1);
});

test('no copy for a database in memory or with 0 copies to keep', () => {
  const db = openDb(':memory:');
  assert.equal(createBackup(db.raw, { dbFile: ':memory:', log: quiet() }).run(), null);
  assert.equal(createBackup(db.raw, { dbFile: 'x.sqlite', keep: 0, log: quiet() }).run(), null);
  db.close();
});
