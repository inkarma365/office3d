import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import * as THREE from 'three';
import { between as source } from './office-source.mjs';
import { bake, bakeTiles, applyStreets, ringCentroid, MILAN_TILES } from './bake-city.mjs';

const web = new URL('../web/', import.meta.url);
// A Windows checkout may turn LF into CRLF; the bake writes LF.
const read = f => readFileSync(new URL(f, web), 'utf8').replace(/\r\n/g, '\n');
const manifest = JSON.parse(read('cities/milan/manifest.json'));
const tiles = manifest.tiles.filter(t => t.file).map(t => JSON.parse(read(`cities/milan/${t.file}`)));
// The tile records back as the bake's flat list (one entry per footprint), shuffled: the bake must not care.
const flat = tiles.flatMap(t => t.buildings.flatMap(b => [b.rings, ...(b.more || [])].map(rings => ({ id: b.id, h: b.h, heightSource: b.heightSource, rings }))));
const shuffled = [...flat].sort((a, b) => ringCentroid(a.rings[0])[0] - ringCentroid(b.rings[0])[0]);

test('the bake gives each building one tile, the one that holds its centroid, and the same bytes every time', () => {
  const ids = tiles.flatMap(t => t.buildings.map(b => b.id));
  assert.equal(ids.length, manifest.buildings); assert.equal(new Set(ids).size, ids.length, 'a building is in two tiles');
  assert.equal(manifest.tiles.length, 15); assert.equal(manifest.tileSize, MILAN_TILES.size);
  for (const t of tiles) for (const b of t.buildings) {
    const [x, z] = ringCentroid(b.rings[0]);
    assert.ok(x >= t.bounds[0] && x < t.bounds[2] && z >= t.bounds[1] && z < t.bounds[3], `${b.id} is not in tile ${t.tile}`);
  }
  // Baking the same buildings again, in another order, writes the committed files byte for byte.
  const baked = bakeTiles(shuffled, { id: 'milan', center: manifest.center, source: manifest.source, license: manifest.license, sourceDate: manifest.sourceDate });
  const again = applyStreets(baked.manifest, baked.files, JSON.parse(readFileSync(new URL('./streets-milan.json', import.meta.url), 'utf8')));
  assert.equal(JSON.stringify(again.manifest) + '\n', read('cities/milan/manifest.json'));
  for (const [name, text] of again.files) assert.equal(text, read(`cities/milan/${name}`), name);
  assert.equal(manifest.license, 'ODbL-1.0'); assert.match(manifest.sourceDate, /^\d{4}-\d\d-\d\dT/);
});

test('ids are OpenStreetMap ids, unique, and do not depend on the tile size', () => {
  const ids = tiles.flatMap(t => t.buildings.map(b => b.id));
  for (const id of ids) assert.match(id, /^osm:[wr][0-9]+$/);
  const small = bakeTiles(flat, { id: 'milan' }, { ...MILAN_TILES, size: 100 });
  const smallIds = small.files.flatMap(([, text]) => JSON.parse(text).buildings.map(b => b.id));
  assert.equal(small.manifest.tiles.length, 60);
  assert.deepEqual([...smallIds].sort(), [...ids].sort());
  const ring = [{ lat: .002, lon: .002 }, { lat: .002, lon: .003 }, { lat: .003, lon: .003 }, { lat: .002, lon: .002 }];
  const { buildings } = bake([{ type: 'way', id: 7, tags: { building: 'yes' }, geometry: ring },
    { type: 'relation', id: 9, tags: { building: 'yes' }, members: [{ type: 'way', ref: 1, role: 'outer', geometry: ring }] }], [0, 0]);
  assert.deepEqual(buildings.map(b => b.id), ['osm:w7', 'osm:r9']);
  // the city file keeps its old fields: ids live in the tiles only
  assert.deepEqual(Object.keys(JSON.parse(read('cities/milan.json')).buildings[0]), ['h', 'heightSource', 'rings']);
});

