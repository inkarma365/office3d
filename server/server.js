// Office3D server: serves the 3D office, runs Nina's onboarding chat, and streams each client's office to the
// people holding its link. Derived from the agent-office bridge, rebuilt for many clients behind nginx.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { ROOT } from './config.js';
import { hashToken, newId } from './db.js';
import { normalize } from './adapters.js';
import { addressBlock, isObject } from './lib.js';
import { createTenants, publicBrief } from './tenants.js';
import { runTurn, briefSummary, checkBrief, validEmail } from './onboarding.js';
import { sessionMail, adminMail } from './mailer.js';
import { ninaGreeting } from './prompts.js';
import { createContacts, checkContact, ContactError } from './contacts.js';
import { createCatalog, CatalogError } from './catalog.js';
import { createKarma, KarmaError } from './karma.js';
import { createSettings, SettingsError } from './settings.js';
import { publicServices } from './services.js';
import { createLlm } from './llm.js';
import { createUsage } from './usage.js';
import { createBudget } from './budget.js';
import { createPipeline, PipelineError } from './pipeline.js';
import { createToday } from './today.js';
import { createStripe } from './stripe.js';
import { createPayments } from './payments.js';
import { createClientContacts, ClientContactError } from './client-contacts.js';
import { createWhatsapp, createWhatsappInbox } from './whatsapp.js';
import { createOutbox } from './outbox.js';
import { createSkills } from './harness/skills.js';
import { createRunLog } from './harness/runs.js';
import { TOOL_LIST, TOOL_NAMES } from './harness/tool-list.js';

const WEB = path.join(ROOT, 'web');
// The browser loads three.js as ES modules from /vendor/three-<version>/. The version is part of the path, so the
// browser can keep the files for a year and can never pair a cached old file with a new one after an upgrade.
// Only these build files are served, nothing else from node_modules.
const THREE_BUILD = path.join(ROOT, 'node_modules', 'three', 'build');
const THREE_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'three', 'package.json'), 'utf8')).version;
const VENDOR_FILES = new Set(['three.module.js', 'three.core.js', 'three.webgpu.js', 'three.tsl.js']);
const MAX_BODY = 256 * 1024;
const MAX_META_BODY = 3 * 1024 * 1024;                             // Meta puts many notices in one call, up to 3 MB
const MAX_WS_MESSAGE = 16 * 1024;
const WS_PROTOCOL = 'office3d';
const SESSION_ID = /^[A-Za-z0-9_-]{16,40}$/;
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const AGENTS_PAUSED = 'Ciao, sono Nina! In questo momento la chat è in pausa e non posso risponderti. Premi «Parla con una persona» qui sotto, o scrivi a info@inkarma.it: ti ricontattiamo noi appena possibile.';
const ADMIN_COOKIE = 'o3d_admin';
const LOBBY_MAILS = 20;                                            // contact requests from the lobby mailed to the admin in 24 hours
const ADMIN_SESSION_MS = 12 * HOUR;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2' };

// Same-length compare, so a wrong token can't be guessed a character at a time.
export function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const bearer = req => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1];
// Browsers can't set headers on a WebSocket, so the page offers its key as a second subprotocol.
const wsToken = req => String(req.headers['sec-websocket-protocol'] || '').split(',').map(s => s.trim()).find(p => p.startsWith(WS_PROTOCOL + '.token.'))?.slice(WS_PROTOCOL.length + 7);

