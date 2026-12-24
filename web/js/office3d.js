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
  document.title = `${b.progetto} · Office3D`;
  const row = (k, v) => v ? `<dt>${k}</dt><dd>${o3dEsc(v).replace(/\n/g, '<br>')}</dd>` : '';
  el.innerHTML = `<p class="o3d-stage"><span class="dot"></span>${o3dEsc(O3D_STAGES[b.stage] || b.stage)}</p>
    <h3 class="o3d-title">${o3dEsc(b.progetto)}</h3>${b.cliente ? `<p class="o3d-client">${o3dEsc(b.cliente)}</p>` : ''}
    ${b.servizi && b.servizi.length ? `<p class="o3d-tags">${b.servizi.map(s => `<span>${o3dEsc(s)}</span>`).join('')}</p>` : ''}
    <dl class="o3d-brief">${row('Richiesta', b.descrizione)}${row('Obiettivi', b.obiettivi)}${row('Tempi', b.tempi)}</dl>
    ${o3d.pj.data ? '' : '<p class="note">Qui vedi la squadra al lavoro sul tuo progetto. Clicca un robot per sapere cosa sta facendo. Giulio ti scriverà via email con il preventivo.</p>'}`;
}
function o3dLocked() {
  o3d.locked = true; $('#o3d-human').hidden = true;                  // without the key the server does not know who writes
  const pane = $('#o3d-project'); if (!pane) return;
  pane.innerHTML = '<h3 class="o3d-title">Questo ufficio è privato</h3><p class="note">Aprilo con il link personale che ti abbiamo mandato via email. Se l’hai perso, scrivici a info@inkarma.it.</p>';
  $('#mode-line').textContent = 'Serve il link personale';
}

