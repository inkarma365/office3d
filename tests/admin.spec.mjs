import { test, expect } from './office.mjs';

// The test server reads the password from the environment of this worker (office.mjs passes process.env on).
process.env.ADMIN_PASSWORD = 'e2e-password';
const bearer = { Authorization: 'Bearer e2e-admin' };

// The page opens on «Oggi»; most tests work on the offices.
async function login(page, office, { password = 'e2e-password', tab = 'Uffici' } = {}) {
  await page.goto(office.url + '/admin');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Entra' }).click();
  if (tab) await page.getByRole('tab', { name: tab }).click();
}

// The shape of "Contratti precisi" in docs/design/2026-12-03-nina-preventivi.md, for the routes of packages B and C.
const detail = (id, over = {}) => ({
  session: { id, created_at: 1796000000000, client_name: 'Marco', company: 'Bianchi', email: 'marco@example.com', project: 'Sito Bianchi', stage: 'quote_draft', brief: { progetto: 'Sito Bianchi', descrizione: 'Un e-commerce' } },
  meeting: { status: 'done', error: null, attendees: [{ id: 'giulio', name: 'Giulio', role: 'Preventivi' }], agenda: ['Capire il catalogo'], contributions: [], procedure: null },
  quotes: [{ id: 1, version: 1, status: 'draft', voci: [{ descrizione: 'Sito vetrina', ore: 10, importo_cents: 100000 }, { descrizione: 'Foto', ore: 2, importo_cents: 20000 }],
    net_cents: 120000, vat_percent: 22, vat_cents: 26400, total_cents: 146400, deposit_cents: 73200, tempi: '4 settimane', note: '', valid_until: null, created_at: 1796000000000, sent_at: null }],
  questions: [], payments: [], documents: [], work: { status: 'idle', error: null }, ...over,
});

test('login: a wrong password is refused, the right one opens the page', async ({ page, office }) => {
  await login(page, office, { password: 'sbagliata', tab: null });
  await expect(page.locator('#a-login-err')).toContainText('Password non corretta');
  await page.getByLabel('Password').fill('e2e-password');
  await page.getByRole('button', { name: 'Entra' }).click();
  await expect(page.getByRole('heading', { name: 'Oggi' })).toBeVisible();
  await page.getByRole('button', { name: 'Esci' }).click();
  await expect(page.getByRole('button', { name: 'Entra' })).toBeVisible();
});

// The «Agenti» tab, with a list of models that has prices: the fake OpenRouter only knows a name.
const MODELS = [{ id: 'openai/gpt-test', name: 'GPT Test' }, { id: 'prova/grande', name: 'Prova Grande', usd_in: 3, usd_out: 15, tools: true, reasoning: true }, { id: 'prova/solo-testo', name: 'Prova Solo Testo', usd_in: 0.1, usd_out: 0.4, tools: false, reasoning: false }];
async function openAgents(page, office, name = 'La squadra') {
  await page.route(/\/api\/admin\/models$/, r => r.fulfill({ json: { models: MODELS } }));
  await login(page, office, { tab: 'Agenti' });
  await page.getByRole('tab', { name, exact: true }).click();
}
const agentNow = async (office, id) => (await office.api('GET', '/api/admin/agents', null, bearer)).body.agents.find(a => a.id === id);

test('agents: the model and the prompt of Nina are saved', async ({ page, office }) => {
  await openAgents(page, office);
  await page.locator('[data-agent-item="nina"]').click();
  const card = page.locator('[data-agent="nina"]');
  await card.locator('#ag-nina-model').fill('openai/gpt-test');
  await card.locator('#ag-nina-prompt').fill('Sei Nina. Rispondi sempre in modo breve.');
  await expect(card.getByText('Non salvato')).toBeVisible();
  await card.getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(page.locator('#a-msg')).toContainText('salvato');
  const saved = await agentNow(office, 'nina');
  expect(saved.model).toBe('openai/gpt-test');
  expect(saved.system_prompt).toBe('Sei Nina. Rispondi sempre in modo breve.');
  await expect(card.getByText('Personalizzato')).toBeVisible();
  await expect(card.getByText('Non salvato')).toBeHidden();
});

test('agents: the list is searched, the model shows its price, and one without tools gives a warning', async ({ page, office }) => {
  await openAgents(page, office);
  const items = page.locator('[data-agent-item]');
  await expect(items).toHaveCount((await office.api('GET', '/api/admin/agents', null, bearer)).body.agents.length);
  await page.getByLabel('Cerca nome, ruolo o modello').fill('testi legali');
  await expect(items).toHaveCount(1);
  await items.first().click();
  const card = page.locator('[data-agent="livia"]'), model = card.locator('#ag-livia-model');
  await model.fill('prova');
  await expect(card.locator('.a-option')).toHaveCount(2);
  await expect(card.getByRole('option', { name: 'Prova Grande' })).toContainText('3 $ letti, 15 $ scritti');
  await card.getByRole('option', { name: 'Prova Solo Testo' }).click();
  await expect(model).toHaveValue('prova/solo-testo');
  await expect(card.locator('[data-no-tools]')).toContainText('non sa usare gli strumenti');
  // with the keyboard: the first of the list
  await model.fill('prova'); await model.press('ArrowDown'); await model.press('Enter');
  await expect(model).toHaveValue('prova/grande');
  await expect(card.locator('[data-no-tools]')).toHaveCount(0);
  await expect(card).toContainText('Sa usare gli strumenti.');
});

