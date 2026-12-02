import { test, expect } from './office.mjs';

test('the atelier renders in 3D and gives the visitor a place at the table', async ({ page, office }, testInfo) => {
  await page.goto(office.url + '/atelier.html');
  await expect(page.locator('#atelier-scene canvas')).toBeVisible();
  const status = page.getByRole('status');
  await expect(status).toContainText('C’è un posto per te');
  await page.screenshot({ path: testInfo.outputPath('atelier.png') });
  await page.getByRole('button', { name: 'Saluta' }).click();
  await expect(status).toContainText('ricambia il saluto');
  await page.getByRole('button', { name: 'Prendi posto' }).click();
  await expect(status).toHaveText('Sei al tavolo con Ada e Leo.');
  await expect(page.getByRole('button', { name: 'Alzati' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Ruota a sinistra' }).click();
  await page.getByRole('button', { name: 'Alzati' }).click();
  await expect(page.getByRole('button', { name: 'Prendi posto' })).toHaveAttribute('aria-pressed', 'false');
});

// Counts the frames the page draws, whatever the three.js version: every frame clears the canvas once.
test('the atelier draws nothing while still, and stops on the finished picture, not half-way', async ({ page, office }) => {
  test.setTimeout(400_000);
  await page.addInitScript(() => {
    window.__clears = 0;
    for (const C of [WebGLRenderingContext, WebGL2RenderingContext]) { const clear = C.prototype.clear; C.prototype.clear = function (...a) { window.__clears++; return clear.apply(this, a); }; }
  });
  await page.goto(office.url + '/atelier.html');
  const canvas = page.locator('#atelier-scene canvas');
  await expect(canvas).toBeVisible();
  const clears = () => page.evaluate(() => window.__clears);
  const settled = async () => { let n = -1; await expect.poll(async () => { const was = n; n = await clears(); return n === was; }, { timeout: 150_000, intervals: [1500] }).toBe(true); return n; };

  const idle = await settled();
  expect(idle).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  expect(await clears()).toBe(idle);                          // a still scene draws no frames
  const rest = await canvas.screenshot();

  await page.getByRole('button', { name: 'Saluta' }).click();
  await expect.poll(clears).toBeGreaterThan(idle);            // the wave is drawn
  await settled();
  expect((await canvas.screenshot()).equals(rest)).toBe(true);   // and the arm is back down on the last frame

  await page.getByRole('button', { name: 'Prendi posto' }).click();
  const seatedAt = await settled();
  expect(seatedAt).toBeGreaterThan(idle);
  const seated = await canvas.screenshot();
  // A frame forced by a resize must look the same as the last frame the animation drew.
  await page.setViewportSize({ width: 1281, height: 800 }); await page.setViewportSize({ width: 1280, height: 800 });
  await settled();
  expect((await canvas.screenshot()).equals(seated)).toBe(true);
});
