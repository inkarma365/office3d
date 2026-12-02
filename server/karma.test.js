// Karma: the money rules. Each test names the invariant it holds (I1-I12, listed at the top of server/karma.js),
// and every scenario ends with audit(), which checks all of them against the data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { openDb } from './db.js';
import { createCatalog, rentKarmaFor, KARMA_PER_M2 } from './catalog.js';
import { createKarma, KarmaError, tenantName } from './karma.js';

const DAY = 86_400_000, PERIOD = 30 * DAY, T0 = 1_800_000_000_000;

function setup({ welcome = 2000, maxLeases = 3, file = ':memory:' } = {}) {
  const db = openDb(file), clock = { t: T0 };
  const karma = createKarma(db.raw, { welcome, periodMs: PERIOD, maxLeases, now: () => clock.t });
  const cat = createCatalog(db.raw);
  cat.createBuilding({ id: 'osm:w1', city: 'milan', name: 'Palazzo Prova', address: 'Via Prova 1', floors: 4 });
  const unit = (label, o = {}) => cat.createUnit({ buildingId: 'osm:w1', floor: 1, label, kind: 'ufficio', areaM2: 120, ...o }).id;   // 480 Karma
  const office = () => db.createSession({ project: 'P', brief: {} }).id;
  const ok = () => assert.deepEqual(karma.audit(), []);
  const balance = id => karma.walletOf(id).balance;
  const rows = () => db.raw.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
  const unitRow = id => db.raw.prepare('SELECT * FROM units WHERE id = ?').get(id);
  return { db, clock, karma, cat, unit, office, ok, balance, rows, unitRow };
}
let keyN = 0;
const key = () => `key-${String(++keyN).padStart(6, '0')}`;
const rentArgs = (officeId, unitId, o = {}) => ({ officeId, unitId, tenantName: 'Bottega Uno', robot: 'orbita', rentKarma: 480, idempotencyKey: key(), actor: 'orchestrator', ...o });
const refuses = (fn, status, re) => assert.throws(fn, e => e instanceof KarmaError && e.status === status && (!re || re.test(e.message)), `expected ${status}`);
const sqlFails = (db, sql, re) => assert.throws(() => db.raw.exec(sql), re);

test('prices: Karma per m² by kind, rounded to the nearest 10, at least 10 (rentKarma null computes it)', () => {
  assert.deepEqual(KARMA_PER_M2, { negozio: 6, ufficio: 4 });
  assert.equal(rentKarmaFor('negozio', 85), 510);
  assert.equal(rentKarmaFor('ufficio', 83), 330);                  // 332 -> 330
  assert.equal(rentKarmaFor('ufficio', 84), 340);                  // 336 -> 340
  assert.equal(rentKarmaFor('ufficio', 1), 10);
  const { cat, unit, unitRow } = setup();
  assert.equal(unitRow(unit('A')).rent_karma, 480);
  assert.equal(unitRow(unit('B', { rentKarma: 777 })).rent_karma, 777);
  const c = unit('C');
  assert.equal(cat.updateUnit(c, { areaM2: 50 }).rentKarma, 480);  // the rent stays unless asked
  assert.equal(cat.updateUnit(c, { rentKarma: null }).rentKarma, 200);
  for (const rentKarma of [0, -5, 12.5, '100', 2_000_000]) assert.throws(() => unit('D', { rentKarma }), /Affitto/);
  const pub = cat.publicCatalog('milan');
  assert.equal(pub.currency, 'Karma'); assert.equal(pub.rentPeriodDays, 30);
  assert.deepEqual(Object.keys(pub.buildings[0].units[0]).slice(0, 7), ['id', 'floor', 'label', 'kind', 'areaM2', 'rentKarma', 'priceCents']);
});

test('I2 I3 I4: the welcome grant comes once, lazily, from the mint; balances sum to 0', () => {
  const s = setup(), a = s.office(), b = s.office();
  assert.equal(s.rows(), 0);                                        // nothing until the wallet is first used
  assert.equal(s.balance(a), 2000); assert.equal(s.balance(a), 2000); assert.equal(s.balance(b), 2000);
  assert.equal(s.rows(), 2);
  const mint = s.karma.wallets().find(w => w.ownerId === 'mint');
  assert.equal(mint.balance, -4000);
  s.ok();
  refuses(() => s.karma.walletOf('nobody-here-12345'), 404);
  const z = setup({ welcome: 0 }), c = z.office();
  assert.equal(z.balance(c), 0); assert.equal(z.rows(), 0); z.ok();
});