test('agents: tools, skills, reasoning and steps are saved; one field or the whole agent goes back', async ({ page, office }) => {
  await openAgents(page, office);
  await page.locator('[data-agent-item="livia"]').click();
  const card = page.locator('[data-agent="livia"]'), save = card.getByRole('button', { name: 'Salva', exact: true });
  const { tools } = (await office.api('GET', '/api/admin/tools', null, bearer)).body, first = await agentNow(office, 'livia');
  const switches = card.locator('[id^="ag-livia-tools-"][role=switch]'), skill = card.locator('[id^="ag-livia-skills-"][role=switch]').first();
  await expect(switches).toHaveCount(tools.length);
  await expect(card.locator(`#ag-livia-tools-${tools[0].name}`)).toBeChecked();
  await expect(card.locator('[data-back]:visible')).toHaveCount(0);      // nothing differs from the start yet
  await card.getByRole('switch', { name: tools[0].label }).uncheck();
  await skill.uncheck();
  await card.locator('#ag-livia-effort').selectOption('high');
  await card.locator('#ag-livia-temp').fill('1.1');
  await card.locator('#ag-livia-steps').fill('12');
  await expect(card.locator('[data-back]:visible')).toHaveCount(5);
  await save.click();
  await expect(page.locator('#a-msg')).toContainText('salvato');
  const saved = await agentNow(office, 'livia');
  expect(saved).toMatchObject({ effort: 'high', temperature: 1.1, max_steps: 12, tools: tools.slice(1).map(t => t.name) });
  expect(saved.skills.length).toBeGreaterThan(0);
  // one field
  await card.locator('[data-back="temperature"]').click();
  await expect(card.locator('#ag-livia-temp')).toHaveValue(String(first.temperature));
  await save.click();
  await expect.poll(async () => (await agentNow(office, 'livia')).temperature).toBe(first.temperature);
  expect((await agentNow(office, 'livia')).effort).toBe('high');
  // everything
  await card.getByRole('button', { name: 'Riporta tutto alla base' }).click();
  await page.locator('#a-dlg-yes').click();
  await expect(card.getByText('Personalizzato')).toBeHidden();
  expect(await agentNow(office, 'livia')).toMatchObject({ effort: null, max_steps: null, tools: null, skills: null, custom: false });
});

test('agents: what is typed stays while looking at another agent; the texts of the steps are under «Avanzate»', async ({ page, office }) => {
  await openAgents(page, office);
  await page.locator('[data-agent-item="paolo"]').click();
  await page.locator('#ag-paolo-prompt').fill('Sei Paolo e decidi.');
  await page.locator('[data-agent-item="luca"]').click();
  await expect(page.locator('[data-agent-item="paolo"]')).toContainText('Non salvato');
  await page.locator('[data-agent-item="paolo"]').click();
  await expect(page.locator('#ag-paolo-prompt')).toHaveValue('Sei Paolo e decidi.');
  await page.locator('[data-agent="paolo"]').getByRole('button', { name: 'Annulla', exact: true }).click();
  await expect(page.locator('#ag-paolo-prompt')).not.toHaveValue('Sei Paolo e decidi.');
  await expect(page.locator('#ag-paolo-step-piano')).toBeHidden();
  await page.locator('#ag-paolo-advanced > summary').click();
  await expect(page.locator('#ag-paolo-step-piano')).toBeVisible();
});

