#!/usr/bin/env node
// File claims: several coding agents share one checkout and must not overwrite each other.
// PreToolUse (Edit, Write, MultiEdit, NotebookEdit) claims the file for the agent; a second agent is denied until the
// claim is released or expires. The claims live in a SQLite file in the git COMMON dir, so every worktree of the
// repository shares one store (two worktrees never conflict: their file paths differ).
// Rule of the hook: it never waits for long and it never blocks because of its own failure. Any error -> allow, silent.
// Bash edits are NOT covered: the hook only sees the file tools.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TTL_MS = Number(process.env.CLAIMS_TTL_MS) || 15 * 60 * 1000;   // CLAIMS_* variables exist for the tests
const BUSY_MS = 250;                                                  // a busy database is never waited on longer than this
const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const WIN = process.platform === 'win32';
const nowMs = () => Number(process.env.CLAIMS_NOW) || Date.now();

// The common git dir, found by reading files (no git process: the hook must stay fast). null when outside a repository.
export function commonGitDir(start) {
  let dir = path.resolve(start);
  for (;;) {
    const dot = path.join(dir, '.git');
    let st = null;
    try { st = fs.statSync(dot); } catch { /* not here */ }
    if (st?.isDirectory()) return dot;
    if (st?.isFile()) {                                               // a linked worktree: ".git" says where its own dir is
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dot, 'utf8'));
      if (!m) return null;
      const own = path.resolve(dir, m[1].trim());
      try { return path.resolve(own, fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim()); } catch { return own; }
    }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

// The key of a file: its absolute real path (also for a file that does not exist yet), lower case on Windows.
export function claimKey(file, cwd) {
  const abs = path.resolve(cwd || process.cwd(), file);
  const tail = []; let cur = abs;
  for (;;) {
    try { cur = fs.realpathSync.native(cur); break; } catch { /* missing: resolve its parent */ }
    const up = path.dirname(cur);
    if (up === cur) break;
    tail.unshift(path.basename(cur)); cur = up;
  }
  const real = path.join(cur, ...tail);
  return WIN ? real.toLowerCase() : real;
}

export const ownerOf = p => p.agent_id ? `${p.session_id}/${p.agent_id}` : String(p.session_id);

async function openDb(gitDir) {
  const prev = process.emitWarning;
  process.emitWarning = () => {};                                     // node:sqlite prints an "experimental" notice
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } finally { process.emitWarning = prev; }
  const db = new DatabaseSync(path.join(gitDir, 'office-claims.db'));
  db.exec(`PRAGMA busy_timeout=${BUSY_MS}`);
  db.exec(`CREATE TABLE IF NOT EXISTS claims (path TEXT PRIMARY KEY, owner TEXT NOT NULL, session_id TEXT NOT NULL, agent_id TEXT NOT NULL DEFAULT '',
    agent_type TEXT NOT NULL DEFAULT '', claimed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`);
  return db;
}

const ago = ms => { const m = Math.max(0, Math.round(ms / 60000)); return m < 1 ? 'less than a minute' : `${m} minute${m === 1 ? '' : 's'}`; };
const clock = ms => new Date(ms).toTimeString().slice(0, 5);
const who = r => `${r.agent_type ? r.agent_type + ' ' : ''}${(r.agent_id || r.session_id).slice(0, 8)}`;

export function denyReason(r, now) {
  return `This file is claimed by ${who(r)}, which claimed it ${ago(now - r.claimed_at)} ago; the claim expires at ${clock(r.expires_at)} ` +
    `(or when that agent stops). Work on a different file or task, or ask the coordinator. Do not retry this edit in a loop.`;
}

/** Try to claim `key` for the payload's agent. Returns null to allow, or the holder row to deny. */
export function tryClaim(db, key, p, now = nowMs()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM claims WHERE expires_at <= ?').run(now);
    const held = db.prepare('SELECT * FROM claims WHERE path = ?').get(key);
    const owner = ownerOf(p);
    let out = null;
    if (!held || held.owner === owner) {
      db.prepare(`INSERT INTO claims (path, owner, session_id, agent_id, agent_type, claimed_at, expires_at) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(path) DO UPDATE SET expires_at = excluded.expires_at`)
        .run(key, owner, String(p.session_id), p.agent_id || '', String(p.agent_type || ''), now, now + TTL_MS);
    } else out = held;
    db.exec('COMMIT');
    return out;
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* nothing open */ } throw e; }
}