test('I1-I5, I8, I9: the database refuses what the code would never do', () => {
  const s = setup(), a = s.office(), u = s.unit('A');
  const { lease } = s.karma.rent(rentArgs(a, u));
  const w = s.karma.walletOf(a).id, [mint, treasury] = [1, 2], db = s.db;
  const ins = (from, to, amount, kind = 'gift', extra = '') => `INSERT INTO ledger (at, from_wallet, to_wallet, amount, kind, idem_key, actor${extra ? ', lease_id, period, unit_id' : ''})
    VALUES (1, ${from}, ${to}, ${amount}, '${kind}', 'raw-${Math.random()}', 'system'${extra})`;
  sqlFails(db, 'UPDATE ledger SET amount = 1 WHERE id = 1', /append only/);
  sqlFails(db, 'DELETE FROM ledger', /append only/);
  sqlFails(db, `INSERT OR REPLACE INTO ledger (at, from_wallet, to_wallet, amount, kind, idem_key, actor) VALUES (1, ${mint}, ${w}, 1, 'grant', 'welcome:${a}', 'system')`, /append only/);   // H: REPLACE deletes first
  sqlFails(db, `UPDATE wallets SET balance = balance + 10 WHERE id = ${w}`, /equal the ledger/);
  sqlFails(db, `INSERT INTO wallets (owner_kind, owner_id, balance, created_at) VALUES ('office', 'x', 50, 1)`, /starts empty/);
  sqlFails(db, `UPDATE wallets SET owner_id = 'y' WHERE id = ${w}`, /keeps its owner/);
  sqlFails(db, `DELETE FROM wallets WHERE id = ${w}`, /never deleted/);
  sqlFails(db, ins(w, treasury, 1.5), /CHECK/);
  sqlFails(db, ins(w, treasury, 0), /CHECK/);
  sqlFails(db, ins(w, w, 1), /CHECK/);
  sqlFails(db, ins(w, treasury, 1521), /CHECK/);                    // 1520 left: below zero is refused
  sqlFails(db, ins(treasury, w, 5, 'grant'), /only the mint/);
  sqlFails(db, ins(mint, w, 5, 'gift'), /only the mint/);
  sqlFails(db, ins(w, mint, 5, 'gift'), /only the mint/);
  sqlFails(db, ins(w, treasury, 480, 'rent', `, ${lease.id}, 1, ${u}`), /UNIQUE|does not match/);   // period 1 again
  sqlFails(db, ins(w, treasury, 480, 'rent', `, ${lease.id}, 3, ${u}`), /does not match/);          // skips period 2
  sqlFails(db, ins(w, treasury, 100, 'rent', `, ${lease.id}, 2, ${u}`), /does not match/);          // wrong price
  sqlFails(db, ins(w, treasury, 5, 'refund'), /CHECK/);                                           // refund without lease
  sqlFails(db, `UPDATE leases SET periods_paid = 2, paid_until = paid_until + period_ms WHERE id = ${lease.id}`, /not allowed/);
  sqlFails(db, `UPDATE leases SET tenant_name = 'Altro' WHERE id = ${lease.id}`, /not allowed/);
  sqlFails(db, `UPDATE leases SET state = 'active' WHERE id = ${lease.id}; UPDATE leases SET state = 'ending' WHERE id = ${lease.id}; UPDATE leases SET state = 'active' WHERE id = ${lease.id}`, /not allowed/);
  sqlFails(db, `DELETE FROM leases WHERE id = ${lease.id}`, /never deleted/);
  sqlFails(db, `UPDATE units SET status = 'libero', tenant_name = NULL, tenant_avatar = NULL, lease_id = NULL WHERE id = ${u}`, /unit is leased/);
  sqlFails(db, `UPDATE units SET tenant_name = 'Altro' WHERE id = ${u}`, /unit is leased/);
  sqlFails(db, `DELETE FROM units WHERE id = ${u}`, /unit is leased/);
  const v = s.unit('B');
  sqlFails(db, `UPDATE units SET status = 'affittato', tenant_name = 'X', tenant_avatar = 'round' WHERE id = ${v}`, /status change/);   // libero -> affittato needs a lease
  sqlFails(db, `INSERT INTO leases (unit_id, building_id, unit_label, office_id, wallet_id, tenant_name, robot, rent_karma, period_ms, started_at, periods_paid, paid_until, idem_key, actor)
    VALUES (${u}, 'osm:w1', 'A', '${a}', ${w}, 'Altro', 'round', 480, ${PERIOD}, 1, 0, 1, 'raw-lease', 'visitor')`, /not free|UNIQUE/);   // a second live lease on one unit
  // An ended lease is fixed for good.
  s.karma.adminEnd(lease.id);
  sqlFails(db, `UPDATE leases SET end_reason = 'unpaid' WHERE id = ${lease.id}`, /not allowed/);
  s.ok();
});