test('agents: the model of one agent is copied to several others', async ({ page, office }) => {
  await openAgents(page, office);
  await page.locator('[data-agent-item="nina"]').click();
  await page.locator('#ag-nina-model').fill('prova/grande');
  await page.getByRole('button', { name: 'Copia il modello su altri agenti' }).click();
  const dlg = page.getByRole('dialog', { name: 'A chi dai questo modello?' });
  await expect(dlg.getByRole('checkbox', { name: 'Nina' })).toHaveCount(0);
  await dlg.getByRole('checkbox', { name: 'Sara' }).check();
  await dlg.getByRole('checkbox', { name: 'Luca' }).check();
  await dlg.getByRole('button', { name: '2 agenti: dai il modello' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(page.locator('#a-msg')).toContainText('2 agenti ora usano prova/grande');
  const { agents } = (await office.api('GET', '/api/admin/agents', null, bearer)).body;
  expect(agents.filter(a => a.model === 'prova/grande').map(a => a.id).sort()).toEqual(['luca', 'sara']);   // Nina: chosen on the screen, not saved
});

test('instructions for everybody: counted, saved, and the example joins the text', async ({ page, office }) => {
  await openAgents(page, office, 'Istruzioni per tutti');
  await page.locator('#a-rules').fill('Mai parlare di sconti.');
  await expect(page.locator('#a-rules-size')).toContainText('22 di 12.000 caratteri');
  await page.getByRole('button', { name: 'Aggiungi l’esempio al testo' }).click();
  await expect(page.locator('#a-rules')).toHaveValue(/^Mai parlare di sconti\.\nCon i clienti/);
  await page.locator('#a-rules').fill('Mai parlare di sconti.');
  await page.locator('#a-rules-page').getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(page.locator('#a-msg')).toContainText('salvate');
  expect((await office.api('GET', '/api/admin/settings', null, bearer)).body.settings.house_rules).toBe('Mai parlare di sconti.');
});

test('skills: create one and give it to an agent, duplicate it, delete it', async ({ page, office }) => {
  const all = async () => (await office.api('GET', '/api/admin/skills', null, bearer)).body.skills;
  await openAgents(page, office, 'Skill');
  const box = page.locator('#a-skills-page'), before = (await all()).length;
  await expect(box.locator('[data-skill-item]')).toHaveCount(before);
  await box.getByRole('button', { name: 'Nuova skill' }).click();
  await box.locator('#sk-title').fill('Scrivere una <b>mail</b>');
  await box.locator('#sk-when').fill('Quando scrivi a un cliente.');
  await box.locator('#sk-body').fill('Saluta per nome.');
  await box.getByRole('checkbox', { name: 'Sara' }).check();
  await box.getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(page.locator('#a-msg')).toContainText('salvata');
  const made = (await all()).find(s => s.title === 'Scrivere una <b>mail</b>');
  expect(made).toMatchObject({ use_when: 'Quando scrivi a un cliente.', body: 'Saluta per nome.', shipped: false });
  expect((await agentNow(office, 'sara')).skills).toContain(made.id);
  await expect(box.locator(`[data-skill-item="${made.id}"]`)).toContainText('Sara');
  await box.getByRole('button', { name: 'Duplica' }).click();
  await expect(box.locator('#sk-title')).toHaveValue('Scrivere una <b>mail</b> (copia)');
  await expect(box.locator('#sk-body')).toHaveValue('Saluta per nome.');
  await box.getByRole('button', { name: 'Salva', exact: true }).click();
  await expect.poll(async () => (await all()).length).toBe(before + 2);
  await box.locator(`[data-skill-item="${made.id}"]`).click();
  await box.getByRole('button', { name: 'Elimina' }).click();
  await expect(page.locator('#a-dlg')).toContainText('1 agente non la ha più');
  await page.locator('#a-dlg-yes').click();
  await expect(box.locator(`[data-skill-item="${made.id}"]`)).toHaveCount(0);
  expect((await agentNow(office, 'sara')).skills || []).not.toContain(made.id);
});

test('skills: one of the base ones is changed and goes back; an agent shows it with its title', async ({ page, office }) => {
  const skill = (await office.api('GET', '/api/admin/skills', null, bearer)).body.skills.find(s => s.agents.includes('livia'));
  await openAgents(page, office, 'Skill');
  const box = page.locator('#a-skills-page');
  await box.locator(`[data-skill-item="${skill.id}"]`).click();
  await expect(box.getByRole('button', { name: 'Elimina' })).toBeHidden();
  await expect(box.getByRole('checkbox', { name: 'Livia' })).toBeChecked();
  await box.locator('#sk-title').fill('Titolo cambiato');
  await box.getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(box.locator(`[data-skill-item="${skill.id}"]`)).toContainText('Modificata');
  await page.getByRole('tab', { name: 'La squadra' }).click();
  await page.locator('[data-agent-item="livia"]').click();
  await expect(page.locator('[data-agent="livia"]').getByRole('switch', { name: 'Titolo cambiato' })).toBeChecked();
  await page.getByRole('button', { name: 'Leggi la skill Titolo cambiato' }).click();
  await box.getByRole('button', { name: 'Torna al testo di base' }).click();
  await page.locator('#a-dlg-yes').click();
  await expect(box.locator('#sk-title')).toHaveValue(skill.title);
});

test('log of the agents: a tree of who asked whom, and a conversation where client text stays text', async ({ page, office }) => {
  const o = await office.newOffice(), at = 1796000000000, evil = '<img src=x onerror="window.pwned=1">';
  const job = (id, agent, name, kind, parent, status, steps, error = null) => ({ id, agent, name, kind, parent, status, steps, error, created_at: at, updated_at: at });
  const runs = [job(1, 'paolo', 'Paolo', 'piano', null, 'running', 2), job(2, 'luca', 'Luca', 'consulto', 1, 'done', 1), job(3, 'elena', 'Elena', 'ricerca_mercato', null, 'failed', 0, 'Modello non raggiungibile')];
  const say = (seq, type, data) => ({ seq, at, type, data });
  await page.route(/\/api\/admin\/sessions\/[^/]+\/runs$/, r => r.fulfill({ json: { runs } }));
  await page.route(/\/api\/admin\/sessions\/[^/]+\/runs\/1$/, r => r.fulfill({ json: { run: runs[0], events: [
    say(1, 'message', { role: 'user', content: 'Scrivi la procedura. ' + evil }), say(2, 'system', { model: 'openai/gpt-test', text: 'Sei Paolo. ' + evil }),
    say(3, 'message', { role: 'assistant', content: 'Chiedo a Luca.', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'chiedi_a_collega', arguments: JSON.stringify({ collega: 'luca', domanda: 'Quante ore? ' + evil }) } }, { id: 'c2', type: 'function', function: { name: 'strumento_nuovo', arguments: 'non è <b>json</b>' } }] }),
    say(4, 'message', { role: 'tool', tool_call_id: 'c1', content: JSON.stringify({ ok: true, risposta: 'Dodici ore ' + evil }) }),
    say(5, 'message', { role: 'tool', tool_call_id: 'c2', content: JSON.stringify({ ok: false, errore: 'non esiste' }) })] } }));
  await login(page, office);
  await page.locator('#a-offices .a-item').filter({ hasText: 'Sito Bianchi' }).click();
  await page.locator('#a-runs > summary').click();
  await expect(page.locator('[data-run="1"]')).toContainText('Scrive il piano di lavoro');
  await expect(page.locator('[data-run="1"]')).toContainText('Al lavoro');
  await expect(page.locator('.a-tree .a-tree [data-run="2"]')).toContainText('Chiesto da Paolo');
  await expect(page.locator('[data-run="3"]')).toContainText('ricerca_mercato');      // a kind the page does not know
  await expect(page.locator('[data-run="3"]')).toContainText('Modello non raggiungibile');
  await page.locator('[data-run="1"]').click();
  const talk = page.locator('#a-run-open');
  await expect(talk).toContainText('Scrivi la procedura. ' + evil);
  await expect(talk).toContainText('Usa: Chiedere a un collega');
  await expect(talk).toContainText('Quante ore? ' + evil);
  await expect(talk).toContainText('Dodici ore ' + evil);
  await expect(talk).toContainText('strumento_nuovo');
  await expect(talk).toContainText('non è <b>json</b>');
  await expect(talk.getByText('Non riuscito')).toHaveCount(1);
  await expect(talk.getByText('Sei Paolo. ')).toBeHidden();
  await talk.getByText('Le istruzioni che ha letto').click();
  await expect(talk.getByText('Sei Paolo. ')).toBeVisible();
  await expect(talk.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
  await page.locator('[data-run="1"]').click();
  await expect(talk).toHaveCount(0);
  expect(o.id).toBeTruthy();
});

test('settings: automatic sending needs a confirmation and is saved with the VAT', async ({ page, office }) => {
  await login(page, office);
  await page.getByRole('tab', { name: 'Impostazioni' }).click();
  await page.locator('#st-auto').check();
  await page.locator('#st-vat').fill('10');
  await page.getByRole('button', { name: 'Salva servizi e impostazioni' }).click();
  await expect(page.locator('#a-dlg')).toContainText('senza che tu li legga');
  await page.locator('#a-dlg-yes').click();
  await expect(page.locator('#a-msg')).toContainText('Impostazioni salvate');
  const s = (await office.api('GET', '/api/admin/settings', null, bearer)).body.settings;
  expect(s.quote_auto_send).toBe(true);
  expect(s.vat_percent).toBe(10);
});

test('an office is opened and its draft quote is approved with the edited amount', async ({ page, office }) => {
  const o = await office.newOffice();
  let approved = null;
  await page.route(/\/api\/admin\/sessions\/[^/]+$/, r => r.fulfill({ json: detail(o.id) }));
  await page.route(/\/api\/admin\/sessions\/[^/]+\/quote\/approve$/, r => {
    approved = r.request().postDataJSON();
    const sent = detail(o.id, { session: { ...detail(o.id).session, stage: 'quote' } });
    sent.quotes[0].status = 'sent';
    r.fulfill({ json: sent });
  });
  await login(page, office);
  await page.locator('.a-item', { hasText: 'Sito Bianchi' }).click();
  await expect(page.getByRole('heading', { name: 'Sito Bianchi' })).toBeVisible();
  await expect(page.locator('.q-sum')).toContainText('1.464,00');   // total of the draft, in euro
  await page.locator('.q-a').first().fill('1.500,00');
  await expect(page.locator('.q-sum')).toContainText('2.074,00');   // 1.700 + 22% VAT: a preview
  await page.getByRole('button', { name: 'Approva e invia' }).click();
  await expect(page.locator('#a-dlg')).toContainText('va al cliente per mail');
  await page.locator('#a-dlg-yes').click();
  await expect(page.locator('#a-msg')).toContainText('Preventivo inviato');
  expect(approved.voci[0]).toEqual({ descrizione: 'Sito vetrina', ore: 10, importo_cents: 150000 });
  expect(approved.tempi).toBe('4 settimane');
  await expect(page.getByRole('button', { name: 'Manda una nuova versione' })).toBeVisible();
});

