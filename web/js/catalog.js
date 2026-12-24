/* ---------- Spazi in affitto: the catalogue of spaces to rent in Milan's buildings (lobby and client offices) ---------- */
// The list is fetched once, the first time the tab can be seen. Nothing here runs per frame: layout() calls
// catalogSync() only when the view changes, and tenant portraits are drawn only while the tab is visible.
// Rents are paid in Karma. A visitor in the lobby only looks; a client office also sees its wallet and can rent or cancel.
const catSession = O3D_MODE === 'session';
if (O3D_MODE !== 'demo') $('#panel .tabs [data-tab="catalog"]').hidden = false;   // the tab does not exist in the demo
const catState = { status: 'idle', data: null, open: null, wasVisible: false, faces: new Map(), seq: 0, stale: false, said: new Set(),
  karma: { status: 'idle', data: null, seq: 0 }, rent: null };
const catKind = { ufficio: 'Ufficio', negozio: 'Negozio' };
const catStatusText = { libero: 'Libero', riservato: 'Riservato', affittato: 'Affittato' };
const catStatusClass = { libero: 's-done', riservato: 's-waiting', affittato: 's-idle' };
const catNum = n => Number(n).toLocaleString('it-IT', { useGrouping: 'always' });   // Italian leaves 4-digit numbers ungrouped by default; 2.000 reads better next to 12.000
const catDays = d => d === 1 ? 'ogni giorno' : `ogni ${catNum(d)} giorni`;
const catPrice = u => `${catNum(u.rentKarma)} Karma ${catDays(catState.data.rentPeriodDays)}`;
const catDate = ms => new Date(ms).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });
const catRobots = [['round', 'Rotondo'], ['tall', 'Alto'], ['compact', 'Compatto'], ['orbita', 'Orbita'], ['prisma', 'Prisma'], ['modulo', 'Modulo']];
const catVisible = () => O3D_MODE !== 'demo' && !!$('#tab-catalog') && !$('#tab-catalog').hidden && panelOpen();
// cityTiles keeps the choice: a building chosen before its tile is in (or in another city) is marked when it arrives.
const catHighlight = id => { if (typeof cityBuildings !== 'undefined' && cityBuildings && cityBuildings.highlight) cityBuildings.highlight(id); };
// Where there is room: while the tab is seen, every listed building with a free unit gets a soft green mark in the
// city. cityTiles builds the mesh only when this list changes, and keeps it for when the visitor comes back to Milan.
function catMarkSync() {
  if (typeof cityBuildings === 'undefined' || !cityBuildings || !cityBuildings.mark) return;
  const vis = catVisible() && catState.status === 'ready';
  cityBuildings.mark(vis ? catState.data.buildings.filter(b => b.units.some(u => u.status === 'libero')).map(b => b.id) : []);
}

// A robot model's portrait: the creator's own faceShot() on a throw-away rig that never enters the scene.
function catPortrait(model) {
  if (catState.faces.has(model)) return catState.faces.get(model);
  const fc = document.createElement('canvas'); fc.width = 256; fc.height = 200;
  const color = PALETTE[Object.keys(BODIES).indexOf(model) % PALETTE.length] || PALETTE[0];
  const a = { id: 'tenant-' + model, name: model, kind: 'tenant', state: 'done', activity: '', color, scale: .9, pelvisY: LEG, blink: 0, blinkIn: 3, animT: 0, faceT: 1, faceErrorUntil: -1,
    gone: false, g: new THREE.Group(), label: new THREE.Object3D(), faceCtx: fc.getContext('2d'), look: { body: model, face: 'classic', color, trim: TRIM_COLORS[1], accent: ACCENT_COLORS[0], accessories: [], intern: false } };
  a.faceTex = new THREE.CanvasTexture(fc);
  let url = '';
  try { buildRig(a); url = faceShot(a); } catch (_) {}
  forgetFaces(a);
  releaseRig(a.g); a.faceTex.dispose();
  catState.faces.set(model, url);
  return url;
}
function catFillFaces() {
  for (const el of $('#cat-list').querySelectorAll('.av[data-model]')) {
    const url = catPortrait(el.dataset.model);
    if (url) el.innerHTML = `<img class="av-face" src="${url}" alt="">`;
    el.removeAttribute('data-model');
  }
}

