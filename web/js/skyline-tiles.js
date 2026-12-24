/* ---------- City tiles (pilot: Milan between the Duomo and the office) ---------- */
// scripts/bake-city.mjs cuts this part of the city into cities/<id>/manifest.json and one file per tile (see
// cities/README.md). All tiles are requested at once (118 KB in all), together with the whole city, and are built
// and shown nearest to the camera target first, before the rest of the city is built. Each tile has two levels of detail: near (each footprint exactly as the
// whole city draws it) and far (one plain block per building). Both use the city's own facade materials and go into
// one merged mesh per material, so the whole pilot costs three draw calls and the level can change per tile.
const TILE_RECHECK_M = 20;
// occluders: landmark materials that may stand between the camera and a pilot building (see at()); boxes: where the
// landmarks stand, as [centre, half size in metres, height], so a click far from them never raycasts their meshes.
// street: the material of the streets in the manifest (vertex colours, a polygon offset over the paving).
// The streets have their own material: at night a warm glow, as from the street lamps, makes the strip stand out from
// the dark paving. No light in the scene. The green marks are stronger by day, on the orange roofs (see tintSkyLife).
const milanStreetMat = new THREE.MeshLambertMaterial({ color: '#FFFFFF', vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8, emissive: '#C98A45', emissiveIntensity: 0 });
const cityMarkMat = new THREE.MeshBasicMaterial({ color: '#3FD68F', transparent: true, opacity: .3, depthWrite: false, fog: false });
const TILED_CITIES = { milan: { view: MILAN_VIEW_CENTER, materials: milanMats, street: () => milanStreetMat, near: milanFootprint, far: milanBlock, replaced: milanReplaced,
  occluders: () => [duomoMat, milanTowerMat, landmarkTrimMat],
  boxes: () => [...MILAN_LANDMARKS.map(l => [l.center, { duomo: 95, galleria: 115 }[l.kind] || 45, l.height]), ...MILAN_CONTEXT.map(t => [t.center, 35, t.height])] } };
