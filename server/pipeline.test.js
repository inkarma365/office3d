// The path from Nina's brief to the paid work, with a fake model: steps in order, what each expert reads, the
// server's own money sums, failures that continue where they stopped, the client's view and questions, the documents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { loadTeam, createTenants } from './tenants.js';
import { config } from './config.js';
import { createSettings } from './settings.js';
import { createLlm } from './llm.js';
import { createUsage } from './usage.js';
import { checkReview, createPipeline, checkContribution, checkDecisions, checkQuote, PipelineError } from './pipeline.js';

const quiet = { log() {}, error() {}, warn() {} };
// The default answer of each step, and the words that tell the steps apart in the default templates.
const ANSWERS = {
  convocazione: () => ({ esperti: ['marta', 'luca', 'paolo', 'giulio'], ordine_del_giorno: ['Pagine del sito', 'Tempi'] }),
  riunione: () => ({ attivita: [{ titolo: 'Analisi', ore: 4 }], rischi: ['Contenuti in ritardo'], domande: [] }),
  decisioni: () => ({ decisioni: [{ n: 1, esito: 'accolta', decisione: 'Una pagina sola per i dolci', motivo: 'Meno costi', per_cliente: 'Un catalogo in una pagina sola: più facile da aggiornare.' }], domande_cliente: ['Hai già le foto?', 'Vuoi vendere online?'] }),
  procedura: () => ({ fasi: [{ titolo: 'Design', responsabile: 'marta', attivita: 'Bozze', consegna: 'Mockup', ore: 10 },
    { titolo: 'Sviluppo', responsabile: 'luca', attivita: 'Pagine', consegna: 'Sito online', ore: 20 }], tempi: '4 settimane' }),
  preventivo: () => ({ voci: [{ codice: 'design', quantita: 1 }, { codice: 'sviluppo', quantita: 1 }], tempi: '4 settimane', note: 'Hosting escluso' }),
  risposta: () => ({ risposta: 'Sì, è incluso.', chiede_modifiche: false }),
  lavoro: () => ({ titolo: 'Documento', testo: 'Testo del documento' }),
  controllo: () => ({ esito: 'ok', problemi: [] }),
  correzione: () => ({ titolo: 'Documento corretto', testo: 'Testo del documento corretto' }),
  legale_analisi: () => ({ testi: [], mancano: [], da_verificare: [] }),
  legale_testi: () => ({ titolo: 'Un testo legale', testo: 'Il testo vale per [AZIENDA CLIENTE].' }),
};
const STEP_OF = [['convocare la riunione', 'convocazione'], ['Sei in riunione', 'riunione'], ['tocca a te decidere', 'decisioni'], ['Scrivi la procedura', 'procedura'],
  ['Scrivi il preventivo', 'preventivo'], ['domanda sul preventivo', 'risposta'], ['il lavoro è partito', 'lavoro'],
  ['controllare il documento di un collega', 'controllo'], ['correggere il tuo documento', 'correzione'],
  ['decidi quali testi legali servono', 'legale_analisi'], ['Scrivi un testo legale', 'legale_testi']];
const BRIEF = { nome: 'Mario Rossi', azienda: 'Pasticceria Rossi', email: 'mario@example.com', progetto: 'Sito Rossi', servizi: ['sito web'],
  descrizione: 'Un sito per i dolci', obiettivi: 'Più clienti', tempi: '2 mesi', budget: '5000 €' };

// A small price list, so the sums stay easy to read.
const piece = (codice, nome, prezzo_cents, ore, unita = 'progetto') => ({ codice, nome, prezzo_cents, unita, ore, compreso: 'Tutto il necessario.' });
const SERVICES = [{ id: 'siti', nome: 'Siti', sommario: '', voci: [piece('design', 'Design', 60000, 10), piece('sviluppo', 'Sviluppo', 120001, 20),
  piece('grande', 'Sito grande', 190000, 72), piece('pacchetto', 'Pacchetto', 190000, 0), piece('pagina', 'Pagina in più', 9500, 2, 'pagina'), piece('ritocco', 'Ritocco', 5000, 1)] }];

// `script[step]` holds answers to use before the defaults: an object (JSON), a string (raw text) or 400 (a refusal).
// `lawyer: true` brings Livia in: most tests are about the others, so they run without her.
function setup({ env = {}, lawyer = false, values = { price_list: 'Ora di lavoro: 60 €' }, db = openDb(':memory:') } = {}) {
  const team = loadTeam();
  if (!lawyer) { team.members = team.members.filter(m => m.id !== 'livia'); team.byId.delete('livia'); }
  const cfg = config({ OPENROUTER_API_KEY: 'k', PUBLIC_URL: 'https://office.example.test', ADMIN_EMAIL: 'admin@example.test', ...env });
  const settings = createSettings(db.raw, { team, defaults: { model: 'base/m' } });
  settings.setMany({ services: SERVICES, ...values });
  const calls = [], script = {}, sent = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body), user = body.messages.at(-1).content;
    const step = STEP_OF.find(([k]) => user.includes(k))?.[1];
    calls.push({ step, agent: /^Sei (\w+)/.exec(body.messages[0].content)[1].toLowerCase(), user });
    const next = script[step]?.length ? script[step].shift() : ANSWERS[step]();
    if (next === 400) return { ok: false, status: 400, text: async () => 'richiesta rifiutata', json: async () => ({}) };
    const content = typeof next === 'string' ? next : JSON.stringify(next);
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.01 } }), text: async () => '' };
  };
  const usage = createUsage(db.raw, { log: quiet });
  const llm = createLlm({ cfg, settings, usage, fetchImpl, sleep: async () => {} });
  const tenants = createTenants({ db, team });
  const mailer = { configured: true, send: async m => { sent.push(m); return { sent: true }; } };
  const pipeline = createPipeline({ db, llm, usage, settings, team, tenants, mailer, cfg, log: quiet });
  const office = () => { const s = db.createSession({ clientName: BRIEF.nome, company: BRIEF.azienda, email: BRIEF.email, project: BRIEF.progetto, brief: BRIEF }); tenants.get(s.id); return s; };
  return { db, settings, pipeline, calls, script, sent, tenants, office, team, cfg };
}
const toAdmin = sent => sent.filter(m => m.to === 'admin@example.test');
const toClient = sent => sent.filter(m => m.to === BRIEF.email);
const rejects = (p, status, re) => assert.rejects(p, e => e instanceof PipelineError && e.status === status && (!re || re.test(e.message)));
async function drafted(o = setup()) { const s = o.office(); await o.pipeline.start(s.id); return { ...o, s }; }
async function quoted(o = setup()) { const r = await drafted(o); await r.pipeline.approveQuote(r.s.id); return r; }

test('a whole run: convocation, one turn per expert, procedure, then a draft quote with the server’s own sums', async () => {
  const { pipeline, calls, sent, office, tenants, db } = setup();
  const s = office();
  await pipeline.start(s.id);
  const v = pipeline.view(s.id);
  assert.equal(v.session.stage, 'quote_draft');
  assert.equal(v.meeting.status, 'done'); assert.equal(v.meeting.error, null);
  assert.deepEqual(v.meeting.attendees.map(a => a.id), ['marta', 'luca', 'paolo', 'giulio']);
  assert.deepEqual(v.meeting.attendees[0], { id: 'marta', name: 'Marta', role: 'Design e UX' });
  assert.deepEqual(v.meeting.agenda, ['Pagine del sito', 'Tempi']);
  assert.deepEqual(v.meeting.contributions.map(c => c.member.name), ['Marta', 'Luca', 'Paolo', 'Giulio']);
  assert.deepEqual(calls.map(c => `${c.agent}:${c.step}`), ['nina:convocazione', 'marta:riunione', 'luca:riunione', 'paolo:riunione', 'giulio:riunione', 'paolo:procedura', 'giulio:preventivo']);
  // Each expert reads what was said before; nobody gets the client's name or email.
  assert.match(calls[1].user, /Nessun intervento finora/);
  assert.match(calls[2].user, /Marta \(Design e UX\):\n- Attività: Analisi \(4 ore\)/);
  for (const c of calls) { assert.ok(!c.user.includes('mario@example.com') && !c.user.includes('Mario'), c.step); assert.match(c.user, /Pasticceria Rossi/); }
  assert.match(calls[6].user, /Ora di lavoro: 60 €/); assert.match(calls[6].user, /IVA \(22%\)/);
  const [quote] = v.quotes;
  assert.deepEqual([quote.version, quote.status, quote.net_cents, quote.vat_cents, quote.total_cents, quote.deposit_cents], [1, 'draft', 180001, 39600, 219601, 109801]);
  assert.deepEqual(quote.voci[0], { descrizione: 'Design', ore: 10, importo_cents: 60000 });
  assert.equal(toClient(sent).length, 0, 'a draft never goes to the client');
  assert.equal(toAdmin(sent).length, 1); assert.match(toAdmin(sent)[0].subject, /preventivo da approvare/); assert.match(toAdmin(sent)[0].text, /2\.196,01 €/);
  // The robots worked in the office, and the office is saved.
  const store = tenants.get(s.id).store;
  assert.match(store.sessions.get('giulio').activity, /amministratore/);
  assert.ok(store.recent.some(e => e.type === 'CoordinationMail' && e.sessionId === 'paolo' && e.toSession === 'giulio'));
  tenants.flush();
  assert.ok(db.getSession(s.id).state.recent.length > 8);
});

