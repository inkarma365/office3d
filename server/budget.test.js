// The spending cap of each office and «Ferma tutti»: what is set aside before a request, what an answer without a
// cost counts, the two mails, and what stops and goes on. The fake model has the prices of the default one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { loadTeam, createTenants } from './tenants.js';
import { config } from './config.js';
import { createSettings } from './settings.js';
import { createLlm, LlmError } from './llm.js';
import { createUsage } from './usage.js';
import { createBudget } from './budget.js';
import { createPipeline, PipelineError } from './pipeline.js';
import { createOutbox } from './outbox.js';
import { createWhatsapp } from './whatsapp.js';
import { createClientContacts } from './client-contacts.js';
import { createSkills } from './harness/skills.js';
import { stepOf, messageOf, goalOf, used, tool, PAGE, approveAll, quiet as settled } from './fake-model.js';
import { createApp } from './server.js';
import { AGENT_DEFAULTS } from './prompts.js';

const quiet = { log() {}, error() {}, warn() {} };
const IN = 2 / 1e6, OUT = 10 / 1e6;                                 // dollars per token (Claude Sonnet 5.5, list price, Dec 2026)
const TEXT = 'Struttura delle pagine, testi, immagini, prove sui telefoni e consegna al cliente. ';
const PHASES = ['marta', 'luca', 'davide', 'elena', 'paolo'];
// Answers as long as real ones: five experts with eight tasks each, five phases, ten items, documents of two pages.
const ANSWERS = {
  riunione: ({ body }) => used(body, 'convoca') ? { sintesi: TEXT.repeat(10), decisioni: Array.from({ length: 8 }, (_, i) => ({ punto: `${i} ${TEXT}`, decisione: TEXT, motivo: TEXT, per_cliente: TEXT })), domande_cliente: [0, 1, 2].map(n => `${n} ${TEXT}`) }
    : tool('convoca', { esperti: ['marta', 'luca', 'davide', 'sara', 'elena'].map(id => ({ id, compito: TEXT.repeat(3) })), ordine_del_giorno: Array(6).fill(TEXT) }),
  stima: () => ({ attivita: Array.from({ length: 8 }, (_, i) => ({ titolo: `${i} ${TEXT}`, ore: 6 })), rischi: Array(4).fill(TEXT), domande: Array(4).fill(TEXT) }),
  piano: () => ({ fasi: PHASES.map((responsabile, i) => ({ titolo: `Fase di ${responsabile}`, responsabile, attivita: TEXT.repeat(4), consegna: TEXT.repeat(2), ore: 20, dopo: i ? [i] : [] })), tempi: '6 settimane' }),
  preventivo: () => ({ voci: ['sito-negozio', 'sito-pagina-extra', 'sito-lingua', 'seo-analisi', 'seo-locale', 'marketing-piano', 'social-avvio', 'grafica-logo'].map(codice => ({ codice, quantita: 1 })), fuori_catalogo: [], tempi: '6 settimane', note: TEXT.repeat(4) }),
  risposta: () => ({ risposta: TEXT.repeat(4), chiede_modifiche: false }),
  lavoro: () => ({ formato: 'pagina', titolo: 'Bozza', riassunto: 'Guarda se ti piace.', contenuto: PAGE(TEXT.repeat(150)) }),
  // The dear case: every draft is corrected once.
  controllo: ({ user }) => /Era già stato chiesto/.test(user) ? { esito: 'ok', problemi: [] } : { esito: 'da_correggere', problemi: Array(5).fill({ punto: TEXT, correzione: TEXT }) },
  legale_analisi: () => ({ testi: ['privacy', 'cookie', 'note-legali', 'negozio', 'marketing', 'responsabile'].map(skill => ({ skill, perche: TEXT, materiali: ['documento-1', 'documento-2', 'documento-3', 'preventivo'] })), mancano: Array(8).fill(TEXT), da_verificare: Array(6).fill(TEXT) }),
  legale_testi: () => ({ titolo: 'Testo legale', testo: TEXT.repeat(100) }),
};
const BRIEF = { nome: 'Mario Rossi', azienda: 'Pasticceria Rossi', email: 'mario@example.com', progetto: 'Sito Rossi', servizi: ['e-commerce'],
  descrizione: TEXT.repeat(8), obiettivi: TEXT, tempi: '2 mesi', budget: '5000 €' };
const tokens = text => Math.ceil(text.length / 3.5);

