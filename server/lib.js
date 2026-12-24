// Small pure helpers shared by the store and the server. Taken from the original agent-office bridge
// (store.js, discover.js, changes.js, focus.js) without the parts that read the local disk.

export const clip = (s, n = 140) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

/**
 * The address a daily limit counts on. An IPv6 connection comes with a whole /64 block, so a visitor could take a new
 * address for each request: the block counts as one visitor. An IPv4 address stays as it is, also written as ::ffff:1.2.3.4.
 */
export function addressBlock(ip) {
  const s = String(ip ?? '').trim().split('%')[0], v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  if (v4) return v4[1];
  if (!s.includes(':') || !URL.canParse(`http://[${s}]`)) return s;
  const [head, tail] = new URL(`http://[${s}]`).hostname.slice(1, -1).split('::'), parts = x => x ? x.split(':') : [];
  const left = parts(head), right = parts(tail);
  return [...left, ...Array(8 - left.length - right.length).fill('0'), ...right].slice(0, 4).join(':') + '::/64';
}

// A T3 Code thread: a UUID, or "thread:…" for a task T3 Code handed to another agent.
export const validUuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v || '');
export const validT3Thread = v => validUuid(v) || /^thread:[A-Za-z0-9%._:-]{1,300}$/.test(v || '');

const between = (text, tag) => text.includes(`<${tag}>`) ? text.split(`<${tag}>`)[1].split(`</${tag}>`)[0] : null;

// The T3 Code thread that handed this task to the agent, from the line T3 Code puts before it:
// [T3 Code: the agent in T3 thread "<thread id>" sent this message, not the user.]
export function delegatedBy(text) {
  const id = String(text ?? '').split('[T3 Code: the agent in T3 thread "')[1]?.split('"')[0];
  return id && validT3Thread(id) ? id : null;
}

// A prompt, as a title: the words only, without the lines T3 Code wraps around a delegated task.
const T3_LINE = /^\s*(\[T3 Code:[^\]]*\]|Act as the [\w -]+ for this task\.?)\s*$/;
export function promptTitle(text) {
  const words = between(String(text ?? ''), 'user_request') ?? between(String(text ?? ''), 'user_query') ?? String(text ?? '');
  return clip(words.split('\n').filter(l => !T3_LINE.test(l)).join('\n'), 80) || null;
}

// The lines an Edit or Write call changes, cut short, for the live feed.
const EDIT_LINES = 6, EDIT_CHARS = 160;
export function editOf(tool, input = {}) {
  const lines = s => { const l = String(s ?? '').replace(/\r/g, '').split('\n'); if (l[l.length - 1] === '') l.pop(); return l; };
  let del, add;
  if (tool === 'Edit') { del = lines(input.old_string); add = lines(input.new_string); }
  else if (tool === 'Write') { del = []; add = lines(input.content); }
  else return null;
  if (typeof (tool === 'Edit' ? input.new_string : input.content) !== 'string') return null;
  while (del.length && add.length && del[0] === add[0]) { del.shift(); add.shift(); }
  while (del.length && add.length && del[del.length - 1] === add[add.length - 1]) { del.pop(); add.pop(); }
  const cut = list => list.slice(0, EDIT_LINES).map(l => l.length > EDIT_CHARS ? l.slice(0, EDIT_CHARS - 1) + '…' : l);
  return { del: cut(del), add: cut(add), more: Math.max(0, del.length - EDIT_LINES) + Math.max(0, add.length - EDIT_LINES) };
}

// A short description of what a tool call is doing. Paths are shown relative to the agent's folder.
export function summarizeTool(name, input = {}, cwd = '') {
  input = input || {};
  const rel = p => { if (!p) return ''; const s = String(p); return cwd && s.startsWith(cwd + '/') ? s.slice(cwd.length + 1) : s; };
  switch (name) {
    case 'Bash': return clip(input.command, 120);
    case 'Read': case 'Edit': case 'Write': case 'NotebookEdit': return rel(input.file_path || input.notebook_path);
    case 'Grep': return `"${clip(input.pattern, 60)}"${input.path ? ' in ' + rel(input.path) : ''}`;
    case 'Glob': return clip(input.pattern, 80);
    case 'WebFetch': return clip(input.url, 100);
    case 'WebSearch': return `"${clip(input.query, 80)}"`;
    case 'Task': case 'Agent': return clip(`${input.subagent_type || 'agente'}: ${input.description || ''}`, 100);
    case 'TodoWrite': return 'aggiorna la lista dei compiti';
    default:
      if (name?.startsWith('mcp__')) { const [, server, tool] = name.split('__'); return `${server} · ${tool}`; }
      return clip(input.description || input.summary || '', 100);
  }
}

// A tool call that merges work: a PR merge, or merging a branch. Pulling main into a branch doesn't count.
const SYNC_REF = /^(main|master|trunk|develop|(origin|upstream)\/.+)$/;
export function isMerge(tool, input = {}) {
  if (tool?.startsWith('mcp__')) return /merge_pull_request|merge_pr$/.test(tool);
  if (tool !== 'Bash') return false;
  return String(input?.command || '').split(/&&|\|\||[;|\n]/).some(part => {
    const w = part.trim().split(/\s+/); while (w.length && /^\w+=/.test(w[0])) w.shift();
    if (w[0] === 'gh') return w[1] === 'pr' && w[2] === 'merge' && !w.includes('--auto') && !w.includes('--disable-auto');
    if (w[0] !== 'git') return false;
    let i = 1; while (i < w.length && w[i].startsWith('-')) i += w[i] === '-C' || w[i] === '-c' ? 2 : 1;
    if (w[i] !== 'merge') return false;
    const args = w.slice(i + 1), refs = args.filter(x => !x.startsWith('-')).map(x => x.replace(/^['"]|['"]$/g, ''));
    if (args.includes('--abort') || args.includes('--quit')) return false;
    return args.includes('--continue') || (refs.length > 0 && !refs.some(r => SYNC_REF.test(r)));
  });
}

export const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
