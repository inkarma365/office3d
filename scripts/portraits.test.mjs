import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { between } from './office-source.mjs';

// The creator's portraits: drawn only when it can be seen, only for the robot they belong to, and forgotten with it.
const make = ({ open = true, hidden = false } = {}) => {
  const made = [];
  const els = [];
  const box = {
    querySelector: sel => els.find(e => e.dataset.face) || null,
    querySelectorAll: () => els.filter(e => e.dataset.face),
  };
  const context = vm.createContext({
    made, esc: s => s, appBadge: () => '', panelOpen: () => open,
    $: sel => sel === '#tab-custom' ? { hidden } : box,
    agents: [{ id: 'a1', name: 'Ada' }, { id: 'a2', name: 'Bo' }],
    faceImg: a => { made.push(a.id); return `<img data-for="${a.id}">`; },
  });
  vm.runInContext(between('const customVisible', 'function buildCustomize'), context);
  const el = id => { const e = { dataset: { face: id }, innerHTML: '', removeAttribute(k) { delete this.dataset.face; } }; els.push(e); return e; };
  return { context, made, el, run: () => vm.runInContext('fillCustomFaces()', context) };
};

test('no portrait is drawn while the creator is hidden', () => {
  for (const state of [{ open: false }, { hidden: true }]) {
    const t = make(state); t.el('a1'); t.el('a2'); t.run();
    assert.deepEqual(t.made, []);
  }
});

test('when the creator is shown each robot gets its own portrait, once', () => {
  const t = make(); const e1 = t.el('a1'), e2 = t.el('a2'); t.run(); t.run();
  assert.deepEqual(t.made, ['a1', 'a2']);
  assert.equal(e1.innerHTML, '<img data-for="a1">'); assert.equal(e2.innerHTML, '<img data-for="a2">');
});

test('a robot that has left gets no portrait', () => {
  const t = make(); t.el('gone'); const e = t.el('a2'); t.run();
  assert.deepEqual(t.made, ['a2']);
  assert.equal(e.innerHTML, '<img data-for="a2">');
});

test('a robot\'s cached portraits are dropped with it, and only its own', () => {
  const context = vm.createContext({ faceCache: new Map([['a1|done', 1], ['a1|waiting', 2], ['a10|done', 3], ['a2|done', 4]]), faceImg: null });
  vm.runInContext(between('const forgetFaces', 'const faceImg'), context);
  vm.runInContext(`forgetFaces({ id: 'a1' })`, context);
  assert.deepEqual([...vm.runInContext('[...faceCache.keys()]', context)], ['a10|done', 'a2|done']);
});
