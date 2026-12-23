// What the language model costs. OpenRouter sends the tokens and the cost with every answer; here each answer becomes
// one row, tied to the office it worked for. Nina's first chat has no office yet, so its rows have none: they still
// count in the total. Only numbers are saved, never what was written.
const DAY = 24 * 60 * 60 * 1000;
const whole = v => Number.isSafeInteger(v) && v >= 0 ? v : 0;

export function createUsage(raw, { now = () => Date.now(), log = console } = {}) {
  const q = {
    add: raw.prepare('INSERT INTO model_calls (session_id, agent_id, step, model, prompt_tokens, completion_tokens, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    office: raw.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) - COUNT(cost_usd) AS unpriced FROM model_calls WHERE session_id = ?'),
    since: raw.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) - COUNT(cost_usd) AS unpriced FROM model_calls WHERE created_at > ?'),
  };
  return {
    /** Saves one answer. It never throws: a cost that cannot be saved must not stop the meeting. */
    record({ office = null, agentId, step, model, usage }) {
      try {
        const cost = typeof usage?.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0 ? usage.cost : null;
        q.add.run(office, agentId, step, String(model).slice(0, 100), whole(usage?.prompt_tokens), whole(usage?.completion_tokens), cost, now());
      } catch (err) { log.error('[costi] costo del modello non salvato:', err.message); }
    },
    /** -> { calls, usd, unpriced }: `unpriced` answers came without a cost, so the sum is then a lower bound. */
    ofOffice: id => ({ ...q.office.get(id) }),
    lastDays: days => ({ ...q.since.get(now() - days * DAY) }),
  };
}
