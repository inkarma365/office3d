import { test, expect } from './office.mjs';

// The welcome in the lobby: the camera goes to Nina, and her speech bubble opens next to her. In software WebGL a frame
// takes long, so these tests press keys and call element.click() where Playwright would wait for a still page.
const LONG = { timeout: 60_000 };
const box = page => page.locator('#nina-box');
const settled = page => page.waitForFunction(() => typeof ninaUi !== 'undefined' && ninaUi.agent && ninaUi.open && !ninaUi.fly && !ninaUi.wait, null, { ...LONG, polling: 100 });
const press = (page, id) => page.locator(id).evaluate(b => b.click());
// Where Nina's face is on the screen.
const face = page => page.evaluate(() => {
  camera.updateMatrixWorld(); const v = new THREE.Vector3(NINA_SPOT.x, 1.2, NINA_SPOT.z).project(camera), r = canvas.getBoundingClientRect();
  return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
});

test('the camera goes to Nina, her bubble opens next to her with the first question, and the answer goes on there', async ({ page, office }) => {
  test.setTimeout(180_000);
  await page.goto(office.url + '/');
  await expect(box(page)).toBeVisible(LONG);
  await expect(page.locator('#o3d-chat .from-nina')).toHaveCount(1);
  await expect(page.locator('.nina-ask')).toHaveText(/di cosa hai bisogno\?/i);
  await expect(page.locator('#o3d-chat')).toHaveAttribute('aria-live', 'polite');
  await expect(page.locator('#nina-say')).toContainText('Sono Nina');                 // a screen reader hears it when the bubble opens
  await settled(page);
  // She stands to the left of the bubble, inside the free part of the page, and the tail points at her.
  const at = await face(page), b = await box(page).boundingBox(), side = await page.locator('#panel').boundingBox();
  expect(at.x).toBeGreaterThan(236); expect(at.x).toBeLessThan(b.x); expect(at.y).toBeGreaterThan(64); expect(at.y).toBeLessThan(b.y + b.height);
  expect(b.x + b.width).toBeLessThanOrEqual(side.x);
  await expect(page.locator('#nina-tail')).toHaveAttribute('data-side', 'left');
  expect(await page.evaluate(() => hideTags)).toBe(true);                              // no name tags over her
  // A ready answer goes out as if it was typed; the reply takes the place of the question.
  office.model.queue.push({ content: 'Che bello! Entro quando ti serve?' });
  const chips = page.locator('.nina-chip');
  await expect(chips).toHaveCount(4);
  await chips.first().evaluate(c => c.click());
  await expect(page.locator('#o3d-chat .from-me')).toHaveText('Mi serve un sito nuovo');
  const reply = page.locator('#o3d-chat .from-nina').nth(1);
  await expect(reply).toContainText('Che bello!'); await expect(reply).toBeVisible();
  await expect(chips).toHaveText(['Entro un mese', 'Nei prossimi tre mesi', 'Non ho fretta']);
  await expect(page.locator('#o3d-typing')).toBeHidden();
  await expect(page.locator('#toasts .toast')).toHaveCount(0);
  // The first message is put away, one press brings it back.
  const first = page.locator('#o3d-chat .from-nina').first(), log = page.locator('#nina-log');
  await expect(first).toBeHidden();
  await log.press('Enter');
  await expect(first).toBeVisible(); await expect(log).toHaveAttribute('aria-expanded', 'true');
  await log.press('Enter');
  await expect(first).toBeHidden();
  // From here the wheel zooms without a jump: the camera stands nearer than the usual limit, and it only goes farther.
  const [near, closer, farther] = await page.evaluate(() => {
    const wheel = d => { canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: d, cancelable: true })); return goal.radius; };
    return [goal.radius, wheel(-20), wheel(20)];
  });
  expect(closer).toBe(near); expect(farther).toBeCloseTo(near * 1.024, 3);
});

