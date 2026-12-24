// What the admin can change from /admin: the model, prompts and sampling of each agent, and a few office settings.
// The database keeps only what differs from the defaults (server/prompts.js and the model in .env), so a better
// default in a new release reaches every agent the admin has not touched. Every refusal says in Italian what is wrong.
import { isObject } from './lib.js';
import { DEFAULT_SERVICES, servicesError } from './services.js';
import { systemPromptFor, stepsOf, placeholdersIn, AGENT_DEFAULTS } from './prompts.js';

export class SettingsError extends Error {
  constructor(status, message) { super(message); this.name = 'SettingsError'; this.status = status; }
}

const MODEL = /^[\w.:/-]{3,100}$/;
const MAX_PROMPT = 12000;
const MIN_CAP = 10, MAX_CAP = 100_00;                             // US cents
const FIELDS = ['model', 'system_prompt', 'temperature', 'max_tokens', 'effort', 'max_steps', 'tools', 'skills', 'prompts'];
const EFFORTS = ['low', 'medium', 'high'];
const NAME = /^[a-z][a-z0-9_-]{0,39}$/;

// The columns of an agent that the admin can fill; NULL means the default.
const OWN = ['model', 'system_prompt', 'temperature', 'max_tokens', 'effort', 'max_steps', 'tools', 'skills'];
const list = text => { try { const v = JSON.parse(text); return Array.isArray(v) ? v : null; } catch { return null; } };

const fail = msg => { throw new SettingsError(400, msg); };
const wholeIn = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;

// The office settings: default value and the check of a new value.
const SETTINGS = {
  quote_auto_send: { value: false, check: v => typeof v === 'boolean' || fail('L’invio automatico del preventivo è acceso (true) o spento (false).') },
  // Drafts and questions go to the client on their own; off, a person reads each one first.
  client_direct: { value: false, check: v => typeof v === 'boolean' || fail('Gli agenti scrivono al cliente da soli (true) oppure prima legge una persona (false).') },
  // What we sell and for how much: the server works out each quote from it (server/services.js).
  services: { value: DEFAULT_SERVICES, check: v => { const err = servicesError(v); return !err || fail(err); } },
  // The team's own rules next to the catalogue, in free text. It never sets a price.
  price_list: { value: '', check: v => (typeof v === 'string' && v.length <= 20000) || fail('Le regole per la squadra sono un testo di al massimo 20000 caratteri.') },
  // The rules every agent reads before its own prompt (server/harness/context.js).
  house_rules: { value: '', check: v => (typeof v === 'string' && v.length <= 12000) || fail('Le istruzioni per tutti sono un testo di al massimo 12000 caratteri.') },
  // Who we are, for the contracts Livia writes. Company data only: it goes to the model.
  agency_details: { value: '', check: v => (typeof v === 'string' && v.length <= 2000) || fail('I dati dell’agenzia sono un testo di al massimo 2000 caratteri.') },
  vat_percent: { value: 22, check: v => wholeIn(v, 0, 100) || fail('L’IVA è un numero intero tra 0 e 100.') },
  meetings_per_day: { value: 30, check: v => wholeIn(v, 0, 1000) || fail('Le riunioni al giorno sono un numero intero tra 0 e 1000.') },
  // What the agents may spend on one office, in whole US cents: OpenRouter bills in dollars (server/budget.js).
  cap_before_deposit_cents: { value: 150, check: v => wholeIn(v, MIN_CAP, MAX_CAP) || fail('Il tetto di spesa prima dell’acconto va da 0,10 a 100 dollari, in centesimi interi.') },
  cap_total_cents: { value: 1000, check: v => wholeIn(v, MIN_CAP, MAX_CAP) || fail('Il tetto di spesa totale per ufficio va da 0,10 a 100 dollari, in centesimi interi.') },
  // «Ferma tutti»: while true, server/llm.js sends nothing to the model.
  agents_paused: { value: false, check: v => typeof v === 'boolean' || fail('Gli agenti sono fermi (true) o attivi (false).') },
};

/**
 * `team` is server/team.json (loadTeam). `defaults.model` is the model of every agent the admin has not changed
 * (OPENROUTER_MODEL); `defaults.max_tokens`, when given, is Nina's (OPENROUTER_MAX_TOKENS), so her chat stays as before.
 */