test('objections and decisions are read before the quote; the questions are corrected and sent; the answers can change the quote', async ({ page, office }) => {
  const o = await office.newOffice(), who = (id, name) => ({ id, name }), posts = [];
  const objection = (n, decisione) => ({ n, da: who('luca', 'Luca'), a: who('marta', 'Marta'), punto: `Punto ${n}.`, motivo: 'Sono troppe.', proposta: 'Una pagina sola.', decisione });
  let view = detail(o.id, { answersNew: false, teamQuestions: [{ id: 5, question: 'Hai le foto?', answer: null, sent_at: null }, { id: 6, question: 'Vendi online?', answer: null, sent_at: null }],
    meeting: { ...detail(o.id).meeting, decided: true, objections: [objection(1, { esito: 'mediata', testo: 'Tre pagine.', motivo: '', per_cliente: 'Tre pagine chiare.' }), objection(2, null)] } });
  await page.route(new RegExp(`/api/admin/sessions/${o.id}(/.*)?$`), async r => {
    const req = r.request();
    if (req.method() === 'POST') {
      posts.push([req.url().split(o.id)[1], req.postDataJSON()]);
      if (req.url().endsWith('team-questions')) view = { ...view, answersNew: true, teamQuestions: [{ id: 5, question: 'Hai le foto dei dolci?', answer: 'Sì, trenta', sent_at: 1 }] };
      else return r.fulfill({ json: { ok: true } });
    }
    await r.fulfill({ json: view });
  });
  await login(page, office);
  await page.locator('.a-item', { hasText: 'Sito Bianchi' }).click();
  const box = page.locator('#a-objections'), team = page.locator('#a-team');
  await expect(box).toContainText('Luca a Marta'); await expect(box).toContainText('Via di mezzo'); await expect(box).toContainText('il cliente legge: «Tre pagine chiare.»');
  await expect(box.locator('.a-warn')).toHaveText(/Paolo non ha deciso su questo punto/);
  await team.getByLabel('Domanda 1').fill('Hai le foto dei dolci?');
  await team.getByLabel('Domanda 2').fill('');
  await team.getByRole('button', { name: 'Manda le domande al cliente' }).click();
  await expect(page.locator('#a-dlg')).toContainText('Una domanda va al cliente');
  await page.locator('#a-dlg-yes').click();
  await expect(team).toContainText('Risposta: Sì, trenta');
  await team.getByRole('button', { name: 'Rifai il preventivo con le risposte' }).click();
  await expect(page.locator('#a-dlg')).toContainText('ha un costo');
  await page.locator('#a-dlg-yes').click();
  await expect(page.locator('#a-msg')).toContainText('sta rifacendo il preventivo');
  expect(posts).toEqual([['/team-questions', { questions: [{ id: 5, text: 'Hai le foto dei dolci?' }], removed: [6] }], ['/quote/redo', {}]]);
});

test('text from a client or a model is shown as text, never as HTML', async ({ page, office }) => {
  const evil = '<img src=x onerror="window.__pwned=1">';
  const row = { id: 'abcdefghijklmnop1234', created_at: 1796000000000, client_name: evil, company: null, email: null, project: evil, stage: 'meeting' };
  await page.route(/\/api\/admin\/sessions$/, r => r.fulfill({ json: { sessions: [row] } }));
  await page.route(/\/api\/admin\/sessions\/[^/]+$/, r => r.fulfill({ json: detail(row.id, {
    session: { ...row, brief: { descrizione: evil } }, quotes: [], meeting: { status: 'error', error: evil, attendees: [], agenda: [evil], contributions: [], procedure: null } }) }));
  await login(page, office);
  await expect(page.locator('.a-item b')).toHaveText(evil);
  await page.locator('.a-item').click();
  await expect(page.locator('#a-detail')).toContainText('Ferma per un errore');
  await expect(page.locator('#a-detail').getByText(evil).first()).toBeVisible();
  expect(await page.locator('#a-app img').count()).toBe(0);
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
});

test('an office with no meeting has a button that starts it, after a confirmation', async ({ page, office }) => {
  const o = await office.newOffice();
  let started = 0;
  await page.route(/\/api\/admin\/sessions\/[^/]+$/, r => r.fulfill({ json: detail(o.id, { meeting: null, quotes: [] }) }));
  await page.route(/\/api\/admin\/sessions\/[^/]+\/retry$/, r => { started++; r.fulfill({ json: detail(o.id, { meeting: null, quotes: [] }) }); });
  await login(page, office);
  await page.locator('.a-item').first().click();
  await expect(page.locator('#a-detail')).toContainText('La riunione non è ancora partita.');
  await page.getByRole('button', { name: 'Avvia la riunione' }).click();
  await expect(page.locator('#a-dlg')).toContainText('ha un costo');
  await page.locator('#a-dlg-yes').click();
  await expect.poll(() => started).toBe(1);
});

test('the admin sees the cost of the models, and a warning when the hours of the quote and of the procedure differ', async ({ page, office }) => {
  const o = await office.newOffice();
  await page.route(/\/api\/admin\/sessions\/[^/]+$/, r => r.fulfill({ json: detail(o.id, { cost: { calls: 8, usd: 0.4215, unpriced: 0 }, hours: { procedura: 30, preventivo: 72, differ: true } }) }));
  await login(page, office);
  await page.locator('.a-item').first().click();
  await expect(page.locator('#a-cost')).toContainText('0,42 $ in 8 risposte');
  await expect(page.locator('#a-hours')).toContainText('ne prevede 30, il preventivo ne conta 72');
  await page.getByRole('tab', { name: 'Impostazioni' }).click();
  await expect(page.locator('#st-cost')).toHaveText('Nessuna risposta');
});

