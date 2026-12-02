import { test, expect } from './office.mjs';
import { INIT } from '../scripts/perf-probe.mjs';

for (const [mode, description] of [['webgl2', 'forced'], ['webgpu', 'automatic']]) {
  test(`the experimental lobby draws with the ${description} WebGL 2 backend`, async ({ page, office }) => {
    await page.addInitScript(INIT);
    if (mode === 'webgpu') await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
    await page.goto(office.url + '/?gpu=' + mode);
    await page.waitForFunction(() => window.__perf.pick()?.r.info.render.drawCalls > 0, null,
      { timeout: 60_000, polling: 250 });
    expect(await page.evaluate(() => {
      const r = window.__perf.pick().r;
      return [r.isWebGPURenderer, r.backend.isWebGLBackend];
    })).toEqual([true, true]);
    await expect(page.locator('#vr-btn')).toBeDisabled();
  });
}
