// Every client session is its own office: its own store, its own viewers. Offices load from the database the first
// time someone opens them and are saved shortly after each change.
import fs from 'node:fs';
import path from 'node:path';
import { Store } from './store.js';
import { ROOT } from './config.js';

export function loadTeam(file = path.join(ROOT, 'server', 'team.json')) {
  const t = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { reception: t.reception, members: t.members, byId: new Map(t.members.map(m => [m.id, m])) };
}

// What the page may know about the client's request: enough for the war-room board, nothing private (no email).
export const publicBrief = (row) => ({
  progetto: row.project, cliente: row.company || row.client_name || '', servizi: row.brief?.servizi || [],
  descrizione: String(row.brief?.descrizione || '').slice(0, 600), obiettivi: String(row.brief?.obiettivi || '').slice(0, 300),
  tempi: row.brief?.tempi || '', stage: row.stage, createdAt: row.created_at,
});

/** The team walks in: one SessionStart each, and Giulio starts on the quote. */
export function seedTeam(store, team, project) {
  for (const m of team.members) {
    store.ingest({ hook_event_name: 'SessionStart', session_id: m.id, office_member: m.id, office_activity: 'In attesa del via' });
    if (m.start === 'working') {
      store.ingest({ hook_event_name: 'UserPromptSubmit', session_id: m.id, prompt: `${m.intro} per "${project}"`, office_title: `${m.name} · ${m.role}` });
      store.ingest({ hook_event_name: 'PreToolUse', session_id: m.id, tool_name: 'Write', tool_input: { file_path: `preventivo-${project}.pdf`, content: '' },
        office_activity: `${m.intro} per "${project}"` });
    }
  }
}

export function createTenants({ db, team, saveDelayMs = 1500 }) {
  const open = new Map();
  function get(id) {
    if (open.has(id)) return open.get(id);
    const row = db.getSession(id);
    if (!row) return null;
    const store = new Store({ tenantId: id, project: row.project, team: team.byId });
    if (row.state) store.restore(row.state); else { seedTeam(store, team, row.project); db.saveState(id, store.toJSON()); }
    const t = { id, row, store, clients: new Set(), timer: null };
    open.set(id, t);
    return t;
  }
  function save(t) {
    clearTimeout(t.timer);
    t.timer = setTimeout(() => { t.timer = null; db.saveState(t.id, t.store.toJSON()); }, saveDelayMs);
    t.timer.unref?.();
  }
  function broadcast(t, msg) {
    const data = JSON.stringify(msg);
    for (const c of t.clients) if (c.readyState === 1) c.send(data);
  }
  function flush() { for (const t of open.values()) if (t.timer) { clearTimeout(t.timer); t.timer = null; db.saveState(t.id, t.store.toJSON()); } }
  // Offices nobody watches leave memory after a while; they reload from the database when opened again.
  // An office where the agents are at work stays: «Oggi» reads there who is busy.
  function sweep(idleMs = 30 * 60 * 1000, busy = () => false) {
    const now = Date.now();
    for (const [id, t] of open) if (!t.clients.size && !t.timer && !busy(id) && now - (t.lastSeen || 0) > idleMs) open.delete(id);
  }
  return { get, save, broadcast, flush, sweep, open };
}