test('«Ferma tutti» is on every tab: it stops at once, Nina invites to write a mail, and restarting asks first', async ({ page, office }) => {
  await login(page, office);
  const pill = page.locator('#a-power-state'), button = page.locator('#a-power-btn');
  const saved = async () => (await office.api('GET', '/api/admin/settings', null, bearer)).body.settings.agents_paused;
  await expect(pill).toHaveText('Agenti attivi');
  await expect(pill).toHaveClass(/s-done/);
  for (const tab of ['Agenti', 'Impostazioni', 'Uffici']) { await page.getByRole('tab', { name: tab }).click(); await expect(button).toBeVisible(); }
  await button.click();
  await expect(pill).toHaveText('Agenti fermi');
  await expect(pill).toHaveClass(/a-stopped/);
  await expect(page.locator('#a-dlg')).toBeHidden();
  expect(await saved()).toBe(true);
  expect((await office.api('POST', '/api/onboarding/chat', { text: 'Buongiorno' })).body.reply).toContain('info@inkarma.it');
  await page.reload();                                              // the state is on the server, not in the page
  await expect(pill).toHaveText('Agenti fermi');
  await button.click();
  await expect(page.locator('#a-dlg')).toContainText('un ufficio dopo l’altro');
  await page.locator('#a-dlg-no').click();
  await expect(pill).toHaveText('Agenti fermi');
  await button.click();
  await page.locator('#a-dlg-yes').click();
  await expect(pill).toHaveText('Agenti attivi');
  expect(await saved()).toBe(false);
});

test('services and prices: a changed price, a new item and a removed one are saved; a missing price is explained', async ({ page, office }) => {
  await login(page, office, { tab: 'Impostazioni' });
  const site = page.locator('#a-services .s-block').first(), save = page.getByRole('button', { name: 'Salva servizi e impostazioni' });
  await expect(page.locator('#a-services .s-block')).toHaveCount(6);
  await site.locator('summary').click();
  await site.locator('.s-row').first().getByLabel('Prezzo in euro').fill('750,50');
  await site.getByRole('button', { name: 'Togli Cura del sito' }).click();
  await site.getByRole('button', { name: 'Aggiungi una voce' }).click();
  const added = site.locator('.s-row').last();
  await added.getByLabel('Nome della voce').fill('Servizio foto');
  await save.click();
  await expect(page.locator('#a-msg')).toContainText('Scrivi il prezzo di «Servizio foto»');
  await added.getByLabel('Prezzo in euro').fill('300');
  await added.getByLabel('Come si conta').selectOption('pezzo');
  await added.getByLabel('Ore').fill('5');
  await save.click();
  await expect(page.locator('#a-msg')).toContainText('Impostazioni salvate');
  const voci = (await office.api('GET', '/api/admin/settings', null, bearer)).body.settings.services[0].voci;
  expect(voci[0]).toMatchObject({ codice: 'sito-pagina', prezzo_cents: 75050 });
  expect(voci.some(v => v.codice === 'sito-cura')).toBe(false);
  expect(voci.at(-1)).toMatchObject({ nome: 'Servizio foto', prezzo_cents: 30000, unita: 'pezzo', ore: 5 });
  expect(voci.at(-1).codice).toMatch(/^servizio-foto-[a-z0-9]+$/);
});

test('a quote says what the client asked for that is not on sale', async ({ page, office }) => {
  const o = await office.newOffice(), d = detail(o.id);
  d.quotes[0].fuori = ['Un’app per il telefono <b>'];
  await page.route(/\/api\/admin\/sessions\/[^/]+$/, r => r.fulfill({ json: d }));
  await login(page, office);
  await page.locator('.a-item').first().click();
  await expect(page.locator('#a-fuori')).toContainText('Un’app per il telefono <b>');
});

test('the spending caps are written in dollars, checked, and each office shows spent and cap', async ({ page, office }) => {
  const o = await office.newOffice();
  await page.route(/\/api\/admin\/sessions\/[^/]+$/, r => r.fulfill({ json: detail(o.id, { cost: { calls: 8, usd: 0.4215, unpriced: 1 }, budget: { spent: 0.45, estimated: 0.0285, which: 'first', cap_cents: 50 },
    agents_paused: true, meeting: { status: 'pending', error: null, attendees: [], agenda: [], contributions: [], procedure: null } }) }));
  await login(page, office);
  await page.locator('.a-item').first().click();
  await expect(page.locator('#a-cost')).toContainText('Spesi 0,45 $ su 0,50 $ (tetto prima dell’acconto)');
  await expect(page.locator('#a-cost')).toContainText('0,03 $ sono una stima');
  await expect(page.locator('#a-detail')).toContainText('In pausa: gli agenti sono fermi');
  await page.getByRole('tab', { name: 'Impostazioni' }).click();
  await expect(page.locator('#st-cap-first')).toHaveValue('1,50');
  await expect(page.locator('#st-cap-total')).toHaveValue('10,00');
  const save = page.getByRole('button', { name: 'Salva servizi e impostazioni' });
  await page.locator('#st-cap-first').fill('11');
  await save.click();
  await expect(page.locator('#a-msg')).toContainText('non può essere più basso');
  await page.locator('#st-cap-first').fill('0,80');
  await page.locator('#st-cap-total').fill('4,5');
  await save.click();
  await expect(page.locator('#a-msg')).toContainText('Impostazioni salvate');
  const s = (await office.api('GET', '/api/admin/settings', null, bearer)).body.settings;
  expect([s.cap_before_deposit_cents, s.cap_total_cents]).toEqual([80, 450]);
});

/** The documents of one office, answered here like the server does: `docs` is what the admin's calls change. */
async function docRoutes(page, id, docs, over = {}) {
  const calls = [], view = () => detail(id, { quotes: [], work: { status: 'running', error: null }, documents: docs.map(({ body, ...d }) => d), ...over });
  await page.route(/\/api\/admin\/sessions\/[^/]+$/, r => r.fulfill({ json: view() }));
  await page.route(/\/api\/admin\/sessions\/[^/]+\/documents\/\d+(\/(save|approve))?$/, r => {
    const [, n, what] = /documents\/(\d+)(?:\/(\w+))?$/.exec(r.request().url()), d = docs.find(x => x.n === Number(n));
    if (!what) return r.fulfill({ json: d });
    const sent = r.request().postDataJSON(); calls.push({ n: d.n, what, sent });
    Object.assign(d, sent, what === 'approve' ? { status: 'approved', approved_at: 1796000500000 } : {});
    return r.fulfill({ json: view() });
  });
  return calls;
}
const doc = (n, title, over = {}) => ({ n, title, body: `Testo di ${title}`, member: { id: 'marta', name: 'Marta' }, status: 'draft', at: 1796000000000, approved_at: null, ...over });

