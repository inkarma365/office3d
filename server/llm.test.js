// The one door to the model: what each request carries, Nina's wrapped message, JSON answers, and the retries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { loadTeam } from './tenants.js';
import { config } from './config.js';
import { createSettings } from './settings.js';
import { createLlm, LlmError } from './llm.js';
import { createUsage } from './usage.js';

// A fake OpenRouter that answers from a queue: a message, an HTTP status, or a thrown network error.
function setup({ key = 'test-key' } = {}) {
  const db = openDb(':memory:'), cfg = config({ OPENROUTER_API_KEY: key, OPENROUTER_URL: 'https://llm.example.test/v1/chat/completions' });
  const settings = createSettings(db.raw, { team: loadTeam(), defaults: { model: 'base/model-1', max_tokens: 700 } });
  const queue = [], calls = [], waits = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const next = queue.shift() ?? { content: 'Ok' };
    if (next instanceof Error) throw next;
    if (typeof next === 'number') return { ok: false, status: next, text: async () => 'errore', json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: next }] }), text: async () => '' };
  };
  const llm = createLlm({ cfg, settings, fetchImpl, sleep: async ms => { waits.push(ms); } });
  return { llm, settings, queue, calls, waits };
}

test('a step call carries the agent model, system prompt, sampling and the filled template', async () => {
  const { llm, settings, calls } = setup();
  settings.saveAgent('paolo', { model: 'acme/planner', temperature: 0.2, max_tokens: 3000, prompts: { procedura: 'R: {{richiesta}} | I: {{interventi}}' } });
  const out = await llm.chat({ agentId: 'paolo', step: 'procedura', vars: { richiesta: 'Un sito', interventi: [{ chi: 'marta' }], extra: 'x' } });
  assert.deepEqual(out, { content: 'Ok' });
  const { url, headers, body } = calls[0];
  assert.equal(url, 'https://llm.example.test/v1/chat/completions');
  assert.equal(headers.Authorization, 'Bearer test-key');
  assert.deepEqual([body.model, body.temperature, body.max_tokens], ['acme/planner', 0.2, 3000]);
  assert.equal(body.messages[0].role, 'system'); assert.match(body.messages[0].content, /^Sei Paolo/);
  assert.deepEqual(body.messages[1], { role: 'user', content: 'R: Un sito | I: [\n  {\n    "chi": "marta"\n  }\n]' });
  assert.equal('tools' in body, false); assert.equal('response_format' in body, false);
});

test("Nina's chat: only the last client message is wrapped, the stored conversation is not changed", async () => {
  const { llm, settings, calls, queue } = setup();
  settings.saveAgent('nina', { prompts: { accoglienza: 'Il cliente scrive: {{messaggio}}' } });
  const messages = [{ role: 'assistant', content: 'Ciao!' }, { role: 'user', content: 'primo' }, { role: 'assistant', content: 'Dimmi' }, { role: 'user', content: 'secondo' }];
  const copy = structuredClone(messages);
  queue.push({ content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'salva_brief', arguments: '{}' } }] });
  const out = await llm.chat({ agentId: 'nina', step: 'accoglienza', messages, tools: [{ type: 'function', function: { name: 'salva_brief' } }] });
  assert.equal(out.tool_calls[0].id, 'c1');
  const sent = calls[0].body;
  assert.deepEqual(sent.messages.slice(1).map(m => m.content), ['Ciao!', 'primo', 'Dimmi', 'Il cliente scrive: secondo']);
  assert.equal(sent.tool_choice, 'auto'); assert.equal(sent.tools[0].function.name, 'salva_brief');
  assert.deepEqual(messages, copy);
});

