// Repeatable performance probe: `npm run perf`.
//
// It starts a private server, opens Chromium at 1280x800 (device pixel ratio 1) and measures the lobby, the demo and
// the atelier: render counts (draw calls, triangles, geometries, textures), the same counts per category, the CPU cost
// of one frame, and how long the robots take to appear. The result goes to the console and to docs/perf-baseline.json.
//
// Counts are exact and repeat from run to run (the random numbers are seeded and the loop is held), so
// tests/perf.spec.mjs can guard them. Times are not stable (software WebGL is noisy): read them, never assert them.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SERVER = path.join(ROOT, 'server', 'main.js');
const OUT = path.join(ROOT, 'docs', 'perf-baseline.json');
const FRAMES = Number(process.env.PERF_FRAMES ?? 60);
const DEMO_SIZES = [9, 30, 100];

const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

export async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office3d-perf-')), port = await freePort(), url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), PUBLIC_URL: url, DB_FILE: path.join(dir, 'db.sqlite'), OPENROUTER_API_KEY: 'test',
      OPENROUTER_URL: 'http://127.0.0.1:9/chat', ADMIN_TOKEN: 'perf-admin', SMTP_HOST: '' } });
  let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 150 && !log.includes('in ascolto'); i++) await new Promise(r => setTimeout(r, 100));
  if (!log.includes('in ascolto')) { child.kill(); throw new Error('The server did not start:\n' + log); }
  return { url, stop: async () => { const exited = new Promise(r => child.once('exit', r)); child.kill(); await exited; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } };
}

// Runs before the page's own scripts. It (1) seeds Math.random, so every run builds the same office, (2) freezes the
// simulation from the first frame (agentOffice.held), and (3) records the page's visible renderer, its scene and camera
// at each render call. That last part is the only way to reach the atelier, whose scene lives inside a closure.
export const INIT = () => {
  let s = 20260101;
  const seeded = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  // three.js takes random numbers for its UUIDs, and how many depends on its version. It gets its own stream, so the
  // office is built the same way with any three.js version and the counts compare across an upgrade.
  let l = 7; const library = () => { l = (l * 16807) % 2147483647; return l / 2147483647; };
  Math.random = () => {
    const limit = Error.stackTraceLimit; Error.stackTraceLimit = 3;
    const caller = new Error().stack.split('\n')[2] || ''; Error.stackTraceLimit = limit;
    return caller.includes('/vendor/') ? library() : seeded();
  };
  const P = window.__perf = { renderers: new Map(), t0: null, tRobots: null, tCity: null, tCityFirst: null, probe: null, pick() {
    for (const [r, v] of P.renderers) if (r.domElement.isConnected) return { r, ...v }; return null; } };
  let agentOffice; Object.defineProperty(window, 'agentOffice', { configurable: true, get: () => agentOffice, set(v) { agentOffice = v; if (v && typeof v === 'object') v.held = true; } });
  let T; Object.defineProperty(window, 'THREE', { configurable: true, get: () => T, set(v) {
    T = v;
    // js/three-global.js assigns a plain, writable copy of the three.js module; patch it one microtask later.
    queueMicrotask(() => {
      const Orig = T.WebGLRenderer; if (!Orig || Orig.__perfPatched) return;
      // three.js defines render() on each instance inside the constructor, so wrap the constructor, not the prototype.
      const Patched = function (...args) {
        const self = new Orig(...args), render = self.render;
        self.render = function (scene, camera) {
          const out = render.call(this, scene, camera);
          if (this.domElement.isConnected) {
            if (P.t0 === null) P.t0 = performance.now();
            P.renderers.set(this, { scene, camera });
            const probe = P.probe;
            if (probe) { const now = performance.now(); try { if (P.tRobots === null && probe.robots()) P.tRobots = now; if (P.tCity === null && probe.city()) P.tCity = now; if (P.tCityFirst === null && probe.cityFirst()) P.tCityFirst = now; } catch (_) {} }
          }
          return out;
        };
        return self;
      };
      Patched.prototype = Orig.prototype; Patched.__perfPatched = true; T.WebGLRenderer = Patched;
    });
  } });
};

