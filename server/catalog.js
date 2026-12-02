import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The catalogue of spaces to rent: buildings and their units. Every rule lives here, and the database repeats the
// ones it can (CHECKs, foreign key, triggers), so no other code path can store something these rules refuse.
// The tenant's avatar is a robot body of the office: web/js/characters.js lists the same names (a test compares them).
export const ROBOT_MODELS = ['round', 'tall', 'compact', 'orbita', 'prisma', 'modulo'];
export const KINDS = ['ufficio', 'negozio'];
export const STATUSES = ['libero', 'riservato', 'affittato'];
// from -> allowed next states
export const FLOW = { libero: ['riservato'], riservato: ['libero', 'affittato'], affittato: ['libero'] };
export const BUILDING_ID = /^[a-z0-9]+:[A-Za-z0-9_-]{1,40}$/;
const CITY = /^[a-z]{2,30}$/;
const MAX_BUILDINGS = 200, MAX_UNITS = 2000, MAX_FLOORS = 200, MAX_AREA = 100000, MAX_PRICE = 1_000_000_000;
// Rent in Karma per period, per m², by kind, when a listing does not set one. Rounded to the nearest 10, at least 10.
export const KARMA_PER_M2 = { negozio: 6, ufficio: 4 };
export const rentKarmaFor = (kind, areaM2) => Math.max(10, Math.round(areaM2 * KARMA_PER_M2[kind] / 10) * 10);
const MAX_RENT = 1_000_000;
// The tables and triggers are in server/schema.js.

export class CatalogError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = m => new CatalogError(400, m), conflict = m => new CatalogError(409, m);

const text = (v, max, what) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw bad(`${what}: scrivi un valore.`);
  if (s.length > max) throw bad(`${what}: massimo ${max} caratteri.`);
  if (/[\u0000-\u001f\u007f]/.test(s)) throw bad(`${what}: ci sono caratteri non ammessi.`);
  return s;
};
const whole = (v, min, max, what) => {
  if (!Number.isSafeInteger(v) || v < min || v > max) throw bad(`${what}: serve un numero intero tra ${min} e ${max}.`);
  return v;
};
const only = (body, allowed) => { for (const k of Object.keys(body)) if (!allowed.includes(k)) throw bad(`Campo non previsto: ${k.slice(0, 30)}.`); };
const buildingId = v => { if (typeof v !== 'string' || !BUILDING_ID.test(v)) throw bad('Codice edificio non valido: usa lettere minuscole e numeri, i due punti, poi lettere, numeri, trattino o trattino basso (esempio osm:w123456).'); return v; };
const avatar = v => { if (!ROBOT_MODELS.includes(v)) throw bad(`Avatar non valido: scegli uno tra ${ROBOT_MODELS.join(', ')}.`); return v; };

const LEASED = 'L’unità ha un contratto d’affitto in corso: chiudi prima il contratto (la parte di affitto non goduta torna all’inquilino).';
const rentOf = (v, kind, area) => v === undefined || v === null ? rentKarmaFor(kind, area) : whole(v, 1, MAX_RENT, 'Affitto in Karma');
const priceOf = v => v === undefined || v === null ? null : whole(v, 1, MAX_PRICE, 'Prezzo mensile in centesimi');