test('"Guarda l’ufficio" and Esc fold the bubble into a pill, which tells of a new answer and opens it again', async ({ page, office }) => {
  test.setTimeout(180_000);
  await page.goto(office.url + '/');
  await settled(page);
  const pill = page.getByRole('button', { name: 'Torna a parlare con Nina' });
  await expect(pill).toBeHidden();
  await page.getByRole('button', { name: 'Guarda l’ufficio' }).press('Enter');
  await expect(box(page)).toBeHidden(); await expect(pill).toBeFocused();
  await expect.poll(() => page.evaluate(() => cam.radius > 25 && !ninaUi.fly), LONG).toBe(true);   // the camera goes back to the whole office
  expect(await page.evaluate(() => hideTags)).toBe(false);
  await pill.press('Enter');
  await expect(box(page)).toBeVisible(); await expect(page.locator('#o3d-input')).toBeFocused();
  await expect.poll(() => page.evaluate(() => cam.radius < 7 && !ninaUi.fly), LONG).toBe(true);
  // Esc folds it also from the field, and what was written stays.
  await page.locator('#o3d-input').fill('Una bozza'); await page.keyboard.press('Escape');
  await expect(box(page)).toBeHidden(); await expect(pill).toBeFocused();
  await pill.press('Enter');
  await expect(page.locator('#o3d-input')).toHaveValue('Una bozza');
  // Folded while she thinks: the pill says that the answer is there.
  let answer; const held = new Promise(r => { answer = r; });
  await page.route('**/api/onboarding/chat', async r => { await held; await r.fulfill({ json: { chatId: 'x', reply: 'Eccomi. Hai già un sito?', done: false } }); });
  await page.locator('#o3d-input').press('Enter');
  await expect(page.locator('#o3d-typing')).toBeVisible();
  await page.keyboard.press('Escape'); await expect(box(page)).toBeHidden();
  answer();
  const news = page.getByRole('button', { name: 'Nina ti ha risposto' });
  await expect(news).toBeVisible(); await expect(news).toBeFocused();                  // the answer does not take the focus away
  // Folded stays folded after a reload, with the conversation inside.
  await page.reload();
  await expect(pill).toBeVisible(LONG); await expect(box(page)).toBeHidden();
  await pill.press('Enter');
  await expect(page.locator('#o3d-chat .from-nina').last()).toContainText('Hai già un sito?');
});

for (const [what, act] of [
  ['a drag', page => page.evaluate(() => canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, bubbles: true, clientX: 600, clientY: 400 })))],
  ['the wheel', page => page.evaluate(() => canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 0, bubbles: true, cancelable: true })))],
  ['a key', page => page.keyboard.press('Shift')],
]) test(`${what} of the visitor stops the flight at once, and the chat opens all the same`, async ({ page, office }) => {
  test.setTimeout(180_000);
  // The flight starts again from the usual view and is long here, so that it is surely still going when the visitor acts.
  await page.goto(office.url + '/');
  await page.waitForFunction(() => typeof ninaUi !== 'undefined' && ninaUi.agent, null, { ...LONG, polling: 50 });
  await page.evaluate(() => { clearTimeout(ninaUi.timer); ninaUi.open = false; ninaEl.hidden = true; ninaFly(ninaHome(), 0); ninaFly(ninaPose(), 600_000); ninaUi.fly.at -= 240_000; });
  await page.waitForFunction(() => ninaUi.fly && cam.radius < 28, null, { ...LONG, polling: 50 });
  expect(await page.evaluate(() => ninaUi.open)).toBe(false);
  await act(page);
  const [stopped, radius] = await page.evaluate(() => [!ninaUi.fly, cam.radius]);
  expect(stopped).toBe(true); expect(radius).toBeGreaterThan(7);
  await expect(box(page)).toBeVisible();
  await page.evaluate(() => agentOffice.advance(1));
  expect(await page.evaluate(() => cam.radius)).toBeCloseTo(radius, 1);                // and the camera stays there
});

