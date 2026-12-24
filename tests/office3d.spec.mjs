import { test, expect, robotNames } from './office.mjs';

const TEAM = ['Alessi', 'Davide', 'Elena', 'Giulio', 'Livia', 'Luca', 'Marta', 'Paolo', 'Sara'];

test('the lobby: the whole team plus Nina, in Milan, and Nina greets you', async ({ page, office }) => {
  await page.goto(office.url + '/');
  // Milan takes a few seconds to build in software WebGL, like the other office loads below.
  await expect.poll(() => robotNames(page), { timeout: 60_000 }).toEqual([...TEAM, 'Nina'].sort());
  await expect(page.locator('#o3d-chat .from-nina').first()).toContainText('Nina');
  await expect(page.locator('#panel .tabs [data-tab="o3d"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#o3d-team li')).toHaveCount(9);
  expect(await page.evaluate(() => uiPrefs.city)).toBe(await page.evaluate(() => O3D_CITY));
});

test('the lobby lists the services with their prices, and one click starts the talk with Nina about one', async ({ page, office }) => {
  await page.goto(office.url);
  const list = page.locator('#o3d-services');
  await expect(list).toBeVisible({ timeout: 30_000 });
  await expect(list.locator('.o3d-service')).toHaveCount(6);
  const seo = list.locator('.o3d-service', { hasText: 'SEO' }).first();
  await seo.locator('summary').click();
  await expect(seo).toContainText('350 € al mese');
  await seo.getByRole('button', { name: 'Parlane con Nina' }).click();
  await expect(page.locator('#o3d-input')).toHaveValue('Mi interessa: SEO. ');
  await expect(page.locator('#o3d-input')).toBeFocused();
});

