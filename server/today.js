// «Oggi», the first tab of the admin page: what waits for a person, what is stopped, the money, what the model costs
// and what each agent is doing. It only reads what the rest of the server already saved, and it never calls the model.
const DAY = 24 * 60 * 60 * 1000;
const MONTH = 30;                                                  // days
const NEAR = 0.8;                                                  // of a spending cap: the level of the first mail (server/budget.js)
const ROWS = 100;                                                  // of each kind: a page to read, not an archive

export function createToday(raw, { settings, usage, budget, pipeline, tenants, team, now = () => Date.now() }) {
  const OPEN = "s.stage NOT IN ('done', 'settled')", OFFICE = 's.id AS office_id, s.project, s.client_name, s.company';
  const q = {
    contacts: raw.prepare(`SELECT c.id, c.created_at AS at, COALESCE(c.name, s.client_name) AS name, c.message, ${OFFICE}
      FROM contact_requests c LEFT JOIN sessions s ON s.id = c.session_id WHERE c.done_at IS NULL ORDER BY c.created_at LIMIT ${ROWS}`),
    quotes: raw.prepare(`SELECT x.created_at AS at, x.total_cents, ${OFFICE} FROM quotes x JOIN sessions s ON s.id = x.session_id
      WHERE x.status = 'draft' AND ${OPEN} AND x.version = (SELECT MAX(version) FROM quotes WHERE session_id = x.session_id) ORDER BY x.created_at LIMIT ${ROWS}`),
    documents: raw.prepare(`SELECT MIN(d.created_at) AS at, COUNT(*) AS n, ${OFFICE} FROM documents d JOIN sessions s ON s.id = d.session_id
      WHERE d.status = 'draft' GROUP BY s.id ORDER BY at LIMIT ${ROWS}`),
    // A change asked on the quote the client still has in hand; a new version or the deposit closes it.
    changes: raw.prepare(`SELECT MAX(a.created_at) AS at, COUNT(*) AS n, ${OFFICE} FROM quote_questions a JOIN quotes x ON x.id = a.quote_id JOIN sessions s ON s.id = a.session_id
      WHERE a.wants_change = 1 AND x.status = 'sent' AND s.stage = 'quote' GROUP BY s.id ORDER BY at LIMIT ${ROWS}`),
    waiting: raw.prepare(`SELECT m.created_at AS at, ${OFFICE} FROM meetings m JOIN sessions s ON s.id = m.session_id WHERE m.status = 'waiting' AND ${OPEN} ORDER BY m.created_at LIMIT ${ROWS}`),
    stopped: raw.prepare(`SELECT m.updated_at AS at, CASE WHEN m.status = 'error' THEN 'meeting' ELSE 'work' END AS kind,
        CASE WHEN m.status = 'error' THEN m.error ELSE m.work_error END AS reason, ${OFFICE}
      FROM meetings m JOIN sessions s ON s.id = m.session_id WHERE (m.status = 'error' OR m.work_status = 'error') AND ${OPEN} ORDER BY m.updated_at LIMIT ${ROWS}`),
    // What «Ferma tutti» holds back: the same rows that «Riaccendi» continues.
    held: raw.prepare("SELECT COUNT(*) AS n FROM meetings WHERE status IN ('pending', 'running') OR (status = 'done' AND work_status = 'running')"),
    received: raw.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS cents FROM payments WHERE status = 'paid' AND paid_at > ?"),
    deposits: raw.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(x.deposit_cents), 0) AS cents FROM quotes x JOIN sessions s ON s.id = x.session_id
      WHERE x.status = 'sent' AND s.stage = 'quote' AND (x.valid_until IS NULL OR x.valid_until >= ?)`),
    balances: raw.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(x.total_cents - x.deposit_cents), 0) AS cents FROM quotes x JOIN sessions s ON s.id = x.session_id
      WHERE x.status = 'accepted' AND s.stage = 'done'
        AND EXISTS (SELECT 1 FROM payments p WHERE p.session_id = s.id AND p.kind = 'deposit' AND p.status = 'paid')
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.session_id = s.id AND p.kind = 'balance' AND p.status = 'paid')`),
    spenders: raw.prepare(`SELECT DISTINCT ${OFFICE} FROM model_calls c JOIN sessions s ON s.id = c.session_id WHERE c.created_at > ? AND ${OPEN}`),
    byAgent: raw.prepare('SELECT agent_id, COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) - COUNT(cost_usd) AS unpriced FROM model_calls WHERE created_at > ? GROUP BY agent_id'),
  };
  const people = [team.reception, ...team.members];                // Nina first: she costs too
  const office = r => r.office_id ? { id: r.office_id, project: r.project, client: r.company || r.client_name || '' } : null;

  /** What each agent is writing at this moment: only in the offices where a run is really going on. */
  function working() {
    const out = new Map();
    for (const t of tenants.open.values()) {
      if (!pipeline.running(t.id)) continue;
      for (const m of people) {
        const s = t.store.sessions.get(m.id);
        if (s && (s.status === 'working' || s.status === 'thinking')) out.set(m.id, [...(out.get(m.id) || []), { id: t.id, project: t.row.project, client: t.row.company || t.row.client_name || '' }]);
      }
    }
    return out;
  }

  return {
    read() {
      const t = now(), since = t - MONTH * DAY;
      const items = (kind, rows, more = () => ({})) => rows.map(r => ({ kind, at: r.at, office: office(r), ...more(r) }));
      const waiting = [
        ...items('contact', q.contacts.all(), r => ({ name: r.name, text: r.message.slice(0, 200) })),
        ...items('change', q.changes.all(), r => ({ n: r.n })),
        ...items('quote', q.quotes.all(), r => ({ total_cents: r.total_cents })),
        ...items('documents', q.documents.all(), r => ({ n: r.n })),
        ...items('meeting', q.waiting.all()),
      ].sort((a, b) => a.at - b.at);                               // who has waited longest comes first
      const near = q.spenders.all(since).map(r => ({ office: office(r), ...budget.of(r.office_id) }))
        .filter(x => x.spent >= x.cap_cents / 100 * NEAR).sort((a, b) => b.spent / b.cap_cents - a.spent / a.cap_cents);
      const calls = new Map(q.byAgent.all(since).map(({ agent_id, ...c }) => [agent_id, c])), busy = working(), paused = settings.get('agents_paused');
      return {
        at: t, days: MONTH, waiting,
        stopped: items('stopped', q.stopped.all(), r => ({ kind: r.kind, reason: r.reason || '' })),
        paused, held: paused ? q.held.get().n : 0,
        money: { received: { ...q.received.get(since) }, deposits: { ...q.deposits.get(t) }, balances: { ...q.balances.get() } },
        cost: { day: usage.lastDays(1), month: usage.lastDays(MONTH), near },
        agents: people.map(m => ({ id: m.id, name: m.name, role: m.role, working: busy.get(m.id) || [], ...(calls.get(m.id) || { calls: 0, usd: 0, unpriced: 0 }) })),
      };
    },
  };
}