test('with automatic sending on, the quote goes straight to the client by mail', async () => {
  const o = setup({ values: { price_list: 'Ora: 60 €', quote_auto_send: true } });
  const { pipeline, sent, s } = await drafted(o);
  const v = pipeline.view(s.id);
  assert.equal(v.session.stage, 'quote');
  assert.equal(v.quotes[0].status, 'sent'); assert.equal(v.quotes[0].valid_until, v.quotes[0].sent_at + 30 * 24 * 3600 * 1000);
  const [mail] = toClient(sent);
  assert.match(mail.subject, /Il tuo preventivo per "Sito Rossi"/);
  for (const s of ['- Sviluppo: 1.200,01 €', 'Imponibile: 1.800,01 €', 'IVA 22%: 396,00 €', 'Totale: 2.196,01 €', 'Acconto per iniziare (50%): 1.098,01 €', 'apri il tuo ufficio', 'prima email'])
    assert.ok(mail.text.includes(s), s);
  assert.ok(!mail.text.includes('#k='), 'the server cannot rebuild the personal link');
  assert.equal(toAdmin(sent).length, 0);
});

test('convocation: a bad answer falls back to the services table; unknown ids are dropped; at most 5, Paolo and Giulio always', async () => {
  const o = setup();
  const attendees = async answer => { o.script.convocazione = [answer]; const s = o.office(); await o.pipeline.start(s.id); return o.pipeline.view(s.id).meeting; };
  const fallback = await attendees('non è JSON');
  assert.deepEqual(fallback.attendees.map(a => a.id), ['marta', 'luca', 'paolo', 'giulio'], 'sito web -> Marta and Luca');
  assert.equal(fallback.agenda.length, 3);
  assert.deepEqual((await attendees({ esperti: ['pippo', 'sara', 'sara', 'GIULIO', 7] })).attendees.map(a => a.id), ['sara', 'paolo', 'giulio']);
  assert.deepEqual((await attendees({ esperti: ['sara', 'marta', 'luca', 'davide', 'elena'], ordine_del_giorno: ['x'.repeat(500)] })).attendees.map(a => a.id), ['sara', 'marta', 'luca', 'paolo', 'giulio']);
  assert.equal((await attendees({ esperti: ['elena'], ordine_del_giorno: ['x'.repeat(500)] })).agenda[0].length, 200);
});

test('model answers are clipped and checked: junk activities are dropped, an unknown phase owner becomes Paolo', async () => {
  const o = setup();
  o.script.riunione = [{ attivita: [{ titolo: 'Buona', ore: '6' }, { titolo: '', ore: 3 }, { titolo: 'Troppe ore', ore: 900 }, 'testo'], rischi: 'non una lista', domande: ['ok', 3] }];
  o.script.procedura = [{ fasi: [{ titolo: 'x'.repeat(500), responsabile: 'hacker', ore: 'tante' }, { nope: 1 }], tempi: 5 }];
  const { pipeline, s } = await drafted(o);
  const m = pipeline.view(s.id).meeting;
  assert.deepEqual(m.contributions[0], { member: { id: 'marta', name: 'Marta' }, attivita: [{ titolo: 'Buona', ore: 6 }], rischi: [], domande: ['ok'] });
  assert.equal(m.procedure.fasi.length, 1);
  assert.deepEqual([m.procedure.fasi[0].titolo.length, m.procedure.fasi[0].responsabile, m.procedure.fasi[0].ore, m.procedure.tempi], [200, { id: 'paolo', name: 'Paolo' }, 0, '']);
});

test('a failed expert stops the meeting with an Italian error and one mail; retry goes on from that expert', async () => {
  const o = setup();
  o.script.riunione = [ANSWERS.riunione(), 400];
  const { pipeline, calls, sent, s } = await drafted(o);
  let v = pipeline.view(s.id);
  assert.equal(v.meeting.status, 'error'); assert.match(v.meeting.error, /^L’intervento di Luca in riunione non è riuscito: OpenRouter 400/);
  assert.equal(v.meeting.contributions.length, 1); assert.equal(v.session.stage, 'meeting');
  assert.equal(toAdmin(sent).length, 1); assert.match(toAdmin(sent)[0].subject, /si è fermata/); assert.match(toAdmin(sent)[0].text, /Riprova/);
  const before = calls.length;
  await pipeline.retry(s.id);
  assert.deepEqual(calls.slice(before).map(c => `${c.agent}:${c.step}`), ['luca:riunione', 'paolo:riunione', 'giulio:riunione', 'paolo:procedura', 'giulio:preventivo']);
  v = pipeline.view(s.id);
  assert.equal(v.meeting.status, 'done'); assert.equal(v.meeting.error, null); assert.equal(v.session.stage, 'quote_draft');
  // An answer that cannot be used counts as a failed step too.
  o.script.riunione = [{ attivita: [] }];
  const other = o.office(); await pipeline.start(other.id);
  assert.match(pipeline.view(other.id).meeting.error, /Marta.*attività valide/);
});

test('without a price list the quote step stops with a clear error; retry writes only the quote', async () => {
  const o = setup({ values: { services: [] } });
  const { pipeline, calls, settings, sent, s } = await drafted(o);
  let v = pipeline.view(s.id);
  assert.equal(v.meeting.status, 'error'); assert.match(v.meeting.error, /^Manca il catalogo/);
  assert.ok(v.meeting.procedure, 'meeting and procedure still ran');
  assert.ok(!calls.some(c => c.step === 'preventivo'), 'Giulio does not guess prices');
  assert.equal(v.quotes.length, 0); assert.match(toAdmin(sent)[0].text, /Manca il catalogo/);
  settings.set('services', SERVICES);
  const before = calls.length;
  await pipeline.retry(s.id);
  assert.deepEqual(calls.slice(before).map(c => c.step), ['preventivo']);
  v = pipeline.view(s.id);
  assert.equal(v.session.stage, 'quote_draft'); assert.equal(v.quotes[0].status, 'draft');
});

test('quote checks: 1-30 items, whole positive cents, total from 100 € to 200 000 €; the deposit is half, to the cent', async () => {
  const item = (importo_cents, descrizione = 'Voce') => ({ descrizione, importo_cents });
  for (const [d, re] of [[{ voci: [] }, /da 1 a 30/], [{ voci: Array(31).fill(item(1000)) }, /da 1 a 30/], [{ voci: [item(100.5)] }, /intero/],
    [{ voci: [item(-5)] }, /intero/], [{ voci: [item('600')] }, /intero/], [{ voci: [item(5000)] }, /tra 100,00 € e 200\.000,00 €/],
    [{ voci: [item(20_000_000)] }, /tra/], [{ voci: [item(20000, ' ')] }, /descrizione/], [{ voci: [{ ...item(20000), ore: -1 }] }, /ore/], ['x', /oggetto/]])
    assert.throws(() => checkQuote(d, 22), e => e instanceof PipelineError && re.test(e.message), JSON.stringify(d).slice(0, 60));
  const q = checkQuote({ voci: [item(10001), item(10000)], tempi: 'subito', note: 'n' }, 22);
  assert.deepEqual([q.net_cents, q.vat_cents, q.total_cents, q.deposit_cents], [20001, 4400, 24401, 12201]);
  assert.equal(checkQuote({ voci: [item(10000)] }, 0).deposit_cents, 5000);
  // A model answer that fails the checks is a failed step.
  const o = setup();
  o.script.preventivo = [{ voci: [{ codice: 'ritocco', quantita: 1 }] }];
  const { pipeline, s } = await drafted(o);
  assert.match(pipeline.view(s.id).meeting.error, /^Giulio non è riuscito a scrivere il preventivo: .*tra 100,00 €/);
});

test('one run per office at a time: a second start or retry while it runs does nothing', async () => {
  const { pipeline, office, calls } = setup();
  const s = office();
  const run = pipeline.start(s.id);
  assert.equal(await pipeline.start(s.id), false);
  assert.throws(() => pipeline.retry(s.id), e => e.status === 409);
  assert.equal(pipeline.running(s.id), run);
  await run;
  assert.equal(calls.filter(c => c.step === 'convocazione').length, 1);
  assert.equal(await pipeline.start(s.id), false, 'a meeting starts once');
  assert.throws(() => pipeline.retry(s.id), e => e.status === 409 && /niente da riprovare/.test(e.message));
});