test('I7: one idempotency key moves money once; the same key with other details is refused', () => {
  const s = setup(), a = s.office();
  const g = { officeId: a, amount: 500, idempotencyKey: 'topup-0001' };
  const first = s.karma.grant(g), again = s.karma.grant(g);
  assert.equal(first.replayed, false); assert.equal(again.replayed, true);
  assert.deepEqual(again.entry, first.entry);
  assert.equal(s.balance(a), 2500);
  refuses(() => s.karma.grant({ ...g, amount: 600 }), 409);
  refuses(() => s.karma.grant({ ...g, officeId: s.office() }), 409);
  assert.equal(s.balance(a), 2500);
  for (const amount of [0, -1, 1.5, '10', 1_000_001]) refuses(() => s.karma.grant({ ...g, amount, idempotencyKey: key() }), 400);
  refuses(() => s.karma.grant({ ...g, idempotencyKey: 'short' }), 400);
  s.ok();
});

test('I6 I7: double spend with the same key and with different keys', () => {
  const s = setup({ welcome: 700 }), a = s.office(), u1 = s.unit('A'), u2 = s.unit('B');
  const args = rentArgs(a, u1);
  const first = s.karma.rent(args), again = s.karma.rent(args);
  assert.equal(again.replayed, true); assert.equal(again.lease.id, first.lease.id); assert.equal(again.event, null);
  assert.equal(s.balance(a), 220);                                  // charged once
  refuses(() => s.karma.rent({ ...args, unitId: u2 }), 409, /chiave/);  // same key, other unit: nothing happens
  // A new key for a second unit: 480 needed, 220 left.
  const before = s.rows();
  assert.throws(() => s.karma.rent(rentArgs(a, u2)), e => e.status === 402 && e.extra.missing === 260 && e.extra.balance === 220 && e.extra.price === 480 && /mancano 260/.test(e.message));
  assert.equal(s.rows(), before); assert.equal(s.unitRow(u2).status, 'libero');
  s.ok();
});

test('I9: two offices, one unit: the second pays nothing and gets 409', () => {
  const s = setup(), a = s.office(), b = s.office(), u = s.unit('A');
  s.karma.rent(rentArgs(a, u));
  refuses(() => s.karma.rent(rentArgs(b, u, { tenantName: 'Altra Ditta' })), 409, /non è più libera/);
  assert.equal(s.balance(b), 2000);
  assert.equal(s.unitRow(u).tenant_name, 'Bottega Uno');
  s.ok();
});

// Real concurrency: separate threads with their own database connections, released at the same instant.
async function race(file, jobs) {
  const flag = new Int32Array(new SharedArrayBuffer(8));
  const code = `
    const { workerData: w, parentPort } = require('node:worker_threads');
    (async () => {
      const { openDb } = await import(w.dbUrl), { createKarma } = await import(w.karmaUrl);
      const db = openDb(w.file), karma = createKarma(db.raw, { welcome: w.welcome, periodMs: ${PERIOD} });
      const flag = new Int32Array(w.flag); Atomics.add(flag, 1, 1); Atomics.wait(flag, 0, 0);
      let out; try { out = { ok: true, r: karma[w.op](w.args) }; } catch (e) { out = { ok: false, status: e.status, message: e.message }; }
      db.close(); parentPort.postMessage(out);
    })();`;
  const dbUrl = new URL('./db.js', import.meta.url).href, karmaUrl = new URL('./karma.js', import.meta.url).href;
  const done = jobs.map(j => new Promise((resolve, reject) => {
    const w = new Worker(code, { eval: true, workerData: { ...j, dbUrl, karmaUrl, file, flag: flag.buffer } });
    w.once('message', resolve); w.once('error', reject);
  }));
  while (Atomics.load(flag, 1) < jobs.length) await new Promise(r => setTimeout(r, 5));
  Atomics.store(flag, 0, 1); Atomics.notify(flag, 0);
  return Promise.all(done);
}
const tmpDb = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'karma-')), 'k.sqlite');

