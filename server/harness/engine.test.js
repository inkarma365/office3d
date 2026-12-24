// The engine: a run survives a stop at any point, a tool is done once, a wait lasts as long as it takes, and the limits hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { loadTeam } from '../tenants.js';
import { createSettings } from '../settings.js';
import { LlmError } from '../llm.js';
import { createEngine, ToolError } from './engine.js';
import { schemaError } from './schema-check.js';

const text = { type: 'string', minLength: 1 };
const call = (name, args = {}, id = `c${Math.random()}`) => ({ id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });
const calls = (...list) => ({ role: 'assistant', content: '', tool_calls: list });
const says = content => ({ role: 'assistant', content });

/** `script[agent]` is a list of answers: a message, a function of the request, or an error to throw. */
function setup({ db = openDb(':memory:'), script = {}, kinds = {}, tools: more = {}, ...rest } = {}) {
  const settings = createSettings(db.raw, { team: loadTeam(), defaults: { model: 'base/m' } });
  const asked = [], events = [], errors = [];
  const llm = { async turn(r) {
    asked.push(structuredClone(r));
    await null;
    const next = script[r.agentId]?.shift();
    if (!next) throw new Error(`nessuna risposta per ${r.agentId}`);
    const out = typeof next === 'function' ? await next(r) : next;
    if (out instanceof Error) throw out;
    return { message: out };
  } };
  const count = db.raw.prepare('INSERT INTO project_notes (session_id, agent_id, text, created_at) VALUES (?, ?, ?, 1)');
  const tools = {
    annota: { description: 'Scrive', parameters: { type: 'object', properties: { testo: text }, required: ['testo'] }, run: (ctx, a) => { count.run(ctx.office, ctx.agent, a.testo); if (a.testo === 'rotto') throw new ToolError('Non si può.'); if (a.testo === 'baco') throw new Error('segreto interno'); } },
    chiedi: { description: 'Chiede', parameters: { type: 'object', properties: { a: text, domanda: text }, required: ['a', 'domanda'] }, run: (ctx, a) => ({ wait: `run:${ctx.start({ office: ctx.office, agent: a.a, kind: 'consulto', goal: a.domanda, parent: ctx.run.id, key: `chiedi:${ctx.run.id}:${ctx.call}` }).id}` }) },
    cliente: { description: 'Aspetta il cliente', parameters: { type: 'object', properties: {} }, run: () => ({ wait: 'cliente:1' }) },
    consegna: { description: 'Conclude', parameters: { type: 'object', properties: { esito: text }, required: ['esito'] }, run: (ctx, a) => ({ finish: a }) },
    ...more,
  };
  const done = [];
  const engine = createEngine({ db, llm: rest.llm || llm, settings, tools, systemFor: () => 'regole', onEvent: (run, e) => events.push([run.agent_id, e.type, e.tool].filter(Boolean).join(' ')), log: { log() {}, error: (...a) => errors.push(a.join(' ')) },
    kinds: { lavoro: { tools: ['annota', 'chiedi', 'cliente'], finish: 'consegna', steps: 5, onDone: (r, x) => done.push([r.id, x]) }, consulto: { tools: ['annota'], steps: 3 }, ...kinds }, perOffice: rest.perOffice });
  const office = db.createSession({ project: 'P', brief: {} }).id;
  const notes = () => db.raw.prepare('SELECT text FROM project_notes ORDER BY id').all().map(r => r.text);
  return { db, settings, engine, asked, events, errors, office, done, notes, script };
}
const go = (o, extra = {}) => o.engine.start({ office: o.office, agent: 'marta', kind: 'lavoro', goal: 'Fai la bozza', ...extra });