test('the lobby shows only what a visitor needs, and says that the work is an example', async ({ page, office }) => {
  test.setTimeout(180_000);   // three loads of the building in software WebGL
  await page.goto(office.url + '/');
  await expect.poll(() => robotNames(page), { timeout: 30_000 }).toHaveLength(10);
  await expect(page.locator('#panel .tabs [role=tab]:visible')).toHaveText(['Servizi', /Squadra/, 'Vista', 'Spazi']);   // Nina's chat is in her own bubble (nina.spec.mjs)
  for (const hidden of ['#stats', '#view-plan', '#wall-btn', '#hint kbd']) await expect(page.locator(hidden).first()).toBeHidden();
  await expect(page.locator('.o3d-example')).toBeVisible();
  await expect(page.locator('.o3d-example')).toHaveText('Attività d’esempio');
  // The team's tasks are called examples wherever they show, and name no client and no paperwork.
  const chores = await page.evaluate(() => JSON.stringify(O3D_CHORES));
  expect(chores).not.toMatch(/client|fattur|crm|pasticc|€/i);
  await expect.poll(() => page.evaluate(() => agents.filter(a => /^Esempio: /.test(a.activity || '') || (a.log || []).some(l => /Esempio: /.test(JSON.stringify(l)))).length), { timeout: 30_000 }).toBeGreaterThan(0);
  // With the keyboard: the arrows skip the hidden diary. Vista has the light, the city and its views, and no robot creator.
  await page.getByRole('tab', { name: /Squadra/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Vista' })).toHaveAttribute('aria-selected', 'true');
  for (const kept of ['#themes', '#cities', '#milan-duomo']) await expect(page.locator(kept)).toBeVisible();
  for (const hidden of ['#cust-agents', '#opt-labels', '#opt-sound']) await expect(page.locator(hidden)).toBeHidden();
  expect(await page.evaluate(() => document.querySelectorAll('#cust-agents .av img').length)).toBe(0);   // and draws no portraits for it
  // Back after a while: the bell does not list example work as something that was missed.
  expect(await page.evaluate(() => {
    o3dLocal(o3d.team.members[0], 'UserPromptSubmit', 'thinking', 'Prova', { prompt: 'Prova' }); o3dLocal(o3d.team.members[0], 'Stop', 'done', 'Finito');
    missedSince = 1; missedUntil = serverNow() + 60_000; const lines = recapLines(missedSince, missedUntil).length; refreshMissed();
    return { lines: lines > 0, bell: !bellEl.hidden };
  })).toEqual({ lines: true, bell: false });
  // A client's office and the demo keep every tool.
  await page.goto((await office.newOffice()).url);
  await expect.poll(() => robotNames(page), { timeout: 30_000 }).toHaveLength(9);
  await expect(page.locator('#panel .tabs [role=tab]:visible')).toHaveText(['Progetto', /Squadra/, 'Diario', 'Personalizza', 'Spazi']);
  for (const kept of ['#stats', '#view-plan', '#wall-btn']) await expect(page.locator(kept)).toBeVisible();
  await expect(page.locator('.o3d-example')).toBeHidden();
  await page.goto(office.url + '/?demo');
  await expect(page.getByRole('tab', { name: 'Diario' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('tab', { name: 'Personalizza' })).toBeVisible();
  await expect(page.locator('#wall-btn')).toBeVisible();
  await expect(page.locator('.o3d-example')).toBeHidden();
});

test('new robot models can be selected in a client office and the choice survives a reload', async ({ page, office }, testInfo) => {
  await page.goto((await office.newOffice()).url);
  const robot = page.locator('#cust-agents details').filter({ has: page.getByText('Marta', { exact: true }) });
  const openModels = async () => {
    // Keep the 3D scene still while testing the controls and inspecting the live rig.
    await page.evaluate(() => renderer.setAnimationLoop(null));
    await expect(page.locator('#cust-agents details')).toHaveCount(9, { timeout: 30_000 });
    await page.getByRole('tab', { name: 'Personalizza' }).click();
    await robot.locator('summary').click();
  };
  await openModels();
  const screenSize = () => page.evaluate(() => {
    const a = window.agentOffice.agents.find(agent => agent.name === 'Marta');
    const screen = a.head.children.find(part => part.material?.map === a.faceTex);
    return [screen.geometry.parameters.width, screen.geometry.parameters.height];
  });
  const screens = [await screenSize()];
  for (const name of ['Orbita', 'Prisma', 'Modulo', 'Rocca']) {
    const choice = robot.getByRole('button', { name, exact: true });
    await choice.click();
    await expect(choice).toHaveAttribute('aria-pressed', 'true');
    screens.push(await screenSize());
  }
  expect(new Set(screens.map(size => size.join(','))).size).toBe(5);
  const trackStats = await page.evaluate(() => {
    const a = window.agentOffice.agents.find(agent => agent.name === 'Marta');
    a.path = [new THREE.Vector2(a.g.position.x, a.g.position.z + 1)];
    a.g.visible = true;
    a.floor = curFloor;
    a.yaw = a.yawT = 0;
    const screen = a.head.children.find(part => part.material?.map === a.faceTex);
    const bezel = a.head.children.find(part => part.material === JOINT);
    bezel.geometry.computeBoundingBox();
    const screenVisible = screen.position.z > bezel.position.z + bezel.geometry.boundingBox.max.z;
    const instanceCount = a.tracks.links.count;
    const version = a.tracks.links.instanceMatrix.version;
    updateAgent(a, .04, .04);
    const advanced = a.tracks.links.instanceMatrix.version > version;
    a.path = []; a.spot = null;
    const stoppedAt = a.tracks.links.instanceMatrix.version;
    updateAgent(a, .04, .04);
    renderer.render(scene, camera);
    return { instanceCount, screenVisible, advanced, stopped: a.tracks.links.instanceMatrix.version === stoppedAt };
  });
  expect(trackStats).toEqual({ instanceCount: 32, screenVisible: true, advanced: true, stopped: true });
  await page.screenshot({path: testInfo.outputPath('rocca-after.png')});
  await page.reload();
  await openModels();
  await expect(robot.getByRole('button', { name: 'Rocca', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await screenSize()).toEqual(screens.at(-1));
});

test('talking to Nina ends with a link to your own office, which shows your project', async ({ page, office }) => {
  test.setTimeout(240_000);   // two full office loads with the Milan city, in software WebGL
  await page.goto(office.url + '/');
  await expect(page.locator('#o3d-chat .from-nina')).toHaveCount(1);
  office.model.queue.push({ content: 'Che bello! Qual è la tua **email**?\n- così ti mando il link' });
  await page.fill('#o3d-input', 'Mi serve un e-commerce per la mia pasticceria');
  // Software WebGL in tests redraws slowly, so Playwright's "stable" check on the button can starve: submit as a person would with Enter.
  await page.press('#o3d-input', 'Enter');
  await expect(page.locator('#o3d-chat .from-me')).toHaveText('Mi serve un e-commerce per la mia pasticceria');
  const second = page.locator('#o3d-chat .from-nina').nth(1);
  await expect(second.locator('b')).toHaveText('email');           // a little Markdown is rendered…
  await expect(second.locator('li')).toHaveText('così ti mando il link');
  const brief = { nome: 'Marco', azienda: 'Pasticceria Bianchi', email: 'marco@example.com', progetto: 'E-commerce Bianchi', descrizione: 'Negozio online per i panettoni', servizi: ['e-commerce'] };
  office.model.queue.push({ content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'salva_brief', arguments: JSON.stringify(brief) } }] });
  office.model.queue.push({ content: 'Fatto, Marco! Ecco il tuo ufficio. <script>alert(1)</script>' });
  await page.fill('#o3d-input', 'marco@example.com, confermo');
  await page.press('#o3d-input', 'Enter');
  const open = page.locator('#o3d-chat .o3d-open');
  await expect(open).toBeVisible();
  await expect(page.locator('#o3d-chat .from-nina').last()).toContainText('<script>');   // …but never HTML
  await expect(page.locator('#o3d-input')).toBeDisabled();
  // The model got Nina's instructions and the brief tool.
  expect(office.model.calls[0].messages[0].role).toBe('system');
  expect(office.model.calls[0].tools[0].function.name).toBe('salva_brief');

  await open.evaluate(a => a.click());                               // same reason as Enter above
  await expect(page).toHaveURL(/\/s\/[A-Za-z0-9_-]{22}$/);          // the key left the address bar
  await expect.poll(() => robotNames(page), { timeout: 60_000 }).toEqual(TEAM);
  await expect(page.locator('#o3d-project .o3d-title')).toHaveText('E-commerce Bianchi');
  await expect(page.locator('#o3d-project')).not.toContainText('marco@example.com');
  await expect(page).toHaveTitle(/E-commerce Bianchi/);
});

test('the orchestrator moves the team: a prompt, a tool, a helper, a finished job', async ({ page, office }) => {
  const o = await office.newOffice('Gestionale Rossi');
  await page.goto(o.url);
  await expect.poll(() => robotNames(page), { timeout: 60_000 }).toEqual(TEAM);
  const state = name => page.evaluate(n => { const a = window.agentOffice.agents.find(x => x.name === n && x.kind === 'main'); return a && [a.state, a.activity]; }, name);
  expect((await state('Giulio'))[0]).toBe('working');               // Giulio starts on the quote
  await office.hook(o, { hook_event_name: 'UserPromptSubmit', session_id: 'sara', prompt: 'Analisi dei concorrenti' });
  await expect.poll(() => state('Sara')).toEqual(['thinking', 'Analisi dei concorrenti']);
  await office.hook(o, { hook_event_name: 'PreToolUse', session_id: 'luca', tool_name: 'Task', tool_input: { subagent_type: 'ricerca', description: 'Cerca un tema' } });
  await office.hook(o, { hook_event_name: 'SubagentStart', session_id: 'luca', agent_id: 'h1', agent_type: 'ricerca' });
  await expect.poll(() => page.evaluate(() => window.agentOffice.agents.filter(a => a.kind === 'sub' && !a.gone).map(a => [a.parent.name, a.name]))).toEqual([['Luca', 'Cerca un tema']]);
  await office.hook(o, { hook_event_name: 'Stop', session_id: 'giulio', office_activity: 'Preventivo inviato' });
  await expect.poll(() => state('Giulio')).toEqual(['done', 'Preventivo inviato']);
  // Click a robot: its card says who it is and what it does.
  await page.evaluate(() => select(window.agentOffice.agents.find(a => a.name === 'Sara'), false));
  await expect(page.locator('#d-name')).toHaveText('Sara');
  await expect(page.locator('#d-sub')).toContainText('Marketing');
});

test('agents write to each other and wait for a file without asking the client for anything', async ({ page, office }) => {
  const o = await office.newOffice('Gestionale Verdi');
  await page.goto(o.url);
  await expect.poll(() => robotNames(page), { timeout: 60_000 }).toEqual(TEAM);
  const state = name => page.evaluate(n => { const a = window.agentOffice.agents.find(x => x.name === n && x.kind === 'main'); return a && [a.state, a.activity]; }, name);
  await office.hook(o, { hook_event_name: 'UserPromptSubmit', session_id: 'sara', prompt: 'Analisi dei concorrenti' });
  await office.hook(o, { hook_event_name: 'UserPromptSubmit', session_id: 'luca', prompt: 'Pagina dei prezzi' });
  await expect.poll(() => state('Luca')).toEqual(['thinking', 'Pagina dei prezzi']);
  // A note: the sender's activity names the receiver, its status stays, the feed says what it wrote. Markup stays text.
  await office.hook(o, { hook_event_name: 'CoordinationMail', session_id: 'sara', to_session: 'luca', subject: '<b>Ti passo</b> i prezzi' });
  await expect.poll(() => state('Sara')).toEqual(['thinking', 'Scrive a Luca']);
  await expect(page.locator('#feed li').first().locator('.what')).toHaveText('Scrive a Luca: <b>Ti passo</b> i prezzi');
  expect(await page.locator('#feed li b').count()).toBe(0);
  // A file held by a colleague: Luca waits for Sara, shows only the file name, and nothing asks the client to come.
  const toasts = await page.locator('#toasts .toast').count();
  await office.hook(o, { hook_event_name: 'CoordinationConflict', session_id: 'luca', file: '/home/dev/segreto/prezzi.html', holder_session: 'sara' });
  await expect.poll(() => state('Luca')).toEqual(['thinking', 'Aspetta: prezzi.html è occupato da Sara']);
  await expect(page.locator('#feed li').first().locator('.what')).not.toContainText('segreto');
  expect(await page.locator('#toasts .toast').count()).toBe(toasts);
  await expect(page.locator('#wait-count')).toBeHidden();
  // Its next tool call clears the wait, like any other state.
  await office.hook(o, { hook_event_name: 'PreToolUse', session_id: 'luca', tool_name: 'Read', tool_input: { file_path: '/x/listino.md' } });
  await expect.poll(() => state('Luca')).toEqual(['working', 'Legge /x/listino.md']);
});

test('an office without its key stays closed', async ({ page, office }) => {
  const o = await office.newOffice();
  await page.goto(`${office.url}/s/${o.id}`);
  await expect(page.locator('#o3d-project')).toContainText('privato', { timeout: 20_000 });   // after the socket is refused
  expect(await robotNames(page)).toEqual([]);
});

test('a client sees only their own office', async ({ page, office }) => {
  const a = await office.newOffice('Progetto A'), b = await office.newOffice('Progetto B');
  await page.goto(a.url);
  // Milan takes 9 to 18 s to show in software WebGL on the test machine (measured, three.js 0.128 and 0.187 alike), so the
  // default 5 s, and even 15 s, is too short. Same budget as the other tests that wait for the office.
  await expect(page.locator('#o3d-project .o3d-title')).toHaveText('Progetto A', { timeout: 60_000 });
  await office.hook(b, { hook_event_name: 'SessionStart', session_id: 'thread:extra', office_name: 'Esterno B' });
  await office.hook(a, { hook_event_name: 'SessionStart', session_id: 'thread:extra', office_name: 'Esterno A' });
  await expect.poll(() => robotNames(page), { timeout: 60_000 }).toContain('Esterno A');
  expect(await robotNames(page)).not.toContain('Esterno B');
});

/* ---------- the project tab: meeting, quote, questions, documents, payment (the routes are answered here) ---------- */
const PJ_WAIT = { timeout: 60_000 };   // Milan takes a while to build in software WebGL
const pjQuote = (extra = {}) => ({ version: 1, status: 'sent', voci: [{ descrizione: 'Sito e-commerce', importo_cents: 123456 }, { descrizione: 'Foto prodotti', importo_cents: 30000 }],
  net_cents: 153456, vat_percent: 22, vat_cents: 33760, total_cents: 187216, deposit_cents: 93608, balance_cents: 93608, tempi: '6 settimane', note: 'Hosting escluso.', valid_until: Date.UTC(2027, 0, 31, 12), ...extra });
const pjData = (extra = {}) => ({ stage: 'quote', meeting: null, quote: pjQuote(), questions: [], questionsLeft: 3, documents: [], payments: { deposit: 'none', balance: 'none' },
  canPay: { deposit: true, balance: false, online: true }, ...extra });
// Answers the project routes of one office with `s` (change s.project, s.ask, s.pay, s.docs between steps) and returns the calls it saw.
async function pjRoutes(page, id, s) {
  const calls = [], json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(new RegExp(`/api/s/${id}/(project|quote/questions|answers|pay|documents/\\d+)$`), async route => {
    const req = route.request(), url = new URL(req.url()), what = url.pathname.split(`/s/${id}/`)[1], body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ what, body });
    if (what === 'project') return json(route, 200, s.project);
    if (what === 'pay') return json(route, ...s.pay(body));
    if (what === 'quote/questions') return json(route, ...(await s.ask(body)));
    if (what === 'answers') return json(route, ...s.answer(body));
    return json(route, ...s.doc(what.split('/')[1]));
  });
  return calls;
}
const pjReload = page => page.evaluate(() => { o3d.pj.last = 0; o3dProjectLoad(); });

test('the project tab: Italian stage names, the meeting with its team, agenda and procedure', async ({ page, office }) => {
  const o = await office.newOffice('Gestionale Neri'), id = o.url.match(/\/s\/([\w-]+)/)[1];
  const s = { project: pjData({ stage: 'meeting', quote: null, canPay: { deposit: false, balance: false, online: true }, meeting: { status: 'running',
    attendees: [{ id: 'paolo', name: 'Paolo', role: 'Project manager' }, { id: 'marta', name: 'Marta', role: 'Design' }], agenda: ['Capire il catalogo', 'Scegliere i tempi'], procedure: null } }) };
  await pjRoutes(page, id, s);
  await page.goto(o.url);
  await expect(page.locator('#o3d-project .o3d-stage')).toHaveText('La squadra è in riunione', PJ_WAIT);
  await expect(page.locator('#o3d-project .o3d-people li')).toHaveText([/Paolo\s*Project manager/, /Marta\s*Design/]);
  await expect(page.locator('#o3d-project .o3d-list li')).toHaveText(['Capire il catalogo', 'Scegliere i tempi']);
  await expect(page.locator('#o3d-project')).toContainText('è in riunione');
  s.project = pjData({ stage: 'quote_draft', quote: null, meeting: { status: 'done', attendees: [{ id: 'paolo', name: 'Paolo', role: 'PM' }], agenda: [],
    procedure: { tempi: '6 settimane', fasi: [{ titolo: 'Design', responsabile: { id: 'marta', name: 'Marta' }, attivita: ['Moodboard', 'Mockup'], consegna: 'Le schermate' }] } } });
  await pjReload(page);
  await expect(page.locator('#o3d-project .o3d-phases li')).toContainText(['Design']);
  await expect(page.locator('#o3d-project .o3d-phases li')).toContainText(['Marta']);
  await expect(page.locator('#o3d-project .o3d-phases li')).toContainText(['Tu ricevi: Le schermate']);
  await expect(page.locator('#o3d-project .o3d-phases .pill')).toHaveCount(0);
  // Once the work started, each phase tells where it is.
  const phase = (titolo, stato) => ({ titolo, stato, responsabile: { id: 'marta', name: 'Marta' }, attivita: 'Bozze', consegna: '' });
  s.project = { ...s.project, stage: 'working', meeting: { ...s.project.meeting, procedure: { tempi: '', fasi: [phase('Design', 'done'), phase('Testi', 'check'), phase('Sviluppo', 'doing'), phase('Collaudo', 'todo')] } } };
  await pjReload(page);
  await expect(page.locator('#o3d-project .o3d-phases .pill')).toHaveText(['Fatta', 'Una persona controlla', 'In corso', 'Da fare']);
  expect(await page.evaluate(() => Object.values(O3D_STAGES))).toEqual(['Richiesta ricevuta', 'La squadra è in riunione', 'Preventivo in preparazione', 'Preventivo pronto',
    'Preventivo accettato', 'Acconto ricevuto', 'Lavori in corso', 'In revisione', 'Consegnato', 'Saldo ricevuto · grazie!']);
});

test('the team asks: the client answers some questions, what was typed survives a reload of the data, and the choices are listed', async ({ page, office }) => {
  const o = await office.newOffice('Sito Viola'), id = o.url.match(/\/s\/([\w-]+)/)[1], evil = '<img src=x onerror="window.__pwned=1">';
  const ask = (n, question, answer = null) => ({ id: n, question, answer });
  const s = { project: pjData({ stage: 'quote_draft', quote: null, canAnswer: true, teamQuestions: [ask(1, 'Hai già le foto?'), ask(2, 'Vuoi vendere online? ' + evil)] }), answer: () => [500, null] };
  const calls = await pjRoutes(page, id, s);
  await page.goto(o.url);
  const form = page.locator('#o3d-answers'), send = form.getByRole('button', { name: 'Manda le risposte' });
  await expect(form.locator('textarea')).toHaveCount(2, PJ_WAIT);
  await send.click();
  await expect(form.getByRole('alert')).toHaveText('Scrivi almeno una risposta.');
  await form.getByLabel('Hai già le foto?').fill('Sì, trenta');
  s.project = { ...s.project, meeting: { status: 'done', attendees: [], agenda: [], procedure: null } };
  await pjReload(page);
  await expect(page.locator('#o3d-project')).toContainText('Riunione');
  await expect(form.getByLabel('Hai già le foto?')).toHaveValue('Sì, trenta');
  await expect(form.getByLabel('Hai già le foto?')).toBeFocused();
  await send.click();
  await expect(form.getByRole('alert')).toContainText('Non sono riuscito a mandare le risposte');
  await expect(form.getByLabel('Hai già le foto?')).toHaveValue('Sì, trenta');
  s.answer = () => [200, s.project = { ...s.project, teamQuestions: [ask(1, 'Hai già le foto?', 'Sì, trenta'), s.project.teamQuestions[1]] }];
  await send.click();
  await expect(page.locator('#o3d-project .o3d-qa')).toContainText('Tu: Sì, trenta');
  await expect(form.locator('textarea')).toHaveCount(1);
  expect(calls.filter(c => c.what === 'answers').map(c => c.body)).toEqual(Array(2).fill({ answers: [{ id: 1, text: 'Sì, trenta' }] }));
  // With the quote come the choices of the team, as text.
  s.project = pjData({ canAnswer: true, teamQuestions: [], decisions: ['Una pagina sola: più facile da aggiornare. ' + evil], meeting: s.project.meeting });
  await pjReload(page);
  await expect(page.locator('#o3d-project')).toContainText('Che cosa abbiamo scelto');
  await expect(page.locator('#o3d-project .o3d-list')).toContainText('Una pagina sola');
  await expect(form).toHaveCount(0);
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
});

test('the quote shows amounts in euro and pays the deposit; without Stripe it says we will write', async ({ page, office }) => {
  const o = await office.newOffice('Sito Gialli'), id = o.url.match(/\/s\/([\w-]+)/)[1];
  const s = { project: pjData(), pay: () => [200, { url: office.url + '/pagamento-finto' }] };
  const calls = await pjRoutes(page, id, s);
  await page.route('**/pagamento-finto', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>Stripe</p>' }));
  await page.goto(o.url);
  const quote = page.locator('#o3d-project .o3d-block', { hasText: 'Preventivo' }).first();
  await expect(quote).toContainText('1.234,56', PJ_WAIT);
  await expect(quote).toContainText(/Totale\s*1\.872,16/);
  await expect(quote).toContainText(/Acconto \(50%\)\s*936,08/);
  await expect(quote).toContainText('IVA 22%');
  await expect(quote).toContainText('6 settimane');
  await expect(quote).toContainText('Valido fino al 31 gennaio 2027');
  await page.getByRole('button', { name: /Accetta e paga l'acconto/ }).click();
  await expect(page).toHaveURL(/pagamento-finto$/);
  expect(calls.find(c => c.what === 'pay').body).toEqual({ kind: 'deposit' });
  // Without Stripe: no button, one calm sentence.
  s.project = pjData({ canPay: { deposit: true, balance: false, online: false } });
  await page.goto(o.url);
  await expect(page.locator('#o3d-project')).toContainText('ti scriviamo noi', PJ_WAIT);
  await expect(page.getByRole('button', { name: /paga/i })).toHaveCount(0);
});

test('a client asks Giulio a question: waiting state, the answer, the server error as it is', async ({ page, office }) => {
  const o = await office.newOffice('Sito Verdi'), id = o.url.match(/\/s\/([\w-]+)/)[1];
  let release; const gate = new Promise(r => { release = r; });
  let n = 0;
  const s = { project: pjData({ questionsLeft: 2 }), ask: async body => {
    if (++n === 1) return [429, { error: 'Hai fatto troppe domande: aspetta un minuto.' }];
    await gate; return [201, { question: body.text, answer: 'Il prezzo non cambia.', at: Date.now(), questionsLeft: 1 }];
  } };
  const calls = await pjRoutes(page, id, s);
  await page.goto(o.url);
  const box = page.locator('#o3d-qtext');
  await expect(page.locator('#o3d-project')).toContainText('Ti restano 2 domande', PJ_WAIT);
  await box.fill('Posso pagare in due volte?');
  await page.getByRole('button', { name: 'Chiedi a Giulio' }).click();
  await expect(page.locator('#o3d-project .o3d-err')).toHaveText('Hai fatto troppe domande: aspetta un minuto.');
  await expect(box).toHaveValue('Posso pagare in due volte?');   // what they typed is kept
  await page.getByRole('button', { name: 'Chiedi a Giulio' }).click();
  await expect(page.locator('#o3d-project .o3d-wait')).toContainText('Giulio sta scrivendo');
  await expect(box).toBeDisabled();
  release();
  await expect(page.locator('#o3d-project .o3d-qa')).toContainText('Il prezzo non cambia.');
  await expect(page.locator('#o3d-project')).toContainText('Ti resta 1 domanda');
  await expect(box).toHaveValue('');
  expect(calls.filter(c => c.what === 'quote/questions').map(c => c.body)).toEqual([{ text: 'Posso pagare in due volte?' }, { text: 'Posso pagare in due volte?' }]);
});

test('a document opens as plain text with its line breaks and closes with Esc', async ({ page, office }) => {
  const o = await office.newOffice('Sito Blu'), id = o.url.match(/\/s\/([\w-]+)/)[1];
  const s = { project: pjData({ stage: 'working', payments: { deposit: 'paid', balance: 'none' }, documents: [{ n: 1, title: 'Piano grafico', member: { id: 'marta', name: 'Marta' }, at: 1 }] }),
    doc: n => n === '1' ? [200, { n: 1, title: 'Piano grafico', body: 'Prima riga\nSeconda <b>riga</b>', member: { id: 'marta', name: 'Marta' }, at: 1 }] : [404, { error: 'Documento non trovato.' }] };
  s.project.documentsWaiting = 2;
  await pjRoutes(page, id, s);
  await page.goto(o.url);
  await expect(page.locator('#o3d-project')).toContainText('2 documenti sono scritti: una persona li controlla prima di mostrarteli.', PJ_WAIT);
  await page.getByRole('button', { name: /Piano grafico/ }).click({ timeout: 60_000 });
  const body = page.locator('#o3d-doc .o3d-doc-body');
  await expect(body).toHaveText('Prima riga\nSeconda <b>riga</b>');
  expect(await body.evaluate(el => getComputedStyle(el).whiteSpace)).toBe('pre-wrap');
  expect(await page.locator('#o3d-doc b').count()).toBe(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#o3d-doc')).toBeHidden();
  // Only drafts so far: the count alone, with nothing to open.
  s.project = { ...s.project, documents: [], documentsWaiting: 1 };
  await pjReload(page);
  await expect(page.locator('#o3d-project')).toContainText('Un documento è scritto: una persona lo controlla prima di mostrartelo.');
  await expect(page.locator('#o3d-project .o3d-docbtn')).toHaveCount(0);
});

test('text written by a model is shown as text, never as markup', async ({ page, office }) => {
  const o = await office.newOffice('Sito Rossi'), id = o.url.match(/\/s\/([\w-]+)/)[1], evil = '<img src=x onerror="window.pwned=1">';
  const s = { project: pjData({ quote: pjQuote({ note: evil, tempi: evil, voci: [{ descrizione: evil, importo_cents: 10000 }] }), questions: [{ question: evil, answer: evil, at: 1 }],
    meeting: { status: 'done', attendees: [], agenda: [evil], procedure: null } }) };
  await pjRoutes(page, id, s);
  await page.goto(o.url);
  await expect(page.locator('#o3d-project .o3d-qa')).toContainText(evil, PJ_WAIT);
  await expect(page.locator('#o3d-project .o3d-list li')).toHaveText(evil);
  expect(await page.locator('#o3d-project img').count()).toBe(0);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
});

test('back from Stripe: a thank-you or a neutral toast, the address is cleaned, the project is read again', async ({ page, office }) => {
  const o = await office.newOffice('Sito Oro'), id = o.url.match(/\/s\/([\w-]+)/)[1];
  const s = { project: pjData() };
  const calls = await pjRoutes(page, id, s);
  const back = v => { const u = new URL(o.url); u.searchParams.set('pagato', v); return u.toString(); };
  await page.goto(back('1'));
  await expect(page.locator('#toasts .toast')).toContainText('Stiamo registrando il pagamento', PJ_WAIT);
  expect(page.url()).not.toContain('pagato');
  await expect.poll(() => calls.filter(c => c.what === 'project').length).toBeGreaterThan(0);
  await page.goto(back('0'));
  await expect(page.locator('#toasts .toast')).toContainText('Pagamento non completato: puoi riprovare quando vuoi', PJ_WAIT);
  expect(page.url()).not.toContain('pagato');
});

test('an expired quote has no pay button, only a calm sentence', async ({ page, office }) => {
  const o = await office.newOffice('Sito Scaduto'), id = o.url.match(/\/s\/([\w-]+)/)[1];
  await pjRoutes(page, id, { project: pjData({ quote: pjQuote({ expired: true }) }) });
  await page.goto(o.url);
  await expect(page.locator('#o3d-project')).toContainText('Questo preventivo è scaduto', PJ_WAIT);
  await expect(page.locator('#o3d-project')).toContainText('info@inkarma.it');
  expect(await page.locator('#o3d-project [data-pay]').count()).toBe(0);
});
