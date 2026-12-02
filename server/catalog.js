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
const list = a => a.map(x => `'${x}'`).join(',');

export const CATALOG_SCHEMA = `
  CREATE TABLE IF NOT EXISTS buildings (
    id TEXT PRIMARY KEY CHECK (id GLOB '[a-z0-9]*:?*' AND id NOT GLOB '*[^a-zA-Z0-9:_-]*' AND length(id) <= 81),
    city TEXT NOT NULL CHECK (length(city) BETWEEN 2 AND 30),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    address TEXT NOT NULL CHECK (length(address) BETWEEN 1 AND 120),
    floors INTEGER NOT NULL CHECK (floors BETWEEN 1 AND ${MAX_FLOORS})
  );
  CREATE TABLE IF NOT EXISTS units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    building_id TEXT NOT NULL REFERENCES buildings(id),
    floor INTEGER NOT NULL CHECK (floor >= 0),
    label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 30),
    kind TEXT NOT NULL CHECK (kind IN (${list(KINDS)})),
    area_m2 INTEGER NOT NULL CHECK (area_m2 > 0),
    price_cents INTEGER NOT NULL CHECK (price_cents > 0),
    status TEXT NOT NULL DEFAULT 'libero' CHECK (status IN (${list(STATUSES)})),
    tenant_name TEXT CHECK (tenant_name IS NULL OR length(tenant_name) BETWEEN 1 AND 60),
    tenant_avatar TEXT CHECK (tenant_avatar IS NULL OR tenant_avatar IN (${list(ROBOT_MODELS)})),
    updated_at INTEGER NOT NULL,
    UNIQUE (building_id, label),
    CHECK ((status = 'affittato') = (tenant_name IS NOT NULL AND tenant_avatar IS NOT NULL)),
    CHECK ((tenant_name IS NULL) = (tenant_avatar IS NULL))
  );
  CREATE TRIGGER IF NOT EXISTS units_floor_ins BEFORE INSERT ON units
    WHEN NEW.floor >= (SELECT floors FROM buildings WHERE id = NEW.building_id)
    BEGIN SELECT RAISE(ABORT, 'floor out of range'); END;
  CREATE TRIGGER IF NOT EXISTS units_floor_upd BEFORE UPDATE OF floor, building_id ON units
    WHEN NEW.floor >= (SELECT floors FROM buildings WHERE id = NEW.building_id)
    BEGIN SELECT RAISE(ABORT, 'floor out of range'); END;
  CREATE TRIGGER IF NOT EXISTS buildings_floors_upd BEFORE UPDATE OF floors ON buildings
    WHEN EXISTS (SELECT 1 FROM units WHERE building_id = OLD.id AND floor >= NEW.floors)
    BEGIN SELECT RAISE(ABORT, 'units above the new top floor'); END;
  CREATE TRIGGER IF NOT EXISTS units_status_flow BEFORE UPDATE OF status ON units
    WHEN NEW.status <> OLD.status AND NOT (
      (OLD.status = 'libero' AND NEW.status = 'riservato') OR (OLD.status = 'riservato' AND NEW.status IN ('libero', 'affittato')) OR
      (OLD.status = 'affittato' AND NEW.status = 'libero'))
    BEGIN SELECT RAISE(ABORT, 'status change not allowed'); END;
`;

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

