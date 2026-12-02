import { test, expect } from './office.mjs';

// The Milan pilot tiles (web/js/skyline-tiles.js): they load nearest first, other code can pick a building under a
// screen point, and switching city away and back leaves no geometry behind.
const milanReady = page => page.waitForFunction(() => typeof cityKey !== 'undefined' && cityKey === 'milan', null, { timeout: 150_000, polling: 250 });

test('tiles load nearest first and cityBuildings.at finds a building on screen', async ({ page, office }) => {
  test.setTimeout(240_000);
  const requests = [];
  page.on('request', r => { const m = /\/cities\/(milan\/[\w.-]+|milan\.json)$/.exec(r.url()); if (m) requests.push(m[1]); });
  await page.goto(office.url);
  await milanReady(page);
  // The manifest, then the tile around the office (the camera target), and the whole city only after the first tile.
  expect(requests[0]).toBe('milan/manifest.json');
  expect(requests[1]).toBe('milan/tile-0-3.json');
  expect(requests.indexOf('milan.json')).toBeGreaterThan(1);
  expect(requests.filter(r => r.startsWith('milan/tile-')).length).toBe(15);
  const state = await page.evaluate(() => cityTiles.state());
  expect(state.tiles.filter(t => t.state !== 'ready' || t.level !== 'near')).toEqual([]);
  expect(state.meshes).toBe(3);

  // A camera high above a known building (the office's camera is put back in the same task, so no frame sees it):
  // the point on screen where its roof centre falls must give back its id.
  const picked = await page.evaluate(() => {
    const id = cityBuildings.ids().find(i => cityBuildings.info(i).tile === '1-1' && cityBuildings.info(i).h > 12), info = cityBuildings.info(id);
    const saved = { p: camera.position.clone(), q: camera.quaternion.clone() }, top = new THREE.Vector3(info.center.x, GROUND_Y + info.h, info.center.z);
    camera.position.set(info.center.x, GROUND_Y + info.h + 300, info.center.z + 20); camera.lookAt(top); camera.updateMatrixWorld();
    const ndc = top.clone().project(camera), rect = renderer.domElement.getBoundingClientRect();
    const got = cityBuildings.at(rect.left + (ndc.x + 1) / 2 * rect.width, rect.top + (1 - ndc.y) / 2 * rect.height);
    camera.position.copy(saved.p); camera.quaternion.copy(saved.q); camera.updateMatrixWorld();
    return { id, got, info };
  });
  expect(picked.id).toMatch(/^osm:[wr][0-9]+$/);
  expect(picked.got).toBe(picked.id);
  expect(picked.info.levels).toBeGreaterThanOrEqual(1);
});

test('switching city away from Milan and back leaves no geometry behind', async ({ page, office }) => {
  test.setTimeout(300_000);
  await page.goto(office.url);
  await milanReady(page);
  // Geometries the renderer still holds that nothing in the scene uses any more: what a leak leaves behind.
  const count = () => page.evaluate(async () => {
    await cityTiles.frames(2); const used = new Set(); scene.traverse(o => { if (o.geometry) used.add(o.geometry); });
    return { orphans: renderer.info.memory.geometries - used.size, ids: cityBuildings.ids().length, meshes: cityTiles.state()?.meshes ?? 0 };
  });
  await page.evaluate(() => cityBuildings.highlight(cityBuildings.ids()[0]));
  const before = await count();
  expect(before.ids).toBeGreaterThan(300);
  expect(await page.evaluate(() => setCity('generic'))).toBe(true);
  expect((await count()).ids).toBe(0);
  expect(await page.evaluate(() => setCity('milan'))).toBe(true);
  await page.evaluate(() => cityBuildings.highlight(cityBuildings.ids()[0]));
  const after = await count();
  expect([after.ids, after.meshes]).toEqual([before.ids, before.meshes]);
  expect(after.orphans, `${after.orphans} orphan geometries now, ${before.orphans} before`).toBeLessThanOrEqual(before.orphans);
});
