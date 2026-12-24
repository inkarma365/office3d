// One door to the language model for every agent of the office: OpenRouter's OpenAI-compatible chat API, with the
// model, system prompt, temperature, max_tokens and step template the admin chose (server/settings.js).
// Only the text the step needs goes out: the server decides what is in `vars` and `messages`.
import { fillTemplate } from './prompts.js';
import { isObject } from './lib.js';
import { priceOf } from './usage.js';

export class LlmError extends Error {
  /** `maybePaid`: the request may have reached the model, so it may be on the bill. `code` says why nothing was sent: 'paused' («Ferma tutti») or 'cap' (the office's spending cap). null for the rest. */
  constructor(message, { status = 0, retryable = false, code = null, usage = null, maybePaid = false } = {}) {
    super(message); this.name = 'LlmError'; this.status = status; this.retryable = retryable; this.code = code; this.usage = usage; this.maybePaid = maybePaid;
  }
}

// Codes of a connection that broke after the request left. One that never opened (refused, unknown name) cost nothing.
const LOST_AFTER_SENDING = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/** The JSON object in a model's answer: the whole text, or the text inside a ``` block, or from the first { to the last }. */
export function readJsonAnswer(text) {
  const s = String(text ?? '').trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(s)?.[1];
  for (const candidate of [s, fenced, s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)]) {
    if (!candidate) continue;
    try { const v = JSON.parse(candidate); if (isObject(v)) return v; } catch {}
  }
  throw new LlmError('La risposta del modello non è un oggetto JSON valido.');
}

/**
 * `cfg` is the server config (cfg.openrouter: key, url). `sleep` and `retryDelays` are there so tests do not wait.
 * Each attempt may take `timeoutMs`, and an agent that writes a whole page more: see patience(). Network errors, 429 and
 * 5xx get two more attempts. A timeout gets none: the lost answer was probably paid for, and the next would be as slow.
 * `usage` (server/usage.js) gets the cost of each answer; `budget` (server/budget.js) holds the spending cap of each
 * office. Both «Ferma tutti» and the cap are checked here, before every attempt, so no caller can forget them.
 */