test('I6 I9: two offices rent the same unit at the same moment in two threads: exactly one wins', async () => {
  const file = tmpDb(), s = setup({ file }), a = s.office(), b = s.office(), u = s.unit('A');
  s.balance(a); s.balance(b);
  const out = await race(file, [a, b].map((o, i) => ({ welcome: 2000, op: 'rent', args: rentArgs(o, u, { tenantName: `Ditta ${i + 1}` }) })));
  assert.equal(out.filter(x => x.ok).length, 1, JSON.stringify(out));
  assert.equal(out.find(x => !x.ok).status, 409);
  assert.deepEqual([s.balance(a), s.balance(b)].sort(), [1520, 2000]);
  s.ok(); s.db.close();
});

test('I6 I3: one wallet, two different rents at the same moment, money for one: exactly one is paid', async () => {
  const file = tmpDb(), s = setup({ file, welcome: 700 }), a = s.office(), u1 = s.unit('A'), u2 = s.unit('B');
  s.balance(a);
  const out = await race(file, [u1, u2].map(u => ({ welcome: 700, op: 'rent', args: rentArgs(a, u) })));
  assert.equal(out.filter(x => x.ok).length, 1, JSON.stringify(out));
  assert.equal(out.find(x => !x.ok).status, 402);
  assert.equal(s.balance(a), 220);
  s.ok(); s.db.close();
});

test('I7: the same rent sent twice at the same moment in two threads is charged once', async () => {
  const file = tmpDb(), s = setup({ file }), a = s.office(), u = s.unit('A');
  s.balance(a);
  const args = rentArgs(a, u);
  const out = await race(file, [{ welcome: 2000, op: 'rent', args }, { welcome: 2000, op: 'rent', args }]);
  assert.ok(out.every(x => x.ok), JSON.stringify(out));
  assert.deepEqual(out.map(x => x.r.replayed).sort(), [false, true]);
  assert.equal(s.balance(a), 1520);
  s.ok(); s.db.close();
});

test('rent rules: free units only, the lease limit, the robot, the key, the role (I10)', () => {
  const s = setup({ welcome: 100_000, maxLeases: 2 }), a = s.office();
  const [u1, u2, u3, r, d] = ['A', 'B', 'C', 'R', 'D'].map(l => s.unit(l));
  s.cat.changeStatus(r, { from: 'libero', to: 'riservato' });
  s.cat.changeStatus(d, { from: 'libero', to: 'riservato' }); s.cat.changeStatus(d, { from: 'riservato', to: 'affittato', tenantName: 'Demo', tenantAvatar: 'tall' });
  refuses(() => s.karma.rent(rentArgs(a, r)), 409);                 // reserved
  refuses(() => s.karma.rent(rentArgs(a, d)), 409);                 // rented by the admin, without a lease
  refuses(() => s.karma.rent(rentArgs(a, 9999)), 404);
  refuses(() => s.karma.rent(rentArgs(a, 1.5)), 400);
  refuses(() => s.karma.rent(rentArgs(a, u1, { robot: 'dragon' })), 400);
  refuses(() => s.karma.rent(rentArgs(a, u1, { robot: undefined })), 400);
  refuses(() => s.karma.rent(rentArgs(a, u1, { idempotencyKey: 'a b c d e f g h' })), 400);
  refuses(() => s.karma.rent(rentArgs(a, u1, { idempotencyKey: undefined })), 400);
  refuses(() => s.karma.rent(rentArgs(a, u1, { actor: 'admin' })), 403);
  refuses(() => s.karma.rent(rentArgs('nobody-here-12345', u1)), 404);
  const { lease, event } = s.karma.rent(rentArgs(a, u1, { actor: 'visitor' }));
  assert.equal(event.type, 'LeaseStarted'); assert.equal(event.lease.id, lease.id);
  assert.deepEqual({ state: lease.state, periodsPaid: lease.periodsPaid, paidUntil: lease.paidUntil, rent: lease.rentKarma, building: lease.buildingName },
    { state: 'active', periodsPaid: 1, paidUntil: T0 + PERIOD, rent: 480, building: 'Palazzo Prova' });
  s.karma.rent(rentArgs(a, u2));
  refuses(() => s.karma.rent(rentArgs(a, u3)), 409, /massimo/);    // the limit counts live leases
  s.karma.cancel({ officeId: a, leaseId: lease.id });
  refuses(() => s.karma.rent(rentArgs(a, u3)), 409, /massimo/);    // a cancelled lease still holds its unit until paid_until
  assert.equal(s.db.raw.prepare("SELECT actor FROM ledger WHERE kind = 'rent' AND lease_id = ?").get(lease.id).actor, 'visitor');
  s.ok();
});

