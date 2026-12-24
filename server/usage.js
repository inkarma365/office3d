// What the language model costs. OpenRouter sends the tokens and the cost with every answer; here each answer becomes
// one row, tied to the office it worked for. Nina's first chat has no office yet, so its rows have none: they still
// count in the total. Only numbers are saved, never what was written.
const DAY = 24 * 60 * 60 * 1000;
const whole = v => Number.isSafeInteger(v) && v >= 0 ? v : 0;
/** The dollars an answer says it cost, or null when it does not say. */
export const priceOf = usage => typeof usage?.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0 ? usage.cost : null;

export function createUsage(raw, { now = () => Date.now(), log = console } = {}) {
  const q = {
    add: raw.prepare('INSERT INTO model_calls (session_id, agent_id, step, model, prompt_tokens, completion_tokens, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    office: raw.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) - COUNT(cost_usd) AS unpriced FROM model_calls WHERE session_id = ?'),
    since: raw.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) - COUNT(cost_usd) AS unpriced FROM model_calls WHERE created_at > ?'),
  };
  return {
    /**
     * Saves one answer. It never throws: a cost that cannot be saved must not stop the meeting. -> true when saved.
     * `assumed` ({ prompt_tokens, completion_tokens }) is the size to save when the answer tells neither its cost nor
     * its tokens: the spending cap then counts it for what it may have cost, never for zero.
     */
    record({ office = null, agentId, step, model, usage, assumed = null }) {
      try {
        const cost = priceOf(usage);
        let prompt = whole(usage?.prompt_tokens), completion = whole(usage?.completion_tokens);
        if (cost === null && !prompt && !completion) { prompt = whole(assumed?.prompt_tokens); completion = whole(assumed?.completion_tokens); }
        q.add.run(office, agentId, step, String(model).slice(0, 100), prompt, completion, cost, now());
        return true;
      } catch (err) { log.error('[costi] costo del modello non salvato:', err.message); return false; }
    },
    /** -> { calls, usd, unpriced }: `unpriced` answers came without a cost, so the sum is then a lower bound. */
    ofOffice: id => ({ ...q.office.get(id) }),
    lastDays: days => ({ ...q.since.get(now() - days * DAY) }),
  };
}