test('a run uses tools, asks a colleague, sleeps and ends; the colleague only sees the question', async () => {
  const o = setup({ script: {
    marta: [calls(call('annota', { testo: 'uno' }), call('chiedi', { a: 'luca', domanda: 'Quanto pesa?' })), calls(call('consegna', { esito: 'fatto' }))],
    luca: [says('Pesa poco.')],
  } });
  const run = go(o); await o.engine.idle();
  assert.deepEqual([o.engine.get(run.id).status, o.engine.get(run.id).result, o.done], ['done', { esito: 'fatto' }, [[run.id, { esito: 'fatto' }]]]);
  assert.deepEqual(o.asked[1].messages, [{ role: 'user', content: 'Quanto pesa?' }]);
  assert.deepEqual(o.asked[1].tools.map(t => t.function.name), ['annota'], 'a colleague that is asked cannot ask around');
  assert.match(o.asked[2].messages.at(-1).content, /"da":"luca","risposta":"Pesa poco\."/);
  assert.deepEqual(o.engine.log(run.id).map(e => e.type), ['message', 'system', 'message', 'message', 'message', 'message', 'message']);
  assert.deepEqual(o.notes(), ['uno']);
});

test('a wait can last weeks: a new process finds it, the answer wakes the run, and it counts once', async () => {
  const o = setup({ script: { marta: [calls(call('cliente'))] } });
  const run = go(o); await o.engine.idle();
  assert.equal(o.engine.get(run.id).status, 'waiting');
  const again = setup({ db: o.db, script: { marta: [calls(call('consegna', { esito: 'ok' }))] } });
  again.engine.resume(); await again.engine.idle();
  assert.equal(again.asked.length, 0, 'nothing to do yet');
  assert.equal(again.engine.answer('cliente:1', { approvato: true }), 1); assert.equal(again.engine.answer('cliente:1', { approvato: false }), 0);
  await again.engine.idle();
  assert.equal(again.engine.get(run.id).status, 'done'); assert.match(again.asked[0].messages.at(-1).content, /true/);
});

test('cut after any saved line, the run ends the same way and no tool is done twice', async () => {
  const script = () => ({ marta: [calls(call('annota', { testo: 'a' }, 'k1'), call('annota', { testo: 'b' }, 'k2')), calls(call('annota', { testo: 'c' }, 'k3')), calls(call('consegna', { esito: 'fine' }, 'k4'))] });
  const whole = setup({ script: script() }), run = go(whole); await whole.engine.idle();
  const log = whole.db.raw.prepare('SELECT * FROM run_events WHERE run_id = ? ORDER BY seq').all(run.id);
  const answersIn = rows => rows.filter(e => JSON.parse(e.data).role === 'assistant').length;
  for (let cut = 1; cut < log.length; cut++) {
    const o = setup({ script: { marta: script().marta.slice(answersIn(log.slice(0, cut))) } });
    const r = go(o);
    for (const e of log.slice(1, cut)) {
      o.db.raw.prepare('INSERT INTO run_events (run_id, seq, at, type, data) VALUES (?, ?, 1, ?, ?)').run(r.id, e.seq, e.type, e.data);
      const m = JSON.parse(e.data); if (m.role === 'tool') o.db.raw.prepare('INSERT INTO project_notes (session_id, agent_id, text, created_at) VALUES (?, ?, ?, 1)').run(o.office, 'marta', { k1: 'a', k2: 'b', k3: 'c' }[m.tool_call_id]);
    }
    o.db.raw.prepare("UPDATE runs SET status = 'running' WHERE id = ?").run(r.id);
    o.engine.resume(); await o.engine.idle();
    assert.deepEqual([o.engine.get(r.id).status, o.notes()], ['done', ['a', 'b', 'c']], `cut after line ${cut}`);
  }
});

test('a refused or broken tool leaves no trace in the data, and the model reads why; our own errors stay in the server log', async () => {
  const o = setup({ script: { marta: [calls(call('annota', { testo: 'rotto' }), call('annota', { testo: 'baco' }), call('annota', {}), call('annota', 'non json'), call('cancella_tutto')), calls(call('consegna', { esito: 'x' }))] } });
  go(o); await o.engine.idle();
  assert.deepEqual(o.notes(), []);
  const seen = o.asked[1].messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content).errore);
  assert.match(seen[0], /Non si può/); assert.match(seen[1], /Errore interno/); assert.match(seen[2], /manca «testo»/); assert.match(seen[3], /JSON/); assert.match(seen[4], /non esiste. Hai: annota, chiedi, cliente, consegna/);
  assert.ok(!JSON.stringify(o.asked).includes('segreto')); assert.equal(o.errors.length, 1);
});