// Runs inside the page. Everything here is serialised, so it may use only the page's own globals.
export const MEASURE = async ({ withAgents, extra, FRAMES, compare }) => {
  const P = window.__perf, { r, scene, camera } = P.pick(), info = r.info;
  await r.setAnimationLoop(null);
  const O = window.agentOffice, main = typeof agents !== 'undefined' && withAgents;
  const sleep = ms => new Promise(f => setTimeout(f, ms));

  // Add avatars (demo): main agents spread over the floors, like real sessions, each with its own look and a working loop.
  if (main && extra > 0) {
    const mains = () => agents.filter(a => a.kind === 'main' && !a.gone);
    const have = mains().length;
    for (let i = have; i < extra; i++) {
      const pi = i % PROJECTS.length, p = PROJECTS[pi], floor = floors[pi], seat = floor.deskSeats[(i * 7) % floor.deskSeats.length];
      const a = createAgent({ name: 'Bot' + i, kind: 'main', color: p.color, home: seat, project: p, pref: 'anywhere', floor, look: { ...lookFor('Bot' + i, p.color), intern: false } });
      a.spot = seat; a.where = 'La sua scrivania'; a.g.position.set(seat.x, 0, seat.z); a.yaw = a.yawT = yawOf(seat.face);
      setState(a, 'idle', 'Arrivato in ufficio'); mainLoop(a);
    }
  }
  // Settle: three seconds of simulated time, so avatars are at their desks and fades are over.
  if (main) await O.advance(3); else await sleep(300);

  const isRenderable = o => o.isMesh || o.isSprite || o.isLine || o.isPoints;
  const shown = o => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
  const roots = { avatars: new Set(main ? agents.map(a => a.g) : []), city: new Set(main ? [city, skyDome] : []) };
  const catOf = o => { for (let p = o; p; p = p.parent) { if (roots.avatars.has(p)) return 'avatars'; if (roots.city.has(p)) return 'city'; } return 'building'; };
  const all = []; scene.traverse(o => { if (isRenderable(o)) all.push(o); });
  const onFloor = o => { for (let p = o; p; p = p.parent) { const a = main && agents.find(x => x.g === p); if (a) return a.floor === curFloor ? 'current' : 'other'; } return null; };

  const nodeRenderer = r.isWebGPURenderer === true, lightShadows = [];
  if (nodeRenderer) scene.traverse(o => { if (o.isLight && o.castShadow && o.shadow) lightShadows.push(o.shadow); });
  const setShadows = enabled => {
    if (nodeRenderer) {
      for (const shadow of lightShadows) { shadow.autoUpdate = enabled; shadow.needsUpdate = enabled; }
    } else {
      r.shadowMap.autoUpdate = enabled; r.shadowMap.needsUpdate = enabled;
    }
  };
  const read = () => ({ calls: nodeRenderer ? info.render.drawCalls : info.render.calls, triangles: info.render.triangles });
  const draw = shadows => {
    setShadows(shadows);   // Skip the shadow pass without recompiling shaders.
    // The node renderer caches shadows per camera and frame. These manual renders run in one browser frame.
    if (nodeRenderer) r._nodes.nodeFrame.update();
    // three resets its counters after the shadow pass, so that pass shows only when the reset is done by hand
    const auto = info.autoReset; info.autoReset = false; info.reset();
    try { r.render(scene, camera); return read(); } finally { info.autoReset = auto; }
  };
  const withHidden = (objs, fn) => { const was = objs.map(o => o.visible); objs.forEach(o => { o.visible = false; }); try { return fn(); } finally { objs.forEach((o, i) => { o.visible = was[i]; }); } };

  draw(true); draw(true);                                             // warm-up: compile shaders, upload geometry and textures
  const total = draw(true), mainPass = draw(false), shadowPass = { calls: total.calls - mainPass.calls, triangles: total.triangles - mainPass.triangles };
  const memory = { geometries: info.memory.geometries, textures: info.memory.textures,
    programs: nodeRenderer ? info.memory.programs : (info.programs?.length ?? null) };

  // Per category: what the main pass loses when that category is hidden. Resident geometries and textures are counted
  // from the objects themselves, because renderer.info.memory is one global number.
  const texturesOf = m => { const out = []; for (const k in m) { const v = m[k]; if (v && v.isTexture) out.push(v); } return out; };
  const categories = {};
  for (const c of ['building', 'avatars', 'city']) {
    const objs = all.filter(o => catOf(o) === c && o.visible), mine = all.filter(o => catOf(o) === c);
    const without = withHidden(objs, () => ({ main: draw(false), total: draw(true) }));
    const geos = new Set(), texs = new Set();
    mine.forEach(o => { if (o.geometry) geos.add(o.geometry); [].concat(o.material || []).forEach(m => texturesOf(m).forEach(t => texs.add(t))); });
    const casters = mine.filter(o => o.isMesh && o.castShadow && shown(o));
    categories[c] = { calls: mainPass.calls - without.main.calls, triangles: mainPass.triangles - without.main.triangles,
      shadowCalls: (total.calls - mainPass.calls) - (without.total.calls - without.main.calls), shadowTriangles: (total.triangles - mainPass.triangles) - (without.total.triangles - without.main.triangles),
      geometries: geos.size, textures: texs.size, meshes: mine.filter(o => shown(o)).length, shadowCasters: casters.length };
  }
  draw(true);

  // Avatars on the floor you are on, against avatars on the other floors.
  let avatarsByFloor = null;
  if (main) {
    avatarsByFloor = {};
    for (const side of ['current', 'other']) {
      const objs = all.filter(o => catOf(o) === 'avatars' && o.visible && onFloor(o) === side);
      const base = draw(false), w = withHidden(objs, () => draw(false));
      avatarsByFloor[side] = { agents: agents.filter(a => a.floor === curFloor === (side === 'current')).length, calls: base.calls - w.calls, triangles: base.triangles - w.triangles };
    }
    draw(true);
  }

  // Static census: where meshes, triangles and shadow casters come from, per top-level object and per material.
  const tris = o => { const g = o.geometry; if (!g) return 0; return (g.index ? g.index.count : g.attributes.position ? g.attributes.position.count : 0) / 3; };
  const census = {};
  const bump = (key, o) => { const e = census[key] || (census[key] = { meshes: 0, triangles: 0, shadowCasters: 0 }); e.meshes++; e.triangles += Math.round(tris(o)); if (o.isMesh && o.castShadow) e.shadowCasters++; };
  all.filter(shown).forEach(o => { let top = o; while (top.parent && top.parent !== scene) top = top.parent; bump(`${catOf(o)}:${top.name || top.type}#${scene.children.indexOf(top)}`, o); });
  const matCount = {}; all.filter(shown).forEach(o => { [].concat(o.material || []).forEach(m => { const k = (m.name || m.type) + ':' + m.uuid.slice(0, 4); matCount[k] = (matCount[k] || 0) + 1; }); });

  // CPU time over held frames: the simulation step, then the render (with shadows).
  setShadows(true);
  let stepMs = 0, renderMs = 0;
  for (let i = 0; i < FRAMES; i++) {
    const t0 = performance.now(); if (main) { step(1 / 60); } const t1 = performance.now();
    if (nodeRenderer) r._nodes.nodeFrame.update();
    r.render(scene, camera); const t2 = performance.now();
    stepMs += t1 - t0; renderMs += t2 - t1;
    if (main) for (let k = 0; k < 6; k++) await null;
  }
  const webgpu = r.backend?.isWebGPUBackend === true;
  const gl = webgpu ? null : r.getContext(), dbg = gl?.getExtension('WEBGL_debug_renderer_info');
  const adapter = webgpu ? (r.backend.device.adapterInfo ?? (await navigator.gpu.requestAdapter())?.info) : null;
  const gpu = webgpu
    ? [adapter?.vendor, adapter?.architecture, adapter?.description].filter(Boolean).join(' / ') || 'WebGPU adapter'
    : gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  let browserFrameMs = null;
  if (compare) {
    const frame = () => new Promise(requestAnimationFrame);
    let prev = await frame(); const samples = [];
    for (let i = 0; i < 13; i++) {
      if (main) step(1 / 60);
      r.render(scene, camera);
      const next = await frame();
      if (i) samples.push(next - prev);
      prev = next;
    }
    samples.sort((a, b) => a - b);
    browserFrameMs = (samples[5] + samples[6]) / 2;
  }
  const casters = all.filter(o => o.isMesh && o.castShadow && shown(o));
  return { ok: true, gpu, mainPass, shadowPass, total, memory, categories, avatarsByFloor,
    ...(compare ? { backend: webgpu ? 'WebGPU' : nodeRenderer ? 'WebGL 2 fallback' : 'WebGLRenderer', browserFrameMs,
      heapBytes: performance.memory?.usedJSHeapSize ?? null,
      loadedBytes: performance.getEntriesByType('resource').concat(performance.getEntriesByType('navigation'))
        .reduce((n, e) => n + e.encodedBodySize, 0) } : {}),
    shadowCasters: casters.length, shadowCasterTriangles: Math.round(casters.reduce((n, o) => n + tris(o), 0)),
    renderables: all.filter(shown).length, agents: main ? agents.filter(a => !a.gone).length : 0,
    cpuMs: FRAMES ? { step: main ? +(stepMs / FRAMES).toFixed(3) : null, render: +(renderMs / FRAMES).toFixed(3) } : null,
    census: Object.fromEntries(Object.entries(census).sort((a, b) => b[1].meshes - a[1].meshes).slice(0, 25)),
    topMaterials: Object.fromEntries(Object.entries(matCount).sort((a, b) => b[1] - a[1]).slice(0, 10)) };
};

