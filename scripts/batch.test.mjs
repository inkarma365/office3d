import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import * as THREE from 'three';

// bakeStatic (web/js/batch.js) joins the building's static meshes. These tests build the real office scene in node,
// with three.js but no WebGL, and check that the join keeps the picture and every piece that code moves at run time.
const web = new URL('../web/', import.meta.url);
const page = readFileSync(new URL('index.html', web), 'utf8');
const order = [...page.matchAll(/<script defer src="\/?(js\/[\w-]+\.js)"><\/script>/g)].map(m => m[1]);
const BUILD = order.slice(order.indexOf('js/auth.js'), order.indexOf('js/characters.js') + 1);   // the scripts that build the scene and the robots

function absorb() {
  const target = function () {};
  const self = new Proxy(target, {
    get: (_, k) => k === Symbol.toPrimitive ? () => 0 : k === Symbol.iterator ? function* () {} : k === 'then' ? undefined : self,
    set: () => true, has: () => true, apply: () => self, construct: () => self,
  });
  return self;
}

function buildOffice() {
  const sandbox = {};
  for (const n of ['document', 'localStorage', 'location', 'navigator', 'performance', 'fetch', 'matchMedia', 'setInterval', 'setTimeout',
    'addEventListener', 'requestAnimationFrame', 'URLSearchParams', 'Image', 'ResizeObserver', 'getComputedStyle', 'history']) sandbox[n] = absorb();
  sandbox.window = sandbox.self = sandbox;
  // Real three.js for the scene, a stand-in for the renderer; seeded random numbers, so every run builds the same office.
  let s = 7; Object.assign(sandbox, { devicePixelRatio: 1, Math: Object.create(Math, { random: { value: () => (s = (s * 16807) % 2147483647) / 2147483647 } }) });
  sandbox.THREE = { ...THREE, WebGLRenderer: function () { return absorb(); } };
  sandbox.uiPrefs = { crew: 'robots' };
  const ctx = vm.createContext(sandbox);
  for (const f of BUILD) {
    try { new vm.Script(readFileSync(new URL(f, web), 'utf8'), { filename: f }).runInContext(ctx); }
    catch (e) { if (!f.startsWith('js/skyline') || e.name === 'ReferenceError' || e.name === 'SyntaxError') throw e; }   // the city needs more of a browser: not tested here
  }
  return { ctx, run: code => vm.runInContext(code, ctx) };
}