test('json: asks for an object and reads it, also inside a code block; a bad answer is an error, not retried', async () => {
  const { llm, calls, queue } = setup();
  queue.push({ content: '```json\n{"voci": [{"descrizione": "Sito", "importo_cents": 100000}]}\n```' });
  const out = await llm.chat({ agentId: 'giulio', step: 'preventivo', vars: {}, json: true });
  assert.equal(calls[0].body.response_format.type, 'json_object');
  assert.equal(out.data.voci[0].importo_cents, 100000);
  for (const bad of ['Ecco il preventivo!', '[1, 2]']) {
    queue.push({ content: bad });
    await assert.rejects(llm.chat({ agentId: 'giulio', step: 'preventivo', json: true }), err => err instanceof LlmError && /JSON/.test(err.message));
  }
  assert.equal(calls.length, 3, 'a bad JSON answer is not asked again');
});

test('network errors, 429 and 5xx get two more tries with the injected waits; 4xx and the third failure stop', async () => {
  const { llm, calls, queue, waits } = setup();
  queue.push(new TypeError('fetch failed'), 429, { content: 'Ripreso' });
  assert.equal((await llm.chat({ agentId: 'sara', step: 'riunione' })).content, 'Ripreso');
  assert.deepEqual(waits, [1000, 3000]); assert.equal(calls.length, 3);
  queue.push(500, 502, 503, { content: 'troppo tardi' });
  await assert.rejects(llm.chat({ agentId: 'sara', step: 'riunione' }), err => err.status === 503);
  assert.equal(calls.length, 6);
  queue.length = 0; queue.push(400);
  await assert.rejects(llm.chat({ agentId: 'sara', step: 'riunione' }), err => err.status === 400);
  assert.equal(calls.length, 7);
});

test('no key, an unknown agent or an unknown step: an error before any request', async () => {
  const none = setup({ key: '' });
  await assert.rejects(none.llm.chat({ agentId: 'nina', step: 'accoglienza', messages: [] }), /non è configurato/);
  const { llm, calls } = setup();
  await assert.rejects(llm.chat({ agentId: 'nessuno', step: 'riunione' }), /Agente sconosciuto/);
  await assert.rejects(llm.chat({ agentId: 'sara', step: 'preventivo' }), /Passo sconosciuto/);
  assert.equal(none.calls.length + calls.length, 0);
});

test('each answer saves its tokens and cost, with or without an office; a cost that is missing or odd is "unknown", never zero', async () => {
  const db = openDb(':memory:'), cfg = config({ OPENROUTER_API_KEY: 'k' }), errors = [];
  const settings = createSettings(db.raw, { team: loadTeam(), defaults: { model: 'base/model-1' } });
  let t = 100 * 24 * 3600 * 1000;
  const usage = createUsage(db.raw, { now: () => t, log: { error: (...a) => errors.push(a.join(' ')) } });
  const costs = [{ prompt_tokens: 50, completion_tokens: 5, cost: 0.002 }, undefined, { cost: -1, prompt_tokens: 1.5 }];
  const llm = createLlm({ cfg, settings, usage, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Ok' } }], usage: costs.shift() }) }) });
  const { id } = db.createSession({ project: 'P', brief: {} });
  await llm.chat({ agentId: 'nina', step: 'accoglienza', messages: [{ role: 'user', content: 'Ciao' }] });
  for (let i = 0; i < 2; i++) await llm.chat({ agentId: 'paolo', step: 'procedura', office: id });
  assert.deepEqual(usage.ofOffice(id), { calls: 2, usd: 0, unpriced: 2 });
  assert.deepEqual(usage.lastDays(30), { calls: 3, usd: 0.002, unpriced: 2 });
  const row = { ...db.raw.prepare('SELECT * FROM model_calls ORDER BY id LIMIT 1').get() };
  assert.deepEqual([row.session_id, row.agent_id, row.step, row.model, row.prompt_tokens, row.completion_tokens], [null, 'nina', 'accoglienza', 'base/model-1', 50, 5]);
  t += 31 * 24 * 3600 * 1000;
  assert.equal(usage.lastDays(30).calls, 0);
  // An office that does not exist cannot be saved, but the answer still arrives.
  assert.equal((await llm.chat({ agentId: 'paolo', step: 'procedura', office: 'nessuno' })).content, 'Ok');
  assert.equal(errors.length, 1);
});