// The city scripts and skyline-tiles.js in a sandbox with the real three.js, a fake fetch and a counted BufferGeometry.
// seen: collects every footprint that milanFootprint builds, whichever path asks.
// fail(url): a promise of true when that request must answer 404 (after it settles).
function setup(seen = null, fail = () => false) {
  let live = 0;
  const counted = Base => class extends Base { constructor(...a) { super(...a); live++; this.addEventListener('dispose', () => { live--; }); } };
  const T = { ...THREE, BufferGeometry: counted(THREE.BufferGeometry), ExtrudeGeometry: counted(THREE.ExtrudeGeometry) };
  const camera = new THREE.PerspectiveCamera(40, 800 / 600, .1, 9000), city = new THREE.Group(), skyline = new THREE.Group(), requests = [];
  const interior = new THREE.Group(), ownTower = new THREE.Group(), shell = new THREE.Group(), building = new THREE.Group();
  const context = vm.createContext({ THREE: T, Float32Array, GROUND_Y: -82.8, skyline, city, camera, interior, ownTower, shell, building, cam: { target: new THREE.Vector3() },
    renderer: { domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) } }, location: { search: '' },
    setTimeout, requestAnimationFrame: f => setTimeout(f), AbortController,
    cityMats: Array.from({ length: 6 }, () => new THREE.MeshLambertMaterial()),
    canvasTex: () => ({ x: { fillRect() {} }, t: new THREE.Texture() }),
    // the loader reads its files with XHR: this one serves them from web/ (404 where fail(url) says so)
    XMLHttpRequest: class {
      open(_, url) { this.url = url; }
      abort() { this.aborted = true; }
      async send() {
        requests.push(this.url); await new Promise(r => setTimeout(r));
        if (this.aborted) return this.onabort();
        if (await fail(this.url)) { this.status = 404; this.response = null; } else { this.status = 200; this.response = JSON.parse(read(this.url)); }
        this.onload();
      }
    } });
  vm.runInContext(source('function mergeCityGeometry', 'function batchGenericCity'), context);
  vm.runInContext(source('const cityUV =', 'const CITIES ='), context);
  if (seen) { const near = context.milanFootprint; context.milanFootprint = (b, o) => { seen.push(JSON.stringify(b.rings[0])); return near(b, o); }; }
  vm.runInContext(read('js/skyline-tiles.js'), context);
  const run = code => vm.runInContext(code, context);
  return { context, camera, city, skyline, interior, shell, building, requests, run, live: () => live };
}
async function openMilan(env) {
  const ok = await env.run('cityTiles.open("milan", new AbortController().signal)'); assert.ok(ok);
  env.run('cityTiles.start()'); assert.equal(await env.run('cityTiles.whenReady()'), true); await env.run('cityTiles.loaded()');
}

test('tiles load nearest first, no footprint is built twice, landmarks replace theirs once, close frees everything', async () => {
  const data = JSON.parse(read('cities/milan.json'));
  // Plain path: which footprints the whole city builds.
  const plainSeen = [], plain = setup(plainSeen); plain.context.data = data; plain.run('buildRealCity(data)');
  const seen = [], env = setup(seen), start = env.live();
  env.camera.position.set(0, 10, 30); env.camera.updateMatrixWorld();
  await openMilan(env);
  // nearest to the camera target (the office, at the origin) first: the office's own tile
  assert.equal(env.requests[0], 'cities/milan/manifest.json'); assert.equal(env.requests[1], 'cities/milan/tile-0-3.json');
  assert.equal(env.requests.length, 16);
  const state = env.run('cityTiles.state()');
  assert.ok(state.tiles.every(t => t.state === 'ready' && t.level === 'near'));
  assert.equal(state.meshes, 4, 'the pilot is three merged meshes, one per facade material, and the street strip');
  env.context.data = data; env.run('buildRealCity(data, cityTiles.skip(data))');
  assert.equal(new Set(seen).size, seen.length, 'a footprint was built twice');
  assert.deepEqual([...seen].sort(), [...plainSeen].sort(), 'tiles plus the rest must be exactly the whole city');
  // Duomo, Galleria and Velasca stand in the pilot: their footprints are in the tiles but never drawn.
  const ids = env.run('cityBuildings.ids()');
  assert.equal(ids.length, state.tiles.reduce((n, t) => n + t.buildings, 0));
  assert.ok(ids.length < manifest.buildings);

  // Far away every tile turns into blocks; then close() releases every geometry the tiles made.
  const tris = () => env.city.children[0].children.reduce((n, m) => n + m.geometry.attributes.position.count / 3, 0), near = tris();
  env.camera.position.set(4000, 500, 4000); env.camera.updateMatrixWorld(); env.run('cityTiles.tick()');
  assert.ok(env.run('cityTiles.state()').tiles.every(t => t.level === 'far'));
  assert.ok(tris() < near / 2, `far ${tris()} vs near ${near} triangles`);
  env.camera.position.set(0, 10, 30); env.camera.updateMatrixWorld(); env.run('cityTiles.tick()');
  assert.equal(tris(), near);
  env.skyline.traverse(o => { if (o.geometry) o.geometry.dispose(); });
  env.run('cityTiles.close()');
  assert.equal(env.city.children[0].children.length, 0); assert.equal(env.live(), start, 'geometries left after close');
  assert.equal(env.run('cityBuildings.ids().length'), 0);
});

