// From Nina's brief to the paid work: the meeting, the plan, the quote, then the drafts that the client approves one by one.
// What the agents do is in server/harness/flow.js, and the engine (server/harness/engine.js) runs it; here is what is around:
// when each part starts, what the client and the admin may do and read, the messages, the robots on the page.
// Livia writes the legal texts: the conditions of the service with the quote, the others at the end, from the pieces of
// work she picks (server/legal.js).
// Every step is saved before the next one starts, so a failed or interrupted run continues from where it stopped and
// never pays twice for a step that is already done.
//
// Everything the model returns is untrusted: types are checked, texts are clipped, unknown team members are dropped
// (server/checks.js), and the money is computed here, never taken from the model.
import { createHash } from 'node:crypto';
import { clip, isObject } from './lib.js';
import { publicBrief } from './tenants.js';
import { hasItems } from './services.js';
import { LEGAL_PHASE, skillOf, legalPhase, skillsIndex, skillText, checkAnalysis, gapsIn, fillClient } from './legal.js';
import { adminMail, euro } from './mailer.js';
import { PipelineError, bad, str, long, forClient, requestText, checkQuote, checkDocument, DOC_TITLE_CHARS, DOC_BODY_CHARS, MAX_TEAM_QUESTIONS, TEAM_QUESTION_CHARS } from './checks.js';
import { createEngine } from './harness/engine.js';
import { createFlow, plainText } from './harness/flow.js';
import { createContext, material } from './harness/context.js';

export { PipelineError };

const DAY = 24 * 60 * 60 * 1000;
const QUOTE_VALID_MS = 30 * DAY;
export const MAX_QUESTIONS = 10, QUESTION_CHARS = 1000;
export const ANSWER_CHARS = 1000, CHAT_CHARS = 1000, CHAT_PER_DAY = 20;
// Stages only move forward on their own; the admin can still set any stage by hand.
export const STAGES = ['brief', 'meeting', 'quote_draft', 'quote', 'accepted', 'paid', 'working', 'review', 'done', 'settled'];
/**
 * `db` is openDb's object, `tenants` the open offices (their stores and pages), `mailer` sends mail, `cfg` the server
 * config (publicUrl, adminEmail, stripe), `now` the clock. All model calls go through `llm` (server/llm.js);
 * `contacts` (server/contacts.js) keeps the questions that only a person can answer;
 * `usage` (server/usage.js) knows what they cost and `budget` (server/budget.js) how much an office may still spend;
 * `outbox` (server/outbox.js) writes to the client; `skills` (server/harness/skills.js) are what the agents can read.
 */
