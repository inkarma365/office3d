/* ---------- Office3D: the lectern, where the client looks at a draft ---------- */
// A dialog with the draft on one side and what to do with it on the other: it is fine, it must change (with pins on the
// page), or a question for who made it. The page of a draft comes from a model: it is shown in a frame with every
// permission off (sandbox=""), and the comments and the text drafts are text, never markup.
const PJ_WIDE = { computer: 1280, telefono: 390 }, PJ_COMMENTS = 20;
const pjLec = { id: 0, width: 'computer', both: false, mode: 'look', notes: {}, bodies: {}, high: {}, stage: '', busy: false, error: '', talk: { busy: false, error: '' } };
const pjDraft = id => ((o3d.pj.data && o3d.pj.data.drafts) || []).find(x => x.id === id);
const pjVersions = x => o3d.pj.data.drafts.filter(d => d.n === x.n).sort((a, b) => a.version - b.version);

function pjLecternDialog() {
  let dlg = $('#pj-lectern'); if (dlg) return dlg;
  dlg = document.createElement('dialog'); dlg.id = 'pj-lectern'; dlg.className = 'pj-lectern'; dlg.setAttribute('aria-labelledby', 'pj-lec-t');
  dlg.innerHTML = '<header class="pj-lec-head"></header><div class="pj-lec-stage" tabindex="0" role="region" aria-label="La bozza"></div><div class="pj-lec-side"></div>';
  document.body.appendChild(dlg);
  dlg.addEventListener('click', e => {
    if (e.target.matches('.pj-pins')) return pjPin(e);
    const b = e.target.closest('button'); if (!b) return;
    const s = b.dataset;
    if ('close' in s) dlg.close();
    else if (s.version) { pjLec.both = false; pjLecternShow(Number(s.version)); }
    else if (s.width) { pjLec.width = s.width; pjLecternSync(); }
    else if ('both' in s) { pjLec.both = !pjLec.both; pjLecternSync(); }
    else if (s.mode) { pjLec.mode = s.mode; pjLec.error = ''; if (s.mode === 'change' && !pjNotes().length && !pjIsPage(pjDraft(pjLec.id))) pjNotes().push({ text: '' }); pjLecternSync(); if (s.mode === 'change') pjNoteFocus(pjNotes().length - 1); }
    else if ('add' in s) { pjNotes().push({ text: '' }); pjLecternSync(); pjNoteFocus(pjNotes().length - 1); }
    else if (s.drop) { pjNotes().splice(Number(s.drop), 1); pjLecternSync(); }
    else if ('approve' in s) pjDecide('approve');
  });
  dlg.addEventListener('input', e => { const x = e.target; if (x.dataset.note) pjNotes()[x.dataset.note].text = x.value; else if ('keep' in x.dataset) pjUi.typed[x.id] = x.value; });
  dlg.addEventListener('submit', e => { e.preventDefault(); if (e.target.id === 'pj-notes') pjDecide('changes'); else pjLecternAsk(e.target.querySelector('textarea').value); });
  dlg.addEventListener('close', () => { dlg.querySelector('.pj-lec-stage').textContent = ''; pjLec.stage = ''; });   // the frames go away with it
  addEventListener('resize', pjFit);
  return dlg;
}
const pjIsPage = x => !!x && x.kind === 'pagina';
const pjNotes = () => pjLec.notes[pjLec.id] ||= [];                    // what was written stays, also after closing by mistake
const pjNoteFocus = i => { const x = $(`#pj-note-${i}`); if (x) x.focus(); };

