// The work of the office, as kinds of runs of the engine: what each one reads, which tools it has, which call ends it and
// what that changes in the project.
//
//   meeting   Nina convenes who is needed → everybody estimates on their own → she asks about what does not fit → closes
//   plan      Paolo turns it into pieces of work: one owner each, and what «done» means, agreed before the work starts
//   quote     Giulio picks from the catalogue
//   work      each piece: the owner makes a draft → somebody else checks it (two rounds at most) → a person, if the
//             admin wants it → the client approves it or asks for changes → a new version
//
// Every step of the work is a row (tasks, drafts), changed in the same commit as the end of the run that made it, so the
// project can stop at any point and go on. Who approves is always written by the server: a text that says «approved»
// approves nothing.
import { ToolError } from './engine.js';
import { createTools, STATES } from './tools.js';
import { material } from './context.js';
import { hasItems, servicesText, priceChoice } from '../services.js';
import { gapsIn } from '../legal.js';
import { PipelineError, SAID_INSIDE, checkContribution, checkClosing, checkProcedure, checkDraft, checkReview, checkQuote, requestText, strings, INTERNAL } from '../checks.js';
import { fillTemplate } from '../prompts.js';
import { clip } from '../lib.js';

const MAX_EXPERTS = 5, CHECK_ROUNDS = 2, DRAFT_SHOWN = 60_000, DONE_SHOWN = 2500;
const QUOTE_VALID_MS = 30 * 24 * 60 * 60 * 1000;
const OWN = ['leggi_skill', 'leggi_appunti', 'annota'];

const T = (description, maxLength = 2000) => ({ type: 'string', maxLength, description });
const list = (items, description) => ({ type: 'array', items, description });
const O = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const N = (description, minimum = 0, maximum = 2000) => ({ type: 'integer', minimum, maximum, description });