export function createPipeline({ db, llm, usage = null, budget = null, settings, team, tenants, mailer, cfg, outbox, skills, contacts = null, log = console, now = () => Date.now() }) {
  const raw = db.raw, members = team.byId;
  const lawyer = members.has('livia') ? 'livia' : null;
  const nameOf = id => members.get(id)?.name || (id === team.reception.id ? team.reception.name : id);
  const who = id => ({ id, name: nameOf(id) });
  const adminUrl = `${cfg.publicUrl}/admin`;
  const q = {
    meeting: raw.prepare('SELECT * FROM meetings WHERE session_id = ?'),
    newMeeting: raw.prepare('INSERT INTO meetings (session_id, status, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(session_id) DO NOTHING'),
    meetingsSince: raw.prepare("SELECT COUNT(*) AS n FROM meetings WHERE created_at > ? AND status <> 'waiting'"),
    status: raw.prepare('UPDATE meetings SET status = ?, error = ?, updated_at = ? WHERE session_id = ?'),
    clearTable: raw.prepare("UPDATE meetings SET attendees = '[]', agenda = '[]', contributions = '[]', updated_at = ? WHERE session_id = ?"),
    legal: raw.prepare('UPDATE meetings SET legal = ?, updated_at = ? WHERE session_id = ?'),
    procedure: raw.prepare('UPDATE meetings SET procedure = ?, updated_at = ? WHERE session_id = ?'),
    teamQuestions: raw.prepare('SELECT id, question, answer, agent_id, created_at, sent_at, answered_at FROM client_questions WHERE session_id = ? ORDER BY id'),
    sendTeamQuestion: raw.prepare('UPDATE client_questions SET question = ?, sent_at = ? WHERE id = ? AND session_id = ? AND sent_at IS NULL'),
    dropTeamQuestion: raw.prepare('DELETE FROM client_questions WHERE id = ? AND session_id = ? AND sent_at IS NULL'),
    answerTeamQuestion: raw.prepare('UPDATE client_questions SET answer = ?, answered_at = ? WHERE id = ? AND session_id = ? AND sent_at IS NOT NULL AND answer IS NULL'),
    work: raw.prepare('UPDATE meetings SET work_status = ?, work_error = ?, updated_at = ? WHERE session_id = ?'),
    unfinished: raw.prepare("SELECT session_id, status, work_status FROM meetings WHERE status IN ('pending', 'running') OR work_status = 'running'"),
    quotes: raw.prepare('SELECT * FROM quotes WHERE session_id = ? ORDER BY version DESC'),
    addQuote: raw.prepare(`INSERT INTO quotes (session_id, version, status, items, net_cents, vat_percent, vat_cents, total_cents, deposit_cents, tempi, note, valid_until, created_at, sent_at, off_catalog)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    editQuote: raw.prepare('UPDATE quotes SET items = ?, net_cents = ?, vat_percent = ?, vat_cents = ?, total_cents = ?, deposit_cents = ?, tempi = ?, note = ? WHERE id = ?'),
    sendQuote: raw.prepare("UPDATE quotes SET status = 'sent', sent_at = ?, valid_until = ? WHERE id = ? AND status = 'draft'"),
    supersede: raw.prepare("UPDATE quotes SET status = 'superseded' WHERE session_id = ? AND status IN ('draft', 'sent')"),
    accept: raw.prepare("UPDATE quotes SET status = 'accepted' WHERE session_id = ? AND status = 'sent'"),
    questions: raw.prepare('SELECT qq.*, qu.version AS quote_version FROM quote_questions qq JOIN quotes qu ON qu.id = qq.quote_id WHERE qq.session_id = ? ORDER BY qq.id'),
    handled: raw.prepare('UPDATE quote_questions SET handled_at = ? WHERE id = ? AND session_id = ? AND wants_change = 1'),
    questionsOf: raw.prepare('SELECT question, answer FROM quote_questions WHERE quote_id = ? ORDER BY id'),
    addQuestion: raw.prepare('INSERT INTO quote_questions (session_id, quote_id, question, answer, wants_change, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    payments: raw.prepare('SELECT id, kind, amount_cents, method, status, created_at, paid_at FROM payments WHERE session_id = ? ORDER BY id'),
    documents: raw.prepare('SELECT phase, member_id, title, body, status, created_at, approved_at, review FROM documents WHERE session_id = ? ORDER BY phase'),
    addDocument: raw.prepare("INSERT INTO documents (session_id, phase, member_id, title, body, status, created_at) VALUES (?, ?, ?, ?, ?, 'draft', ?)"),
    editDocument: raw.prepare("UPDATE documents SET title = ?, body = ? WHERE session_id = ? AND phase = ? AND status = 'draft'"),
    messages: raw.prepare('SELECT id, from_id, to_id, kind, text, public, reply_to, created_at FROM agent_messages WHERE session_id = ? ORDER BY id'),
    chatSince: raw.prepare("SELECT COUNT(*) AS n FROM client_chat WHERE session_id = ? AND author = 'client' AND created_at > ?"),
    approveDocument: raw.prepare("UPDATE documents SET title = ?, body = ?, status = 'approved', approved_at = ? WHERE session_id = ? AND phase = ? AND status = 'draft'"),
  };
  const tx = fn => {
    if (raw.isTransaction) return fn();
    raw.exec('BEGIN IMMEDIATE');
    try { const out = fn(); raw.exec('COMMIT'); return out; } catch (err) { raw.exec('ROLLBACK'); throw err; }
  };
  const jsonOf = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };
  const meetingOf = id => {
    const m = q.meeting.get(id);
    return m ? { ...m, attendees: jsonOf(m.attendees, []), agenda: jsonOf(m.agenda, []), contributions: jsonOf(m.contributions, []), decisions: m.decisions ? jsonOf(m.decisions, null) : null, legal: m.legal ? jsonOf(m.legal, null) : null,
      procedure: m.procedure ? jsonOf(m.procedure, null) : null } : null;
  };
  const quotesOf = id => q.quotes.all(id).map(r => ({ ...r, voci: jsonOf(r.items, []), fuori: jsonOf(r.off_catalog, []) || [] }));
  const liveQuote = id => quotesOf(id).find(x => x.status === 'sent' || x.status === 'accepted') || null;
  const requestOf = (id, row) => requestText(row, q.teamQuestions.all(id).filter(x => x.answer));
  // Meetings held before the engine: each expert spoke after the others and objected, Paolo decided by number.
  const objectionsOf = contributions => contributions.flatMap(c => (c.obiezioni || []).map(o => ({ da: c.member, ...o }))).map((o, i) => ({ n: i + 1, ...o }));
  const session = id => { const row = db.getSession(id); if (!row) throw new PipelineError(404, 'Ufficio non trovato.'); return row; };

  // ---- The office: robots at work, and the open pages told to reload the project ----

  /** One hook-shaped event in the office's store, saved and sent to its open pages. A closed office is loaded first. */
  function emit(id, payload) {
    if (!members.has(payload.session_id)) return;                  // Nina works at reception, not in the client's office
    try {
      const t = tenants.get(id); if (!t) return;
      const event = t.store.ingest(payload);
      if (!event) return;
      tenants.save(t);
      tenants.broadcast(t, { type: 'event', event });
    } catch (err) { log.error(`[pipeline] ${id}: evento dell'ufficio non salvato:`, err.message); }
  }
  const working = (id, member, file, activity) => emit(id, { hook_event_name: 'PreToolUse', session_id: member, tool_name: 'Write', tool_input: { file_path: file }, office_activity: activity });
  const finished = (id, member, activity) => emit(id, { hook_event_name: 'Stop', session_id: member, office_activity: activity });
  const paused = (id, member) => emit(id, { hook_event_name: 'Notification', session_id: member, notification_type: 'idle_prompt', office_activity: 'In pausa: aspetta la squadra' });
  const mailTo = (id, from, to, subject) => from !== to && emit(id, { hook_event_name: 'CoordinationMail', session_id: from, to_session: to, subject });

  /** An approved document reaches the client. Its author may be writing another one: then they go on working, without a "finished". */
  function delivered(id, member, title) {
    const activity = `Documento consegnato: ${clip(title, 60)}`;
    const status = tenants.get(id)?.store.sessions.get(member)?.status;
    if (status === 'working' || status === 'thinking') emit(id, { hook_event_name: 'CoordinationMail', session_id: member, office_activity: activity });
    else finished(id, member, activity);
  }

  /** The pages of an open office reload the project (`{ type: 'office' }`, as for a change of stage). */
  function changed(id) {
    const t = tenants.open.get(id); if (!t) return;
    t.row = db.getSession(id) || t.row;
    tenants.broadcast(t, { type: 'office', office: { id, brief: publicBrief(t.row) } });
  }
  function advance(id, to) {
    const row = db.getSession(id); if (!row) return;
    const from = STAGES.indexOf(row.stage);
    if (from >= STAGES.indexOf(to)) return;
    db.setStage(id, to);
  }

  async function send(mail, what) {
    if (!mail.to) return false;
    try { return !!(await mailer.send(mail))?.sent; } catch (err) { log.error(`[mail] ${what} non riuscita:`, err.message); return false; }
  }
  const notice = (subject, lines) => cfg.adminEmail ? send(adminMail({ to: cfg.adminEmail, subject, lines }), 'avviso all’amministratore') : Promise.resolve(false);

  // ---- The texts the model reads ----

  const hoursOf = list => list.reduce((n, x) => n + (Number(x.ore) || 0), 0);
  /** The hours of the procedure and of the quote, when both have some. `differ` tells the admin to look before sending:
   *  the catalogue counts typical hours, so only a gap of more than a fifth is worth a warning. */
  const hoursCheck = (procedure, quote) => {
    const planned = procedure ? hoursOf(procedure.fasi) : 0, quoted = quote ? hoursOf(quote.voci) : 0;
    return planned && quoted ? { procedura: planned, preventivo: quoted, differ: Math.abs(planned - quoted) > Math.max(planned, quoted) / 5 } : null;
  };
  const procedureText = p => flow.planText(p);
  const quoteText = x => [...x.voci.map(v => `- ${v.descrizione}: ${euro(v.importo_cents)}`),
    `Imponibile: ${euro(x.net_cents)}`, `IVA ${x.vat_percent}%: ${euro(x.vat_cents)}`, `Totale: ${euro(x.total_cents)}`, `Acconto (50%): ${euro(x.deposit_cents)}`,
    `Tempi: ${x.tempi || 'da definire'}`, x.note ? `Note: ${x.note}` : ''].filter(Boolean).join('\n');
  const questionsText = list => list.length ? list.map(x => `Domanda: ${material('il cliente', x.question)}\nRisposta: ${x.answer ?? 'risponde una persona, via email'}`).join('\n\n') : 'Nessuna domanda finora.';
  /** What went wrong, in Italian for the admin. Messages of our own checks and of llm.js are already Italian. */
  const reason = err => err instanceof PipelineError || err?.name === 'LlmError' ? err.message : 'errore interno del server';

  // llm.js sent nothing: the admin stopped all agents, or the office reached its spending cap.
  const stoppedByPause = err => err?.code === 'paused', stoppedByCap = err => err?.code === 'cap';
  const agentsPaused = () => settings.get('agents_paused') === true;
  const busy = id => runs.has(id) || engine.busy(id);

  // ---- The runs: one per office at a time ----

  const runs = new Map();                                        // session id -> the promise of its run
  /** Starts `job` for this office unless a run is going on; never rejects. The caller is not delayed at all. */
  function launch(id, job) {
    if (runs.has(id)) return null;
    const run = new Promise(r => setImmediate(r)).then(() => job(id))
      .catch(err => log.error(`[pipeline] ${id}:`, err.message))
      .finally(() => runs.delete(id));
    runs.set(id, run);
    return run;
  }

  // ---- The engine of the agents, and the robots that show what they do ----

  const DOING = { stima: ['stima.md', () => 'In riunione: stima la sua parte'], piano: ['piano-di-lavoro.md', () => 'Scrive il piano di lavoro'], preventivo: ['preventivo.pdf', () => 'Scrive il preventivo'],
    lavoro: ['bozza.html', r => `Lavora a «${clip(r.data.title, 60)}»`], controllo: ['controllo.md', () => 'Controlla il lavoro di un collega'], consulto: ['risposta.md', r => `Risponde a ${nameOf(r.data.to)}`], cliente: ['messaggio.md', () => 'Legge il tuo messaggio'] };
  // The client reads these too: they never say what a draft holds, or what was wrong with it.
  const DONE = { stima: r => `Stima fatta: ${r.result.attivita.length} attività`, piano: r => `Piano pronto: ${r.result.fasi.length} fasi`, preventivo: () => 'Preventivo scritto', lavoro: () => 'Ha finito una bozza: un collega la controlla',
    controllo: () => 'Controllo finito', consulto: r => `Ha risposto a ${nameOf(r.data.to)}`, cliente: () => 'Ti ha risposto' };
  function show(run, e) {
    const id = run.session_id, who = run.agent_id, to = run.data.to;
    if (e.type === 'start') {
      if (run.kind === 'consulto') mailTo(id, to, who, 'Ho una domanda per te');
      if (DOING[run.kind]) working(id, who, DOING[run.kind][0], DOING[run.kind][1](run));
    }
    if (e.type === 'done') {
      if (DONE[run.kind]) finished(id, who, DONE[run.kind](run));
      if (run.kind === 'consulto') mailTo(id, who, to, 'Ecco la mia risposta');
      if (run.kind === 'piano') mailTo(id, who, 'giulio', 'Il piano è pronto per il preventivo');
    }
    if (e.type === 'tool' && e.outcome === 'wait') changed(id);     // somebody was called, asked or awaited: the pages show it
    if (e.type === 'failed' || e.type === 'paused') paused(id, who);
    if (e.type === 'done' || e.type === 'failed') changed(id);
    if (e.type === 'failed') stopped(run, e.message);
  }
  /** The work after the deposit has nobody that waits for it here: when a piece stops, this tells the admin. */
  function stopped(run, message) {
    const id = run.session_id, now_ = engine.get(run.id);
    if (run.kind === 'cliente' && now_.code) return toPerson(id, run.agent_id, 'non riesco a rispondere in questo momento');
    const top = run.kind === 'lavoro' || (run.kind === 'controllo' && now_.code);
    // A colleague that was asked stops who asked, too: one notice, for the piece of work.
    let piece = now_; while (piece.parent_id) piece = engine.get(piece.parent_id);
    if (!top && !(now_.code && piece.kind === 'lavoro')) return;
    const text = now_.code === 'cap' ? message : clip(`${nameOf(piece.agent_id)} non è riuscito a finire «${piece.data.title}»: ${message}`, 2000);
    if (q.meeting.get(id)?.work_status !== 'running') return;
    q.work.run('error', text, now(), id); changed(id);
    if (now_.code === 'cap') return;                               // server/budget.js writes to the admin, once per cap
    notice(`il lavoro per «${session(id).project}» si è fermato`, [text, '', `Quello che è già fatto resta. Quando hai sistemato, apri ${adminUrl}, scegli l’ufficio e premi «Riprova».`]);
  }
  /** Afterwards: these are called inside the commit that ends a run, and mails must not wait there. */
  const later = fn => setImmediate(() => { if (raw.isOpen) Promise.resolve().then(fn).catch(err => log.error('[pipeline]', err.message)); });

  let engine;
  const flow = createFlow({ db, settings, team, skills, now, engine: () => engine, on: {
    question(id, x) {
      if (x.direct) { outbox.notifyClient(id, 'question', { key: `domanda-${x.id}`, text: x.question, from: nameOf(x.agent) }); later(() => outbox.run()); }
      else later(() => notice(`una domanda per il cliente su «${session(id).project}»`, [`${nameOf(x.agent)} sta lavorando e vorrebbe chiedere al cliente:`, x.question, '', `Il cliente non la vede finché non la mandi tu: ${adminUrl}`]));
    },
    draft(id, d, where) {
      if (where === 'client') { outbox.notifyClient(id, 'draft_ready', { key: `bozza-${d.id}`, title: d.title, ref: String(d.id) }); later(async () => { finished(id, d.owner_id, `Ti ha mandato una bozza: ${clip(d.title, 60)}`); changed(id); await outbox.run(); }); }
      else later(() => { changed(id); return notice(`una bozza da leggere per «${session(id).project}»`, [
        `${nameOf(d.owner_id)} ha finito «${d.title}», versione ${d.version} (ufficio ${id}). Il cliente non la vede finché non la approvi.`,
        ...(jsonOf(d.review, {})?.esito === 'ok' ? [] : ['', 'Leggila con più attenzione: il controllo della squadra ha trovato problemi non corretti, o non è riuscito.']),
        '', `Leggila, correggi se serve e mandala dalla pagina di amministrazione: ${adminUrl}`]); });
    },
    allDone: id => later(() => soon(id, close)),
    stuck() {},                                                    // stopped() tells it, after the commit
    answered: (id, agent, r) => r.serve_una_persona && later(() => toPerson(id, agent, null)),
    unanswered: (id, agent) => later(() => toPerson(id, agent, 'non riesco a rispondere in questo momento')),
  } });
  engine = createEngine({ db, llm, settings, tools: flow.tools, kinds: flow.kinds, systemFor: createContext({ settings, skills, team }), onEvent: show, log, now });

  /** What the client wrote to an agent waits for a person, in «Richieste». */
  async function toPerson(id, agent, why) {
    const row = session(id), last = flow.chatOf(id).findLast(c => c.author === 'client' && c.agent_id === agent);
    if (!last) return;
    contacts?.addQuestion(id, last.text);
    changed(id);
    await notice(`rispondi al cliente su «${row.project}»`, [`Il cliente ha scritto a ${nameOf(agent)} (ufficio ${id}):`, last.text, '',
      why ? `${nameOf(agent)} non ha potuto rispondere.` : `${nameOf(agent)} ha risposto che serve una persona.`, `L’indirizzo del cliente: ${row.email}. Quando hai risposto, premi «Fatto» in ${adminUrl}, scheda «Richieste».`]);
  }

  /** One part of the meeting: goes on from the run that stopped, or starts a new one, and waits for its end. */
  async function part(id, kind, begin) {
    const last = engine.of(id).findLast(r => r.kind === kind && !r.parent_id);
    let run = last;
    if (last?.status === 'failed' && last.code) engine.retry(id);
    else if (!last || ['done', 'failed', 'cancelled'].includes(last.status)) run = begin(id);
    run = await engine.settled(run.id);
    if (run.status === 'done') return run;
    if (run.status === 'failed') throw Object.assign(new PipelineError(500, run.error), { code: run.code });
    throw Object.assign(new Error('gli agenti sono fermi'), { code: 'paused' });
  }

  async function meeting(id) {
    let step = 'riunione', speaker = 'paolo', project = '';
    try {
      q.status.run('running', null, now(), id);
      advance(id, 'meeting'); changed(id);
      const row = session(id);
      project = row.project;
      if (!meetingOf(id).decisions && !meetingOf(id).procedure) {
        // A meeting that could not end starts again from an empty table; one that was only interrupted goes on.
        await part(id, 'riunione', () => { q.clearTable.run(now(), id); return flow.start.meeting(id); });
      }

      step = 'piano';
      if (!meetingOf(id).procedure) await part(id, 'piano', flow.start.plan);
      const m = meetingOf(id), { procedure } = m;

      step = 'preventivo'; speaker = 'giulio';
      const before = quotesOf(id)[0];
      if (!before || before.status === 'superseded') {               // superseded and alone at the top: redoQuote() asked for a new one
        // Giulio picks from the catalogue and never writes a price: without a catalogue the run stops here.
        if (!hasItems(settings.get('services'))) bad('Manca il catalogo: aggiungi i servizi e i prezzi nelle impostazioni, poi premi «Riprova».');
        const { result } = await part(id, 'preventivo', flow.start.quote);
        if (!result.voci.length) bad(`Fuori catalogo: ${result.fuori.join('; ')}. Aggiungi una voce con il suo prezzo nelle impostazioni, poi premi «Riprova».`);
      }

      // The conditions name no amount and no item, so a new version of the quote does not change them: they are written once.
      step = 'legale'; speaker = lawyer || 'giulio';
      if (lawyer && !documentRow(id, legalPhase('condizioni') + 1)) {
        const current = quotesOf(id)[0];
        await legalText(id, row, skillOf('condizioni'), [`Il preventivo (Giulio):\n${quoteText(current)}`, `La procedura (Paolo):\n${procedureText(procedure)}`]);
      }
      q.status.run('done', null, now(), id);

      const draft = quotesOf(id)[0];
      if (draft?.status === 'draft') {
        const questions = q.teamQuestions.all(id).filter(x => !x.sent_at);
        // A piece without a price needs a person, whatever the setting says.
        if (settings.get('quote_auto_send') && !draft.fuori.length) {
          for (const x of questions) q.sendTeamQuestion.run(x.question, now(), x.id, id);   // no mail of their own: the quote's mail follows
          await approveQuote(id);
        } else {
          advance(id, 'quote_draft');
          finished(id, 'giulio', 'Preventivo pronto: lo controlla l’amministratore');
          const hours = hoursCheck(procedure, draft);
          await notice(`preventivo da approvare per «${project}»`, [
            `Giulio ha scritto il preventivo per «${project}» (ufficio ${id}).`, '',
            quoteText(draft), '',
            ...(draft.fuori.length ? ['Attenzione: il cliente chiede anche cose che il catalogo non vende. Nel preventivo non ci sono:', ...draft.fuori.map(f => `- ${f}`), ''] : []),
            ...(hours?.differ ? [`Attenzione: la procedura prevede ${hours.procedura} ore, il preventivo ne conta ${hours.preventivo}.`, ''] : []),
            ...(questions.length ? ['La squadra vorrebbe chiedere al cliente:', ...questions.map(x => `- ${x.question}`), 'Il cliente non le vede finché non le mandi tu. Con le sue risposte puoi far rifare il preventivo.', ''] : []),
            ...(documentRow(id, legalPhase('condizioni') + 1)?.status === 'draft' ? ['Livia ha scritto le condizioni del servizio: leggile e approvale prima di mandare il preventivo, così il cliente le trova.', ''] : []),
            `Controllalo e approvalo dalla pagina di amministrazione: ${adminUrl}`,
          ]);
        }
      }
      changed(id);
    } catch (err) {
      if (stoppedByPause(err)) {                                   // no error: it goes on when the admin restarts the agents
        q.status.run('pending', null, now(), id);
        changed(id);
        return log.log(`[pipeline] ${id}: riunione in pausa, gli agenti sono fermi`);
      }
      const why = reason(err);
      const text = stoppedByCap(err) ? why : clip({
        riunione: `La riunione non è riuscita: ${why}`,
        piano: `Paolo non è riuscito a scrivere il piano di lavoro: ${why}`,
        preventivo: /^(Manca il catalogo|Fuori catalogo)/.test(why) ? why : `Giulio non è riuscito a scrivere il preventivo: ${why}`,
        legale: `Il preventivo è scritto, ma Livia non è riuscita a scrivere le condizioni del servizio: ${why}`,
      }[step], 2000);
      if (why === 'errore interno del server') log.error(`[pipeline] ${id}:`, err);
      log.error(`[pipeline] ${id}: ${text}`);
      try { q.status.run('error', text, now(), id); } catch (e) { log.error(`[pipeline] ${id}: stato non salvato:`, e.message); }
      paused(id, speaker); changed(id);
      if (stoppedByCap(err)) return;                               // server/budget.js writes to the admin, once per cap
      await notice(`la riunione per «${project || id}» si è fermata`, [text, '', `Quando hai sistemato, apri ${adminUrl}, scegli l’ufficio e premi «Riprova».`]);
    }
  }

  const reviewOf = d => d.review ? jsonOf(d.review, null) : null;
  /** What the client can read: the documents a person approved, and the drafts the client approved. `phase` counts from 0. */
  const documentsOf = id => [...q.documents.all(id), ...flow.draftsOf(id).filter(d => d.status === 'approved').map(d => ({ phase: d.n - 1, member_id: d.owner_id, title: d.title, body: d.body, kind: d.kind, status: 'approved', created_at: d.created_at, approved_at: d.decided_at, review: d.review && JSON.stringify(d.review) }))]
    .sort((a, b) => a.phase - b.phase);

  /** Livia writes one text from one skill and from the pieces she was given; it is saved as a draft, like the documents of the phases. */
  async function legalText(id, row, s, materials) {
    working(id, lawyer, `${s.id}.md`, 'Scrive un testo legale');
    const out = await llm.chat({ agentId: lawyer, step: 'legale_testi', office: id, json: true, vars: { scheda: skillText(s), richiesta: requestOf(id, row),
      materiali: materials.join('\n\n---\n\n') || 'Nessuno: usa la richiesta.', agenzia: settings.get('agency_details').trim() || 'Non indicati: ogni dato che serve è [DA COMPLETARE: …].' } });
    const body = fillClient(long(out.data.testo, DOC_BODY_CHARS), row).slice(0, DOC_BODY_CHARS);
    if (!body.trim()) bad('il testo è vuoto');
    q.addDocument.run(id, legalPhase(s.id), lawyer, str(fillClient(str(out.data.titolo, DOC_TITLE_CHARS), row), DOC_TITLE_CHARS) || s.titolo, body, now());
    finished(id, lawyer, 'Ha scritto un testo legale: una persona lo controlla');
    changed(id);
  }

  /** The end of the work: she reads the index, picks the texts and the pieces each one needs, then writes them one by one. */
  async function legalWork(id, row, m) {
    const quote = liveQuote(id);
    const pieces = new Map([
      ['procedura', { head: 'Procedura di lavoro, di Paolo', text: procedureText(m.procedure) }],
      ...(quote ? [['preventivo', { head: 'Preventivo accettato, di Giulio', text: quoteText(quote) }]] : []),
      ...documentsOf(id).filter(d => d.phase < LEGAL_PHASE).map(d => [`documento-${d.phase + 1}`, { head: `«${d.title}», di ${nameOf(d.member_id)}`, text: d.kind ? plainText(d) : d.body }]),
    ]);
    let { legal } = m;
    if (!legal) {
      working(id, lawyer, 'testi-legali.md', 'Valuta quali testi legali servono');
      const indice = [...pieces].map(([key, p]) => `- ${key}: ${p.head}. ${clip(p.text, 400)}`).join('\n');
      const out = await llm.chat({ agentId: lawyer, step: 'legale_analisi', office: id, json: true, vars: { richiesta: requestOf(id, row), indice, schede: skillsIndex() } });
      legal = checkAnalysis(out.data, [...pieces.keys()]) || bad('la risposta non dice quali testi servono');
      q.legal.run(JSON.stringify(legal), now(), id);
      changed(id);
    }
    for (const t of legal.testi) {
      const s = skillOf(t.skill);
      if (!s || documentRow(id, legalPhase(t.skill) + 1)) continue;   // written before a stop
      await legalText(id, row, s, t.materiali.filter(k => pieces.has(k)).map(k => `${pieces.get(k).head}:\n${pieces.get(k).text}`));
    }
  }

  const waitingText = n => n === 1 ? 'Un documento aspetta la tua approvazione: il cliente non lo vede ancora.' : `${n} documenti aspettano la tua approvazione: il cliente non li vede ancora.`;

  /** Runs `job` for this office as soon as nothing else is running there. */
  const soon = (id, job) => launch(id, job) || runs.get(id).then(() => soon(id, job));

  /** The pieces of work start, or go on: each one runs by itself in the engine, and the next ones follow the client's approvals. */
  async function work(id) {
    const m = meetingOf(id);
    if (!m.procedure) return q.work.run('error', 'Il lavoro non è partito: manca il piano della riunione.', now(), id);
    q.work.run('running', null, now(), id);
    engine.tx(() => {
      flow.makeTasks(id, new Set(q.documents.all(id).map(d => d.phase)));
      flow.again(id);
      engine.retry(id);
      flow.advance(id);
    });
    changed(id);
  }

  /** Every piece is approved: Livia writes the legal texts from the finished work, then a person has the last word. */
  async function close(id) {
    const m = meetingOf(id);
    if (!m || m.work_status === 'done') return;
    const row = session(id);
    try {
      q.work.run('running', null, now(), id);
      if (lawyer) await legalWork(id, row, m);
      q.work.run('done', null, now(), id);
      advance(id, 'review'); changed(id);
      const waiting = q.documents.all(id).filter(d => d.status === 'draft').length;
      await notice(`il lavoro per «${row.project}» è pronto`, [`Il cliente ha approvato tutte le bozze di «${row.project}» (ufficio ${id}).`,
        ...(waiting ? [waitingText(waiting)] : []), '', `Controlla che ci sia tutto, poi segna il lavoro come consegnato: ${adminUrl}`]);
    } catch (err) {
      if (stoppedByPause(err)) { paused(id, lawyer); changed(id); return log.log(`[pipeline] ${id}: lavoro in pausa, gli agenti sono fermi`); }
      const why = reason(err), text = stoppedByCap(err) ? why : clip(`Livia non è riuscita a scrivere i testi legali: ${why}`, 2000);
      log.error(`[pipeline] ${id}: ${text}`, why === 'errore interno del server' ? err : '');
      q.work.run('error', text, now(), id);
      paused(id, lawyer); changed(id);
      if (!stoppedByCap(err)) await notice(`il lavoro per «${row.project}» si è fermato`, [text, '', `Quello che è già fatto resta. Quando hai sistemato, apri ${adminUrl}, scegli l’ufficio e premi «Riprova».`]);
    }
  }

  // ---- What the server calls ----

  /** After openSession: the meeting starts in the background, or waits when today's meetings are used up. */
  function start(id) {
    const row = db.getSession(id);
    if (!row || runs.has(id) || q.meeting.get(id)) return Promise.resolve(false);
    const t = now(), cap = settings.get('meetings_per_day');
    const waiting = q.meetingsSince.get(t - DAY).n >= cap;
    q.newMeeting.run(id, waiting ? 'waiting' : 'pending', t, t);
    if (!waiting && agentsPaused()) return Promise.resolve(false);  // saved as pending: it starts with resumeAfterPause
    if (!waiting) return launch(id, meeting);
    log.log(`[pipeline] ${id}: limite di ${cap} riunioni al giorno raggiunto, la riunione aspetta`);
    return notice(`riunione in attesa per «${row.project}»`, [
      `Nelle ultime 24 ore sono partite ${cap} riunioni automatiche: è il limite delle impostazioni.`,
      `La riunione per «${row.project}» (ufficio ${id}) aspetta il tuo via: apri ${adminUrl}, scegli l’ufficio e premi «Riprova».`,
    ]).then(() => false);
  }

  const depositIn = id => q.payments.all(id).some(p => p.kind === 'deposit' && p.status === 'paid');

  /** From the admin: continues the stopped meeting (or starts one that waits), or the stopped work, or starts the work of a paid deposit. Throws when there is nothing to do. */
  function retry(id) {
    session(id);
    if (runs.has(id)) throw new PipelineError(409, 'La squadra sta già lavorando a questo ufficio: aspetta che finisca.');
    if (agentsPaused()) throw new PipelineError(409, 'Gli agenti sono fermi: premi «Riaccendi» in alto, poi riprova.');
    const m = q.meeting.get(id);
    if (!m) { const t = now(); q.newMeeting.run(id, 'pending', t, t); return launch(id, meeting); }
    if (m.status !== 'done') return launch(id, meeting);
    if (m.work_status === 'error' || m.work_status === 'running') return launch(id, work);
    // The deposit is in but nothing started: it was paid on a replaced quote, or the server stopped at that moment.
    if (m.work_status === 'idle' && depositIn(id)) return depositPaid(id);
    throw new PipelineError(409, 'Non c’è niente da riprovare: la riunione è finita e il lavoro non è fermo.');
  }

  /** At start: the runs a restart cut short continue from their last saved step, one office after the other. -> how many. */
  function resume() {
    engine.resume();                                               // while the agents are stopped they stay in the queue
    if (agentsPaused()) { log.log('[pipeline] gli agenti sono fermi: niente riparte finché l’amministratore non li riaccende'); return 0; }
    const n = q.unfinished.all().filter(r => !runs.has(r.session_id)).length;
    if (n) { log.log(`[pipeline] riprendo ${n} lavori rimasti a metà`); resumeAfterPause(); }
    return n;
  }

  let resuming = null, resumed = new Set();
  /**
   * The admin restarts the agents, or the server starts: what was held back goes on, one office after the other. Those are the rows
   * still pending or running; a meeting or a work that stopped with an error, or that waits for the admin, stays so.
   * -> a promise for the end of the queue; it never rejects.
   */
  function resumeAfterPause() {
    engine.pump();
    resumed = new Set();                                           // after a second pause every office gets its turn again
    resuming ??= (async () => {
      while (!agentsPaused()) {
        const next = q.unfinished.all().find(r => !runs.has(r.session_id) && !resumed.has(r.session_id));
        if (!next) break;
        resumed.add(next.session_id);
        await launch(next.session_id, next.status === 'done' ? work : meeting);
      }
    })().catch(err => log.error('[pipeline] ripresa dopo la pausa non riuscita:', err.message)).finally(() => { resuming = null; });
    return resuming;
  }

  // The admin's edits: { voci?, tempi?, note? }; what is left out stays as in `base`.
  function edited(edits, base) {
    if (!isObject(edits)) bad('Il corpo deve essere un oggetto con voci, tempi e note.');
    for (const k of Object.keys(edits)) if (!['voci', 'tempi', 'note'].includes(k)) bad(`Campo non previsto: ${k.slice(0, 30)}.`);
    return checkQuote({ voci: edits.voci ?? base.voci, tempi: 'tempi' in edits ? edits.tempi : base.tempi, note: 'note' in edits ? edits.note : base.note }, settings.get('vat_percent'));
  }

  const tellQuote = (id, quote, revised) => outbox.notifyClient(id, 'quote_ready', { key: `v${quote.version}`, revised, quote: { version: quote.version, voci: quote.voci, net_cents: quote.net_cents, vat_percent: quote.vat_percent, vat_cents: quote.vat_cents,
    total_cents: quote.total_cents, deposit_cents: quote.deposit_cents, tempi: quote.tempi, note: quote.note, valid_until: quote.valid_until } });
  async function quoteSent(id, quote, revised) {
    advance(id, 'quote');
    finished(id, 'giulio', revised ? `Nuova versione del preventivo inviata (n. ${quote.version})` : 'Preventivo inviato al cliente');
    changed(id);
    await outbox.run();
    return view(id);
  }

  /** The draft goes to the client, with the admin's edits if any. -> the admin view. */
  async function approveQuote(id, edits) {
    session(id);
    const draft = quotesOf(id)[0];
    if (draft?.status !== 'draft') throw new PipelineError(409, 'Non c’è un preventivo in bozza da approvare.');
    const changes = isObject(edits) && !Object.keys(edits).length ? undefined : edits;
    const x = changes === undefined ? null : edited(changes, draft), t = now();
    tx(() => {
      if (x) q.editQuote.run(JSON.stringify(x.voci), x.net_cents, x.vat_percent, x.vat_cents, x.total_cents, x.deposit_cents, x.tempi, x.note, draft.id);
      q.sendQuote.run(t, t + QUOTE_VALID_MS, draft.id);
      tellQuote(id, quotesOf(id)[0], false);
    });
    return quoteSent(id, quotesOf(id)[0], false);
  }

  /** A new version goes to the client; the draft or sent one before it becomes superseded. */
  async function reviseQuote(id, edits) {
    session(id);
    const all = quotesOf(id), last = all[0];
    if (!last) throw new PipelineError(409, 'Non c’è ancora un preventivo: aspetta la riunione o premi «Riprova».');
    if (all.some(x => x.status === 'accepted')) throw new PipelineError(409, 'Il cliente ha già accettato il preventivo: non si può più cambiare.');
    if (last.status === 'superseded') throw new PipelineError(409, 'La squadra sta rifacendo il preventivo: aspetta che finisca, o premi «Riprova» se si è fermata.');
    const x = edited(edits, last), t = now();
    tx(() => {
      q.supersede.run(id);
      q.addQuote.run(id, last.version + 1, 'sent', JSON.stringify(x.voci), x.net_cents, x.vat_percent, x.vat_cents, x.total_cents, x.deposit_cents, x.tempi, x.note, t + QUOTE_VALID_MS, t, t, null);
      tellQuote(id, quotesOf(id)[0], true);
    });
    return quoteSent(id, quotesOf(id)[0], true);
  }

  // ---- The team's questions for the client ----

  const GO_ON = 'Vai avanti con un’ipotesi ragionevole e dichiarala nel lavoro.';
  /**
   * The admin sends the questions, corrected if needed, and says which ones they took out: `list` [{ id, text }] and
   * `removed` [id]. A question in neither came while the page was open: it stays, and waits for the admin. -> the admin view.
   */
  async function sendTeamQuestions(id, list, removed = []) {
    const row = session(id), waiting = q.teamQuestions.all(id).filter(x => !x.sent_at);
    if (!waiting.length) throw new PipelineError(409, 'Non ci sono domande da mandare.');
    if (!answersOpen(row)) throw new PipelineError(409, 'Il lavoro è finito: le domande non servono più.');
    if (!Array.isArray(list) || !Array.isArray(removed) || !(list.length + removed.length) || list.length + removed.length > waiting.length) bad('Scegli che cosa fare almeno di una domanda.');
    const seen = new Set(), picked = list.map(x => {
      const text = typeof x?.text === 'string' ? x.text.replace(/\s+/g, ' ').trim() : '';
      if (!waiting.some(w => w.id === x?.id) || seen.has(x.id)) throw new PipelineError(409, 'Le domande sono cambiate: riapri l’ufficio.');
      seen.add(x.id);
      if (!text) bad('Una domanda è vuota: scrivila o toglila.');
      if (text.length > TEAM_QUESTION_CHARS) bad(`Una domanda è troppo lunga (massimo ${TEAM_QUESTION_CHARS} caratteri).`);
      return { id: x.id, text };
    });
    for (const n of removed) {
      if (!waiting.some(w => w.id === n) || seen.has(n)) throw new PipelineError(409, 'Le domande sono cambiate: riapri l’ufficio.');
      seen.add(n);
    }
    const t = now();
    tx(() => {
      for (const x of picked) q.sendTeamQuestion.run(x.text, t, x.id, id);
      // The question a person took out will never have an answer: who waits for it goes on without.
      for (const n of removed) { engine.answer(`domanda:${n}`, { ok: false, errore: `La squadra ha deciso di non fare questa domanda al cliente. ${GO_ON}` }); q.dropTeamQuestion.run(n, id); }
      if (!picked.length) return;
      const all = picked.length === 1 ? picked[0].text : picked.map((x, i) => `${i + 1}) ${x.text}`).join(' ');
      const together = all.length > 1000 ? `Abbiamo ${picked.length} domande per te: le trovi nel tuo ufficio.` : all;
      const from = new Set(picked.map(x => waiting.find(w => w.id === x.id).agent_id));
      outbox.notifyClient(id, 'question', { key: picked.map(x => x.id).join('-'), text: together, ...(from.size === 1 && !from.has(null) && { from: nameOf([...from][0]) }) });
    });
    // While a run is going on Paolo may be writing: then his robot goes on with that.
    if (picked.length && !busy(id)) emit(id, { hook_event_name: 'Notification', session_id: 'paolo', notification_type: 'idle_prompt', office_activity: 'Aspetta le tue risposte' });
    changed(id);
    await outbox.run();
    return view(id);
  }

  /** While the work is not delivered, an answer can still help. */
  const answersOpen = row => STAGES.indexOf(row.stage) < STAGES.indexOf('done');
  /** A person closed the project: nobody can answer any more, so who waits for an answer goes on without. */
  function stageChanged(id) {
    if (answersOpen(session(id))) return;
    tx(() => { for (const x of q.teamQuestions.all(id)) if (!x.answer) { engine.answer(`domanda:${x.id}`, { ok: false, errore: `Il progetto è stato chiuso e questa risposta non arriverà. ${GO_ON}` }); q.dropTeamQuestion.run(x.id, id); } });
  }

  /** The client's answers: [{ id, text }], one or more of the open questions; each is answered once. -> the client view. */
  async function answerTeam(id, list) {
    const row = session(id);
    if (!answersOpen(row)) throw new PipelineError(409, 'Il lavoro è già consegnato. Per altro scrivici a info@inkarma.it.');
    if (!Array.isArray(list) || !list.length || list.length > 20) bad('Scrivi almeno una risposta.');
    const all = q.teamQuestions.all(id), picked = new Map();
    for (const x of list) {
      const asked = all.find(y => y.id === x?.id && y.sent_at), text = typeof x?.text === 'string' ? x.text.trim() : '';
      if (!asked) throw new PipelineError(404, 'Questa domanda non c’è più: ricarica la pagina.');
      if (asked.answer) throw new PipelineError(409, 'Hai già risposto a questa domanda. Se vuoi correggere, premi «Parla con una persona».');
      if (!text) bad('Scrivi la tua risposta.');
      if (text.length > ANSWER_CHARS) bad(`La risposta è troppo lunga (massimo ${ANSWER_CHARS} caratteri).`);
      picked.set(x.id, { question: asked.question, text });
    }
    const t = now();
    tx(() => { for (const [n, x] of picked) { q.answerTeamQuestion.run(x.text, t, n, id); engine.answer(`domanda:${n}`, { ok: true, risposta_del_cliente: x.text }); } });
    if (!busy(id)) finished(id, 'paolo', 'Ha ricevuto le tue risposte');
    changed(id);
    const draft = quotesOf(id)[0]?.status === 'draft';
    await notice(`il cliente ha risposto alla squadra su «${row.project}»`, [
      `Risposte per «${row.project}» (ufficio ${id}):`, '', ...[...picked.values()].flatMap(x => [x.question, `Risposta: ${x.text}`, '']),
      draft ? `Il preventivo è ancora in bozza. Se le risposte cambiano il lavoro, premi «Rifai il preventivo con le risposte»: ${adminUrl}`
        : `Gli esperti le leggono da ora in poi. Se cambiano il preventivo già inviato, manda una nuova versione: ${adminUrl}`,
    ]);
    return publicView(id);
  }

  /** The client answered after Paolo read the request: the draft quote does not know it yet. */
  const answersNew = (id, m, draft) => draft?.status === 'draft' && q.teamQuestions.all(id).some(x => x.answered_at >= (m?.procedure?.letto ?? draft.created_at));

  /** The draft quote was written before the client's answers: Paolo and Giulio write procedure and quote again. It costs two answers of the model. */
  function redoQuote(id) {
    session(id);
    if (runs.has(id)) throw new PipelineError(409, 'La squadra sta già lavorando a questo ufficio: aspetta che finisca.');
    if (agentsPaused()) throw new PipelineError(409, 'Gli agenti sono fermi: premi «Riaccendi» in alto, poi riprova.');
    const draft = quotesOf(id)[0];
    if (draft?.status !== 'draft') throw new PipelineError(409, 'Si può rifare solo un preventivo in bozza.');
    if (!answersNew(id, meetingOf(id), draft)) throw new PipelineError(409, 'Non ci sono risposte nuove del cliente: il preventivo resterebbe uguale.');
    const t = now();
    tx(() => { q.supersede.run(id); q.procedure.run(null, t, id); q.status.run('pending', null, t, id); });
    return launch(id, meeting);
  }

  /** Document n of the office while it is still a draft; throws when it does not exist or is already approved. */
  function draftDocument(id, n) {
    session(id);
    const d = documentRow(id, n);
    if (!d) throw new PipelineError(404, 'Documento non trovato.');
    if (d.status !== 'draft') throw new PipelineError(409, 'Questo documento è già approvato: il cliente lo vede e non si può più cambiare.');
    return d;
  }
  // `rev` says which text the editor was opened with. When someone corrected the draft meanwhile, nothing is written: an
  // old page must not put its old text over the correction, and an approval could never be repaired.
  function editsOf(edits, d) {
    if (!isObject(edits) || !('rev' in edits)) return checkDocument(edits, d);
    const { rev, ...rest } = edits;
    if (rev !== revOf(d)) throw new PipelineError(409, 'Qualcuno ha corretto questo documento dopo che l’hai aperto, e non ho salvato niente. Se ti servono, copia le tue modifiche, poi riapri il documento.');
    return checkDocument(rest, d);
  }
  /** The admin's corrections, saved without approving: the client sees nothing, the next phases read them. -> the admin view. */
  function saveDocument(id, n, edits) {
    const d = draftDocument(id, n), x = editsOf(edits, d);
    q.editDocument.run(x.title, x.body, id, d.phase);
    return view(id);
  }
  /** The draft reaches the client's office, with the admin's corrections if any. -> the admin view. */
  function approveDocument(id, n, edits = {}) {
    const d = draftDocument(id, n), x = editsOf(edits, d), gaps = gapsIn(`${x.title}\n${x.body}`);
    if (gaps) bad(`Nel testo ${gaps === 1 ? 'manca ancora un dato' : `mancano ancora ${gaps} dati`}: cerca «[DA COMPLETARE», scrivi il dato o togli la frase, poi approva.`);
    q.approveDocument.run(x.title, x.body, now(), id, d.phase);
    delivered(id, d.member_id, x.title);
    changed(id);
    return view(id);
  }

  /** «Fatto» on a change the client asked for: it leaves «Oggi» without a new version of the quote. */
  function changeHandled(id, questionId, done) {
    if (!q.handled.run(done ? now() : null, questionId, id).changes) throw new PipelineError(404, 'Richiesta di modifica non trovata.');
  }

  const asking = new Set();
  /**
   * The client's question on the quote: Giulio answers; a request for changes goes to the admin. When the agents are
   * stopped or the office is at its spending cap, waiting would not help: the question is saved with no answer, and a
   * person answers it by mail.
   */
  async function ask(id, question) {
    const row = session(id);
    const text = typeof question === 'string' ? question.trim() : '';
    if (!text) bad('Scrivi la tua domanda.');
    if (text.length > QUESTION_CHARS) bad(`La domanda è troppo lunga (massimo ${QUESTION_CHARS} caratteri).`);
    const live = liveQuote(id);
    if (!live) throw new PipelineError(409, 'Il preventivo non è ancora pronto: potrai fare domande quando arriva.');
    const before = q.questionsOf.all(live.id);
    if (before.length >= MAX_QUESTIONS) throw new PipelineError(429, `Hai già fatto ${MAX_QUESTIONS} domande su questo preventivo. Per altro scrivici a info@inkarma.it.`);
    if (asking.has(id)) throw new PipelineError(429, 'Giulio sta ancora rispondendo alla domanda di prima: aspetta un attimo.');
    asking.add(id);
    try {
      emit(id, { hook_event_name: 'UserPromptSubmit', session_id: 'giulio', prompt: 'Una domanda del cliente sul preventivo', office_activity: 'Legge la domanda del cliente' });
      let answer = '', wants = false, toPerson = false;
      try {
        const { procedure } = meetingOf(id) || {};
        const out = await llm.chat({ agentId: 'giulio', step: 'risposta', office: id, json: true, vars: { richiesta: requestOf(id, row), procedura: procedure ? flow.publicPlan(id) : 'non disponibile',   // without the hours: the answer goes straight to the client
          preventivo: quoteText(live), domande_precedenti: questionsText(before), domanda: text } });
        answer = long(out.data.risposta, 3000);
        wants = out.data.chiede_modifiche === true || out.data.chiede_modifiche === 'true';
      } catch (err) { toPerson = stoppedByPause(err) || stoppedByCap(err); log.error(`[pipeline] ${id}: risposta di Giulio non riuscita:`, err.message); }
      if (toPerson) {
        const at = now();
        tx(() => { q.addQuestion.run(id, live.id, text, null, 0, at); contacts?.addQuestion(id, text); });
        finished(id, 'giulio', 'Ha passato la domanda a una persona');
        changed(id);
        await notice(`rispondi a una domanda del cliente su «${row.project}»`, [
          `Il cliente ha fatto una domanda sul preventivo n. ${live.version} (ufficio ${id}). Giulio non può rispondere: ${agentsPaused() ? 'gli agenti sono fermi' : 'l’ufficio è al tetto di spesa'}.`, '',
          text, '', `Il cliente legge che gli risponde una persona, via email: ${row.email}`,
          `Quando hai risposto, premi «Fatto» in ${adminUrl}, scheda «Richieste».`,
        ]);
        return { question: text, answer: null, at, questionsLeft: MAX_QUESTIONS - before.length - 1 };
      }
      if (!answer) { paused(id, 'giulio'); throw new PipelineError(502, 'Giulio non riesce a rispondere in questo momento: riprova tra qualche minuto.'); }
      const at = now();
      q.addQuestion.run(id, live.id, text, answer, wants ? 1 : 0, at);
      finished(id, 'giulio', 'Ha risposto alla domanda del cliente');
      changed(id);
      if (wants) await notice(`il cliente chiede modifiche al preventivo di «${row.project}»`, [
        `Domanda del cliente (ufficio ${id}, preventivo n. ${live.version}):`, text, '', 'Risposta di Giulio:', answer, '',
        `Se serve, manda una nuova versione dalla pagina di amministrazione: ${adminUrl}`,
        'Se non serve, rispondi al cliente e premi «Fatto» accanto alla sua domanda.',
      ]);
      return { question: text, answer, at, questionsLeft: MAX_QUESTIONS - before.length - 1 };
    } finally { asking.delete(id); }
  }

  /**
   * Called (by package C) once the deposit is recorded as paid. Stage -> working, mails to the client and the admin,
   * then one document per phase in the background. Throws only when the work cannot start; never runs twice.
   * -> the promise of the background run (it never rejects), or false when the work had already started.
   */
  function depositPaid(id, payment = {}) {
    const row = session(id), m = meetingOf(id);
    if (!m?.procedure) throw new PipelineError(409, 'Manca la procedura della riunione: il lavoro non può partire.');
    if (m.work_status !== 'idle') return Promise.resolve(false);
    tx(() => {
      q.accept.run(id);                                            // in case the deposit came another way than package C
      q.work.run('running', null, now(), id);
      outbox.notifyClient(id, 'payment_received', { key: 'deposit', payment: 'deposit', amountCents: q.payments.all(id).find(p => p.kind === 'deposit' && p.status === 'paid')?.amount_cents ?? payment?.amount_cents ?? liveQuote(id)?.deposit_cents });
    });
    advance(id, 'working'); changed(id);
    const quote = liveQuote(id);
    const paid = q.payments.all(id).find(p => p.kind === 'deposit' && p.status === 'paid');
    const amount = Number.isSafeInteger(payment?.amount_cents) ? payment.amount_cents : paid?.amount_cents ?? quote?.deposit_cents;
    const mails = () => Promise.all([
      outbox.run(),
      notice(`acconto ricevuto per «${row.project}»: la squadra è al lavoro`, [
        `Il cliente ha pagato l’acconto${amount ? ` di ${euro(amount)}` : ''} per «${row.project}» (ufficio ${id}).`,
        `Ora gli agenti lavorano alle fasi del piano. ${settings.get('client_direct') ? 'Le bozze vanno al cliente da sole.' : 'Ogni bozza la leggi prima tu, poi la approva il cliente.'}`, '',
        procedureText(m.procedure), '',
        `Se vuoi collegare un agente esterno, crea un token dell’orchestratore per questo ufficio dalla pagina ${adminUrl}`,
        `e usalo con l’indirizzo ${cfg.publicUrl}/api/s/${id}/hook. Per sicurezza il token non è in questa mail.`,
      ]),
    ]);
    // The deposit can arrive while the last run still sends its mail: the work then starts right after that run.
    return soon(id, async () => { await work(id); await mails(); });
  }

  // ---- What the admin and the client read ----

  const contributionOut = c => ({ member: who(c.member), attivita: c.attivita, rischi: c.rischi, domande: c.domande });
  /** Every objection with Paolo's decision; `decisione` is null while he has not decided, or when he left it out. */
  const objectionsOut = m => objectionsOf(m.contributions).map(({ da, a, ...o }) => {
    const x = m.decisions?.decisioni.find(y => y.n === o.n);
    return { ...o, da: who(da), a: who(a), decisione: x ? { esito: x.esito, testo: x.decisione, motivo: x.motivo, per_cliente: x.per_cliente } : null };
  });
  /** What the team agreed in the meeting (server/checks.js, checkClosing). */
  const agreedOut = m => (m.decisions?.decisioni || []).filter(d => d.punto).map(({ punto, decisione, motivo, per_cliente }) => ({ punto, decisione, motivo, per_cliente }));
  const quoteOut = x => ({ id: x.id, version: x.version, status: x.status, voci: x.voci, net_cents: x.net_cents, vat_percent: x.vat_percent, vat_cents: x.vat_cents,
    total_cents: x.total_cents, deposit_cents: x.deposit_cents, tempi: x.tempi || '', note: x.note || '', valid_until: x.valid_until, created_at: x.created_at, sent_at: x.sent_at });
  // The number of a document is its phase, from 1: it stays the same in whatever order the documents are approved.
  const documentRow = (id, n) => Number.isSafeInteger(n) ? documentsOf(id).find(d => d.phase === n - 1) : undefined;
  const revOf = d => createHash('sha256').update(JSON.stringify([d.title, d.body])).digest('hex').slice(0, 16);
  const reviewOut = d => { const r = reviewOf(d); return r && { by: who(r.da), esito: r.esito, problemi: r.problemi, corretto: r.corretto }; };
  // For who reads the plan, «a person reads it» is still the check, and a piece that stopped is still in the making.
  const STATE = { todo: 'todo', doing: 'doing', stuck: 'doing', check: 'check', admin: 'check', client: 'client', done: 'done' };
  /** Where each phase is: todo, doing, check, client (waits for the client) or done. null before the work starts. */
  function phaseStates(m, documents, tasks) {
    if (!m?.procedure || m.work_status === 'idle') return null;
    if (tasks.length) return m.procedure.fasi.map((_, i) => STATE[tasks.find(t => t.n === i + 1)?.status] || 'todo');
    const of = i => documents.find(d => d.phase === i);            // an office from before the tasks
    return m.procedure.fasi.map((_, i) => of(i) ? (of(i).status === 'approved' ? 'done' : 'check') : 'todo');
  }
  const documentsOut = id => documentsOf(id).map(d => ({ n: d.phase + 1, title: d.title, kind: d.kind || 'testo', member: who(d.member_id), status: d.status, at: d.created_at, approved_at: d.approved_at, rev: revOf(d), legal: d.phase >= LEGAL_PHASE, gaps: d.status === 'draft' ? gapsIn(`${d.title}\n${d.body}`) : 0 }));
  const publicDocumentOut = d => ({ n: d.phase + 1, title: d.title, kind: d.kind || 'testo', member: who(d.member_id), at: d.approved_at, legal: d.phase >= LEGAL_PHASE });
  const termsOf = id => documentRow(id, legalPhase('condizioni') + 1);

  // The body of a draft is long: the lists leave it out, and draft() gives it.
  const commentOut = c => ({ author: c.author, x: c.x, y: c.y, text: c.text, at: c.created_at });
  const draftOut = d => ({ id: d.id, n: d.n, version: d.version, kind: d.kind, title: d.title, summary: d.summary, member: who(d.owner_id), status: d.status, at: d.created_at, sent_at: d.sent_at, decided_at: d.decided_at });
  const chatOut = c => ({ member: who(c.agent_id), from: c.author, text: c.text, draft: c.draft_id, person: !!c.person, at: c.created_at });
  /**
   * What the client may know of how the agents talk: who asks whom, and the sentence the agent wrote for the client, if any.
   * The words between colleagues stay with the admin.
   */
  const feedOut = id => q.messages.all(id).filter(x => x.kind !== 'nota' || x.public).map(x => ({ id: x.id, from: who(x.from_id), to: x.to_id && who(x.to_id), kind: x.kind, text: x.public || '', at: x.created_at }));

  /** Everything about one office, for the admin. null when there is no such office. */
  function view(id) {
    const row = db.getSession(id); if (!row) return null;
    const m = meetingOf(id), tasks = flow.tasksOf(id), states = phaseStates(m, q.documents.all(id), tasks);
    return {
      session: { id: row.id, created_at: row.created_at, client_name: row.client_name, company: row.company, email: row.email, project: row.project, stage: row.stage, brief: row.brief, set_aside_at: row.set_aside_at },
      meeting: m && { status: m.status, error: m.error, attendees: m.attendees.map(a => ({ ...who(a), role: members.get(a)?.role || '' })), agenda: m.agenda,
        contributions: m.contributions.map(contributionOut), objections: objectionsOut(m), sintesi: m.decisions?.sintesi || '', decisions: agreedOut(m), decided: !!m.decisions || !!m.procedure,
        procedure: m.procedure && { fasi: m.procedure.fasi.map((f, i) => ({ ...f, responsabile: who(f.responsabile), ...(states && { stato: states[i] }) })), tempi: m.procedure.tempi } },
      quotes: quotesOf(id).map(x => ({ ...quoteOut(x), fuori: x.fuori })),
      hours: hoursCheck(m?.procedure, quotesOf(id)[0]),
      teamQuestions: q.teamQuestions.all(id), answersNew: answersNew(id, m, quotesOf(id)[0]),
      cost: usage ? usage.ofOffice(id) : null,
      budget: budget ? budget.of(id) : null,
      agents_paused: agentsPaused(),
      questions: q.questions.all(id).map(x => ({ id: x.id, quote_version: x.quote_version, question: x.question, answer: x.answer, wants_change: !!x.wants_change, handled: !!x.handled_at, at: x.created_at })),
      payments: q.payments.all(id),
      documents: documentsOut(id),
      tasks: tasks.map(t => ({ n: t.n, title: t.title, owner: who(t.owner_id), hours: t.hours, after: jsonOf(t.after, []), status: t.status })),
      drafts: flow.draftsOf(id).map(d => ({ ...draftOut(d), gaps: d.status === 'admin' ? gapsIn(`${d.title}\n${d.summary}\n${d.body}`) : 0, review: reviewOut({ review: d.review && JSON.stringify(d.review) }), comments: d.comments.map(commentOut) })),
      messages: q.messages.all(id).map(x => ({ id: x.id, from: who(x.from_id), to: x.to_id && who(x.to_id), kind: x.kind, text: x.text, public: x.public, reply_to: x.reply_to, at: x.created_at })),
      chat: flow.chatOf(id).map(chatOut),
      // Which legal texts Livia chose and why, and what she could not settle by herself.
      legal: m?.legal ? { testi: m.legal.testi.map(t => ({ titolo: skillOf(t.skill)?.titolo || t.skill, perche: t.perche })), mancano: m.legal.mancano, verificare: m.legal.verificare } : null,
      terms: termsOf(id)?.status || null,
      work: { status: m?.work_status || 'idle', error: m?.work_error || null },
    };
  }

  /** What the client's page shows: no email, no errors, no hours, never a draft (of the documents, only how many a person is checking). */
  function publicView(id) {
    const row = db.getSession(id); if (!row) return null;
    const m = meetingOf(id), live = liveQuote(id), payments = q.payments.all(id), documents = documentsOf(id), tasks = flow.tasksOf(id), states = phaseStates(m, documents, tasks);
    const drafts = flow.draftsOf(id);
    const paid = kind => payments.some(p => p.kind === kind && p.status === 'paid') ? 'paid' : 'none';
    const pay = { deposit: paid('deposit'), balance: paid('balance') }, paidAt = kind => payments.find(p => p.kind === kind && p.status === 'paid')?.paid_at ?? null;
    // canPay says exactly what POST /pay accepts (server/payments.js): an expired quote cannot be paid online.
    const expired = live?.status === 'sent' && !!live.valid_until && live.valid_until < now();
    return {
      stage: row.stage,
      meeting: m && { status: m.status === 'running' || m.status === 'done' ? m.status : 'pending',
        attendees: m.attendees.map(a => ({ ...who(a), role: members.get(a)?.role || '' })), agenda: m.agenda,
        // What each one proposed, without hours: one line for each piece of work.
        interventi: m.contributions.map(c => ({ member: who(c.member), attivita: c.attivita.map(a => a.titolo).filter(forClient) })),
        // `dopo`: the numbers of the phases that must be done before (the same rule as makeTasks in server/harness/flow.js).
        procedure: m.procedure && { fasi: m.procedure.fasi.map((f, i) => ({ titolo: f.titolo, responsabile: who(f.responsabile), attivita: f.attivita, consegna: f.consegna, dopo: f.dopo ?? (i ? [i] : []), ...(states && { stato: states[i] }) })), tempi: m.procedure.tempi } },
      quote: live && { version: live.version, status: live.status, voci: live.voci.map(v => ({ descrizione: v.descrizione, importo_cents: v.importo_cents })),
        net_cents: live.net_cents, vat_percent: live.vat_percent, vat_cents: live.vat_cents, total_cents: live.total_cents, deposit_cents: live.deposit_cents,
        balance_cents: live.total_cents - live.deposit_cents, tempi: live.tempi || '', note: live.note || '', valid_until: live.valid_until, expired },
      // What Paolo decided, in the words for the client: only with a quote, so a person has read it first.
      decisions: live && m?.decisions ? m.decisions.decisioni.map(x => x.per_cliente).filter(Boolean) : [],
      teamQuestions: q.teamQuestions.all(id).filter(x => x.sent_at).map(x => ({ id: x.id, question: x.question, answer: x.answer, member: x.agent_id && who(x.agent_id), at: x.sent_at, answered_at: x.answered_at })),
      canAnswer: answersOpen(row),
      questions: q.questions.all(id).map(x => ({ question: x.question, answer: x.answer, at: x.created_at })),
      questionsLeft: live ? Math.max(0, MAX_QUESTIONS - q.questionsOf.all(live.id).length) : 0,
      documents: documents.filter(d => d.status === 'approved').map(publicDocumentOut),
      terms: live && termsOf(id)?.status === 'approved' ? legalPhase('condizioni') + 1 : null,
      documentsWaiting: documents.filter(d => d.status !== 'approved').length,
      // Only the drafts that were sent to the client, with every version they have seen.
      drafts: drafts.filter(d => d.sent_at).map(d => ({ ...draftOut(d), comments: d.comments.filter(c => c.author === 'client').map(commentOut) })),
      feed: feedOut(id),
      chat: flow.chatOf(id).map(chatOut), chatLeft: m?.work_status !== 'idle' ? Math.max(0, CHAT_PER_DAY - q.chatSince.get(id, now() - DAY).n) : 0,
      payments: pay, paidAt: { deposit: paidAt('deposit'), balance: paidAt('balance') },
      canPay: { deposit: live?.status === 'sent' && row.stage === 'quote' && pay.deposit === 'none' && !expired,
        balance: row.stage === 'done' && live?.status === 'accepted' && pay.deposit === 'paid' && pay.balance === 'none',
        // Online needs both keys: without the webhook secret a payment would never be confirmed.
        online: !!(cfg.stripe?.secretKey && cfg.stripe?.webhookSecret) },
    };
  }

  /** Document n for the admin, draft or approved -> { n, title, body, member, status, at, approved_at, rev }, or null. */
  function document(id, n) {
    const d = documentRow(id, n);
    return d ? { n, title: d.title, kind: d.kind || 'testo', body: d.body, member: who(d.member_id), status: d.status, at: d.created_at, approved_at: d.approved_at, rev: revOf(d), review: reviewOut(d) } : null;
  }
  /** Document n for the client -> { n, title, body, member, at }, or null. A draft is null too, like a number that does not exist. */
  function publicDocument(id, n) {
    const d = documentRow(id, n);
    return d?.status === 'approved' ? { ...publicDocumentOut(d), body: d.body } : null;
  }

  // ---- The drafts, and the client who writes to an agent ----

  /** One draft with its text. For the client only what was sent to them. null when there is none. */
  function draft(id, n, { client = false } = {}) {
    const d = flow.draftsOf(id).find(x => x.id === n);
    if (!d || (client && !d.sent_at)) return null;
    return { ...draftOut(d), body: d.body, comments: d.comments.filter(c => !client || c.author === 'client').map(commentOut), ...(!client && { review: reviewOut({ review: d.review && JSON.stringify(d.review) }) }) };
  }
  const workOpen = id => { if (q.meeting.get(id)?.work_status === 'idle') throw new PipelineError(409, 'Il lavoro non è ancora partito.'); };
  /** The admin: { action: 'approve', title?, summary?, body? } or { action: 'changes', comments: [{ text }] }. -> the admin view. */
  async function decideDraft(id, n, d) {
    session(id);
    if (!isObject(d) || !['approve', 'changes'].includes(d.action)) bad('Scegli se mandare la bozza al cliente o farla correggere.');
    const { action, comments, ...edits } = d;
    for (const k of Object.keys(edits)) if (!['title', 'summary', 'body'].includes(k)) bad(`Campo non previsto: ${k.slice(0, 30)}.`);
    if (action === 'approve') flow.adminApproves(id, n, edits); else flow.adminAsksChanges(id, n, comments);
    changed(id);
    await outbox.run();
    return view(id);
  }
  /** The client approves a draft: the pieces that waited for it start. -> the client view. */
  function approveDraft(id, n) {
    const row = session(id), d = flow.clientApproves(id, n);
    delivered(id, d.owner_id, d.title); changed(id);
    later(() => notice(`il cliente ha approvato «${d.title}»`, [`Progetto «${row.project}» (ufficio ${id}), versione ${d.version}.`, '', adminUrl]));
    return publicView(id);
  }
  /** The client wants something different: [{ text, x?, y? }]. The author makes a new version. -> the client view. */
  function changeDraft(id, n, comments) {
    const row = session(id), { draft: d, times } = flow.clientAsksChanges(id, n, comments);
    changed(id);
    later(() => notice(`il cliente chiede modifiche a «${d.title}»`, [`Progetto «${row.project}» (ufficio ${id}), versione ${d.version}:`, ...comments.map(c => `- ${c.text}`), '',
      `${nameOf(d.owner_id)} prepara una nuova versione.${times >= 3 ? ` È la modifica numero ${times}: forse conviene sentire il cliente di persona.` : ''}`, adminUrl]));
    return publicView(id);
  }
  /** The client writes to one of the agents: { to, text, draft? }. The answer comes later, on the page. -> the client view. */
  function talk(id, d) {
    session(id); workOpen(id);
    const text = typeof d?.text === 'string' ? d.text.trim() : '', to = typeof d?.to === 'string' ? d.to : '';
    if (!members.has(to)) throw new PipelineError(404, 'Questo collega non c’è: ricarica la pagina.');
    if (!text) bad('Scrivi il tuo messaggio.');
    if (text.length > CHAT_CHARS) bad(`Il messaggio è troppo lungo (massimo ${CHAT_CHARS} caratteri).`);
    const about = d.draft === undefined || d.draft === null ? null : flow.draftsOf(id).find(x => x.id === d.draft && x.sent_at);
    if (about === undefined) throw new PipelineError(404, 'Questa bozza non c’è più: ricarica la pagina.');
    if (q.chatSince.get(id, now() - DAY).n >= CHAT_PER_DAY) throw new PipelineError(429, `Oggi hai già scritto ${CHAT_PER_DAY} messaggi. Per altro premi «Parla con una persona».`);
    if (engine.of(id).some(r => r.kind === 'cliente' && r.agent_id === to && ['queued', 'running'].includes(r.status))) throw new PipelineError(429, `${nameOf(to)} sta ancora rispondendo al messaggio di prima: aspetta un attimo.`);
    const run = flow.start.talk(id, to, { text, draft: about });
    if (agentsPaused()) { engine.drop(run.id); later(() => toPerson(id, to, 'gli agenti sono fermi')); }
    changed(id);
    return publicView(id);
  }
  /** A button pressed on WhatsApp under a draft. A change needs words, so it only opens the way to the page. -> true when it was for us. */
  function fromWhatsApp(id, payload) {
    const m = /^(approva|modifiche):(\d{1,15})$/.exec(payload || '');
    if (!m) return false;
    try {
      if (m[1] === 'approva') approveDraft(id, Number(m[2]));
      outbox.put({ office: id, channel: 'whatsapp', kind: 'reply', key: `wa:${payload}`, payload: { text: m[1] === 'approva' ? 'Grazie! La bozza è approvata e andiamo avanti.' : 'Va bene. Apri la bozza nel tuo ufficio, tocca il punto da cambiare e scrivi che cosa vuoi: arriva subito a chi ci lavora.' } });
    } catch (err) {
      if (!(err instanceof PipelineError)) throw err;
      outbox.put({ office: id, channel: 'whatsapp', kind: 'reply', key: `wa:${payload}:no`, payload: { text: err.message } });
    }
    return true;
  }

  return { stageChanged, decideDraft, approveDraft, changeDraft, talk, draft, fromWhatsApp, engine, start, retry, resume, resumeAfterPause, approveQuote, reviseQuote, redoQuote, sendTeamQuestions, answerTeam, saveDocument, approveDocument, ask, changeHandled, depositPaid, view, publicView, document, publicDocument, changed, running: id => runs.get(id) || null, busy: id => busy(id) || asking.has(id) };
}
