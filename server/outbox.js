// Everything we write to a client leaves from here. A message is a row, saved in the same transaction as the event it
// tells; a worker sends it after the commit. So an event without its message, or a message for something that was
// rolled back, cannot exist.
//
// - The same key never leaves twice (one row per office, channel and key). A row is «sent» only when the provider said yes.
// - When we do NOT KNOW whether a message left (the server stopped while sending, or the answer got lost), we do not send
//   it again: twice «paga l'acconto» is worse than one message to check by hand. The row becomes failed / 'uncertain',
//   and the admin sees the count. For WhatsApp the doubt often solves itself: each message carries the number of its row,
//   and Meta's next status brings it back (setStatus).
// - A refusal that can pass (busy, 5xx, no connection, a password or a card to fix) is tried again, for about two days.
// - A row holds no email address, no phone number and no link: they are read when it leaves. So a STOP or a removed
//   number also stops what was already waiting.
//
// The links: the server keeps only the hash of the client's key, so after the first mail nobody can write the full link
// again. The mails send the client back to that first link; the WhatsApp button opens /s/<office> without the key, which
// works in the browser where the client has already opened their office.
import fs from 'node:fs';
import { clip, isObject } from './lib.js';
import { quoteMail, quoteReadyMail, depositMail, balanceMail, balanceDueMail, draftMail, questionMail, workDoneMail } from './mailer.js';

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const WAITS = [1, 5, 15, 60, 240, 720, 1440].map(m => m * MINUTE); // before the 2nd, 3rd… attempt
const LOOK_EVERY = 30_000;
const MAX_IMAGE = 5 * 1024 * 1024;                                 // Meta's limit

/** Why a message did not leave. `retry`: try later. `uncertain`: it may have left. `code` is short and holds no personal data. */
export class SendError extends Error {
  constructor(code, { retry = false, uncertain = false } = {}) { super(code); this.name = 'SendError'; this.code = code; this.retry = retry; this.uncertain = uncertain; }
}

/** The connection was never made, so nothing left. Any other network trouble leaves the doubt. */
export const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'EDNS']);

function mailError(err) {
  const code = String(err?.originalCode || err?.code || ''), status = Number(err?.responseCode) || 0;
  if (err?.code === 'EAUTH' || (status >= 400 && status < 500)) return new SendError(status ? `smtp_${status}` : 'smtp_auth', { retry: true });
  if (status >= 500) return new SendError(`smtp_${status}`);
  if (NOT_CONNECTED.has(code) || NOT_CONNECTED.has(err?.code) || ['CONNECT_TIMEOUT', 'GREETING_TIMEOUT'].includes(err?.timeoutType)) return new SendError('network', { retry: true });
  if (err?.code === 'EENVELOPE' || err?.code === 'EMESSAGE') return new SendError('smtp_refused');
  return new SendError('uncertain', { uncertain: true });
}

/** The preview of a draft, or null: a missing or unusual file never stops the message. */
function readImage(file) {
  if (!file) return null;
  try {
    if (fs.statSync(file).size > MAX_IMAGE) return null;
    const bytes = fs.readFileSync(file);
    const type = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) ? 'image/png' : bytes.subarray(0, 3).equals(Buffer.from([0xFF, 0xD8, 0xFF])) ? 'image/jpeg' : null;
    return type && { type, bytes };
  } catch { return null; }
}