/**
 * `times` multiplies the prices. `o.usage(body, content)` replaces what the model says about its cost; `o.before(step)` runs before each answer (a
 * promise holds it back; { status } refuses it).
 */
function setup({ db = openDb(':memory:'), values = {}, times = 1 } = {}) {
  const team = loadTeam(), cfg = config({ OPENROUTER_API_KEY: 'k', PUBLIC_URL: 'https://office.example.test', ADMIN_EMAIL: 'admin@example.test' });
  const settings = createSettings(db.raw, { team, defaults: { model: 'base/m' } });
  settings.setMany({ price_list: 'Ora di lavoro: 60 €', cap_before_deposit_cents: 50, cap_total_cents: 300, ...values });
  const o = { db, settings, cfg, calls: [], sent: [], errors: [], mailDown: false, before: null, usage: null };
  const log = { log() {}, warn() {}, error: (...a) => o.errors.push(a.join(' ')) };
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body), step = stepOf(body);
    o.calls.push(step);
    const refused = await o.before?.(step);
    if (refused?.status) return { ok: false, status: refused.status, text: async () => 'no', json: async () => ({}) };
    if (refused?.cut) return { ok: true, status: 200, text: async () => '', json: async () => { throw new TypeError('terminated'); } };
    const message = messageOf(body, (ANSWERS[step] || (() => ({ ok: true })))({ body, user: goalOf(body) })), content = message.tool_calls?.[0].function.arguments || message.content;
    const prompt = tokens(JSON.stringify([body.messages, body.tools])), completion = tokens(content);
    const usage = o.usage ? o.usage(body, content) : { prompt_tokens: prompt, completion_tokens: completion, cost: (prompt * IN + completion * OUT) * times };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message, finish_reason: 'stop' }], usage }), text: async () => '' };
  };
  const mailer = { configured: true, send: async m => { if (o.mailDown) return { sent: false }; o.sent.push(m); return { sent: true }; } };
  o.mailer = mailer;
  o.usageOf = createUsage(db.raw, { log });
  o.budget = createBudget({ db, settings, mailer, cfg, log });
  o.llm = createLlm({ cfg, settings, usage: o.usageOf, budget: o.budget, fetchImpl, sleep: async () => { await o.sleeping?.(); } });
  o.tenants = createTenants({ db, team });
  o.pipeline = createPipeline({ db, llm: o.llm, usage: o.usageOf, budget: o.budget, settings, team, tenants: o.tenants, mailer, cfg, log,
    outbox: createOutbox({ db, mailer, whatsapp: createWhatsapp({}), contacts: createClientContacts(db.raw), cfg, log }), skills: createSkills(db.raw, { settings }) });
  o.office = () => { const s = db.createSession({ clientName: BRIEF.nome, company: BRIEF.azienda, email: BRIEF.email, project: BRIEF.progetto, brief: BRIEF }); o.tenants.get(s.id); return s.id; };
  o.ask = office => o.llm.chat({ agentId: 'giulio', step: 'risposta', office, json: true });
  o.capMails = () => o.sent.filter(m => /tetto/.test(m.subject)).map(m => m.subject);
  /** Writes one answer of the past straight into the table, with as many tokens as that money buys. */
  o.spend = (office, cost) => o.usageOf.record({ office, agentId: 'paolo', step: 'lavoro', model: 'base/m', usage: { prompt_tokens: 0, completion_tokens: Math.round(cost / OUT), cost } });
  o.payDeposit = id => {
    const quote = db.raw.prepare("SELECT * FROM quotes WHERE session_id = ? AND status = 'sent'").get(id);
    db.raw.prepare("INSERT INTO payments (session_id, quote_id, kind, amount_cents, method, status, created_at, paid_at) VALUES (?, ?, 'deposit', ?, 'manual', 'paid', 1, 1)").run(id, quote.id, quote.deposit_cents);
  };
  return o;
}
const DEFAULT_CAPS = { cap_before_deposit_cents: 150, cap_total_cents: 1000 };
const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));
const code = c => err => err instanceof LlmError && err.code === c;
const until = async (fn, what) => { for (let i = 0; i < 400; i++) { if (fn()) return; await tick(); } assert.fail(`timeout: ${what}`); };