test('cityBuildings: info, picking under a screen point and a highlight that outlives a level change', async () => {
  const env = setup(); env.camera.position.set(0, 10, 30); env.camera.updateMatrixWorld();
  await openMilan(env);
  const inRing = (r, x, z) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > z) !== (r[j][1] > z) && x < (r[j][0] - r[i][0]) * (z - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
  const tile = tiles.find(t => t.tile === '1-1'), offset = env.run('cityPoint([45.4642, 9.19], MILAN_VIEW_CENTER)');
  const known = tile.buildings.find(b => !b.more && b.rings.length === 1 && env.run('cityBuildings.ids()').includes(b.id) && inRing(b.rings[0], ...ringCentroid(b.rings[0])));
  const info = env.run(`cityBuildings.info(${JSON.stringify(known.id)})`);
  assert.equal(info.id, known.id); assert.equal(info.tile, '1-1'); assert.equal(info.heightSource, known.heightSource);
  assert.ok(info.h > 0 && info.levels >= 1 && info.levels === Math.max(1, Math.round(info.h / 3.2)));
  const [cx, cz] = ringCentroid(known.rings[0]);
  assert.ok(Math.abs(info.center.x - cx - offset[0]) < 1e-6 && Math.abs(info.center.z - cz - offset[1]) < 1e-6);
  assert.equal(env.run('cityBuildings.info("osm:w1")'), null);
  // A camera above the building, looking down at its centroid: the screen centre picks it; the sky picks nothing.
  env.camera.position.set(info.center.x, 400, info.center.z + 30); env.camera.lookAt(info.center.x, -82.8 + info.h, info.center.z); env.camera.updateMatrixWorld();
  const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(0, 0), env.camera);
  const t = (-82.8 + info.h / 2 - ray.ray.origin.y) / ray.ray.direction.y, p = ray.ray.at(t, new THREE.Vector3());
  assert.ok(Math.hypot(p.x - info.center.x, p.z - info.center.z) < 15, 'the test camera looks at the building');
  assert.equal(env.run('cityBuildings.at(400, 300)'), known.id);
  env.camera.position.set(0, 10, 30); env.camera.lookAt(0, 200, -1000); env.camera.updateMatrixWorld();
  assert.equal(env.run('cityBuildings.at(400, 10)'), null);
  // The highlight is one extra mesh and stays when the tiles change level.
  assert.equal(env.run(`cityBuildings.highlight(${JSON.stringify(known.id)})`), true);
  assert.equal(env.city.children[0].children.length, 5);
  env.camera.position.set(4000, 500, 4000); env.camera.updateMatrixWorld(); env.run('cityTiles.tick()');
  assert.equal(env.city.children[0].children.length, 5);
  assert.equal(env.run('cityBuildings.highlight(null)'), false); assert.equal(env.city.children[0].children.length, 4);
  // Chosen while no tiles are shown (another city): kept, and drawn as soon as the tiles are back.
  env.run('cityTiles.close()');
  assert.equal(env.run(`cityBuildings.highlight(${JSON.stringify(known.id)})`), false);
  await openMilan(env); assert.equal(env.city.children[0].children.length, 5);
  env.run('cityBuildings.highlight(null)'); env.run('cityTiles.close()');
});