export function createCatalog(raw) {
  const q = {
    building: raw.prepare('SELECT * FROM buildings WHERE id = ?'),
    nBuildings: raw.prepare('SELECT COUNT(*) AS n FROM buildings'),
    nUnits: raw.prepare('SELECT COUNT(*) AS n FROM units'),
    insB: raw.prepare('INSERT INTO buildings (id, city, name, address, floors) VALUES (?, ?, ?, ?, ?)'),
    updB: raw.prepare('UPDATE buildings SET name = ?, address = ?, floors = ? WHERE id = ?'),
    delB: raw.prepare('DELETE FROM buildings WHERE id = ?'),
    unitsOf: raw.prepare('SELECT COUNT(*) AS n FROM units WHERE building_id = ?'),
    unit: raw.prepare('SELECT * FROM units WHERE id = ?'),
    insU: raw.prepare('INSERT INTO units (building_id, floor, label, kind, area_m2, price_cents, status, tenant_name, tenant_avatar, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    updU: raw.prepare('UPDATE units SET floor = ?, label = ?, kind = ?, area_m2 = ?, price_cents = ?, updated_at = ? WHERE id = ?'),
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
    if (/CONSTRAINT|constraint|status change/.test(err.message)) throw bad('I dati non rispettano le regole del catalogo.');
    throw err;
  } };
  const pub = u => ({ id: u.id, floor: u.floor, label: u.label, kind: u.kind, areaM2: u.area_m2, priceCents: u.price_cents, status: u.status,
    ...(u.status === 'affittato' ? { tenant: { name: u.tenant_name, avatar: u.tenant_avatar } } : {}) });
  const full = u => ({ ...pub(u), buildingId: u.building_id, updatedAt: u.updated_at });

  const api = {
    // What lobby visitors see: nothing but these fields, whatever the row holds.
    publicCatalog(city) {
      const units = new Map();
      for (const u of q.unitsIn.all(city)) { if (!units.has(u.building_id)) units.set(u.building_id, []); units.get(u.building_id).push(pub(u)); }
      return { city, buildings: q.buildingsIn.all(city).map(b => ({ id: b.id, city: b.city, name: b.name, address: b.address, floors: b.floors, units: units.get(b.id) || [] })) };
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
      only(body, ['buildingId', 'floor', 'label', 'kind', 'areaM2', 'priceCents']);
      const b = getBuilding(buildingId(body.buildingId));
      const floor = whole(body.floor, 0, b.floors - 1, `Piano (da 0 a ${b.floors - 1})`), label = text(body.label, 30, 'Etichetta');
      if (!KINDS.includes(body.kind)) throw bad('Tipo non valido: scegli ufficio o negozio.');
      const area = whole(body.areaM2, 1, MAX_AREA, 'Superficie in m²'), price = whole(body.priceCents, 1, MAX_PRICE, 'Prezzo mensile in centesimi');
      if (raw.prepare('SELECT 1 FROM units WHERE building_id = ? AND label = ?').get(b.id, label)) throw conflict('In questo edificio esiste già un’unità con questa etichetta.');
      if (q.nUnits.get().n >= MAX_UNITS) throw conflict('Troppe unità nel catalogo.');
      const r = guard(() => q.insU.run(b.id, floor, label, body.kind, area, price, 'libero', null, null, Date.now()));
      return full(q.unit.get(Number(r.lastInsertRowid)));
    },
    updateUnit(id, body) {
      only(body, ['floor', 'label', 'kind', 'areaM2', 'priceCents']);
      const u = getUnit(id), b = getBuilding(u.building_id);
      const floor = 'floor' in body ? whole(body.floor, 0, b.floors - 1, `Piano (da 0 a ${b.floors - 1})`) : u.floor;
      const label = 'label' in body ? text(body.label, 30, 'Etichetta') : u.label;
      if ('kind' in body && !KINDS.includes(body.kind)) throw bad('Tipo non valido: scegli ufficio o negozio.');
      const area = 'areaM2' in body ? whole(body.areaM2, 1, MAX_AREA, 'Superficie in m²') : u.area_m2;
      const price = 'priceCents' in body ? whole(body.priceCents, 1, MAX_PRICE, 'Prezzo mensile in centesimi') : u.price_cents;
      guard(() => q.updU.run(floor, label, body.kind || u.kind, area, price, Date.now(), u.id));
      return full(q.unit.get(u.id));
    },
    deleteUnit(id) { const u = getUnit(id); guard(() => q.delU.run(u.id)); },
    // `from` is the state the admin saw. If the unit has moved on, nothing changes and the answer is a conflict.
    changeStatus(id, body) {
      only(body, ['from', 'to', 'tenantName', 'tenantAvatar']);
      const u = getUnit(id);
      if (!STATUSES.includes(body.from) || !STATUSES.includes(body.to)) throw bad('Stato non valido: libero, riservato o affittato.');
      if (!FLOW[body.from].includes(body.to)) throw bad(`Cambio non consentito: da ${body.from} a ${body.to}.`);
      let name = null, av = null;
      if (body.to === 'affittato') { name = text(body.tenantName, 60, 'Nome dell’inquilino'); av = avatar(body.tenantAvatar); }
      else if (body.tenantName !== undefined || body.tenantAvatar !== undefined) throw bad('Nome e avatar dell’inquilino servono solo per affittare.');
      if (u.status !== body.from || guard(() => q.setStatus.run(body.to, name, av, Date.now(), u.id, body.from)).changes === 0)
        throw conflict(`L’unità non è più ${body.from}: ricarica e riprova. Non è stato cambiato nulla.`);
      return full(q.unit.get(u.id));
    },
  };
  return api;
}

