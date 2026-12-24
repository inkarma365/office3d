// WhatsApp through Meta's Cloud API, with plain fetch. Two parts: createWhatsapp talks to Meta and checks what comes from
// Meta; createWhatsappInbox handles the webhook: statuses for the outbox, STOP, and the clients' messages.
//
// Outside the 24 hours after the client's last message only an approved template can leave (docs/deploy.md has the list).
// Nothing here logs a number, a text or a key; an error carries only Meta's numeric code.
import crypto from 'node:crypto';
import { isObject } from './lib.js';
import { SendError, NOT_CONNECTED } from './outbox.js';

const GRAPH = 'https://graph.facebook.com/v27.0';
const TIMEOUT = 20_000;
// Meta's codes that can pass by themselves (too many, service down) or after the owner fixes something (0 and 190: the
// token, 131042: the card). Any other refusal would be the same tomorrow.
const PASSING = new Set([0, 4, 190, 80007, 130429, 131000, 131016, 131042, 131048, 131056, 131057, 133004]);
const SEEN_FOR = 8 * 24 * 60 * 60 * 1000;                          // Meta repeats a call for up to 7 days

export function createWhatsapp({ token = '', phoneNumberId = '', appSecret = '', verifyToken = '', fetchImpl = fetch } = {}) {
  // All four: without the webhook a client's STOP would never reach us, so without it we do not write at all.
  const configured = !!(token && phoneNumberId && appSecret && verifyToken);

  async function call(what, body, headers = {}) {
    if (!configured) throw new SendError('not_configured');
    let r;
    try { r = await fetchImpl(`${GRAPH}/${phoneNumberId}/${what}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, ...headers }, body, signal: AbortSignal.timeout(TIMEOUT) }); }
    catch (err) { throw NOT_CONNECTED.has(err?.cause?.code || err?.code) ? new SendError('network', { retry: true }) : new SendError('uncertain', { uncertain: true }); }
    const data = await r.json().catch(() => null);
    if (r.ok) return data;
    const code = Number.isSafeInteger(data?.error?.code) ? data.error.code : null;
    if (code === 131047) throw new SendError('window_closed');
    throw new SendError(code === null ? `http_${r.status}` : `meta_${code}`, { retry: r.status === 429 || r.status >= 500 || r.status === 401 || PASSING.has(code) });
  }

  // `ref` comes back in every status of this message, also when this answer gets lost.
  async function message(to, ref, content) {
    const data = await call('messages', JSON.stringify({ messaging_product: 'whatsapp', to, ...(ref ? { biz_opaque_callback_data: ref } : {}), ...content }), { 'Content-Type': 'application/json' });
    const id = data?.messages?.[0]?.id, waId = data?.contacts?.[0]?.wa_id;
    if (typeof id !== 'string' || !id) throw new SendError('uncertain', { uncertain: true });   // accepted, but we cannot say which one
    return { id, waId: typeof waId === 'string' && /^\d{6,20}$/.test(waId) ? waId : null };
  }

  return {
    configured,
    /** An approved template. `params`: the words of the body; `link`: the end of the button's address; `image`: from uploadImage; `replies`: the payload of each answer button. -> { id, waId } */
    sendTemplate({ to, name, params = [], link = null, image = null, replies = [], ref }) {
      const button = (sub_type, index, parameter) => ({ type: 'button', sub_type, index: String(index), parameters: [parameter] });
      return message(to, ref, { type: 'template', template: { name, language: { code: 'it' }, components: [
        ...(image ? [{ type: 'header', parameters: [{ type: 'image', image: { id: image } }] }] : []),
        ...(params.length ? [{ type: 'body', parameters: params.map(text => ({ type: 'text', text })) }] : []),
        ...(link ? [button('url', 0, { type: 'text', text: link })] : []),
        ...replies.map((payload, i) => button('quick_reply', i + (link ? 1 : 0), { type: 'payload', payload })),
      ] } });
    },
    /** Free text: Meta takes it only within 24 hours of the client's last message. -> { id, waId } */
    sendText: ({ to, text, ref }) => message(to, ref, { type: 'text', text: { body: text, preview_url: false } }),
    /** { type, bytes } -> the id of the picture at Meta. Nobody receives anything here, so a lost answer can be tried again. */
    async uploadImage({ type, bytes }) {
      const form = new FormData();
      form.append('messaging_product', 'whatsapp'); form.append('type', type);
      form.append('file', new Blob([bytes], { type }), type === 'image/png' ? 'anteprima.png' : 'anteprima.jpg');
      let data;
      try { data = await call('media', form); } catch (err) { throw err.uncertain ? new SendError('network', { retry: true }) : err; }
      if (typeof data?.id !== 'string' || !data.id) throw new SendError('media', { retry: true });
      return data.id;
    },

    /** Meta's check of our address: the text to send back, or null. `params` are the URLSearchParams of the GET. */
    challenge(params) {
      const given = crypto.createHash('sha256').update(params.get('hub.verify_token') || '').digest(), mine = crypto.createHash('sha256').update(verifyToken).digest();
      const text = params.get('hub.challenge') || '';
      return configured && params.get('hub.mode') === 'subscribe' && crypto.timingSafeEqual(given, mine) && /^[\w.-]{1,200}$/.test(text) ? text : null;
    },
    /** The event of a webhook call, or null when it is not from Meta. The signature is of the bytes as received. */
    verify(rawBody, signature) {
      const m = /^sha256=([0-9a-f]{64})$/i.exec(String(signature || ''));
      if (!configured || !m) return null;
      if (!crypto.timingSafeEqual(Buffer.from(m[1], 'hex'), crypto.createHmac('sha256', appSecret).update(rawBody).digest())) return null;
      try { const v = JSON.parse(rawBody.toString('utf8')); return isObject(v) ? v : null; } catch { return null; }
    },
    /** One app can have several numbers: only what is for ours counts. */
    isOurs: value => value?.metadata?.phone_number_id === phoneNumberId,
  };
}

// The whole message must say «stop», with at most some words of courtesy: «basta messaggi, grazie» stops, «basta una pagina sola» is work.
const STOP = /^(stop|basta|cancella(mi|temi)?|disiscrivi(mi|temi)?|unsubscribe|non (scrivermi|scrivetemi) piu)( (grazie|per favore|(con )?(i |questi |gli )?(messaggi|avvisi)|(su )?whatsapp|(di )?(scrivermi|scrivere)|((il )?mio |il )?numero|(l )?iscrizione))*$/;
export const isStop = text => STOP.test(String(text).slice(0, 200).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z]+/g, ' ').trim());

const rows = v => Array.isArray(v) ? v.filter(isObject) : [];
const str = v => typeof v === 'string' ? v : '';

/**
 * The webhook. `onIncoming({ office, text, payload })` gets a text (payload null) or a button of ours (payload, such as
 * `approva:12`: check that number 12 belongs to that office). It runs inside the transaction that marks the message as
 * seen, so it must be synchronous and only touch the database, like a tool of the agents: when it throws, everything
 * is undone and Meta calls again. The text is the client's: treat it as data, and never add their number to it.
 */
export function createWhatsappInbox({ db, whatsapp, outbox, contacts, onIncoming, log = console, now = () => Date.now() }) {
  const raw = db.raw;
  const q = {
    seen: raw.prepare('INSERT INTO whatsapp_seen (id, at) VALUES (?, ?) ON CONFLICT(id) DO NOTHING'),
    forget: raw.prepare('DELETE FROM whatsapp_seen WHERE at < ?'),
  };

  function message(m, value) {
    const id = str(m.id);
    if (!id || id.length > 300 || !q.seen.run(id, now()).changes) return;
    const people = rows(value.contacts), waId = str(m.from);
    const userId = str(m.from_user_id) || str((people.find(p => str(p.wa_id) === waId) || (people.length === 1 ? people[0] : null))?.user_id);
    const about = outbox.officeOf(m.context?.id);                  // the message of ours they answer
    let offices = contacts.who({ waId, userId });
    if (!offices.length && !waId && about && contacts.has(about)) offices = [about];   // the number is hidden, but only they got that message
    if (!offices.length) return log.log('[whatsapp] messaggio da un numero che non è di un cliente: ignorato');
    const office = offices.includes(about) ? about : offices[0];
    if (userId) for (const o of offices) contacts.learn(o, { userId });
    if (['reaction', 'system', 'unsupported'].includes(m.type)) return;
    for (const o of offices) contacts.heard(o, Number(m.timestamp) * 1000 || now());
    const button = m.type === 'button' ? { text: m.button?.text, payload: m.button?.payload } : m.type === 'interactive' ? { text: m.interactive?.button_reply?.title, payload: m.interactive?.button_reply?.id } : null;
    const text = (button ? str(button.text) : m.type === 'text' ? str(m.text?.body) : '').replaceAll('\0', '').trim(), payload = str(button?.payload) || null;
    if (!text && !payload) return log.log(`[whatsapp] ${office}: messaggio senza testo, ignorato`);
    if (isStop(text)) {
      const stopped = offices.filter(o => contacts.stop(o));       // the number is one: it stops for all of its offices
      if (stopped.length) outbox.put({ office: stopped.includes(office) ? office : stopped[0], channel: 'whatsapp', kind: 'opt_out', key: `opt_out:${crypto.createHash('sha256').update(id).digest('hex').slice(0, 32)}` });
      return;
    }
    const later = onIncoming({ office, text: text.slice(0, 4096), payload });
    if (typeof later?.catch === 'function') later.catch(err => log.error('[whatsapp] messaggio ricevuto ma non gestito:', err.message));
  }

  return {
    /** GET: -> { status, text }. */
    check(params) { const text = whatsapp.challenge(params); return text === null ? { status: 403, text: '' } : { status: 200, text }; },
    /** POST: -> the status to answer. 500 makes Meta call again; what was already done is not done twice. */
    receive(rawBody, signature) {
      const event = whatsapp.verify(rawBody, signature);
      if (!event) return 401;
      let broken = false;
      const each = (list, fn) => {
        for (const x of list) {
          raw.exec('BEGIN IMMEDIATE');
          try { fn(x); raw.exec('COMMIT'); }
          catch (err) { if (raw.isTransaction) raw.exec('ROLLBACK'); broken = true; log.error('[whatsapp] avviso di Meta non gestito:', err.message); }
        }
      };
      for (const { value } of rows(event.entry).flatMap(e => rows(e.changes)).filter(c => c.field === 'messages')) {
        if (!whatsapp.isOurs(value)) continue;
        each(rows(value.statuses), s => outbox.setStatus({ providerId: s.id, ref: str(s.biz_opaque_callback_data), status: s.status, code: s.errors?.[0]?.code }));
        each(rows(value.messages), m => message(m, value));
      }
      q.forget.run(now() - SEEN_FOR);
      return broken ? 500 : 200;
    },
  };
}
