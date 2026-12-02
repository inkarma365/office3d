import { test, expect } from './office.mjs';
import { INIT } from '../scripts/perf-probe.mjs';

test('the experimental lobby draws with the forced WebGL 2 backend', async ({ page, office }) => {
  await page.addInitScript(INIT);
  await page.goto(office.url + '/?gpu=webgl2');
  await page.waitForFunction(() => window.__perf.pick()?.r.info.render.drawCalls > 0, null,
    { timeout: 60_000, polling: 250 });
  expect(await page.evaluate(() => {
    const r = window.__perf.pick().r;
    return [r.isWebGPURenderer, r.backend.isWebGLBackend];
  })).toEqual([true, true]);
  await expect(page.locator('#vr-btn')).toBeDisabled();
});