test('a normal project fits the default caps: meeting, plan, quote and conditions under the first, five drafts corrected once and six legal texts under the total', async t => {
  const o = setup({ values: DEFAULT_CAPS }), id = o.office();
  assert.equal(AGENT_DEFAULTS.member.max_tokens, 4000, 'the numbers of this test follow the default length of the answers');
  const biggest = { first: 0, total: 0 }, reserve = o.budget.reserve;
  o.budget.reserve = (office, body) => { const { which } = o.budget.of(office), hold = reserve(office, body); biggest[which] = Math.max(biggest[which], hold.usd); return hold; };
  await o.pipeline.start(id);
  assert.equal(o.pipeline.view(id).meeting.error, null);
  assert.deepEqual(o.calls, ['riunione', 'stima', 'stima', 'stima', 'stima', 'stima', 'riunione', 'piano', 'preventivo', 'legale_testi']);
  const meeting = o.budget.of(id);
  assert.equal(meeting.which, 'first');
  assert.ok(meeting.spent < 0.5, `the meeting costs ${meeting.spent}`);
  await o.pipeline.approveQuote(id);
  await o.pipeline.ask(id, 'È incluso il dominio?');
  o.payDeposit(id);
  await o.pipeline.depositPaid(id); await approveAll(o.pipeline, id);
  const all = o.budget.of(id);
  assert.equal(o.pipeline.view(id).work.status, 'done');
  assert.equal(all.which, 'total');
  assert.equal(o.calls.filter(c => c === 'legale_testi').length, 7);
  assert.equal(o.calls.filter(c => c === 'lavoro').length, 10);
  assert.ok(all.spent < 3, `the whole project costs ${all.spent}`);
  assert.deepEqual(o.capMails(), []);
  t.diagnostic(`meeting ${meeting.spent.toFixed(3)} $, biggest reservation ${biggest.first.toFixed(3)} $ (cap 1.50); whole project ${all.spent.toFixed(3)} $, biggest reservation ${biggest.total.toFixed(3)} $ (cap 10.00)`);
});

test('with a model that costs two and a half times as much, a normal meeting still fits under the first cap', async t => {
  const o = setup({ times: 2.5, values: DEFAULT_CAPS }), id = o.office();
  await o.pipeline.start(id);
  assert.equal(o.pipeline.view(id).meeting.error, null);
  t.diagnostic(`meeting at 5 $ and 25 $ per million: ${o.budget.of(id).spent.toFixed(3)} $`);
});

test('even with every answer as long as it may be, the meeting still fits under the first cap', async t => {
  const o = setup({ values: DEFAULT_CAPS }), id = o.office();
  o.usage = body => { const prompt = tokens(JSON.stringify(body.messages)); return { prompt_tokens: prompt, completion_tokens: body.max_tokens, cost: prompt * IN + body.max_tokens * OUT }; };
  await o.pipeline.start(id);
  assert.equal(o.pipeline.view(id).meeting.status, 'done');
  t.diagnostic(`longest meeting ${o.budget.of(id).spent.toFixed(3)} $`);
});

test('one short answer with an odd price does not make every request look expensive', async () => {
  const o = setup(), id = o.office();
  o.usageOf.record({ office: o.office(), agentId: 'nina', step: 'accoglienza', model: 'base/m', usage: { prompt_tokens: 10, completion_tokens: 0, cost: 0.02 } });
  await o.ask(id);
  assert.equal(o.calls.length, 1);
});

test('two requests at the same time cannot count on the same money', async () => {
  const o = setup(), id = o.office(), other = o.office();
  o.spend(id, 0.40);                                                // a request may cost about 0,04 $
  const open = []; o.before = () => new Promise(r => open.push(r));
  const waiting = [o.ask(id), o.ask(id)];                           // about 0,08 $ of the 0,10 $ left are set aside
  await assert.rejects(o.ask(id), code('cap'));
  assert.equal(o.calls.length, 2, 'the third request never left');
  o.before = null;
  await o.ask(other);                                               // another office has its own money
  assert.equal(o.calls.length, 3);
  open.forEach(go => go()); await Promise.all(waiting);
  assert.ok(o.budget.of(id).spent < 0.5);
});