function catUnitHtml(b, u) {
  const tenant = u.tenant ? `<span class="cat-tenant"><span class="av" style="--c:var(--panel-3)" data-model="${esc(u.tenant.avatar)}" aria-hidden="true">${esc((u.tenant.name || '?')[0])}</span><span>${esc(u.tenant.name)}</span></span>` : '';
  const free = u.status === 'libero', bal = catState.karma.data && catState.karma.data.balance;
  let act = '';
  if (free && catSession) act = `<button type="button" class="btn sm primary cat-rent" data-building="${esc(b.id)}" data-unit="${u.id}">Affitta<span class="sr-only"> l’unità ${esc(u.label)}</span></button>`
    + (typeof bal === 'number' && bal < u.rentKarma ? `<span class="cat-low">Ti mancano ${catNum(u.rentKarma - bal)} Karma.</span>` : '');
  else if (free) act = `<span class="cat-low">Uno spazio si affitta dal proprio ufficio.</span><button type="button" class="btn sm cat-ask" data-building="${esc(b.id)}" data-unit="${u.id}">Chiedi a Nina<span class="sr-only"> dell’unità ${esc(u.label)}</span></button>`;
  return `<li class="cat-unit"><div class="cat-unit-main"><b>${esc(u.label)}</b><span>${catKind[u.kind] || esc(u.kind)} · ${u.areaM2} m²</span><span class="cat-price">${catPrice(u)}</span></div>
    <div class="cat-unit-side"><span class="pill ${catStatusClass[u.status] || ''}">${catStatusText[u.status] || esc(u.status)}</span>${tenant}${act}</div></li>`;
}
function catBuildingHtml(b) {
  const open = catState.open === b.id, free = b.units.filter(u => u.status === 'libero').length;
  const floors = [...new Set(b.units.map(u => u.floor))].sort((x, y) => x - y);
  const body = floors.length ? floors.map(f => `<h4>${f === 0 ? 'Piano terra' : 'Piano ' + f}</h4><ul class="cat-units">${b.units.filter(u => u.floor === f).map(u => catUnitHtml(b, u)).join('')}</ul>`).join('')
    : '<p class="note">In questo edificio non ci sono ancora unità da mostrare.</p>';
  return `<section class="cat-building" data-id="${esc(b.id)}"><h3><button type="button" class="cat-head" aria-expanded="${open}" aria-controls="cat-body-${esc(b.id.replace(/\W/g, '-'))}" data-id="${esc(b.id)}">
      <span><b>${esc(b.name)}</b>${b.address && b.address !== b.name ? `<span class="cat-addr">${esc(b.address)}</span>` : ''}</span><span class="cat-free">${free} ${free === 1 ? 'libera' : 'libere'}</span></button></h3>
    <div class="cat-body" id="cat-body-${esc(b.id.replace(/\W/g, '-'))}"${open ? '' : ' hidden'}>${body}</div></section>`;
}
function catRender() {
  const list = $('#cat-list'), note = $('#cat-status'), s = catState.status;
  note.hidden = s === 'ready' && catState.data.buildings.length > 0;
  note.innerHTML = s === 'loading' ? 'Carico gli spazi in affitto…'
    : s === 'error' ? 'Non riesco a caricare gli spazi in affitto. Controlla la connessione e riprova. <button type="button" class="btn sm" id="cat-retry">Riprova</button>'
    : s === 'ready' && !catState.data.buildings.length ? 'Al momento non ci sono spazi in affitto. Scrivi a Nina: ti avvisiamo appena ne arriva uno.' : '';
  list.innerHTML = s === 'ready' ? catState.data.buildings.map(catBuildingHtml).join('') : '';
  if (s === 'ready') catFillFaces();
  catMarkSync();
}
async function catLoad() {
  if (catState.status === 'loading' || catState.status === 'ready') return;
  catState.status = 'loading'; catRender();
  try {
    const r = await fetch('/api/catalog?city=milan');
    if (!r.ok) throw new Error('http ' + r.status);
    const data = await r.json();
    if (!data || !Array.isArray(data.buildings)) throw new Error('shape');
    catState.data = data; catState.status = 'ready';
  } catch (_) { catState.status = 'error'; }
  catRender();
  if (catState.pick) { const id = catState.pick; catState.pick = null; if (catState.status === 'ready' && catListed(id)) openCatalogBuilding(id); }
  if (catState.status === 'ready' && catState.pending) { const id = catState.pending; catState.pending = null; openCatalogBuilding(id); }
}
// After a rent, a cancel or a Karma message the list must be new: the public answer may be cached for a minute, so ask again
// with no-cache. The old list stays on screen meanwhile, and an answer that comes back late never overwrites a newer one.
async function catRefetch() {
  const n = ++catState.seq;
  try {
    const r = await fetch('/api/catalog?city=milan', { cache: 'no-cache' });
    if (!r.ok) throw new Error('http ' + r.status);
    const data = await r.json();
    if (!data || !Array.isArray(data.buildings)) throw new Error('shape');
    if (n !== catState.seq) return;
    catState.data = data; catState.status = 'ready'; catRender();
  } catch (_) { /* the list on screen is kept; the next action or message tries again */ }
  return catState.data;
}

