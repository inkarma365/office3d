#!/usr/bin/env node
// Manage client offices through the running server's admin API (ADMIN_TOKEN and PUBLIC_URL come from .env).
//   node scripts/sessions.mjs list
//   node scripts/sessions.mjs new-link <id>          a new link for the client (the old one stops working)
//   node scripts/sessions.mjs orch-token <id>        a new token for the orchestrator (T3 Code) to post events
//   node scripts/sessions.mjs stage <id> <stage>     brief | quote | accepted | paid | working | review | done
//   node scripts/sessions.mjs create "<progetto>" <email> "<descrizione>" [--no-mail] [--meeting]
import { loadEnvFile, config } from '../server/config.js';

loadEnvFile();
const cfg = config();
const base = process.env.OFFICE_URL || `http://127.0.0.1:${cfg.port}`;
const [cmd, ...args] = process.argv.slice(2);
if (!cfg.adminToken) { console.error('ADMIN_TOKEN mancante in .env'); process.exit(1); }

async function call(method, path, body) {
  const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${cfg.adminToken}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) { console.error(`Errore ${r.status}: ${text || r.statusText}`); process.exit(1); }
  return text ? JSON.parse(text) : {};
}

switch (cmd) {
  case 'list': {
    const { sessions } = await call('GET', '/api/admin/sessions');
    for (const s of sessions) console.log([new Date(s.created_at).toISOString().slice(0, 16).replace('T', ' '), s.id, s.stage.padEnd(9), s.project, '·', s.company || s.client_name || '', s.email || ''].join('  '));
    if (!sessions.length) console.log('Nessun ufficio ancora.');
    break;
  }
  case 'new-link': console.log((await call('POST', `/api/admin/sessions/${args[0]}/viewer-link`)).url); break;
  case 'orch-token': { const t = await call('POST', `/api/admin/sessions/${args[0]}/orchestrator-token`); console.log(`hook:  ${t.hook}\ntoken: ${t.token}`); break; }
  case 'stage': await call('POST', `/api/admin/sessions/${args[0]}/stage`, { stage: args[1] }); console.log('ok'); break;
  case 'create': {
    const [progetto, email, descrizione] = args;
    const s = await call('POST', '/api/admin/sessions', { mail: !args.includes('--no-mail'), meeting: args.includes('--meeting'), brief: { nome: email?.split('@')[0], email, progetto, descrizione } });
    console.log(`ufficio: ${s.id}\nlink cliente: ${s.url}\nemail inviata: ${s.mailed ? 'sì' : 'no'}\nhook: ${s.hook}\ntoken orchestratore: ${s.orchestratorToken}`);
    break;
  }
  default:
    console.log('Uso: list | new-link <id> | orch-token <id> | stage <id> <stage> | create "<progetto>" <email> "<descrizione>" [--no-mail] [--meeting]');
}