test('the real cost replaces the reservation, and a failed request frees it', async () => {
  const o = setup(), id = o.office();
  o.spend(id, 0.44);         // room for one request at a time
  o.usage = () => ({ prompt_tokens: 100, completion_tokens: 10, cost: 0.0003 });
  for (let i = 0; i < 3; i++) await o.ask(id);                      // three in a row: nothing stays set aside
  o.before = () => ({ status: 400 });
  for (let i = 0; i < 3; i++) await assert.rejects(o.ask(id), /OpenRouter 400/);
  o.before = null;
  await o.ask(id);
  assert.ok(Math.abs(o.budget.of(id).spent - 0.4412) < 1e-9);
});

test('a request whose answer got lost counts for its likely highest cost, a refused one for nothing', async () => {
  const o = setup(), id = o.office();
  o.before = async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); };
  await assert.rejects(o.ask(id), /non ha finito in tempo/);
  assert.equal(o.calls.length, 1, 'the same slow answer is not paid for twice');
  const late = o.budget.of(id);
  assert.ok(late.spent > 0 && late.spent === late.estimated, 'estimated');
  assert.equal(o.usageOf.ofOffice(id).unpriced, 1);
  const cut = o.office();
  o.before = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } }); };
  await assert.rejects(o.ask(cut), /non raggiungibile/);
  assert.ok(o.budget.of(cut).spent > 0, 'the connection broke after the request left');
  const half = o.office();
  o.before = async () => ({ cut: true });
  await assert.rejects(o.ask(half), /risposta vuota/);
  assert.ok(o.budget.of(half).spent > 0, 'the answer broke off half way');
  const other = o.office();
  o.before = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };
  await assert.rejects(o.ask(other), /non raggiungibile/);
  assert.equal(o.budget.of(other).spent, 0);
});

test('an answer without a cost counts: its tokens at the price of the model, or the reservation when it says nothing', async () => {
  const o = setup(), id = o.office();
  o.spend(o.office(), 0.1);                                         // the price of the model, seen in another office
  o.usage = () => ({ prompt_tokens: 1000, completion_tokens: 1000 });
  await o.ask(id);
  assert.ok(Math.abs(o.budget.of(id).spent - 0.012) < 1e-9);
  assert.equal(o.usageOf.ofOffice(id).usd, 0, 'the known sum stays what OpenRouter said');
  o.usage = () => undefined;
  await o.ask(id);
  assert.ok(o.budget.of(id).spent > 0.05, 'the longest answer possible: 4000 tokens at 10 $ per million');
  assert.equal(o.budget.of(id).estimated, o.budget.of(id).spent);
  await assert.rejects(async () => { for (let i = 0; i < 40; i++) await o.ask(id); }, code('cap'));
  assert.ok(o.calls.length < 20, 'the cap is not passed in silence');
});

test('a model never seen counts a high price, and an old row with no size counts too', () => {
  const o = setup(), id = o.office();
  const hold = o.budget.reserve(id, { model: 'new/model', max_tokens: 4000, messages: [{ role: 'user', content: 'x'.repeat(3000) }] });
  assert.ok(hold.usd > 0.104 && hold.usd < 0.107, `1000 tokens at 5 $ and 4000 at 25 $ per million: ${hold.usd}`);
  hold.release(); hold.release();
  o.usageOf.record({ office: id, agentId: 'paolo', step: 'lavoro', model: 'new/model' });
  assert.ok(o.budget.of(id).spent > 0.1);
});

test('a cost that cannot be saved stays set aside', async () => {
  const o = setup(), id = o.office(), record = o.usageOf.record;
  o.spend(id, 0.40);
  o.usageOf.record = () => false;
  await o.ask(id); await o.ask(id);
  await assert.rejects(o.ask(id), code('cap'));
  o.usageOf.record = record;
});

test('a new attempt inside the same request does not start when the cap is reached or the agents are stopped', async () => {
  const o = setup(), id = o.office();
  o.before = () => ({ status: 500 });
  o.sleeping = () => o.spend(id, 0.49);                             // another answer arrives while this one waits to try again
  await assert.rejects(o.ask(id), code('cap'));
  assert.equal(o.calls.length, 1);
  const free = o.office();
  o.sleeping = () => o.settings.set('agents_paused', true);
  await assert.rejects(o.ask(free), code('paused'));
  assert.equal(o.calls.length, 2);
});

