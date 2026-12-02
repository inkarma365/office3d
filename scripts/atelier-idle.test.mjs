import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// The atelier is still most of the time. It must draw when something changed, and must never stop half-way through a move.
const source = readFileSync(new URL('../web/js/atelier.js', import.meta.url), 'utf8').replace(/^\uFEFF/, '');

function boot({ reduce = false } = {}) {
  const log = { renders: 0, loop: null, resize: null, canvas: {}, fontsDone: null };
  class Obj {
    position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    rotation = { x: 0, y: 0, z: 0 };
    scale = { x: 1, y: 1, z: 1, set() {}, setScalar() {} };
    add() {} lookAt() {} updateProjectionMatrix() {} convertSRGBToLinear() { return this; }
    shadow = { mapSize: { set() {} }, camera: {} };
  }
  class Plain { constructor() { this.parameters = {}; } convertSRGBToLinear() { return this; } }
  class Renderer {
    shadowMap = {};
    domElement = { setAttribute() {}, setPointerCapture() {}, addEventListener(type, fn) { log.canvas[type] = fn; } };
    setPixelRatio() {} setSize() {} setAnimationLoop(fn) { log.loop = fn; }
    render() { log.renders++; }
  }
  const THREE = new Proxy({ WebGLRenderer: Renderer, Scene: Obj, Mesh: Obj, Group: Obj, DirectionalLight: Obj, HemisphereLight: Obj, OrthographicCamera: Obj,
    MathUtils: { clamp: (v, a, b) => Math.min(b, Math.max(a, v)) }, Vector3: Plain }, { get: (t, k) => k in t ? t[k] : Plain });
  const el = () => ({ onclick: null, append() {}, setAttribute() {}, querySelectorAll: () => [], clientWidth: 800, clientHeight: 600, textContent: '' });
  const els = {};
  const document = {
    querySelector: sel => els[sel] ||= el(),
    createElement: () => ({ getContext: () => ({ createImageData: () => ({ data: { set() {} , length: 0 } }), putImageData() {} }) }),
    fonts: { ready: { then: fn => { log.fontsDone = fn; } } },
  };
  const context = vm.createContext({ THREE, document, matchMedia: () => ({ matches: reduce }), performance, Math, window: { devicePixelRatio: 1 },
    ResizeObserver: class { constructor(fn) { log.resize = fn; } observe() {} }, addEventListener() {} });
  vm.runInContext(source, context);
  const frame = t => log.loop(t);
  frame(0); log.resize();                                     // what the browser does as the page opens
  return { log, els, frame };
}

test('a still scene draws its first frame and then nothing', () => {
  const { log, frame } = boot();
  for (let t = 16; t < 2000; t += 16) frame(t);
  assert.ok(log.renders >= 1 && log.renders <= 3, `${log.renders} frames while still`);
  const at = log.renders;
  for (let t = 2000; t < 5000; t += 16) frame(t);
  assert.equal(log.renders, at);
});

test('turning the camera draws until the camera has arrived, then stops on the final frame', () => {
  const { log, els, frame } = boot();
  for (let t = 16; t < 500; t += 16) frame(t);
  const still = log.renders;
  els['#atelier-left'].onclick();
  frame(600); assert.equal(log.renders, still + 1);
  for (let t = 616; t < 6000; t += 16) frame(t);
  const arrived = log.renders;
  assert.ok(arrived > still + 5, 'it eased over several frames');
  for (let t = 6000; t < 8000; t += 16) frame(t);
  assert.equal(log.renders, arrived, 'and then it rests');
});

test('the greeting draws for its whole length and the frame after it puts the arm back', () => {
  const { log, els, frame } = boot();
  frame(100);
  const was = log.renders;
  els['#atelier-wave'].onclick();
  const greetAt = performance.now();
  let n = 0;
  for (let t = greetAt; t < greetAt + 1700; t += 16) { frame(t); n++; }
  assert.equal(log.renders - was, n, 'a frame for each step of the wave');
  frame(greetAt + 2000);
  const done = log.renders;
  assert.equal(done - was, n + 1, 'the last frame, with the arm at rest');
  for (let t = greetAt + 2016; t < greetAt + 4000; t += 16) frame(t);
  assert.equal(log.renders, done);
});

test('taking a seat moves the guest to the chair before anything stops', () => {
  const { log, els, frame } = boot();
  frame(100);
  els['#atelier-seat'].onclick();
  let last = 0;
  for (let t = 116; t < 8000; t += 16) { const before = log.renders; frame(t); if (log.renders > before) last = t; }
  assert.ok(last > 300, 'it kept drawing while the guest walked');
  assert.ok(last < 4000, 'and stopped soon after it arrived');
});

test('a resize, a late font and a restored context each ask for a frame', () => {
  const { log, frame } = boot();
  for (let t = 16; t < 300; t += 16) frame(t);
  let n = log.renders;
  log.resize(); frame(400); assert.equal(log.renders, ++n);
  log.fontsDone(); frame(416); assert.equal(log.renders, ++n);
  log.canvas.webglcontextrestored(); frame(432); assert.equal(log.renders, ++n);
  frame(448); assert.equal(log.renders, n);
});

test('with reduced motion the camera and the guest jump to their place in one frame', () => {
  const { log, els, frame } = boot({ reduce: true });
  frame(50);
  els['#atelier-left'].onclick(); els['#atelier-seat'].onclick();
  const was = log.renders;
  for (let t = 100; t < 1000; t += 16) frame(t);
  assert.ok(log.renders - was <= 2);
});
