// Payments of the deposit and the balance (docs/design/2026-12-03-nina-preventivi.md, package C). The client pays
// with Stripe Checkout from their office; Stripe's webhook, checked by its signature, marks the payment as paid; the
// admin can also mark a payment received by hand (a bank transfer). The amounts always come from the saved quote.
//
// Every pay request saves one `pending` row per Stripe Checkout Session. The idempotency key is office + kind +
// quote + amount + day, so clicks on the same day get the same session (and the same row) back from Stripe, and a
// changed quote or a new day opens a new session. Older pending rows stay: a session can still be paid until it
// expires, and the webhook finds its row by the session id. The database pays each kind once (payments_paid_once).
import { PipelineError, STAGES } from './pipeline.js';
import { balanceDueMail, balanceMail, adminMail, euro } from './mailer.js';

const DAY = 24 * 60 * 60 * 1000;
const PAID_EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);
const KINDS = ['deposit', 'balance'];
const NAME = { deposit: 'acconto', balance: 'saldo' };

const refuse = (status, msg) => { throw new PipelineError(status, msg); };

export function createPayments({ db, stripe, pipeline, mailer, cfg, log = console, now = () => Date.now() }) {
  const raw = db.raw, adminUrl = `${cfg.publicUrl}/admin`;
  const q = {
    live: raw.prepare("SELECT * FROM quotes WHERE session_id = ? AND status IN ('sent', 'accepted')"),
    paid: raw.prepare("SELECT * FROM payments WHERE session_id = ? AND kind = ? AND status = 'paid'"),
    bySession: raw.prepare('SELECT * FROM payments WHERE stripe_session_id = ?'),
    byEvent: raw.prepare('SELECT id FROM payments WHERE stripe_event_id = ?'),
    pending: raw.prepare(`INSERT INTO payments (session_id, quote_id, kind, amount_cents, method, status, stripe_session_id, created_at)
                          VALUES (?, ?, ?, ?, 'stripe', 'pending', ?, ?) ON CONFLICT(stripe_session_id) DO NOTHING`),
    markPaid: raw.prepare("UPDATE payments SET status = 'paid', paid_at = ?, stripe_event_id = ? WHERE id = ? AND status = 'pending'"),
    manual: raw.prepare("INSERT INTO payments (session_id, quote_id, kind, amount_cents, method, status, created_at, paid_at) VALUES (?, ?, ?, ?, 'manual', 'paid', ?, ?)"),
    claimMail: raw.prepare('INSERT INTO mails_once (session_id, kind, created_at) VALUES (?, ?, ?) ON CONFLICT(session_id, kind) DO NOTHING'),
    releaseMail: raw.prepare('DELETE FROM mails_once WHERE session_id = ? AND kind = ?'),
    accept: raw.prepare("UPDATE quotes SET status = 'accepted' WHERE id = ? AND status = 'sent'"),
  };
  const tx = fn => {
    if (raw.isTransaction) return fn();
    raw.exec('BEGIN IMMEDIATE');
    try { const out = fn(); raw.exec('COMMIT'); return out; } catch (err) { raw.exec('ROLLBACK'); throw err; }
  };
  const online = () => stripe.configured && stripe.webhookConfigured;
  const session = id => db.getSession(id) || refuse(404, 'Ufficio non trovato.');
  const forward = (id, to) => { const row = db.getSession(id); if (row && STAGES.indexOf(row.stage) < STAGES.indexOf(to)) db.setStage(id, to); };

  async function send(mail, what) {
    if (!mail.to) return false;
    try { return !!(await mailer.send(mail))?.sent; } catch (err) { log.error(`[mail] ${what} non riuscita:`, err.message); return false; }
  }
  const notice = (subject, lines) => cfg.adminEmail ? send(adminMail({ to: cfg.adminEmail, subject, lines }), 'avviso all’amministratore') : Promise.resolve(false);

  /**
   * What a payment of this kind would be now, or a refusal in Italian. `manual` is the admin's hand: an expired quote
   * does not stop it, and the deposit can also be marked in the stage `accepted` that the admin may have set by hand.
   * -> { quote, amount }.
   */
  function due(id, kind, manual = false) {
    if (!KINDS.includes(kind)) refuse(400, 'Scegli che cosa pagare: l’acconto o il saldo.');
    const row = session(id), quote = q.live.get(id), depositPaid = !!q.paid.get(id, 'deposit');
    if (kind === 'deposit') {
      if (depositPaid) refuse(409, 'L’acconto è già stato pagato: grazie!');
      if (quote?.status !== 'sent') refuse(409, 'Il preventivo non è ancora pronto: potrai pagare l’acconto quando arriva.');
      if (!(row.stage === 'quote' || (manual && row.stage === 'accepted'))) refuse(409, 'In questa fase l’acconto non si può pagare.');
      if (!manual && quote.valid_until && quote.valid_until < now())
        refuse(409, 'Il preventivo è scaduto: scrivici a info@inkarma.it e ti mandiamo una versione aggiornata.');
      return { quote, amount: quote.deposit_cents };
    }
    if (q.paid.get(id, 'balance')) refuse(409, 'Il saldo è già stato pagato: grazie!');
    if (row.stage !== 'done') refuse(409, 'Il saldo si paga quando il lavoro è consegnato.');
    if (quote?.status !== 'accepted' || !depositPaid) refuse(409, 'Prima del saldo serve l’acconto: scrivici a info@inkarma.it.');
    const amount = quote.total_cents - quote.deposit_cents;
    if (amount <= 0) refuse(409, 'Non c’è un saldo da pagare.');
    return { quote, amount };
  }

  const opening = new Set();                                       // offices with a Checkout Session being opened
  /** POST /api/s/<id>/pay: opens a Stripe Checkout Session and saves it as pending. -> { url } for the page. */
  async function pay(id, kind) {
    const row = session(id), { quote, amount } = due(id, kind);
    if (!online()) refuse(503, 'Il pagamento online non è ancora attivo: ti scriviamo noi per accordarci.');
    if (opening.has(id)) refuse(429, 'Stiamo già preparando il pagamento: aspetta un attimo.');
    opening.add(id);
    try {
      const back = `${cfg.publicUrl}/s/${id}?pagato=`;              // the client's key stays in their browser, never in a URL
      let checkout;
      try {
        checkout = await stripe.checkout({
          amountCents: amount, email: row.email, reference: id, metadata: { office: id, kind },
          description: kind === 'deposit' ? `Acconto 50% – ${row.project}` : `Saldo – ${row.project}`,
          successUrl: back + '1', cancelUrl: back + '0',
          idempotencyKey: `office3d-${id}-${kind}-${quote.id}-${amount}-${Math.floor(now() / DAY)}`,
        });
      } catch (err) {
        log.error(`[stripe] ${id}: pagamento non aperto:`, err.message);
        refuse(502, 'Il pagamento online non risponde in questo momento: riprova tra qualche minuto.');
      }
      q.pending.run(id, quote.id, kind, amount, checkout.id, now());
      pipeline.changed(id);
      return { url: checkout.url };
    } finally { opening.delete(id); }
  }

  /**
   * What follows a recorded payment. Deposit: stage paid, then the work starts (pipeline.depositPaid, not awaited:
   * it runs in the background and never rejects). Balance: stage settled and two mails. The pages reload either way.
   */
  function after(id, kind, amount) {
    const row = db.getSession(id);
    if (kind === 'deposit') {
      forward(id, 'paid'); pipeline.changed(id);
      try { pipeline.depositPaid(id, { amount_cents: amount }); }
      catch (err) {
        log.error(`[payments] ${id}: il lavoro non parte:`, err.message);
        notice(`acconto ricevuto ma il lavoro non parte per «${row.project}»`, [`Ufficio ${id}: ${err.message}`, '', `Controlla da ${adminUrl}.`]);
      }
      return;
    }
    forward(id, 'settled'); pipeline.changed(id);
    send(balanceMail({ to: row.email, name: row.client_name, project: row.project, amountCents: amount }), 'conferma del saldo');
    notice(`saldo ricevuto per «${row.project}»`, [`Il cliente ha pagato il saldo di ${euro(amount)} per «${row.project}» (ufficio ${id}).`, 'Il progetto è chiuso.']);
  }

  /** POST /api/admin/sessions/<id>/payments { kind }: the admin received the money another way. -> the admin view. */
  function markManual(id, kind) {
    const { quote, amount } = due(id, kind, true);
    tx(() => {
      const t = now();
      q.manual.run(id, quote.id, kind, amount, t, t);
      if (kind === 'deposit') q.accept.run(quote.id);
    });
    log.log(`[payments] ${id}: ${NAME[kind]} segnato a mano come ricevuto`);
    after(id, kind, amount);
    return pipeline.view(id);
  }

  /**
   * POST /api/stripe/webhook. The signature is the only access check. -> { status, body }. Stripe retries anything
   * but a 2xx, so what can never succeed (an unknown session, a wrong amount, a double payment) still answers 200,
   * and the admin gets a mail when a person must look at it.
   */
  function webhook(rawBody, signature) {
    if (!stripe.webhookConfigured) return { status: 503, body: { error: 'Il webhook di Stripe non è configurato.' } };
    const event = stripe.verify(rawBody, signature);
    if (!event) { log.log('[stripe] webhook rifiutato: firma non valida'); return { status: 400, body: { error: 'Firma non valida.' } }; }
    const ok = { status: 200, body: { received: true } };
    const s = event.data?.object;
    if (!PAID_EVENTS.has(event.type) || s?.payment_status !== 'paid' || typeof s.id !== 'string' || typeof event.id !== 'string') return ok;
    const row = q.bySession.get(s.id);
    if (!row) { log.log(`[stripe] evento ${event.type} per una sessione che non conosciamo: ignorato`); return ok; }
    if (row.status === 'paid' || q.byEvent.get(event.id)) return ok;                 // the same event or session again
    const office = db.getSession(row.session_id);
    if (s.amount_total !== row.amount_cents || String(s.currency).toLowerCase() !== 'eur' || s.client_reference_id !== row.session_id) {
      log.error(`[stripe] ${row.session_id}: pagamento ${row.id} non segnato: importo, valuta o ufficio diversi da quelli salvati`);
      notice(`pagamento Stripe da controllare per «${office?.project || row.session_id}»`, [
        `Stripe dice che è stato pagato un ${NAME[row.kind]} (ufficio ${row.session_id}), ma importo, valuta o ufficio non corrispondono a quelli salvati.`,
        `Atteso: ${euro(row.amount_cents)} in euro. Ricevuto: ${Number.isSafeInteger(s.amount_total) ? euro(s.amount_total) : 'importo sconosciuto'} in ${String(s.currency || '?').slice(0, 5)}.`,
        'Il pagamento non è stato segnato. Controlla nella dashboard di Stripe e, se serve, segnalo a mano.',
      ]);
      return ok;
    }
    let accepted = true;
    try {
      tx(() => {
        q.markPaid.run(now(), event.id, row.id);
        if (row.kind === 'deposit') accepted = q.accept.run(row.quote_id).changes === 1 || q.live.get(row.session_id)?.id === row.quote_id;
      });
    } catch (err) {
      if (!/UNIQUE/.test(err.message)) throw err;
      // This kind was already paid (another session, or marked by hand): the money came twice.
      log.error(`[stripe] ${row.session_id}: ${NAME[row.kind]} pagato due volte (pagamento ${row.id})`);
      notice(`${NAME[row.kind]} pagato due volte per «${office?.project || row.session_id}»`, [
        `Stripe ha ricevuto un secondo ${NAME[row.kind]} di ${euro(row.amount_cents)} per l’ufficio ${row.session_id}, già pagato.`,
        'Il secondo pagamento non è stato segnato: rimborsalo dalla dashboard di Stripe.',
      ]);
      return ok;
    }
    log.log(`[stripe] ${row.session_id}: ${NAME[row.kind]} pagato con Stripe`);
    if (!accepted) {
      // The client paid a version of the quote that the admin replaced meanwhile: the work waits for a person.
      pipeline.changed(row.session_id);
      notice(`acconto pagato su un preventivo sostituito per «${office?.project || row.session_id}»`, [
        `Il cliente ha pagato ${euro(row.amount_cents)} per una versione del preventivo che non è più quella in vigore (ufficio ${row.session_id}).`,
        `Il lavoro non parte da solo: controlla da ${adminUrl}.`,
      ]);
      return ok;
    }
    after(row.session_id, row.kind, row.amount_cents);
    return ok;
  }

  /**
   * The admin moved the stage by hand (POST .../stage). On the way into `done`, the client gets one mail: the work is
   * delivered and the balance can be paid from the office (or we write to them when Stripe is not set up). Going back
   * to `review` and again to `done` does not send it twice; a mail that did not leave is tried again the next time.
   */
  async function stageChanged(id, from, to) {
    if (to !== 'done' || from === 'done') return false;
    const row = db.getSession(id), quote = q.live.get(id);
    if (!row || quote?.status !== 'accepted' || !q.paid.get(id, 'deposit') || q.paid.get(id, 'balance')) return false;
    if (!q.claimMail.run(id, 'balance_due', now()).changes) return false;
    const sent = await send(balanceDueMail({ to: row.email, name: row.client_name, project: row.project, amountCents: quote.total_cents - quote.deposit_cents, online: online() }), 'invito al saldo');
    if (!sent) q.releaseMail.run(id, 'balance_due');
    return sent;
  }

  return { pay, webhook, markManual, stageChanged, online };
}
