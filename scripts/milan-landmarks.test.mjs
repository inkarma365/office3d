import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { between as source } from './office-source.mjs';
import vm from 'node:vm';
import test from 'node:test';
import * as THREE from 'three';

const milan = () => JSON.parse(readFileSync(new URL('../web/cities/milan.json', import.meta.url)));
// The city code runs in r128 inside a sandbox; Milan builds at its own street level.
function setup() {
  const skyline = new THREE.Group();
  const context = vm.createContext({ THREE, Float32Array, GROUND_Y: -150, skyline,
    cityMats: Array.from({ length: 6 }, () => new THREE.MeshLambertMaterial()),
    canvasTex: () => ({ x: { fillRect() {} }, t: new THREE.Texture() }) });
  vm.runInContext(source('function mergeCityGeometry', 'function batchGenericCity'), context);
  vm.runInContext(source('const cityUV =', 'const CITIES ='), context);
  const run = code => vm.runInContext(code, context);
  context.GROUND_Y = run('CITY_GROUND_Y.milan');
  return { context, skyline, run };
}
const finite = mesh => Object.values(mesh.geometry.attributes).every(a => a.array.every(Number.isFinite));

test('Milan sits at its own street level so floor 18 stands 82.8 m above the piazza', () => {
  const { run } = setup();
  assert.equal(run('CITY_GROUND_Y.milan'), -18 * 4.6);
  assert.equal(run('CITY_GROUND_Y.sf'), undefined);
});

test('the snapshot is centred on Piazza del Duomo and keeps height provenance', () => {
  const data = milan();
  assert.deepEqual(data.center, [45.4642, 9.19]); assert.equal(data.radius, 1200);
  assert.ok(data.buildings.length > 3000, `${data.buildings.length} buildings`);
  assert.ok(Buffer.byteLength(readFileSync(new URL('../web/cities/milan.json', import.meta.url))) < 1.5 * 1024 * 1024);
  assert.ok(data.buildings.every(b => ['height', 'levels', 'default'].includes(b.heightSource)));
});

test('Milan replaces the Duomo, the Galleria arcade and Velasca footprints, keeps source data and stays within budget', () => {
  const { context, skyline, run } = setup();
  const data = milan(), before = JSON.stringify(data); context.data = data;
  const replaced = run('data.buildings.filter(b => MILAN_LANDMARKS.some(l => footprintNear(b.rings[0], cityPoint(l.center, data.center), 0))).length');
  assert.equal(replaced, 3);
  run('buildRealCity(data)');
  assert.equal(JSON.stringify(data), before);
  // three stucco batches (mapped city + scenic ring), Duomo marble, tower atlas, trim/ground: six city draw calls + the office
  assert.equal(skyline.children.length, 6);
  let triangles = 0, bytes = 0;
  for (const mesh of skyline.children) {
    assert.equal(mesh.geometry.index, null); assert.equal(mesh.geometry.groups.length, 0); assert.ok(finite(mesh));
    for (const a of Object.values(mesh.geometry.attributes)) bytes += a.array.byteLength;
    triangles += mesh.geometry.attributes.position.count / 3;
  }
  assert.ok(triangles < 270000, `${triangles} Milan triangles`); // SF: 480k
  assert.ok(bytes < 36 * 1024 * 1024, `${bytes} Milan geometry bytes`); // SF: 44.6 MiB
  // nothing of the mapped city stands inside the office tower's 25 m clearance
  for (const mesh of skyline.children.slice(0, 3)) {
    const p = mesh.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) assert.ok(Math.hypot(p.getX(i), p.getZ(i)) >= 25);
  }
  for (const mesh of skyline.children.slice(3)) assert.equal(mesh.geometry.attributes.color?.count ?? mesh.geometry.attributes.position.count, mesh.geometry.attributes.position.count);
});

