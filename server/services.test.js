// The price list: the default one is valid, a wrong one is refused with a clear reason, and the server does the sums.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SERVICES, hasItems, priceChoice, publicServices, servicesError, servicesText } from './services.js';

const copy = () => structuredClone(DEFAULT_SERVICES);
const all = DEFAULT_SERVICES.flatMap(s => s.voci), one = code => all.find(v => v.codice === code);

test('the default list has the six services, each with priced items', () => {
  assert.equal(servicesError(DEFAULT_SERVICES), '');
  assert.deepEqual(DEFAULT_SERVICES.map(s => s.id), ['siti-web', 'seo', 'marketing', 'social', 'grafiche', 'agenti-ai']);
  assert.ok(DEFAULT_SERVICES.every(s => s.voci.length));
  // An hour is worth about the same everywhere: a slip in a price or in the hours shows here.
  for (const v of all) { const hour = v.prezzo_cents / 100 / v.ore; assert.ok(hour >= 40 && hour <= 160, `${v.codice}: ${hour} €/h`); }
});

test('a wrong list is refused in Italian', () => {
  for (const [change, re] of [[l => { l[0].voci[0].prezzo_cents = 0; }, /maggiore di zero/], [l => { l[0].voci[0].prezzo_cents = 10.5; }, /prezzo/],
    [l => { l[0].voci[0].nome = ' '; }, /ha un nome/], [l => { l[0].voci[1].codice = l[0].voci[0].codice; }, /diverso dagli altri/],
    [l => { l[1].voci[0].codice = l[0].voci[0].codice; }, /diverso dagli altri/], [l => { l[1].id = l[0].id; }, /diverso dagli altri/],
    [l => { l[0].voci[0].unita = 'constructor'; }, /come si conta/], [l => { l[0].voci[0].ore = -1; }, /ore/], [l => { l[0].voci[0].sconto = 5; }, /non è valida/]]) {
    const list = copy(); change(list); assert.match(servicesError(list), re, String(change));
  }
  assert.ok(servicesError('x')); assert.equal(servicesError([]), ''); assert.equal(hasItems([]), false);
});

test('amounts are price times quantity; a project item counts once; nothing gets lost in silence', () => {
  const site = one('sito-vetrina'), page = one('sito-pagina-extra');
  const r = priceChoice({ voci: [{ codice: 'sito-vetrina', quantita: 9, importo_cents: 1 }, { codice: 'SITO-PAGINA-EXTRA', quantita: 2 }, { codice: 'sito-pagina-extra' },
    { codice: 'inventato', quantita: 1 }, { codice: 'seo-mensile', quantita: 0 }], fuori_catalogo: ['Un’app per il telefono', '', 7, 'Un’app per il telefono'] }, DEFAULT_SERVICES);
  assert.deepEqual(r.voci, [{ descrizione: site.nome, ore: site.ore, importo_cents: site.prezzo_cents }, { descrizione: `${page.nome} (3 pagine)`, ore: page.ore * 3, importo_cents: page.prezzo_cents * 3 }]);
  assert.deepEqual(r.fuori, ['Un’app per il telefono', 'inventato', 'SEO continua: quantità non valida']);
  assert.match(priceChoice({ voci: [{ codice: 'sito-pagina-extra', quantita: 1 }] }, DEFAULT_SERVICES).voci[0].descrizione, /\(1 pagina\)$/);
  assert.deepEqual(priceChoice(null, DEFAULT_SERVICES), { voci: [], fuori: [] });
});

test('only Giulio reads codes and prices; the public list has no hours', () => {
  assert.match(servicesText(DEFAULT_SERVICES, { prices: true }), /\[sito-vetrina\][^\n]*1490 euro/);
  assert.ok(!/euro\)|\[sito-/.test(servicesText(DEFAULT_SERVICES)));
  assert.ok(publicServices(DEFAULT_SERVICES).every(s => s.voci.every(v => !('ore' in v) && !('codice' in v))));
  assert.deepEqual(publicServices([{ id: 'vuoto', nome: 'Vuoto', sommario: '', voci: [] }]), []);
});
