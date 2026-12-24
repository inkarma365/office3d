/* ---------- Office3D: the lobby with Nina, and a client's own office ---------- */
// At / the team works in the Milan office while Nina, at reception, chats with the visitor in a speech bubble next to her (nina.js). When she
// has what the squad needs, the server opens the client's own office (/s/<id>) and mails them its link.
// In a client's office the side panel's first tab shows their project, and the war-room whiteboard shows the brief.
const O3D_CITY = Object.hasOwn(CITIES, 'milan') ? 'milan' : 'generic';
const o3d = { team: null, brief: null, chatId: null, busy: false, done: false, muted: false, hush: false, lobbySeq: 0,
  // The client's project (see /api/s/<id>/project) and the small states of its page.
  pj: { init: false, data: null, raw: '', last: 0, timer: 0, loading: false, again: false, q: { text: '', busy: false, error: '', asked: '' }, a: { text: {}, busy: false, error: '' }, pay: { busy: '', error: '' } } };
const O3D_STAGES = { brief: 'Richiesta ricevuta', meeting: 'La squadra è in riunione', quote_draft: 'Preventivo in preparazione', quote: 'Preventivo pronto',
  accepted: 'Preventivo accettato', paid: 'Acconto ricevuto', working: 'Lavori in corso', review: 'In revisione', done: 'Consegnato', settled: 'Saldo ricevuto · grazie!' };

// The lobby's ambient work shouldn't ring or pop toasts: only Nina and the visitor matter there.
{ const realToast = toast, realChime = chime;
  toast = (...args) => o3d.muted || o3d.hush ? null : realToast(...args);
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
  tab.textContent = O3D_MODE === 'lobby' ? 'Servizi' : 'Progetto';
  // A first-time visitor needs the services, the team, the spaces and the view, not the tools for following work: no diary, and
  // of Personalizza only the light and the city (.lobby-hide in office.css hides the rest). `hidden` also keeps the
  // arrow keys off that tab.
  if (O3D_MODE === 'lobby') {
    $('#panel .tabs [data-tab="feed"]').hidden = true;
    $('#panel .tabs [data-tab="custom"]').textContent = 'Vista';
    $('#cust-agents').hidden = true;                                 // so ui.js draws no portraits for it
  }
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
  o3d.muted = m.id !== 'nina'; o3d.hush = !o3d.muted;                // Nina's answer shows in her bubble or on its pill: no toast says it again
  try { onLiveEvent(e, false); } finally { o3d.muted = o3d.hush = false; }
}

// What the team does in the lobby while nobody's project is on. It is a show, and it says so: each task starts with
// "Esempio:", works on files named as examples, and never names a client, an invoice or anything that looks like real data.
const O3D_CHORES = {
  paolo: [['pianifica le fasi di un progetto', [['Read', 'fasi-esempio.md'], ['Write', 'piano-esempio.md']]]],
  giulio: [['ripassa la struttura di un preventivo', [['Read', 'modello-esempio.md'], ['Write', 'voci-esempio.md']]]],
  sara: [['prepara un calendario editoriale', [['WebSearch', 'idee per un calendario editoriale'], ['Write', 'calendario-esempio.md']]], ['scrive il testo di una newsletter', [['Read', 'tono-esempio.md'], ['Write', 'newsletter-esempio.md']]]],
  alessi: [['riordina una lista di scadenze', [['Read', 'scadenze-esempio.md'], ['Write', 'promemoria-esempio.md']]]],
  marta: [['prova una palette di colori', [['WebSearch', 'abbinamenti di colori'], ['Write', 'palette-esempio.md']]], ['disegna una pagina iniziale', [['Read', 'pagina-esempio.md']]]],
  luca: [['costruisce una pagina di prova', [['Read', 'pagina-esempio.html'], ['Edit', 'pagina-esempio.html'], ['Bash', 'npm run build']]]],
  davide: [['scrive un servizio di prova', [['Read', 'servizio-esempio.js'], ['Edit', 'servizio-esempio.js'], ['Bash', 'npm test']]]],
  elena: [['controlla un modulo di prova', [['Bash', 'npm test'], ['Read', 'risultati-esempio.md']]]],
};

