/* ---------- Nina welcomes the visitor (lobby) ---------- */
// The camera glides to Nina, who stands in front of the coffee bar, and her speech bubble opens next to her: her last
// message, a few ready answers and the field to write. office3d.js runs the conversation; this file moves the camera,
// opens, places and folds the bubble. On a phone, and where there is no 3D, the bubble is a sheet at the bottom.
const NINA_SPOT = { type: 'welcome', x: 9.1, z: -3.1, face: [.05, 1] };
const NINA_VIEW = { theta: .05, phi: 1.33, y: 1.05, radius: 6.5, sheetRadius: 5.8 };
const NINA_FLY_MS = 1500, NINA_HOME_MS = 1100, NINA_OPEN_AT = .74;   // the bubble opens while the camera is still slowing down
const NINA_WAIT_MS = 1200;                       // the first frames of the page are the slow ones: the flight waits for smooth ones, but not longer
const NINA_TIGHT = '(max-width:1100px)';         // no room for the side panel and the bubble together: one at a time
const ninaEl = $('#nina'), ninaBox = $('#nina-box'), ninaPill = $('#nina-pill'), ninaTailEl = $('#nina-tail'), ninaReadEl = $('#nina-read');
const ninaUi = { agent: null, open: false, wait: null, fly: null, pose: null, seen: null, timer: 0, moods: 0 };
const ninaTight = () => matchMedia(NINA_TIGHT).matches;
const ninaSheet = () => isMobile() || NO_3D;

function ninaSetup() {
  if (ninaTight()) showPanel(false);
  if (NO_3D) $('#nina-fold').textContent = 'Riduci';                 // there is no office to look at
  $('#nina-fold').onclick = () => ninaFold({ focus: true });
  ninaPill.onclick = () => ninaReturn();
  $('#nina-services').onclick = () => {
    if (ninaTight()) ninaFold({ home: false });
    showPanel(true); const tab = $('#panel .tabs [data-tab="o3d"]');
    if (tab.getAttribute('aria-selected') !== 'true') tab.click();
    tab.focus();
  };
  $('#nina-log').onclick = () => ninaLog($('#nina-log').getAttribute('aria-expanded') !== 'true');
  $('#nina-chips').addEventListener('click', e => {
    const b = e.target.closest('button'), input = $('#o3d-input'); if (!b || o3d.busy || input.disabled) return;
    input.value = b.textContent; o3dSend();
  });
  // The visitor's hand always wins: a drag, the wheel or a key stops the flight where it is. Listening on the way down
  // (capture) lets the office's own handlers start from that point. Writing to Nina is not a wish to move the camera.
  const stop = e => { if (e.target === canvas) ninaStop(); };
  for (const ev of ['pointerdown', 'wheel', 'touchstart']) addEventListener(ev, stop, { capture: true, passive: true });
  addEventListener('keydown', e => { if (!ninaEl.contains(e.target)) ninaStop(); }, true);
  addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !ninaUi.open || selected || document.querySelector('dialog[open]')) return;
    if (ninaEl.contains(e.target) || e.target === document.body) ninaFold({ focus: true });
  });
  // The keyboard of a phone covers the bottom of the page without resizing it: the sheet stands on top of it.
  if (window.visualViewport) for (const ev of ['resize', 'scroll']) visualViewport.addEventListener(ev, ninaKeyboard);
  new ResizeObserver(() => { ninaReadEl.tabIndex = ninaReadEl.scrollHeight > ninaReadEl.clientHeight + 1 ? 0 : -1; ninaUi.seen = null; ninaTail(); }).observe(ninaBox);
}