test('the limits: steps, repeated calls, text instead of the final tool, and the tools the admin took away', async () => {
  const same = () => calls(call('annota', { testo: 'uguale' }));
  const o = setup({ script: { marta: Array.from({ length: 7 }, same), luca: [says('Ecco.'), says('Ecco!'), says('Ecco?')], sara: [calls(call('annota', { testo: 'x' })), calls(call('consegna', { esito: 'y' }))] } });
  const a = go(o); await o.engine.idle();
  assert.match(o.engine.get(a.id).error, /Marta ha usato tutti i 5 passaggi/); assert.equal(o.notes().length, 3, 'the fourth same call is refused');
  assert.deepEqual(o.asked.map(x => typeof x.toolChoice), ['string', 'string', 'string', 'string', 'object', 'object', 'object'], 'the last step can only end, with two more to correct it');
  const b = go(o, { agent: 'luca' }); await o.engine.idle();
  assert.match(o.engine.get(b.id).error, /Luca non ha concluso/); assert.match(o.asked.at(-1).messages.at(-1).content, /«consegna»/);
  o.settings.saveAgent('sara', { tools: ['chiedi'] });
  const before = o.notes().length; go(o, { agent: 'sara' }); await o.engine.idle();
  assert.equal(o.notes().length, before); assert.deepEqual(o.asked.at(-1).tools.map(t => t.function.name), ['chiedi', 'consegna']);
});

test('no credit: the run stops, who asked keeps waiting, and retry goes on without paying again', async () => {
  const o = setup({ script: { marta: [calls(call('chiedi', { a: 'luca', domanda: 'Allora?' })), calls(call('consegna', { esito: 'bene' }))], luca: [new LlmError('Tetto di spesa raggiunto', { code: 'cap' }), says('Eccomi')] } });
  const run = go(o); await o.engine.idle();
  assert.deepEqual(o.engine.of(o.office).map(r => [r.status, r.code]), [['failed', 'cap'], ['failed', 'cap']]);
  assert.equal(o.engine.retry(o.office), 2); await o.engine.idle();
  assert.equal(o.engine.get(run.id).status, 'done'); assert.equal(o.asked.length, 4);
  // A colleague that just cannot do it is different: whoever asked is told, and goes on.
  const p = setup({ script: { marta: [calls(call('chiedi', { a: 'luca', domanda: '?' })), calls(call('consegna', { esito: 'senza' }))], luca: [says(''), says(''), says('')] } });
  go(p); await p.engine.idle();
  assert.deepEqual(p.done.map(d => d[1]), [{ esito: 'senza' }]); assert.match(p.asked.at(-1).messages.at(-1).content, /"ok":false/);
});

test('stopped by the admin: nothing is asked, nothing fails, and it goes on afterwards; cancel ends everything', async () => {
  const o = setup({ script: { marta: [() => { o.settings.set('agents_paused', true); return new LlmError('fermi', { code: 'paused' }); }, calls(call('consegna', { esito: 'poi' }))] } });
  const run = go(o); await o.engine.idle();
  assert.equal(o.engine.get(run.id).status, 'queued');
  o.settings.set('agents_paused', false); o.engine.pump(); await o.engine.idle();
  assert.equal(o.engine.get(run.id).status, 'done');
  // An answer that was on its way when the admin stopped everybody: saved, not carried out, not paid for twice.
  o.script.marta.push(() => { o.settings.set('agents_paused', true); return calls(call('annota', { testo: 'dopo' }), call('consegna', { esito: 'dopo' })); });
  const late = go(o), n = o.asked.length; await o.engine.idle();
  assert.deepEqual([o.engine.get(late.id).status, o.notes()], ['queued', []]);
  o.settings.set('agents_paused', false); o.engine.pump(); await o.engine.idle();
  assert.deepEqual([o.engine.get(late.id).status, o.notes(), o.asked.length], ['done', ['dopo'], n + 1]);
  o.script.marta.push(calls(call('cliente'))); const w = go(o); await o.engine.idle();
  o.engine.cancel(o.office); assert.equal(o.engine.get(w.id).status, 'cancelled'); assert.equal(o.engine.answer('cliente:1', {}), 0);
});