test('I11: the public tenant name is checked and never filled in by the server', () => {
  for (const [v, out] of [['  Caffè   Luna ', 'Caffè Luna'], ['Studio 3 & Figli (Milano)', 'Studio 3 & Figli (Milano)'], ['Ö1', 'Ö1']]) assert.equal(tenantName(v), out);
  for (const v of [undefined, null, 42, '', ' ', 'A', 'x'.repeat(41), 'mail@esempio.it', 'https://x.it', 'a/b', '<b>Ciao</b>', 'Suono\u0007', '-Trattino', 'Ciao: sì'])
    assert.throws(() => tenantName(v), e => e instanceof KarmaError && e.status === 400, String(v));
  const s = setup(), a = s.office(), u = s.unit('A');
  refuses(() => s.karma.rent(rentArgs(a, u, { tenantName: undefined })), 400);
  assert.equal(s.unitRow(u).status, 'libero');
  s.karma.rent(rentArgs(a, u, { tenantName: '  Forno  Nuovo ' }));
  const pub = s.cat.publicCatalog('milan').buildings[0].units[0];
  assert.deepEqual(pub.tenant, { name: 'Forno Nuovo', avatar: 'orbita' });
  assert.ok(!JSON.stringify(s.cat.publicCatalog('milan')).includes(a), 'the office id never reaches the public catalogue');
});

test('I8: renewal over several periods, a double tick, catch-up after downtime, and the end at the first unpaid period', () => {
  const s = setup(), a = s.office(), u = s.unit('A');
  const { lease } = s.karma.rent(rentArgs(a, u));                    // 2000 -> 1520
  s.clock.t = T0 + PERIOD - 1;
  assert.deepEqual(s.karma.renewDue(), []);                          // not due yet
  s.clock.t = T0 + PERIOD;                                           // due exactly at paid_until
  assert.deepEqual(s.karma.renewDue().map(e => [e.type, e.period]), [['LeaseRenewed', 2]]);
  assert.deepEqual(s.karma.renewDue(), []);                          // a second tick charges nothing
  assert.equal(s.balance(a), 1040);
  // The server was down for four periods: it charges what it can (1040 -> 560 -> 80), then ends the lease.
  s.clock.t = T0 + 5 * PERIOD + 1234;
  const ev = s.karma.renewDue();
  assert.deepEqual(ev.map(e => e.type), ['LeaseRenewed', 'LeaseRenewed', 'LeaseEnded']);
  assert.equal(ev[2].reason, 'unpaid'); assert.equal(ev[2].missing, 400);
  const l = s.karma.lease(lease.id);
  assert.deepEqual([l.state, l.endReason, l.periodsPaid, l.paidUntil, l.endedAt], ['ended', 'unpaid', 4, T0 + 4 * PERIOD, T0 + 4 * PERIOD]);
  assert.equal(s.balance(a), 80);
  assert.equal(s.unitRow(u).status, 'libero'); assert.equal(s.unitRow(u).lease_id, null);
  assert.deepEqual(s.karma.renewDue(), []);
  s.ok();
});

test('I8: a second server on the same database never charges a period twice', () => {
  const file = tmpDb(), s = setup({ file }), a = s.office(), u = s.unit('A');
  s.karma.rent(rentArgs(a, u));
  const other = openDb(file), k2 = createKarma(other.raw, { periodMs: PERIOD, now: () => s.clock.t });
  s.clock.t = T0 + 2 * PERIOD;
  const e1 = k2.renewDue(), e2 = s.karma.renewDue();
  assert.equal(e1.length + e2.length, 2);                            // periods 2 and 3, once each
  assert.equal(s.balance(a), 2000 - 3 * 480);
  s.ok(); other.close(); s.db.close();
});

test('renewal leaves alone units rented by an admin or by the demo listing', () => {
  const s = setup(), d = s.unit('D');
  s.cat.changeStatus(d, { from: 'libero', to: 'riservato' });
  s.cat.changeStatus(d, { from: 'riservato', to: 'affittato', tenantName: 'Demo Srl', tenantAvatar: 'tall' });
  s.clock.t = T0 + 10 * PERIOD;
  assert.deepEqual(s.karma.renewDue(), []);
  assert.equal(s.unitRow(d).status, 'affittato');
  assert.equal(s.cat.changeStatus(d, { from: 'affittato', to: 'libero' }).status, 'libero');   // the admin still frees it
});

