import { test, expect } from './office.mjs';
import { BODIES_OF, SAID, draft, delivered, living, meeting, openProject, pin, planned, quoted, redone, reload, who, working } from './project-data.mjs';

// The client's project page (web/js/project.js) and the lectern for the drafts (web/js/lectern.js). The server's side of
// each route is in server/pipeline.test.js; here the answers come from tests/project-data.mjs.
const PANE = '#o3d-project', LEC = '#pj-lectern';
const colors = page => page.evaluate(() => ({ ...pjUi.colors }));

test('the meeting grows one piece at a time, and a line of the quote becomes a question', async ({ page, office }) => {
  const s = { project: meeting(1) }, calls = await openProject(page, await office.newOffice('Laboratorio Neri'), s);
  const model = page.locator(`${PANE} .pj-model > g`), call = page.locator(`${PANE} .pj-call`);
  await expect(model).toHaveCount(3);
  await expect(page.locator(PANE)).toContainText('Non devi fare nulla');
  await expect(call).toHaveCount(0);
  s.project = meeting(3); await reload(page);
  await expect(model).toHaveCount(8);
  await expect(page.locator(`${PANE} .pj-model .pj-drop`)).toHaveCount(5);                // only the new ones drop
  await expect(page.locator(`${PANE} .o3d-people li`).first()).toContainText(SAID[0].attivita.join(' · '));
  expect(Object.keys(await colors(page))).toContain('marta');

  // One thing at a time: a draft, then a question, then the quote, then the balance. Without online payment we write to the client: nothing waits for them.
  const first = d => page.evaluate(x => { const c = pjCall(x); return c && c.go; }, d), asks = [{ id: 4, question: 'Hai già un dominio?', answer: null, member: who('luca'), at: 1, answered_at: null }];
  expect(await first(living({ teamQuestions: asks, canAnswer: true }))).toBe('Apri la bozza');
  expect(await first(quoted({ teamQuestions: asks, canAnswer: true }))).toBe('Rispondi');
  expect(await first(delivered())).toBe('Vai al saldo');
  expect(await first(delivered({ canPay: { deposit: false, balance: true, online: false } }))).toBe(null);
  // A question of the team comes before everything else; then the quote.
  s.project = planned({ teamQuestions: [{ id: 4, question: 'Hai già un dominio?', answer: null, member: who('luca'), at: 1, answered_at: null }] }); await reload(page);
  await expect(call).toContainText('Luca ha una domanda per te');
  await call.getByRole('button').click();
  await expect(page.locator('#o3d-answer-4')).toBeFocused();
  s.project = quoted(); await reload(page);
  await expect(call).toContainText('Il preventivo è pronto');
  await expect(page).toHaveTitle(/^● /);
  const lines = page.locator(`${PANE} .o3d-lines li`);
  await lines.nth(1).getByRole('button', { name: 'Chiedi di «Lingua in più (1 pezzo)»' }).click();
  await expect(page.locator('#o3d-qtext')).toBeFocused();
  await expect(page.locator('#o3d-qtext')).toHaveValue('Su «Lingua in più (1 pezzo)»: ');
  await page.keyboard.type('quale lingua?');
  s['quote/questions'] = body => [201, { question: body.text, answer: 'L’inglese.', at: 1, questionsLeft: 9 }];
  await page.keyboard.press('Enter');
  await expect(page.locator(`${PANE} .o3d-qa`)).toContainText('Giulio: L’inglese.');
  expect(calls.find(c => c.what === 'quote/questions').body).toEqual({ text: 'Su «Lingua in più (1 pezzo)»: quale lingua?' });
  await expect(page.locator(PANE)).not.toContainText(/\bore\b/);                         // the hours stay inside
});