test('the same key starts one run; a long conversation sheds its old results but the log keeps them', async () => {
  const big = 'x'.repeat(15_000), o = setup({ script: { marta: Array.from({ length: 9 }, (_, i) => calls(call('annota', { testo: `${i}` }))).concat(calls(call('consegna', { esito: 'z' }))) }, kinds: { lungo: { tools: ['grande'], finish: 'consegna', steps: 12 } } });
  assert.equal(go(o, { key: 'k' }).id, go(o, { key: 'k' }).id);
  o.engine.cancel(o.office); await o.engine.idle();
  o.settings.saveAgent('marta', { max_steps: 12 });
  const run = go(o);
  for (let i = 0; i < 9; i++) o.db.raw.prepare('INSERT INTO run_events (run_id, seq, at, type, data) VALUES (?, ?, 1, ?, ?)').run(run.id, i + 2, 'message', JSON.stringify(i % 2 ? { role: 'tool', tool_call_id: `t${i - 1}`, content: big } : { role: 'assistant', content: '', tool_calls: [call('annota', { testo: 'v' }, `t${i}`)] }));
  o.script.marta = [calls(call('consegna', { esito: 'z' }))]; await o.engine.idle();
  const kept = o.engine.log(run.id).filter(e => e.data.content === big).length;
  assert.equal(kept, 4); assert.equal(o.engine.get(run.id).status, 'done');
});

