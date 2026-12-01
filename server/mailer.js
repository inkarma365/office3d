// Sends the client their Office3D link. Without SMTP settings the mail is written to the log instead, so the
// onboarding still works (the link is also shown on screen).
import nodemailer from 'nodemailer';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function sessionMail({ to, name, project, link, summary }) {
  const hello = name ? `Ciao ${name},` : 'Ciao,';
  const text = `${hello}

grazie per averci raccontato il tuo progetto "${project}".
Abbiamo preso nota di tutto e la squadra è già al lavoro: Giulio, il nostro commerciale, sta preparando il preventivo
e ti scriverà a breve con costi e attività previste.

Intanto puoi seguire il tuo ufficio dal vivo qui:
${link}

Il link è personale: non condividerlo.

Riepilogo di quello che ci hai chiesto:
${summary}

A presto,
Nina, accoglienza di Office3D · inKarma`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#15212A;max-width:560px">
<p>${esc(hello)}</p>
<p>grazie per averci raccontato il tuo progetto <strong>${esc(project)}</strong>. Abbiamo preso nota di tutto e la squadra è già al lavoro:
Giulio, il nostro commerciale, sta preparando il preventivo e ti scriverà a breve con costi e attività previste.</p>
<p style="margin:28px 0"><a href="${esc(link)}" style="background:#3D63DD;color:#fff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:bold">Apri il tuo ufficio Office3D</a></p>
<p style="font-size:13px;color:#5b6770">Il link è personale: non condividerlo.</p>
<h3 style="font-size:15px;margin-top:28px">Riepilogo della richiesta</h3>
<pre style="white-space:pre-wrap;font-family:inherit;background:#F4F1EA;padding:12px 14px;border-radius:8px">${esc(summary)}</pre>
<p>A presto,<br>Nina, accoglienza di Office3D · inKarma</p></div>`;
  return { to, subject: `Il tuo ufficio Office3D per "${project}"`, text, html };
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