// A browser turns CRLF and a lone CR into LF while it parses the page, and it hashes that text. So the hash must be of the
// normalized text too: a page checked out with Windows line ends (deploy.sh ships the working tree) would else be refused.
export const inlineScriptHashes = html => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${crypto.createHash('sha256').update(m[1].replace(/\r\n?/g, '\n')).digest('base64')}'`);
const pagePolicy = (html, host) => [
  "default-src 'self'", `script-src 'self' ${inlineScriptHashes(html).join(' ')}`,
  "style-src 'self' 'unsafe-inline'", "font-src 'self'",
  "img-src 'self' data: blob:", `connect-src 'self' wss://${host} ws://${host} data: blob:`, "media-src 'self' data: blob:", "worker-src 'self' blob:",
  "object-src 'none'", "base-uri 'self'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

// `onIncoming({ office, text, payload })`: who takes a client's WhatsApp message (server/whatsapp.js). Without one it waits for a person, in «Richieste».
export function createApp({ cfg, db, team, mailer, fetchImpl = fetch, log = console, now = () => Date.now(), onIncoming = null }) {
  const tenants = createTenants({ db, team });
  // The admin's choices for each agent and the office settings; every call to the model goes through llm.
  const settings = createSettings(db.raw, { team, defaults: { model: cfg.openrouter.model, max_tokens: cfg.openrouter.maxTokens } });
  const skills = createSkills(db.raw, { settings, now });            // how a job is done well: ours and the admin's
  const runLog = createRunLog(db.raw, { team });                     // what each agent did, for the admin
  const usage = createUsage(db.raw, { now, log });                   // what the model costs, for the admin
  const budget = createBudget({ db, settings, mailer, cfg, log, now });   // the spending cap of each office
  const llm = createLlm({ cfg, settings, usage, budget, fetchImpl });
  // "Parla con una persona": the messages for a human, from the lobby and from the clients' offices.
  const contacts = createContacts(db.raw, { limits: cfg.limits, now });
  // From the brief to the paid work: meeting, procedure, quote, questions, documents (server/pipeline.js).
  // What we write to the clients, by email and on WhatsApp: the caller only says what happened (outbox.notifyClient).
  const clientContacts = createClientContacts(db.raw, { now });
  const whatsapp = createWhatsapp({ ...cfg.whatsapp, fetchImpl });
  const outbox = createOutbox({ db, mailer, whatsapp, contacts: clientContacts, cfg, log, now });
  const pipeline = createPipeline({ db, llm, usage, budget, settings, team, tenants, mailer, cfg, outbox, skills, contacts, log, now });
  const today = createToday(db.raw, { settings, usage, budget, pipeline, tenants, team, now });   // the first tab of /admin
  // Deposit and balance: Stripe Checkout, its signed webhook, and the admin's "received by hand" (server/payments.js).
  // fetchImpl is shared with OpenRouter, so a test's fake fetch can answer both by URL.
  const stripe = createStripe({ secretKey: cfg.stripe?.secretKey, webhookSecret: cfg.stripe?.webhookSecret, fetchImpl, now });
  const payments = createPayments({ db, stripe, pipeline, mailer, cfg, log, now });
  const whatsappInbox = createWhatsappInbox({ db, whatsapp, outbox, contacts: clientContacts, log, now, onIncoming: onIncoming || (({ office, text, payload }) => { if (!pipeline.fromWhatsApp(office, payload)) contacts.addWhatsApp(office, text); }) });
  const catalog = createCatalog(db.raw, { periodDays: cfg.karma.periodDays });
  const karma = createKarma(db.raw, { welcome: cfg.karma.welcome, periodMs: cfg.karma.periodDays * DAY, maxLeases: cfg.karma.maxLeases, now, log });
  // At most `max` calls a minute for each key (an address, an office). Old keys are dropped as the map grows.
  const rateLimit = max => {
    const hits = new Map();
    return key => {
      const t = Date.now(), h = (hits.get(key) || []).filter(x => t - x < 60_000); h.push(t); hits.set(key, h);
      if (hits.size > 5000) for (const [k, v] of hits) if (t - v[v.length - 1] > 60_000) hits.delete(k);
      return h.length > max;
    };
  };
  // The public catalogue is open like /api/team (the lobby has no login), so it is read-only, bounded by the
  // catalogue's size caps, and each address gets a few reads a minute.
  const catalogBusy = rateLimit(60);
  // Karma: an office reads its wallet a few times a minute and rents or cancels a lot less; admins get some room.
  const karmaReads = rateLimit(60), karmaWrites = rateLimit(20), karmaAdmin = rateLimit(120);
  const TOO_MANY = { error: 'Troppe richieste: riprova tra un minuto.' };
  // Admin login: few tries per address, so the password cannot be guessed by brute force.
  const loginBusy = rateLimit(5), adminBusy = rateLimit(120);
  // Wrong passwords from everybody together: changing address does not give more tries. Right ones never count.
  let wrongLogins = [];
  const loginsBlocked = () => { const t = Date.now(); wrongLogins = wrongLogins.filter(x => t - x < 60_000); return wrongLogins.length >= 20; };
  // The client's project tab: reads like the wallet; each question costs a model call, so only 3 a minute per office.
  const projectReads = rateLimit(60), questionsBusy = rateLimit(3), answersBusy = rateLimit(6), talkBusy = rateLimit(6), draftBusy = rateLimit(12);
  // Each pay request calls Stripe: a few a minute per office are enough for a person; Stripe's webhook gets more room.
  const payBusy = rateLimit(6), webhookBusy = rateLimit(300), metaBusy = rateLimit(600), phoneBusy = rateLimit(6);
  // A message for a person: some room for typing mistakes. What is saved has its own daily limits (server/contacts.js).
  const contactBusy = rateLimit(10), infoBusy = rateLimit(60);
  const hostOk = h => { const host = String(h || '').toLowerCase(); return cfg.allowedHosts.includes(host) || /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host); };
  // A page's request carries Origin: it must be this office, over http(s). Server-to-server calls carry none.
  const originOk = (origin, host) => origin === undefined || [`https://${String(host).toLowerCase()}`, `http://${String(host).toLowerCase()}`].includes(String(origin).toLowerCase());
  const addressedHere = req => hostOk(req.headers.host) && originOk(req.headers.origin, req.headers.host);
  // The address of the visitor, as nginx saw it: X-Real-IP, or the last entry of X-Forwarded-For (nginx adds it at the
  // end). What comes before, and CF-Connecting-IP, can be written by the visitor, so they do not count.
  const clientIp = req => (cfg.trustProxy && (req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',').pop().trim())) || req.socket.remoteAddress || '';
  const ipHash = req => hashToken('ip:' + addressBlock(clientIp(req))).slice(0, 32);

  // Admin sessions of the /admin page: in memory, by the hash of the cookie, so a restart logs everybody out.
  const adminSessions = new Map();
  const adminCookie = req => {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('='); if (i > 0 && part.slice(0, i).trim() === ADMIN_COOKIE) return part.slice(i + 1).trim();
    }
    return '';
  };
  const cookieSession = req => {
    const c = adminCookie(req); if (!c) return null;
    const key = hashToken('admin:' + c), until = adminSessions.get(key);
    if (!until) return null;
    if (until <= now()) { adminSessions.delete(key); return null; }
    return key;
  };
  const cookieHeader = (value, maxAgeS) => `${ADMIN_COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=${maxAgeS}${cfg.publicUrl.startsWith('https:') ? '; Secure' : ''}`;
  /**
   * The one gate of every /api/admin/ route: the Bearer ADMIN_TOKEN (scripts) or the login cookie (the /admin page).
   * With the cookie, a request that writes must come from a page of this site (Origin), so another site cannot use it.
   * -> { ok: true, via } or { ok: false, status, error }.
   */
  function adminOk(req) {
    if (!cfg.adminToken && !cfg.adminPassword) return { ok: false, status: 403, error: 'L’amministrazione non è attiva su questo server.' };
    if (cfg.adminToken && same(bearer(req), cfg.adminToken)) return { ok: true, via: 'token' };
    if (cookieSession(req)) {
      const writes = req.method !== 'GET' && req.method !== 'HEAD';
      if (writes && (req.headers.origin === undefined || !originOk(req.headers.origin, req.headers.host)))
        return { ok: false, status: 403, error: 'Richiesta rifiutata: ricarica la pagina di amministrazione e riprova.' };
      return { ok: true, via: 'cookie' };
    }
    return { ok: false, status: 401, error: 'Token amministratore mancante o non valido.' };
  }

  const json = (res, code, body, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };
  const deny = (req, res, code) => { req.resume(); res.writeHead(code); res.end(); };
  // The bytes as received: Stripe's webhook signature is checked on them, before any decoding.
  function readRaw(req, max = MAX_BODY) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', c => { size += c.length; if (size > max) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }
  const readBody = async req => (await readRaw(req)).toString('utf8');
  const readJson = async req => { const v = JSON.parse(await readBody(req)); if (!isObject(v)) throw Object.assign(new Error('not an object'), { status: 400 }); return v; };

  function sendFile(req, res, file, extra = {}, transform) {
    fs.readFile(file, (err, original) => {
      if (err) { res.writeHead(404); res.end('Non trovato'); return; }
      const buf = transform ? transform(original.toString('utf8')) : original;
      const type = MIME[path.extname(file)] || 'application/octet-stream';
      const page = type.startsWith('text/html') ? { 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': pagePolicy(buf.toString('utf8'), req.headers.host) } : {};
      const cache = /\/(cities|vendor|fonts)\//.test(file.replace(/\\/g, '/')) ? 'public, max-age=86400' : 'no-cache';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff', ...page, ...extra });
      res.end(buf);
    });
  }

  const viewerOk = (t, token) => !!t && same(hashToken(token || ''), t.row.viewer_hash);
  const orchOk = (t, token) => !!t && same(hashToken(token || ''), t.row.orch_hash);
  const snapshotOf = t => ({ ...t.store.snapshot(), showCode: t.store.showCode,
    office: { id: t.id, brief: publicBrief(t.row) } });
  const sessionUrl = (id, viewer) => `${cfg.publicUrl}/s/${id}#k=${viewer}`;

  // Nina saved the brief: open the client's office and mail them its link.
  async function openSession(brief, { mail = true, meeting = true } = {}) {
    const s = db.createSession({ clientName: brief.nome, company: brief.azienda, email: brief.email, project: brief.progetto, brief });
    tenants.get(s.id);                                             // seeds the team now, so the office is ready when they click
    const url = sessionUrl(s.id, s.viewer), summary = briefSummary(brief);
    let mailed = false;
    if (mail) try { mailed = (await mailer.send(sessionMail({ to: brief.email, name: brief.nome, project: brief.progetto, link: url, summary }))).sent; }
    catch (err) { log.error('[mail] invio non riuscito:', err.message); }
    if (mail && cfg.adminEmail) mailer.send({ to: cfg.adminEmail, subject: `Nuovo cliente Office3D: ${brief.progetto}`, text: `${summary}\n\nSessione: ${s.id}\nEmail al cliente inviata: ${mailed ? 'sì' : 'no'}` })
      .catch(err => log.error('[mail] avviso admin non riuscito:', err.message));
    log.log(`[office] nuova sessione ${s.id} per "${brief.progetto}" (email ${mailed ? 'inviata' : 'NON inviata'})`);
    // The meeting runs in the background: Nina's reply does not wait for it, and its trouble never breaks the chat.
    if (meeting) try { pipeline.start(s.id); } catch (err) { log.error('[pipeline] riunione non avviata:', err.message); }
    return { id: s.id, url, mailed };
  }

  // Whether a person approves each quote before it leaves: what Nina and the page may promise.
  const personChecks = () => !settings.get('quote_auto_send');

  // POST /api/contact (lobby) and /api/s/<id>/contact (a client's office, `t`): a message for a person of inKarma.
  // The answer never waits for the mail, and never depends on it: the request is already saved and shown in /admin.
  async function contact(req, res, t = null) {
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { error: 'Operazione non prevista.' }); }
    if (contactBusy(ipHash(req))) { req.resume(); return json(res, 429, TOO_MANY, { 'Retry-After': '60' }); }
    try {
      const body = await readJson(req).catch(err => { throw new ContactError(err.status === 413 ? 413 : 400, err.status === 413 ? 'Richiesta troppo grande.' : 'Il corpo della richiesta deve essere un oggetto JSON.'); });
      const c = checkContact(body, { known: !!t });
      const { today } = contacts.add(c, { ipHash: ipHash(req), sessionId: t?.id });
      // Someone may flood the lobby form: after some mails in a day the admin reads the rest in /admin.
      const lastMail = !t && today === LOBBY_MAILS;
      if (cfg.adminEmail && (t || today <= LOBBY_MAILS)) mailer.send(adminMail({ to: cfg.adminEmail, subject: t ? `un cliente vuole parlare con voi (${t.row.project})` : 'una persona vuole parlare con voi', lines: [
        t ? `Dall’ufficio «${t.row.project}».` : 'Dalla lobby di Office3D.',
        `Nome: ${c.name || t?.row.client_name || '—'}`, `Email: ${c.email || t?.row.email || '—'}`, `Telefono: ${c.phone || '—'}`,
        '', c.message, '', `Le richieste sono in ${cfg.publicUrl}/admin, scheda «Richieste».`,
        ...(lastMail ? [`Nelle ultime 24 ore ne sono arrivate ${LOBBY_MAILS} dalla lobby: le prossime non arrivano per email, le trovi solo lì.`] : []),
      ] })).catch(err => log.error('[mail] avviso di una richiesta di contatto non riuscito:', err.message));
      return json(res, 201, { ok: true });
    } catch (err) {
      if (err instanceof ContactError) return json(res, err.status, { error: err.message, ...(err.field ? { field: err.field } : {}) });
      throw err;
    }
  }

  // GET /api/admin/contacts, POST /api/admin/contacts/<id> { done }.
  async function adminContacts(req, res, id) {
    const admin = adminOk(req);
    if (!admin.ok) { req.resume(); return json(res, admin.status, { error: admin.error }); }
    if (adminBusy(ipHash(req))) { req.resume(); return json(res, 429, TOO_MANY, { 'Retry-After': '60' }); }
    if (req.method !== (id === undefined ? 'GET' : 'POST')) { req.resume(); return json(res, 405, { error: 'Operazione non prevista.' }); }
    if (id === undefined) return json(res, 200, contacts.list());
    let body; try { body = await adminBody(req); } catch (err) { return adminFailed(res, err); }
    if (typeof body.done !== 'boolean' || Object.keys(body).length !== 1) return json(res, 400, { error: 'Manda solo { done }: vero se la richiesta è fatta, falso per riaprirla.' });
    return contacts.setDone(id, body.done) ? json(res, 200, contacts.list()) : json(res, 404, { error: 'Richiesta non trovata.' });
  }

  async function onboardingChat(req, res) {
    const body = await readJson(req);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    let chat = typeof body.chatId === 'string' ? db.getChat(body.chatId) : null;
    // «Ferma tutti» is on: nothing goes to the model. The message is not saved, so the chat goes on later as it was.
    const closed = () => json(res, 200, { chatId: chat?.id ?? null, reply: AGENTS_PAUSED, done: false });
    if (settings.get('agents_paused') && !chat?.session_id) return closed();
    if (!chat) {                                                   // a new conversation starts with Nina's greeting
      const ip = ipHash(req);
      if (db.chatsSince(ip, Date.now() - DAY) >= cfg.limits.chatsPerIpPerDay) return json(res, 429, { error: 'Oggi abbiamo già parlato parecchio! Riprova domani o scrivici a info@inkarma.it.' });
      const greeting = ninaGreeting(settings.prompt('nina', 'saluto'), { personChecks: personChecks() });
      const id = db.createChat(ip, [{ role: 'assistant', content: greeting }]);
      chat = db.getChat(id);
      if (!text) return json(res, 200, { chatId: id, reply: greeting, done: false });
    }
    if (chat.session_id) return json(res, 200, { chatId: chat.id, reply: 'Abbiamo già tutto, grazie! Controlla la tua email per il link al tuo ufficio.', done: true });
    if (!text) return json(res, 400, { error: 'Scrivi un messaggio.' });
    if (text.length > cfg.limits.messageChars) return json(res, 400, { error: `Messaggio troppo lungo (massimo ${cfg.limits.messageChars} caratteri).` });
    if (chat.turns >= cfg.limits.turnsPerChat) return json(res, 429, { error: 'Abbiamo parlato tanto! Scrivici a info@inkarma.it e ti ricontattiamo noi.' });
    if (db.turnsSince(Date.now() - DAY) >= cfg.limits.turnsPerDay) return json(res, 503, { error: 'Nina è molto occupata in questo momento. Riprova più tardi.' });
    if (!cfg.openrouter.key) return json(res, 503, { error: 'La chat non è ancora configurata.' });
    let out;
    try { out = await runTurn({ llm, messages: chat.messages, text, openSession, personChecks: personChecks() }); }
    catch (err) { if (err.code === 'paused') return closed(); log.error('[onboarding]', err.message); return json(res, 502, { error: 'Nina ha avuto un intoppo di connessione. Riprova tra un attimo.' }); }
    db.saveChat(chat.id, chat.messages, chat.turns + 1, out.session?.id || null);
    return json(res, 200, { chatId: chat.id, reply: out.reply, done: !!out.session, ...(out.session ? { sessionUrl: out.session.url, mailed: out.session.mailed } : {}) });
  }

  // Lease news goes to the office's open pages on the same WebSocket as the robots, as its own message type
  // ({ type: 'karma', event }), so a page that does not know it yet simply ignores it. Format: docs/features.md.
  function notify(events) {
    for (const e of events) {
      if (!e) continue;
      const t = tenants.open.get(e.officeId);
      if (t) { const { officeId, ...event } = e; tenants.broadcast(t, { type: 'karma', event }); }
    }
  }
  // The renewal job: once at start (to catch up after downtime), then on a timer.
  function renewLeases() {
    try { notify(karma.renewDue()); } catch (err) { log.error('[karma] rinnovo degli affitti non riuscito:', err.message); }
  }

  const bodyOf = req => readJson(req).catch(err => { throw new KarmaError(err.status === 413 ? 413 : 400, err.status === 413 ? 'Richiesta troppo grande.' : 'Il corpo della richiesta deve essere un oggetto JSON.'); });
  const fields = (body, allowed) => { for (const k of Object.keys(body)) if (!allowed.includes(k)) throw new KarmaError(400, `Campo non previsto: ${k.slice(0, 30)}.`); };
  const karmaFailed = (res, err) => {
    if (err instanceof KarmaError) return json(res, err.status, { error: err.message, ...err.extra });
    throw err;
  };

  // /api/s/<id>/karma...: the office's own wallet and leases. The client's link (Bearer) or the orchestrator's token
  // (X-Office-Token) both work; the role is written in the ledger, the token never is.
  async function officeKarma(req, res, t, role, what, leaseId) {
    const write = req.method === 'POST';
    if ((write ? karmaWrites : karmaReads)(t.id + '|' + ipHash(req))) { req.resume(); return json(res, 429, TOO_MANY, { 'Retry-After': '60' }); }
    try {
      if (!what) {
        if (req.method !== 'GET') { req.resume(); return json(res, 405, { error: 'Operazione non prevista.' }); }
        return json(res, 200, karma.officeView(t.id));
      }
      if (!write) return json(res, 405, { error: 'Operazione non prevista.' });
      const body = await bodyOf(req);
      if (what === 'rent') {
        fields(body, ['unitId', 'tenantName', 'robot', 'rentKarma', 'idempotencyKey']);
        const r = karma.rent({ officeId: t.id, unitId: body.unitId, tenantName: body.tenantName, robot: body.robot, rentKarma: body.rentKarma,
          idempotencyKey: body.idempotencyKey, actor: role });
        notify(r.events);
        return json(res, r.replayed ? 200 : 201, { lease: r.lease, replayed: r.replayed, balance: karma.walletOf(t.id).balance });
      }
      fields(body, []);
      const r = karma.cancel({ officeId: t.id, leaseId });
      notify(r.events);
      return json(res, 200, { lease: r.lease, replayed: r.replayed });
    } catch (err) { return karmaFailed(res, err); }
  }

  async function adminKarma(req, res, url, what, leaseId) {
    const admin = adminOk(req);
    if (!admin.ok) { req.resume(); return json(res, admin.status, { error: admin.error }); }
    if (karmaAdmin(ipHash(req))) { req.resume(); return json(res, 429, TOO_MANY, { 'Retry-After': '60' }); }
    const m = req.method, n = k => { const v = url.searchParams.get(k); return v === null ? undefined : /^\d{1,15}$/.test(v) ? Number(v) : NaN; };
    try {
      if (what === 'grant' && m === 'POST') {
        const body = await bodyOf(req);
        fields(body, ['officeId', 'amount', 'idempotencyKey', 'note']);
        const r = karma.grant(body);
        return json(res, r.replayed ? 200 : 201, r);
      }
      req.resume();
      if (what === 'leases' && leaseId !== undefined && m === 'POST') {
        const r = karma.adminEnd(leaseId);
        notify(r.events);
        return json(res, 200, { lease: r.lease, refund: r.refund });
      }
      if (m !== 'GET' || leaseId !== undefined || what === 'grant') return json(res, 405, { error: 'Operazione non prevista.' });
      if (what === 'wallets') return json(res, 200, { currency: karma.currency, wallets: karma.wallets() });
      if (what === 'audit') return json(res, 200, { problems: karma.audit() });
      if (what === 'leases') return json(res, 200, { leases: karma.listLeases(url.searchParams.get('state')) });
      const walletId = n('wallet'), before = n('before'), limit = n('limit');
      if ([walletId, before, limit].some(v => Number.isNaN(v))) return json(res, 400, { error: 'Parametri non validi: wallet, before e limit sono numeri interi.' });
      return json(res, 200, { entries: karma.ledger({ walletId: walletId ?? null, before, limit }) });
    } catch (err) { return karmaFailed(res, err); }
  }

  const adminFailed = (res, err) => {
    if (err instanceof SettingsError) return json(res, err.status, { error: err.message });
    throw err;
  };
  const adminBody = req => readJson(req).catch(err => { throw new SettingsError(err.status === 413 ? 413 : 400, err.status === 413 ? 'Richiesta troppo grande.' : 'Il corpo della richiesta deve essere un oggetto JSON.'); });

  // POST /api/admin/login { password }, POST /api/admin/logout, GET /api/admin/me.
  async function adminAccess(req, res, what) {
    if (what === 'me') {
      req.resume();
      if (req.method !== 'GET') return json(res, 405, { error: 'Operazione non prevista.' });
      const admin = adminOk(req);
      return admin.ok ? json(res, 200, { admin: true, via: admin.via }) : json(res, admin.status, { error: admin.error });
    }
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { error: 'Operazione non prevista.' }); }
    if (what === 'logout') {
      req.resume();
      const key = cookieSession(req); if (key) adminSessions.delete(key);
      return json(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader('', 0) });
    }
    if (!cfg.adminPassword) { req.resume(); return json(res, 403, { error: 'L’accesso con password non è attivo su questo server: manca la password dell’amministratore (ADMIN_PASSWORD).' }); }
    if (loginBusy(ipHash(req)) || loginsBlocked()) { req.resume(); return json(res, 429, { error: 'Troppi tentativi: riprova tra un minuto.' }, { 'Retry-After': '60' }); }
    let body; try { body = await adminBody(req); } catch (err) { return adminFailed(res, err); }
    // Hashes have the same length whatever was typed, so the compare takes the same time.
    const password = typeof body.password === 'string' ? body.password.slice(0, 500) : '';
    if (!password || !same(hashToken('pw:' + password), hashToken('pw:' + cfg.adminPassword))) {
      wrongLogins.push(Date.now());
      log.log('[admin] accesso rifiutato: password errata');
      return json(res, 401, { error: 'Password non corretta.' });
    }
    const t = now(), token = newId(32);
    for (const [k, until] of adminSessions) if (until <= t) adminSessions.delete(k);
    if (adminSessions.size >= 200) adminSessions.delete(adminSessions.keys().next().value);   // the oldest login goes first
    adminSessions.set(hashToken('admin:' + token), t + ADMIN_SESSION_MS);
    return json(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(token, ADMIN_SESSION_MS / 1000) });
  }

  // What helps to choose a model, only when OpenRouter says it: dollars for a million tokens read and written, and
  // whether it can use tools and reason. A negative price is OpenRouter's way to say that it depends (openrouter/auto).
  function modelFacts({ pricing, supported_parameters: can }) {
    const price = v => { const n = typeof v === 'string' && v.trim() ? Number(v) : NaN; return n >= 0 && Number.isFinite(n) ? Number((n * 1e6).toFixed(4)) : undefined; };
    const usd_in = price(pricing?.prompt), usd_out = price(pricing?.completion);
    return { ...(usd_in !== undefined && usd_out !== undefined ? { usd_in, usd_out } : {}),
      ...(Array.isArray(can) ? { tools: can.includes('tools'), reasoning: can.includes('reasoning') } : {}) };
  }
  // OpenRouter's list of models, for the admin's model picker. Kept for an hour; when OpenRouter does not answer: [].
  let modelsCache = null;
  async function openRouterModels() {
    if (modelsCache && now() - modelsCache.at < HOUR) return modelsCache.list;
    try {
      const r = await fetchImpl(new URL('../models', cfg.openrouter.url).href, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      const list = (Array.isArray(data?.data) ? data.data : []).filter(x => isObject(x) && typeof x.id === 'string' && /^[\w.:/-]{3,100}$/.test(x.id))
        .slice(0, 3000).map(x => ({ id: x.id, name: typeof x.name === 'string' && x.name.trim() ? x.name.trim().slice(0, 120) : x.id, ...modelFacts(x) }));
      modelsCache = { at: now(), list };
      return list;
    } catch (err) { log.error('[admin] elenco dei modelli non disponibile:', err.message); return []; }
  }

  /** The names in an agent's list must exist: a wrong one would take a tool away without a word. */
  function knownNames(patch) {
    for (const [k, known, what] of [['tools', x => TOOL_NAMES.has(x), 'Lo strumento'], ['skills', x => !!skills.get(x), 'La skill']])
      if (Array.isArray(patch[k])) for (const x of patch[k]) if (!known(x)) throw new SettingsError(400, `${what} «${String(x).slice(0, 40)}» non esiste: ricarica la pagina e riprova.`);
    return patch;
  }

  // /api/admin/agents, /agents/<id>, /agents/<id>/reset, /tools, /skills, /skills/<id>, /models, /settings, /test-mail, /today.
  async function adminSetup(req, res, what, id, reset) {
    const admin = adminOk(req);
    if (!admin.ok) { req.resume(); return json(res, admin.status, { error: admin.error }); }
    if (adminBusy(ipHash(req))) { req.resume(); return json(res, 429, TOO_MANY, { 'Retry-After': '60' }); }
    const m = req.method, wrong = () => { req.resume(); return json(res, 405, { error: 'Operazione non prevista.' }); };
    try {
      if (what === 'agents') {
        if (id === undefined) return m === 'GET' ? json(res, 200, { agents: settings.agents() }) : wrong();
        if (reset) { if (m !== 'POST') return wrong(); req.resume(); return json(res, 200, { agent: settings.resetAgent(id) }); }
        if (m !== 'PUT') return wrong();
        if (!settings.agent(id)) { req.resume(); return json(res, 404, { error: 'Agente sconosciuto.' }); }
        return json(res, 200, { agent: settings.saveAgent(id, knownNames(await adminBody(req))) });
      }
      if (what === 'skills' && !reset) {
        if (id === undefined) return m === 'GET' ? json(res, 200, { skills: skills.list() }) : wrong();
        if (m === 'PUT') return json(res, 200, { skill: skills.save(id, await adminBody(req)) });
        if (m !== 'DELETE') return wrong();
        req.resume();
        const skill = skills.remove(id);                             // ours is back as we wrote it; null: the admin's is gone
        // Nobody keeps the name of a skill that is gone: a new one with the same name must not reach them by itself.
        if (!skill) for (const a of settings.agents()) if (a.skills?.includes(id)) settings.saveAgent(a.id, { skills: a.skills.filter(x => x !== id) });
        return json(res, 200, { skill });
      }
      if (id !== undefined) { req.resume(); return json(res, 404, { error: 'Non trovato.' }); }
      if (what === 'tools') return m === 'GET' ? json(res, 200, { tools: TOOL_LIST }) : wrong();
      if (what === 'today') return m === 'GET' ? json(res, 200, today.read()) : wrong();
      if (what === 'models') return m === 'GET' ? json(res, 200, { models: await openRouterModels() }) : wrong();
      if (what === 'settings') {
        if (m === 'GET') {
          // Only whether each service is set up, never a key.
          const status = { openrouter: !!cfg.openrouter.key, smtp: !!mailer.configured, stripe: !!cfg.stripe?.secretKey, stripeWebhook: !!cfg.stripe?.webhookSecret, whatsapp: whatsapp.configured };
          return json(res, 200, { settings: settings.all(), status, cost: usage.lastDays(30), messages: { failed: outbox.failures(30) } });
        }
        if (m !== 'PUT') return wrong();
        const wanted = await adminBody(req), before = settings.get('agents_paused'), saved = settings.setMany(wanted);
        if (before && !saved.agents_paused) pipeline.resumeAfterPause();   // in the background, one office after the other
        return json(res, 200, { settings: saved });
      }
      if (m !== 'POST') return wrong();
      const body = await adminBody(req);
      for (const k of Object.keys(body)) if (k !== 'to') throw new SettingsError(400, `Campo non previsto: ${k.slice(0, 30)}.`);
      const to = typeof body.to === 'string' && body.to.trim() ? body.to.trim() : cfg.adminEmail;
      if (!validEmail(to)) throw new SettingsError(400, 'Scrivi un indirizzo email valido per la mail di prova.');
      try {
        const r = await mailer.send({ to, subject: 'Office3D: mail di prova', text: 'Questa è una mail di prova dalla pagina di amministrazione di Office3D.\nSe la leggi, la posta funziona.' });
        return json(res, 200, { sent: !!r?.sent });
      } catch (err) {
        log.error('[mail] mail di prova non riuscita:', err.message);
        return json(res, 502, { sent: false, error: 'Invio non riuscito: controlla le impostazioni della posta.' });
      }
    } catch (err) { return adminFailed(res, err); }
  }

  const pipelineFailed = (res, err) => {
    if (err instanceof PipelineError) return json(res, err.status, { error: err.message });
    throw err;
  };
  // An empty body is "no body" (approve without edits); anything else must be a JSON object.
  async function pipelineBody(req) {
    let text; try { text = await readBody(req); } catch (err) { throw new PipelineError(err.status === 413 ? 413 : 400, 'Richiesta troppo grande.'); }
    if (!text.trim()) return undefined;
    let v; try { v = JSON.parse(text); } catch { v = null; }
    if (!isObject(v)) throw new PipelineError(400, 'Il corpo della richiesta deve essere un oggetto JSON.');
    return v;
  }

  const onlyField = (body, name) => { for (const k of Object.keys(body || {})) if (k !== name) throw new PipelineError(400, `Campo non previsto: ${k.slice(0, 30)}.`); };

  // /api/admin/sessions/<id>, .../retry, .../quote/approve, .../quote/revise, .../quote/redo, .../team-questions { questions }, .../documents/<n>, .../documents/<n>/save,
  // .../documents/<n>/approve, .../drafts/<id>, .../drafts/<id>/approve { title?, summary?, body? }, .../drafts/<id>/changes { comments }, .../questions/<id> { done }, .../aside { aside },
  // .../runs, .../runs/<n>.
  async function adminPipeline(req, res, id, what, n) {
    const admin = adminOk(req);
    if (!admin.ok) { req.resume(); return json(res, admin.status, { error: admin.error }); }
    if (adminBusy(ipHash(req))) { req.resume(); return json(res, 429, TOO_MANY, { 'Retry-After': '60' }); }
    const m = req.method, wrong = () => { req.resume(); return json(res, 405, { error: 'Operazione non prevista.' }); };
    if (!SESSION_ID.test(id) || !db.getSession(id)) { req.resume(); return json(res, 404, { error: 'Ufficio non trovato.' }); }
    try {
      if (!what || what === 'document' || what === 'draft') {
        if (m !== 'GET') return wrong();
        if (!what) return json(res, 200, pipeline.view(id));
        if (what === 'draft') { const d = pipeline.draft(id, n); return d ? json(res, 200, d) : json(res, 404, { error: 'Bozza non trovata.' }); }
        const d = pipeline.document(id, n);
        return d ? json(res, 200, d) : json(res, 404, { error: 'Documento non trovato.' });
      }
      if (what === 'runs' || what === 'run') {
        if (m !== 'GET') return wrong();
        if (what === 'runs') return json(res, 200, { runs: runLog.list(id) });
        const r = runLog.read(id, n);
        return r ? json(res, 200, r) : json(res, 404, { error: 'Questo lavoro non è nel registro di questo ufficio.' });
      }
      if (m !== 'POST') return wrong();
      if (what === 'retry') { req.resume(); pipeline.retry(id); return json(res, 200, { ok: true }); }
      if (what === 'quote/redo') { req.resume(); pipeline.redoQuote(id); return json(res, 200, { ok: true }); }
      const body = await pipelineBody(req);
      if (what === 'payments') {
        for (const k of Object.keys(body || {})) if (k !== 'kind') throw new PipelineError(400, `Campo non previsto: ${k.slice(0, 30)}.`);
        return json(res, 200, payments.markManual(id, body?.kind));
      }
      if (what === 'team-questions') {
        if (!isObject(body) || Object.keys(body).some(k => k !== 'questions')) throw new PipelineError(400, 'Manda solo { questions }.');
        return json(res, 200, await pipeline.sendTeamQuestions(id, body.questions));
      }
      if (what === 'question' || what === 'aside') {
        const key = what === 'aside' ? 'aside' : 'done';
        if (typeof body?.[key] !== 'boolean' || Object.keys(body).length !== 1) throw new PipelineError(400, `Manda solo { ${key} }: vero o falso.`);
        if (what === 'aside') db.setAside(id, body.aside ? now() : null); else pipeline.changeHandled(id, n, body.done);
        return json(res, 200, pipeline.view(id));
      }
      if (what === 'document/save') {
        if (body === undefined) throw new PipelineError(400, 'Manda il documento corretto: { title, body }.');
        return json(res, 200, pipeline.saveDocument(id, n, body));
      }
      if (what === 'draft/approve' || what === 'draft/changes') {
        if (what === 'draft/changes') onlyField(body, 'comments');
        return json(res, 200, await pipeline.decideDraft(id, n, { ...body, action: what.slice(6) }));
      }
      if (what === 'document/approve') return json(res, 200, pipeline.approveDocument(id, n, body));
      if (what === 'quote/revise' && body === undefined) throw new PipelineError(400, 'Manda la nuova versione: { voci, tempi, note }.');
      return json(res, 200, what === 'quote/approve' ? await pipeline.approveQuote(id, body) : await pipeline.reviseQuote(id, body));
    } catch (err) { return pipelineFailed(res, err); }
  }

  // /api/s/<id>/project, /documents/<n>, /quote/questions, /answers (to the team's questions), /drafts/<id>, /drafts/<id>/approve, /drafts/<id>/changes { comments },
  // /messages { to, text, draft? } (to one of the agents), /pay: the client's project tab, with the key of their link.
  async function clientProject(req, res, t, what, n) {
    const wrong = () => { req.resume(); return json(res, 405, { error: 'Operazione non prevista.' }); };
    try {
      if (what === 'quote/questions') {
        if (req.method !== 'POST') return wrong();
        if (questionsBusy(t.id)) { req.resume(); return json(res, 429, { error: 'Troppe domande di fila: aspetta un minuto e riprova.' }, { 'Retry-After': '60' }); }
        const body = await pipelineBody(req) || {};
        for (const k of Object.keys(body)) if (k !== 'text') throw new PipelineError(400, `Campo non previsto: ${k.slice(0, 30)}.`);
        return json(res, 201, await pipeline.ask(t.id, body.text));
      }
      if (what === 'answers') {
        if (req.method !== 'POST') return wrong();
        if (answersBusy(t.id)) { req.resume(); return json(res, 429, { error: 'Troppi invii di fila: aspetta un minuto e riprova.' }, { 'Retry-After': '60' }); }
        const body = await pipelineBody(req) || {};
        for (const k of Object.keys(body)) if (k !== 'answers') throw new PipelineError(400, `Campo non previsto: ${k.slice(0, 30)}.`);
        return json(res, 200, await pipeline.answerTeam(t.id, body.answers));
      }
      if (what === 'draft/approve' || what === 'draft/changes') {
        if (req.method !== 'POST') return wrong();
        if (draftBusy(t.id)) { req.resume(); return json(res, 429, { error: 'Troppi invii di fila: aspetta un minuto e riprova.' }, { 'Retry-After': '60' }); }
        const body = await pipelineBody(req);
        onlyField(body, what === 'draft/changes' ? 'comments' : '');
        return json(res, 200, what === 'draft/changes' ? pipeline.changeDraft(t.id, n, body?.comments) : pipeline.approveDraft(t.id, n));
      }
      if (what === 'messages') {
        if (req.method !== 'POST') return wrong();
        if (talkBusy(t.id)) { req.resume(); return json(res, 429, { error: 'Troppi messaggi di fila: aspetta un minuto e riprova.' }, { 'Retry-After': '60' }); }
        const body = await pipelineBody(req) || {};
        for (const k of Object.keys(body)) if (!['to', 'text', 'draft'].includes(k)) throw new PipelineError(400, `Campo non previsto: ${k.slice(0, 30)}.`);
        return json(res, 201, pipeline.talk(t.id, body));
      }
      if (what === 'pay') {
        if (req.method !== 'POST') return wrong();
        if (payBusy(t.id)) { req.resume(); return json(res, 429, { error: 'Troppe richieste di pagamento: aspetta un minuto e riprova.' }, { 'Retry-After': '60' }); }
        const body = await pipelineBody(req) || {};
        for (const k of Object.keys(body)) if (k !== 'kind') throw new PipelineError(400, `Campo non previsto: ${k.slice(0, 30)}.`);
        return json(res, 200, await payments.pay(t.id, body.kind));
      }
      if (req.method !== 'GET') return wrong();
      if (projectReads(t.id + '|' + ipHash(req))) return json(res, 429, TOO_MANY, { 'Retry-After': '60' });
      if (what === 'project') return json(res, 200, pipeline.publicView(t.id));
      if (what === 'draft') { const d = pipeline.draft(t.id, n, { client: true }); return d ? json(res, 200, d) : json(res, 404, { error: 'Bozza non trovata.' }); }
      const d = pipeline.publicDocument(t.id, n);                 // a draft answers like a number that does not exist
      return d ? json(res, 200, d) : json(res, 404, { error: 'Documento non trovato.' });
    } catch (err) { return pipelineFailed(res, err); }
  }

  // /api/s/<id>/whatsapp: the client's number for WhatsApp. GET what we have, PUT { phone, consent }, DELETE.
  async function clientPhone(req, res, t) {
    const answer = () => json(res, 200, { available: whatsapp.configured, ...clientContacts.view(t.id) }), m = req.method;
    if (!['GET', 'PUT', 'DELETE'].includes(m)) { req.resume(); return json(res, 405, { error: 'Operazione non prevista.' }); }
    if (m === 'GET' ? projectReads(t.id + '|' + ipHash(req)) : phoneBusy(t.id)) { req.resume(); return json(res, 429, TOO_MANY, { 'Retry-After': '60' }); }
    if (m === 'GET') return answer();
    if (m === 'DELETE') { req.resume(); clientContacts.remove(t.id); return answer(); }
    try {
      const body = await readJson(req).catch(err => { throw new ClientContactError(err.status === 413 ? 413 : 400, err.status === 413 ? 'Richiesta troppo grande.' : 'Il corpo della richiesta deve essere un oggetto JSON.'); });
      // A number we cannot use is a number we do not keep.
      if (!whatsapp.configured) throw new ClientContactError(503, 'Gli avvisi su WhatsApp non sono ancora attivi. Intanto ti scriviamo per email.');
      clientContacts.save(t.id, body);
      return answer();
    } catch (err) {
      if (err instanceof ClientContactError) return json(res, err.status, { error: err.message, ...(err.field ? { field: err.field } : {}) });
      throw err;
    }
  }

  async function hook(req, res, t) {
    const raw = await readJson(req);
    const agent = String(req.headers['x-office-agent'] || 'claude-code').toLowerCase();
    const payload = normalize(/^[a-z0-9-]{1,32}$/.test(agent) ? agent : 'claude-code', raw, req.headers['x-office-event']);
    if (payload && agent !== 'claude-code' && typeof raw.session_id === 'string') payload.session_id = raw.session_id;   // our ids stay as sent
    for (const k of Object.keys(raw)) if (k.startsWith('office_') || k === 't3_thread' || k === 'delegated_by' || k === 'agent_task') payload && (payload[k] ??= raw[k]);
    const member = req.headers['x-office-member']; if (payload && typeof member === 'string') payload.office_member ??= member;
    const event = payload && t.store.ingest(payload, agent, { t3Thread: req.headers['x-office-t3-thread'] });
    if (!event) return json(res, 400, { error: 'evento non valido' });
    tenants.save(t);
    tenants.broadcast(t, { type: 'event', event });
    return json(res, 200, { ok: true, type: event.type, status: event.session?.status || null });
  }

  const server = http.createServer((req, res) => handle(req, res).catch(err => {
    if (!err.status || err.status >= 500) log.error('[office] richiesta fallita:', err && err.message);
    if (!res.headersSent) res.writeHead(err.status || (err instanceof SyntaxError || err instanceof URIError ? 400 : 500));
    res.end();
  }));

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!addressedHere(req)) return deny(req, res, 403);
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (p === '/healthz') return json(res, 200, { ok: true });
    if (req.method === 'POST' && p === '/api/onboarding/chat') return onboardingChat(req, res);
    // What the page may say about Nina without asking the model. Never cached: it follows the admin's setting.
    if (req.method === 'GET' && p === '/api/onboarding/info') return infoBusy(ipHash(req)) ? json(res, 429, TOO_MANY, { 'Retry-After': '60' }) : json(res, 200, { personChecks: personChecks() });
    if (p === '/api/contact') return contact(req, res);
    if (req.method === 'GET' && p === '/api/team') return json(res, 200, { reception: team.reception, members: team.members.map(({ id, name, role, intro, color, look }) => ({ id, name, role, intro, color, look })) }, { 'Cache-Control': 'public, max-age=300' });

    // What we sell and for how much: the same prices the quotes use, without our hours.
    if (req.method === 'GET' && p === '/api/services') return infoBusy(ipHash(req)) ? json(res, 429, TOO_MANY, { 'Retry-After': '60' })
      : json(res, 200, { services: publicServices(settings.get('services')) }, { 'Cache-Control': 'public, max-age=60' });

    if (p === '/api/catalog') {
      if (req.method !== 'GET') return deny(req, res, 405);
      const city = url.searchParams.get('city') || 'milan';
      if (!/^[a-z]{2,30}$/.test(city)) return json(res, 400, { error: 'Città non valida.' });
      if (catalogBusy(ipHash(req))) return json(res, 429, { error: 'Troppe richieste: riprova tra un minuto.' }, { 'Retry-After': '60' });
      return json(res, 200, catalog.publicCatalog(city), { 'Cache-Control': 'public, max-age=60' });
    }

    const km = /^\/api\/s\/([^/]+)\/karma(?:\/(rent|leases\/(\d{1,9})\/cancel))?$/.exec(p);
    if (km) {
      const t = SESSION_ID.test(km[1]) ? tenants.get(km[1]) : null;
      // An X-Office-Token, when present, must be the orchestrator's: no falling back to the link.
      const orchHeader = req.headers['x-office-token'];
      const role = orchHeader !== undefined ? (orchOk(t, orchHeader) ? 'orchestrator' : null) : viewerOk(t, bearer(req)) ? 'visitor' : null;
      if (!role) { req.resume(); return json(res, 401, { error: 'Serve la chiave di questo ufficio.' }); }
      return officeKarma(req, res, t, role, km[2] && (km[2] === 'rent' ? 'rent' : 'cancel'), km[3] && Number(km[3]));
    }

    // The client's project tab: meeting, quote, questions and documents. Only with the key of the client's link.
    const cp = /^\/api\/s\/([^/]+)\/(project|documents\/(\d{1,4})|quote\/questions|answers|messages|pay|drafts\/(\d{1,9})(\/approve|\/changes)?)$/.exec(p);
    if (cp) {
      const t = SESSION_ID.test(cp[1]) ? tenants.get(cp[1]) : null;
      if (!viewerOk(t, bearer(req))) { req.resume(); return json(res, 401, { error: 'Serve la chiave di questo ufficio.' }); }
      return clientProject(req, res, t, cp[3] ? 'document' : cp[4] ? 'draft' + (cp[5] || '') : cp[2], Number(cp[3] || cp[4]));
    }

    // A client asks to talk to a person: with the key of their link, so the server knows who is writing.
    const co = /^\/api\/s\/([^/]+)\/contact$/.exec(p);
    if (co) {
      const t = SESSION_ID.test(co[1]) ? tenants.get(co[1]) : null;
      if (!viewerOk(t, bearer(req))) { req.resume(); return json(res, 401, { error: 'Serve la chiave di questo ufficio.' }); }
      return contact(req, res, t);
    }

    // The client's number for WhatsApp, only with the key of their link.
    const cw = /^\/api\/s\/([^/]+)\/whatsapp$/.exec(p);
    if (cw) {
      const t = SESSION_ID.test(cw[1]) ? tenants.get(cw[1]) : null;
      if (!viewerOk(t, bearer(req))) { req.resume(); return json(res, 401, { error: 'Serve la chiave di questo ufficio.' }); }
      return clientPhone(req, res, t);
    }

    // Meta's webhook for WhatsApp: the GET proves the address is ours with our own word, the POST carries a signature of
    // the raw body (server/whatsapp.js). Without the settings the address does not exist.
    if (p === '/api/whatsapp/webhook') {
      if (!whatsapp.configured) return deny(req, res, 404);
      if (req.method !== 'GET' && req.method !== 'POST') return deny(req, res, 405);
      if (metaBusy(ipHash(req))) { req.resume(); return json(res, 429, TOO_MANY, { 'Retry-After': '60' }); }
      if (req.method === 'GET') { const r = whatsappInbox.check(url.searchParams); res.writeHead(r.status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(r.text); }
      let rawBody;
      try { rawBody = await readRaw(req, MAX_META_BODY); } catch (err) { res.writeHead(err.status === 413 ? 413 : 400); return res.end(); }
      res.writeHead(whatsappInbox.receive(rawBody, req.headers['x-hub-signature-256'])); return res.end();
    }

    // Stripe's webhook: no token, the signature on the raw body is the access check (server/payments.js).
    // It is a server-to-server call, so it carries no Origin and passes addressedHere like the orchestrator's hook.
    if (p === '/api/stripe/webhook') {
      if (req.method !== 'POST') return deny(req, res, 405);
      if (webhookBusy(ipHash(req))) { req.resume(); return json(res, 429, TOO_MANY, { 'Retry-After': '60' }); }
      let rawBody;
      try { rawBody = await readRaw(req); } catch (err) { return json(res, err.status === 413 ? 413 : 400, { error: 'Richiesta non valida.' }); }
      const r = payments.webhook(rawBody, req.headers['stripe-signature']);
      return json(res, r.status, r.body);
    }

    // One client's office: /api/s/<id>/state for the page, /api/s/<id>/hook for the orchestrator.
    const m = /^\/api\/s\/([^/]+)\/(state|hook|auth)$/.exec(p);
    if (m) {
      const t = SESSION_ID.test(m[1]) ? tenants.get(m[1]) : null;
      if (m[2] === 'hook') {
        if (req.method !== 'POST') return deny(req, res, 405);
        if (!orchOk(t, req.headers['x-office-token'])) return deny(req, res, 401);
        return hook(req, res, t);
      }
      if (req.method !== 'GET') return deny(req, res, 405);
      if (!viewerOk(t, bearer(req))) return deny(req, res, 401);
      if (m[2] === 'auth') { res.writeHead(204); return res.end(); }
      return json(res, 200, snapshotOf(t));
    }

    // Admin: Karma wallets, ledger and leases.
    const ak = /^\/api\/admin\/karma\/(grant|wallets|ledger|leases|audit)(?:\/(\d{1,9})\/end)?$/.exec(p);
    if (ak) {
      if (ak[2] !== undefined && ak[1] !== 'leases') { req.resume(); return json(res, 404, { error: 'Non trovato.' }); }
      return adminKarma(req, res, url, ak[1], ak[2] === undefined ? undefined : Number(ak[2]));
    }

    // Admin: the catalogue of spaces to rent. Every refusal says in Italian what is wrong.
    const cm = /^\/api\/admin\/catalog\/(buildings|units)(?:\/([^/]+))?(\/status)?$/.exec(p);
    if (cm) {
      const admin = adminOk(req);
      if (!admin.ok) { req.resume(); return json(res, admin.status, { error: admin.error }); }
      const [, what, rawId, status] = cm, m = req.method;
      let id = rawId; try { id = rawId && decodeURIComponent(rawId); } catch { return json(res, 400, { error: 'Codice non valido.' }); }
      if (what === 'units' && id !== undefined) id = /^\d{1,9}$/.test(id) ? Number(id) : 0;
      const known = what === 'buildings' ? (id === undefined ? m === 'POST' : m === 'PUT' || m === 'DELETE') : id === undefined ? m === 'POST' : status ? m === 'POST' : m === 'PUT' || m === 'DELETE';
      if (!known) return json(res, 405, { error: 'Operazione non prevista.' });
      try {
        if (m === 'DELETE') req.resume();
        const body = m === 'DELETE' ? {} : await readJson(req).catch(err => { throw err instanceof CatalogError ? err : new CatalogError(err.status || 400, err.status === 413 ? 'Richiesta troppo grande.' : 'Il corpo della richiesta deve essere un oggetto JSON.'); });
        if (what === 'buildings') {
          if (m === 'POST') return json(res, 201, catalog.createBuilding(body));
          if (m === 'PUT') return json(res, 200, catalog.updateBuilding(id, body));
          catalog.deleteBuilding(id); return json(res, 200, { ok: true });
        }
        if (status) return json(res, 200, catalog.changeStatus(id, body));
        if (m === 'POST') return json(res, 201, catalog.createUnit(body));
        if (m === 'PUT') return json(res, 200, catalog.updateUnit(id, body));
        catalog.deleteUnit(id); return json(res, 200, { ok: true });
      } catch (err) {
        if (err instanceof CatalogError) return json(res, err.status, { error: err.message });
        throw err;
      }
    }

    // Admin: login of the /admin page, the agents and the settings (package A of the design).
    if (p === '/api/admin/login' || p === '/api/admin/logout' || p === '/api/admin/me') return adminAccess(req, res, p.slice(11));
    const aa = /^\/api\/admin\/(agents|tools|skills|models|settings|test-mail|today)(?:\/([^/]+)(\/reset)?)?$/.exec(p);
    if (aa) return adminSetup(req, res, aa[1], aa[2], !!aa[3]);

    // Admin: who asked to talk to a person.
    const ac = /^\/api\/admin\/contacts(?:\/(\d{1,9}))?$/.exec(p);
    if (ac) return adminContacts(req, res, ac[1] === undefined ? undefined : Number(ac[1]));

    // Admin: one office from the brief to the paid work (package B): the whole view, retry, quote and documents.
    const ap = /^\/api\/admin\/sessions\/([^/]+)(?:\/(retry|quote\/approve|quote\/revise|quote\/redo|team-questions|payments|aside|runs(?:\/(\d{1,12}))?|questions\/(\d{1,9})|documents\/(\d{1,4})(\/save|\/approve)?|drafts\/(\d{1,9})(\/approve|\/changes)?))?$/.exec(p);
    if (ap) return adminPipeline(req, res, ap[1], ap[3] ? 'run' : ap[4] ? 'question' : ap[5] ? 'document' + (ap[6] || '') : ap[7] ? 'draft' + (ap[8] || '') : ap[2], Number(ap[3] || ap[4] || ap[5] || ap[7]));

    // Admin: list and open offices, hand out a new orchestrator token or client link, change the stage.
    if (p.startsWith('/api/admin/')) {
      if (!adminOk(req).ok) return deny(req, res, 401);
      if (req.method === 'GET' && p === '/api/admin/sessions') return json(res, 200, { sessions: db.listSessions(200) });
      if (req.method === 'POST' && p === '/api/admin/sessions') {
        const body = await readJson(req), checked = checkBrief(body.brief);
        if (checked.error) return json(res, 400, { error: checked.error });
        const s = await openSession(checked.brief, { mail: body.mail !== false, meeting: body.meeting === true });   // an admin office has no meeting unless asked
        const orch = db.rotateOrch(s.id); const t = tenants.open.get(s.id); if (t) t.row = db.getSession(s.id);
        return json(res, 200, { ...s, orchestratorToken: orch, hook: `${cfg.publicUrl}/api/s/${s.id}/hook` });
      }
      const a = /^\/api\/admin\/sessions\/([^/]+)\/(orchestrator-token|viewer-link|stage)$/.exec(p);
      const row = a && SESSION_ID.test(a[1]) ? db.getSession(a[1]) : null;
      if (req.method !== 'POST' || !row) return deny(req, res, 404);
      if (a[2] === 'orchestrator-token') { const token = db.rotateOrch(row.id); const t = tenants.open.get(row.id); if (t) t.row = db.getSession(row.id); return json(res, 200, { token, hook: `${cfg.publicUrl}/api/s/${row.id}/hook` }); }
      if (a[2] === 'viewer-link') { const token = db.rotateViewer(row.id); const t = tenants.open.get(row.id); if (t) { t.row = db.getSession(row.id); for (const c of t.clients) c.close(4001, 'nuovo link'); } return json(res, 200, { url: sessionUrl(row.id, token) }); }
      const body = await readJson(req);
      if (typeof body.stage !== 'string' || !/^[a-z_-]{2,24}$/.test(body.stage)) return json(res, 400, { error: 'stage non valido' });
      db.setStage(row.id, body.stage); const t = tenants.open.get(row.id);
      if (t) { t.row = db.getSession(row.id); tenants.broadcast(t, { type: 'office', office: { id: t.id, brief: publicBrief(t.row) } }); }
      // Into `done`: the client gets the mail for the balance. In the background, so a slow mail server never holds the admin.
      payments.stageChanged(row.id, row.stage, body.stage).catch(err => log.error('[mail] invito al saldo non riuscito:', err.message));
      return json(res, 200, { ok: true });
    }
    if (p.startsWith('/api/')) return deny(req, res, 404);
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(req, res, 405);

    if (p.startsWith('/vendor/')) {
      const vendor = /^\/vendor\/three-([^/]+)\/([^/]+)$/.exec(p);
      return vendor && vendor[1] === THREE_VERSION && VENDOR_FILES.has(vendor[2])
        ? sendFile(req, res, path.join(THREE_BUILD, vendor[2]), { 'Cache-Control': 'public, max-age=31536000, immutable' })
        : deny(req, res, 404);
    }
    if (p === '/admin' || p === '/admin/') return sendFile(req, res, path.join(WEB, 'admin.html'));
    if (p === '/' || p === '/index.html' || /^\/s\/[A-Za-z0-9_-]{16,40}\/?$/.test(p)) {
      const gpu = url.searchParams.get('gpu');
      if (gpu === 'webgpu' || gpu === 'webgl2') {
        return sendFile(req, res, path.join(WEB, 'index.html'), {}, html =>
          html.replace('src="js/three-global.js"', 'src="/js/three-gpu-eval.js"'));
      }
      return sendFile(req, res, path.join(WEB, 'index.html'));
    }
    const file = path.resolve(WEB, decodeURIComponent(p).replace(/^\/+/, ''));
    if (!file.startsWith(WEB + path.sep) || path.basename(file).startsWith('.')) return deny(req, res, 403);
    return sendFile(req, res, file);
  }

  // /s/<id>/ws: the client's page, holding its link's key, watches its office live.
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_MESSAGE, handleProtocols: protocols => protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false });
  server.on('upgrade', (req, socket, head) => {
    const m = /^\/s\/([A-Za-z0-9_-]{16,40})\/ws$/.exec(new URL(req.url, 'http://localhost').pathname);
    const t = m && addressedHere(req) ? tenants.get(m[1]) : null;
    if (!t || !viewerOk(t, wsToken(req))) { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => {
      ws.isAlive = true; t.clients.add(ws); t.lastSeen = Date.now();
      ws.on('pong', () => { ws.isAlive = true; });
      ws.on('error', () => ws.terminate());
      ws.on('close', () => { t.clients.delete(ws); t.lastSeen = Date.now(); });
      ws.on('message', () => {});                                  // presence and the like: nothing to do in a hosted office
      ws.send(JSON.stringify({ type: 'snapshot', ...snapshotOf(t) }));
    });
  });
  // Keep connections alive through nginx and Cloudflare, and drop the dead ones.
  const ping = setInterval(() => {
    for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; try { ws.ping(); } catch (_) {} }
    tenants.sweep(undefined, pipeline.busy);
  }, 30_000);
  ping.unref();
  renewLeases();
  const renewal = setInterval(renewLeases, cfg.karma.renewMinutes * 60_000);
  renewal.unref();
  outbox.start();

  return {
    server, tenants, openSession, karma, renewLeases, settings, skills, llm, adminOk, pipeline, stripe, payments, outbox, clientContacts,
    async close() { clearInterval(ping); clearInterval(renewal); tenants.flush(); for (const ws of wss.clients) ws.terminate(); await Promise.all([outbox.stop(), new Promise(r => server.close(() => r()))]); },
  };
}