// ---- The office's wallet and leases (client office only) ----
const catKarmaUrl = () => `/api/s/${O3D_SESSION}/karma`;
function catKarmaRender() {
  const box = $('#cat-karma'), k = catState.karma; box.hidden = !catSession;
  if (!catSession) return;
  if (k.status !== 'ready') {
    box.innerHTML = k.status === 'error' ? '<p class="note">Non riesco a leggere il tuo portafoglio. Controlla la connessione. <button type="button" class="btn sm" id="karma-retry">Riprova</button></p>'
      : '<p class="note">Carico il tuo portafoglio…</p>';
    return;
  }
  const mine = k.data.leases.filter(l => l.state === 'active' || l.state === 'ending');
  const items = mine.map(l => `<li class="karma-lease"><div class="cat-unit-main"><b>${esc(l.unitLabel)} · ${esc(l.buildingName || '')}</b><span>Insegna: <span class="karma-sign"></span></span>
      <span>${l.state === 'ending' ? `Disdetto: resta tuo fino al ${catDate(l.paidUntil)}, poi torna libero.` : `Pagato fino al ${catDate(l.paidUntil)}.`}</span></div>
      <div class="cat-unit-side"><span class="pill ${l.state === 'ending' ? 's-waiting' : 's-done'}">${l.state === 'ending' ? 'Disdetto' : 'In corso'}</span>${l.state === 'active' ? `<button type="button" class="btn sm karma-cancel" data-lease="${l.id}">Disdici<span class="sr-only"> ${esc(l.unitLabel)}</span></button>` : ''}</div></li>`);
  box.innerHTML = `<p class="karma-balance">Hai <b>${catNum(k.data.balance)} Karma</b></p><h3 class="karma-title">I tuoi spazi</h3>`
    + (items.length ? `<ul class="cat-units">${items.join('')}</ul>` : '<p class="note">Non hai ancora affittato nessuno spazio.</p>');
  // Tenant names come from people: they go in as text, never as HTML.
  box.querySelectorAll('.karma-sign').forEach((el, i) => { el.textContent = mine[i].tenantName; });
}
async function catKarmaLoad() {
  const k = catState.karma, n = ++k.seq;
  if (k.status !== 'ready') { k.status = 'loading'; catKarmaRender(); }
  try {
    const r = await officeAuth.fetch(catKarmaUrl(), { cache: 'no-cache' });
    if (!r.ok) throw new Error('http ' + r.status);
    const data = await r.json();
    if (!data || !Array.isArray(data.leases)) throw new Error('shape');
    if (n !== k.seq) return;
    k.data = data; k.status = 'ready';
  } catch (_) { if (n === k.seq && k.status !== 'ready') k.status = 'error'; }
  if (n === k.seq) { catKarmaRender(); if (catState.status === 'ready') catRender(); }
}
// What the answer to our own rent or cancel says is newer than the list: use it now, no second request.
function catKarmaUse(lease, balance) {
  const k = catState.karma; if (k.status !== 'ready') return;
  if (typeof balance === 'number') k.data.balance = balance;
  if (lease) { const i = k.data.leases.findIndex(l => l.id === lease.id); if (i >= 0) k.data.leases[i] = lease; else k.data.leases.unshift(lease); }
  k.seq++; catKarmaRender(); if (catState.status === 'ready') catRender();
}
// Refresh what is on screen; if the tab is hidden, wait until it is shown (catalogSync).
function catRefreshAll() {
  if (!catVisible()) { catState.stale = true; return; }
  catState.stale = false;
  if (catState.status === 'ready') catRefetch();
  if (catSession && catState.karma.status !== 'idle') catKarmaLoad();
}
// Several messages can come in a row (settling old debts, then the rent): one refresh after the last is enough.
function catRefreshSoon() { clearTimeout(catState.soon); catState.soon = setTimeout(catRefreshAll, 150); }
// Each toast is said once, even when our own answer and the Karma message both arrive.
function catSay(key, text) { if (catState.said.has(key)) return; catState.said.add(key); toast(text); }
const catWhere = l => `${l.unitLabel}${l.buildingName ? ' in ' + l.buildingName : ''}`;
// The one place that reads {type:'karma'} messages (connection.js calls it). An unknown event type is ignored.
function catKarmaMessage(ev) {
  if (!ev || !ev.lease || typeof ev.type !== 'string') return;
  const l = ev.lease, id = ev.type + ':' + l.id;
  if (ev.type === 'LeaseStarted') catSay(id, `Hai affittato ${catWhere(l)}.`);
  else if (ev.type === 'LeaseRenewed') catSay(id + ':' + ev.period, `Affitto rinnovato: ${catWhere(l)}, pagati ${catNum(l.rentKarma)} Karma.`);
  else if (ev.type === 'LeaseEnding') catSay(id, `Disdetta registrata: ${catWhere(l)} resta tuo fino al ${catDate(l.paidUntil)}.`);
  else if (ev.type === 'LeaseEnded') {
    const why = ev.reason === 'unpaid' ? `Non c’erano più Karma per il rinnovo${ev.missing ? ` (ne mancavano ${catNum(ev.missing)})` : ''}: lo spazio è tornato libero.`
      : ev.reason === 'admin' ? `Il contratto è stato chiuso dallo staff.${ev.refund > 0 ? ` Ti abbiamo rimborsato ${catNum(ev.refund)} Karma.` : ''}`
      : 'Il contratto è finito, come avevi chiesto.';
    catSay(id, `${catWhere(l)}: ${why}`);
  } else return;
  catRefreshSoon();
}

