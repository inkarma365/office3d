// `check` of listing.mjs gives the server's answer: a good file passes, and each kind of mistake is refused with where
// it is. Run from the repository root: node --test skills/office3d-builder/scripts/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkListing, findRepo, pushListing } from './listing.mjs';

const repo = findRepo([fileURLToPath(new URL('.', import.meta.url))]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office3d-listing-'));
const write = (name, data) => { const f = path.join(dir, name); fs.writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data)); return f; };
const good = () => ({ city: 'milan', buildings: [{ id: 'osm:w123', name: 'Palazzo Prova', address: 'Via Prova 1', floors: 3, units: [
  { floor: 0, code: 'N1', kind: 'negozio', sqm: 80, status: 'libero', tenant: null, robot: null, rentKarma: null },
  { floor: 2, code: 'U1', kind: 'ufficio', sqm: 120, status: 'affittato', tenant: 'Studio Rossi', robot: 'orbita', rentKarma: 500, priceCents: 150000 },
] }] });

test('the helper finds the repository it lives in', { skip: !repo && 'not inside the Office3D repository' }, () => {
  assert.ok(fs.existsSync(path.join(repo, 'server', 'catalog.js')));
});

test('check passes a good listing and refuses each kind of mistake with where it is', { skip: !repo && 'not inside the Office3D repository' }, async () => {
  assert.equal((await checkListing(write('good.json', good()), repo)).buildings.length, 1);
  const bad = [
    ['not JSON', '{ nope', /JSON/],
    ['extra field', (d => { d.buildings[0].units[0].colour = 'red'; return d; })(good()), /campo non previsto "colour"/],
    ['floor above the top floor', (d => { d.buildings[0].units[1].floor = 3; return d; })(good()), /U1.*Piano/],
    ['tenant on a free unit', (d => { d.buildings[0].units[0].tenant = 'X'; return d; })(good()), /N1.*tenant/],
    ['unknown robot', (d => { d.buildings[0].units[1].robot = 'gatto'; return d; })(good()), /Avatar non valido/],
    ['bad building id', (d => { d.buildings[0].id = 'w123'; return d; })(good()), /Codice edificio non valido/],
    ['same label twice', (d => { d.buildings[0].units[1].code = 'N1'; return d; })(good()), /etichetta/],
    ['bad kind', (d => { d.buildings[0].units[0].kind = 'magazzino'; return d; })(good()), /Tipo non valido/],
    ['rent too high', (d => { d.buildings[0].units[0].rentKarma = 2_000_000; return d; })(good()), /Affitto in Karma/],
  ];
  for (const [what, data, re] of bad) await assert.rejects(checkListing(write('bad.json', data), repo), re, what);
});

test('push in dry-run mode prints the requests and sends nothing', async () => {
  const lines = [];
  const send = () => { throw new Error('dry-run must not send'); };
  const n = await pushListing(good(), { send, dryRun: true, log: l => lines.push(l) });
  assert.deepEqual(n, { buildings: 1, units: 2, skipped: 0 });
  assert.equal(lines.length, 5);   // building, two units, two status steps of the rented unit
  assert.match(lines[0], /^POST \/api\/admin\/catalog\/buildings \{"id":"osm:w123"/);
  assert.match(lines[4], /"to":"affittato","tenantName":"Studio Rossi","tenantAvatar":"orbita"/);
});