async function o3dStartLobby() {
  live.connected = live.everConnected = true;
  try { o3d.team = await (await fetch('/api/team')).json(); } catch (_) { o3d.team = null; }
  if (!o3d.team) { $('#mode-line').textContent = 'Ufficio non raggiungibile'; ninaOpen(); return; }   // the bubble says what went wrong
  const all = [o3d.team.reception, ...o3d.team.members];
  onSnapshot({ sessions: all.map(m => ({ ...o3dSession(m, 'idle', m.id === 'nina' ? 'Accoglie chi arriva' : 'In pausa caffè'), subagents: [], messages: [] })),
    recent: [], recentMax: 200, now: Date.now(), showCode: true });
  setModeLine(); o3dTeamCard();
  ninaWelcome(live.byId.get(o3d.team.reception.id));
  // A few teammates are always busy; the rest take breaks around the office.
  const busy = new Set();
  const work = async m => {
    if (busy.has(m.id)) return; busy.add(m.id);
    const [task, steps] = pick(O3D_CHORES[m.id] || [['riordina gli appunti', [['Read', 'appunti-esempio.md']]]]), prompt = 'Esempio: ' + task;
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

/* ---------- What we sell, with its prices ---------- */
const O3D_UNIT = { pagina: ' a pagina', pezzo: ' l’uno', mese: ' al mese' };
async function o3dServicesLoad() {
  let list; try { const r = await fetch('/api/services'); list = r.ok ? (await r.json()).services : null; } catch (_) { list = null; }
  if (!Array.isArray(list) || !list.length) return;               // no list, no heading: Nina answers anyway
  $('#o3d-services-list').innerHTML = list.map(s => `<details class="o3d-service"><summary><b>${o3dEsc(s.nome)}</b><span>${o3dEsc(s.sommario)}</span></summary>
    <ul>${s.voci.map(v => `<li><b>${o3dEsc(v.nome)}</b><em>${o3dEsc(o3dEur(v.prezzo_cents).replace(',00', ''))}${O3D_UNIT[v.unita] || ''}</em><span>${o3dEsc(v.compreso)}</span></li>`).join('')}</ul>
    <button type="button" class="btn sm" data-service="${o3dEsc(s.nome)}">Parlane con Nina</button></details>`).join('');
  $('#o3d-services').hidden = false;
  $('#o3d-services-list').addEventListener('click', e => {
    const b = e.target.closest('[data-service]'); if (!b) return;
    const input = $('#o3d-input'); if (input.disabled) return ninaOpen({ focus: true });
    ninaTalk(input.value.trim() ? input.value : `Mi interessa: ${b.dataset.service}. `);   // what the visitor was writing stays
  });
}

/* ---------- Nina's chat ---------- */
function o3dChatSetup() {
  const form = $('#o3d-form'), input = $('#o3d-input');
  ninaSetup();
  form.addEventListener('submit', e => { e.preventDefault(); o3dSend(); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); o3dSend(); } });
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; });
  // A conversation left open in this tab carries on after a reload.
  try { const saved = JSON.parse(sessionStorage.getItem('office3d:chat') || 'null'); if (saved && saved.chatId) { o3d.chatId = saved.chatId; o3d.done = !!saved.done; (saved.log || []).forEach(m => { o3dLog.push(m); o3dBubble(m.role, m.text, m.url, false); }); } } catch (_) {}
  fetch('/api/onboarding/info').then(r => r.ok ? r.json() : null).then(d => { if (d) o3dChecks(d.personChecks); }).catch(() => {});
  if (!o3d.chatId) o3dCall({}).then(r => r && o3dBubble('nina', r.reply));
  o3dLock(o3d.done);
  o3dServicesLoad();
}
// The page promises that a person checks each quote only once the server says so: without an answer it says nothing.
function o3dChecks(on) { $('#o3d-checks').hidden = on !== true; }
const o3dLog = [];
function o3dBubble(role, text, url, save = true) {
  const li = document.createElement('li'); li.className = 'o3d-msg ' + (role === 'nina' ? 'from-nina' : role === 'error' ? 'from-error' : 'from-me');
  li.innerHTML = (role === 'nina' ? o3dRich(text) : `<p>${o3dEsc(text).replace(/\n/g, '<br>')}</p>`) + (url ? `<a class="btn primary o3d-open" href="${o3dEsc(url)}">Apri il tuo ufficio</a>` : '')
    + (role === 'error' ? '<button type="button" class="btn sm" data-human>Parla con una persona</button>' : '');   // Nina cannot answer: a way out
  if (role === 'nina') li.dataset.text = text;
  $('#o3d-chat').appendChild(li);
  if (save && role !== 'error') { o3dLog.push({ role, text, url }); o3dKeep(); }
  ninaRead(role, save);
}
function o3dKeep() { try { sessionStorage.setItem('office3d:chat', JSON.stringify({ chatId: o3d.chatId, done: o3d.done, log: o3dLog.slice(-60) })); } catch (_) {} }
function o3dLock(on) { $('#o3d-input').disabled = on; $('#o3d-send').disabled = on; if (on) $('#o3d-input').placeholder = 'Ci sentiamo via email!'; }
function o3dTyping(on) {
  $('#o3d-typing').hidden = !on; ninaThinks(on);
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
  o3d.busy = false; o3dTyping(false);
  o3d.unsent = r ? '' : text;                                        // offered as the message for a person (contact.js)
  if (!r) return;
  o3dBubble('nina', r.reply, r.done ? r.sessionUrl : null);
  if (r.done) {
    o3d.done = true; o3dKeep(); o3dLock(true);
    if (nina) { const a = live.byId.get(nina.id); if (a) a.cheerUntil = performance.now() + 5000; }
    toast({ title: 'Il tuo ufficio è pronto', detail: r.mailed ? 'Ti abbiamo mandato il link via email' : 'Aprilo dal link nella chat' }, 'Apri', () => { location.href = r.sessionUrl; });
  }
  // On a phone the focus brings up the keyboard over the answer: only for someone who is typing.
  if (ninaUi.open && (!isMobile() || document.activeElement === input)) input.focus({ preventScroll: true });
}

