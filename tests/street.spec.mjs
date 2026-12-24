import { test, expect } from './office.mjs';

// The link between the street in the city and the spaces to rent: the green marks on buildings with room, and the
// answers of the rent and cancel dialogs that a normal run never gives (made here with page.route).
const admin = { Authorization: 'Bearer e2e-admin' };
async function seed(office) {
  expect((await office.api('POST', '/api/admin/catalog/buildings', { id: 'demo:karma-1', city: 'milan', name: 'Palazzo Karma', address: 'Via Prova 2', floors: 3 }, admin)).status).toBe(201);
  expect((await office.api('POST', '/api/admin/catalog/units', { buildingId: 'demo:karma-1', floor: 1, label: 'LIBERA-1', kind: 'ufficio', areaM2: 80 }, admin)).status).toBe(201);
  return (await (await fetch(office.url + '/api/catalog?city=milan')).json()).buildings[0].units[0].id;
}
async function openSpaces(page) {
  await page.getByRole('tab', { name: 'Spazi' }).click();
  await page.getByRole('button', { name: /Palazzo Karma/ }).click();
}
const rentByApi = (office, o, unitId) => office.api('POST', `/api/s/${o.id}/karma/rent`, { unitId, tenantName: 'Studio Verde', robot: 'round', idempotencyKey: 'seed-rent-0001', rentKarma: 320 },
  { Authorization: 'Bearer ' + new URL(o.url).hash.slice(3) });

test('a cancel answered with a lease that is already over says so, and the lease leaves the list', async ({ page, office }) => {
  test.setTimeout(240_000);
  const unitId = await seed(office), o = await office.newOffice();
  expect((await rentByApi(office, o, unitId)).status).toBe(201);
  let ended = null;
  // The paid time ran out while the dialog was open: the server ends the contract at once.
  await page.route('**/karma/leases/*/cancel', async route => {
    const r = await route.fetch(), body = await r.json();
    ended = { ...body.lease, state: 'ended' };
    await route.fulfill({ status: 200, json: { ...body, lease: ended } });
  });
  await page.route('**/karma', async route => {
    const r = await route.fetch(), body = await r.json();
    if (ended) body.leases = body.leases.map(l => l.id === ended.id ? ended : l);
    await route.fulfill({ status: 200, json: body });
  });
  await page.goto(o.url);
  await openSpaces(page);
  const lease = page.locator('#cat-karma .karma-lease');
  await lease.getByRole('button', { name: /Disdici/ }).click();
  await page.locator('#rent-yes').click();
  await expect(page.locator('#toasts')).toContainText('il contratto è finito e lo spazio è di nuovo libero');
  await expect(lease).toHaveCount(0);
  await expect(page.locator('#cat-karma')).toContainText('Non hai ancora affittato');
});

test('a rent retry keeps its key for the same details and gets a new one when the name changes', async ({ page, office }) => {
  test.setTimeout(240_000);
  await seed(office);
  const o = await office.newOffice(), sent = [];
  let fail = true;
  await page.route('**/karma/rent', route => { sent.push(route.request().postDataJSON()); return fail ? route.abort('internetdisconnected') : route.continue(); });
  await page.goto(o.url);
  await openSpaces(page);
  await page.locator('.cat-unit', { hasText: 'LIBERA-1' }).getByRole('button', { name: /Affitta/ }).click();
  const confirm = page.getByRole('button', { name: 'Conferma' });
  await page.fill('#rent-name', 'Studio Verde');
  await confirm.click();
  await expect(page.locator('#rent-err')).toContainText('non pagherai due volte');
  await confirm.click();                                   // the same details again
  await expect.poll(() => sent.length).toBe(2);
  await expect(confirm).toBeEnabled();
  fail = false;
  await page.fill('#rent-name', 'Studio Rosso');           // other details: a new request
  await confirm.click();
  await expect(page.locator('#rent-dlg')).toBeHidden();
  await expect(page.locator('#cat-karma .karma-sign')).toHaveText('Studio Rosso');
  expect(sent).toHaveLength(3);
  expect(sent[1].idempotencyKey).toBe(sent[0].idempotencyKey);
  expect(sent[2].idempotencyKey).not.toBe(sent[0].idempotencyKey);
  expect(sent[2].tenantName).toBe('Studio Rosso');
});

test('a 409 on a unit the office already rents says it is already yours', async ({ page, office }) => {
  test.setTimeout(240_000);
  const unitId = await seed(office), o = await office.newOffice();
  await page.goto(o.url);
  await openSpaces(page);
  await page.locator('.cat-unit', { hasText: 'LIBERA-1' }).getByRole('button', { name: /Affitta/ }).click();
  await page.fill('#rent-name', 'Studio Verde');
  // Our first request got through elsewhere (another tab, a lost answer): the unit is ours before this one arrives.
  expect((await rentByApi(office, o, unitId)).status).toBe(201);
  await page.getByRole('button', { name: 'Conferma' }).click();
  await expect(page.locator('#rent-dlg')).toBeHidden();
  await expect(page.locator('#toasts')).toContainText('LIBERA-1 in Palazzo Karma è già tuo');
  await expect(page.locator('#cat-karma .karma-lease')).toContainText('LIBERA-1');
});