test('a draft document is corrected, saved without approving and then approved; approved ones are apart and read only', async ({ page, office }) => {
  const o = await office.newOffice();
  const docs = [doc(1, 'Piano grafico'), doc(2, 'Mappa del sito'), doc(3, 'Testi', { status: 'approved', approved_at: 1796000100000 })];
  const calls = await docRoutes(page, o.id, docs);
  await login(page, office);
  await page.locator('.a-item').first().click();
  const drafts = page.locator('#a-docs-drafts'), approved = page.locator('#a-docs-approved'), title = page.getByLabel('Titolo'), body = page.getByLabel('Testo', { exact: true });
  await expect(drafts).toContainText('Da approvare (2)');
  await expect(drafts.locator('.chip')).toHaveText(['Piano grafico — Marta', 'Mappa del sito — Marta']);
  await expect(approved.locator('.chip')).toHaveText(['Testi — Marta']);
  // An approved document can only be read.
  await approved.locator('.chip').click();
  await expect(page.locator('#a-doc-open')).toContainText('non si può più cambiare');
  await expect(page.locator('#a-doc-open .a-doc')).toHaveText('Testo di Testi');
  await expect(title).toHaveCount(0);
  // A draft: what is typed survives a refresh of the page's data, and opening another one asks first.
  await drafts.locator('.chip').first().click();
  await expect(body).toHaveValue('Testo di Piano grafico');
  await title.fill('Piano grafico corretto'); await body.fill('Prima riga\nSeconda riga');
  await Promise.all([page.waitForResponse(/\/api\/admin\/sessions\/[^/]+$/), page.locator('#a-reload').click()]);
  await expect(body).toHaveValue('Prima riga\nSeconda riga');
  await drafts.locator('.chip').nth(1).click();
  await expect(page.locator('#a-dlg')).toContainText('senza salvare');
  await page.locator('#a-dlg-no').click();
  await page.getByRole('button', { name: 'Salva senza approvare' }).click();
  await expect(page.locator('#a-msg')).toContainText('Il cliente non lo vede ancora');
  await expect(drafts.locator('.chip').first()).toHaveText('Piano grafico corretto — Marta');
  // Approving sends what is on the screen, after a confirmation.
  await body.fill('Testo finale');
  await page.getByRole('button', { name: 'Approva e mostra al cliente' }).click();
  await expect(page.locator('#a-dlg')).toContainText('compare nell’ufficio del cliente');
  await page.locator('#a-dlg-yes').click();
  await expect(page.locator('#a-msg')).toContainText('ora il cliente lo vede');
  await expect(drafts).toContainText('Da approvare (1)');
  await expect(approved.locator('.chip')).toHaveText(['Piano grafico corretto — Marta', 'Testi — Marta']);
  await expect(title).toHaveCount(0);
  expect(calls).toEqual([{ n: 1, what: 'save', sent: { title: 'Piano grafico corretto', body: 'Prima riga\nSeconda riga' } },
    { n: 1, what: 'approve', sent: { title: 'Piano grafico corretto', body: 'Testo finale' } }]);
});

test('a draft shows what a colleague found, and the procedure shows where each phase is', async ({ page, office }) => {
  const o = await office.newOffice(), elena = { id: 'elena', name: 'Elena' }, problemi = [{ punto: 'Manca <b>il listino</b>', correzione: 'Aggiungilo' }];
  const review = (esito, corretto, p = problemi) => ({ by: elena, esito, problemi: p, corretto });
  const docs = [doc(1, 'Uno', { review: review('ok', false, []) }), doc(2, 'Due', { review: review('da_correggere', true) }),
    doc(3, 'Tre', { review: review('da_correggere', false) }), doc(4, 'Quattro', { review: review('non_riuscito', false, []) }), doc(5, 'Cinque', { review: null })];
  const fasi = ['done', 'check', 'doing', 'todo'].map((stato, i) => ({ titolo: `Fase ${i + 1}`, responsabile: { id: 'marta', name: 'Marta' }, attivita: 'Bozze', consegna: 'Schermate', ore: 4, stato }));
  await docRoutes(page, o.id, docs, { meeting: { status: 'done', error: null, attendees: [], agenda: [], contributions: [], procedure: { fasi, tempi: '' } } });
  await login(page, office);
  await page.locator('.a-item').first().click();
  for (const t of ['Fatta', 'Da approvare', 'In corso', 'Da fare']) await expect(page.locator('#a-app .pill', { hasText: new RegExp(`^${t}$`) }).first()).toBeAttached();
  await expect(page.locator('#a-app')).not.toContainText('null');
  const open = page.locator('#a-doc-open');
  for (const [i, text] of [[0, 'Controllato da Elena: nessun problema.'], [1, 'corretto dopo un’osservazione'], [2, 'questi punti non sono stati corretti'], [3, 'Il controllo di Elena non è riuscito']]) {
    await page.locator('#a-docs-drafts .chip').nth(i).click();
    await expect(open).toContainText(text);
    if (i === 2) await expect(open.locator('.a-warn li')).toHaveText('Manca <b>il listino</b> → Aggiungilo');
  }
  await page.locator('#a-docs-drafts .chip').nth(4).click();
  await expect(open.getByLabel('Titolo')).toHaveValue('Cinque'); await expect(open).not.toContainText(/ontroll|null/);
});

test('a slow approval leaves the next document alone, and each editor sends the version it was opened with', async ({ page, office }) => {
  const o = await office.newOffice(), docs = [doc(1, 'Piano grafico', { rev: 'uno' }), doc(2, 'Mappa del sito', { rev: 'due' })];
  const calls = await docRoutes(page, o.id, docs);
  let answer; const held = new Promise(r => { answer = r; });
  await page.route(/\/documents\/1\/approve$/, async r => { await held; await r.fallback(); });
  await login(page, office);
  await page.locator('.a-item').first().click();
  const chips = page.locator('#a-docs-drafts .chip'), body = page.getByLabel('Testo', { exact: true });
  await chips.first().click();
  await expect(body).toHaveValue('Testo di Piano grafico');
  await page.getByRole('button', { name: 'Approva e mostra al cliente' }).click();
  await page.locator('#a-dlg-yes').click();
  await chips.nth(1).click();
  await expect(body).toHaveValue('Testo di Mappa del sito');
  await body.fill('Scritto mentre il server risponde');
  answer();
  await expect(page.locator('#a-docs-approved .chip')).toHaveText(['Piano grafico — Marta']);
  await expect(body).toHaveValue('Scritto mentre il server risponde');
  await page.getByRole('button', { name: 'Salva senza approvare' }).click();
  await expect.poll(() => calls.map(c => [c.n, c.what, c.sent.rev])).toEqual([[1, 'approve', 'uno'], [2, 'save', 'due']]);
});

