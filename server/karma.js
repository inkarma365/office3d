// Karma: the currency of the platform. The agents of an office spend it from the office wallet; today only on rent.
//
// MONEY MODEL
//   - Karma is a whole number. No decimals, no floats: every amount is a safe integer, and the database refuses
//     anything that is not stored as an integer.
//   - A wallet has an owner (owner_kind, owner_id). Owners today: 'system' (the mint and the treasury) and 'office'
//     (one wallet per client session). The model leaves room for 'agent' or 'business' wallets later.
//   - Every movement is one ledger row: from wallet, to wallet, amount > 0, kind ('grant', 'rent', 'refund', ...;
//     an open set), references (lease, period, unit), time, a unique idempotency key and the role that asked for it
//     (admin / orchestrator / visitor / system). Never a token.
//   - The mint issues Karma ('grant' rows) and is the only wallet that goes below zero: minus the Karma in circulation.
//     The treasury receives the rents and pays back the unused part of a lease that an admin ends.
//
// INVARIANTS (I1-I5: triggers and CHECKs in server/schema.js; I6-I12: this module. Every one has a test.)
//   I1  Ledger rows are never updated or deleted.
//   I2  A wallet starts at 0; its balance is always the sum of its ledger rows (in minus out). Nothing else moves it.
//   I3  No wallet but the mint is ever below 0; the mint is never above 0. Hence: the sum of all balances is 0.
//   I4  Only the mint makes grants, and grants come only from the mint. Nothing is ever paid to the mint.
//   I5  Amounts, balances, prices and periods are integers; an amount is at least 1.
//   I6  A transfer is atomic: one BEGIN IMMEDIATE transaction, so two requests (two processes too) never interleave.
//   I7  One idempotency key moves money at most once. The same key with the same details moves nothing more: a grant
//       answers with its first ledger row, a rent with its lease as it is now (not a stored copy of the first answer).
//       The same key with any other detail (amount, note, unit, name, robot, price) is refused (409) and moves nothing.
//   I8  A rent row pays exactly the next period of an active lease, from the lease's wallet to the treasury, at the
//       lease's price; each (lease, period) is paid at most once. A lease's paid_until is always
//       started_at + periods_paid * period, and periods_paid always equals its count of rent rows.
//   I9  A unit has at most one live lease (active or ending). A unit with a live lease is 'affittato' with the
//       tenant of that lease, cannot change status or tenant, and cannot be deleted. When the lease ends, the unit is
//       'libero' again in the same statement: no unit stays rented by a dead lease.
//   I10 An office never holds more than `maxLeases` live leases.
//   I11 The public tenant name is chosen by the client or the agent; the server never fills it in.
//   I12 Paid time is never lost silently: a tenant who cancels keeps the unit until paid_until; an admin who ends a
//       lease early pays back the unused part (a 'refund' row from the treasury), rounded down to whole Karma.
//   I13 A renter pays the price they saw: the rent request carries it, and a different price now is a 409 that moves
//       nothing.
//   I14 Due periods are settled before anything else touches the office: rent, cancel and admin end first run, in
//       the same transaction, the same settlement the renewal job runs for that office. So the result never depends
//       on whether the job ran first: a started period is charged before a cancel or an admin end, and old debts are
//       paid before a new space is taken.
//   I15 Time written for a lease never goes back: an end or a refund uses max(now, the latest time already written for
//       that lease), so a clock that steps back cannot end a lease before it started or make a negative elapsed time.
//
// LEASE STATE MACHINE
//                 rent (pays period 1)
//     (none) ───────────────────────────▶ active ──renewal at paid_until, pays 1 period──▶ active
//                                          │  │
//               tenant cancels, no refund  │  └─ renewal finds too little Karma ──▶ ended (unpaid, at paid_until)
//                                          ▼
//                                        ending ── paid_until reached ──▶ ended (cancelled, at paid_until)
//     active or ending ── admin ends it, refund of the unused time ──▶ ended (admin, now)
//   'ended' is final. Units rented by an admin or the demo listing have no lease: renewal never touches them.
//
// RENEWAL, CATCH-UP AND CRASHES
//   Settling means: take the due period (paid_until <= now) with the earliest paid_until (ties: lowest lease id) and
//   pay it, or end that lease ('unpaid' at its paid_until; an 'ending' lease ends 'cancelled' at its paid_until);
//   then the next one, until nothing is due. So after downtime every period that has really started is charged in
//   time order across all leases of a wallet, and a lease that cannot pay ends while the others go on.
//   The job does this for every office, one period per transaction, until nothing is due (no batch cap). A lease that
//   fails is logged once, skipped for this tick, and does not stop the others. Each period has one possible rent row
//   (I8), so a crash or a double tick never charges a period twice.
import { ROBOT_MODELS } from './catalog.js';

