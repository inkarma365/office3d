// One client's office: turns hook-shaped events (Claude Code / T3 Code / our orchestrator) into the small model of
// sessions and subagents the page draws. Derived from the agent-office bridge store, minus everything that read the
// local disk (transcripts, git checkouts, discovered logs): in a hosted office the orchestrator sends titles, messages
// and context itself, inside the event.
import { clip, delegatedBy, promptTitle, editOf, summarizeTool, isMerge, validT3Thread, isObject } from './lib.js';

export const RECENT_MAX = 200;
const TASK_WAIT_MS = 2 * 60 * 1000;    // how long a launched Task/Agent call waits for its subagent to show up
const LATE_HOOK_MS = 10 * 1000;        // a stopped subagent's last tool event can land after its SubagentStop
export const MESSAGES_MAX = 12, MESSAGE_CHARS = 600;
const ID = /^[A-Za-z0-9:._-]{1,120}$/;
// What a tool call looks like to a client: "Scrive preventivo.pdf", not "Write preventivo.pdf" (same words as web/js/events.js).
const TOOL_VERBS = { Read: 'Legge', Write: 'Scrive', Edit: 'Modifica', MultiEdit: 'Modifica', NotebookEdit: 'Modifica', Bash: 'Esegue', Grep: 'Cerca',
  Glob: 'Cerca file', WebSearch: 'Cerca sul web', WebFetch: 'Consulta', Task: 'Delega', Agent: 'Delega', TodoWrite: 'Aggiorna la lista', Skill: 'Usa' };
const SUBJECT_CHARS = 80;
const baseName = f => clip(String(f ?? '').split(/[\\/]/).filter(Boolean).pop() || '', 60);   // a client sees a file name, never a path
const doing = (tool, summary) => `${TOOL_VERBS[tool] || tool || ''}${summary ? ' ' + summary : ''}`.trim();

const cleanMessages = list => Array.isArray(list)
  ? list.filter(m => isObject(m) && (m.role === 'user' || m.role === 'assistant')).slice(-MESSAGES_MAX).map(m => ({ role: m.role, text: clip(m.text, MESSAGE_CHARS) }))
  : null;
const cleanContext = c => isObject(c) && Number.isFinite(c.used) && Number.isFinite(c.max) && c.max > 0 ? { used: Math.max(0, c.used), max: c.max } : null;

export class Store {
  /**
   * @param {object} o
   * @param {string} o.tenantId   the client session id; agents' folders live under it so pages keep their prefs apart
   * @param {string} o.project    the floor's name: the client's project
   * @param {Map<string, object>} o.team  fixed team members by id ({ id, name, role, color, look })
   */
  constructor({ tenantId, project, team = new Map() }) {
    this.tenantId = tenantId; this.project = project; this.team = team;
    this.sessions = new Map(); this.recent = []; this.pendingTasks = new Map(); this.stoppedSubs = new Map(); this.ended = new Set();
    this.showCode = true;
  }

  cwdOf(sid) { return `/clienti/${this.tenantId}/${sid.replace(/[^A-Za-z0-9._-]/g, '_')}`; }

  rememberTask(sid, input, now) {
    const q = (this.pendingTasks.get(sid) || []).filter(t => now - t.at < TASK_WAIT_MS);
    q.push({ type: input?.subagent_type || '', task: clip(input?.description, 40), at: now });
    this.pendingTasks.set(sid, q);
  }

  claimTask(sid, type, now) {
    const q = (this.pendingTasks.get(sid) || []).filter(t => now - t.at < TASK_WAIT_MS);
    let i = q.findIndex(t => t.type && t.type === type);
    if (i < 0) i = q.findIndex(t => !t.type || !type);
    const [t] = i < 0 ? [] : q.splice(i, 1);
    this.pendingTasks.set(sid, q);
    return t?.task || null;
  }

  // Who this session is: a member of the fixed team (by session id, or named by the orchestrator), else an extra hand.
  identify(s, p) {
    const member = this.team.get(String(p.office_member || '')) || this.team.get(s.id);
    if (member) Object.assign(s, { member: member.id, name: member.name, role: member.role, color: member.color, look: member.look || null });
    else if (typeof p.office_name === 'string' && p.office_name.trim()) { s.name = clip(p.office_name, 28); if (typeof p.office_role === 'string') s.role = clip(p.office_role, 60); }
  }

  // A colleague named in a coordination event. Only this office's own sessions count: an id from anywhere else is no one.
  peerName(id) {
    const peer = typeof id === 'string' && ID.test(id) ? this.sessions.get(id) : null;
    return peer ? { id: peer.id, name: peer.name || 'un collega' } : null;
  }

