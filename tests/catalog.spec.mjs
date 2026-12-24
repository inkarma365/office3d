import { test, expect } from './office.mjs';

// The lobby's "Spazi in affitto" panel: a building with a free and a rented unit, and "Chiedi a Nina" fills the chat box.
test('the rental catalogue lists units and asks Nina about a free one', async ({ page, office }) => {
  const admin = { Authorization: 'Bearer e2e-admin' };
  expect((await office.api('POST', '/api/admin/catalog/buildings', { id: 'demo:test-1', city: 'milan', name: 'Palazzo Prova', address: 'Via Prova 1', floors: 3 }, admin)).status).toBe(201);
  const unit = async (label, floor) => (await office.api('POST', '/api/admin/catalog/units', { buildingId: 'demo:test-1', floor, label, kind: 'ufficio', areaM2: 80, priceCents: 250000 }, admin)).body.id;
  await unit('LIBERA-1', 1);
  const rented = await unit('AFFITTATA-1', 2);
  await office.api('POST', `/api/admin/catalog/units/${rented}/status`, { from: 'libero', to: 'riservato' }, admin);
  await office.api('POST', `/api/admin/catalog/units/${rented}/status`, { from: 'riservato', to: 'affittato', tenantName: 'Studio Verde', tenantAvatar: 'prisma' }, admin);

  let catalogCalls = 0;
  page.on('request', r => { if (r.url().includes('/api/catalog')) catalogCalls++; });
  await page.goto(office.url + '/');
  await expect(page.locator('#o3d-team li')).toHaveCount(9, { timeout: 15_000 });
  expect(catalogCalls, 'the catalogue is not fetched at page load').toBe(0);

  await page.getByRole('tab', { name: 'Spazi' }).click();
  await expect(page.getByRole('heading', { name: 'Spazi in affitto' })).toBeVisible();
  const head = page.getByRole('button', { name: /Palazzo Prova/ });
  await expect(head).toHaveAttribute('aria-expanded', 'false');
  await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('heading', { name: 'Piano 1' })).toBeVisible();
  await expect(page.locator('.cat-unit', { hasText: 'AFFITTATA-1' })).toContainText('Studio Verde');
  await expect(page.locator('.cat-unit', { hasText: 'AFFITTATA-1' })).toContainText('Affittato');
  await expect(page.locator('.cat-unit', { hasText: 'AFFITTATA-1' }).locator('.cat-ask')).toHaveCount(0);
  await expect(page.locator('.cat-unit', { hasText: 'AFFITTATA-1' }).locator('.av-face')).toHaveCount(1, { timeout: 10_000 });   // the robot's portrait
  await expect(page.locator('.cat-unit', { hasText: 'LIBERA-1' })).toContainText('320 Karma ogni 30 giorni');
  expect(catalogCalls).toBe(1);

  await page.getByRole('button', { name: /Chiedi a Nina/ }).click();
  const input = page.locator('#o3d-input');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(/LIBERA-1.*Palazzo Prova/);
  await expect(page.locator('#o3d-chat .from-me')).toHaveCount(0);   // it is not sent
  expect(catalogCalls).toBe(1);
});

// A click on a building of the city: one in the catalogue opens its card and is marked in yellow; one that is not
// listed opens nothing.
test('a click on a building in the city opens its card only when it is in the catalogue', async ({ page, office }) => {
  test.setTimeout(240_000);
  const admin = { Authorization: 'Bearer e2e-admin' }, id = 'osm:w435768727';
  expect((await office.api('POST', '/api/admin/catalog/buildings', { id, city: 'milan', name: 'Residenza Garibaldi', address: 'Corso Fittizio 88', floors: 6 }, admin)).status).toBe(201);
  await office.api('POST', '/api/admin/catalog/units', { buildingId: id, floor: 2, label: 'U2', kind: 'ufficio', areaM2: 65, priceCents: 265000 }, admin);
  await page.goto(office.url + '/');
  await page.waitForFunction(() => typeof cityKey !== 'undefined' && cityKey === 'milan', null, { timeout: 150_000, polling: 250 });
  await page.evaluate(() => cityTiles.loaded());
  // The visitor starts in front of Nina: the city around the office is in view from the usual place.
  await page.getByRole('button', { name: 'Guarda l’ufficio' }).press('Enter', { timeout: 60_000 });
  await page.waitForFunction(() => !ninaUi.fly, null, { timeout: 30_000 });
  await page.waitForFunction(() => Math.abs(cam.radius - goal.radius) < .01 && Math.abs(cam.phi - goal.phi) < .001, null, { timeout: 30_000 });
  // A screen point on the listed building and one on another building, both with nothing in front of the canvas.
  const at = await page.evaluate(want => {
    const rect = renderer.domElement.getBoundingClientRect(), found = {};
    for (let y = 4; y < rect.height && !(found.listed && found.other); y += 8) for (let x = 4; x < rect.width; x += 8) {
      if (document.elementFromPoint(x, y) !== renderer.domElement) continue;
      const got = cityBuildings.at(x, y); if (!got) continue;
      if (got === want) found.listed = found.listed || [x, y]; else found.other = found.other || [x, y];
    }
    return found;
  }, id);
  expect(at.listed, 'the listed building is in view').toBeTruthy();
  expect(at.other).toBeTruthy();
  const tilesMeshes = () => page.evaluate(() => cityTiles.state().meshes);
  const before = await tilesMeshes();

  await page.mouse.click(...at.other);
  await page.waitForFunction(() => catState.status === 'ready');
  await expect(page.locator('#tab-catalog')).toBeHidden();
  expect(await tilesMeshes()).toBe(before);

  await page.mouse.click(...at.listed);
  await expect(page.locator('#tab-catalog')).toBeVisible();
  await expect(page.getByRole('button', { name: /Residenza Garibaldi/ })).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(tilesMeshes).toBe(before + 1);   // the yellow shell around the building

  // In another city there is nothing to mark: choosing the building again breaks nothing and marks nothing.
  await page.evaluate(() => setCity('generic'));
  const other = await page.evaluate(async want => { catSetOpen(null); catSetOpen(want); await cityBuildings.whenReady(); return { state: cityTiles.state(), marked: cityBuildings.highlight(want) }; }, id);
  expect(other).toEqual({ state: null, marked: false });
  await expect(page.getByRole('button', { name: /Residenza Garibaldi/ })).toHaveAttribute('aria-expanded', 'true');
  // Back to Milan, chosen before its tiles are in: the mark appears once they arrive.
  await page.evaluate(async want => { const back = setCity('milan'); catSetOpen(want); await back; await cityTiles.loaded(); }, id);
  await expect.poll(tilesMeshes, { timeout: 30_000 }).toBe(before + 1);
});
