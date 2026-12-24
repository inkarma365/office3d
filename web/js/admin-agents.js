// The admin page, the part about the agents: the team one by one, the instructions for everybody, the skills, and the
// log of the agents in an office's page. admin.js loads after this file and gives it its helpers (`kit`).
// As in admin.js, everything is written with textContent only: a log holds what clients and models wrote.
const createAgentAdmin = kit => {
  'use strict';
  const { $, el, put, clear, api, say, fail, ask, run, btn, many, when, insertAt } = kit;
  const NUM = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 4 }), usd = n => NUM.format(n) + ' $';
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const enc = encodeURIComponent, byName = (a, b) => a.localeCompare(b, 'it');

  // What the server knows, loaded once when the tab opens and kept up to date after each save.
  let data = { agents: [], skills: [], tools: [], models: [], rules: '' };
  const agentForms = new Map(), skillForms = new Map();            // id -> its form: what is typed survives a look elsewhere
  const now = { page: 'team', agent: null, skill: null, rulesDirty: false };
  const page = {};                                                 // the three pages of the tab and their moving parts

  const agentOf = id => data.agents.find(a => a.id === id);
  const defaultSkills = id => data.skills.filter(s => s.agents.includes(id)).map(s => s.id);
  /** The skills an agent really has. `own` is its list, or null for the ones made for it. */
  const skillsOf = (id, own) => own === null ? defaultSkills(id) : data.skills.filter(s => own.includes(s.id)).map(s => s.id);
  const words = text => text.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (search, ...texts) => { const all = texts.join(' ').toLowerCase(); return words(search).every(w => all.includes(w)); };
  /** People with the same role together, in the order of the team. */
  const byRole = list => [...Map.groupBy ? Map.groupBy(list, a => a.role || 'Altri') : list.reduce((m, a) => m.set(a.role || 'Altri', [...(m.get(a.role || 'Altri') || []), a]), new Map())];
  const pill = (cls, text) => el('span', { class: 'pill ' + cls, text });
  const count = (n, max) => `${n.toLocaleString('it-IT')} di ${max.toLocaleString('it-IT')} caratteri`;

  // ---------- the models of OpenRouter ----------
  const modelOf = id => data.models.find(m => m.id === id);
  const priceText = m => m.usd_in === undefined ? 'Prezzo non indicato' : !m.usd_in && !m.usd_out ? 'Gratis' : `${usd(m.usd_in)} letti, ${usd(m.usd_out)} scritti`;
  const TOOLS_WARN = 'Questo modello non sa usare gli strumenti. Un agente li usa per chiedere ai colleghi e per consegnare il lavoro: scegline un altro.';
  /** What there is to know about the chosen model, under its field. */
  function modelFacts(id) {
    const m = modelOf(id);
    if (!data.models.length) return el('p', { class: 'a-note', text: 'L’elenco dei modelli ora non è disponibile. Puoi scrivere il nome a mano.' });
    if (!m) return el('p', { class: 'a-warn', text: id ? 'Questo nome non è nell’elenco di OpenRouter. Controlla che sia scritto bene.' : 'Scegli un modello.' });
    return el('div', { class: 'a-stack' }, el('p', { class: 'a-note', text: `${m.name}. ${m.usd_in === undefined || (!m.usd_in && !m.usd_out) ? priceText(m) : `Per milione di token: ${priceText(m)}`}.${m.tools ? ' Sa usare gli strumenti.' : ''}` }),
      m.tools === false ? el('p', { class: 'a-warn', 'data-no-tools': '', text: TOOLS_WARN }) : null);
  }
  const SHOWN = 40;
  /** A field that searches the list while you type. A name that is not in the list can still be written by hand. */
  function modelPicker(id, onChange) {
    const input = el('input', { class: 'a-in', id, role: 'combobox', 'aria-expanded': 'false', 'aria-controls': id + '-list', 'aria-autocomplete': 'list', autocomplete: 'off', spellcheck: 'false' });
    const box = el('div', { class: 'a-options', id: id + '-list', role: 'listbox', 'aria-label': 'Modelli', hidden: true });
    let active = -1;
    const options = () => [...box.querySelectorAll('[role=option]')];
    const close = () => { box.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
    const pick = value => { input.value = value; close(); onChange(value); };
    function open(search) {
      const found = data.models.filter(m => matches(search, m.id, m.name));
      if (!found.length || (found.length === 1 && found[0].id === search)) return close();   // the whole name is there: nothing left to choose
      put(box, el('p', { class: 'a-note a-options-head', text: 'Prezzi per milione di token: quelli che legge e quelli che scrive' }),
        found.slice(0, SHOWN).map((m, i) => el('div', { class: 'a-option', role: 'option', id: `${id}-${i}`, 'aria-selected': 'false', onmousedown: e => e.preventDefault(), onclick: () => pick(m.id) },
          el('b', { text: m.name }), el('small', { class: 'a-mono', text: m.id }), el('span', { class: 'a-row' }, el('small', { text: priceText(m) }), m.tools === false ? pill('s-idle', 'Senza strumenti') : null))),
        found.length > SHOWN ? el('p', { class: 'a-note a-options-head', text: `Altri ${found.length - SHOWN}: scrivi per cercare.` }) : null);
      box.hidden = false; box.scrollTop = 0; active = -1; input.setAttribute('aria-expanded', 'true');
    }
    const move = step => {
      const list = options(); if (!list.length) return;
      if (active >= 0) list[active].setAttribute('aria-selected', 'false');
      active = (active + step + list.length + (active < 0 && step < 0 ? 1 : 0)) % list.length;
      list[active].setAttribute('aria-selected', 'true'); list[active].scrollIntoView({ block: 'nearest' }); input.setAttribute('aria-activedescendant', list[active].id);
    };
    input.addEventListener('input', () => { onChange(input.value.trim()); open(input.value); });
    input.addEventListener('click', () => { if (box.hidden) { input.select(); open(''); } });
    input.addEventListener('blur', close);
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (box.hidden) open(''); move(e.key === 'ArrowDown' ? 1 : -1); }
      else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); options()[active].click(); }
      else if (e.key === 'Escape' && !box.hidden) { e.preventDefault(); close(); }
    });
    return { input, node: el('div', { class: 'a-picker' }, input, box) };
  }

  // =====================================================================================================
  // LA SQUADRA: the list on the left, one agent on the right
  // =====================================================================================================
  const short = model => String(model || '').split('/').pop();
  function drawTeam() {
    const search = page.teamSearch.value, found = data.agents.filter(a => matches(search, a.name, a.role, a.id, a.model));
    page.teamCount.textContent = search.trim() ? `${found.length} di ${data.agents.length}` : String(data.agents.length);
    // Titles only when they join somebody: while each role has one person, the role is on the card.
    const titles = byRole(data.agents).some(([, list]) => list.length > 1);
    put(page.teamList, found.length ? byRole(found).map(([role, list]) => el('section', { class: 'a-group' }, titles ? el('h3', { text: list.length > 1 ? `${role} (${list.length})` : role }) : null,
      list.map(a => el('button', { type: 'button', class: 'a-item', 'data-agent-item': a.id, 'aria-current': String(a.id === now.agent), onclick: () => openAgent(a.id) },
        el('span', { class: 'a-row' }, el('b', { text: a.name }), agentForms.get(a.id)?.dirty() ? pill('s-waiting', 'Non salvato') : a.custom ? pill('s-thinking', 'Personalizzato') : null), el('small', { text: titles ? short(a.model) : `${role} · ${short(a.model)}` })))))
      : el('p', { class: 'a-muted', text: 'Nessun agente con queste parole.' }));
  }
  /** On a phone the page takes the place of a long list: it starts from its top. */
  const fromTop = () => { if (!matchMedia('(min-width:881px)').matches) scrollTo(0, 0); };
  function openAgent(id, { focus = false } = {}) {
    if (!agentOf(id)) return;
    now.agent = id;
    if (!agentForms.has(id)) agentForms.set(id, agentForm(agentOf(id)));
    const form = agentForms.get(id);
    form.refresh();
    put(page.teamDetail, form.node); page.team.classList.add('open'); drawTeam(); fromTop();
    if (focus) form.node.querySelector('h2').focus();
  }
  /** The server's new version of an agent: the list and the form follow it. */
  function gotAgent(agent, { saved = false } = {}) {
    data.agents = data.agents.map(a => a.id === agent.id ? agent : a);
    agentForms.get(agent.id)?.rebase(agent, saved);
    drawTeam();
  }

  const EFFORT = [['', 'Automatico'], ['low', 'Basso: veloce, costa meno'], ['medium', 'Medio'], ['high', 'Alto: più lento, costa di più']];
  const FIELD_NAMES = ['model', 'effort', 'temperature', 'max_tokens', 'max_steps', 'system_prompt', 'tools', 'skills'];
  const MAX_TEXT = 12000;

  function agentForm(agent) {
    let a = agent, v = {};                                         // a: saved on the server. v: on the screen
    const at = k => `ag-${agent.id}-${k}`, keys = [...FIELD_NAMES, ...a.steps.map(s => 'step:' + s.step)];
    const stepOf = k => a.steps.find(s => 'step:' + s.step === k);
    const saved = k => stepOf(k) ? stepOf(k).text : a[k];
    const base = k => stepOf(k) ? stepOf(k).base ?? stepOf(k).text : a.defaults[k] ?? null;
    const differs = k => !same(v[k], base(k)), changed = () => keys.filter(k => !same(v[k], saved(k)));
    const rows = {};                                               // key -> { draw, back }: how to show the value, and its way back
    keys.forEach(k => { v[k] = saved(k); });

    const flag = pill('s-waiting', 'Non salvato'), custom = pill('s-thinking', 'Personalizzato'), facts = el('div', { 'aria-live': 'polite' }), effortNote = el('p', { class: 'a-note', hidden: true, text: 'Il modello scelto non ragiona prima di rispondere: qui non cambia niente.' });
    const advanced = pill('s-thinking', ''), copyBtn = btn('Copia il modello su altri agenti', () => copyModel(a, v.model), 'sm');
    function mark() {
      for (const k of keys) rows[k].back.hidden = !differs(k);
      flag.hidden = !changed().length; custom.hidden = !keys.some(differs);
      const n = a.steps.filter(s => differs('step:' + s.step)).length;
      advanced.hidden = !n; advanced.textContent = many(n, '1 testo cambiato', 'testi cambiati');
      undo.disabled = saveBtn.disabled = flag.hidden; resetBtn.disabled = custom.hidden;
      const m = modelOf(v.model); effortNote.hidden = !(m && m.reasoning === false && v.effort);
      copyBtn.disabled = !v.model;
    }
    const set = (k, value) => { v[k] = value; mark(); drawTeam(); };
    /** The way back of one field: it shows only when the value on the screen is not the one of the start. */
    const backBtn = (k, label, text = 'Torna al valore di base') => el('button', { type: 'button', class: 'a-back-btn', 'data-back': k, 'aria-label': `${label}: ${text.toLowerCase()}`, text, onclick: () => { set(k, base(k)); rows[k].draw(); } });
    /** One field: label, control, a line that explains it and the way back. */
    function field(k, label, control, hint, draw) {
      const back = backBtn(k, label);
      rows[k] = { back, draw };
      return el('div', { class: 'a-field' }, el('div', { class: 'a-row' }, el('label', { class: 'a-label', for: control.id, text: label }), back), control.closest?.('.a-picker') || control, hint ? el('span', { class: 'a-note', text: hint }) : null);
    }
    function number(k, label, attrs, hint) {
      const input = el('input', { class: 'a-in num', type: 'number', ...attrs });
      input.addEventListener('input', () => set(k, input.value.trim() === '' ? base(k) : Number(input.value)));
      input.addEventListener('blur', () => rows[k].draw());        // an empty field shows again the value it stands for
      return field(k, label, input, hint, () => { input.value = v[k] === null ? '' : String(v[k]); });
    }
    function text(k, label, attrs, hint) {
      const ta = el('textarea', { class: 'a-ta', maxlength: MAX_TEXT, ...attrs }), size = el('span', { class: 'a-note' });
      const tell = () => { size.textContent = count(ta.value.length, MAX_TEXT); };
      ta.addEventListener('input', () => { set(k, ta.value); tell(); });
      const node = field(k, label, ta, hint, () => { ta.value = v[k]; tell(); });
      node.append(size);
      return { node, ta };
    }

    const model = modelPicker(at('model'), value => { set('model', value); put(facts, modelFacts(value)); });
    const effort = el('select', { class: 'a-in', id: at('effort') }, EFFORT.map(([k, t]) => el('option', { value: k, text: t })));
    effort.addEventListener('change', () => set('effort', effort.value || null));

    /** A list of switches. `all` are the choices, `on` the ones that are on, `store` turns them into the value to save. */
    function switches(k, title, all, on, store, details) {
      const box = el('div', { class: 'a-stack' }), tally = el('span', { class: 'a-muted' }), back = backBtn(k, title, k === 'tools' ? 'Dai di nuovo tutti gli strumenti' : 'Torna alle skill di base');
      const draw = () => {
        const list = all(), active = on();
        tally.textContent = list.length ? `${active.length} di ${list.length}` : '';
        put(box, list.map(x => {
          const id = `${at(k)}-${x.id}`, input = el('input', { type: 'checkbox', role: 'switch', id, checked: active.includes(x.id), 'aria-describedby': id + '-d' });
          input.addEventListener('change', () => { const next = list.map(y => y.id).filter(y => y === x.id ? input.checked : on().includes(y)); set(k, store(next)); tally.textContent = `${next.length} di ${list.length}`; });
          return el('div', { class: 'a-switch' }, input, el('div', {}, el('label', { class: 'a-label', for: id, text: x.title }), el('p', { class: 'a-note', id: id + '-d', text: x.text })), details ? details(x) : null);
        }));
      };
      rows[k] = { back, draw };
      return [el('div', { class: 'a-row' }, el('h3', { text: title }), tally, el('span', { class: 'a-grow' }), back), box];
    }
    const tools = switches('tools', 'Strumenti', () => data.tools.map(t => ({ id: t.name, title: t.label, text: t.what })),
      () => data.tools.map(t => t.name).filter(n => v.tools === null || v.tools.includes(n)), next => next.length === data.tools.length ? null : next);   // all of them: also the ones that will come
    const skills = switches('skills', 'Skill', () => {
      const mine = skillsOf(a.id, v.skills);                       // the ones it has come first: with many skills the rest is a long tail
      return [...data.skills].sort((x, y) => mine.includes(y.id) - mine.includes(x.id) || byName(x.title, y.title)).map(s => ({ id: s.id, title: s.title, text: s.use_when }));
    }, () => skillsOf(a.id, v.skills), next => same([...next].sort(), defaultSkills(a.id).sort()) ? null : [...next].sort(),
    x => el('button', { type: 'button', class: 'btn ghost sm', text: 'Leggi', 'aria-label': `Leggi la skill ${x.title}`, onclick: () => { showPage('skills'); openSkill(x.id, { focus: true }); } }));

    const prompt = text('system_prompt', 'Chi è e come lavora', { class: 'a-ta big', id: at('prompt') }, 'È la prima cosa che l’agente legge, in ogni lavoro.');
    const steps = a.steps.map(s => {
      const f = text('step:' + s.step, s.label, { class: 'a-ta mono', id: at('step-' + s.step), rows: 8 }, null);
      f.ta.before(s.placeholders.length ? el('div', { class: 'chips' }, el('span', { class: 'a-note', text: 'Segnaposto (clic per inserire):' }), s.placeholders.map(p => el('button', { type: 'button', class: 'chip', text: `{{${p}}}`, onclick: () => insertAt(f.ta, `{{${p}}}`) })))
        : el('span', { class: 'a-note', text: 'Nessun segnaposto in questo passo.' }));
      f.node.classList.add('a-sub');
      return f.node;
    });

    const saveBtn = btn('Salva', e => run(e.currentTarget, async () => {
      const list = changed(), body = {}, sent = { ...v };
      for (const k of list) if (stepOf(k)) (body.prompts ||= {})[stepOf(k).step] = v[k]; else body[k] = v[k];
      const r = await api('PUT', '/agents/' + enc(a.id), body);
      gotAgent(r.agent, { saved: sent });
      say(`${a.name}: salvato.`);
    }).then(mark), 'primary');                                     // run() turns the button on again: mark() has the last word
    const undo = btn('Annulla', () => { keys.forEach(k => { v[k] = saved(k); }); draw(); drawTeam(); });
    const resetBtn = btn('Riporta tutto alla base', e => run(e.currentTarget, async () => {
      if (!await ask(`Riportare ${a.name} alla base?`, 'Modello, istruzioni, strumenti, skill, testi e valori tornano a quelli di base. Le tue modifiche si perdono.', 'Riporta alla base')) return;
      const r = await api('POST', `/agents/${enc(a.id)}/reset`, {});
      gotAgent(r.agent, { saved: { ...v } });
      say(`${a.name}: tutto è tornato alla base.`);
    }).then(mark), 'ghost');

    const card = (...kids) => el('section', { class: 'a-card a-stack' }, ...kids);
    const node = el('div', { class: 'a-stack', 'data-agent': a.id },
      el('div', { class: 'a-row' }, btn('← Elenco', () => page.team.classList.remove('open'), 'ghost sm a-back'), el('h2', { tabindex: -1, text: a.name }), el('span', { class: 'a-muted', text: a.role || '' }), custom, flag),
      card(el('h3', { text: 'Modello' }), field('model', 'Modello di intelligenza artificiale', model.input, 'Clic per vedere l’elenco, scrivi per cercare.', () => { model.input.value = v.model; put(facts, modelFacts(v.model)); }), facts, el('div', { class: 'a-row' }, copyBtn)),
      card(el('h3', { text: 'Come risponde' }), el('div', { class: 'a-grid' },
        field('effort', 'Ragionamento', effort, 'Quanto pensa prima di rispondere.', () => { effort.value = v.effort || ''; }),
        number('temperature', 'Creatività (0 – 2)', { id: at('temp'), min: 0, max: 2, step: 0.1 }, 'Bassa: risposte precise e simili tra loro. Alta: più varie.'),
        number('max_tokens', 'Lunghezza massima', { id: at('max'), min: 100, max: 8000, step: 50 }, 'In token. 1.000 token sono circa 700 parole.'),
        number('max_steps', 'Passaggi massimi', { id: at('steps'), min: 2, max: 40, step: 1, placeholder: 'Automatico' }, 'Quante volte può agire in un lavoro, da 2 a 40. Vuoto: decide il tipo di lavoro.')), effortNote),
      card(el('h3', { text: 'Le sue istruzioni' }), prompt.node),
      card(...tools, el('p', { class: 'a-note', text: 'Lo strumento per consegnare un lavoro non è qui: fa parte del lavoro e nessuno lo può togliere.' })),
      card(...skills, el('p', { class: 'a-note', text: 'L’agente vede sempre il titolo di queste skill e legge il testo solo quando serve.' })),
      el('details', { class: 'a-card', id: at('advanced') }, el('summary', {}, el('span', { text: 'Avanzate: i testi di ogni passo ' }), advanced),
        el('p', { class: 'a-note', text: 'Il testo che l’agente riceve in ogni passo del lavoro. Di solito non serve toccarlo.' }), steps),
      el('div', { class: 'a-bar' }, saveBtn, undo, el('span', { class: 'a-grow' }), resetBtn));
    function draw() { keys.forEach(k => rows[k].draw()); mark(); }
    draw();
    return {
      node, dirty: () => changed().length > 0,
      /** The skills may be new or have another title. */
      refresh() { rows.skills.draw(); rows.model.draw(); mark(); },
      /** The saved agent changed. What is typed and not saved stays; `saved` is what this form itself sent. */
      rebase(next, sent) {
        const old = Object.fromEntries(keys.map(k => [k, sent ? sent[k] : saved(k)])), typed = v;
        a = next; v = Object.fromEntries(keys.map(k => [k, same(typed[k], old[k]) ? saved(k) : typed[k]]));
        draw();
      },
    };
  }

  /** The same model to several agents at once. The current one keeps what is on its screen. */
  function copyModel(from, model) {
    const others = data.agents.filter(a => a.id !== from.id), chosen = new Set(), m = modelOf(model);
    const yes = btn('', () => run(yes, go), 'primary'), search = el('input', { class: 'a-in', type: 'search', placeholder: 'Cerca per nome o ruolo', 'aria-label': 'Cerca un agente' }), list = el('div', { class: 'a-pick' });
    const tell = () => { yes.textContent = chosen.size ? many(chosen.size, 'Dai il modello a 1 agente', 'agenti: dai il modello') : 'Scegli almeno un agente'; yes.disabled = !chosen.size; };
    const shown = () => others.filter(a => matches(search.value, a.name, a.role, a.id));
    const check = (label, note, on, onchange) => el('label', { class: 'a-check' }, el('input', { type: 'checkbox', checked: on, onchange }), el('span', { text: label }), note ? el('small', { class: 'a-muted', text: note }) : null);
    function draw() {
      const visible = shown();
      const group = (label, people, cls) => { const n = el('div', { class: cls }, check(label, '', people.every(a => chosen.has(a.id)), e => { people.forEach(a => e.target.checked ? chosen.add(a.id) : chosen.delete(a.id)); draw(); })); return n; };
      put(list, visible.length ? group(search.value.trim() ? 'Tutti quelli trovati' : 'Tutti', visible, 'a-pick-all') : el('p', { class: 'a-muted', text: 'Nessun agente con queste parole.' }),
        byRole(visible).map(([role, people]) => el('div', { class: 'a-group' }, people.length > 1 ? group(role, people, 'a-pick-role') : el('h3', { text: role }),
          people.map(a => check(a.name, a.model === model ? 'ha già questo modello' : short(a.model), chosen.has(a.id), e => { e.target.checked ? chosen.add(a.id) : chosen.delete(a.id); draw(); })))));
      tell();
    }
    async function go() {
      const ids = [...chosen]; let done = 0;
      try { for (const id of ids) { gotAgent((await api('PUT', '/agents/' + enc(id), { model })).agent); done++; yes.textContent = `${done} di ${ids.length}…`; } }
      catch (err) { throw new Error(`Modello dato a ${done} agenti su ${ids.length}, poi: ${err.message}`); }
      finally { dlg.close(); }
      say(many(done, `1 agente ora usa ${model}.`, `agenti ora usano ${model}.`));
    }
    const dlg = el('dialog', { class: 'a-dlg', 'aria-labelledby': 'a-copy-title' }, el('h2', { id: 'a-copy-title', text: 'A chi dai questo modello?' }), el('p', { class: 'a-text', text: m && m.name !== model ? `${m.name} (${model})` : model }),
      m && m.tools === false ? el('p', { class: 'a-warn', text: TOOLS_WARN }) : null, search, list, el('div', { class: 'a-row a-end' }, btn('Annulla', () => dlg.close()), yes));
    search.addEventListener('input', draw); dlg.addEventListener('close', () => dlg.remove());
    draw(); document.body.append(dlg); dlg.showModal();
  }

  // =====================================================================================================
  // ISTRUZIONI PER TUTTI
  // =====================================================================================================
  const RULES = `Con i clienti usiamo il «tu» e frasi corte. Niente parole inglesi quando c'è quella italiana.
Non nominiamo mai altri clienti, altre agenzie o i loro prezzi.
Se una richiesta è fuori dai nostri servizi, lo diciamo subito e proponiamo di parlarne con una persona.
Prima di consegnare, rileggi il lavoro: nomi, date e importi devono essere giusti.`;
  function drawRules() {
    const ta = el('textarea', { class: 'a-ta big', id: 'a-rules', maxlength: MAX_TEXT, 'aria-describedby': 'a-rules-size' }), size = el('span', { class: 'a-note', id: 'a-rules-size' });
    ta.value = data.rules;
    const flag = pill('s-waiting', 'Non salvato');
    const mark = () => { now.rulesDirty = ta.value !== data.rules; flag.hidden = !now.rulesDirty; save.disabled = undo.disabled = !now.rulesDirty; size.textContent = count(ta.value.length, MAX_TEXT); };
    const save = btn('Salva', e => run(e.currentTarget, async () => {
      data.rules = (await api('PUT', '/settings', { house_rules: ta.value })).settings.house_rules;
      say(data.rules.trim() ? 'Istruzioni per tutti salvate.' : 'Istruzioni per tutti tolte.');
    }).then(mark), 'primary');
    const undo = btn('Annulla', () => { ta.value = data.rules; mark(); });
    ta.addEventListener('input', mark);
    put(page.rules, el('div', { class: 'a-row' }, el('h2', { text: 'Istruzioni per tutti' }), flag),
      el('section', { class: 'a-card a-stack' }, el('p', { class: 'a-text', text: 'Le regole della casa. Ogni agente le legge prima delle sue istruzioni, in ogni lavoro: anche gli agenti che aggiungerai in futuro.' }),
        el('p', { class: 'a-note', text: 'Le legge anche chi risponde in chat ai clienti: qui non scrivere margini, password o altre cose riservate.' }),
        el('div', { class: 'a-field' }, el('label', { class: 'a-label', for: 'a-rules', text: 'Che cosa vale per tutti' }), ta, size),
        el('div', { class: 'a-row' }, save, undo)),
      el('section', { class: 'a-card a-stack' }, el('h3', { text: 'Un esempio' }), el('p', { class: 'a-doc', text: RULES }),
        el('div', { class: 'a-row' }, btn('Aggiungi l’esempio al testo', () => { ta.value = (ta.value.trim() ? ta.value.trimEnd() + '\n' : '') + RULES; mark(); ta.focus(); }, 'sm')),
        el('p', { class: 'a-note', text: 'Poche regole chiare funzionano meglio di molte. Quello che riguarda un solo agente va nelle sue istruzioni, e il modo di fare un lavoro va in una skill.' })));
    mark();
  }

  // =====================================================================================================
  // SKILL: how a job is done well, written once and given to who needs it
  // =====================================================================================================
  const NEW = '+';                                                 // the form of a skill that is not saved yet
  const LIMITS = { title: 80, use_when: 400, body: 12000 };
  const skillOf = id => data.skills.find(s => s.id === id), usersOf = id => data.agents.filter(a => skillsOf(a.id, a.skills).includes(id));
  const skillPill = s => !s.shipped ? pill('s-working', 'Tua') : s.custom ? pill('s-thinking', 'Modificata') : pill('', 'Di base');
  /** A short name from the title, for the server: free, and only with the letters it accepts. */
  function freshId(title) {
    const stem = title.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 34) || 'skill';
    for (let n = 1; ; n++) { const id = n === 1 ? stem : `${stem}-${n}`; if (!skillOf(id)) return id; }
  }
  function drawSkills() {
    const search = page.skillSearch.value, found = data.skills.filter(s => matches(search, s.title, s.use_when, ...usersOf(s.id).map(a => a.name))).sort((a, b) => byName(a.title, b.title));
    page.skillCount.textContent = search.trim() ? `${found.length} di ${data.skills.length}` : String(data.skills.length);
    const item = (id, title, note, mark) => el('button', { type: 'button', class: 'a-item', 'data-skill-item': id, 'aria-current': String(id === now.skill), onclick: () => openSkill(id) }, el('b', { text: title }), el('span', { class: 'a-row' }, mark, el('small', { text: note })));
    put(page.skillList, skillForms.has(NEW) ? item(NEW, skillForms.get(NEW).title() || 'Skill nuova', 'Non è ancora in elenco', pill('s-waiting', 'Non salvato')) : null,
      found.map(s => { const users = usersOf(s.id); return item(s.id, s.title, users.length > 3 ? `${users.length} agenti` : users.map(a => a.name).join(', ') || 'Nessun agente', skillForms.get(s.id)?.dirty() ? pill('s-waiting', 'Non salvato') : skillPill(s)); }),
      found.length ? null : el('p', { class: 'a-muted', text: data.skills.length ? 'Nessuna skill con queste parole.' : 'Non ci sono ancora skill.' }));
  }
  function openSkill(id, { focus = false, from = null } = {}) {
    if (id !== NEW && !skillOf(id)) return;
    if (id === NEW && from) skillForms.delete(NEW);
    now.skill = id;
    if (!skillForms.has(id)) skillForms.set(id, skillForm(id === NEW ? null : skillOf(id), from));
    const form = skillForms.get(id);
    form.refresh();
    put(page.skillDetail, form.node); page.skills.classList.add('open'); drawSkills(); fromTop();
    if (focus) form.node.querySelector(id === NEW ? 'input' : 'h2').focus();
  }
  async function newSkill(from = null) {
    if (from && skillForms.get(NEW)?.dirty() && !await ask('Lasciare la skill nuova?', 'Stai già scrivendo una skill nuova. Se duplichi questa, quel testo si perde.', 'Duplica lo stesso')) return;
    openSkill(NEW, { focus: true, from });
  }

  function skillForm(skill, from) {
    let s = skill, start = s || { title: '', use_when: '', body: '' };
    const input = { title: el('input', { class: 'a-in', id: 'sk-title', maxlength: LIMITS.title }), use_when: el('textarea', { class: 'a-ta', id: 'sk-when', rows: 3, maxlength: LIMITS.use_when }), body: el('textarea', { class: 'a-ta big', id: 'sk-body', maxlength: LIMITS.body }) };
    const sizes = Object.fromEntries(Object.keys(LIMITS).map(k => [k, el('span', { class: 'a-note' })]));
    const first = from || start;
    for (const k of Object.keys(LIMITS)) input[k].value = from && k === 'title' ? `${first.title.slice(0, LIMITS.title - 8)} (copia)` : first[k];
    // Who has it: saved on each agent, together with the skill. A copy starts with nobody.
    let had = new Set(s ? usersOf(s.id).map(a => a.id) : []), users = new Set(had);
    const values = () => Object.fromEntries(Object.keys(LIMITS).map(k => [k, input[k].value.trim()]));
    const textChanged = () => !same(values(), { title: start.title, use_when: start.use_when, body: start.body }), usersChanged = () => data.agents.filter(a => users.has(a.id) !== had.has(a.id));
    const dirty = () => textChanged() || usersChanged().length > 0;
    const flag = pill('s-waiting', 'Non salvato'), kind = el('span'), title = el('h2', { tabindex: -1 }), who = el('div', { class: 'a-who' }), whoCount = el('span', { class: 'a-muted' });
    function mark() {
      const d = dirty(); flag.hidden = !d; save.disabled = !d; undo.disabled = !d;
      title.textContent = input.title.value.trim() || 'Skill nuova';
      for (const k of Object.keys(LIMITS)) sizes[k].textContent = count(input[k].value.length, LIMITS[k]);
      whoCount.textContent = many(users.size, '1 agente', 'agenti');
      ours.hidden = !(s && s.shipped && s.custom); drop.hidden = !(s && !s.shipped); copy.hidden = !s;
      put(kind, s ? skillPill(s) : null);
    }
    function drawWho() {
      put(who, byRole(data.agents).flatMap(([role, people]) => people.map(a => el('label', { class: 'a-check' },
        el('input', { type: 'checkbox', checked: users.has(a.id), onchange: e => { e.target.checked ? users.add(a.id) : users.delete(a.id); mark(); drawSkills(); } }), el('span', {}, el('span', { text: a.name }), ' ', el('small', { class: 'a-muted', text: role }))))));
    }
    /** Gives the skill to an agent or takes it away: its list, or null when that is the one it starts with. */
    async function give(a, id, on) {
      const next = skillsOf(a.id, a.skills).filter(x => x !== id).concat(on ? id : []).sort();
      gotAgent((await api('PUT', '/agents/' + enc(a.id), { skills: same(next, defaultSkills(a.id).sort()) ? null : next })).agent);
    }
    const save = btn('Salva', e => run(e.currentTarget, async () => {
      const id = s ? s.id : freshId(input.title.value), people = usersChanged();
      if (textChanged()) {
        const r = (await api('PUT', '/skills/' + enc(id), values())).skill;
        data.skills = s ? data.skills.map(x => x.id === id ? r : x) : [...data.skills, r];
        if (!s) { skillForms.delete(NEW); skillForms.set(id, form); if (now.skill === NEW) now.skill = id; }
        s = start = r;
      }
      try { for (const a of people) { await give(agentOf(a.id), id, users.has(a.id)); users.has(a.id) ? had.add(a.id) : had.delete(a.id); } }
      finally { mark(); drawSkills(); }
      say(`«${s.title}»: salvata.`);
    }).then(mark), 'primary');
    const undo = btn('Annulla', () => {
      if (!s) { skillForms.delete(NEW); now.skill = null; put(page.skillDetail, emptySkill()); page.skills.classList.remove('open'); return drawSkills(); }
      for (const k of Object.keys(LIMITS)) input[k].value = start[k];
      users = new Set(had); drawWho(); mark(); drawSkills();
    });
    const copy = btn('Duplica', () => newSkill({ ...values() }));
    const gone = async (question, text, yes, done) => {
      if (!await ask(question, text, yes)) return;
      const r = (await api('DELETE', '/skills/' + enc(s.id))).skill;
      data.skills = r ? data.skills.map(x => x.id === r.id ? r : x) : data.skills.filter(x => x.id !== s.id);
      skillForms.delete(s.id); say(done);
      if (r) return openSkill(r.id);
      for (const a of data.agents) if (a.skills?.includes(s.id)) gotAgent({ ...a, skills: a.skills.filter(x => x !== s.id) });   // as the server did
      now.skill = null; put(page.skillDetail, emptySkill()); page.skills.classList.remove('open'); drawSkills();
    };
    const ours = btn('Torna al testo di base', e => run(e.currentTarget, () => gone('Tornare al testo di base?', 'Il titolo, quando si usa e il testo tornano come all’inizio. Le tue modifiche si perdono. Gli agenti che la usano restano gli stessi.', 'Torna al testo di base', 'La skill è tornata al testo di base.')));
    const drop = btn('Elimina', e => run(e.currentTarget, () => { const n = usersOf(s.id).length; return gone('Eliminare la skill?', `«${s.title}» sparisce dall’elenco${n ? ` e ${many(n, '1 agente non la ha più', 'agenti non la hanno più')}` : ''}. Non si può tornare indietro.`, 'Elimina', 'Skill eliminata.'); }), 'a-stop');
    const field = (k, label, hint) => el('div', { class: 'a-field' }, el('label', { class: 'a-label', for: input[k].id, text: label }), hint ? el('span', { class: 'a-note', text: hint }) : null, input[k], sizes[k]);
    const node = el('div', { class: 'a-stack' },
      el('div', { class: 'a-row' }, btn('← Elenco', () => page.skills.classList.remove('open'), 'ghost sm a-back'), title, kind, flag),
      el('section', { class: 'a-card a-stack' }, field('title', 'Titolo'), field('use_when', 'Quando si usa', 'L’agente legge solo questo e il titolo per capire se gli serve. Per esempio: «Quando scrivi una mail a un cliente».'),
        field('body', 'Testo', 'Come si fa bene questo lavoro: i passi, che cosa controllare, che cosa non fare.')),
      el('section', { class: 'a-card a-stack' }, el('div', { class: 'a-row' }, el('h3', { text: 'Chi la usa' }), whoCount), who),
      el('div', { class: 'a-bar' }, save, undo, el('span', { class: 'a-grow' }), copy, ours, drop));
    node.addEventListener('input', e => { if (Object.values(input).includes(e.target)) { mark(); drawSkills(); } });
    drawWho();
    const form = { node, dirty, title: () => input.title.value.trim(),
      /** An agent's page may have given or taken this skill meanwhile: what was not touched here follows it. */
      refresh() { const real = new Set(s ? usersOf(s.id).map(a => a.id) : []); for (const a of data.agents) if (users.has(a.id) === had.has(a.id)) real.has(a.id) ? users.add(a.id) : users.delete(a.id); had = real; drawWho(); mark(); } };
    mark();
    return form;
  }
  const emptySkill = () => el('p', { class: 'a-muted a-empty', text: 'Scegli una skill dall’elenco, oppure scrivine una nuova.' });

  // ---------- the tab: three pages, one row of buttons ----------
  const PAGES = [['team', 'La squadra'], ['rules', 'Istruzioni per tutti'], ['skills', 'Skill']];
  function showPage(name) {
    now.page = name;
    for (const [k] of PAGES) { page[k].hidden = k !== name; page.tabs[k].setAttribute('aria-selected', String(k === name)); }
    if (name === 'team') { drawTeam(); if (now.agent) agentForms.get(now.agent)?.refresh(); }
    if (name === 'skills') { drawSkills(); if (now.skill) skillForms.get(now.skill)?.refresh(); }
  }
  const split = (id, title, counter, search, list, detail, extra) => el('section', { class: 'a-split', id }, el('aside', { class: 'a-list-col' },
    el('div', { class: 'a-row' }, el('h2', { text: title }), counter, el('span', { class: 'a-grow' }), extra), search, list), detail);
  const searchBox = (label, onsearch) => el('input', { class: 'a-in', type: 'search', placeholder: label, 'aria-label': label, oninput: onsearch });

  async function load() {
    const root = $('a-agents');
    try {
      const [agents, models, skills, tools, settings] = await Promise.all([api('GET', '/agents'), api('GET', '/models').catch(() => ({ models: [] })), api('GET', '/skills'), api('GET', '/tools'), api('GET', '/settings')]);
      data = { agents: agents.agents, models: models.models || [], skills: skills.skills, tools: tools.tools, rules: settings.settings.house_rules || '' };
      agentForms.clear(); skillForms.clear(); now.rulesDirty = false;
      if (!agentOf(now.agent)) now.agent = null;
      now.skill = null;
      page.tabs = Object.fromEntries(PAGES.map(([k, t]) => [k, el('button', { type: 'button', role: 'tab', 'aria-selected': 'false', text: t, onclick: () => showPage(k) })]));
      Object.assign(page, { teamCount: el('span', { class: 'a-muted' }), teamList: el('div', { class: 'a-list' }), skillCount: el('span', { class: 'a-muted' }), skillList: el('div', { class: 'a-list' }) });
      page.teamSearch = searchBox('Cerca nome, ruolo o modello', drawTeam); page.skillSearch = searchBox('Cerca una skill', drawSkills);
      page.teamDetail = el('article', { class: 'a-detail' }, el('p', { class: 'a-muted a-empty', text: 'Scegli un agente dall’elenco.' })); page.skillDetail = el('article', { class: 'a-detail' }, emptySkill());
      page.team = split('a-team-page', 'Agenti', page.teamCount, page.teamSearch, page.teamList, page.teamDetail);
      page.skills = split('a-skills-page', 'Skill', page.skillCount, page.skillSearch, page.skillList, page.skillDetail, btn('Nuova skill', () => newSkill(), 'sm primary'));
      page.rules = el('section', { class: 'a-page', id: 'a-rules-page' });
      put(root, el('div', { class: 'seg', role: 'tablist', 'aria-label': 'Sezioni degli agenti' }, Object.values(page.tabs)), page.team, page.rules, page.skills);
      drawRules(); showPage(now.page);
      // On a desktop the first agent opens by itself; on a phone the list comes first.
      if (matchMedia('(min-width:881px)').matches) openAgent(now.agent || data.agents[0].id);
      return true;
    } catch (err) { fail(err); return false; }
  }

  // =====================================================================================================
  // REGISTRO DEGLI AGENTI: in an office's page, who did what and who asked whom
  // =====================================================================================================
  const KINDS = { riunione: 'Guida la riunione', stima: 'Stima le sue ore', piano: 'Scrive il piano di lavoro', preventivo: 'Scrive il preventivo', consulto: 'Risponde a un collega', lavoro: 'Lavora a una bozza',
    controllo: 'Controlla una bozza', cliente: 'Risponde al cliente' };
  // The tools that every step has by itself: they are not in the list the admin turns on and off.
  const OWN_TOOLS = { convoca: 'Chiamare i colleghi', chiudi_riunione: 'Chiudere la riunione', consegna_stima: 'Consegnare la stima', consegna_piano: 'Consegnare il piano', consegna_preventivo: 'Consegnare il preventivo',
    consegna_bozza: 'Consegnare la bozza', consegna_controllo: 'Consegnare il controllo', rispondi_al_cliente: 'Rispondere al cliente' };
  const RUN = { queued: ['s-idle', 'In coda'], running: ['s-working', 'Al lavoro'], waiting: ['s-waiting', 'Aspetta una risposta'], done: ['s-done', 'Finito'], failed: ['a-stopped', 'Fermo per un errore'], cancelled: ['s-idle', 'Annullato'] };
  const kindName = k => Object.hasOwn(KINDS, k) ? KINDS[k] : String(k);
  const runPill = s => { const [cls, text] = Object.hasOwn(RUN, s) ? RUN[s] : ['s-idle', String(s)]; return pill(cls, text); };

  /** Any JSON value as something to read: names and values, lists, plain text. */
  function valueNode(v, depth = 0) {
    if (v === null || v === undefined || v === '') return el('span', { class: 'a-muted', text: '—' });
    if (typeof v === 'boolean') return el('span', { text: v ? 'sì' : 'no' });
    if (typeof v !== 'object') return el('span', { class: 'a-text', text: String(v) });
    if (depth > 5) return el('span', { class: 'a-text a-mono', text: JSON.stringify(v) });
    if (Array.isArray(v)) return v.length ? el('ul', { class: 'a-ul' }, v.map(x => el('li', {}, valueNode(x, depth + 1)))) : el('span', { class: 'a-muted', text: 'niente' });
    const entries = Object.entries(v);
    return entries.length ? el('dl', { class: 'a-kv' }, entries.map(([k, x]) => [el('dt', { text: k.replaceAll('_', ' ') }), el('dd', {}, valueNode(x, depth + 1))])) : el('span', { class: 'a-muted', text: 'niente' });
  }
  const jsonOr = text => { try { return JSON.parse(text); } catch { return text; } };
  const LONG = 700;
  /** A long text starts closed: the conversation can be read at a glance. */
  const folded = (key, title, text, node) => text.length > LONG ? el('details', { 'data-k': key }, el('summary', { text: `${title} (${text.length.toLocaleString('it-IT')} caratteri)` }), node) : [el('b', { text: title }), node];

  function conversation(r) {
    const { run: job, events } = r, messages = events.filter(e => e.type === 'message'), results = new Map(messages.filter(e => e.data.role === 'tool').map(e => [e.data.tool_call_id, e]));
    const block = (e, cls, ...kids) => el('div', { class: 'a-say ' + cls, 'data-say': e.data.role || e.type }, ...kids), shown = new Set();
    const textNode = t => el('div', { class: 'a-text', text: t });
    function toolNode(c, e, i) {
      const fn = c.function || {}, tool = data.tools.find(t => t.name === fn.name), answer = results.get(c.id), args = jsonOr(fn.arguments || '{}'), key = `${e.seq}-${i}`;
      if (answer) shown.add(answer.seq);
      const out = answer && jsonOr(String(answer.data.content ?? '')), about = out && typeof out === 'object' && !Array.isArray(out), wrong = about && out.ok === false;
      if (about && typeof out.ok === 'boolean') delete out.ok;      // the title already says if it did not work
      const told = about && !Object.keys(out).length ? el('span', { text: wrong ? 'Non riuscito' : 'Fatto' }) : valueNode(out);
      return el('div', { class: 'a-tool' }, el('div', { class: 'a-row' }, el('b', { text: tool || Object.hasOwn(OWN_TOOLS, fn.name) ? `Usa: ${tool ? tool.label : OWN_TOOLS[fn.name]}` : `Usa lo strumento «${fn.name || '?'}»` }), wrong ? pill('a-stopped', 'Non riuscito') : null),
        args && typeof args === 'object' && !Object.keys(args).length ? null : folded(key + 'a', 'Che cosa chiede', fn.arguments || '', valueNode(args)),
        answer ? folded(key + 'r', 'Risultato', String(answer.data.content ?? ''), told) : el('p', { class: 'a-muted', text: 'Il risultato non è ancora arrivato.' }));
    }
    let first = true;
    return el('div', { class: 'a-stack' }, events.map(e => {
      const d = e.data;
      if (e.type === 'system') return block(e, 'sys', el('details', { 'data-k': 's' + e.seq }, el('summary', { text: `Le istruzioni che ha letto${d.model ? ` (modello ${d.model})` : ''}` }), textNode(String(d.text ?? ''))));
      if (e.type === 'note') return block(e, 'sys', d.failed ? el('p', { class: 'a-err', text: `Si è fermato: ${d.failed}` }) : valueNode(d));
      if (d.role === 'user') {
        const title = d.nudge ? 'Richiamo del sistema' : first ? 'Che cosa deve fare' : 'Messaggio'; if (!d.nudge) first = false;
        return block(e, 'in', folded('u' + e.seq, title, String(d.content ?? ''), textNode(String(d.content ?? ''))));
      }
      if (d.role === 'assistant') return block(e, 'out', el('b', { text: job.name }), d.content ? textNode(String(d.content)) : null, (Array.isArray(d.tool_calls) ? d.tool_calls : []).map((c, i) => toolNode(c, e, i)));
      return shown.has(e.seq) ? null : block(e, 'sys', el('b', { text: 'Risultato' }), valueNode(jsonOr(String(d.content ?? ''))));
    }), events.length ? null : el('p', { class: 'a-muted', text: 'Non c’è ancora niente da leggere.' }));
  }

  /** The block in the office's page. It loads when it is opened, and again each time the page refreshes. */
  function runsBlock(office) {
    const body = el('div', { class: 'a-stack' }), box = el('details', { class: 'a-card', id: 'a-runs', 'data-office': office }, el('summary', {}, el('h3', { text: 'Registro degli agenti' })), body);
    const at = `/sessions/${enc(office)}/runs`;
    let openId = null, seen = '', openNode = null, turn = 0;
    async function open(id) {
      if (openId === id) { openId = null; openNode = null; return load(); }
      openId = id; openNode = null; seen = '';
      await load();
    }
    function tree(runs) {
      const names = new Map(runs.map(r => [r.id, r.name])), kids = Map.groupBy ? Map.groupBy(runs, r => names.has(r.parent) ? r.parent : null) : runs.reduce((m, r) => { const k = names.has(r.parent) ? r.parent : null; return m.set(k, [...(m.get(k) || []), r]); }, new Map());
      const branch = parent => el('ul', { class: 'a-tree' }, (kids.get(parent) || []).map(r => el('li', {},
        el('button', { type: 'button', class: 'a-item', 'data-run': r.id, 'aria-expanded': String(r.id === openId), onclick: () => open(r.id).catch(fail) },
          el('span', { class: 'a-row' }, el('b', { text: r.name }), el('span', { text: kindName(r.kind) }), runPill(r.status)),
          el('small', { text: [parent !== null && `Chiesto da ${names.get(parent)}`, many(r.steps, '1 passaggio', 'passaggi'), when(r.created_at)].filter(Boolean).join(' · ') }),
          r.error ? el('small', { class: 'a-err', text: r.error }) : null),
        r.id === openId && openNode ? openNode : null, kids.has(r.id) ? branch(r.id) : null)));
      return branch(null);
    }
    async function load() {
      const mine = ++turn, { runs } = await api('GET', at), r = runs.find(x => x.id === openId);
      const stamp = r ? `${r.id} ${r.status} ${r.steps} ${r.updated_at}` : '';
      let node = r ? openNode : null;
      if (r && (stamp !== seen || !node)) {
        const kept = node ? [...node.querySelectorAll('details[open]')].map(d => d.dataset.k) : [];
        node = el('div', { class: 'a-run', id: 'a-run-open' }, conversation(await api('GET', `${at}/${r.id}`)));
        node.querySelectorAll('details').forEach(d => { d.open = kept.includes(d.dataset.k); });
      }
      if (mine !== turn) return;                                   // a newer click or refresh has the last word
      openNode = node; seen = stamp; if (!r) openId = null;
      const held = body.contains(document.activeElement) ? document.activeElement.dataset.run : null;
      put(body, el('p', { class: 'a-note', text: runs.length ? 'Chi ha lavorato, chi ha chiesto a chi, e a che punto è. Apri un lavoro per leggere tutto quello che è stato detto e fatto.' : 'Nessun lavoro nel registro per ora. Qui compare ogni lavoro che gli agenti fanno con i loro strumenti.' }), runs.length ? tree(runs) : null);
      if (held) body.querySelector(`[data-run="${held}"]`)?.focus({ preventScroll: true });
    }
    box.addEventListener('toggle', e => {
      if (e.target !== box || !box.open) return;                   // the texts inside open and close too
      if (!body.firstChild) put(body, el('p', { class: 'a-muted', text: 'Carico il registro…' }));
      // The words of the tools are loaded with the agents' tab: without that tab they come from here.
      (data.tools.length ? Promise.resolve() : api('GET', '/tools').then(t => { data.tools = t.tools; })).then(load).catch(fail);
    });
    box.reload = () => { if (box.open) load().catch(() => {}); };
    return box;
  }

  return {
    load, runsBlock,
    dirty: () => now.rulesDirty || [...agentForms.values(), ...skillForms.values()].some(f => f.dirty()),
    forget() { agentForms.clear(); skillForms.clear(); now.rulesDirty = false; now.agent = now.skill = null; now.page = 'team'; clear($('a-agents')); },
  };
};
