/* ---------- Office3D: the lobby with Nina, and a client's own office ---------- */
// At / the team works in the Milan office while Nina, at reception, chats with the visitor in the side panel. When she
// has what the squad needs, the server opens the client's own office (/s/<id>) and mails them its link.
// In a client's office the side panel's first tab shows their project, and the war-room whiteboard shows the brief.
const O3D_CITY = Object.hasOwn(CITIES, 'milan') ? 'milan' : 'generic';
const o3d = { team: null, brief: null, chatId: null, busy: false, done: false, muted: false, lobbySeq: 0 };
const O3D_STAGES = { brief: 'Preventivo in preparazione', quote: 'Preventivo inviato', accepted: 'Preventivo accettato', paid: 'Pagamento ricevuto · lavori in corso',
  working: 'Lavori in corso', review: 'In revisione', done: 'Consegnato' };

// The lobby's ambient work shouldn't ring or pop toasts: only Nina and the visitor matter there.
{ const realToast = toast, realChime = chime;
  toast = (...args) => o3d.muted ? null : realToast(...args);
  chime = (...args) => o3d.muted ? null : realChime(...args); }

const o3dEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Nina writes a little Markdown (bold, bullet lists). Escape first, then turn only those into markup.
function o3dRich(text) {
  const lines = o3dEsc(text).split('\n'), out = []; let list = false;
  for (const raw of lines) {
    const l = raw.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>'), item = /^\s*[-•*]\s+(.*)$/.exec(l);
    if (item) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${item[1]}</li>`); continue; }
    if (list) { out.push('</ul>'); list = false; }
    out.push(l.trim() ? `<p>${l}</p>` : '');
  }
  if (list) out.push('</ul>');
  return out.join('');
}

function o3dSetup() {
  if (O3D_MODE === 'demo') return;
  document.body.classList.add('o3d', 'o3d-' + O3D_MODE);
  const tab = $('#panel .tabs [data-tab="o3d"]');
  if (!tab) return;
  tab.textContent = O3D_MODE === 'lobby' ? 'Nina' : 'Progetto';
  tab.click();
  if (O3D_MODE === 'lobby') o3dChatSetup();
}

/* ---------- lobby ---------- */
function o3dSession(m, status, activity, extra = {}) {
  return { id: m.id, agent: 'claude-code', cwd: '/lobby/' + m.id, home: '/lobby', project: 'Office3D', title: `${m.name} · ${m.role}`,
    entrypoint: 't3-code', permissionMode: 'default', status, activity, name: m.name, role: m.role, color: m.color, look: m.look, member: m.id, ...extra };
}
// A local event, shaped like the ones the server sends, so the lobby uses the same choreography as a live office.
function o3dLocal(m, type, status, activity, extra = {}) {
  const e = { type, sessionId: m.id, at: Date.now(), agentId: null, agentType: null, ...extra, session: o3dSession(m, status, activity) };
  o3d.muted = m.id !== 'nina';
  try { onLiveEvent(e, false); } finally { o3d.muted = false; }
}

// What the team does in the lobby while nobody's project is on: everyday agency work, in Italian.
const O3D_CHORES = {
  paolo: [['Pianifica le consegne della settimana', [['Read', 'planning/settimana.md'], ['Write', 'planning/assegnazioni.md']]]],
  giulio: [['Prepara un preventivo', [['WebSearch', 'costi hosting e-commerce'], ['Write', 'preventivi/bozza.pdf']]], ['Richiama un cliente', [['Read', 'crm/contatti.csv']]]],
  sara: [['Calendario social di dicembre', [['WebSearch', 'trend Instagram Natale'], ['Write', 'marketing/calendario.md']]], ['Analisi concorrenti', [['WebFetch', 'concorrenti.example'], ['Read', 'marketing/report.md']]]],
  alessi: [['Registra le fatture del mese', [['Read', 'amministrazione/fatture.xlsx'], ['Write', 'amministrazione/prima-nota.xlsx']]]],
  marta: [['Moodboard per una pasticceria', [['WebFetch', 'pinterest.com/dolci'], ['Write', 'design/moodboard.fig']]], ['Rivede la homepage', [['Read', 'design/home.fig']]]],
  luca: [['Sistema la pagina prodotto', [['Read', 'src/pages/prodotto.tsx'], ['Edit', 'src/pages/prodotto.tsx'], ['Bash', 'npm run build']]]],
  davide: [['API per gli ordini', [['Read', 'api/ordini.ts'], ['Edit', 'api/ordini.ts'], ['Bash', 'npm test']]]],
  elena: [['Test del checkout', [['Bash', 'npx playwright test checkout'], ['Read', 'test/report.html']]]],
};

async function o3dStartLobby() {
  live.connected = live.everConnected = true;
  try { o3d.team = await (await fetch('/api/team')).json(); } catch (_) { o3d.team = null; }
  if (!o3d.team) { $('#mode-line').textContent = 'Ufficio non raggiungibile'; return; }
  const all = [o3d.team.reception, ...o3d.team.members];
  onSnapshot({ sessions: all.map(m => ({ ...o3dSession(m, 'idle', m.id === 'nina' ? 'Accoglie chi arriva' : 'In pausa caffè'), subagents: [], messages: [] })),
    recent: [], recentMax: 200, now: Date.now(), showCode: true, approvals: [] });
  setModeLine(); o3dTeamCard();
  // A few teammates are always busy; the rest take breaks around the office.
  const busy = new Set();
  const work = async m => {
    if (busy.has(m.id)) return; busy.add(m.id);
    const [prompt, steps] = pick(O3D_CHORES[m.id] || [['Riordina la scrivania', [['Read', 'note.md']]]]);
    o3dLocal(m, 'UserPromptSubmit', 'thinking', prompt, { prompt });
    for (const [tool, arg] of steps) {
      await wait(rand(6, 14));
      o3dLocal(m, 'PreToolUse', 'working', `${tool} ${arg}`, { tool, summary: arg });
      await wait(rand(8, 20));
      o3dLocal(m, 'PostToolUse', 'thinking', 'Ragiona', { tool, summary: arg });
    }
    await wait(rand(4, 8));
    o3dLocal(m, 'Stop', 'done', 'Finito');
    busy.delete(m.id);
  };
  const crew = o3d.team.members;
  crew.slice(0, 3).forEach((m, i) => setTimeout(() => work(m), 2500 + i * 4000));
  setInterval(() => { if (busy.size < 4) work(pick(crew.filter(m => !busy.has(m.id)))); }, 16000);
}

function o3dTeamCard() {
  const el = $('#o3d-team'); if (!el || !o3d.team) return;
  el.innerHTML = o3d.team.members.map(m => `<li><i style="background:${o3dEsc(m.color)}"></i><b>${o3dEsc(m.name)}</b><span>${o3dEsc(m.role)}</span></li>`).join('');
}

/* ---------- Nina's chat ---------- */
function o3dChatSetup() {
  const form = $('#o3d-form'), input = $('#o3d-input');
  form.addEventListener('submit', e => { e.preventDefault(); o3dSend(); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); o3dSend(); } });
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; });
  // A conversation left open in this tab carries on after a reload.
  try { const saved = JSON.parse(sessionStorage.getItem('office3d:chat') || 'null'); if (saved && saved.chatId) { o3d.chatId = saved.chatId; o3d.done = !!saved.done; (saved.log || []).forEach(m => o3dBubble(m.role, m.text, m.url, false)); } } catch (_) {}
  if (!o3d.chatId) o3dCall({}).then(r => r && o3dBubble('nina', r.reply));
  o3dLock(o3d.done);
}
const o3dLog = [];
function o3dBubble(role, text, url, save = true) {
  const li = document.createElement('li'); li.className = 'o3d-msg ' + (role === 'nina' ? 'from-nina' : role === 'error' ? 'from-error' : 'from-me');
  li.innerHTML = (role === 'nina' ? o3dRich(text) : `<p>${o3dEsc(text).replace(/\n/g, '<br>')}</p>`) + (url ? `<a class="btn primary o3d-open" href="${o3dEsc(url)}">Apri il tuo ufficio</a>` : '');
  $('#o3d-chat').appendChild(li); li.scrollIntoView({ block: 'end', behavior: reduced ? 'auto' : 'smooth' });
  if (save && role !== 'error') { o3dLog.push({ role, text, url }); o3dKeep(); }
}
function o3dKeep() { try { sessionStorage.setItem('office3d:chat', JSON.stringify({ chatId: o3d.chatId, done: o3d.done, log: o3dLog.slice(-60) })); } catch (_) {} }
function o3dLock(on) { $('#o3d-input').disabled = on; $('#o3d-send').disabled = on; if (on) $('#o3d-input').placeholder = 'Ci sentiamo via email!'; }
function o3dTyping(on) {
  $('#o3d-typing').hidden = !on;
  const nina = o3d.team && o3d.team.reception; if (!nina) return;
  if (on) o3dLocal(nina, 'PreToolUse', 'working', 'Prende appunti', { tool: 'Write', summary: 'appunti-cliente.md' });
  else o3dLocal(nina, 'Stop', 'done', 'Ti ha risposto');
}
async function o3dCall(body) {
  try {
    const r = await fetch('/api/onboarding/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId: o3d.chatId, ...body }) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { o3dBubble('error', data.error || 'Qualcosa non ha funzionato. Riprova tra poco.'); return null; }
    if (data.chatId) { o3d.chatId = data.chatId; o3dKeep(); }
    return data;
  } catch (_) { o3dBubble('error', 'Non riesco a raggiungere l\'ufficio. Controlla la connessione e riprova.'); return null; }
}
async function o3dSend() {
  const input = $('#o3d-input'), text = input.value.trim();
  if (!text || o3d.busy || o3d.done) return;
  o3d.busy = true; input.value = ''; input.style.height = 'auto';
  o3dBubble('me', text);
  const nina = o3d.team && o3d.team.reception;
  if (nina) o3dLocal(nina, 'UserPromptSubmit', 'thinking', 'Ti ascolta', { prompt: text.slice(0, 160) });
  o3dTyping(true);
  const r = await o3dCall({ text });
  o3dTyping(false); o3d.busy = false;
  if (!r) return;
  o3dBubble('nina', r.reply, r.done ? r.sessionUrl : null);
  if (r.done) {
    o3d.done = true; o3dKeep(); o3dLock(true);
    if (nina) { const a = live.byId.get(nina.id); if (a) a.cheerUntil = performance.now() + 5000; }
    toast({ title: 'Il tuo ufficio è pronto', detail: r.mailed ? 'Ti abbiamo mandato il link via email' : 'Aprilo dal link nella chat' }, 'Apri', () => { location.href = r.sessionUrl; });
  }
  input.focus();
}

/* ---------- a client's office ---------- */
function o3dOffice(office) {
  if (!office || !office.brief) return;
  o3d.brief = office.brief;
  const b = office.brief, pane = $('#o3d-project'); if (!pane) return;
  document.title = `${b.progetto} · Office3D`;
  const row = (k, v) => v ? `<dt>${k}</dt><dd>${o3dEsc(v).replace(/\n/g, '<br>')}</dd>` : '';
  pane.innerHTML = `<p class="o3d-stage"><span class="dot"></span>${o3dEsc(O3D_STAGES[b.stage] || b.stage)}</p>
    <h3 class="o3d-title">${o3dEsc(b.progetto)}</h3>${b.cliente ? `<p class="o3d-client">${o3dEsc(b.cliente)}</p>` : ''}
    ${b.servizi && b.servizi.length ? `<p class="o3d-tags">${b.servizi.map(s => `<span>${o3dEsc(s)}</span>`).join('')}</p>` : ''}
    <dl class="o3d-brief">${row('Richiesta', b.descrizione)}${row('Obiettivi', b.obiettivi)}${row('Tempi', b.tempi)}</dl>
    <p class="note">Qui vedi la squadra al lavoro sul tuo progetto. Clicca un robot per sapere cosa sta facendo. Giulio ti scriverà via email con il preventivo.</p>`;
  floors.forEach(f => { if (f.placeholder || f.name === 'Il tuo progetto') f.name = b.progetto; });
  screensDirty = true; setModeLine();
}
function o3dLocked() {
  o3d.locked = true;
  const pane = $('#o3d-project'); if (!pane) return;
  pane.innerHTML = '<h3 class="o3d-title">Questo ufficio è privato</h3><p class="note">Aprilo con il link personale che ti abbiamo mandato via email. Se l’hai perso, scrivici a info@inkarma.it.</p>';
  $('#mode-line').textContent = 'Serve il link personale';
}

// The war-room whiteboard shows the client's brief instead of the latest code edit.
function drawBrief(b) {
  const x = board.x, W = 1536, H = 560;
  x.textAlign = 'left'; x.fillStyle = '#F7F8F6'; x.fillRect(0, 0, W, H);
  x.fillStyle = '#5B6A72'; x.font = `600 30px ${SANS}`; x.fillText('I L   P R O G E T T O', 44, 62);
  x.textAlign = 'right'; x.fillText(O3D_STAGES[b.stage] || '', W - 44, 62); x.textAlign = 'left';
  x.fillStyle = '#C9D1D4'; x.fillRect(44, 84, W - 88, 3);
  x.fillStyle = '#15212A'; x.font = '700 54px "Bricolage Grotesque", sans-serif'; x.fillText(fitText(x, b.progetto, W - 88), 44, 160);
  x.fillStyle = '#5B6A72'; x.font = `500 30px ${SANS}`; x.fillText(fitText(x, [b.cliente, (b.servizi || []).join(' · ')].filter(Boolean).join('  ·  '), W - 88), 44, 208);
  x.fillStyle = '#26343C'; x.font = `500 32px ${SANS}`;
  const words = String(b.descrizione || '').split(/\s+/); let line = '', y = 270;
  for (const w of words) { const t = line ? line + ' ' + w : w; if (x.measureText(t).width > W - 88) { x.fillText(line, 44, y); y += 44; line = w; if (y > H - 40) { line = '…'; break; } } else line = t; }
  if (line && y <= H - 30) x.fillText(line, 44, y);
  board.t.needsUpdate = true;
}
