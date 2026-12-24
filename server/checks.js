// What the model and the admin send, checked and cut to size before it is saved. Every refusal is an Italian sentence: the
// admin reads it on the page, and an agent reads it as the answer of its tool and can correct itself.
import { clip, isObject } from './lib.js';
import { euro } from './mailer.js';

export class PipelineError extends Error {
  constructor(status, message) { super(message); this.name = 'PipelineError'; this.status = status; }
}

export const DOC_TITLE_CHARS = 200, DOC_BODY_CHARS = 20000;   // the same limits as the documents table
const PAGE_CHARS = 60_000;
const MIN_TOTAL = 100_00, MAX_TOTAL = 200_000_00;            // euro cents
const MAX_ITEMS = 30, MAX_PROBLEMS = 5;                      // MAX_PROBLEMS: of one check
export const MAX_TEAM_QUESTIONS = 3, TEAM_QUESTION_CHARS = 300;

export const str = (v, n) => typeof v === 'string' ? clip(v, n) : '';
// The model sometimes escapes its JSON twice: the text then has a literal backslash + n and no real line break.
const unescapeBreaks = v => /[\r\n]/.test(v) || !v.includes('\\n') ? v : v.replace(/\\r\\n|\\n/g, '\n').replace(/\\t/g, ' ');
export const long = (v, n) => typeof v === 'string' ? unescapeBreaks(v).trim().slice(0, n) : '';
export const strings = (v, max, n) => Array.isArray(v) ? v.map(x => str(x, n)).filter(Boolean).slice(0, max) : [];
/** A whole number of hours in [min, max], or null. "6" and 6.4 count as 6. */
export const hours = (v, min, max) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : typeof v === 'string' && /^\s*\d{1,5}\s*$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
};
export const bad = msg => { throw new PipelineError(400, msg); };

/** One expert's estimate -> { attivita, rischi, domande }; throws when nothing usable is left. */
export function checkContribution(d) {
  const attivita = (Array.isArray(d?.attivita) ? d.attivita : []).filter(isObject)
    .map(a => ({ titolo: str(a.titolo, 200), ore: hours(a.ore, 1, 200) })).filter(a => a.titolo && a.ore !== null).slice(0, 8);
  if (!attivita.length) bad('Servono attività valide, ognuna con un titolo e le ore (un numero intero da 1 a 200).');
  return { attivita, rischi: strings(d.rischi, 8, 300), domande: strings(d.domande, 8, 300) };
}

// The client never reads about hours, money or the quote in a decision: such a sentence stays with the admin.
export const INTERNAL = /€|\beuro\b|\bore\b|\d\s*(?:h|or[ae])\b|\bcost(?!ru|ant)|prezz|scont|tariff|budget|preventiv/i;
/** A sentence for the client, or '' when it talks about our own business. */
export const forClient = v => { const s = str(v, 300); return INTERNAL.test(s) ? '' : s; };

/** How Nina closes the meeting -> { sintesi, decisioni, domande }: what the team agreed, and the questions for the client. */
export function checkClosing(d) {
  const sintesi = long(d?.sintesi, 2000);
  if (!sintesi) bad('Manca la sintesi della riunione.');
  const decisioni = (Array.isArray(d.decisioni) ? d.decisioni : []).filter(isObject)
    .map(x => ({ punto: str(x.punto, 300), decisione: str(x.decisione, 400), motivo: str(x.motivo, 400), per_cliente: forClient(x.per_cliente) }))
    .filter(x => x.punto && x.decisione).slice(0, 8);
  return { sintesi, decisioni, domande: [...new Set(strings(d.domande_cliente, MAX_TEAM_QUESTIONS, TEAM_QUESTION_CHARS))] };
}

/** Our hours and amounts: never in a text that reaches the client as it is. Narrower than INTERNAL: a site may have a page of prices. */
export const SAID_INSIDE = /€|\d\s*(?:euro|h|or[ae])\b/i;

