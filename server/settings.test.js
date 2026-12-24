// The admin's choices for the agents and the office settings: defaults, what is stored, and every refusal.
import { DEFAULT_SERVICES } from './services.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { loadTeam } from './tenants.js';
import { createSettings, SettingsError } from './settings.js';
import { GREETING, stepsOf, placeholdersIn, fillTemplate } from './prompts.js';

const fresh = () => { const db = openDb(':memory:'); return { db, s: createSettings(db.raw, { team: loadTeam(), defaults: { model: 'base/model-1', max_tokens: 700 } }) }; };
const rows = (db, table) => db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const refused = (fn, re, status = 400) => assert.throws(fn, err => err instanceof SettingsError && err.status === status && re.test(err.message));

test('the defaults: Nina and the 9 members, their steps, the base model, the greeting', () => {
  const { s } = fresh();
  const agents = s.agents();
  assert.deepEqual(agents.map(a => a.id), ['nina', 'paolo', 'giulio', 'sara', 'alessi', 'marta', 'luca', 'davide', 'elena', 'livia']);
  const steps = id => agents.find(a => a.id === id).steps.map(x => x.step);
  assert.deepEqual(steps('nina'), ['saluto', 'accoglienza', 'convocazione']);
  assert.deepEqual(steps('paolo'), ['riunione', 'decisioni', 'procedura', 'lavoro', 'controllo', 'correzione']);
  assert.deepEqual(steps('giulio'), ['riunione', 'preventivo', 'risposta', 'lavoro', 'correzione']);
  assert.deepEqual(steps('elena'), ['riunione', 'lavoro', 'controllo', 'correzione']);
  assert.deepEqual(steps('livia'), ['legale_analisi', 'legale_testi']);
  for (const a of agents) { assert.equal(a.model, 'base/model-1'); assert.equal(a.custom, false); assert.ok(a.system_prompt.length > 200, a.id); }
  assert.equal(s.agent('nina').max_tokens, 700);
  assert.equal(s.prompt('nina', 'saluto'), GREETING);
  assert.equal(s.prompt('nina', 'accoglienza'), '{{messaggio}}');
  assert.match(s.agent('nina').system_prompt, /si riuniscono[\s\S]*preventivo[\s\S]*nel suo ufficio/);
  assert.equal(s.prompt('sara', 'preventivo'), null);
  assert.equal(s.agent('nessuno'), null);
});

test('every default template uses only its placeholders and states the JSON shape package B reads', () => {
  const shapes = { convocazione: ['"esperti"', '"ordine_del_giorno"'], riunione: ['"attivita"', '"titolo"', '"ore"', '"rischi"', '"domande"', '"obiezioni"', '"a"', '"punto"', '"motivo"', '"proposta"'],
    decisioni: ['"decisioni"', '"n"', '"esito"', '"decisione"', '"motivo"', '"per_cliente"', '"domande_cliente"'],
    procedura: ['"fasi"', '"responsabile"', '"attivita"', '"consegna"', '"tempi"'], preventivo: ['"voci"', '"codice"', '"quantita"', '"fuori_catalogo"', '"tempi"', '"note"'],
    risposta: ['"risposta"', '"chiede_modifiche"'], lavoro: ['"titolo"', '"testo"'],
    controllo: ['"esito"', '"problemi"', '"punto"', '"correzione"'], correzione: ['"titolo"', '"testo"'], legale_analisi: ['"testi"', '"skill"', '"perche"', '"materiali"', '"mancano"', '"da_verificare"'], legale_testi: ['"titolo"', '"testo"'] };
  for (const id of ['nina', 'paolo', 'giulio', 'sara', 'livia']) for (const st of stepsOf(id)) {
    assert.deepEqual(placeholdersIn(st.text).sort(), [...st.placeholders].sort(), `${id}.${st.step}`);
    for (const key of shapes[st.step] || []) assert.ok(st.text.includes(key), `${id}.${st.step} ${key}`);
  }
});

test('placeholders are filled in one pass; unknown ones stay empty; objects go in as JSON', () => {
  assert.equal(fillTemplate('A {{x}} B {{ y }} C {{nope}}.', { x: '{{y}}', y: 3 }), 'A {{y}} B 3 C .');
  assert.equal(fillTemplate('{{v}}', { v: { a: 1 } }), '{\n  "a": 1\n}');
  assert.equal(fillTemplate('{{constructor}}', {}), '');
});

