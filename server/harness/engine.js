// The engine of the agents: a loop of «model, tools, model» that can stop at any moment and go on days later.
//
// - A run is one agent with one goal. Everything it says and reads is a row of run_events, written before anything
//   else happens; the conversation is always rebuilt from there. The process keeps no state worth saving.
// - A tool is a plain synchronous function that only touches the database. Its writes, its result and the end of the
//   run commit together, so a restart never repeats a tool and never loses one. Mail, WhatsApp and the like are rows
//   that somebody else sends later (server/outbox.js).
// - A tool may answer later: { wait: key } or { wait: [keys] }. The run sleeps, for seconds or for weeks, until
//   answer(key, …). A question to a colleague, the approval of a client and a payment are the same thing here. An
//   answer that comes first is kept.
// - The kind of run says which tools exist and which one ends it; the agent's settings can only take tools away.
import { createHash } from 'node:crypto';
import { schemaError } from './schema-check.js';
import { isObject } from '../lib.js';

/** A tool refuses: the model reads the message and can try again. */
export class ToolError extends Error { constructor(message) { super(message); this.name = 'ToolError'; } }

const MAX_RESULT = 24_000;                                         // characters of one tool result
const KEEP_RESULTS = 6, CLEAR_OVER = 60_000;                       // older results leave the prompt when it grows past this
const ENDED = new Set(['done', 'failed', 'cancelled']);
const SAME_CALL = 3;                                               // the same call, over and over, is a loop
const NUDGES = 2;
const GRACE = 2;                                                   // extra steps to correct the arguments of the call that ends the run
const GONE = '[Risultato tolto per fare spazio. Se ti serve ancora, richiama lo strumento.]';

