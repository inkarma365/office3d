import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { between } from './office-source.mjs';

// core.js gives point lights the falloff of three r128 by replacing one function in a three.js shader chunk.
// If a new three.js version changes that function, the replacement would silently do nothing and the lamps would
// light the office differently. This test runs the replacement on the installed three.js.
test('the r128 point-light falloff replaces the physical one in the installed three.js', () => {
  const ShaderChunk = { ...THREE.ShaderChunk };
  new Function('THREE', between('THREE.ShaderChunk.lights_pars_begin =', 'const hemi'))({ ShaderChunk });
  const chunk = ShaderChunk.lights_pars_begin;
  assert.match(chunk, /return pow\( saturate\( - lightDistance \/ cutoffDistance \+ 1\.0 \), decayExponent \);/);
  assert.doesNotMatch(chunk, /pow4\( lightDistance \/ cutoffDistance \)/, 'the physical falloff is still there');
  assert.equal(chunk.match(/float getDistanceAttenuation\(/g).length, 1);
  assert.match(chunk, /float getSpotAttenuation\(/, 'the replacement cut into the next function');
});

test('the browser gets the three.js version that package.json names', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(THREE.REVISION, pkg.dependencies.three.split('.')[1]);
});
