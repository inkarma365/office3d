/* ---------- static batching: draw the building with few draw calls ---------- */
// The building is about a thousand small meshes (book spines, chair legs, shelf boards) that never change after the
// page loads. Each mesh costs a draw call in the main pass and another in the shadow pass, so bakeStatic() joins the
// meshes that share a material and the same shadow flags into one mesh, at load time, once.
//
// The rules, so that what moves keeps moving:
// - Only meshes inside `interior` (the furnished floor) and `building` (the other floors and the roof) are baked.
// - keepLive(o) marks an object that code moves, hides, re-materials or raycasts at run time. It is never baked into
//   anything outside it: a live mesh stays as it is, and the static meshes inside a live group are joined inside that
//   group, so a desk chair still turns as one piece and the party still shows and hides as one group.
// - Colour changes need nothing: the joined mesh uses the same material, so applyScene and the desk chairs' own
//   materials still re-colour it.
// - A mesh that is see-through without depth (glass) is left alone: its draw order matters.
const interior = new THREE.Group(); scene.add(interior);
function keepLive(o) { o.userData.live = true; return o; }

// Joins the static meshes under `root`. Returns how many meshes went into how many joined ones, and the time it took.
function bakeStatic(root) {
  const t0 = performance.now(); root.updateMatrixWorld(true);
  const groups = new Map();                       // live group (or root) -> key -> meshes
  const bakeable = m => m.isMesh && !m.isInstancedMesh && !m.isSkinnedMesh && !m.isBatchedMesh && !m.userData.live && m.visible
    && !m.children.length && !Array.isArray(m.material) && m.material.depthWrite !== false && m.renderOrder === 0
    && !m.geometry.morphAttributes.position && m.geometry.drawRange.start === 0 && m.geometry.drawRange.count === Infinity;
  const visit = (o, home) => {
    for (const c of o.children) {
      if (c.userData.live) { visit(c, c); continue; }
      if (!c.visible) continue;                   // hidden for a reason nobody marked: leave it as it is
      if (bakeable(c)) {
        const attrs = Object.keys(c.geometry.attributes).sort().map(k => k + c.geometry.attributes[k].itemSize).join();
        const key = `${c.material.uuid}|${c.castShadow}|${c.receiveShadow}|${attrs}`;
        const byKey = groups.get(home) || groups.set(home, new Map()).get(home);
        (byKey.get(key) || byKey.set(key, []).get(key)).push(c);
      }
      if (c.children.length) visit(c, home);
    }
  };
  visit(root, root);
  let from = 0, to = 0; const removed = new Set();
  for (const [home, byKey] of groups) for (const list of byKey.values()) {
    if (list.length < 2) continue;
    const m = new THREE.Mesh(joinGeometries(list, home), list[0].material);
    m.castShadow = list[0].castShadow; m.receiveShadow = list[0].receiveShadow; m.name = 'baked';
    home.add(m); from += list.length; to++;
    list.forEach(o => { o.removeFromParent(); removed.add(o.geometry); });
  }
  // Groups left empty are dropped (fewer objects to walk every frame); their geometries were copied, so free them.
  const prune = o => { for (const c of o.children.slice()) { prune(c); if (c.isGroup && !c.children.length && !c.userData.live) c.removeFromParent(); } };
  prune(root);
  const kept = new Set(); root.traverse(o => { if (o.geometry) kept.add(o.geometry); });
  removed.forEach(g => { if (!kept.has(g)) g.dispose(); });
  return { from, to, ms: Math.round(performance.now() - t0) };
}

// One indexed geometry from several meshes, in the coordinates of `home`. The attributes must match (bakeStatic
// groups meshes by them): positions and normals are transformed, the others (uv) are copied.
function joinGeometries(list, home) {
  const inv = new THREE.Matrix4().copy(home.matrixWorld).invert(), mat = new THREE.Matrix4(), nmat = new THREE.Matrix3(), v = new THREE.Vector3();
  const names = Object.keys(list[0].geometry.attributes);
  let verts = 0, idx = 0;
  for (const o of list) { const g = o.geometry; verts += g.attributes.position.count; idx += g.index ? g.index.count : g.attributes.position.count; }
  const out = Object.fromEntries(names.map(n => [n, new Float32Array(verts * list[0].geometry.attributes[n].itemSize)]));
  const index = verts > 65535 ? new Uint32Array(idx) : new Uint16Array(idx);
  let vo = 0, io = 0;
  for (const o of list) {
    const g = o.geometry, n = g.attributes.position.count;
    mat.multiplyMatrices(inv, o.matrixWorld); nmat.getNormalMatrix(mat);
    const flip = mat.determinant() < 0;            // a mirrored piece: keep its faces pointing out
    for (const name of names) {
      const a = g.attributes[name], s = a.itemSize, dst = out[name];
      for (let i = 0; i < n; i++) {
        if (name === 'position') { v.fromBufferAttribute(a, i).applyMatrix4(mat); dst.set([v.x, v.y, v.z], (vo + i) * 3); }
        else if (name === 'normal') { v.fromBufferAttribute(a, i).applyMatrix3(nmat).normalize(); dst.set([v.x, v.y, v.z], (vo + i) * 3); }
        else for (let k = 0; k < s; k++) dst[(vo + i) * s + k] = a.getComponent(i, k);
      }
    }
    const count = g.index ? g.index.count : n, at = k => g.index ? g.index.getX(k) : k;
    for (let k = 0; k < count; k += 3) {
      index[io + k] = vo + at(k); index[io + k + 1] = vo + at(flip ? k + 2 : k + 1); index[io + k + 2] = vo + at(flip ? k + 1 : k + 2);
    }
    vo += n; io += count;
  }
  const geo = new THREE.BufferGeometry();
  for (const name of names) geo.setAttribute(name, new THREE.BufferAttribute(out[name], list[0].geometry.attributes[name].itemSize));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeBoundingSphere(); geo.computeBoundingBox();
  return geo;
}
