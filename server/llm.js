// One door to the language model for every agent of the office: OpenRouter's OpenAI-compatible chat API, with the
// model, system prompt, temperature, max_tokens and step template the admin chose (server/settings.js).
// Only the text the step needs goes out: the server decides what is in `vars` and `messages`.
import { fillTemplate } from './prompts.js';
import { isObject } from './lib.js';

export class LlmError extends Error {
  constructor(message, { status = 0, retryable = false } = {}) { super(message); this.name = 'LlmError'; this.status = status; this.retryable = retryable; }
}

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
 * Each attempt may take `timeoutMs`; network errors, timeouts, 429 and 5xx get two more attempts.
 * `usage` (server/usage.js) gets the cost of each answer.
 */
export function createLlm({ cfg, settings, usage = null, fetchImpl = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), retryDelays = [1000, 3000], timeoutMs = 60_000 }) {
  const or = cfg.openrouter;

  async function once(body) {
    let r;
    try {
      r = await fetchImpl(or.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${or.key}`, 'X-Title': 'Office3D' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) { throw new LlmError(`OpenRouter non raggiungibile: ${err.message}`, { retryable: true }); }
    if (!r.ok) {
      const text = await r.text().catch(() => '');
      throw new LlmError(`OpenRouter ${r.status}: ${text.slice(0, 200)}`, { status: r.status, retryable: r.status === 429 || r.status >= 500 });
    }
    const data = await r.json().catch(() => null);
    const msg = data?.choices?.[0]?.message;
    // OpenRouter can answer 200 with an error from the provider behind it: that is worth another try.
    if (!isObject(msg)) throw new LlmError(`OpenRouter: risposta vuota${data?.error?.message ? ` (${String(data.error.message).slice(0, 200)})` : ''}`, { retryable: true });
    return { msg, usage: data.usage };
  }

  // Nina's chat: the stored conversation stays raw; only the request wraps the client's last message in the template.
  function wrapLast(messages, template, vars) {
    const out = messages.map(m => ({ ...m }));
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i].role === 'user') { out[i].content = fillTemplate(template, { ...vars, messaggio: out[i].content }); break; }
    }
    return out;
  }

  return {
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

      let answer;
      for (let attempt = 0; ; attempt++) {
        try { answer = await once(body); break; }
        catch (err) {
          if (!err.retryable || attempt >= retryDelays.length) throw err;
          await sleep(retryDelays[attempt]);
        }
      }
      const { msg } = answer;
      // Before the answer is read: an answer that is not usable was paid for too.
      usage?.record({ office, agentId, step, model: agent.model, usage: answer.usage });
      const out = { content: typeof msg.content === 'string' ? msg.content : '' };
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) out.tool_calls = msg.tool_calls;
      if (json) out.data = readJsonAnswer(out.content);
      return out;
    },
  };
}