  sessionView(s) {
    return { id: s.id, agent: s.agent, app: null, term: null, chat: null, t3Thread: s.t3Thread || null, delegatedBy: s.delegatedBy || null,
      cwd: s.cwd, home: `/clienti/${this.tenantId}`, project: s.project, title: s.title || null, merged: !!s.merged, entrypoint: s.entrypoint, permissionMode: s.permissionMode,
      status: s.status, activity: s.activity, context: s.context || null, member: s.member || null, name: s.name || null, role: s.role || null,
      color: s.color || null, look: s.look || null };
  }

  snapshot() {
    const now = Date.now();
    for (const [k, at] of this.stoppedSubs) if (now - at > LATE_HOOK_MS) this.stoppedSubs.delete(k);
    return { sessions: [...this.sessions.values()].map(s => ({ ...this.sessionView(s), messages: s.messages || [], subagents: Object.values(s.subagents) })),
      recent: this.recent.slice(), recentMax: RECENT_MAX, now };
  }

  push(e) { this.recent.push(e); if (this.recent.length > RECENT_MAX) this.recent.shift(); }

  /** What is kept between restarts. */
  toJSON() { return { sessions: [...this.sessions.values()], recent: this.recent }; }
  restore(saved) {
    if (!isObject(saved)) return;
    for (const s of saved.sessions || []) if (isObject(s) && typeof s.id === 'string') this.sessions.set(s.id, s);
    this.recent = Array.isArray(saved.recent) ? saved.recent.slice(-RECENT_MAX) : [];
  }

