// The project of one client at each moment, shaped like GET /api/s/<id>/project (publicView in server/pipeline.js), and the
// routes that answer with it. For tests/project.spec.mjs.
const DAY = 86400000, NOW = Date.UTC(2026, 11, 24, 15, 0), at = (days, h, m = 0) => NOW - days * DAY + (h - 15) * 3600000 + m * 60000;
const NAMES = { nina: 'Nina', paolo: 'Paolo', giulio: 'Giulio', sara: 'Sara', marta: 'Marta', luca: 'Luca', elena: 'Elena' };
export const who = id => ({ id, name: NAMES[id] });
const seat = (id, role) => ({ ...who(id), role });

export const ATTENDEES = [seat('marta', 'Design e UX'), seat('luca', 'Sviluppo frontend'), seat('sara', 'Marketing'), seat('paolo', 'Direzione lavori')];
export const SAID = [
  { member: who('marta'), attivita: ['Disegno della home', 'Pagina dei corsi', 'Versione per telefono'] },
  { member: who('luca'), attivita: ['Costruzione delle pagine', 'Modulo di contatto', 'Versione in inglese'] },
  { member: who('sara'), attivita: ['Scheda nelle mappe', 'Testi della zona'] },
  { member: who('paolo'), attivita: ['Controllo e messa online'] },
];
export const phases = (...states) => [
  ['Struttura e disegno', 'marta', 'La pagina iniziale e quella dei corsi, disegnate con i tuoi testi.', 'La pagina iniziale da guardare e commentare', []],
  ['Testi e zona', 'sara', 'I testi delle pagine e la scheda del laboratorio nelle mappe.', 'I testi, pronti da leggere', []],
  ['Costruzione delle pagine', 'luca', 'Le pagine vere, il modulo di contatto e la versione inglese.', 'Il sito in prova, in italiano e in inglese', [1, 2]],
  ['Controllo e messa online', 'paolo', 'Le ultime prove e la pubblicazione.', 'Il sito pubblicato, con una guida breve', [3]],
].map(([titolo, id, attivita, consegna, dopo], i) => ({ titolo, responsabile: who(id), attivita, consegna, dopo, ...(states[i] && { stato: states[i] }) }));

export const quote = (extra = {}) => ({ version: 1, status: 'sent', voci: [{ descrizione: 'Sito vetrina fino a 5 pagine', importo_cents: 149000 }, { descrizione: 'Lingua in più (1 pezzo)', importo_cents: 39000 }, { descrizione: 'SEO locale', importo_cents: 59000 }],
  net_cents: 247000, vat_percent: 22, vat_cents: 54340, total_cents: 301340, deposit_cents: 150670, balance_cents: 150670, tempi: 'Circa 5 settimane dall’acconto', note: 'Le foto dei pezzi ce le mandi tu.', valid_until: Date.UTC(2027, 0, 23, 12), expired: false, ...extra });
const NOTHING = { decisions: [], teamQuestions: [], canAnswer: true, questions: [], questionsLeft: 0, documents: [], terms: null, documentsWaiting: 0, drafts: [], feed: [], chat: [], chatLeft: 0,
  payments: { deposit: 'none', balance: 'none' }, paidAt: { deposit: null, balance: null }, canPay: { deposit: false, balance: false, online: true } };
const AGENDA = ['Che cosa deve fare il sito', 'Le pagine e le foto', 'Farsi trovare in zona'];

/** The meeting: `spoken` experts have given their estimate. */
export const meeting = (spoken, extra = {}) => ({ ...NOTHING, stage: 'meeting', meeting: { status: 'running', attendees: ATTENDEES, agenda: AGENDA, interventi: SAID.slice(0, spoken), procedure: null }, quote: null, ...extra });
export const planned = (extra = {}) => ({ ...meeting(4), stage: 'quote_draft', meeting: { status: 'done', attendees: ATTENDEES, agenda: AGENDA, interventi: SAID, procedure: { fasi: phases(), tempi: 'circa 5 settimane' } }, ...extra });
export const quoted = (extra = {}) => ({ ...planned(), stage: 'quote', quote: quote(), questionsLeft: 10, terms: 101,
  decisions: ['La galleria parte con sei foto leggere: il sito è veloce anche dal telefono.', 'La pagina dei corsi è la prima che costruiamo.'],
  documents: [{ n: 101, title: 'Condizioni del servizio', kind: 'testo', member: { id: 'livia', name: 'Livia' }, at: at(1, 9), legal: true }], canPay: { deposit: true, balance: false, online: true }, ...extra });

