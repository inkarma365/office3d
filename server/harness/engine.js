// The engine of the agents: a loop of «model, tools, model» that can stop at any moment and go on days later.
//
// - A run is one agent with one goal. Everything it says and reads is a row of run_events, written before anything
//   else happens; the conversation is always rebuilt from there. The process keeps no state worth saving.
// - A tool is a plain synchronous function that only touches the database. Its writes, its result and the end of the
//   run commit together, so a restart never repeats a tool and never loses one. Mail, WhatsApp and the like are rows
//   that somebody else sends later (server/outbox.js).
// - A tool may answer later: { wait: key }. The run sleeps, for seconds or for weeks, until answer(key, …). A question
//   to a colleague, the approval of a client and a payment are the same thing here.
// - The kind of run says which tools exist and which one ends it; the agent's settings can only take tools away.
import { createHash } from 'node:crypto';
import { schemaError } from './schema-check.js';
import { isObject } from '../lib.js';

/** A tool refuses: the model reads the message and can try again. */
export class ToolError extends Error { constructor(message) { super(message); this.name = 'ToolError'; } }

const MAX_RESULT = 24_000;                                         // characters of one tool result
const KEEP_RESULTS = 6, CLEAR_OVER = 60_000;                       // older results leave the prompt when it grows past this
const SAME_CALL = 3;                                               // the same call, over and over, is a loop
const NUDGES = 2;
const GONE = '[Risultato tolto per fare spazio. Se ti serve ancora, richiama lo strumento.]';