// ---- The rent dialog and the cancel question: one <dialog>, filled by catDialog* ----
// A plain Italian sentence for what the server answered. The server's own text is shown as it is when it is the useful one.
function catFail(status, body) {
  const said = body && typeof body.error === 'string' ? body.error : '';
  if (status === 401) return 'Non riconosco il tuo ufficio da questo link. Riapri il link che hai ricevuto per email.';
  if (status === 404) return 'Questo spazio non c’è più. Aggiorna la pagina e riprova.';
  if (status === 429) return 'Hai fatto troppe richieste in poco tempo. Aspetta un minuto e riprova.';
  if (!status) return 'Non riesco a contattare il server. Controlla la connessione e riprova: se l’affitto era già partito, non pagherai due volte.';
  return said || 'Qualcosa non ha funzionato. Riprova tra un attimo.';
}
async function catPost(path, body) {
  try {
    const r = await officeAuth.fetch(`/api/s/${O3D_SESSION}/karma/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch (_) { return { status: 0, body: null }; }
}
function catRentOpen(buildingId, unitId) {
  const b = catState.data.buildings.find(x => x.id === buildingId), u = b && b.units.find(x => x.id === unitId);
  if (!u || u.status !== 'libero') return;
  // The key and the price are fixed now, once: every retry of this dialog sends the same ones.
  const d = catState.rent = { mode: 'rent', unitId, price: u.rentKarma, key: crypto.randomUUID(), sent: null, busy: false };
  const bal = catState.karma.data && catState.karma.data.balance, days = catState.data.rentPeriodDays;
  $('#rent-dlg').innerHTML = `<form class="rent-form" novalidate><h2>Affitta ${esc(u.label)}</h2>
    <p>${esc(b.name)} · ${catKind[u.kind] || esc(u.kind)} · ${u.areaM2} m²</p>
    <p class="rent-price"><b>${catNum(u.rentKarma)} Karma</b> ${catDays(days)}</p>
    <p class="rent-low" id="rent-low"${typeof bal === 'number' && bal < u.rentKarma ? '' : ' hidden'}>Hai ${catNum(bal || 0)} Karma: ne mancano ${catNum(u.rentKarma - (bal || 0))}.</p>
    <label class="rent-label" for="rent-name">Nome sull’insegna</label>
    <input id="rent-name" type="text" autocomplete="off" aria-describedby="rent-hint" value="">
    <p class="rent-hint" id="rent-hint">Da 2 a 40 caratteri. Questo nome è visibile a tutti.</p>
    <fieldset class="rent-robots"><legend>Il tuo robot inquilino</legend>${catRobots.map(([m, n], i) => `<label><input type="radio" name="rent-robot" value="${m}"${i ? '' : ' checked'}><span>${n}</span></label>`).join('')}</fieldset>
    <p class="rent-err" id="rent-err" role="alert" hidden></p>
    <div class="rent-actions"><button type="button" class="btn" id="rent-no">Annulla</button><button type="submit" class="btn primary" id="rent-yes" disabled>Conferma</button></div></form>`;
  catDialogShow();
  $('#rent-name').focus();
  d.sync = () => { $('#rent-yes').disabled = d.busy || !catNameOk($('#rent-name').value); };
}
const catNameOk = v => { const n = v.trim().length; return n >= 2 && n <= 40; };
function catCancelOpen(leaseId) {
  const l = catState.karma.data && catState.karma.data.leases.find(x => x.id === leaseId); if (!l || l.state !== 'active') return;
  const d = catState.rent = { mode: 'cancel', leaseId, busy: false };
  $('#rent-dlg').innerHTML = `<form class="rent-form" novalidate><h2>Disdici ${esc(l.unitLabel)}?</h2>
    <p>Lo spazio resta tuo fino al ${catDate(l.paidUntil)}, la data già pagata. I Karma già pagati non si rimborsano. Poi torna libero e non si rinnova più.</p>
    <p class="rent-err" id="rent-err" role="alert" hidden></p>
    <div class="rent-actions"><button type="button" class="btn" id="rent-no">Non disdire</button><button type="submit" class="btn primary" id="rent-yes">Disdici</button></div></form>`;
  d.sync = () => { $('#rent-yes').disabled = d.busy; };
  catDialogShow();
}
function catDialogShow() { const dlg = $('#rent-dlg'); if (!dlg.open) dlg.showModal(); }
function catDialogClose() { const dlg = $('#rent-dlg'); if (dlg.open) dlg.close(); catState.rent = null; }
function catDialogError(text) { const el = $('#rent-err'); if (el) { el.textContent = text; el.hidden = !text; } }
function catBusy(d, on) { d.busy = on; d.sync(); const y = $('#rent-yes'); if (y) y.setAttribute('aria-busy', on); }

async function catRentSubmit() {
  const d = catState.rent; if (!d || d.busy || d.mode !== 'rent') return;
  const name = $('#rent-name').value.trim(), robot = ($('#rent-dlg input[name="rent-robot"]:checked') || {}).value;
  if (!catNameOk(name)) return;
  // The key belongs to one set of details: an identical retry keeps it, a changed name or robot gets a new one.
  if (d.sent && (d.sent.name !== name || d.sent.robot !== robot)) d.key = crypto.randomUUID();
  d.sent = { name, robot };
  catBusy(d, true); catDialogError('');
  const r = await catPost('rent', { unitId: d.unitId, tenantName: name, robot, idempotencyKey: d.key, rentKarma: d.price });
  const mine = catState.rent === d;   // false if the visitor closed the dialog meanwhile
  const b = r.body || {};
  if (r.status === 200 || r.status === 201) {
    if (mine) catDialogClose();
    catKarmaUse(b.lease, b.balance);
    if (b.lease) catSay('LeaseStarted:' + b.lease.id, `Hai affittato ${catWhere(b.lease)}.`);
    catRefreshAll(); return;   // the answer may have settled older debts too: read both again
  }
  if (r.status === 402) {
    if (catState.karma.data && typeof b.balance === 'number') { catState.karma.data.balance = b.balance; catKarmaRender(); }
    // The line under the price already says how many are missing: update it, and say it only there.
    const low = $('#rent-low');
    if (mine && typeof b.missing === 'number' && low) {
      low.textContent = `${typeof b.balance === 'number' ? `Hai ${catNum(b.balance)} Karma` : 'Non hai abbastanza Karma'}: ne mancano ${catNum(b.missing)}.`; low.hidden = false;
    } else if (mine) catDialogError(catFail(402, b));
  } else if (r.status === 409) {
    const [data] = await Promise.all([catRefetch(), catKarmaLoad()]);
    const unit = data && data.buildings.flatMap(x => x.units).find(x => x.id === d.unitId), kd = catState.karma.data;
    const own = kd && kd.leases.find(l => l.unitId === d.unitId && (l.state === 'active' || l.state === 'ending'));
    // The price changed, or the unit is no longer free (maybe our own first request got through): the dialog would
    // say something untrue, so close it. Only a still-free unit (the lease limit) keeps it open with the server's words.
    if (mine && typeof b.price !== 'number' && own) { catDialogClose(); toast(`${catWhere(own)} è già tuo: l’affitto era già partito.`); return; }
    if (mine && (typeof b.price === 'number' || !unit || unit.status !== 'libero')) { catDialogClose(); toast(catFail(409, b)); return; }
    if (mine) catDialogError(catFail(409, b));
  } else if (mine) catDialogError(catFail(r.status, b));
  if (mine) catBusy(d, false);
}
async function catCancelSubmit() {
  const d = catState.rent; if (!d || d.busy || d.mode !== 'cancel') return;
  catBusy(d, true); catDialogError('');
  const r = await catPost(`leases/${d.leaseId}/cancel`, {});
  const mine = catState.rent === d, b = r.body || {};
  if (r.status === 200) {
    if (mine) catDialogClose();
    catKarmaUse(b.lease, undefined);
    // The paid time may already be over: then the contract ends now and the space is free, not "kept until a date".
    if (b.lease && b.lease.state === 'ended') catSay('LeaseEnded:' + b.lease.id, `${catWhere(b.lease)}: il contratto è finito e lo spazio è di nuovo libero.`);
    else if (b.lease) catSay('LeaseEnding:' + b.lease.id, `Disdetta registrata: ${catWhere(b.lease)} resta tuo fino al ${catDate(b.lease.paidUntil)}.`);
    catRefreshAll(); return;
  }
  if (r.status === 409) {   // the lease was already over: say what the server says and show the real state
    if (mine) catDialogClose();
    toast(catFail(409, b)); catRefreshAll(); return;
  }
  if (mine) { catDialogError(catFail(r.status, b)); catBusy(d, false); }
}
$('#rent-dlg').addEventListener('submit', e => { e.preventDefault(); const d = catState.rent; if (d) (d.mode === 'rent' ? catRentSubmit : catCancelSubmit)(); });
$('#rent-dlg').addEventListener('input', () => { if (catState.rent) catState.rent.sync(); });
$('#rent-dlg').addEventListener('click', e => { if (e.target.id === 'rent-no') catDialogClose(); });
$('#rent-dlg').addEventListener('close', () => { catState.rent = null; });   // Esc closes it too

// layout() calls this whenever the panel, its tab or the window changes: the one place that knows if the tab can be seen.
function catalogSync() {
  const vis = catVisible();
  if (vis && catState.status === 'idle') catLoad();
  if (vis && catSession && catState.karma.status === 'idle') catKarmaLoad();
  if (vis && catState.stale) catRefreshAll();
  if (vis && catState.status === 'ready') catFillFaces();
  if (!vis && catState.wasVisible) catHighlight(null);
  else if (vis && !catState.wasVisible && catState.open) catHighlight(catState.open);
  catState.wasVisible = vis;
  catMarkSync();
}
function catSetOpen(id) {
  catState.open = id;
  for (const b of $('#cat-list').querySelectorAll('.cat-building')) {
    const on = b.dataset.id === id, head = b.querySelector('.cat-head');
    head.setAttribute('aria-expanded', on); b.querySelector('.cat-body').hidden = !on;
  }
  catHighlight(id);
  if (id) catFillFaces();
}
// The 3D city calls this when a building is clicked: open the panel on that building (lobby and client office).
const catPickable = () => O3D_MODE === 'lobby' || catSession;
function openCatalogBuilding(id) {
  if (!catPickable()) return;
  const tab = $('#panel .tabs [data-tab="catalog"]');
  if (!panelOpen()) setPanelOpen(true);
  if ($('#tab-catalog').hidden) tab.click();
  if (catState.status !== 'ready') { catState.pending = id; if (catState.status === 'error') { catState.status = 'idle'; catLoad(); } return; }
  if (!catListed(id)) return;
  catSetOpen(id);
  const el = $('#cat-list').querySelector(`.cat-building[data-id="${CSS.escape(id)}"]`);
  if (el) el.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
}
const catListed = id => catState.data.buildings.some(b => b.id === id);
// A click on a building in the city (ui.js): open its card only if it is in the catalogue. Before the list is in,
// it is loaded without opening the panel, so a building that is not listed never opens anything.
function catalogPick(id) {
  if (!catPickable()) return;
  if (catState.status === 'ready') { if (catListed(id)) openCatalogBuilding(id); return; }
  catState.pick = id;
  if (catState.status === 'error') catState.status = 'idle';
  catLoad();
}
function catAsk(buildingId, unitId) {
  const b = catState.data.buildings.find(x => x.id === buildingId), u = b && b.units.find(x => x.id === unitId); if (!u) return;
  const where = u.floor === 0 ? 'al piano terra' : `al piano ${u.floor}`;
  const sentence = `Vorrei informazioni sull’unità ${u.label} (${(catKind[u.kind] || u.kind).toLowerCase()} di ${u.areaM2} m², ${where}) in ${b.name}, a ${catPrice(u)}.`;
  const input = $('#o3d-input');
  if (input.disabled) { $('#cat-status').hidden = false; $('#cat-status').textContent = 'La chat con Nina è chiusa: ti scriviamo via email.'; return; }
  $('#panel .tabs [data-tab="o3d"]').click();
  input.value = input.value.trim() ? input.value.trim() + '\n' + sentence : sentence;
  input.dispatchEvent(new Event('input'));            // grows the box to fit
  input.focus();
}
$('#cat-list').addEventListener('click', e => {
  const ask = e.target.closest('.cat-ask'); if (ask) { catAsk(ask.dataset.building, +ask.dataset.unit); return; }
  const rent = e.target.closest('.cat-rent'); if (rent) { catRentOpen(rent.dataset.building, +rent.dataset.unit); return; }
  const head = e.target.closest('.cat-head'); if (head) catSetOpen(catState.open === head.dataset.id ? null : head.dataset.id);
});
$('#cat-karma').addEventListener('click', e => {
  if (e.target.id === 'karma-retry') { catKarmaLoad(); return; }
  const c = e.target.closest('.karma-cancel'); if (c) catCancelOpen(+c.dataset.lease);
});
$('#cat-status').addEventListener('click', e => { if (e.target.id === 'cat-retry') { catState.status = 'idle'; catLoad(); } });