test('I12: cancel gives no refund, keeps the unit until paid_until, and stops the renewals', () => {
  const s = setup(), a = s.office(), b = s.office(), u = s.unit('A');
  const { lease } = s.karma.rent(rentArgs(a, u));
  refuses(() => s.karma.cancel({ officeId: b, leaseId: lease.id }), 404);   // another office's lease does not exist for it
  refuses(() => s.karma.cancel({ officeId: a, leaseId: 9999 }), 404);
  const c = s.karma.cancel({ officeId: a, leaseId: lease.id });
  assert.equal(c.lease.state, 'ending'); assert.equal(c.event.type, 'LeaseEnding');
  assert.equal(s.karma.cancel({ officeId: a, leaseId: lease.id }).replayed, true);
  assert.equal(s.balance(a), 1520);
  s.clock.t = T0 + PERIOD - 1;
  assert.deepEqual(s.karma.renewDue(), []);
  assert.equal(s.unitRow(u).status, 'affittato');
  s.clock.t = T0 + 3 * PERIOD;
  const ev = s.karma.renewDue();
  assert.deepEqual(ev.map(e => [e.type, e.reason]), [['LeaseEnded', 'cancelled']]);
  assert.equal(s.karma.lease(lease.id).endedAt, T0 + PERIOD);
  assert.equal(s.balance(a), 1520);
  assert.equal(s.unitRow(u).status, 'libero');
  refuses(() => s.karma.cancel({ officeId: a, leaseId: lease.id }), 409);
  s.ok();
});

test('I9 I12: an admin cannot free, delete or re-rent a leased unit; ending the lease pays back the unused time', () => {
  const s = setup(), a = s.office(), u = s.unit('A');
  const { lease } = s.karma.rent(rentArgs(a, u));
  const catRefuses = (fn, status) => assert.throws(fn, e => e.status === status && /contratto/.test(e.message));
  catRefuses(() => s.cat.changeStatus(u, { from: 'affittato', to: 'libero' }), 409);
  catRefuses(() => s.cat.deleteUnit(u), 409);
  assert.throws(() => s.cat.deleteBuilding('osm:w1'), e => e.status === 409);
  assert.equal(s.cat.updateUnit(u, { rentKarma: 999, label: 'A1' }).rentKarma, 999);   // the listing changes...
  assert.equal(s.karma.lease(lease.id).rentKarma, 480);                                 // ...the signed rent does not
  s.clock.t = T0 + PERIOD / 4;                                       // three quarters of the period are unused
  const r = s.karma.adminEnd(lease.id);
  assert.equal(r.refund, 360); assert.equal(r.event.type, 'LeaseEnded'); assert.equal(r.event.reason, 'admin');
  assert.equal(s.balance(a), 1520 + 360);
  assert.equal(s.db.raw.prepare("SELECT COUNT(*) AS n FROM ledger WHERE kind = 'refund' AND lease_id = ?").get(lease.id).n, 1);
  assert.equal(s.unitRow(u).status, 'libero');
  refuses(() => s.karma.adminEnd(lease.id), 409);
  refuses(() => s.karma.adminEnd(9999), 404);
  // The unit can go now; the lease stays as history.
  s.cat.deleteUnit(u);
  assert.equal(s.karma.leasesOf(a)[0].unitLabel, 'A');
  s.ok();
  // A refund is rounded down and never more than one period.
  const t = setup(), o = t.office(), v = t.unit('V', { rentKarma: 7 });
  const l2 = t.karma.rent(rentArgs(o, v, { rentKarma: 7 })).lease;
  t.clock.t = T0 + 1;
  assert.equal(t.karma.adminEnd(l2.id).refund, 6);                   // 7 * (PERIOD - 1) / PERIOD = 6.99.. -> 6
  t.ok();
});

test('the office view: balance, movements with a sign, its own leases only', () => {
  const s = setup(), a = s.office(), b = s.office(), u = s.unit('A'), v = s.unit('B');
  s.karma.rent(rentArgs(a, u)); s.karma.rent(rentArgs(b, v));
  const view = s.karma.officeView(a);
  assert.equal(view.currency, 'Karma'); assert.equal(view.balance, 1520); assert.equal(view.periodDays, 30); assert.equal(view.maxLeases, 3);
  assert.deepEqual(view.movements.map(m => [m.kind, m.amount]), [['rent', -480], ['grant', 2000]]);
  assert.deepEqual(view.leases.map(l => l.unitId), [u]);
  assert.ok(!JSON.stringify(view).includes(b));
});