function pjLecternOpen(id) {
  if (!pjDraft(id)) return;
  const dlg = pjLecternDialog(); pjLec.width = innerWidth < 700 ? 'telefono' : 'computer'; pjLec.both = false;
  if (!dlg.open) dlg.showModal();
  pjLecternShow(id); $('#pj-lec-t').focus();
}
function pjLecternShow(id) {
  pjLec.id = id; pjLec.mode = 'look'; pjLec.error = ''; pjLec.talk.error = '';
  pjLecternSync();
}
async function pjBody(id) {
  if (pjLec.bodies[id]) return;
  let res = { status: 0, body: null };
  try { const r = await officeAuth.fetch(o3dPJ('drafts/' + id)); res = { status: r.status, body: await r.json().catch(() => null) }; } catch (_) { /* told below */ }
  const ok = res.status === 200 && res.body && typeof res.body.body === 'string';
  pjLec.bodies[id] = ok ? { text: res.body.body } : { error: o3dFail(res, 'Non riesco ad aprire la bozza. Chiudi e riprova tra poco.') };
  pjLecternSync();
  if (!ok) delete pjLec.bodies[id];                                    // the next opening tries again
}

/* ---------- the draft itself ---------- */
// The frame is as tall as its page, so the pins stay on their point and the lectern scrolls. The visible frame cannot be
// measured (it has no permission at all): a hidden twin, that runs no scripts either, is measured and removed at once.
const pjSrc = html => html.replace(/(\d*\.?\d+)[sld]?vh\b/g, (_, n) => `${Number(n) * 8}px`);   // a frame as tall as its page has no "window height"
// The page can load nothing, not even from our own server: it holds all it needs. The rule comes first, so the page cannot loosen it.
const pjAlone = html => html.replace(/^(\s*<!doctype[^>]*>)?/i, '$1<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">');
function pjFrame(html, width, powers) {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', powers); f.title = 'Anteprima della bozza'; f.tabIndex = -1; f.style.width = width + 'px'; f.srcdoc = pjAlone(html);
  return f;
}
function pjMeasure(id, html, width) {
  const key = id + '/' + width; if (pjLec.high[key]) return pjLec.high[key];
  return pjLec.high[key] = new Promise(done => {
    const f = pjFrame(html, width, 'allow-same-origin'); f.className = 'pj-measure'; f.setAttribute('aria-hidden', 'true');
    const end = () => { clearTimeout(late); let h = 0; try { h = f.contentDocument.documentElement.scrollHeight; } catch (_) { /* a normal height */ } f.remove(); done(Math.min(20000, Math.max(400, h || 1600))); };
    const late = setTimeout(end, 4000); f.onload = end; $('#pj-lectern').appendChild(f);
  });
}
function pjFit() {
  for (const s of document.querySelectorAll('.pj-sheet[data-w]')) {
    const w = Number(s.dataset.w), k = Math.min(1, s.parentElement.clientWidth / w), f = s.querySelector('iframe');
    s.style.width = w * k + 'px'; s.style.height = Number(s.dataset.h) * k + 'px'; f.style.transform = `scale(${k})`;
  }
}
async function pjSheet(box, x, width) {
  const b = pjLec.bodies[x.id];
  if (!b) { box.innerHTML = '<p class="o3d-calm" role="status">Apro la bozza…</p>'; pjBody(x.id); return; }
  if (b.error) { box.innerHTML = `<p class="o3d-err" role="alert">${o3dEsc(b.error)}</p>`; return; }
  const sheet = document.createElement('div'); sheet.className = 'pj-sheet';
  if (!pjIsPage(x)) { sheet.classList.add('pj-text'); sheet.textContent = b.text; box.appendChild(sheet); return; }
  const html = pjSrc(b.text), h = await pjMeasure(x.id, html, width); if (!box.isConnected) return;
  sheet.dataset.w = width; sheet.dataset.h = h;
  const f = pjFrame(html, width, ''), pins = document.createElement('div'); f.style.height = h + 'px'; pins.className = 'pj-pins'; pins.dataset.of = x.id;
  sheet.append(f, pins); box.appendChild(sheet); pjFit(); pjPinsDraw();
}
/** The stage is built again only when what it shows changes: a new frame flashes. */
function pjStage(x) {
  const all = pjVersions(x), before = all[all.indexOf(x) - 1], both = pjLec.both && before, shown = both ? [before, x] : [x], stage = $('#pj-lectern .pj-lec-stage');
  const key = shown.map(d => `${d.id}${pjLec.bodies[d.id] ? 'x' : ''}`).join('+') + pjLec.width;
  if (key === pjLec.stage) return pjPinsDraw();
  pjLec.stage = key; stage.textContent = ''; stage.classList.toggle('pj-two', !!both);
  for (const d of shown) {
    const box = document.createElement('div'); box.className = 'pj-box';
    if (both) { const p = document.createElement('p'); p.className = 'pj-was'; p.textContent = d === x ? `Versione ${d.version}` : `Prima: versione ${d.version}`; stage.appendChild(box).before(p); } else stage.appendChild(box);
    pjSheet(box, d, PJ_WIDE[pjLec.width]);
  }
}

