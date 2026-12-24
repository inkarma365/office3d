// The log of the agents, read by the admin page: which runs an office had, and what one agent read, said and did.
// Reading only: the engine (engine.js) is the one that writes these rows.
const parse = text => { try { return JSON.parse(text); } catch { return null; } };

export function createRunLog(raw, { team }) {
  const names = new Map([team.reception, ...team.members].map(p => [p.id, p.name]));
  const COLS = 'id, agent_id, kind, parent_id, status, steps, error, created_at, updated_at';
  const q = {
    list: raw.prepare(`SELECT ${COLS} FROM runs WHERE session_id = ? ORDER BY id`),
    // The office is part of the question, so the number of another office's run finds nothing.
    one: raw.prepare(`SELECT ${COLS} FROM runs WHERE session_id = ? AND id = ?`),
    events: raw.prepare('SELECT seq, at, type, data FROM run_events WHERE run_id = ? ORDER BY seq'),
  };
  const view = r => ({ id: r.id, agent: r.agent_id, name: names.get(r.agent_id) ?? r.agent_id, kind: r.kind, parent: r.parent_id, status: r.status, steps: r.steps,
    error: r.error, created_at: r.created_at, updated_at: r.updated_at });
  // What a model says about its own reasoning is long and often encrypted: it is for the model, not for a person.
  const readable = ({ reasoning_details, ...data }) => data;

  return {
    /** The runs of an office, oldest first, without what was said in them. */
    list: office => q.list.all(office).map(view),
    /** One run with its log, or null when the office has no such run. */
    read(office, id) {
      const r = q.one.get(office, id);
      return r ? { run: view(r), events: q.events.all(r.id).map(e => ({ seq: e.seq, at: e.at, type: e.type, data: readable(parse(e.data) ?? {}) })) } : null;
    },
  };
}
