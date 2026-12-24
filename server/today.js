// «Oggi», the first tab of the admin page: what waits for a person, what is stopped, the money, what the model costs
// and what each agent is doing. It only reads what the rest of the server already saved, and it never calls the model.
const DAY = 24 * 60 * 60 * 1000;
const MONTH = 30;                                                  // days
const NEAR = 0.8;                                                  // of a spending cap: the level of the first mail (server/budget.js)
const ROWS = 100;                                                  // of each kind: a page to read, not an archive

export function createToday(raw, { settings, usage, budget, pipeline, tenants, team, now = () => Date.now() }) {
  // «Metti da parte» on an office hides what was there at that moment; whatever happens later shows up again.
  const later = at => `(s.set_aside_at IS NULL OR ${at} > s.set_aside_at)`;
  const DEPOSIT_IN = "EXISTS (SELECT 1 FROM payments p WHERE p.session_id = s.id AND p.kind = 'deposit' AND p.status = 'paid')";
  const OPEN = "s.stage NOT IN ('done', 'settled')", OFFICE = 's.id AS office_id, s.project, s.client_name, s.company';
  const q = {
    contacts: raw.prepare(`SELECT c.id, c.created_at AS at, COALESCE(c.name, s.client_name) AS name, c.message, c.session_id IS NOT NULL AND c.ip_hash = '' AS question, ${OFFICE}
      FROM contact_requests c LEFT JOIN sessions s ON s.id = c.session_id WHERE c.done_at IS NULL ORDER BY c.created_at LIMIT ${ROWS}`),
    quotes: raw.prepare(`SELECT x.created_at AS at, x.total_cents, (SELECT COUNT(*) FROM client_questions c WHERE c.session_id = s.id AND c.sent_at IS NULL) AS n, ${OFFICE} FROM quotes x JOIN sessions s ON s.id = x.session_id
      WHERE x.status = 'draft' AND ${OPEN} AND x.version = (SELECT MAX(version) FROM quotes WHERE session_id = x.session_id) AND ${later('x.created_at')} ORDER BY x.created_at LIMIT ${ROWS}`),
    // The client can no longer pay it online: a new version, or the office goes aside.
    expired: raw.prepare(`SELECT x.valid_until AS at, ${OFFICE} FROM quotes x JOIN sessions s ON s.id = x.session_id
      WHERE x.status = 'sent' AND s.stage = 'quote' AND x.valid_until < ? AND NOT ${DEPOSIT_IN} AND ${later('x.sent_at')} ORDER BY x.valid_until LIMIT ${ROWS}`),
    // The deposit is in and nothing started: it was paid on a replaced quote, or the server stopped at that moment.
    paid: raw.prepare(`SELECT p.paid_at AS at, p.amount_cents, ${OFFICE} FROM payments p JOIN sessions s ON s.id = p.session_id LEFT JOIN meetings m ON m.session_id = s.id
      WHERE p.kind = 'deposit' AND p.status = 'paid' AND COALESCE(m.work_status, 'idle') = 'idle' AND s.stage IN ('quote_draft', 'quote', 'accepted', 'paid') AND ${later('p.paid_at')} ORDER BY p.paid_at LIMIT ${ROWS}`),
    documents: raw.prepare(`SELECT MIN(d.created_at) AS at, COUNT(*) AS n, ${OFFICE} FROM documents d JOIN sessions s ON s.id = d.session_id
      WHERE d.status = 'draft' AND ${later('d.created_at')} GROUP BY s.id ORDER BY at LIMIT ${ROWS}`),
    // The work of the agents that a person has to read before the client does.
    drafts: raw.prepare(`SELECT MIN(d.created_at) AS at, COUNT(*) AS n, ${OFFICE} FROM drafts d JOIN tasks k ON k.id = d.task_id JOIN sessions s ON s.id = k.session_id
      WHERE d.status = 'admin' AND ${OPEN} AND ${later('d.created_at')} GROUP BY s.id ORDER BY at LIMIT ${ROWS}`),
    // An agent at work cannot go on without an answer of the client: a person sends the question first.
    questions: raw.prepare(`SELECT MIN(c.created_at) AS at, COUNT(*) AS n, ${OFFICE} FROM client_questions c JOIN sessions s ON s.id = c.session_id
      WHERE c.agent_id IS NOT NULL AND c.sent_at IS NULL AND ${OPEN} AND ${later('c.created_at')} GROUP BY s.id ORDER BY at LIMIT ${ROWS}`),
    // Everything is written and approved: only a person can say that it was delivered.
    deliver: raw.prepare(`SELECT MAX(m.updated_at, COALESCE((SELECT MAX(d.approved_at) FROM documents d WHERE d.session_id = s.id), 0)) AS at, ${OFFICE} FROM meetings m JOIN sessions s ON s.id = m.session_id
      WHERE m.work_status = 'done' AND ${OPEN} AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.session_id = s.id AND d.status = 'draft') AND ${later('at')} ORDER BY at LIMIT ${ROWS}`),
    // A change asked on the quote the client still has in hand; «Fatto», a new version or the deposit closes it.
    changes: raw.prepare(`SELECT MIN(a.created_at) AS at, COUNT(*) AS n, ${OFFICE} FROM quote_questions a JOIN quotes x ON x.id = a.quote_id JOIN sessions s ON s.id = a.session_id
      WHERE a.wants_change = 1 AND a.handled_at IS NULL AND ${later('a.created_at')} AND x.status = 'sent' AND s.stage = 'quote' GROUP BY s.id ORDER BY at LIMIT ${ROWS}`),
    // The client answered the team after the quote was written (a draft) or sent: does it still hold? A new version, the
    // approval or the deposit closes it.
    answers: raw.prepare(`SELECT MIN(c.answered_at) AS at, COUNT(*) AS n, ${OFFICE} FROM client_questions c JOIN sessions s ON s.id = c.session_id
        JOIN quotes x ON x.session_id = s.id AND x.version = (SELECT MAX(version) FROM quotes WHERE session_id = s.id) LEFT JOIN meetings m ON m.session_id = s.id
      WHERE s.stage IN ('quote_draft', 'quote') AND ${later('c.answered_at')}
        AND ((x.status = 'draft' AND c.answered_at >= COALESCE(json_extract(m.procedure, '$.letto'), x.created_at)) OR (x.status = 'sent' AND c.answered_at > x.sent_at))
      GROUP BY s.id ORDER BY at LIMIT ${ROWS}`),
    waiting: raw.prepare(`SELECT m.created_at AS at, ${OFFICE} FROM meetings m JOIN sessions s ON s.id = m.session_id WHERE m.status = 'waiting' AND ${OPEN} AND ${later('m.created_at')} ORDER BY m.created_at LIMIT ${ROWS}`),
    stopped: raw.prepare(`SELECT m.updated_at AS at, CASE WHEN m.status = 'error' THEN 'meeting' ELSE 'work' END AS kind,
        CASE WHEN m.status = 'error' THEN m.error ELSE m.work_error END AS reason, ${OFFICE}
      FROM meetings m JOIN sessions s ON s.id = m.session_id WHERE (m.status = 'error' OR m.work_status = 'error') AND ${OPEN} AND ${later('m.updated_at')} ORDER BY m.updated_at LIMIT ${ROWS}`),
    // What «Ferma tutti» holds back: the same rows that «Riaccendi» continues.
    held: raw.prepare("SELECT COUNT(*) AS n FROM meetings WHERE status IN ('pending', 'running') OR (status = 'done' AND work_status = 'running')"),
    received: raw.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS cents FROM payments WHERE status = 'paid' AND paid_at > ?"),
    deposits: raw.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(x.deposit_cents), 0) AS cents FROM quotes x JOIN sessions s ON s.id = x.session_id
      WHERE ((x.status = 'sent' AND s.stage = 'quote' AND (x.valid_until IS NULL OR x.valid_until >= ?)) OR (x.status IN ('sent', 'accepted') AND s.stage = 'accepted'))
        AND NOT ${DEPOSIT_IN} AND ${later('x.sent_at')}`),
    balances: raw.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(x.total_cents - x.deposit_cents), 0) AS cents FROM quotes x JOIN sessions s ON s.id = x.session_id
      WHERE x.status = 'accepted' AND s.stage = 'done'
        AND ${DEPOSIT_IN}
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
      if (!pipeline.busy(t.id)) continue;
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
        ...items('contact', q.contacts.all(), r => ({ name: r.name, text: r.message.slice(0, 200), question: !!r.question })),
        ...items('change', q.changes.all(), r => ({ n: r.n })),
        ...items('quote', q.quotes.all(), r => ({ total_cents: r.total_cents, questions: r.n })),
        ...items('answers', q.answers.all(), r => ({ n: r.n })),
        ...items('documents', q.documents.all(), r => ({ n: r.n })),
        ...items('drafts', q.drafts.all(), r => ({ n: r.n })),
        ...items('questions', q.questions.all(), r => ({ n: r.n })),
        ...items('meeting', q.waiting.all()),
        ...items('expired', q.expired.all(t)),
        ...items('paid', q.paid.all(), r => ({ amount_cents: r.amount_cents })),
        ...items('deliver', q.deliver.all()),
      ].sort((a, b) => a.at - b.at);                               // who has waited longest comes first
      const near = q.spenders.all(since).map(r => ({ office: office(r), ...budget.of(r.office_id) }))
        .filter(x => x.spent >= x.cap_cents / 100 * NEAR).sort((a, b) => b.spent / b.cap_cents - a.spent / a.cap_cents);
      const calls = new Map(q.byAgent.all(since).map(({ agent_id, ...c }) => [agent_id, c])), busy = working(), paused = settings.get('agents_paused');
      return {
        at: t, days: MONTH, waiting,
        more: Object.values(Object.groupBy(waiting, x => x.kind)).some(rows => rows.length === ROWS),   // a kind is cut here: there can be others
        stopped: items('stopped', q.stopped.all(), r => ({ kind: r.kind, reason: r.reason || '' })),
        paused, held: paused ? q.held.get().n : 0,
        money: { received: { ...q.received.get(since) }, deposits: { ...q.deposits.get(t) }, balances: { ...q.balances.get() } },
        cost: { day: usage.lastDays(1), month: usage.lastDays(MONTH), near },
        agents: people.map(m => ({ id: m.id, name: m.name, role: m.role, working: busy.get(m.id) || [], ...(calls.get(m.id) || { calls: 0, usd: 0, unpriced: 0 }) })),
      };
    },
  };
}