export const SCENES = [
  { id: 'lobby', path: '/', agents: true, robots: 9, ui: { guideDone: true, crew: 'robots' } },
  { id: 'demo', path: '/?demo', agents: true, robots: 6, ui: { guideDone: true, crew: 'robots', city: 'milan' }, sizes: DEMO_SIZES },
  { id: 'atelier', path: '/atelier.html', agents: false, ui: null },
];

// Loads a scene in a page that has INIT installed, and waits until the robots and the city are drawn.
// Returns the times, in ms since navigation start, of the first render, of the robots and of the city.
// The office light follows the clock of the browser, and after 20:00 the roof party and the city lights switch on (more
// draw calls). The baseline was recorded by day, so every office scene opens at noon: the counts must not depend on the
// hour of the run. The atelier has no clock.
export const MEASURE_HOUR = 'time=12:00';
export const scenePath = sc => sc.agents ? sc.path + (sc.path.includes('?') ? '&' : '?') + MEASURE_HOUR : sc.path;
export async function openScene(page, base, sc) {
  await page.goto(base + scenePath(sc), { waitUntil: 'commit' });
  if (sc.agents) {
    // The probe is set at once, so the first city frame is timed even if it comes before the robots. Until the
    // office's globals exist its checks throw, and the render hook ignores that.
    await page.waitForFunction(() => window.__perf, null, { timeout: 60_000, polling: 50 });
    await page.evaluate(n => { window.__perf.probe = { robots: () => agents.filter(a => a.kind === 'main' && !a.gone && a.g.visible).length >= n, city: () => cityKey === O3D_CITY || (MODE === 'demo' && cityKey === uiPrefs.city),
      // the first frame with any of the chosen city on screen: its nearest tiles where the city is tiled, else the whole city
      cityFirst: () => window.__perf.probe.city() || (typeof cityTiles !== 'undefined' && cityTiles.firstShown(MODE === 'demo' ? uiPrefs.city : O3D_CITY)) }; }, sc.robots);
    await page.waitForFunction(n => window.agentOffice && window.agentOffice.agents.filter(a => a.kind === 'main' && !a.gone).length >= n, sc.robots, { timeout: 120_000, polling: 250 });
    await page.waitForFunction(() => window.__perf.tRobots !== null && window.__perf.tCity !== null, null, { timeout: 180_000, polling: 250 });
  } else {
    await page.waitForFunction(() => window.__perf.t0 !== null, null, { timeout: 60_000, polling: 250 });
  }
  // Bytes of city data (cities/…) received before the first city frame.
  return await page.evaluate(() => ({ first: window.__perf.t0, robots: window.__perf.tRobots, city: window.__perf.tCity, cityFirst: window.__perf.tCityFirst,
    cityBytesFirst: performance.getEntriesByType('resource').filter(e => /\/cities\//.test(e.name) && e.responseEnd <= (window.__perf.tCityFirst ?? Infinity))
      .reduce((n, e) => n + (e.transferSize || e.encodedBodySize || 0), 0) }));
}

async function run(browser, base, sc, extra) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(INIT);
  if (sc.ui) await ctx.addInitScript(ui => { try { localStorage.setItem('agent-office:ui', JSON.stringify(ui)); } catch (_) {} }, sc.ui);
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const compare = !!process.env.PERF_COMPARE;
  const failed = page.waitForEvent('pageerror', { timeout: 0 }).then(error => { throw error; });
  if (compare) {
    page.on('response', r => { if (!r.ok() && r.url().includes('/vendor/')) console.error(r.status(), r.url()); });
    page.on('console', m => { if (m.type() === 'error') console.error(m.text().slice(0, 500)); });
  }
  try {
    const t = await Promise.race([openScene(page, base, sc), failed]);
    if (compare) console.error(`  first render ${Math.round(t.first)} ms, city ready ${Math.round(t.city)} ms`);
    const res = await Promise.race([page.evaluate(MEASURE, { withAgents: sc.agents, extra, FRAMES, compare }), failed]);
    if (errors.length) throw new Error('Page errors in ' + sc.id + ': ' + errors.join('; '));
    const ms = v => v === null ? null : Math.round(v);
    return { ...res, timeToFirstRenderMs: ms(t.first), timeToRobotsMs: ms(t.robots), timeToCityMs: ms(t.city), timeToFirstCityMs: ms(t.cityFirst), cityBytesBeforeFirstCity: t.cityBytesFirst };
  } catch (e) {
    const state = await page.evaluate(() => ({ agents: window.agentOffice && window.agentOffice.agents.length, perf: !!window.__perf && [window.__perf.t0, window.__perf.tRobots, window.__perf.tCity] })).catch(x => String(x));
    throw new Error(`${sc.id}: ${e.message.split('\n')[0]}; page state ${JSON.stringify(state)}; page errors ${JSON.stringify(errors)}`);
  } finally { await ctx.close(); }
}