// Nina leaves her desk for the welcome spot, and stays there: `stay` keeps her from roaming, `awake` from dozing.
function ninaWelcome(a) {
  if (!a) { ninaOpen(); return; }
  ninaUi.agent = a; a.stay = a.awake = true;
  if (a.spot && a.spot.by === a.id && a.spot !== a.home) a.spot.by = null;
  a.path = []; a.arrive = null; a.spot = { ...NINA_SPOT, by: a.id }; a.dest = null; a.where = 'Accoglienza';
  a.g.position.set(NINA_SPOT.x, 0, NINA_SPOT.z); a.yaw = a.yawT = yawOf(NINA_SPOT.face);
  block(NINA_SPOT.x, NINA_SPOT.z, .6, .6);                           // the others walk around her
  if (ninaUi.open) return;                                           // a quick visitor already opened the chat
  let folded = false; try { folded = sessionStorage.getItem('office3d:nina') === 'folded'; } catch (_) {}
  if (folded) { ninaPill.hidden = false; return; }                   // folded before a reload: it stays folded
  if (reduced || NO_3D) { ninaFly(ninaPose(), 0); ninaOpen(); return; }
  ninaUi.wait = { at: performance.now(), last: 0, sim: 0, smooth: 0 };
  // Whatever happens to the drawing (a hidden tab, a very slow computer), her question arrives.
  ninaUi.timer = setTimeout(ninaOpen, NINA_WAIT_MS + NINA_FLY_MS + 600);
}

/* ---------- the camera ---------- */
// Where Nina stands on the screen, and where the bubble goes: in the free part between the floors and the side panel.
function ninaFrame() {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (isMobile()) return { x: w / 2, y: h * .27 };                   // above the sheet, whatever its height
  const left = liftEl.classList.contains('collapsed') ? 16 : liftEl.offsetLeft + 220 + 16;
  const right = w - (panelOpen() ? panel.offsetWidth + 16 : 0) - 16;
  const her = NO_3D ? 0 : clamp((right - left) * .3, 130, 220), box = clamp(right - left - her, 300, 540), start = left + Math.max(0, (right - left - her - box) / 2);
  return { x: start + her * .5, left: start + her, width: box };
}
function ninaPose() {
  const F = ninaFrame(), { theta, phi } = NINA_VIEW, sheet = ninaSheet(), radius = sheet ? NINA_VIEW.sheetRadius : NINA_VIEW.radius;
  const metre = 2 * radius * Math.tan(camera.fov * Math.PI / 360) / (stage.clientHeight || 1);   // metres per pixel at her distance
  const dx = (stage.clientWidth / 2 - vo.tx - F.x) * metre, dy = sheet ? (stage.clientHeight / 2 - vo.ty - F.y) * metre : 0;
  const turns = Math.round((cam.theta - theta) / (Math.PI * 2)) * Math.PI * 2;                    // the short way round
  return { theta: theta + turns, phi, radius, target: new THREE.Vector3(NINA_SPOT.x + Math.cos(theta) * dx, NINA_VIEW.y - dy, NINA_SPOT.z - Math.sin(theta) * dx) };
}
const ninaHome = () => ({ theta: .36 + Math.round((cam.theta - .36) / (Math.PI * 2)) * Math.PI * 2, phi: .9, radius: defaultRadius(), target: new THREE.Vector3(0, 0, -.3) });
function ninaAim(p) { goal.theta = p.theta; goal.phi = p.phi; goal.radius = p.radius; goal.target.copy(p.target); aimY = p.target.y; }
// Is the camera still where this file left it? Any move by the visitor, or by a view button, changes the goal.
const ninaNear = () => !!ninaUi.pose && viewMode === 'floor' && goal.theta === ninaUi.pose.theta && goal.phi === ninaUi.pose.phi && goal.radius === ninaUi.pose.radius
  && goal.target.x === ninaUi.pose.target.x && goal.target.z === ninaUi.pose.target.z;
