import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ROBOT_MODELS } from '../server/catalog.js';
import { MIN_AFFORDABLE, affordable, demoStreet, footprintArea } from './demo-street.mjs';

const dir = new URL('../web/cities/milan/', import.meta.url), read = f => JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
const manifest = read('manifest.json'), tiles = manifest.tiles.filter(t => t.file).map(t => read(t.file));
const byId = new Map(tiles.flatMap(t => t.buildings).map(b => [b.id, b]));
const text = readFileSync(new URL('../server/demo-catalog.json', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const demo = JSON.parse(text), street = manifest.streets.find(s => s.id === 'via-torino');

test('the demo listing is the script output, byte for byte, and the script is deterministic', () => {
  assert.equal(JSON.stringify(demoStreet(manifest, tiles), null, 2) + '\n', text);
  assert.deepEqual(demoStreet(manifest, tiles), demoStreet(manifest, tiles));
  assert.doesNotMatch(readFileSync(new URL('./demo-street.mjs', import.meta.url), 'utf8'), /Math\.random\(/);
});

test('the demo listing follows the street and the catalogue rules', () => {
  assert.equal(demo.city, 'milan');
  assert.deepEqual(demo.buildings.map(b => b.id), street.buildings.map(b => b.id), 'the 18 buildings, in street order');
  const units = demo.buildings.flatMap(b => b.units);
  for (const b of demo.buildings) {
    const record = byId.get(b.id); assert.ok(record, `${b.id} is not in the tiles`);
    const kiosk = footprintArea(record) < 40;
    assert.equal(b.floors, kiosk ? 1 : Math.max(1, Math.round(record.h / 3.2)));
    assert.equal(b.address, record.a);
    const s = street.buildings.find(x => x.id === b.id);
    if (s.numbers.length) assert.ok(b.name === b.address || b.name.startsWith(`${b.address}, `), b.name);
    else { assert.equal(b.address, 'Via Torino'); assert.match(b.name, /^Via Torino, (accanto al|tra il|\d° palazzo (prima del|dopo il)) /); }
    if (kiosk) assert.deepEqual(b.units.map(u => [u.floor, u.kind]), [[0, 'negozio']]);
    else assert.ok(b.units.length >= 3 && b.units.length <= 8, `${b.id}: ${b.units.length} units`);
    // the units of a floor never add up to more than the footprint
    for (const f of new Set(b.units.map(u => u.floor))) assert.ok(b.units.filter(u => u.floor === f).reduce((n, u) => n + u.sqm, 0) <= footprintArea(record), `${b.id} floor ${f}`);
    // every number in a name is a real house number of the street
    for (const n of b.name.match(/\b\d+[a-z]?\b(?!°)/g) || []) assert.ok(street.buildings.some(x => x.numbers.includes(n)), `${b.name}: ${n}`);
    const area = footprintArea(record), codes = new Set();
    for (const u of b.units) {
      assert.ok(Number.isInteger(u.floor) && u.floor >= 0 && u.floor < b.floors);
      assert.equal(u.kind, u.floor === 0 ? 'negozio' : 'ufficio');
      assert.match(u.code, u.kind === 'negozio' ? /^N\d+$/ : /^U\d+$/); assert.ok(!codes.has(u.code)); codes.add(u.code);
      assert.ok(u.sqm >= 5 && u.sqm % 5 === 0 && u.sqm <= area, `${b.id} ${u.code}: ${u.sqm} m² on ${Math.round(area)} m²`);
      assert.ok(['libero', 'riservato', 'affittato'].includes(u.status)); assert.equal(u.rentKarma, null);
      assert.equal(u.status === 'affittato', !!u.tenant); assert.equal(u.status === 'affittato', ROBOT_MODELS.includes(u.robot));
      if (u.status !== 'affittato') { assert.equal(u.tenant, null); assert.equal(u.robot, null); }
    }
  }
  const rented = units.filter(u => u.status === 'affittato').length / units.length;
  assert.ok(rented > .15 && rented < .35, `rented share ${rented}`);
  assert.ok(units.some(u => u.status === 'riservato'));
  assert.equal(new Set(demo.buildings.map(b => b.name)).size, demo.buildings.length, 'two buildings share a name');
  assert.ok(affordable(demo) >= MIN_AFFORDABLE, 'a new office can rent something with its welcome Karma');
  assert.equal(demo.buildings.find(b => b.id === 'osm:w166623702').floors, 1);
  const tenants = units.filter(u => u.tenant).map(u => u.tenant); assert.equal(new Set(tenants).size, tenants.length);
});
