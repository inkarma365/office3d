// The platform guide (web/guida.html): its data block must stay valid and complete.
// A failure message says what to edit. See "The platform guide" in AGENTS.md.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const html = read('web/guida.html');
const block = /<script type="application\/json" id="guida-dati">([\s\S]*?)<\/script>/.exec(html);
const FIX = 'Edit the "guida-dati" block in web/guida.html. ';

function data() {
  assert.ok(block, FIX + 'The block (script type application/json, id guida-dati) is missing.');
  try { return JSON.parse(block[1]); } catch (e) { assert.fail(FIX + 'The block is not valid JSON: ' + e.message); }
}
const voci = d => d.sezioni.flatMap(s => s.voci);
const realDate = s => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (!m) return false;
  const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return t.getUTCFullYear() === +m[1] && t.getUTCMonth() === +m[2] - 1 && t.getUTCDate() === +m[3];
};
// The keys of BODIES and CITIES are read from the source text with a small regex: the scripts in web/js share one
// global scope and cannot be imported, and running them needs a browser. The tests of characters.js do the same
// kind of cut-out; here only the key names matter.
function bodyKeys() {
  const src = read('web/js/characters.js'), keys = new Set();
  // Every top-level list whose name ends in BODIES, so a model added in a new list is found too.
  for (const m of src.matchAll(/^const (\w*BODIES) = \{/gm)) {
    let depth = 0, i = m.index + m[0].length - 1, end = i;
    for (; end < src.length; end++) { if (src[end] === '{') depth++; else if (src[end] === '}' && --depth === 0) break; }
    for (const k of src.slice(i, end).matchAll(/(?:^|[\s,{])(\w+):\s*\{\s*label:/g)) keys.add(k[1]);
  }
  assert.ok(keys.size >= 6, 'Found too few body models in web/js/characters.js: update the reader in scripts/guide.test.mjs.');
  return [...keys];
}
function cityKeys() {
  const m = /const CITIES = \{([^}]*)\}/.exec(read('web/js/skyline-cities.js'));
  assert.ok(m, 'Cannot find CITIES in web/js/skyline-cities.js: update scripts/guide.test.mjs.');
  return [...m[1].matchAll(/(\w+)\s*:/g)].map(k => k[1]);
}

test('the guide data parses, ids are unique and news point to real voci', () => {
  const d = data(), seen = new Set();
  for (const v of voci(d)) {
    assert.ok(v.id && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v.id), FIX + 'Bad voce id: ' + v.id);
    assert.ok(!seen.has(v.id), FIX + 'Two voci have the id "' + v.id + '". Ids must be unique.');
    assert.ok(!['novita', 'in-arrivo'].includes(v.id), FIX + 'The id "' + v.id + '" is used by the page itself.');
    seen.add(v.id);
    assert.ok(['attivo', 'prova', 'demo'].includes(v.stato), FIX + 'Voce "' + v.id + '": stato must be attivo, prova or demo, not "' + v.stato + '".');
  }
  for (const n of d.novita) for (const id of n.voci || []) assert.ok(seen.has(id), FIX + 'The news "' + n.titolo + '" points to the voce "' + id + '", which does not exist.');
  assert.ok(Array.isArray(d.inArrivo), FIX + '"inArrivo" must be a list.');
});

test('all dates are real and none is later than "aggiornato"', () => {
  const d = data(), dates = [['aggiornato', d.aggiornato], ...d.novita.map(n => ['novita "' + n.titolo + '"', n.data]), ...voci(d).filter(v => v.dal).map(v => ['voce "' + v.id + '" (dal)', v.dal])];
  for (const [what, s] of dates) assert.ok(realDate(s), FIX + what + ' has no real date (YYYY-MM-DD): ' + s);
  assert.equal(d.aggiornato, d.novita[0].data, FIX + 'Set "aggiornato" to the date of the first (newest) entry of "novita", and add the entry at the TOP.');
  for (const [what, s] of dates) assert.ok(s <= d.aggiornato, FIX + what + ' is later than "aggiornato" (' + d.aggiornato + '). Raise "aggiornato" and add a news entry.');
  for (let i = 1; i < d.novita.length; i++) assert.ok(d.novita[i - 1].data >= d.novita[i].data, FIX + '"novita" must be newest first.');
});

test('each robot body model and each city has exactly one voce', () => {
  const d = data();
  const robots = voci(d).filter(v => v.scheda && v.scheda.tipo === 'robot' && v.scheda.modello && v.etichette.includes('modello'));
  const cities = voci(d).filter(v => v.scheda && v.scheda.tipo === 'citta');
  for (const [list, keys, field, where] of [[robots, bodyKeys(), 'modello', 'BODIES in web/js/characters.js'], [cities, cityKeys(), 'citta', 'CITIES in web/js/skyline-cities.js']]) {
    for (const k of keys) assert.equal(list.filter(v => v.scheda[field] === k).length, 1, FIX + 'There must be exactly one voce with scheda.' + field + ' "' + k + '" (' + where + '). Add or fix it.');
    for (const v of list) assert.ok(keys.includes(v.scheda[field]), FIX + 'The voce "' + v.id + '" names "' + v.scheda[field] + '", which is not in ' + where + '. Remove or rename the voce.');
  }
});

test('the guide page stays one self-contained file', () => {
  const page = html.replace(block[0], '');
  assert.ok(!/<script[^>]*\ssrc=/i.test(page), 'web/guida.html must not load a script (no <script src).');
  assert.ok(!/<link[^>]*rel=["']?stylesheet/i.test(page) && !/<link[^>]*\shref=["']?https?:/i.test(page), 'web/guida.html must not link a stylesheet or an outside file (no <link>).');
  assert.ok(!/\bfetch\s*\(|\bimport\s*\(/.test(page), 'web/guida.html must not use fetch( or import(.');
  assert.ok(!/\ssrc=["']?https?:\/\//i.test(page), 'web/guida.html must not use an outside address in a src attribute. Pictures come from web/guida/, with a relative path.');
});

test('the guide has no inline event handler and every picture exists', () => {
  const page = html.replace(block[0], '');
  // Look at HTML tags only: the page script has words such as "onlyVoci =" that are not attributes.
  assert.ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(page.replace(/<script[\s\S]*?<\/script>/gi, '')),'web/guida.html must not use an inline event handler attribute (onclick= and the like): the server\'s Content-Security-Policy blocks them. Use addEventListener in the page script.');
  assert.ok(!/javascript:/i.test(page), 'web/guida.html must not use javascript: links: the server\'s Content-Security-Policy blocks them.');
  const d = data(), pics = [d.intro.immagine, ...d.sezioni.map(s => s.immagine)].filter(Boolean);
  for (const p of pics) {
    assert.ok(!/^[a-z]+:|^\//i.test(p.src), FIX + 'The picture "' + p.src + '" must have a relative path (guida/name.webp).');
    assert.ok(fs.existsSync(new URL('../web/' + p.src, import.meta.url)), FIX + 'The picture "' + p.src + '" does not exist under web/. Put the file in web/guida/.');
  }
});