test('only what differs from the default is stored, and reset goes back to the defaults', () => {
  const { db, s } = fresh();
  const a = s.saveAgent('giulio', { model: 'openai/gpt-5.5', temperature: 0.4, prompts: { preventivo: 'Listino: {{listino}}', riunione: s.prompt('giulio', 'riunione') } });
  assert.equal(a.model, 'openai/gpt-5.5'); assert.equal(a.custom, true);
  assert.equal(a.steps.find(x => x.step === 'preventivo').custom, true);
  assert.equal(a.steps.find(x => x.step === 'riunione').custom, false, 'the default text is not stored');
  assert.deepEqual({ ...db.raw.prepare('SELECT model, temperature, system_prompt, max_tokens FROM agents').get() }, { model: 'openai/gpt-5.5', temperature: null, system_prompt: null, max_tokens: null });
  assert.equal(rows(db, 'prompts'), 1);
  // A blank text or null goes back to the default.
  assert.equal(s.saveAgent('giulio', { model: '', prompts: { preventivo: '  ' } }).custom, false);
  assert.equal(rows(db, 'agents') + rows(db, 'prompts'), 0);
  s.saveAgent('nina', { system_prompt: 'Sei Nina.', max_tokens: 1200, prompts: { saluto: 'Salve!' } });
  const back = s.resetAgent('nina');
  assert.equal(back.custom, false); assert.equal(back.max_tokens, 700); assert.equal(s.prompt('nina', 'saluto'), GREETING);
});

test('every wrong value is refused in Italian, and a refused change saves nothing', () => {
  const { db, s } = fresh();
  refused(() => s.saveAgent('nessuno', {}), /Agente sconosciuto/, 404);
  refused(() => s.saveAgent('sara', { colore: 'blu' }), /Campo non previsto/);
  refused(() => s.saveAgent('sara', { model: 'a b c' }), /Modello non valido/);
  refused(() => s.saveAgent('sara', { model: 'ok/model', temperature: 2.5 }), /temperatura/);
  refused(() => s.saveAgent('sara', { max_tokens: 99 }), /max_tokens/);
  refused(() => s.saveAgent('sara', { max_tokens: 500.5 }), /max_tokens/);
  refused(() => s.saveAgent('sara', { system_prompt: 'x'.repeat(12001) }), /troppo lungo/);
  refused(() => s.saveAgent('sara', { prompts: { preventivo: 'x' } }), /non ha il passo/);
  refused(() => s.saveAgent('sara', { prompts: { riunione: 'Ciao {{cliente_email}}' } }), /\{\{cliente_email\}\} non esiste/);
  refused(() => s.saveAgent('nina', { prompts: { saluto: 'Ciao {{messaggio}}' } }), /non accetta segnaposto/);
  refused(() => s.saveAgent('nina', { prompts: { accoglienza: 'Rispondi bene.' } }), /\{\{messaggio\}\}/);
  refused(() => s.saveAgent('sara', { prompts: { riunione: 7 } }), /testo/);
  assert.equal(rows(db, 'agents') + rows(db, 'prompts'), 0);
});

const COSTS = { cap_before_deposit_cents: 50, cap_total_cents: 300, agents_paused: false };
test('office settings: defaults, checks before any write, and the database keeps JSON', () => {
  const { db, s } = fresh();
  assert.deepEqual(s.all(), { quote_auto_send: false, price_list: '', house_rules: '', agency_details: '', services: DEFAULT_SERVICES, vat_percent: 22, meetings_per_day: 30, ...COSTS });
  assert.deepEqual(s.setMany({ quote_auto_send: true, price_list: 'Ora di lavoro: 60 €', vat_percent: 10 }), { quote_auto_send: true, price_list: 'Ora di lavoro: 60 €', house_rules: '', agency_details: '', services: DEFAULT_SERVICES, vat_percent: 10, meetings_per_day: 30, ...COSTS });
  assert.equal(s.set('meetings_per_day', 5), 5);
  refused(() => s.setMany({ vat_percent: 4, meetings_per_day: -1 }), /riunioni/);
  assert.equal(s.get('vat_percent'), 10, 'nothing of a refused change is saved');
  refused(() => s.set('quote_auto_send', 'sì'), /acceso/);
  refused(() => s.set('vat_percent', 22.5), /IVA/);
  refused(() => s.set('segreto', 1), /sconosciuta/);
  assert.equal(db.raw.prepare("SELECT value FROM settings WHERE key = 'price_list'").get().value, '"Ora di lavoro: 60 €"');
  assert.throws(() => db.raw.exec("INSERT INTO settings (key, value, updated_at) VALUES ('x', 'not json', 1)"), /CHECK/);
});

test('the spending caps: whole US cents in a sensible range, and the total never below the first', () => {
  const { s } = fresh();
  for (const v of [0, 9, 10001, 12.5, '50', null]) {
    refused(() => s.set('cap_before_deposit_cents', v), /prima dell’acconto va da 0,10 a 100 dollari/);
    refused(() => s.set('cap_total_cents', v), /totale per ufficio va da 0,10 a 100 dollari/);
  }
  refused(() => s.set('cap_before_deposit_cents', 301), /totale non può essere più basso/);   // against the saved total
  refused(() => s.set('cap_total_cents', 49), /totale non può essere più basso/);
  refused(() => s.setMany({ cap_before_deposit_cents: 200, cap_total_cents: 100 }), /totale non può essere più basso/);
  assert.equal(s.get('cap_total_cents'), 300, 'nothing of a refused change is saved');
  assert.equal(s.setMany({ cap_before_deposit_cents: 500, cap_total_cents: 500 }).cap_total_cents, 500, 'both together, and equal, is fine');
  refused(() => s.set('agents_paused', 'sì'), /fermi/);
  assert.equal(s.set('agents_paused', true), true);
});
