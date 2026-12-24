// Sends the client their Office3D link. Without SMTP settings the mail is written to the log instead, so the
// onboarding still works (the link is also shown on screen).
import nodemailer from 'nodemailer';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STYLE = 'font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#15212A;max-width:560px';
const SIGN_TEXT = 'A presto,\nla squadra di Office3D · inKarma';
const SIGN_HTML = '<p>A presto,<br>la squadra di Office3D · inKarma</p>';

/** Euro cents as Italian money text: 123456 -> "1.234,56 €". By hand, so the output never depends on the ICU data. */
export function euro(cents) {
  const n = Math.round(Number(cents) || 0), [whole, dec] = (Math.abs(n) / 100).toFixed(2).split('.');
  return `${n < 0 ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec} €`;
}
const day = ms => new Date(ms).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' });

export function sessionMail({ to, name, project, link, summary }) {
  const hello = name ? `Ciao ${name},` : 'Ciao,';
  const text = `${hello}

grazie per averci raccontato il tuo progetto "${project}".
Abbiamo preso nota di tutto. Ora la squadra si riunisce per studiare la tua richiesta: poi Giulio, il nostro commerciale,
prepara il preventivo. Lo riceverai per email e lo troverai anche nel tuo ufficio.

Intanto puoi seguire il tuo ufficio dal vivo qui:
${link}

Il link è personale: non condividerlo.

Riepilogo di quello che ci hai chiesto:
${summary}

A presto,
Nina, accoglienza di Office3D · inKarma`;
  const html = `<div style="${STYLE}">
<p>${esc(hello)}</p>
<p>grazie per averci raccontato il tuo progetto <strong>${esc(project)}</strong>. Abbiamo preso nota di tutto.
Ora la squadra si riunisce per studiare la tua richiesta: poi Giulio, il nostro commerciale, prepara il preventivo.
Lo riceverai per email e lo troverai anche nel tuo ufficio.</p>
<p style="margin:28px 0"><a href="${esc(link)}" style="background:#3D63DD;color:#fff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:bold">Apri il tuo ufficio Office3D</a></p>
<p style="font-size:13px;color:#5b6770">Il link è personale: non condividerlo.</p>
<h3 style="font-size:15px;margin-top:28px">Riepilogo della richiesta</h3>
<pre style="white-space:pre-wrap;font-family:inherit;background:#F4F1EA;padding:12px 14px;border-radius:8px">${esc(summary)}</pre>
<p>A presto,<br>Nina, accoglienza di Office3D · inKarma</p></div>`;
  return { to, subject: `Il tuo ufficio Office3D per "${project}"`, text, html };
}

// The server only keeps the hash of the client's personal link, so later mails cannot hold it: they send the
// client back to the link of the first mail.
const OFFICE_TEXT = 'Apri il tuo ufficio con il link personale che hai ricevuto nella prima email da Office3D.';

