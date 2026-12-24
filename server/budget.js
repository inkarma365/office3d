// The spending cap: how much the agents may spend on the language model for one office. Two caps, in whole US cents
// (server/settings.js): one until the deposit is paid, and one for everything the office ever spends. server/llm.js
// asks here before every request, so no caller can forget the cap.
//
// Before a request, its likely highest cost is set aside; after the answer, the row saved by server/usage.js takes its
// place. node:sqlite is synchronous, so the check and the reservation happen in one go: two requests at the same time
// can never count on the same money. The reservations live in memory: a restart also cuts the requests they stand for.
//
// The estimate needs no network. Prices have two sides, input and output tokens, and output costs about five times as
// much; so a model's price is one number, dollars per "weighted token" (input + 5 × output): the highest one among
// its last answers. It stays an estimate: when an answer costs more than expected, an office passes its cap by that
// difference, and the next request is refused. A request that fails counts nothing, because OpenRouter does not
// bill it; one whose answer got lost (out of time, broken connection) counts in full, because it may be on the bill.
import { LlmError } from './llm.js';
import { adminMail } from './mailer.js';

const OUTPUT_WEIGHT = 5;
// A model with no priced answer yet counts 5 $ per million input tokens and 25 $ per million output tokens: the price
// of a large model, well above the default one. After its first answer the real price is known.
const UNKNOWN_RATE = 5 / 1_000_000;
const CHARS_PER_TOKEN = 3;                                         // Italian text and JSON; most models fit a little more
const LAST_ANSWERS = 50;                                           // old prices are forgotten
const MIN_SIZE = 500;                                              // weighted tokens: a shorter answer says little about the price
const OLD_ROW = 4000 + OUTPUT_WEIGHT * 4000;                       // an answer saved before the cap, with no cost and no size
const WARN = 0.8;

const weigh = (prompt, completion) => prompt + OUTPUT_WEIGHT * completion;
/** Dollars as Italian text: 0.5 -> "0,50 $". */
export const dollars = usd => `${(Math.round(usd * 100) / 100).toFixed(2).replace('.', ',')} $`;
// mails_once keeps one mail per office and kind, and a kind has only letters: the cap's cents are written with a-j.
const letters = cents => String(cents).replace(/\d/g, d => 'abcdefghij'[d]);