/* ---------- pins ---------- */
function pjPin(e) {
  const notes = pjNotes(), layer = e.target, r = layer.getBoundingClientRect();
  if (pjLec.mode !== 'change' || Number(layer.dataset.of) !== pjLec.id || pjLec.busy) return;
  if (notes.length >= PJ_COMMENTS) { pjLec.error = `Puoi mandare fino a ${PJ_COMMENTS} commenti alla volta.`; return pjLecternSync(); }
  const part = v => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
  notes.push({ text: '', x: part((e.clientX - r.left) / r.width), y: part((e.clientY - r.top) / r.height) });
  pjLec.error = ''; pjLecternSync(); pjNoteFocus(notes.length - 1);
}
function pjPinsDraw() {
  for (const layer of document.querySelectorAll('.pj-pins')) {
    const id = Number(layer.dataset.of), writing = id === pjLec.id && pjLec.mode === 'change', x = pjDraft(id); if (!x) continue;
    layer.classList.toggle('pj-on', writing);
    layer.innerHTML = (writing ? pjNotes() : x.comments || []).map((c, i) => typeof c.x === 'number' && typeof c.y === 'number' ? `<i style="left:${c.x * 100}%;top:${c.y * 100}%">${i + 1}</i>` : '').join('');
  }
}