test('with reduced motion there is no flight: the first picture is already Nina', async ({ page, office }) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(office.url + '/');
  await expect(box(page)).toBeVisible(LONG);
  expect(await page.evaluate(() => ({ fly: ninaUi.fly, wait: ninaUi.wait, near: Math.abs(cam.radius - NINA_VIEW.radius) < .01, motion: getComputedStyle(ninaBox).animationName })))
    .toEqual({ fly: null, wait: null, near: true, motion: 'none' });
  await press(page, '#nina-fold');
  expect(await page.evaluate(() => cam.radius)).toBeGreaterThan(25);
});

test('on a phone the bubble is a sheet above the tabs, with Nina in view, and it stands on the keyboard', async ({ page, office }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(office.url + '/');
  await settled(page);
  const b = await box(page).boundingBox(), tabs = await page.locator('#panel').boundingBox(), at = await face(page);
  expect([b.x, b.width]).toEqual([0, 390]); expect(b.y + b.height).toBeLessThanOrEqual(tabs.y + 1);
  expect(at.y).toBeGreaterThan(60); expect(at.y).toBeLessThan(b.y);
  for (const part of ['#o3d-input', '#o3d-send', '#nina-fold', '#o3d-ai']) await expect(page.locator(part)).toBeInViewport({ ratio: 1 });
  expect(await page.locator('#o3d-input').evaluate(i => parseFloat(getComputedStyle(i).fontSize))).toBeGreaterThanOrEqual(16);   // or iOS zooms the page
  // The keyboard takes the lower 340 pixels: only the visual viewport gets smaller.
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 504 }); visualViewport.dispatchEvent(new Event('resize'));
  });
  const field = await page.locator('#o3d-input').boundingBox();
  expect(field.y).toBeGreaterThan(0); expect(field.y + field.height).toBeLessThanOrEqual(504);
  await page.evaluate(() => { delete visualViewport.height; visualViewport.dispatchEvent(new Event('resize')); });
  // The prices are one press away, and the tabs fold the sheet into the pill.
  await page.locator('#nina-services').press('Enter');
  await expect(box(page)).toBeHidden(); await expect(page.locator('#o3d-services')).toBeVisible();
  await page.locator('#nina-pill').press('Enter');
  await expect(box(page)).toBeVisible(); await expect(page.locator('#o3d-services')).toBeHidden();
  await page.locator('#panel [data-tab="agents"]').press('Enter');
  await expect(page.locator('#roster')).toBeVisible(); await expect(box(page)).toBeHidden();
});

test('without WebGL the page still opens, and Nina answers from a sheet', async ({ page, office }) => {
  await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = (real => function (kind, ...rest) { return /webgl/.test(kind) ? null : real.call(this, kind, ...rest); })(HTMLCanvasElement.prototype.getContext); });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(office.url + '/');
  await expect(box(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.no-3d')).toContainText('non riesce a mostrare l’ufficio in 3D');
  await expect(page.locator('#nina')).toHaveClass(/sheet/);
  office.model.queue.push({ content: 'Perfetto, partiamo.' });
  await page.fill('#o3d-input', 'Mi serve un sito'); await page.press('#o3d-input', 'Enter');
  await expect(page.locator('#o3d-chat .from-nina').last()).toHaveText('Perfetto, partiamo.');
  expect(errors).toEqual([]);
});

test('a client’s own office and the demo have no welcome', async ({ page, office }) => {
  test.setTimeout(180_000);
  await page.goto((await office.newOffice()).url);
  await expect(page.locator('#o3d-project .o3d-title')).toBeVisible(LONG);
  expect(await page.evaluate(() => [ninaUi.agent, ninaUi.open, cam.radius > 20])).toEqual([null, false, true]);
  await expect(page.locator('#nina')).toBeHidden(); await expect(page.locator('#nina-pill')).toBeHidden();
  await page.goto(office.url + '/?demo');
  await page.waitForFunction(() => typeof agents !== 'undefined' && agents.length > 3, null, LONG);
  await expect(page.locator('#nina')).toBeHidden(); await expect(page.locator('#nina-pill')).toBeHidden();
});