export function release(db, p) {
  const sid = String(p.session_id);
  switch (p.hook_event_name) {
    case 'SubagentStop': if (p.agent_id) db.prepare('DELETE FROM claims WHERE owner = ?').run(ownerOf(p)); break;
    case 'Stop': db.prepare('DELETE FROM claims WHERE owner = ?').run(sid); break;                       // its own; subagents may still work
    case 'SessionEnd': db.prepare('DELETE FROM claims WHERE session_id = ?').run(sid); break;
  }
}

// What the hook prints: nothing to allow, or the deny decision.
export async function handle(p) {
  if (!p || typeof p !== 'object' || typeof p.session_id !== 'string' || !p.session_id) return null;
  const ev = p.hook_event_name;
  const start = typeof p.cwd === 'string' && p.cwd ? p.cwd : process.cwd();
  if (ev === 'PreToolUse') {
    if (!FILE_TOOLS.has(p.tool_name)) return null;
    const file = p.tool_input?.file_path ?? p.tool_input?.notebook_path;
    if (typeof file !== 'string' || !file) return null;
    const key = claimKey(file, start), gitDir = commonGitDir(path.dirname(key));
    if (!gitDir) return null;                                                                              // outside any repository
    const db = await openDb(gitDir);
    try {
      const held = tryClaim(db, key, p);
      return held ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: denyReason(held, nowMs()) } } : null;
    } finally { db.close(); }
  }
  if (ev === 'SubagentStop' || ev === 'Stop' || ev === 'SessionEnd') {
    const gitDir = commonGitDir(start); if (!gitDir) return null;
    const db = await openDb(gitDir);
    try { db.exec('BEGIN IMMEDIATE'); release(db, p); db.exec('COMMIT'); } finally { db.close(); }
  }
  return null;
}

async function hookMain() {
  let raw = '';
  for await (const c of process.stdin) raw += c;
  const out = await handle(JSON.parse(raw));
  if (out) process.stdout.write(JSON.stringify(out));
}

async function cli(args) {
  const { execFileSync } = await import('node:child_process');
  const gitDir = commonGitDir(process.cwd());
  if (!gitDir) { console.error('Not inside a git repository.'); return 2; }
  const db = await openDb(gitDir), now = nowMs();
  db.prepare('DELETE FROM claims WHERE expires_at <= ?').run(now);
  const rows = db.prepare('SELECT * FROM claims ORDER BY claimed_at').all();
  const line = r => `${r.path}  ${r.owner}${r.agent_type ? ` (${r.agent_type})` : ''}  claimed ${ago(now - r.claimed_at)} ago, expires ${clock(r.expires_at)}`;
  const [cmd, arg] = args;
  if (cmd === 'list') { rows.forEach(r => console.log(line(r))); if (!rows.length) console.log('No active claims.'); return 0; }
  if (cmd === 'release' && arg) {
    const n = arg === '--all' ? db.prepare('DELETE FROM claims').run().changes
      : db.prepare('DELETE FROM claims WHERE owner = ? OR session_id = ? OR agent_id = ?').run(arg, arg, arg).changes;
    console.log(`Released ${n} claim${n === 1 ? '' : 's'}.`); return 0;
  }
  if (cmd === 'check') {
    // Drift: files changed in this checkout that are claimed by someone else (--owner tells who "me" is), or not claimed at all.
    const me = args[args.indexOf('--owner') + 1] || null;
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    const status = execFileSync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], { encoding: 'utf8', cwd: top }).split('\0').filter(Boolean);
    const byPath = new Map(rows.map(r => [r.path, r]));
    let bad = 0;
    for (let i = 0; i < status.length; i++) {
      const code = status[i].slice(0, 2), file = status[i].slice(3);
      if (code[0] === 'R' || code[0] === 'C') i++;                                                          // -z: the old name follows
      const r = byPath.get(claimKey(file, top));
      if (r && me && r.owner !== me) { bad++; console.log(`CONFLICT ${file}: changed here, claimed by ${r.owner}`); }
      else if (!r) console.log(`unclaimed ${file}: changed without a claim (a Bash edit?)`);
      else console.log(`claimed   ${file}: ${r.owner}`);
    }
    if (!status.length) console.log('No changed files.');
    return bad ? 1 : 0;
  }
  console.error('Usage: claims.mjs list | release <owner|session|--all> | check [--owner <owner>]'); return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length) cli(args).then(c => process.exit(c), e => { console.error(e.message); process.exit(2); });
  else hookMain().then(() => process.exit(0), () => process.exit(0));                                       // fail open
}