/** @param {object} [o] @param {number} [o.periodDays] the rent period shown with the Karma prices */
export function createCatalog(raw, { periodDays = 30 } = {}) {
  const q = {
    building: raw.prepare('SELECT * FROM buildings WHERE id = ?'),
    nBuildings: raw.prepare('SELECT COUNT(*) AS n FROM buildings'),
    nUnits: raw.prepare('SELECT COUNT(*) AS n FROM units'),
    insB: raw.prepare('INSERT INTO buildings (id, city, name, address, floors) VALUES (?, ?, ?, ?, ?)'),
    updB: raw.prepare('UPDATE buildings SET name = ?, address = ?, floors = ? WHERE id = ?'),
    delB: raw.prepare('DELETE FROM buildings WHERE id = ?'),
    unitsOf: raw.prepare('SELECT COUNT(*) AS n FROM units WHERE building_id = ?'),
    unit: raw.prepare('SELECT * FROM units WHERE id = ?'),
    insU: raw.prepare('INSERT INTO units (building_id, floor, label, kind, area_m2, price_cents, rent_karma, status, tenant_name, tenant_avatar, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    updU: raw.prepare('UPDATE units SET floor = ?, label = ?, kind = ?, area_m2 = ?, price_cents = ?, rent_karma = ?, updated_at = ? WHERE id = ?'),
    delU: raw.prepare('DELETE FROM units WHERE id = ?'),
    // The expected state is part of the WHERE: of two admins racing for one unit, only one UPDATE matches.
    setStatus: raw.prepare('UPDATE units SET status = ?, tenant_name = ?, tenant_avatar = ?, updated_at = ? WHERE id = ? AND status = ?'),
    buildingsIn: raw.prepare('SELECT * FROM buildings WHERE city = ? ORDER BY name, id'),
    unitsIn: raw.prepare('SELECT u.* FROM units u JOIN buildings b ON b.id = u.building_id WHERE b.city = ? ORDER BY u.floor, u.label'),
  };
  const getBuilding = id => q.building.get(id) || (() => { throw new CatalogError(404, 'Edificio non trovato.'); })();
  const getUnit = id => { const u = Number.isSafeInteger(id) ? q.unit.get(id) : null; if (!u) throw new CatalogError(404, 'Unità non trovata.'); return u; };
  // The database has the last word: a constraint that the checks above missed still ends as a clean refusal.
  const guard = fn => { try { return fn(); } catch (err) {
    if (err instanceof CatalogError) throw err;
    if (/UNIQUE/.test(err.message)) throw conflict('Esiste già un elemento con questo codice o nome.');
    if (/floor out of range|units above/.test(err.message)) throw bad('Il piano non è compreso nell’edificio.');
    if (/lease: unit is leased/.test(err.message)) throw conflict(LEASED);
    if (/CONSTRAINT|constraint|status change/.test(err.message)) throw bad('I dati non rispettano le regole del catalogo.');
    throw err;
  } };
  // The Karma rent leads; the euro price (in cents, may be null) stays for a later phase.
  const pub = u => ({ id: u.id, floor: u.floor, label: u.label, kind: u.kind, areaM2: u.area_m2, rentKarma: u.rent_karma, priceCents: u.price_cents, status: u.status,
    ...(u.status === 'affittato' ? { tenant: { name: u.tenant_name, avatar: u.tenant_avatar } } : {}) });
  const full = u => ({ ...pub(u), buildingId: u.building_id, leaseId: u.lease_id, updatedAt: u.updated_at });

  const api = {
    // What lobby visitors see: nothing but these fields, whatever the row holds.
    publicCatalog(city) {
      const units = new Map();
      for (const u of q.unitsIn.all(city)) { if (!units.has(u.building_id)) units.set(u.building_id, []); units.get(u.building_id).push(pub(u)); }
      return { city, currency: 'Karma', rentPeriodDays: periodDays, buildings: q.buildingsIn.all(city).map(b => ({ id: b.id, city: b.city, name: b.name, address: b.address, floors: b.floors, units: units.get(b.id) || [] })) };
    },
    createBuilding(body) {
      only(body, ['id', 'city', 'name', 'address', 'floors']);
      const id = buildingId(body.id);
      if (typeof body.city !== 'string' || !CITY.test(body.city)) throw bad('Città non valida: usa solo lettere minuscole (esempio milan).');
      const v = [id, body.city, text(body.name, 80, 'Nome'), text(body.address, 120, 'Indirizzo'), whole(body.floors, 1, MAX_FLOORS, 'Piani')];
      if (q.building.get(id)) throw conflict('Esiste già un edificio con questo codice.');
      if (q.nBuildings.get().n >= MAX_BUILDINGS) throw conflict('Troppi edifici nel catalogo.');
      guard(() => q.insB.run(...v));
      return q.building.get(id);
    },
    updateBuilding(id, body) {
      only(body, ['name', 'address', 'floors']);
      const b = getBuilding(buildingId(id));
      const name = 'name' in body ? text(body.name, 80, 'Nome') : b.name, address = 'address' in body ? text(body.address, 120, 'Indirizzo') : b.address;
      const floors = 'floors' in body ? whole(body.floors, 1, MAX_FLOORS, 'Piani') : b.floors;
      guard(() => q.updB.run(name, address, floors, b.id));
      return q.building.get(b.id);
    },
    deleteBuilding(id) {
      const b = getBuilding(buildingId(id));
      if (q.unitsOf.get(b.id).n) throw conflict('L’edificio ha ancora delle unità: eliminale prima.');
      guard(() => q.delB.run(b.id));
    },
    createUnit(body) {
      only(body, ['buildingId', 'floor', 'label', 'kind', 'areaM2', 'rentKarma', 'priceCents']);
      const b = getBuilding(buildingId(body.buildingId));
      const floor = whole(body.floor, 0, b.floors - 1, `Piano (da 0 a ${b.floors - 1})`), label = text(body.label, 30, 'Etichetta');
      if (!KINDS.includes(body.kind)) throw bad('Tipo non valido: scegli ufficio o negozio.');
      const area = whole(body.areaM2, 1, MAX_AREA, 'Superficie in m²'), rent = rentOf(body.rentKarma, body.kind, area), price = priceOf(body.priceCents);
      if (raw.prepare('SELECT 1 FROM units WHERE building_id = ? AND label = ?').get(b.id, label)) throw conflict('In questo edificio esiste già un’unità con questa etichetta.');
      if (q.nUnits.get().n >= MAX_UNITS) throw conflict('Troppe unità nel catalogo.');
      const r = guard(() => q.insU.run(b.id, floor, label, body.kind, area, price, rent, 'libero', null, null, Date.now()));
      return full(q.unit.get(Number(r.lastInsertRowid)));
    },
    updateUnit(id, body) {
      // A leased unit can change its description; its lease keeps the rent it was signed at. rentKarma: null computes it again.
      only(body, ['floor', 'label', 'kind', 'areaM2', 'rentKarma', 'priceCents']);
      const u = getUnit(id), b = getBuilding(u.building_id);
      const floor = 'floor' in body ? whole(body.floor, 0, b.floors - 1, `Piano (da 0 a ${b.floors - 1})`) : u.floor;
      const label = 'label' in body ? text(body.label, 30, 'Etichetta') : u.label;
      if ('kind' in body && !KINDS.includes(body.kind)) throw bad('Tipo non valido: scegli ufficio o negozio.');
      const area = 'areaM2' in body ? whole(body.areaM2, 1, MAX_AREA, 'Superficie in m²') : u.area_m2;
      const price = 'priceCents' in body ? priceOf(body.priceCents) : u.price_cents, kind = body.kind || u.kind;
      const rent = 'rentKarma' in body ? rentOf(body.rentKarma, kind, area) : u.rent_karma;
      guard(() => q.updU.run(floor, label, kind, area, price, rent, Date.now(), u.id));
      return full(q.unit.get(u.id));
    },
    deleteUnit(id) { const u = getUnit(id); if (u.lease_id !== null) throw conflict(LEASED); guard(() => q.delU.run(u.id)); },
    // `from` is the state the admin saw. If the unit has moved on, nothing changes and the answer is a conflict.
    changeStatus(id, body) {
      only(body, ['from', 'to', 'tenantName', 'tenantAvatar']);
      const u = getUnit(id);
      if (!STATUSES.includes(body.from) || !STATUSES.includes(body.to)) throw bad('Stato non valido: libero, riservato o affittato.');
      if (!FLOW[body.from].includes(body.to)) throw bad(`Cambio non consentito: da ${body.from} a ${body.to}.`);
      let name = null, av = null;
      if (body.to === 'affittato') { name = text(body.tenantName, 60, 'Nome dell’inquilino'); av = avatar(body.tenantAvatar); }
      else if (body.tenantName !== undefined || body.tenantAvatar !== undefined) throw bad('Nome e avatar dell’inquilino servono solo per affittare.');
      if (u.lease_id !== null) throw conflict(LEASED);                        // a lease ends only through its own route
      if (u.status !== body.from || guard(() => q.setStatus.run(body.to, name, av, Date.now(), u.id, body.from)).changes === 0)
        throw conflict(`L’unità non è più ${body.from}: ricarica e riprova. Non è stato cambiato nulla.`);
      return full(q.unit.get(u.id));
    },
  };
  return api;
}

// Demo listing: server/demo-catalog.json (format in docs/features.md). Today: five real buildings of the Milan pilot
// tiles (web/cities/milan/tile-*.json), well in view from the lobby camera; names, addresses and units are made up.
// `floors` is the count the city draws (cityBuildings.info(id).levels). The seed runs only on an empty catalogue, so a
// database seeded with the older placeholder ids (demo:milan-1 ...) keeps them: empty it to get these.
export const DEMO_FILE = fileURLToPath(new URL('./demo-catalog.json', import.meta.url));
const DEMO_UNIT_KEYS = ['floor', 'code', 'kind', 'sqm', 'status', 'tenant', 'robot', 'rentKarma', 'priceCents'];

/** Reads and checks a demo listing. Every mistake is reported with where it is, and nothing is half loaded. */
export function readDemo(file = DEMO_FILE) {
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { throw new Error(`${path.basename(file)}: non si legge come JSON (${err.message}).`); }
  const fail = (where, m) => { throw new Error(`${path.basename(file)}: ${where}: ${m}`); };
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('radice', 'serve un oggetto { "city", "buildings" }.');
  for (const k of Object.keys(data)) if (!['city', 'buildings'].includes(k)) fail('radice', `campo non previsto "${k}".`);
  if (typeof data.city !== 'string' || !CITY.test(data.city)) fail('city', 'solo lettere minuscole, per esempio "milan".');
  if (!Array.isArray(data.buildings) || !data.buildings.length) fail('buildings', 'serve un elenco con almeno un edificio.');
  data.buildings.forEach((b, i) => {
    const where = `edificio ${i + 1}${b && typeof b.id === 'string' ? ` (${b.id})` : ''}`;
    if (!b || typeof b !== 'object' || Array.isArray(b)) fail(where, 'serve un oggetto.');
    for (const k of Object.keys(b)) if (!['id', 'name', 'address', 'floors', 'units'].includes(k)) fail(where, `campo non previsto "${k}".`);
    if (!Array.isArray(b.units)) fail(where, '"units" deve essere un elenco.');
    b.units.forEach((u, j) => {
      const at = `${where}, unità ${j + 1}${u && typeof u.code === 'string' ? ` (${u.code})` : ''}`;
      if (!u || typeof u !== 'object' || Array.isArray(u)) fail(at, 'serve un oggetto.');
      for (const k of Object.keys(u)) if (!DEMO_UNIT_KEYS.includes(k)) fail(at, `campo non previsto "${k}".`);
      if (!STATUSES.includes(u.status)) fail(at, `"status" deve essere ${STATUSES.join(', ')}.`);
      const rented = u.status === 'affittato';
      if (rented !== (u.tenant !== null && u.tenant !== undefined)) fail(at, '"tenant" serve solo, e sempre, per le unità affittate.');
      if (rented !== (u.robot !== null && u.robot !== undefined)) fail(at, '"robot" serve solo, e sempre, per le unità affittate.');
      if (u.rentKarma !== null && u.rentKarma !== undefined && (!Number.isSafeInteger(u.rentKarma) || u.rentKarma < 1)) fail(at, '"rentKarma" è un numero intero positivo, oppure null per calcolarlo.');
    });
  });
  return data;
}

/** Fills the catalogue with the demo listing, but only when `enabled` and the catalogue is empty. Returns how many buildings it added. */
export function seedDemo(raw, enabled, file = DEMO_FILE) {
  if (!enabled || raw.prepare('SELECT (SELECT COUNT(*) FROM buildings) + (SELECT COUNT(*) FROM units) AS n').get().n) return 0;
  const data = readDemo(file), cat = createCatalog(raw);
  raw.exec('BEGIN IMMEDIATE');
  try {
    data.buildings.forEach((b, i) => {
      const where = `${path.basename(file)}: edificio ${i + 1} (${b.id})`;
      try { cat.createBuilding({ id: b.id, city: data.city, name: b.name, address: b.address, floors: b.floors }); }
      catch (err) { throw new Error(`${where}: ${err.message}`); }
      for (const u of b.units) try {
        const made = cat.createUnit({ buildingId: b.id, floor: u.floor, label: u.code, kind: u.kind, areaM2: u.sqm, rentKarma: u.rentKarma ?? null, priceCents: u.priceCents ?? null });
        if (u.status !== 'libero') cat.changeStatus(made.id, { from: 'libero', to: 'riservato' });
        if (u.status === 'affittato') cat.changeStatus(made.id, { from: 'riservato', to: 'affittato', tenantName: u.tenant, tenantAvatar: u.robot });
      } catch (err) { throw new Error(`${where}, unità ${u.code}: ${err.message}`); }
    });
    raw.exec('COMMIT');
  } catch (err) { raw.exec('ROLLBACK'); throw err; }
  return data.buildings.length;
}