// The drafts of the agents: a text and a page, with the routes that decide on them.
const marta = { id: 'marta', name: 'Marta' };
const piece = (n, over = {}) => ({ n, title: `Parte ${n}`, owner: marta, hours: 4, after: [], status: 'admin', ...over });
const version = (id, over = {}) => ({ id, n: 1, version: 1, kind: 'testo', title: 'Testi della home', summary: 'Guarda se ti piace il tono.', member: marta, status: 'admin', at: 1796000000000, sent_at: null, decided_at: null, gaps: 0,
  review: { by: { id: 'elena', name: 'Elena' }, esito: 'ok', problemi: [], corretto: false }, comments: [], ...over });
async function draftRoutes(page, id, state) {
  const calls = [], bodies = { 7: 'Benvenuti in pasticceria', 8: '<h1>Dolci</h1><script>parent.document.title = "preso"</script><img src="https://fuori.example/x.png">' };
  await page.route(/\/api\/admin\/sessions\/[^/]+$/, r => r.fulfill({ json: detail(id, state) }));
  await page.route(/\/drafts\/(\d+)(\/\w+)?$/, r => {
    const [, n, what] = /\/drafts\/(\d+)(?:\/(\w+))?$/.exec(r.request().url()), d = state.drafts.find(x => x.id === Number(n));
    if (!what) return r.fulfill({ json: { ...d, body: bodies[n] } });
    calls.push({ n: Number(n), what, sent: r.request().postDataJSON() });
    d.status = what === 'approve' ? 'client' : 'changes';
    return r.fulfill({ json: detail(id, state) });
  });
  return calls;
}

test('a draft of the agents: read, corrected and sent to the client; or sent back with a reason', async ({ page, office }) => {
  const o = await office.newOffice();
  const state = { tasks: [piece(1), piece(2, { status: 'todo', after: [1] })], drafts: [version(6, { status: 'changes', sent_at: 1, comments: [{ author: 'client', x: null, y: null, text: 'Più <b>caldo</b>', at: 1 }] }), version(7, { version: 2, gaps: 1 }), version(8, { n: 2, kind: 'pagina', title: 'La home' })],
    messages: [{ id: 1, from: marta, to: { id: 'luca', name: 'Luca' }, kind: 'domanda', text: 'Quante foto?', public: null, reply_to: null, at: 1 }],
    chat: [{ member: marta, from: 'client', text: 'Posso vedere il blu?', draft: null, person: false, at: 1 }, { member: marta, from: 'agent', text: 'Chiedo a una persona', draft: null, person: true, at: 2 }] };
  const calls = await draftRoutes(page, o.id, state);
  await login(page, office);
  await page.locator('.a-item').first().click();
  const works = page.locator('#a-works'), open = page.locator('#a-draft-open'), waiting = page.locator('#a-works-waiting .chip');
  await expect(works).toContainText('Da leggere (2)'); await expect(works).toContainText('dopo la parte 1');
  await expect(page.locator('#a-talk')).toContainText('Passato a una persona'); await expect(page.locator('#a-talk')).toContainText('Marta chiede a Luca');
  await waiting.first().click();
  await expect(open).toContainText('Più <b>caldo</b>'); await expect(open).toContainText('Manca ancora un dato');
  await open.getByLabel('Titolo').fill('Testi della home, più caldi');
  // What is typed is not lost by accident.
  await waiting.nth(1).click();
  await expect(page.locator('#a-dlg')).toContainText('Aprire un’altra bozza?');
  await page.locator('#a-dlg-no').click();
  await open.getByRole('button', { name: 'Manda al cliente' }).click();
  await expect(page.locator('#a-dlg')).toContainText('Testi della home, più caldi');
  await page.locator('#a-dlg-yes').click();
  await expect(page.locator('#a-msg')).toContainText('Bozza inviata al cliente');
  await expect(works).toContainText('Da leggere (1)'); await expect(open).toBeEmpty();
  // The page of an agent opens in a frame that can do nothing.
  const title = await page.title(), out = []; await page.route(/fuori\.example/, r => { out.push(r.request().url()); return r.abort(); });
  await waiting.first().click();
  await expect(open.locator('iframe')).toHaveAttribute('sandbox', '');
  await expect(page.frameLocator('#a-draft-open iframe').locator('h1')).toHaveText('Dolci');
  expect(await page.title()).toBe(title); expect(out).toEqual([]);
  await open.getByText('Non va bene: falla correggere').click();
  await open.getByRole('button', { name: 'Manda a Marta' }).click();
  await expect(page.locator('#a-msg')).toContainText('Scrivi che cosa deve cambiare');
  await open.getByLabel('Che cosa deve cambiare').fill('Mancano gli orari');
  await open.getByRole('button', { name: 'Manda a Marta' }).click();
  await expect(page.locator('#a-msg')).toContainText('Marta prepara una nuova versione');
  expect(calls).toEqual([{ n: 7, what: 'approve', sent: { title: 'Testi della home, più caldi' } }, { n: 8, what: 'changes', sent: { comments: [{ text: 'Mancano gli orari' }] } }]);
});

test('settings: the drafts go straight to the client only after a clear question; the data of the agency are saved', async ({ page, office }) => {
  await login(page, office, { tab: 'Impostazioni' });
  await expect(page.locator('#st-direct')).not.toBeChecked();
  await page.locator('#st-agency').fill('Agenzia Prova, P. IVA 00000000000');
  await page.locator('#st-direct').check();
  const save = page.getByRole('button', { name: 'Salva servizi e impostazioni' });
  await save.click();
  await expect(page.locator('#a-dlg')).toContainText('Mandare le bozze senza leggerle?');
  await page.locator('#a-dlg-no').click();
  await page.locator('#st-direct').uncheck(); await save.click();
  await expect(page.locator('#a-msg')).toContainText('Impostazioni salvate');
  await expect(page.locator('#st-agency')).toHaveValue('Agenzia Prova, P. IVA 00000000000');
});

test('marking the work as delivered warns first when documents still wait for approval', async ({ page, office }) => {
  const o = await office.newOffice(), docs = [doc(1, 'Piano grafico'), doc(2, 'Mappa del sito')], stages = [];
  await docRoutes(page, o.id, docs, { session: { ...detail(o.id).session, stage: 'working' } });
  await page.route(/\/api\/admin\/sessions\/[^/]+\/stage$/, r => { stages.push(r.request().postDataJSON()); r.fulfill({ json: { ok: true } }); });
  await login(page, office);
  await page.locator('.a-item').first().click();
  await page.locator('#a-stage-sel').selectOption('done');
  await page.getByRole('button', { name: 'Cambia fase' }).click();
  await expect(page.locator('#a-dlg')).toContainText('2 documenti aspettano ancora la tua approvazione');
  await expect(page.locator('#a-dlg')).toContainText('mail per pagare il saldo');
  await page.locator('#a-dlg-no').click();
  expect(stages).toEqual([]);
  // Approved meanwhile, for example from another window: the count is fresh, so the usual question comes back.
  docs.forEach(d => { d.status = 'approved'; d.approved_at = 1; });
  await page.getByRole('button', { name: 'Cambia fase' }).click();
  await expect(page.locator('#a-dlg')).toContainText('Cambiare la fase?');
  await expect(page.locator('#a-dlg')).not.toContainText('approvazione');
  await page.locator('#a-dlg-yes').click();
  await expect.poll(() => stages).toEqual([{ stage: 'done' }]);
});

