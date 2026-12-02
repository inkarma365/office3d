import { test, expect, robotNames } from './office.mjs';

const TEAM = ['Alessi', 'Davide', 'Elena', 'Giulio', 'Luca', 'Marta', 'Paolo', 'Sara'];

test('the lobby: the whole team plus Nina, in Milan, and Nina greets you', async ({ page, office }) => {
  await page.goto(office.url + '/');
  // Milan takes a few seconds to build in software WebGL, like the other office loads below.
  await expect.poll(() => robotNames(page), { timeout: 15_000 }).toEqual([...TEAM, 'Nina'].sort());
  await expect(page.locator('#o3d-chat .from-nina').first()).toContainText('Nina');
  await expect(page.locator('#panel .tabs [data-tab="o3d"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#o3d-team li')).toHaveCount(8);
  expect(await page.evaluate(() => uiPrefs.city)).toBe(await page.evaluate(() => O3D_CITY));
});

test('new robot models can be selected in the lobby and the choice survives a reload', async ({ page, office }) => {
  await page.goto(office.url);
  const nina = page.locator('#cust-agents details').filter({ has: page.getByText('Nina', { exact: true }) });
  const openModels = async () => {
    // Keep the 3D scene still while testing the controls and inspecting the live rig.
    await page.evaluate(() => renderer.setAnimationLoop(null));
    await expect(page.locator('#o3d-team li')).toHaveCount(8, { timeout: 15_000 });
    await page.getByRole('tab', { name: 'Personalizza' }).click();
    await nina.locator('summary').click();
  };
  await openModels();
  const screenSize = () => page.evaluate(() => {
    const a = window.agentOffice.agents.find(agent => agent.name === 'Nina');
    const screen = a.head.children.find(part => part.material?.map === a.faceTex);
    return [screen.geometry.parameters.width, screen.geometry.parameters.height];
  });
  const screens = [await screenSize()];
  for (const name of ['Orbita', 'Prisma', 'Modulo']) {
    const choice = nina.getByRole('button', { name, exact: true });
    await choice.click();
    await expect(choice).toHaveAttribute('aria-pressed', 'true');
    screens.push(await screenSize());
  }
  expect(new Set(screens.map(size => size.join(','))).size).toBe(4);
  await page.reload();
  await openModels();
  await expect(nina.getByRole('button', { name: 'Modulo', exact: true })).toHaveAttribute('aria-pressed', 'true');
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
  await expect.poll(() => robotNames(page), { timeout: 15_000 }).toEqual(TEAM);
  await expect(page.locator('#o3d-project .o3d-title')).toHaveText('E-commerce Bianchi');
  await expect(page.locator('#o3d-project')).not.toContainText('marco@example.com');
  await expect(page).toHaveTitle(/E-commerce Bianchi/);
});

test('the orchestrator moves the team: a prompt, a tool, a helper, a finished job', async ({ page, office }) => {
  const o = await office.newOffice('Gestionale Rossi');
  await page.goto(o.url);
  await expect.poll(() => robotNames(page), { timeout: 15_000 }).toEqual(TEAM);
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
  await expect.poll(() => robotNames(page), { timeout: 15_000 }).toEqual(TEAM);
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
  await expect.poll(() => robotNames(page), { timeout: 15_000 }).toContain('Esterno A');
  expect(await robotNames(page)).not.toContain('Esterno B');
});
