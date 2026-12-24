/* ---------- Office3D: the client's project, from the meeting to the delivery ---------- */
// The first tab of a client's office. One thing at a time asks for the client (pjCall, in amber: a draft to approve, a
// question, a quote, the balance); the rest tells what happens. The scale model is the thread: one block for each piece
// of work, in the colour of who does it. It grows in the meeting, and fills up while the work goes on. No hours here.
// The drafts open on a lectern (lectern.js). Everything that comes from the server goes through o3dEsc.
const pjUi = {
  colors: {}, asked: false,                                          // who has which colour (/api/team)
  typed: {}, open: {},                                               // what was typed and which parts are open: a new render keeps them
  blocks: 0,                                                         // blocks already on the table: only the new ones drop
  talk: { to: '', busy: false, error: '' },
  phone: { data: null, asked: false, busy: false, error: '', edit: false },
};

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

/* ---------- the project: small parts ---------- */
const pjPaid = d => (d.payments || {}).deposit === 'paid';
const pjPhases = d => d.meeting && d.meeting.procedure && Array.isArray(d.meeting.procedure.fasi) ? d.meeting.procedure.fasi : [];
const pjColor = id => pjUi.colors[id] || 'var(--s-idle)';
const pjFace = id => `<i class="pj-face" style="--c:${o3dEsc(pjColor(id))}" aria-hidden="true"></i>`;
const pjNames = list => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} e ${list.at(-1)}`;
const pjTime = t => new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
/** The newest version of each piece that the client has seen. */
const pjLatest = d => { const by = new Map(); for (const x of d.drafts || []) if (!by.has(x.n) || by.get(x.n).version < x.version) by.set(x.n, x); return by; };
async function pjTeamLoad() {
  if (pjUi.asked) return; pjUi.asked = true;
  try {
    const t = await (await fetch('/api/team')).json();
    for (const m of [t.reception, ...t.members]) if (m && /^#[0-9a-f]{6}$/i.test(m.color)) pjUi.colors[m.id] = m.color;
    o3dProjectRender();
  } catch (_) { /* without the colours the page is grey, and still works */ }
}

/* ---------- the scale model ---------- */
// Blocks on a 4 × 3 base, drawn from the back to the front. `state`: full, half (in the making) or empty (to do).
function pjModel(blocks, fresh) {
  if (!blocks.length) return '';
  const A = 25, B = 13, H = 21, cells = [], out = [];
  for (let s = 0; s < 6; s++) for (let x = 0; x < 4; x++) if (s - x >= 0 && s - x < 3) cells.push([x, s - x]);
  blocks.forEach((b, i) => {
    const [x, y] = cells[i % 12], px = (x - y) * A, py = (x + y) * B - Math.floor(i / 12) * H - B * 6, c = o3dEsc(pjColor(b.who));
    const top = `M${px} ${py - H}l${A} ${B}l${-A} ${B}l${-A} ${-B}z`, left = `M${px - A} ${py - H + B}l${A} ${B}v${H}l${-A} ${-B}z`, right = `M${px + A} ${py - H + B}l${-A} ${B}v${H}l${A} ${-B}z`;
    out.push(`<g${i >= fresh ? ` class="pj-drop" style="--i:${Math.min(i - fresh, 12)}"` : ''}>${b.state === 'empty'
      ? `<path class="pj-paper" d="${top}${left}${right}" style="stroke:${c}"/><path d="${left}${right}" style="fill:${c}" opacity=".16"/>`
      : `<path d="${left}${right}${top}" style="fill:${c}"/>${b.state === 'half' ? `<path class="pj-paper" d="${top}${left}${right}" opacity=".5"/>` : ''}<path class="pj-light" d="${top}"/><path class="pj-shade" d="${right}"/>`}</g>`);
  });
  const high = Math.ceil(blocks.length / 12) * H;
  return `<svg class="pj-model" viewBox="-97 ${-82 - high} 219 ${108 + high}" aria-hidden="true"><path class="pj-base" d="M0 -88L118 -26L25 22L-93 -39Z"/>${out.join('')}</svg>`;
}
/** In the meeting: one block for each activity. After the deposit: each phase has the blocks of who does it. */
function pjBlocks(d) {
  const said = (d.meeting && d.meeting.interventi) || [], fasi = pjPhases(d);
  if (!pjPaid(d) || !fasi.some(f => f.stato)) return said.flatMap(c => o3dLines(c.attivita).map(() => ({ who: c.member.id, state: 'full' })));
  const own = id => fasi.filter(f => f.responsabile && f.responsabile.id === id).length;
  return fasi.flatMap(f => {
    const id = f.responsabile && f.responsabile.id, acts = said.filter(c => c.member.id === id).reduce((n, c) => n + o3dLines(c.attivita).length, 0);
    return Array.from({ length: Math.min(8, Math.max(2, Math.round(acts / own(id)))) }, () => ({ who: id, state: f.stato === 'done' ? 'full' : f.stato === 'todo' ? 'empty' : 'half' }));
  });
}

/* ---------- what waits for the client: one thing at a time ---------- */
function pjCall(d) {
  const draft = [...pjLatest(d).values()].sort((a, b) => a.n - b.n).find(x => x.status === 'client');
  if (draft) return { title: `${draft.member.name} ha ${draft.version > 1 ? 'rifatto' : 'preparato'} «${draft.title}»`, text: 'Guardala con calma: il lavoro va avanti quando dici che va bene.', go: 'Apri la bozza', attr: `data-draft="${o3dEsc(draft.id)}"` };
  const asks = d.canAnswer === false ? [] : (d.teamQuestions || []).filter(x => !x.answer);
  if (asks.length) return { title: asks.length > 1 ? `La squadra ha ${asks.length} domande per te` : asks[0].member ? `${asks[0].member.name} ha una domanda per te` : 'La squadra ha una domanda per te', text: 'Bastano poche parole.', go: 'Rispondi', attr: `data-go="o3d-answer-${o3dEsc(asks[0].id)}"` };
  if (d.quote && d.quote.status === 'sent' && d.stage === 'quote' && !d.quote.expired && !pjPaid(d)) return { title: 'Il preventivo è pronto', text: 'Leggilo con calma. Se una voce non è chiara, chiedi a Giulio.', go: 'Leggi il preventivo', attr: 'data-go="pj-quote"' };
  if (d.canPay && d.canPay.balance && d.canPay.online) return { title: 'Il lavoro è consegnato', text: 'Resta solo il saldo.', go: 'Vai al saldo', attr: 'data-go="pj-end"' };
  return null;
}
function pjCallHtml(d) {
  const c = pjCall(d);
  if (c) return `<section class="pj-call" aria-label="Aspettiamo te"><h3 class="pj-call-t">${o3dEsc(c.title)}</h3><p>${o3dEsc(c.text)}</p><button type="button" class="btn" ${c.attr}>${c.go}</button></section>`;
  const busy = [...new Set(pjPhases(d).filter(f => f.stato === 'doing' && f.responsabile).map(f => f.responsabile.name))];
  return pjPaid(d) && busy.length ? `<p class="pj-quiet">${o3dEsc(pjNames(busy))} ${busy.length > 1 ? 'stanno' : 'sta'} lavorando. Adesso non devi fare nulla.</p>` : '';
}

/* ---------- the project: page ---------- */
// What the team asks the client: at the top of the tab, because it waits for them.
function o3dTeamHtml(d) {
  const all = d.teamQuestions || [], a = o3d.pj.a; if (!all.length) return '';
  const open = d.canAnswer === false ? [] : all.filter(x => !x.answer), done = pjPaid(d) ? [] : all.filter(x => x.answer);   // later the diary has them
  const form = open.length ? `<form class="o3d-ask" id="o3d-answers" novalidate><p class="o3d-calm">Bastano poche parole. Se non lo sai, scrivilo: va bene lo stesso.</p>
    ${open.map(x => `<label class="o3d-sub" for="o3d-answer-${o3dEsc(x.id)}">${o3dEsc(x.question)}</label><textarea id="o3d-answer-${o3dEsc(x.id)}" data-answer="${o3dEsc(x.id)}" rows="2" maxlength="1000"${a.busy ? ' disabled' : ''}></textarea>`).join('')}
    ${a.error ? `<p class="o3d-err" role="alert">${o3dEsc(a.error)}</p>` : ''}
    <div class="o3d-ask-row"><span></span><button type="submit" class="btn sm primary"${a.busy ? ' disabled' : ''}>${a.busy ? 'Invio…' : 'Manda le risposte'}</button></div></form>` : '';
  const said = done.map(x => `<li><p class="o3d-q">${o3dEsc(x.question)}</p><p class="o3d-a"><b>Tu:</b> ${o3dEsc(x.answer)}</p></li>`).join('');
  return form || said ? `<section class="o3d-block"><h3 class="o3d-sec">La squadra ti chiede</h3>${form}${said ? `<ul class="o3d-qa">${said}</ul>` : ''}</section>` : '';
}
const O3D_PHASE = { todo: ['idle', 'Da fare'], doing: ['working', 'In corso'], check: ['idle', 'Una persona controlla'], client: ['waiting', 'Aspetta te'], done: ['done', 'Fatta'] };
function pjPhasesHtml(d) {
  const latest = pjLatest(d);
  return pjPhases(d).map((f, i) => {
    const who = f.responsabile && (f.responsabile.name || f.responsabile), acts = o3dLines(f.attivita), st = O3D_PHASE[f.stato], draft = latest.get(i + 1), after = f.stato === 'todo' && f.dopo && f.dopo.length ? f.dopo : null;
    return `<li><b>${o3dEsc(o3dTxt(f.titolo))}</b>${st ? `<em class="pill s-${st[0]}">${st[1]}</em>` : ''}${who ? `<span class="pj-who">${pjFace(f.responsabile.id)}<span>Chi se ne occupa: ${o3dEsc(o3dTxt(who))}</span></span>` : ''}
      ${acts.length ? `<span>${acts.map(o3dEsc).join(' · ')}</span>` : ''}${f.consegna ? `<span>Tu ricevi: ${o3dEsc(o3dTxt(f.consegna))}</span>` : ''}
      ${after ? `<span>Comincia dopo ${after.length > 1 ? 'le parti' : 'la parte'} ${o3dEsc(pjNames(after.map(String)))}</span>` : ''}
      ${draft ? `<button type="button" class="btn sm" data-draft="${o3dEsc(draft.id)}">${draft.status === 'client' ? 'Guarda la bozza' : `Rivedi la versione ${o3dEsc(draft.version)}`}</button>` : ''}</li>`;
  }).join('');
}
function o3dMeetingHtml(d, blocks, fresh) {
  const m = d.meeting; if (!m) return '';
  const work = pjPaid(d), decided = o3dLines(d.decisions).map(x => `<li>${o3dEsc(x)}</li>`).join(''), said = m.interventi || [];
  const names = (m.attendees || []).map(a => {
    const acts = said.filter(c => c.member.id === a.id).flatMap(c => o3dLines(c.attivita));
    return `<li>${pjFace(a.id)}<b>${o3dEsc(a.name)}</b><span>${o3dEsc(a.role)}</span>${acts.length ? `<p>${acts.map(o3dEsc).join(' · ')}</p>` : ''}</li>`;
  }).join('');
  const agenda = o3dLines(m.agenda).map(x => `<li>${o3dEsc(x)}</li>`).join(''), fasi = work ? '' : pjPhasesHtml(d), tempi = m.procedure && m.procedure.tempi;
  const calm = m.status === 'running' ? 'La squadra è in riunione: sta preparando il tuo preventivo. Non devi fare nulla.'
    : m.status === 'pending' ? (names ? 'La riunione è cominciata e non è ancora finita. Ti scriviamo quando il preventivo è pronto: non devi fare nulla.' : 'La riunione sta per cominciare.') : '';
  const count = blocks.length === 1 ? 'Un pezzo di lavoro sul tavolo.' : `${blocks.length} pezzi di lavoro sul tavolo.`;
  const inside = `${calm ? `<p class="o3d-calm">${calm}</p>` : ''}
    ${!work && blocks.length ? `<figure class="pj-table">${pjModel(blocks, fresh)}<figcaption>${count} Ogni cubetto è un’attività, del colore di chi la fa.</figcaption></figure>` : ''}
    ${names ? `<p class="o3d-sub">Chi partecipa</p><ul class="o3d-people">${names}</ul>` : ''}
    ${agenda ? `<p class="o3d-sub">Di cosa si parla</p><ul class="o3d-list">${agenda}</ul>` : ''}
    ${decided ? `<p class="o3d-sub">Che cosa abbiamo scelto</p><ul class="o3d-list">${decided}</ul>` : ''}
    ${fasi ? `<p class="o3d-sub">Come lavoreremo</p><ol class="o3d-phases">${fasi}</ol>${tempi ? `<p class="o3d-calm">Tempi: ${o3dEsc(o3dTxt(tempi))}</p>` : ''}` : ''}`;
  return work ? pjFold('meeting', 'La riunione', inside) : `<section class="o3d-block"><h3 class="o3d-sec">Riunione</h3>${inside}</section>`;
}
/** A part that is over, or rarely needed: closed until the client opens it. */
const pjFold = (key, title, inside) => `<details class="o3d-block pj-fold" data-open="${key}"${pjUi.open[key] ? ' open' : ''}><summary>${title}</summary>${inside}</details>`;
function pjWorkHtml(d, blocks, fresh) {
  const fasi = pjPhasesHtml(d), done = pjPhases(d).filter(f => f.stato === 'done').length, all = pjPhases(d).length; if (!fasi) return '';
  const tempi = d.meeting.procedure.tempi;
  return `<section class="o3d-block" id="pj-work"><h3 class="o3d-sec">Il lavoro</h3>
    <figure class="pj-table">${pjModel(blocks, fresh)}<figcaption>${done === all ? 'Il modellino è completo.' : done ? `${done} ${done === 1 ? 'parte finita' : 'parti finite'} su ${all}.` : 'Ognuno ha preso la sua parte.'}${done === all ? '' : ' Il modellino si riempie quando dici che una parte va bene.'}</figcaption></figure>
    <ol class="o3d-phases">${fasi}</ol>${tempi ? `<p class="o3d-calm">Tempi: ${o3dEsc(o3dTxt(tempi))}</p>` : ''}</section>`;
}
function o3dQuoteHtml(d) {
  const q = d.quote; if (!q) return '';
  const pj = o3d.pj, c = d.canPay || {}, paid = d.payments || {};
  const sum = (k, v, cls = '') => `<div class="${cls}"><dt>${k}</dt><dd>${o3dEsc(o3dEur(v))}</dd></div>`;
  const open = q.status === 'sent' && d.stage === 'quote', left = typeof d.questionsLeft === 'number' ? d.questionsLeft : null, canAsk = open && left !== 0;
  let pay = '';
  if (open && q.expired && paid.deposit !== 'paid') pay = '<p class="o3d-calm">Questo preventivo è scaduto. Scrivi a info@inkarma.it e ti mandiamo uno aggiornato.</p>';
  else if (open && c.deposit && c.online) pay = `<button type="button" class="btn primary o3d-pay" data-pay="deposit"${pj.pay.busy ? ' disabled' : ''}>${pj.pay.busy === 'deposit' ? 'Ti porto al pagamento…' : `Accetta e paga l'acconto (${o3dEsc(o3dEur(q.deposit_cents))})`}</button>
    <p class="o3d-calm">Si apre la pagina sicura di Stripe.${d.terms ? ` <button type="button" class="pj-link" data-doc="${o3dEsc(d.terms)}">Leggi prima le condizioni</button>` : ''}</p>`;
  else if (open && !c.online && paid.deposit !== 'paid') pay = '<p class="o3d-calm">Per il pagamento dell’acconto ti scriviamo noi, per metterci d’accordo.</p>';
  else if (q.status === 'accepted' || paid.deposit === 'paid') pay = '<p class="o3d-calm">Hai accettato il preventivo e l’acconto è stato ricevuto. Grazie!</p>';
  const qs = (d.questions || []).map(x => `<li><p class="o3d-q">${o3dEsc(x.question)}</p>${x.answer ? `<p class="o3d-a"><b>Giulio:</b> ${o3dEsc(x.answer)}</p>` : '<p class="o3d-a">Ti risponde una persona della squadra, via email.</p>'}</li>`).join('');
  const waiting = pj.q.busy ? `<li><p class="o3d-q">${o3dEsc(pj.q.asked)}</p><p class="o3d-a o3d-wait" role="status">Giulio sta scrivendo la risposta. Può volerci anche un minuto.</p></li>` : '';
  const ask = !open ? '' : !canAsk ? '<p class="o3d-calm">Hai usato tutte le domande. Per altro scrivici via email.</p>'
    : `<form class="o3d-ask" id="pj-ask" novalidate><label class="o3d-sub" for="o3d-qtext">Hai una domanda sul preventivo?</label>
      <textarea id="o3d-qtext" rows="3" maxlength="1000"${pj.q.busy ? ' disabled' : ''}></textarea>
      ${pj.q.error ? `<p class="o3d-err" role="alert">${o3dEsc(pj.q.error)}</p>` : ''}
      <div class="o3d-ask-row">${left !== null ? `<span class="o3d-calm">${left === 1 ? 'Ti resta 1 domanda' : `Ti restano ${left} domande`}</span>` : '<span></span>'}<button type="submit" class="btn sm"${pj.q.busy ? ' disabled' : ''}>${pj.q.busy ? 'Invio…' : 'Chiedi a Giulio'}</button></div></form>`;
  const lines = (q.voci || []).map((v, i) => `<li><span>${o3dEsc(v.descrizione)}${canAsk ? `<button type="button" class="pj-link" data-line="${i}" aria-label="Chiedi di «${o3dEsc(v.descrizione)}»"${pj.q.busy ? ' disabled' : ''}>Che cosa comprende?</button>` : ''}</span><b>${o3dEsc(o3dEur(v.importo_cents))}</b></li>`).join('');
  const inside = `<ul class="o3d-lines">${lines}</ul>
    <dl class="o3d-sums">${sum('Imponibile', q.net_cents)}${sum(`IVA ${q.vat_percent}%`, q.vat_cents)}${sum('Totale', q.total_cents, 'o3d-total')}</dl>
    <dl class="pj-split">${sum('Acconto (50%)', q.deposit_cents)}${sum('Saldo alla consegna', q.balance_cents)}</dl>
    ${q.tempi ? `<p class="o3d-calm"><b>Tempi:</b> ${o3dEsc(o3dTxt(q.tempi))}</p>` : ''}${q.note ? `<p class="o3d-calm o3d-notes">${o3dEsc(o3dTxt(q.note))}</p>` : ''}
    ${q.valid_until && open ? `<p class="o3d-calm">Valido fino al ${o3dEsc(o3dDate(q.valid_until))}</p>` : ''}
    ${pay}${pj.pay.error && open ? `<p class="o3d-err" role="alert">${o3dEsc(pj.pay.error)}</p>` : ''}
    ${qs || waiting ? `<p class="o3d-sub">Le tue domande</p><ul class="o3d-qa">${qs}${waiting}</ul>` : ''}${ask}`;
  const title = `Preventivo${q.version > 1 ? ` · versione ${o3dEsc(q.version)}` : ''}`;
  return pjPaid(d) ? pjFold('quote', title, inside) : `<section class="o3d-block" id="pj-quote" tabindex="-1"><h3 class="o3d-sec">${title}</h3>${inside}</section>`;
}

/* ---------- talk to the ones who work on it ---------- */
const PJ_ANSWER_WAIT = 3 * 60 * 1000;                                // after this, a person has the message
function pjTalkHtml(d) {
  const t = pjUi.talk, chat = d.chat || [], crew = [];
  for (const f of pjPhases(d)) if (f.responsabile && f.responsabile.id && !crew.some(c => c.id === f.responsabile.id)) crew.push(f.responsabile);
  if (!pjPaid(d) || !crew.length || (!chat.length && !d.chatLeft)) return '';
  for (const c of chat) if (!crew.some(x => x.id === c.member.id)) crew.push(c.member);
  if (!crew.some(c => c.id === t.to)) t.to = chat.length ? chat.at(-1).member.id : crew[0].id;
  const who = crew.find(c => c.id === t.to), left = d.chatLeft || 0;
  return `<section class="o3d-block" id="pj-talk"><h3 class="o3d-sec">Parla con chi ci lavora</h3>
    <div class="pj-crew" role="group" aria-label="A chi vuoi scrivere">${crew.map(c => `<button type="button" id="pj-to-${o3dEsc(c.id)}" data-to="${o3dEsc(c.id)}" aria-pressed="${c.id === t.to}">${pjFace(c.id)}<span>${o3dEsc(c.name)}</span></button>`).join('')}</div>
    ${pjThread(chat.filter(c => c.member.id === t.to), who.name)}
    ${left ? `<form class="o3d-ask" id="pj-talk-form" novalidate><label class="o3d-sub" for="pj-talk-text">Scrivi a ${o3dEsc(who.name)}</label><textarea id="pj-talk-text" data-keep rows="2" maxlength="1000"${t.busy ? ' disabled' : ''}></textarea>
      ${t.error ? `<p class="o3d-err" role="alert">${o3dEsc(t.error)}</p>` : ''}
      <div class="o3d-ask-row"><span class="o3d-calm">${left < 6 ? (left === 1 ? 'Oggi ti resta 1 messaggio' : `Oggi ti restano ${left} messaggi`) : ''}</span><button type="submit" class="btn sm"${t.busy ? ' disabled' : ''}>${t.busy ? 'Invio…' : 'Manda'}</button></div></form>`
      : '<p class="o3d-calm">Per oggi hai finito i messaggi. Per altro premi «Parla con una persona».</p>'}</section>`;
}
function pjThread(list, name) {
  if (!list.length) return '';
  const last = list.at(-1), late = Date.now() - last.at > PJ_ANSWER_WAIT;
  return `<ul class="pj-thread" aria-live="polite">${list.slice(-8).map(c => `<li class="${c.from === 'client' ? 'mine' : ''}"><b>${c.from === 'client' ? 'Tu' : o3dEsc(c.member.name)}</b><p>${o3dEsc(c.text)}</p>${c.person ? '<small>Ne parliamo anche con una persona della squadra: ti scrive via email.</small>' : ''}</li>`).join('')}
    ${last.from === 'client' ? `<li><p class="o3d-wait">${late ? 'Ti risponde una persona della squadra, via email.' : `${o3dEsc(name)} sta scrivendo…`}</p></li>` : ''}</ul>`;
}
async function pjTalkSend(to, text, draft) {
  const res = await o3dPost('messages', { to, text, ...(draft ? { draft } : {}) });
  if (res.status !== 201 || !res.body || !res.body.stage) return o3dFail(res, 'Non sono riuscito a mandare il messaggio. Riprova tra poco.');
  o3dProjectApply({ raw: JSON.stringify(res.body), data: res.body });
  return '';
}
async function pjTalk(text) {
  const t = pjUi.talk; if (t.busy) return;
  if (!text.trim()) { t.error = 'Scrivi il tuo messaggio.'; return o3dProjectRender(); }
  t.busy = true; t.error = ''; o3dProjectRender();
  t.error = await pjTalkSend(t.to, text.trim());
  t.busy = false; if (!t.error) pjUi.typed['pj-talk-text'] = '';
  o3dProjectRender();
}

/* ---------- the diary ---------- */
function pjDiary(d) {
  const out = [], add = (at, id, html) => { if (at) out.push({ at, id, html }); }, b = x => `<b>${o3dEsc(x.name)}</b>`;
  for (const x of d.feed || []) add(x.at, x.from.id, `${b(x.from)} ${x.kind === 'nota' ? 'scrive alla squadra' : x.kind === 'risposta' ? `risponde a ${x.to ? b(x.to) : 'un collega'}` : `chiede a ${x.to ? b(x.to) : 'un collega'}`}${x.text ? `<p>${o3dEsc(x.text)}</p>` : ''}`);
  for (const x of d.drafts || []) {
    const open = `<button type="button" class="pj-link" data-draft="${o3dEsc(x.id)}">${o3dEsc(x.title)}${x.version > 1 ? `, versione ${o3dEsc(x.version)}` : ''}</button>`;
    add(x.sent_at, x.member.id, `${b(x.member)} ti ha mandato ${open}`);
    if (x.status === 'approved') add(x.decided_at, '', `Hai approvato ${open}`);
    if (x.status === 'changes') add(x.decided_at, '', `Hai chiesto ${(x.comments || []).length === 1 ? 'una modifica' : 'delle modifiche'} a ${open}`);
  }
  for (const x of d.teamQuestions || []) {
    add(x.at, x.member ? x.member.id : '', `${x.member ? b(x.member) : 'La squadra'} ti ha chiesto<p>${o3dEsc(x.question)}</p>`);
    if (x.answer) add(x.answered_at, '', `Hai risposto<p>${o3dEsc(x.answer)}</p>`);
  }
  const paid = d.paidAt || {};
  add(paid.deposit, 'nina', 'Acconto ricevuto: il lavoro è partito'); add(paid.balance, 'nina', 'Saldo ricevuto. Grazie!');
  return out.sort((x, y) => y.at - x.at);
}
function pjDiaryHtml(d) {
  const all = pjPaid(d) ? pjDiary(d) : []; if (!all.length) return '';
  const day = t => new Date(t).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' }), days = [];
  for (const x of all) { const k = day(x.at); if (!days.length || days.at(-1).k !== k) days.push({ k, list: [] }); days.at(-1).list.push(x); }
  const today = day(Date.now()), html = days.map(g => `<h4>${g.k === today ? 'Oggi' : o3dEsc(g.k)}</h4><ul class="pj-diary">${g.list.map(x => `<li>${pjFace(x.id)}<div>${x.html}</div><time>${o3dEsc(pjTime(x.at))}</time></li>`).join('')}</ul>`);
  return `<section class="o3d-block"><h3 class="o3d-sec">Diario</h3>${html.slice(0, 2).join('')}${html.length > 2 ? `<details class="pj-more" data-open="diary"${pjUi.open.diary ? ' open' : ''}><summary>I giorni prima</summary>${html.slice(2).join('')}</details>` : ''}</section>`;
}

/* ---------- documents, the balance, how we write to the client ---------- */
function o3dRestHtml(d) {
  const docs = (d.documents || []).map(x => `<li><button type="button" class="o3d-docbtn" data-doc="${o3dEsc(x.n)}"><b>${o3dEsc(x.title)}</b><span>${o3dEsc(x.member && x.member.name)}</span></button></li>`).join('');
  // Documents that a person still has to read before the client: only how many, never which.
  const n = Number(d.documentsWaiting) || 0;
  const checking = !n ? '' : `<p class="o3d-calm">${n === 1 ? 'Un documento è scritto: una persona lo controlla prima di mostrartelo.' : `${o3dEsc(n)} documenti sono scritti: una persona li controlla prima di mostrarteli.`}</p>`;
  return docs || checking ? `<section class="o3d-block"><h3 class="o3d-sec">Documenti</h3>${docs ? `<ul class="o3d-docs">${docs}</ul>` : ''}${checking}</section>` : '';
}
function pjEndHtml(d) {
  const c = d.canPay || {}, pay = o3d.pj.pay;
  let end = '';
  if (d.stage === 'done' && c.balance) end = c.online ? `<button type="button" class="btn primary o3d-pay" data-pay="balance"${pay.busy ? ' disabled' : ''}>${pay.busy === 'balance' ? 'Ti porto al pagamento…' : `Paga il saldo${d.quote ? ` (${o3dEsc(o3dEur(d.quote.balance_cents))})` : ''}`}</button>`
    : '<p class="o3d-calm">Per il saldo ti scriviamo noi, per metterci d’accordo.</p>';
  else if (d.stage === 'settled') end = '<p class="o3d-thanks">Grazie! Il progetto è saldato.</p>';
  return end ? `<section class="o3d-block" id="pj-end" tabindex="-1"><h3 class="o3d-sec">Saldo</h3>${end}${d.stage === 'done' && pay.error ? `<p class="o3d-err" role="alert">${o3dEsc(pay.error)}</p>` : ''}</section>` : '';
}
async function pjPhoneCall(method, body) {
  const p = pjUi.phone; p.busy = true; p.error = '';
  if (method !== 'GET') o3dProjectRender();
  let res = { status: 0, body: null };
  try {
    const r = await officeAuth.fetch(o3dPJ('whatsapp'), { method, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    res = { status: r.status, body: await r.json().catch(() => null) };
  } catch (_) { /* told below */ }
  p.busy = false;
  if (res.status === 200 && res.body && 'available' in res.body) { p.data = res.body; if (method !== 'GET') { p.edit = false; pjUi.typed['pj-phone'] = ''; } }
  else if (method !== 'GET') p.error = o3dFail(res, 'Non sono riuscito a salvare il numero. Riprova tra poco.');
  o3dProjectRender();
}
// Email always; WhatsApp only when it is set up, with the consent in the words of the server.
function pjNoticeHtml() {
  const p = pjUi.phone, w = p.data; if (!w) return '';
  let more = '';
  if (w.available && w.phone && !w.optedOut && !p.edit) more = `<p class="o3d-calm">E su WhatsApp, al numero ${o3dEsc(w.phone)}.</p><div class="o3d-ask-row"><button type="button" class="btn sm" data-phone="edit">Cambia numero</button><button type="button" class="btn sm" data-phone="off"${p.busy ? ' disabled' : ''}>Solo per email</button></div>`;
  else if (w.available) more = `<form class="o3d-ask" id="pj-phone-form" novalidate>${w.optedOut ? '<p class="o3d-calm">Su WhatsApp ci hai chiesto di non scriverti più. Se cambi idea, lascia di nuovo il numero.</p>' : ''}
    <label class="o3d-sub" for="pj-phone">Vuoi gli avvisi anche su WhatsApp?</label><input id="pj-phone" data-keep type="tel" autocomplete="tel" inputmode="tel" maxlength="30" placeholder="+39 333 123 4567"${p.busy ? ' disabled' : ''}>
    <label class="pj-check"><input type="checkbox" id="pj-consent" data-keep${p.busy ? ' disabled' : ''}><span>${o3dEsc(w.consentText)}</span></label>
    ${p.error ? `<p class="o3d-err" role="alert">${o3dEsc(p.error)}</p>` : ''}<div class="o3d-ask-row"><span></span><button type="submit" class="btn sm"${p.busy ? ' disabled' : ''}>Attiva WhatsApp</button></div></form>`;
  return pjFold('notice', 'Come ti avvisiamo', `<p class="o3d-calm">Ti scriviamo per email quando c’è qualcosa da leggere o da decidere.</p>${more}`);
}

/* ---------- drawing, and what the client does ---------- */
// Built only when the data or a local state changes. What is being typed, what is open and the focus survive it.
function o3dProjectRender() {
  const pj = o3d.pj, el = $('#o3d-project .o3d-pj'), d = pj.data; if (!el) return;
  const old = el.querySelector('#o3d-qtext'), at = document.activeElement, had = at && el.contains(at) ? at.id : '', caret = had && at.matches('textarea') ? [at.selectionStart, at.selectionEnd] : null;
  if (old && !old.disabled) pj.q.text = old.value;
  if (!d) { el.innerHTML = ''; return; }
  const blocks = pjBlocks(d), fresh = pjUi.blocks > blocks.length ? 0 : pjUi.blocks, work = pjPaid(d);
  pjUi.blocks = blocks.length;
  const meeting = o3dMeetingHtml(d, blocks, fresh), quote = o3dQuoteHtml(d), top = pjCallHtml(d) + o3dTeamHtml(d);
  el.innerHTML = work ? top + pjEndHtml(d) + pjWorkHtml(d, blocks, fresh) + pjTalkHtml(d) + pjDiaryHtml(d) + o3dRestHtml(d) + quote + meeting + pjNoticeHtml()
    : top + quote + meeting + o3dRestHtml(d) + pjEndHtml(d) + pjNoticeHtml();
  const ta = el.querySelector('#o3d-qtext');
  if (ta) ta.value = pj.q.text;
  for (const x of el.querySelectorAll('[data-answer]')) x.value = pj.a.text[x.dataset.answer] || '';
  for (const x of el.querySelectorAll('[data-keep]')) if (x.type === 'checkbox') x.checked = !!pjUi.typed[x.id]; else x.value = pjUi.typed[x.id] || '';
  const again = had && document.getElementById(had);
  if (again && !again.disabled) { again.focus({ preventScroll: true }); if (caret && again.matches('textarea')) again.setSelectionRange(...caret); }
  pjLecternSync();
}
function pjGo(id) {
  const x = document.getElementById(id); if (!x) return;
  x.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  x.focus({ preventScroll: true });
}
function o3dProjectInit(pane) {
  o3d.pj.init = true;
  pjTeamLoad(); pjPhoneCall('GET');
  pane.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const s = b.dataset;
    if (s.pay) o3dPay(s.pay); else if (s.doc) pjDocOpen(Number(s.doc)); else if (s.draft) pjLecternOpen(Number(s.draft)); else if (s.go) pjGo(s.go);
    else if (s.to) { pjUi.talk.to = s.to; pjUi.talk.error = ''; o3dProjectRender(); }
    else if (s.line) pjAskLine(Number(s.line));
    else if (s.phone === 'edit') { pjUi.phone.edit = true; o3dProjectRender(); pjGo('pj-phone'); }
    else if (s.phone === 'off') pjPhoneCall('DELETE');
  });
  pane.addEventListener('input', e => {
    const x = e.target; if (x.dataset.answer) o3d.pj.a.text[x.dataset.answer] = x.value;
    if ('keep' in x.dataset) pjUi.typed[x.id] = x.type === 'checkbox' ? x.checked : x.value;
  });
  pane.addEventListener('toggle', e => { const k = e.target.dataset && e.target.dataset.open; if (k) pjUi.open[k] = e.target.open; }, true);
  pane.addEventListener('submit', e => {
    e.preventDefault(); const f = e.target;
    if (f.id === 'o3d-answers') return o3dAnswer();
    if (f.id === 'pj-talk-form') return pjTalk(f.querySelector('textarea').value);
    if (f.id === 'pj-phone-form') return pjPhoneCall('PUT', { phone: f.querySelector('#pj-phone').value, consent: f.querySelector('#pj-consent').checked ? pjUi.phone.data.consentText : '' });
    if (f.id === 'pj-ask') o3dAsk(f.querySelector('textarea').value);
  });
  pane.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.matches('#o3d-qtext,#pj-talk-text')) { e.preventDefault(); e.target.form.requestSubmit(); } });
  addEventListener('pageshow', e => { if (e.persisted && o3d.pj.pay.busy) { o3d.pj.pay.busy = ''; o3dProjectRender(); } });   // back from the payment page
  o3dReturnFromStripe();
}
/** A piece that the client approved opens as they saw it, on the lectern; the other documents are text. */
function pjDocOpen(n) { const x = pjLatest(o3d.pj.data).get(n); if (x) pjLecternOpen(x.id); else o3dDocOpen(n); }
/** A question that starts from a line of the quote: the client only has to finish it. */
function pjAskLine(i) {
  const v = o3d.pj.data.quote.voci[i], ta = $('#o3d-qtext'); if (!v || !ta) return;
  const start = `Su «${v.descrizione}»: `;
  if (!ta.value.trim() || /^Su «.*»: $/.test(ta.value)) ta.value = start;
  pjGo('o3d-qtext'); ta.setSelectionRange(ta.value.length, ta.value.length);
}
// Stripe sends the client back with ?pagato=1 or 0. It only picks the toast: the server confirms the payment itself.
function o3dReturnFromStripe() {
  const u = new URL(location.href), v = u.searchParams.get('pagato'); if (v === null) return;
  u.searchParams.delete('pagato'); history.replaceState(null, '', u.pathname + u.search + u.hash);
  if (v === '1') toast({ title: 'Grazie! Stiamo registrando il pagamento: tra poco lo vedrai qui' });
  else if (v === '0') toast({ title: 'Pagamento non completato: puoi riprovare quando vuoi' });
}