// Demo listing: five real buildings of the Milan pilot tiles (web/cities/milan/tile-*.json), well in view from the
// lobby camera, over three tiles; names, addresses and units are made up. `floors` is the count the city draws
// (cityBuildings.info(id).levels). The seed runs only on an empty catalogue, so a database seeded with the older
// placeholder ids (demo:milan-1 ...) keeps them and never gets ten buildings: empty it to get these.
const DEMO = [
  ['osm:w435768728', 'Palazzo Aurora', 'Via dell’Esempio 10', 5, [[0, 'N1', 'negozio', 85, 520000, 'affittato', 'Caffè Luna', 'orbita'], [0, 'N2', 'negozio', 60, 410000, 'libero'], [1, 'U1', 'ufficio', 120, 380000, 'libero'], [2, 'U2', 'ufficio', 95, 310000, 'riservato'], [3, 'U3', 'ufficio', 140, 450000, 'affittato', 'Studio Verde', 'prisma']]],
  ['osm:w501465867', 'Torre Navigli', 'Alzaia Immaginaria 4', 8, [[0, 'N1', 'negozio', 70, 480000, 'libero'], [1, 'U1', 'ufficio', 200, 720000, 'affittato', 'Pixel Forge', 'modulo'], [2, 'U2', 'ufficio', 200, 730000, 'libero'], [4, 'U3', 'ufficio', 110, 410000, 'riservato'], [6, 'U4', 'ufficio', 90, 350000, 'libero'], [7, 'U5', 'ufficio', 250, 990000, 'affittato', 'Nord Ovest Legal', 'tall']]],
  ['osm:r6462575', 'Casa Mercanti', 'Piazza di Prova 2', 6, [[0, 'N1', 'negozio', 45, 390000, 'affittato', 'Libreria Tre Stelle', 'round'], [0, 'N2', 'negozio', 50, 400000, 'libero'], [0, 'N3', 'negozio', 38, 330000, 'riservato'], [1, 'U1', 'ufficio', 75, 270000, 'libero'], [2, 'U2', 'ufficio', 80, 280000, 'libero'], [3, 'U3', 'ufficio', 160, 520000, 'affittato', 'Atelier Rosa', 'compact'], [3, 'U4', 'ufficio', 55, 210000, 'libero']]],
  ['osm:w435768727', 'Residenza Garibaldi', 'Corso Fittizio 88', 6, [[0, 'N1', 'negozio', 120, 850000, 'libero'], [1, 'U1', 'ufficio', 65, 260000, 'riservato'], [2, 'U2', 'ufficio', 65, 265000, 'affittato', 'Bottega Digitale', 'orbita'], [5, 'U3', 'ufficio', 180, 640000, 'libero']]],
  ['osm:r7182751', 'Officine Isola', 'Via Segnaposto 21', 8, [[0, 'N1', 'negozio', 90, 560000, 'libero'], [0, 'N2', 'negozio', 75, 470000, 'affittato', 'Forno Nuovo', 'prisma'], [1, 'U1', 'ufficio', 100, 330000, 'libero'], [2, 'U2', 'ufficio', 100, 340000, 'riservato'], [2, 'U3', 'ufficio', 130, 430000, 'libero'], [2, 'U4', 'ufficio', 60, 230000, 'affittato', 'Studio Tre', 'modulo']]],
];
/** Fills the catalogue with the demo listing, but only when `enabled` and the catalogue is empty. Returns how many buildings it added. */
export function seedDemo(raw, enabled) {
  if (!enabled || raw.prepare('SELECT (SELECT COUNT(*) FROM buildings) + (SELECT COUNT(*) FROM units) AS n').get().n) return 0;
  const cat = createCatalog(raw);
  for (const [id, name, address, floors, units] of DEMO) {
    cat.createBuilding({ id, city: 'milan', name, address, floors });
    for (const [floor, label, kind, areaM2, priceCents, status, tenantName, tenantAvatar] of units) {
      const u = cat.createUnit({ buildingId: id, floor, label, kind, areaM2, priceCents });
      if (status !== 'libero') cat.changeStatus(u.id, { from: 'libero', to: 'riservato' });
      if (status === 'affittato') cat.changeStatus(u.id, { from: 'riservato', to: 'affittato', tenantName, tenantAvatar });
    }
  }
  return DEMO.length;
}