// Area centroid of a ring: the same function as ringCentroid in scripts/bake-city.mjs. A footprint belongs to the
// tile that holds this point, and the whole city leaves out exactly those footprints, so the two must agree.
function tileCentroid(ring) {
  let a = 0, x = 0, z = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f; x += (ring[j][0] + ring[i][0]) * f; z += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  return [x / (3 * a), z / (3 * a)];
}
// Reads a city JSON file. XHR with responseType "json" hands over the parsed file in one task (its load event);
// fetch() then json() needs about three, and while software WebGL draws a frame each task waits for a whole frame.
function cityJSON(url, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    const x = new XMLHttpRequest(), stop = () => x.abort();
    x.open('GET', url); x.responseType = 'json';
    x.onload = () => { signal.removeEventListener('abort', stop); x.status === 200 && x.response ? resolve(x.response) : reject(new Error('unavailable')); };
    x.onerror = x.onabort = () => { signal.removeEventListener('abort', stop); reject(new Error('unavailable')); };
    signal.addEventListener('abort', stop, { once: true }); x.send();
  });
}
const cityTiles = (() => {
  const group = new THREE.Group(); group.name = 'city-tiles'; city.add(group);
  const settings = { on: !/[?&]tiles=0(&|$)/.test(location.search) };   // ?tiles=0 draws the whole city the old way
  const deferred = () => { let done; const promise = new Promise(r => { done = r; }); return { promise, done, settled: false }; };
  const settle = (d, v) => { if (!d.settled) { d.settled = true; d.done(v); } };
  let s = null, ready = deferred();   // the open session; whenReady() of the open session or of the next one
  let none = false;                   // the city shown has no tiles: whenReady() answers false at once
  let wanted = null;                  // the building to mark: kept across city changes, so it is marked when its tile arrives
  let marks = new Set();              // the buildings with room to rent (mark()): kept the same way
  const lastCam = new THREE.Vector3();

  // Merges the cached tile geometries of one material into one buffer (the merged mesh is what the GPU gets).
  function concat(geos) {
    const out = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'uv', 'color']) {
      const size = geos[0].attributes[name].itemSize, array = new Float32Array(geos.reduce((n, g) => n + g.attributes[name].array.length, 0));
      let at = 0; for (const g of geos) { array.set(g.attributes[name].array, at); at += g.attributes[name].array.length; }
      out.setAttribute(name, new THREE.BufferAttribute(array, size));
    }
    out.computeBoundingSphere(); return out;
  }
  function remerge() {
    const kit = TILED_CITIES[s.id];
    kit.materials.forEach((material, k) => {
      const geos = s.tiles.filter(t => (t.state === 'ready' || t.state === 'fallback') && t.level).map(t => t.cache[t.level][k]).filter(Boolean);
      let mesh = s.meshes[k];
      if (!geos.length) { if (mesh) { mesh.geometry.dispose(); group.remove(mesh); s.meshes[k] = null; } return; }
      const geo = concat(geos);
      if (mesh) { mesh.geometry.dispose(); mesh.geometry = geo; }
      else { mesh = s.meshes[k] = new THREE.Mesh(geo, material); mesh.matrixAutoUpdate = false; group.add(mesh); }
    });
    s.shown = s.meshes.some(Boolean);
  }
  function build(tile, level) {
    const kit = TILED_CITIES[s.id], batches = kit.materials.map(() => []);
    for (const item of tile.items) for (const part of item.parts) { const { style, geo } = kit[level](part, s.offset); batches[style].push(geo); }
    tile.cache[level] = batches.map(parts => parts.length ? mergeCityGeometry(parts) : null);
  }
  // Camera to the nearest point of a tile, with the camera's height over the street: the far blocks start well
  // beyond the pilot as seen from the office, so the default view keeps the near detail.
  function distance(tile, x, y, z) {
    const dx = Math.max(tile.box.min.x - x, 0, x - tile.box.max.x), dz = Math.max(tile.box.min.z - z, 0, z - tile.box.max.z);
    return Math.hypot(dx, dz, y - GROUND_Y);
  }
  function levelFor(tile, x, y, z) {
    const d = distance(tile, x, y, z), { nearBelow, farAbove } = s.manifest.lod;
    return d < nearBelow ? 'near' : d > farAbove ? 'far' : tile.level || 'near';   // between the two: keep what it has
  }
  function cameraXYZ() { const e = camera.matrixWorld.elements; return [e[12], e[13], e[14]]; }
  function relevel() {
    const [x, y, z] = cameraXYZ(); lastCam.set(x, y, z); let changed = false;
    for (const t of s.tiles) if (t.state === 'ready') {
      const want = levelFor(t, x, y, z); if (want === t.level) continue;
      if (!t.cache[want]) build(t, want); t.level = want; changed = true;
    }
    if (changed) remerge();
  }
  function ingest(tile, data) {
    const kit = TILED_CITIES[s.id], ok = r => Array.isArray(r) && r.length >= 3 && r.every(p => p.length === 2 && p.every(Number.isFinite));
    if (!Array.isArray(data.buildings)) throw new Error('Tile without buildings');
    tile.items = [];
    for (const b of data.buildings) {
      if (!/^osm:[wr][0-9]+$/.test(b.id) || !(b.h > 0) || s.byId.has(b.id)) continue;
      const parts = [b.rings, ...(b.more || [])].filter(rings => Array.isArray(rings) && rings.every(ok) && !kit.replaced(rings[0], s.manifest.center, s.offset))
        .map(rings => ({ h: b.h, heightSource: b.heightSource, rings }));
      if (!parts.length) continue;   // a landmark, the monument or the office stands here: it replaces the footprint
      const item = { id: b.id, tile: tile.key, heightSource: b.heightSource, address: typeof b.a === 'string' ? b.a : null, parts, box: new THREE.Box3() };
      for (const part of parts) {
        part.height = milanProfile(part).height;
        part.world = part.rings.map(r => r.map(([x, z]) => [x + s.offset[0], z + s.offset[1]]));
        for (const [x, z] of part.world[0]) item.box.expandByPoint(new THREE.Vector3(x, GROUND_Y, z)).expandByPoint(new THREE.Vector3(x, GROUND_Y + part.height, z));
      }
      const [cx, cz] = tileCentroid(b.rings[0]);
      item.h = parts[0].height; item.levels = Math.max(1, Math.round(item.h / 3.2)); item.center = { x: cx + s.offset[0], z: cz + s.offset[1] };
      tile.items.push(item); s.byId.set(b.id, item); tile.box.union(item.box);
    }
    const [x, y, z] = cameraXYZ(); tile.level = levelFor(tile, x, y, z); build(tile, tile.level); tile.state = 'ready';
  }
  // A tile that failed twice: if the whole city is already built, its footprints come from the snapshot instead
  // (near detail, not pickable); if not, skip() lets the whole city draw them. Either way there is no hole.
  function fallback(tile) {
    tile.state = 'failed'; if (!s.whole) return false;
    const kit = TILED_CITIES[s.id], [x0, z0, x1, z1] = tile.bounds, batches = kit.materials.map(() => []);
    for (const b of s.whole.buildings) {
      const [x, z] = tileCentroid(b.rings[0]);
      if (x < x0 || x >= x1 || z < z0 || z >= z1 || kit.replaced(b.rings[0], s.manifest.center, s.offset)) continue;
      const { style, geo } = kit.near(b, s.offset); batches[style].push(geo);
    }
    tile.cache.near = batches.map(parts => parts.length ? mergeCityGeometry(parts) : null); tile.level = 'near'; tile.state = 'fallback';
    return true;
  }
  // Builds the tiles that are in, strictly nearest first: a tile waits for the nearer ones to be built or to fail.
  function advance() {
    let changed = false;
    while (s.next < s.order.length) {
      const t = s.order[s.next];
      if (t.state === 'arrived') {
        try { ingest(t, t.data); } catch (_) { for (const item of t.items) s.byId.delete(item.id); t.items = []; fallback(t); }
        t.data = null; changed = true;
      } else if (t.state === 'failed') { if (fallback(t)) changed = true; }
      else if (t.state !== 'fallback' && t.state !== 'whole') break;
      s.next++;
    }
    if (changed) {
      remerge(); if (s.highlight && s.byId.has(s.highlight) && !s.overlay) drawHighlight();
      if (markable() !== s.marked) drawMarks();   // a marked building's tile just arrived
    }
    if (s.tiles.some(t => t.state === 'ready')) settle(s.ready, true);
    if (s.next === s.order.length) { settle(s.ready, s.tiles.some(t => t.state === 'ready')); settle(s.all, true); }
  }
  function load(tile) {
    const session = s; tile.state = 'load';
    cityJSON(`cities/${session.id}/${tile.file}`, session.abort.signal)
      .then(data => { if (session !== s) return; tile.data = data; tile.state = 'arrived'; advance(); })
      .catch(() => {
        if (session !== s || session.abort.signal.aborted) return;
        if (!tile.retried) { tile.retried = true; load(tile); return; }   // one more try
        tile.state = 'failed'; advance();
      });
  }
  // The streets of the manifest as one flat strip each, merged into one mesh (one draw call, no texture): asphalt
  // between two lighter pavement edges, by vertex colour. It lies on the paving and the depth offset of its material
  // keeps it in front (no z-fighting at rooftop distance). It casts no shadow.
  const STREET_PAVEMENT = 1.8, ASPHALT = new THREE.Color('#5F5E5C'), PAVEMENT = new THREE.Color('#B3ACA2');
  function streetStrip(line, width, offset, y) {
    const half = width / 2, across = [[-half - STREET_PAVEMENT, PAVEMENT], [-half, PAVEMENT], [-half, ASPHALT], [half, ASPHALT], [half, PAVEMENT], [half + STREET_PAVEMENT, PAVEMENT]];
    const pos = [], col = [], nor = [], index = [], n = line.length;
    for (let i = 0; i < n; i++) {
      // the side direction at a point: the mean of the two segments' normals, stretched so the edges stay parallel
      const a = line[Math.max(0, i - 1)], b = line[Math.min(n - 1, i + 1)], p = line[i];
      const d0 = i ? norm(p[0] - a[0], p[1] - a[1]) : null, d1 = i < n - 1 ? norm(b[0] - p[0], b[1] - p[1]) : null;
      const dir = d0 && d1 ? norm(d0[0] + d1[0], d0[1] + d1[1]) : d0 || d1, cos = d0 && d1 ? Math.max(.5, dir[0] * d1[0] + dir[1] * d1[1]) : 1;
      const sx = -dir[1] / cos, sz = dir[0] / cos;
      for (const [o, c] of across) { pos.push(p[0] + offset[0] + sx * o, y, p[1] + offset[1] + sz * o); col.push(c.r, c.g, c.b); nor.push(0, 1, 0); }
    }
    const k = across.length;
    for (let i = 0; i < n - 1; i++) for (let j = 0; j < k - 1; j++) {
      const v = i * k + j;
      for (const t of [[v, v + 1, v + k], [v + 1, v + k + 1, v + k]]) {
        const ax = pos[t[0] * 3], az = pos[t[0] * 3 + 2], bx = pos[t[1] * 3], bz = pos[t[1] * 3 + 2], cx = pos[t[2] * 3], cz = pos[t[2] * 3 + 2];
        index.push(...((bz - az) * (cx - ax) - (bx - ax) * (cz - az) > 0 ? t : [t[0], t[2], t[1]]));   // every face looks up
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(index); g.computeBoundingSphere();
    return g;
  }
  function norm(x, z) { const l = Math.hypot(x, z) || 1; return [x / l, z / l]; }
  function drawStreets() {
    const parts = s.streets.filter(st => st.line.length >= 2).map(st => streetStrip(st.line, st.width, s.offset, GROUND_Y - .05));
    if (!parts.length) return;
    const geo = parts.length > 1 ? concatStreets(parts) : parts[0];
    s.street = new THREE.Mesh(geo, TILED_CITIES[s.id].street()); s.street.name = 'city-streets'; s.street.matrixAutoUpdate = false; group.add(s.street);
  }
  function concatStreets(parts) {
    const out = new THREE.BufferGeometry(), index = []; let base = 0;
    for (const name of ['position', 'normal', 'color']) {
      const array = new Float32Array(parts.reduce((n, g) => n + g.attributes[name].array.length, 0)); let at = 0;
      for (const g of parts) { array.set(g.attributes[name].array, at); at += g.attributes[name].array.length; }
      out.setAttribute(name, new THREE.BufferAttribute(array, 3));
    }
    for (const g of parts) { for (const v of g.index.array) index.push(v + base); base += g.attributes.position.count; g.dispose(); }
    out.setIndex(index); out.computeBoundingSphere(); return out;
  }
  // A see-through shell `grow` metres outside the walls and above the roof of each part of a building.
  function shellParts(item, grow) {
    return item.parts.map(part => {
      const ring = part.world[0], [cx, cz] = tileCentroid(ring);
      const shape = new THREE.Shape(ring.map(([x, z]) => { const d = Math.hypot(x - cx, z - cz) || 1; return new THREE.Vector2(cx + (x - cx) * (1 + grow / d), -(cz + (z - cz) * (1 + grow / d))); }));
      const g = new THREE.ExtrudeGeometry(shape, { depth: part.height + grow, bevelEnabled: false, steps: 1 }); g.rotateX(-Math.PI / 2); g.translate(0, GROUND_Y, 0);
      g.deleteAttribute('uv'); return g;
    });
  }
  function drawHighlight() {
    if (s.overlay) { s.overlay.geometry.dispose(); group.remove(s.overlay); s.overlay = null; }
    const item = s.highlight && s.byId.get(s.highlight); if (!item) return;
    // Half a metre out: one draw call, whatever the level.
    const parts = shellParts(item, .5), geo = parts.length > 1 ? concatPlain(parts) : parts[0];
    s.overlay = new THREE.Mesh(geo, highlightMat); s.overlay.renderOrder = 2; group.add(s.overlay);
  }
  // The marked buildings that can be drawn now: in a tile that is in, and not the chosen one (its yellow shell wins).
  // A string, so advance() can tell cheaply whether a new tile brought a marked building.
  function markable() { return [...marks].filter(id => id !== s.highlight && s.byId.has(id)).join(' '); }
  // Every marked building in ONE mesh (one draw call, no shadow, nothing per frame): a fainter green shell, a bit
  // closer to the walls than the yellow one. Built only when the list, the chosen building or the tiles change.
  function drawMarks() {
    if (s.markMesh) { s.markMesh.geometry.dispose(); group.remove(s.markMesh); s.markMesh = null; }
    s.marked = markable(); if (!s.marked) return;
    const parts = s.marked.split(' ').flatMap(id => shellParts(s.byId.get(id), .3)), geo = parts.length > 1 ? concatPlain(parts) : parts[0];
    s.markMesh = new THREE.Mesh(geo, cityMarkMat); s.markMesh.name = 'city-marks'; s.markMesh.renderOrder = 1; s.markMesh.matrixAutoUpdate = false; group.add(s.markMesh);
  }
  function concatPlain(parts) {
    const out = new THREE.BufferGeometry();
    for (const name of ['position', 'normal']) {
      const array = new Float32Array(parts.reduce((n, g) => n + g.attributes[name].array.length, 0)); let at = 0;
      for (const g of parts) { array.set(g.attributes[name].array, at); at += g.attributes[name].array.length; }
      out.setAttribute(name, new THREE.BufferAttribute(array, 3));
    }
    for (const g of parts) g.dispose();   // once each, after both attributes are copied
    return out;
  }
  const highlightMat = new THREE.MeshBasicMaterial({ color: '#FFC21A', transparent: true, opacity: .55, depthWrite: false, fog: false });

  // Ray against one footprint prism (walls and roof), in world metres; returns the distance or Infinity.
  function prismHit(ray, part) {
    const o = ray.origin, d = ray.direction, bottom = GROUND_Y, top = GROUND_Y + part.height;
    let best = Infinity;
    if (Math.abs(d.y) > 1e-9) {
      const t = (top - o.y) / d.y;
      if (t > 0 && inside(part.world, o.x + t * d.x, o.z + t * d.z)) best = t;
    }
    for (const ring of part.world) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = ring[j][0], az = ring[j][1], ex = ring[i][0] - ax, ez = ring[i][1] - az, wx = ax - o.x, wz = az - o.z;
      const det = ex * d.z - d.x * ez; if (Math.abs(det) < 1e-12) continue;
      const t = (ex * wz - wx * ez) / det, u = (d.x * wz - wx * d.z) / det, y = o.y + t * d.y;
      if (t > 0 && t < best && u >= 0 && u <= 1 && y >= bottom && y <= top) best = t;
    }
    return best;
  }
  function inside(rings, x, z) {
    let c = false;
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++)
      if ((r[i][1] > z) !== (r[j][1] > z) && x < (r[j][0] - r[i][0]) * (z - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
    return c;
  }
  const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2(), hitPoint = new THREE.Vector3(), officeBox = new THREE.Box3();
  // Is something else nearer than `best` on the ray: the office (tower, rooms, other floors, roof) or a landmark?
  // Bounding boxes first; the real raycast, limited to `best`, runs only on the groups whose box the ray meets in
  // front of it. See-through glass (opacity below .5) does not count: the visitor sees the city through it.
  function occluded(ray, best) {
    const shown = o => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return !(o.material && o.material.visible === false); };
    const solid = m => !m || !(m.transparent && m.opacity < .5);
    const before = box => ray.intersectBox(box, hitPoint) && hitPoint.distanceTo(ray.origin) < best;
    raycaster.far = best;
    try {
      const hit = objects => raycaster.intersectObjects(objects, true).some(h => solid(h.object.material) && shown(h.object));
      for (const o of [ownTower, interior, shell, building]) if (o && shown(o) && before(officeBox.setFromObject(o)) && hit([o])) return true;
      if ((s.landmarkBoxes || []).some(before)) {
        const mats = TILED_CITIES[s.id].occluders();
        if (hit(skyline.children.filter(m => mats.includes(m.material)))) return true;
      }
      return false;
    } finally { raycaster.far = Infinity; }
  }

  // The streets of a manifest that look valid; a broken entry is left out, never drawn half.
  function streetsOf(manifest) {
    const ok = st => st && typeof st.id === 'string' && typeof st.name === 'string' && Array.isArray(st.line) && st.line.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))
      && Array.isArray(st.buildings) && st.buildings.every(b => b && typeof b.id === 'string');
    return (Array.isArray(manifest.streets) ? manifest.streets.filter(ok) : []).map(st => ({ ...st, width: st.width > 0 ? st.width : 9 }));
  }
  function onStreet(id) {
    for (const st of s.streets) { const b = st.buildings.find(x => x.id === id); if (b) return { id: st.id, name: st.name, side: b.side, order: b.order }; }
    return null;
  }
  return {
    covers: id => settings.on && Object.hasOwn(TILED_CITIES, id),
    // Reads the manifest. The tiles start loading with start(), once the street level of the city is set.
    async open(id, signal) {
      if (!this.covers(id)) return false;
      let manifest;
      try { manifest = await cityJSON(`cities/${id}/manifest.json`, signal); }
      catch (_) { return false; }
      if (signal.aborted || manifest.city !== id || !Array.isArray(manifest.tiles) || !manifest.lod || !manifest.pilot) return false;
      this.close();
      const abort = new AbortController(); signal.addEventListener('abort', () => abort.abort(), { once: true });
      const offset = cityPoint(manifest.center, TILED_CITIES[id].view);
      none = false;
      const session = s = { id, manifest, offset, abort, ready, all: deferred(), next: 0, order: [], whole: null, meshes: [], byId: new Map(), shown: false, highlight: wanted, overlay: null, markMesh: null, marked: '', street: null, streets: streetsOf(manifest),
        tiles: manifest.tiles.filter(t => t.file && t.buildings > 0).map(t => ({ key: t.key, file: t.file, bounds: t.bounds, state: 'wait', level: null, items: [], cache: {},
          box: new THREE.Box3(new THREE.Vector3(t.bounds[0] + offset[0], GROUND_Y, t.bounds[1] + offset[1]), new THREE.Vector3(t.bounds[2] + offset[0], GROUND_Y, t.bounds[3] + offset[1])) })) };
      // A cancelled load settles its promises, so whoever waits on them goes on (and sees it was cancelled).
      abort.signal.addEventListener('abort', () => { settle(session.ready, session.tiles.some(t => t.state === 'ready')); settle(session.all, false); }, { once: true });
      return true;
    },
    // Requests every tile at once; they are built nearest to the camera target first (advance()).
    start() {
      if (!s || s.started) return;
      s.started = true; const target = cam.target;
      s.tiles.forEach(t => { t.box.min.y = t.box.max.y = GROUND_Y; });
      s.landmarkBoxes = TILED_CITIES[s.id].boxes().map(([center, r, h]) => { const [x, z] = cityPoint(center, TILED_CITIES[s.id].view);
        return new THREE.Box3(new THREE.Vector3(x - r, GROUND_Y, z - r), new THREE.Vector3(x + r, GROUND_Y + h + 5, z + r)); });
      drawStreets();
      s.order = [...s.tiles].sort((a, b) => distance(a, target.x, GROUND_Y, target.z) - distance(b, target.x, GROUND_Y, target.z));
      s.order.forEach(load);
      if (!s.order.length) advance();
    },
    // The city shown has no tiles (another city, ?tiles=0, or no manifest): whenReady() answers false.
    none() { none = true; settle(ready, false); ready = deferred(); },
    // Cancels the requests still pending and disposes every geometry of the tiles.
    close() {
      if (!s) return;
      s.abort.abort();
      for (const t of s.tiles) for (const level of Object.values(t.cache)) for (const g of level) if (g) g.dispose();
      for (const m of s.meshes) if (m) m.geometry.dispose();
      if (s.overlay) s.overlay.geometry.dispose();
      if (s.markMesh) s.markMesh.geometry.dispose();
      if (s.street) s.street.geometry.dispose();
      group.clear(); settle(s.ready, false); settle(s.all, false);
      if (s.ready === ready) ready = deferred();
      s = null;
    },
    whenReady: () => none ? Promise.resolve(false) : (s ? s.ready : ready).promise,
    loaded: () => s ? s.all.promise : Promise.resolve(false),
    // Waits n frames, so what was just built reaches the screen before a long task (a hidden tab does not draw).
    frames: n => new Promise(done => { let k = 0; const next = () => { if (++k > n) return done(); let fired = false;
      const go = () => { if (!fired) { fired = true; setTimeout(next); } }; requestAnimationFrame(go); setTimeout(go, 250); }; next(); }),
    // For the whole city: leaves out the footprints whose centroid lies in a tile that is shown or still loading.
    // A tile that has already failed twice is left to the whole city.
    skip(data) {
      if (!s || data.id !== s.id || String(data.center) !== String(s.manifest.center)) return null;
      s.whole = data;   // a tile that fails from now on is drawn from it (fallback)
      for (const t of s.tiles) if (t.state === 'failed') t.state = 'whole';   // already failed: the whole city draws it
      const session = s, [x0, z0, x1, z1] = s.manifest.pilot.bounds, size = s.manifest.tileSize, byKey = new Map(s.tiles.map(t => [t.key, t]));
      return b => {
        const [x, z] = tileCentroid(b.rings[0]); if (!(x >= x0 && x < x1 && z >= z0 && z < z1)) return false;
        const t = byKey.get(`${Math.floor((x - x0) / size)}-${Math.floor((z - z0) / size)}`); return session === s && !!t && t.state !== 'whole';
      };
    },
    // Called every frame: it only reads the camera position and does nothing until the camera moved TILE_RECHECK_M.
    tick() {
      if (!s || !s.shown) return;
      const e = camera.matrixWorld.elements, dx = e[12] - lastCam.x, dy = e[13] - lastCam.y, dz = e[14] - lastCam.z;
      if (dx * dx + dy * dy + dz * dz > TILE_RECHECK_M * TILE_RECHECK_M) relevel();
    },
    firstShown: id => !!s && s.id === id && s.shown,
    setEnabled(on) { settings.on = !!on; return setCity(cityKey); },
    get enabled() { return settings.on; },
    // For tests and the performance probe.
    state: () => s && { id: s.id, tiles: s.tiles.map(t => ({ key: t.key, state: t.state, level: t.level, buildings: t.items.length })), meshes: group.children.length },

    // --- the interface for other code, through cityBuildings below ---
    at(clientX, clientY) {
      if (!s) return null;
      const rect = renderer.domElement.getBoundingClientRect(); if (!rect.width || !rect.height) return null;
      ndc.set((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1);
      camera.updateMatrixWorld(); raycaster.setFromCamera(ndc, camera);
      const ray = raycaster.ray, tiles = [];
      for (const t of s.tiles) if (t.state === 'ready' && t.items.length && ray.intersectBox(t.box, hitPoint)) tiles.push([hitPoint.distanceTo(ray.origin), t]);
      tiles.sort((a, b) => a[0] - b[0]);
      let best = Infinity, id = null;
      for (const [entry, t] of tiles) {
        if (entry > best) break;   // tile boxes are tested first; a farther tile cannot hold a nearer building
        for (const item of t.items) {
          if (!ray.intersectBox(item.box, hitPoint)) continue;
          for (const part of item.parts) { const d = prismHit(ray, part); if (d < best) { best = d; id = item.id; } }
        }
      }
      return id && !occluded(ray, best) ? id : null;
    },
    info(id) {
      const item = s && s.byId.get(id); if (!item) return null;
      return { id: item.id, h: item.h, heightSource: item.heightSource, levels: item.levels, center: { ...item.center }, tile: item.tile, address: item.address, street: onStreet(id) };
    },
    street(id) {
      const st = s && s.streets.find(x => x.id === id); if (!st) return null;
      return { id: st.id, name: st.name, line: st.line.map(([x, z]) => [x + s.offset[0], z + s.offset[1]]), buildings: [...st.buildings].sort((a, b) => a.order - b.order).map(b => b.id) };
    },
    highlight(id) {
      wanted = id || null; if (!s) return false;
      const was = s.highlight; s.highlight = wanted; drawHighlight();
      if (marks.has(was) || marks.has(wanted)) drawMarks();   // the green mark steps aside for the yellow one, and back
      return !!s.overlay;
    },
    mark(ids) {
      const next = new Set((ids || []).filter(id => typeof id === 'string'));
      if (next.size === marks.size && [...next].every(id => marks.has(id))) return;   // same list: keep the mesh
      marks = next; if (s) drawMarks();
    },
    marked: () => [...marks].sort(),
    markedShown: () => s && s.marked ? s.marked.split(' ').sort() : [],
    ids: () => s ? [...s.byId.keys()] : [],
  };
})();