/* ---------- what to do with it ---------- */
function pjLecternSync() {
  const dlg = $('#pj-lectern'); if (!dlg || !dlg.open) return;
  const x = pjDraft(pjLec.id); if (!x) return dlg.close();
  const all = pjVersions(x), last = all.at(-1), before = all[all.indexOf(x) - 1], head = dlg.querySelector('.pj-lec-head'), side = dlg.querySelector('.pj-lec-side');
  const at = document.activeElement, had = at && dlg.contains(at) ? at.id : '', caret = had && at.matches('textarea') ? [at.selectionStart, at.selectionEnd] : null;
  const pick = (attr, on, text) => `<button type="button" class="btn sm" id="pj-lec-${attr.replace(/\W+/g, '-')}" data-${attr} aria-pressed="${on}">${text}</button>`;
  head.innerHTML = `<div class="pj-lec-name"><h2 id="pj-lec-t" tabindex="-1">${o3dEsc(x.title)}</h2><p>${pjFace(x.member.id)}Preparata da ${o3dEsc(x.member.name)}</p></div>
    ${all.length > 1 ? `<div class="pj-lec-set" role="group" aria-label="Versione">${all.slice(-3).map(d => pick(`version="${d.id}"`, d === x, `Versione ${o3dEsc(d.version)}`)).join('')}${before ? pick('both', pjLec.both, 'Confronta con prima') : ''}</div>` : ''}
    ${pjIsPage(x) ? `<div class="pj-lec-set" role="group" aria-label="Come la vedi">${pick('width="computer"', pjLec.width === 'computer', 'Computer')}${pick('width="telefono"', pjLec.width === 'telefono', 'Telefono')}</div>` : ''}
    <button type="button" class="btn sm" data-close>Chiudi</button>`;
  side.innerHTML = (x !== last ? pjOldHtml(x) : x.status === 'client' ? pjChoiceHtml(x) : x.status === 'approved' ? `<p class="o3d-thanks">Hai detto che va bene${x.decided_at ? ` il ${o3dEsc(o3dDate(x.decided_at))}` : ''}.</p>` : pjOldHtml(x)) + pjAskHtml(x);
  for (const t of side.querySelectorAll('[data-note]')) t.value = pjNotes()[t.dataset.note].text;
  for (const t of side.querySelectorAll('[data-keep]')) t.value = pjUi.typed[t.id] || '';
  const again = had && document.getElementById(had);
  if (again && !again.disabled) { again.focus({ preventScroll: true }); if (caret && again.matches('textarea')) again.setSelectionRange(...caret); }
  pjStage(x);
}
const pjSaid = list => `<ol class="pj-said">${list.map(c => `<li>${o3dEsc(c.text)}</li>`).join('')}</ol>`;
function pjOldHtml(x) {
  const last = pjVersions(x).at(-1), done = x.comments && x.comments.length;
  return `<h3 class="pj-lec-h">${done ? 'Che cosa hai chiesto' : 'Versione di prima'}</h3>${done ? pjSaid(x.comments) : ''}
    ${x === last ? `<p class="o3d-calm">${o3dEsc(x.member.name)} sta preparando la versione nuova. Ti avvisiamo quando è pronta.</p>` : `<button type="button" class="btn" data-version="${o3dEsc(last.id)}">Vai alla versione ${o3dEsc(last.version)}</button>`}`;
}
/** What starts when this piece is approved: the phases that wait only for it. */
function pjNext(x) {
  const fasi = pjPhases(o3d.pj.data), free = fasi.filter(f => f.stato === 'todo' && (f.dopo || []).includes(x.n) && f.dopo.every(n => n === x.n || (fasi[n - 1] || {}).stato === 'done') && f.responsabile);
  return free.length ? `Subito dopo ${pjNames(free.map(f => `${f.responsabile.name} comincia «${f.titolo}»`))}.` : 'La mettiamo tra le parti finite.';
}
function pjChoiceHtml(x) {
  const off = pjLec.busy ? ' disabled' : '', err = pjLec.error ? `<p class="o3d-err" role="alert">${o3dEsc(pjLec.error)}</p>` : '';
  const back = `<button type="button" class="btn" data-mode="look"${off}>Torna indietro</button>`;
  if (pjLec.mode === 'sure') return `<h3 class="pj-lec-h">Va bene così?</h3><p>${o3dEsc(pjNext(x))} Se poi cambi idea, ne parliamo.</p>${err}<div class="pj-lec-do"><button type="button" class="btn primary" data-approve${off}>${pjLec.busy ? 'Un momento…' : 'Sì, va bene'}</button>${back}</div>`;
  if (pjLec.mode === 'change') return `<form id="pj-notes" novalidate><h3 class="pj-lec-h">Che cosa cambiamo?</h3>
    <p class="o3d-calm">${pjIsPage(x) ? 'Tocca la pagina nel punto da cambiare e scrivi che cosa vorresti. Se vale per tutta la pagina, aggiungi un commento senza punto.' : 'Scrivi che cosa vorresti, un commento per ogni cosa.'}</p>
    <ol class="pj-notes">${pjNotes().map((c, i) => `<li><b>${i + 1}</b><textarea id="pj-note-${i}" data-note="${i}" rows="2" maxlength="1000" aria-label="Commento ${i + 1}" placeholder="${c.x === undefined ? 'In generale vorrei…' : 'Qui vorrei…'}"${off}></textarea><button type="button" class="pj-link" data-drop="${i}" aria-label="Togli il commento ${i + 1}"${off}>Togli</button></li>`).join('')}</ol>
    ${pjNotes().length < PJ_COMMENTS ? `<button type="button" class="pj-link" data-add${off}>Aggiungi un commento senza punto</button>` : ''}${err}
    <div class="pj-lec-do"><button type="submit" class="btn primary"${off}>${pjLec.busy ? 'Invio…' : 'Manda le modifiche'}</button>${back}</div></form>`;
  const before = pjVersions(x).at(-2);
  return `<h3 class="pj-lec-h">${x.version > 1 ? 'Che cosa è cambiato' : 'Che cosa stai guardando'}</h3><p class="pj-lec-sum">${o3dEsc(x.summary)}</p>
    ${before && before.comments && before.comments.length ? `<details class="pj-more"><summary>Che cosa avevi chiesto</summary>${pjSaid(before.comments)}</details>` : ''}${err}
    <div class="pj-lec-do"><button type="button" class="btn primary" data-mode="sure">Va bene</button><button type="button" class="btn" data-mode="change">Vorrei cambiare…</button></div>`;
}
async function pjDecide(what) {
  const x = pjDraft(pjLec.id); if (!x || pjLec.busy) return;
  const notes = pjNotes().map(c => ({ ...c, text: c.text.trim() })).filter(c => c.text);
  if (what === 'changes' && !notes.length) { pjLec.error = 'Scrivi almeno una cosa da cambiare.'; return pjLecternSync(); }
  pjLec.busy = true; pjLec.error = ''; pjLecternSync();
  const res = await o3dPost(`drafts/${x.id}/${what}`, what === 'changes' ? { comments: notes } : undefined);
  pjLec.busy = false;
  if (res.status !== 200 || !res.body || !res.body.stage) {
    pjLec.error = o3dFail(res, 'Non sono riuscito a mandare la risposta. Riprova tra poco.');
    if (res.status === 409) o3dProjectLoad();                          // it changed in the meantime: show how it is now
    return pjLecternSync();
  }
  pjLec.mode = 'look'; delete pjLec.notes[x.id];
  o3dProjectApply({ raw: JSON.stringify(res.body), data: res.body });
  pjLecternDialog().close();
  toast({ title: what === 'approve' ? 'Perfetto, andiamo avanti!' : `${x.member.name} ha le tue richieste e prepara una versione nuova` });
}

