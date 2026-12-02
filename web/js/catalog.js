/* ---------- Spazi in affitto: the catalogue of spaces to rent in Milan's buildings (lobby only) ---------- */
// The list is fetched once, the first time the tab can be seen. Nothing here runs per frame: layout() calls
// catalogSync() only when the view changes, and tenant portraits are drawn only while the tab is visible.
if (O3D_MODE === 'lobby') $('#panel .tabs [data-tab="catalog"]').hidden = false;   // the tab exists only in the lobby
const catState = { status: 'idle', data: null, open: null, wasVisible: false, faces: new Map() };
const catKind = { ufficio: 'Ufficio', negozio: 'Negozio' };
const catStatusText = { libero: 'Libero', riservato: 'Riservato', affittato: 'Affittato' };
const catStatusClass = { libero: 's-done', riservato: 's-waiting', affittato: 's-idle' };
const catEuro = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0, useGrouping: 'always' });
const catPrice = cents => catEuro.format(cents / 100);
const catVisible = () => O3D_MODE === 'lobby' && !!$('#tab-catalog') && !$('#tab-catalog').hidden && panelOpen();
// cityTiles keeps the choice: a building chosen before its tile is in (or in another city) is marked when it arrives.
const catHighlight = id => { if (typeof cityBuildings !== 'undefined' && cityBuildings && cityBuildings.highlight) cityBuildings.highlight(id); };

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
  const ask = u.status === 'libero' ? `<button type="button" class="btn sm cat-ask" data-building="${esc(b.id)}" data-unit="${u.id}">Chiedi a Nina<span class="sr-only"> dell’unità ${esc(u.label)}</span></button>` : '';
  return `<li class="cat-unit"><div class="cat-unit-main"><b>${esc(u.label)}</b><span>${catKind[u.kind] || esc(u.kind)} · ${u.areaM2} m²</span><span class="cat-price">${catPrice(u.priceCents)} al mese</span></div>
    <div class="cat-unit-side"><span class="pill ${catStatusClass[u.status] || ''}">${catStatusText[u.status] || esc(u.status)}</span>${tenant}${ask}</div></li>`;
}
function catBuildingHtml(b) {
  const open = catState.open === b.id, free = b.units.filter(u => u.status === 'libero').length;
  const floors = [...new Set(b.units.map(u => u.floor))].sort((x, y) => x - y);
  const body = floors.length ? floors.map(f => `<h4>${f === 0 ? 'Piano terra' : 'Piano ' + f}</h4><ul class="cat-units">${b.units.filter(u => u.floor === f).map(u => catUnitHtml(b, u)).join('')}</ul>`).join('')
    : '<p class="note">In questo edificio non ci sono ancora unità da mostrare.</p>';
  return `<section class="cat-building" data-id="${esc(b.id)}"><h3><button type="button" class="cat-head" aria-expanded="${open}" aria-controls="cat-body-${esc(b.id.replace(/\W/g, '-'))}" data-id="${esc(b.id)}">
      <span><b>${esc(b.name)}</b><span class="cat-addr">${esc(b.address)}</span></span><span class="cat-free">${free} ${free === 1 ? 'libera' : 'libere'}</span></button></h3>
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
// layout() calls this whenever the panel, its tab or the window changes: the one place that knows if the tab can be seen.
function catalogSync() {
  const vis = catVisible();
  if (vis && catState.status === 'idle') catLoad();
  if (vis && catState.status === 'ready') catFillFaces();
  if (!vis && catState.wasVisible) catHighlight(null);
  else if (vis && !catState.wasVisible && catState.open) catHighlight(catState.open);
  catState.wasVisible = vis;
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
// The 3D city calls this when a building is clicked: open the panel on that building.
function openCatalogBuilding(id) {
  if (O3D_MODE !== 'lobby') return;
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
  if (O3D_MODE !== 'lobby') return;
  if (catState.status === 'ready') { if (catListed(id)) openCatalogBuilding(id); return; }
  catState.pick = id;
  if (catState.status === 'error') catState.status = 'idle';
  catLoad();
}
function catAsk(buildingId, unitId) {
  const b = catState.data.buildings.find(x => x.id === buildingId), u = b && b.units.find(x => x.id === unitId); if (!u) return;
  const where = u.floor === 0 ? 'al piano terra' : `al piano ${u.floor}`;
  const sentence = `Vorrei informazioni sull’unità ${u.label} (${(catKind[u.kind] || u.kind).toLowerCase()} di ${u.areaM2} m², ${where}) in ${b.name}, a ${catPrice(u.priceCents)} al mese.`;
  const input = $('#o3d-input');
  if (input.disabled) { $('#cat-status').hidden = false; $('#cat-status').textContent = 'La chat con Nina è chiusa: ti scriviamo via email.'; return; }
  $('#panel .tabs [data-tab="o3d"]').click();
  input.value = input.value.trim() ? input.value.trim() + '\n' + sentence : sentence;
  input.dispatchEvent(new Event('input'));            // grows the box to fit
  input.focus();
}
$('#cat-list').addEventListener('click', e => {
  const ask = e.target.closest('.cat-ask'); if (ask) { catAsk(ask.dataset.building, +ask.dataset.unit); return; }
  const head = e.target.closest('.cat-head'); if (head) catSetOpen(catState.open === head.dataset.id ? null : head.dataset.id);
});
$('#cat-status').addEventListener('click', e => { if (e.target.id === 'cat-retry') { catState.status = 'idle'; catLoad(); } });
