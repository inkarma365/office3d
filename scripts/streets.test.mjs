import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { applyStreets, bakeTiles, cleanNumber, ringCentroid } from './bake-city.mjs';

const web = new URL('../web/cities/milan/', import.meta.url);
const read = f => readFileSync(new URL(f, web), 'utf8').replace(/\r\n/g, '\n');   // a Windows checkout may write CRLF
const manifest = JSON.parse(read('manifest.json'));
const names = manifest.tiles.filter(t => t.file).map(t => t.file);
const files = names.map(n => [n, read(n)]);
const snapshot = JSON.parse(readFileSync(new URL('./streets-milan.json', import.meta.url), 'utf8'));
const street = manifest.streets.find(s => s.id === 'via-torino');

test('Via Torino fronts the 18 buildings found by hand, on the right side, with real numbers only', () => {
  const left = ['w501462678', 'w501462680', 'w137955157', 'w499712580', 'w202395342', 'w499712577', 'w137955156', 'w498555011', 'w498555009', 'w498555008', 'r6194554'];
  const right = ['w45672243', 'w435768731', 'w501465867', 'w435768727', 'w435768725', 'r357086', 'w166623702'];
  assert.equal(street.name, 'Via Torino'); assert.equal(street.width, 9);
  assert.deepEqual(street.buildings.filter(b => b.side === 'L').map(b => b.id).sort(), left.map(id => `osm:${id}`).sort());
  assert.deepEqual(street.buildings.filter(b => b.side === 'R').map(b => b.id).sort(), right.map(id => `osm:${id}`).sort());
  assert.deepEqual(street.buildings.map(b => b.order), street.buildings.map((_, i) => i + 1));
  // the line starts at the Duomo end and stays in the pilot
  const [x0, z0, x1, z1] = manifest.pilot.bounds, [first] = street.line;
  assert.ok(Math.hypot(...first) < Math.hypot(...street.line.at(-1)));
  for (const [x, z] of street.line) assert.ok(x >= x0 && x <= x1 && z >= z0 && z <= z1);
  // every number is one an address node of the snapshot gives, cleaned; 7 buildings have none
  const known = new Set(snapshot.addresses.map(a => cleanNumber(a.number)).filter(Boolean).flatMap(n => [n, ...n.split('-')]));
  for (const b of street.buildings) for (const n of b.numbers) assert.ok(known.has(n), `${b.id}: ${n} is not in the snapshot`);
  assert.equal(street.buildings.filter(b => !b.numbers.length).length, 7);
  const byId = new Map(files.flatMap(([, t]) => JSON.parse(t).buildings).map(b => [b.id, b]));
  assert.equal(byId.get('osm:w501465867').a, 'Via Torino 20');
  for (const b of street.buildings) assert.equal(byId.get(b.id).a, b.numbers.length ? `Via Torino ${b.numbers.join(', ')}` : 'Via Torino');
  assert.equal([...byId.values()].filter(b => 'a' in b).length, 18);
});

test('house numbers are cleaned, never invented', () => {
  assert.equal(cleanNumber('17n02'), '17'); assert.equal(cleanNumber('17n04'), '17'); assert.equal(cleanNumber('28p01'), '28');
  assert.equal(cleanNumber('30;32'), '30-32'); assert.equal(cleanNumber('30a'), '30a'); assert.equal(cleanNumber('15;15'), '15');
  assert.equal(cleanNumber(null), null); assert.equal(cleanNumber(''), null);
});

test('the street fields leave every footprint, id and tile byte as it was', () => {
  // Without `a`, the tiles are the bytes they had before the streets (hash of the committed tiles of 4ee7f08).
  const plain = files.map(([n, t]) => { const data = JSON.parse(t); for (const b of data.buildings) delete b.a; return [n, JSON.stringify(data) + '\n']; });
  const hash = createHash('sha256'); for (const [, t] of [...plain].sort((a, b) => a[0] < b[0] ? -1 : 1)) hash.update(t);
  assert.equal(hash.digest('hex'), '34440788b23158c5c7925774ff38da7430ab10df6fe6629ee6eb1cc4c70454b6');
  // and the plain bake still writes them
  const flat = plain.flatMap(([, t]) => JSON.parse(t).buildings.flatMap(b => [b.rings, ...(b.more || [])].map(rings => ({ id: b.id, h: b.h, heightSource: b.heightSource, rings }))));
  flat.sort((a, b) => ringCentroid(a.rings[0])[1] - ringCentroid(b.rings[0])[1]);
  const baked = bakeTiles(flat, { id: 'milan', center: manifest.center, source: manifest.source, license: manifest.license, sourceDate: manifest.sourceDate });
  assert.deepEqual(baked.files, plain.sort((a, b) => baked.files.findIndex(f => f[0] === a[0]) - baked.files.findIndex(f => f[0] === b[0])));
  // the enrichment runs again on its own output and gives the same bytes (an old `a` is replaced, not doubled)
  const again = applyStreets(manifest, files, snapshot);
  assert.equal(JSON.stringify(again.manifest) + '\n', read('manifest.json'));
  for (const [n, t] of again.files) assert.equal(t, read(n), n);
  assert.ok(Buffer.byteLength(read('manifest.json')) < 4500, 'the manifest stays small');
});