export function createEngine({ db, llm, settings, tools, kinds, systemFor, onEvent = () => {}, log = console, now = () => Date.now(), parallel = 4 }) {
  const raw = db.raw;
  const q = {
    get: raw.prepare('SELECT * FROM runs WHERE id = ?'),
    byKey: raw.prepare('SELECT * FROM runs WHERE key = ?'),
    add: raw.prepare(`INSERT INTO runs (session_id, agent_id, kind, parent_id, key, data, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`),
    status: raw.prepare('UPDATE runs SET status = ?, error = ?, updated_at = ? WHERE id = ?'),
    done: raw.prepare("UPDATE runs SET status = 'done', result = ?, error = NULL, updated_at = ? WHERE id = ?"),
    step: raw.prepare('UPDATE runs SET steps = steps + 1, updated_at = ? WHERE id = ?'),
    queued: raw.prepare("SELECT id FROM runs WHERE status = 'queued' ORDER BY id"),
    office: raw.prepare('SELECT * FROM runs WHERE session_id = ? ORDER BY id'),
    interrupted: raw.prepare("UPDATE runs SET status = 'queued' WHERE status = 'running'"),
    events: raw.prepare('SELECT seq, at, type, data FROM run_events WHERE run_id = ? ORDER BY seq'),
    addEvent: raw.prepare('INSERT INTO run_events (run_id, seq, at, type, data) VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM run_events WHERE run_id = ?), ?, ?, ?)'),
    waits: raw.prepare('SELECT call_id, key FROM run_waits WHERE run_id = ?'),
    addWait: raw.prepare('INSERT INTO run_waits (run_id, call_id, key) VALUES (?, ?, ?)'),
    waiting: raw.prepare('SELECT run_id, call_id FROM run_waits WHERE key = ?'),
    dropWait: raw.prepare('DELETE FROM run_waits WHERE run_id = ? AND call_id = ?'),
    dropWaits: raw.prepare('DELETE FROM run_waits WHERE run_id = ?'),
  };
  let depth = 0;
  /** Everything inside commits or nothing does. Inside another one it is a savepoint, so a refused tool leaves no trace. */
  const tx = fn => {
    const outer = !raw.isTransaction, name = `harness_${depth++}`;
    raw.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`);
    try { const out = fn(); raw.exec(outer ? 'COMMIT' : `RELEASE ${name}`); return out; }
    catch (err) { raw.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`); throw err; }
    finally { depth--; }
  };
  const lastSystem = raw.prepare("SELECT data FROM run_events WHERE run_id = ? AND type = 'system' ORDER BY seq DESC LIMIT 1");
  const parse = r => r && { ...r, data: JSON.parse(r.data), result: r.result === null ? null : JSON.parse(r.result) };
  const get = id => parse(q.get.get(id));
  const record = (id, type, data) => q.addEvent.run(id, id, now(), type, JSON.stringify(data));
  const say = (run, type, extra) => { try { onEvent(run, { type, ...extra }); } catch (err) { log.error(`[harness] ${run.id}: evento non mostrato:`, err.message); } };
  const kindOf = run => kinds[run.kind] || (() => { throw new Error(`Tipo di lavoro sconosciuto: ${run.kind}`); })();

  /** The tools of a run: those of its kind that the agent may use, and the one that ends it. */
  function toolsOf(run) {
    const kind = kindOf(run), own = settings.agent(run.agent_id)?.tools ?? null;
    const names = (kind.tools || []).filter(n => tools[n] && (own === null || tools[n].always || own.includes(n)));
    if (kind.finish) names.push(kind.finish);
    return new Map(names.map(n => [n, tools[n]]));
  }

  // ---- The conversation, from the log ----

  const messagesOf = id => q.events.all(id).filter(e => e.type === 'message').map(e => JSON.parse(e.data));
  /** The calls of the last answer that have no result yet. */
  function openCalls(messages) {
    const i = messages.findLastIndex(m => m.role === 'assistant');
    if (i < 0 || !messages[i].tool_calls) return [];
    const answered = new Set(messages.slice(i + 1).filter(m => m.role === 'tool').map(m => m.tool_call_id));
    return messages[i].tool_calls.filter(c => !answered.has(c.id));
  }
  /** What the model reads: in a long run the old results go, the log keeps them. */
  function trimmed(messages) {
    let size = messages.reduce((n, m) => n + (m.content?.length || 0), 0);
    if (size <= CLEAR_OVER) return messages;
    const results = messages.flatMap((m, i) => m.role === 'tool' ? [i] : []), out = [...messages];
    for (const i of results.slice(0, -KEEP_RESULTS)) {
      if (size <= CLEAR_OVER) break;
      size -= out[i].content.length - GONE.length; out[i] = { ...out[i], content: GONE };
    }
    return out;
  }
  const resultMessage = (call, value) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return { role: 'tool', tool_call_id: call, content: text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}… [tagliato]` : text };
  };

  // ---- Starting, answering, ending ----

  /** A new run. With a `key` that exists already it is that run: starting twice is harmless. Runs only after pump(). */
  function start({ office, agent, kind, goal, data = {}, parent = null, key = null }) {
    if (!kinds[kind]) throw new Error(`Tipo di lavoro sconosciuto: ${kind}`);
    if (!settings.agent(agent)) throw new ToolError(`Il collega «${String(agent).slice(0, 40)}» non esiste.`);
    return tx(() => {
      const old = key && q.byKey.get(key); if (old) return parse(old);
      const id = Number(q.add.run(office, agent, kind, parent, key, JSON.stringify(data), now(), now()).lastInsertRowid);
      record(id, 'message', { role: 'user', content: goal });
      soon();
      return get(id);
    });
  }

  /** What a sleeping run was waiting for has arrived. -> how many calls were answered. */
  function answer(key, value) {
    return tx(() => {
      const rows = q.waiting.all(key);
      for (const w of rows) {
        record(w.run_id, 'message', resultMessage(w.call_id, value));
        q.dropWait.run(w.run_id, w.call_id);
        if (!q.waits.all(w.run_id).length && q.get.get(w.run_id).status === 'waiting') q.status.run('queued', null, now(), w.run_id);
      }
      if (rows.length) soon();
      return rows.length;
    });
  }

  function finish(run, result) {
    q.done.run(JSON.stringify(result), now(), run.id);
    q.dropWaits.run(run.id);
    answer(`run:${run.id}`, { ok: true, da: run.agent_id, risposta: result });
    kindOf(run).onDone?.(get(run.id), result);                     // same commit: the next step of the project cannot get lost
  }

  /** `outside`: not the agent's fault (no credit, model down). Then whoever asked keeps waiting, and retry() goes on from here. */
  function fail(run, message, { outside = false } = {}) {
    tx(() => {
      q.status.run('failed', message.slice(0, 2000), now(), run.id);
      record(run.id, 'note', { failed: message.slice(0, 2000) });
      if (!outside) answer(`run:${run.id}`, { ok: false, da: run.agent_id, errore: 'Il collega non è riuscito a rispondere. Vai avanti senza, e dichiara che cosa manca.' });
      kindOf(run).onFailed?.(get(run.id), message, { outside });
    });
    say(run, 'failed', { message });
  }

  function execute(run, call, available, messages) {
    const name = call.function?.name, tool = available.get(name);
    let outcome;
    try {
      tx(() => {
        if (!tool) throw new ToolError(`Lo strumento «${String(name).slice(0, 40)}» non esiste. Hai: ${[...available.keys()].join(', ')}.`);
        let args;
        try { args = JSON.parse(call.function.arguments || '{}'); } catch { throw new ToolError('Gli argomenti non sono JSON valido.'); }
        const wrong = isObject(args) ? schemaError(tool.parameters, args) : 'argomenti: serve un oggetto';
        if (wrong) throw new ToolError(wrong);
        const same = messages.flatMap(m => m.tool_calls || []).filter(c => c.id !== call.id && c.function?.name === name && c.function.arguments === call.function.arguments).length;
        if (same >= SAME_CALL) throw new ToolError('Hai già fatto questa stessa richiesta più volte: cambia strada o concludi.');
        const out = tool.run({ run, office: run.session_id, agent: run.agent_id, call: call.id, start, now }, args) ?? { ok: true };
        if (out instanceof Promise) throw new Error(`Lo strumento ${name} è asincrono: deve usare solo il database.`);
        if (out.wait) { q.addWait.run(run.id, call.id, out.wait); outcome = 'wait'; }
        else {
          record(run.id, 'message', resultMessage(call.id, out.finish !== undefined ? { ok: true } : out));
          if (out.finish !== undefined) { finish(run, out.finish); outcome = 'finish'; }
        }
      });
    } catch (err) {
      if (!(err instanceof ToolError)) log.error(`[harness] ${run.id}: ${name}:`, err);
      record(run.id, 'message', resultMessage(call.id, { ok: false, errore: err instanceof ToolError ? err.message : 'Errore interno: riprova o vai avanti senza.' }));
      outcome = 'error';
    }
    say(run, 'tool', { tool: name, outcome });
    return outcome;
  }

  // ---- The loop ----

  async function drive(id) {
    let run = get(id);
    q.status.run('running', null, now(), id);
    say(run, 'start');
    try {
      for (;;) {
        run = get(id);
        if (run.status !== 'running') return;                      // stopped by somebody meanwhile
        const kind = kindOf(run), available = toolsOf(run);
        let messages = messagesOf(id);
        const sleeping = new Set(q.waits.all(id).map(w => w.call_id));
        for (const call of openCalls(messages)) {
          if (sleeping.has(call.id)) continue;
          // Whatever else the model asked together with the end of the run is not done.
          if (execute(run, call, available, messages) === 'finish') return say(get(id), 'done');
        }
        if (q.waits.all(id).length) { q.status.run('waiting', null, now(), id); return say(get(id), 'wait'); }

        const agent = settings.agent(run.agent_id), limit = agent.max_steps ?? kind.steps ?? 12;
        if (run.steps >= limit) return fail(run, `${agent.name} ha usato tutti i ${limit} passaggi senza concludere.`);
        messages = messagesOf(id);
        const last = kind.finish && run.steps === limit - 1;       // the last step can only end the run
        // The words the agent worked with stay in the log, each version once: who changes a prompt can see what it did.
        const system = systemFor(run, available), sha = createHash('sha256').update(`${agent.model}\n${system}`).digest('hex').slice(0, 16);
        const before = lastSystem.get(id);
        if (!before || JSON.parse(before.data).sha !== sha) record(id, 'system', { sha, model: agent.model, text: system });
        const { message } = await llm.turn({
          agentId: run.agent_id, step: run.kind, office: run.session_id, system, messages: trimmed(messages),
          tools: [...available].map(([name, t]) => ({ type: 'function', function: { name, description: t.description, parameters: t.parameters } })),
          toolChoice: last ? { type: 'function', function: { name: kind.finish } } : 'auto',
        });
        const nudges = messages.filter(m => m.nudge).length, silent = !message.tool_calls;
        const ended = tx(() => {
          if (q.get.get(id).status !== 'running') return true;
          record(id, 'message', message); q.step.run(now(), id);
          if (!silent) return false;
          if (!kind.finish && message.content.trim()) { finish(run, message.content.trim()); return true; }
          if (nudges < NUDGES) record(id, 'message', { role: 'user', nudge: true, content: kind.finish ? `Per concludere devi usare lo strumento «${kind.finish}»: il testo da solo non arriva a nessuno.` : 'La risposta è vuota: scrivila.' });
          return false;
        });
        if (ended) return say(get(id), 'done');
        if (silent && nudges >= NUDGES) return fail(get(id), `${agent.name} non ha concluso il lavoro nel modo previsto.`);
      }
    } catch (err) {
      if (err?.code === 'paused') { q.status.run('queued', null, now(), id); return say(run, 'paused'); }
      if (err?.name !== 'LlmError') log.error(`[harness] ${id}:`, err);
      fail(run, err?.name === 'LlmError' ? err.message : 'errore interno del server', { outside: true });
    }
  }

  const active = new Map();                                        // run id -> its promise
  let ticking = false;
  const soon = () => { if (!ticking) { ticking = true; setImmediate(() => { ticking = false; pump(); }); } };
  /** Starts what is ready, up to `parallel` runs together. Called by itself after every start, answer and end. */
  function pump() {
    if (!raw.isOpen || settings.get('agents_paused') === true) return;
    for (const { id } of q.queued.all()) {
      if (active.size >= parallel) return;
      if (active.has(id)) continue;
      active.set(id, drive(id).catch(err => log.error(`[harness] ${id}:`, err)).finally(() => { active.delete(id); soon(); }));
    }
  }

  return {
    start, answer, pump, get, tx, toolsOf,
    /** At boot: what a restart cut goes on from its last saved line. */
    resume() { q.interrupted.run(); pump(); },
    /** Runs that stopped for a reason from outside start again where they were. */
    retry(office) {
      return tx(() => {
        const rows = q.office.all(office).filter(r => r.status === 'failed');
        for (const r of rows) q.status.run('queued', null, now(), r.id);
        if (rows.length) soon();
        return rows.length;
      });
    },
    cancel(office) {
      return tx(() => { for (const r of q.office.all(office)) if (['queued', 'running', 'waiting'].includes(r.status)) { q.status.run('cancelled', null, now(), r.id); q.dropWaits.run(r.id); } });
    },
    of: office => q.office.all(office).map(parse),
    log: id => q.events.all(id).map(e => ({ ...e, data: JSON.parse(e.data) })),
    /** For the tests and the shutdown: resolves when nothing is running and nothing is ready to. */
    async idle() {
      for (;;) {
        await new Promise(r => setImmediate(r));
        if (active.size) await Promise.all(active.values());
        else if (!ticking && (settings.get('agents_paused') === true || !q.queued.all().length)) return;
      }
    },
  };
}