function ninaFly(to, ms, near = true) {
  ninaUi.wait = null; ninaUi.pose = near ? to : null;
  if (!ms || reduced || NO_3D) {                                     // no journey: the picture is simply there
    ninaUi.fly = null; ninaAim(to); cam.theta = to.theta; cam.phi = to.phi; cam.radius = to.radius; cam.target.copy(to.target); return;
  }
  if (viewMode !== 'floor' || flight) goToFloor(curFloor.i);
  ninaUi.fly = { from: camPose(), to, ms, near, at: performance.now(), sim: 0, theta: goal.theta, radius: goal.radius };
}
// The flight follows the clock and not the frames, so on a slow computer it still ends in time.
function ninaFlyStep(dt) {
  const F = ninaUi.fly;
  if (viewMode !== 'floor' || flight || goal.theta !== F.theta || goal.radius !== F.radius) { ninaUi.fly = ninaUi.pose = null; return; }   // someone else moves the camera now
  const t = clamp(Math.max(performance.now() - F.at, F.sim += dt * 1000) / F.ms, 0, 1), e = ease(t);
  setCamPose(F.from, F.to, e); cam.radius = F.from.radius * Math.pow(F.to.radius / F.from.radius, e);   // an even zoom to the eye
  ninaAim(t === 1 ? F.to : cam); F.theta = goal.theta; F.radius = goal.radius;
  if (F.near && t >= NINA_OPEN_AT && !ninaUi.open) ninaOpen();
  if (t === 1) ninaUi.fly = null;
}
function ninaStop() {
  const going = ninaUi.wait || ninaUi.fly; if (!going) return;
  ninaUi.wait = ninaUi.fly = ninaUi.pose = null;                     // the goal is already where the camera is
  if (going.near !== false && !ninaUi.open) ninaOpen();
}
// Once per frame, before the camera moves (boot.js).
function ninaTick(dt) {
  if (!ninaUi.agent) return;
  const W = ninaUi.wait, now = performance.now();
  if (W) {
    W.smooth = W.last && now - W.last < 70 ? W.smooth + 1 : 0; W.last = now; W.sim += dt * 1000;
    if (W.smooth > 8 || Math.max(now - W.at, W.sim) > NINA_WAIT_MS) ninaFly(ninaPose(), NINA_FLY_MS);
  }
  if (ninaUi.fly) ninaFlyStep(dt);
  if (ninaUi.open && viewMode !== 'floor') ninaFold({ home: false });   // the visitor went to the terrace or to the whole building
  hideTags = ninaNear() && (!ninaUi.fly || cam.radius < 16);
  ninaTail();
}

