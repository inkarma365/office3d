// The admin page (/admin): offices, agents and settings. One plain script, no framework.
// Layout of this file: helpers, api(), the mapping data -> page (one function per block), then the three sections.
// Everything that comes from the server or from a model is untrusted: it is written with textContent only (see el()).
(() => {
  'use strict';

  // ---------- small helpers ----------
  const $ = id => document.getElementById(id);

  /** Builds an element. Strings become text nodes; there is no innerHTML anywhere in this file. */
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'readOnly') n[k] = v;
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    const add = k => {
      if (k === null || k === undefined || k === false) return;
      if (Array.isArray(k)) return k.forEach(add);
      n.append(k instanceof Node ? k : document.createTextNode(String(k)));
    };
    kids.forEach(add);
    return n;
  }
  const clear = n => { while (n.firstChild) n.firstChild.remove(); return n; };
  const put = (n, ...kids) => { clear(n).append(...kids.flat().filter(Boolean)); return n; };

  const EUR = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', useGrouping: 'always' });
  const money = cents => EUR.format((Number(cents) || 0) / 100);
  const DATE = new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeStyle: 'short' });
  const when = ms => (Number.isFinite(Number(ms)) && Number(ms) > 0 ? DATE.format(new Date(Number(ms))) : '—');
  const eurText = cents => ((Number(cents) || 0) / 100).toFixed(2).replace('.', ',');
  /** "1.234,56", "1234,56" and "1234.56" all work. NaN when it is not a number. */
  function parseEuro(text) {
    let s = String(text).replace(/[€\s]/g, '');
    if (!s) return NaN;
    s = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
    return /^\d+(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : NaN;
  }

  const STAGES = {
    brief: ['Richiesta ricevuta', 's-idle'], meeting: ['Riunione della squadra', 's-thinking'],
    quote_draft: ['Preventivo da approvare', 's-waiting'], quote: ['Preventivo inviato', 's-waiting'],
    accepted: ['Preventivo accettato', 's-working'], paid: ['Acconto pagato', 's-working'], working: ['Al lavoro', 's-working'],
    review: ['In revisione', 's-thinking'], done: ['Consegnato', 's-done'], settled: ['Saldo pagato', 's-done'],
  };
  const stageName = s => (STAGES[s] ? STAGES[s][0] : String(s || '—'));
  const stagePill = s => el('span', { class: 'pill ' + (STAGES[s] ? STAGES[s][1] : 's-idle'), text: stageName(s) });
  const MEETING = {
    pending: 'In attesa di partire', running: 'In corso', done: 'Conclusa', error: 'Ferma per un errore',
    waiting: 'In attesa del via (limite di riunioni al giorno raggiunto)',
  };
  const WORK = { idle: 'Non ancora partito', running: 'In corso', done: 'Finito', error: 'Fermo per un errore' };
  const BRIEF_LABELS = { nome: 'Nome', azienda: 'Azienda', email: 'Email', telefono: 'Telefono', progetto: 'Progetto', descrizione: 'Descrizione', tempi: 'Tempi', budget: 'Budget', servizi: 'Servizi' };

  // ---------- api(): the only place that talks to the server ----------
  class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }
  async function api(method, path, body) {
    let r;
    try {
      r = await fetch('/api/admin' + path, {
        method, credentials: 'same-origin',
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { throw new ApiError(0, 'Il server non risponde. Controlla la connessione e riprova.'); }
    let data = null;
    try { data = await r.json(); } catch { /* an answer without a body */ }
    if (r.status === 401 && path !== '/login') { showLogin(); throw new ApiError(401, 'La sessione è scaduta: scrivi di nuovo la password.'); }
    if (!r.ok) throw new ApiError(r.status, (data && data.error) || `Qualcosa non ha funzionato (errore ${r.status}).`);
    return data || {};
  }

  // ---------- messages, confirmation, leaving ----------
  let msgTimer = 0;
  function say(text, kind = 'ok') {
    const m = $('a-msg');
    m.textContent = text; m.className = 'a-msg ' + kind; m.hidden = false;
    clearTimeout(msgTimer);
    if (kind !== 'bad') msgTimer = setTimeout(() => { m.hidden = true; }, 6000);
  }
  const fail = err => { if (!(err instanceof ApiError && err.status === 401)) say(err.message || 'Qualcosa non ha funzionato.', 'bad'); };

  function ask(title, text, yes = 'Conferma') {
    const dlg = $('a-dlg');
    $('a-dlg-title').textContent = title; $('a-dlg-text').textContent = text; $('a-dlg-yes').textContent = yes;
    return new Promise(resolve => {
      const done = ok => { dlg.close(); $('a-dlg-yes').onclick = $('a-dlg-no').onclick = null; dlg.onclose = null; resolve(ok); };
      $('a-dlg-yes').onclick = () => done(true);
      $('a-dlg-no').onclick = () => done(false);
      dlg.onclose = () => { $('a-dlg-yes').onclick = $('a-dlg-no').onclick = null; resolve(false); };   // Esc
      dlg.showModal();
    });
  }
  /** Runs fn with the button disabled; shows the server's error text when it fails. */
  async function run(btn, fn) {
    if (btn) btn.disabled = true;
    try { return await fn(); } catch (err) { fail(err); } finally { if (btn) btn.disabled = false; }
  }
  const btn = (label, onclick, cls = '', extra = {}) => el('button', { type: 'button', class: 'btn ' + cls, onclick, text: label, ...extra });

  const state = { tab: 'today', office: null, view: null, quoteDirty: false, docDirty: false, teamDirty: false, agentsLoaded: false, settingsLoaded: false, secret: null };
  const dirtyAgents = new Set();
  window.addEventListener('beforeunload', e => {
    if (dirtyAgents.size || state.quoteDirty || state.docDirty || state.teamDirty || state.settingsDirty) { e.preventDefault(); e.returnValue = ''; }
  });

  // ---------- login ----------
  function showLogin() {
    if ($('a-dlg').open) $('a-dlg').close();                       // a question about a page that is no longer there
    $('a-boot').hidden = true; $('a-app').hidden = true; $('a-login').hidden = false;
    state.office = null; state.view = null;
    $('a-password').focus();
  }
  function showApp() {
    $('a-boot').hidden = true; $('a-login').hidden = true; $('a-app').hidden = false;
    loadPower();
    openTab(state.tab);
  }
  $('a-login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const err = $('a-login-err'); err.textContent = '';
    try {
      await api('POST', '/login', { password: $('a-password').value });
      $('a-password').value = '';
      showApp();
    } catch (ex) { err.textContent = ex.message; }
  });
  $('a-logout').addEventListener('click', async () => {
    if (dirtyAgents.size || state.quoteDirty || state.docDirty || state.teamDirty || state.settingsDirty) {
      if (!await ask('Uscire senza salvare?', 'Ci sono modifiche non salvate. Se esci, si perdono.', 'Esci')) return;
    }
    try { await api('POST', '/logout', {}); } catch { /* leaving anyway */ }
    dirtyAgents.clear(); state.quoteDirty = false; state.docDirty = false; state.teamDirty = false; state.settingsDirty = false;
    state.agentsLoaded = false; state.settingsLoaded = false;
    showLogin();
  });

  // ---------- tabs ----------
  function openTab(name) {
    state.tab = name;
    for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
    for (const t of ['today', 'offices', 'contacts', 'agents', 'settings']) $('a-' + t).hidden = t !== name;
    if (name === 'today') loadToday();
    if (name === 'offices') loadList();
    if (name === 'contacts') loadContacts();
    if (name === 'agents' && !state.agentsLoaded) loadAgents();
    if (name === 'settings' && !state.settingsLoaded) loadSettings();
  }
  for (const b of document.querySelectorAll('[data-tab]')) b.addEventListener('click', () => { openTab(b.dataset.tab); loadPower(); });

  // ---------- «Ferma tutti»: at the top, on every tab ----------
  function showPower(paused) {
    const btn = $('a-power-btn'), pill = $('a-power-state');
    state.paused = paused;
    pill.textContent = paused ? 'Agenti fermi' : 'Agenti attivi'; pill.className = 'pill ' + (paused ? 'a-stopped' : 's-done');
    btn.textContent = paused ? 'Riaccendi' : 'Ferma tutti'; btn.className = 'btn ' + (paused ? 'primary' : 'a-stop');
    $('a-power').hidden = false;
  }
  let powerAsk = 0;                                                // a slow, older answer must never repaint a newer state
  async function loadPower() {
    const turn = ++powerAsk;
    try {
      const paused = !!((await api('GET', '/settings')).settings || {}).agents_paused;
      if (turn === powerAsk) showPower(paused);
    } catch (err) { fail(err); }
  }
  // Stopping never asks: it must work at once. Restarting asks, because the work that waited starts again and costs.
  $('a-power-btn').addEventListener('click', e => run(e.currentTarget, async () => {
    const stop = !state.paused;
    if (!stop && !await ask('Riaccendere gli agenti?', 'Nina torna a rispondere e il lavoro rimasto in pausa riparte da solo, un ufficio dopo l’altro. Usa i modelli: ha un costo.', 'Riaccendi')) return;
    powerAsk++;
    const saved = (await api('PUT', '/settings', { agents_paused: stop })).settings;
    powerAsk++;
    showPower(!!saved.agents_paused);
    say(stop ? 'Agenti fermi: da ora nessuna richiesta parte per i modelli. Chi scrive a Nina legge l’invito a mandare una mail.' : 'Agenti attivi: quello che era in pausa riparte da solo.');
    if (state.office) loadOffice(state.office, { quiet: true });
    if (state.tab === 'today') loadToday({ quiet: true });
  }));

  // =====================================================================================================
  // OGGI: what waits for you, what is stopped, the money, what the models cost, the agents (server/today.js)
  // =====================================================================================================
  let todayAsk = 0;                                                // a slow, older answer must never repaint a newer one
  async function loadToday({ quiet = false, auto = false } = {}) {
    const turn = ++todayAsk, box = $('a-today');
    if (!box.firstChild) put(box, el('p', { class: 'a-muted', text: 'Carico la giornata…' }));
    try {
      const d = await api('GET', '/today');
      if (turn !== todayAsk) return;
      const held = box.contains(document.activeElement);
      if (held && auto) return;                                    // the keyboard came here while the answer was on its way
      renderToday(d);
      if (held) $('a-today-reload').focus();
    } catch (err) { if (!quiet) fail(err); }
  }
  // While the page is in front, once a minute. Not while a button of the page has the keyboard: it would lose it.
  setInterval(() => {
    if (document.hidden || state.tab !== 'today' || $('a-app').hidden || $('a-today').contains(document.activeElement)) return;
    loadToday({ quiet: true, auto: true });
  }, 60000);
  // The button that was pressed is gone with its page: the keyboard goes to the tab that opened.
  const goTab = name => { openTab(name); document.querySelector(`[data-tab="${name}"]`).focus(); };
  const goOffice = id => { goTab('offices'); openOffice(id); };
  const many = (n, one, more) => n === 1 ? one : `${n} ${more}`;
  const TODO = {
    contact: x => [x.question ? `${x.name || 'Un cliente'} aspetta una risposta sul preventivo` : `${x.name || 'Una persona'} vuole parlare con una persona`, x.text],
    change: () => ['Il cliente chiede una modifica al preventivo', 'Leggi le sue domande. Manda una nuova versione oppure, se non serve, premi «Fatto» accanto alla domanda.'],
    quote: x => [`Preventivo da approvare: ${money(x.total_cents)}`, 'Il cliente non lo vede finché non lo approvi.' + (x.questions ? ` Prima puoi mandargli ${many(x.questions, 'una domanda', 'domande')} della squadra.` : '')],
    answers: x => [many(x.n, 'Il cliente ha risposto a una domanda della squadra', 'risposte del cliente alla squadra'), 'Guarda se cambiano il preventivo.'],
    drafts: x => [many(x.n, 'Una bozza da leggere', 'bozze da leggere'), 'Il cliente non la vede finché non la mandi.'],
    questions: x => [many(x.n, 'Una domanda per il cliente', 'domande per il cliente'), 'Un agente aspetta la risposta per andare avanti: mandala tu.'],
    documents: x => [many(x.n, 'Un documento da approvare', 'documenti da approvare'), 'Il cliente non li vede finché non li approvi.'],
    meeting: () => ['La riunione aspetta il tuo via', 'Quel giorno le riunioni automatiche avevano raggiunto il limite. Apri l’ufficio e premi «Riprova».'],
    expired: () => ['Preventivo scaduto senza risposta', 'Il cliente non può più pagarlo online. Mandagli una nuova versione, oppure metti da parte l’ufficio.'],
    paid: x => [`Acconto pagato, ma il lavoro non è partito: ${money(x.amount_cents)}`, 'Di solito succede quando il cliente paga una versione sostituita del preventivo. Apri l’ufficio, controlla e premi «Avvia il lavoro».'],
    deliver: () => ['Lavoro pronto da consegnare', 'I documenti sono tutti approvati. Dopo la consegna porta la fase a «Consegnato»: il cliente riceve la mail per il saldo.'],
  };
  function todoRow(x, title, text) {
    const open = x.kind === 'contact' ? btn('Vedi richiesta', () => goTab('contacts'), 'sm') : btn('Apri', () => goOffice(x.office.id), 'sm', { 'aria-label': `Apri ${x.office.project || 'l’ufficio'}` });
    return el('div', { class: 'a-todo a-sub', 'data-todo': x.kind }, el('div', {}, el('b', { text: title }), text ? el('p', { class: 'a-text', text }) : null,
      el('small', { class: 'a-muted', text: [x.office ? x.office.project || 'Senza nome' : 'Lobby', x.office && x.office.client, when(x.at)].filter(Boolean).join(' · ') })), open);
  }
  const num = (label, value, note) => el('div', { class: 'a-num' }, el('span', { class: 'a-muted', text: label }), el('b', { text: value }), note ? el('span', { class: 'a-note', text: note }) : null);
  function renderToday(d) {
    const { money: m, cost: c } = d, waiting = d.waiting || [], stopped = d.stopped || [];
    const held = d.paused ? el('p', { class: 'a-warn', text: 'Gli agenti sono fermi: li hai fermati con «Ferma tutti». ' + (d.held ? many(d.held, 'Un lavoro riparte', 'lavori ripartono') + ' quando premi «Riaccendi».' : 'Nessun lavoro è rimasto a metà.') }) : null;
    put($('a-today'),
      el('div', { class: 'a-row' }, el('h2', { text: 'Oggi' }), el('span', { class: 'a-grow' }), el('small', { class: 'a-muted', text: `Aggiornato: ${when(d.at)}` }), btn('Aggiorna', () => loadToday(), 'sm', { id: 'a-today-reload' })),
      el('section', { class: 'a-card', id: 'a-today-waiting' }, el('h3', { text: waiting.length ? `Aspetta te (${waiting.length}${d.more ? ' o più' : ''})` : 'Aspetta te' }),
        waiting.length ? waiting.map(x => todoRow(x, ...TODO[x.kind](x))) : el('p', { class: 'a-muted', text: 'Niente: hai fatto tutto.' })),
      el('section', { class: 'a-card', id: 'a-today-stopped' }, el('h3', { text: stopped.length ? `Fermo (${stopped.length})` : 'Fermo' }), held,
        stopped.map(x => todoRow(x, x.kind === 'meeting' ? 'La riunione si è fermata' : 'Il lavoro si è fermato', x.reason)),
        !stopped.length && !held ? el('p', { class: 'a-muted', text: 'Niente è fermo.' }) : null),
      el('section', { class: 'a-card', id: 'a-today-money' }, el('h3', { text: 'Soldi' }), el('div', { class: 'a-grid' },
        num(`Ricevuti in ${d.days} giorni`, money(m.received.cents), many(m.received.n, '1 pagamento', 'pagamenti')),
        num('Acconti in attesa', money(m.deposits.cents), many(m.deposits.n, '1 preventivo dal cliente', 'preventivi dal cliente')),
        num('Saldi da ricevere', money(m.balances.cents), many(m.balances.n, '1 lavoro consegnato', 'lavori consegnati')))),
      el('section', { class: 'a-card', id: 'a-today-cost' }, el('h3', { text: 'Costo dell’AI' }), el('div', { class: 'a-grid' },
        num('Ultime 24 ore', usdText(c.day.usd), many(c.day.calls, '1 risposta', 'risposte')), num(`Ultimi ${d.days} giorni`, usdText(c.month.usd), many(c.month.calls, '1 risposta', 'risposte'))),
        c.month.unpriced ? el('p', { class: 'a-note', text: `Il totale vero può essere un po’ più alto: per ${many(c.month.unpriced, 'una risposta', 'risposte')} il prezzo non è arrivato.` }) : null,
        c.near.map(x => el('div', { class: 'a-todo a-sub', 'data-near': x.office.id }, el('div', {}, el('b', { text: x.office.project || 'Senza nome' }), el('p', { class: 'a-text', text: budgetText(x) })),
          btn('Apri', () => goOffice(x.office.id), 'sm', { 'aria-label': `Apri ${x.office.project || 'l’ufficio'}` })))),
      el('section', { class: 'a-card', id: 'a-today-agents' }, el('h3', { text: 'Agenti' }), (d.agents || []).map(a => el('div', { class: 'a-todo a-sub', 'data-agent-now': a.id },
        el('div', {}, el('b', { text: a.name }), ' ', el('span', { class: 'a-muted', text: a.role }),
          el('p', { class: 'a-text', text: a.working.length ? 'Al lavoro per: ' + a.working.map(o => o.project || 'Senza nome').join(', ') : d.paused ? 'In pausa' : a.id === 'nina' ? 'Accoglie chi arriva nella lobby' : 'Libero' })),
        el('small', { class: 'a-muted', text: a.calls ? `${costText(a)} in ${d.days} giorni` : `Nessun costo in ${d.days} giorni` })))));
  }

  // =====================================================================================================
  // RICHIESTE: who asked to talk to a person ("Parla con una persona"), the open ones first
  // =====================================================================================================
  async function loadContacts() {
    try { renderContacts(await api('GET', '/contacts')); } catch (err) { fail(err); }
  }
  function renderContacts(data) {
    const list = data.requests || [], open = data.open || 0;
    put($('a-contacts'),
      el('div', { class: 'a-row' }, el('h2', { text: 'Richieste di contatto' }), el('span', { class: 'a-grow' }), btn('Aggiorna', loadContacts, 'sm')),
      el('p', { class: 'a-note', role: 'status', text: !list.length ? 'Nessuno ha ancora chiesto di parlare con una persona.' : open === 1 ? '1 richiesta da fare.' : open ? `${open} richieste da fare.` : 'Tutte le richieste sono fatte.' }),
      list.map(contactCard));
  }
  function contactCard(c) {
    const done = !!c.doneAt;
    return el('article', { class: 'a-card a-stack', 'data-contact': c.id },
      el('div', { class: 'a-row' }, el('h3', { text: c.name || 'Senza nome' }), el('span', { class: 'pill ' + (done ? 's-done' : 's-idle'), text: done ? 'Fatta' : 'Da fare' }),
        el('span', { class: 'a-grow' }), el('small', { class: 'a-muted', text: when(c.createdAt) })),
      el('p', { class: 'a-text', text: c.message }),
      el('dl', { class: 'a-kv' },
        c.email && [el('dt', { text: 'Email' }), el('dd', {}, el('a', { href: 'mailto:' + encodeURIComponent(c.email).replace('%40', '@'), text: c.email }))],
        c.phone && [el('dt', { text: 'Telefono' }), el('dd', {}, el('a', { href: 'tel:' + c.phone.replace(/[^\d+]/g, ''), text: c.phone }))],
        el('dt', { text: 'Da' }), el('dd', {}, c.office ? btn(c.office.project || 'Ufficio del cliente', () => goOffice(c.office.id), 'sm') : 'Lobby')),
      el('div', { class: 'a-row a-end' }, btn(done ? 'Riapri' : 'Fatto', e => run(e.currentTarget, async () => {
        renderContacts(await api('POST', '/contacts/' + c.id, { done: !done }));
        // The list is new: keep the keyboard on the same request, which may have moved.
        const again = document.querySelector(`[data-contact="${c.id}"] .a-end .btn`); if (again) again.focus();
      }), done ? '' : 'primary')));
  }

  // =====================================================================================================
  // UFFICI
  // =====================================================================================================
  $('a-reload').addEventListener('click', () => { loadList(); if (state.office) loadOffice(state.office, { quiet: true }); });

  async function loadList() {
    try { renderList((await api('GET', '/sessions')).sessions || []); } catch (err) { fail(err); }
  }
  function renderList(sessions) {
    const list = $('a-list');
    if (!sessions.length) return put(list, el('p', { class: 'a-muted', text: 'Nessun ufficio per ora.' }));
    put(list, sessions.map(s => el('button', {
      type: 'button', class: 'a-item', 'data-id': s.id, 'aria-current': String(s.id === state.office),
      onclick: () => openOffice(s.id),
    },
    el('b', { text: s.project || 'Senza nome' }),
    el('small', { text: [s.client_name, s.company].filter(Boolean).join(' · ') || 'Cliente senza nome' }),
    el('span', { class: 'a-row' }, stagePill(s.stage), el('small', { text: when(s.created_at) })))));
  }

  async function openOffice(id) {
    if (state.quoteDirty || state.docDirty || state.teamDirty) {
      if (id === state.office) { $('a-offices').classList.add('open'); return; }   // back to the same office: what was typed is still there
      const what = [state.quoteDirty && 'il preventivo', state.docDirty && 'un documento', state.teamDirty && 'le domande per il cliente'].filter(Boolean).join(' e ');
      if (!await ask('Cambiare ufficio?', `Hai modificato ${what} senza salvare. Se cambi ufficio, le modifiche si perdono.`, 'Cambia')) return;
    }
    state.quoteDirty = false; state.docDirty = false; state.teamDirty = false; state.secret = null;
    state.office = id;
    for (const b of document.querySelectorAll('.a-item')) b.setAttribute('aria-current', String(b.dataset.id === id));
    $('a-offices').classList.add('open');
    put($('a-detail'), el('p', { class: 'a-muted', text: 'Apro l’ufficio…' }));
    loadOffice(id);
  }
  async function loadOffice(id, { quiet = false } = {}) {
    try {
      const view = await api('GET', '/sessions/' + encodeURIComponent(id));
      if (state.office !== id) return;       // another office was opened meanwhile
      state.view = view;
      renderOffice(view, quiet);
    } catch (err) { if (!quiet) put($('a-detail'), el('p', { class: 'a-err', text: err.message })); fail(err); }
  }
  // A meeting or the work in progress: the open office refreshes every 15 s, never faster. Nothing runs otherwise.
  setInterval(() => {
    const v = state.view;
    if (document.hidden || state.tab !== 'offices' || !state.office || !v) return;
    const running = (v.meeting && ['pending', 'running'].includes(v.meeting.status)) || (v.work && v.work.status === 'running');
    if (running) loadOffice(state.office, { quiet: true });
  }, 15000);

  // --- data -> page: one function per block ---
  function renderOffice(v, quiet) {
    const box = $('a-detail');
    const keepQuote = quiet && state.quoteDirty && box.querySelector('#a-quote');
    const quoteNode = keepQuote ? box.querySelector('#a-quote') : null;
    const teamNode = quiet && state.teamDirty ? box.querySelector('#a-team') : null;      // questions being corrected
    // The document being read or corrected stays open, with the cursor where it was: the page refreshes by itself.
    const openDoc = box.querySelector('#a-doc-open'), keepDoc = openDoc && openDoc.dataset.office === sessionOf(v).id ? openDoc : null;
    const focused = document.activeElement, top = focused ? focused.scrollTop : 0;
    const blocks = [
      headBlock(v), requestBlock(v), meetingBlock(v), teamNode || teamBlock(v),
      quoteNode || quoteBlock(v), questionsBlock(v), paymentsBlock(v), documentsBlock(v, keepDoc),
    ];
    put(box, el('div', { class: 'a-stack' }, blocks));
    if (focused && focused !== document.activeElement && box.contains(focused)) { focused.focus({ preventScroll: true }); focused.scrollTop = top; }
  }

  function sessionOf(v) { return v.session || {}; }
  function briefOf(v) {
    let b = sessionOf(v).brief;
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = { descrizione: b }; } }
    return b && typeof b === 'object' ? b : {};
  }

  function headBlock(v) {
    const s = sessionOf(v);
    const stages = Object.keys(STAGES);
    const sel = el('select', { class: 'a-in', id: 'a-stage-sel' }, stages.map(k => el('option', { value: k, text: stageName(k) })));
    sel.value = stages.includes(s.stage) ? s.stage : stages[0];
    const secret = el('div', { id: 'a-secret' });
    if (state.secret) fillSecret(secret, state.secret);
    return el('section', { class: 'a-card' },
      el('div', { class: 'a-row' },
        btn('← Elenco', () => $('a-offices').classList.remove('open'), 'ghost sm a-back'),
        el('h2', { text: s.project || 'Senza nome' }), stagePill(s.stage)),
      el('p', { class: 'a-muted', text: [s.client_name, s.company, s.email].filter(Boolean).join(' · ') + ' — ' + when(s.created_at) }),
      el('div', { class: 'a-row a-sub' },
        el('label', { class: 'a-label', for: 'a-stage-sel', text: 'Fase' }), sel,
        btn('Cambia fase', e => run(e.currentTarget, () => changeStage(s.id, sel.value, s.stage)), 'sm'),
        btn(s.set_aside_at ? 'Rimetti in Oggi' : 'Metti da parte', e => run(e.currentTarget, () => setAside(s.id, !s.set_aside_at)), 'sm')),
      s.set_aside_at ? el('p', { class: 'a-note', text: `Messo da parte il ${when(s.set_aside_at)}: in «Oggi» compare solo quello che succede dopo.` }) : null,
      el('div', { class: 'a-row a-sub' },
        btn('Nuovo link per il cliente', e => run(e.currentTarget, () => newLink(s.id)), 'sm'),
        btn('Nuovo token per l’orchestratore', e => run(e.currentTarget, () => newToken(s.id)), 'sm')),
      secret);
  }
  async function changeStage(id, stage, current) {
    if (stage === current) return say('La fase è già questa.');
    const mails = ['done'].includes(stage) ? '\nIl cliente riceve una mail per pagare il saldo, se non l’ha già ricevuta.' : '';
    // Delivered with drafts left: the client would be asked for the balance without having seen them. Counted on fresh data.
    const drafts = stage === 'done' || stage === 'settled' ? ((await api('GET', '/sessions/' + encodeURIComponent(id))).documents || []).filter(isDraft).length : 0;
    if (drafts) {
      const text = drafts === 1 ? 'Un documento aspetta ancora la tua approvazione: il cliente non lo vede.' : `${drafts} documenti aspettano ancora la tua approvazione: il cliente non li vede.`;
      if (!await ask('Ci sono documenti da approvare', `Attenzione. ${text}\nDa «${stageName(current)}» a «${stageName(stage)}».${mails}`, 'Cambia fase lo stesso')) return;
    } else if (!await ask('Cambiare la fase?', `Da «${stageName(current)}» a «${stageName(stage)}».${mails}`)) return;
    await api('POST', `/sessions/${encodeURIComponent(id)}/stage`, { stage });
    say('Fase cambiata.');
    await loadOffice(id, { quiet: true }); loadList();
  }
  async function setAside(id, aside) {
    if (aside && !await ask('Mettere da parte l’ufficio?', 'Quello che aspetta adesso in questo ufficio esce da «Oggi». Se succede qualcosa di nuovo, torna da solo. Per il cliente non cambia niente.', 'Metti da parte')) return;
    state.view = await api('POST', `/sessions/${encodeURIComponent(id)}/aside`, { aside });
    renderOffice(state.view, true); say(aside ? 'Ufficio messo da parte.' : 'L’ufficio torna in «Oggi».');
  }
  async function newLink(id) {
    if (!await ask('Nuovo link per il cliente?', 'Il link di prima smette di funzionare subito. Chi lo sta usando viene scollegato.', 'Crea il nuovo link')) return;
    const r = await api('POST', `/sessions/${encodeURIComponent(id)}/viewer-link`, {});
    showSecret({ title: 'Nuovo link per il cliente', value: r.url, warn: 'Il link di prima non funziona più. Questo link si vede solo ora: copialo e mandalo al cliente.' });
  }
  async function newToken(id) {
    if (!await ask('Nuovo token per l’orchestratore?', 'Il token di prima smette di funzionare subito: gli agenti che lo usano vanno aggiornati.', 'Crea il nuovo token')) return;
    const r = await api('POST', `/sessions/${encodeURIComponent(id)}/orchestrator-token`, {});
    showSecret({ title: 'Nuovo token per l’orchestratore', value: r.token, extra: r.hook, warn: 'Il token di prima non funziona più. Questo token si vede solo ora: copialo e aggiorna gli agenti.' });
  }
  function showSecret(s) { state.secret = s; const box = $('a-secret'); if (box) fillSecret(clear(box), s); }
  function fillSecret(box, s) {
    const input = el('input', { class: 'a-in', readOnly: true, value: s.value || '', 'aria-label': s.title });
    put(box, el('div', { class: 'a-warn a-sub' },
      el('b', { text: s.title }), el('p', { class: 'a-note', text: s.warn }),
      el('div', { class: 'a-secret' }, input, btn('Copia', async e => {
        try { await navigator.clipboard.writeText(s.value); } catch { input.select(); document.execCommand('copy'); }
        e.currentTarget.textContent = 'Copiato';
      }, 'sm')),
      s.extra ? el('p', { class: 'a-note', text: 'Indirizzo per gli eventi: ' + s.extra }) : null));
  }

  function requestBlock(v) {
    const b = briefOf(v), rows = [];
    for (const [k, val] of Object.entries(b)) {
      if (val === null || val === undefined || val === '') continue;
      rows.push(el('dt', { text: BRIEF_LABELS[k] || k.charAt(0).toUpperCase() + k.slice(1) }),
        el('dd', { text: typeof val === 'object' ? JSON.stringify(val) : String(val) }));
    }
    return el('section', { class: 'a-card' }, el('h3', { text: 'La richiesta' }),
      rows.length ? el('dl', { class: 'a-kv' }, rows) : el('p', { class: 'a-muted', text: 'Nessun dettaglio.' }));
  }

  function meetingBlock(v) {
    const m = v.meeting, work = v.work, id = sessionOf(v).id;
    const held = 'In pausa: gli agenti sono fermi';                 // stopped by «Ferma tutti», it goes on by itself
    const meetingHeld = v.agents_paused && m && ['pending', 'running'].includes(m.status), workHeld = v.agents_paused && work && work.status === 'running';
    const card = el('section', { class: 'a-card' }, el('h3', { text: 'La riunione' }));
    if (!m) card.append(el('div', { class: 'a-row' }, el('p', { class: 'a-muted', text: 'La riunione non è ancora partita.' }), btn('Avvia la riunione', e => run(e.currentTarget, () => startMeeting(id)), 'sm primary')));
    else {
      card.append(el('div', { class: 'a-row' }, el('span', { class: 'pill ' + (m.status === 'done' ? 's-done' : m.status === 'error' || meetingHeld ? 's-idle' : 's-working'), text: meetingHeld ? held : MEETING[m.status] || m.status }),
        m.status === 'error' || m.status === 'waiting' ? btn('Riprova', e => run(e.currentTarget, () => retry(id)), 'sm primary') : null));
      if (m.error) card.append(el('p', { class: 'a-err', text: m.error }));
      if ((m.attendees || []).length) card.append(el('p', { class: 'a-sub', text: 'Partecipano: ' + m.attendees.map(a => `${a.name} (${a.role})`).join(', ') }));
      if ((m.agenda || []).length) card.append(el('div', { class: 'a-sub' }, el('b', { text: 'Ordine del giorno' }), el('ol', { class: 'a-ul' }, m.agenda.map(a => el('li', { text: a })))));
      for (const c of m.contributions || []) card.append(contributionNode(c));
      if ((m.objections || []).length) card.append(objectionsNode(m));
      if (m.procedure) card.append(procedureNode(m.procedure));
    }
    if (work && work.status && work.status !== 'idle') {
      card.append(el('div', { class: 'a-sub a-row' }, el('b', { text: 'Lavoro dopo l’acconto:' }), el('span', { text: workHeld ? held : WORK[work.status] || work.status }),
        work.status === 'error' ? btn('Riprova', e => run(e.currentTarget, () => retry(id)), 'sm primary') : null));
      if (work.error) card.append(el('p', { class: 'a-err', text: work.error }));
    }
    if (m && m.status === 'done' && work && work.status === 'idle' && (v.payments || []).some(p => p.kind === 'deposit' && p.status === 'paid')) {
      card.append(el('div', { class: 'a-sub a-row' }, el('p', { class: 'a-warn', text: 'L’acconto è arrivato, ma il lavoro non è partito.' }), btn('Avvia il lavoro', e => run(e.currentTarget, () => startWork(v)), 'sm primary')));
    }
    const cost = v.cost && v.cost.calls ? `Costo dei modelli per questo ufficio: ${costText(v.cost)}.` : '';
    if (cost || v.budget) card.append(el('p', { class: 'a-note', id: 'a-cost', text: [cost, v.budget && budgetText(v.budget)].filter(Boolean).join(' ') }));
    return card;
  }
  const usdText = usd => (Number(usd) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' $';
  /** Spent / cap, for example «Spesi 0,42 $ su 0,50 $ (tetto prima dell’acconto).» Answers without a price are estimated. */
  function budgetText(b) {
    return `Spesi ${usdText(b.spent)} su ${usdText(b.cap_cents / 100)} (tetto ${b.which === 'total' ? 'totale per ufficio' : 'prima dell’acconto'}).`
      + (b.estimated > 0 ? ` Di questi, ${usdText(b.estimated)} sono una stima: per alcune risposte il prezzo non è arrivato.` : '');
  }
  /** What the model cost, for example «0,42 $ in 8 risposte». Some answers can come without a price: then it is "at least". */
  function costText(c) {
    const usd = Number(c.usd) || 0, digits = usd > 0 && usd < 0.1 ? 4 : 2;
    return `${c.unpriced ? 'almeno ' : ''}${usd.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: digits })} $ in ${c.calls === 1 ? '1 risposta' : c.calls + ' risposte'}`;
  }
  function contributionNode(c) {
    const hours = (c.attivita || []).reduce((n, a) => n + (Number(a.ore) || 0), 0);
    return el('details', { class: 'a-sub' }, el('summary', { text: `${(c.member && c.member.name) || 'Esperto'}: ${(c.attivita || []).length} attività, ${hours} ore` }),
      el('ul', { class: 'a-ul' }, (c.attivita || []).map(a => el('li', { text: `${a.titolo} — ${a.ore} ore` }))),
      (c.rischi || []).length ? el('p', { text: 'Rischi: ' + c.rischi.join('; ') }) : null,
      (c.domande || []).length ? el('p', { text: 'Domande: ' + c.domande.join('; ') }) : null);
  }
  const OUTCOME = { accolta: 'Accolta', respinta: 'Respinta', mediata: 'Via di mezzo' };
  /** Who disagreed with whom, and what Paolo decided. */
  function objectionsNode(m) {
    return el('div', { class: 'a-sub', id: 'a-objections' }, el('b', { text: 'Obiezioni e decisioni' }),
      m.objections.map(o => el('div', { class: 'a-sub' },
        el('div', { class: 'a-row' }, el('b', { text: `${o.da.name} a ${o.a.name}` }), o.decisione ? el('span', { class: 'pill s-done', text: OUTCOME[o.decisione.esito] || o.decisione.esito }) : null),
        el('p', { class: 'a-text', text: o.punto + (o.motivo ? ` Perché: ${o.motivo}` : '') + (o.proposta ? ` Propone: ${o.proposta}` : '') }),
        o.decisione ? [el('p', { class: 'a-text', text: `Paolo ha deciso: ${o.decisione.testo}${o.decisione.motivo ? ` Perché: ${o.decisione.motivo}` : ''}` }),
          el('p', { class: 'a-note', text: o.decisione.per_cliente ? `Con il preventivo il cliente legge: «${o.decisione.per_cliente}»` : 'Il cliente non legge niente di questa decisione.' })]
          : m.decided ? el('p', { class: 'a-warn', text: 'Paolo non ha deciso su questo punto. Controlla la procedura prima di mandare il preventivo.' })
            : el('p', { class: 'a-muted', text: 'Paolo decide alla fine della riunione.' }))));
  }
  /** The team's questions for the client: corrected and sent by a person; then the answers, and the quote written again with them. */
  function teamBlock(v) {
    const all = v.teamQuestions || [], id = sessionOf(v).id, open = all.filter(x => !x.sent_at), sent = all.filter(x => x.sent_at);
    const card = el('section', { class: 'a-card', id: 'a-team' }, el('h3', { text: 'Le domande della squadra al cliente' }));
    if (!all.length) { card.append(el('p', { class: 'a-muted', text: 'La squadra non ha domande per il cliente.' })); return card; }
    const at = path => `/sessions/${encodeURIComponent(id)}/${path}`;
    if (open.length) {
      const rows = el('div', { class: 'a-stack' }, open.map((x, i) => {
        const ta = el('textarea', { class: 'a-ta', rows: 2, maxlength: 300, 'data-question': x.id, 'aria-label': `Domanda ${i + 1}`, oninput: () => { state.teamDirty = true; } }); ta.value = x.question;
        return ta;
      }));
      card.append(el('p', { class: 'a-note', text: 'Il cliente non le vede ancora. Puoi correggerle; per toglierne una, cancella il testo.' }), rows,
        el('div', { class: 'a-row a-sub' }, btn(open.length === 1 ? 'Manda la domanda al cliente' : 'Manda le domande al cliente', e => run(e.currentTarget, async () => {
          const questions = [...rows.children].map(ta => ({ id: Number(ta.dataset.question), text: ta.value.trim() })).filter(x => x.text);
          if (!questions.length) return say('Lascia almeno una domanda.', 'bad');
          if (!await ask('Mandare le domande?', `${many(questions.length, 'Una domanda va', 'domande vanno')} al cliente per mail e nel suo ufficio. Quelle che hai tolto si cancellano.`, 'Manda')) return;
          const view = await api('POST', at('team-questions'), { questions });
          state.teamDirty = false; state.view = view; renderOffice(view, true); say('Domande inviate al cliente.');
        }), 'primary')));
    }
    for (const x of sent) card.append(el('div', { class: 'a-sub' }, el('b', { class: 'a-text', text: x.question }),
      el('p', { class: x.answer ? 'a-text' : 'a-muted', text: x.answer ? `Risposta: ${x.answer}` : 'Il cliente non ha ancora risposto.' })));
    if (v.answersNew) card.append(el('p', { class: 'a-warn', text: 'Queste risposte sono arrivate dopo la bozza del preventivo.' }),
      el('div', { class: 'a-row' }, btn('Rifai il preventivo con le risposte', e => run(e.currentTarget, async () => {
        if (!await ask('Rifare il preventivo?', `Paolo riscrive la procedura e Giulio il preventivo, tenendo conto delle risposte. Usa il modello: ha un costo.${state.quoteDirty ? '\nLe modifiche che hai scritto nella bozza si perdono.' : ''}`, 'Rifai')) return;
        await api('POST', at('quote/redo'), {});
        state.quoteDirty = false; say('La squadra sta rifacendo il preventivo.');
        await loadOffice(id); loadList();
      }), 'primary')));
    return card;
  }
  const PHASE = { todo: ['s-idle', 'Da fare'], doing: ['s-working', 'In corso'], check: ['s-waiting', 'Da approvare'], done: ['s-done', 'Fatta'] };
  function procedureNode(p) {
    return el('div', { class: 'a-sub' }, el('b', { text: 'La procedura' }),
      el('ol', { class: 'a-ul' }, (p.fasi || []).map(f => el('li', {},
        el('b', { text: f.titolo }), ` — ${(f.responsabile && f.responsabile.name) || ''}${f.ore ? ', ' + f.ore + ' ore' : ''} `,
        PHASE[f.stato] ? el('span', { class: 'pill ' + PHASE[f.stato][0], text: PHASE[f.stato][1] }) : null,
        f.attivita ? el('div', { class: 'a-text a-note', text: Array.isArray(f.attivita) ? f.attivita.join('; ') : String(f.attivita) }) : null,
        f.consegna ? el('div', { class: 'a-note', text: 'Consegna: ' + f.consegna }) : null))),
      p.tempi ? el('p', { text: 'Tempi: ' + p.tempi }) : null);
  }
  async function startMeeting(id) {
    if (!await ask('Avviare la riunione?', 'La squadra si riunisce e usa il modello: ha un costo.', 'Avvia')) return;
    await api('POST', `/sessions/${encodeURIComponent(id)}/retry`, {});
    say('La riunione è partita.');
    await loadOffice(id, { quiet: true });
  }
  // Paid on a replaced quote: from here on the version in force counts, so the admin sees both amounts first.
  async function startWork(v) {
    const id = sessionOf(v).id, paid = v.payments.find(p => p.kind === 'deposit' && p.status === 'paid'), live = (v.quotes || []).find(q => q.status === 'sent' || q.status === 'accepted');
    const differ = live && live.deposit_cents !== paid.amount_cents
      ? `\nAttenzione: il cliente ha pagato ${money(paid.amount_cents)}, ma l’acconto della versione ${live.version} è ${money(live.deposit_cents)}. Il saldo chiesto online sarà ${money(live.total_cents - live.deposit_cents)}: per la differenza mettiti d’accordo con il cliente.` : '';
    if (!await ask('Avviare il lavoro?', `${live ? `Vale la versione ${live.version} del preventivo. ` : ''}Partono le mail e la squadra scrive i documenti: usa il modello e ha un costo.${differ}`, 'Avvia il lavoro')) return;
    await api('POST', `/sessions/${encodeURIComponent(id)}/retry`, {});
    say('Il lavoro è partito.');
    await loadOffice(id, { quiet: true }); loadList();
  }
  async function retry(id) {
    if (!await ask('Riprovare?', 'La squadra riparte dal passo fermo e usa di nuovo il modello: ha un costo.', 'Riprova')) return;
    await api('POST', `/sessions/${encodeURIComponent(id)}/retry`, {});
    say('Riparte da dove si era fermato.');
    await loadOffice(id, { quiet: true });
  }

  // --- the quote ---
  function quoteBlock(v) {
    const quotes = v.quotes || [], id = sessionOf(v).id;
    const card = el('section', { class: 'a-card', id: 'a-quote' }, el('h3', { text: 'Il preventivo' }));
    if (!quotes.length) { card.append(el('p', { class: 'a-muted', text: 'Il preventivo non c’è ancora.' })); return card; }
    const [last, ...older] = quotes;
    if (v.hours && v.hours.differ) card.append(el('p', { class: 'a-warn', id: 'a-hours', text: `Le ore non tornano: la procedura ne prevede ${v.hours.procedura}, il preventivo ne conta ${v.hours.preventivo}. Controlla prima di inviarlo.` }));
    if ((last.fuori || []).length) card.append(el('div', { class: 'a-warn', id: 'a-fuori' }, el('b', { text: 'Il cliente chiede anche cose fuori catalogo. Nel preventivo non ci sono:' }),
      el('ul', { class: 'a-ul' }, last.fuori.map(f => el('li', { text: f }))), last.status === 'draft' ? 'Aggiungi una voce con il tuo prezzo, oppure scrivi nelle note che non sono comprese.' : null));
    card.append(quoteEditor(last, id));
    if (older.length) {
      card.append(el('details', { class: 'a-sub' }, el('summary', { text: `Versioni precedenti (${older.length})` }),
        older.map(q => el('div', { class: 'a-sub' }, quoteReadOnly(q)))));
    }
    return card;
  }
  const QSTATUS = { draft: 'Bozza', sent: 'Inviato', superseded: 'Sostituito', accepted: 'Accettato' };

  function quoteReadOnly(q) {
    return el('div', {},
      el('div', { class: 'a-row' }, el('b', { text: 'Versione ' + q.version }), el('span', { class: 'pill', text: QSTATUS[q.status] || q.status }),
        el('small', { class: 'a-muted', text: q.sent_at ? 'Inviato il ' + when(q.sent_at) : 'Creato il ' + when(q.created_at) })),
      el('ul', { class: 'a-ul' }, (q.voci || []).map(r => el('li', { text: `${r.descrizione} — ${r.ore} ore — ${money(r.importo_cents)}` }))),
      el('p', { text: `Imponibile ${money(q.net_cents)} · IVA ${q.vat_percent}% ${money(q.vat_cents)} · Totale ${money(q.total_cents)} · Acconto ${money(q.deposit_cents)}` }),
      q.tempi ? el('p', { text: 'Tempi: ' + q.tempi }) : null, q.note ? el('p', { class: 'a-text', text: 'Note: ' + q.note }) : null);
  }

  /** The newest quote. Editable while it is a draft or sent; the totals are only a preview, the server recalculates them. */
  function quoteEditor(q, id) {
    const editable = q.status === 'draft' || q.status === 'sent';
    const head = el('div', { class: 'a-row' }, el('b', { text: 'Versione ' + q.version }), el('span', { class: 'pill ' + (q.status === 'draft' ? 's-waiting' : 's-done'), text: QSTATUS[q.status] || q.status }),
      q.valid_until ? el('small', { class: 'a-muted', text: 'Valido fino al ' + when(q.valid_until) }) : null);
    if (!editable) return el('div', {}, quoteReadOnly(q));

    const rowsBox = el('div', { class: 'q-rows' });
    const sum = el('div', { class: 'q-sum', 'aria-live': 'polite' });
    const tempi = el('input', { class: 'a-in', value: q.tempi || '', id: 'q-tempi' });
    const note = el('textarea', { class: 'a-ta', id: 'q-note' }); note.value = q.note || '';
    const vat = Number.isFinite(Number(q.vat_percent)) ? Number(q.vat_percent) : 22;
    const dirty = () => { state.quoteDirty = true; };

    function readRows() {
      return [...rowsBox.children].map(r => ({
        descrizione: r.querySelector('.q-d').value.trim(), ore: Number(String(r.querySelector('.q-h').value).replace(',', '.')),
        importo_cents: parseEuro(r.querySelector('.q-a').value),
      }));
    }
    function totals() {   // a preview only: the server recalculates and has the last word
      const rows = readRows(), net = rows.reduce((n, r) => n + (Number.isFinite(r.importo_cents) ? r.importo_cents : 0), 0);
      const hours = rows.reduce((n, r) => n + (Number.isFinite(r.ore) ? r.ore : 0), 0);
      const vatC = Math.round(net * vat / 100), total = net + vatC;
      put(sum, el('span', { text: 'Ore' }), el('span', { text: String(hours) }),
        el('span', { text: 'Imponibile' }), el('span', { text: money(net) }),
        el('span', { text: `IVA ${vat}%` }), el('span', { text: money(vatC) }),
        el('span', { class: 'tot', text: 'Totale' }), el('span', { class: 'tot', text: money(total) }),
        el('span', { text: 'Acconto (50%)' }), el('span', { text: money(Math.round(total / 2)) }));
    }
    function addRow(r = { descrizione: '', ore: 1, importo_cents: 0 }) {
      const d = el('textarea', { class: 'a-ta q-d', rows: 1, 'aria-label': 'Descrizione' }); d.value = r.descrizione || '';
      const h = el('input', { class: 'a-in num q-h', inputmode: 'decimal', 'aria-label': 'Ore', value: String(r.ore ?? '') });
      const a = el('input', { class: 'a-in num q-a', inputmode: 'decimal', 'aria-label': 'Importo in euro', value: eurText(r.importo_cents) });
      const row = el('div', { class: 'q-row' }, d, h, a,
        el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Togli la voce', text: '×', onclick: () => { row.remove(); dirty(); totals(); } }));
      row.addEventListener('input', () => { dirty(); totals(); });
      rowsBox.append(row);
    }
    (q.voci || []).forEach(addRow); totals();
    tempi.addEventListener('input', dirty); note.addEventListener('input', dirty);

    function edits() {
      const voci = readRows();
      if (!voci.length) throw new Error('Aggiungi almeno una voce.');
      if (voci.some(r => !r.descrizione || !Number.isFinite(r.importo_cents) || r.importo_cents <= 0 || !Number.isFinite(r.ore) || r.ore < 0))
        throw new Error('Controlla le voci: ognuna ha una descrizione, le ore e un importo in euro maggiore di zero.');
      return { voci, tempi: tempi.value.trim(), note: note.value.trim() };
    }
    async function send(kind) {
      let body; try { body = edits(); } catch (e) { return say(e.message, 'bad'); }
      const draft = kind === 'approve';
      if (!await ask(draft ? 'Approvare e inviare?' : 'Mandare una nuova versione?',
        (draft ? 'Il preventivo va al cliente per mail e compare nel suo ufficio.' : 'La versione di prima viene sostituita e la nuova va al cliente per mail.') + '\nI totali li ricalcola il server.',
      draft ? 'Approva e invia' : 'Manda la nuova versione')) return;
      const view = await api('POST', `/sessions/${encodeURIComponent(id)}/quote/${kind}`, body);
      state.quoteDirty = false; state.view = view; renderOffice(view, false); loadList();
      say(draft ? 'Preventivo inviato al cliente.' : 'Nuova versione inviata al cliente.');
    }
    return el('div', {}, head,
      el('div', { class: 'q-head a-sub' }, el('span', { text: 'Descrizione' }), el('span', { text: 'Ore' }), el('span', { text: 'Importo €' }), el('span')),
      rowsBox, btn('Aggiungi una voce', () => { addRow(); dirty(); totals(); }, 'sm'), sum,
      el('div', { class: 'a-field a-sub' }, el('label', { class: 'a-label', for: 'q-tempi', text: 'Tempi' }), tempi),
      el('div', { class: 'a-field' }, el('label', { class: 'a-label', for: 'q-note', text: 'Note' }), note),
      el('p', { class: 'a-note', text: 'I totali qui sono un’anteprima: li ricalcola il server.' }),
      el('div', { class: 'a-row' }, q.status === 'draft'
        ? btn('Approva e invia', e => run(e.currentTarget, () => send('approve')), 'primary')
        : btn('Manda una nuova versione', e => run(e.currentTarget, () => send('revise')), 'primary')));
  }

  function questionsBlock(v) {
    const qs = v.questions || [], last = ((v.quotes || [])[0] || {}).version;
    return el('section', { class: 'a-card' }, el('h3', { text: 'Le domande del cliente' }),
      qs.length ? qs.map(q => el('div', { class: 'a-sub' },
        el('div', { class: 'a-row' }, el('b', { text: 'Domanda' }), el('small', { class: 'a-muted', text: `${when(q.at)} · preventivo v${q.quote_version ?? '?'}` }),
          q.wants_change ? el('span', { class: 'pill ' + (q.handled ? 's-done' : 's-waiting'), text: q.handled ? 'Modifica vista' : 'Chiede una modifica' }) : null,
          q.wants_change && q.quote_version === last ? btn(q.handled ? 'Riapri' : 'Fatto', e => run(e.currentTarget, async () => {
            state.view = await api('POST', `/sessions/${encodeURIComponent(sessionOf(v).id)}/questions/${q.id}`, { done: !q.handled });
            renderOffice(state.view, true);
            const again = document.querySelector(`[data-change="${q.id}"]`); if (again) again.focus();
          }), 'sm', { 'data-change': q.id }) : null),
        el('p', { class: 'a-text', text: q.question }),
        q.answer ? el('p', { class: 'a-text a-muted', text: 'Risposta: ' + q.answer }) : el('p', { class: 'a-warn', text: 'Giulio non ha potuto rispondere. Il cliente aspetta una tua risposta via email.' })))
        : el('p', { class: 'a-muted', text: 'Nessuna domanda.' }));
  }

  function paymentsBlock(v) {
    const pays = v.payments || [], id = sessionOf(v).id;
    const paid = kind => pays.some(p => p.kind === kind && p.status === 'paid');
    const KIND = { deposit: 'Acconto', balance: 'Saldo' }, METHOD = { stripe: 'carta (Stripe)', manual: 'a mano' };
    const mark = (kind, label, what) => btn(label, e => run(e.currentTarget, async () => {
      if (!await ask(label + '?', `Segni ${what} come ricevuto. ${kind === 'deposit' ? 'Il lavoro parte e partono le mail.' : 'La pratica passa a «Saldo pagato».'}`, label)) return;
      const view = await api('POST', `/sessions/${encodeURIComponent(id)}/payments`, { kind });
      state.view = view; renderOffice(view, false); loadList(); say('Pagamento segnato.');
    }), 'sm');
    return el('section', { class: 'a-card' }, el('h3', { text: 'I pagamenti' }),
      pays.length ? el('ul', { class: 'a-ul' }, pays.map(p => el('li', { text: `${KIND[p.kind] || p.kind}: ${money(p.amount_cents)} — ${p.status === 'paid' ? 'pagato' + (p.paid_at ? ' il ' + when(p.paid_at) : '') : (p.method === 'stripe' && p.status === 'pending' ? 'pagamento aperto su Stripe, non ancora completato' : 'in attesa')} — ${METHOD[p.method] || p.method}` })))
        : el('p', { class: 'a-muted', text: 'Nessun pagamento.' }),
      el('div', { class: 'a-row a-sub' }, !paid('deposit') ? mark('deposit', 'Segna acconto ricevuto', 'l’acconto') : null,
        paid('deposit') && !paid('balance') ? mark('balance', 'Segna saldo ricevuto', 'il saldo') : null));
  }

  // --- the documents: drafts wait for a person, the client sees only the approved ones ---
  const isDraft = d => d.status === 'draft';
  const DOC_TITLE_CHARS = 200, DOC_BODY_CHARS = 20000;       // the server refuses more
  function documentsBlock(v, openDoc) {
    const docs = v.documents || [], id = sessionOf(v).id, view = openDoc || el('div', { id: 'a-doc-open', 'data-office': id });
    const chips = list => el('div', { class: 'chips' }, list.map(d => el('button', {
      type: 'button', class: 'chip', text: `${d.title}${d.member ? ' — ' + d.member.name : ''}`,
      onclick: e => run(e.currentTarget, () => openDocument(view, id, d.n)),
    })));
    const drafts = docs.filter(isDraft), approved = docs.filter(d => !isDraft(d));
    return el('section', { class: 'a-card', id: 'a-docs' }, el('h3', { text: 'I documenti' }),
      docs.length ? null : el('p', { class: 'a-muted', text: 'Nessun documento: arrivano dopo l’acconto.' }),
      drafts.length ? el('div', { class: 'a-stack', id: 'a-docs-drafts' }, el('div', { class: 'a-warn' }, el('b', { text: `Da approvare (${drafts.length})` }),
        el('p', { class: 'a-note', text: 'Il cliente non li vede finché non li approvi. Aprine uno per leggerlo e correggerlo.' })), chips(drafts)) : null,
      approved.length ? el('div', { class: drafts.length ? 'a-sub' : '', id: 'a-docs-approved' }, el('b', { text: `Approvati (${approved.length})` }),
        el('p', { class: 'a-note', text: 'Il cliente li legge nel suo ufficio.' }), chips(approved)) : null,
      view);
  }
  async function openDocument(box, id, n) {
    if (state.docDirty && !await ask('Aprire un altro documento?', 'Hai modificato il documento aperto senza salvare. Se ne apri un altro, le modifiche si perdono.', 'Apri')) return;
    box.dataset.want = n;
    const doc = await api('GET', `/sessions/${encodeURIComponent(id)}/documents/${encodeURIComponent(n)}`);
    if (box.dataset.want !== String(n)) return;              // another document was opened meanwhile
    state.docDirty = false;
    put(box, isDraft(doc) ? documentEditor(doc, id, box) : el('div', { class: 'a-sub' }, el('b', { text: doc.title }),
      el('p', { class: 'a-note', text: `${doc.approved_at ? `Approvato il ${when(doc.approved_at)}. ` : ''}Il cliente lo vede: non si può più cambiare.` }),
      el('div', { class: 'a-doc', text: doc.body || '' })));
  }
  /** What a colleague found in the document before the person reads it. */
  function reviewNode(r) {
    if (!r) return null;
    const name = r.by.name;
    if (r.esito === 'non_riuscito') return el('p', { class: 'a-warn', text: `Il controllo di ${name} non è riuscito: leggi il documento con più attenzione.` });
    if (!r.problemi.length) return el('p', { class: 'a-note', text: `Controllato da ${name}: nessun problema.` });
    const list = el('ul', { class: 'a-ul' }, r.problemi.map(p => el('li', { text: p.punto + (p.correzione ? ` → ${p.correzione}` : '') })));
    return r.corretto ? el('details', { class: 'a-sub' }, el('summary', { text: `Controllato da ${name}: corretto dopo ${many(r.problemi.length, 'un’osservazione', 'osservazioni')}` }), list)
      : el('div', { class: 'a-warn' }, el('b', { text: `Controllato da ${name}: questi punti non sono stati corretti dalla squadra` }), list);
  }
  /** A draft: the title and the text can be corrected. Approving sends what is on the screen, so nothing unseen goes out. */
  function documentEditor(doc, id, box) {
    const title = el('input', { class: 'a-in', id: 'doc-title', maxlength: DOC_TITLE_CHARS, value: doc.title || '' });
    const body = el('textarea', { class: 'a-ta big', id: 'doc-body', maxlength: DOC_BODY_CHARS }); body.value = doc.body || '';
    let saved = { title: title.value, body: body.value }, rev = doc.rev;   // rev: the text this page started from
    const now = () => ({ title: title.value, body: body.value });
    const mark = () => { state.docDirty = title.value !== saved.title || body.value !== saved.body; };
    const post = (what, sent) => api('POST', `/sessions/${encodeURIComponent(id)}/documents/${encodeURIComponent(doc.n)}/${what}`, { ...sent, rev });
    // Another document may have taken this one's place while the server answered: then its typed text is not ours to touch.
    const open = () => box.isConnected && box.contains(form);
    const save = async () => {
      const sent = now(), view = await post('save', sent);
      saved = sent; rev = ((view.documents || []).find(d => d.n === doc.n) || {}).rev;
      if (open()) mark();                                    // what was typed while saving is still to save
      say('Documento salvato. Il cliente non lo vede ancora.');
      if (state.office === id) { state.view = view; renderOffice(view, true); }
    };
    const approve = async () => {
      if (!await ask('Approvare il documento?', `«${title.value.trim()}» compare nell’ufficio del cliente, con il testo che vedi qui.\nDopo non si può più cambiare.`, 'Approva')) return;
      const view = await post('approve', now());
      say('Documento approvato: ora il cliente lo vede.');
      if (open()) { state.docDirty = false; clear(box); }
      if (state.office === id) { state.view = view; renderOffice(view, true); }
    };
    const form = el('div', { class: 'a-sub', oninput: mark },
      el('div', { class: 'a-row' }, el('b', { text: doc.member ? `Bozza di ${doc.member.name}` : 'Bozza' }), el('span', { class: 'pill s-waiting', text: 'Da approvare' })), reviewNode(doc.review),
      el('div', { class: 'a-field a-sub' }, el('label', { class: 'a-label', for: 'doc-title', text: 'Titolo' }), title),
      el('div', { class: 'a-field a-sub' }, el('label', { class: 'a-label', for: 'doc-body', text: 'Testo' }), body),
      el('div', { class: 'a-row a-sub' }, btn('Approva e mostra al cliente', e => run(e.currentTarget, approve), 'primary'),
        btn('Salva senza approvare', e => run(e.currentTarget, save))));
    return form;
  }

  // =====================================================================================================
  // AGENTI
  // =====================================================================================================
  async function loadAgents() {
    const root = $('a-agents');
    try {
      const [{ agents }, models] = await Promise.all([api('GET', '/agents'), api('GET', '/models').catch(() => ({ models: [] }))]);
      state.agentsLoaded = true; dirtyAgents.clear();
      const dl = el('datalist', { id: 'a-models' }, (models.models || []).slice(0, 1500).map(m => el('option', { value: m.id, label: m.name || m.id })));
      put(root,
        el('p', { class: 'a-note', text: 'Per ogni agente scegli il modello e scrivi i testi. Le voci con «Personalizzato» sono diverse dai valori di base. Il modello si cerca scrivendo; si può anche incollare un nome a mano.' }),
        dl, agents.map(agentCard));
    } catch (err) { fail(err); }
  }

  function agentCard(a) {
    const f = {
      model: el('input', { class: 'a-in', id: `ag-${a.id}-model`, value: a.model || '', list: 'a-models', autocomplete: 'off', spellcheck: 'false' }),
      temperature: el('input', { class: 'a-in num', id: `ag-${a.id}-temp`, type: 'number', min: 0, max: 2, step: 0.1, value: String(a.temperature) }),
      max_tokens: el('input', { class: 'a-in num', id: `ag-${a.id}-max`, type: 'number', min: 100, max: 8000, step: 50, value: String(a.max_tokens) }),
      system_prompt: el('textarea', { class: 'a-ta big', id: `ag-${a.id}-prompt` }),
    };
    f.system_prompt.value = a.system_prompt || '';
    const steps = (a.steps || []).map(s => {
      const ta = el('textarea', { class: 'a-ta mono', id: `ag-${a.id}-step-${s.step}`, rows: 8 }); ta.value = s.text || '';
      return { s, ta };
    });
    const flag = el('span', { class: 'pill s-waiting', hidden: true, text: 'Non salvato' });
    const custom = el('span', { class: 'pill s-thinking', hidden: !a.custom, text: 'Personalizzato' });
    const card = el('details', { class: 'a-card a-agent', 'data-agent': a.id });

    const changed = () => {
      const o = {};
      for (const k of ['model', 'system_prompt']) if (f[k].value !== (a[k] ?? '')) o[k] = f[k].value;
      if (Number(f.temperature.value) !== a.temperature) o.temperature = Number(f.temperature.value);
      if (Number(f.max_tokens.value) !== a.max_tokens) o.max_tokens = Number(f.max_tokens.value);
      const prompts = {};
      for (const { s, ta } of steps) if (ta.value !== (s.text || '')) prompts[s.step] = ta.value;
      if (Object.keys(prompts).length) o.prompts = prompts;
      return o;
    };
    const mark = () => { const d = Object.keys(changed()).length > 0; flag.hidden = !d; d ? dirtyAgents.add(a.id) : dirtyAgents.delete(a.id); };
    card.addEventListener('input', mark);

    const save = e => run(e.currentTarget, async () => {
      const body = changed();
      if (!Object.keys(body).length) return say('Non c’è niente da salvare.');
      const r = await api('PUT', '/agents/' + encodeURIComponent(a.id), body);
      dirtyAgents.delete(a.id);
      const fresh = agentCard(r.agent); fresh.open = true; card.replaceWith(fresh);
      say(`${a.name}: salvato.`);
    });
    const reset = e => run(e.currentTarget, async () => {
      if (!await ask(`Ripristinare ${a.name}?`, 'Modello, testi e valori tornano a quelli di base. Le tue modifiche si perdono.', 'Ripristina')) return;
      const r = await api('POST', `/agents/${encodeURIComponent(a.id)}/reset`, {});
      dirtyAgents.delete(a.id);
      const fresh = agentCard(r.agent); fresh.open = true; card.replaceWith(fresh);
      say(`${a.name}: valori di base ripristinati.`);
    });

    const stepNodes = steps.map(({ s, ta }) => el('div', { class: 'a-field a-sub' },
      el('label', { class: 'a-label', for: ta.id, text: s.label || s.step }),
      s.placeholders && s.placeholders.length
        ? el('div', { class: 'chips' }, el('span', { class: 'a-note', text: 'Segnaposto (clic per inserire):' }),
          s.placeholders.map(p => el('button', { type: 'button', class: 'chip', text: `{{${p}}}`, onclick: () => insertAt(ta, `{{${p}}}`) })))
        : el('span', { class: 'a-note', text: 'Nessun segnaposto in questo passo.' }),
      ta, s.custom ? el('span', { class: 'a-note', text: 'Testo personalizzato.' }) : null));

    card.append(
      el('summary', { class: 'a-agent-sum' }, el('b', { text: a.name }), el('span', { class: 'a-muted', text: a.role || '' }), custom, flag),
      el('div', { class: 'a-stack' },
        el('div', { class: 'a-field' }, el('label', { class: 'a-label', for: f.model.id, text: 'Modello' }), f.model),
        el('div', { class: 'a-grid' },
          el('div', { class: 'a-field' }, el('label', { class: 'a-label', for: f.temperature.id, text: 'Temperatura (0 – 2)' }), f.temperature),
          el('div', { class: 'a-field' }, el('label', { class: 'a-label', for: f.max_tokens.id, text: 'Lunghezza massima della risposta' }), f.max_tokens)),
        el('div', { class: 'a-field' }, el('label', { class: 'a-label', for: f.system_prompt.id, text: 'Prompt di sistema' }), f.system_prompt),
        stepNodes,
        el('div', { class: 'a-row a-sub' }, btn('Salva', save, 'primary'), btn('Ripristina i valori di base', reset))));
    return card;
  }
  /** Puts text at the cursor of a textarea (or at its end) and tells the form it changed. */
  function insertAt(ta, text) {
    const a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? a;
    ta.value = ta.value.slice(0, a) + text + ta.value.slice(b);
    ta.focus(); ta.setSelectionRange(a + text.length, a + text.length);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // =====================================================================================================
  // IMPOSTAZIONI
  // =====================================================================================================
  const RULES_EXAMPLE = 'Esempio:\nPer i siti piccoli bastano due esperti in riunione.\nScrivi sempre nelle note che dominio e hosting sono a parte.';
  const UNITS = { progetto: 'a progetto', pagina: 'a pagina', pezzo: 'a pezzo', mese: 'al mese' };
  /** The catalogue: one block per service. The code of an item never changes, a new item gets its own. */
  function servicesCard(services) {
    const blocks = el('div', {}), fresh = name => `${name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'voce'}-${Math.random().toString(36).slice(2, 7)}`;
    const area = (cls, label, value) => { const t = el('textarea', { class: 'a-ta ' + cls, rows: 1, 'aria-label': label }); t.value = value || ''; return t; };
    function row(v) {
      const unit = el('select', { class: 'a-in s-u', 'aria-label': 'Come si conta' }, Object.entries(UNITS).map(([k, t]) => el('option', { value: k, text: t })));
      unit.value = v.unita;
      const r = el('div', { class: 's-row' }, el('input', { class: 'a-in s-n', 'aria-label': 'Nome della voce', value: v.nome }),
        el('input', { class: 'a-in num s-p', inputmode: 'decimal', 'aria-label': 'Prezzo in euro', value: v.prezzo_cents ? eurText(v.prezzo_cents) : '' }), unit,
        el('input', { class: 'a-in num s-h', inputmode: 'numeric', 'aria-label': 'Ore', value: String(v.ore) }),
        el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': `Togli ${v.nome || 'la voce'}`, text: '×', onclick: () => { r.remove(); state.settingsDirty = true; } }), area('s-c', 'Che cosa è compreso', v.compreso));
      r.dataset.code = v.codice || ''; return r;
    }
    function block(s, open) {
      const rows = el('div', { class: 'q-rows' }, s.voci.map(row)), name = el('input', { class: 'a-in', 'aria-label': 'Nome del servizio', value: s.nome });
      const b = el('details', { class: 'a-sub s-block', open }, el('summary', {}, el('b', { text: s.nome || 'Nuovo servizio' }), ` — ${many(s.voci.length, 'una voce', 'voci')}`),
        el('div', { class: 'a-grid a-sub' }, el('div', { class: 'a-field' }, el('span', { class: 'a-label', text: 'Servizio' }), name),
          el('div', { class: 'a-field' }, el('span', { class: 'a-label', text: 'Frase di presentazione' }), el('input', { class: 'a-in s-s', 'aria-label': 'Frase di presentazione', value: s.sommario }))),
        el('div', { class: 's-head' }, ['Voce', 'Prezzo €', 'Si conta', 'Ore'].map(t => el('span', { text: t }))), rows,
        el('div', { class: 'a-row' }, btn('Aggiungi una voce', () => { const r = row({ nome: '', prezzo_cents: 0, unita: 'progetto', ore: 1, compreso: '' }); rows.append(r); r.querySelector('.s-n').focus(); state.settingsDirty = true; }, 'sm'),
          btn('Togli il servizio', async () => { if (await ask('Togliere il servizio?', `«${name.value || 'Nuovo servizio'}» e le sue voci spariscono dal catalogo quando salvi. I preventivi già scritti non cambiano.`, 'Togli')) { b.remove(); state.settingsDirty = true; } }, 'sm')));
      b.dataset.id = s.id || ''; b.nameInput = name; return b;
    }
    services.forEach(s => blocks.append(block(s)));
    const read = () => [...blocks.children].map(b => ({ id: b.dataset.id || fresh(b.nameInput.value), nome: b.nameInput.value.trim(), sommario: b.querySelector('.s-s').value.trim(),
      voci: [...b.querySelectorAll('.s-row')].map(r => {
        const of = c => r.querySelector(c).value.trim(), nome = of('.s-n'), prezzo = parseEuro(of('.s-p')), ore = Number(of('.s-h') || 0);
        if (!Number.isInteger(prezzo) || prezzo <= 0) throw new Error(`Scrivi il prezzo di «${nome || 'una voce senza nome'}», per esempio 490 o 490,00.`);
        if (!Number.isInteger(ore) || ore < 0) throw new Error(`Le ore di «${nome}» sono un numero intero.`);
        return { codice: r.dataset.code || fresh(nome), nome, prezzo_cents: prezzo, unita: of('.s-u'), ore, compreso: of('.s-c') };
      }) }));
    const card = el('div', { class: 'a-card', id: 'a-services' }, el('h2', { text: 'Servizi e prezzi' }),
      el('p', { class: 'a-note', text: 'Prezzi in euro, IVA esclusa. Tutti li vedono nella lobby, senza le ore. Giulio sceglie le voci e le quantità, gli importi del preventivo li calcola il server. Un prezzo cambiato vale per i preventivi scritti da ora in poi.' }),
      blocks, el('div', { class: 'a-row a-sub' }, btn('Aggiungi un servizio', () => { const b = block({ nome: '', sommario: '', voci: [] }, true); blocks.append(b); b.nameInput.focus(); state.settingsDirty = true; }, 'sm')));
    return { card, read };
  }
  async function loadSettings() {
    const root = $('a-settings');
    try {
      const { settings, status, cost, messages } = await api('GET', '/settings');
      state.settingsLoaded = true; state.settingsDirty = false;
      renderSettings(root, settings || {}, status || {}, cost, messages);
    } catch (err) { fail(err); }
  }
  function renderSettings(root, s, status, cost, messages) {
    const auto = el('input', { type: 'checkbox', role: 'switch', id: 'st-auto', checked: !!s.quote_auto_send });
    const catalogue = servicesCard(s.services || []);
    const price = el('textarea', { class: 'a-ta', id: 'st-price', placeholder: RULES_EXAMPLE }); price.value = s.price_list || '';
    const vat = el('input', { class: 'a-in num', id: 'st-vat', type: 'number', min: 0, max: 100, step: 1, value: String(s.vat_percent ?? 22) });
    const per = el('input', { class: 'a-in num', id: 'st-per', type: 'number', min: 0, max: 1000, step: 1, value: String(s.meetings_per_day ?? 30) });
    const first = el('input', { class: 'a-in num', id: 'st-cap-first', inputmode: 'decimal', value: eurText(s.cap_before_deposit_cents ?? 50) });
    const total = el('input', { class: 'a-in num', id: 'st-cap-total', inputmode: 'decimal', value: eurText(s.cap_total_cents ?? 300) });
    const mail = el('input', { class: 'a-in', id: 'st-mail', type: 'email', placeholder: 'Lascia vuoto per usare la mail dell’amministratore' });
    if (!root.dataset.dirtyWatch) { root.dataset.dirtyWatch = '1'; root.addEventListener('input', () => { state.settingsDirty = true; }); }   // once: the same root is drawn again after a save
    const yes = ok => el('span', { class: 'pill ' + (ok ? 's-done' : 's-idle'), text: ok ? 'Configurato' : 'Non configurato' });

    const save = e => run(e.currentTarget, async () => {
      const v = Number(vat.value), m = Number(per.value);
      if (!Number.isInteger(v) || v < 0 || v > 100) return say('L’IVA è un numero intero tra 0 e 100.', 'bad');
      if (!Number.isInteger(m) || m < 0 || m > 1000) return say('Le riunioni al giorno sono un numero intero tra 0 e 1000.', 'bad');
      const capFirst = parseEuro(first.value), capTotal = parseEuro(total.value);   // same writing as euro: 0,50
      if (![capFirst, capTotal].every(Number.isInteger)) return say('Scrivi i tetti di spesa in dollari, per esempio 0,50.', 'bad');
      let services; try { services = catalogue.read(); } catch (e) { return say(e.message, 'bad'); }
      if (auto.checked && !s.quote_auto_send && !await ask('Accendere l’invio automatico?',
        'I preventivi scritti dal modello vanno al cliente senza che tu li legga. Nessuno controlla prezzi e testi prima dell’invio.', 'Accendi')) return;
      const r = await api('PUT', '/settings', { services, quote_auto_send: auto.checked, price_list: price.value, vat_percent: v, meetings_per_day: m,
        cap_before_deposit_cents: capFirst, cap_total_cents: capTotal });
      state.settingsDirty = false;
      renderSettings(clear(root), r.settings || {}, status, cost, messages);
      say('Impostazioni salvate.');
    });
    const test = e => run(e.currentTarget, async () => {
      const to = mail.value.trim();
      if (!await ask('Mandare una mail di prova?', to ? `Parte una mail a ${to}.` : 'Parte una mail all’indirizzo dell’amministratore.', 'Manda la mail')) return;
      const r = await api('POST', '/test-mail', to ? { to } : {});
      say(r.sent ? 'Mail di prova partita.' : 'La posta non è configurata: la mail non è partita.', r.sent ? 'ok' : 'bad');
    });

    put(root, catalogue.card,
      el('div', { class: 'a-card' }, el('h2', { text: 'Preventivi' }),
        el('div', { class: 'a-switch' }, auto,
          el('div', {}, el('label', { class: 'a-label', for: 'st-auto', text: 'Invia i preventivi in automatico' }),
            el('p', { class: 'a-warn', text: 'Attenzione: se è acceso, il preventivo scritto dal modello arriva al cliente per mail senza che tu lo approvi. Spento, resta in bozza finché non lo approvi tu. Se il cliente chiede qualcosa fuori catalogo, resta comunque in bozza.' }))),
        el('div', { class: 'a-field a-sub' }, el('label', { class: 'a-label', for: 'st-price', text: 'Regole per la squadra (facoltative)' }),
          el('span', { class: 'a-note', text: 'La squadra legge questo testo in riunione e quando scrive il preventivo. I prezzi non vanno qui: si scrivono sopra, in «Servizi e prezzi».' }), price),
        el('div', { class: 'a-grid a-sub' },
          el('div', { class: 'a-field' }, el('label', { class: 'a-label', for: 'st-vat', text: 'IVA (%)' }), vat),
          el('div', { class: 'a-field' }, el('label', { class: 'a-label', for: 'st-per', text: 'Riunioni automatiche al giorno' }), per,
            el('span', { class: 'a-note', text: 'Oltre il limite la riunione aspetta il tuo via.' })),
          el('div', { class: 'a-field' }, el('label', { class: 'a-label', for: 'st-cap-first', text: 'Tetto prima dell’acconto ($)' }), first,
            el('span', { class: 'a-note', text: 'Quanto possono costare i modelli per un ufficio finché il cliente non paga l’acconto. In dollari, come i prezzi dei modelli.' })),
          el('div', { class: 'a-field' }, el('label', { class: 'a-label', for: 'st-cap-total', text: 'Tetto totale per ufficio ($)' }), total,
            el('span', { class: 'a-note', text: 'Vale dopo l’acconto e conta tutto, anche la riunione. Al tetto la squadra si ferma e ricevi una mail: alzalo e premi Riprova.' }))),
        el('div', { class: 'a-row a-sub' }, btn('Salva servizi e impostazioni', save, 'primary'))),
      el('div', { class: 'a-card' }, el('h2', { text: 'Servizi collegati' }),
        el('dl', { class: 'a-kv' },
          el('dt', { text: 'Modelli (OpenRouter)' }), el('dd', {}, yes(status.openrouter)),
          el('dt', { text: 'Costo dei modelli, ultimi 30 giorni' }), el('dd', { id: 'st-cost', text: cost ? (cost.calls ? costText(cost) : 'Nessuna risposta') : '—' }),
          el('dt', { text: 'Posta' }), el('dd', {}, yes(status.smtp)),
          el('dt', { text: 'Pagamenti (Stripe)' }), el('dd', {}, yes(status.stripe)),
          el('dt', { text: 'Avvisi di Stripe' }), el('dd', {}, yes(status.stripeWebhook)),
          el('dt', { text: 'WhatsApp' }), el('dd', {}, yes(status.whatsapp)),
          el('dt', { text: 'Messaggi ai clienti non partiti, ultimi 30 giorni' }), el('dd', { text: String(messages?.failed ?? 0) })),
        el('p', { class: 'a-note', text: 'Qui si vede solo se il servizio è pronto. Le chiavi stanno sul server e non si vedono mai.' }),
        el('div', { class: 'a-field a-sub' }, el('label', { class: 'a-label', for: 'st-mail', text: 'Mail di prova a' }), mail),
        el('div', { class: 'a-row' }, btn('Manda una mail di prova', test))));
  }

  // ---------- start ----------
  (async () => {
    try { await api('GET', '/me'); showApp(); }
    catch { showLogin(); }
  })();
})();