/** The check of a document -> { esito, problemi }. A problem counts more than an "ok" beside it; neither one is not an answer. */
export function checkReview(d) {
  const problemi = (Array.isArray(d?.problemi) ? d.problemi : []).filter(isObject)
    .map(p => ({ punto: str(p.punto, 400), correzione: str(p.correzione, 400) })).filter(p => p.punto).slice(0, MAX_PROBLEMS);
  if (!problemi.length && d?.esito !== 'ok') bad('il controllo non dice se il documento va bene');
  return { esito: problemi.length ? 'da_correggere' : 'ok', problemi };
}

/**
 * Paolo's plan -> { fasi, tempi }. `owners` are who can own a piece of work. `dopo` holds the numbers of the pieces that must
 * be approved before: only earlier ones, so the work can never wait for itself.
 */
export function checkProcedure(d, owners) {
  const fasi = (Array.isArray(d?.fasi) ? d.fasi : []).filter(isObject).map((f, i) => {
    const responsabile = typeof f.responsabile === 'string' ? f.responsabile.trim().toLowerCase() : '';
    if (!owners.has(responsabile)) bad(`Fase ${i + 1}: «${str(f.responsabile, 40)}» non può esserne il responsabile. Scegli tra: ${[...owners.keys()].join(', ')}.`);
    const out = { titolo: str(f.titolo, 200), responsabile, attivita: str(f.attivita, 1000), consegna: str(f.consegna, 500), ore: hours(f.ore, 0, 2000) ?? 0,
      dopo: [...new Set((Array.isArray(f.dopo) ? f.dopo : []).map(n => hours(n, 1, i)).filter(n => n !== null))] };
    for (const [k, what] of [['titolo', 'il titolo'], ['attivita', 'che cosa si fa'], ['consegna', 'quando è fatta']]) {
      if (!out[k]) bad(`Fase ${i + 1}: manca ${what}.`);
      if (SAID_INSIDE.test(out[k])) bad(`Fase ${i + 1}: ${what} lo legge il cliente, togli ore e importi. Le ore vanno solo nel campo «ore».`);
    }
    return out;
  });
  if (!fasi.length) bad('Il piano non contiene fasi.');
  if (fasi.length > 10) bad('Il piano ha troppe fasi: al massimo 10.');
  if (SAID_INSIDE.test(str(d.tempi, 300))) bad('La durata la legge il cliente: scrivila in giorni o settimane, non in ore.');
  return { fasi, tempi: str(d.tempi, 300) };
}

/** A piece of work ready to be checked -> { kind, title, summary, body }. */
export function checkDraft(d) {
  const kind = d?.formato === 'pagina' ? 'pagina' : 'testo', title = str(d?.titolo, DOC_TITLE_CHARS), summary = str(d?.riassunto, 600);
  const body = typeof d?.contenuto === 'string' ? unescapeBreaks(d.contenuto).trim() : '';
  if (!title || !summary || !body) bad('Servono titolo, riassunto e contenuto.');
  if (INTERNAL.test(summary)) bad('Il riassunto lo legge il cliente: togli ore, prezzi e costi.');
  const max = kind === 'pagina' ? PAGE_CHARS : DOC_BODY_CHARS;
  if (body.length > max) bad(`Il contenuto è troppo lungo: al massimo ${max} caratteri.`);
  if (kind === 'pagina') {
    if (!/<body[\s>]/i.test(body) || !/<\/html>\s*$/i.test(body)) bad('Una pagina è un documento HTML completo, da <!doctype html> a </html>.');
    // The frame that shows it would block these anyway: better to say it now than to show a broken page.
    if (/<script|<iframe|\son[a-z]+\s*=|(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\/|@import|url\(\s*["']?\s*(?:https?:)?\/\//i.test(body)) bad('La pagina deve stare in un file solo: niente script, riquadri, immagini, caratteri o collegamenti presi da fuori. Disegna con HTML, CSS e SVG.');
  }
  return { kind, title, summary, body };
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
