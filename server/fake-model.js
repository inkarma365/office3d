// A model for the tests: it sees which step it is asked for and answers as the agents would, with the tool that ends the
// step or, for the few steps without tools, with JSON. Not used by the server.
const FINISH = { chiudi_riunione: 'riunione', consegna_stima: 'stima', consegna_piano: 'piano', consegna_preventivo: 'preventivo', consegna_bozza: 'lavoro', consegna_controllo: 'controllo', rispondi_al_cliente: 'cliente' };
const WORDS = [['domanda sul preventivo', 'risposta'], ['decidi quali testi legali servono', 'legale_analisi'], ['Scrivi un testo legale', 'legale_testi']];

/** An answer that uses another tool than the one that ends the step. */
export const tool = (name, args = {}) => ({ tool: name, args });
export const used = (body, name) => body.messages.some(m => m.tool_calls?.some(c => c.function.name === name));
export const PAGE = (words = 'Benvenuti') => `<!doctype html><html lang="it"><head><title>Home</title></head><body><h1>${words}</h1></body></html>`;

export const ANSWERS = {
  riunione: ({ body }) => used(body, 'convoca')
    ? { sintesi: 'Un sito semplice: Marta disegna, Luca costruisce.', decisioni: [], domande_cliente: [] }
    : tool('convoca', { esperti: [{ id: 'marta', compito: 'Il disegno delle pagine' }, { id: 'luca', compito: 'La costruzione del sito' }], ordine_del_giorno: ['Pagine del sito', 'Tempi'] }),
  stima: () => ({ attivita: [{ titolo: 'Analisi', ore: 4 }], rischi: ['Contenuti in ritardo'], domande: [] }),
  piano: () => ({ fasi: [{ titolo: 'Design', responsabile: 'marta', attivita: 'Bozze', consegna: 'Mockup', ore: 10, dopo: [] },
    { titolo: 'Sviluppo', responsabile: 'luca', attivita: 'Pagine', consegna: 'Sito online', ore: 20, dopo: [1] }], tempi: '4 settimane' }),
  preventivo: () => ({ voci: [{ codice: 'design', quantita: 1 }, { codice: 'sviluppo', quantita: 1 }], fuori_catalogo: [], tempi: '4 settimane', note: 'Hosting escluso' }),
  consulto: () => 'Dieci pagine bastano.',
  lavoro: ({ user }) => ({ formato: 'testo', titolo: `Bozza ${/Fase \d+: ([^\n]+)/.exec(user)?.[1] || ''}`.trim(), riassunto: 'Guarda se i testi ti piacciono.', contenuto: 'Testo della bozza' }),
  controllo: () => ({ esito: 'ok', problemi: [] }),
  cliente: () => ({ testo: 'Certo, lo facciamo così.', serve_una_persona: false }),
  risposta: () => ({ risposta: 'Sì, è incluso.', chiede_modifiche: false }),
  legale_analisi: () => ({ testi: [], mancano: [], da_verificare: [] }),
  legale_testi: () => ({ titolo: 'Un testo legale', testo: 'Il testo vale per [AZIENDA CLIENTE].' }),
};

/** Which step a request is about, or null when it is none of these (Nina's chat). */
export function stepOf(body) {
  const names = (body.tools || []).map(t => t.function.name), finish = names.find(n => FINISH[n]);
  if (finish || names.includes('leggi_skill')) return FINISH[finish] || 'consulto';
  const text = body.messages.at(-1).content;
  return WORDS.find(([k]) => text.includes(k))?.[1] || null;
}

let n = 0;
/** What the model sends back when it decides `next`: see fakeModel. */
export function messageOf(body, next) {
  if (typeof next === 'string') return { role: 'assistant', content: next };
  if (!body.tools) return { role: 'assistant', content: JSON.stringify(next) };
  const finish = body.tools.map(t => t.function.name).find(name => FINISH[name]);
  return { role: 'assistant', content: '', tool_calls: [{ id: `c${++n}`, type: 'function', function: { name: next.tool || finish, arguments: JSON.stringify(next.tool ? next.args : next) } }] };
}
export const goalOf = body => (body.tools ? body.messages.find(m => m.role === 'user') : body.messages.at(-1)).content;

/** Everything that can go on without a person has gone on. */
export async function quiet(pipeline, id) { for (let i = 0; i < 6; i++) { await pipeline.engine.idle(); await pipeline.running(id); await new Promise(setImmediate); } }
/** A person reads each draft and sends it to the client, who approves it; until nothing is left. */
export async function approveAll(pipeline, id) {
  await quiet(pipeline, id);
  for (let d; (d = pipeline.view(id).drafts.find(x => ['admin', 'client'].includes(x.status)));) {
    if (d.status === 'admin') await pipeline.decideDraft(id, d.id, { action: 'approve' });
    pipeline.approveDraft(id, d.id); await quiet(pipeline, id);
  }
}

/**
 * `script[step]` holds answers to use before the usual ones: an object (the arguments of the tool that ends the step, or
 * the JSON of a step without tools), tool(…), a string (plain words), 400 (a refusal), or a function of the call.
 * `calls` collects { step, agent, user, system, body }: `user` is the goal of the step.
 */
export function fakeModel({ script = {}, calls = [], answers = ANSWERS, cost = 0.01, tokens = 20 } = {}) {
  return async (url, init) => {
    const body = JSON.parse(init.body), step = stepOf(body), system = body.messages[0].content;
    const call = { step, agent: /Sei (\w+)/.exec(system)?.[1].toLowerCase(), system, user: goalOf(body), body };
    calls.push(call);
    let next = script[step]?.length ? script[step].shift() : answers[step];
    if (typeof next === 'function') next = await next(call);
    if (next === 400) return { ok: false, status: 400, text: async () => 'richiesta rifiutata', json: async () => ({}) };
    return { ok: true, status: 200, text: async () => '', json: async () => ({ choices: [{ message: messageOf(body, next), finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: tokens, cost } }) };
  };
}