export function createEngine({ db, llm, settings, tools, kinds, systemFor, onEvent = () => {}, log = console, now = () => Date.now(), parallel = 6, perOffice = 3 }) {
  const raw = db.raw;
  const q = {
    get: raw.prepare('SELECT * FROM runs WHERE id = ?'),
    byKey: raw.prepare('SELECT * FROM runs WHERE key = ?'),
    add: raw.prepare(`INSERT INTO runs (session_id, agent_id, kind, parent_id, key, data, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`),
    status: raw.prepare('UPDATE runs SET status = ?, error = ?, code = NULL, updated_at = ? WHERE id = ?'),
    // A run that was cancelled, or has ended, stays so whatever was still going on.
    stop: raw.prepare("UPDATE runs SET status = ?, updated_at = ? WHERE id = ? AND status = 'running'"),
    failed: raw.prepare("UPDATE runs SET status = 'failed', error = ?, code = ?, updated_at = ? WHERE id = ? AND status IN ('queued', 'running', 'waiting')"),
    children: raw.prepare("SELECT id FROM runs WHERE parent_id = ? AND status IN ('queued', 'running', 'waiting')"),
    early: raw.prepare('INSERT INTO run_answers (key, session_id, value, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    earlyOf: raw.prepare('SELECT value FROM run_answers WHERE key = ? AND session_id = ?'),
    dropEarly: raw.prepare('DELETE FROM run_answers WHERE key = ?'),
    rekey: raw.prepare('UPDATE runs SET key = NULL WHERE id = ?'),
    done: raw.prepare("UPDATE runs SET status = 'done', result = ?, error = NULL, updated_at = ? WHERE id = ?"),
    step: raw.prepare('UPDATE runs SET steps = steps + 1, updated_at = ? WHERE id = ?'),
    queued: raw.prepare("SELECT id, session_id FROM runs WHERE status = 'queued' ORDER BY id"),
    office: raw.prepare('SELECT * FROM runs WHERE session_id = ? ORDER BY id'),
    interrupted: raw.prepare("UPDATE runs SET status = 'queued' WHERE status = 'running'"),
    events: raw.prepare('SELECT seq, at, type, data FROM run_events WHERE run_id = ? ORDER BY seq'),
    addEvent: raw.prepare('INSERT INTO run_events (run_id, seq, at, type, data) VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM run_events WHERE run_id = ?), ?, ?, ?)'),
    waits: raw.prepare('SELECT DISTINCT call_id FROM run_waits WHERE run_id = ?'),
    addWait: raw.prepare('INSERT INTO run_waits (run_id, call_id, key, n) VALUES (?, ?, ?, ?)'),
    waiting: raw.prepare('SELECT run_id, call_id FROM run_waits WHERE key = ? AND value IS NULL'),
    arrived: raw.prepare('UPDATE run_waits SET value = ? WHERE run_id = ? AND call_id = ? AND key = ?'),
    parts: raw.prepare('SELECT value FROM run_waits WHERE run_id = ? AND call_id = ? ORDER BY n'),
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
    let size = messages.reduce((n, m) => n + (m.content?.length || 0) + (m.tool_calls || []).reduce((k, c) => k + c.function.arguments.length, 0), 0);
    if (size <= CLEAR_OVER) return messages;
    const results = messages.flatMap((m, i) => m.role === 'tool' && m.content.length > GONE.length ? [i] : []), out = [...messages];
    const clear = (list, limit) => { for (const i of list) {
      if (size <= limit) return;
      if (out[i].content !== GONE) { size -= out[i].content.length - GONE.length; out[i] = { ...out[i], content: GONE }; }
    } };
    clear(results.slice(0, -KEEP_RESULTS), CLEAR_OVER);
    clear(results.slice(0, -1), 2 * CLEAR_OVER);                   // a few very long ones: only the last must stay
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
      const old = key && q.byKey.get(key);
      // A run that failed by its own fault cannot go on (it would fail again at once): its place is taken by a new one.
      if (old && (old.status !== 'failed' || old.code)) return parse(old);
      if (old) q.rekey.run(old.id);
      const id = Number(q.add.run(office, agent, kind, parent, key, JSON.stringify(data), now(), now()).lastInsertRowid);
      record(id, 'message', { role: 'user', content: goal });
      soon();
      return get(id);
    });
  }

  /** What a sleeping run was waiting for has arrived; with `office`, it is kept for who asks later. -> how many calls were answered. */
  function answer(key, value, office = null) {
    return tx(() => {
      const rows = q.waiting.all(key);
      if (!rows.length && office) q.early.run(key, office, JSON.stringify(value), now());
      for (const w of rows) {
        q.arrived.run(JSON.stringify(value), w.run_id, w.call_id, key);
        const parts = q.parts.all(w.run_id, w.call_id);
        if (parts.some(p => p.value === null)) continue;            // the others are still thinking
        record(w.run_id, 'message', resultMessage(w.call_id, parts.length === 1 ? value : parts.map(p => JSON.parse(p.value))));
        q.dropWait.run(w.run_id, w.call_id);
        if (!q.waits.all(w.run_id).length && q.get.get(w.run_id).status === 'waiting') q.status.run('queued', null, now(), w.run_id);
      }
      if (rows.length) soon();
      return rows.length;
    });
  }

  /** The answer to a wait that is already there: a colleague that has ended, or a message that came first. */
  function already(key, office) {
    const id = /^run:(\d+)$/.exec(key)?.[1], r = id && get(Number(id));
    if (r) return r.status === 'done' ? told(r) : r.status === 'cancelled' || (r.status === 'failed' && !r.code) ? untold(r) : undefined;
    const row = q.earlyOf.get(key, office);
    if (!row) return undefined;
    q.dropEarly.run(key);
    return JSON.parse(row.value);
  }
  const told = run => ({ ok: true, da: run.agent_id, risposta: run.result });
  const untold = run => ({ ok: false, da: run.agent_id, errore: 'Il collega non è riuscito a rispondere. Vai avanti senza, e dichiara che cosa manca.' });

  /** Nobody reads what the colleagues of an ended run would still say. */
  function dropChildren(id) {
    for (const c of q.children.all(id)) { q.status.run('cancelled', null, now(), c.id); q.dropWaits.run(c.id); dropChildren(c.id); }
  }

  function finish(run, result) {
    q.done.run(JSON.stringify(result), now(), run.id);
    q.dropWaits.run(run.id);
    dropChildren(run.id);
    answer(`run:${run.id}`, told({ ...run, result }));
    kindOf(run).onDone?.(get(run.id), result);                     // same commit: the next step of the project cannot get lost
  }

  /**
   * With a `code` it is not the agent's fault (no credit, model down): whoever waits for this run stops too, with the
   * same reason, and retry() goes on from here. Without one, whoever asked is told, and does without.
   */
  function fail(run, message, code = null) {
    const text = message.slice(0, 2000);
    const stopped = tx(() => {
      if (!q.failed.run(text, code, now(), run.id).changes) return false;
      record(run.id, 'note', { failed: text });
      if (code) for (let p = run.parent_id && q.get.get(run.parent_id); p && !ENDED.has(p.status); p = p.parent_id && q.get.get(p.parent_id)) q.failed.run(text, code, now(), p.id);
      else {
        q.dropWaits.run(run.id); dropChildren(run.id);
        answer(`run:${run.id}`, untold(run));
        kindOf(run).onFailed?.(get(run.id), text);                 // same commit, as for onDone
      }
      return true;
    });
    if (stopped) say(run, 'failed', { message });
  }

  function execute(run, call, available, messages) {
    const name = call.function?.name, tool = available.get(name);
    let outcome;
    try {
      tx(() => {
        if (!tool) throw new ToolError(`Lo strumento «${String(name).slice(0, 40)}» non esiste. Hai: ${[...available.keys()].join(', ')}.`);
        let args;
        try { args = JSON.parse(call.function.arguments || '{}'); } catch { throw new ToolError('Gli argomenti non sono JSON valido: se il testo è molto lungo si è interrotto, accorcialo e riprova.'); }
        const wrong = isObject(args) ? schemaError(tool.parameters, args) : 'argomenti: serve un oggetto';
        if (wrong) throw new ToolError(wrong);
        // The same request with the same result, again and again, is a loop; with a new result it is somebody who looks.
        const ids = messages.flatMap(m => m.tool_calls || []).filter(c => c.id !== call.id && c.function?.name === name && c.function.arguments === call.function.arguments).map(c => c.id);
        const seen = messages.filter(m => m.role === 'tool' && ids.includes(m.tool_call_id)).map(m => m.content);
        if (seen.some(x => seen.filter(y => y === x).length >= SAME_CALL)) throw new ToolError('Hai già fatto questa stessa richiesta più volte: cambia strada o concludi.');
        const out = tool.run({ run, office: run.session_id, agent: run.agent_id, call: call.id, start, now }, args) ?? { ok: true };
        if (out instanceof Promise) throw new Error(`Lo strumento ${name} è asincrono: deve usare solo il database.`);
        if (out.wait) {
          outcome = 'wait';
          const keys = [out.wait].flat();
          for (const [n, key] of keys.entries()) q.addWait.run(run.id, call.id, key, n);
          for (const key of keys) { const v = already(key, run.session_id); if (v !== undefined) answer(key, v); }
        }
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
        // «Ferma tutti» counts for the answer that was on its way, too: it is saved, and is carried out afterwards.
        if (settings.get('agents_paused') === true) { if (q.stop.run('queued', now(), id).changes) say(run, 'paused'); return; }
        const kind = kindOf(run), available = toolsOf(run);
        let messages = messagesOf(id);
        const sleeping = new Set(q.waits.all(id).map(w => w.call_id));
        for (const call of openCalls(messages)) {
          if (sleeping.has(call.id)) continue;
          // Whatever else the model asked together with the end of the run is not done.
          if (execute(run, call, available, messages) === 'finish') return say(get(id), 'done');
        }
        if (q.waits.all(id).length) { if (q.stop.run('waiting', now(), id).changes) say(get(id), 'wait'); return; }

        const agent = settings.agent(run.agent_id), limit = agent.max_steps ?? kind.steps ?? 12;
        if (run.steps >= limit + (kind.finish ? GRACE : 0)) return fail(run, `${agent.name} ha usato tutti i ${limit} passaggi senza concludere.`);
        messages = messagesOf(id);
        const last = kind.finish && run.steps >= limit - 1;        // the last step can only end the run, and may correct it
        // The words the agent worked with stay in the log, each version once: who changes a prompt can see what it did.
        const system = systemFor(run, available), sha = createHash('sha256').update(`${agent.model}\n${system}`).digest('hex').slice(0, 16);
        const before = lastSystem.get(id);
        if (!before || JSON.parse(before.data).sha !== sha) record(id, 'system', { sha, model: agent.model, text: system });
        const { message, cut = false } = await llm.turn({
          agentId: run.agent_id, step: run.kind, office: run.session_id, system, messages: trimmed(messages),
          tools: [...available].map(([name, t]) => ({ type: 'function', function: { name, description: t.description, parameters: t.parameters } })),
          minTokens: kind.tokens || 0,
          toolChoice: last ? { type: 'function', function: { name: kind.finish } } : 'auto',
        });
        const nudges = messages.filter(m => m.nudge).length, silent = !message.tool_calls;
        // The ids of the calls come from the model, and some repeat them: here each one is new, or its result would get lost.
        const ids = new Set(messages.flatMap(m => (m.tool_calls || []).map(c => c.id)));
        for (const [i, c] of (message.tool_calls || []).entries()) { if (!c.id || ids.has(c.id)) c.id = `call_${run.steps + 1}_${i + 1}`; ids.add(c.id); }
        let gone = false;
        const ended = tx(() => {
          if (q.get.get(id).status !== 'running') return gone = true;
          record(id, 'message', { ...message, by: agent.model }); q.step.run(now(), id);
          if (!silent) return false;
          if (!kind.finish && !cut && message.content.trim()) { finish(run, message.content.trim()); return true; }
          if (nudges < NUDGES) record(id, 'message', { role: 'user', nudge: true, content: cut ? 'La risposta era troppo lunga e si è interrotta: riscrivila più corta.' : kind.finish ? `Per concludere devi usare lo strumento «${kind.finish}»: il testo da solo non arriva a nessuno.` : 'La risposta è vuota: scrivila.' });
          return false;
        });
        if (ended) return gone || say(get(id), 'done');
        if (silent && nudges >= NUDGES) return fail(get(id), `${agent.name} non ha concluso il lavoro nel modo previsto.`);
      }
    } catch (err) {
      if (err?.code === 'paused') { if (q.stop.run('queued', now(), id).changes) say(run, 'paused'); return; }
      if (err?.name !== 'LlmError') log.error(`[harness] ${id}:`, err);
      fail(run, err?.name === 'LlmError' ? err.message : 'errore interno del server', err?.code === 'cap' ? 'cap' : 'outside');
    }
  }

  const active = new Map();                                        // run id -> its promise
  const watchers = new Set();                                      // { id, office, resolve }: who waits in this process, see settled()
  function settle() {
    if (!watchers.size || !raw.isOpen) return;
    const paused = settings.get('agents_paused') === true;
    for (const w of [...watchers]) {
      const r = get(w.id);
      if (!ENDED.has(r.status) && (r.status === 'running' || q.office.all(w.office).some(x => active.has(x.id) || (x.status === 'queued' && !paused)))) continue;
      watchers.delete(w); w.resolve(r);
    }
  }
  let ticking = false;
  const soon = () => { if (!ticking) { ticking = true; setImmediate(() => { ticking = false; pump(); }); } };
  /** Starts what is ready, up to `parallel` runs together. Called by itself after every start, answer and end. */
  function pump() {
    if (!raw.isOpen) return;
    if (settings.get('agents_paused') === true) return settle();
    // One client with many colleagues at work must not make the others wait.
    const busy = new Map();
    for (const office of active.values()) busy.set(office.of, (busy.get(office.of) || 0) + 1);
    for (const { id, session_id: office } of q.queued.all()) {
      if (active.size >= parallel) return;
      if (active.has(id) || (busy.get(office) || 0) >= perOffice) continue;
      busy.set(office, (busy.get(office) || 0) + 1);
      active.set(id, { of: office, end: drive(id).catch(err => log.error(`[harness] ${id}:`, err)).finally(() => { active.delete(id); settle(); soon(); }) });
    }
  }

  return {
    start, answer, pump, get, tx, toolsOf,
    /** At boot: what a restart cut goes on from its last saved line. */
    resume() { q.interrupted.run(); pump(); },
    /**
     * The run, once it has ended or can go no further by itself: `queued` when the agents are stopped, `waiting` when it
     * waits for somebody outside the office of the agents. The promise lives in this process; the run does not need it.
     */
    settled: id => new Promise(resolve => { watchers.add({ id, office: get(id).session_id, resolve }); soon(); setImmediate(settle); }),
    /** Runs that stopped for a reason from outside start again where they were, unless a person took over (`retry: false`). */
    retry(office) {
      return tx(() => {
        const rows = q.office.all(office).filter(r => r.status === 'failed' && r.code && kindOf(r).retry !== false);
        for (const r of rows) q.status.run('queued', null, now(), r.id);
        if (rows.length) soon();
        return rows.length;
      });
    },
    cancel(office) {
      return tx(() => { for (const r of q.office.all(office)) if (['queued', 'running', 'waiting'].includes(r.status)) { q.status.run('cancelled', null, now(), r.id); q.dropWaits.run(r.id); } });
    },
    /** One run that nobody needs any more. */
    drop: id => tx(() => { if (!ENDED.has(q.get.get(id).status)) { q.status.run('cancelled', null, now(), id); q.dropWaits.run(id); dropChildren(id); } }),
    busy: office => [...active.values()].some(a => a.of === office),
    of: office => q.office.all(office).map(parse),
    log: id => q.events.all(id).map(e => ({ ...e, data: JSON.parse(e.data) })),
    /** For the tests and the shutdown: resolves when nothing is running and nothing is ready to. */
    async idle() {
      for (;;) {
        await new Promise(r => setImmediate(r));
        if (active.size) await Promise.all([...active.values()].map(a => a.end));
        else if (!ticking && (settings.get('agents_paused') === true || !q.queued.all().length)) return;
      }
    },
  };
}