test('over the daily cap the meeting waits and the admin is told; retry starts it', async () => {
  const o = setup({ values: { price_list: 'Ora: 60 €', meetings_per_day: 1 } });
  const { pipeline, office, calls, sent } = o;
  await pipeline.start(office().id);
  const s = office(), before = calls.length;
  assert.equal(await pipeline.start(s.id), false);
  assert.equal(calls.length, before);
  assert.equal(pipeline.view(s.id).meeting.status, 'waiting');
  assert.equal(pipeline.publicView(s.id).meeting.status, 'pending');
  assert.ok(toAdmin(sent).some(m => /riunione in attesa/.test(m.subject)));
  await pipeline.retry(s.id);
  assert.equal(pipeline.view(s.id).session.stage, 'quote_draft');
});

test('after a restart, resume() continues a run from its last saved step', async () => {
  const db = openDb(':memory:'), o = setup({ db });
  o.script.riunione = [ANSWERS.riunione(), ANSWERS.riunione(), 400];
  const s = o.office(); await o.pipeline.start(s.id);
  db.raw.prepare("UPDATE meetings SET status = 'running', error = NULL WHERE session_id = ?").run(s.id);   // as if the server stopped mid-run
  const again = setup({ db, values: null });
  assert.equal(again.pipeline.resume(), 1);
  await again.pipeline.running(s.id);
  assert.deepEqual(again.calls.map(c => `${c.agent}:${c.step}`), ['paolo:riunione', 'giulio:riunione', 'paolo:procedura', 'giulio:preventivo']);
  assert.equal(again.pipeline.view(s.id).session.stage, 'quote_draft');
  assert.equal(again.pipeline.resume(), 0);
});

test('approve: edits are checked like a model answer, the sums are redone, then the quote is sent once', async () => {
  const { pipeline, sent, s } = await drafted();
  await rejects(pipeline.approveQuote(s.id, { voci: [{ descrizione: 'Tutto', importo_cents: 'mille' }] }), 400, /importo/);
  await rejects(pipeline.approveQuote(s.id, { sconto: 1 }), 400, /Campo non previsto/);
  assert.equal(pipeline.view(s.id).quotes[0].status, 'draft');
  const v = await pipeline.approveQuote(s.id, { voci: [{ descrizione: 'Tutto', ore: 30, importo_cents: 300000 }], note: 'Nuove note' });
  const [q] = v.quotes;
  assert.deepEqual([q.version, q.status, q.net_cents, q.vat_cents, q.total_cents, q.deposit_cents, q.tempi, q.note], [1, 'sent', 300000, 66000, 366000, 183000, '4 settimane', 'Nuove note']);
  assert.equal(v.session.stage, 'quote');
  assert.equal(toClient(sent).length, 1); assert.match(toClient(sent)[0].html, /Tutto/);
  await rejects(pipeline.approveQuote(s.id), 409, /bozza/);
});

test('revise: a new version is sent and the old one is superseded; no change after the deposit', async () => {
  const { pipeline, sent, s, db } = await quoted();
  await rejects(pipeline.reviseQuote(s.id, { voci: [] }), 400);
  const v = await pipeline.reviseQuote(s.id, { voci: [{ descrizione: 'Solo design', importo_cents: 50000 }], tempi: '2 settimane' });
  assert.deepEqual(v.quotes.map(x => [x.version, x.status]), [[2, 'sent'], [1, 'superseded']]);
  assert.equal(v.quotes[0].note, 'Hosting escluso', 'what is left out stays');
  const last = toClient(sent).at(-1);
  assert.match(last.subject, /Nuova versione/); assert.match(last.text, /n\. 2/);
  db.raw.prepare("UPDATE quotes SET status = 'accepted' WHERE session_id = ? AND status = 'sent'").run(s.id);
  await rejects(pipeline.reviseQuote(s.id, { voci: [{ descrizione: 'x', importo_cents: 50000 }] }), 409, /accettato/);
});

test('the client view: no draft, no email, no errors, no hours; the quote and what can be paid once it is sent', async () => {
  const o = setup();
  o.script.riunione = [400];
  const failed = o.office(); await o.pipeline.start(failed.id);
  const f = o.pipeline.publicView(failed.id);
  assert.equal(f.meeting.status, 'pending'); assert.ok(!JSON.stringify(f).includes('OpenRouter'));
  const { pipeline, s } = await drafted(o);
  let p = pipeline.publicView(s.id);
  assert.deepEqual(Object.keys(p), ['stage', 'meeting', 'quote', 'decisions', 'teamQuestions', 'canAnswer', 'questions', 'questionsLeft', 'documents', 'terms', 'documentsWaiting', 'payments', 'canPay']);
  assert.equal(p.quote, null, 'the draft is not shown');
  assert.equal(p.meeting.status, 'done');
  assert.deepEqual(p.meeting.procedure.fasi[0], { titolo: 'Design', responsabile: { id: 'marta', name: 'Marta' }, attivita: 'Bozze', consegna: 'Mockup' });
  assert.ok(!JSON.stringify(p).includes('mario@'));
  assert.deepEqual(p.canPay, { deposit: false, balance: false, online: false });
  await pipeline.approveQuote(s.id);
  p = pipeline.publicView(s.id);
  assert.deepEqual(p.quote.voci[0], { descrizione: 'Design', importo_cents: 60000 });
  assert.equal(p.quote.balance_cents, 219601 - 109801);
  assert.equal(p.questionsLeft, 10);
  assert.deepEqual(p.canPay, { deposit: true, balance: false, online: false });
  assert.deepEqual(p.payments, { deposit: 'none', balance: 'none' });
});

test('questions: Giulio answers with the quote in hand, a change request goes to the admin, at most 10 per quote', async () => {
  const o = setup();
  const early = await drafted(o);
  await rejects(o.pipeline.ask(early.s.id, 'Quanto costa?'), 409, /non è ancora pronto/);
  const { pipeline, calls, sent, script, s } = await quoted(o);
  await rejects(pipeline.ask(s.id, '  '), 400);
  await rejects(pipeline.ask(s.id, 'x'.repeat(1001)), 400, /troppo lunga/);
  const r = await pipeline.ask(s.id, 'L’hosting è incluso?');
  assert.deepEqual([r.question, r.answer, r.questionsLeft], ['L’hosting è incluso?', 'Sì, è incluso.', 9]);
  assert.match(calls.at(-1).user, /Totale: 2\.196,01 €/); assert.match(calls.at(-1).user, /Nessuna domanda finora/);
  script.risposta = [{ risposta: 'Giro la richiesta alla squadra.', chiede_modifiche: true }];
  await pipeline.ask(s.id, 'Potete togliere il design?');
  assert.match(calls.at(-1).user, /L’hosting è incluso\?/, 'Giulio reads the earlier questions');
  assert.match(toAdmin(sent).at(-1).subject, /chiede modifiche/);
  assert.equal(pipeline.view(s.id).questions[1].wants_change, true);
  script.risposta = [400];
  await rejects(pipeline.ask(s.id, 'E i tempi?'), 502, /Giulio/);
  assert.equal(pipeline.publicView(s.id).questionsLeft, 8, 'a failed answer does not count');
  for (let i = 0; i < 8; i++) await pipeline.ask(s.id, `Domanda ${i}`);
  await rejects(pipeline.ask(s.id, 'Ancora una?'), 429, /10 domande/);
  assert.equal(pipeline.publicView(s.id).questions.length, 10);
});

