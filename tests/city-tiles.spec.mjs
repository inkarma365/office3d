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
  // The whole city and the manifest at once, then every tile, the one around the office (the camera target) first.
  const tiles = requests.filter(r => r.startsWith('milan/tile-'));
  expect(requests.indexOf('milan/manifest.json')).toBeLessThan(requests.indexOf(tiles[0]));
  expect(requests).toContain('milan.json');
  expect(tiles[0]).toBe('milan/tile-0-3.json');
  expect(tiles.length).toBe(15);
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
  test.setTimeout(400_000);
  await page.goto(office.url);
  await milanReady(page);
  // Every geometry the tiles hand to the renderer is disposed when the city changes, and nothing of the tiles stays
  // in the scene; back in Milan the same buildings and meshes return. (Seoul, not the generic city: the generic city
  // leaves its rooftop details behind at each switch, an older leak outside this pilot.)
  const away = await page.evaluate(async () => {
    const group = city.children.find(g => g.name === 'city-tiles'), held = [];
    cityBuildings.highlight(cityBuildings.ids()[0]);
    group.traverse(o => { if (o.geometry) held.push(o.geometry); });
    let disposed = 0; held.forEach(g => g.addEventListener('dispose', () => { disposed++; }));
    const before = { ids: cityBuildings.ids().length, meshes: group.children.length };
    const switched = await setCity('gangnam');
    return { before, switched, held: held.length, disposed, left: group.children.length, ids: cityBuildings.ids().length, ready: await cityBuildings.whenReady() };
  });
  expect(away.before.ids).toBeGreaterThan(300);
  expect(away.before.meshes).toBe(4);   // three facade batches and the highlight
  expect(away).toMatchObject({ switched: true, held: 4, disposed: 4, left: 0, ids: 0, ready: false });
  const back = await page.evaluate(async () => {
    if (!await setCity('milan')) return null;
    cityBuildings.highlight(cityBuildings.ids()[0]);
    return { ids: cityBuildings.ids().length, meshes: cityTiles.state().meshes };
  });
  expect(back).toEqual(away.before);
});