/* ---------- the bubble ---------- */
const ninaKeep = folded => { try { sessionStorage.setItem('office3d:nina', folded ? 'folded' : 'open'); } catch (_) {} };
function ninaOpen({ focus = false } = {}) {
  clearTimeout(ninaUi.timer);
  const input = $('#o3d-input'), first = !ninaUi.open;
  if (first) {
    if (ninaTight() && panelOpen()) showPanel(false);
    ninaUi.open = true; ninaEl.hidden = false; ninaPill.hidden = true; ninaPill.classList.remove('news'); appEl.classList.add('nina-on'); ninaKeep(false);
    ninaPlace(); ninaRead(); ninaGesture('raise', 2200);
    // The messages came while the bubble was hidden, so a screen reader did not hear them: say the last one now.
    setTimeout(() => { const said = $('#o3d-chat').lastElementChild; $('#nina-say').textContent = said ? said.innerText : ''; }, 60);
  }
  if (focus) (input.disabled || isMobile() ? $('#nina-name') : input).focus({ preventScroll: true });
}
function ninaFold({ home = true, focus = false } = {}) {
  if (!ninaUi.open) return;
  const back = home && (ninaNear() || (ninaUi.fly && ninaUi.fly.near)), inside = ninaEl.contains(document.activeElement);
  ninaUi.open = false; ninaUi.wait = null; if (ninaUi.fly) { ninaUi.fly = null; }
  ninaEl.hidden = true; appEl.classList.remove('nina-on'); $('#nina-pill-text').textContent = 'Torna a parlare con Nina'; ninaPill.hidden = false; ninaKeep(true);
  if (back) ninaFly(ninaHome(), NINA_HOME_MS, false); else ninaUi.pose = null;
  if (focus || inside) ninaPill.focus({ preventScroll: true });
}
const ninaAside = () => { ninaStop(); ninaFold({ home: false }); };
// Back to Nina: the bubble opens at once, and the camera comes along.
function ninaReturn(focus = true) {
  if (selected) select(null);
  ninaOpen({ focus });
  if (ninaUi.agent && !ninaNear()) ninaFly(ninaPose(), NINA_FLY_MS);
}
function ninaClicked(a) { if (O3D_MODE !== 'lobby' || a !== ninaUi.agent) return false; ninaReturn(); return true; }
// Another part of the page (the services, the spaces to rent) starts a sentence for her: the visitor completes it and sends it.
function ninaTalk(text) {
  const input = $('#o3d-input');
  if (!ninaUi.open) ninaReturn(false);
  input.value = text; input.dispatchEvent(new Event('input')); input.focus({ preventScroll: true });
  input.setSelectionRange(text.length, text.length);
}
// Sizes and place of the bubble; layout() calls it when the window, the panel or the floors change.
function ninaPlace() {
  if (O3D_MODE !== 'lobby') return;
  if (ninaUi.open && ninaTight() && panelOpen()) { ninaFold({ home: false }); return; }
  const F = ninaFrame(); ninaEl.classList.toggle('sheet', ninaSheet());
  if (F.width) { appEl.style.setProperty('--nina-x', Math.round(F.left) + 'px'); appEl.style.setProperty('--nina-w', Math.round(F.width) + 'px'); }
  appEl.style.setProperty('--nina-bar', (isMobile() ? panel.offsetHeight : 0) + 'px');
  if (ninaUi.fly && ninaUi.fly.near) ninaUi.pose = ninaUi.fly.to = ninaPose();
  else if (ninaNear()) { ninaUi.pose = ninaPose(); ninaAim(ninaUi.pose); }
  ninaUi.seen = null;
}
function ninaKeyboard() {
  const v = visualViewport, kb = Math.max(0, Math.round(innerHeight - v.height - v.offsetTop)), up = kb > 100 && isMobile();
  ninaEl.classList.toggle('typing', up);
  appEl.style.setProperty('--nina-kb', (up ? kb : 0) + 'px'); appEl.style.setProperty('--nina-vh', up ? Math.round(v.height) + 'px' : '100%');
  if (up) ninaReadEl.scrollTop = ninaReadEl.scrollHeight;
}
// The tail points at Nina's face from the side of the bubble that is nearest to her. It reads the page only after the
// camera or the bubble changed: at rest it costs a few comparisons per frame.
const ninaFace = new THREE.Vector3();
function ninaTail() {
  if (!ninaUi.open || !ninaUi.agent) return;
  const s = ninaUi.seen, now = [cam.theta, cam.phi, cam.radius, cam.target.x, cam.target.y, cam.target.z, vo.x, vo.y, vo.w, vo.h];
  if (s && s.every((v, i) => v === now[i])) return;
  ninaUi.seen = now;
  camera.updateMatrixWorld(); ninaFace.set(NINA_SPOT.x, 1.2, NINA_SPOT.z).project(camera);
  const box = ninaBox.getBoundingClientRect(), st = stage.getBoundingClientRect(), x = st.left + (ninaFace.x + 1) / 2 * st.width, y = st.top + (1 - ninaFace.y) / 2 * st.height;
  const away = { left: box.left - x, right: x - box.right, top: box.top - y, bottom: y - box.bottom };
  const side = Object.keys(away).reduce((a, b) => away[b] > away[a] ? b : a), upright = side === 'left' || side === 'right';
  ninaTailEl.hidden = NO_3D || away[side] < 12 || ninaFace.z > 1 || x < st.left || x > st.right || y < st.top || y > st.bottom;
  if (ninaTailEl.hidden) return;
  ninaTailEl.dataset.side = side;
  const at = upright ? clamp(y - box.top, 40, Math.max(40, box.height - 40)) : clamp(x - box.left, 40, Math.max(40, box.width - 40));
  ninaTailEl.style.transform = upright ? `translateY(${Math.round(at)}px)` : `translateX(${Math.round(at)}px)`;
}

