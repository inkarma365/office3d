// From Nina's brief to the paid work (docs/design/2026-12-03-nina-preventivi.md, package B): Nina convenes the
// experts, each one speaks in turn and may object to a colleague, Paolo decides on the objections and picks the questions
// for the client, then he writes the procedure and Giulio writes the quote. After the deposit, each phase
// owner writes the document of their phase, Elena checks it and the owner corrects it once if needed; it stays a draft,
// hidden from the client, until a person approves it. Livia writes the legal texts: the conditions of the service with
// the quote, the others at the end, from the pieces of work she picks (server/legal.js).
// Every step is saved before the next one starts, so a failed or interrupted run continues from where it stopped and
// never pays twice for a step that is already done.
//
// Everything the model returns is untrusted: types are checked, texts are clipped, unknown team members are dropped,
// and the money is computed here, never taken from the model.
import { createHash } from 'node:crypto';
import { clip, isObject } from './lib.js';
import { publicBrief } from './tenants.js';
import { hasItems, servicesText, priceChoice } from './services.js';
import { LEGAL_PHASE, skillOf, legalPhase, skillsIndex, skillText, checkAnalysis, gapsIn, fillClient } from './legal.js';
import { quoteMail, depositMail, teamQuestionsMail, adminMail, euro } from './mailer.js';

export class PipelineError extends Error {
  constructor(status, message) { super(message); this.name = 'PipelineError'; this.status = status; }
}

const DAY = 24 * 60 * 60 * 1000;
const QUOTE_VALID_MS = 30 * DAY;
export const MAX_QUESTIONS = 10, QUESTION_CHARS = 1000;
const DOC_TITLE_CHARS = 200, DOC_BODY_CHARS = 20000;          // the same limits as the documents table
const MIN_TOTAL = 100_00, MAX_TOTAL = 200_000_00;            // euro cents
const MAX_ITEMS = 30, MAX_SPEAKERS = 5;
const MAX_OBJECTIONS = 2;                                     // of each speaker
export const MAX_TEAM_QUESTIONS = 3, TEAM_QUESTION_CHARS = 300, ANSWER_CHARS = 1000;
const OUTCOMES = ['accolta', 'respinta', 'mediata'];
// Stages only move forward on their own; the admin can still set any stage by hand.
export const STAGES = ['brief', 'meeting', 'quote_draft', 'quote', 'accepted', 'paid', 'working', 'review', 'done', 'settled'];
const MAX_PROBLEMS = 5;                                       // of one check of a document
const DEFAULT_AGENDA = ['Che cosa serve al cliente', 'Attività e ore di ogni reparto', 'Rischi e domande per il cliente'];
// When Nina's convocation cannot be used: the experts for each service of the brief (Paolo and Giulio always come).
const BY_SERVICE = {
  'sito web': ['marta', 'luca'], 'e-commerce': ['marta', 'luca', 'davide'], 'app mobile': ['marta', 'davide'], 'web app': ['marta', 'luca', 'davide'],
  gestionale: ['davide', 'elena'], marketing: ['sara'], 'social media': ['sara'], SEO: ['sara', 'luca'], branding: ['marta', 'sara'],
  grafica: ['marta'], 'automazione/AI': ['davide'], altro: ['marta'],
};

const str = (v, n) => typeof v === 'string' ? clip(v, n) : '';
// The model sometimes escapes its JSON twice: the text then has a literal backslash + n and no real line break.
const unescapeBreaks = v => /[\r\n]/.test(v) || !v.includes('\\n') ? v : v.replace(/\\r\\n|\\n/g, '\n').replace(/\\t/g, ' ');
const long = (v, n) => typeof v === 'string' ? unescapeBreaks(v).trim().slice(0, n) : '';
const strings = (v, max, n) => Array.isArray(v) ? v.map(x => str(x, n)).filter(Boolean).slice(0, max) : [];
/** A whole number of hours in [min, max], or null. "6" and 6.4 count as 6. */
const hours = (v, min, max) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : typeof v === 'string' && /^\s*\d{1,5}\s*$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
};
const bad = msg => { throw new PipelineError(400, msg); };

/**
 * One expert's answer in the meeting -> { attivita, rischi, domande, obiezioni }; throws when nothing usable is left.
 * `spoken` are the ids of the colleagues who already spoke: an objection to anybody else has no proposal to talk about.
 */
export function checkContribution(d, spoken = []) {
  const attivita = (Array.isArray(d?.attivita) ? d.attivita : []).filter(isObject)
    .map(a => ({ titolo: str(a.titolo, 200), ore: hours(a.ore, 1, 200) })).filter(a => a.titolo && a.ore !== null).slice(0, 8);
  if (!attivita.length) bad('la risposta non contiene attività valide con le ore');
  const obiezioni = (Array.isArray(d.obiezioni) ? d.obiezioni : []).filter(isObject)
    .map(o => ({ a: str(o.a, 40).toLowerCase(), punto: str(o.punto, 300), motivo: str(o.motivo, 300), proposta: str(o.proposta, 300) }))
    .filter(o => spoken.includes(o.a) && o.punto).slice(0, MAX_OBJECTIONS);
  return { attivita, rischi: strings(d.rischi, 8, 300), domande: strings(d.domande, 8, 300), obiezioni };
}

// The client never reads about hours, money or the quote in a decision: such a sentence stays with the admin.
const INTERNAL = /€|\beuro\b|\bore\b|\d\s*(?:h|or[ae])\b|\bcost(?!ru|ant)|prezz|scont|tariff|budget|preventiv/i;

/**
 * Paolo's decisions on `count` numbered objections -> { decisioni, domande }. An objection he left out has no decision
 * here: the admin's page and mail say so. When there were objections and he decided none, the answer is not usable.
 */
export function checkDecisions(d, count) {
  const decisioni = [];
  for (const x of (Array.isArray(d?.decisioni) ? d.decisioni : []).filter(isObject)) {
    const n = hours(x.n, 1, count), decisione = str(x.decisione, 400), esito = str(x.esito, 20).toLowerCase();
    if (n === null || !decisione || decisioni.some(y => y.n === n)) continue;
    const sentence = str(x.per_cliente, 300);
    decisioni.push({ n, esito: OUTCOMES.includes(esito) ? esito : 'mediata', decisione, motivo: str(x.motivo, 400), per_cliente: INTERNAL.test(sentence) ? '' : sentence });
  }
  if (count && !decisioni.length) bad('la risposta non contiene decisioni valide');
  return { decisioni: decisioni.sort((a, b) => a.n - b.n), domande: [...new Set(strings(d?.domande_cliente, MAX_TEAM_QUESTIONS, TEAM_QUESTION_CHARS))] };
}

/** The check of a document -> { esito, problemi }. A problem counts more than an "ok" beside it; neither one is not an answer. */
export function checkReview(d) {
  const problemi = (Array.isArray(d?.problemi) ? d.problemi : []).filter(isObject)
    .map(p => ({ punto: str(p.punto, 400), correzione: str(p.correzione, 400) })).filter(p => p.punto).slice(0, MAX_PROBLEMS);
  if (!problemi.length && d?.esito !== 'ok') bad('il controllo non dice se il documento va bene');
  return { esito: problemi.length ? 'da_correggere' : 'ok', problemi };
}

/** Paolo's procedure -> { fasi, tempi }. A phase owner that is not in the team becomes Paolo. */
export function checkProcedure(d, members) {
  const fasi = (Array.isArray(d?.fasi) ? d.fasi : []).filter(isObject).map(f => {
    const owner = typeof f.responsabile === 'string' ? f.responsabile.trim().toLowerCase() : '';
    return { titolo: str(f.titolo, 200), responsabile: members.has(owner) ? owner : 'paolo', attivita: str(f.attivita, 1000), consegna: str(f.consegna, 500), ore: hours(f.ore, 0, 2000) ?? 0 };
  }).filter(f => f.titolo).slice(0, 10);
  if (!fasi.length) bad('la procedura non contiene fasi valide');
  return { fasi, tempi: str(d.tempi, 300) };
}

/**
 * A quote from Giulio or from the admin's edits: 1-30 items with whole positive cents, then the server's own sums.
 * The deposit is half of the total, rounded to the cent. Every refusal is an Italian sentence for the admin.
 */
export function checkQuote(d, vatPercent) {
  if (!isObject(d)) bad('Il preventivo deve essere un oggetto con voci, tempi e note.');
  if (!Array.isArray(d.voci) || d.voci.length < 1 || d.voci.length > MAX_ITEMS) bad(`Il preventivo deve avere da 1 a ${MAX_ITEMS} voci.`);
  const voci = d.voci.map((v, i) => {
    if (!isObject(v)) bad(`La voce ${i + 1} non è valida.`);
    const descrizione = str(v.descrizione, 300);
    if (!descrizione) bad(`La voce ${i + 1} non ha una descrizione.`);
    if (!Number.isSafeInteger(v.importo_cents) || v.importo_cents <= 0 || v.importo_cents > MAX_TOTAL)
      bad(`L’importo della voce ${i + 1} deve essere un numero intero di centesimi, maggiore di zero.`);
    const ore = v.ore === undefined || v.ore === null ? 0 : hours(v.ore, 0, 2000);
    if (ore === null) bad(`Le ore della voce ${i + 1} sono un numero intero tra 0 e 2000.`);
    return { descrizione, ore, importo_cents: v.importo_cents };
  });
  if (d.tempi !== undefined && d.tempi !== null && typeof d.tempi !== 'string') bad('I tempi sono un testo.');
  if (d.note !== undefined && d.note !== null && typeof d.note !== 'string') bad('Le note sono un testo.');
  const net = voci.reduce((s, v) => s + v.importo_cents, 0), vat = Math.round(net * vatPercent / 100), total = net + vat;
  if (total < MIN_TOTAL || total > MAX_TOTAL) bad(`Il totale (${euro(total)}) deve essere tra ${euro(MIN_TOTAL)} e ${euro(MAX_TOTAL)}.`);
  return { voci, net_cents: net, vat_percent: vatPercent, vat_cents: vat, total_cents: total, deposit_cents: Math.round(total / 2),
    tempi: str(d.tempi, 300), note: long(d.note, 4000) };
}