export const CURRENCY = 'Karma';
export const MINT = 'mint', TREASURY = 'treasury';
export const OWNER_KINDS = ['system', 'office'];
export const ACTORS = ['admin', 'orchestrator', 'visitor', 'system'];
export const LEASE_STATES = ['active', 'ending', 'ended'];
export const END_REASONS = ['unpaid', 'cancelled', 'admin'];
export const MAX_AMOUNT = 1_000_000_000;     // per ledger row
export const MAX_GRANT = 1_000_000;          // per admin grant
const DAY = 24 * 60 * 60 * 1000;
const IDEM_KEY = /^[A-Za-z0-9_.:-]{8,80}$/;
// A shop sign, not a sentence: letters, digits, spaces and a few marks. No @, slash or colon, so no address or link.
const TENANT_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,'’&()+-]*$/u;

export class KarmaError extends Error { constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; } }
const bad = m => new KarmaError(400, m), conflict = (m, x) => new KarmaError(409, m, x), notFound = m => new KarmaError(404, m);

/** The public name of a tenant: trimmed, spaces collapsed, 2 to 40 characters. Throws a KarmaError(400) in Italian. */
export function tenantName(v) {
  if (typeof v !== 'string') throw bad('Scrivi il nome da mostrare sull’insegna.');
  const s = v.normalize('NFC').replace(/\s+/g, ' ').trim();
  const n = [...s].length;                                         // characters as SQLite counts them (code points)
  if (n < 2) throw bad('Il nome da mostrare deve avere almeno 2 caratteri.');
  if (n > 40) throw bad('Il nome da mostrare può avere al massimo 40 caratteri.');
  if (!TENANT_NAME.test(s)) throw bad('Il nome da mostrare può contenere solo lettere, numeri, spazi e i segni . , \' & ( ) + -');
  return s;
}
export const validIdemKey = v => typeof v === 'string' && IDEM_KEY.test(v);

/**
 * @param {import('node:sqlite').DatabaseSync} raw  a database at the current schema version (see schema.js)
 * @param {object} o
 * @param {number} o.welcome     Karma an office gets once, when its wallet is created (0: none)
 * @param {number} o.periodMs    length of a rent period
 * @param {number} o.maxLeases   live leases an office may hold at once
 * @param {() => number} o.now   the clock (tests move it)
 * @param {{ error: Function }} o.log  where the renewal job reports a lease it could not settle
 */