test('deposit paid: stage working, mails without any token, then one document per phase by its owner', async () => {
  const o = setup();
  assert.throws(() => o.pipeline.depositPaid(o.office().id), e => e.status === 409 && /procedura/.test(e.message));
  const { pipeline, calls, sent, s, db } = await quoted(o);
  const quoteId = pipeline.view(s.id).quotes[0].id;
  db.raw.prepare("INSERT INTO payments (session_id, quote_id, kind, amount_cents, method, status, created_at, paid_at) VALUES (?, ?, 'deposit', 109801, 'manual', 'paid', 1, 2)").run(s.id, quoteId);
  await pipeline.depositPaid(s.id);
  const v = pipeline.view(s.id);
  assert.equal(v.session.stage, 'working'); assert.equal(v.quotes[0].status, 'accepted');
  assert.deepEqual(v.work, { status: 'done', error: null });
  assert.deepEqual(v.documents.map(d => [d.n, d.member.id]), [[1, 'marta'], [2, 'luca']]);
  assert.deepEqual(calls.filter(c => c.step === 'lavoro').map(c => c.agent), ['marta', 'luca']);
  assert.deepEqual(calls.slice(-4).map(c => `${c.agent}:${c.step}`), ['marta:lavoro', 'elena:controllo', 'luca:lavoro', 'elena:controllo']);
  assert.match(calls.at(-4).user, /Nessun documento finora/); assert.match(calls.at(-2).user, /«Documento» di Marta/);
  assert.match(calls.at(-1).user, /Documento\n\nTesto del documento/);
  assert.ok(!/Leggi con più attenzione/.test(toAdmin(sent).at(-1).text));
  assert.equal(toClient(sent).filter(m => /document/i.test(m.subject)).length, 0, 'no mail to the client about the documents');
  assert.match(toClient(sent).at(-1).subject, /Acconto ricevuto/); assert.match(toClient(sent).at(-1).text, /1\.098,01 €/);
  const [tasks, ready] = toAdmin(sent).slice(-2);
  assert.match(ready.subject, /2 documenti da approvare per «Sito Rossi»/); assert.match(ready.text, /2 documenti aspettano la tua approvazione/); assert.match(ready.text, /example\.test\/admin/);
  assert.match(tasks.subject, /compiti per gli agenti esterni/); assert.match(tasks.text, new RegExp(`/api/s/${s.id}/hook`));
  for (const secret of [s.orch, s.viewer]) assert.ok(!tasks.text.includes(secret) && !tasks.html.includes(secret));
  assert.deepEqual(pipeline.document(s.id, 2), { n: 2, title: 'Documento', body: 'Testo del documento', member: { id: 'luca', name: 'Luca' }, status: 'draft', at: v.documents[1].at, approved_at: null, rev: v.documents[1].rev,
    review: { by: { id: 'elena', name: 'Elena' }, esito: 'ok', problemi: [], corretto: false } });
  assert.equal(pipeline.document(s.id, 3), null);
  assert.equal(await pipeline.depositPaid(s.id), false, 'the work starts once');
  assert.deepEqual(pipeline.publicView(s.id).payments, { deposit: 'paid', balance: 'none' });
});

test('a document written with literal backslash-n gets real line breaks', async () => {
  const o = setup();
  o.script.lavoro = [{ titolo: 'Doc', testo: 'PREVENTIVO\\nProgetto: Sito\\r\\nTotale\\tOk' }];
  const { pipeline, s } = await quoted(o);
  await pipeline.depositPaid(s.id);
  assert.equal(pipeline.document(s.id, 1).body, 'PREVENTIVO\nProgetto: Sito\nTotale Ok');
});

test('a failed document stops the work; retry writes only the missing ones', async () => {
  const o = setup();
  o.script.lavoro = [ANSWERS.lavoro(), 400];
  const { pipeline, calls, sent, s } = await quoted(o);
  await pipeline.depositPaid(s.id);
  let v = pipeline.view(s.id);
  assert.equal(v.work.status, 'error'); assert.match(v.work.error, /^Luca non è riuscito a scrivere il documento della fase «Sviluppo»/);
  assert.equal(v.documents.length, 1); assert.match(toAdmin(sent).at(-1).subject, /lavoro .* si è fermato/);
  assert.match(toAdmin(sent).at(-1).text, /Un documento aspetta la tua approvazione/);
  const before = calls.length;
  await pipeline.retry(s.id);
  assert.deepEqual(calls.slice(before).map(c => `${c.agent}:${c.step}`), ['luca:lavoro', 'elena:controllo']);
  v = pipeline.view(s.id);
  assert.equal(v.work.status, 'done'); assert.equal(v.documents.length, 2);
});

test('open pages see the robots work and reload the project; an office nobody has open still works', async () => {
  const { pipeline, office, tenants } = setup();
  const s = office(), msgs = [];
  tenants.get(s.id).clients.add({ readyState: 1, send: d => msgs.push(JSON.parse(d)) });
  await pipeline.start(s.id);
  assert.ok(msgs.some(m => m.type === 'event' && m.event.type === 'PreToolUse' && m.event.session.member === 'marta' && m.event.session.status === 'working'));
  assert.ok(msgs.some(m => m.type === 'office' && m.office.id === s.id && m.office.brief.stage === 'quote_draft'));
  assert.ok(msgs.filter(m => m.type === 'office').every(m => !('email' in m.office.brief)));
  const closed = office();
  tenants.open.delete(closed.id);
  await pipeline.start(closed.id);
  assert.equal(pipeline.view(closed.id).session.stage, 'quote_draft');
  assert.ok(tenants.get(closed.id).store.recent.some(e => e.type === 'Stop' && e.sessionId === 'paolo'));
});

test('every expert and Paolo read the catalogue and the rules, only Giulio its codes and prices; without one they are told so', async () => {
  const { calls, settings, office, pipeline } = await drafted();
  const read = () => calls.filter(c => ['riunione', 'procedura', 'preventivo'].includes(c.step));
  assert.equal(read().length, 6);
  for (const c of read()) assert.match(c.user, /Ora di lavoro: 60 €/, `${c.agent}:${c.step}`);
  for (const c of read()) assert.equal(/\[design\][^\n]*600 euro/.test(c.user), c.step === 'preventivo', `${c.agent}:${c.step}`);
  assert.match(calls.at(-1).user, /Ore totali: 30/);
  settings.setMany({ price_list: '', services: [] }); calls.length = 0;
  await pipeline.start(office().id);
  assert.match(calls.find(c => c.step === 'procedura').user, /Non c’è ancora un catalogo/);
});

test('what the catalogue does not sell stops the automatic sending, and only the admin reads it', async () => {
  const o = setup({ values: { quote_auto_send: true } });
  o.script.preventivo = [{ voci: [{ codice: 'design', importo_cents: 1 }, { codice: 'pagina', quantita: 2 }], fuori_catalogo: ['Un’app per il telefono'], tempi: '', note: '' }];
  const { pipeline, sent, s } = await drafted(o), v = pipeline.view(s.id);
  assert.equal(v.session.stage, 'quote_draft'); assert.equal(toClient(sent).length, 0);
  assert.deepEqual(v.quotes[0].voci.map(x => [x.descrizione, x.importo_cents]), [['Design', 60000], ['Pagina in più (2 pagine)', 19000]], 'the server prices, not the model');
  assert.deepEqual(v.quotes[0].fuori, ['Un’app per il telefono']);
  assert.match(toAdmin(sent)[0].text, /il catalogo non vende[^]*- Un’app per il telefono/);
  await pipeline.approveQuote(s.id);
  assert.ok(!JSON.stringify(pipeline.publicView(s.id)).includes('app per il telefono'));
  // Nothing of the request is on sale: the run stops and says what is missing.
  const p = setup(); p.script.preventivo = [{ voci: [], fuori_catalogo: ['Un drone'] }];
  const none = await drafted(p);
  assert.match(none.pipeline.view(none.s.id).meeting.error, /^Fuori catalogo: Un drone\. Aggiungi una voce/);
});

test('hours of the quote that differ from the procedure are flagged to the admin, never to the client', async () => {
  const same = await drafted();
  assert.deepEqual(same.pipeline.view(same.s.id).hours, { procedura: 30, preventivo: 30, differ: false });
  assert.ok(!toAdmin(same.sent)[0].text.includes('Attenzione'));
  const o = setup(); o.script.preventivo = [{ voci: [{ codice: 'grande' }], tempi: '', note: '' }];
  const { pipeline, sent, s } = await drafted(o);
  assert.deepEqual(pipeline.view(s.id).hours, { procedura: 30, preventivo: 72, differ: true });
  assert.match(toAdmin(sent)[0].text, /la procedura prevede 30 ore, il preventivo ne conta 72/);
  await pipeline.approveQuote(s.id);
  assert.ok(!/Attenzione/.test(toClient(sent)[0].text)); assert.ok(!('hours' in pipeline.publicView(s.id)) && !('cost' in pipeline.publicView(s.id)));
  // A quote with no hours (a fixed price only) has nothing to compare.
  const p = setup(); p.script.preventivo = [{ voci: [{ codice: 'pacchetto' }] }];
  const fixed = await drafted(p);
  assert.equal(fixed.pipeline.view(fixed.s.id).hours, null);
});

test('the admin sees what the model cost for each office, the answers that failed to parse included', async () => {
  const o = setup(); o.script.procedura = ['non è JSON'];
  const { pipeline, s, office } = await drafted(o);
  assert.equal(pipeline.view(s.id).meeting.status, 'error');
  const near = (c, calls) => { assert.equal(c.calls, calls); assert.equal(c.unpriced, 0); assert.ok(Math.abs(c.usd - calls * 0.01) < 1e-9); };
  near(pipeline.view(s.id).cost, 6);                              // convocation, four turns, the bad procedure
  await pipeline.retry(s.id);
  near(pipeline.view(s.id).cost, 8);
  assert.deepEqual(pipeline.view(office().id).cost, { calls: 0, usd: 0, unpriced: 0 });
});