test('an empty answer that OpenRouter billed counts', async () => {
  const db = openDb(':memory:'), o = setup({ db }), id = o.office();
  let n = 0;
  const llm = createLlm({ cfg: o.cfg, settings: o.settings, usage: o.usageOf, budget: o.budget, sleep: async () => {}, fetchImpl: async () => { n++; return { ok: true, status: 200, json: async () => ({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 0, cost: 0.02 } }) }; } });
  await assert.rejects(llm.chat({ agentId: 'giulio', step: 'risposta', office: id }), /risposta vuota/);
  assert.equal(n, 3);
  assert.ok(Math.abs(o.budget.of(id).spent - 0.06) < 1e-9);
});

test('one mail at 80% and one at 100%, once per office and per cap; a mail that did not leave tries again', async () => {
  const o = setup(), id = o.office();
  o.spend(id, 0.39); o.budget.look(id); await tick();
  assert.deepEqual(o.capMails(), []);
  o.mailDown = true;
  o.spend(id, 0.02); o.budget.look(id); await tick();
  o.mailDown = false;
  for (let i = 0; i < 3; i++) o.budget.look(id);
  await tick();
  assert.deepEqual(o.capMails(), ['Office3D: spesa all’80% del tetto per «Sito Rossi»']);
  assert.match(o.sent[0].text, /0,41 \$: il tetto prima dell’acconto è 0,50 \$/);
  assert.ok(!o.sent[0].text.includes(BRIEF.email));
  o.spend(id, 0.10);
  for (let i = 0; i < 3; i++) { o.budget.look(id); await assert.rejects(o.ask(id), code('cap')); }
  await tick();
  assert.equal(o.capMails().length, 2);
  assert.match(o.capMails()[1], /tetto di spesa raggiunto/);
  o.settings.set('cap_before_deposit_cents', 60);                   // a new cap has its own two mails
  o.budget.look(id); o.budget.look(id); await tick();
  assert.equal(o.capMails().length, 3);
  o.settings.set('cap_before_deposit_cents', 50);                   // the old one has already had them
  o.budget.look(id); await tick();
  assert.equal(o.capMails().length, 3);
  // Straight to 100%: the mail at 80% does not come after it.
  const fast = o.office();
  o.spend(fast, 0.7); o.budget.look(fast); await tick();
  o.db.raw.prepare('UPDATE model_calls SET cost_usd = 0.42 WHERE session_id = ?').run(fast);
  o.budget.look(fast); await tick();
  assert.equal(o.capMails().length, 4);
});

test('at the cap the meeting stops with a clear reason, keeps what is done, and goes on after the admin raises it', async () => {
  const o = setup(), id = o.office();
  o.spend(id, 0.42);
  await o.pipeline.start(id); await tick();
  const v = o.pipeline.view(id), done = v.meeting.contributions.length;
  assert.equal(v.meeting.status, 'error');
  assert.match(v.meeting.error, /^Tetto di spesa raggiunto: l’ufficio ha speso 0,\d\d \$ e il tetto prima dell’acconto è 0,50 \$/);
  assert.ok(v.budget.spent <= 0.5);
  assert.ok(done >= 1 && done < 5, `${done} turns are kept`);
  assert.equal(o.capMails().filter(s => /raggiunto/.test(s)).length, 1);
  assert.ok(!o.sent.some(m => /si è fermata/.test(m.subject)), 'one mail is enough');
  const before = o.calls.length;
  await o.pipeline.retry(id);                                       // the cap is the same: nothing leaves
  assert.equal(o.calls.length, before);
  o.settings.set('cap_before_deposit_cents', 100);
  await o.pipeline.retry(id);
  assert.equal(o.pipeline.view(id).meeting.status, 'done');
  assert.deepEqual([o.calls.filter(s => s === 'stima').length, o.calls.filter(s => s === 'riunione').length], [5, 2], 'no turn is paid twice');
});

test('the convocation stops at the cap too: it does not fall back to the table of services', async () => {
  const o = setup(), id = o.office();
  o.spend(id, 0.5);
  await o.pipeline.start(id);
  assert.match(o.pipeline.view(id).meeting.error, /^Tetto di spesa raggiunto/);
  assert.deepEqual(o.pipeline.view(id).meeting.attendees, []);
  assert.equal(o.calls.length, 0);
});

