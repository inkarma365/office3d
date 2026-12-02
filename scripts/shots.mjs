// Repeatable screenshots of the office, to check that a change to the 3D scene keeps it looking the same.
//
//   node scripts/shots.mjs <out dir>               takes the pictures (lobby day and night, a second colour theme, the
//                                                  demo building, an upper floor, the roof party) into <out dir>
//   node scripts/shots.mjs --diff <dir A> <dir B>  compares two sets: mean absolute difference per channel (0..255)
//                                                  and the share of pixels that differ by more than 16
//
// The office is built with seeded random numbers and the simulation is held (see INIT in perf-probe.mjs). The clock
// is frozen too, so the party lights and the screens look the same in every run. PERF_NO_SANDBOX=1 on a root VM,
// SHOTS_ONLY=demo,roof-party takes only those. SHOTS_QUERY=tiles=0 adds that to every page address.
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { INIT, SCENES, openScene, startServer, launchArgs as perfLaunchArgs } from './perf-probe.mjs';

const SHOTS = [
  { id: 'lobby-day', scene: 'lobby', theme: 'loft' },
  { id: 'lobby-night', scene: 'lobby', theme: 'night' },
  { id: 'lobby-greenhouse', scene: 'lobby', theme: 'greenhouse' },
  { id: 'demo', scene: 'demo', theme: 'loft' },
  { id: 'demo-golden-floor2', scene: 'demo', theme: 'golden', then: () => goToFloor(1) },
  { id: 'roof-party', scene: 'demo', theme: 'night', then: () => goRoofView() },
  { id: 'duomo', scene: 'lobby', theme: 'loft', then: () => viewMilanDuomo() },
  // Via Torino from above its Duomo end, by day and by night (the street strip of web/js/skyline-tiles.js)
  // (the camera is put on the view at once: three frames are not enough for it to fly there)
  { id: 'via-torino', scene: 'lobby', theme: 'loft', then: () => { viewMilanStreet(); Object.assign(cam, { theta: goal.theta, phi: goal.phi, radius: goal.radius }); cam.target.copy(goal.target); } },
  { id: 'via-torino-night', scene: 'lobby', theme: 'night', then: () => { viewMilanStreet(); Object.assign(cam, { theta: goal.theta, phi: goal.phi, radius: goal.radius }); cam.target.copy(goal.target); } },
  // 1.6 km out: the Milan pilot tiles show their far blocks (web/js/skyline-tiles.js)
  { id: 'far-night', scene: 'lobby', theme: 'night', then: () => { viewMilanDuomo(); goal.radius = 1600; } },
];

const launchArgs = () => process.env.SHOTS_QUERY?.split('&').includes('gpu=webgpu') && process.env.PERF_COMPARE ? perfLaunchArgs(true) :
  ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', ...(process.env.PERF_NO_SANDBOX ? ['--no-sandbox', '--disable-setuid-sandbox'] : [])];
// Frozen clocks: performance.now and Date.now drive the party beat, blinking screens and the DJ's song title.
const FREEZE = () => { const t0 = 1_800_000_000_000; Date.now = () => t0; const p = 100_000; performance.now = () => p; };

async function take(out) {
  fs.mkdirSync(out, { recursive: true });
  const server = await startServer();
  let browser;
  try {
    browser = await chromium.launch({ args: launchArgs() });
    for (const s of SHOTS.filter(x => !process.env.SHOTS_ONLY || process.env.SHOTS_ONLY.split(',').includes(x.id))) {
      const sc = SCENES.find(x => x.id === s.scene);
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
      await ctx.addInitScript(INIT); await ctx.addInitScript(FREEZE);
      await ctx.addInitScript(ui => { try { localStorage.setItem('agent-office:ui', JSON.stringify(ui)); } catch (_) {} }, { ...sc.ui, theme: s.theme, panel: false });
      const page = await ctx.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      const query = process.env.SHOTS_QUERY ? (sc.path.includes('?') ? '&' : '?') + process.env.SHOTS_QUERY : '';
      const failed = page.waitForEvent('pageerror', { timeout: 0 }).then(error => { throw error; });
      await Promise.race([openScene(page, server.url, { ...sc, path: sc.path + query }), failed]);
      await page.evaluate(() => window.__perf.pick().r.setAnimationLoop(null));
      if (s.then) await page.evaluate(`(${s.then})()`);
      await page.evaluate(async () => { await window.agentOffice.advance(3); });
      const file = path.join(out, s.id + '.png');
      const png = await Promise.race([page.evaluate(capture => {
        const { r, scene, camera } = window.__perf.pick();
        r.render(scene, camera);
        // Read the same frame before handing the drawing buffer to the compositor.
        return capture ? r.domElement.toDataURL('image/png') : null;
      }, process.env.SHOTS_CANVAS === '1'), failed]);
      if (png) {
        const prefix = 'data:image/png;base64,';
        if (!png.startsWith(prefix)) throw new Error(s.id + ': the canvas did not produce a PNG');
        fs.writeFileSync(file, Buffer.from(png.slice(prefix.length), 'base64'));
      } else {
        // With the clock frozen, Playwright's wait for a still element can time out.
        const clip = await page.locator('canvas').first().boundingBox();
        await page.screenshot({ path: file, clip, timeout: 60_000 });
      }
      if (errors.length) console.log(s.id, 'page errors:', errors.join('; '));
      console.log('took', s.id);
      await ctx.close();
    }
  } finally {
    try { await browser?.close(); } finally { await server.stop(); }
  }
}

async function diff(a, b) {
  const browser = await chromium.launch({ args: launchArgs() }), page = await browser.newPage();
  const rows = [];
  try {
    for (const f of fs.readdirSync(a).filter(f => f.endsWith('.png') && fs.existsSync(path.join(b, f)))) {
      const [A, B] = [a, b].map(d => fs.readFileSync(path.join(d, f)).toString('base64'));
      rows.push({ shot: f, ...await page.evaluate(async ([A, B]) => {
        const px = async s => { const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob());
          const c = new OffscreenCanvas(im.width, im.height), x = c.getContext('2d'); x.drawImage(im, 0, 0); return x.getImageData(0, 0, im.width, im.height).data; };
        const p = await px(A), q = await px(B); let sum = 0, big = 0;
        for (let i = 0; i < p.length; i += 4) { let d = 0; for (let k = 0; k < 3; k++) { const e = Math.abs(p[i + k] - q[i + k]); sum += e; d = Math.max(d, e); } if (d > 16) big++; }
        return { mad: +(sum / (p.length / 4 * 3)).toFixed(3), 'pixels >16': +(100 * big / (p.length / 4)).toFixed(3) + '%' };
      }, [A, B]) });
    }
  } finally { await browser.close(); }
  console.table(rows);
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === '--diff') await diff(rest[0], rest[1]); else await take(cmd || 'shots');