// ---- Documents: drafts until a person approves them ----

// Two drafts with words that appear nowhere else, so a leak can be searched for in everything the client can read.
const SECRETS = ['Zibellino', 'zafferano segreto', 'Quokka', 'quarzo segreto'];
async function withDrafts(o = setup()) {
  o.script.lavoro = [{ titolo: 'Zibellino', testo: 'Lo zafferano segreto' }, { titolo: 'Quokka', testo: 'Il quarzo segreto' }];
  const r = await quoted(o), msgs = [];
  r.tenants.get(r.s.id).clients.add({ readyState: 1, send: d => msgs.push(d) });
  await r.pipeline.depositPaid(r.s.id);
  // What the client can read: the project, each document by number, the office with its events (live and saved), the mails.
  const readable = () => { r.tenants.flush(); return JSON.stringify([r.pipeline.publicView(r.s.id), [0, 1, 2, 3].map(n => r.pipeline.publicDocument(r.s.id, n)), msgs,
    r.tenants.get(r.s.id).store.snapshot(), r.db.getSession(r.s.id).state, toClient(r.sent)]); };
  return { ...r, msgs, readable };
}
const refused = (fn, status, re) => assert.throws(fn, e => e instanceof PipelineError && e.status === status && (!re || re.test(e.message)));

test('a draft reaches the client nowhere: not in the project, the events, the saved office or the mails', async () => {
  const { pipeline, readable, msgs, s } = await withDrafts();
  for (const w of SECRETS) assert.ok(!readable().includes(w), w);
  assert.ok(!readable().includes('Documento consegnato'));
  assert.ok(msgs.some(m => m.includes('Ha scritto un documento: una persona lo controlla')));
  const p = pipeline.publicView(s.id);
  assert.deepEqual([p.documents, p.documentsWaiting], [[], 2]);
  assert.equal(pipeline.publicDocument(s.id, 1), null); assert.equal(pipeline.publicDocument(s.id, 99), null);
  pipeline.saveDocument(s.id, 1, { title: 'Zibellino corretto' });
  assert.ok(!readable().includes('Zibellino'), 'a saved correction is not shown either');
});

test('approving out of order shows only that document, under a number that never changes, and the office tells the delivery', async () => {
  const { pipeline, readable, msgs, s, sent, tenants } = await withDrafts();
  const mails = sent.length; msgs.length = 0;
  const v = pipeline.approveDocument(s.id, 2);
  assert.deepEqual(v.documents.map(d => [d.n, d.status, typeof d.approved_at]), [[1, 'draft', 'object'], [2, 'approved', 'number']]);
  let p = pipeline.publicView(s.id);
  assert.deepEqual(p.documents, [{ n: 2, title: 'Quokka', member: { id: 'luca', name: 'Luca' }, legal: false, at: v.documents[1].approved_at }]);
  assert.equal(p.documentsWaiting, 1);
  assert.deepEqual(pipeline.publicDocument(s.id, 2), { ...p.documents[0], body: 'Il quarzo segreto' });
  assert.equal(pipeline.publicDocument(s.id, 1), null);
  for (const w of ['Zibellino', 'zafferano segreto']) assert.ok(!readable().includes(w), w);
  assert.equal(tenants.get(s.id).store.sessions.get('luca').activity, 'Documento consegnato: Quokka');
  assert.ok(msgs.some(m => JSON.parse(m).type === 'office'), 'open pages reload the project');
  pipeline.approveDocument(s.id, 1);
  p = pipeline.publicView(s.id);
  assert.deepEqual([p.documents.map(d => [d.n, d.title]), p.documentsWaiting], [[[1, 'Zibellino'], [2, 'Quokka']], 0]);
  assert.equal(sent.length, mails, 'approving sends no mail');
});

test('a page that still shows the old text cannot save or approve over a newer correction', async () => {
  const { pipeline, s } = await withDrafts();
  const old = pipeline.document(s.id, 1);
  const saved = pipeline.saveDocument(s.id, 1, { title: old.title, body: 'Corretto da un altro', rev: old.rev });
  const stale = { title: old.title, body: old.body, rev: old.rev };
  refused(() => pipeline.approveDocument(s.id, 1, stale), 409, /riapri il documento/);
  refused(() => pipeline.saveDocument(s.id, 1, stale), 409, /riapri il documento/);
  assert.deepEqual([pipeline.document(s.id, 1).body, pipeline.document(s.id, 1).status], ['Corretto da un altro', 'draft']);
  const { rev } = saved.documents.find(d => d.n === 1);
  assert.equal(rev, pipeline.document(s.id, 1).rev);
  pipeline.approveDocument(s.id, 1, { title: old.title, body: 'Testo finale', rev });
  assert.equal(pipeline.publicDocument(s.id, 1).body, 'Testo finale');
  assert.equal('rev' in pipeline.publicDocument(s.id, 1), false);
});

test('the admin corrects a draft, saves it and approves it; too long, empty or unknown is refused; an approved one is closed', async () => {
  const { pipeline, s } = await withDrafts();
  const bad = [[{ title: ' ' }, /titolo/], [{ body: '\n ' }, /vuoto/], [{ title: 'x'.repeat(201) }, /200/], [{ body: 'x'.repeat(20001) }, /20000/], [{ title: 5 }, /testi/], [{ body: null }, /testi/], [{ titolo: 'x' }, /Campo non previsto/]];
  for (const [edits, re] of bad) { refused(() => pipeline.saveDocument(s.id, 1, edits), 400, re); refused(() => pipeline.approveDocument(s.id, 1, edits), 400, re); }
  assert.equal(pipeline.document(s.id, 1).title, 'Zibellino'); assert.equal(pipeline.document(s.id, 1).status, 'draft');
  pipeline.saveDocument(s.id, 1, { title: ' Piano \n grafico ', body: 'x'.repeat(20000) });
  assert.deepEqual([pipeline.document(s.id, 1).title, pipeline.document(s.id, 1).body.length, pipeline.document(s.id, 1).status], ['Piano grafico', 20000, 'draft']);
  pipeline.approveDocument(s.id, 1, { body: 'Prima riga\nSeconda' });
  assert.deepEqual([pipeline.publicDocument(s.id, 1).title, pipeline.publicDocument(s.id, 1).body], ['Piano grafico', 'Prima riga\nSeconda']);
  refused(() => pipeline.approveDocument(s.id, 1, { body: 'Altro' }), 409, /già approvato/);
  refused(() => pipeline.saveDocument(s.id, 1, { body: 'Altro' }), 409, /già approvato/);
  assert.equal(pipeline.publicDocument(s.id, 1).body, 'Prima riga\nSeconda');
  for (const n of [0, 3, 1.5]) refused(() => pipeline.approveDocument(s.id, n), 404);
  refused(() => pipeline.approveDocument('nessuno', 1), 404);
});

test('the next phase reads the admin’s corrections, and a retry never writes a phase twice', async () => {
  const o = setup();
  o.script.lavoro = [{ titolo: 'Zibellino', testo: 'Prima stesura' }, 400];
  const { pipeline, calls, sent, s, db } = await quoted(o);
  await pipeline.depositPaid(s.id);
  pipeline.saveDocument(s.id, 1, { title: 'Titolo giusto', body: 'Testo corretto a mano' });
  db.raw.prepare("UPDATE meetings SET work_status = 'running' WHERE session_id = ?").run(s.id);   // as if the server stopped mid-run
  const before = calls.length;
  assert.equal(pipeline.resume(), 1); await pipeline.running(s.id);
  assert.deepEqual(calls.slice(before).map(c => `${c.agent}:${c.step}`), ['luca:lavoro', 'elena:controllo']);
  assert.match(calls.at(-2).user, /«Titolo giusto» di Marta:\nTesto corretto a mano/); assert.ok(!calls.at(-2).user.includes('Prima stesura'));
  assert.equal(pipeline.document(s.id, 1).body, 'Testo corretto a mano');
  assert.equal(toAdmin(sent).filter(m => /da approvare per/.test(m.subject) && /document/.test(m.subject)).length, 1);
});

// ---- The check of each document, before a person reads it ----

const WRONG = { esito: 'da_correggere', problemi: [{ punto: 'Manca il listino opaco', correzione: 'Aggiungi il listino opaco' }] };
const steps = (calls, from = 0) => calls.slice(from).filter(c => /lavoro|controllo|correzione/.test(c.step)).map(c => `${c.agent}:${c.step}`);