test('«Oggi» opens first: what waits, what is stopped, money, costs and agents; each row leads to its place', async ({ page, office }) => {
  await login(page, office, { tab: null });
  await expect(page.locator('#a-today-waiting')).toContainText('Niente: hai fatto tutto');
  await expect(page.locator('#a-today-stopped')).toContainText('Niente è fermo');
  await expect(page.locator('[data-agent-now]')).toHaveCount(10);
  const o = await office.newOffice(), at = { id: o.id, project: 'Sito <b>Bianchi</b>', client: 'Bianchi' };
  await office.api('POST', '/api/contact', { name: 'Anna Verdi', email: 'anna@example.com', message: 'Mi richiamate?' });
  await page.getByRole('button', { name: 'Aggiorna' }).click();
  await expect(page.locator('[data-todo="contact"]')).toContainText('Mi richiamate?');
  await page.route(/\/api\/admin\/today$/, async r => {
    const real = await (await r.fetch()).json();
    await r.fulfill({ json: { ...real, waiting: [...real.waiting, { kind: 'quote', at: 1796000000000, office: at, total_cents: 146400 }, { kind: 'documents', at: 1796000000000, office: at, n: 2 }],
      stopped: [{ kind: 'work', at: 1796000000000, office: at, reason: 'Tetto di spesa raggiunto' }], paused: true, held: 1,
      money: { received: { n: 1, cents: 73200 }, deposits: { n: 2, cents: 100000 }, balances: { n: 0, cents: 0 } },
      cost: { day: { calls: 3, usd: 0.12, unpriced: 0 }, month: { calls: 9, usd: 1.5, unpriced: 1 }, near: [{ office: at, spent: 0.45, estimated: 0, which: 'first', cap_cents: 50 }] } } });
  });
  await page.getByRole('button', { name: 'Aggiorna' }).click();
  await expect(page.locator('#a-today-waiting h3')).toHaveText('Aspetta te (3)');
  await expect(page.locator('[data-todo="quote"]')).toContainText('1.464,00');
  await expect(page.locator('[data-todo="quote"]')).toContainText('Sito <b>Bianchi</b>');     // text, never HTML
  await expect(page.locator('[data-todo="documents"]')).toContainText('2 documenti da approvare');
  await expect(page.locator('#a-today-stopped')).toContainText('Tetto di spesa raggiunto');
  await expect(page.locator('#a-today-stopped')).toContainText('Un lavoro riparte');
  await expect(page.locator('#a-today-money')).toContainText('732,00');
  await expect(page.locator('#a-today-cost')).toContainText('Spesi 0,45 $ su 0,50 $');
  await expect(page.locator('#a-today-reload')).toBeFocused();         // the page is new, the keyboard stays
  await page.locator('[data-todo="contact"] .btn').click();
  await expect(page.getByRole('heading', { name: 'Richieste di contatto' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Richieste' })).toBeFocused();
  await page.getByRole('tab', { name: 'Oggi' }).click();
  await page.locator('[data-todo="quote"] .btn').click();
  await expect(page.locator('#a-offices')).toBeVisible();
  await expect(page.locator(`.a-item[data-id="${o.id}"]`)).toHaveAttribute('aria-current', 'true');
});

test('an office leaves «Oggi» from its page: a change is closed with «Fatto», the rest is put aside, a paid deposit starts the work', async ({ page, office }) => {
  const o = await office.newOffice(), asked = [];
  let view = detail(o.id, { quotes: [2, 1].map(version => ({ ...detail(o.id).quotes[0], id: version, version, status: version === 2 ? 'sent' : 'superseded', deposit_cents: version === 2 ? 73200 : 61000 })),
    questions: [{ id: 7, quote_version: 2, question: 'Meno pagine?', answer: 'Chiedo.', wants_change: true, handled: false, at: 1796000000000 }],
    payments: [{ kind: 'deposit', status: 'paid', method: 'stripe', amount_cents: 61000, paid_at: 1796000000000 }] });
  await page.route(new RegExp(`/api/admin/sessions/${o.id}(/.*)?$`), async r => {
    const what = r.request().url().split(o.id)[1], body = r.request().postDataJSON();
    if (what) asked.push([what, body]);
    if (what === '/questions/7') view = { ...view, questions: [{ ...view.questions[0], handled: body.done }] };
    if (what === '/aside') view = { ...view, session: { ...view.session, set_aside_at: body.aside ? 1796000000000 : null } };
    if (what === '/retry') { view = { ...view, work: { status: 'running', error: null } }; return r.fulfill({ json: { ok: true } }); }
    return r.fulfill({ json: view });
  });
  await login(page, office);
  await page.locator(`.a-item[data-id="${o.id}"]`).click();
  await page.locator('[data-change="7"]').click();
  await expect(page.locator('[data-change="7"]')).toHaveText('Riapri');
  await expect(page.locator('[data-change="7"]')).toBeFocused();
  await page.getByRole('button', { name: 'Metti da parte' }).click();
  await page.locator('#a-dlg-yes').click();
  await expect(page.locator('#a-detail')).toContainText('Messo da parte il');
  await page.getByRole('button', { name: 'Rimetti in Oggi' }).click();
  await expect(page.locator('#a-detail')).not.toContainText('Messo da parte il');
  await page.getByRole('button', { name: 'Avvia il lavoro' }).click();
  await expect(page.locator('#a-dlg-text')).toContainText('ha pagato 610,00');
  await expect(page.locator('#a-dlg-text')).toContainText('versione 2 è 732,00');
  await page.locator('#a-dlg-yes').click();
  await expect(page.getByRole('button', { name: 'Avvia il lavoro' })).toHaveCount(0);
  expect(asked).toEqual([['/questions/7', { done: true }], ['/aside', { aside: true }], ['/aside', { aside: false }], ['/retry', {}]]);
});