export function createBudget({ db, settings, mailer, cfg, log = console, now = () => Date.now() }) {
  const raw = db.raw;
  const q = {
    spent: raw.prepare(`SELECT model, COALESCE(SUM(cost_usd), 0) AS usd, COALESCE(SUM(CASE WHEN cost_usd IS NOT NULL THEN 0
                          WHEN prompt_tokens + completion_tokens = 0 THEN ${OLD_ROW} ELSE prompt_tokens + ${OUTPUT_WEIGHT} * completion_tokens END), 0) AS unpriced
                        FROM model_calls WHERE session_id = ? GROUP BY model`),
    rate: raw.prepare(`SELECT MAX(cost_usd / (prompt_tokens + ${OUTPUT_WEIGHT}.0 * completion_tokens)) AS rate FROM (
                         SELECT cost_usd, prompt_tokens, completion_tokens FROM model_calls
                         WHERE model = ? AND cost_usd IS NOT NULL AND prompt_tokens + ${OUTPUT_WEIGHT} * completion_tokens >= ${MIN_SIZE} ORDER BY id DESC LIMIT ${LAST_ANSWERS})`),
    deposit: raw.prepare("SELECT 1 FROM payments WHERE session_id = ? AND kind = 'deposit' AND status = 'paid'"),
    claimMail: raw.prepare('INSERT INTO mails_once (session_id, kind, created_at) VALUES (?, ?, ?) ON CONFLICT(session_id, kind) DO NOTHING'),
    drafts: raw.prepare("SELECT (SELECT COUNT(*) FROM documents WHERE session_id = ?1 AND status = 'draft') + (SELECT COUNT(*) FROM drafts d JOIN tasks t ON t.id = d.task_id WHERE t.session_id = ?1 AND d.status = 'admin') AS n"),
    releaseMail: raw.prepare('DELETE FROM mails_once WHERE session_id = ? AND kind = ?'),
  };
  const holds = new Map();                                         // office -> Set of { usd } set aside
  const held = id => [...(holds.get(id) || [])].reduce((sum, h) => sum + h.usd, 0);
  const rateOf = model => q.rate.get(model)?.rate ?? UNKNOWN_RATE;

  /** Where an office stands. `estimated` is the part of `spent` that OpenRouter did not price. */
  function of(id) {
    let spent = 0, estimated = 0;
    for (const r of q.spent.all(id)) { const guess = r.unpriced ? r.unpriced * rateOf(r.model) : 0; spent += r.usd + guess; estimated += guess; }
    const which = q.deposit.get(id) ? 'total' : 'first';
    return { spent, estimated, which, cap_cents: settings.get(which === 'total' ? 'cap_total_cents' : 'cap_before_deposit_cents') };
  }

  const capName = which => which === 'total' ? 'il tetto totale per ufficio' : 'il tetto prima dell’acconto';
  // In the mail nothing may have stopped yet: a client's question can reach the cap too, and there «Riprova» does not exist.
  const RAISE = 'Puoi alzare il tetto nelle impostazioni: vale per tutti gli uffici. Se la riunione o il lavoro si è fermato, apri poi l’ufficio e premi «Riprova».';
  const HOW = 'Per continuare alza il tetto nelle impostazioni, poi apri l’ufficio e premi «Riprova».';

  /**
   * Sets aside the likely highest cost of one request (`body`, as it goes to OpenRouter). Throws an LlmError with code
   * 'cap' when it does not fit. -> { release, assumed }: `assumed` is the size to save if the answer tells nothing.
   */
  function reserve(id, body) {
    const prompt = Math.ceil(JSON.stringify([body.messages, body.tools || []]).length / CHARS_PER_TOKEN);
    const usd = weigh(prompt, body.max_tokens) * rateOf(body.model), at = of(id);
    if (at.spent + held(id) + usd > at.cap_cents / 100 + 1e-9) {
      mail(id, at, true);
      throw new LlmError(`Tetto di spesa raggiunto: l’ufficio ha speso ${dollars(at.spent)} e ${capName(at.which)} è ${dollars(at.cap_cents / 100)}. La prossima risposta può costare fino a ${dollars(usd)}. ${HOW}`, { code: 'cap' });
    }
    const hold = { usd };
    if (!holds.has(id)) holds.set(id, new Set());
    holds.get(id).add(hold);
    return {
      usd, assumed: { prompt_tokens: prompt, completion_tokens: body.max_tokens },
      release() { const all = holds.get(id); all?.delete(hold); if (!all?.size) holds.delete(id); },
    };
  }

  /** After an attempt: tells the admin at 80% and at 100% of the cap. Never throws. */
  function look(id) {
    try {
      const at = of(id), cap = at.cap_cents / 100;
      if (at.spent >= cap * WARN) mail(id, at, at.spent >= cap);
    } catch (err) { log.error(`[costi] ${id}: tetto di spesa non controllato:`, err.message); }
  }

  // Each mail goes once per office and per cap (a new amount is a new cap); a mail that did not leave may try again.
  // The caller never waits for it. The mail at 100% also closes the one at 80%, which would only come late.
  function mail(id, at, full) {
    if (!cfg.adminEmail) return;
    const kind = level => `cap_${at.which}_${level}_${letters(at.cap_cents)}`;
    const claim = level => q.claimMail.run(id, kind(level), now()).changes > 0;
    try {
      if (!claim(full ? 'full' : 'warn')) return;
      const mine = [full ? 'full' : 'warn', ...(full && claim('warn') ? ['warn'] : [])].map(kind);
      const row = db.getSession(id), project = row?.project || id, cap = dollars(at.cap_cents / 100), drafts = q.drafts.get(id).n;
      const lines = [`Per «${project}» (ufficio ${id}) gli agenti hanno speso ${dollars(at.spent)}: ${capName(at.which)} è ${cap}.`, '',
        full ? `Il tetto è raggiunto, o lo supererebbe la prossima risposta: per questo ufficio gli agenti si fermano. Quello che è già pronto resta. ${RAISE}`
          : 'Gli agenti continuano a lavorare, ma si fermano quando il tetto è raggiunto. Puoi alzarlo nelle impostazioni: vale per tutti gli uffici.',
        ...(full && drafts ? ['', drafts === 1 ? 'Un lavoro aspetta la tua approvazione: il cliente non lo vede ancora.' : `${drafts} lavori aspettano la tua approvazione: il cliente non li vede ancora.`] : []),
        '', `Pagina di amministrazione: ${cfg.publicUrl}/admin`];
      const message = adminMail({ to: cfg.adminEmail, subject: full ? `tetto di spesa raggiunto per «${project}»` : `spesa all’80% del tetto per «${project}»`, lines });
      Promise.resolve().then(() => mailer.send(message)).then(r => !!r?.sent, err => { log.error('[mail] avviso sul tetto di spesa non riuscito:', err.message); return false; })
        .then(sent => { if (!sent) for (const k of mine) q.releaseMail.run(id, k); })
        .catch(err => log.error('[mail] avviso sul tetto di spesa:', err.message));
    } catch (err) { log.error(`[costi] ${id}: avviso sul tetto non preparato:`, err.message); }
  }

  return { reserve, look, of };
}
