#!/usr/bin/env node
// Office3D listing helper: checks a listing file (the format of server/demo-catalog.json) and sends it to a running
// server through the admin API. Node 22.13 or newer, no dependencies.
//
//   node listing.mjs check <file> [--repo <dir>]
//   node listing.mjs push <file> --url <base> [--dry-run] [--repo <dir>]
//
// check  Uses the repository's own code: readDemo() from server/catalog.js, then a trial load of the whole file into
//        an empty in-memory database with seedDemo(). So it applies exactly the rules of the server (format, floors,
//        labels, kinds, sizes, rents, status and tenant). It needs the Office3D repository: it looks in --repo, in the
//        current folder and its parents, and in the parents of this script. Without the repository it stops (exit 2)
//        and checks nothing, because the rules live only in the server code.
// push   Creates the buildings and the units with POST /api/admin/catalog/buildings and /units, then sets the status
//        of the units that are not "libero" (libero -> riservato -> affittato). The admin token comes only from the
//        ADMIN_TOKEN environment variable and is never printed. A building or unit that already exists (same building
//        id; same label in that building) is reported and skipped, so a second run adds nothing. The first error stops
//        the run and prints the server's message. Inside the repository it runs `check` first.
// --dry-run  Prints every request it would send, with the body. It sends nothing and needs no token.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function findRepo(start) {
  const isRepo = dir => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name === 'office3d' && fs.existsSync(path.join(dir, 'server', 'catalog.js')); }
    catch { return false; }
  };
  for (const from of start) {
    if (!from) continue;
    for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
      if (isRepo(dir)) return dir;
      if (path.dirname(dir) === dir) break;
    }
  }
  return null;
}

/** Checks a listing with the server's own rules. Returns the parsed listing; throws an Error with the reason. */
export async function checkListing(file, repo) {
  const { readDemo, seedDemo } = await import(pathToFileURL(path.join(repo, 'server', 'catalog.js')).href);
  const { openDb } = await import(pathToFileURL(path.join(repo, 'server', 'db.js')).href);
  const data = readDemo(file);                                   // the format, with where each mistake is
  const db = openDb(':memory:');
  try { seedDemo(db.raw, true, file); }                          // every catalogue rule, on an empty database
  finally { db.close(); }
  return data;
}

const unitBody = (buildingId, u) => ({ buildingId, floor: u.floor, label: u.code, kind: u.kind, areaM2: u.sqm,
  ...(u.rentKarma != null ? { rentKarma: u.rentKarma } : {}), ...(u.priceCents != null ? { priceCents: u.priceCents } : {}) });
const statusSteps = u => u.status === 'libero' ? [] : u.status === 'riservato' ? [{ from: 'libero', to: 'riservato' }]
  : [{ from: 'libero', to: 'riservato' }, { from: 'riservato', to: 'affittato', tenantName: u.tenant, tenantAvatar: u.robot }];

/**
 * Sends a listing to a server. `send(method, path, body)` returns { status, body }. Returns the counts.
 * Stops at the first answer that is not 2xx, with an Error that carries the server's message.
 * A dry run still reads the public catalogue (a GET without a token, it changes nothing), so it shows what a real
 * run would skip. If that read fails, it says so and lists every request.
 */
