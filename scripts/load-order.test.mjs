import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

// The scripts in web/js share one global scope and run in the order web/index.html lists them. A script that uses
// at load time something a later script declares crashes the page, and only the slow browser tests would notice.
// Here the scripts run in that order inside node:vm, with browser objects replaced by stubs that answer anything,
// so the only errors left are ReferenceErrors: a name that isn't declared yet, or a const/let still in its TDZ.
const web = new URL('../web/', import.meta.url);
const page = readFileSync(new URL('index.html', web), 'utf8');
const pageOrder = [...page.matchAll(/<script defer src="\/?(js\/[\w-]+\.js)"><\/script>/g)].map(m => m[1]);
const sources = new Map(pageOrder.map(f => [f, readFileSync(new URL(f, web), 'utf8')]));

// An object that accepts any property, call, construction, iteration or arithmetic.
function absorb() {
  const target = function () {};
  const self = new Proxy(target, {
    get: (_, k) => k === Symbol.toPrimitive ? () => 0 : k === Symbol.iterator ? function* () {}
      : k === 'then' ? undefined : self,
    set: () => true, has: () => true, apply: () => self, construct: () => self,
  });
  return self;
}

const stubNames = ['document', 'window', 'localStorage', 'sessionStorage', 'location', 'navigator', 'THREE', 'history',
  'performance', 'screen', 'fetch', 'EventSource', 'WebSocket', 'Audio', 'AudioContext', 'webkitAudioContext', 'URL',
  'URLSearchParams', 'Image', 'XMLHttpRequest', 'Notification', 'matchMedia', 'getComputedStyle', 'alert', 'confirm',
  'prompt', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'setInterval', 'clearTimeout',
  'clearInterval', 'addEventListener', 'removeEventListener', 'ResizeObserver', 'IntersectionObserver',
  'MutationObserver', 'FileReader', 'Blob', 'BroadcastChannel', 'Worker', 'indexedDB', 'crypto', 'self', 'top', 'parent', 'visualViewport'];

// Runs the scripts in `order`; returns the load-time ReferenceErrors as "file: message" lines.
export function loadErrors(order, read = f => sources.get(f)) {
  const sandbox = {};
  for (const n of stubNames) sandbox[n] = absorb();
  sandbox.window = sandbox.self = sandbox.top = sandbox.parent = sandbox;
  Object.assign(sandbox, { devicePixelRatio: 1, innerWidth: 1280, innerHeight: 800, outerWidth: 1280, outerHeight: 800 });
  sandbox.setTimeout = sandbox.setInterval = () => 0;
  sandbox.requestAnimationFrame = () => 0;
  const ctx = vm.createContext(sandbox);
  const declared = n => [...sources.values()].some(s =>
    new RegExp(String.raw`^\s*(?:async\s+)?(?:function\*?|var|let|const|class)\s+${n.replace(/\$/g, '\\$')}\b`, 'm').test(s));
  const found = [];
  for (const file of order) {
    try { new vm.Script(read(file), { filename: file }).runInContext(ctx, { timeout: 2000 }); }
    catch (e) {
      if (e.name !== 'ReferenceError') continue; // a stub's TypeError etc. says nothing about the order
      const name = /^(?:Cannot access '([^']+)'|([\w$]+) is not defined)/.exec(e.message);
      const n = name && (name[1] || name[2]);
      if (n && !name[1] && !declared(n)) found.push(`${file}: ${e.message} (a browser global the test lacks a stub for: add it to stubNames in scripts/load-order.test.mjs)`);
      else found.push(`${file}: ${e.message}`);
    }
  }
  return found;
}

test('no office script uses at load time a name that a later script declares', () => {
  assert.ok(pageOrder.length > 10, 'found no scripts in web/index.html');
  assert.deepEqual(loadErrors(pageOrder), [],
    'A script uses at load time a global declared later. Move the script after the one that declares it.');
});

test('the order check catches scripts moved too early', () => {
  const moveBefore = (file, before) => {
    const order = pageOrder.filter(f => f !== file);
    order.splice(order.indexOf(before), 0, file);
    return order;
  };
  assert.ok(loadErrors(moveBefore('js/skyline.js', 'js/core.js')).length, 'skyline.js before core.js went unnoticed');
  assert.ok(loadErrors(moveBefore('js/office3d.js', 'js/ui.js')).length, 'office3d.js before ui.js went unnoticed');
});

test('office3d.js comes after ui.js and watchdogs.js, skyline-tiles.js after the skyline files, boot.js is last, auth.js and core.js come first', () => {
  const at = f => { const i = pageOrder.indexOf(f); assert.ok(i >= 0, `${f} is not loaded by index.html`); return i; };
  assert.ok(at('js/batch.js') === at('js/core.js') + 1 && at('js/batch.js') < at('js/world.js'), 'batch.js comes right after core.js: the scene files add their meshes to its interior group');
  assert.ok(at('js/office3d.js') > at('js/ui.js'), 'office3d.js replaces toast from ui.js: load it after');
  const skylines = pageOrder.filter(f => /^js\/skyline-(?!tiles)/.test(f));
  assert.ok(skylines.every(f => at('js/skyline-tiles.js') > at(f)), 'skyline-tiles.js uses the Milan and city helpers: load it after every skyline-*.js');
  assert.ok(at('js/office3d.js') > at('js/watchdogs.js'), 'office3d.js replaces chime from watchdogs.js: load it after');
  assert.ok(at('js/nina.js') > at('js/office3d.js'), 'nina.js uses the lobby and its chat: load it after office3d.js');
  assert.ok(at('js/catalog.js') > at('js/office3d.js'), 'catalog.js uses the lobby (O3D_MODE) and the creator portraits: load it after office3d.js');
  assert.equal(pageOrder.at(-1), 'js/boot.js', 'boot.js starts the app and must be the last script');
  const others = pageOrder.filter(f => f !== 'js/auth.js' && f !== 'js/core.js');
  const firstOther = Math.min(...others.map(at));
  assert.ok(at('js/auth.js') < firstOther, 'auth.js must come before the other scripts');
  assert.ok(at('js/core.js') < firstOther, 'core.js must come before the other scripts');
});

// three.js is an ES module (js/three-global.js sets the global THREE). Module scripts run after the page is parsed, so
// each classic script needs `defer` to run after it, in page order. A tag without `defer` would run before THREE exists.
for (const name of ['index.html', 'atelier.html']) {
  test(`${name}: the THREE module comes first and every other script has defer`, () => {
    const html = readFileSync(new URL(name, web), 'utf8');
    const tags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].map(m => ({ attrs: m[1].trim(), body: m[2].trim() }));
    assert.ok(tags.length >= 2, `found no scripts in ${name}`);
    assert.match(tags[0].attrs, /^type="module" src="\/?js\/three-global\.js"$/, 'the first script must be the THREE module');
    for (const t of tags.slice(1)) {
      assert.equal(t.body, '', `an inline script runs before THREE exists: ${t.body.slice(0, 60)}`);
      assert.match(t.attrs, /^defer src="\/?js\/[\w-]+\.js"$/, `a script without defer: <script ${t.attrs}>`);
    }
    assert.doesNotMatch(html, /cdnjs|three\.min\.js/, 'three.js comes only from /vendor/, never from a CDN');
  });
}