const json = (s, fallback = null) => { try { return JSON.parse(s); } catch { return fallback; } };
/** Our own checks speak to the admin with a PipelineError; an agent hears the same words from its tool. */
const checked = fn => { try { return fn(); } catch (err) { if (err instanceof PipelineError) throw new ToolError(err.message); throw err; } };
export const plainText = d => d.kind === 'pagina' ? d.body.replace(/<(style|title)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim() : d.body;

/**
 * `engine()` gives the engine (made after this, from these tools and kinds). `on` is how the pipeline hears what a person must
 * know, always inside the commit: question(office, q), draft(office, draft, where), allDone(office), stuck(office, task, why).
 */
export function createFlow({ db, settings, team, skills, engine, on, now = () => Date.now() }) {
  const raw = db.raw;
  // Livia estimates nothing and owns no piece: she reads the finished work. Giulio and Paolo have their own part of the meeting.
  const owners = new Map([...team.byId].filter(([id]) => id !== 'livia' && id !== team.reception.id));
  const experts = new Map([...owners].filter(([id]) => id !== 'paolo' && id !== 'giulio'));
  const nameOf = id => id === team.reception.id ? team.reception.name : team.byId.get(id)?.name || id;
  const roleOf = id => team.byId.get(id)?.role || '';
  const q = {
    meeting: raw.prepare('SELECT * FROM meetings WHERE session_id = ?'),
    convened: raw.prepare('UPDATE meetings SET attendees = ?, agenda = ?, updated_at = ? WHERE session_id = ?'),
    contributions: raw.prepare('UPDATE meetings SET contributions = ?, updated_at = ? WHERE session_id = ?'),
    decisions: raw.prepare('UPDATE meetings SET decisions = ?, updated_at = ? WHERE session_id = ?'),
    procedure: raw.prepare('UPDATE meetings SET procedure = ?, updated_at = ? WHERE session_id = ?'),
    addQuestion: raw.prepare('INSERT INTO client_questions (session_id, question, created_at) VALUES (?, ?, ?)'),
    answers: raw.prepare('SELECT question, answer FROM client_questions WHERE session_id = ? AND answer IS NOT NULL ORDER BY id'),
    lastQuote: raw.prepare('SELECT version FROM quotes WHERE session_id = ? ORDER BY version DESC LIMIT 1'),
    addQuote: raw.prepare(`INSERT INTO quotes (session_id, version, status, items, net_cents, vat_percent, vat_cents, total_cents, deposit_cents, tempi, note, valid_until, created_at, sent_at, off_catalog)
                           VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`),
    say: raw.prepare("INSERT INTO agent_messages (session_id, from_id, to_id, kind, text, reply_to, run_id, created_at) VALUES (?, ?, ?, 'risposta', ?, ?, ?, ?)"),
    tasks: raw.prepare('SELECT * FROM tasks WHERE session_id = ? ORDER BY n'),
    task: raw.prepare('SELECT * FROM tasks WHERE id = ?'),
    addTask: raw.prepare('INSERT INTO tasks (session_id, n, title, owner_id, goal, done_when, hours, after, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    taskStatus: raw.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?'),
    drafts: raw.prepare('SELECT d.*, t.n, t.owner_id, t.session_id FROM drafts d JOIN tasks t ON t.id = d.task_id WHERE t.session_id = ? ORDER BY d.id'),
    draft: raw.prepare('SELECT d.*, t.n, t.owner_id, t.session_id FROM drafts d JOIN tasks t ON t.id = d.task_id WHERE d.id = ?'),
    lastDraft: raw.prepare('SELECT d.*, t.n, t.owner_id, t.session_id FROM drafts d JOIN tasks t ON t.id = d.task_id WHERE d.task_id = ? ORDER BY d.version DESC LIMIT 1'),
    addDraft: raw.prepare("INSERT INTO drafts (task_id, version, kind, title, summary, body, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'check', ?)"),
    editDraft: raw.prepare('UPDATE drafts SET title = ?, summary = ?, body = ? WHERE id = ?'),
    draftStatus: raw.prepare('UPDATE drafts SET status = ?1, sent_at = CASE WHEN ?1 = \'client\' THEN ?2 ELSE sent_at END, decided_at = CASE WHEN ?1 IN (\'approved\', \'changes\') THEN ?2 ELSE decided_at END WHERE id = ?3'),
    review: raw.prepare('UPDATE drafts SET review = ? WHERE id = ?'),
    comments: raw.prepare('SELECT * FROM draft_comments WHERE draft_id = ? ORDER BY id'),
    addComment: raw.prepare('INSERT INTO draft_comments (draft_id, author, x, y, text, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    chat: raw.prepare('SELECT * FROM client_chat WHERE session_id = ? ORDER BY id'),
    addChat: raw.prepare('INSERT INTO client_chat (session_id, agent_id, author, text, draft_id, person, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  };

  // ---- What the agents read ----

  const request = office => requestText(db.getSession(office), q.answers.all(office));
  const meetingOf = office => { const m = q.meeting.get(office); return m && { ...m, attendees: json(m.attendees, []), agenda: json(m.agenda, []), contributions: json(m.contributions, []), decisions: json(m.decisions), procedure: json(m.procedure) }; };
  const catalogue = (prices = false) => {
    const services = settings.get('services'), rules = settings.get('price_list').trim();
    return [hasItems(services) ? servicesText(services, { prices }) : 'Non c’è ancora un catalogo: stima le ore con realismo.', rules && `Regole dell’agenzia:\n${rules}`].filter(Boolean).join('\n\n');
  };
  const estimateText = c => [`${nameOf(c.member)} (${roleOf(c.member)}):`, `- Attività: ${c.attivita.map(a => `${a.titolo} (${a.ore} ore)`).join('; ')}`,
    `- Rischi: ${c.rischi.join('; ') || 'nessuno'}`, `- Domande per il cliente: ${c.domande.join('; ') || 'nessuna'}`].join('\n');
  const meetingText = m => [
    m.decisions?.sintesi && `Sintesi di Nina:\n${m.decisions.sintesi}`,
    m.decisions?.decisioni.length && `Decisioni:\n${m.decisions.decisioni.map(d => `- ${d.punto}: ${d.decisione}${d.motivo ? ` (${d.motivo})` : ''}`).join('\n')}`,
    `Stime:\n${m.contributions.map(estimateText).join('\n\n') || 'nessuna'}`,
  ].filter(Boolean).join('\n\n');
  const phaseText = (f, n) => `${n}. ${f.titolo} (responsabile: ${nameOf(f.responsabile)}, ${f.ore} ore${f.dopo?.length ? `, dopo: ${f.dopo.join(', ')}` : ''})\n   Attività: ${f.attivita || '-'}\n   Consegna: ${f.consegna || '-'}`;
  const planText = p => `${p.fasi.map((f, i) => phaseText(f, i + 1)).join('\n')}\nOre totali: ${p.fasi.reduce((n, f) => n + (f.ore || 0), 0)}\nDurata complessiva: ${p.tempi || 'da definire'}`;
  /** For an answer to the client: where we are, without our hours. */
  const publicPlan = office => {
    const m = meetingOf(office), tasks = q.tasks.all(office);
    return m?.procedure ? m.procedure.fasi.map((f, i) => `${i + 1}. ${f.titolo} (${nameOf(f.responsabile)}): ${f.consegna}. ${tasks[i] ? `Stato: ${STATES[tasks[i].status]}` : 'Non è ancora iniziata'}.`).join('\n') : 'Il piano non c’è ancora.';
  };
  const taskText = t => `Fase ${t.n}: ${t.title}\nChe cosa si fa: ${t.goal}\nÈ fatta quando: ${t.done_when}\nOre previste: ${t.hours}`;
  const doneText = office => q.drafts.all(office).filter(d => d.status === 'approved').map(d => `Fase ${d.n}, «${d.title}» di ${nameOf(d.owner_id)}: ${d.summary}\n${clip(plainText(d), DONE_SHOWN)}`).join('\n\n') || 'Nessuno finora.';
  const commentText = c => `- ${c.author === 'client' ? 'Il cliente' : 'La persona che controlla'}${c.x === null ? '' : ` (nel punto a ${Math.round(c.x * 100)}% da sinistra e ${Math.round(c.y * 100)}% dall’alto)`}: ${c.author === 'client' ? material('il cliente', c.text) : c.text}`;
  /** Why there must be a new version: what the client or the admin wrote, or what the colleague found. */
  function corrections(d) {
    if (!d) return '';
    const comments = q.comments.all(d.id), review = json(d.review);
    const what = comments.length ? comments.map(commentText).join('\n') : (review?.problemi || []).map(p => `- ${p.punto}${p.correzione ? `. Correzione: ${p.correzione}` : ''}`).join('\n');
    return what ? `C’è già una versione ${d.version}, e va corretta. Cambia quello che è chiesto e lascia com’è il resto.\nChe cosa cambiare:\n${what}\n\nLa versione ${d.version} (formato: ${d.kind}):\n${material('il tuo lavoro di prima', d.body.slice(0, DRAFT_SHOWN))}` : '';
  }
  const goal = (agent, step, vars) => fillTemplate(settings.prompt(agent, step), vars);
  /** A colleague added later has the steps of an expert; Paolo and Elena are the ones who check. */
  const checkerOf = owner => ['elena', 'paolo'].find(id => id !== owner && team.byId.has(id)) || null;

  // ---- Starting each kind of run ----

  const start = {
    meeting: office => engine().start({ office, agent: team.reception.id, kind: 'riunione', goal: goal(team.reception.id, 'riunione', { richiesta: request(office) }) }),
    plan: office => engine().start({ office, agent: 'paolo', kind: 'piano', goal: goal('paolo', 'piano', { richiesta: request(office), interventi: meetingText(meetingOf(office)), listino: catalogue() }), data: { letto: now() } }),
    quote: office => engine().start({ office, agent: 'giulio', kind: 'preventivo', goal: goal('giulio', 'offerta', { richiesta: request(office), procedura: planText(meetingOf(office).procedure), listino: catalogue(true), iva: settings.get('vat_percent') }) }),
    /** `round` counts the checks since a person last looked at it. */
    task(t, round = 0) {
      const last = q.lastDraft.get(t.id);
      q.taskStatus.run('doing', now(), t.id);
      return engine().start({ office: t.session_id, agent: t.owner_id, kind: 'lavoro', data: { task: t.id, title: t.title, round }, key: `lavoro:${t.id}:${(last?.version || 0) + 1}`,
        goal: goal(t.owner_id, 'bozza', { fase: taskText(t), richiesta: request(t.session_id), procedura: planText(meetingOf(t.session_id).procedure), lavori_precedenti: doneText(t.session_id), correzioni: corrections(last) }) });
    },
    check(d, round) {
      const agent = checkerOf(d.owner_id), t = q.task.get(d.task_id);
      const before = d.version > 1 && corrections(raw.prepare('SELECT * FROM drafts WHERE task_id = ? AND version = ?').get(d.task_id, d.version - 1)).split('\n\nLa versione')[0];
      return engine().start({ office: d.session_id, agent, kind: 'controllo', data: { draft: d.id, title: d.title, round }, key: `controllo:${d.id}`,
        goal: goal(agent, 'verifica', { richiesta: request(d.session_id), fase: taskText(t), documento: `${d.title}\n${d.summary}\n\n${material(`il lavoro di ${nameOf(d.owner_id)}, formato ${d.kind}`, d.body.slice(0, DRAFT_SHOWN))}`, correzioni: before ? `Era già stato chiesto di cambiare qualcosa. Controlla che sia stato fatto:\n${before}` : '' }) });
    },
    ask(ctx, { to, question, message }) {
      return ctx.start({ office: ctx.office, agent: to, kind: 'consulto', parent: ctx.run.id, data: { message, to: ctx.agent },
        goal: goal(to, 'consulto', { chi: nameOf(ctx.agent), domanda: question, richiesta: request(ctx.office) }) });
    },
    talk(office, agent, { text, draft }) {
      const before = q.chat.all(office).filter(c => c.agent_id === agent).slice(-10);
      q.addChat.run(office, agent, 'client', text, draft?.id ?? null, 0, now());
      return engine().start({ office, agent, kind: 'cliente', data: { draft: draft?.id ?? null }, goal: goal(agent, 'messaggio', {
        messaggio: material('il cliente', text), richiesta: request(office), procedura: publicPlan(office), documento: draft ? `«${draft.title}», versione ${draft.version}: ${draft.summary}\n${plainText(draft).slice(0, 8000)}` : 'Nessuna.',
        domande_precedenti: before.map(c => `${c.author === 'client' ? `Cliente: ${material('il cliente', c.text)}` : `Tu: ${c.text}`}`).join('\n') || 'Nessuno.' }) });
    },
  };

  // ---- The work, one row at a time ----

  /** The pieces of the plan become tasks, once. What an older version of the office had already written counts as done. */
  function makeTasks(office, written = new Set()) {
    if (q.tasks.all(office).length) return;
    const t = now();
    for (const [i, f] of meetingOf(office).procedure.fasi.entries()) {
      // Plans written before the tasks existed had no order of their own: one piece after the other.
      const after = f.dopo ?? (i ? [i] : []);
      q.addTask.run(office, i + 1, f.titolo, owners.has(f.responsabile) ? f.responsabile : 'paolo', f.attivita || f.titolo, f.consegna || f.titolo, f.ore || 0, JSON.stringify(after), written.has(i) ? 'done' : 'todo', t, t);
    }
  }
  /** Starts every piece whose turn has come. Safe to call at any time. */
  function advance(office) {
    return engine().tx(() => {
      const tasks = q.tasks.all(office), done = new Set(tasks.filter(t => t.status === 'done').map(t => t.n));
      for (const t of tasks) if (t.status === 'todo' && json(t.after, []).every(n => done.has(n))) start.task(t);
      if (tasks.length && done.size === tasks.length) on.allDone(office);
    });
  }
  /** After a stop: what had failed by its own fault gets another try. */
  function again(office) {
    return engine().tx(() => {
      const stuck = q.tasks.all(office).filter(t => t.status === 'stuck');
      for (const t of stuck) start.task(t);
      return stuck.length;
    });
  }

  function handOver(d, { clean }) {
    const direct = settings.get('client_direct') && clean && !gapsIn(`${d.title}\n${d.summary}\n${d.body}`);
    if (direct) return toClient(d);
    q.draftStatus.run('admin', now(), d.id); q.taskStatus.run('admin', now(), d.task_id);
    on.draft(d.session_id, q.draft.get(d.id), 'admin');
  }
  function toClient(d) {
    q.draftStatus.run('client', now(), d.id); q.taskStatus.run('client', now(), d.task_id);
    on.draft(d.session_id, q.draft.get(d.id), 'client');
  }
  function redo(d, round = 0) {
    q.draftStatus.run('changes', now(), d.id);
    start.task(q.task.get(d.task_id), round);
  }

  const kinds = {
    riunione: { tools: [...OWN, 'convoca', 'chiedi_a_collega', 'leggi_catalogo'], finish: 'chiudi_riunione', steps: 10,
      onDone(run, r) {
        q.decisions.run(JSON.stringify({ sintesi: r.sintesi, decisioni: r.decisioni }), now(), run.session_id);
        for (const question of r.domande) q.addQuestion.run(run.session_id, question, now());
      } },
    stima: { tools: [...OWN, 'chiedi_a_collega', 'leggi_catalogo'], finish: 'consegna_stima', steps: 8,
      onDone(run, r) {
        const m = meetingOf(run.session_id), all = [...m.contributions.filter(c => c.member !== run.agent_id), { member: run.agent_id, ...r }];
        // They think at the same time and end in any order: the table shows them as Nina called them.
        q.contributions.run(JSON.stringify(m.attendees.flatMap(a => all.filter(c => c.member === a))), now(), run.session_id);
      } },
    piano: { tools: [...OWN, 'chiedi_a_collega', 'leggi_bacheca', 'leggi_catalogo'], finish: 'consegna_piano', steps: 10, tokens: 6000,
      onDone: (run, r) => { q.procedure.run(JSON.stringify({ ...r, letto: run.data.letto }), now(), run.session_id); } },
    preventivo: { tools: [...OWN, 'chiedi_a_collega', 'leggi_bacheca'], finish: 'consegna_preventivo', steps: 8,
      onDone(run, r) {
        if (!r.voci.length) return;                                // nothing we sell: the pipeline tells the admin what is missing
        const x = checkQuote(r, settings.get('vat_percent')), t = now();
        q.addQuote.run(run.session_id, (q.lastQuote.get(run.session_id)?.version || 0) + 1, JSON.stringify(x.voci), x.net_cents, x.vat_percent, x.vat_cents, x.total_cents, x.deposit_cents, x.tempi, x.note, t + QUOTE_VALID_MS, t, JSON.stringify(r.fuori));
      } },
    consulto: { tools: ['leggi_skill', 'leggi_appunti', 'leggi_lavori', 'leggi_catalogo'], steps: 5,
      onDone: (run, answer) => { q.say.run(run.session_id, run.agent_id, run.data.to, clip(answer, 4000), run.data.message, run.id, now()); } },
    lavoro: { tools: [...OWN, 'chiedi_a_collega', 'scrivi_al_team', 'leggi_bacheca', 'leggi_lavori', 'leggi_catalogo', 'chiedi_al_cliente'], finish: 'consegna_bozza', steps: 16, tokens: 16_000,
      onDone(run, r) {
        const t = q.task.get(run.data.task), version = (q.lastDraft.get(t.id)?.version || 0) + 1;
        const d = q.draft.get(Number(q.addDraft.run(t.id, version, r.kind, r.title, r.summary, r.body, now()).lastInsertRowid));
        if (!checkerOf(t.owner_id)) return handOver(d, { clean: false });
        q.taskStatus.run('check', now(), t.id);
        start.check(d, run.data.round);
      },
      onFailed(run, why) { q.taskStatus.run('stuck', now(), run.data.task); on.stuck(run.session_id, q.task.get(run.data.task), why); } },
    controllo: { tools: ['leggi_skill', 'leggi_appunti', 'leggi_lavori'], finish: 'consegna_controllo', steps: 6,
      onDone(run, r) {
        const d = q.draft.get(run.data.draft);
        if (d.status !== 'check') return;                          // a person was faster
        q.review.run(JSON.stringify({ da: run.agent_id, ...r }), d.id);
        if (r.esito !== 'ok' && run.data.round + 1 < CHECK_ROUNDS) redo(q.draft.get(d.id), run.data.round + 1);
        else handOver(d, { clean: r.esito === 'ok' });
      },
      // A check that fails does not stop the work: a person reads it, and knows that nobody checked it.
      onFailed(run) {
        const d = q.draft.get(run.data.draft);
        if (d.status !== 'check') return;
        q.review.run(JSON.stringify({ da: run.agent_id, esito: 'non_riuscito', problemi: [] }), d.id);
        handOver(d, { clean: false });
      } },
    // When it fails a person answers the client: starting it again later would answer twice.
    cliente: { tools: ['leggi_skill'], finish: 'rispondi_al_cliente', steps: 4, retry: false,
      onDone(run, r) { q.addChat.run(run.session_id, run.agent_id, 'agent', r.testo, run.data.draft, r.serve_una_persona ? 1 : 0, now()); on.answered(run.session_id, run.agent_id, r); },
      onFailed: (run, why) => on.unanswered(run.session_id, run.agent_id, why) },
  };

  // ---- The tools that belong to the work: nobody can take them away ----

  const own = {
    convoca: {
      always: true, description: 'Chiama in riunione gli esperti che servono e aspetta le loro stime. Ognuno stima da solo, senza vedere gli altri.',
      parameters: O({ esperti: { type: 'array', minItems: 1, maxItems: MAX_EXPERTS, items: O({ id: T('L’id dell’esperto.', 40), compito: T('Che cosa deve stimare, e che cosa invece resta ai colleghi.', 600) }) },
        ordine_del_giorno: list(T('Un punto, breve e concreto.', 200), 'Da 2 a 6 punti legati a questa richiesta: li legge anche il cliente.') }),
      run(ctx, a) {
        const m = meetingOf(ctx.office), called = a.esperti.map(e => ({ id: e.id.trim().toLowerCase(), compito: e.compito.trim() }));
        for (const e of called) {
          if (!experts.has(e.id)) throw new ToolError(`«${e.id}» non si può convocare. Scegli tra: ${[...experts].map(([id, p]) => `${id} (${p.role})`).join(', ')}.`);
          if (!e.compito) throw new ToolError(`Scrivi il compito di ${nameOf(e.id)}.`);
        }
        const before = m.attendees.filter(id => experts.has(id)), fresh = called.filter((e, i) => !before.includes(e.id) && called.findIndex(x => x.id === e.id) === i);
        if (!fresh.length) throw new ToolError('Hai già convocato questi esperti: leggi le loro stime.');
        if (before.length + fresh.length > MAX_EXPERTS) throw new ToolError(`In riunione ci sono al massimo ${MAX_EXPERTS} esperti.`);
        const agenda = m.agenda.length ? m.agenda : strings(a.ordine_del_giorno, 6, 200).filter(x => !INTERNAL.test(x));
        // Paolo and Giulio come at the end, for the plan and the quote.
        q.convened.run(JSON.stringify([...before, ...fresh.map(e => e.id), ...['paolo', 'giulio'].filter(id => team.byId.has(id))]), JSON.stringify(agenda), now(), ctx.office);
        const richiesta = request(ctx.office);
        return { wait: fresh.map(e => `run:${ctx.start({ office: ctx.office, agent: e.id, kind: 'stima', parent: ctx.run.id, goal: goal(e.id, 'stima', { compito: e.compito, richiesta,
          colleghi: called.filter(x => x.id !== e.id).map(x => `- ${x.id}: ${x.compito}`).join('\n') || 'Nessuno.', ordine_del_giorno: agenda.map(x => `- ${x}`).join('\n'), listino: catalogue() }) }).id}`) };
      },
    },
    chiudi_riunione: {
      description: 'Chiude la riunione e passa il progetto a Paolo per il piano di lavoro.',
      parameters: O({ sintesi: T('Il progetto in poche righe, per la squadra: che cosa facciamo, chi fa che cosa, a che cosa stare attenti.'),
        decisioni: list(O({ punto: T('Che cosa c’era da decidere.', 300), decisione: T('Che cosa fate.', 400), motivo: T('Perché.', 400), per_cliente: T('Una frase semplice per il cliente: che cosa abbiamo scelto e perché gli conviene. Niente ore, prezzi o discussioni.', 300) }), 'Solo i punti su cui c’era davvero una scelta. Può essere vuoto.'),
        domande_cliente: { type: 'array', maxItems: 3, items: T('Una domanda in parole semplici, dando del tu.', 300), description: 'Può essere vuoto.' } }),
      run(ctx, a) {
        if (!meetingOf(ctx.office).contributions.length) throw new ToolError('Non c’è ancora nessuna stima: convoca gli esperti che servono.');
        return { finish: checked(() => checkClosing(a)) };
      },
    },
    consegna_stima: {
      description: 'Consegna la tua stima a Nina.',
      parameters: O({ attivita: { type: 'array', minItems: 1, maxItems: 8, items: O({ titolo: T('L’attività in poche parole.', 200), ore: N('Ore di lavoro.', 1, 200) }) }, rischi: list(T('Un rischio in una frase.', 300), 'Può essere vuoto.'), domande: list(T('Una domanda per il cliente.', 300), 'Può essere vuoto.') }),
      run: (ctx, a) => ({ finish: checked(() => checkContribution(a)) }),
    },
    consegna_piano: {
      description: 'Consegna il piano di lavoro.',
      parameters: O({ fasi: { type: 'array', minItems: 1, maxItems: 10, items: O({ titolo: T('Il nome della fase.', 200), responsabile: T('L’id di chi la fa.', 40), attivita: T('Che cosa si fa, in 1-3 frasi.', 1000), consegna: T('Quando è fatta: che cosa vede il cliente.', 500), ore: N('Ore della fase.'), dopo: list(N('Il numero di una fase precedente.', 1, 10), 'Le fasi che devono essere approvate prima. Vuoto se può partire subito.') }) },
        tempi: T('Durata complessiva, per esempio «6 settimane».', 300) }),
      run: (ctx, a) => ({ finish: checked(() => checkProcedure(a, owners)) }),
    },
    consegna_preventivo: {
      description: 'Consegna il preventivo. Gli importi li calcola il sistema.',
      parameters: O({ voci: list(O({ codice: T('Il codice del catalogo, scritto uguale.', 40), quantita: N('Quante.', 1, 100) }), 'Le voci scelte.'), fuori_catalogo: list(T('Una cosa chiesta che non vendiamo.', 200), 'Può essere vuoto.'), tempi: T('Per esempio «6 settimane dal pagamento dell’acconto».', 300), note: T('Che cosa è incluso, che cosa no, le ipotesi fatte. Senza cifre in euro.', 4000) }),
      run(ctx, a) {
        const services = settings.get('services'), codes = new Set(services.flatMap(s => s.voci).map(v => v.codice)), unknown = a.voci.map(v => v.codice.trim().toLowerCase()).filter(c => !codes.has(c));
        if (unknown.length) throw new ToolError(`Questi codici non sono nel catalogo: ${unknown.join(', ')}. Usa un codice dell’elenco, oppure descrivi la cosa in fuori_catalogo.`);
        const { voci, fuori } = priceChoice(a, services), x = { voci, fuori, tempi: a.tempi, note: a.note };
        if (!voci.length && !fuori.length) throw new ToolError('Il preventivo è vuoto: scegli le voci dal catalogo.');
        if (voci.length) checked(() => checkQuote(x, settings.get('vat_percent')));
        return { finish: x };
      },
    },
    consegna_bozza: {
      description: 'Consegna il lavoro finito di questa fase: un collega lo controlla, poi lo vede il cliente.',
      parameters: O({ formato: { type: 'string', enum: ['pagina', 'testo'], description: '«pagina»: un file HTML completo che si vede com’è. «testo»: testo semplice.' }, titolo: T('Il titolo, per il cliente.', 200),
        riassunto: T('1-3 frasi per il cliente: che cosa guarda e su che cosa ci serve il suo parere. Niente ore o prezzi.', 600), contenuto: T('Il lavoro completo: tutto il file HTML, oppure tutto il testo.', 60_000) }),
      run: (ctx, a) => ({ finish: checked(() => checkDraft(a)) }),
    },
    consegna_controllo: {
      description: 'Consegna il risultato del controllo.',
      parameters: O({ esito: { type: 'string', enum: ['ok', 'da_correggere'] }, problemi: { type: 'array', maxItems: 5, items: O({ punto: T('Che cosa non va e dove.', 400), correzione: T('Che cosa deve fare il collega.', 400) }), description: 'Vuoto se va bene.' } }),
      run: (ctx, a) => ({ finish: checked(() => checkReview(a)) }),
    },
    rispondi_al_cliente: {
      description: 'Manda la tua risposta al cliente.',
      parameters: O({ testo: { ...T('La risposta.', 1500), minLength: 1 }, serve_una_persona: { type: 'boolean', description: 'true se serve una decisione che tu non puoi prendere.' } }),
      run(ctx, a) {
        // Nobody reads this answer before the client does.
        if (SAID_INSIDE.test(a.testo) || gapsIn(a.testo)) throw new ToolError('Al cliente non si scrivono ore di lavoro, importi in euro o parti da completare. Riscrivi la risposta senza, e se serve una decisione metti serve_una_persona.');
        return { finish: { ...a, testo: a.testo.trim() } };
      },
    },
  };

  const tools = { ...createTools({ raw, settings, skills, team, ask: start.ask, asked: (office, x) => on.question(office, x) }), ...own };

  // ---- What a person decides: the only way a draft moves on ----

  const refuse = (status, msg) => { throw new PipelineError(status, msg); };
  const draftIn = (office, id, status, gone) => {
    const d = Number.isSafeInteger(id) ? q.draft.get(id) : null;
    if (!d || d.session_id !== office) refuse(404, 'Bozza non trovata.');
    if (d.status !== status) refuse(409, gone);
    return d;
  };
  function commentsOf(listed) {
    const out = (Array.isArray(listed) ? listed : []).map(c => {
      const text = typeof c?.text === 'string' ? c.text.trim() : '', point = [c?.x, c?.y];
      if (!text) refuse(400, 'Scrivi che cosa vuoi cambiare.');
      if (text.length > 2000) refuse(400, 'Una richiesta è troppo lunga (massimo 2000 caratteri).');
      const placed = point.every(v => typeof v === 'number' && v >= 0 && v <= 1);
      if (!placed && point.some(v => v !== undefined && v !== null)) refuse(400, 'Il punto sulla bozza non è valido: segnalo di nuovo.');
      return { text, x: placed ? point[0] : null, y: placed ? point[1] : null };
    });
    if (!out.length) refuse(400, 'Scrivi che cosa vuoi cambiare.');
    if (out.length > 20) refuse(400, 'Al massimo 20 richieste per volta.');
    return out;
  }
  const GONE_ADMIN = 'Questa bozza non aspetta più te: riapri l’ufficio.', GONE_CLIENT = 'Questa bozza è cambiata: ricarica la pagina e guarda l’ultima versione.';

  const people = {
    /** The admin sends a draft to the client, with small corrections if any: { title?, summary?, body? }. */
    adminApproves(office, id, edits = {}) {
      return engine().tx(() => {
        const d = draftIn(office, id, 'admin', GONE_ADMIN), pick = (k, max, what) => {
          if (edits[k] === undefined) return d[k];
          if (typeof edits[k] !== 'string' || !edits[k].trim()) refuse(400, `Scrivi ${what} della bozza.`);
          if (edits[k].trim().length > max) refuse(400, `${what} è troppo lungo (massimo ${max} caratteri).`);
          return edits[k].trim();
        };
        const next = { title: pick('title', 200, 'il titolo'), summary: pick('summary', 600, 'il riassunto'), body: pick('body', d.kind === 'pagina' ? 60_000 : 20_000, 'il contenuto') };
        const gaps = gapsIn(Object.values(next).join('\n'));
        if (gaps) refuse(400, `Nel testo ${gaps === 1 ? 'manca ancora un dato' : `mancano ancora ${gaps} dati`}: cerca «[DA COMPLETARE», scrivi il dato o togli la frase, poi approva.`);
        q.editDraft.run(next.title, next.summary, next.body, d.id);
        toClient(q.draft.get(d.id));
      });
    },
    adminAsksChanges: (office, id, comments) => engine().tx(() => {
      const d = draftIn(office, id, 'admin', GONE_ADMIN);
      for (const c of commentsOf(comments)) q.addComment.run(d.id, 'admin', c.x, c.y, c.text, now());
      redo(q.draft.get(d.id));
    }),
    clientApproves: (office, id) => engine().tx(() => {
      const d = draftIn(office, id, 'client', GONE_CLIENT);
      q.draftStatus.run('approved', now(), d.id); q.taskStatus.run('done', now(), d.task_id);
      advance(office);
      return d;
    }),
    /** -> how many times this piece has come back from the client. */
    clientAsksChanges: (office, id, comments) => engine().tx(() => {
      const d = draftIn(office, id, 'client', GONE_CLIENT);
      for (const c of commentsOf(comments)) q.addComment.run(d.id, 'client', c.x, c.y, c.text, now());
      redo(q.draft.get(d.id));
      return { draft: d, times: q.drafts.all(office).filter(x => x.task_id === d.task_id && x.sent_at && x.status === 'changes').length };
    }),
  };

  return { tools, kinds, start, makeTasks, advance, again, ...people, tasksOf: office => q.tasks.all(office), draftsOf: office => q.drafts.all(office).map(d => ({ ...d, review: json(d.review), comments: q.comments.all(d.id) })), chatOf: office => q.chat.all(office), owners, planText, publicPlan };
}
