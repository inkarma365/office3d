import { test, expect } from './office.mjs';

const admin = { Authorization: 'Bearer e2e-admin' };
// One building with a free unit. rentKarma null: the server computes it (an office of 80 m² is 320 Karma).
async function seed(office, { label = 'LIBERA-1', rentKarma = null } = {}) {
  expect((await office.api('POST', '/api/admin/catalog/buildings', { id: 'demo:karma-1', city: 'milan', name: 'Palazzo Karma', address: 'Via Prova 2', floors: 3 }, admin)).status).toBe(201);
  const r = await office.api('POST', '/api/admin/catalog/units', { buildingId: 'demo:karma-1', floor: 1, label, kind: 'ufficio', areaM2: 80, rentKarma }, admin);
  expect(r.status).toBe(201);
}
async function openSpaces(page) {
  await page.getByRole('tab', { name: 'Spazi' }).click();
  await page.getByRole('button', { name: /Palazzo Karma/ }).click();
}

test('a client office rents a free space with its Karma and sees it in its list', async ({ page, office }) => {
  test.setTimeout(240_000);
  await seed(office);
  const o = await office.newOffice();
  const rents = [];
  page.on('request', r => { if (r.url().endsWith('/karma/rent')) rents.push(r.postDataJSON()); });
  await page.goto(o.url);
  await openSpaces(page);
  await expect(page.locator('#cat-karma')).toContainText('Hai 2.000 Karma');
  const unit = page.locator('.cat-unit', { hasText: 'LIBERA-1' });
  await expect(unit).toContainText('320 Karma ogni 30 giorni');
  await unit.getByRole('button', { name: /Affitta/ }).click();
  const confirm = page.getByRole('button', { name: 'Conferma' });
  await expect(page.locator('#rent-name')).toHaveValue('');           // never prefilled
  await expect(page.locator('#rent-dlg')).toContainText('visibile a tutti');
  await expect(confirm).toBeDisabled();
  await page.fill('#rent-name', 'Verde & Figli (1)');
  await page.getByLabel('Prisma').check();
  await confirm.click();
  await expect(page.locator('#rent-dlg')).toBeHidden();
  await expect(page.locator('#cat-karma')).toContainText('Hai 1.680 Karma');
  await expect(page.locator('#cat-karma .karma-lease')).toContainText('LIBERA-1');
  await expect(page.locator('#cat-karma .karma-lease')).toContainText('Pagato fino al');
  await expect(page.locator('#cat-karma .karma-sign')).toHaveText('Verde & Figli (1)');   // shown as typed
  await expect(page.locator('.cat-unit', { hasText: 'LIBERA-1' })).toContainText('Affittato');
  await expect(page.locator('.cat-unit', { hasText: 'LIBERA-1' })).toContainText('Verde & Figli (1)');
  await expect(page.locator('.cat-unit', { hasText: 'LIBERA-1' }).getByRole('button', { name: /Affitta/ })).toHaveCount(0);
  expect(rents).toHaveLength(1);
  expect(rents[0]).toMatchObject({ tenantName: 'Verde & Figli (1)', robot: 'prisma', rentKarma: 320 });
  expect(rents[0].idempotencyKey).toMatch(/^[\w.:-]{8,80}$/);
});

test('with too few Karma the dialog says how many are missing and nothing changes', async ({ page, office }) => {
  test.setTimeout(240_000);
  await seed(office, { rentKarma: 2500 });
  const o = await office.newOffice();
  await page.goto(o.url);
  await openSpaces(page);
  const unit = page.locator('.cat-unit', { hasText: 'LIBERA-1' });
  await expect(unit).toContainText('Ti mancano 500 Karma');            // said before the click
  await unit.getByRole('button', { name: /Affitta/ }).click();
  await page.fill('#rent-name', 'Studio Verde');
  await page.getByRole('button', { name: 'Conferma' }).click();
  // said once: the line under the price, not again above the buttons
  await expect(page.locator('#rent-low')).toHaveText('Hai 2.000 Karma: ne mancano 500.');
  await expect(page.locator('#rent-err')).toBeHidden();
  await expect(page.locator('#rent-dlg')).toContainText('ne mancano', { useInnerText: true });
  expect(await page.locator('#rent-dlg').evaluate(d => d.innerText.split('ne mancano').length - 1)).toBe(1);
  await expect(page.locator('#rent-dlg')).toBeVisible();
  await page.getByRole('button', { name: 'Annulla' }).click();
  await expect(page.locator('#cat-karma')).toContainText('Hai 2.000 Karma');
  await expect(page.locator('#cat-karma')).toContainText('Non hai ancora affittato');
  await expect(unit).toContainText('Libero');
});

test('cancelling a lease says until when the space stays', async ({ page, office }) => {
  test.setTimeout(240_000);
  await seed(office);
  const o = await office.newOffice();
  const unitId = (await (await fetch(office.url + '/api/catalog?city=milan')).json()).buildings[0].units[0].id;
  const key = new URL(o.url).hash.slice(3);
  const rent = await office.api('POST', `/api/s/${o.id}/karma/rent`, { unitId, tenantName: 'Studio Verde', robot: 'round', idempotencyKey: 'seed-rent-0001', rentKarma: 320 }, { Authorization: 'Bearer ' + key });
  expect(rent.status).toBe(201);
  await page.goto(o.url);
  await openSpaces(page);
  const lease = page.locator('#cat-karma .karma-lease');
  await expect(lease).toContainText('Pagato fino al');
  await lease.getByRole('button', { name: /Disdici/ }).click();
  await expect(page.locator('#rent-dlg')).toContainText('I Karma già pagati non si rimborsano');
  await page.locator('#rent-yes').click();
  await expect(page.locator('#rent-dlg')).toBeHidden();
  await expect(lease).toContainText('resta tuo fino al');
  await expect(lease.getByRole('button', { name: /Disdici/ })).toHaveCount(0);
  await expect(page.locator('#cat-karma')).toContainText('Hai 1.680 Karma');   // no refund
});

test('the lobby shows prices in Karma and offers no rent button', async ({ page, office }) => {
  await seed(office);
  await page.goto(office.url + '/');
  await openSpaces(page);
  const unit = page.locator('.cat-unit', { hasText: 'LIBERA-1' });
  await expect(unit).toContainText('320 Karma ogni 30 giorni');
  await expect(unit).not.toContainText('€');
  await expect(unit).toContainText('si affitta dal proprio ufficio');
  await expect(unit.getByRole('button', { name: /Affitta/ })).toHaveCount(0);
  await expect(unit.getByRole('button', { name: /Chiedi a Nina/ })).toHaveCount(1);
  await expect(page.locator('#cat-karma')).toBeHidden();
});