// The buildings of the pilot area, for other code (for example a catalogue of rentable units). Ids are OpenStreetMap
// ids: "osm:w<way id>" or "osm:r<relation id>". They do not depend on tiles or file order.
//   cityBuildings.at(clientX, clientY)  the id of the pilot building under that screen point, or null (also when the
//                                       office or a landmark is nearer on that line; see-through glass does not
//                                       count). Test it on a click,
//                                       not on every pointer move: tile boxes first, then a few footprints.
//   cityBuildings.info(id)              { id, h, heightSource, levels, center: { x, z }, tile, address, street } or
//                                       null. h is the height drawn, in metres (heightSource "default": an estimate,
//                                       not map data); levels is the floor count estimated from h (3.2 m a floor, at
//                                       least 1); center is in scene coordinates; tile is the key of its tile.
//                                       address is the real address ("Via Torino 20"), the street name alone when
//                                       its number is not known, or null off the mapped streets. street is
//                                       { id, name, side: "L"|"R" (walking away from the Duomo), order (1 = nearest
//                                       the Duomo) } or null.
//   cityBuildings.street(id)            { id, name, line: [[x, z], ...] in scene coordinates, buildings: [ids from
//                                       the Duomo end] } or null; for example cityBuildings.street('via-torino').
//                                       It lists every building of the street, also one whose tile is not in yet.
//                                       The street itself is drawn as one flat strip (one draw call).
//   cityBuildings.highlight(id)         marks that building with a see-through yellow shell (null clears). One draw
//                                       call in all; it stays through a change of level of detail. Asked before
//                                       the building's tile is in (or in another city), it is kept and drawn as
//                                       soon as that tile arrives; it answers true only when drawn now.
//   cityBuildings.mark(ids)             marks those buildings with a fainter see-through green shell (the catalogue
//                                       uses it for buildings with a free unit; [] clears). All marks are one mesh,
//                                       one draw call, no shadow; it is rebuilt only when the list changes (an equal
//                                       list does nothing). Like highlight, the list is kept across city changes and
//                                       drawn when a building's tile arrives. The highlighted building shows only
//                                       its yellow shell.
//   cityBuildings.marked()              the ids asked by mark(), sorted (read-only copy).
//   cityBuildings.markedShown()         the ids whose mark is drawn now, sorted.
//   cityBuildings.ids()                 the ids loaded so far.
//   cityBuildings.whenReady()           resolves true when the manifest and the nearest tile are in. It resolves
//                                       false when that load is cancelled, and at once when the city shown has no
//                                       tiles (another city, ?tiles=0, or no manifest). Before the first city is
//                                       chosen, it waits for it.
const cityBuildings = {
  at: (clientX, clientY) => cityTiles.at(clientX, clientY),
  info: id => cityTiles.info(id),
  street: id => cityTiles.street(id),
  highlight: id => cityTiles.highlight(id),
  mark: ids => cityTiles.mark(ids),
  marked: () => cityTiles.marked(),
  markedShown: () => cityTiles.markedShown(),
  ids: () => cityTiles.ids(),
  whenReady: () => cityTiles.whenReady(),
};