export function createSettings(db, { team, defaults = {} } = {}) {
  const roster = new Map([team.reception, ...team.members].map(m => [m.id, { id: m.id, name: m.name, role: m.role }]));
  const ninaTokens = Number.isSafeInteger(defaults.max_tokens) ? Math.min(8000, Math.max(100, defaults.max_tokens)) : AGENT_DEFAULTS.nina.max_tokens;
  const base = id => {
    const who = roster.get(id), d = id === 'nina' ? { ...AGENT_DEFAULTS.nina, max_tokens: ninaTokens } : AGENT_DEFAULTS.member;
    return { model: defaults.model || 'openrouter/auto', system_prompt: systemPromptFor(id, who.name, who.role), temperature: d.temperature, max_tokens: d.max_tokens };
  };

  const q = {
    agent: db.prepare('SELECT * FROM agents WHERE id = ?'),
    saveAgent: db.prepare(`INSERT INTO agents (id, ${OWN.join(', ')}, updated_at) VALUES (?, ${OWN.map(() => '?').join(', ')}, ?)
                           ON CONFLICT(id) DO UPDATE SET ${[...OWN, 'updated_at'].map(k => `${k} = excluded.${k}`).join(', ')}`),
    dropAgent: db.prepare('DELETE FROM agents WHERE id = ?'),
    prompt: db.prepare('SELECT text FROM prompts WHERE agent_id = ? AND step = ?'),
    savePrompt: db.prepare(`INSERT INTO prompts (agent_id, step, text, updated_at) VALUES (?, ?, ?, ?)
                            ON CONFLICT(agent_id, step) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`),
    dropPrompt: db.prepare('DELETE FROM prompts WHERE agent_id = ? AND step = ?'),
    dropPrompts: db.prepare('DELETE FROM prompts WHERE agent_id = ?'),
    setting: db.prepare('SELECT value FROM settings WHERE key = ?'),
    saveSetting: db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
                             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
  };
  // Writes go together or not at all; inside a caller's transaction they simply join it.
  const tx = fn => {
    if (db.isTransaction) return fn();
    db.exec('BEGIN IMMEDIATE');
    try { const out = fn(); db.exec('COMMIT'); return out; } catch (err) { db.exec('ROLLBACK'); throw err; }
  };
  const known = id => {
    if (typeof id !== 'string' || !roster.has(id)) throw new SettingsError(404, 'Agente sconosciuto.');
    return roster.get(id);
  };

  function agent(id) {
    if (typeof id !== 'string' || !roster.has(id)) return null;
    const who = roster.get(id), row = q.agent.get(id) || {}, b = base(id);
    const steps = stepsOf(id).map(s => {
      const own = q.prompt.get(id, s.step);
      return { step: s.step, label: s.label, text: own ? own.text : s.text, placeholders: s.placeholders, custom: !!own, ...(own ? { base: s.text } : {}) };
    });
    const set = k => row[k] !== undefined && row[k] !== null;
    return {
      id, name: who.name, role: who.role,
      model: set('model') ? row.model : b.model,
      system_prompt: set('system_prompt') ? row.system_prompt : b.system_prompt,
      temperature: set('temperature') ? row.temperature : b.temperature,
      max_tokens: set('max_tokens') ? row.max_tokens : b.max_tokens,
      // null: whatever the kind of work and the model give; for tools and skills, all of them.
      effort: row.effort ?? null, max_steps: row.max_steps ?? null, tools: set('tools') ? list(row.tools) : null, skills: set('skills') ? list(row.skills) : null,
      // What the agent goes back to: the admin page shows what differs, field by field (a step of its own has `base`).
      defaults: b, steps, custom: OWN.some(set) || steps.some(s => s.custom),
    };
  }

  // A prompt text: blank means "back to the default"; otherwise it may use only the placeholders of its step.
  function checkPrompt(step, text, who) {
    if (text === null || (typeof text === 'string' && !text.trim())) return null;
    if (typeof text !== 'string') fail(`Il testo del passo «${step.label}» deve essere un testo.`);
    if (text.length > MAX_PROMPT) fail(`Il testo del passo «${step.label}» è troppo lungo (massimo ${MAX_PROMPT} caratteri).`);
    const unknown = placeholdersIn(text).filter(p => !step.placeholders.includes(p));
    if (unknown.length) fail(step.placeholders.length
      ? `Nel passo «${step.label}» di ${who.name} il segnaposto {{${unknown[0]}}} non esiste. Puoi usare: ${step.placeholders.map(p => `{{${p}}}`).join(', ')}.`
      : `Il passo «${step.label}» di ${who.name} non accetta segnaposto: togli {{${unknown[0]}}}.`);
    // Without {{messaggio}} Nina would never read what the client wrote.
    if (step.step === 'accoglienza' && !step.placeholders.every(p => placeholdersIn(text).includes(p)))
      fail('Il testo dell’accoglienza deve contenere {{messaggio}}: è il punto dove va il messaggio del cliente.');
    return text;
  }

  function saveAgent(id, patch) {
    const who = known(id);
    if (!isObject(patch)) fail('Il corpo della richiesta deve essere un oggetto JSON.');
    for (const k of Object.keys(patch)) if (!FIELDS.includes(k)) fail(`Campo non previsto: ${k.slice(0, 30)}.`);
    const b = base(id), row = q.agent.get(id) || {}, next = Object.fromEntries(OWN.map(k => [k, row[k] ?? null]));
    // A value equal to the default is not stored: the agent keeps following the default.
    const keep = (k, v) => { next[k] = v === null || v === b[k] ? null : v; };
    if ('model' in patch) {
      const m = patch.model === null ? null : typeof patch.model === 'string' ? patch.model.trim() : fail('Il modello deve essere un testo.');
      if (m && !MODEL.test(m)) fail('Modello non valido: usa il nome di OpenRouter, per esempio anthropic/claude-sonnet-5.5 (da 3 a 100 caratteri, senza spazi).');
      keep('model', m || null);
    }
    if ('system_prompt' in patch) {
      const s = patch.system_prompt;
      if (s !== null && typeof s !== 'string') fail('Il prompt di sistema deve essere un testo.');
      if (s && s.length > MAX_PROMPT) fail(`Il prompt di sistema è troppo lungo (massimo ${MAX_PROMPT} caratteri).`);
      keep('system_prompt', s && s.trim() ? s : null);
    }
    if ('temperature' in patch) {
      const t = patch.temperature;
      if (t !== null && !(typeof t === 'number' && Number.isFinite(t) && t >= 0 && t <= 2)) fail('La temperatura è un numero tra 0 e 2.');
      keep('temperature', t === null ? null : Math.round(t * 100) / 100);
    }
    if ('max_tokens' in patch) {
      const n = patch.max_tokens;
      if (n !== null && !wholeIn(n, 100, 8000)) fail('La lunghezza massima della risposta (max_tokens) è un numero intero tra 100 e 8000.');
      keep('max_tokens', n);
    }
    if ('effort' in patch) {
      if (patch.effort !== null && !EFFORTS.includes(patch.effort)) fail('Il ragionamento è basso (low), medio (medium), alto (high) oppure automatico (null).');
      next.effort = patch.effort;
    }
    if ('max_steps' in patch) {
      if (patch.max_steps !== null && !wholeIn(patch.max_steps, 2, 40)) fail('I passaggi di un lavoro sono un numero intero tra 2 e 40.');
      next.max_steps = patch.max_steps;
    }
    for (const [k, what] of [['tools', 'Gli strumenti'], ['skills', 'Le skill']]) if (k in patch) {
      const v = patch[k];
      if (v !== null && !(Array.isArray(v) && v.length <= 100 && v.every(x => typeof x === 'string' && NAME.test(x)))) fail(`${what} sono un elenco di nomi, oppure null per averli tutti.`);
      next[k] = v === null ? null : JSON.stringify([...new Set(v)]);
    }
    const prompts = [];
    if ('prompts' in patch) {
      if (!isObject(patch.prompts)) fail('I prompt dei passi vanno dati come oggetto { passo: testo }.');
      const steps = new Map(stepsOf(id).map(s => [s.step, s]));
      for (const [k, text] of Object.entries(patch.prompts)) {
        const step = steps.get(k);
        if (!step) fail(`${who.name} non ha il passo «${k.slice(0, 30)}». Passi: ${[...steps.keys()].join(', ')}.`);
        const t = checkPrompt(step, text, who);
        prompts.push([k, t === step.text ? null : t]);
      }
    }
    tx(() => {
      if (Object.values(next).every(v => v === null)) q.dropAgent.run(id);
      else q.saveAgent.run(id, ...OWN.map(k => next[k]), Date.now());
      for (const [step, text] of prompts) text === null ? q.dropPrompt.run(id, step) : q.savePrompt.run(id, step, text, Date.now());
    });
    return agent(id);
  }

  function resetAgent(id) {
    known(id);
    tx(() => { q.dropAgent.run(id); q.dropPrompts.run(id); });
    return agent(id);
  }

  function get(key) {
    const s = SETTINGS[key];
    if (!s) return undefined;
    const row = q.setting.get(key);
    if (!row) return s.value;
    try { const v = JSON.parse(row.value); s.check(v); return v; } catch { return s.value; }   // a hand-edited bad row: the default
  }
  const all = () => Object.fromEntries(Object.keys(SETTINGS).map(k => [k, get(k)]));
  /** Checks every value first, then saves them all together. */
  function setMany(values) {
    if (!isObject(values)) fail('Il corpo della richiesta deve essere un oggetto JSON.');
    for (const [k, v] of Object.entries(values)) {
      if (!SETTINGS[k]) fail(`Impostazione sconosciuta: ${k.slice(0, 40)}.`);
      SETTINGS[k].check(v);
    }
    if ('cap_before_deposit_cents' in values || 'cap_total_cents' in values) {
      const first = values.cap_before_deposit_cents ?? get('cap_before_deposit_cents'), total = values.cap_total_cents ?? get('cap_total_cents');
      if (total < first) fail('Il tetto di spesa totale non può essere più basso di quello prima dell’acconto.');
    }
    tx(() => { for (const [k, v] of Object.entries(values)) q.saveSetting.run(k, JSON.stringify(v), Date.now()); });
    return all();
  }

  return {
    agents: () => [...roster.keys()].map(agent),
    agent,
    /** The text of one step: the admin's, or the default. null for a step the agent does not have. */
    prompt(agentId, step) {
      if (typeof agentId !== 'string' || !roster.has(agentId)) return null;
      const s = stepsOf(agentId).find(x => x.step === step);
      if (!s) return null;
      return q.prompt.get(agentId, step)?.text ?? s.text;
    },
    saveAgent, resetAgent,
    get, all, setMany,
    set: (key, value) => { setMany({ [key]: value }); return get(key); },
  };
}
