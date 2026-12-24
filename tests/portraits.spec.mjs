import { test, expect, robotNames } from './office.mjs';

test('the creator draws no portraits while hidden, then the right one for each robot, and a robot that leaves drops its own', async ({ page, office }) => {
  await page.goto((await office.newOffice()).url);                    // the lobby has no creator
  await expect.poll(() => robotNames(page), { timeout: 30_000 }).toHaveLength(9);
  await page.evaluate(() => { window.__shots = 0; const was = faceShot; faceShot = (...args) => { window.__shots++; return was(...args); }; });
  // The creator is not on screen: rebuilding it must not draw anything.
  expect(await page.evaluate(() => { window.__shots = 0; buildCustomize(); return window.__shots; })).toBe(0);
  await page.getByRole('tab', { name: 'Personalizza' }).click();
  await expect(page.locator('#cust-agents summary .av img')).toHaveCount(9);
  // Each picture is its own robot's, with its current look.
  const wrong = await page.evaluate(() => [...document.querySelectorAll('#cust-agents details')].filter(d => {
    const a = agents.find(x => x.id === d.dataset.id); return !a || d.querySelector('summary .av img').getAttribute('src') !== faceShot(a);
  }).length);
  expect(wrong).toBe(0);
  // A new look is never shown with the old picture.
  const changed = await page.evaluate(() => { const a = agents.find(x => x.kind === 'main'), old = faceShot(a); setAgentLook(a, { accessories: a.look.accessories.includes('beanie') ? [] : ['beanie'] }); return old !== faceShot(a); });
  expect(changed).toBe(true);
  // A robot that leaves takes its pictures with it.
  const left = await page.evaluate(() => { const a = agents.find(x => x.kind === 'main'); faceShot(a); const had = [...faceCache.keys()].some(k => k.startsWith(a.id + '|')); removeAgent(a); return [had, [...faceCache.keys()].some(k => k.startsWith(a.id + '|'))]; });
  expect(left).toEqual([true, false]);
});