export async function pushListing(data, { send, log = console.log, dryRun = false }) {
  const done = { buildings: 0, units: 0, skipped: 0 };
  const call = async (method, p, body) => {
    if (dryRun) { log(`${method} ${p}${body === undefined ? '' : ' ' + JSON.stringify(body)}`); return { status: 0, body: null }; }
    const r = await send(method, p, body);
    if (r.status < 200 || r.status > 299) throw new Error(`Errore ${r.status} su ${method} ${p}: ${r.body && r.body.error ? r.body.error : 'risposta senza messaggio'}`);
    return r;
  };
  // What is there already: the public catalogue of the city lists every building and unit, with its label and status.
  const have = new Map(), list = `/api/catalog?city=${encodeURIComponent(data.city)}`;
  let seen = null;
  if (!dryRun) seen = (await call('GET', list)).body;
  else {
    try { const r = await send('GET', list); if (r.status === 200 && r.body && Array.isArray(r.body.buildings)) seen = r.body; } catch (_) { /* no server: list everything */ }
    if (!seen) log('Catalogo del server non letto: elenco tutte le richieste, anche per ciò che forse esiste già.');
  }
  if (seen) for (const b of seen.buildings) have.set(b.id, { b, units: new Map(b.units.map(u => [u.label, u])) });
  for (const b of data.buildings) {
    let known = have.get(b.id);
    if (known) {
      const diff = ['name', 'address', 'floors'].filter(k => known.b[k] !== b[k]);
      log(`edificio ${b.id}: esiste già, saltato${diff.length ? ` (diverso nel file: ${diff.join(', ')}; non cambiato)` : ''}`);
      done.skipped++;
    } else {
      await call('POST', '/api/admin/catalog/buildings', { id: b.id, city: data.city, name: b.name, address: b.address, floors: b.floors });
      if (!dryRun) log(`edificio ${b.id}: creato`);
      done.buildings++;
      known = { b, units: new Map() };
    }
    for (const u of b.units) {
      const old = known.units.get(u.code);
      if (old) {
        log(`  unità ${u.code}: esiste già (id ${old.id}, ${old.status}), saltata${old.status !== u.status ? `; nel file è ${u.status}: non cambiata` : ''}`);
        done.skipped++; continue;
      }
      const made = await call('POST', '/api/admin/catalog/units', unitBody(b.id, u));
      const id = dryRun ? '<id>' : made.body.id;
      for (const step of statusSteps(u)) await call('POST', `/api/admin/catalog/units/${id}/status`, step);
      if (!dryRun) log(`  unità ${u.code}: creata (id ${id}, ${u.status}, ${made.body.rentKarma} Karma)`);
      done.units++;
    }
  }
  return done;
}

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--url' || a === '--repo') out[a.slice(2)] = argv[++i];
    else out._.push(a);
  }
  return out;
}

async function main() {
  const o = args(process.argv.slice(2)), [cmd, file] = o._;
  const usage = 'Uso: node listing.mjs check <file> [--repo <dir>]\n     node listing.mjs push <file> --url <base> [--dry-run] [--repo <dir>]';
  if (!['check', 'push'].includes(cmd) || !file) { console.error(usage); return 2; }
  const repo = findRepo([o.repo, process.cwd(), HERE]);
  if (o.repo && repo !== path.resolve(o.repo)) { console.error(`--repo ${o.repo}: non è il repository Office3D.`); return 2; }
  let data;
  if (repo) {
    try { data = await checkListing(path.resolve(file), repo); }
    catch (err) { console.error(`Il file non va bene: ${err.message}`); return 1; }
    const units = data.buildings.reduce((n, b) => n + b.units.length, 0);
    console.log(`OK: ${data.buildings.length} edifici e ${units} unità rispettano le regole del server (${repo}).`);
  } else if (cmd === 'check') {
    console.error('Repository Office3D non trovato: lancia il comando dentro il repository o usa --repo <dir>. Senza il codice del server non controllo nulla.');
    return 2;
  } else {
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { console.error(`Il file non si legge come JSON: ${err.message}`); return 1; }
    console.log('Repository Office3D non trovato: nessun controllo locale. Controlla il server, e si ferma al primo errore.');
  }
  if (cmd === 'check') return 0;

  if (!o.url || !/^https?:\/\/[^/]+$/.test(o.url.replace(/\/+$/, ''))) { console.error('Serve --url con l’indirizzo del server, per esempio --url http://127.0.0.1:3047'); return 2; }
  const base = o.url.replace(/\/+$/, ''), token = process.env.ADMIN_TOKEN || '';
  if (!o.dryRun && !token) { console.error('Manca ADMIN_TOKEN nell’ambiente. Non scriverlo nel comando né in un file.'); return 2; }
  const send = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  try {
    const n = await pushListing(data, { send, dryRun: !!o.dryRun });
    console.log(o.dryRun ? 'Prova: nessuna richiesta inviata.' : `Fatto: ${n.buildings} edifici e ${n.units} unità creati, ${n.skipped} già presenti.`);
    return 0;
  } catch (err) { console.error(err.message); return 1; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then(code => { process.exitCode = code; });
