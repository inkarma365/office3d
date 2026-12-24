// The tools an agent can have (server/harness/tool-list.js names them for the admin), and leggi_skill, which everybody has.
// Each one is a plain function on the database, bound to the office of its run: no argument can name another office. What
// a tool gives back goes to the model as data. The tools that end a piece of work are in flow.js, with the work itself.
import { ToolError } from './engine.js';
import { servicesText, hasItems } from '../services.js';
import { gapsIn } from '../legal.js';
import { forClient, TEAM_QUESTION_CHARS } from '../checks.js';

const text = (description, maxLength = 1500) => ({ type: 'string', minLength: 1, maxLength, description });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const FOR_CLIENT = { type: 'string', maxLength: 300, description: 'Facoltativo: una frase semplice che il cliente può leggere mentre vi guarda lavorare. Niente ore, prezzi o discussioni interne.' };
const OPEN_QUESTIONS = 3, ALL_QUESTIONS = 10;                       // the agents may put to one client
const LAST = 40;                                                   // messages and notes read at once

/** `ask(ctx, {to, question})` starts the run of the colleague; `asked(office, id)` tells the pipeline there is a question for the client. */
export function createTools({ raw, settings, skills, team, ask, asked }) {
  const q = {
    say: raw.prepare('INSERT INTO agent_messages (session_id, from_id, to_id, kind, text, public, reply_to, run_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    board: raw.prepare(`SELECT * FROM (SELECT * FROM agent_messages WHERE session_id = ? ORDER BY id DESC LIMIT ${LAST}) ORDER BY id`),
    note: raw.prepare('INSERT INTO project_notes (session_id, agent_id, text, source, certain, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    notes: raw.prepare(`SELECT * FROM (SELECT * FROM project_notes WHERE session_id = ? ORDER BY id DESC LIMIT ${LAST}) ORDER BY id`),
    tasks: raw.prepare(`SELECT t.n, t.title, t.owner_id, t.status, t.done_when, d.version, d.kind, d.title AS draft, d.body FROM tasks t
                        LEFT JOIN drafts d ON d.id = (SELECT id FROM drafts WHERE task_id = t.id ORDER BY version DESC LIMIT 1) WHERE t.session_id = ? ORDER BY t.n`),
    questions: raw.prepare('SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE answer IS NULL) AS open FROM client_questions WHERE session_id = ? AND agent_id IS NOT NULL'),
    addQuestion: raw.prepare('INSERT INTO client_questions (session_id, question, agent_id, created_at, sent_at) VALUES (?, ?, ?, ?, ?)'),
  };
  const nameOf = id => team.byId.get(id)?.name || (id === team.reception.id ? team.reception.name : id);

  return {
    leggi_skill: {
      always: true, description: 'Legge il testo di una tua skill: come si fa bene un certo lavoro.',
      parameters: object({ id: text('L’id della skill, dall’elenco nelle tue istruzioni.', 60) }),
      run(ctx, a) {
        const s = skills.of(ctx.agent).find(x => x.id === a.id);
        if (!s) throw new ToolError(`Non hai la skill «${a.id}». Le tue: ${skills.of(ctx.agent).map(x => x.id).join(', ') || 'nessuna'}.`);
        return `${s.title}\n\n${s.body}`;
      },
    },
    chiedi_a_collega: {
      description: 'Fa una domanda precisa a un collega e aspetta la sua risposta. Lui vede la richiesta del cliente e la tua domanda, non il tuo lavoro: scrivi tutto quello che gli serve per rispondere.',
      parameters: object({ collega: text('L’id del collega.', 40), domanda: text('Una domanda sola, con i dati che servono.'), per_cliente: FOR_CLIENT }, ['collega', 'domanda']),
      run(ctx, a) {
        const to = a.collega.trim().toLowerCase();
        if (!team.byId.has(to)) throw new ToolError(`Il collega «${a.collega}» non esiste. Usa l’id: ${[...team.byId.keys()].filter(id => id !== ctx.agent).join(', ')}.`);
        if (to === ctx.agent) throw new ToolError('Non puoi fare una domanda a te stesso.');
        const id = Number(q.say.run(ctx.office, ctx.agent, to, 'domanda', a.domanda, forClient(a.per_cliente) || null, null, ctx.run.id, ctx.now()).lastInsertRowid);
        return { wait: `run:${ask(ctx, { to, question: a.domanda, message: id }).id}` };
      },
    },
    scrivi_al_team: {
      description: 'Lascia in bacheca un messaggio per tutta la squadra. Usalo per una decisione o un dato che serve anche agli altri.',
      parameters: object({ testo: text('Il messaggio.'), per_cliente: FOR_CLIENT }, ['testo']),
      run(ctx, a) { q.say.run(ctx.office, ctx.agent, null, 'nota', a.testo, forClient(a.per_cliente) || null, null, ctx.run.id, ctx.now()); },
    },
    leggi_bacheca: {
      description: 'Legge gli ultimi messaggi della squadra su questo progetto: domande, risposte e note.',
      parameters: object({}),
      run: ctx => q.board.all(ctx.office).map(m => ({ da: m.from_id, ...(m.to_id && { a: m.to_id }), tipo: m.kind, testo: m.text })),
    },
    annota: {
      description: 'Scrive un appunto del progetto che i colleghi leggeranno anche tra giorni: un fatto, una scelta, un vincolo.',
      parameters: object({ testo: text('L’appunto, una cosa sola.', 1000), fonte: text('Da dove lo sai: il cliente, un collega, il piano…', 200), certo: { type: 'boolean', description: 'false se lo supponi.' } }),
      run(ctx, a) { q.note.run(ctx.office, ctx.agent, a.testo, a.fonte, a.certo ? 1 : 0, ctx.now()); },
    },
    leggi_appunti: {
      description: 'Legge gli appunti del progetto, con la fonte e se sono certi.',
      parameters: object({}),
      run: ctx => q.notes.all(ctx.office).map(n => ({ di: n.agent_id, testo: n.text, fonte: n.source, certo: !!n.certain })),
    },
    leggi_lavori: {
      description: 'Senza numero, l’elenco delle fasi del progetto e a che punto sono. Con il numero, l’ultima versione del lavoro di quella fase.',
      parameters: object({ numero: { type: 'integer', minimum: 1, maximum: 99, description: 'Il numero della fase.' } }, []),
      run(ctx, a) {
        const tasks = q.tasks.all(ctx.office);
        if (a.numero === undefined) return tasks.map(t => ({ numero: t.n, titolo: t.title, responsabile: t.owner_id, stato: STATES[t.status], consegna: t.done_when, ...(t.version && { versione: t.version }) }));
        const t = tasks.find(x => x.n === a.numero);
        if (!t) throw new ToolError(`Non c’è una fase ${a.numero}.`);
        if (!t.body) throw new ToolError(`La fase ${a.numero}, «${t.title}», non ha ancora una bozza: chiedi a ${nameOf(t.owner_id)}.`);
        return { numero: t.n, titolo: t.draft, autore: t.owner_id, versione: t.version, stato: STATES[t.status], formato: t.kind, contenuto: t.body };
      },
    },
    leggi_catalogo: {
      description: 'Legge i servizi che vendiamo, che cosa è compreso, le ore previste e le regole dell’agenzia. Senza prezzi.',
      parameters: object({}),
      run() {
        const services = settings.get('services'), rules = settings.get('price_list').trim();
        return [hasItems(services) ? servicesText(services) : 'Il catalogo è vuoto.', rules && `Regole dell’agenzia:\n${rules}`].filter(Boolean).join('\n\n');
      },
    },
    chiedi_al_cliente: {
      description: 'Manda una domanda al cliente e si ferma finché non risponde: possono passare giorni. Usalo solo se senza la risposta il lavoro sarebbe sbagliato.',
      parameters: object({ domanda: text('Una domanda sola, in parole semplici, dando del tu.', TEAM_QUESTION_CHARS) }),
      run(ctx, a) {
        const n = q.questions.get(ctx.office);
        if (n.open >= OPEN_QUESTIONS) throw new ToolError('Il cliente ha già altre domande aperte: vai avanti con un’ipotesi e dichiarala nel lavoro.');
        if (n.n >= ALL_QUESTIONS) throw new ToolError('Abbiamo già fatto troppe domande a questo cliente: vai avanti con un’ipotesi e dichiarala nel lavoro.');
        // A person reads it first, unless the admin lets the agents write to the client on their own.
        const direct = settings.get('client_direct') && !gapsIn(a.domanda), t = ctx.now();
        const id = Number(q.addQuestion.run(ctx.office, a.domanda.replace(/\s+/g, ' ').trim(), ctx.agent, t, direct ? t : null).lastInsertRowid);
        asked(ctx.office, { id, agent: ctx.agent, question: a.domanda, direct });
        return { wait: `domanda:${id}` };
      },
    },
  };
}

export const STATES = { todo: 'da iniziare', doing: 'in corso', check: 'al controllo', admin: 'la legge una persona', client: 'aspetta il cliente', done: 'approvata', stuck: 'ferma' };