test('cityBuildings: the street, its buildings in order, addresses, and a flat strip that goes with the tiles', async () => {
  const env = setup(), start = env.live(); env.camera.position.set(0, 10, 30); env.camera.updateMatrixWorld();
  await openMilan(env);
  const street = JSON.parse(env.run('JSON.stringify(cityBuildings.street("via-torino"))')), entry = manifest.streets[0], offset = env.run('cityPoint([45.4642, 9.19], MILAN_VIEW_CENTER)');
  assert.equal(street.name, 'Via Torino'); assert.equal(street.buildings.length, 18);
  assert.deepEqual(street.buildings, entry.buildings.map(b => b.id));
  assert.deepEqual(street.line[0], [entry.line[0][0] + offset[0], entry.line[0][1] + offset[1]]);
  assert.equal(env.run('cityBuildings.street("via-nessuna")'), null);
  const info = JSON.parse(env.run('JSON.stringify(cityBuildings.info("osm:w501465867"))'));
  assert.equal(info.address, 'Via Torino 20'); assert.deepEqual(info.street, { id: 'via-torino', name: 'Via Torino', side: 'R', order: 12 });
  const plain = tiles.flatMap(t => t.buildings).find(b => !b.a && env.run('cityBuildings.ids()').includes(b.id));
  const other = env.run(`cityBuildings.info(${JSON.stringify(plain.id)})`); assert.equal(other.address, null); assert.equal(other.street, null);
  // one mesh, flat on the street level, faces up, casts no shadow
  const mesh = env.city.children[0].children.find(m => m.name === 'city-streets'), pos = mesh.geometry.attributes.position;
  assert.ok(mesh && !mesh.castShadow && mesh.material.polygonOffset && mesh.material.vertexColors);
  for (let i = 0; i < pos.count; i++) assert.ok(Math.abs(pos.getY(i) - (-82.85)) < 1e-4);
  const idx = mesh.geometry.index.array, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < idx.length; i += 3) {
    a.fromBufferAttribute(pos, idx[i]); b.fromBufferAttribute(pos, idx[i + 1]); c.fromBufferAttribute(pos, idx[i + 2]);
    assert.ok(b.sub(a).cross(c.sub(a)).y >= 0, 'a face looks down');
  }
  env.run('cityTiles.close()'); assert.equal(env.live(), start, 'the street geometry was not disposed');
  assert.equal(env.run('cityBuildings.street("via-torino")'), null);
});

test('a tile that fails twice leaves no hole, whether it fails before or after the whole city is built', async () => {
  const data = JSON.parse(read('cities/milan.json'));
  const plainSeen = [], plain = setup(plainSeen); plain.context.data = data; plain.run('buildRealCity(data)');
  let release; const late = new Promise(r => { release = r; });
  // tile 2-4 answers 404 at once; tile 1-1 answers 404 only after the whole city is built
  const seen = [], env = setup(seen, url => url.endsWith('tile-2-4.json') ? true : url.endsWith('tile-1-1.json') ? late : false);
  env.camera.position.set(0, 10, 30); env.camera.updateMatrixWorld();
  assert.ok(await env.run('cityTiles.open("milan", new AbortController().signal)')); env.run('cityTiles.start()');
  assert.equal(await env.run('cityTiles.whenReady()'), true);
  const stateOf = key => env.run(`cityTiles.state().tiles.find(t => t.key === "${key}").state`);
  while (stateOf("2-4") !== "failed") await new Promise(r => setTimeout(r, 10));   // failed twice before the whole city
  env.context.data = data; env.run('buildRealCity(data, cityTiles.skip(data))');
  release(true); await env.run('cityTiles.loaded()');
  assert.equal(env.requests.filter(u => u.endsWith('tile-1-1.json')).length, 2, 'a failed tile is tried twice');
  assert.equal(new Set(seen).size, seen.length, 'a footprint was built twice');
  assert.deepEqual([...seen].sort(), [...plainSeen].sort(), 'a failed tile left a hole');
  const states = Object.fromEntries(env.run('cityTiles.state()').tiles.map(t => [t.key, t.state]));
  assert.equal(states['2-4'], 'whole'); assert.equal(states['1-1'], 'fallback');
  env.run('cityTiles.close()');
});

