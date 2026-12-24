// The admin page, the part about the work of the agents in an office: the drafts a person reads before the client does,
// what the agents write to each other, and what the client asks them. admin.js loads after this file and gives it its
// helpers (`kit`). Texts are written with textContent only; a page made by an agent opens in a frame that can do nothing.
const createWorkAdmin = kit => {
  'use strict';
  const { el, put, clear, api, say, ask, run, btn, many, when, reviewNode, gapsNode, saved } = kit;
  const STATE = { check: ['s-working', 'Al controllo di un collega'], admin: ['s-waiting', 'Da leggere'], client: ['s-waiting', 'Aspetta il cliente'], approved: ['s-done', 'Approvata dal cliente'],
    changes: ['s-idle', 'Da correggere'], superseded: ['s-idle', 'Sostituita'] };
  const TASK = { todo: ['s-idle', 'Da fare'], doing: ['s-working', 'In corso'], check: ['s-working', 'Al controllo'], admin: ['s-waiting', 'Da leggere'], client: ['s-waiting', 'Aspetta il cliente'], done: ['s-done', 'Fatta'], stuck: ['a-stopped', 'Ferma'] };
  const pill = ([cls, text]) => el('span', { class: 'pill ' + cls, text });
  const FIELDS = { title: 200, summary: 600 }, BODY = { pagina: 60000, testo: 20000 };   // the server refuses more
  let dirty = false;

  // Nothing is loaded from anywhere, as in the client's page (pjAlone in lectern.js).
  const alone = html => html.replace(/^(\s*<!doctype[^>]*>)?/i, '$1<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">');
  /** The page as the client will see it. The empty sandbox stops scripts, forms and links: an agent wrote it, not a person. */
  const frame = html => el('iframe', { class: 'a-preview', sandbox: '', referrerpolicy: 'no-referrer', title: 'Anteprima della pagina', srcdoc: alone(html) });
  const comments = (list, title) => list.length ? el('div', { class: 'a-sub' }, el('b', { text: title }),
    el('ul', { class: 'a-ul' }, list.map(c => el('li', { class: 'a-text', text: `${c.author === 'client' ? 'Cliente' : 'Tu'}: ${c.text}` })))) : null;

  /** The open draft. One that waits for a person can be corrected; what leaves is what is on the screen. */
  function draftNode(d, v, box) {
    const id = v.session.id, at = `/sessions/${encodeURIComponent(id)}/drafts/${d.id}`, page = d.kind === 'pagina';
    const before = v.drafts.find(x => x.n === d.n && x.version === d.version - 1);
    const head = [el('div', { class: 'a-row' }, el('b', { text: `Bozza di ${d.member.name}, versione ${d.version}` }), pill(STATE[d.status] || ['', d.status])), reviewNode(d.review), gapsNode((v.drafts.find(x => x.id === d.id) || {}).gaps),
      before ? comments(before.comments, `Che cosa andava cambiato nella versione ${before.version}`) : null];
    if (d.status !== 'admin') return el('div', { class: 'a-sub' }, head, el('h3', { class: 'a-sub', text: d.title }), el('p', { class: 'a-text', text: d.summary }),
      page ? frame(d.body) : el('div', { class: 'a-doc', text: d.body }), comments(d.comments, 'Che cosa andava cambiato'));

    const field = (name, label, node, note) => el('div', { class: 'a-field a-sub' }, el('label', { class: 'a-label', for: 'dr-' + name, text: label }), note ? el('span', { class: 'a-note', text: note }) : null, node);
    const inputs = { title: el('input', { class: 'a-in', id: 'dr-title', maxlength: FIELDS.title }), summary: el('textarea', { class: 'a-ta', id: 'dr-summary', rows: 2, maxlength: FIELDS.summary }),
      body: el('textarea', { class: 'a-ta big' + (page ? ' mono' : ''), id: 'dr-body', maxlength: BODY[d.kind] }) };
    for (const k of Object.keys(inputs)) inputs[k].value = d[k];
    const first = Object.fromEntries(Object.entries(inputs).map(([k, x]) => [k, x.value]));
    const edits = () => Object.fromEntries(Object.entries(inputs).filter(([k, x]) => x.value !== first[k]).map(([k, x]) => [k, x.value]));
    const shown = page ? frame(d.body) : null;
    const why = el('textarea', { class: 'a-ta', id: 'dr-why', maxlength: 2000, placeholder: 'Per esempio: manca il telefono, e i testi parlano troppo di noi.' });
    const mark = () => { dirty = Object.keys(edits()).length > 0 || !!why.value.trim(); };
    // Another draft may have been opened while the server answered: then its typed text is not ours to touch.
    const done = (view, text) => { if (box.contains(form)) { dirty = false; clear(box); } saved(id, view); say(text); };
    const form = el('div', { class: 'a-sub', oninput: mark }, head,
      field('title', 'Titolo', inputs.title), field('summary', 'Che cosa legge il cliente accanto alla bozza', inputs.summary),
      shown, page ? el('details', { class: 'a-sub' }, el('summary', { text: 'Correggi il codice della pagina' }), inputs.body, el('div', { class: 'a-row a-sub' }, btn('Aggiorna l’anteprima', () => { shown.srcdoc = alone(inputs.body.value); }, 'sm')))
        : field('body', 'Testo', inputs.body),
      el('div', { class: 'a-row a-sub' }, btn('Manda al cliente', e => run(e.currentTarget, async () => {
        if (!await ask('Mandare la bozza al cliente?', `Il cliente riceve un avviso e trova «${inputs.title.value.trim()}» nel suo ufficio. Può approvarla o chiedere modifiche.${why.value.trim() ? '\nQuello che hai scritto per farla correggere non parte.' : ''}`, 'Manda')) return;
        done(await api('POST', at + '/approve', edits()), 'Bozza inviata al cliente.');
      }), 'primary')),
      el('details', { class: 'a-sub' }, el('summary', { text: 'Non va bene: falla correggere' }), el('div', { class: 'a-field' },
        el('label', { class: 'a-label', for: 'dr-why', text: 'Che cosa deve cambiare' }), why, el('span', { class: 'a-note', text: `Lo legge solo ${d.member.name}, che prepara una nuova versione. Usa il modello: ha un costo.` })),
      el('div', { class: 'a-row a-sub' }, btn(`Manda a ${d.member.name}`, e => run(e.currentTarget, async () => {
        const text = why.value.trim();
        if (!text) return say('Scrivi che cosa deve cambiare.', 'bad');
        if (Object.keys(edits()).length && !await ask('Mandarla a correggere?', 'Le correzioni che hai scritto tu nella bozza si perdono: riparte dal testo di prima.', 'Manda')) return;
        done(await api('POST', at + '/changes', { comments: [{ text }] }), `${d.member.name} prepara una nuova versione.`);
      })))));
    return form;
  }
  async function open(box, v, d) {
    if (dirty && !await ask('Aprire un’altra bozza?', 'Hai scritto nella bozza aperta senza mandarla. Se ne apri un’altra, si perde.', 'Apri')) return;
    box.dataset.want = d.id;
    const full = await api('GET', `/sessions/${encodeURIComponent(v.session.id)}/drafts/${d.id}`);
    if (box.dataset.want !== String(d.id)) return;               // another one was opened meanwhile
    dirty = false;
    put(box, draftNode(full, v, box));
  }

  /** The pieces of the work with their drafts. `kept`: the open draft, which survives the refresh of the page. */
  function worksBlock(v, kept) {
    const tasks = v.tasks || [], drafts = v.drafts || [], box = kept || el('div', { id: 'a-draft-open', 'data-office': v.session.id });
    if (!tasks.length) return null;                                // an office whose work has not started, or from before the drafts
    const waiting = drafts.filter(d => d.status === 'admin');
    const chips = (list, name) => el('div', { class: 'chips' }, list.map(d => el('button', { type: 'button', class: 'chip', 'data-draft': d.id, text: name(d), onclick: e => run(e.currentTarget, () => open(box, v, d)) })));
    return el('section', { class: 'a-card', id: 'a-works' }, el('h3', { text: 'Le bozze' }),
      waiting.length ? el('div', { class: 'a-stack', id: 'a-works-waiting' }, el('div', { class: 'a-warn' }, el('b', { text: `Da leggere (${waiting.length})` }),
        el('p', { class: 'a-note', text: 'Il cliente non le vede ancora. Aprine una: puoi correggerla e mandarla, o farla rifare.' })), chips(waiting, d => `${d.title} — ${d.member.name}`)) : null,
      el('ol', { class: 'a-ul' + (waiting.length ? ' a-sub' : '') }, tasks.map(t => {
        const own = drafts.filter(d => d.n === t.n).sort((a, b) => b.version - a.version);
        return el('li', {}, el('div', { class: 'a-row' }, el('b', { text: t.title }), el('span', { class: 'a-muted', text: t.owner.name }), pill(TASK[t.status] || ['', t.status]),
          t.after.length && t.status === 'todo' ? el('small', { class: 'a-muted', text: `dopo ${many(t.after.length, 'la parte', 'parti')}${t.after.length === 1 ? ' ' : ': '}${t.after.join(', ')}` }) : null),
        own.length ? chips(own, d => `Versione ${d.version}`) : null);
      })), box);
  }

  /** What the client and the agents wrote to each other, and the agents among themselves. */
  function talkBlock(v) {
    const chat = v.chat || [], notes = v.messages || [], KIND = { domanda: 'chiede', risposta: 'risponde', nota: 'scrive' };
    if (!chat.length && !notes.length) return null;
    const line = (who, text, at, extra) => el('div', { class: 'a-sub' }, el('div', { class: 'a-row' }, el('b', { text: who }), el('small', { class: 'a-muted', text: when(at) }), extra), el('p', { class: 'a-text', text }));
    return el('section', { class: 'a-card', id: 'a-talk' }, el('h3', { text: 'I messaggi' }),
      chat.length ? el('details', { open: chat.at(-1).person }, el('summary', { text: `Il cliente e gli agenti (${chat.length})` }),
        chat.map(c => line(c.from === 'client' ? `Il cliente a ${c.member.name}` : c.member.name, c.text, c.at, c.person ? pill(['s-waiting', 'Passato a una persona']) : null))) : null,
      notes.length ? el('details', { class: chat.length ? 'a-sub' : '' }, el('summary', { text: `Fra gli agenti (${notes.length})` }),
        notes.map(m => line(`${m.from.name} ${KIND[m.kind] || 'scrive'} ${m.to ? 'a ' + m.to.name : 'a tutti'}`, m.text, m.at, null))) : null);
  }
  /** Which legal texts Livia chose and why, what is missing and what a person has to check. */
  function legalBlock(v) {
    const l = v.legal; if (!l) return null;
    const list = (title, items, cls = '') => items && items.length ? el('div', { class: cls || 'a-sub' }, el('b', { text: title }), el('ul', { class: 'a-ul' }, items.map(x => el('li', { class: 'a-text', text: x })))) : null;
    return el('section', { class: 'a-card a-stack', id: 'a-legal' }, el('h3', { text: 'I testi legali' }),
      el('p', { class: 'a-note', text: 'Li sceglie e li scrive Livia, un’assistente AI. Sono bozze: prima di pubblicarle falle leggere a un professionista.' }),
      l.testi.length ? list('Quelli che servono', l.testi.map(t => `${t.titolo}: ${t.perche}`)) : el('p', { class: 'a-muted', text: 'Per questo progetto Livia non ha trovato testi da scrivere.' }),
      list('Dati che mancano', l.mancano, 'a-warn'), list('Da verificare con una persona', l.verificare, 'a-warn'));
  }
  return { worksBlock, talkBlock, legalBlock, dirty: () => dirty, forget: () => { dirty = false; } };
};
