// The file-claim hook (.claude/hooks/claims.mjs), run as a real process on fake payloads, in a temporary repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'hooks', 'claims.mjs');
const MIN = 60_000;

function run(payload, env = {}, args = [], cwd) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [HOOK, ...args], { env: { ...process.env, ...env }, cwd });
    let out = '', err = '';
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.on('close', code => resolve({ code, out, err }));
    p.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
}
const decision = r => r.out ? JSON.parse(r.out).hookSpecificOutput : null;

function repo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'claims-')));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'a');
  return dir;
}
const pre = (dir, file, who = {}, tool = 'Edit') => ({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: dir, tool_name: tool, tool_input: { file_path: file }, ...who });
const ev = (dir, name, who = {}) => ({ hook_event_name: name, session_id: 's1', cwd: dir, ...who });
const listClaims = async (dir, env) => (await run('', env, ['list'], dir)).out;

test('a free file is claimed and allowed, silently', async () => {
  const d = repo(), r = await run(pre(d, path.join(d, 'src', 'a.js')));
  assert.equal(r.code, 0); assert.equal(r.out, ''); assert.equal(r.err, '');
  assert.match(await listClaims(d), /a\.js\s+s1/);
});

test('the same owner renews its claim; another owner is denied with a reason that names the holder', async () => {
  const d = repo(), f = path.join(d, 'src', 'a.js'), t0 = Date.now();
  await run(pre(d, f, { agent_id: 'sub-aaaa1111', agent_type: 'Explore' }), { CLAIMS_NOW: t0 });
  const renew = await run(pre(d, f, { agent_id: 'sub-aaaa1111', agent_type: 'Explore' }), { CLAIMS_NOW: t0 + 5 * MIN });
  assert.equal(renew.out, '');
  const deny = decision(await run(pre(d, f, { session_id: 's2' }), { CLAIMS_NOW: t0 + 6 * MIN }));
  assert.equal(deny.hookEventName, 'PreToolUse'); assert.equal(deny.permissionDecision, 'deny');
  const why = deny.permissionDecisionReason;
  assert.match(why, /Explore sub-aaaa/); assert.match(why, /6 minutes ago/); assert.match(why, /expires at \d\d:\d\d/);
  assert.match(why, /coordinator/); assert.match(why, /Do not retry/);
});

test('a subagent and its parent session are different owners', async () => {
  const d = repo(), f = path.join(d, 'src', 'a.js');
  await run(pre(d, f));
  assert.equal(decision(await run(pre(d, f, { agent_id: 'sub1', agent_type: 'general' }))).permissionDecision, 'deny');
  assert.equal(decision(await run(pre(d, path.join(d, 'src', 'b.js'), { agent_id: 'sub1' }))), null);
});

test('an expired claim is dropped', async () => {
  const d = repo(), f = path.join(d, 'src', 'a.js'), t0 = Date.now();
  await run(pre(d, f), { CLAIMS_NOW: t0 });
  assert.equal(decision(await run(pre(d, f, { session_id: 's2' }), { CLAIMS_NOW: t0 + 14 * MIN })).permissionDecision, 'deny');
  assert.equal((await run(pre(d, f, { session_id: 's2' }), { CLAIMS_NOW: t0 + 16 * MIN })).out, '');
});

test('release: SubagentStop frees the subagent, Stop the session, SessionEnd everything of the session', async () => {
  const d = repo(), f = n => path.join(d, 'src', n);
  await run(pre(d, f('a.js'))); await run(pre(d, f('b.js'), { agent_id: 'sub1' })); await run(pre(d, f('c.js'), { agent_id: 'sub2' }));
  await run(ev(d, 'SubagentStop', { agent_id: 'sub1' }));
  let l = await listClaims(d); assert.doesNotMatch(l, /b\.js/); assert.match(l, /a\.js/); assert.match(l, /c\.js/);
  await run(ev(d, 'Stop'));
  l = await listClaims(d); assert.doesNotMatch(l, /a\.js/); assert.match(l, /c\.js/);   // the session's own file is free, subagents keep theirs
  await run(ev(d, 'SessionEnd'));
  assert.match(await listClaims(d), /No active claims/);
  assert.equal((await run(pre(d, f('a.js'), { session_id: 's2' }))).out, '');
});

