import { test, expect } from './office.mjs';

process.env.ADMIN_PASSWORD = 'e2e-password';
const bearer = { Authorization: 'Bearer e2e-admin' };
const requests = async office => (await office.api('GET', '/api/admin/contacts', null, bearer)).body.requests;
// The 3D scene redraws slowly in software WebGL and starves the page: these tests are about the panel, so it stands still.
const still = page => page.evaluate(() => renderer.setAnimationLoop(null));

test('Nina says she is an AI; with the keyboard a visitor writes to a person, on a phone', async ({ page, office }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(office.url + '/');
  await expect(page.locator('#o3d-chat .from-nina').first()).toContainText('assistente AI', { timeout: 60_000 });
  await still(page);
  await expect(page.locator('#o3d-ai')).toHaveText('Nina è un’assistente AI. Una persona di inKarma controlla ogni preventivo prima dell’invio.');
  await expect(page.locator('.o3d-privacy', { hasText: 'servizio esterno di intelligenza artificiale' })).toHaveCount(1);
  const open = page.locator('.o3d-foot [data-human]:visible');
  await expect(open).toBeInViewport({ ratio: 1 });
  await open.focus(); await page.keyboard.press('Enter');
  const dlg = page.getByRole('dialog', { name: 'Parla con una persona' });
  await expect(dlg).toBeVisible();
  const box = await dlg.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390); expect(box.y + box.height).toBeLessThanOrEqual(844);
  await expect(dlg.getByLabel('Nome')).toBeFocused();
  // No contact: the form says so, marks the field and keeps what was typed, also after Esc.
  await page.keyboard.type('Anna'); await page.keyboard.press('Enter');
  await expect(dlg.getByRole('alert')).toContainText('email o un numero di telefono');
  await expect(dlg.getByLabel('Email')).toBeFocused();
  await expect(dlg.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden(); await expect(open).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dlg.getByLabel('Nome')).toHaveValue('Anna');
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
  await page.keyboard.type('+39 02 1234567'); await page.keyboard.press('Tab');
  await page.keyboard.type('Vorrei parlare con voi'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
  await expect(dlg.getByRole('button', { name: 'Invia' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Abbiamo ricevuto il messaggio' })).toBeFocused();
  await page.getByRole('button', { name: 'Chiudi', exact: true }).press('Enter');
  await expect(page.locator('#human-dlg')).toBeHidden();
  const [r] = await requests(office);
  expect([r.name, r.email, r.phone, r.message, r.office]).toEqual(['Anna', null, '+39 02 1234567', 'Vorrei parlare con voi', null]);
  expect(office.model.calls).toHaveLength(0);                        // nothing of this went to the model
});

test('when quotes leave without a person the page does not promise one; when Nina cannot answer she offers the form', async ({ page, office }) => {
  test.setTimeout(180_000);
  expect((await office.api('PUT', '/api/admin/settings', { quote_auto_send: true }, bearer)).status).toBe(200);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(office.url + '/');
  await expect(page.locator('#o3d-chat .from-nina').first()).toContainText('assistente AI', { timeout: 60_000 });
  await still(page);
  await expect(page.locator('#o3d-ai')).toHaveText(/^Nina è un’assistente AI\.\s*(Una persona.*)?$/);
  await expect(page.locator('#o3d-checks')).toBeHidden();
  await expect(page.locator('#o3d-chat .from-nina').first()).not.toContainText('persona');
  // The server refuses the turn, as it does for a model error or a limit.
  await page.route('**/api/onboarding/chat', r => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"Nina ha avuto un intoppo."}' }));
  await page.fill('#o3d-input', 'Mi serve un sito'); await page.press('#o3d-input', 'Enter');
  const bubble = page.locator('#o3d-chat .from-error');
  await expect(bubble).toContainText('Nina ha avuto un intoppo.');
  // On a phone too the message stays above the foot of the panel, which is always in view.
  await expect.poll(async () => {
    const m = await bubble.boundingBox(), f = await page.locator('.o3d-chat-wrap .o3d-foot').boundingBox();
    return m.y + m.height <= f.y + 1;
  }).toBe(true);
  await bubble.getByRole('button', { name: 'Parla con una persona' }).press('Enter');
  await expect(page.locator('#human-message')).toHaveValue('Mi serve un sito');   // what Nina did not read is not lost
});

test('a client writes from the Progetto tab, and the owner closes and reopens the request in /admin', async ({ page, office }) => {
  test.setTimeout(180_000);
  const o = await office.newOffice('Sito <b>Bianchi</b>');
  await page.goto(o.url);
  await expect(page.locator('#o3d-project .o3d-title')).toHaveText('Sito <b>Bianchi</b>', { timeout: 60_000 });
  await still(page);
  await page.locator('#o3d-human [data-human]').press('Enter');
  await expect(page.locator('#human-name')).toHaveCount(0);          // the server knows who is writing
  await expect(page.locator('#human-email')).toHaveCount(0);
  await page.fill('#human-message', 'Mi richiamate? <img src=x onerror=alert(1)>');
  await page.locator('#human-dlg [type=submit]').press('Enter');
  await expect(page.getByRole('heading', { name: 'Abbiamo ricevuto il messaggio' })).toBeVisible();

  await page.goto(office.url + '/admin');
  await page.getByLabel('Password').fill('e2e-password');
  await page.getByRole('button', { name: 'Entra' }).click();
  await page.getByRole('tab', { name: 'Richieste' }).click();
  const card = page.locator('[data-contact]');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Marco'); await expect(card).toContainText('marco@example.com');
  await expect(card).toContainText('<img src=x onerror=alert(1)>'); await expect(card.locator('img')).toHaveCount(0);
  await card.getByRole('button', { name: 'Fatto' }).click();
  await expect(card.locator('.pill')).toHaveText('Fatta'); await expect(page.locator('#a-contacts [role=status]')).toHaveText('Tutte le richieste sono fatte.');
  await card.getByRole('button', { name: 'Riapri' }).click();
  await expect(card.locator('.pill')).toHaveText('Da fare');
  await card.getByRole('button', { name: 'Sito <b>Bianchi</b>' }).click();
  await expect(page.locator('#a-offices')).toBeVisible();
  await expect(page.locator('#a-detail')).toContainText('Un e-commerce per vendere panettoni online');
});

test('an office opened without its link has no form to send', async ({ page, office }) => {
  const o = await office.newOffice();
  await page.goto(`${office.url}/s/${o.id}`);
  await expect(page.locator('#o3d-project')).toContainText('Questo ufficio è privato', { timeout: 60_000 });
  await expect(page.locator('#o3d-human')).toBeHidden();
});