test('I6: a write that waits too long for the lock moves nothing and says so plainly', () => {
  const file = tmpDb(), s = setup({ file }), a = s.office(), u = s.unit('A');
  s.balance(a);
  const other = openDb(file);
  s.db.raw.exec('PRAGMA busy_timeout = 50');
  other.raw.exec('BEGIN IMMEDIATE');
  refuses(() => s.karma.rent(rentArgs(a, u)), 503, /riprova/);
  other.raw.exec('ROLLBACK'); other.close();
  assert.equal(s.balance(a), 2000); assert.equal(s.unitRow(u).status, 'libero');
  s.ok(); s.db.close();
});

// ---- fix round: one test per defect the second review proved (B-E, G, I here; F in schema.test.js; A and J in karma-routes.test.js)

test('B, I14: cancel, admin end and rent settle the office’s due periods first, as the job would', () => {
  // Cancel of an overdue lease: the started period is charged, the lease ends at the end of that period.
  let s = setup(), a = s.office(), u = s.unit('A');
  let { lease } = s.karma.rent(rentArgs(a, u));
  s.clock.t = T0 + PERIOD + 10;
  const c = s.karma.cancel({ officeId: a, leaseId: lease.id });
  assert.deepEqual([c.lease.state, c.lease.periodsPaid, c.events.map(e => e.type)], ['ending', 2, ['LeaseRenewed', 'LeaseEnding']]);
  s.clock.t = T0 + 2 * PERIOD;
  assert.deepEqual(s.karma.renewDue().map(e => e.reason), ['cancelled']);
  assert.equal(s.karma.lease(lease.id).endedAt, T0 + 2 * PERIOD); assert.equal(s.balance(a), 2000 - 960); s.ok();
  // The same without the Karma for the started period: the lease ends 'unpaid' and the cancel answers with it.
  s = setup({ welcome: 500 }); a = s.office(); u = s.unit('A');
  ({ lease } = s.karma.rent(rentArgs(a, u)));
  s.clock.t = T0 + PERIOD + 10;
  const c2 = s.karma.cancel({ officeId: a, leaseId: lease.id });
  assert.deepEqual([c2.lease.state, c2.lease.endReason, c2.lease.endedAt, c2.event], ['ended', 'unpaid', T0 + PERIOD, null]); s.ok();
  // Admin end of an overdue lease: the started period is charged, then the unused part of it is paid back.
  s = setup(); a = s.office(); u = s.unit('A');
  ({ lease } = s.karma.rent(rentArgs(a, u)));
  s.clock.t = T0 + PERIOD + PERIOD / 4;
  const r = s.karma.adminEnd(lease.id);
  assert.deepEqual([r.refund, r.events.map(e => e.type), s.balance(a)], [360, ['LeaseRenewed', 'LeaseEnded'], 2000 - 960 + 360]); s.ok();
  // Rent with money for one period only: the old lease's due period comes first, so the new rent gets a 402.
  s = setup({ welcome: 1000 }); a = s.office(); u = s.unit('A'); const v = s.unit('B');
  ({ lease } = s.karma.rent(rentArgs(a, u)));                         // 1000 -> 520
  s.clock.t = T0 + PERIOD + 10;
  assert.throws(() => s.karma.rent(rentArgs(a, v)), e => e.status === 402 && e.extra.balance === 40);
  assert.deepEqual(s.karma.renewDue().map(e => e.type), ['LeaseRenewed']);   // the old lease keeps its space and pays
  assert.equal(s.karma.lease(lease.id).state, 'active'); assert.equal(s.unitRow(v).status, 'libero'); s.ok();
});

test('C: catch-up goes one period at a time, earliest paid_until first, across the leases of a wallet', () => {
  const s = setup({ welcome: 2000 }), a = s.office(), u = s.unit('A'), v = s.unit('B');
  const A = s.karma.rent(rentArgs(a, u)).lease;                       // 2000 -> 1520, paid until T0 + P
  s.clock.t = T0 + 1000;
  const B = s.karma.rent(rentArgs(a, v)).lease;                       // 1520 -> 1040, paid until T0 + P + 1000
  s.clock.t = T0 + 3 * PERIOD + 5000;                                 // two periods behind each
  const ev = s.karma.renewDue().map(e => [e.lease.id, e.type]);
  assert.deepEqual(ev, [[A.id, 'LeaseRenewed'], [B.id, 'LeaseRenewed'], [A.id, 'LeaseEnded'], [B.id, 'LeaseEnded']]);
  assert.equal(s.balance(a), 80); s.ok();
});

