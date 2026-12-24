/* ---------- "Parla con una persona": a message for a human ---------- */
// Every [data-human] button opens one small form: under Nina's chat, in a chat error, and in a client's Progetto tab.
// In a client's office the server knows who is writing, so the form asks only for the message.
// The text goes to our server (server/contacts.js) and to the admin's mail, never to the language model.
const humanDlg = $('#human-dlg'), human = { busy: false };

function humanForm() {
  const lobby = O3D_MODE === 'lobby';
  humanDlg.innerHTML = `<form class="rent-form human-form" novalidate><h2 id="human-title">Parla con una persona</h2>
    <p>Il messaggio arriva a una persona di inKarma, non all’assistente AI.${lobby ? '' : ' Ti rispondiamo all’email che ci hai già dato.'}</p>
    ${lobby ? `<label class="rent-label" for="human-name">Nome</label><input type="text" id="human-name" name="name" autocomplete="name" maxlength="80">
    <label class="rent-label" for="human-email">Email</label><input type="email" id="human-email" name="email" autocomplete="email" maxlength="254" aria-describedby="human-either">` : ''}
    <label class="rent-label" for="human-phone">Telefono${lobby ? '' : ' (facoltativo)'}</label><input type="tel" id="human-phone" name="phone" autocomplete="tel" maxlength="30"${lobby ? ' aria-describedby="human-either"' : ''}>
    ${lobby ? '<p class="rent-hint" id="human-either">Basta uno dei due: email o telefono.</p>' : ''}
    <label class="rent-label" for="human-message">Messaggio</label><textarea id="human-message" name="message" rows="4" maxlength="2000"></textarea>
    <p class="rent-err" id="human-err" role="alert" hidden></p>
    <div class="rent-actions"><button type="button" class="btn" data-close>Annulla</button><button type="submit" class="btn primary">Invia</button></div></form>`;
}
// A form closed by mistake keeps what was typed; after a message was sent, the next one starts empty.
function humanOpen(message = '') {
  if (!humanDlg.querySelector('form')) humanForm();
  const box = humanDlg.querySelector('textarea');
  if (message && !box.value) box.value = message;
  if (!humanDlg.open) humanDlg.showModal();
  humanDlg.querySelector('input,textarea').focus();
}
async function humanSend(form) {
  if (human.busy) return;
  const send = form.querySelector('[type=submit]'), err = form.querySelector('.rent-err'), body = Object.fromEntries(new FormData(form));
  human.busy = true; send.disabled = true; send.textContent = 'Invio…'; err.hidden = true;
  form.querySelectorAll('[aria-invalid]').forEach(x => x.removeAttribute('aria-invalid'));
  const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  let status = 0, said = null;
  try {
    const r = O3D_MODE === 'lobby' ? await fetch('/api/contact', options) : await officeAuth.fetch(o3dPJ('contact'), options);
    status = r.status; said = await r.json().catch(() => null);
  } catch (_) {}
  human.busy = false; send.disabled = false; send.textContent = 'Invia';
  if (status === 201) return humanDone();
  err.textContent = o3dFail({ status, body: said }, 'Non siamo riusciti a ricevere il messaggio. Riprova tra poco, o scrivi a info@inkarma.it.'); err.hidden = false;
  const wrong = said && said.field && form.elements[said.field];
  if (wrong) { wrong.setAttribute('aria-invalid', 'true'); wrong.focus(); }
}
function humanDone() {
  o3d.unsent = '';
  humanDlg.innerHTML = `<div class="rent-form"><h2 id="human-title" tabindex="-1">Abbiamo ricevuto il messaggio</h2>
    <p>Lo legge una persona di inKarma, che ti risponde ${O3D_MODE === 'lobby' ? 'al contatto che hai lasciato' : 'all’email che ci hai già dato'}.</p>
    <div class="rent-actions"><button type="button" class="btn primary" data-close>Chiudi</button></div></div>`;
  $('#human-title').focus();                                         // so a screen reader says it
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-human]'); if (b) humanOpen(b.closest('.from-error') ? o3d.unsent : '');
});
humanDlg.addEventListener('submit', e => { e.preventDefault(); humanSend(e.target); });
humanDlg.addEventListener('click', e => { if (e.target.closest('[data-close]')) humanDlg.close(); });   // Esc closes it too