/* ---------- what the bubble shows ---------- */
// The last exchange in large type; the messages before it wait behind a button. office3d.js calls it for each message.
function ninaRead(role, fresh) {
  if (O3D_MODE !== 'lobby') return;
  const all = [...$('#o3d-chat').children], by = c => all.map(li => li.classList.contains(c));
  let from = Math.max(0, by('from-me').lastIndexOf(true));
  if (from && from === all.length - 1 && !o3d.busy) from = Math.max(0, by('from-nina').lastIndexOf(true));   // a reload lost her answer: her question is still useful
  all.forEach((li, i) => { li.classList.toggle('old', i < from); });
  const log = $('#nina-log'); log.hidden = !from; if (!from) log.setAttribute('aria-expanded', 'false');
  const last = all.at(-1); if (!last) return;
  if (role === 'nina') { ninaQuestion(last); ninaChips(last); if (fresh && all.length > 1) ninaGesture('talk', 2600); }
  if (role === 'me') $('#nina-chips').hidden = true;
  if (role && !ninaUi.open && all.length > 1 && fresh) { ninaPill.classList.add('news'); $('#nina-pill-text').textContent = role === 'error' ? 'Nina non riesce a rispondere' : 'Nina ti ha risposto'; }
  ninaReadEl.scrollTop = role === 'error' ? ninaReadEl.scrollHeight : Math.max(0, all[from].offsetTop - ninaReadEl.offsetTop - 8);
}
// The question is what the visitor must answer: it stands on its own line, larger than the rest.
function ninaQuestion(li) {
  li.classList.toggle('short', (li.dataset.text || '').length < 110);
  for (const p of li.querySelectorAll(':scope > p')) p.innerHTML = p.innerHTML.replace(/(^|[.!?…:]\s+)((?:(?![.!?…:]\s).)+\?)(?=\s|$)/g,
    (all, before, q) => (q.match(/<b>/g) || []).length === (q.match(/<\/b>/g) || []).length ? `${before}<span class="nina-ask">${q}</span>` : all);
}
// Ready answers. The first ones are what people come for; later a few fit the usual questions, and most of the time there are none.
const NINA_START = ['Mi serve un sito nuovo', 'Voglio vendere online', 'Vorrei farmi trovare su Google', 'Non so da dove iniziare'];
const NINA_ANSWERS = [
  [/conferm|corrett|tutto giusto|va bene così/i, ['Sì, confermo', 'Vorrei cambiare qualcosa']],
  [/budget|spend|invest/i, ['Non ho ancora un budget', 'Vorrei prima un’idea dei costi']],
  [/entro quando|tempi|scadenz|per quando|quando (ti|vi) serv/i, ['Entro un mese', 'Nei prossimi tre mesi', 'Non ho fretta']],
  [/già|da zero/i, ['Qualcosa c’è già', 'Partiamo da zero']],
];
function ninaChips(li) {
  const asks = li.querySelectorAll('.nina-ask'), q = asks.length ? asks[asks.length - 1].textContent : '', first = !$('#o3d-chat .from-me');
  const list = o3d.done ? [] : first ? NINA_START : (NINA_ANSWERS.find(([re]) => re.test(q)) || [, []])[1];
  $('#nina-chips').innerHTML = list.map(t => `<button type="button" class="nina-chip">${esc(t)}</button>`).join('');
  $('#nina-chips').hidden = !list.length;
}
function ninaLog(on) {
  const list = $('#o3d-chat'), b = $('#nina-log');
  list.setAttribute('aria-live', 'off');                             // old messages that come back are not news
  b.setAttribute('aria-expanded', on); b.textContent = on ? 'Nascondi' : 'Messaggi di prima'; list.classList.toggle('all', on);
  ninaReadEl.scrollTop = on ? 0 : ninaReadEl.scrollHeight;
  setTimeout(() => list.setAttribute('aria-live', 'polite'), 300);
}
// While she thinks: she says what she is doing, and it changes if it takes long.
const NINA_MOODS = ['Nina ti ascolta', 'Nina prende appunti', 'Nina ci sta pensando', 'Ancora un attimo'];
function ninaThinks(on) {
  clearInterval(ninaUi.moods); ninaBox.classList.toggle('thinking', on); if (!on) return;
  let i = 0; const text = $('#nina-mood'); text.textContent = NINA_MOODS[0];
  ninaUi.moods = setInterval(() => { if (++i < NINA_MOODS.length) text.textContent = NINA_MOODS[i]; }, 2600);
  ninaReadEl.scrollTop = ninaReadEl.scrollHeight;
}
// A wave when the bubble opens, a small talking gesture with each answer.
function ninaGesture(kind, ms) {
  const a = ninaUi.agent; if (!a || reduced || a.busy) return;
  if (kind === 'talk') { a.chat = 'talk'; setTimeout(() => { a.chat = null; }, ms); }
  else { a.pose = kind; setTimeout(() => { a.pose = poseFor(a); }, ms); }
}