export const draft = (extra = {}) => ({ id: 11, n: 1, version: 1, kind: 'pagina', title: 'Pagina iniziale', summary: 'La home con i corsi in primo piano. Un tuo cliente capirebbe in cinque secondi che fai anche i corsi?', member: who('marta'), status: 'client', at: at(1, 9), sent_at: at(1, 10, 20), decided_at: null, comments: [], ...extra });
/** The work after the deposit. */
export const working = (states = ['doing', 'doing', 'todo', 'todo'], extra = {}) => ({ ...quoted(), stage: 'working', quote: quote({ status: 'accepted' }), questionsLeft: 0, chatLeft: 20,
  meeting: { ...planned().meeting, procedure: { fasi: phases(...states), tempi: 'circa 5 settimane' } }, payments: { deposit: 'paid', balance: 'none' }, paidAt: { deposit: at(2, 9, 12), balance: null }, canPay: { deposit: false, balance: false, online: true }, ...extra });
export const living = (extra = {}) => working(['client', 'doing', 'todo', 'todo'], {
  drafts: [draft()], documentsWaiting: 1,
  feed: [{ id: 1, from: who('marta'), to: who('sara'), kind: 'domanda', text: 'Marta chiede a Sara che parole usa chi cerca un corso di ceramica.', at: at(1, 9, 40) }, { id: 2, from: who('sara'), to: who('marta'), kind: 'risposta', text: '', at: at(1, 9, 58) },
    { id: 3, from: who('sara'), to: null, kind: 'nota', text: 'Sara ha finito la scheda del laboratorio per le mappe.', at: at(0, 11, 5) }],
  teamQuestions: [{ id: 5, question: 'Il laboratorio è aperto anche il sabato?', answer: 'Sì, fino alle 13.', member: who('sara'), at: at(2, 11), answered_at: at(2, 14, 30) }],
  chat: [{ member: who('marta'), from: 'client', text: 'Perché avete messo i corsi così in alto?', draft: 11, person: false, at: at(0, 9, 2) }, { member: who('marta'), from: 'agent', text: 'Perché chi ti cerca vuole soprattutto quelli. I pezzi in vendita vengono subito dopo.', draft: 11, person: false, at: at(0, 9, 4) }],
  chatLeft: 19, ...extra });

export const pin = (text, x = null, y = null) => ({ author: 'client', text, x, y, at: at(1, 12) });
export const redone = (extra = {}) => living({ drafts: [draft({ status: 'changes', decided_at: at(1, 12), comments: [pin('Il pulsante si vede poco.', .2, .23), pin('Mi piacerebbe vedere qualcuno che lavora.', .72, .14), pin('Aggiungi l’orario del sabato.')] }),
  draft({ id: 14, version: 2, summary: 'Ho fatto più grande il pulsante, ho messo le mani al tornio al posto dei vasi e ho aggiunto l’orario del sabato.', sent_at: at(0, 10) })], ...extra });
export const delivered = (extra = {}) => working(['done', 'done', 'done', 'done'], { stage: 'done', canAnswer: false, canPay: { deposit: false, balance: true, online: true },
  drafts: [draft({ status: 'approved', decided_at: at(1, 16) })], documents: [{ n: 1, title: 'Pagina iniziale', kind: 'pagina', member: who('marta'), at: at(1, 16), legal: false }, ...quoted().documents], ...extra });