export function createLlm({ cfg, settings, usage = null, budget = null, fetchImpl = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), retryDelays = [1000, 3000], timeoutMs = 60_000 }) {
  const or = cfg.openrouter;

  // A page of 16.000 tokens takes minutes. More than 5 is no use: fetch itself gives up there.
  const patience = body => Math.min(290_000, timeoutMs + body.max_tokens * 15);
  const tooSlow = err => err?.name === 'TimeoutError' || /^UND_ERR_(HEADERS|BODY)_TIMEOUT$/.test(err?.cause?.code || '');
  const SLOW = 'Il modello non ha finito in tempo. Riprova, oppure scegli per questo agente un modello più veloce.';

  async function once(body, ms) {
    let r;
    try {
      r = await fetchImpl(or.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${or.key}`, 'X-Title': 'Office3D' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(ms),
      });
    } catch (err) {
      if (tooSlow(err)) throw new LlmError(SLOW, { maybePaid: true });
      throw new LlmError(`OpenRouter non raggiungibile: ${err.message}`, { retryable: true, maybePaid: LOST_AFTER_SENDING.has(err.cause?.code) });
    }
    if (!r.ok) {
      const text = await r.text().catch(() => '');
      throw new LlmError(`OpenRouter ${r.status}: ${text.slice(0, 200)}`, { status: r.status, retryable: r.status === 429 || r.status >= 500 });
    }
    let maybePaid = false;                                         // the answer began, then the line or the time ran out
    const data = await r.json().catch(err => { if (tooSlow(err)) throw new LlmError(SLOW, { maybePaid: true }); maybePaid = true; return null; });
    const msg = data?.choices?.[0]?.message;
    // OpenRouter can answer 200 with an error from the provider behind it: that is worth another try.
    if (!isObject(msg)) throw new LlmError(`OpenRouter: risposta vuota${data?.error?.message ? ` (${String(data.error.message).slice(0, 200)})` : ''}`, { retryable: true, usage: data?.usage, maybePaid });
    return { msg, usage: data.usage, cut: data.choices[0].finish_reason === 'length' };
  }

  // Nina's chat: the stored conversation stays raw; only the request wraps the client's last message in the template.
  function wrapLast(messages, template, vars) {
    const out = messages.map(m => ({ ...m }));
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i].role === 'user') { out[i].content = fillTemplate(template, { ...vars, messaggio: out[i].content }); break; }
    }
    return out;
  }

  /** Sends one request, with the cap, the pause, the attempts and the costs. Every call to the model goes through here. */
  async function request(body, { office, agentId, step, ms = timeoutMs }) {
    const save = (used, assumed) => usage?.record({ office, agentId, step, model: body.model, usage: used, assumed });
    let answer;
    for (let attempt = 0; !answer; attempt++) {
      if (settings.get('agents_paused')) throw new LlmError('Gli agenti sono fermi: li ha fermati l’amministratore con «Ferma tutti».', { code: 'paused' });
      // The likely highest cost of this attempt is set aside until its real cost is saved. Throws at the cap.
      const hold = office === null ? null : budget?.reserve(office, body);
      try {
        answer = await once(body, ms);
        // Before the answer is read: an answer that is not usable was paid for too. A cost that could not be saved
        // stays set aside, so the cap still counts it.
        if (save(answer.usage, hold?.assumed) !== false) hold?.release();
      } catch (err) {
        // A failed attempt costs nothing, with two exceptions: OpenRouter says that the empty answer was paid, or the
        // answer got lost on its way. Then the model may have written all of it: it counts for its likely highest cost.
        const billed = priceOf(err.usage) > 0 || err.maybePaid;
        if (!billed || save(err.usage, hold?.assumed) !== false) hold?.release();
        if (!err.retryable || attempt >= retryDelays.length) throw err;
      } finally { if (office !== null) budget?.look(office); }
      if (!answer) await sleep(retryDelays[attempt]);
    }
    return answer;
  }

  // Anthropic's models read a long system prompt from the cache only where it is marked; the others do it on their own.
  const systemMessage = (model, text) => ({ role: 'system', content: model.startsWith('anthropic/') ? [{ type: 'text', text, cache_control: { type: 'ephemeral' } }] : text });

  return {
    /**
     * One step of an agent at work (server/harness/engine.js): the conversation as it is, with tools.
     * -> { message, cut } ready to be saved and sent back; `cut` is an answer that ran out of room. What a model says about
     * its own reasoning goes back to it untouched, and to no other model: `by` says who wrote each message.
     */
    async turn({ agentId, step, office, system, messages, tools = [], toolChoice = 'auto', minTokens = 0 }) {
      if (!or.key) throw new LlmError('OpenRouter non è configurato.');
      const agent = settings.agent(agentId);
      if (!agent) throw new LlmError(`Agente sconosciuto: ${agentId}`);
      const body = { model: agent.model, messages: [systemMessage(agent.model, system), ...messages.map(({ nudge, by, reasoning_details: thoughts, ...m }) => thoughts && by === agent.model ? { ...m, reasoning_details: thoughts } : m)], max_tokens: Math.max(agent.max_tokens, minTokens), temperature: agent.temperature };
      if (agent.effort) body.reasoning = { effort: agent.effort };
      if (tools.length) { body.tools = tools; body.tool_choice = toolChoice; }
      const { msg, cut } = await request(body, { office, agentId, step, ms: patience(body) });
      const message = { role: 'assistant', content: typeof msg.content === 'string' ? msg.content : '' };
      const calls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).filter(c => typeof c?.function?.name === 'string')
        .map(c => ({ id: typeof c.id === 'string' ? c.id : '', type: 'function', function: { name: c.function.name, arguments: typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments ?? {}) } }));
      if (calls.length) message.tool_calls = calls;
      if (Array.isArray(msg.reasoning_details) && msg.reasoning_details.length) message.reasoning_details = msg.reasoning_details;
      return { message, cut, model: agent.model };
    },
    /** `office` is the office that pays for the answer. -> { content, tool_calls? }, and with json: true also `data`, the parsed object. */
    async chat({ agentId, step, office = null, vars = {}, messages, tools, json = false } = {}) {
      if (!or.key) throw new LlmError('OpenRouter non è configurato.');
      const agent = settings.agent(agentId);
      if (!agent) throw new LlmError(`Agente sconosciuto: ${agentId}`);
      const template = settings.prompt(agentId, step);
      if (typeof template !== 'string') throw new LlmError(`Passo sconosciuto per ${agentId}: ${step}`);
      const convo = Array.isArray(messages) ? wrapLast(messages, template, vars) : [{ role: 'user', content: fillTemplate(template, vars) }];
      const body = { model: agent.model, messages: [{ role: 'system', content: agent.system_prompt }, ...convo], max_tokens: agent.max_tokens, temperature: agent.temperature };
      if (Array.isArray(tools) && tools.length) { body.tools = tools; body.tool_choice = 'auto'; }
      if (json) body.response_format = { type: 'json_object' };

      const { msg } = await request(body, { office, agentId, step });
      const out = { content: typeof msg.content === 'string' ? msg.content : '' };
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) out.tool_calls = msg.tool_calls;
      if (json) out.data = readJsonAnswer(out.content);
      return out;
    },
  };
}
