import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

// Change these centers when the office addresses are known. Coordinates are [latitude, longitude].
// Milan is centred on Piazza del Duomo; its 1.2 km radius covers the historic centre inside the Navigli ring.
export const CITIES = { sf: [37.7897, -122.3972], gangnam: [37.5006, 127.0364], milan: [45.4642, 9.1900] };
export const CITY_RADIUS_M = { sf: 2200, gangnam: 600, milan: 1200 };
const METERS = Math.PI * 6371000 / 180;
export function project(lat, lon, center) {
  return [(lon - center[1]) * METERS * Math.cos(center[0] * Math.PI / 180), (center[0] - lat) * METERS];
}
export function buildingHeight(tags = {}) {
  const raw = String(tags.height || '').trim();
  const match = raw.match(/^(\d+(?:\.\d+)?)\s*(m|meters?|metres?|ft|feet|')?$/i);
  const height = match && Number(match[1]) * (/^(ft|feet|')$/i.test(match[2]) ? .3048 : 1);
  if (height > 0) return { height, source: 'height' };
  const levels = Number(tags['building:levels']);
  if (Number.isFinite(levels) && levels > 0) return { height: levels * 3.2, source: 'levels' };
  return { height: 15, source: 'default' };
}
export function nearOffice(ring, radius = 25) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x, z] = ring[i], [a, b] = ring[j], dx = a - x, dz = b - z;
    const t = Math.max(0, Math.min(1, -(x * dx + z * dz) / (dx * dx + dz * dz || 1)));
    if (Math.hypot(x + t * dx, z + t * dz) < radius) return true;
    if ((z > 0) !== (b > 0) && 0 < x + (a - x) * -z / (b - z)) inside = !inside;
  }
  return inside;
}
function rings(members) {
  const pending = members.filter(m => m.geometry?.length).map(m => m.geometry.map(p => [p.lat, p.lon]));
  const same = (a, b) => a[0] === b[0] && a[1] === b[1], result = [];
  while (pending.length) {
    const ring = pending.pop();
    while (!same(ring[0], ring[ring.length - 1])) {
      const end = ring[ring.length - 1], i = pending.findIndex(r => same(r[0], end) || same(r[r.length - 1], end));
      if (i < 0) break;
      const next = pending.splice(i, 1)[0]; if (!same(next[0], end)) next.reverse();
      ring.push(...next.slice(1));
    }
    if (ring.length >= 4 && same(ring[0], ring[ring.length - 1])) result.push(ring.slice(0, -1));
  }
  return result;
}
function contains(ring, [x, z]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i], [c, d] = ring[j];
    if ((b > z) !== (d > z) && x < a + (c - a) * (z - b) / (d - b)) inside = !inside;
  }
  return inside;
}
export function bake(elements, center) {
  const buildings = [], coverage = { height: 0, levels: 0, default: 0, excluded: 0 };
  const relations = elements.filter(e => e.type === 'relation' && e.tags?.building && e.tags.building !== 'no');
  const members = new Set(relations.flatMap(e => e.members.filter(m => m.type === 'way').map(m => m.ref)));
  const local = ring => ring.map(([lat, lon]) => project(lat, lon, center).map(v => Math.round(v * 10) / 10));
  for (const e of elements) {
    if (!e.tags?.building || e.tags.building === 'no' || e.type === 'way' && members.has(e.id)) continue;
    const outer = e.type === 'way' ? rings([{ geometry: e.geometry }]) : rings((e.members || []).filter(m => m.role === 'outer' || !m.role));
    const holes = e.type === 'relation' ? rings(e.members.filter(m => m.role === 'inner')).map(local) : [];
    for (const ring of outer.map(local)) {
      if (nearOffice(ring)) { coverage.excluded++; continue; }
      const { height, source } = buildingHeight(e.tags); coverage[source]++;
      // heightSource lets the runtime tell a mapped 15 m roof from the 15 m fallback (art direction never rewrites the data).
      // The OSM way or relation id is the building's identity: it does not depend on tiles or on the order of the data.
      buildings.push({ id: `osm:${e.type === 'way' ? 'w' : 'r'}${e.id}`, h: Math.round(height * 10) / 10, heightSource: source, rings: [ring, ...holes.filter(h => contains(ring, h[0]))] });
    }
  }
  return { buildings, coverage };
}
// Pilot: the centre between the Duomo and the office in Via Torino is cut into square tiles that the office loads
// nearest first (web/js/skyline-tiles.js). Bounds are [minX, minZ, maxX, maxZ] in the snapshot's frame (metres east and
// south of Piazza del Duomo): 3 x 5 tiles of 200 m. The office stands at about (-170, 250), the Duomo at (126, 2).
export const MILAN_TILES = { bounds: [-300, -400, 300, 600], size: 200, lod: { nearBelow: 700, farAbove: 800 } };
// Area centroid of a ring (the mean of its points if it has no area). skyline-tiles.js has the same function: the
// whole-city path skips exactly the footprints whose centroid falls in the pilot, so the two must agree to the bit.
export function ringCentroid(ring) {
  let a = 0, x = 0, z = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f; x += (ring[j][0] + ring[i][0]) * f; z += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  return [x / (3 * a), z / (3 * a)];
}
const ringArea = ring => Math.abs(ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
const inBounds = ([x, z], [x0, z0, x1, z1]) => x >= x0 && x < x1 && z >= z0 && z < z1;
const idOrder = (a, b) => a.id[4] !== b.id[4] ? (a.id[4] < b.id[4] ? 1 : -1) : Number(a.id.slice(5)) - Number(b.id.slice(5));
// Cuts the pilot into tiles. A building belongs to the one tile that holds the centroid of its outer ring (the largest
// one when a relation has several). Returns the manifest and the tile files as [name, text]: same input, same bytes.
export function bakeTiles(buildings, meta, { bounds, size, lod } = MILAN_TILES) {
  const groups = new Map();
  for (const b of buildings) { if (!groups.has(b.id)) groups.set(b.id, []); groups.get(b.id).push(b); }
  const cols = Math.ceil((bounds[2] - bounds[0]) / size), rows = Math.ceil((bounds[3] - bounds[1]) / size), tiles = new Map();
  for (const [id, parts] of groups) {
    const inside = parts.map(p => inBounds(ringCentroid(p.rings[0]), bounds));
    if (!inside.some(Boolean)) continue;
    // The whole-city path decides per footprint: a relation half in and half out would be drawn twice or not at all.
    if (!inside.every(Boolean)) throw new Error(`${id} crosses the pilot border: move MILAN_TILES.bounds`);
    const main = parts.reduce((m, p) => ringArea(p.rings[0]) > ringArea(m.rings[0]) ? p : m), [cx, cz] = ringCentroid(main.rings[0]);
    const col = Math.floor((cx - bounds[0]) / size), row = Math.floor((cz - bounds[1]) / size), key = `${col}-${row}`;
    const record = { id, h: main.h, heightSource: main.heightSource, c: [Math.round(cx * 10) / 10, Math.round(cz * 10) / 10], rings: main.rings };
    const more = parts.filter(p => p !== main).map(p => p.rings); if (more.length) record.more = more;
    if (!tiles.has(key)) tiles.set(key, []); tiles.get(key).push(record);
  }
  const files = [], list = [];
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
    const key = `${col}-${row}`, x0 = bounds[0] + col * size, z0 = bounds[1] + row * size, tileBounds = [x0, z0, x0 + size, z0 + size];
    const records = (tiles.get(key) || []).sort(idOrder), file = records.length ? `tile-${key}.json` : null;
    const text = file && JSON.stringify({ city: meta.id, tile: key, bounds: tileBounds, buildings: records }) + '\n';
    if (file) files.push([file, text]);
    list.push({ key, col, row, bounds: tileBounds, buildings: records.length, file, bytes: file ? Buffer.byteLength(text) : 0 });
  }
  const manifest = { city: meta.id, center: meta.center, source: meta.source, license: meta.license, sourceDate: meta.sourceDate,
    frame: 'metres east (+x) and south (+z) of center', pilot: { bounds, cols, rows }, tileSize: size,
    // Distance in metres from the camera to the nearest point of a tile: near detail below nearBelow, the cheap blocks
    // above farAbove. In between a tile keeps what it has, so it cannot flicker at the border.
    lod, buildings: list.reduce((n, t) => n + t.buildings, 0), tiles: list };
  return { manifest, files };
}
async function writeTiles(id, buildings, meta) {
  const dir = new URL(`../web/cities/${id}/`, import.meta.url), { manifest, files } = bakeTiles(buildings, meta);
  await mkdir(dir, { recursive: true });
  for (const old of await readdir(dir)) if (/^tile-.*\.json$/.test(old)) await rm(new URL(old, dir));
  for (const [name, text] of files) await writeFile(new URL(name, dir), text);
  await writeFile(new URL('manifest.json', dir), JSON.stringify(manifest) + '\n');
  console.log(`${id} tiles: ${manifest.buildings} buildings in ${files.length} files of ${MILAN_TILES.size} m, ${files.reduce((n, f) => n + Buffer.byteLength(f[1]), 0)} bytes`);
}
// `--raw <file>` bakes a saved Overpass answer (repeatable, offline); `--save-raw <file>` keeps the answer it fetched.
async function main() {
  const args = process.argv.slice(2), flag = name => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
  const rawFile = flag('--raw'), saveRaw = flag('--save-raw'), ids = args; if (!ids.length) ids.push(...Object.keys(CITIES));
  if ((rawFile || saveRaw) && ids.length !== 1) throw new Error('--raw and --save-raw take one city');
  for (const id of ids) {
    const center = CITIES[id]; if (!center) throw new Error(`Unknown city: ${id}`);
    let raw;
    if (rawFile) raw = JSON.parse(await readFile(rawFile, 'utf8'));
    else {
      const lat = CITY_RADIUS_M[id] / METERS, lon = lat / Math.cos(center[0] * Math.PI / 180);
      const bbox = [center[0] - lat, center[1] - lon, center[0] + lat, center[1] + lon].join(',');
      const query = `[out:json][timeout:120];(way[building](${bbox});relation[building][type=multipolygon](${bbox}););out geom;`;
      const endpoint = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';
      const response = await fetch(endpoint, { method: 'POST', headers: { 'User-Agent': 'agent-office-city-bake/1.0 (offline OpenStreetMap skyline export)' }, body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(180000) });
      if (!response.ok) throw new Error(`Overpass ${response.status}: ${await response.text()}`);
      const text = await response.text(); if (saveRaw) await writeFile(saveRaw, text); raw = JSON.parse(text);
    }
    if (raw.remark) throw new Error(raw.remark);
    const { buildings, coverage } = bake(raw.elements, center);
    if (!buildings.length) throw new Error(`No buildings returned for ${id}`);
    // The city file keeps its fields (no ids): the ids live in the tiles, where other code picks buildings.
    const data = { id, center, radius: CITY_RADIUS_M[id], source: '© OpenStreetMap contributors', license: 'ODbL-1.0', sourceDate: raw.osm3s?.timestamp_osm_base, coverage, buildings: buildings.map(({ id: _, ...b }) => b) };
    const out = new URL(`../web/cities/${id}.json`, import.meta.url), json = JSON.stringify(data) + '\n';
    await mkdir(new URL('../web/cities/', import.meta.url), { recursive: true }); await writeFile(out, json);
    console.log(`${id}: ${buildings.length} buildings, ${Buffer.byteLength(json)} bytes; height tags ${(coverage.height / buildings.length * 100).toFixed(1)}% (${coverage.height}), levels fallback ${coverage.levels}, default 15 m ${coverage.default}, excluded near office ${coverage.excluded}`);
    if (id === 'milan') await writeTiles(id, buildings, data);
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(err => { console.error(err); process.exitCode = 1; });