test('the paid deposit moves the office from the first cap to the total one, which counts everything', async () => {
  const o = setup(), id = o.office();
  await o.pipeline.start(id); await o.pipeline.approveQuote(id);
  o.spend(id, 0.5);
  await assert.rejects(o.ask(id), code('cap'));
  o.payDeposit(id);
  const at = o.budget.of(id);
  assert.equal(at.which, 'total'); assert.equal(at.cap_cents, 300); assert.ok(at.spent > 0.5);
  o.settings.set('cap_total_cents', Math.ceil(at.spent * 100) + 45);   // room for some drafts, not for all of them
  await o.pipeline.depositPaid(id); await approveAll(o.pipeline, id);
  const v = o.pipeline.view(id);
  assert.equal(v.work.status, 'error'); assert.match(v.work.error, /^Tetto di spesa raggiunto: .*il tetto totale per ufficio/);
  const kept = v.tasks.filter(t => t.status === 'done').length; assert.ok(kept >= 1 && kept < 5, `${kept} drafts are kept`);
  await until(() => o.sent.some(m => /tetto di spesa raggiunto/.test(m.subject) && /approvazione/.test(m.text)), 'the cap mail that names the drafts');
  o.settings.set('cap_total_cents', 1000);
  await o.pipeline.retry(id); await approveAll(o.pipeline, id);
  assert.equal(o.pipeline.view(id).work.status, 'done');
  assert.equal(o.calls.filter(s => s === 'lavoro').length, 10, 'each draft and its correction, once');
});

test('at the cap, or while the agents are stopped, a question of the client goes to a person instead of asking to retry', async () => {
  const o = setup(), id = o.office();
  await o.pipeline.start(id); await o.pipeline.approveQuote(id);
  o.spend(id, 0.5); o.sent.length = 0;
  const calls = o.calls.length, r = await o.pipeline.ask(id, 'Quanto dura il progetto?');
  assert.deepEqual([r.answer, r.questionsLeft], [null, 9]);
  o.settings.set('agents_paused', true);
  await o.pipeline.ask(id, 'E la grafica?');
  await until(() => o.capMails().length === 1, 'the mail about the cap');
  const mails = o.sent.filter(m => /rispondi a una domanda/.test(m.subject));
  assert.equal(mails.length, 2);
  assert.match(mails[0].text, /tetto di spesa/); assert.match(mails[0].text, /Quanto dura il progetto\?/);
  assert.match(mails[1].text, /agenti sono fermi/);
  assert.equal(o.calls.length, calls, 'nothing went to the model');
  assert.deepEqual(o.pipeline.publicView(id).questions.map(x => x.answer), [null, null]);
  const cap = o.sent.find(m => /tetto di spesa raggiunto/.test(m.subject));
  assert.match(cap.text, /Se la riunione o il lavoro si è fermato/); assert.match(cap.text, /vale per tutti gli uffici/);
});

test('the client never reads about the money spent on the model', async () => {
  const o = setup(), id = o.office();
  await o.pipeline.start(id); await o.pipeline.approveQuote(id);
  o.spend(id, 0.5);
  assert.equal((await o.pipeline.ask(id, 'Quanto dura?')).answer, null);
  const seen = JSON.stringify(o.pipeline.publicView(id));
  assert.doesNotMatch(seen, /budget|cost|tetto|spes[ao]|\$|paused/i);
  const stopped = o.office();
  o.spend(stopped, 0.5); await o.pipeline.start(stopped);
  assert.equal(o.pipeline.publicView(stopped).meeting.status, 'pending');
  assert.doesNotMatch(JSON.stringify(o.pipeline.publicView(stopped)), /tetto|\$/i);
  assert.doesNotMatch(JSON.stringify(o.tenants.get(stopped).store.snapshot?.() ?? {}), /tetto/i);
});

test('«Ferma tutti» during a run: it stops at the next request, with no error and no mail, then goes on by itself', async () => {
  const o = setup(), id = o.office();
  o.before = step => { if (step === 'piano') o.settings.set('agents_paused', true); };
  await o.pipeline.start(id);
  let v = o.pipeline.view(id);
  assert.equal(o.calls.length, 8, 'the answer already on its way is kept, nothing else leaves');
  assert.equal(v.meeting.procedure, null, 'and is carried out only afterwards');
  assert.equal(v.meeting.status, 'pending'); assert.equal(v.meeting.error, null); assert.equal(v.agents_paused, true);
  assert.deepEqual(o.sent, []);
  assert.throws(() => o.pipeline.retry(id), e => e.status === 409 && /Riaccendi/.test(e.message));
  assert.equal(o.pipeline.resume(), 0);
  o.before = null;
  o.settings.set('agents_paused', false);
  await o.pipeline.resumeAfterPause();
  v = o.pipeline.view(id);
  assert.equal(v.meeting.status, 'done');
  assert.equal(o.calls.length, 10, 'nothing is asked twice');
});

