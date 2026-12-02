// Agents that write to each other or wait for each other's files (CoordinationMail, CoordinationConflict).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { normalize } from './adapters.js';

const team = new Map([['sara', { id: 'sara', name: 'Sara', role: 'Analista', color: '#fff' }], ['luca', { id: 'luca', name: 'Luca', role: 'Sviluppo', color: '#000' }]]);
const office = (tenantId = 't1') => {
  const s = new Store({ tenantId, project: 'P', team });
  s.ingest({ hook_event_name: 'SessionStart', session_id: 'sara' }); s.ingest({ hook_event_name: 'SessionStart', session_id: 'luca' });
  return s;
};
const mail = (s, extra = {}) => s.ingest({ hook_event_name: 'CoordinationMail', session_id: 'sara', to_session: 'luca', subject: 'Ho finito la ricerca', ...extra });
const conflict = (s, extra = {}) => s.ingest({ hook_event_name: 'CoordinationConflict', session_id: 'luca', file: 'src/app.js', holder_session: 'sara', ...extra });

test('a mail names the receiver, keeps the sender status and clips the subject', () => {
  const s = office();
  s.ingest({ hook_event_name: 'PreToolUse', session_id: 'sara', tool_name: 'Read', tool_input: { file_path: '/x/a.txt' } });
  const e = mail(s, { subject: 'x'.repeat(300) });
  assert.equal(e.type, 'CoordinationMail'); assert.equal(e.toSession, 'luca'); assert.equal(e.subject.length, 80);
  assert.equal(e.session.activity, 'Scrive a Luca'); assert.equal(e.session.status, 'working');
  assert.equal(s.recent.at(-1), e);
});

test('a mail to an unknown, invalid or missing colleague is still accepted, with no target', () => {
  const s = office();
  for (const to of ['nessuno', 'bad id!', '', 42, null, undefined, { a: 1 }]) {
    const e = mail(s, { to_session: to });
    assert.ok(e, String(to)); assert.equal(e.toSession, null); assert.equal(e.session.activity, 'Scrive a un collega');
  }
});

test('names never cross offices: a colleague of another client is no one', () => {
  const a = office('t1'), b = new Store({ tenantId: 't2', project: 'Q', team: new Map() });
  b.ingest({ hook_event_name: 'SessionStart', session_id: 'sara' });
  const e = b.ingest({ hook_event_name: 'CoordinationMail', session_id: 'sara', to_session: 'luca', subject: 'ciao' });
  assert.equal(e.toSession, null); assert.equal(e.session.activity, 'Scrive a un collega');
  assert.equal(conflict(a, { holder_session: 'sara' }).holderSession, 'sara');
  const c = b.ingest({ hook_event_name: 'CoordinationConflict', session_id: 'sara', file: 'f.js', holder_session: 'luca' });
  assert.equal(c.holderSession, null); assert.match(c.session.activity, /da un collega$/);
});

test('mail text is untrusted: markup stays text, whitespace is flattened', () => {
  const e = mail(office(), { subject: '<img src=x onerror=alert(1)>\n\n  ciao' });
  assert.equal(e.subject, '<img src=x onerror=alert(1)> ciao');          // the page renders it with textContent
});

test('a conflict shows the file base name and the holder, and is not a status that waits for the client', () => {
  const s = office();
  const e = conflict(s, { file: 'C:\\Users\\mario\\segreto\\preventivo.pdf' });
  assert.equal(e.file, 'preventivo.pdf'); assert.equal(e.holderSession, 'sara');
  assert.equal(e.session.activity, 'Aspetta: preventivo.pdf è occupato da Sara');
  assert.notEqual(e.session.status, 'waiting'); assert.equal(e.session.status, 'thinking');
  assert.equal(conflict(s, { file: '/var/www/../etc/passwd' }).file, 'passwd');
  assert.equal(conflict(s, { file: undefined, holder_session: undefined }).session.activity, 'Aspetta: un file è occupato da un collega');
  assert.equal(conflict(s, { file: 'a/' + 'n'.repeat(200) }).file.length, 60);
});

test('a conflict of a subagent blocks only that subagent; its next tool call clears it', () => {
  const s = office();
  s.ingest({ hook_event_name: 'SubagentStart', session_id: 'luca', agent_id: 'sub1', agent_type: 'ricerca' });
  s.ingest({ hook_event_name: 'PreToolUse', session_id: 'luca', tool_name: 'Read', tool_input: { file_path: '/a' } });
  const e = conflict(s, { agent_id: 'sub1' });
  assert.equal(e.agentId, 'sub1');
  const sub = e.session && s.sessions.get('luca').subagents.sub1;
  assert.equal(sub.activity, 'Aspetta: app.js è occupato da Sara'); assert.equal(sub.status, 'thinking');
  assert.equal(s.sessions.get('luca').activity, 'Legge /a');                  // the parent keeps working
  s.ingest({ hook_event_name: 'PreToolUse', session_id: 'luca', agent_id: 'sub1', tool_name: 'Read', tool_input: { file_path: '/b' } });
  assert.equal(sub.status, 'working'); assert.equal(sub.activity, 'Legge /b');
});

test('the same guards apply: ended sessions, a stopped subagent, a bad id', () => {
  const s = office();
  s.ingest({ hook_event_name: 'SubagentStart', session_id: 'luca', agent_id: 'sub1' });
  s.ingest({ hook_event_name: 'SubagentStop', session_id: 'luca', agent_id: 'sub1' });
  assert.equal(conflict(s, { agent_id: 'sub1' }), null);                      // late event of a stopped subagent
  assert.equal(mail(s, { session_id: 'bad id!' }), null);
  s.ingest({ hook_event_name: 'SessionEnd', session_id: 'sara' });
  assert.equal(mail(s), null);                                                // sara is gone
  assert.equal(mail(s, { session_id: 'luca', to_session: 'sara' }).toSession, null);   // and nobody can write to her
  assert.equal(conflict(s, { holder_session: 'sara' }).holderSession, null);
});

test('a mail from someone who has not arrived yet brings them in', () => {
  const s = office();
  assert.ok(s.ingest({ hook_event_name: 'CoordinationMail', session_id: 'nuovo', to_session: 'sara', subject: 'ciao' }));
  assert.ok(s.sessions.has('nuovo'));
});

test('adapters accept both events for Claude-shaped agents and keep names in the sender\'s namespace', () => {
  const p = { hook_event_name: 'CoordinationMail', session_id: 'a', to_session: 'b', subject: 's' };
  assert.deepEqual(normalize('claude-code', p), p);
  const c = normalize('codex', p); assert.equal(c.hook_event_name, 'CoordinationMail'); assert.equal(c.session_id, 'codex:a'); assert.equal(c.to_session, 'codex:b');
  const k = normalize('qwen', { hook_event_name: 'CoordinationConflict', session_id: 'a', holder_session: 'b', file: 'f' });
  assert.equal(k.holder_session, 'qwen:b');
  assert.equal(normalize('codex', { hook_event_name: 'CoordinationNope', session_id: 'a' }), null);
});
