import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { between } from './office-source.mjs';

// A robot on another floor is not drawn, so only its look may stop: the walk, the arrival and the timers go on.
const lookCalls = [];
const context = vm.createContext({
  performance, Math, lookCalls, curFloor: 'a', roofGroup: { visible: false }, reduced: false, showLabels: true, hideTags: false, viewMode: 'floor',
  renderer: { xr: { isPresenting: false } }, simTime: 0, sceneT: { screenOff: '#000' }, STATUS: { waiting: { hex: '#fa0' } },
  COFFEE_MS: 1000, SKID: 3, SPRINT: 2, lerpAngle: (x, y, k) => x + (y - x) * k, yawOf: () => 0, pathLeft: () => 1, dustBurst() {}, puff() {}, rand: () => 1,
  animateLook: (...args) => lookCalls.push(args),
});
vm.runInContext(between('function updateAgent', 'function animateLook'), context);

const robot = (floor, over = {}) => ({
  g: { position: { x: 0, z: 0 }, rotation: {}, scale: { setScalar() {} }, visible: true }, floor, path: [], spot: null, yaw: 0, appear: 1, scale: 1, animT: 0,
  label: { visible: false }, state: 'working', pose: 'idle', ...over,
});
const tick = (a, n, dt = .05) => { for (let i = 0; i < n; i++) context.updateAgent(a, dt, dt); };

test('a robot on a hidden floor still walks, arrives and calls its callback', () => {
  let arrived = 0;
  const a = robot('b', { path: [{ x: 5, y: 0 }, { x: 5, y: 5 }], arrive: () => arrived++ });
  tick(a, 200);
  assert.equal(a.g.visible, false);
  assert.equal(a.path.length, 0);
  assert.deepEqual([a.g.position.x, a.g.position.z], [5, 5]);
  assert.equal(arrived, 1);
  assert.equal(a.arrive, null);
});

test('a hidden robot does no look work, and says its look is stale', () => {
  lookCalls.length = 0;
  const a = robot('b');
  tick(a, 10);
  assert.equal(lookCalls.length, 0);
  assert.equal(a.lookStale, true);
  assert.ok(a.animT > .4, 'the animation clock keeps running');
});

test('the first drawn frame snaps the look; the next ones smooth it', () => {
  const a = robot('b');
  tick(a, 5);
  context.curFloor = 'b';
  lookCalls.length = 0;
  tick(a, 3);
  context.curFloor = 'a';
  assert.deepEqual(lookCalls.map(c => c[5]), [true, false, false]);
});

test('timers and approvals run on a hidden floor', () => {
  let resolved = null;
  const a = robot('b', { approval: { live: false, deadline: 1, resolve: how => { resolved = how; } }, spot: { type: 'coffee' } });
  context.simTime = 2;
  tick(a, 1);
  context.simTime = 0;
  assert.equal(resolved, 'auto');
  assert.ok(a.coffeeUntil > 0, 'a coffee taken on another floor is still held when the floor is shown');
  const nod = robot('b', { chat: 'listen', nodT: 0, spot: { type: 'counter' } });
  tick(nod, 4);
  assert.ok(nod.nodT > .15, 'the nod goes on');
});

test('a waiting robot on the floor on screen still flashes its desk screen, even when it is the roof that hides it', () => {
  const screen = { color: { set(c) { this.v = c; } } };
  const a = robot('a', { state: 'waiting', spot: { screen }, onRoof: true });
  tick(a, 1);
  assert.equal(a.g.visible, false);
  assert.ok(screen.color.v);
});