const fmt = n => n.toLocaleString('en-US');
// Software WebGL everywhere except a Mac with a real GPU. PERF_SOFTWARE=1 forces software on a Mac, so numbers match a VM.
// PERF_NO_SANDBOX=1 is for a Linux VM where Chromium runs as root.
export const launchArgs = (compare = false) => [
  ...(compare ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu',
    '--enable-precise-memory-info',
    ...(process.env.PERF_SWIFTSHADER_DAWN ? ['--use-webgpu-adapter=swiftshader',
      '--enable-dawn-features=allow_unsafe_apis', '--disable-gpu-watchdog'] : ['--enable-features=Vulkan'])] :
    process.platform === 'darwin' && !process.env.CI && !process.env.PERF_SOFTWARE ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : ['--use-gl=swiftshader', '--enable-unsafe-swiftshader']),
  ...(process.env.PERF_NO_SANDBOX ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
];
async function main() {
  // PERF_URL measures a server that is already running (nothing is started or stopped). Otherwise the probe starts its own.
  const external = process.env.PERF_URL ? process.env.PERF_URL.replace(/\/$/, '') : null;
  const server = external ? { url: external, stop: async () => {} } : await startServer();
  const only = process.env.PERF_ONLY ? process.env.PERF_ONLY.split(',') : null;
  const compare = !!process.env.PERF_COMPARE;
  const query = process.env.PERF_QUERY;
  const sizes = process.env.PERF_SIZES?.split(',').map(Number);
  const result = { generated: new Date().toISOString(), node: process.version, platform: process.platform, viewport: '1280x800 @1', frames: FRAMES, scenes: {} };
  try {
    for (const sc of SCENES.filter(s => !only || only.includes(s.id))) {
      const runs = {};
      for (const n of (sc.sizes && sizes) || sc.sizes || [null]) {
        process.stderr.write(`${new Date().toISOString().slice(11, 19)} measuring ${sc.id}${n ? ' with ' + n + ' avatars' : ''}...\n`);
        // A new browser for each run: the runs then cannot affect each other (memory, GPU process, caches).
        const browser = await chromium.launch({ args: launchArgs(compare) });
        const entry = query ? { ...sc, path: sc.path + (sc.path.includes('?') ? '&' : '?') + query } : sc;
        try { result.chromium = browser.version(); runs[n ? 'avatars' + n : 'default'] = await run(browser, server.url, entry, n || 0); } finally { await browser.close(); }
      }
      result.scenes[sc.id] = runs;
    }
  } finally { await server.stop(); }
  const first = Object.values(Object.values(result.scenes)[0])[0];
  result.gpu = first.gpu; result.softwareRendering = /swiftshader|llvmpipe|software|basic render/i.test(first.gpu);

  const rows = [];
  for (const [id, runs] of Object.entries(result.scenes)) for (const [name, m] of Object.entries(runs)) {
    rows.push({ scene: id + (name === 'default' ? '' : ' ' + name.replace('avatars', 'x')), agents: m.agents, calls: m.mainPass.calls, tris: m.mainPass.triangles, geos: m.memory.geometries, texs: m.memory.textures,
      'shadow calls': m.shadowPass.calls, 'shadow tris': m.shadowPass.triangles, casters: m.shadowCasters, 'step ms': m.cpuMs.step, 'render ms': m.cpuMs.render, 'robots ms': m.timeToRobotsMs, 'city first ms': m.timeToFirstCityMs, 'city ms': m.timeToCityMs, 'city KB first': m.cityBytesBeforeFirstCity == null ? null : Math.round(m.cityBytesBeforeFirstCity / 1024) });
  }
  console.log(`\nGPU: ${result.gpu} (${result.softwareRendering ? 'software rendering' : 'hardware'})\n`);
  console.table(rows);
  for (const [id, runs] of Object.entries(result.scenes)) {
    const m = Object.values(runs)[0]; if (!m.categories) continue;
    console.log(`${id} per category (main pass):`);
    console.table(Object.fromEntries(Object.entries(m.categories).map(([c, v]) => [c, { calls: v.calls, tris: v.triangles, 'shadow calls': v.shadowCalls, geos: v.geometries, texs: v.textures, casters: v.shadowCasters }])));
  }
  // A partial run (PERF_ONLY) must not replace the full baseline; PERF_OUT chooses another file.
  const out = process.env.PERF_OUT ? path.resolve(process.env.PERF_OUT) : only ? null : OUT;
  if (!out) { console.log('Partial run: nothing written (set PERF_OUT to keep it).'); return; }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  console.log(`Wrote ${path.relative(ROOT, out)} (${fmt(fs.statSync(out).size)} bytes)`);
}
// Only run when started from the command line: tests/perf.spec.mjs imports INIT, MEASURE and openScene from here.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch(e => { console.error(e); process.exit(1); });
