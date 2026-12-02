// three.js ships only ES modules, but the office scripts in web/js are classic scripts that share one global scope.
// This module runs first and gives them the library as the global THREE. Every classic script tag has `defer`, so it
// runs after this module, in page order.
// The version is in the path so cached files never mix versions (three.module.js imports ./three.core.js from the same
// folder). When you upgrade three, change it here too: server/server.test.js fails if it differs from package.json.
import * as THREE from '/vendor/three-0.187.0/three.module.js';

// Keep the colour workflow the office was drawn for (three r128): colours are used as written, with no sRGB conversion.
// The renderers choose their output colour space themselves (linear in the office, sRGB in the atelier).
THREE.ColorManagement.enabled = false;

// A plain object, not the module namespace: the namespace is read-only, and the perf probe wraps THREE.WebGLRenderer.
window.THREE = { ...THREE };