const PAGE = (hero, art, btn) => `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Home</title><style>
*{box-sizing:border-box}body{margin:0;font:17px/1.55 system-ui,sans-serif;color:#2b211b;background:#fdf6ec}header{padding:24px 6vw;font-weight:700}
.hero{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));align-items:center;gap:32px;padding:24px 6vw 56px}h1{font-size:clamp(38px,6vw,72px);line-height:1.05;margin:0 0 16px}
.art{height:360px;border-radius:16px;background:${art}}a.b{display:inline-block;margin-top:16px;border-radius:999px;border:2px solid #b9a48e;color:#8b7763;text-decoration:none;${btn}}
.tre{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:24px;padding:48px 6vw;background:#efe3cf}h2{margin:0 0 8px;font-size:26px}footer{padding:32px 6vw;background:#2b211b;color:#fdf6ec}</style></head>
<body><header>Il laboratorio</header><main><section class="hero"><div><h1>${hero}</h1><p>Pezzi unici e corsi nel nostro laboratorio.</p><a class="b" href="#corsi">Scopri i corsi</a></div><div class="art"></div></section>
<section class="tre" id="corsi"><div><h2>Corsi</h2><p>Per chi comincia e per chi vuole riprendere, sei persone alla volta.</p></div><div><h2>Pezzi</h2><p>Tazze, piatti e vasi, uno diverso dall’altro.</p></div><div><h2>Dove siamo</h2><p>Vieni a trovarci: ti facciamo vedere come nasce un pezzo.</p></div></section></main><footer>Aperto dal martedì al venerdì</footer></body></html>`;
export const BODIES_OF = { 11: PAGE('Ceramica fatta a mano', 'linear-gradient(135deg,#e8d6bc 55%,#a96a44 55%)', 'padding:8px 18px'), 14: PAGE('Impara a fare ceramica', 'radial-gradient(circle at 50% 60%,#c96a3e 0 90px,#e4dccb 92px 150px,#3d5f63 152px)', 'padding:16px 32px;background:#c4562c;border-color:#c4562c;color:#fff;font-weight:700'),
  12: 'Il laboratorio\n\nTutto comincia al tornio. Ogni tazza, ogni piatto e ogni vaso è fatto a mano, uno alla volta, e per questo non ce ne sono due uguali.\n\nNel laboratorio puoi comprare i pezzi finiti oppure provare tu: i corsi sono per chi non ha mai toccato l’argilla e per chi vuole riprendere.\n\nVieni a trovarci: ti facciamo vedere come nasce un pezzo.' };

/**
 * Answers the project routes of one office with `s`: s.project is the data; s.bodies the text of the drafts; s['drafts/11/approve'],
 * s.messages, s.pay… are functions (body) -> [status, body]. Returns the calls it saw, without the reads of the project.
 */
export async function projectRoutes(page, id, s) {
  const calls = [];
  await page.route(url => url.pathname.startsWith(`/api/s/${id}/`) && !/\/(auth|karma)/.test(url.pathname), async route => {
    const req = route.request(), what = new URL(req.url()).pathname.split(`/s/${id}/`)[1], body = req.postData() ? JSON.parse(req.postData()) : null, method = req.method();
    const json = (status, b) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    if (what === 'project') return json(200, s.project);
    calls.push({ method, what, body });
    const own = s[method === 'GET' ? what : `${method} ${what}`] || s[what]; if (typeof own === 'function') return json(...(await own(body, method)));
    const n = /^drafts\/(\d+)$/.exec(what)?.[1];
    if (n) { const d = s.project.drafts.find(x => x.id === Number(n)); return d ? json(200, { ...d, body: (s.bodies || BODIES_OF)[n] || '' }) : json(404, { error: 'Bozza non trovata.' }); }
    if (what === 'whatsapp') return json(200, { available: false, phone: null, consentAt: null, optedOut: false, consentText: 'Sì' });
    return json(404, { error: 'Non trovato.' });
  });
  return calls;
}
export const reload = page => page.evaluate(() => { o3d.pj.last = 0; o3dProjectLoad(); });
/** Opens the office of `o` with the project data in `s`, and stops the 3D scene: these tests are about the page beside it. */
export async function openProject(page, o, s) {
  const id = o.url.match(/\/s\/([\w-]+)/)[1], calls = await projectRoutes(page, id, s);
  await page.goto(o.url);
  await page.locator('#o3d-project .o3d-pj > *').first().waitFor({ timeout: 90_000 });   // Milan takes a while to build in software WebGL
  await page.evaluate(() => { renderer.render = () => {}; });
  return calls;
}
