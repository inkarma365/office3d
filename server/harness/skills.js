// The skills: how a job is done well, written once and read only when it is needed. An agent always sees the title of
// each of its skills and when to use it; the text comes with the tool «leggi_skill». The skills we ship are files in
// server/skills/ (a small header, then the text); what the admin writes or changes is in the database and wins.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';
import { isObject } from '../lib.js';
import { SettingsError } from '../settings.js';
import { SKILLS as LEGAL, skillText } from '../legal.js';

const ID = /^[a-z][a-z0-9_-]{0,39}$/;
const LIMITS = { title: 80, use_when: 400, body: 12000 }, NAMES = { title: 'titolo', use_when: 'quando si usa', body: 'testo' };
const fail = (msg, status = 400) => { throw new SettingsError(status, msg); };

/** «---», lines `titolo:`, `quando:`, `agenti:`, «---», then the text. */
export function readSkill(id, text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/.exec(text);
  const head = Object.fromEntries((m?.[1] || '').split(/\r?\n/).map(l => l.split(/:\s*(.*)/s).slice(0, 2)));
  if (!ID.test(id) || !head.titolo || !head.quando || !head.agenti) throw new Error(`Skill non valida: ${id}`);
  return { id, title: head.titolo.trim(), use_when: head.quando.trim(), agents: head.agenti.split(',').map(s => s.trim()).filter(Boolean), body: m[2].trim() };
}

function shipped(dir) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort() : [];
  return new Map([
    ...files.map(f => readSkill(f.slice(0, -3), fs.readFileSync(path.join(dir, f), 'utf8'))),
    ...LEGAL.map(s => ({ id: `legale-${s.id}`, title: s.titolo, use_when: s.quando, agents: ['livia'], body: skillText(s) })),
  ].map(s => [s.id, s]));
}

export function createSkills(raw, { settings, dir = path.join(ROOT, 'server', 'skills'), now = () => Date.now() }) {
  const base = shipped(dir);
  const q = {
    all: raw.prepare('SELECT * FROM skills ORDER BY id'), get: raw.prepare('SELECT * FROM skills WHERE id = ?'),
    save: raw.prepare(`INSERT INTO skills (id, title, use_when, body, updated_at) VALUES (?, ?, ?, ?, ?)
                       ON CONFLICT(id) DO UPDATE SET title = excluded.title, use_when = excluded.use_when, body = excluded.body, updated_at = excluded.updated_at`),
    drop: raw.prepare('DELETE FROM skills WHERE id = ?'),
  };
  const merge = (row, b) => b || row ? { id: (row || b).id, title: (row || b).title, use_when: (row || b).use_when, body: (row || b).body, agents: b?.agents || [], shipped: !!b, custom: !!row } : null;
  const get = id => typeof id === 'string' ? merge(q.get.get(id), base.get(id)) : null;
  const list = () => { const rows = new Map(q.all.all().map(r => [r.id, r])); return [...new Set([...base.keys(), ...rows.keys()])].map(id => merge(rows.get(id), base.get(id))); };
  /** The skills of an agent: the ones the admin ticked, or the ones made for it. */
  const of = agentId => { const own = settings.agent(agentId)?.skills ?? null; return list().filter(s => own === null ? s.agents.includes(agentId) : own.includes(s.id)); };

  return {
    list, get, of,
    save(id, d) {
      if (typeof id !== 'string' || !ID.test(id)) fail('Il nome breve della skill ha solo lettere minuscole, numeri e trattini, e comincia con una lettera (massimo 40).');
      if (!isObject(d)) fail('Il corpo della richiesta deve essere un oggetto JSON.');
      for (const k of Object.keys(d)) if (!(k in LIMITS)) fail(`Campo non previsto: ${k.slice(0, 30)}.`);
      const old = get(id), v = Object.fromEntries(Object.keys(LIMITS).map(k => [k, d[k] ?? old?.[k]]));
      for (const [k, max] of Object.entries(LIMITS)) {
        if (typeof v[k] !== 'string' || !v[k].trim()) fail(`Scrivi il campo «${NAMES[k]}» della skill.`);
        if (v[k].trim().length > max) fail(`Il campo «${NAMES[k]}» è troppo lungo (massimo ${max} caratteri).`);
      }
      const b = base.get(id), same = b && Object.keys(LIMITS).every(k => b[k] === v[k].trim());
      if (same) q.drop.run(id); else q.save.run(id, v.title.trim(), v.use_when.trim(), v.body.trim(), now());
      return get(id);
    },
    /** One of ours goes back to our text; one the admin wrote disappears. */
    remove(id) { if (!get(id)) fail('Questa skill non esiste.', 404); q.drop.run(id); return get(id); },
  };
}