test('cityBuildings.at answers null when the office, its floors or a landmark is nearer, not for glass; whenReady answers false without tiles', async () => {
  const env = setup();
  env.run('cityTiles.none()'); assert.equal(await env.run('cityBuildings.whenReady()'), false);
  env.camera.position.set(0, 10, 30); env.camera.updateMatrixWorld();
  await openMilan(env);
  // From the office toward the Duomo: without the landmark the ray reaches a pilot building behind it.
  const [dx, dz] = env.run('cityPoint(MILAN_LANDMARKS[0].center, MILAN_VIEW_CENTER)');
  env.camera.position.set(0, 20, 0); env.camera.lookAt(dx, -82.8 + 35, dz); env.camera.updateMatrixWorld();
  const behind = env.run('cityBuildings.at(400, 300)');
  assert.match(String(behind), /^osm:[wr][0-9]+$/);
  env.context.data = JSON.parse(read('cities/milan.json')); env.run('buildMilan(data)');
  assert.equal(env.run('cityBuildings.at(400, 300)'), null, 'the Duomo stands in front');
  env.skyline.traverse(o => { if (o.geometry) o.geometry.dispose(); }); env.skyline.clear();
  // A pane of the office in front of the camera hides everything behind it; hidden, it does not.
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(50, 50), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  pane.position.copy(env.camera.position).add(env.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(5)); pane.lookAt(env.camera.position);
  env.interior.add(pane); env.interior.updateMatrixWorld(true);
  assert.equal(env.run('cityBuildings.at(400, 300)'), null, 'the office stands in front');
  pane.visible = false; assert.equal(env.run('cityBuildings.at(400, 300)'), behind);
  // See-through glass (the office glass has opacity .2) lets the click through; the roof and the other floors do not.
  pane.visible = true; pane.material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: .2 });
  assert.equal(env.run('cityBuildings.at(400, 300)'), behind, 'glass does not block');
  env.interior.remove(pane); env.building.add(pane); pane.material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }); env.building.updateMatrixWorld(true);
  assert.equal(env.run('cityBuildings.at(400, 300)'), null, 'another floor or the roof stands in front');
  env.building.visible = false; assert.equal(env.run('cityBuildings.at(400, 300)'), behind, 'hidden floors do not block');
  env.run('cityTiles.close()');
});

test('cityBuildings.mark: every marked building in one mesh, kept before its tile is in, the chosen one left yellow', async () => {
  const env = setup(), start = env.live(); env.camera.position.set(0, 10, 30); env.camera.updateMatrixWorld();
  const group = env.city.children[0], marks = () => group.children.filter(m => m.name === 'city-marks');
  // Asked before any tile is in: kept, nothing drawn yet.
  const street = manifest.streets[0].buildings.map(b => b.id), want = street.slice(0, 3);
  env.run(`cityBuildings.mark(${JSON.stringify([...want, 'osm:w1'])})`);
  assert.deepEqual(JSON.parse(env.run('JSON.stringify(cityBuildings.marked())')), [...want, 'osm:w1'].sort());
  assert.equal(marks().length, 0);
  await openMilan(env);
  assert.equal(marks().length, 1, 'all marks are one mesh');
  assert.deepEqual(JSON.parse(env.run('JSON.stringify(cityBuildings.markedShown())')), [...want].sort(), 'an unknown id draws nothing');
  const mesh = marks()[0];
  assert.ok(!mesh.castShadow && mesh.material.transparent && !mesh.material.depthWrite);
  // The same list again keeps the mesh; the chosen building shows only its yellow shell.
  env.run(`cityBuildings.mark(${JSON.stringify(['osm:w1', ...want].reverse())})`); assert.ok(marks()[0] === mesh, 'an equal list rebuilt the mesh');
  env.run(`cityBuildings.highlight(${JSON.stringify(want[0])})`);
  assert.deepEqual(JSON.parse(env.run('JSON.stringify(cityBuildings.markedShown())')), want.slice(1).sort()); assert.equal(marks().length, 1);
  env.run('cityBuildings.highlight(null)'); assert.deepEqual(JSON.parse(env.run('JSON.stringify(cityBuildings.markedShown())')), [...want].sort());
  // Kept across a close (another city) and drawn again on return; [] clears it.
  env.run('cityTiles.close()'); assert.equal(marks().length, 0);
  await openMilan(env); assert.equal(marks().length, 1);
  env.run('cityBuildings.mark([])'); assert.equal(marks().length, 0); assert.deepEqual(JSON.parse(env.run('JSON.stringify(cityBuildings.marked())')), []);
  env.run('cityTiles.close()'); assert.equal(env.live(), start, 'a mark geometry was not disposed');
});