// What each kind says. `check` guards the data when the row is written: a mistake must stop the caller, not the client's
// message two days later. `template`: the names and the texts approved by Meta are in docs/deploy.md.
const text = (v, max) => typeof v === 'string' && !!v.trim() && v.length <= max;
const amount = v => v === undefined || (Number.isSafeInteger(v) && v >= 0);
export const NOTICES = {
  quote_ready: {
    check: d => d.quote === undefined || (isObject(d.quote) && Array.isArray(d.quote.voci)),
    mail: (to, d) => d.quote ? quoteMail({ ...to, quote: d.quote, revised: !!d.revised }) : quoteReadyMail({ ...to, revised: !!d.revised }),
    template: c => ({ name: 'preventivo_pronto', params: [c.name], link: c.office }),
  },
  payment_received: {
    check: d => ['deposit', 'balance'].includes(d.payment) && amount(d.amountCents),
    mail: (to, d) => (d.payment === 'balance' ? balanceMail : depositMail)({ ...to, amountCents: d.amountCents }),
    template: c => ({ name: 'pagamento_ricevuto', params: [c.name, c.project] }),
  },
  draft_ready: {
    check: d => text(d.title, 200) && /^[\w-]{1,60}$/.test(d.ref) && (d.image === undefined || d.image === null || typeof d.image === 'string'),
    mail: (to, d, image) => draftMail({ ...to, title: d.title, image }),
    // A template with a picture cannot leave without one: the same words have a second name for that.
    template: (c, d, image) => ({ name: image ? 'bozza_pronta' : 'bozza_pronta_testo', params: [c.name], link: c.office, image, replies: [`approva:${d.ref}`, `modifiche:${d.ref}`] }),
  },
  question: {
    check: d => text(d.text, 1000) && (d.from === undefined || text(d.from, 60)),
    mail: (to, d) => questionMail({ ...to, from: d.from, text: d.text }),
    template: (c, d) => ({ name: 'domanda_squadra', params: [c.name, c.project, clip(d.text, 600)], link: c.office }),
  },
  work_done: {
    check: d => amount(d.amountCents),
    mail: (to, d) => d.amountCents ? balanceDueMail({ ...to, amountCents: d.amountCents, online: !!d.online }) : workDoneMail(to),
    template: c => ({ name: 'lavoro_pronto', params: [c.name, c.project], link: c.office }),
  },
};
// WhatsApp only, and only while the client's 24 hours are open: an answer, and the goodbye after a STOP.
const FREE = {
  reply: { check: d => text(d.text, 4096), text: d => d.text },
  opt_out: { check: () => true, text: () => 'Va bene, non ti scriviamo più su WhatsApp. Gli avvisi importanti ti arrivano ancora per email. Se cambi idea, lascia di nuovo il numero nel tuo ufficio.' },
};

