import { test, expect } from './office.mjs';

// The guide is served like any page in web/, with the server's Content-Security-Policy. A script, a handler or a
// picture that the policy blocks shows up here as a console error ("Refused to ...").
test('the platform guide opens online without errors, searches and opens a voce', async ({ page, office }) => {
  const problems = [];
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', e => problems.push(String(e)));
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.error('CSP: ' + e.violatedDirective + ' ' + e.blockedURI)));
  const res = await page.goto(office.url + '/guida.html');
  expect(res.headers()['content-security-policy']).toContain("default-src 'self'");

  await expect(page.getByText(/Aggiornato il \d+ \w+ 2026/)).toBeVisible();
  await expect.poll(() => page.locator('article.voce').count()).toBeGreaterThanOrEqual(100);
  // the first picture (the others load when scrolled to) comes from the same site
  await expect.poll(() => page.evaluate(() => { const i = document.querySelector("figure img"); return !!i && i.complete && i.naturalWidth > 0; })).toBe(true);

  const total = await page.locator('article.voce').count();
  await page.locator('#g-q').fill('terrazza');
  await expect.poll(() => page.locator('article.voce:not([hidden])').count()).toBeLessThan(total);
  expect(await page.locator('article.voce:not([hidden])').count()).toBeGreaterThan(0);

  const first = page.locator('article.voce:not([hidden])').first();
  await first.locator('button.toggle').click();
  await expect(first.locator('button.toggle')).toHaveAttribute('aria-expanded', 'true');
  expect(problems).toEqual([]);
});