/** The quote for the client: items, net, VAT, total and the deposit to start. `quote` is a row as pipeline.js keeps it. */
export function quoteMail({ to, name, project, quote, revised = false }) {
  const hello = name ? `Ciao ${name},` : 'Ciao,';
  const intro = revised
    ? `ecco la nuova versione (n. ${quote.version}) del preventivo per "${project}". Sostituisce la versione precedente.`
    : `ecco il preventivo per "${project}", preparato da Giulio dopo la riunione della squadra.`;
  const rows = quote.voci.map(v => [v.descrizione, euro(v.importo_cents)]);
  const sums = [['Imponibile', euro(quote.net_cents)], [`IVA ${quote.vat_percent}%`, euro(quote.vat_cents)], ['Totale', euro(quote.total_cents)],
    ['Acconto per iniziare (50%)', euro(quote.deposit_cents)]];
  const extra = [quote.tempi ? ['Tempi', quote.tempi] : null, quote.note ? ['Note', quote.note] : null,
    quote.valid_until ? ['Valido fino al', day(quote.valid_until)] : null].filter(Boolean);
  const text = `${hello}

${intro}

${rows.map(([d, a]) => `- ${d}: ${a}`).join('\n')}

${sums.map(([k, v]) => `${k}: ${v}`).join('\n')}
${extra.length ? '\n' + extra.map(([k, v]) => `${k}: ${v}`).join('\n') + '\n' : ''}
Per accettare e pagare l'acconto, o per fare una domanda a Giulio, apri il tuo ufficio.
${OFFICE_TEXT}

${SIGN_TEXT}`;
  const cell = 'padding:6px 8px;border-bottom:1px solid #E4DED2';
  const html = `<div style="${STYLE}">
<p>${esc(hello)}</p>
<p>${esc(intro)}</p>
<table style="border-collapse:collapse;width:100%;font-size:14px">
${rows.map(([d, a]) => `<tr><td style="${cell}">${esc(d)}</td><td style="${cell};text-align:right;white-space:nowrap">${esc(a)}</td></tr>`).join('\n')}
${sums.map(([k, v], i) => `<tr><td style="${cell}${i === 2 ? ';font-weight:bold' : ''}">${esc(k)}</td><td style="${cell};text-align:right;white-space:nowrap${i === 2 ? ';font-weight:bold' : ''}">${esc(v)}</td></tr>`).join('\n')}
</table>
${extra.map(([k, v]) => `<p><strong>${esc(k)}:</strong> ${esc(v)}</p>`).join('\n')}
<p>Per accettare e pagare l'acconto, o per fare una domanda a Giulio, <strong>apri il tuo ufficio</strong>.</p>
<p style="font-size:13px;color:#5b6770">${esc(OFFICE_TEXT)}</p>
${SIGN_HTML}</div>`;
  return { to, subject: `${revised ? 'Nuova versione del preventivo' : 'Il tuo preventivo'} per "${project}"`, text, html };
}

/** The client paid the deposit: the work starts. */
export function depositMail({ to, name, project, amountCents }) {
  const hello = name ? `Ciao ${name},` : 'Ciao,';
  const body = `abbiamo ricevuto l'acconto${amountCents ? ` di ${euro(amountCents)}` : ''} per "${project}". Grazie!
Ora tocca alla squadra: quando i robot lavorano, li vedi nel tuo ufficio. Una persona controlla ogni documento: lo trovi lì appena è approvato.`;
  const text = `${hello}\n\n${body}\n\n${OFFICE_TEXT}\n\n${SIGN_TEXT}`;
  const html = `<div style="${STYLE}">
<p>${esc(hello)}</p>
${body.split('\n').map(l => `<p>${esc(l)}</p>`).join('\n')}
<p style="font-size:13px;color:#5b6770">${esc(OFFICE_TEXT)}</p>
${SIGN_HTML}</div>`;
  return { to, subject: `Acconto ricevuto per "${project}": si parte`, text, html };
}

// The plain mails below share one shape: a greeting, some lines, the way back to the office, the signature.
// `image`: { type, bytes }, shown under the lines; it travels inside the mail, so nothing is loaded from outside.
function simpleMail({ to, name, subject, lines, image = null }) {
  const hello = name ? `Ciao ${name},` : 'Ciao,';
  const text = `${hello}\n\n${lines.join('\n')}\n\n${OFFICE_TEXT}\n\n${SIGN_TEXT}`;
  const html = `<div style="${STYLE}">
<p>${esc(hello)}</p>
${lines.map(l => `<p>${esc(l)}</p>`).join('\n')}
${image ? '<p><img src="cid:anteprima" alt="Anteprima della bozza" style="max-width:100%;border:1px solid #E4DED2;border-radius:8px"></p>\n' : ''}<p style="font-size:13px;color:#5b6770">${esc(OFFICE_TEXT)}</p>
${SIGN_HTML}</div>`;
  return { to, subject, text, html, ...(image ? { attachments: [{ filename: image.type === 'image/png' ? 'anteprima.png' : 'anteprima.jpg', content: image.bytes, contentType: image.type, cid: 'anteprima' }] } : {}) };
}

/** The work is delivered: the client can pay the balance from their office, or we write to them when Stripe is off. */
export function balanceDueMail({ to, name, project, amountCents, online }) {
  return simpleMail({ to, name, subject: `Il lavoro per "${project}" è consegnato`, lines: [
    `il lavoro per "${project}" è consegnato. Grazie per la fiducia!`,
    'Nel tuo ufficio trovi i documenti che abbiamo controllato e approvato.',
    online ? `Per chiudere manca il saldo di ${euro(amountCents)}: puoi pagarlo dalla scheda Progetto del tuo ufficio, con il pulsante «Paga il saldo».`
      : `Per chiudere manca il saldo di ${euro(amountCents)}: ti scriviamo noi per accordarci sul pagamento.`,
  ] });
}

