// Nina, the receptionist: a short conversation (through OpenRouter) that collects what the client needs and their
// email, then calls the `salva_brief` tool. The server checks the brief, opens the client's office and mails the link.
import { clip, isObject } from './lib.js';
import { ninaHonesty } from './prompts.js';

// Nina's greeting and system prompt live in server/prompts.js; the admin can change them from /admin.
const SERVIZI = ['sito web', 'e-commerce', 'app mobile', 'web app', 'gestionale', 'marketing', 'social media', 'SEO', 'branding', 'grafica', 'automazione/AI', 'altro'];

export const BRIEF_TOOL = {
  type: 'function',
  function: {
    name: 'salva_brief',
    description: 'Salva la richiesta del cliente dopo che ha confermato riepilogo ed email. Crea il suo ufficio Office3D e gli invia il link.',
    parameters: {
      type: 'object',
      properties: {
        nome: { type: 'string', description: 'Nome (e cognome se noto) del cliente' },
        azienda: { type: 'string', description: 'Azienda o attività, se indicata' },
        email: { type: 'string', description: 'Email confermata dal cliente' },
        progetto: { type: 'string', description: 'Titolo breve del progetto, max 40 caratteri (es. "E-commerce Pasticceria Rossi")' },
        servizi: { type: 'array', items: { type: 'string', enum: SERVIZI }, description: 'Tipi di lavoro richiesti' },
        descrizione: { type: 'string', description: 'Cosa serve, con tutti i dettagli raccolti' },
        obiettivi: { type: 'string', description: 'Obiettivi del cliente' },
        tempi: { type: 'string', description: 'Tempistiche desiderate, o "da definire"' },
        budget: { type: 'string', description: 'Budget indicativo, o "da definire"' },
        note: { type: 'string', description: 'Altro di utile (riferimenti, vincoli, preferenze)' },
      },
      required: ['nome', 'email', 'progetto', 'descrizione'],
    },
  },
};

const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export const validEmail = e => typeof e === 'string' && e.length <= 254 && EMAIL.test(e) && /\.[A-Za-z]{2,}$/.test(e);

/** The brief from the tool's arguments, cleaned, or { error } that is sent back to the model. */
export function checkBrief(args) {
  let a = args;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return { error: 'Argomenti non validi (JSON).' }; } }
  if (!isObject(a)) return { error: 'Argomenti mancanti.' };
  const s = (v, n) => typeof v === 'string' ? clip(v, n) : '';
  const long = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
  const brief = {
    nome: s(a.nome, 80), azienda: s(a.azienda, 120), email: s(a.email, 254).toLowerCase(), progetto: s(a.progetto, 40),
    servizi: Array.isArray(a.servizi) ? a.servizi.filter(x => SERVIZI.includes(x)).slice(0, 8) : [],
    descrizione: long(a.descrizione, 4000), obiettivi: long(a.obiettivi, 1500), tempi: s(a.tempi, 200), budget: s(a.budget, 200), note: long(a.note, 1500),
  };
  const missing = ['nome', 'email', 'progetto', 'descrizione'].filter(k => !brief[k]);
  if (missing.length) return { error: `Mancano: ${missing.join(', ')}. Chiedili al cliente.` };
  if (!validEmail(brief.email)) return { error: `L'email "${brief.email}" non sembra valida: chiedi al cliente di ricontrollarla.` };
  return { brief };
}

export function briefSummary(b) {
  return [
    `Progetto: ${b.progetto}`,
    `Cliente: ${b.nome}${b.azienda ? ` (${b.azienda})` : ''} · ${b.email}`,
    b.servizi?.length ? `Servizi: ${b.servizi.join(', ')}` : '',
    `Richiesta: ${b.descrizione}`,
    b.obiettivi ? `Obiettivi: ${b.obiettivi}` : '',
    `Tempi: ${b.tempi || 'da definire'} · Budget: ${b.budget || 'da definire'}`,
    b.note ? `Note: ${b.note}` : '',
  ].filter(Boolean).join('\n');
}

/**
 * Runs one client turn. `messages` is the stored conversation (without the system prompt) and is changed in place.
 * `openSession(brief)` creates the office and sends the mail; it returns { url, mailed }.
 * `personChecks` says whether a person approves each quote (the setting quote_auto_send is off): Nina may say so only then.
 * Returns { reply, session } where session is set once the brief was saved.
 */
export async function runTurn({ llm, messages, text, openSession, personChecks = false }) {
  messages.push({ role: 'user', content: text });
  let session = null;
  for (let round = 0; round < 4; round++) {
    // Model, system prompt and the template around the client's message come from the admin's settings.
    let out;
    try { out = await llm.chat({ agentId: 'nina', step: 'accoglienza', messages: [{ role: 'system', content: ninaHonesty({ personChecks }) }, ...messages], tools: [BRIEF_TOOL] }); }
    catch (err) { if (session) break; throw err; }                 // the office is open: the client must still get its link
    const msg = { role: 'assistant', content: out.content, ...(out.tool_calls ? { tool_calls: out.tool_calls } : {}) };
    messages.push(msg);
    if (!msg.tool_calls) return { reply: msg.content || '…', session };
    for (const call of msg.tool_calls) {
      let result;
      if (call?.function?.name !== 'salva_brief') result = { ok: false, error: 'Strumento sconosciuto.' };
      else if (session) result = { ok: true, note: 'Brief già salvato.' };
      else {
        const checked = checkBrief(call.function.arguments);
        if (checked.error) result = { ok: false, error: checked.error };
        else {
          session = await openSession(checked.brief);
          result = { ok: true, email_inviata: session.mailed, nota: session.mailed ? 'Link inviato via email.' : 'Email non inviata: il link è mostrato a schermo al cliente.' };
        }
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  return { reply: session ? 'Fatto! Ti ho mandato il link al tuo ufficio Office3D.' : 'Scusa, ho avuto un intoppo. Puoi ripetere?', session };
}