/** The admin's corrections to a draft document: { title?, body? }; what is left out stays. Too long is refused, never cut. */
export function checkDocument(d, base) {
  if (!isObject(d)) bad('Il corpo deve essere un oggetto con titolo e testo.');
  for (const k of Object.keys(d)) if (!['title', 'body'].includes(k)) bad(`Campo non previsto: ${k.slice(0, 30)}.`);
  const { title: rawTitle = base.title, body: rawBody = base.body } = d;
  if (typeof rawTitle !== 'string' || typeof rawBody !== 'string') bad('Il titolo e il testo del documento sono testi.');
  const title = rawTitle.replace(/\s+/g, ' ').trim(), body = rawBody.trim();
  if (!title) bad('Scrivi un titolo per il documento.');
  if (!body) bad('Il testo del documento è vuoto.');
  if (title.length > DOC_TITLE_CHARS) bad(`Il titolo è troppo lungo (massimo ${DOC_TITLE_CHARS} caratteri).`);
  if (body.length > DOC_BODY_CHARS) bad(`Il testo è troppo lungo (massimo ${DOC_BODY_CHARS} caratteri).`);
  return { title, body };
}

/** The text the experts read about the request: what the client asked for and answered, never their name or email. */
export function requestText(row, answers = []) {
  const b = row.brief || {};
  return [
    `Progetto: ${str(row.project, 80)}`,
    b.azienda || row.company ? `Azienda: ${str(b.azienda || row.company, 120)}` : '',
    Array.isArray(b.servizi) && b.servizi.length ? `Servizi: ${strings(b.servizi, 12, 40).join(', ')}` : '',
    `Descrizione: ${long(b.descrizione, 4000) || 'non indicata'}`,
    b.obiettivi ? `Obiettivi: ${long(b.obiettivi, 1500)}` : '',
    `Tempi: ${str(b.tempi, 200) || 'da definire'}`,
    `Budget: ${str(b.budget, 200) || 'da definire'}`,
    b.note ? `Note: ${long(b.note, 1500)}` : '',
    answers.length ? `Risposte del cliente alle domande della squadra:\n${answers.map(x => `- ${x.question}\n  Risposta: ${x.answer}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

/**
 * `db` is openDb's object, `tenants` the open offices (their stores and pages), `mailer` sends mail, `cfg` the server
 * config (publicUrl, adminEmail, stripe), `now` the clock. All model calls go through `llm` (server/llm.js);
 * `contacts` (server/contacts.js) keeps the questions that only a person can answer;
 * `usage` (server/usage.js) knows what they cost and `budget` (server/budget.js) how much an office may still spend.
 */
export function createPipeline({ db, llm, usage = null, budget = null, settings, team, tenants, mailer, cfg, contacts = null, log = console, now = () => Date.now() }) {
  const raw = db.raw, members = team.byId;
  // Livia speaks in no meeting and owns no phase: she reads the finished work.
  const lawyer = members.has('livia') ? 'livia' : null, experts = new Map([...members].filter(([id]) => id !== lawyer));
  const nameOf = id => members.get(id)?.name || id;
  const who = id => ({ id, name: nameOf(id) });
  const adminUrl = `${cfg.publicUrl}/admin`;
  const q = {
    meeting: raw.prepare('SELECT * FROM meetings WHERE session_id = ?'),
    newMeeting: raw.prepare('INSERT INTO meetings (session_id, status, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(session_id) DO NOTHING'),
    meetingsSince: raw.prepare("SELECT COUNT(*) AS n FROM meetings WHERE created_at > ? AND status <> 'waiting'"),
    status: raw.prepare('UPDATE meetings SET status = ?, error = ?, updated_at = ? WHERE session_id = ?'),
    convened: raw.prepare('UPDATE meetings SET attendees = ?, agenda = ?, updated_at = ? WHERE session_id = ?'),
    contributions: raw.prepare('UPDATE meetings SET contributions = ?, updated_at = ? WHERE session_id = ?'),
    decisions: raw.prepare('UPDATE meetings SET decisions = ?, updated_at = ? WHERE session_id = ?'),
    legal: raw.prepare('UPDATE meetings SET legal = ?, updated_at = ? WHERE session_id = ?'),
    procedure: raw.prepare('UPDATE meetings SET procedure = ?, updated_at = ? WHERE session_id = ?'),
    teamQuestions: raw.prepare('SELECT id, question, answer, created_at, sent_at, answered_at FROM client_questions WHERE session_id = ? ORDER BY id'),
    addTeamQuestion: raw.prepare('INSERT INTO client_questions (session_id, question, created_at) VALUES (?, ?, ?)'),
    sendTeamQuestion: raw.prepare('UPDATE client_questions SET question = ?, sent_at = ? WHERE id = ? AND session_id = ? AND sent_at IS NULL'),
    dropTeamQuestions: raw.prepare('DELETE FROM client_questions WHERE session_id = ? AND sent_at IS NULL'),
    answerTeamQuestion: raw.prepare('UPDATE client_questions SET answer = ?, answered_at = ? WHERE id = ? AND session_id = ? AND sent_at IS NOT NULL AND answer IS NULL'),
    work: raw.prepare('UPDATE meetings SET work_status = ?, work_error = ?, updated_at = ? WHERE session_id = ?'),
    unfinished: raw.prepare("SELECT session_id, status, work_status FROM meetings WHERE status IN ('pending', 'running') OR work_status = 'running'"),
    quotes: raw.prepare('SELECT * FROM quotes WHERE session_id = ? ORDER BY version DESC'),
    addQuote: raw.prepare(`INSERT INTO quotes (session_id, version, status, items, net_cents, vat_percent, vat_cents, total_cents, deposit_cents, tempi, note, valid_until, created_at, sent_at, off_catalog)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    editQuote: raw.prepare('UPDATE quotes SET items = ?, net_cents = ?, vat_percent = ?, vat_cents = ?, total_cents = ?, deposit_cents = ?, tempi = ?, note = ? WHERE id = ?'),
    sendQuote: raw.prepare("UPDATE quotes SET status = 'sent', sent_at = ?, valid_until = ? WHERE id = ? AND status = 'draft'"),
    supersede: raw.prepare("UPDATE quotes SET status = 'superseded' WHERE session_id = ? AND status IN ('draft', 'sent')"),
    accept: raw.prepare("UPDATE quotes SET status = 'accepted' WHERE session_id = ? AND status = 'sent'"),
    questions: raw.prepare('SELECT qq.*, qu.version AS quote_version FROM quote_questions qq JOIN quotes qu ON qu.id = qq.quote_id WHERE qq.session_id = ? ORDER BY qq.id'),
    handled: raw.prepare('UPDATE quote_questions SET handled_at = ? WHERE id = ? AND session_id = ? AND wants_change = 1'),
    questionsOf: raw.prepare('SELECT question, answer FROM quote_questions WHERE quote_id = ? ORDER BY id'),
    addQuestion: raw.prepare('INSERT INTO quote_questions (session_id, quote_id, question, answer, wants_change, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    payments: raw.prepare('SELECT id, kind, amount_cents, method, status, created_at, paid_at FROM payments WHERE session_id = ? ORDER BY id'),
    documents: raw.prepare('SELECT phase, member_id, title, body, status, created_at, approved_at, review FROM documents WHERE session_id = ? ORDER BY phase'),
    addDocument: raw.prepare("INSERT INTO documents (session_id, phase, member_id, title, body, status, created_at) VALUES (?, ?, ?, ?, ?, 'draft', ?)"),
    editDocument: raw.prepare("UPDATE documents SET title = ?, body = ? WHERE session_id = ? AND phase = ? AND status = 'draft'"),
    review: raw.prepare('UPDATE documents SET review = ? WHERE session_id = ? AND phase = ?'),
    approveDocument: raw.prepare("UPDATE documents SET title = ?, body = ?, status = 'approved', approved_at = ? WHERE session_id = ? AND phase = ? AND status = 'draft'"),
  };
  const tx = fn => {
    if (raw.isTransaction) return fn();
    raw.exec('BEGIN IMMEDIATE');
    try { const out = fn(); raw.exec('COMMIT'); return out; } catch (err) { raw.exec('ROLLBACK'); throw err; }
  };
  const jsonOf = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };
  const meetingOf = id => {
    const m = q.meeting.get(id);
    return m ? { ...m, attendees: jsonOf(m.attendees, []), agenda: jsonOf(m.agenda, []), contributions: jsonOf(m.contributions, []), decisions: m.decisions ? jsonOf(m.decisions, null) : null, legal: m.legal ? jsonOf(m.legal, null) : null,
      procedure: m.procedure ? jsonOf(m.procedure, null) : null } : null;
  };
  const quotesOf = id => q.quotes.all(id).map(r => ({ ...r, voci: jsonOf(r.items, []), fuori: jsonOf(r.off_catalog, []) || [] }));
  const liveQuote = id => quotesOf(id).find(x => x.status === 'sent' || x.status === 'accepted') || null;
  const requestOf = (id, row) => requestText(row, q.teamQuestions.all(id).filter(x => x.answer));
  // The objections of the whole meeting, numbered from 1 in the order they were made: Paolo answers by number.
  const objectionsOf = contributions => contributions.flatMap(c => (c.obiezioni || []).map(o => ({ da: c.member, ...o }))).map((o, i) => ({ n: i + 1, ...o }));
  const undecided = (contributions, decisions) => objectionsOf(contributions).filter(o => !decisions?.decisioni.some(x => x.n === o.n));
  const session = id => { const row = db.getSession(id); if (!row) throw new PipelineError(404, 'Ufficio non trovato.'); return row; };

  // ---- The office: robots at work, and the open pages told to reload the project ----

  /** One hook-shaped event in the office's store, saved and sent to its open pages. A closed office is loaded first. */
  function emit(id, payload) {
    try {
      const t = tenants.get(id); if (!t) return;
      const event = t.store.ingest(payload);
      if (!event) return;
      tenants.save(t);
      tenants.broadcast(t, { type: 'event', event });
    } catch (err) { log.error(`[pipeline] ${id}: evento dell'ufficio non salvato:`, err.message); }
  }
  const working = (id, member, file, activity) => emit(id, { hook_event_name: 'PreToolUse', session_id: member, tool_name: 'Write', tool_input: { file_path: file }, office_activity: activity });
  const finished = (id, member, activity) => emit(id, { hook_event_name: 'Stop', session_id: member, office_activity: activity });
  const paused = (id, member) => emit(id, { hook_event_name: 'Notification', session_id: member, notification_type: 'idle_prompt', office_activity: 'In pausa: aspetta la squadra' });
  const mailTo = (id, from, to, subject) => from !== to && emit(id, { hook_event_name: 'CoordinationMail', session_id: from, to_session: to, subject });

  /** An approved document reaches the client. Its author may be writing another one: then they go on working, without a "finished". */
  function delivered(id, member, title) {
    const activity = `Documento consegnato: ${clip(title, 60)}`;
    const status = tenants.get(id)?.store.sessions.get(member)?.status;
    if (status === 'working' || status === 'thinking') emit(id, { hook_event_name: 'CoordinationMail', session_id: member, office_activity: activity });
    else finished(id, member, activity);
  }

  /** The pages of an open office reload the project (`{ type: 'office' }`, as for a change of stage). */
  function changed(id) {
    const t = tenants.open.get(id); if (!t) return;
    t.row = db.getSession(id) || t.row;
    tenants.broadcast(t, { type: 'office', office: { id, brief: publicBrief(t.row) } });
  }
  function advance(id, to) {
    const row = db.getSession(id); if (!row) return;
    const from = STAGES.indexOf(row.stage);
    if (from >= STAGES.indexOf(to)) return;
    db.setStage(id, to);
  }

  async function send(mail, what) {
    if (!mail.to) return false;
    try { return !!(await mailer.send(mail))?.sent; } catch (err) { log.error(`[mail] ${what} non riuscita:`, err.message); return false; }
  }
  const notice = (subject, lines) => cfg.adminEmail ? send(adminMail({ to: cfg.adminEmail, subject, lines }), 'avviso all’amministratore') : Promise.resolve(false);

  // ---- The texts the model reads ----

  const teamText = () => [...experts.values()].map(m => `- ${m.id}: ${m.name}, ${m.role}`).join('\n');
  const hoursOf = list => list.reduce((n, x) => n + (Number(x.ore) || 0), 0);
  // The experts read the catalogue too, without codes and prices: its hours limit theirs.
  const priceListText = (prices = false) => {
    const services = settings.get('services'), rules = settings.get('price_list').trim();
    return [hasItems(services) ? servicesText(services, { prices }) : 'Non c’è ancora un catalogo: stima le ore con realismo.', rules && `Regole dell’agenzia:\n${rules}`].filter(Boolean).join('\n\n');
  };
  /** The hours of the procedure and of the quote, when both have some. `differ` tells the admin to look before sending:
   *  the catalogue counts typical hours, so only a gap of more than a fifth is worth a warning. */
  const hoursCheck = (procedure, quote) => {
    const planned = procedure ? hoursOf(procedure.fasi) : 0, quoted = quote ? hoursOf(quote.voci) : 0;
    return planned && quoted ? { procedura: planned, preventivo: quoted, differ: Math.abs(planned - quoted) > Math.max(planned, quoted) / 5 } : null;
  };
  const agendaText = agenda => agenda.length ? agenda.map(a => `- ${a}`).join('\n') : 'Nessun ordine del giorno: parlate della richiesta.';
  const objectionText = o => [`${nameOf(o.a)}: ${o.punto}`, o.motivo && `Perché: ${o.motivo}`, o.proposta && `Propone: ${o.proposta}`].filter(Boolean).join(' — ');
  const decisionsText = (contributions, decisions) => decisions?.decisioni.length ? `\n\nDecisioni di Paolo sulle obiezioni, da rispettare:\n${objectionsOf(contributions).flatMap(o => {
    const x = decisions.decisioni.find(y => y.n === o.n);
    return x ? [`${o.n}. ${nameOf(o.da)} a ${nameOf(o.a)}, «${o.punto}»: ${x.esito}. ${x.decisione}${x.motivo ? ` (${x.motivo})` : ''}`] : [];
  }).join('\n')}` : '';
  const contributionsText = list => list.length ? list.map(c => [
    `${nameOf(c.member)} (${members.get(c.member)?.role || ''}):`,
    `- Attività: ${c.attivita.map(a => `${a.titolo} (${a.ore} ore)`).join('; ')}`,
    `- Rischi: ${c.rischi.length ? c.rischi.join('; ') : 'nessuno'}`,
    `- Domande per il cliente: ${c.domande.length ? c.domande.join('; ') : 'nessuna'}`,
    ...(c.obiezioni || []).map(o => `- Obiezione a ${objectionText(o)}`),
  ].join('\n')).join('\n\n') : 'Nessun intervento finora: sei il primo a parlare.';
  const phaseText = (f, i) => `${i + 1}. ${f.titolo} (responsabile: ${nameOf(f.responsabile)}, ${f.ore} ore)\n   Attività: ${f.attivita || '-'}\n   Consegna: ${f.consegna || '-'}`;
  const procedureText = p => `${p.fasi.map(phaseText).join('\n')}\nOre totali: ${hoursOf(p.fasi)}\nDurata complessiva: ${p.tempi || 'da definire'}`;
  const quoteText = x => [...x.voci.map(v => `- ${v.descrizione}: ${euro(v.importo_cents)}`),
    `Imponibile: ${euro(x.net_cents)}`, `IVA ${x.vat_percent}%: ${euro(x.vat_cents)}`, `Totale: ${euro(x.total_cents)}`, `Acconto (50%): ${euro(x.deposit_cents)}`,
    `Tempi: ${x.tempi || 'da definire'}`, x.note ? `Note: ${x.note}` : ''].filter(Boolean).join('\n');
  const questionsText = list => list.length ? list.map(x => `Domanda: ${x.question}\nRisposta: ${x.answer ?? 'risponde una persona, via email'}`).join('\n\n') : 'Nessuna domanda finora.';
  // Earlier documents can be long: each one goes in cut short, so the prompt stays a sane size.
  const documentsText = docs => docs.length ? docs.map(d => `«${d.title}» di ${nameOf(d.member_id)}:\n${d.body.slice(0, 1500)}${d.body.length > 1500 ? '…' : ''}`).join('\n\n')
    : 'Nessun documento finora: sei il primo.';

  /** What went wrong, in Italian for the admin. Messages of our own checks and of llm.js are already Italian. */
  const reason = err => err instanceof PipelineError || err?.name === 'LlmError' ? err.message : 'errore interno del server';

  // llm.js sent nothing: the admin stopped all agents, or the office reached its spending cap.
  const stoppedByPause = err => err?.code === 'paused', stoppedByCap = err => err?.code === 'cap';
  const agentsPaused = () => settings.get('agents_paused') === true;

  // ---- The runs: one per office at a time ----

  const runs = new Map();                                        // session id -> the promise of its run
  /** Starts `job` for this office unless a run is going on; never rejects. The caller is not delayed at all. */
  function launch(id, job) {
    if (runs.has(id)) return null;
    const run = new Promise(r => setImmediate(r)).then(() => job(id))
      .catch(err => log.error(`[pipeline] ${id}:`, err.message))
      .finally(() => runs.delete(id));
    runs.set(id, run);
    return run;
  }

  async function convene(id, row, richiesta) {
    let data = null;
    try { data = (await llm.chat({ agentId: 'nina', step: 'convocazione', office: id, vars: { richiesta, squadra: teamText() }, json: true })).data; }
    catch (err) {
      if (stoppedByPause(err) || stoppedByCap(err)) throw err;      // not Nina's fault: the meeting must stop here
      log.error(`[pipeline] ${id}: convocazione di Nina non usabile, uso la tabella dei servizi:`, err.message);
    }
    const ids = list => [...new Set(list.filter(x => typeof x === 'string').map(x => x.trim().toLowerCase()))].filter(x => experts.has(x));
    let picked = ids(Array.isArray(data?.esperti) ? data.esperti : []);
    if (!picked.length) picked = ids((row.brief?.servizi || []).flatMap(s => BY_SERVICE[s] || []));
    // The specialists speak first, then Paolo sums up and Giulio, who writes the quote, speaks last.
    const fixed = ['paolo', 'giulio'].filter(x => members.has(x));
    const attendees = [...picked.filter(x => !fixed.includes(x)).slice(0, MAX_SPEAKERS - fixed.length), ...fixed];
    const agenda = strings(data?.ordine_del_giorno, 6, 200);
    return { attendees, agenda: agenda.length ? agenda : DEFAULT_AGENDA };
  }

  async function meeting(id) {
    let step = 'convocazione', speaker = 'paolo', project = '';
    try {
      q.status.run('running', null, now(), id);
      advance(id, 'meeting'); changed(id);
      const row = session(id), richiesta = requestOf(id, row), m = meetingOf(id);
      project = row.project;
      let { attendees, agenda } = m;
      if (!attendees.length) {
        ({ attendees, agenda } = await convene(id, row, richiesta));
        q.convened.run(JSON.stringify(attendees), JSON.stringify(agenda), now(), id);
        for (const a of attendees) emit(id, { hook_event_name: 'UserPromptSubmit', session_id: a, prompt: `Riunione per "${project}": Nina ti ha convocato`, office_activity: 'Convocato in riunione' });
        changed(id);
      }

      step = 'riunione';
      const contributions = m.contributions;
      for (const [i, member] of attendees.entries()) {
        if (contributions.some(c => c.member === member)) continue;
        speaker = member;
        working(id, member, 'riunione.md', 'In riunione: propone attività, ore e rischi');
        const out = await llm.chat({ agentId: member, step: 'riunione', office: id, vars: { richiesta, listino: priceListText(), ordine_del_giorno: agendaText(agenda), interventi: contributionsText(contributions) }, json: true });
        const c = { member, ...checkContribution(out.data, contributions.map(x => x.member)) };
        contributions.push(c);
        q.contributions.run(JSON.stringify(contributions), now(), id);
        finished(id, member, `Intervento fatto: ${c.attivita.length} attività`);
        // The client sees these notes: they say that somebody objects, not what about.
        for (const o of c.obiezioni) mailTo(id, member, o.a, 'Ho un’idea diversa su un punto');
        mailTo(id, member, attendees[i + 1] || 'paolo', 'Ho finito il mio intervento');
        changed(id);
      }

      // Paolo decides once; with no objection and no question there is nothing to pay for.
      step = 'decisioni'; speaker = 'paolo';
      let decisions = m.decisions;
      const objections = objectionsOf(contributions), proposed = contributions.flatMap(c => c.domande.map(d => `- ${d} (${nameOf(c.member)})`));
      if (!decisions && (objections.length || proposed.length)) {
        working(id, 'paolo', 'decisioni.md', 'Ascolta i colleghi e decide');
        const out = await llm.chat({ agentId: 'paolo', step: 'decisioni', office: id, json: true, vars: { richiesta, interventi: contributionsText(contributions),
          obiezioni: objections.map(o => `${o.n}. ${nameOf(o.da)} a ${objectionText(o)}`).join('\n') || 'Nessuna obiezione.', domande_squadra: proposed.join('\n') || 'Nessuna domanda.' } });
        const x = checkDecisions(out.data, objections.length), t = now();
        decisions = { decisioni: x.decisioni };
        tx(() => {
          q.decisions.run(JSON.stringify(decisions), t, id);
          for (const question of x.domande) q.addTeamQuestion.run(id, question, t);
        });
        finished(id, 'paolo', 'Ha deciso come si procede');
        for (const member of new Set(objections.map(o => o.da))) mailTo(id, 'paolo', member, 'Ho deciso sul punto che hai sollevato');
        changed(id);
      }

      step = 'procedura'; speaker = 'paolo';
      let procedure = m.procedure;
      if (!procedure) {
        working(id, 'paolo', 'procedura.md', 'Scrive la procedura di lavoro');
        const letto = now();                                       // answers of the client from here on are not in this procedure
        const out = await llm.chat({ agentId: 'paolo', step: 'procedura', office: id, vars: { richiesta: requestOf(id, row), listino: priceListText(), interventi: contributionsText(contributions) + decisionsText(contributions, decisions) }, json: true });
        procedure = { ...checkProcedure(out.data, experts), letto };
        q.procedure.run(JSON.stringify(procedure), now(), id);
        finished(id, 'paolo', `Procedura pronta: ${procedure.fasi.length} fasi`);
        mailTo(id, 'paolo', 'giulio', 'La procedura è pronta per il preventivo');
        changed(id);
      }

      step = 'preventivo'; speaker = 'giulio';
      const before = quotesOf(id)[0];
      if (!before || before.status === 'superseded') {               // superseded and alone at the top: redoQuote() asked for a new one
        // Giulio picks from the catalogue and never writes a price: without a catalogue the run stops here.
        const services = settings.get('services');
        if (!hasItems(services)) bad('Manca il catalogo: aggiungi i servizi e i prezzi nelle impostazioni, poi premi «Riprova».');
        const vat = settings.get('vat_percent');
        working(id, 'giulio', 'preventivo.pdf', 'Scrive il preventivo');
        const out = await llm.chat({ agentId: 'giulio', step: 'preventivo', office: id, vars: { richiesta, procedura: procedureText(procedure), listino: priceListText(true), iva: vat }, json: true });
        const choice = priceChoice(out.data, services);
        if (!choice.voci.length) bad(choice.fuori.length ? `Fuori catalogo: ${choice.fuori.join('; ')}. Aggiungi una voce con il suo prezzo nelle impostazioni, poi premi «Riprova».` : 'la risposta non contiene voci del catalogo');
        const x = checkQuote({ voci: choice.voci, tempi: out.data.tempi, note: out.data.note }, vat), t = now();
        q.addQuote.run(id, (before?.version || 0) + 1, 'draft', JSON.stringify(x.voci), x.net_cents, x.vat_percent, x.vat_cents, x.total_cents, x.deposit_cents, x.tempi, x.note, t + QUOTE_VALID_MS, t, null, JSON.stringify(choice.fuori));
      }

      // The conditions name no amount and no item, so a new version of the quote does not change them: they are written once.
      step = 'legale'; speaker = lawyer || 'giulio';
      if (lawyer && !documentRow(id, legalPhase('condizioni') + 1)) {
        const current = quotesOf(id)[0];
        await legalText(id, row, skillOf('condizioni'), [`Il preventivo (Giulio):\n${quoteText(current)}`, `La procedura (Paolo):\n${procedureText(procedure)}`]);
      }
      q.status.run('done', null, now(), id);

      const draft = quotesOf(id)[0];
      if (draft?.status === 'draft') {
        const questions = q.teamQuestions.all(id).filter(x => !x.sent_at), open = undecided(contributions, decisions).length;
        // A piece without a price needs a person, whatever the setting says.
        if (settings.get('quote_auto_send') && !draft.fuori.length) {
          for (const x of questions) q.sendTeamQuestion.run(x.question, now(), x.id, id);   // no mail of their own: the quote's mail follows
          await approveQuote(id);
        } else {
          advance(id, 'quote_draft');
          finished(id, 'giulio', 'Preventivo pronto: lo controlla l’amministratore');
          const hours = hoursCheck(procedure, draft);
          await notice(`preventivo da approvare per «${project}»`, [
            `Giulio ha scritto il preventivo per «${project}» (ufficio ${id}).`, '',
            quoteText(draft), '',
            ...(draft.fuori.length ? ['Attenzione: il cliente chiede anche cose che il catalogo non vende. Nel preventivo non ci sono:', ...draft.fuori.map(f => `- ${f}`), ''] : []),
            ...(hours?.differ ? [`Attenzione: la procedura prevede ${hours.procedura} ore, il preventivo ne conta ${hours.preventivo}.`, ''] : []),
            ...(open ? [open === 1 ? 'Attenzione: Paolo non ha deciso su un’obiezione. La trovi nella scheda dell’ufficio.' : `Attenzione: Paolo non ha deciso su ${open} obiezioni. Le trovi nella scheda dell’ufficio.`, ''] : []),
            ...(questions.length ? ['La squadra vorrebbe chiedere al cliente:', ...questions.map(x => `- ${x.question}`), 'Il cliente non le vede finché non le mandi tu. Con le sue risposte puoi far rifare il preventivo.', ''] : []),
            ...(documentRow(id, legalPhase('condizioni') + 1)?.status === 'draft' ? ['Livia ha scritto le condizioni del servizio: leggile e approvale prima di mandare il preventivo, così il cliente le trova.', ''] : []),
            `Controllalo e approvalo dalla pagina di amministrazione: ${adminUrl}`,
          ]);
        }
      }
      changed(id);
    } catch (err) {
      if (stoppedByPause(err)) {                                   // no error: it goes on when the admin restarts the agents
        q.status.run('pending', null, now(), id);
        paused(id, speaker); changed(id);
        return log.log(`[pipeline] ${id}: riunione in pausa, gli agenti sono fermi`);
      }
      const why = reason(err);
      const text = stoppedByCap(err) ? why : clip({
        convocazione: `La riunione non è partita: ${why}`,
        riunione: `L’intervento di ${nameOf(speaker)} in riunione non è riuscito: ${why}`,
        decisioni: `Paolo non è riuscito a decidere dopo la riunione: ${why}`,
        procedura: `Paolo non è riuscito a scrivere la procedura: ${why}`,
        preventivo: /^(Manca il catalogo|Fuori catalogo)/.test(why) ? why : `Giulio non è riuscito a scrivere il preventivo: ${why}`,
        legale: `Il preventivo è scritto, ma Livia non è riuscita a scrivere le condizioni del servizio: ${why}`,
      }[step], 2000);
      if (why === 'errore interno del server') log.error(`[pipeline] ${id}:`, err);
      log.error(`[pipeline] ${id}: ${text}`);
      try { q.status.run('error', text, now(), id); } catch (e) { log.error(`[pipeline] ${id}: stato non salvato:`, e.message); }
      paused(id, speaker); changed(id);
      if (stoppedByCap(err)) return;                               // server/budget.js writes to the admin, once per cap
      await notice(`la riunione per «${project || id}» si è fermata`, [text, '', `Quando hai sistemato, apri ${adminUrl}, scegli l’ufficio e premi «Riprova».`]);
    }
  }

  const draftsOf = id => q.documents.all(id).filter(d => d.status === 'draft').length;
  // Drafts that need a careful eye: the check failed, or something was found and not corrected.
  const doubtsOf = id => q.documents.all(id).filter(d => { const r = d.status === 'draft' && reviewOf(d); return r && !r.corretto && r.esito !== 'ok'; });
  const reviewOf = d => d.review ? jsonOf(d.review, null) : null;

  /**
   * Elena reads the draft of phase i (Paolo reads Elena's own); when something is wrong the author corrects it, once. Each part is
   * saved, so a run that goes on later does not pay for it again. A check that fails does not stop the work: a person reads
   * every draft anyway, and sees that nobody checked it. A text that a person corrected or approved meanwhile is never touched.
   */
  async function quality(id, i, f, author, vars) {
    const draft = () => { const d = documentRow(id, i + 1); return d?.status === 'draft' ? d : null; };
    const text = d => `${d.title}\n\n${d.body}`, checker = author === 'elena' ? 'paolo' : 'elena';
    let d = draft(), review = d && reviewOf(d);
    if (!d || !members.has(checker)) return;
    const save = x => { review = x; q.review.run(JSON.stringify(x), id, i); };
    // -> the answer, or null when it cannot be used. Stopped agents and the spending cap stop the whole run, as everywhere.
    const ask = async (member, step, more, check) => {
      try { return check((await llm.chat({ agentId: member, step, office: id, json: true, vars: { ...vars, fase: phaseText(f, i), documento: text(d), ...more } })).data); }
      catch (err) {
        if (stoppedByPause(err) || stoppedByCap(err)) { paused(id, member); throw err; }
        log.error(`[pipeline] ${id}: ${step} di ${nameOf(member)} non riuscito:`, err.message);
        return null;
      }
    };
    if (!review) {
      working(id, checker, `controllo-${i + 1}.md`, 'Controlla un documento');
      const x = await ask(checker, 'controllo', {}, checkReview) || { esito: 'non_riuscito', problemi: [] };
      save({ da: checker, ...x, corretto: false, rev: revOf(d) });
      finished(id, checker, x.problemi.length ? 'Ha chiesto una correzione' : 'Ha controllato un documento');
      changed(id);
    }
    const untouched = () => { d = draft(); return d && revOf(d) === review.rev; };
    if (!review.problemi.length || review.corretto || review.provato || !untouched()) return;
    mailTo(id, checker, author, 'Ho qualche correzione per te');
    working(id, author, `fase-${i + 1}.md`, 'Corregge il suo documento');
    const old = d, x = await ask(author, 'correzione', { correzioni: review.problemi.map((p, n) => `${n + 1}. ${p.punto}${p.correzione ? ` — ${p.correzione}` : ''}`).join('\n') }, data => {
      const body = long(data.testo, DOC_BODY_CHARS);
      if (body.length < old.body.length / 2) bad('il documento corretto è vuoto o ha perso delle parti');
      return { title: str(data.titolo, DOC_TITLE_CHARS) || old.title, body };
    });
    const mine = untouched();
    tx(() => {
      if (x && mine) q.editDocument.run(x.title, x.body, id, i);
      save({ ...review, corretto: !!(x && mine), provato: true });
    });
    finished(id, author, 'Ha scritto un documento: una persona lo controlla');
    changed(id);
  }

  /** Livia writes one text from one skill and from the pieces she was given; it is saved as a draft, like the documents of the phases. */
  async function legalText(id, row, s, materials) {
    working(id, lawyer, `${s.id}.md`, 'Scrive un testo legale');
    const out = await llm.chat({ agentId: lawyer, step: 'legale_testi', office: id, json: true, vars: { scheda: skillText(s), richiesta: requestOf(id, row),
      materiali: materials.join('\n\n---\n\n') || 'Nessuno: usa la richiesta.', agenzia: settings.get('agency_details').trim() || 'Non indicati: ogni dato che serve è [DA COMPLETARE: …].' } });
    const body = fillClient(long(out.data.testo, DOC_BODY_CHARS), row).slice(0, DOC_BODY_CHARS);
    if (!body.trim()) bad('il testo è vuoto');
    q.addDocument.run(id, legalPhase(s.id), lawyer, str(fillClient(str(out.data.titolo, DOC_TITLE_CHARS), row), DOC_TITLE_CHARS) || s.titolo, body, now());
    finished(id, lawyer, 'Ha scritto un testo legale: una persona lo controlla');
    changed(id);
  }

  /** The end of the work: she reads the index, picks the texts and the pieces each one needs, then writes them one by one. */
  async function legalWork(id, row, m) {
    const quote = liveQuote(id);
    const pieces = new Map([
      ['procedura', { head: 'Procedura di lavoro, di Paolo', text: procedureText(m.procedure) }],
      ...(quote ? [['preventivo', { head: 'Preventivo accettato, di Giulio', text: quoteText(quote) }]] : []),
      ...q.documents.all(id).filter(d => d.phase < LEGAL_PHASE).map(d => [`documento-${d.phase + 1}`, { head: `«${d.title}», di ${nameOf(d.member_id)}`, text: d.body }]),
    ]);
    let { legal } = m;
    if (!legal) {
      working(id, lawyer, 'testi-legali.md', 'Valuta quali testi legali servono');
      const indice = [...pieces].map(([key, p]) => `- ${key}: ${p.head}. ${clip(p.text, 400)}`).join('\n');
      const out = await llm.chat({ agentId: lawyer, step: 'legale_analisi', office: id, json: true, vars: { richiesta: requestOf(id, row), indice, schede: skillsIndex() } });
      legal = checkAnalysis(out.data, [...pieces.keys()]) || bad('la risposta non dice quali testi servono');
      q.legal.run(JSON.stringify(legal), now(), id);
      changed(id);
    }
    for (const t of legal.testi) {
      const s = skillOf(t.skill);
      if (!s || documentRow(id, legalPhase(t.skill) + 1)) continue;   // written before a stop
      await legalText(id, row, s, t.materiali.filter(k => pieces.has(k)).map(k => `${pieces.get(k).head}:\n${pieces.get(k).text}`));
    }
  }

  const waitingText = n => n === 1 ? 'Un documento aspetta la tua approvazione: il cliente non lo vede ancora.' : `${n} documenti aspettano la tua approvazione: il cliente non li vede ancora.`;

  async function work(id) {
    let owner = 'paolo', phase = null, project = '', legal = false;
    try {
      q.work.run('running', null, now(), id);
      changed(id);
      const row = session(id), richiesta = requestOf(id, row), m = meetingOf(id), { procedure } = m;
      project = row.project;
      if (!procedure) bad('manca la procedura della riunione');
      const done = new Set(q.documents.all(id).map(d => d.phase)), vars = { richiesta, procedura: procedureText(procedure) };
      for (const [i, f] of procedure.fasi.entries()) {
        owner = experts.has(f.responsabile) ? f.responsabile : 'paolo'; phase = f;
        if (done.has(i)) { await quality(id, i, f, owner, vars); continue; }   // written before a stop: perhaps not checked yet
        emit(id, { hook_event_name: 'UserPromptSubmit', session_id: owner, prompt: `Fase ${i + 1}: ${f.titolo}`, office_activity: `Lavora alla fase «${clip(f.titolo, 60)}»` });
        working(id, owner, `fase-${i + 1}.md`, `Scrive il documento della fase «${clip(f.titolo, 60)}»`);
        const out = await llm.chat({ agentId: owner, step: 'lavoro', office: id, json: true,
          vars: { ...vars, fase: phaseText(f, i), documenti_precedenti: documentsText(q.documents.all(id).filter(d => d.phase < LEGAL_PHASE)) } });
        const body = long(out.data.testo, DOC_BODY_CHARS);
        if (!body) bad('il documento è vuoto');
        const title = str(out.data.titolo, DOC_TITLE_CHARS) || f.titolo;
        q.addDocument.run(id, i, owner, title, body, now());
        // The client sees this event: it says nothing about what the draft holds.
        finished(id, owner, 'Ha scritto un documento: una persona lo controlla');
        changed(id);
        await quality(id, i, f, owner, vars);
      }
      if (lawyer) { owner = lawyer; legal = true; await legalWork(id, row, m); }
      q.work.run('done', null, now(), id);
      changed(id);
      const waiting = draftsOf(id), doubts = doubtsOf(id);
      if (waiting) await notice(`${waiting === 1 ? '1 documento' : `${waiting} documenti`} da approvare per «${project}»`, [
        `Gli esperti hanno finito di scrivere per «${project}» (ufficio ${id}). ${waitingText(waiting)}`, '',
        ...(doubts.length ? ['Leggi con più attenzione: il controllo della squadra ha trovato problemi non corretti, o non è riuscito.', ...doubts.map(d => `- ${d.title}`), ''] : []),
        `Leggi, correggi se serve e approva dalla pagina di amministrazione: ${adminUrl}`,
      ]);
    } catch (err) {
      if (stoppedByPause(err)) {                                   // the work stays `running`: the same row that a restart resumes
        paused(id, owner); changed(id);
        return log.log(`[pipeline] ${id}: lavoro in pausa, gli agenti sono fermi`);
      }
      const why = reason(err);
      const text = stoppedByCap(err) ? why : clip(legal ? `Livia non è riuscita a scrivere i testi legali: ${why}` : phase ? `${nameOf(owner)} non è riuscito a scrivere il documento della fase «${phase.titolo}»: ${why}` : `Il lavoro non è partito: ${why}`, 2000);
      if (why === 'errore interno del server') log.error(`[pipeline] ${id}:`, err);
      log.error(`[pipeline] ${id}: ${text}`);
      let waiting = 0;
      try { q.work.run('error', text, now(), id); waiting = draftsOf(id); } catch (e) { log.error(`[pipeline] ${id}: stato non salvato:`, e.message); }
      paused(id, owner); changed(id);
      if (stoppedByCap(err)) return;
      await notice(`il lavoro per «${project || id}» si è fermato`, [text, '', ...(waiting ? [waitingText(waiting), ''] : []), `I documenti già scritti restano. Quando hai sistemato, apri ${adminUrl}, scegli l’ufficio e premi «Riprova».`]);
    }
  }

  // ---- What the server calls ----

  /** After openSession: the meeting starts in the background, or waits when today's meetings are used up. */
  function start(id) {
    const row = db.getSession(id);
    if (!row || runs.has(id) || q.meeting.get(id)) return Promise.resolve(false);
    const t = now(), cap = settings.get('meetings_per_day');
    const waiting = q.meetingsSince.get(t - DAY).n >= cap;
    q.newMeeting.run(id, waiting ? 'waiting' : 'pending', t, t);
    if (!waiting && agentsPaused()) return Promise.resolve(false);  // saved as pending: it starts with resumeAfterPause
    if (!waiting) return launch(id, meeting);
    log.log(`[pipeline] ${id}: limite di ${cap} riunioni al giorno raggiunto, la riunione aspetta`);
    return notice(`riunione in attesa per «${row.project}»`, [
      `Nelle ultime 24 ore sono partite ${cap} riunioni automatiche: è il limite delle impostazioni.`,
      `La riunione per «${row.project}» (ufficio ${id}) aspetta il tuo via: apri ${adminUrl}, scegli l’ufficio e premi «Riprova».`,
    ]).then(() => false);
  }

  const depositIn = id => q.payments.all(id).some(p => p.kind === 'deposit' && p.status === 'paid');

  /** From the admin: continues the stopped meeting (or starts one that waits), or the stopped work, or starts the work of a paid deposit. Throws when there is nothing to do. */
  function retry(id) {
    session(id);
    if (runs.has(id)) throw new PipelineError(409, 'La squadra sta già lavorando a questo ufficio: aspetta che finisca.');
    if (agentsPaused()) throw new PipelineError(409, 'Gli agenti sono fermi: premi «Riaccendi» in alto, poi riprova.');
    const m = q.meeting.get(id);
    if (!m) { const t = now(); q.newMeeting.run(id, 'pending', t, t); return launch(id, meeting); }
    if (m.status !== 'done') return launch(id, meeting);
    if (m.work_status === 'error' || m.work_status === 'running') return launch(id, work);
    // The deposit is in but nothing started: it was paid on a replaced quote, or the server stopped at that moment.
    if (m.work_status === 'idle' && depositIn(id)) return depositPaid(id);
    throw new PipelineError(409, 'Non c’è niente da riprovare: la riunione è finita e il lavoro non è fermo.');
  }

  /** At start: the runs a restart cut short continue from their last saved step, one office after the other. -> how many. */
  function resume() {
    if (agentsPaused()) { log.log('[pipeline] gli agenti sono fermi: niente riparte finché l’amministratore non li riaccende'); return 0; }
    const n = q.unfinished.all().filter(r => !runs.has(r.session_id)).length;
    if (n) { log.log(`[pipeline] riprendo ${n} lavori rimasti a metà`); resumeAfterPause(); }
    return n;
  }

  let resuming = null, resumed = new Set();
  /**
   * The admin restarts the agents, or the server starts: what was held back goes on, one office after the other. Those are the rows
   * still pending or running; a meeting or a work that stopped with an error, or that waits for the admin, stays so.
   * -> a promise for the end of the queue; it never rejects.
   */
  function resumeAfterPause() {
    resumed = new Set();                                           // after a second pause every office gets its turn again
    resuming ??= (async () => {
      while (!agentsPaused()) {
        const next = q.unfinished.all().find(r => !runs.has(r.session_id) && !resumed.has(r.session_id));
        if (!next) break;
        resumed.add(next.session_id);
        await launch(next.session_id, next.status === 'done' ? work : meeting);
      }
    })().catch(err => log.error('[pipeline] ripresa dopo la pausa non riuscita:', err.message)).finally(() => { resuming = null; });
    return resuming;
  }

  // The admin's edits: { voci?, tempi?, note? }; what is left out stays as in `base`.
  function edited(edits, base) {
    if (!isObject(edits)) bad('Il corpo deve essere un oggetto con voci, tempi e note.');
    for (const k of Object.keys(edits)) if (!['voci', 'tempi', 'note'].includes(k)) bad(`Campo non previsto: ${k.slice(0, 30)}.`);
    return checkQuote({ voci: edits.voci ?? base.voci, tempi: 'tempi' in edits ? edits.tempi : base.tempi, note: 'note' in edits ? edits.note : base.note }, settings.get('vat_percent'));
  }

  async function quoteSent(id, quote, revised) {
    const row = session(id);
    advance(id, 'quote');
    finished(id, 'giulio', revised ? `Nuova versione del preventivo inviata (n. ${quote.version})` : 'Preventivo inviato al cliente');
    changed(id);
    await send(quoteMail({ to: row.email, name: row.client_name, project: row.project, quote, revised }), 'mail del preventivo');
    return view(id);
  }

  /** The draft goes to the client, with the admin's edits if any. -> the admin view. */
  async function approveQuote(id, edits) {
    session(id);
    const draft = quotesOf(id)[0];
    if (draft?.status !== 'draft') throw new PipelineError(409, 'Non c’è un preventivo in bozza da approvare.');
    const changes = isObject(edits) && !Object.keys(edits).length ? undefined : edits;
    const x = changes === undefined ? null : edited(changes, draft), t = now();
    tx(() => {
      if (x) q.editQuote.run(JSON.stringify(x.voci), x.net_cents, x.vat_percent, x.vat_cents, x.total_cents, x.deposit_cents, x.tempi, x.note, draft.id);
      q.sendQuote.run(t, t + QUOTE_VALID_MS, draft.id);
    });
    return quoteSent(id, quotesOf(id)[0], false);
  }

  /** A new version goes to the client; the draft or sent one before it becomes superseded. */
  async function reviseQuote(id, edits) {
    session(id);
    const all = quotesOf(id), last = all[0];
    if (!last) throw new PipelineError(409, 'Non c’è ancora un preventivo: aspetta la riunione o premi «Riprova».');
    if (all.some(x => x.status === 'accepted')) throw new PipelineError(409, 'Il cliente ha già accettato il preventivo: non si può più cambiare.');
    if (last.status === 'superseded') throw new PipelineError(409, 'La squadra sta rifacendo il preventivo: aspetta che finisca, o premi «Riprova» se si è fermata.');
    const x = edited(edits, last), t = now();
    tx(() => {
      q.supersede.run(id);
      q.addQuote.run(id, last.version + 1, 'sent', JSON.stringify(x.voci), x.net_cents, x.vat_percent, x.vat_cents, x.total_cents, x.deposit_cents, x.tempi, x.note, t + QUOTE_VALID_MS, t, t, null);
    });
    return quoteSent(id, quotesOf(id)[0], true);
  }

  // ---- The team's questions for the client ----

  /** The admin sends the questions, corrected or with some taken out: { questions: [{ id, text }] }. -> the admin view. */
  async function sendTeamQuestions(id, list) {
    const row = session(id), waiting = q.teamQuestions.all(id).filter(x => !x.sent_at);
    if (!waiting.length) throw new PipelineError(409, 'Non ci sono domande da mandare.');
    if (!answersOpen(row)) throw new PipelineError(409, 'Il lavoro è finito: le domande non servono più.');
    if (!Array.isArray(list) || !list.length || list.length > MAX_TEAM_QUESTIONS) bad('Lascia almeno una domanda.');
    const seen = new Set(), picked = list.map(x => {
      const text = typeof x?.text === 'string' ? x.text.replace(/\s+/g, ' ').trim() : '';
      if (!waiting.some(w => w.id === x?.id) || seen.has(x.id)) throw new PipelineError(409, 'Le domande sono cambiate: riapri l’ufficio.');
      seen.add(x.id);
      if (!text) bad('Una domanda è vuota: scrivila o toglila.');
      if (text.length > TEAM_QUESTION_CHARS) bad(`Una domanda è troppo lunga (massimo ${TEAM_QUESTION_CHARS} caratteri).`);
      return { id: x.id, text };
    });
    const t = now();
    tx(() => { for (const x of picked) q.sendTeamQuestion.run(x.text, t, x.id, id); q.dropTeamQuestions.run(id); });
    // While a run is going on Paolo may be writing: then his robot goes on with that.
    if (!runs.has(id)) emit(id, { hook_event_name: 'Notification', session_id: 'paolo', notification_type: 'idle_prompt', office_activity: 'Aspetta le tue risposte' });
    changed(id);
    await send(teamQuestionsMail({ to: row.email, name: row.client_name, project: row.project, questions: picked.map(x => x.text) }), 'mail con le domande della squadra');
    return view(id);
  }

  /** While the work is not delivered, an answer can still help. */
  const answersOpen = row => STAGES.indexOf(row.stage) < STAGES.indexOf('done');

  /** The client's answers: [{ id, text }], one or more of the open questions; each is answered once. -> the client view. */
  async function answerTeam(id, list) {
    const row = session(id);
    if (!answersOpen(row)) throw new PipelineError(409, 'Il lavoro è già consegnato. Per altro scrivici a info@inkarma.it.');
    if (!Array.isArray(list) || !list.length || list.length > MAX_TEAM_QUESTIONS) bad('Scrivi almeno una risposta.');
    const all = q.teamQuestions.all(id), picked = new Map();
    for (const x of list) {
      const asked = all.find(y => y.id === x?.id && y.sent_at), text = typeof x?.text === 'string' ? x.text.trim() : '';
      if (!asked) throw new PipelineError(404, 'Questa domanda non c’è più: ricarica la pagina.');
      if (asked.answer) throw new PipelineError(409, 'Hai già risposto a questa domanda. Se vuoi correggere, premi «Parla con una persona».');
      if (!text) bad('Scrivi la tua risposta.');
      if (text.length > ANSWER_CHARS) bad(`La risposta è troppo lunga (massimo ${ANSWER_CHARS} caratteri).`);
      picked.set(x.id, { question: asked.question, text });
    }
    const t = now();
    tx(() => { for (const [n, x] of picked) q.answerTeamQuestion.run(x.text, t, n, id); });
    if (!runs.has(id)) finished(id, 'paolo', 'Ha ricevuto le tue risposte');
    changed(id);
    const draft = quotesOf(id)[0]?.status === 'draft';
    await notice(`il cliente ha risposto alla squadra su «${row.project}»`, [
      `Risposte per «${row.project}» (ufficio ${id}):`, '', ...[...picked.values()].flatMap(x => [x.question, `Risposta: ${x.text}`, '']),
      draft ? `Il preventivo è ancora in bozza. Se le risposte cambiano il lavoro, premi «Rifai il preventivo con le risposte»: ${adminUrl}`
        : `Gli esperti le leggono da ora in poi. Se cambiano il preventivo già inviato, manda una nuova versione: ${adminUrl}`,
    ]);
    return publicView(id);
  }

  /** The client answered after Paolo read the request: the draft quote does not know it yet. */
  const answersNew = (id, m, draft) => draft?.status === 'draft' && q.teamQuestions.all(id).some(x => x.answered_at >= (m?.procedure?.letto ?? draft.created_at));

  /** The draft quote was written before the client's answers: Paolo and Giulio write procedure and quote again. It costs two answers of the model. */
  function redoQuote(id) {
    session(id);
    if (runs.has(id)) throw new PipelineError(409, 'La squadra sta già lavorando a questo ufficio: aspetta che finisca.');
    if (agentsPaused()) throw new PipelineError(409, 'Gli agenti sono fermi: premi «Riaccendi» in alto, poi riprova.');
    const draft = quotesOf(id)[0];
    if (draft?.status !== 'draft') throw new PipelineError(409, 'Si può rifare solo un preventivo in bozza.');
    if (!answersNew(id, meetingOf(id), draft)) throw new PipelineError(409, 'Non ci sono risposte nuove del cliente: il preventivo resterebbe uguale.');
    const t = now();
    tx(() => { q.supersede.run(id); q.procedure.run(null, t, id); q.status.run('pending', null, t, id); });
    return launch(id, meeting);
  }

  /** Document n of the office while it is still a draft; throws when it does not exist or is already approved. */
  function draftDocument(id, n) {
    session(id);
    const d = documentRow(id, n);
    if (!d) throw new PipelineError(404, 'Documento non trovato.');
    if (d.status !== 'draft') throw new PipelineError(409, 'Questo documento è già approvato: il cliente lo vede e non si può più cambiare.');
    return d;
  }
  // `rev` says which text the editor was opened with. When someone corrected the draft meanwhile, nothing is written: an
  // old page must not put its old text over the correction, and an approval could never be repaired.
  function editsOf(edits, d) {
    if (!isObject(edits) || !('rev' in edits)) return checkDocument(edits, d);
    const { rev, ...rest } = edits;
    if (rev !== revOf(d)) throw new PipelineError(409, 'Qualcuno ha corretto questo documento dopo che l’hai aperto, e non ho salvato niente. Se ti servono, copia le tue modifiche, poi riapri il documento.');
    return checkDocument(rest, d);
  }
  /** The admin's corrections, saved without approving: the client sees nothing, the next phases read them. -> the admin view. */
  function saveDocument(id, n, edits) {
    const d = draftDocument(id, n), x = editsOf(edits, d);
    q.editDocument.run(x.title, x.body, id, d.phase);
    return view(id);
  }
  /** The draft reaches the client's office, with the admin's corrections if any. -> the admin view. */
  function approveDocument(id, n, edits = {}) {
    const d = draftDocument(id, n), x = editsOf(edits, d), gaps = gapsIn(`${x.title}\n${x.body}`);
    if (gaps) bad(`Nel testo ${gaps === 1 ? 'manca ancora un dato' : `mancano ancora ${gaps} dati`}: cerca «[DA COMPLETARE», scrivi il dato o togli la frase, poi approva.`);
    q.approveDocument.run(x.title, x.body, now(), id, d.phase);
    delivered(id, d.member_id, x.title);
    changed(id);
    return view(id);
  }

  /** «Fatto» on a change the client asked for: it leaves «Oggi» without a new version of the quote. */
  function changeHandled(id, questionId, done) {
    if (!q.handled.run(done ? now() : null, questionId, id).changes) throw new PipelineError(404, 'Richiesta di modifica non trovata.');
  }

  const asking = new Set();
  /**
   * The client's question on the quote: Giulio answers; a request for changes goes to the admin. When the agents are
   * stopped or the office is at its spending cap, waiting would not help: the question is saved with no answer, and a
   * person answers it by mail.
   */
  async function ask(id, question) {
    const row = session(id);
    const text = typeof question === 'string' ? question.trim() : '';
    if (!text) bad('Scrivi la tua domanda.');
    if (text.length > QUESTION_CHARS) bad(`La domanda è troppo lunga (massimo ${QUESTION_CHARS} caratteri).`);
    const live = liveQuote(id);
    if (!live) throw new PipelineError(409, 'Il preventivo non è ancora pronto: potrai fare domande quando arriva.');
    const before = q.questionsOf.all(live.id);
    if (before.length >= MAX_QUESTIONS) throw new PipelineError(429, `Hai già fatto ${MAX_QUESTIONS} domande su questo preventivo. Per altro scrivici a info@inkarma.it.`);
    if (asking.has(id)) throw new PipelineError(429, 'Giulio sta ancora rispondendo alla domanda di prima: aspetta un attimo.');
    asking.add(id);
    try {
      emit(id, { hook_event_name: 'UserPromptSubmit', session_id: 'giulio', prompt: 'Una domanda del cliente sul preventivo', office_activity: 'Legge la domanda del cliente' });
      let answer = '', wants = false, toPerson = false;
      try {
        const { procedure } = meetingOf(id) || {};
        const out = await llm.chat({ agentId: 'giulio', step: 'risposta', office: id, json: true, vars: { richiesta: requestOf(id, row), procedura: procedure ? procedureText(procedure) : 'non disponibile',
          preventivo: quoteText(live), domande_precedenti: questionsText(before), domanda: text } });
        answer = long(out.data.risposta, 3000);
        wants = out.data.chiede_modifiche === true || out.data.chiede_modifiche === 'true';
      } catch (err) { toPerson = stoppedByPause(err) || stoppedByCap(err); log.error(`[pipeline] ${id}: risposta di Giulio non riuscita:`, err.message); }
      if (toPerson) {
        const at = now();
        tx(() => { q.addQuestion.run(id, live.id, text, null, 0, at); contacts?.addQuestion(id, text); });
        finished(id, 'giulio', 'Ha passato la domanda a una persona');
        changed(id);
        await notice(`rispondi a una domanda del cliente su «${row.project}»`, [
          `Il cliente ha fatto una domanda sul preventivo n. ${live.version} (ufficio ${id}). Giulio non può rispondere: ${agentsPaused() ? 'gli agenti sono fermi' : 'l’ufficio è al tetto di spesa'}.`, '',
          text, '', `Il cliente legge che gli risponde una persona, via email: ${row.email}`,
          `Quando hai risposto, premi «Fatto» in ${adminUrl}, scheda «Richieste».`,
        ]);
        return { question: text, answer: null, at, questionsLeft: MAX_QUESTIONS - before.length - 1 };
      }
      if (!answer) { paused(id, 'giulio'); throw new PipelineError(502, 'Giulio non riesce a rispondere in questo momento: riprova tra qualche minuto.'); }
      const at = now();
      q.addQuestion.run(id, live.id, text, answer, wants ? 1 : 0, at);
      finished(id, 'giulio', 'Ha risposto alla domanda del cliente');
      changed(id);
      if (wants) await notice(`il cliente chiede modifiche al preventivo di «${row.project}»`, [
        `Domanda del cliente (ufficio ${id}, preventivo n. ${live.version}):`, text, '', 'Risposta di Giulio:', answer, '',
        `Se serve, manda una nuova versione dalla pagina di amministrazione: ${adminUrl}`,
        'Se non serve, rispondi al cliente e premi «Fatto» accanto alla sua domanda.',
      ]);
      return { question: text, answer, at, questionsLeft: MAX_QUESTIONS - before.length - 1 };
    } finally { asking.delete(id); }
  }

  /**
   * Called (by package C) once the deposit is recorded as paid. Stage -> working, mails to the client and the admin,
   * then one document per phase in the background. Throws only when the work cannot start; never runs twice.
   * -> the promise of the background run (it never rejects), or false when the work had already started.
   */
  function depositPaid(id, payment = {}) {
    const row = session(id), m = meetingOf(id);
    if (!m?.procedure) throw new PipelineError(409, 'Manca la procedura della riunione: il lavoro non può partire.');
    if (m.work_status !== 'idle') return Promise.resolve(false);
    q.accept.run(id);                                              // in case the deposit came another way than package C
    q.work.run('running', null, now(), id);
    advance(id, 'working'); changed(id);
    const quote = liveQuote(id);
    const paid = q.payments.all(id).find(p => p.kind === 'deposit' && p.status === 'paid');
    const amount = Number.isSafeInteger(payment?.amount_cents) ? payment.amount_cents : paid?.amount_cents ?? quote?.deposit_cents;
    const mails = () => Promise.all([
      send(depositMail({ to: row.email, name: row.client_name, project: row.project, amountCents: amount }), 'conferma dell’acconto'),
      notice(`acconto ricevuto per «${row.project}»: compiti per gli agenti esterni`, [
        `Il cliente ha pagato l’acconto${amount ? ` di ${euro(amount)}` : ''} per «${row.project}» (ufficio ${id}).`,
        'Ora gli esperti scrivono il documento di ogni fase. Il cliente li vede solo dopo che li hai approvati. Il codice lo fanno gli agenti esterni:', '',
        ...m.procedure.fasi.map(phaseText), '',
        `Per collegare un agente esterno, crea un token dell’orchestratore per questo ufficio dalla pagina ${adminUrl}`,
        `e usalo con l’indirizzo ${cfg.publicUrl}/api/s/${id}/hook. Per sicurezza il token non è in questa mail.`,
      ]),
    ]);
    // The deposit can arrive while the last run still sends its mail: the work then starts right after that run.
    const go = () => launch(id, async () => { await mails(); await work(id); }) || runs.get(id).then(go);
    return go();
  }

  // ---- What the admin and the client read ----

  const contributionOut = c => ({ member: who(c.member), attivita: c.attivita, rischi: c.rischi, domande: c.domande });
  /** Every objection with Paolo's decision; `decisione` is null while he has not decided, or when he left it out. */
  const objectionsOut = m => objectionsOf(m.contributions).map(({ da, a, ...o }) => {
    const x = m.decisions?.decisioni.find(y => y.n === o.n);
    return { ...o, da: who(da), a: who(a), decisione: x ? { esito: x.esito, testo: x.decisione, motivo: x.motivo, per_cliente: x.per_cliente } : null };
  });
  const quoteOut = x => ({ id: x.id, version: x.version, status: x.status, voci: x.voci, net_cents: x.net_cents, vat_percent: x.vat_percent, vat_cents: x.vat_cents,
    total_cents: x.total_cents, deposit_cents: x.deposit_cents, tempi: x.tempi || '', note: x.note || '', valid_until: x.valid_until, created_at: x.created_at, sent_at: x.sent_at });
  // The number of a document is its phase, from 1: it stays the same in whatever order the documents are approved.
  const documentRow = (id, n) => Number.isSafeInteger(n) ? q.documents.all(id).find(d => d.phase === n - 1) : undefined;
  const revOf = d => createHash('sha256').update(JSON.stringify([d.title, d.body])).digest('hex').slice(0, 16);
  const reviewOut = d => { const r = reviewOf(d); return r && { by: who(r.da), esito: r.esito, problemi: r.problemi, corretto: r.corretto }; };
  /** Where each phase is, from what is saved: todo, doing, check (written, not approved yet) or done. null before the work starts. */
  function phaseStates(m, documents) {
    if (!m?.procedure || m.work_status === 'idle') return null;
    const of = i => documents.find(d => d.phase === i), next = m.procedure.fasi.findIndex((_, i) => !of(i));
    return m.procedure.fasi.map((_, i) => of(i) ? (of(i).status === 'approved' ? 'done' : 'check') : i === next && m.work_status === 'running' ? 'doing' : 'todo');
  }
  const documentsOut = id => q.documents.all(id).map(d => ({ n: d.phase + 1, title: d.title, member: who(d.member_id), status: d.status, at: d.created_at, approved_at: d.approved_at, rev: revOf(d), legal: d.phase >= LEGAL_PHASE, gaps: d.status === 'draft' ? gapsIn(`${d.title}\n${d.body}`) : 0 }));
  const publicDocumentOut = d => ({ n: d.phase + 1, title: d.title, member: who(d.member_id), at: d.approved_at, legal: d.phase >= LEGAL_PHASE });
  const termsOf = id => documentRow(id, legalPhase('condizioni') + 1);

  /** Everything about one office, for the admin. null when there is no such office. */
  function view(id) {
    const row = db.getSession(id); if (!row) return null;
    const m = meetingOf(id), states = phaseStates(m, q.documents.all(id));
    return {
      session: { id: row.id, created_at: row.created_at, client_name: row.client_name, company: row.company, email: row.email, project: row.project, stage: row.stage, brief: row.brief, set_aside_at: row.set_aside_at },
      meeting: m && { status: m.status, error: m.error, attendees: m.attendees.map(a => ({ ...who(a), role: members.get(a)?.role || '' })), agenda: m.agenda,
        contributions: m.contributions.map(contributionOut), objections: objectionsOut(m), decided: !!m.decisions || !!m.procedure,
        procedure: m.procedure && { fasi: m.procedure.fasi.map((f, i) => ({ ...f, responsabile: who(f.responsabile), ...(states && { stato: states[i] }) })), tempi: m.procedure.tempi } },
      quotes: quotesOf(id).map(x => ({ ...quoteOut(x), fuori: x.fuori })),
      hours: hoursCheck(m?.procedure, quotesOf(id)[0]),
      teamQuestions: q.teamQuestions.all(id), answersNew: answersNew(id, m, quotesOf(id)[0]),
      cost: usage ? usage.ofOffice(id) : null,
      budget: budget ? budget.of(id) : null,
      agents_paused: agentsPaused(),
      questions: q.questions.all(id).map(x => ({ id: x.id, quote_version: x.quote_version, question: x.question, answer: x.answer, wants_change: !!x.wants_change, handled: !!x.handled_at, at: x.created_at })),
      payments: q.payments.all(id),
      documents: documentsOut(id),
      // Which legal texts Livia chose and why, and what she could not settle by herself.
      legal: m?.legal ? { testi: m.legal.testi.map(t => ({ titolo: skillOf(t.skill)?.titolo || t.skill, perche: t.perche })), mancano: m.legal.mancano, verificare: m.legal.verificare } : null,
      terms: termsOf(id)?.status || null,
      work: { status: m?.work_status || 'idle', error: m?.work_error || null },
    };
  }

  /** What the client's page shows: no email, no errors, no hours, never a draft (of the documents, only how many a person is checking). */
  function publicView(id) {
    const row = db.getSession(id); if (!row) return null;
    const m = meetingOf(id), live = liveQuote(id), payments = q.payments.all(id), documents = q.documents.all(id), states = phaseStates(m, documents);
    const paid = kind => payments.some(p => p.kind === kind && p.status === 'paid') ? 'paid' : 'none';
    const pay = { deposit: paid('deposit'), balance: paid('balance') };
    // canPay says exactly what POST /pay accepts (server/payments.js): an expired quote cannot be paid online.
    const expired = live?.status === 'sent' && !!live.valid_until && live.valid_until < now();
    return {
      stage: row.stage,
      meeting: m && { status: m.status === 'running' || m.status === 'done' ? m.status : 'pending',
        attendees: m.attendees.map(a => ({ ...who(a), role: members.get(a)?.role || '' })), agenda: m.agenda,
        procedure: m.procedure && { fasi: m.procedure.fasi.map((f, i) => ({ titolo: f.titolo, responsabile: who(f.responsabile), attivita: f.attivita, consegna: f.consegna, ...(states && { stato: states[i] }) })), tempi: m.procedure.tempi } },
      quote: live && { version: live.version, status: live.status, voci: live.voci.map(v => ({ descrizione: v.descrizione, importo_cents: v.importo_cents })),
        net_cents: live.net_cents, vat_percent: live.vat_percent, vat_cents: live.vat_cents, total_cents: live.total_cents, deposit_cents: live.deposit_cents,
        balance_cents: live.total_cents - live.deposit_cents, tempi: live.tempi || '', note: live.note || '', valid_until: live.valid_until, expired },
      // What Paolo decided, in the words for the client: only with a quote, so a person has read it first.
      decisions: live && m?.decisions ? m.decisions.decisioni.map(x => x.per_cliente).filter(Boolean) : [],
      teamQuestions: q.teamQuestions.all(id).filter(x => x.sent_at).map(x => ({ id: x.id, question: x.question, answer: x.answer })),
      canAnswer: answersOpen(row),
      questions: q.questions.all(id).map(x => ({ question: x.question, answer: x.answer, at: x.created_at })),
      questionsLeft: live ? Math.max(0, MAX_QUESTIONS - q.questionsOf.all(live.id).length) : 0,
      documents: documents.filter(d => d.status === 'approved').map(publicDocumentOut),
      terms: live && termsOf(id)?.status === 'approved' ? legalPhase('condizioni') + 1 : null,
      documentsWaiting: documents.filter(d => d.status !== 'approved').length,
      payments: pay,
      canPay: { deposit: live?.status === 'sent' && row.stage === 'quote' && pay.deposit === 'none' && !expired,
        balance: row.stage === 'done' && live?.status === 'accepted' && pay.deposit === 'paid' && pay.balance === 'none',
        // Online needs both keys: without the webhook secret a payment would never be confirmed.
        online: !!(cfg.stripe?.secretKey && cfg.stripe?.webhookSecret) },
    };
  }

  /** Document n for the admin, draft or approved -> { n, title, body, member, status, at, approved_at, rev }, or null. */
  function document(id, n) {
    const d = documentRow(id, n);
    return d ? { n, title: d.title, body: d.body, member: who(d.member_id), status: d.status, at: d.created_at, approved_at: d.approved_at, rev: revOf(d), review: reviewOut(d) } : null;
  }
  /** Document n for the client -> { n, title, body, member, at }, or null. A draft is null too, like a number that does not exist. */
  function publicDocument(id, n) {
    const d = documentRow(id, n);
    return d?.status === 'approved' ? { ...publicDocumentOut(d), body: d.body } : null;
  }

  return { start, retry, resume, resumeAfterPause, approveQuote, reviseQuote, redoQuote, sendTeamQuestions, answerTeam, saveDocument, approveDocument, ask, changeHandled, depositPaid, view, publicView, document, publicDocument, changed, running: id => runs.get(id) || null, busy: id => runs.has(id) || asking.has(id) };
}