/* ---------- a client's office ---------- */
// The brief on top (it comes with every {type:'office'} message), then the project: meeting, quote, documents.
// The project is read from /api/s/<id>/project at start and after each office message, never on a timer. An older
// server answers 404: then the tab shows only the brief, as before.
function o3dOffice(office) {
  if (!office || !office.brief) return;
  o3d.brief = office.brief;
  const pane = $('#o3d-project'); if (!pane) return;
  if (!o3d.pj.init) o3dProjectInit(pane);
  if (!pane.querySelector('.o3d-head')) pane.innerHTML = '<div class="o3d-head"></div><div class="o3d-pj"></div>';   // also after the "private" notice
  o3dHead();
  floors.forEach(f => { if (f.placeholder || f.name === 'Il tuo progetto') f.name = office.brief.progetto; });
  screensDirty = true; setModeLine();
  o3dProjectLoad();
}
function o3dHead() {
  const b = o3d.brief, el = $('#o3d-project .o3d-head'); if (!b || !el) return;
  const calls = o3d.pj.data && pjCall(o3d.pj.data);
  document.title = `${calls ? '● ' : ''}${b.progetto} · Office3D`;    // a dot in the tab of the browser: something waits for the client
  const row = (k, v) => v ? `<dt>${k}</dt><dd>${o3dEsc(v).replace(/\n/g, '<br>')}</dd>` : '';
  const brief = `<dl class="o3d-brief">${row('Richiesta', b.descrizione)}${row('Obiettivi', b.obiettivi)}${row('Tempi', b.tempi)}</dl>`;
  el.innerHTML = `<p class="o3d-stage"><span class="dot"></span>${o3dEsc(O3D_STAGES[b.stage] || b.stage)}</p>
    <h3 class="o3d-title">${o3dEsc(b.progetto)}</h3>${b.cliente ? `<p class="o3d-client">${o3dEsc(b.cliente)}</p>` : ''}
    ${b.servizi && b.servizi.length ? `<p class="o3d-tags">${b.servizi.map(s => `<span>${o3dEsc(s)}</span>`).join('')}</p>` : ''}
    ${o3d.pj.data ? `<details class="pj-more" data-open="brief"${pjUi.open.brief ? ' open' : ''}><summary>Che cosa ci hai chiesto</summary>${brief}</details>` : `${brief}<p class="note">Qui vedi la squadra al lavoro sul tuo progetto. Clicca un robot per sapere cosa sta facendo. Giulio ti scriverà via email con il preventivo.</p>`}`;
}
function o3dLocked() {
  o3d.locked = true; $('#o3d-human').hidden = true;                  // without the key the server does not know who writes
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
