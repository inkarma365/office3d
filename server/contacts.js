// "Parla con una persona": who asked to talk to a human, from the lobby or from a client's office. A request is kept in
// the database and shown in /admin; its text goes to the admin's mail only, never to the language model.
import { clip } from './lib.js';
import { validEmail } from './onboarding.js';

const DAY = 24 * 60 * 60 * 1000;
export const MAX_MESSAGE = 2000;

/** A refusal the visitor can read. `field` is the input to correct, so the page can take them there. */
export class ContactError extends Error {
  constructor(status, message, field) { super(message); this.name = 'ContactError'; this.status = status; this.field = field; }
}

/** A phone number as a person writes it: digits with the usual separators, 6 to 15 digits, maybe a + in front. */
export const validPhone = v => typeof v === 'string' && v.length <= 30 && /^\+?[\d\s().\/-]+$/.test(v) && /^\d{6,15}$/.test(v.replace(/\D/g, ''));

/** The request, cleaned. In an office (`known`) the server knows who is writing, so only the message is needed. */
export function checkContact(body, { known = false } = {}) {
  for (const k of Object.keys(body)) if (!['name', 'email', 'phone', 'message'].includes(k)) throw new ContactError(400, `Campo non previsto: ${k.slice(0, 30)}.`);
  // SQLite's length() stops at a NUL character: without it, the CHECKs of the table see the text as we do.
  const text = k => typeof body[k] === 'string' ? body[k].replaceAll('\0', '').trim() : '';
  const name = clip(text('name'), 80), email = text('email').toLowerCase(), phone = text('phone'), message = text('message');
  if (!known && !name) throw new ContactError(400, 'Scrivi il tuo nome.', 'name');
  if (email && !validEmail(email)) throw new ContactError(400, 'Questa email non sembra valida: ricontrollala.', 'email');
  if (phone && !validPhone(phone)) throw new ContactError(400, 'Questo numero di telefono non sembra valido: ricontrollalo.', 'phone');
  if (!known && !email && !phone) throw new ContactError(400, 'Lascia un’email o un numero di telefono, così possiamo risponderti.', 'email');
  if (!message) throw new ContactError(400, 'Scrivi il tuo messaggio.', 'message');
  if (message.length > MAX_MESSAGE) throw new ContactError(400, `Messaggio troppo lungo (massimo ${MAX_MESSAGE} caratteri).`, 'message');
  return { name: name || null, email: email || null, phone: phone || null, message };
}

/** `limits`: contactsPerIpPerDay (an address in the lobby, or an office) and contactsPerDay (the whole lobby). */
export function createContacts(raw, { limits, now = () => Date.now() }) {
  const q = {
    add: raw.prepare('INSERT INTO contact_requests (session_id, name, email, phone, message, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    byIp: raw.prepare('SELECT COUNT(*) AS n FROM contact_requests WHERE session_id IS NULL AND ip_hash = ? AND created_at > ?'),
    byOffice: raw.prepare("SELECT COUNT(*) AS n FROM contact_requests WHERE session_id = ? AND ip_hash NOT IN ('', 'whatsapp') AND created_at > ?"),
    lobby: raw.prepare('SELECT COUNT(*) AS n FROM contact_requests WHERE session_id IS NULL AND created_at > ?'),
    // A client who left no name or contact is the person of the brief.
    list: raw.prepare(`SELECT c.id, c.message, c.created_at, c.done_at, c.session_id, s.project, COALESCE(c.name, s.client_name) AS name,
        COALESCE(c.email, s.email) AS email, c.phone
      FROM contact_requests c LEFT JOIN sessions s ON s.id = c.session_id
      ORDER BY c.done_at IS NOT NULL, CASE WHEN c.done_at IS NULL THEN c.id ELSE -c.id END LIMIT ?`),
    open: raw.prepare('SELECT COUNT(*) AS n FROM contact_requests WHERE done_at IS NULL'),
    done: raw.prepare('UPDATE contact_requests SET done_at = ? WHERE id = ?'),
  };
  return {
    /** Saves a checked request. The limits count what is saved, so they survive a restart. -> { id, today }: how many came from the lobby in 24 hours. */
    add(request, { ipHash, sessionId = null }) {
      const since = now() - DAY;
      if (sessionId ? q.byOffice.get(sessionId, since).n >= limits.contactsPerIpPerDay : q.byIp.get(ipHash, since).n >= limits.contactsPerIpPerDay)
        throw new ContactError(429, 'Oggi ci hai già scritto più volte: abbiamo i tuoi messaggi. Per altro scrivi a info@inkarma.it.');
      if (!sessionId && q.lobby.get(since).n >= limits.contactsPerDay)
        throw new ContactError(503, 'Oggi non riusciamo a ricevere altri messaggi da qui. Scrivi a info@inkarma.it.');
      const id = Number(q.add.run(sessionId, request.name, request.email, request.phone, request.message, ipHash, now()).lastInsertRowid);
      return { id, today: q.lobby.get(since).n };
    },
    /**
     * A client's question that the agents could not answer (server/pipeline.js) becomes a request too, so the admin has
     * one list. The server writes it, not a person at the form: no address, and it uses up none of the office's messages.
     */
    addQuestion: (sessionId, question) => Number(q.add.run(sessionId, null, null, null, clip(`Domanda sul preventivo: ${question}`, MAX_MESSAGE), '', now()).lastInsertRowid),
    /** What a client wrote to us on WhatsApp, when nobody else takes it (server/whatsapp.js): a person must read it. */
    addWhatsApp: (sessionId, text) => Number(q.add.run(sessionId, null, null, null, clip(`Da WhatsApp: ${text}`, MAX_MESSAGE), 'whatsapp', now()).lastInsertRowid),
    /** For the admin: the open ones first, and among them who has waited longest; then the done ones, the newest first. */
    list: (limit = 200) => ({
      open: q.open.get().n,
      requests: q.list.all(limit).map(r => ({ id: r.id, name: r.name, email: r.email, phone: r.phone, message: r.message, createdAt: r.created_at, doneAt: r.done_at,
        office: r.session_id ? { id: r.session_id, project: r.project } : null })),
    }),
    /** "Fatto", and back. false when there is no such request. */
    setDone: (id, done) => q.done.run(done ? now() : null, id).changes > 0,
  };
}