test('the arguments are checked: types, lengths, unknown and missing fields', () => {
  const s = { type: 'object', properties: { n: { type: 'integer', minimum: 1 }, chi: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', enum: ['a', 'b'] } }, t: { type: 'string', maxLength: 3 } }, required: ['n'] };
  assert.equal(schemaError(s, { n: 1, chi: ['a'], t: 'abc' }), null);
  for (const [v, re] of [[{}, /manca «n»/], [{ n: '1' }, /numero intero/], [{ n: 0 }, /almeno 1/], [{ n: 1, chi: [] }, /almeno 1/], [{ n: 1, chi: ['c'] }, /chi\[0\]: valori ammessi/], [{ n: 1, t: 'abcd' }, /al massimo 3/], [{ n: 1, x: 1 }, /non previsto «x»/]]) assert.match(schemaError(s, v), re);
  assert.match(schemaError(s, JSON.parse('{"n":1,"__proto__":1}')), /non previsto/);
});

test('one call can wait for several colleagues: the answers come together, in the order they were asked', async () => {
  const o = setup({ script: { marta: [calls(call('consegna', { esito: 'x' }))], nina: [calls(call('tutti')), calls(call('consegna', { esito: 'fine' }))], luca: [() => new Promise(r => setTimeout(r, 15, says('primo')))], sara: [says('secondo')] },
    kinds: { giro: { tools: ['tutti'], finish: 'consegna' } }, tools: { tutti: { description: 'Chiama tutti', parameters: { type: 'object', properties: {} }, run: ctx => ({ wait: ['luca', 'sara'].map(a => `run:${ctx.start({ office: ctx.office, agent: a, kind: 'consulto', goal: 'Allora?', parent: ctx.run.id }).id}`) }) } } });
  const run = go(o, { agent: 'nina', kind: 'giro' }), seen = await o.engine.settled(run.id);
  assert.deepEqual([seen.status, seen.result], ['done', { esito: 'fine' }]);
  assert.deepEqual(JSON.parse(o.asked.at(-1).messages.at(-1).content).map(x => x.risposta), ['primo', 'secondo']);
});

test('who waits in the process hears the end, a wait for somebody outside, a pause and a failure; a failed run gives its key to a new one', async () => {
  const o = setup({ script: { marta: [calls(call('cliente')), calls(call('consegna', { esito: 'a' }))], luca: [says(''), says(''), says(''), calls(call('consegna', { esito: 'b' }))] } });
  const a = go(o); assert.equal((await o.engine.settled(a.id)).status, 'waiting');
  o.settings.set('agents_paused', true); o.engine.answer('cliente:1', 'sì');
  assert.equal((await o.engine.settled(a.id)).status, 'queued');
  o.settings.set('agents_paused', false); o.engine.pump(); assert.equal((await o.engine.settled(a.id)).status, 'done');
  const b = go(o, { agent: 'luca', key: 'b' }), r = await o.engine.settled(b.id); assert.deepEqual([r.status, r.code], ['failed', null]);
  const c = go(o, { agent: 'luca', key: 'b' }); assert.notEqual(c.id, b.id);
  assert.deepEqual((await o.engine.settled(c.id)).result, { esito: 'b' }); assert.equal(go(o, { agent: 'luca', key: 'b' }).id, c.id);
});

// ---- What a study of other engines found in this one ----

test('a cancelled run stays cancelled, whatever its last request to the model brings', async () => {
  for (const end of [new LlmError('giù'), new LlmError('ferma', { code: 'paused' }), says('testo'), calls(call('consegna', { esito: 'tardi' }))]) {
    let o, run;
    o = setup({ script: { marta: [() => { o.engine.cancel(o.office); return end; }] } });
    run = go(o); await o.engine.idle();
    assert.equal(o.engine.get(run.id).status, 'cancelled'); assert.equal(o.engine.retry(o.office), 0);
    assert.deepEqual(o.events, ['marta start']); assert.deepEqual(o.done, []);
  }
});

test('an answer that comes before the question is kept, for that office only, and used once', async () => {
  const o = setup({ script: { marta: [calls(call('cliente')), calls(call('consegna', { esito: 'x' }))], luca: [calls(call('cliente'))] } });
  o.engine.answer('cliente:1', 'già pagato', o.office);
  const run = go(o); await o.engine.idle();
  assert.equal(o.engine.get(run.id).status, 'done'); assert.equal(o.asked[1].messages.at(-1).content, 'già pagato');
  const again = go(o, { agent: 'luca' }); await o.engine.idle(); assert.equal(o.engine.get(again.id).status, 'waiting');
  const p = setup({ script: { marta: [calls(call('cliente'))] } }), other = p.db.createSession({ project: 'Q', brief: {} }).id;
  p.engine.answer('cliente:1', 'di un altro', other);
  const alone = go(p); await p.engine.idle(); assert.equal(p.engine.get(alone.id).status, 'waiting');
});

test('a model that repeats the ids of its calls loses no answer', async () => {
  const o = setup({ script: { marta: [calls(call('chiedi', { a: 'luca', domanda: 'Uno?' }, 'call_0')), calls(call('chiedi', { a: 'luca', domanda: 'Due?' }, 'call_0')), calls(call('consegna', { esito: 'x' }, ''))], luca: [says('uno'), says('due')] } });
  const run = go(o); await o.engine.idle();
  assert.equal(o.engine.get(run.id).status, 'done'); assert.match(o.asked.at(-1).messages.at(-1).content, /due/);
});

test('who ends without waiting for a colleague sends them home; the last step may correct its own mistake', async () => {
  const o = setup({ script: { marta: [calls(call('chiedi', { a: 'luca', domanda: 'Uno?' }), call('consegna', { esito: 'x' }))] } });
  go(o); await o.engine.idle();
  assert.deepEqual(o.engine.of(o.office).map(r => r.status), ['done', 'cancelled']); assert.equal(o.asked.length, 1);
  const p = setup({ script: { marta: [...Array(4)].map((_, i) => calls(call('annota', { testo: `n${i}` }))).concat(calls(call('consegna', { esito: '' })), calls(call('consegna', { esito: 'ok' }))) } });
  const run = go(p); await p.engine.idle();
  assert.deepEqual(p.engine.get(run.id).result, { esito: 'ok' }); assert.equal(p.asked[5].toolChoice.function.name, 'consegna');
});

test('one office never takes every place, and a cut answer is not an answer', async () => {
  const slow = () => new Promise(r => setTimeout(r, 10, calls(call('consegna', { esito: 'x' })))), order = [];
  const o = setup({ perOffice: 2, script: { marta: Array(5).fill(slow) } });
  for (let i = 0; i < 4; i++) go(o);
  const other = o.db.createSession({ project: 'Q', brief: {} }).id; o.engine.start({ office: other, agent: 'marta', kind: 'lavoro', goal: 'g' });
  await o.engine.idle(); order.push(...o.asked.slice(0, 3).map(r => r.office)); assert.deepEqual(order, [o.office, o.office, other]);

  const llm = { n: 0, async turn() { return llm.n++ ? { message: says('intera') } : { message: says('a met'), cut: true }; } };
  const p = setup({ llm }); const run = go(p, { kind: 'consulto' }); await p.engine.idle(); assert.equal(p.engine.get(run.id).result, 'intera');
});