test('while the agents are stopped new meetings and paid work wait; afterwards one office goes after the other, and old errors stay', async () => {
  const o = setup(), broken = o.office(), paid = o.office();
  o.before = step => step === 'piano' ? { status: 400 } : null;
  await o.pipeline.start(broken);
  assert.equal(o.pipeline.view(broken).meeting.status, 'error');
  o.before = null;
  await o.pipeline.start(paid); await o.pipeline.approveQuote(paid); o.payDeposit(paid);
  const before = o.calls.length;
  o.settings.set('agents_paused', true);
  const a = o.office(), b = o.office();
  await o.pipeline.start(a); await o.pipeline.start(b); await o.pipeline.depositPaid(paid);
  assert.equal((await o.pipeline.ask(paid, 'Ci siete?')).answer, null);
  assert.equal(o.calls.length, before, 'no request leaves');
  assert.equal(o.pipeline.view(a).meeting.status, 'pending');
  assert.equal(o.pipeline.view(paid).work.status, 'running'); assert.equal(o.pipeline.view(paid).work.error, null);
  let most = 0;
  o.before = async () => { most = Math.max(most, [a, b, paid, broken].filter(id => o.pipeline.running(id)).length); await tick(1); };
  o.settings.set('agents_paused', false);
  const first = o.pipeline.resumeAfterPause();
  assert.equal(o.pipeline.resumeAfterPause(), first, 'one queue, also with two clicks');
  await first;
  assert.equal(most, 1, 'one office at a time');
  assert.equal(o.pipeline.view(a).meeting.status, 'done'); assert.equal(o.pipeline.view(b).meeting.status, 'done');
  await settled(o.pipeline, paid);
  assert.deepEqual([o.pipeline.view(paid).work.status, o.pipeline.view(paid).tasks[0].status], ['running', 'admin'], 'the paid work goes on until a person must read');
  assert.equal(o.pipeline.view(broken).meeting.status, 'error', 'it had stopped for another reason');
});

test('stopped again while the queue runs, then restarted: every office still gets its turn', async () => {
  const o = setup({ values: { agents_paused: true } }), a = o.office(), b = o.office();
  await o.pipeline.start(a); await o.pipeline.start(b);
  o.before = () => { if (o.calls.length === 3) o.settings.set('agents_paused', true); };
  o.settings.set('agents_paused', false);
  await o.pipeline.resumeAfterPause();
  assert.equal(o.calls.length, 3);
  o.before = null; o.settings.set('agents_paused', false);
  await o.pipeline.resumeAfterPause();
  for (const id of [a, b]) assert.equal(o.pipeline.view(id).meeting.status, 'done');
});

test('a start of the server resumes one office after the other too', async () => {
  const o = setup(), ids = [o.office(), o.office(), o.office()];
  o.settings.set('agents_paused', true);
  for (const id of ids) await o.pipeline.start(id);
  o.settings.set('agents_paused', false);
  let most = 0;
  o.before = () => { most = Math.max(most, ids.filter(id => o.pipeline.running(id)).length); };
  assert.equal(o.pipeline.resume(), 3);
  await until(() => ids.every(id => o.pipeline.view(id).meeting.status === 'done'), 'the three meetings');
  assert.equal(most, 1);
});

test('the deposit arrives while the meeting still sends its mail: the work starts right after', async () => {
  const o = setup({ values: { quote_auto_send: true, cap_total_cents: 1000 } }), id = o.office();
  let paid = null;
  const send = o.mailer.send;
  o.mailer.send = async m => { if (!paid && /preventivo/i.test(m.subject)) { o.payDeposit(id); paid = o.pipeline.depositPaid(id); } return send(m); };
  await o.pipeline.start(id);
  assert.ok(paid, 'the deposit came during the run');
  await paid; await settled(o.pipeline, id);
  const v = o.pipeline.view(id);
  assert.deepEqual([v.work.status, v.tasks[0].status, v.meeting.status], ['running', 'admin', 'done']);
});

