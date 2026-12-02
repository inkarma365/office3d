import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect } from './office.mjs';
import { INIT, MEASURE, SCENES, openScene } from '../scripts/perf-probe.mjs';

// A guard on COUNTS only: draw calls (main and shadow pass), triangles, geometries and textures of one main render. They are the same on every
// machine and every run (see scripts/perf-probe.mjs), so a change that makes the office heavier fails here.
// Times are never checked: software WebGL is too noisy for that. Run `npm run perf` to see them.
//
// When a change makes the office heavier on purpose, run `npm run perf` and commit the new docs/perf-baseline.json.
const BASELINE = fileURLToPath(new URL('../docs/perf-baseline.json', import.meta.url));
const baseline = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : null;
const LIMIT = 1.10;
// The demo is guarded with 9 avatars, the smallest size the probe records (the demo starts with 6 and adds 3).
const GUARDED = [['lobby', 'default', 0], ['demo', 'avatars9', 9]];

test.skip(!baseline, 'docs/perf-baseline.json is missing: run `npm run perf` to record it');

for (const [id, key, extra] of GUARDED) {
  test(`${id}: render counts stay within ${Math.round((LIMIT - 1) * 100)}% of the baseline`, async ({ page, office }) => {
    test.setTimeout(300_000);   // software WebGL needs about 30 s to build Milan
    const was = baseline.scenes[id]?.[key];
    expect(was, `baseline for ${id} ${key}`).toBeTruthy();
    const sc = SCENES.find(s => s.id === id);
    await page.addInitScript(INIT);
    if (sc.ui) await page.addInitScript(ui => { try { localStorage.setItem('agent-office:ui', JSON.stringify(ui)); } catch (_) {} }, sc.ui);
    await openScene(page, office.url, sc);
    const now = await page.evaluate(MEASURE, { withAgents: sc.agents, extra, FRAMES: 0 });

    const counts = m => ({ drawCalls: m.mainPass.calls, shadowDrawCalls: m.shadowPass.calls, triangles: m.mainPass.triangles, geometries: m.memory.geometries, textures: m.memory.textures });
    const limit = Object.fromEntries(Object.entries(counts(was)).map(([k, v]) => [k, Math.ceil(v * LIMIT)]));
    for (const [name, value] of Object.entries(counts(now))) {
      expect(value, `${id} ${name}: ${value} now, ${counts(was)[name]} in the baseline, limit ${limit[name]}`).toBeLessThanOrEqual(limit[name]);
    }
  });
}