/* ---------- the project: data ---------- */
// Money is in whole cents; the server computes every amount.
const o3dEur = c => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', useGrouping: 'always' }).format((Number(c) || 0) / 100);
const o3dDate = t => { const d = new Date(t); return t && !isNaN(d) ? d.toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' }) : ''; };
// A line of text from a model: a string, or an object with a title. Always shown as text.
const o3dTxt = x => typeof x === 'string' ? x : x && typeof x === 'object' ? String(x.titolo ?? x.descrizione ?? x.name ?? '') : String(x ?? '');
const o3dLines = v => (Array.isArray(v) ? v : v ? [v] : []).map(o3dTxt).filter(Boolean);
const o3dPJ = path => `/api/s/${O3D_SESSION}/${path}`;
async function o3dProjectFetch() {
  try {
    const r = await officeAuth.fetch(o3dPJ('project')); if (!r.ok) return null;
    const raw = await r.text(), data = JSON.parse(raw);
    return data && typeof data === 'object' && data.stage ? { raw, data } : null;
  } catch (_) { return null; }
}
// At most one read at a time and one every 2 s: a burst of office messages gives one more read, later.
function o3dProjectLoad() {
  const p = o3d.pj; if (!O3D_SESSION) return;
  if (p.loading) { p.again = true; return; }
  const wait = p.last + 2000 - Date.now();
  if (wait > 0) { if (!p.timer) p.timer = setTimeout(() => { p.timer = 0; o3dProjectLoad(); }, wait); return; }
  p.loading = true; p.last = Date.now();
  o3dProjectFetch().then(res => { p.loading = false; if (res) o3dProjectApply(res); if (p.again) { p.again = false; o3dProjectLoad(); } });
}
function o3dProjectApply({ raw, data }) {
  const p = o3d.pj; if (raw === p.raw) return;
  p.raw = raw; p.data = data;
  if (o3d.brief && data.stage !== o3d.brief.stage) { o3d.brief.stage = data.stage; screensDirty = true; }
  o3dHead(); o3dProjectRender();
}
async function o3dPost(path, body) {
  try {
    const r = await officeAuth.fetch(o3dPJ(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch (_) { return { status: 0, body: null }; }
}
// The server's own text is shown as it is; we add one only when it said nothing.
const o3dFail = (res, said) => res.body && res.body.error || (res.status ? said : 'Non riesco a raggiungere l’ufficio. Controlla la connessione e riprova.');

async function o3dAsk(text) {
  const q = o3d.pj.q; if (q.busy || !text.trim()) return;
  q.busy = true; q.error = ''; q.text = text; q.asked = text; o3dProjectRender();
  const res = await o3dPost('quote/questions', { text }), d = o3d.pj.data;
  q.busy = false;
  if (res.status === 201 && res.body && d) {
    d.questions = [...(d.questions || []), { question: res.body.question || text, answer: res.body.answer, at: res.body.at }];
    if (typeof res.body.questionsLeft === 'number') d.questionsLeft = res.body.questionsLeft;
    q.text = '';
  } else q.error = o3dFail(res, 'Non sono riuscito a mandare la domanda. Riprova tra poco.');
  o3dProjectRender();
}
// The answers to the team's questions: the ones the client wrote; the others stay open.
async function o3dAnswer() {
  const a = o3d.pj.a, d = o3d.pj.data; if (a.busy || !d) return;
  const answers = (d.teamQuestions || []).filter(x => !x.answer && (a.text[x.id] || '').trim()).map(x => ({ id: x.id, text: a.text[x.id].trim() }));
  if (!answers.length) { a.error = 'Scrivi almeno una risposta.'; return o3dProjectRender(); }
  a.busy = true; a.error = ''; o3dProjectRender();
  const res = await o3dPost('answers', { answers });
  a.busy = false;
  if (res.status === 200 && res.body && res.body.stage) {
    for (const x of answers) delete a.text[x.id];
    o3dProjectApply({ raw: JSON.stringify(res.body), data: res.body });
    toast({ title: 'Grazie! La squadra ha le tue risposte' });
  } else a.error = o3dFail(res, 'Non sono riuscito a mandare le risposte. Riprova tra poco.');
  o3dProjectRender();
}
async function o3dPay(kind) {
  const p = o3d.pj.pay; if (p.busy) return;
  p.busy = kind; p.error = ''; o3dProjectRender();
  const res = await o3dPost('pay', { kind });
  if (res.status === 200 && res.body && /^https?:\/\//i.test(res.body.url || '')) { location.href = res.body.url; return; }   // the button stays busy while the page leaves
  p.busy = ''; p.error = o3dFail(res, 'Non riesco ad aprire il pagamento. Riprova tra poco.'); o3dProjectRender();
}

/* ---------- the project: page ---------- */
// What the team asks the client: first in the tab, because it waits for them.
function o3dTeamHtml(d) {
  const all = d.teamQuestions || [], a = o3d.pj.a; if (!all.length) return '';
  const open = d.canAnswer === false ? [] : all.filter(x => !x.answer), done = all.filter(x => x.answer);
  const form = open.length ? `<form class="o3d-ask" id="o3d-answers" novalidate><p class="o3d-calm">Bastano poche parole. Se non lo sai, scrivilo: va bene lo stesso.</p>
    ${open.map(x => `<label class="o3d-sub" for="o3d-answer-${o3dEsc(x.id)}">${o3dEsc(x.question)}</label><textarea id="o3d-answer-${o3dEsc(x.id)}" data-answer="${o3dEsc(x.id)}" rows="2" maxlength="1000"${a.busy ? ' disabled' : ''}></textarea>`).join('')}
    ${a.error ? `<p class="o3d-err" role="alert">${o3dEsc(a.error)}</p>` : ''}
    <div class="o3d-ask-row"><span></span><button type="submit" class="btn sm primary"${a.busy ? ' disabled' : ''}>${a.busy ? 'Invio…' : 'Manda le risposte'}</button></div></form>` : '';
  const said = done.map(x => `<li><p class="o3d-q">${o3dEsc(x.question)}</p><p class="o3d-a"><b>Tu:</b> ${o3dEsc(x.answer)}</p></li>`).join('');
  return form || said ? `<section class="o3d-block"><h3 class="o3d-sec">La squadra ti chiede</h3>${form}${said ? `<ul class="o3d-qa">${said}</ul>` : ''}</section>` : '';
}
const O3D_PHASE = { todo: ['idle', 'Da fare'], doing: ['working', 'In corso'], check: ['idle', 'Una persona controlla'], done: ['done', 'Fatta'] };
function o3dMeetingHtml(m, decisions) {
  if (!m) return '';
  const decided = o3dLines(decisions).map(x => `<li>${o3dEsc(x)}</li>`).join('');
  const names = (m.attendees || []).map(a => `<li><b>${o3dEsc(a.name)}</b><span>${o3dEsc(a.role)}</span></li>`).join('');
  const agenda = o3dLines(m.agenda).map(x => `<li>${o3dEsc(x)}</li>`).join('');
  const pr = m.procedure && Array.isArray(m.procedure.fasi) ? m.procedure : null;
  const fasi = pr ? pr.fasi.map(f => {
    const who = f.responsabile && (f.responsabile.name || f.responsabile), acts = o3dLines(f.attivita);
    const st = O3D_PHASE[f.stato];
    return `<li><b>${o3dEsc(o3dTxt(f.titolo))}</b>${st ? `<em class="pill s-${st[0]}">${st[1]}</em>` : ''}${who ? `<span>Chi se ne occupa: ${o3dEsc(o3dTxt(who))}</span>` : ''}
      ${acts.length ? `<span>${acts.map(o3dEsc).join(' · ')}</span>` : ''}${f.consegna ? `<span>Tu ricevi: ${o3dEsc(o3dTxt(f.consegna))}</span>` : ''}</li>`;
  }).join('') : '';
  return `<section class="o3d-block"><h3 class="o3d-sec">Riunione</h3>
    ${m.status === 'running' ? '<p class="o3d-calm">La squadra è in riunione: sta preparando il tuo preventivo. Non devi fare nulla.</p>' : m.status === 'pending' ? `<p class="o3d-calm">${names ? 'La riunione è cominciata e non è ancora finita. Ti scriviamo quando il preventivo è pronto: non devi fare nulla.' : 'La riunione sta per cominciare.'}</p>` : ''}
    ${names ? `<p class="o3d-sub">Chi partecipa</p><ul class="o3d-people">${names}</ul>` : ''}
    ${agenda ? `<p class="o3d-sub">Di cosa si parla</p><ul class="o3d-list">${agenda}</ul>` : ''}
    ${decided ? `<p class="o3d-sub">Che cosa abbiamo scelto</p><ul class="o3d-list">${decided}</ul>` : ''}
    ${fasi ? `<p class="o3d-sub">Come lavoreremo</p><ol class="o3d-phases">${fasi}</ol>${pr.tempi ? `<p class="o3d-calm">Tempi: ${o3dEsc(o3dTxt(pr.tempi))}</p>` : ''}` : ''}</section>`;
}
function o3dQuoteHtml(d) {
  const q = d.quote; if (!q) return '';
  const pj = o3d.pj, c = d.canPay || {}, paid = d.payments || {};
  const sum = (k, v, cls = '') => `<div class="${cls}"><dt>${k}</dt><dd>${o3dEsc(o3dEur(v))}</dd></div>`;
  const open = q.status === 'sent' && d.stage === 'quote';
  let pay = '';
  if (open && q.expired && paid.deposit !== 'paid') pay = '<p class="o3d-calm">Questo preventivo è scaduto. Scrivi a info@inkarma.it e ti mandiamo uno aggiornato.</p>';
  else if (open && c.deposit && c.online) pay = `<button type="button" class="btn primary o3d-pay" data-pay="deposit"${pj.pay.busy ? ' disabled' : ''}>${pj.pay.busy === 'deposit' ? 'Ti porto al pagamento…' : `Accetta e paga l'acconto (${o3dEsc(o3dEur(q.deposit_cents))})`}</button>`;
  else if (open && !c.online && paid.deposit !== 'paid') pay = '<p class="o3d-calm">Per il pagamento dell’acconto ti scriviamo noi, per metterci d’accordo.</p>';
  else if (q.status === 'accepted' || paid.deposit === 'paid') pay = '<p class="o3d-calm">Hai accettato il preventivo e l’acconto è stato ricevuto. Grazie!</p>';
  const qs = (d.questions || []).map(x => `<li><p class="o3d-q">${o3dEsc(x.question)}</p>${x.answer ? `<p class="o3d-a"><b>Giulio:</b> ${o3dEsc(x.answer)}</p>` : '<p class="o3d-a">Ti risponde una persona della squadra, via email.</p>'}</li>`).join('');
  const waiting = pj.q.busy ? `<li><p class="o3d-q">${o3dEsc(pj.q.asked)}</p><p class="o3d-a o3d-wait" role="status">Giulio sta scrivendo la risposta. Può volerci anche un minuto.</p></li>` : '';
  const left = typeof d.questionsLeft === 'number' ? d.questionsLeft : null;
  const ask = open ? (left === 0 ? '<p class="o3d-calm">Hai usato tutte le domande. Per altro scrivici via email.</p>'
    : `<form class="o3d-ask" novalidate><label class="o3d-sub" for="o3d-qtext">Hai una domanda sul preventivo?</label>
      <textarea id="o3d-qtext" rows="3" maxlength="1000"${pj.q.busy ? ' disabled' : ''}></textarea>
      ${pj.q.error ? `<p class="o3d-err" role="alert">${o3dEsc(pj.q.error)}</p>` : ''}
      <div class="o3d-ask-row">${left !== null ? `<span class="o3d-calm">${left === 1 ? 'Ti resta 1 domanda' : `Ti restano ${left} domande`}</span>` : '<span></span>'}<button type="submit" class="btn sm"${pj.q.busy ? ' disabled' : ''}>${pj.q.busy ? 'Invio…' : 'Chiedi a Giulio'}</button></div></form>`) : '';
  return `<section class="o3d-block"><h3 class="o3d-sec">Preventivo${q.version > 1 ? ` · versione ${o3dEsc(q.version)}` : ''}</h3>
    <ul class="o3d-lines">${(q.voci || []).map(v => `<li><span>${o3dEsc(v.descrizione)}</span><b>${o3dEsc(o3dEur(v.importo_cents))}</b></li>`).join('')}</ul>
    <dl class="o3d-sums">${sum('Imponibile', q.net_cents)}${sum(`IVA ${q.vat_percent}%`, q.vat_cents)}${sum('Totale', q.total_cents, 'o3d-total')}${sum('Acconto (50%)', q.deposit_cents)}${sum('Saldo alla consegna', q.balance_cents)}</dl>
    ${q.tempi ? `<p class="o3d-calm"><b>Tempi:</b> ${o3dEsc(o3dTxt(q.tempi))}</p>` : ''}${q.note ? `<p class="o3d-calm o3d-notes">${o3dEsc(o3dTxt(q.note))}</p>` : ''}
    ${q.valid_until ? `<p class="o3d-calm">Valido fino al ${o3dEsc(o3dDate(q.valid_until))}</p>` : ''}
    ${pay}${pj.pay.error ? `<p class="o3d-err" role="alert">${o3dEsc(pj.pay.error)}</p>` : ''}
    ${qs || waiting ? `<p class="o3d-sub">Le tue domande</p><ul class="o3d-qa">${qs}${waiting}</ul>` : ''}${ask}</section>`;
}
function o3dRestHtml(d) {
  const c = d.canPay || {}, pj = o3d.pj;
  const docs = (d.documents || []).map(x => `<li><button type="button" class="o3d-docbtn" data-doc="${o3dEsc(x.n)}"><b>${o3dEsc(x.title)}</b><span>${o3dEsc(x.member && x.member.name)}</span></button></li>`).join('');
  // Documents that a person still has to read before the client: only how many, never which.
  const n = Number(d.documentsWaiting) || 0;
  const checking = !n ? '' : `<p class="o3d-calm">${n === 1 ? 'Un documento è scritto: una persona lo controlla prima di mostrartelo.' : `${o3dEsc(n)} documenti sono scritti: una persona li controlla prima di mostrarteli.`}</p>`;
  let end = '';
  if (d.stage === 'done' && c.balance) end = c.online ? `<button type="button" class="btn primary o3d-pay" data-pay="balance"${pj.pay.busy ? ' disabled' : ''}>${pj.pay.busy === 'balance' ? 'Ti porto al pagamento…' : 'Paga il saldo'}</button>`
    : '<p class="o3d-calm">Per il saldo ti scriviamo noi, per metterci d’accordo.</p>';
  else if (d.stage === 'settled') end = '<p class="o3d-thanks">Grazie! Il progetto è saldato.</p>';
  return `${docs || checking ? `<section class="o3d-block"><h3 class="o3d-sec">Documenti</h3>${docs ? `<ul class="o3d-docs">${docs}</ul>` : ''}${checking}</section>` : ''}
    ${end ? `<section class="o3d-block">${end}${d.stage === 'done' && pj.pay.error ? `<p class="o3d-err" role="alert">${o3dEsc(pj.pay.error)}</p>` : ''}</section>` : ''}`;
}
// Built only when the data or a local state changes. The question being typed survives it.
function o3dProjectRender() {
  const pj = o3d.pj, el = $('#o3d-project .o3d-pj'), d = pj.data; if (!el) return;
  const old = el.querySelector('#o3d-qtext'), had = document.activeElement && el.contains(document.activeElement) ? document.activeElement.id : '';
  if (old && !old.disabled) pj.q.text = old.value;
  el.innerHTML = d ? o3dTeamHtml(d) + o3dMeetingHtml(d.meeting, d.decisions) + o3dQuoteHtml(d) + o3dRestHtml(d) : '';
  const ta = el.querySelector('#o3d-qtext');
  if (ta) ta.value = pj.q.text;
  for (const x of el.querySelectorAll('[data-answer]')) x.value = pj.a.text[x.dataset.answer] || '';
  const again = had && document.getElementById(had);
  if (again && !again.disabled) again.focus({ preventScroll: true });
}
function o3dProjectInit(pane) {
  o3d.pj.init = true;
  pane.addEventListener('click', e => {
    const pay = e.target.closest('[data-pay]'), doc = e.target.closest('[data-doc]');
    if (pay) o3dPay(pay.dataset.pay); else if (doc) o3dDocOpen(doc.dataset.doc);
  });
  pane.addEventListener('input', e => { const n = e.target.dataset.answer; if (n) o3d.pj.a.text[n] = e.target.value; });
  pane.addEventListener('submit', e => { e.preventDefault(); if (e.target.id === 'o3d-answers') return o3dAnswer(); const ta = e.target.querySelector('textarea'); if (ta) o3dAsk(ta.value); });
  pane.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && e.target.matches('#o3d-qtext')) { e.preventDefault(); e.target.form.requestSubmit(); } });
  addEventListener('pageshow', e => { if (e.persisted && o3d.pj.pay.busy) { o3d.pj.pay.busy = ''; o3dProjectRender(); } });   // back from the payment page
  o3dReturnFromStripe();
}
// Stripe sends the client back with ?pagato=1 or 0. It only picks the toast: the server confirms the payment itself.
function o3dReturnFromStripe() {
  const u = new URL(location.href), v = u.searchParams.get('pagato'); if (v === null) return;
  u.searchParams.delete('pagato'); history.replaceState(null, '', u.pathname + u.search + u.hash);
  if (v === '1') toast({ title: 'Grazie! Stiamo registrando il pagamento: tra poco lo vedrai qui' });
  else if (v === '0') toast({ title: 'Pagamento non completato: puoi riprovare quando vuoi' });
}

/* ---------- a document, in a dialog ---------- */
function o3dDocDialog() {
  let dlg = $('#o3d-doc'); if (dlg) return dlg;
  dlg = document.createElement('dialog'); dlg.id = 'o3d-doc'; dlg.className = 'o3d-doc';
  dlg.innerHTML = '<div class="o3d-doc-head"><h2></h2><button type="button" class="btn sm" data-close>Chiudi</button></div><p class="o3d-doc-by"></p><pre class="o3d-doc-body"></pre>';
  dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });   // Esc closes it too
  document.body.appendChild(dlg); return dlg;
}
async function o3dDocOpen(n) {
  const dlg = o3dDocDialog(), seq = o3d.pj.docSeq = (o3d.pj.docSeq || 0) + 1;
  const meta = ((o3d.pj.data && o3d.pj.data.documents) || []).find(x => String(x.n) === String(n)) || {};
  const set = (title, by, body) => { dlg.querySelector('h2').textContent = title; dlg.querySelector('.o3d-doc-by').textContent = by; dlg.querySelector('.o3d-doc-body').textContent = body; };
  set(meta.title || 'Documento', meta.member ? `Scritto da ${meta.member.name}` : '', 'Carico il documento…');
  if (!dlg.open) dlg.showModal();
  let res = { status: 0, body: null };
  try { const r = await officeAuth.fetch(o3dPJ('documents/' + encodeURIComponent(n))); res = { status: r.status, body: await r.json().catch(() => null) }; } catch (_) {}
  if (seq !== o3d.pj.docSeq) return;
  const b = res.body;
  if (res.status === 200 && b && typeof b.body === 'string') set(b.title || meta.title || 'Documento', b.member ? `Scritto da ${b.member.name}` : '', b.body);
  else set(meta.title || 'Documento', '', o3dFail(res, 'Non riesco ad aprire il documento. Riprova tra poco.'));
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