test('Elena finds something: the author corrects once, the next phase reads the corrected text, the client sees nothing of it', async () => {
  const o = setup();
  o.script.controllo = [WRONG];
  const { pipeline, calls, s, sent, readable } = await withDrafts(o);
  assert.deepEqual(steps(calls), ['marta:lavoro', 'elena:controllo', 'marta:correzione', 'luca:lavoro', 'elena:controllo']);
  const fix = calls.find(c => c.step === 'correzione');
  assert.match(fix.user, /1\. Manca il listino opaco — Aggiungi il listino opaco/); assert.match(fix.user, /Zibellino\n\nLo zafferano segreto/);
  assert.match(calls.at(-2).user, /«Documento corretto» di Marta:\nTesto del documento corretto/); assert.ok(!calls.at(-2).user.includes('zafferano'));
  const d = pipeline.document(s.id, 1);
  assert.deepEqual([d.title, d.status, d.review], ['Documento corretto', 'draft', { by: { id: 'elena', name: 'Elena' }, esito: 'da_correggere', problemi: WRONG.problemi, corretto: true }]);
  pipeline.approveDocument(s.id, 1);
  assert.ok(!/listino opaco|review|osservaz/i.test(readable()), 'the check stays inside');
  assert.ok(!/Leggi con più attenzione/.test(toAdmin(sent).at(-1).text));
});

test('Paolo checks what Elena writes', async () => {
  const o = setup();
  o.script.procedura = [{ fasi: [{ titolo: 'Collaudo', responsabile: 'elena', ore: 2 }], tempi: '' }];
  const { pipeline, calls, s } = await quoted(o);
  await pipeline.depositPaid(s.id);
  assert.deepEqual(steps(calls), ['elena:lavoro', 'paolo:controllo']);
  assert.equal(pipeline.document(s.id, 1).review.by.id, 'paolo');
});

test('a check or a correction that fails does not stop the work: the admin is told to read with care', async () => {
  const o = setup();
  o.script.controllo = [400, WRONG]; o.script.correzione = [{ titolo: 'X', testo: '' }];
  const { pipeline, s, sent } = await withDrafts(o);
  assert.equal(pipeline.view(s.id).work.status, 'done');
  assert.deepEqual([1, 2].map(n => { const { review: r, title } = pipeline.document(s.id, n); return [title, r.esito, r.corretto]; }), [['Zibellino', 'non_riuscito', false], ['Quokka', 'da_correggere', false]]);
  const mail = toAdmin(sent).at(-1).text;
  assert.match(mail, /Leggi con più attenzione/); assert.match(mail, /- Zibellino\n- Quokka/);
});

test('a text a person changed or approved during the check is never overwritten', async () => {
  for (const act of ['saveDocument', 'approveDocument']) {
    const o = setup();
    o.script.controllo = [WRONG];
    const r = await quoted(o);
    r.tenants.get(r.s.id).clients.add({ readyState: 1, send: d => {
      const m = JSON.parse(d);
      if (m.type === 'event' && m.event.type === 'PreToolUse' && m.event.summary === 'fase-1.md' && steps(r.calls).at(-1) === 'elena:controllo') r.pipeline[act](r.s.id, 1, { body: 'Scritto da una persona' });
    } });
    await r.pipeline.depositPaid(r.s.id);
    const d = r.pipeline.document(r.s.id, 1);
    assert.equal(d.body, 'Scritto da una persona'); assert.equal(d.review.corretto, false);
    assert.equal(r.pipeline.view(r.s.id).work.status, 'done');
  }
});

test('a restart goes on from the check or the correction that was missing, and pays for nothing twice', async () => {
  const o = setup();
  o.script.controllo = [WRONG];
  const { pipeline, calls, s, db } = await withDrafts(o);
  const again = async sql => {
    await new Promise(setImmediate);                               // the resume before this one has closed its queue
    db.raw.exec(sql); db.raw.prepare("UPDATE meetings SET work_status = 'running' WHERE session_id = ?").run(s.id);
    const n = calls.length; assert.equal(pipeline.resume(), 1); await pipeline.running(s.id); return steps(calls, n);
  };
  assert.deepEqual(await again('SELECT 1'), []);
  assert.deepEqual(await again('UPDATE documents SET review = NULL WHERE phase = 1'), ['elena:controllo']);
  const d = pipeline.document(s.id, 1);
  const open = JSON.stringify({ da: 'elena', ...WRONG, corretto: false, rev: d.rev });
  assert.deepEqual(await again(`UPDATE documents SET review = '${open}' WHERE phase = 0`), ['marta:correzione']);
  assert.equal(pipeline.document(s.id, 1).review.corretto, true);
});

test('checkReview: a problem counts more than an ok; no verdict is not an answer', () => {
  assert.deepEqual(checkReview({ esito: 'ok', problemi: [] }), { esito: 'ok', problemi: [] });
  assert.equal(checkReview({ esito: 'ok', problemi: WRONG.problemi }).esito, 'da_correggere');
  assert.equal(checkReview({ problemi: Array(9).fill(WRONG.problemi[0]) }).problemi.length, 5);
  for (const bad of [null, {}, { esito: 'da_correggere', problemi: [] }, { esito: 'boh' }]) assert.throws(() => checkReview(bad), /non dice se/);
});

test('each phase tells where it is, to the admin and to the client, only after the work started', async () => {
  const o = setup();
  o.script.lavoro = [ANSWERS.lavoro(), 400];
  const { pipeline, s, tenants } = await quoted(o), states = v => (v.meeting.procedure || v.procedure).fasi.map(f => f.stato), seen = new Set();
  assert.deepEqual(states(pipeline.view(s.id)), [undefined, undefined]);
  tenants.get(s.id).clients.add({ readyState: 1, send: () => seen.add(states(pipeline.view(s.id)).join()) });
  await pipeline.depositPaid(s.id);
  assert.ok(seen.has('doing,todo') && seen.has('check,doing'), [...seen].join(' | '));
  assert.deepEqual(states(pipeline.view(s.id)), ['check', 'todo'], 'stopped: nothing is under way');
  await pipeline.retry(s.id); pipeline.approveDocument(s.id, 1);
  assert.deepEqual(states(pipeline.view(s.id)), ['done', 'check']);
  assert.deepEqual(states(pipeline.publicView(s.id)), ['done', 'check']);
});

test('a document approved while its author writes another one does not stop the robot; nothing left to approve, no mail', async () => {
  const o = setup();
  o.script.procedura = [{ fasi: [{ titolo: 'Uno', responsabile: 'marta', ore: 1 }, { titolo: 'Due', responsabile: 'marta', ore: 1 }], tempi: '' }];
  const { pipeline, sent, s, tenants } = await quoted(o);
  const store = tenants.get(s.id).store, seen = [];
  // The page is told at each step: the first draft is approved as soon as the second phase is being written.
  tenants.get(s.id).clients.add({ readyState: 1, send: d => {
    const m = JSON.parse(d);
    if (m.type !== 'event') return;
    if (m.event.type === 'PreToolUse' && m.event.summary === 'fase-2.md') { pipeline.approveDocument(s.id, 1); seen.push([store.sessions.get('marta').status, store.sessions.get('marta').activity]); }
  } });
  await pipeline.depositPaid(s.id);
  assert.deepEqual(seen, [['working', 'Documento consegnato: Documento']]);
  assert.match(toAdmin(sent).at(-1).subject, /1 documento da approvare/);
  const p = await quoted();
  await p.pipeline.depositPaid(p.s.id);
  for (const n of [1, 2]) p.pipeline.approveDocument(p.s.id, n);
  p.db.raw.prepare("UPDATE meetings SET work_status = 'running' WHERE session_id = ?").run(p.s.id);
  const mails = p.sent.length;
  p.pipeline.resume(); await p.pipeline.running(p.s.id);
  assert.equal(p.sent.length, mails);
});

// ---- The meeting that discusses and decides ----

const OBJECTION = { a: 'marta', punto: 'Dieci pagine sono troppe', motivo: 'Il cliente ha venti dolci', proposta: 'Una pagina sola' };
/** Luca objects to Marta; Marta has a question for the client; Paolo decides. */
const debated = o => { o.script.riunione = [{ ...ANSWERS.riunione(), domande: ['Ci sono le foto?'] }, { ...ANSWERS.riunione(), obiezioni: [OBJECTION] }]; return drafted(o); };
const open = (pipeline, id) => pipeline.view(id).teamQuestions.map(x => ({ id: x.id, text: x.question }));

