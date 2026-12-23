import assert from 'node:assert/strict';
import { between } from './office-source.mjs';
import vm from 'node:vm';
import test from 'node:test';
import * as THREE from 'three';   // three.js has only named exports (ES module)

const source = between;
test('the rent dialog calls each robot model by the name the character page uses', () => {
  const labels = vm.runInNewContext(`${between('const CLASSIC_BODIES', 'const FACE_STYLES')}\nObject.fromEntries(Object.entries(BODIES).map(([k, b]) => [k, b.label]))`);
  const offered = vm.runInNewContext(`${between('const catRobots', 'const catVisible')}\ncatRobots`);
  assert.ok(offered.length >= 6);
  for (const [key, name] of offered) assert.equal(name, labels[key], key);
});

function setup() {
  const context = vm.createContext({ THREE, M: color => new THREE.MeshStandardMaterial({ color }) });
  vm.runInContext(source('const ANIMALS =', '// A look that stays'), context);
  vm.runInContext(source('function part(', 'function roundedBox'), context);
  vm.runInContext(source('function buildAnimal(', 'function hexA'), context);
  return { context, run: code => vm.runInContext(code, context) };
}

test('all six pet heads and tails have finite geometry and expressive faces', () => {
  const { context, run } = setup();
  for (const species of run('Object.keys(ANIMALS)')) {
    context.a = { name: 'Ada', look: { species }, head: new THREE.Group(), pivot: new THREE.Group(), ears: [], state: 'working', animT: 1, blink: 0 };
    run('buildAnimal(a, ANIMALS[petSpecies(a)], M(ANIMALS[petSpecies(a)].fur))');
    assert.equal(context.a.animalEyes.length, 2);
    for (const group of [context.a.head, context.a.tail]) group.traverse(o => {
      if (o.geometry) assert.ok([...o.geometry.attributes.position.array].every(Number.isFinite), species);
    });
    run('drawAnimalFace(a)'); const working = context.a.animalEyes[0].scale.y;
    context.a.blink = .1; run('drawAnimalFace(a)');
    assert.ok(context.a.animalEyes[0].scale.y < working);
    context.a.blink = 0; context.a.state = 'waiting'; run('drawAnimalFace(a)');
    assert.ok(context.a.animalEyes[0].scale.y > working);
    context.a.state = 'error'; run('drawAnimalFace(a)');
    assert.equal(context.a.animalMouth.rotation.z, Math.PI);
  }
});

test('default pets are stable between visits and invalid species fall back to a real pet', () => {
  const { context, run } = setup();
  context.a = { name: 'Ada', cwd: '/repo', look: {} };
  const species = run('petSpecies(a)');
  context.a.name = 'Renamed'; assert.equal(run('petSpecies(a)'), species);
  context.a.look.species = 'missing'; assert.equal(run('petSpecies(a)'), species);
  context.a.look.species = 'maltese'; assert.equal(run('petSpecies(a)'), 'maltese');
  context.sub = { name: 'Explorer', look: {}, parent: context.a };
  assert.equal(run('petSpecies(sub)'), 'maltese');
});

test('Rocca uses one instance buffer, rolls forward, turns and stays still at rest', () => {
  const { context, run } = setup();
  vm.runInContext(source('function updateRoccaTracks(', 'function buildAnimal('), context);
  const links = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 32);
  context.tracks = { links, phases: [0, 0], matrix: new THREE.Matrix4() };
  run('updateRoccaTracks(tracks, 0, 0, true)');
  const start = links.instanceMatrix.array.slice();
  assert.ok(start.every(Number.isFinite));
  run('updateRoccaTracks(tracks, .18, 0)');
  assert.equal(context.tracks.phases[0], context.tracks.phases[1]);
  assert.notDeepEqual(links.instanceMatrix.array, start);
  const version = links.instanceMatrix.version;
  run('updateRoccaTracks(tracks, 0, 0)');
  assert.equal(links.instanceMatrix.version, version);
  run('updateRoccaTracks(tracks, 0, .3)');
  assert.ok(context.tracks.phases[0] > .18 && context.tracks.phases[1] < .18);
});