test('landmarks stand at their mapped positions with their real heights', () => {
  const { context, skyline, run } = setup();
  context.data = milan(); run('buildMilan(data)');
  assert.equal(skyline.children.length, 3);
  const radius = { duomo: 85, galleria: 25, velasca: 35, pirelli: 40, unicredit: 40, bosco: 18 };
  for (const landmark of run('MILAN_LANDMARKS')) {
    const [x, z] = run(`cityPoint(${JSON.stringify(landmark.center)}, MILAN_VIEW_CENTER)`);
    let top = -Infinity;
    for (const mesh of skyline.children) {
      const p = mesh.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) if (p.getY(i) < 300 && Math.hypot(p.getX(i) - x, p.getZ(i) - z) < radius[landmark.kind]) top = Math.max(top, p.getY(i) + 18 * 4.6);
    }
    assert.ok(Math.abs(top - landmark.height) < .6, `${landmark.name}: ${top}`);
  }
  // The Duomo is east-west, about 157 x 89 m, its facade on the piazza and the Madonnina over the crossing.
  const [dx, dz] = run('cityPoint(MILAN_LANDMARKS[0].center, MILAN_VIEW_CENTER)');
  const marble = skyline.children[0].geometry; marble.computeBoundingBox();
  const box = marble.boundingBox;
  assert.ok(Math.abs(box.max.x - box.min.x - 159) < 3, `Duomo length ${box.max.x - box.min.x}`);
  assert.ok(Math.abs(box.max.z - box.min.z - 87) < 3, `Duomo width ${box.max.z - box.min.z}`);
  assert.ok(box.min.x < dx - 78 && box.max.x > dx + 77);
  assert.ok(Math.hypot(dx, dz) > 300 && Math.hypot(dx, dz) < 450, 'the office overlooks the Duomo from a few blocks away');
  // gold at the very top
  const trim = skyline.children[2].geometry, p = trim.attributes.position, c = trim.attributes.color;
  let best = 0; for (let i = 1; i < p.count; i++) if (Math.hypot(p.getX(i) - dx, p.getZ(i) - dz) < 40 && p.getY(i) > p.getY(best)) best = i;
  assert.ok(c.getX(best) > .8 && c.getZ(best) < .4, 'the Madonnina is gilded');
  for (const mesh of skyline.children) assert.ok(finite(mesh));
  assert.ok(skyline.children[1].geometry.attributes.uv.array.every(v => v >= 0 && v <= 1));
});

test('stucco palazzi: estimated heights only replace 15 m fallbacks, terracotta roofs, warm walls', () => {
  const { context, run } = setup();
  const data = milan(); context.data = data;
  const profiles = run('data.buildings.map(b => milanProfile(b))');
  data.buildings.forEach((b, i) => { if (b.heightSource !== 'default') assert.equal(profiles[i].height, b.h); });
  assert.ok(profiles.every(p => Number.isFinite(p.height) && p.height > 0 && (!p.estimated || p.height <= 27)));
  assert.ok(profiles.filter(p => p.estimated && p.height >= 18).length > 900);
  assert.deepEqual(JSON.parse(JSON.stringify(run('data.buildings.map(b => milanProfile(b))'))), JSON.parse(JSON.stringify(profiles)));
  const warm = profiles.filter(p => { const c = new THREE.Color(p.wall); return c.r > c.b + .1; }).length;
  assert.ok(warm / profiles.length > .6, `${warm} warm facades`);
  const terracotta = profiles.filter(p => { const c = new THREE.Color(p.roof); return c.r > c.g + .1; }).length;
  assert.ok(terracotta / profiles.length > .6, `${terracotta} terracotta roofs`);
});

test('the scenic ring of blocks surrounds the snapshot without entering it, parks or landmarks', () => {
  const { context, run } = setup();
  context.data = milan();
  const parts = run('buildMilanBackdrop(data)'), offset = run('cityPoint(data.center, MILAN_VIEW_CENTER)');
  const quadrants = [0, 0, 0, 0];
  for (const g of parts.flat()) {
    g.computeBoundingBox(); const center = g.boundingBox.getCenter(new THREE.Vector3()), x = center.x - offset[0], z = center.z - offset[1];
    assert.ok(Math.max(Math.abs(x), Math.abs(z)) > 1200 + 60, `${x},${z}`);
    quadrants[(x < 0 ? 0 : 1) + (z < 0 ? 0 : 2)]++;
    for (const a of Object.values(g.attributes)) assert.ok(a.array.every(Number.isFinite));
  }
  assert.ok(quadrants.every(n => n > 300), String(quadrants));
});

test('city switching gives Milan a long view and its own credit', () => {
  const { context, run } = setup(); const credit = {};
  context.scene = { fog: {} }; context.camera = { updateProjectionMatrix() {} };
  context.skyDome = { scale: { setScalar(v) { context.dome = v; } } }; context.city = { children: [{}, {}] }; context.$ = () => credit;
  run(`setCityAtmosphere('milan')`);
  assert.equal(context.camera.far, 7500); assert.ok(context.scene.fog.far >= 6000); assert.ok(420 * context.dome < context.camera.far);
  assert.equal(context.city.children[1].visible, false);
  assert.ok(credit.textContent.includes('Monumenti stilizzati') && credit.textContent.includes('OpenStreetMap'));
});