test('an objection is decided by Paolo once, and the decision binds the procedure', async () => {
  const o = setup(), { pipeline, calls, sent, s, tenants } = await debated(o);
  assert.deepEqual(calls.slice(-3).map(c => `${c.agent}:${c.step}`), ['paolo:decisioni', 'paolo:procedura', 'giulio:preventivo']);
  assert.match(calls[3].user, /- Obiezione a Marta: Dieci pagine sono troppe — Perché: Il cliente ha venti dolci — Propone: Una pagina sola/, 'who speaks later reads it');
  const asked = calls.find(c => c.step === 'decisioni').user;
  assert.match(asked, /1\. Luca a Marta: Dieci pagine sono troppe/); assert.match(asked, /- Ci sono le foto\? \(Marta\)/);
  assert.match(calls.at(-2).user, /Decisioni di Paolo sulle obiezioni, da rispettare:\n1\. Luca a Marta, «Dieci pagine sono troppe»: accolta\. Una pagina sola per i dolci \(Meno costi\)/);
  const m = pipeline.view(s.id).meeting;
  assert.deepEqual(m.objections, [{ n: 1, da: { id: 'luca', name: 'Luca' }, a: { id: 'marta', name: 'Marta' }, punto: OBJECTION.punto, motivo: OBJECTION.motivo, proposta: OBJECTION.proposta,
    decisione: { esito: 'accolta', testo: 'Una pagina sola per i dolci', motivo: 'Meno costi', per_cliente: 'Un catalogo in una pagina sola: più facile da aggiornare.' } }]);
  // The robots pass a note about it; the client can read those notes, so they do not say what it is about.
  const notes = tenants.get(s.id).store.recent.filter(e => e.type === 'CoordinationMail');
  assert.ok(notes.some(e => e.sessionId === 'luca' && e.toSession === 'marta') && notes.some(e => e.sessionId === 'paolo' && e.toSession === 'luca'));
  assert.doesNotMatch(JSON.stringify(tenants.get(s.id).store.recent), /Dieci pagine|Meno costi/);
  assert.match(toAdmin(sent)[0].text, /La squadra vorrebbe chiedere al cliente:\n- Hai già le foto\?/);
  assert.equal(toClient(sent).length, 0);
});

test('nobody objects and nobody asks: Paolo has nothing to decide and no answer is paid for', async () => {
  const { pipeline, calls, s } = await drafted();
  assert.ok(!calls.some(c => c.step === 'decisioni'));
  const v = pipeline.view(s.id);
  assert.deepEqual([v.meeting.objections, v.teamQuestions, v.answersNew], [[], [], false]);
});

test('objections: only to a colleague who already spoke, at most two, with a point', () => {
  const one = checkContribution({ ...ANSWERS.riunione(), obiezioni: [{ a: 'luca', punto: 'a sé' }, { a: ' Marta ', punto: 'x'.repeat(500) }, { a: 'marta' }, 'testo', { a: 'sara', punto: 'uno' }, { a: 'sara', punto: 'due' }] }, ['marta', 'sara']);
  assert.deepEqual(one.obiezioni.map(x => [x.a, x.punto.length]), [['marta', 300], ['sara', 3]]);
  assert.deepEqual(checkContribution({ ...ANSWERS.riunione(), obiezioni: 'no' }, ['marta']).obiezioni, []);
  assert.deepEqual(checkContribution({ ...ANSWERS.riunione(), obiezioni: [{ a: 'marta', punto: 'prima di tutti' }] }).obiezioni, []);
});

test('decisions: unknown and double numbers are dropped, at most three questions, and no hours or money in the words for the client', () => {
  const d = (n, per_cliente, esito = 'accolta') => ({ n, esito, decisione: `D${n}`, motivo: '', per_cliente });
  const x = checkDecisions({ decisioni: [d(2, 'Più semplice da usare', 'boh'), d(1, 'Risparmi 6 ore'), d(1, 'doppia'), d(9, 'non esiste'), { n: 3 }], domande_cliente: ['A?', 'A?', 'B?', 'C?', 'D?'] }, 3);
  assert.deepEqual(x.decisioni.map(y => [y.n, y.esito, y.per_cliente]), [[1, 'accolta', ''], [2, 'mediata', 'Più semplice da usare']]);
  assert.deepEqual(x.domande, ['A?', 'B?']);
  for (const text of ['Costa meno', 'Il prezzo scende', '100 € in meno', '100 euro in meno', 'Resti nel budget', 'Bastano 8h', 'Il preventivo cala']) assert.equal(checkDecisions({ decisioni: [d(1, text)] }, 1).decisioni[0].per_cliente, '', text);
  for (const text of ['Lo sviluppo parte ora dalla home', 'Allora il sito è più veloce', 'Lavora anche dal telefono', 'Un catalogo costruito su misura']) assert.equal(checkDecisions({ decisioni: [d(1, text)] }, 1).decisioni[0].per_cliente, text);
  assert.throws(() => checkDecisions({ decisioni: [] }, 1), PipelineError);
  assert.deepEqual(checkDecisions({}, 0), { decisioni: [], domande: [] });
});

test('an objection without a decision is shown to the admin, in the office and by mail', async () => {
  const o = setup();
  o.script.riunione = [ANSWERS.riunione(), { ...ANSWERS.riunione(), obiezioni: [OBJECTION, { ...OBJECTION, punto: 'Troppi colori' }] }];
  const { pipeline, sent, s } = await drafted(o), m = pipeline.view(s.id).meeting;
  assert.deepEqual([m.decided, m.objections.map(x => !!x.decisione)], [true, [true, false]]);
  assert.match(toAdmin(sent)[0].text, /Paolo non ha deciso su un’obiezione/);
});

test('when Paolo cannot decide the meeting stops there; retry asks him again and nobody else', async () => {
  const o = setup(); o.script.decisioni = [{ decisioni: [] }];
  const { pipeline, calls, s } = await debated(o);
  assert.match(pipeline.view(s.id).meeting.error, /^Paolo non è riuscito a decidere dopo la riunione/);
  assert.deepEqual(pipeline.view(s.id).teamQuestions, []);
  let before = calls.length; o.script.procedura = [400];
  await pipeline.retry(s.id);
  assert.deepEqual(calls.slice(before).map(c => c.step), ['decisioni', 'procedura']);
  before = calls.length;
  await pipeline.retry(s.id);
  assert.deepEqual(calls.slice(before).map(c => c.step), ['procedura', 'preventivo'], 'the decision is saved: it is not paid twice');
  assert.equal(pipeline.view(s.id).teamQuestions.length, 2);
});

test('the client sees decisions only with a quote, questions only when a person sent them, and nothing of the discussion', async () => {
  const o = setup(), { pipeline, sent, s } = await debated(o);
  let p = pipeline.publicView(s.id);
  assert.deepEqual([p.decisions, p.teamQuestions], [[], []]);
  await rejects(pipeline.answerTeam(s.id, [{ id: open(pipeline, s.id)[0].id, text: 'Sì' }]), 404);
  const [first] = open(pipeline, s.id);
  await rejects(pipeline.sendTeamQuestions(s.id, []), 400);
  await rejects(pipeline.sendTeamQuestions(s.id, [{ id: 999, text: 'Ciao?' }]), 409);
  await rejects(pipeline.sendTeamQuestions(s.id, [{ id: first.id, text: 'x'.repeat(301) }]), 400);
  await pipeline.sendTeamQuestions(s.id, [{ id: first.id, text: 'Hai già le foto dei dolci?' }]);
  p = pipeline.publicView(s.id);
  assert.deepEqual(p.teamQuestions, [{ id: first.id, question: 'Hai già le foto dei dolci?', answer: null }]);
  assert.equal(pipeline.view(s.id).teamQuestions.length, 1, 'the one taken out is gone');
  assert.deepEqual(p.decisions, [], 'still no quote');
  const [mail] = toClient(sent);
  assert.match(mail.subject, /Una domanda per "Sito Rossi"/); assert.match(mail.text, /- Hai già le foto dei dolci\?/);
  await pipeline.approveQuote(s.id);
  p = pipeline.publicView(s.id);
  assert.deepEqual(p.decisions, ['Un catalogo in una pagina sola: più facile da aggiornare.']);
  assert.doesNotMatch(JSON.stringify(p), /Dieci pagine|Meno costi|accolta|Contenuti in ritardo|"ore"/);
});