/* ---------- a question for who made it ---------- */
function pjAskHtml(x) {
  const d = o3d.pj.data, t = pjLec.talk, ids = pjVersions(x).map(v => v.id), chat = (d.chat || []).filter(c => ids.includes(c.draft) && c.member.id === x.member.id), name = o3dEsc(x.member.name);
  if (!chat.length && !d.chatLeft) return '';
  return `<section class="pj-lec-ask"><h3 class="pj-lec-h">Una domanda per ${name}?</h3>${pjThread(chat, x.member.name)}
    ${d.chatLeft ? `<form class="o3d-ask" novalidate><textarea id="pj-lec-text" data-keep rows="2" maxlength="1000" aria-label="La tua domanda per ${name}"${t.busy ? ' disabled' : ''}></textarea>${t.error ? `<p class="o3d-err" role="alert">${o3dEsc(t.error)}</p>` : ''}
      <div class="o3d-ask-row"><span></span><button type="submit" class="btn sm"${t.busy ? ' disabled' : ''}>${t.busy ? 'Invio…' : `Chiedi a ${name}`}</button></div></form>` : '<p class="o3d-calm">Per oggi hai finito i messaggi.</p>'}</section>`;
}
async function pjLecternAsk(text) {
  const t = pjLec.talk, x = pjDraft(pjLec.id); if (t.busy || !x) return;
  if (!text.trim()) { t.error = 'Scrivi la tua domanda.'; return pjLecternSync(); }
  t.busy = true; t.error = ''; pjLecternSync();
  t.error = await pjTalkSend(x.member.id, text.trim(), x.id);
  t.busy = false; if (!t.error) pjUi.typed['pj-lec-text'] = '';
  pjLecternSync();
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
