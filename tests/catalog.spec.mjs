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
  await expect(page.locator('#o3d-team li')).toHaveCount(8, { timeout: 15_000 });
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
  await expect(page.locator('.cat-unit', { hasText: 'LIBERA-1' })).toContainText('2.500');
  expect(catalogCalls).toBe(1);

  await page.getByRole('button', { name: /Chiedi a Nina/ }).click();
  const input = page.locator('#o3d-input');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(/LIBERA-1.*Palazzo Prova/);
  await expect(page.locator('#o3d-chat .from-me')).toHaveCount(0);   // it is not sent
  expect(catalogCalls).toBe(1);
});