test('answers are given once, reach the admin, and the draft quote is written again with them', async () => {
  const o = setup(), { pipeline, calls, sent, s } = await debated(o), qs = open(pipeline, s.id);
  await rejects(async () => pipeline.redoQuote(s.id), 409, /risposte nuove/);
  await pipeline.sendTeamQuestions(s.id, qs);
  await rejects(pipeline.answerTeam(s.id, []), 400);
  await rejects(pipeline.answerTeam(s.id, [{ id: qs[0].id, text: '  ' }]), 400);
  await rejects(pipeline.answerTeam(s.id, [{ id: qs[0].id, text: 'x'.repeat(1001) }]), 400);
  const p = await pipeline.answerTeam(s.id, [{ id: qs[0].id, text: 'Sì, trenta foto' }]);
  assert.deepEqual(p.teamQuestions.map(x => x.answer), ['Sì, trenta foto', null]);
  await rejects(pipeline.answerTeam(s.id, [{ id: qs[0].id, text: 'No' }]), 409);
  assert.match(toAdmin(sent).at(-1).text, /Hai già le foto\?\nRisposta: Sì, trenta foto[^]*Rifai il preventivo/);
  assert.equal(pipeline.view(s.id).answersNew, true);
  const before = calls.length; o.script.preventivo = [400];
  await pipeline.redoQuote(s.id);
  assert.deepEqual(calls.slice(before).map(c => c.step), ['procedura', 'preventivo']);
  for (const c of calls.slice(before)) assert.match(c.user, /Risposte del cliente alle domande della squadra:\n- Hai già le foto\?\n  Risposta: Sì, trenta foto/);
  // It stopped half way: the old draft cannot be sent any more, and «Riprova» writes the new one.
  await rejects(pipeline.approveQuote(s.id), 409); await rejects(pipeline.reviseQuote(s.id, {}), 409, /rifacendo/);
  await pipeline.retry(s.id);
  const v = pipeline.view(s.id);
  assert.deepEqual(v.quotes.map(x => [x.version, x.status]), [[2, 'draft'], [1, 'superseded']]);
  assert.equal(v.meeting.status, 'done');
  await pipeline.approveQuote(s.id);
  assert.equal(pipeline.publicView(s.id).quote.version, 2);
  await rejects(async () => pipeline.redoQuote(s.id), 409, /in bozza/);
  // Later answers are read by the experts who write the documents.
  await pipeline.answerTeam(s.id, [{ id: qs[1].id, text: 'Solo ritiro in negozio' }]);
  await pipeline.depositPaid(s.id);
  assert.match(calls.at(-1).user, /Risposta: Solo ritiro in negozio/);
});

test('with automatic sending on, the questions reach the client together with the quote', async () => {
  const o = setup({ values: { price_list: 'Ora: 60 €', quote_auto_send: true } }), { pipeline, sent, s } = await debated(o);
  assert.equal(pipeline.publicView(s.id).teamQuestions.length, 2);
  assert.equal(toClient(sent).length, 1);
});

// ---- Livia, the legal texts ----

test('Livia writes the conditions with the quote, from the quote and the procedure only; the client reads them once approved', async () => {
  const o = setup({ lawyer: true, values: { agency_details: 'inKarma, sede di Prova' } }), { pipeline, calls, sent, s } = await drafted(o);
  assert.ok(!calls.find(c => c.step === 'convocazione').user.includes('livia'), 'she is not called to the meeting');
  const asked = calls.filter(c => c.agent === 'livia');
  assert.deepEqual(asked.map(c => c.step), ['legale_testi']);
  assert.match(asked[0].user, /Condizioni del servizio[^]*artt\. 1341 e 1342[^]*Totale: 2\.196,01 €[^]*Ore totali: 30[^]*sede di Prova/);
  assert.ok(!asked[0].user.includes('Mario') && !asked[0].user.includes(BRIEF.email), 'she never reads who the client is');
  const [d] = pipeline.view(s.id).documents;
  assert.deepEqual([d.n, d.legal, d.status, pipeline.view(s.id).terms], [101, true, 'draft', 'draft']);
  assert.equal(pipeline.document(s.id, 101).body, 'Il testo vale per Pasticceria Rossi.', 'the server puts the name in');
  assert.match(toAdmin(sent)[0].text, /Livia ha scritto le condizioni del servizio/);
  await pipeline.approveQuote(s.id);
  assert.equal(pipeline.publicView(s.id).terms, null);
  pipeline.approveDocument(s.id, 101);
  assert.equal(pipeline.publicView(s.id).terms, 101); assert.equal(pipeline.publicDocument(s.id, 101).legal, true);
});

test('after the work she picks the texts from an index and reads only the pieces she chose', async () => {
  const o = setup({ lawyer: true }), { pipeline, calls, s } = await drafted(o);
  await pipeline.approveQuote(s.id);
  o.script.lavoro = [{ titolo: 'Mockup', testo: `Bozze delle pagine. ${'x'.repeat(500)} FINE-MOCKUP` }, { titolo: 'Pagine', testo: `Modulo di contatto con nome ed email. ${'y'.repeat(500)} FINE-PAGINE` }];
  o.script.legale_analisi = [{ testi: [{ skill: 'privacy', perche: 'C’è un modulo di contatto', materiali: ['documento-2', 'documento-9'] }, { skill: 'condizioni' }, { skill: 'inventata' }, { skill: 'privacy' }, { skill: 'note-legali', perche: 'È un sito', materiali: [] }],
    mancano: ['Partita IVA'], da_verificare: ['Dove sono i server'] }];
  const before = calls.length;
  await pipeline.depositPaid(s.id);
  const hers = calls.slice(before).filter(c => c.agent === 'livia');
  assert.deepEqual(hers.map(c => c.step), ['legale_analisi', 'legale_testi', 'legale_testi']);
  assert.match(hers[0].user, /- documento-1: «Mockup», di Marta[^]*- documento-2: «Pagine», di Luca[^]*- cookie: /);
  assert.ok(!/FINE-|- condizioni:/.test(hers[0].user), 'the index has only the first lines');
  assert.match(hers[1].user, /Informativa privacy[^]*FINE-PAGINE/); assert.ok(!hers[1].user.includes('FINE-MOCKUP'));
  assert.ok(!hers[2].user.includes('FINE-'));
  const v = pipeline.view(s.id);
  assert.equal(v.work.status, 'done');
  assert.deepEqual(v.documents.map(d => [d.n, d.member.id]), [[1, 'marta'], [2, 'luca'], [101, 'livia'], [102, 'livia'], [104, 'livia']]);
  assert.deepEqual(v.legal, { testi: [{ titolo: 'Informativa privacy', perche: 'C’è un modulo di contatto' }, { titolo: 'Dati dell’azienda nel sito', perche: 'È un sito' }], mancano: ['Partita IVA'], verificare: ['Dove sono i server'] });
  assert.ok(!('legal' in pipeline.publicView(s.id)));
  assert.ok(!calls.some(c => c.step === 'lavoro' && c.user.includes('Il testo vale per')), 'the experts do not read the conditions');
});

test('a legal text that fails stops the run; retry writes only what is missing and does not choose again', async () => {
  const o = setup({ lawyer: true }); o.script.legale_testi = [400];
  const { pipeline, calls, s } = await drafted(o);
  assert.match(pipeline.view(s.id).meeting.error, /^Il preventivo è scritto, ma Livia non è riuscita/);
  let before = calls.length;
  await pipeline.retry(s.id);
  assert.deepEqual(calls.slice(before).map(c => c.step), ['legale_testi']);
  await pipeline.approveQuote(s.id);
  o.script.legale_analisi = [{ testi: [{ skill: 'cookie', materiali: [] }, { skill: 'diritti', materiali: [] }] }];
  o.script.legale_testi = [{ titolo: 'Cookie', testo: 'Testo' }, 400];
  await pipeline.depositPaid(s.id);
  assert.match(pipeline.view(s.id).work.error, /^Livia non è riuscita a scrivere i testi legali/);
  before = calls.length;
  await pipeline.retry(s.id);
  assert.deepEqual(calls.slice(before).map(c => c.step), ['legale_testi']);
  assert.equal(pipeline.view(s.id).work.status, 'done');
  // An answer that does not say which texts are needed is a failed step, an empty list is a decision.
  const p = setup({ lawyer: true }); p.script.legale_analisi = [{ nota: 'boh' }];
  const x = await drafted(p); await x.pipeline.approveQuote(x.s.id); await x.pipeline.depositPaid(x.s.id);
  assert.match(x.pipeline.view(x.s.id).work.error, /non dice quali testi servono/);
  await x.pipeline.retry(x.s.id);
  assert.deepEqual(x.pipeline.view(x.s.id).legal.testi, []); assert.equal(x.pipeline.view(x.s.id).work.status, 'done');
});

test('a text with a missing fact cannot be approved until a person writes it', async () => {
  const o = setup({ lawyer: true }); o.script.legale_testi = [{ titolo: 'Condizioni', testo: 'Tra [DA COMPLETARE: ragione sociale] e [NOME CLIENTE], partita IVA [DA COMPLETARE].' }];
  const { pipeline, s } = await drafted(o), d = pipeline.view(s.id).documents[0];
  assert.equal(d.gaps, 2);
  assert.throws(() => pipeline.approveDocument(s.id, 101), e => e.status === 400 && /mancano ancora 2 dati/.test(e.message));
  assert.equal(pipeline.view(s.id).documents[0].status, 'draft');
  pipeline.approveDocument(s.id, 101, { body: 'Tra inKarma e Mario Rossi.', rev: d.rev });
  assert.equal(pipeline.view(s.id).documents[0].status, 'approved');
});