/** The client paid the balance: thanks, the project is closed. */
export function balanceMail({ to, name, project, amountCents }) {
  return simpleMail({ to, name, subject: `Saldo ricevuto per "${project}": grazie!`, lines: [
    `abbiamo ricevuto il saldo${amountCents ? ` di ${euro(amountCents)}` : ''} per "${project}". Il progetto è pagato per intero.`,
    'Grazie per aver lavorato con noi! I documenti restano nel tuo ufficio.',
  ] });
}

/** The team has some questions: the client answers them in their office. The questions are in the mail too. */
export function teamQuestionsMail({ to, name, project, questions }) {
  const one = questions.length === 1;
  return simpleMail({ to, name, subject: `${one ? 'Una domanda' : `${questions.length} domande`} per "${project}"`, lines: [
    `la squadra ha studiato la tua richiesta per "${project}". ${one ? 'C’è una cosa che vogliamo chiederti' : 'Ci sono alcune cose che vogliamo chiederti'}, così il preventivo è più preciso:`,
    ...questions.map(q => `- ${q}`),
    'Apri il tuo ufficio e rispondi dalla scheda Progetto. Bastano poche parole, e se non lo sai va bene scriverlo.',
  ] });
}

/** The quote is in the office: the short mail, for who does not need the whole table (quoteMail). */
export function quoteReadyMail({ to, name, project, revised = false }) {
  return simpleMail({ to, name, subject: `${revised ? 'Nuova versione del preventivo' : 'Il tuo preventivo'} per "${project}"`, lines: [
    revised ? `nel tuo ufficio c’è una nuova versione del preventivo per "${project}". Sostituisce la precedente.` : `il preventivo che hai chiesto per "${project}" è pronto.`,
    'Lo trovi nella scheda Progetto del tuo ufficio. Lì puoi anche fare una domanda o accettarlo.',
  ] });
}

/** A draft to look at: the client approves it or asks for changes. */
export function draftMail({ to, name, project, title, image }) {
  return simpleMail({ to, name, image, subject: `Una bozza da guardare per "${project}"`, lines: [
    `la bozza «${title}» per "${project}" è pronta.`, 'Aprila nel tuo ufficio: puoi approvarla o dirci che cosa cambiare.',
  ] });
}

/** Somebody of the team asks one thing while they work. */
export function questionMail({ to, name, project, from, text }) {
  return simpleMail({ to, name, subject: `Una domanda per "${project}"`, lines: [
    `${from || 'la squadra'} lavora a "${project}" e ti chiede:`, text, 'Apri il tuo ufficio e rispondi da lì. Bastano poche parole.',
  ] });
}

/** Everything is ready, and there is nothing to say about money. */
export function workDoneMail({ to, name, project }) {
  return simpleMail({ to, name, subject: `Il lavoro per "${project}" è pronto`, lines: [
    `il lavoro per "${project}" è pronto. Grazie per la fiducia!`, 'Nel tuo ufficio trovi tutto quello che abbiamo fatto.',
  ] });
}

/** A notice for the admin: a subject and plain lines (each line is escaped in the html part). */
export function adminMail({ to, subject, lines }) {
  const text = lines.join('\n');
  const html = `<div style="${STYLE}">${lines.map(l => l ? `<p style="margin:0 0 6px;white-space:pre-wrap">${esc(l)}</p>` : '<br>').join('\n')}</div>`;
  return { to, subject: `Office3D: ${subject}`, text, html };
}

export function createMailer(smtp, log = console) {
  const transport = smtp.host ? nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: smtp.secure,
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined }) : null;
  return {
    configured: !!transport,
    async send(mail) {
      if (!transport) { log.log(`[mail] SMTP non configurato: email per ${mail.to} non inviata. Oggetto: ${mail.subject}`); return { sent: false }; }
      await transport.sendMail({ from: smtp.from, ...mail });
      return { sent: true };
    },
  };
}
