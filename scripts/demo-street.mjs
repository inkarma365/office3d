// Writes server/demo-catalog.json: a demo listing of the buildings along Via Torino, in street order.
//
// DEMO DATA. The buildings, their ids, heights and addresses are real (OpenStreetMap, through the Milan pilot tiles
// and their manifest: see web/cities/README.md). Everything else is INVENTED for the demo: the units, their sizes, their
// status, the businesses that rent them and their robots. No real shop or company is meant.
//
// Deterministic: the same tiles give the same bytes. Each building draws its numbers from a generator seeded by its
// own id, so a building keeps its units when another one changes. Run from the repository root:
//   node scripts/demo-street.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { ROBOT_MODELS, rentKarmaFor } from '../server/catalog.js';

const FLOOR_M = 3.2;     // the same floor height as cityBuildings.info(id).levels
const USABLE = .8;       // share of a floor's footprint that a tenant rents (walls, stairs and lifts take the rest)
const KIOSK_M2 = 40;     // below this footprint a building is one shop on one floor (a kiosk, a shed): no tower of offices
export const WELCOME_KARMA = 2000;   // the Karma a new office gets (KARMA_WELCOME): it must be able to rent something
export const MIN_AFFORDABLE = 10;    // free units that cost the welcome grant or less

// A small seeded generator (mulberry32) on a hash of the building id: no Math.random.
export function seeded(text) {
  let h = 2166136261; for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  let a = h >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const ringArea = r => Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
// Footprint area: each outer ring minus its courtyards.
export const footprintArea = b => [b.rings, ...(b.more || [])].reduce((s, rings) => s + ringArea(rings[0]) - rings.slice(1).reduce((h, r) => h + ringArea(r), 0), 0);
// Down to 5 m², so units never add up to more than the floor; at least 5 m².
const round5 = v => Math.max(5, Math.floor(v / 5) * 5);
const pick = (rand, list) => list[Math.floor(rand() * list.length)];

// Invented businesses: a trade and an Italian surname, never a real brand.
const SHOPS = ['Libreria', 'Ottica', 'Panetteria', 'Calzature', 'Profumeria', 'Gelateria', 'Erboristeria', 'Merceria', 'Cartoleria', 'Caffè'];
const OFFICES = ['Studio legale', 'Studio di architettura', 'Studio commercialista', 'Agenzia di viaggi', 'Studio grafico', 'Traduzioni', 'Studio dentistico', 'Consulenze informatiche'];
const NAMES = ['Bianchi', 'Colombo', 'Ferrari', 'Galli', 'Moretti', 'Rinaldi', 'Sala', 'Brambilla', 'Fontana', 'Villa', 'Ricci', 'Marelli'];

// The plain label a visitor reads: the address when its number is known. When not, where it stands among the
// numbered buildings on its own side of the street, counted in buildings: "tra il 20 e il 22", "accanto al 3",
// "2° palazzo prima del 3", "3° palazzo dopo il 21". Only true neighbours: no number is guessed.
function label(street, b, byId) {
  if (b.numbers.length) return byId.get(b.id).a;
  const row = street.buildings.filter(o => o.side === b.side).sort((p, q) => p.order - q.order), at = row.findIndex(o => o.id === b.id);
  const look = step => { for (let i = at + step, k = 1; i >= 0 && i < row.length; i += step, k++) if (row[i].numbers.length) return { k, n: row[i].numbers[0] }; return null; };
  const before = look(-1), after = look(1), name = street.name;
  if (before && after && before.k === 1 && after.k === 1) return `${name}, tra il ${before.n} e il ${after.n}`;
  const near = before && (!after || before.k <= after.k) ? { ...before, word: 'dopo il' } : after && { ...after, word: 'prima del' };
  if (!near) return name;
  return near.k === 1 ? `${name}, accanto al ${near.n}` : `${name}, ${near.k}° palazzo ${near.word} ${near.n}`;
}

function units(record, floors, used) {
  const rand = seeded(record.id), floorArea = footprintArea(record) * USABLE;
  const count = floors === 1 && footprintArea(record) < KIOSK_M2 ? 1 : Math.max(3, Math.min(8, Math.round(floorArea * floors / 450)));
  // Shops on the ground floor (one to three, by the size of the footprint); offices on the floors above.
  const shops = floors === 1 ? count : Math.max(1, Math.min(3, Math.round(floorArea / 180), count - 2));
  const offices = count - shops, upper = Array.from({ length: Math.min(offices, floors - 1) }, (_, i) => 1 + Math.floor(i * (floors - 1) / Math.max(1, Math.min(offices, floors - 1))));
  const perFloor = new Map(); for (let i = 0; i < offices; i++) { const f = upper[i % upper.length]; perFloor.set(f, (perFloor.get(f) || 0) + 1); }
  const list = [];
  for (let i = 0; i < shops; i++) list.push({ floor: 0, code: `N${i + 1}`, kind: 'negozio', sqm: round5(floorArea / shops * (.8 + rand() * .2)) });
  let u = 0;
  for (const [floor, n] of [...perFloor].sort((a, b) => a[0] - b[0])) for (let i = 0; i < n; i++)
    list.push({ floor, code: `U${++u}`, kind: 'ufficio', sqm: round5(floorArea / n * (.8 + rand() * .2)) });
  return list.map(unit => {
    const r = rand();
    if (r < .22) {
      // a business rents one unit only: draw again until the name is new in the listing
      let tenant; do tenant = `${pick(rand, unit.kind === 'negozio' ? SHOPS : OFFICES)} ${pick(rand, NAMES)}`; while (used.has(tenant));
      used.add(tenant);
      return { ...unit, status: 'affittato', tenant, robot: pick(rand, ROBOT_MODELS), rentKarma: null };
    }
    return { ...unit, status: r < .34 ? 'riservato' : 'libero', tenant: null, robot: null, rentKarma: null };
  });
}

const ORDINALS = ['primo', 'secondo', 'terzo', 'quarto'];
// Free units a new office can pay with its welcome Karma (the server computes the rent where the file says null).
export const affordable = data => data.buildings.flatMap(b => b.units).filter(u => u.status === 'libero' && (u.rentKarma ?? rentKarmaFor(u.kind, u.sqm)) <= WELCOME_KARMA).length;

// The listing from the manifest and the tile files of the Milan pilot.
export function demoStreet(manifest, tiles, streetId = 'via-torino') {
  const street = manifest.streets.find(s => s.id === streetId); if (!street) throw new Error(`No street ${streetId} in the manifest`);
  const byId = new Map(tiles.flatMap(t => t.buildings).map(b => [b.id, b])), used = new Set();
  const buildings = [...street.buildings].sort((a, b) => a.order - b.order).map(b => {
    const record = byId.get(b.id); if (!record) throw new Error(`${b.id} is not in the tiles`);
    // A kiosk-sized footprint is one shop on one floor, even when the city draws it taller (a 15 m default height).
    const floors = footprintArea(record) < KIOSK_M2 ? 1 : Math.max(1, Math.round(record.h / FLOOR_M));
    return { id: b.id, name: label(street, b, byId), address: record.a || street.name, floors, units: units(record, floors, used) };
  });
  // Two buildings with the same number (two address nodes say 15): told apart by their place from the Duomo.
  const names = new Map(); for (const b of buildings) names.set(b.name, (names.get(b.name) || 0) + 1);
  const seen = new Map();
  for (const b of buildings) if (names.get(b.name) > 1) { const k = (seen.get(b.name) || 0) + 1; seen.set(b.name, k); b.name = `${b.name}, ${ORDINALS[k - 1] || `${k}°`} palazzo dal Duomo`; }
  const dup = buildings.map(b => b.name).find((n, i, all) => all.indexOf(n) !== i);
  if (dup) throw new Error(`Two buildings are called "${dup}"`);
  const cheap = affordable({ buildings });
  if (cheap < MIN_AFFORDABLE) throw new Error(`Only ${cheap} free units cost ${WELCOME_KARMA} Karma or less: a new office needs at least ${MIN_AFFORDABLE}`);
  return { city: manifest.city, buildings };
}

function main() {
  const dir = new URL('../web/cities/milan/', import.meta.url), read = f => JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
  const manifest = read('manifest.json'), tiles = manifest.tiles.filter(t => t.file).map(t => read(t.file));
  const data = demoStreet(manifest, tiles);
  writeFileSync(new URL('../server/demo-catalog.json', import.meta.url), JSON.stringify(data, null, 2) + '\n');
  const all = data.buildings.flatMap(b => b.units);
  console.log(`${data.buildings.length} buildings, ${all.length} units: ${['libero', 'riservato', 'affittato'].map(s => `${all.filter(u => u.status === s).length} ${s}`).join(', ')}; ${affordable(data)} free units cost ${WELCOME_KARMA} Karma or less`);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