test('a draft on the lectern: pins on the page, a comment without a pin, then the new version beside the old one', async ({ page, office }) => {
  const s = { project: living() }, calls = await openProject(page, await office.newOffice('Laboratorio Neri'), s), lec = page.locator(LEC);
  // One thing at a time, and the draft comes first.
  await expect(page.locator(`${PANE} .pj-call`)).toHaveCount(1);
  await expect(page.locator(`${PANE} .pj-call`)).toContainText('Marta ha preparato «Pagina iniziale»');
  await expect(page.locator(`${PANE} .o3d-phases .pill`)).toHaveText(['Aspetta te', 'In corso', 'Da fare', 'Da fare']);
  await expect(page.locator(`${PANE} .pj-diary li`).first()).toContainText('Sara ha finito la scheda');
  await page.getByRole('button', { name: 'Apri la bozza' }).click();
  await expect(lec.locator('.pj-sheet iframe')).toHaveAttribute('sandbox', '');
  await expect(page.locator('.pj-measure')).toHaveCount(0);
  await expect(lec.frameLocator('.pj-sheet iframe').locator('h1')).toHaveText('Ceramica fatta a mano');

  await lec.getByRole('button', { name: 'Vorrei cambiare…' }).click();
  await lec.getByRole('button', { name: 'Manda le modifiche' }).click();
  await expect(lec.getByRole('alert')).toHaveText('Scrivi almeno una cosa da cambiare.');
  const layer = lec.locator('.pj-pins'), box = await layer.boundingBox();
  await layer.click({ position: { x: box.width * .25, y: box.height * .2 } });
  await expect(page.locator('#pj-note-0')).toBeFocused();
  await page.keyboard.type('Il pulsante si vede poco.');
  await lec.getByRole('button', { name: 'Aggiungi un commento senza punto' }).click();
  await page.keyboard.type('Aggiungi l’orario del sabato.');
  await expect(layer.locator('i')).toHaveText(['1']);
  // Closed by mistake: what was written is still there.
  await page.keyboard.press('Escape');
  await expect(lec).toBeHidden();
  await page.getByRole('button', { name: 'Apri la bozza' }).click();
  await lec.getByRole('button', { name: 'Vorrei cambiare…' }).click();
  await expect(page.locator('#pj-note-0')).toHaveValue('Il pulsante si vede poco.');
  s['drafts/11/changes'] = () => [200, s.project = living({ drafts: [draft({ status: 'changes', comments: [pin('Il pulsante si vede poco.', .25, .2)] })] })];
  await lec.getByRole('button', { name: 'Manda le modifiche' }).click();
  await expect(lec).toBeHidden();
  const { comments } = calls.find(c => c.what === 'drafts/11/changes').body;
  expect(comments.map(c => c.text)).toEqual(['Il pulsante si vede poco.', 'Aggiungi l’orario del sabato.']);
  expect(comments[0].x).toBeCloseTo(.25, 1); expect(comments[0].y).toBeCloseTo(.2, 1);
  expect(comments[1]).not.toHaveProperty('x');
  await expect(page.locator(`${PANE} .pj-call`)).toHaveCount(0);

  s.project = redone(); await reload(page);
  await expect(page.locator(`${PANE} .pj-call`)).toContainText('Marta ha rifatto «Pagina iniziale»');
  await page.getByRole('button', { name: 'Apri la bozza' }).click();
  await expect(lec.locator('.pj-lec-side')).toContainText('Ho fatto più grande il pulsante');
  await lec.getByRole('button', { name: 'Confronta con prima' }).click();
  await expect(lec.locator('.pj-sheet')).toHaveCount(2);
  await expect(lec.locator('.pj-pins').first().locator('i')).toHaveText(['1', '2']);
});

test('the client says that a draft is fine, asks who made it, and reads the delivered piece again', async ({ page, office }) => {
  const s = { project: living() }, calls = await openProject(page, await office.newOffice('Laboratorio Neri'), s), lec = page.locator(LEC);
  await page.locator('#pj-to-sara').click();
  await page.locator('#pj-talk-text').fill('Che foto servono?');
  await reload(page);
  await expect(page.locator('#pj-talk-text')).toHaveValue('Che foto servono?');            // new data does not take away what is being typed
  s.messages = body => [201, s.project = living({ chat: [{ member: who(body.to), from: 'client', text: body.text, draft: body.draft ?? null, person: false, at: Date.now() }] })];
  await page.locator('#pj-talk-form').getByRole('button').click();
  await expect(page.locator(`${PANE} .pj-thread`)).toContainText('Sara sta scrivendo…');
  await expect(page.locator('#pj-talk-text')).toHaveValue('');

  await page.getByRole('button', { name: 'Apri la bozza' }).click();
  await page.locator('#pj-lec-text').fill('Perché i corsi in alto?');
  await lec.getByRole('button', { name: 'Chiedi a Marta' }).click();
  await expect(lec.locator('.pj-thread')).toContainText('Marta sta scrivendo…');
  expect(calls.filter(c => c.what === 'messages').map(c => c.body)).toEqual([{ to: 'sara', text: 'Che foto servono?' }, { to: 'marta', text: 'Perché i corsi in alto?', draft: 11 }]);

  await lec.getByRole('button', { name: 'Va bene', exact: true }).click();
  await expect(lec.locator('.pj-lec-side')).toContainText('Va bene così?');
  expect(calls.some(c => c.what.endsWith('approve'))).toBe(false);                         // one more step before it counts
  // The draft changed in the meantime: the server says no, and the client reads why.
  s['drafts/11/approve'] = () => [409, { error: 'Questa bozza è cambiata: ricarica la pagina.' }];
  await lec.getByRole('button', { name: 'Sì, va bene' }).click();
  await expect(lec.getByRole('alert')).toContainText('Questa bozza è cambiata');
  s['drafts/11/approve'] = () => [200, s.project = working(['done', 'done', 'doing', 'todo'], { drafts: [draft({ status: 'approved', decided_at: Date.now() })] })];
  await lec.getByRole('button', { name: 'Sì, va bene' }).click();
  await expect(lec).toBeHidden();
  await expect(page.locator(PANE)).toContainText('Luca sta lavorando. Adesso non devi fare nulla.');
  await expect(page.locator(PANE)).toContainText('2 parti finite su 4');

  s.project = delivered(); await reload(page);
  await expect(page.locator(`${PANE} .pj-call`)).toContainText('Resta solo il saldo');
  await expect(page.locator('[data-pay="balance"]')).toBeVisible();
  await page.locator(`${PANE} .o3d-docbtn`).first().click();
  await expect(lec.locator('.o3d-thanks')).toContainText('Hai detto che va bene');
});