const meshes = root => { const out = []; root.traverse(o => { if (o.isMesh) out.push(o); }); return out; };
const shown = o => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
// What the shown meshes draw, per material and shadow flags: how many triangles, their area, where they are and which
// way they face (sums of centroids, squared centroids and area-weighted face normals). Equal sums mean the same picture.
function drawn(roots, keyOf = m => m.material.uuid) {
  const out = {}, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (const r of roots) { r.updateMatrixWorld(true);
    for (const m of meshes(r).filter(shown)) { const g = m.geometry, p = g.attributes.position, count = g.index ? g.index.count : p.count, at = k => g.index ? g.index.getX(k) : k;
      const e = out[keyOf(m) + (m.castShadow ? ' casts' : '') + (m.receiveShadow ? ' receives' : '')] ||= [0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (let k = 0; k < count; k += 3) {
        a.fromBufferAttribute(p, at(k)).applyMatrix4(m.matrixWorld); b.fromBufferAttribute(p, at(k + 1)).applyMatrix4(m.matrixWorld); c.fromBufferAttribute(p, at(k + 2)).applyMatrix4(m.matrixWorld);
        n.crossVectors(b.clone().sub(a), c.clone().sub(a));                // twice the area, along the face normal
        const x = (a.x + b.x + c.x) / 3, y = (a.y + b.y + c.y) / 3, z = (a.z + b.z + c.z) / 3;
        [1, n.length(), x, y, z, x * x + y * y + z * z, n.x, n.y, n.z].forEach((v, i) => { e[i] += v; });
      } } }
  return out;
}
const close = (A, B) => Object.keys(A).length === Object.keys(B).length && Object.entries(A).every(([k, a]) => B[k] && a.every((v, i) => Math.abs(v - B[k][i]) <= 1e-3 * (1 + Math.abs(v))));

test('baking keeps every triangle where it was, with its material and shadow flags, in far fewer meshes', () => {
  const { run } = buildOffice();
  const roots = run('[interior, shell, building]');
  const before = drawn(roots), count = roots.reduce((n, r) => n + meshes(r).length, 0);
  const res = run('[interior, shell, building].map(bakeStatic)');
  const after = drawn(roots), now = roots.reduce((n, r) => n + meshes(r).length, 0);
  assert.ok(close(after, before), 'the joined meshes draw something else than before');
  assert.ok(res.every(r => r.from > r.to));
  assert.ok(now < count / 4, `${now} meshes after baking, ${count} before`);
  // Plain meshes, no BatchedMesh: they draw the same with or without the WEBGL_multi_draw extension.
  assert.ok(roots.every(r => meshes(r).every(m => m.constructor === THREE.Mesh)));
});

test('pieces that move, hide or are clicked stay their own objects in the scene', () => {
  const { run } = buildOffice();
  run('[interior, shell, building].forEach(bakeStatic)');
  const inScene = o => { for (let p = o; p; p = p.parent) if (p.isScene) return true; return false; };
  const live = run(`[lift.l, lift.r, term.mesh, board.mesh, arcade.stick, ...hoops.flatMap(h => [h.ball, h.net]), extraPlants, roofGroup,
    PARTY.group, PARTY.booth, ...PARTY.more.map(m => m.g), ...PARTY.decks, ...PARTY.flames, ...PARTY.tiles, ...PARTY.beams.map(b => b.yaw),
    PARTY.dj.pivot, PARTY.dj.head, PARTY.dj.armL, PARTY.barkeep.armR, ...deskShelves]`);
  for (const o of live) assert.ok(inScene(o), `${o.type} ${o.name} left the scene`);
  for (const o of [run('lift.l'), run('term.mesh'), run('hoops[0].ball')]) assert.ok(o.isMesh && o.geometry.attributes.position.count > 0);
  // A chair turns with its sitter: all of it stays inside its own group.
  const chairs = run('Object.values(SPOTS).flat().filter(s => s.chair).map(s => s.chair)');
  assert.equal(chairs.length, 22);
  for (const c of chairs) { assert.ok(inScene(c)); assert.ok(meshes(c).length >= 1 && meshes(c).length <= 2, 'a chair is one or two meshes'); }
  // Each desk chair keeps its own material, which the desk owner's colour is written to.
  for (const s of run('deskSeats')) assert.ok(meshes(s.chair).some(m => m.material === s.chairMat));
});

test('a theme change still re-colours the joined meshes: they keep the shared materials', () => {
  const { run } = buildOffice();
  run('[interior, shell, building].forEach(bakeStatic)');
  const users = new Set(); run('interior').traverse(o => { if (o.isMesh) users.add(o.material); });
  for (const k of ['floor', 'oak', 'black', 'fabric', 'leather', 'bezel']) assert.ok(users.has(run(`mats.${k}`)), `mats.${k} is still used`);
});

test('robots: joined per joint, the same picture in any pose, and a robot that leaves keeps the shared geometry of its twin', () => {
  const { ctx, run } = buildOffice();
  const disposed = new Set(), watch = g => g.addEventListener('dispose', () => disposed.add(g));
  const pose = a => { a.armL.rotation.set(-1.2, 0, -.3); a.armR.rotation.set(.4, 0, .5); a.hips[0].rotation.x = -1.45; a.head.rotation.set(.2, .4, 0);
    for (const sh of [a.armL, a.armR]) { const u = sh.userData; u.elbow.rotation.x = -1; u.upper.scale.y = u.fore.scale.y = 1.3; u.elbow.position.y = -.26; u.hand.position.y = -.26; }
    a.laptop.visible = a.coffee.visible = true; a.g.updateMatrixWorld(true); };
  for (const body of ['round', 'tall', 'compact', 'orbita', 'prisma', 'modulo']) for (const accessories of [[], ['headphones', 'scarf'], ['antenna', 'glasses', 'backpack']]) {
    ctx.look = { body, face: 'classic', color: '#E4572E', trim: '#15212A', accent: '#2B59C3', accessories, intern: false };
    const bake = ctx.bakeRig; ctx.bakeRig = () => {};           // the same robot, not joined, for the reference picture
    const plain = run(`createAgent({ name: 'P', kind: 'main', color: '#E4572E', look })`);
    ctx.bakeRig = bake;
    const joined = run(`createAgent({ name: 'J', kind: 'main', color: '#E4572E', look })`);
    pose(plain); pose(joined);
    // Each robot has its own materials: compare them by what they look like.
    const look = m => m.material.type + m.material.color.getHexString() + m.material.roughness + (m.material.map ? 'map' : '');
    assert.ok(close(drawn([joined.rig], look), drawn([plain.rig], look)), `${body} ${accessories}: the joined robot draws something else`);
    assert.ok(meshes(joined.rig).length < meshes(plain.rig).length, `${body}: no fewer meshes`);
  }
  // Two robots of the same model share their geometry; when one leaves, the other's stays whole.
  ctx.look = { body: 'modulo', face: 'classic', color: '#E4572E', trim: '#15212A', accent: '#2B59C3', accessories: ['headphones'], intern: false };
  const [a, b] = run(`[createAgent({ name: 'A', kind: 'main', color: '#E4572E', look }), createAgent({ name: 'B', kind: 'main', color: '#2B59C3', look })]`);
  const geosB = new Set(); b.g.traverse(o => { if (o.geometry) { geosB.add(o.geometry); watch(o.geometry); } });
  const geosA = new Set(); a.g.traverse(o => { if (o.geometry) { geosA.add(o.geometry); watch(o.geometry); } });
  assert.ok([...geosA].filter(g => geosB.has(g)).length > 15, 'robots of one model share their geometry');
  ctx.leaving = a; run('releaseRig(leaving.g)');
  assert.equal([...geosB].filter(g => disposed.has(g)).length, 0, 'a robot that left freed geometry another robot still draws');
  ctx.colour = b; run(`setAgentColor(colour, '#6CB26B')`);   // a new look rebuilds the rig: the old shared pieces go when nobody uses them
  assert.ok([...geosB].filter(g => !geosA.has(g)).every(g => disposed.has(g)), 'the rebuilt robot kept GPU memory nobody draws');
});
