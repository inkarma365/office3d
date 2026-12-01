#!/usr/bin/env node
// Plays a typical first day of work in a client's office, through the same API the orchestrator (T3 Code) will use.
//   node scripts/simulate.mjs <hook url> <orchestrator token> [--fast]
// Get both with: node scripts/sessions.mjs orch-token <id>
const [hookUrl, token] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const fast = process.argv.includes('--fast');
if (!hookUrl || !token) { console.log('Uso: node scripts/simulate.mjs <hook url> <token orchestratore> [--fast]'); process.exit(1); }

const sleep = s => new Promise(r => setTimeout(r, (fast ? s / 4 : s) * 1000));
async function send(e) {
  const r = await fetch(hookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': token }, body: JSON.stringify(e) });
  const out = await r.json().catch(() => ({}));
  console.log(`${new Date().toLocaleTimeString('it-IT')}  ${e.session_id.padEnd(7)} ${e.hook_event_name.padEnd(17)} → ${r.status} ${out.status || out.error || ''}`);
}
const prompt = (who, text) => send({ hook_event_name: 'UserPromptSubmit', session_id: who, prompt: text });
const tool = async (who, name, input, secs = 8, extra = {}) => {
  await send({ hook_event_name: 'PreToolUse', session_id: who, tool_name: name, tool_input: input, ...extra });
  await sleep(secs);
  await send({ hook_event_name: extra.fail ? 'PostToolUseFailure' : 'PostToolUse', session_id: who, tool_name: name, tool_input: input, ...extra });
};
const done = (who, activity) => send({ hook_event_name: 'Stop', session_id: who, office_activity: activity });

// Paolo gives out the work; the others start in parallel.
async function paolo() {
  await prompt('paolo', 'Avvia il progetto e assegna i compiti');
  await tool('paolo', 'Read', { file_path: 'brief/richiesta-cliente.md' }, 6);
  await tool('paolo', 'Write', { file_path: 'planning/piano-lavori.md', content: '# Piano\n- Analisi\n- Design\n- Sviluppo\n- Test\n' }, 8);
  await done('paolo', 'Ha assegnato i compiti');
}
async function giulio() {
  await sleep(3);
  await tool('giulio', 'Write', { file_path: 'preventivi/preventivo.pdf', content: 'Preventivo' }, 12);
  await done('giulio', 'Preventivo pronto, inviato al cliente');
}
async function sara() {
  await sleep(10);
  await prompt('sara', 'Studia il mercato e i concorrenti del cliente');
  for (const q of ['concorrenti pasticcerie online Lombardia', 'prezzi panettone artigianale online']) await tool('sara', 'WebSearch', { query: q }, 9);
  await tool('sara', 'Read', { file_path: 'marketing/note-concorrenti.md' }, 6);
  await tool('sara', 'Read', { file_path: 'marketing/target.md' }, 6);
  await tool('sara', 'Read', { file_path: 'marketing/trend.md' }, 6);
  await tool('sara', 'Write', { file_path: 'marketing/analisi.md', content: '# Analisi di mercato\n' }, 8);
  await done('sara', 'Analisi di mercato consegnata');
}
async function marta() {
  await sleep(18);
  await prompt('marta', 'Prepara la moodboard e il primo layout della home');
  await tool('marta', 'WebFetch', { url: 'https://dribbble.com/search/pasticceria' }, 10);
  await tool('marta', 'Write', { file_path: 'design/home.fig', content: 'layout' }, 14);
  await done('marta', 'Layout della home pronto');
}
async function luca() {
  await sleep(30);
  await prompt('luca', 'Costruisci la pagina prodotto');
  await tool('luca', 'Task', { subagent_type: 'ricerca', description: 'Cerca un tema e-commerce' }, 2);
  await send({ hook_event_name: 'SubagentStart', session_id: 'luca', agent_id: 'luca-1', agent_type: 'ricerca' });
  await tool('luca', 'WebSearch', { query: 'tema e-commerce leggero' }, 8, { agent_id: 'luca-1', agent_type: 'ricerca' });
  await send({ hook_event_name: 'SubagentStop', session_id: 'luca', agent_id: 'luca-1', agent_type: 'ricerca', last_assistant_message: 'Trovato un tema adatto' });
  await tool('luca', 'Edit', { file_path: 'src/pages/prodotto.tsx', old_string: '<div/>', new_string: '<Prodotto nome="Panettone classico" />' }, 10);
  await tool('luca', 'Bash', { command: 'npm run build' }, 10);
  await done('luca', 'Pagina prodotto pronta');
}
async function davide() {
  await sleep(36);
  await prompt('davide', 'Prepara il carrello e i pagamenti');
  await tool('davide', 'Edit', { file_path: 'api/carrello.ts', old_string: 'todo', new_string: 'export function totale(righe) { return righe.reduce((s, r) => s + r.prezzo * r.qta, 0); }' }, 10);
  await tool('davide', 'Bash', { command: 'npm test' }, 8, { fail: true });
  await tool('davide', 'Edit', { file_path: 'api/carrello.ts', old_string: 'r.qta', new_string: 'r.quantita' }, 6);
  await tool('davide', 'Bash', { command: 'npm test' }, 8);
  await done('davide', 'Carrello e pagamenti pronti');
}
async function elena() {
  await sleep(70);
  await prompt('elena', 'Prova tutto il percorso di acquisto');
  await tool('elena', 'Bash', { command: 'npx playwright test acquisto' }, 14);
  await done('elena', 'Tutti i test superati');
}
async function alessi() {
  await sleep(50);
  await prompt('alessi', 'Prepara contratto e fattura di acconto');
  await tool('alessi', 'Write', { file_path: 'amministrazione/contratto.pdf', content: 'contratto' }, 10);
  await done('alessi', 'Contratto pronto');
}

await Promise.all([paolo(), giulio(), sara(), marta(), luca(), davide(), elena(), alessi()]);
console.log('Simulazione finita.');
