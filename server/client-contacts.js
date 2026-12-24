// The number a client gives us for WhatsApp, with their consent. One number per office: the client writes it on their
// page, agrees to the words shown there, and takes it away when they want. A STOP on WhatsApp counts for every office with
// that number. The number is for server/outbox.js only: never for the language model, the logs or the page (which sees
// its last digits).
import { isObject } from './lib.js';

/** The words next to the checkbox. They are saved with the number; change them here and only new clients agree to the new ones. */
export const CONSENT_TEXT = 'Sì, voglio ricevere da inKarma gli avvisi sul mio progetto su WhatsApp, a questo numero. Posso smettere quando voglio: basta rispondere STOP.';
const WINDOW = 24 * 60 * 60 * 1000;                                // Meta: free text only within 24 hours of their last message

export class ClientContactError extends Error {
  constructor(status, message, field) { super(message); this.name = 'ClientContactError'; this.status = status; this.field = field; }
}

/** A number as a person writes it -> E.164, or null. Without a prefix only an Italian mobile number is clear enough. */
export function toE164(v) {
  if (typeof v !== 'string' || v.length > 30 || !/^\s*\+?[\d\s().\/-]+$/.test(v)) return null;
  const digits = v.replace(/\D/g, ''), full = v.trim().startsWith('+') ? digits : digits.startsWith('00') ? digits.slice(2) : /^3\d{8,9}$/.test(digits) ? '39' + digits : '';
  return /^[1-9]\d{7,14}$/.test(full) ? '+' + full : null;
}

export function createClientContacts(raw, { now = () => Date.now() } = {}) {
  const q = {
    get: raw.prepare('SELECT * FROM client_contacts WHERE session_id = ?'),
    // The same number again is a new consent; what WhatsApp told us about it stays. A new number starts clean.
    save: raw.prepare(`INSERT INTO client_contacts (session_id, phone, consent, consent_at) VALUES (?, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET
      last_in_at = CASE WHEN phone = excluded.phone THEN last_in_at END, wa_id = CASE WHEN phone = excluded.phone THEN wa_id END, user_id = CASE WHEN phone = excluded.phone THEN user_id END,
      phone = excluded.phone, consent = excluded.consent, consent_at = excluded.consent_at, opted_out_at = NULL`),
    remove: raw.prepare('DELETE FROM client_contacts WHERE session_id = ?'),
    learn: raw.prepare('UPDATE client_contacts SET wa_id = COALESCE(?, wa_id), user_id = COALESCE(?, user_id) WHERE session_id = ?'),
    // Several offices may have the same number: the one we wrote to last comes first.
    who: raw.prepare(`SELECT c.* FROM client_contacts c WHERE c.phone = '+' || ?1 OR c.wa_id = ?1 OR c.user_id = ?2
      ORDER BY (SELECT MAX(id) FROM outbox o WHERE o.session_id = c.session_id AND o.channel = 'whatsapp') DESC, c.consent_at DESC`),
    heard: raw.prepare('UPDATE client_contacts SET last_in_at = MAX(COALESCE(last_in_at, 0), ?) WHERE session_id = ?'),
    stop: raw.prepare('UPDATE client_contacts SET opted_out_at = ? WHERE session_id = ? AND opted_out_at IS NULL'),
  };
  return {
    /** For the client's page. */
    view(office) {
      const c = q.get.get(office);
      return { phone: c ? `${c.phone.slice(0, 3)} ••• ${c.phone.slice(-3)}` : null, consentAt: c?.consent_at ?? null, optedOut: !!c?.opted_out_at, consentText: CONSENT_TEXT };
    },
    /** body: { phone, consent }, where `consent` is the very text the client agreed to: a page with old words is refused. */
    save(office, body) {
      if (!isObject(body) || Object.keys(body).some(k => k !== 'phone' && k !== 'consent')) throw new ClientContactError(400, 'Manda solo { phone, consent }.');
      const phone = toE164(body.phone);
      if (!phone) throw new ClientContactError(400, 'Questo numero non sembra valido: scrivilo con il prefisso, per esempio +39 333 123 4567.', 'phone');
      if (!body.consent) throw new ClientContactError(400, 'Per scriverti su WhatsApp ci serve il tuo consenso: spunta la casella.', 'consent');
      if (body.consent !== CONSENT_TEXT) throw new ClientContactError(409, 'Il testo del consenso è cambiato: ricarica la pagina e riprova.', 'consent');
      q.save.run(office, phone, CONSENT_TEXT, now());
    },
    remove: office => q.remove.run(office).changes > 0,
    /** -> { phone, optedOut, windowOpen }, or null when the client gave no number. */
    of(office) {
      const c = q.get.get(office);
      return c ? { phone: c.phone, optedOut: !!c.opted_out_at, windowOpen: c.last_in_at !== null && now() - c.last_in_at < WINDOW } : null;
    },
    learn: (office, { waId = null, userId = null }) => { q.learn.run(waId, userId, office); },
    /** The offices of who writes to us. `waId` is the number without the +; who hides it has only `userId`. */
    who: ({ waId, userId }) => q.who.all(waId || null, userId || null).map(c => c.session_id),
    has: office => !!q.get.get(office),
    heard: (office, at) => { q.heard.run(Math.min(at, now()), office); },
    /** -> true when this office was still receiving messages. */
    stop: office => q.stop.run(now(), office).changes > 0,
  };
}