test('a restart of the server while the agents are stopped loses nothing and asks nothing', async () => {
  const o = setup(), id = o.office(), fresh = o.office();
  o.before = () => { if (o.calls.length === 4) o.settings.set('agents_paused', true); };
  await o.pipeline.start(id); await o.pipeline.start(fresh);
  const again = setup({ db: o.db });                                // the same database, a new process
  assert.equal(again.settings.get('agents_paused'), true);
  assert.equal(again.pipeline.resume(), 0);
  await tick(20);
  assert.equal(again.calls.length, 0);
  assert.deepEqual(again.errors, [], 'no loop over errors');
  again.settings.set('agents_paused', false);
  await again.pipeline.resumeAfterPause();
  for (const x of [id, fresh]) assert.equal(again.pipeline.view(x).meeting.status, 'done');
  assert.equal(o.calls.length + again.calls.length, 20, 'two meetings of ten requests, none repeated');
});

test('through the real server: Nina answers with a fixed text while stopped, and the admin route restarts what waited', async t => {
  const db = openDb(':memory:'), calls = [];
  const cfg = config({ PORT: '0', PUBLIC_URL: 'https://office.example.test', OPENROUTER_API_KEY: 'test', ADMIN_TOKEN: 'admin-secret' });
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body); calls.push(body);
    const step = stepOf(body);
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: messageOf(body, step ? ANSWERS[step]({ body, user: goalOf(body) }) : 'Certo!') }], usage: { prompt_tokens: 1000, completion_tokens: 300, cost: 0.005 } }), text: async () => '' };
  };
  const app = createApp({ cfg, db, team: loadTeam(), mailer: { configured: true, send: async () => ({ sent: true }) }, fetchImpl, log: quiet });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(() => app.close());
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${app.server.address().port}${p}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const admin = { Authorization: 'Bearer admin-secret' }, set = v => call('PUT', '/api/admin/settings', v, admin), chat = b => call('POST', '/api/onboarding/chat', b);
  assert.equal((await call('PUT', '/api/admin/settings', { agents_paused: true })).status, 401);
  const open = (await chat({})).body;
  await chat({ chatId: open.chatId, text: 'Ciao' });
  assert.equal(calls.length, 1);

  assert.equal((await set({ agents_paused: true, price_list: 'Ora: 60 €' })).body.settings.agents_paused, true);
  for (const b of [{}, { text: 'Buongiorno' }, { chatId: open.chatId, text: 'Ci sei?' }]) {
    const r = await chat(b);
    assert.equal(r.status, 200); assert.match(r.body.reply, /in pausa[\s\S]*info@inkarma\.it/); assert.equal(r.body.done, false);
  }
  assert.equal(db.getChat(open.chatId).turns, 1, 'no turn is used up');
  const s = db.createSession({ clientName: 'Mario', email: 'mario@example.com', project: 'Sito Rossi', brief: BRIEF });
  await app.pipeline.start(s.id);
  assert.equal(calls.length, 1, 'no request leaves while stopped');

  await set({ agents_paused: false });
  await until(() => app.pipeline.view(s.id).meeting.status === 'done', 'the meeting that waited');
  const seen = await call('GET', `/api/admin/sessions/${s.id}`, undefined, admin);
  assert.equal(seen.body.budget.cap_cents, 150); assert.ok(Math.abs(seen.body.budget.spent - 0.05) < 1e-9);
  const client = await call('GET', `/api/s/${s.id}/project`, undefined, { Authorization: `Bearer ${s.viewer}` });
  assert.equal(client.status, 200);
  assert.doesNotMatch(JSON.stringify(client.body), /budget|cap_cents|cost|paused/);

  const n = calls.length;
  assert.equal((await chat({ chatId: open.chatId, text: 'E ora?' })).body.reply, 'Certo!', 'the same chat goes on');
  assert.equal(calls.length, n + 1);
});

test('the office opens and the agents stop in the same chat turn: the client still gets the link', async () => {
  const { runTurn } = await import('./onboarding.js');
  const args = JSON.stringify({ nome: 'Mario', email: 'mario@example.com', progetto: 'Sito', descrizione: 'Un sito' });
  let n = 0;
  const llm = { chat: async () => { if (n++) throw new LlmError('fermi', { code: 'paused' }); return { content: '', tool_calls: [{ id: '1', function: { name: 'salva_brief', arguments: args } }] }; } };
  const out = await runTurn({ llm, messages: [], text: 'Confermo', openSession: async () => ({ id: 'x', url: 'https://office.example.test/s/x', mailed: true }) });
  assert.equal(out.session.id, 'x'); assert.match(out.reply, /link/);
});
