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
