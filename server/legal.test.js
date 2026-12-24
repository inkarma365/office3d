// Livia's skills: complete, and numbered in a way that never moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SKILLS, checkAnalysis, fillClient, gapsIn, legalPhase, skillsIndex, skillText } from './legal.js';

test('every skill says when it applies, what to weigh, what to write and what never to do', () => {
  assert.equal(new Set(SKILLS.map(s => s.id)).size, SKILLS.length);
  for (const s of SKILLS) {
    assert.match(s.id, /^[a-z-]+$/); assert.ok(s.titolo && s.quando.length > 20, s.id);
    assert.ok(s.valuta.length && s.scrivi.length && s.mai.length, s.id);
    assert.ok(skillText(s).length < 5000, `${s.id} fits in a prompt`);
  }
  // The position gives the number of a saved document: a new skill goes at the end.
  assert.deepEqual(SKILLS.map(s => s.id), ['condizioni', 'privacy', 'cookie', 'note-legali', 'negozio', 'marketing', 'diritti', 'agenti-ai', 'responsabile', 'accessibilita']);
  assert.equal(legalPhase('condizioni'), 100); assert.equal(legalPhase('accessibilita'), 109);
  assert.ok(!skillsIndex().includes('condizioni:'));
});

test('her choice is checked: known skills once each, known pieces, at most six texts', () => {
  assert.equal(checkAnalysis({}, []), null); assert.equal(checkAnalysis({ testi: [{ skill: 'x' }] }, []), null);
  assert.deepEqual(checkAnalysis({ testi: [] }, []), { testi: [], mancano: [], verificare: [] });
  const all = checkAnalysis({ testi: SKILLS.map(s => ({ skill: s.id.toUpperCase(), materiali: ['a', 'a', 'b', 7, 'c'] })), mancano: ['Sede', 3, ''] }, ['a', 'b']);
  assert.equal(all.testi.length, 6); assert.deepEqual(all.testi[0], { skill: 'privacy', perche: '', materiali: ['a', 'b'] }); assert.deepEqual(all.mancano, ['Sede']);
});

test('the client’s data go in as they are, and a missing one stays visible', () => {
  const row = { client_name: 'Mario $& Rossi', company: '', email: 'm@example.com' };
  assert.equal(fillClient('[NOME CLIENTE], [azienda cliente], [EMAIL CLIENTE]', row), 'Mario $& Rossi, Mario $& Rossi, m@example.com');
  assert.equal(gapsIn(fillClient('[EMAIL CLIENTE] [DA COMPLETARE: sede] [da completare]', { client_name: 'M' })), 3);
  assert.equal(gapsIn('Tutto completo.'), 0);
});