test('D: one lease that fails does not block the others; the job logs one line and returns the committed work', () => {
  const lines = [], db = openDb(':memory:'), clock = { t: T0 };
  const karma = createKarma(db.raw, { periodMs: PERIOD, now: () => clock.t, log: { error: m => lines.push(m) } });
  const cat = createCatalog(db.raw);
  cat.createBuilding({ id: 'osm:w1', city: 'milan', name: 'P', address: 'V', floors: 2 });
  const leases = ['A', 'B'].map(label => {
    const o = db.createSession({ project: 'P', brief: {} }).id, u = cat.createUnit({ buildingId: 'osm:w1', floor: 0, label, kind: 'ufficio', areaM2: 120 }).id;
    return karma.rent(rentArgs(o, u)).lease;
  });
  db.raw.exec(`CREATE TRIGGER boom BEFORE INSERT ON ledger WHEN NEW.lease_id = ${leases[0].id} BEGIN SELECT RAISE(ABORT, 'disk on fire'); END`);
  clock.t = T0 + PERIOD;
  assert.deepEqual(karma.renewDue().map(e => [e.lease.id, e.type]), [[leases[1].id, 'LeaseRenewed']]);
  assert.equal(lines.length, 1); assert.match(lines[0], new RegExp(`contratto ${leases[0].id} .*disk on fire`));
  db.raw.exec('DROP TRIGGER boom');
  assert.deepEqual(karma.renewDue().map(e => e.lease.id), [leases[0].id]);   // the next tick catches up
  assert.deepEqual(karma.audit(), []);
});

test('E: a tick settles more than 500 due leases', () => {
  const s = setup({ welcome: 100_000, maxLeases: 600 }), a = s.office();
  s.cat.updateBuilding('osm:w1', { floors: 200 });
  for (let i = 0; i < 520; i++) s.karma.rent(rentArgs(a, s.unit('U' + i, { floor: i % 200, rentKarma: 10 }), { rentKarma: 10 }));
  s.clock.t = T0 + PERIOD;
  assert.equal(s.karma.renewDue().length, 520);
  assert.equal(s.db.raw.prepare("SELECT COUNT(*) AS n FROM leases WHERE paid_until <= ?").get(s.clock.t).n, 0);
  s.ok();
});

test('G, I15: a clock that steps back never ends a lease before it started nor pays back more than the unused time', () => {
  const s = setup(), a = s.office(), u = s.unit('A'), v = s.unit('B');
  const A = s.karma.rent(rentArgs(a, u)).lease;
  s.clock.t = T0 - 60_000;                                            // the clock jumps back a minute
  const r = s.karma.adminEnd(A.id);
  assert.equal(r.lease.endedAt, T0); assert.equal(r.refund, 480);     // ended at its start, the whole period back
  s.clock.t = T0;
  const B = s.karma.rent(rentArgs(a, v)).lease;
  s.clock.t = T0 + PERIOD + 5000; s.karma.renewDue();                 // period 2 written at T0 + P + 5000
  s.clock.t = T0 + PERIOD + 1000;                                     // back again, before that write
  const r2 = s.karma.adminEnd(B.id);
  assert.equal(r2.lease.endedAt, T0 + PERIOD + 5000);
  assert.equal(r2.refund, Math.floor(480 * (PERIOD - 5000) / PERIOD));
  s.ok();
});

test('I: the tenant name counts characters as the database does', () => {
  const astral = '\u{1D49C}';                                          // one letter outside the basic plane, two UTF-16 units
  assert.throws(() => tenantName(astral), e => e instanceof KarmaError && e.status === 400 && /almeno 2/.test(e.message));
  assert.equal(tenantName(astral.repeat(40)), astral.repeat(40));
  assert.throws(() => tenantName(astral.repeat(41)), e => e.status === 400 && /massimo 40/.test(e.message));
  const s = setup(), a = s.office(), u = s.unit('A');
  assert.equal(s.karma.rent(rentArgs(a, u, { tenantName: astral.repeat(40) })).lease.tenantName, astral.repeat(40));
});