test('fail open: corrupt database, bad payload, file outside a repository, other tools', async () => {
  const d = repo(), f = path.join(d, 'src', 'a.js');
  fs.writeFileSync(path.join(d, '.git', 'office-claims.db'), 'this is not a database, not even close'.repeat(50));
  let r = await run(pre(d, f)); assert.deepEqual([r.code, r.out, r.err], [0, '', '']);
  r = await run('{not json'); assert.deepEqual([r.code, r.out], [0, '']);
  r = await run({ hook_event_name: 'PreToolUse' }); assert.deepEqual([r.code, r.out], [0, '']);
  r = await run(pre(d, f, {}, 'Bash')); assert.equal(r.out, '');
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'noclaims-')));
  r = await run(pre(outside, path.join(outside, 'x.txt'))); assert.deepEqual([r.code, r.out, r.err], [0, '', '']);
});

test('paths: relative, dotted, new files and symlinks resolve to one key; NotebookEdit uses notebook_path', async () => {
  const d = repo();
  await run(pre(d, 'src/./a.js'));
  assert.equal(decision(await run(pre(d, path.join(d, 'src', '..', 'src', 'a.js'), { session_id: 's2' }))).permissionDecision, 'deny');
  assert.equal(decision(await run(pre(d, path.join(d, 'src', 'new', 'deep.js'), { session_id: 's2' }))), null);   // does not exist yet
  assert.equal(decision(await run(pre(d, path.join(d, 'src', 'new', 'deep.js'), { session_id: 's3' }))).permissionDecision, 'deny');
  try { fs.symlinkSync(path.join(d, 'src'), path.join(d, 'link'), 'junction'); assert.equal(decision(await run(pre(d, path.join(d, 'link', 'a.js'), { session_id: 's2' }))).permissionDecision, 'deny'); } catch (e) { if (e.code !== 'EPERM') throw e; }
  const nb = { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(d, 'n.ipynb') } };
  await run(nb);
  assert.equal(decision(await run({ ...nb, session_id: 's2' })).permissionDecision, 'deny');
  if (process.platform === 'win32') assert.equal(decision(await run(pre(d, path.join(d, 'SRC', 'A.JS'), { session_id: 's2' }))).permissionDecision, 'deny');
});

test('worktrees share one store but never conflict: their paths differ', async () => {
  const main = repo(), wt = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'claims-wt-')));
  const own = path.join(main, '.git', 'worktrees', 'w1');
  fs.mkdirSync(own, { recursive: true }); fs.writeFileSync(path.join(own, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${own}\n`);
  fs.mkdirSync(path.join(wt, 'src')); fs.writeFileSync(path.join(wt, 'src', 'a.js'), 'a');
  await run(pre(main, path.join(main, 'src', 'a.js')));
  assert.equal((await run(pre(wt, path.join(wt, 'src', 'a.js'), { session_id: 's2' }))).out, '');          // same name, other worktree
  assert.ok(fs.existsSync(path.join(main, '.git', 'office-claims.db')));
  assert.match(await listClaims(wt), /s2/); assert.match(await listClaims(wt), /s1/);                     // the store is shared
});

test('two processes claim one file at once: exactly one wins', async () => {
  const d = repo(), f = path.join(d, 'src', 'a.js');
  await run(pre(d, path.join(d, 'src', 'warm.js')));                                                       // the table exists before the race
  // Six writes in a row can take longer than the hook's 250 ms on a slow disk, and a hook that waited too long lets the
  // edit through (by design). Here only the race counts, so each one may wait for its turn.
  const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => run(pre(d, f, { session_id: `racer${i}` }), { CLAIMS_BUSY_MS: 10_000 })));
  const wins = rs.filter(r => r.out === ''), denied = rs.filter(r => decision(r)?.permissionDecision === 'deny');
  assert.equal(wins.length, 1); assert.equal(denied.length, 5);
});

test('cli: release by owner and --all, check reports drift', async () => {
  const d = repo(); const git = (...a) => new Promise(res => { const p = spawn('git', a, { cwd: d }); p.on('close', res); });
  await git('init', '-q'); await git('add', '.'); await git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x');
  fs.appendFileSync(path.join(d, 'src', 'a.js'), 'x'); fs.writeFileSync(path.join(d, 'free.txt'), 'y');
  await run(pre(d, path.join(d, 'src', 'a.js'), { session_id: 'other' }));
  const chk = await run('', {}, ['check', '--owner', 's1'], d);
  assert.equal(chk.code, 1); assert.match(chk.out, /CONFLICT src\/a\.js.*other/); assert.match(chk.out, /unclaimed free\.txt/);
  assert.equal((await run('', {}, ['release', 'other'], d)).out.trim(), 'Released 1 claim.');
  await run(pre(d, path.join(d, 'src', 'a.js'))); assert.match((await run('', {}, ['release', '--all'], d)).out, /Released 1 claim/);
});