test('a hostile draft runs nothing, reaches nothing and stays in its frame', async ({ page, office }) => {
  const reached = []; await page.route(/fuori\.example|spia/, r => { reached.push(r.request().url()); return r.abort(); });
  const bad = `<!doctype html><title>x</title><style>@import url(https://fuori.example/a.css);body{height:100vh;background:url(https://fuori.example/b.png)}</style>
    <meta http-equiv="refresh" content="0;url=https://fuori.example/c"><h1>Ciao</h1><img src="/spia.png"><link rel="stylesheet" href="/spia.css"><img src="https://fuori.example/d.png" onerror="parent.document.title='preso'"><script>parent.document.title='preso';fetch('https://fuori.example/e')</script>
    <iframe src="https://fuori.example/f"></iframe><form action="https://fuori.example/g"><button autofocus>Invia</button></form>`;
  const evil = '<img src=x onerror="document.title=\'preso\'">';
  const s = { project: living({ drafts: [draft({ title: evil, summary: evil }), draft({ id: 12, n: 2, kind: 'testo', title: 'Testi', member: who('sara') })], feed: [{ id: 1, from: { id: 'marta', name: evil }, to: null, kind: 'nota', text: evil, at: 1 }] }), bodies: { 11: bad, 12: evil + BODIES_OF[12] } };
  await openProject(page, await office.newOffice('Laboratorio Neri'), s);
  await page.getByRole('button', { name: 'Apri la bozza' }).click();
  const lec = page.locator(LEC);
  await expect(lec.frameLocator('.pj-sheet iframe').locator('h1')).toHaveText('Ciao');
  await expect(lec.locator('.pj-lec-side')).toContainText('<img src=x');                   // shown as text
  await page.waitForTimeout(1500);                                                       // time for the refresh and the pictures to try
  expect(reached).toEqual([]);
  await expect(page).not.toHaveTitle('preso');
  expect(await page.locator(`${PANE} img, ${LEC} .pj-lec-side img, ${LEC} .pj-lec-head img`).count()).toBe(0);
  await page.keyboard.press('Escape');
  await page.locator(`${PANE} .o3d-phases [data-draft="12"]`).click();
  await expect(lec.locator('.pj-text')).toContainText('<img src=x');
  expect(await lec.locator('.pj-text *').count()).toBe(0);
});

test('on a phone the lectern fills the screen; WhatsApp is offered only with the consent of the server', async ({ page, office }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const CONSENT = 'Sì, scrivetemi su WhatsApp per questo progetto.', view = { available: true, phone: null, consentAt: null, optedOut: false, consentText: CONSENT };
  const s = { project: living(), whatsapp: (body, method) => [200, method === 'PUT' ? { ...view, phone: '+39 333 ••• 567' } : view] };
  const calls = await openProject(page, await office.newOffice('Laboratorio Neri'), s), lec = page.locator(LEC);
  await page.evaluate(() => { document.querySelector('[data-open="notice"]').open = true; });
  await page.locator('#pj-phone').fill('333 1234567');
  await page.locator('#pj-consent').check();
  await page.locator('#pj-phone-form').getByRole('button').click();
  await expect(page.locator('[data-open="notice"]')).toContainText('+39 333 ••• 567');
  expect(calls.find(c => c.method === 'PUT').body).toEqual({ phone: '333 1234567', consent: CONSENT });

  await page.evaluate(() => document.querySelector('#o3d-project .pj-call button').click());
  await expect(lec.getByRole('button', { name: 'Telefono' })).toHaveAttribute('aria-pressed', 'true');
  await expect(lec.locator('.pj-sheet iframe')).toBeVisible();
  const fits = await page.evaluate(() => { const d = document.querySelector('#pj-lectern'), r = d.getBoundingClientRect(); return { w: r.width, over: d.scrollWidth - d.clientWidth, stage: d.querySelector('.pj-lec-stage').scrollWidth - d.querySelector('.pj-lec-stage').clientWidth }; });
  expect(fits).toEqual({ w: 390, over: 0, stage: 0 });
  await expect(lec.getByRole('button', { name: 'Va bene', exact: true })).toBeInViewport();
});
