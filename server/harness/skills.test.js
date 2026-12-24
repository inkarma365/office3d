// The skills we ship: each file can be read and saved, is for agents that exist, and speaks only of tools and skills that exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';
import { openDb } from '../db.js';
import { loadTeam } from '../tenants.js';
import { createSettings } from '../settings.js';
import { createSkills, readSkill } from './skills.js';
import { TOOL_NAMES } from './tool-list.js';

const DIR = path.join(ROOT, 'server', 'skills');
const files = fs.readdirSync(DIR);
const team = loadTeam(), agents = [team.reception, ...team.members].map(a => a.id);
const db = openDb(':memory:');
const skills = createSkills(db.raw, { settings: createSettings(db.raw, { team, defaults: { model: 'base/m' } }) });
const words = s => `${s.title}\n${s.use_when}\n${s.body}`;

test('every shipped file is a skill, within the limits of the admin page and of the database', () => {
  assert.ok(files.length >= 20);
  for (const f of files) {
    assert.match(f, /\.md$/, `${f}: only .md files are read`);
    const s = readSkill(f.slice(0, -3), fs.readFileSync(path.join(DIR, f), 'utf8'));
    // save() holds the limits: one character more than the shipped text makes it write the row, so the database checks it too.
    assert.doesNotThrow(() => skills.save(s.id, { title: s.title, use_when: s.use_when, body: `${s.body}.` }), f);
    assert.equal(skills.remove(s.id).body, s.body, f);
    assert.ok(s.body.length >= 1000, `${f}: too short to help`);
  }
});

test('the agents of a skill exist, each agent has at least one, and nobody has more than 12 titles to read', () => {
  for (const s of skills.list()) {
    assert.deepEqual(s.agents.filter(a => !agents.includes(a)), [], s.id);
    assert.equal(new Set(s.agents).size, s.agents.length, `${s.id}: an agent is there twice`);
  }
  for (const a of agents) {
    const n = skills.of(a).length;
    assert.ok(n >= 1 && n <= 12, `${a} has ${n} skills`);
  }
});

test('a skill names only tools and skills that exist', () => {
  const known = new Set([...TOOL_NAMES, 'leggi_skill']), ids = new Set(skills.list().map(s => s.id));
  for (const s of skills.list()) {
    // Only the tools are written with an underscore, and only the skills as «two-words».
    assert.deepEqual((words(s).match(/[a-z]+(?:_[a-z]+)+/g) || []).filter(x => !known.has(x)), [], s.id);
    assert.deepEqual([...words(s).matchAll(/«([a-z]+(?:-[a-z]+)+)»/g)].map(m => m[1]).filter(x => !ids.has(x)), [], s.id);
  }
});