export function createKarma(raw, { welcome = 2000, periodMs = 30 * DAY, maxLeases = 3, now = () => Date.now(), log = console } = {}) {
  if (!Number.isSafeInteger(welcome) || welcome < 0 || welcome > MAX_GRANT) throw new Error('KARMA_WELCOME: serve un numero intero tra 0 e 1000000.');
  if (!Number.isSafeInteger(periodMs) || periodMs <= 0) throw new Error('KARMA_RENT_PERIOD_DAYS: serve un numero intero positivo.');
  if (!Number.isSafeInteger(maxLeases) || maxLeases < 1) throw new Error('KARMA_MAX_LEASES: serve un numero intero positivo.');
  const q = {
    session: raw.prepare('SELECT id FROM sessions WHERE id = ?'),
    wallet: raw.prepare('SELECT * FROM wallets WHERE owner_kind = ? AND owner_id = ?'),
    walletById: raw.prepare('SELECT * FROM wallets WHERE id = ?'),
    insWallet: raw.prepare('INSERT INTO wallets (owner_kind, owner_id, balance, created_at) VALUES (?, ?, 0, ?)'),
    entry: raw.prepare('SELECT * FROM ledger WHERE idem_key = ?'),
    entryById: raw.prepare('SELECT * FROM ledger WHERE id = ?'),
    insEntry: raw.prepare(`INSERT INTO ledger (at, from_wallet, to_wallet, amount, kind, lease_id, period, unit_id, note, idem_key, actor)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    history: raw.prepare('SELECT * FROM ledger WHERE from_wallet = ? OR to_wallet = ? ORDER BY id DESC LIMIT ?'),
    ledger: raw.prepare('SELECT * FROM ledger WHERE (? IS NULL OR from_wallet = ? OR to_wallet = ?) AND id < ? ORDER BY id DESC LIMIT ?'),
    wallets: raw.prepare('SELECT * FROM wallets ORDER BY id'),
    unit: raw.prepare('SELECT * FROM units WHERE id = ?'),
    lease: raw.prepare('SELECT l.*, b.name AS building_name FROM leases l LEFT JOIN buildings b ON b.id = l.building_id WHERE l.id = ?'),
    leaseByKey: raw.prepare('SELECT * FROM leases WHERE idem_key = ?'),
    leasesOf: raw.prepare(`SELECT l.*, b.name AS building_name FROM leases l LEFT JOIN buildings b ON b.id = l.building_id
                           WHERE l.office_id = ? ORDER BY l.state = 'ended', l.id DESC LIMIT 50`),
    leases: raw.prepare(`SELECT l.*, b.name AS building_name FROM leases l LEFT JOIN buildings b ON b.id = l.building_id
                         WHERE (? IS NULL OR l.state = ?) ORDER BY l.id DESC LIMIT 500`),
    liveOf: raw.prepare("SELECT COUNT(*) AS n FROM leases WHERE office_id = ? AND state <> 'ended'"),
    insLease: raw.prepare(`INSERT INTO leases (unit_id, building_id, unit_label, office_id, wallet_id, tenant_name, robot, rent_karma, period_ms, started_at, periods_paid, paid_until, state, idem_key, actor)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'active', ?, ?)`),
    setState: raw.prepare('UPDATE leases SET state = ?, ended_at = ?, end_reason = ? WHERE id = ? AND state = ?'),
    due: raw.prepare("SELECT id FROM leases WHERE state <> 'ended' AND paid_until <= ? ORDER BY paid_until, id LIMIT ?"),
    dueOfWallet: raw.prepare(`SELECT l.*, b.name AS building_name FROM leases l LEFT JOIN buildings b ON b.id = l.building_id
                              WHERE l.wallet_id = ? AND l.state <> 'ended' AND l.paid_until <= ? ORDER BY l.paid_until, l.id LIMIT 1`),
    lastWritten: raw.prepare('SELECT MAX(at) AS at FROM ledger WHERE lease_id = ?'),
  };

  // BEGIN IMMEDIATE takes the write lock first, so what is read inside cannot change before the commit (I6).
  // Nested calls join the outer transaction.
  let depth = 0;
  function tx(fn) {
    if (depth) return fn();
    try { raw.exec('BEGIN IMMEDIATE'); } catch (err) { throw friendly(err); }
    depth = 1;
    try { const out = fn(); raw.exec('COMMIT'); return out; }
    catch (err) { try { raw.exec('ROLLBACK'); } catch {} throw friendly(err); }
    finally { depth = 0; }
  }
  // The checks above run first, so these are rare: a database rule caught what they missed, or another process held
  // the lock too long. Either way the person gets a plain answer and nothing has moved.
  function friendly(err) {
    if (err instanceof KarmaError) return err;
    if (/lease: unit (not free|is leased)|UNIQUE constraint failed: leases\.unit_id/.test(err.message)) return conflict('Questa unità non è più libera. Scegline un’altra.');
    if (/database is locked|SQLITE_BUSY/i.test(err.message)) return new KarmaError(503, 'Il server è occupato: riprova tra un attimo. Non è stato addebitato nulla.');
    return err;
  }
  const system = name => q.wallet.get('system', name) || (() => { throw new Error(`karma: system wallet ${name} missing`); })();

  // One ledger row (I7). Returns { entry, replayed }.
  function post({ from, to, amount, kind, idemKey, actor, leaseId = null, period = null, unitId = null, note = null }) {
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_AMOUNT) throw bad('Importo non valido: serve un numero intero di Karma, almeno 1.');
    const seen = q.entry.get(idemKey);
    if (seen) {
      if (seen.from_wallet === from && seen.to_wallet === to && seen.amount === amount && seen.kind === kind && seen.lease_id === leaseId && seen.period === period && seen.note === note)
        return { entry: seen, replayed: true };
      throw conflict('Questa chiave è già stata usata per un’altra operazione. Usa una chiave nuova.');
    }
    const r = q.insEntry.run(now(), from, to, amount, kind, leaseId, period, unitId, note, idemKey, actor);
    return { entry: q.entryById.get(Number(r.lastInsertRowid)), replayed: false };
  }

  // The office wallet, created on first use with the welcome grant (once: the grant's key is fixed per office).
  function walletOf(officeId) {
    return tx(() => {
      let w = q.wallet.get('office', officeId);
      if (w) return w;
      if (typeof officeId !== 'string' || !q.session.get(officeId)) throw notFound('Ufficio non trovato.');
      q.insWallet.run('office', officeId, now());
      w = q.wallet.get('office', officeId);
      if (welcome > 0) post({ from: system(MINT).id, to: w.id, amount: welcome, kind: 'grant', idemKey: `welcome:${officeId}`, actor: 'system', note: 'Benvenuto' });
      return q.walletById.get(w.id);
    });
  }

  const leaseView = l => l && ({ id: l.id, unitId: l.unit_id, buildingId: l.building_id, buildingName: l.building_name ?? null, unitLabel: l.unit_label,
    tenantName: l.tenant_name, robot: l.robot, rentKarma: l.rent_karma, periodDays: Math.round(l.period_ms / DAY * 1000) / 1000,
    startedAt: l.started_at, paidUntil: l.paid_until, periodsPaid: l.periods_paid, state: l.state, endedAt: l.ended_at, endReason: l.end_reason });
  const adminLease = l => l && ({ ...leaseView(l), officeId: l.office_id, walletId: l.wallet_id, actor: l.actor });
  const movement = (e, walletId) => ({ id: e.id, at: e.at, amount: e.to_wallet === walletId ? e.amount : -e.amount, kind: e.kind,
    leaseId: e.lease_id, period: e.period, unitId: e.unit_id, note: e.note });
  const entryView = e => ({ id: e.id, at: e.at, from: e.from_wallet, to: e.to_wallet, amount: e.amount, kind: e.kind, leaseId: e.lease_id,
    period: e.period, unitId: e.unit_id, note: e.note, idempotencyKey: e.idem_key, actor: e.actor });
  const event = (type, l, extra = {}) => ({ type, officeId: l.office_id, at: now(), lease: leaseView(q.lease.get(l.id)), ...extra });

  // Ends a live lease; the trigger frees the unit in the same statement (I9).
  function end(l, reason, at) {
    if (q.setState.run('ended', at, reason, l.id, l.state).changes !== 1) throw conflict('Il contratto è appena cambiato: ricarica e riprova.');
  }
  // "Now" for one lease: never before a time already written for it (I15).
  const leaseNow = (l, t) => Math.max(t, l.started_at, q.lastWritten.get(l.id).at ?? 0);

  // One due period of one lease: pay it from the wallet, or end the lease. The caller holds the transaction.
  function settleOne(l) {
    if (l.state === 'ending') { end(l, 'cancelled', l.paid_until); return event('LeaseEnded', l, { reason: 'cancelled' }); }
    const w = q.walletById.get(l.wallet_id);
    if (w.balance < l.rent_karma) { end(l, 'unpaid', l.paid_until); return event('LeaseEnded', l, { reason: 'unpaid', missing: l.rent_karma - w.balance }); }
    const period = l.periods_paid + 1;
    post({ from: l.wallet_id, to: system(TREASURY).id, amount: l.rent_karma, kind: 'rent', idemKey: `rent:${l.id}:${period}`, actor: 'system', leaseId: l.id, period, unitId: l.unit_id });
    return event('LeaseRenewed', l, { period });
  }
  // Every due period of one wallet, earliest paid_until first, across its leases (I14). Inside the caller's transaction.
  function settleWallet(walletId, t) {
    const events = [];
    for (let l; (l = q.dueOfWallet.get(walletId, t));) events.push(settleOne(l));
    return events;
  }

  const api = {
    currency: CURRENCY, periodMs, maxLeases, welcome,
    walletOf,
    /** What the office sees: balance, last movements, its leases. */
    officeView(officeId, limit = 30) {
      const w = walletOf(officeId);
      return { currency: CURRENCY, balance: w.balance, periodDays: leaseView({ period_ms: periodMs }).periodDays, maxLeases,
        movements: q.history.all(w.id, w.id, limit).map(e => movement(e, w.id)), leases: q.leasesOf.all(officeId).map(leaseView) };
    },

    /** Admin top-up from the mint. */
    grant({ officeId, amount, idempotencyKey, note }) {
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_GRANT) throw bad(`Importo non valido: serve un numero intero di Karma tra 1 e ${MAX_GRANT}.`);
      if (!validIdemKey(idempotencyKey)) throw bad('Serve una chiave di idempotenza: da 8 a 80 tra lettere, numeri e _ . : -');
      if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > 200 || /[\u0000-\u001f\u007f]/.test(note))) throw bad('Nota non valida: al massimo 200 caratteri.');
      return tx(() => {
        const w = walletOf(officeId);
        const r = post({ from: system(MINT).id, to: w.id, amount, kind: 'grant', idemKey: `grant:${idempotencyKey}`, actor: 'admin', note: note ? note.trim() || null : null });
        return { entry: entryView(r.entry), replayed: r.replayed, balance: q.walletById.get(w.id).balance };
      });
    },

    /**
     * Rents a free unit for the office and pays the first period. Returns { lease, replayed, event }.
     * 402 when the Karma is not enough (extra: { missing, balance, price }); 409 when the unit is taken or the limit reached.
     */
    rent({ officeId, unitId, tenantName: name, robot, rentKarma, idempotencyKey, actor }) {
      if (!['orchestrator', 'visitor'].includes(actor)) throw new KarmaError(403, 'Operazione non consentita.');
      if (!Number.isSafeInteger(unitId) || unitId < 1) throw bad('Scegli un’unità del catalogo.');
      if (!Number.isSafeInteger(rentKarma) || rentKarma < 1) throw bad('Indica l’affitto in Karma che hai visto nel catalogo (un numero intero).');
      const tenant = tenantName(name);
      if (!ROBOT_MODELS.includes(robot)) throw bad(`Scegli il robot: ${ROBOT_MODELS.join(', ')}.`);
      if (!validIdemKey(idempotencyKey)) throw bad('Serve una chiave di idempotenza: da 8 a 80 tra lettere, numeri e _ . : -');
      const key = `rent:${officeId}:${idempotencyKey}`;
      return tx(() => {
        const seen = q.leaseByKey.get(key);
        if (seen) {
          if (seen.unit_id !== unitId || seen.tenant_name !== tenant || seen.robot !== robot || seen.rent_karma !== rentKarma)
            throw conflict('Questa chiave è già stata usata per un’altra richiesta. Usa una chiave nuova.');
          return { lease: leaseView(q.lease.get(seen.id)), replayed: true, event: null, events: [] };
        }
        const w = walletOf(officeId);
        const events = settleWallet(w.id, now());                         // old debts first (I14)
        const u = q.unit.get(unitId);
        if (!u) throw notFound('Unità non trovata.');
        if (u.status !== 'libero' || u.lease_id !== null) throw conflict('Questa unità non è più libera. Scegline un’altra.');
        if (u.rent_karma !== rentKarma) throw conflict(`Il prezzo è cambiato: ora l’affitto è di ${u.rent_karma} Karma. Controlla e riprova.`, { price: u.rent_karma });
        const live = q.liveOf.get(officeId).n;
        if (live >= maxLeases) throw conflict(`Il tuo ufficio ha già ${live} spazi in affitto: è il massimo. Disdici un contratto per prenderne un altro.`);
        const balance = q.walletById.get(w.id).balance;
        if (balance < u.rent_karma) {
          const missing = u.rent_karma - balance;
          throw new KarmaError(402, `Karma insufficienti: servono ${u.rent_karma} Karma, ne hai ${balance}. Ne mancano ${missing}.`, { missing, balance, price: u.rent_karma });
        }
        const t = now();
        const r = q.insLease.run(u.id, u.building_id, u.label, officeId, w.id, tenant, robot, u.rent_karma, periodMs, t, t, key, actor);
        const id = Number(r.lastInsertRowid);
        post({ from: w.id, to: system(TREASURY).id, amount: u.rent_karma, kind: 'rent', idemKey: `rent:${id}:1`, actor, leaseId: id, period: 1, unitId: u.id });
        const l = q.lease.get(id), started = event('LeaseStarted', l);
        return { lease: leaseView(l), replayed: false, event: started, events: [...events, started] };
      });
    },

    /**
     * The tenant gives notice: no refund, no more renewals, the unit stays theirs until paid_until. Due periods are
     * settled first (I14): a period already started is charged, or, without the Karma for it, the lease ends 'unpaid'
     * and the answer is that ended lease.
     */
    cancel({ officeId, leaseId }) {
      return tx(() => {
        const first = Number.isSafeInteger(leaseId) ? q.lease.get(leaseId) : null;
        if (!first || first.office_id !== officeId) throw notFound('Contratto non trovato.');
        if (first.state === 'ended') throw conflict('Questo contratto è già chiuso.');
        const events = settleWallet(first.wallet_id, now());
        const l = q.lease.get(first.id);
        if (l.state !== 'active') return { lease: leaseView(l), replayed: l.state === 'ending' && first.state === 'ending', event: null, events };
        if (q.setState.run('ending', null, null, l.id, 'active').changes !== 1) throw conflict('Il contratto è appena cambiato: ricarica e riprova.');
        const ending = event('LeaseEnding', l);
        return { lease: leaseView(q.lease.get(l.id)), replayed: false, event: ending, events: [...events, ending] };
      });
    },

    /** An admin ends a live lease at once. The unused paid time goes back to the office (I12). */
    adminEnd(leaseId) {
      return tx(() => {
        const first = Number.isSafeInteger(leaseId) ? q.lease.get(leaseId) : null;
        if (!first) throw notFound('Contratto non trovato.');
        if (first.state === 'ended') throw conflict('Questo contratto è già chiuso.');
        // Started periods are charged first (I14); if that ends the lease, there is nothing left to pay back.
        const events = settleWallet(first.wallet_id, now()), l = q.lease.get(first.id);
        if (l.state === 'ended') return { lease: adminLease(l), refund: 0, event: null, events };
        const t = leaseNow(l, now()), left = Math.max(0, Math.min(l.period_ms, l.paid_until - t));
        const refund = Number(BigInt(l.rent_karma) * BigInt(left) / BigInt(l.period_ms));   // exact, rounded down
        if (refund > 0) post({ from: system(TREASURY).id, to: l.wallet_id, amount: refund, kind: 'refund', idemKey: `refund:${l.id}`, actor: 'admin',
          leaseId: l.id, unitId: l.unit_id, note: 'Tempo non goduto: contratto chiuso dall’amministrazione' });
        end(l, 'admin', t);
        const ended = event('LeaseEnded', l, { reason: 'admin', refund });
        return { lease: adminLease(q.lease.get(l.id)), refund, event: ended, events: [...events, ended] };
      });
    },

    /**
     * The renewal job: settles every lease whose paid time is over, one period per transaction.
     * Returns the events to send to the offices (LeaseRenewed, LeaseEnded).
     */
    renewDue() {
      const events = [], t = now(), failed = new Set();
      for (;;) {
        // The earliest due period of all; asking for one more row than the failures skipped finds one not skipped.
        const next = q.due.all(t, failed.size + 1).find(r => !failed.has(r.id));
        if (!next) return events;
        try {
          const e = tx(() => { const l = q.lease.get(next.id); return l && l.state !== 'ended' && l.paid_until <= t ? settleOne(l) : null; });
          if (e) events.push(e); else failed.add(next.id);   // listed as due but not settled: skip it, or this loop would never end
        } catch (err) {
          failed.add(next.id);
          log.error(`[karma] rinnovo del contratto ${next.id} non riuscito, riprovo al prossimo giro: ${err.message}`);
        }
      }
    },

    leasesOf: officeId => q.leasesOf.all(officeId).map(leaseView),
    lease: id => adminLease(Number.isSafeInteger(id) ? q.lease.get(id) : null),
    listLeases(state = null) {
      if (state !== null && !LEASE_STATES.includes(state)) throw bad(`Stato non valido: ${LEASE_STATES.join(', ')}.`);
      return q.leases.all(state, state).map(adminLease);
    },
    wallets: () => q.wallets.all().map(w => ({ id: w.id, ownerKind: w.owner_kind, ownerId: w.owner_id, balance: w.balance, createdAt: w.created_at })),
    ledger({ walletId = null, before = Number.MAX_SAFE_INTEGER, limit = 100 } = {}) {
      return q.ledger.all(walletId, walletId, walletId, before, Math.min(Math.max(1, limit), 500)).map(entryView);
    },

    /** Checks every invariant against the data. Returns the list of problems (empty when all is well). */
    audit() {
      const p = [], one = (sql, ...a) => raw.prepare(sql).get(...a);
      if (one('SELECT COALESCE(SUM(balance), 0) AS s FROM wallets').s !== 0) p.push('I3: the balances do not sum to 0');
      const drift = raw.prepare(`SELECT w.id FROM wallets w WHERE w.balance IS NOT
        (SELECT COALESCE(SUM(amount), 0) FROM ledger WHERE to_wallet = w.id) - (SELECT COALESCE(SUM(amount), 0) FROM ledger WHERE from_wallet = w.id)`).all();
      if (drift.length) p.push(`I2: balance differs from the ledger in wallets ${drift.map(r => r.id).join(',')}`);
      if (one(`SELECT COUNT(*) AS n FROM wallets WHERE balance < 0 AND NOT (owner_kind = 'system' AND owner_id = '${MINT}')`).n) p.push('I3: a wallet is below 0');
      if (one(`SELECT COUNT(*) AS n FROM wallets WHERE balance > 0 AND owner_kind = 'system' AND owner_id = '${MINT}'`).n) p.push('I3: the mint is above 0');
      if (one(`SELECT COUNT(*) AS n FROM ledger WHERE typeof(amount) <> 'integer' OR amount < 1`).n) p.push('I5: an amount is not a positive integer');
      if (one(`SELECT COUNT(*) AS n FROM leases l WHERE periods_paid <> (SELECT COUNT(*) FROM ledger WHERE kind = 'rent' AND lease_id = l.id)
                 OR paid_until <> started_at + periods_paid * period_ms OR periods_paid < 1`).n) p.push('I8: a lease and its rent rows disagree');
      if (one(`SELECT COUNT(*) AS n FROM leases l WHERE state <> 'ended' AND NOT EXISTS (SELECT 1 FROM units u WHERE u.id = l.unit_id AND u.lease_id = l.id
                 AND u.status = 'affittato' AND u.tenant_name = l.tenant_name AND u.tenant_avatar = l.robot)`).n) p.push('I9: a live lease without its unit');
      if (one(`SELECT COUNT(*) AS n FROM units u WHERE lease_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM leases l WHERE l.id = u.lease_id AND l.state <> 'ended')`).n)
        p.push('I9: a unit rented by a dead lease');
      if (one(`SELECT COUNT(*) AS n FROM (SELECT office_id FROM leases WHERE state <> 'ended' GROUP BY office_id HAVING COUNT(*) > ?)`, maxLeases).n) p.push('I10: an office over the lease limit');
      return p;
    },
  };
  return api;
}