  /**
   * One hook-shaped payload in, the event to broadcast out (or null when it can't be used).
   * Accepted extras beside Claude Code's fields: office_member (team id), office_name/office_role (someone outside
   * the team), office_title, office_messages [{role,text}], office_context {used,max}, t3_thread, delegated_by.
   */
  ingest(p, agent = 'claude-code', origin = {}) {
    if (!isObject(p)) return null;
    const type = p.hook_event_name, sid = p.session_id;
    if (typeof type !== 'string' || typeof sid !== 'string' || !ID.test(sid)) return null;
    if (this.ended.has(sid) && type !== 'SessionStart') return null;
    const now = Date.now();
    let s = this.sessions.get(sid);
    if (!s) {
      if (type === 'SessionEnd') return null;
      this.ended.delete(sid);
      s = { id: sid, agent, cwd: this.cwdOf(sid), project: this.project, entrypoint: origin.entrypoint || 't3-code',
            startedAt: now, lastEventAt: now, status: 'idle', activity: 'Arrivato in ufficio', permissionMode: 'default', subagents: {}, tool: null };
      this.sessions.set(sid, s);
    }
    this.identify(s, p);
    s.lastEventAt = now;
    if (typeof p.permission_mode === 'string') s.permissionMode = p.permission_mode;
    const thread = p.t3_thread || origin.t3Thread;
    if (validT3Thread(thread)) s.t3Thread = thread;
    if (validT3Thread(p.delegated_by)) s.delegatedBy = p.delegated_by;

    const before = JSON.stringify(s.messages || []);
    if (type === 'UserPromptSubmit' && p.prompt) {
      if (!s.firstPrompt) s.firstPrompt = promptTitle(p.prompt);
      if (!s.delegatedBy) s.delegatedBy = delegatedBy(p.prompt);
      const text = clip(p.prompt, MESSAGE_CHARS), m = s.messages || (s.messages = []);
      if (!m.length || m[m.length - 1].role !== 'user' || m[m.length - 1].text !== text) m.push({ role: 'user', text });
      if (m.length > MESSAGES_MAX) m.splice(0, m.length - MESSAGES_MAX);
    }
    const msgs = cleanMessages(p.office_messages); if (msgs) s.messages = msgs;
    if (typeof p.office_title === 'string' && p.office_title.trim()) s.customTitle = clip(p.office_title, 80);
    const ctx = cleanContext(p.office_context); if (ctx) s.context = ctx;
    s.title = s.customTitle || s.firstPrompt || null;
    const chatChanged = JSON.stringify(s.messages || []) !== before;

    const e = { type, sessionId: sid, at: now, agentId: typeof p.agent_id === 'string' && ID.test(p.agent_id) ? p.agent_id : null, agentType: typeof p.agent_type === 'string' ? clip(p.agent_type, 40) : null };
    if (type === 'SubagentStop' && e.agentId && !s.subagents[e.agentId]) return null;
    if (e.agentId && type !== 'SubagentStart' && now - (this.stoppedSubs.get(`${sid}\n${e.agentId}`) ?? -Infinity) < LATE_HOOK_MS) return null;
    const sub = e.agentId ? (s.subagents[e.agentId] ||= { id: e.agentId, type: e.agentType || 'aiutante', task: typeof p.agent_task === 'string' ? clip(p.agent_task, 40) : this.claimTask(sid, e.agentType, now),
                                                          status: 'thinking', activity: 'Inizia', startedAt: now }) : null;
    if (sub) e.agentTask = sub.task;
    const target = sub || s;
    const activity = typeof p.office_activity === 'string' && p.office_activity.trim() ? clip(p.office_activity, 140) : null;

    switch (type) {
      case 'SessionStart': e.source = p.source; s.status = 'idle'; s.activity = activity || 'Arrivato in ufficio'; break;
      case 'UserPromptSubmit': e.prompt = clip(p.prompt, 160); s.merged = false; s.status = 'thinking'; s.activity = activity || e.prompt || 'Nuovo compito'; break;
      case 'PreToolUse':
        e.tool = p.tool_name; e.summary = summarizeTool(p.tool_name, p.tool_input, s.cwd);
        target.status = 'working'; target.activity = activity || doing(e.tool, e.summary); target.tool = e.tool;
        if (!sub && (e.tool === 'Task' || e.tool === 'Agent')) this.rememberTask(sid, p.tool_input, now);
        break;
      case 'PostToolUse': case 'PostToolUseFailure':
        e.tool = p.tool_name; e.summary = summarizeTool(p.tool_name, p.tool_input, s.cwd); e.failed = type === 'PostToolUseFailure';
        target.status = 'thinking'; target.activity = activity || (e.failed ? `${e.tool} non è andato` : 'Ragiona'); target.tool = null;
        if (!e.failed && isMerge(e.tool, p.tool_input)) { e.merged = true; s.merged = true; }
        if (!e.failed && this.showCode) { const edit = editOf(e.tool, p.tool_input); if (edit) e.edit = edit; }
        break;
      case 'Notification':
        e.message = clip(p.message, 160); e.notificationType = p.notification_type || null;
        if (e.notificationType === 'permission_prompt' || e.notificationType === 'client_input') { s.status = 'waiting'; s.activity = e.message || 'Aspetta una tua risposta'; }
        else if (e.notificationType === 'idle_prompt') { s.status = 'idle'; s.activity = activity || 'In attesa'; }
        else if (activity) s.activity = activity;
        break;
      case 'Stop': s.status = 'done'; s.activity = activity || (s.merged ? 'Finito · consegnato' : 'Finito'); s.tool = null; break;
      case 'SubagentStart': if (sub) { sub.status = 'thinking'; sub.activity = activity || 'Inizia'; } break;
      case 'SubagentStop': if (sub) { sub.status = 'done'; sub.activity = 'Ha riferito'; e.message = clip(p.last_assistant_message, 160); delete s.subagents[e.agentId]; this.stoppedSubs.set(`${sid}\n${e.agentId}`, now); } break;
      case 'CoordinationMail': {          // a note between two agents: the sender's status stays as it is
        const to = this.peerName(p.to_session);
        e.toSession = to ? to.id : null; e.subject = clip(p.subject, SUBJECT_CHARS);
        e.activity = activity || `Scrive a ${to ? to.name : 'un collega'}`; e.message = e.subject ? `${e.activity}: ${e.subject}` : e.activity;
        target.activity = e.activity; break; }
      case 'CoordinationConflict': {      // blocked by another agent's file claim: it waits for a colleague, not for the client
        const holder = this.peerName(p.holder_session);
        e.file = baseName(p.file); e.holderSession = holder ? holder.id : null;
        e.activity = activity || `Aspetta: ${e.file || 'un file'} è occupato da ${holder ? holder.name : 'un collega'}`; e.message = e.activity;
        target.status = 'thinking'; target.activity = e.activity; target.tool = null; break; }
      case 'PreCompact': s.status = 'working'; s.activity = 'Riordina gli appunti'; break;
      case 'SessionEnd': e.reason = clip(p.reason, 80); this.ended.add(sid); this.sessions.delete(sid); this.pendingTasks.delete(sid); break;
      default: return null;
    }
    e.session = this.sessionView(s);
    if (chatChanged) e.session.messages = s.messages;
    this.push(e);
    return e;
  }
}