test('with the tab open, buildings with a free unit are marked in the city, and only then', async ({ page, office }) => {
  test.setTimeout(240_000);
  // Three real buildings of Via Torino: two with a free unit, one full.
  const unit = (id, status) => ({ id, floor: 1, label: 'U' + id, kind: 'ufficio', areaM2: 50, rentKarma: 200, status, tenant: status === 'libero' ? null : { name: 'Studio', avatar: 'round' } });
  const building = (id, n, statuses) => ({ id, name: 'Palazzo ' + n, address: 'Via Torino ' + n, floors: 4, units: statuses.map((s, i) => unit(n * 10 + i, s)) });
  let catalog = { city: 'milan', rentPeriodDays: 30, buildings: [building('osm:r6194554', 1, ['affittato', 'libero']), building('osm:w498555011', 2, ['libero']), building('osm:w435768731', 3, ['affittato'])] };
  await page.route('**/api/catalog?city=milan', route => route.fulfill({ json: catalog }));
  await page.goto(office.url + '/');
  await page.waitForFunction(() => typeof cityKey !== 'undefined' && cityKey === 'milan', null, { timeout: 150_000, polling: 250 });
  await page.evaluate(() => cityTiles.loaded());
  expect(await page.evaluate(() => cityBuildings.marked())).toEqual([]);   // the default view has no marks
  await page.getByRole('tab', { name: 'Spazi' }).click();
  await expect.poll(() => page.evaluate(() => cityBuildings.marked())).toEqual(['osm:r6194554', 'osm:w498555011']);
  expect(await page.evaluate(() => ({ shown: cityBuildings.markedShown(), meshes: city.children.find(g => g.name === 'city-tiles').children.filter(m => m.name === 'city-marks').length })))
    .toEqual({ shown: ['osm:r6194554', 'osm:w498555011'], meshes: 1 });
  // A rent elsewhere fills the second building: after the refresh (as after a Karma message) its mark goes away.
  catalog = { ...catalog, buildings: catalog.buildings.map(b => b.id === 'osm:w498555011' ? building(b.id, 2, ['affittato']) : b) };
  await page.evaluate(() => catRefreshAll());
  await expect.poll(() => page.evaluate(() => cityBuildings.marked())).toEqual(['osm:r6194554']);
  await page.evaluate(() => setPanelOpen(false));          // the panel closed: the tab cannot be seen
  await expect.poll(() => page.evaluate(() => [cityBuildings.marked(), cityBuildings.markedShown()])).toEqual([[], []]);
});

test('from the Via Torino view the wheel zooms without a jump, and the street and the marks suit day and night', async ({ page, office }) => {
  test.setTimeout(240_000);
  await page.goto(office.url + '/');
  await page.waitForFunction(() => typeof cityKey !== 'undefined' && cityKey === 'milan' && !!cityBuildings.street('via-torino'), null, { timeout: 150_000, polling: 250 });
  const r = await page.evaluate(() => {
    const wheel = d => { canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: d, cancelable: true })); return goal.radius; };
    const look = key => { applyScene(key); return { glow: milanStreetMat.emissiveIntensity, mark: cityMarkMat.opacity }; };
    viewMilanStreet(); const start = goal.radius, closer = wheel(-20), farther = wheel(500);
    goal.radius = 140; const limit = wheel(500);
    return { start, closer, farther, limit, day: look('loft'), night: look('night') };
  });
  expect(r.start).toBeGreaterThan(150);                    // the view stands farther than the usual limit
  expect(r.closer).toBeCloseTo(r.start * .976, 3);
  expect(r.farther).toBeCloseTo(r.closer, 3);              // out there it only goes closer
  expect(r.limit).toBe(150);
  expect(r.day.glow).toBe(0); expect(r.night.glow).toBeGreaterThan(.3);
  expect(r.day.mark).toBeGreaterThan(r.night.mark);
});

test('on a phone the list of spaces gets a taller sheet than the other tabs, and the city stays in view', async ({ page, office }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(office.url + '/');
  const share = () => page.evaluate(() => document.querySelector('#panel').getBoundingClientRect().height / document.querySelector('#stage').clientHeight);
  await page.getByRole('tab', { name: 'Squadra' }).click();
  await expect.poll(share).toBeCloseTo(.44, 2);
  await page.getByRole('tab', { name: 'Spazi' }).click();
  await expect.poll(share).toBeCloseTo(.58, 2);
});