/** `mailer`: server/mailer.js. `whatsapp`: server/whatsapp.js. `contacts`: server/client-contacts.js. */
export function createOutbox({ db, mailer, whatsapp, contacts, cfg, log = console, now = () => Date.now() }) {
  const raw = db.raw;
  const q = {
    add: raw.prepare(`INSERT INTO outbox (session_id, channel, kind, key, payload, next_try, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?6) ON CONFLICT(session_id, channel, key) DO NOTHING`),
    find: raw.prepare('SELECT id FROM outbox WHERE session_id = ? AND channel = ? AND key = ?'),
    get: raw.prepare('SELECT * FROM outbox WHERE id = ?'),
    byProvider: raw.prepare("SELECT * FROM outbox WHERE provider_id = ? AND channel = 'whatsapp'"),
    next: raw.prepare("SELECT * FROM outbox WHERE channel = ? AND status = 'queued' AND next_try <= ? ORDER BY id LIMIT 1"),
    claim: raw.prepare("UPDATE outbox SET status = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'queued'"),
    // Meta's webhook can be faster than its own answer: what it already said stays.
    sent: raw.prepare(`UPDATE outbox SET status = CASE WHEN status IN ('delivered', 'read') OR (status = 'failed' AND provider_id IS NOT NULL) THEN status ELSE 'sent' END,
      error = CASE WHEN status = 'failed' AND provider_id IS NOT NULL THEN error END, provider_id = ?2, sent_at = COALESCE(sent_at, ?3), updated_at = ?3 WHERE id = ?1`),
    again: raw.prepare("UPDATE outbox SET status = 'queued', error = ?, next_try = ?, updated_at = ? WHERE id = ? AND status = 'sending'"),
    failed: raw.prepare("UPDATE outbox SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'sending'"),
    lost: raw.prepare("UPDATE outbox SET status = 'failed', error = 'uncertain', updated_at = ? WHERE status = 'sending'"),
    status: raw.prepare('UPDATE outbox SET status = ?2, error = ?3, provider_id = ?4, sent_at = COALESCE(sent_at, ?5), updated_at = ?6 WHERE id = ?1'),
    list: raw.prepare('SELECT id, channel, kind, key, status, attempts, error, created_at, sent_at FROM outbox WHERE session_id = ? ORDER BY id'),
    failures: raw.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status = 'failed' AND updated_at > ?"),
  };
  let stopped = false, soonest = null, timer = null;
  const running = new Map();                                       // channel -> the loop at work, so one slow provider does not hold the other

  /**
   * Writes a message to send. Synchronous, so it can live inside the caller's transaction; it leaves after the commit.
   * -> { id, added }: `added` is false when this key was already there, and then nothing leaves again.
   */
  function put({ office, channel, kind, key, payload = {} }) {
    const known = NOTICES[kind] || (channel === 'whatsapp' && FREE[kind]);
    if (!['email', 'whatsapp'].includes(channel) || !known) throw new TypeError(`Messaggio sconosciuto: ${channel}/${kind}`);
    if (!text(key, 200)) throw new TypeError(`${kind}: serve una chiave`);
    if (!isObject(payload) || !known.check(payload)) throw new TypeError(`${kind}: dati mancanti o non validi`);
    const r = q.add.run(office, channel, kind, key, JSON.stringify(payload), now());
    if (r.changes) soon();
    return { id: Number(r.changes ? r.lastInsertRowid : q.find.get(office, channel, key).id), added: r.changes > 0 };
  }

  /**
   * Tells the client that something happened: by email always, on WhatsApp too when it is set up and the client wants it.
   * `data.key` names the event (the version of the quote, the number of the draft): the same one is told once.
   * Synchronous like put. -> { email, whatsapp }: the ids of the rows, null for a channel left out.
   */
  function notifyClient(office, kind, data) {
    if (!NOTICES[kind]) throw new TypeError(`Avviso sconosciuto: ${kind}`);
    const { key, ...payload } = data || {};
    if (!text(key === undefined ? key : String(key), 150)) throw new TypeError(`${kind}: serve data.key`);
    const c = whatsapp.configured ? contacts.of(office) : null, write = channel => put({ office, channel, kind, key: `${kind}:${key}`, payload }).id;
    return { email: write('email'), whatsapp: c && !c.optedOut ? write('whatsapp') : null };
  }

  // ---- The worker ----

  const personOf = office => { const s = db.getSession(office); return { office, email: s.email, name: clip(s.client_name, 80), project: s.project }; };

  async function sendMail(row, data) {
    if (!mailer.configured) throw new SendError('not_configured');
    const c = personOf(row.session_id);
    if (!c.email) throw new SendError('no_address');
    const mail = NOTICES[row.kind].mail({ to: c.email, name: c.name, project: c.project }, data, readImage(data.image));
    const messageId = `<office3d.${row.id}.${row.created_at}@${new URL(cfg.publicUrl).hostname}>`;
    let r; try { r = await mailer.send({ ...mail, messageId }); } catch (err) { throw mailError(err); }
    if (!r?.sent) throw new SendError('not_sent');
    return { id: messageId };
  }

  async function sendWhatsapp(row, data) {
    if (!whatsapp.configured) throw new SendError('not_configured');
    // Read again after each wait: a STOP can arrive in the meantime.
    const allowed = () => {
      const c = contacts.of(row.session_id);
      if (!c) throw new SendError('no_consent');
      if (c.optedOut && row.kind !== 'opt_out') throw new SendError('opted_out');
      return c;
    };
    const ref = `o3d:${row.id}`;
    let c = allowed();
    if (FREE[row.kind]) {
      if (!c.windowOpen) throw new SendError('window_closed');
      return whatsapp.sendText({ to: c.phone, text: FREE[row.kind].text(data), ref });
    }
    const image = readImage(data.image);
    let mediaId = null;
    if (image) {
      try { mediaId = await whatsapp.uploadImage(image); } catch (err) { if (err.retry) throw err; }   // refused for good: the words go without it
      c = allowed();
    }
    const p = personOf(row.session_id);
    return whatsapp.sendTemplate({ to: c.phone, ref, ...NOTICES[row.kind].template({ office: p.office, name: clip(p.name.split(' ')[0], 60) || 'cliente', project: clip(p.project, 60) }, data, mediaId) });
  }

  async function deliver(row) {
    let r, err = null;
    try { r = await (row.channel === 'email' ? sendMail : sendWhatsapp)(row, JSON.parse(row.payload)); }
    catch (e) { err = e instanceof SendError ? e : new SendError('internal'); }
    if (!err) {
      q.sent.run(row.id, String(r.id).slice(0, 300), now());
      if (r.waId) contacts.learn(row.session_id, { waId: r.waId });
      return;
    }
    const attempts = row.attempts + 1, wait = err.retry ? WAITS[attempts - 1] : undefined;
    if (wait) q.again.run(err.code, now() + wait, now(), row.id); else q.failed.run(err.code, now(), row.id);
    log[wait ? 'log' : 'error'](`[messaggi] n. ${row.id} (${row.kind}, ${row.channel}) non partito: ${err.code}${wait ? `, riprovo tra ${wait / MINUTE} minuti` : ''}`);
  }

  function pump(channel) {
    if (running.has(channel)) return running.get(channel);
    const work = (async () => {
      for (let row; !stopped && (row = q.next.get(channel, now()));) if (q.claim.run(now(), row.id).changes) await deliver(row);
    })().catch(err => log.error('[messaggi] invio interrotto:', err.message)).finally(() => running.delete(channel));
    running.set(channel, work);
    return work;
  }
  /** Sends what is due now, and waits for it. */
  const run = () => Promise.all([pump('email'), pump('whatsapp')]).then(() => {});
  // The connection is one and synchronous: when setImmediate fires, the caller's transaction is over.
  function soon() { if (!stopped && timer && !soonest) soonest = setImmediate(() => { soonest = null; run(); }); }

  /** A status from Meta's webhook. They can come late, twice and in any order, so a status never goes back. */
  function setStatus({ providerId, ref, status, code }) {
    if (!['sent', 'delivered', 'read', 'failed'].includes(status) || typeof providerId !== 'string' || !providerId || providerId.length > 300) return false;
    let row = q.byProvider.get(providerId);
    if (!row) {                                                    // the answer with this id never reached us: the number of the row did
      const n = /^o3d:(\d{1,15})$/.exec(ref || '');
      row = n && q.get.get(Number(n[1]));
      if (!row || row.channel !== 'whatsapp' || row.provider_id) return false;
    }
    const steps = ['sent', 'delivered', 'read'], at = row.status === 'failed' && row.provider_id ? 9 : steps.indexOf(row.status);
    if (status === 'failed' ? at > 0 : steps.indexOf(status) <= at) return false;
    q.status.run(row.id, status, status === 'failed' ? (code === 131047 ? 'window_closed' : `meta_${Number(code) || 0}`) : null, providerId, status === 'failed' ? null : now(), now());
    if (status === 'failed') log.error(`[messaggi] n. ${row.id} (${row.kind}, whatsapp) non consegnato: meta_${Number(code) || 0}`);
    return true;
  }

  return {
    put, notifyClient, run, setStatus,
    /** The office a WhatsApp message of ours went to: a reply or a button names that message. */
    officeOf: providerId => q.byProvider.get(String(providerId ?? ''))?.session_id ?? null,
    /** For the admin: never the payload. */
    list: office => q.list.all(office).map(r => ({ ...r })),
    failures: (days = 30) => q.failures.get(now() - days * DAY).n,
    start() {
      const { changes } = q.lost.run(now());                       // see the top of this file
      if (changes) log.error(`[messaggi] ${changes} messaggi interrotti a metà invio: non li ripeto, vanno controllati a mano.`);
      timer = setInterval(run, LOOK_EVERY); timer.unref();
      soon();
    },
    /** Lets the message that is leaving finish, so it is not left in doubt. */
    async stop() { stopped = true; clearInterval(timer); clearImmediate(soonest); await Promise.all(running.values()); },
  };
}
