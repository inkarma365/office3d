/* ---------- skyline ---------- */
const skyTex = canvasTex(8, 512);
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(420, 32, 16), new THREE.MeshBasicMaterial({ map: skyTex.t, side: THREE.BackSide, fog: false, depthWrite: false }));
skyDome.renderOrder = -1; scene.add(skyDome);
scene.fog = new THREE.Fog('#D6E1E7', 120, 420);
function drawSky(T) {
  const x = skyTex.x, g = x.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0, T.skyTop); g.addColorStop(.47, T.skyMid); g.addColorStop(.5, T.haze); g.addColorStop(1, T.skyLow);
  x.fillStyle = g; x.fillRect(0, 0, 8, 512); skyTex.t.needsUpdate = true;
}
// facade: 8 windows x 4 storeys per 12x12 tile; a second map says which windows are lit at night
const facade = canvasTex(256, 256), litMap = canvasTex(256, 256);
{ const f = facade.x, l = litMap.x; f.fillStyle = '#DCE1E3'; f.fillRect(0, 0, 256, 256); l.fillStyle = '#000'; l.fillRect(0, 0, 256, 256);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 8; c++) { const X = c * 32 + 5, Y = r * 64 + 10;
    f.fillStyle = `rgb(${88 + Math.random() * 20},${108 + Math.random() * 20},${128 + Math.random() * 18})`; f.fillRect(X, Y, 22, 46);
    f.fillStyle = 'rgba(255,255,255,.18)'; f.fillRect(X, Y, 22, 10);
    if (Math.random() < .42) { l.fillStyle = pick(['#FFD58A','#FFE7B8','#FFC870','#DDEBFF']); l.fillRect(X, Y, 22, 46); } }
  [facade, litMap].forEach(T => { T.t.wrapS = T.t.wrapT = THREE.RepeatWrapping; }); }
const CITY_TINTS = ['#9FB0BC','#8C9CA8','#B8B4AC','#7E8E99','#A9B3B8','#C2BEB5'];
const cityMats = CITY_TINTS.map(c => new THREE.MeshLambertMaterial({ color: c, map: facade.t, emissiveMap: litMap.t, emissive: new THREE.Color('#FFFFFF'), emissiveIntensity: 0 }));
const beaconMat = new THREE.MeshBasicMaterial({ color: '#FF3B30' });
// the office is a high floor of its own tower; the rest of the city sits well below and further out.
// Each city may set its own street level (CITY_GROUND_Y, applied by setCityGround before the city is built).
let GROUND_Y = -150;
function facadeBox(w, h, d, mat) {
  const geo = new THREE.BoxGeometry(w, h, d), uv = geo.attributes.uv, tile = 12;
  [[d, h], [d, h], null, null, [w, h], [w, h]].forEach((f, fi) => { for (let k = 0; k < 4; k++) { const i = fi * 4 + k;
    if (f) uv.setXY(i, uv.getX(i) * f[0] / tile, uv.getY(i) * f[1] / tile); else uv.setXY(i, .01, .99); } });
  return new THREE.Mesh(geo, mat);
}
const city = new THREE.Group(); scene.add(city);
const skyline = new THREE.Group(); city.add(skyline);
const streetPlane = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.MeshLambertMaterial({ color: '#8E989C' }));
streetPlane.rotation.x = -Math.PI / 2; streetPlane.position.y = GROUND_Y; city.add(streetPlane);
const ownTower = facadeBox(28.6, -1.1 - GROUND_Y, 18.6, cityMats[3]); ownTower.position.set(0, (GROUND_Y - 1.1) / 2, 0); city.add(ownTower);
function buildGenericCity() {
  const city = skyline;
  const placed = [];
  for (let n = 0; n < 1400 && placed.length < 260; n++) {
    const ang = rand(0, Math.PI * 2), dist = rand(60, 340), x = Math.cos(ang) * dist, z = Math.sin(ang) * dist;
    const w = rand(12, 28), d = rand(12, 28);
    if (placed.some(p => Math.abs(p.x - x) < (p.w + w) / 2 + 4 && Math.abs(p.z - z) < (p.d + d) / 2 + 4)) continue;
    const top = dist < 130 ? rand(-95, -18) : dist < 220 ? rand(-70, 8) : rand(-45, 55);
    const h = top - GROUND_Y;
    const b = facadeBox(w, h, d, pick(cityMats)); b.position.set(x, GROUND_Y + h / 2, z); city.add(b);
    placed.push({ x, z, w, d });
    if (Math.random() < .5) { const ac = new THREE.Mesh(new THREE.BoxGeometry(rand(2, 5), 1.6, rand(2, 5)), cityMats[2]); ac.position.set(x + rand(-w / 4, w / 4), top + .8, z + rand(-d / 4, d / 4)); city.add(ac); }
    if (top > 0 && Math.random() < .6) { const m = new THREE.Mesh(new THREE.CylinderGeometry(.25, .25, 12, 6), cityMats[0]); m.position.set(x, top + 6, z); city.add(m);
      const bl = new THREE.Mesh(new THREE.SphereGeometry(.7, 8, 6), beaconMat); bl.position.set(x, top + 12.2, z); city.add(bl); }
  } }
buildGenericCity(); batchGenericCity();

// Non-indexed triangles with one material per batch; no geometry groups (and no extra draw calls).
function mergeCityGeometry(parts) {
  const merged = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv']) {
    const size = parts[0].attributes[name].itemSize, length = parts.reduce((n, g) => n + g.attributes[name].array.length, 0);
    const array = new Float32Array(length); let offset = 0;
    for (const g of parts) { array.set(g.attributes[name].array, offset); offset += g.attributes[name].array.length; }
    merged.setAttribute(name, new THREE.BufferAttribute(array, size));
  }
  if (parts.some(g => g.attributes.color)) {
    const colors = new Float32Array(merged.attributes.position.count * 3); let offset = 0;
    for (const g of parts) {
      const length = g.attributes.position.count * 3;
      if (g.attributes.color) colors.set(g.attributes.color.array, offset); else colors.fill(1, offset, offset + length);
      offset += length;
    }
    merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  parts.forEach(g => g.dispose()); merged.computeBoundingSphere(); return merged;
}
function batchGenericCity() {
  const batches = new Map();
  skyline.children.forEach(o => {
    const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone(); o.updateMatrix(); geo.applyMatrix4(o.matrix);
    if (!batches.has(o.material)) batches.set(o.material, []); batches.get(o.material).push(geo);
  });
  clearCity(); batches.forEach((parts, mat) => skyline.add(new THREE.Mesh(mergeCityGeometry(parts), mat)));
}
const cityUV = {
  generateTopUV: () => [0, 0, 0].map(() => new THREE.Vector2(.01, .99)),
  generateSideWallUV: (g, v, a, b, c, d) => {
    const dx = v[b * 3] - v[a * 3], dy = v[b * 3 + 1] - v[a * 3 + 1], length = Math.hypot(dx, dy) || 1;
    return [a, b, c, d].map(i => new THREE.Vector2(((v[i * 3] - v[a * 3]) * dx + (v[i * 3 + 1] - v[a * 3 + 1]) * dy) / length / 12, v[i * 3 + 2] / 12));
  }
};
// Hand-built interpretations, not survey meshes. Coordinates/heights and references: cities/README.md.
const SF_VIEW_CENTER = [37.7843, -122.3995];
const SF_LANDMARKS = [
  { name: 'Salesforce Tower', center: [37.7897, -122.3972], height: 326.1 },
  { name: 'Transamerica Pyramid', center: [37.795169, -122.402602], height: 260 },
  { name: '181 Fremont', center: [37.789788, -122.395356], height: 250.1 }
];
function cityPoint(center, origin) {
  return [(center[1] - origin[1]) * Math.PI / 180 * 6371000 * Math.cos(origin[0] * Math.PI / 180),
    (origin[0] - center[0]) * Math.PI / 180 * 6371000];
}
function footprintNear(ring, point, radius) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j], [bx, bz] = ring[i], [x, z] = point;
    if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside;
    const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    if (Math.hypot(x - ax - t * dx, z - az - t * dz) < radius) return true;
  }
  return inside;
}
// Three original facade drawings share one atlas and one draw call. No downloaded imagery.
const landmarkFacade = canvasTex(768, 1024), landmarkLights = canvasTex(768, 1024);
{
  const f = landmarkFacade.x, l = landmarkLights.x;
  l.fillStyle = '#000'; l.fillRect(0, 0, 768, 1024);
  ['#7496A6', '#DED9CB', '#7095A4'].forEach((base, tile) => {
    const X = tile * 256; f.fillStyle = base; f.fillRect(X, 0, 256, 1024);
    const floors = [70, 64, 56];
    for (let row = 0; row < floors[tile]; row++) {
      const y = row * 1024 / floors[tile], height = 1024 / floors[tile];
      for (let col = 0; col < 16; col++) {
        const x = X + col * 16;
        const crown = tile === 0 && row < 9, spire = tile === 1 && row < 16;
        if (spire) continue;
        f.fillStyle = tile === 1 ? '#68757B' : ['#719CB0','#7EA9BC','#8DB6C6','#9FC1CE'][Math.min(3, Math.floor(col / 4))];
        f.fillRect(x + (tile === 1 ? 4 : 1), y + 2, tile === 1 ? 8 : 14, height - 4);
        f.fillStyle = crown ? '#BECFD7' : 'rgba(232,245,248,.45)'; f.fillRect(x, y, 1.5, height);
        if (crown || (row * 13 + col * 7 + tile * 11) % 17 < 5) {
          l.fillStyle = crown ? '#B1D7F5' : (row + col) % 3 ? '#F1D8A7' : '#BFD8E2';
          l.fillRect(x + 3, y + 3, 10, height - 5);
        }
      }
    }
  });
}
const landmarkMat = new THREE.MeshLambertMaterial({ map: landmarkFacade.t, emissiveMap: landmarkLights.t, emissive: '#FFFFFF', emissiveIntensity: 0 });
const landmarkTrimMat = new THREE.MeshLambertMaterial({ color: '#FFFFFF', vertexColors: true });
// Rings are clockwise in the ground plane. Each quarter uses one complete facade tile.
function landmarkLoft(rings, tile, height) {
  const positions = [], uvs = [], n = rings[0].length;
  const vertex = (p, u, y) => { positions.push(...p); uvs.push((tile + .008 + u * .984) / 3, Math.max(.001, Math.min(.999, y / height))); };
  for (let r = 0; r < rings.length - 1; r++) for (let j = 0; j < n; j++) {
    const k = (j + 1) % n, a = rings[r][j], b = rings[r][k], c = rings[r + 1][k], d = rings[r + 1][j];
    const u = j % (n / 4) / (n / 4), v = u + 4 / n;
    [[a,u],[d,u],[c,v],[a,u],[c,v],[b,v]].forEach(([p,s]) => vertex(p, s, p[1]));
  }
  const roof = rings[rings.length - 1], center = roof.reduce((a,p) => a.map((v,i) => v + p[i] / n), [0,0,0]);
  for (let j = 0; j < n; j++) [center, roof[(j + 1) % n], roof[j]].forEach(p => vertex(p, .5, height));
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); g.computeVertexNormals(); return g;
}
// A scenic reconstruction: actual NW bearing, compressed distance and span for readability.
const SF_BRIDGE = { center: [37.8199, -122.4783], distance: 3600, span: 1280, tower: 227, deck: 80, angle: 1.75 };
function buildSFBridge() {
  const parts = [], orange = '#BC492D';
  const colorize = (g, color) => {
    const c = new THREE.Color(color), colors = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < colors.length; i += 3) { colors[i] = c.r; colors[i+1] = c.g; colors[i+2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3)); parts.push(g);
  };
  const beam = (a,b,width,depth=width,color=orange) => {
    const start = new THREE.Vector3(...a), end = new THREE.Vector3(...b), delta = end.clone().sub(start);
    const g = new THREE.BoxGeometry(width, delta.length(), depth).toNonIndexed();
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0), delta.clone().normalize())));
    g.translate(...start.add(end).multiplyScalar(.5).toArray()); colorize(g,color);
  };
  const half = SF_BRIDGE.span / 2, deck = SF_BRIDGE.deck, top = SF_BRIDGE.tower, end = half + 205;
  // Two Art Deco towers, open portals and stepped crossbeams.
  for (const x of [-half,half]) {
    for (const z of [-18,18]) {
      beam([x,0,z],[x,top,z],9,10);
      beam([x,top-14,z],[x,top+3,z],7,8);
    }
    for (const y of [deck-12,deck+25,deck+69,deck+107,top-4]) beam([x,y,-18],[x,y,18],7,7);
    beam([x,3,-25],[x,3,25],22,12,'#A7AAA0');
  }
  const road = new THREE.BoxGeometry(end*2,5,34).toNonIndexed(); road.translate(0,deck,0); colorize(road,'#596469');
  for (const z of [-19,19]) {
    beam([-end,deck-5,z],[end,deck-5,z],4,4);
    beam([-end,deck+3,z],[end,deck+3,z],1.3);
    // The parabolic main cable meets the tower tops and descends to the anchorages.
    const cableY = x => Math.abs(x) <= half ? deck + 16 + (top - deck - 16) * (x / half) ** 2
      : top + (deck + 5 - top) * (Math.abs(x) - half) / (end - half);
    const xs = Array.from({length:65},(_,i) => -half + SF_BRIDGE.span*i/64);
    xs.unshift(-end); xs.push(end);
    for (let i=0;i<xs.length-1;i++) beam([xs[i],cableY(xs[i]),z],[xs[i+1],cableY(xs[i+1]),z],2.2);
    for (let i=1;i<64;i+=2) { const x=-half+SF_BRIDGE.span*i/64; beam([x,deck,z],[x,cableY(x),z],.9); }
    for (let x=-end;x<end-20;x+=32) {
      beam([x,deck-12,z],[Math.min(x+32,end),deck-5,z],1.1);
      beam([x,deck-5,z],[Math.min(x+32,end),deck-12,z],1.1);
    }
  }
  const [dx,dz] = cityPoint(SF_BRIDGE.center,SF_VIEW_CENTER), distance = Math.hypot(dx,dz);
  parts.forEach(g => { g.rotateY(SF_BRIDGE.angle); g.translate(dx/distance*SF_BRIDGE.distance, GROUND_Y, dz/distance*SF_BRIDGE.distance); });
  return parts;
}

// Continuous illustrative coast and terrain, independent of the real OSM building database.
function buildSFBackdrop() {
  const parts = [];
  const colorize = (g, color) => {
    const c = new THREE.Color(color), a = new Float32Array(g.attributes.position.count * 3);
    for (let i=0;i<a.length;i+=3) { a[i]=c.r; a[i+1]=c.g; a[i+2]=c.b; }
    g.setAttribute('color',new THREE.BufferAttribute(a,3)); parts.push(g);
  };
  const sea = new THREE.PlaneGeometry(24000,24000).toNonIndexed(); sea.rotateX(-Math.PI/2); sea.translate(0,GROUND_Y-2,0); colorize(sea,'#719DAA');
  const coast = [[-12000,12000],[12000,12000],[12000,2200],[3200,2100],[2850,1700],[2700,900],
    [2550,0],[2500,-1900],[2000,-2750],[1000,-3250],[-700,-3350],[-1750,-3100],[-2300,-2700],
    [-2550,-1850],[-2850,-1400],[-3700,-950],[-4800,-350],[-6500,700],[-12000,2200]];
  const land = new THREE.ShapeGeometry(new THREE.Shape(coast.map(([x,z]) => new THREE.Vector2(x,-z))));
  const landGeo = land.toNonIndexed(); land.dispose(); landGeo.rotateX(-Math.PI/2); landGeo.translate(0,GROUND_Y,0); colorize(landGeo,'#979E93');
  // Height fields with submerged edges replace the old vertical, single-sided shore cards.
  const terrain = (nx,nz,point,color) => {
    const p=[],uv=[],colors=[],base=new THREE.Color(color);
    const vertex = (i,j) => {
      const v=point(i/nx,j/nz); p.push(...v); uv.push(i/nx,j/nz);
      const shade=.88+.12*Math.sin(i*.7+j*.4); colors.push(base.r*shade,base.g*shade,base.b*shade);
    };
    for(let i=0;i<nx;i++) for(let j=0;j<nz;j++) [[i,j],[i,j+1],[i+1,j+1],[i,j],[i+1,j+1],[i+1,j]].forEach(([x,z])=>vertex(x,z));
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(p,3)); g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3)); g.computeVertexNormals(); parts.push(g);
  };
  const [bx,bz]=cityPoint(SF_BRIDGE.center,SF_VIEW_CENTER), length=Math.hypot(bx,bz), cx=bx/length*SF_BRIDGE.distance, cz=bz/length*SF_BRIDGE.distance;
  const c=Math.cos(SF_BRIDGE.angle),s=Math.sin(SF_BRIDGE.angle), end=SF_BRIDGE.span/2+205;
  terrain(42,44,(u,v)=>{
    const z=(v-.5)*12000, shore=end-40+Math.abs(z)*.14+90*Math.sin(z/900), x=shore+u*10000;
    const rise=1-Math.exp(-u*10000/650), ridge=450+300*Math.sin(u*7+v*4)**2+180*Math.cos(v*9)**2;
    return [cx+x*c+z*s,GROUND_Y-4+rise*ridge,cz-x*s+z*c];
  },'#5F756B');
  // Western / southern ridges sit beyond the enlarged city sample, with a gentle foot slope.
  terrain(36,40,(u,v)=>{
    const x=-9800+u*7500,z=-900+v*12000;
    const rise=(1-Math.exp(-(1-u)*7500/550))*Math.min(1,v*12);
    const h=rise*(100+150*Math.sin(u*7+v*10)**2+80*Math.cos(v*12)**2);
    return [x,GROUND_Y+h,z];
  },'#8A947E');
  return parts;
}

function buildSFLandmarks() {
  const bodies = [], trims = [];
  SF_LANDMARKS.forEach((landmark, index) => {
    const localBody = [], localTrim = [];
    const beam = (a, b, width = .6) => {
      const start = new THREE.Vector3(...a), end = new THREE.Vector3(...b), delta = end.clone().sub(start);
      const g = new THREE.CylinderGeometry(width, width, delta.length(), 4).toNonIndexed();
      g.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0), delta.clone().normalize())));
      g.translate(...start.add(end).multiplyScalar(.5).toArray()); localTrim.push(g);
    };
    if (index === 0) {
      const profiles = [[0,27],[24,28],[100,27.7],[200,25.5],[260,22.5],[289,19],[308,14],[320,8],[326.1,.6]];
      const rings = profiles.map(([y,r]) => Array.from({length:64}, (_,j) => {
        const a = j / 64 * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        return [Math.sign(c) * Math.abs(c) ** .65 * r, y, Math.sign(s) * Math.abs(s) ** .65 * r];
      }));
      localBody.push(landmarkLoft(rings, index, landmark.height));
      for (let j = 0; j < 64; j += 2) for (let r = 4; r < rings.length - 1; r++) beam(rings[r][j], rings[r + 1][j], .23);
      for (const r of [4,5,6,7]) for (let j = 0; j < 64; j++) beam(rings[r][j], rings[r][(j+1)%64], .18);
    } else if (index === 1) {
      const ring = (y,r) => [[r,y,r],[-r,y,r],[-r,y,-r],[r,y,-r]];
      localBody.push(landmarkLoft([[13,25],[174,9.5],[210,5.5],[260,.15]].map(([y,r]) => ring(y,r)), index, landmark.height));
      // Open concrete base with its characteristic V braces, and the two elevator wings.
      for (let side = 0; side < 4; side++) {
        const lower = ring(0,25), upper = ring(13,25), a = upper[side], b = upper[(side+1)%4];
        for (let k = 0; k < 3; k++) {
          const t = (k + .5) / 3, foot = lower[side].map((v,i) => v * (1-t) + lower[(side+1)%4][i] * t);
          beam(foot, a.map((v,i) => v * (1-k/3) + b[i] * k/3), .95);
          beam(foot, a.map((v,i) => v * (1-(k+1)/3) + b[i] * (k+1)/3), .95);
        }
      }
      [-1,1].forEach(s => { const g = new THREE.BoxGeometry(7,80,7).toNonIndexed(); g.translate(s*12,155,0); localTrim.push(g); });
    } else {
      const ring = (y,w,d,shift=0) => [[w+shift,y,d],[-w+shift,y,d],[-w+shift,y,-d],[w+shift,y,-d]];
      const rings = [ring(0,15,21), ring(70,14,20,1), ring(140,12.5,18,2), ring(209,11,16,3)];
      const roof = ring(229,10.5,15.5,3); roof[0][1] = roof[3][1] = 218; rings.push(roof);
      localBody.push(landmarkLoft(rings, index, 229));
      for (let r = 0; r < rings.length-1; r++) for (let j = 0; j < 4; j++) {
        beam(rings[r][j], rings[r+1][j], .65);
        beam(rings[r][j], rings[r+1][(j+1)%4], .75);
        beam(rings[r][(j+1)%4], rings[r+1][j], .75);
      }
      beam([-7.5,229,-15.5],[-7.5,250.1,-15.5],.5);
    }
    const [x,z] = cityPoint(landmark.center, SF_VIEW_CENTER);
    for (const [parts,target] of [[localBody,bodies],[localTrim,trims]]) parts.forEach(g => {
      g.rotateY(-.66); g.translate(x, GROUND_Y, z); target.push(g);
    });
  });
  trims.push(...buildSFBridge(), ...buildSFBackdrop());
  [[bodies,landmarkMat],[trims,landmarkTrimMat]].forEach(([parts,material]) => skyline.add(new THREE.Mesh(mergeCityGeometry(parts), material)));
}
// Gangnam is a photo-guided interpretation over the unchanged OSM snapshot.
const GANGNAM_VIEW_CENTER = [37.4992, 127.0338];
const GANGNAM_LANDMARKS = [
  { name: 'Gangnam Finance Center', center: [37.50001544, 127.03653603], height: 204, kind: 'gfc' },
  { name: 'GS Tower', center: [37.50223677, 127.03769228], height: 167, kind: 'gs' },
  { name: 'Centerfield North', center: [37.50355877, 127.04159179], height: 159, kind: 'centerfield' },
  { name: 'Centerfield South', center: [37.50290226, 127.04134241], height: 159, kind: 'centerfield' },
  { name: 'GT Tower', center: [37.49806, 127.02594], height: 130.1, kind: 'gt' }
];
const gangnamFacade = canvasTex(768, 1024), gangnamLights = canvasTex(768, 1024);
{
  const f = gangnamFacade.x, l = gangnamLights.x;
  l.fillStyle = '#000'; l.fillRect(0, 0, 768, 1024);
  ['#74949D', '#C3CAC7', '#899DA4'].forEach((base, tile) => {
    const X = tile * 256; f.fillStyle = base; f.fillRect(X, 0, 256, 1024);
    for (let row = 0; row < 44; row++) {
      const y = 8 + row * 23;
      for (let col = 0; col < 16; col++) {
        const x = X + col * 16;
        f.fillStyle = ['#355865', '#537984', '#48717F'][tile];
        f.fillRect(x + 2, y + 2, 12, 18);
        if ((row * 7 + col * 11) % 23 < 7) {
          l.fillStyle = row % 3 ? '#FFE8BF' : '#CBDDE7'; l.fillRect(x + 2, y + 2, 12, 18);
        }
      }
      f.fillStyle = tile === 0 ? '#C2CBC9' : '#7F969C'; f.fillRect(X, y, 256, tile === 0 ? 4 : 1);
    }
    if (tile === 1) for (let x = 0; x < 256; x += 8) {
      f.fillStyle = x % 32 === 0 ? '#F0ECE1' : '#CED6D2'; f.fillRect(X + x, 8, 2, 1016);
    }
  });
}
const gangnamLandmarkMat = new THREE.MeshLambertMaterial({ map: gangnamFacade.t, emissiveMap: gangnamLights.t, emissive: '#FFFFFF', emissiveIntensity: 0 });
// Repeating neighborhood facades: office ribbon windows, pale masonry, brick shops.
const gangnamNeighborhood = [0,1,2,3].map(style => {
  const tex = canvasTex(256,256), lights = canvasTex(256,256), f = tex.x, l = lights.x;
  f.fillStyle = ['#BAC8C9','#D5D0C4','#B59B8A','#BACDD3'][style]; f.fillRect(0,0,256,256);
  l.fillStyle = '#000'; l.fillRect(0,0,256,256);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 8; c++) {
    const x = c*32+4, y = r*64+12, w = style === 0 ? 28 : 19;
    f.fillStyle = ['#557F8A','#68777A','#526D70','#7198AD'][style]; f.fillRect(x,y,w,37);
    if ((r*7+c*11+style)%9<3) { l.fillStyle = '#FFE6B5'; l.fillRect(x,y,w,37); }
    if (style === 0) { f.fillStyle = '#E4E7DC'; f.fillRect(c*32,r*64+53,32,5); }
  }
  if (style===3) for(let x=0;x<256;x+=16) { f.fillStyle='#D4E0DF'; f.fillRect(x,0,2,256); }
  [tex,lights].forEach(t => { t.t.wrapS = t.t.wrapT = THREE.RepeatWrapping; });
  return { tex, lights };
});
const gangnamMats = cityMats.map((c,i) => new THREE.MeshLambertMaterial({ color: '#FFFFFF', vertexColors: true,
  map: gangnamNeighborhood[[0,1,2,3,1,0][i]].tex.t, emissiveMap: gangnamNeighborhood[[0,1,2,3,1,0][i]].lights.t, emissive: '#FFFFFF', emissiveIntensity: 0 }));
// Stable depth ordering for pavement, asphalt and paint at rooftop viewing distances.
const gangnamStreetMats = [1,2,3].map(layer => new THREE.MeshLambertMaterial({
  color:'#FFFFFF', vertexColors:true, polygonOffset:true, polygonOffsetFactor:-layer, polygonOffsetUnits:-4*layer
}));
function gangnamColor(g, color) {
  const c = new THREE.Color(color), colors = new Float32Array(g.attributes.position.count*3);
  for (let i=0;i<colors.length;i+=3) { colors[i]=c.r; colors[i+1]=c.g; colors[i+2]=c.b; }
  g.setAttribute('color',new THREE.BufferAttribute(colors,3)); return g;
}
// Art direction only: the older bake doesn't retain provenance for individual 15 m entries.
// Keep other heights (and explicitly sourced 15 m heights) intact; never write estimates to the data.
function gangnamProfile(b, center) {
  const r=b.rings[0], n=r.length, point=r.reduce((s,p)=>[s[0]+p[0]/n,s[1]+p[1]/n],[0,0]);
  let area=0, perimeter=0;
  for(let i=0,j=n-1;i<n;j=i++) {
    area+=r[j][0]*r[i][1]-r[i][0]*r[j][1]; perimeter+=Math.hypot(r[i][0]-r[j][0],r[i][1]-r[j][1]);
  }
  area=Math.abs(area)/2;
  const origin=cityPoint(center,[37.5006,127.0364]), x=point[0]+origin[0], z=point[1]+origin[1];
  const seed=Math.abs(Math.sin(Math.round(x)*12.9898+Math.round(z)*78.233)*43758.5453)%1;
  const teheran=Math.abs(z+x*230/610)/Math.hypot(1,230/610);
  const nonhyeon=Math.abs(x-z*210/590)/Math.hypot(1,210/590);
  let height=b.h;
  if(b.h===15 && (!b.heightSource || b.heightSource==='default')) {
    const thickness=2*area/(perimeter||1);
    if(teheran<180 && area>350 && thickness>8) height=132+seed*77;
    else if(Math.min(teheran,nonhyeon)<200 && area>280 && thickness>8) height=65+seed*65;
    else if(area>500) height=35+seed*43;
    else height=12+seed*23;
    // Small/slender footprints should never become needles.
    height=Math.min(height,Math.max(18,thickness*18));
    height=Math.round(height/3.5)*3.5;
  }
  return {height, point, seed, estimated:height!==b.h};
}

// Scenic background only, not map records. Keep all of it outside the real snapshot.
function buildGangnamBackdrop(data) {
  const batches=gangnamMats.map(()=>[]), offset=cityPoint(data.center,GANGNAM_VIEW_CENTER);
  const radius=data.radius||600, extent=2400;
  const noise=(x,z,s=0)=>Math.abs(Math.sin(x*12.9898+z*78.233+s*31.7)*43758.5453)%1;
  const landmarks=GANGNAM_LANDMARKS.map(l=>cityPoint(l.center,data.center));
  for(let x=-extent;x<=extent;x+=120) for(let z=-extent;z<=extent;z+=120) {
    if(Math.hypot(x,z)>extent || (Math.abs(x)<radius+100 && Math.abs(z)<radius+100)) continue;
    const along=Math.abs(z+x*230/610)/Math.hypot(1,230/610);
    const across=Math.abs(x-z*210/590)/Math.hypot(1,210/590);
    if(along<45||across<38||landmarks.some(p=>Math.hypot(x-p[0],z-p[1])<100)) continue;
    for(let k=0;k<2;k++) {
      const seed=noise(x,z,k), px=x+(k?29:-29), pz=z+(noise(x,z,k+4)-.5)*35;
      const office=along<200, apartment=!office&&seed>.88;
      const w=apartment?54:23+seed*22, d=apartment?19:22+noise(x,z,k+8)*23;
      const h=office?85+seed*100:apartment?95+seed*50:18+seed*65;
      const g=new THREE.BoxGeometry(w,h,d), uv=g.attributes.uv;
      [[d,h],[d,h],null,null,[w,h],[w,h]].forEach((face,fi)=>{
        for(let v=0;v<4;v++) { const i=fi*4+v; uv.setXY(i,face?uv.getX(i)*face[0]/12:.01,face?uv.getY(i)*face[1]/12:.99); }
      });
      const geometry=g.toNonIndexed(); g.dispose();
      geometry.rotateY(.36); geometry.translate(px+offset[0],GROUND_Y+h/2,pz+offset[1]);
      gangnamColor(geometry,office?'#A9BEC6':apartment?'#DFDFD2':'#C5C7BC');
      batches[office?[0,3,4][Math.floor(seed*3)]:Math.floor(seed*6)].push(geometry);
    }
  }
  return batches;
}
function buildGangnamHills() {
  const parts=[], sections=96, rings=[2850,3200,3650];
  const height=(a,r)=>r===0?0:r===2?30:105+85*Math.sin(a*3+.4)**2+65*Math.cos(a*7)**2;
  for(let r=0;r<2;r++) for(let i=0;i<sections;i++) {
    const a=i/sections*Math.PI*2, b=(i+1)/sections*Math.PI*2;
    const point=(angle,index)=>[Math.cos(angle)*rings[index],GROUND_Y+height(angle,index),Math.sin(angle)*rings[index]];
    const p=point(a,r),q=point(b,r),s=point(a,r+1),t=point(b,r+1);
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute([...p,...q,...s,...q,...t,...s],3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(new Array(12).fill(0),2)); g.computeVertexNormals();
    parts.push(gangnamColor(g,'#839A8D'));
  }
  return parts;
}

function buildGangnam(data) {
  const bodies = [], trim = [], streets = [[],[],[]], offset = cityPoint(data.center, GANGNAM_VIEW_CENTER);
  const box = (w,h,d,x,y,z,color) => { const g = new THREE.BoxGeometry(w,h,d).toNonIndexed(); g.translate(x,y,z); return gangnamColor(g,color); };
  // Clockwise perimeter with clipped corners; dimensions are visual approximations.
  const ring = (y,w,d,c=3) => [[w,y,d-c],[w-c,y,d],[-w+c,y,d],[-w,y,d-c],[-w,y,-d+c],[-w+c,y,-d],[w-c,y,-d],[w,y,-d+c]];
  for (const landmark of GANGNAM_LANDMARKS) {
    const local = [], detail = [], h = landmark.height;
    if (landmark.kind === 'gfc') {
      local.push(landmarkLoft([ring(0,38,27,7),ring(12,38,27,7),ring(12,33,24,6),ring(169,33,24,6),ring(180,29,21,5),ring(193,23,17,4),ring(h,17,12,3)],0,h));
      for (const [y,w,d] of [[12,38,27],[169,33,24],[180,29,21],[193,23,17]]) detail.push(box(w*2+1,1.3,d*2+1,0,y,0,'#D1D3C8'));
      for (const x of [-29,29]) detail.push(box(2.6,156,3,x,90,23,'#D9D7C9'),box(2.6,156,3,x,90,-23,'#D9D7C9'));
    } else if (landmark.kind === 'centerfield') {
      local.push(landmarkLoft([ring(0,25,29),ring(14,25,29),ring(14,22,26),ring(119,22,26),ring(139,20,24),ring(h,18,22)],1,h));
      for (let x=-20;x<=20;x+=4) for (const side of [-1,1]) detail.push(box(.45,124,.8,x,76,side*26,'#D5D9CD'));
      for (const [y,w,d] of [[14,25,29],[119,22,26],[139,20,24],[h,18,22]]) detail.push(box(w*2,1,d*2,0,y,0,'#E0DFD3'));
    } else if (landmark.kind === 'gs') {
      local.push(landmarkLoft([ring(0,34,26,2),ring(18,34,26,2),ring(18,25,24,2),ring(150,25,24,2),ring(157,23,22,2),ring(h,20,19,2)],1,h));
      for (let y=22;y<150;y+=4.6) detail.push(box(51,.6,49,0,y,0,'#CBD1CB'));
      detail.push(box(16,9,14,0,161,0,'#BBC5C3'));
    } else {
      const rings = Array.from({length:33},(_,j) => {
        const y=j*h/32, shift=5*Math.sin(y/h*Math.PI*2-.5), swell=2.5*Math.cos(y/h*Math.PI*3);
        return ring(y,23+swell,22,7).map(([x,y,z]) => [x+shift,y,z]);
      });
      local.push(landmarkLoft(rings,2,h));
      for (let j=2;j<32;j+=2) {
        const y=j*h/32, shift=5*Math.sin(y/h*Math.PI*2-.5), swell=2.5*Math.cos(y/h*Math.PI*3);
        // Thin ribbon outlines follow the undulating body.
        detail.push(landmarkLoft([ring(y,23+swell,22,7),ring(y+.45,23+swell,22,7)].map(r=>r.map(([x,y,z])=>[x+shift,y,z])),2,h));
      }
    }
    const p = cityPoint(landmark.center,data.center);
    for (const [parts,target] of [[local,bodies],[detail,trim]]) for (const g of parts) {
      g.rotateY(.36); g.translate(p[0]+offset[0],GROUND_Y,p[1]+offset[1]); target.push(g);
    }
  }
  // Draw the two main avenues schematically through their mapped intersection.
  // Street furniture and markings are authored scenery, not extra OSM records.
  const avenue = (a,b,width,lanes) => {
    const dx=b[0]-a[0], dz=b[1]-a[1], length=Math.hypot(dx,dz), angle=-Math.atan2(dz,dx);
    const parts = [], layers = [[],[],[]];
    const surface = (layer,w,d,x,z,color) => {
      const g=new THREE.PlaneGeometry(w,d).toNonIndexed(); g.rotateX(-Math.PI/2); g.translate(x,.4,z);
      layers[layer].push(gangnamColor(g,color));
    };
    surface(0,length,width+10,0,0,'#B8B6A9');
    surface(1,length,width,0,0,'#596268');
    for (let lane=1;lane<lanes;lane++) {
      const z=-width/2+width*lane/lanes;
      for (let x=-length/2+6;x<length/2-6;x+=14) if (Math.abs(x)>40 && Math.abs(x)<900) surface(2,6,.4,x,z,lane===lanes/2?'#EBC873':'#D8DBCF');
    }
    for (const x of [-33,33]) for (let z=-width/2+1;z<width/2-1;z+=2.4) surface(2,4.5,1.1,x,z,'#E2E3D9');
    for (let x=-length/2+14;x<length/2-14;x+=26) for (const side of [-1,1]) {
      // Leave the central intersection open.
      if (Math.abs(x)<35 || Math.abs(x)>900) continue;
      const z=side*(width/2+3.5);
      parts.push(box(.65,5,.65,x,2.5,z,'#6C6759'));
      const crown = new THREE.IcosahedronGeometry(3.4,0); crown.scale(1,1.4,1); crown.translate(x,7,z); parts.push(gangnamColor(crown,'#63846A'));
    }
    const place = (g,target) => { g.rotateY(angle); g.translate((a[0]+b[0])/2+offset[0],GROUND_Y,(a[1]+b[1])/2+offset[1]); target.push(g); };
    parts.forEach(g=>place(g,trim));
    layers.forEach((parts,i)=>parts.forEach(g=>place(g,streets[i])));
  };
  const streetOrigin = cityPoint([37.5006,127.0364],data.center);
  const streetPoint = p => p.map((v,i)=>v+streetOrigin[i]);
  avenue(streetPoint([-2196,828]),streetPoint([2196,-828]),38,8);
  avenue(streetPoint([-756,-2124]),streetPoint([756,2124]),30,6);
  // Mechanical details follow the same artistic profile as the roof beneath them.
  data.buildings.forEach((b,i)=>{
    const profile=gangnamProfile(b,data.center);
    if (i%5 || profile.height>90 || GANGNAM_LANDMARKS.some(l=>footprintNear(b.rings[0],cityPoint(l.center,data.center),0))) return;
    const r=b.rings[0], x=r.reduce((s,p)=>s+p[0],0)/r.length, z=r.reduce((s,p)=>s+p[1],0)/r.length;
    if (footprintNear(r,offset.map(v=>-v),25) || !footprintNear(r,[x,z],0)) return;
    // Only place small rooftop units on roofs wide enough to contain them.
    if (![[x-2,z-2],[x+2,z-2],[x+2,z+2],[x-2,z+2]].every(p=>footprintNear(r,p,0))) return;
    trim.push(box(3,1.4,2,x+offset[0],GROUND_Y+profile.height+.7,z+offset[1],'#B7BCB1'));
  });
  trim.push(...buildGangnamHills());
  const ground = new THREE.PlaneGeometry(10000,10000).toNonIndexed(); ground.rotateX(-Math.PI/2); ground.translate(0,GROUND_Y-.1,0); trim.push(gangnamColor(ground,'#ABB1AA'));
  [[bodies,gangnamLandmarkMat],[trim,landmarkTrimMat],...streets.map((parts,i)=>[parts,gangnamStreetMats[i]])].forEach(([parts,mat])=>skyline.add(new THREE.Mesh(mergeCityGeometry(parts),mat)));
}

/* ---------- Milan ---------- */
// Hand-built interpretations over the OSM snapshot, not survey meshes; positions, heights and references: cities/README.md.
// The office is a fictional tower off Via Torino, about 390 m south-west of the cathedral, so the Duomo shows its facade
// and south flank across the rooftops, with Porta Nuova and the Pirelli on the northern horizon.
const MILAN_VIEW_CENTER = [45.46195, 9.18782];
// The historic centre is low (cornices at 20-25 m): street level sits 18 floors of 4.6 m below floor 18.
const CITY_GROUND_Y = { milan: -82.8 };
// angle: rotateY of the local model (local +x is the long axis); centres and headings from the OSM footprints.
const MILAN_LANDMARKS = [
  { name: 'Duomo di Milano', center: [45.464186, 9.191612], height: 108.5, kind: 'duomo', angle: -.009 },
  { name: 'Galleria Vittorio Emanuele II', center: [45.465609, 9.190008], height: 47, kind: 'galleria', angle: 0 },
  { name: 'Torre Velasca', center: [45.459881, 9.190696], height: 106, kind: 'velasca', angle: -.764 },
  { name: 'Grattacielo Pirelli', center: [45.484796, 9.201170], height: 127.1, kind: 'pirelli', angle: .974 },
  { name: 'Torre UniCredit', center: [45.483769, 9.189929], height: 231, kind: 'unicredit', angle: 2.26 },
  { name: 'Bosco Verticale, Torre E', center: [45.485717, 9.190492], height: 111, kind: 'bosco', angle: .012, size: [13.5, 9.5], floors: 27 },
  { name: 'Bosco Verticale, Torre D', center: [45.486014, 9.189965], height: 76, kind: 'bosco', angle: .012, size: [11, 9.5], floors: 18 }
];
// Neighbouring towers with OSM height tags, as plain glass volumes so the northern skyline reads as Milan's.
const MILAN_CONTEXT = [
  { name: 'Torre Diamante', center: [45.481129, 9.196104], height: 140, size: [22, 12.5], angle: -.614, taper: .45 },
  { name: 'Torre Solaria', center: [45.482227, 9.193615], height: 143, size: [17, 12], angle: -.829 },
  { name: 'Palazzo Lombardia', center: [45.486945, 9.195651], height: 161.3, size: [28, 8], angle: 1.417 },
  { name: 'Gioia 22', center: [45.485335, 9.197076], height: 121, size: [28, 12], angle: 1.021, slope: 16 },
  { name: 'Torre Breda', center: [45.480389, 9.199544], height: 117, size: [19, 12], angle: 1.061 },
  { name: 'Torre UniCredit B', center: [45.483970, 9.189098], height: 100, size: [20, 11], angle: .569 },
  { name: 'Torre UniCredit C', center: [45.483212, 9.188840], height: 50, size: [18, 11], angle: -.833 },
  { name: 'Torre Allianz', center: [45.477606, 9.157397], height: 209.2, size: [30, 12], angle: .723 }
];
// Ground cover: simplified OSM park and water outlines, in metres east/south of the bake centre (Piazza del Duomo).
const MILAN_PARKS = [
  [[-668,-1348],[-639,-1077],[-1140,-623],[-1234,-754],[-1367,-864],[-1396,-941],[-1573,-1089],[-1434,-1218],[-1451,-1282],[-1424,-1334],[-1368,-1356],[-1311,-1330],[-1169,-1461],[-1055,-1328],[-922,-1431],[-684,-1487]],
  [[527,-978],[743,-1004],[975,-881],[1105,-1062],[1063,-1092],[1102,-1134],[999,-1183],[667,-1419],[628,-1402],[531,-1188],[537,-1092],[492,-1098],[454,-1015]],
  [[1939,242],[1894,549],[2070,626],[2121,552],[2117,245]],
  [[149,1743],[59,1747],[94,1981],[333,1967],[319,1738]],
  [[-660,901],[-655,859],[-616,865],[-618,802],[-547,825],[-568,1022],[-539,1037],[-587,1106],[-631,1102],[-684,947],[-639,925]],
  [[429,509],[488,420],[596,423],[598,450],[650,417],[669,491]]
];
const MILAN_WATER = [[[-1191,1121],[-1270,1032],[-1246,1032],[-1101,1148],[-1010,1274],[-909,1287],[-793,1303],[-1019,1310]]];
const MILAN_PIAZZA = [[-112,-64],[205,-64],[215,-40],[215,50],[47,66],[-112,66]];
// The equestrian monument to Vittorio Emanuele II: its 2 m OSM plinth is replaced by a modelled statue.
const MILAN_MONUMENT = [-57.8, 0.4];
const milanHash = (a, b, s = 0) => Math.abs(Math.sin(a * 12.9898 + b * 78.233 + s * 37.719) * 43758.5453) % 1;

// Plastered palazzi with louvred shutters (persiane), and the 1950s-60s blocks with roller blinds. A tile is 12 x 12 m
// and v counts down from the roof line, so every building gets its cornice and eave shadow at the top.
const milanFacades = [0, 1, 2].map(style => {
  const tex = canvasTex(256, 256), lights = canvasTex(256, 256), f = tex.x, l = lights.x;
  f.fillStyle = '#F4EDE1'; f.fillRect(0, 0, 256, 256); l.fillStyle = '#000'; l.fillRect(0, 0, 256, 256);
  f.fillStyle = '#FFFBF3'; f.fillRect(0, 0, 256, 7); f.fillStyle = '#8A8075'; f.fillRect(0, 7, 256, 5); f.fillStyle = '#E2D9CA'; f.fillRect(0, 12, 256, 2);
  const warm = ['#FFD58A', '#FFE2B0', '#FFC877', '#FFEBC8'];
  for (let r = 0; r < 4; r++) {
    const y0 = 14 + r * 60.5;
    f.fillStyle = '#FFFAF1'; f.fillRect(0, Math.round(y0 + 56), 256, 3);                    // string course
    if (style === 2) {
      f.fillStyle = '#E9E3D8'; f.fillRect(0, Math.round(y0 + 48), 256, 5);                   // balcony slab
      for (let c = 0; c < 4; c++) {
        const x = c * 64 + 8, y = Math.round(y0 + 10), seed = milanHash(r, c, 7), blind = Math.round(6 + seed * 30);
        f.fillStyle = '#44474C'; f.fillRect(x, y, 50, 36);
        f.fillStyle = '#C8BEAD'; f.fillRect(x, y, 50, blind);
        f.fillStyle = '#B3A994'; for (let k = y + 3; k < y + blind; k += 4) f.fillRect(x, k, 50, 1);
        f.fillStyle = '#D9D2C6'; f.fillRect(x, y + 38, 50, 8);                              // parapet
        if (milanHash(r, c, 9) < .5) { l.fillStyle = warm[(r + c) % 4]; l.fillRect(x, y + blind, 50, 36 - blind); }
      }
    } else for (let c = 0; c < 4; c++) {
      const x = c * 64 + 21, y = Math.round(y0 + 10), w = 22, h = style ? 38 : 36, seed = milanHash(r * 7 + c, style * 13);
      const shutter = style ? '#6D4C35' : '#55684A', slat = style ? '#583C29' : '#44553B';
      f.fillStyle = '#FFFCF5'; f.fillRect(x - 3, y - 3, w + 6, h + 4); f.fillRect(x - 5, y + h + 1, w + 10, 3);   // stone surround and sill
      f.fillStyle = '#3D3F44'; f.fillRect(x, y, w, h);
      if (seed < .33) { f.fillStyle = shutter; f.fillRect(x, y, w, h); f.fillStyle = slat; for (let k = y + 2; k < y + h; k += 3) f.fillRect(x, k, w, 1); }
      else {
        f.fillStyle = shutter; f.fillRect(x - 14, y, 10, h); f.fillRect(x + w + 4, y, 10, h);
        f.fillStyle = slat; for (let k = y + 2; k < y + h; k += 3) { f.fillRect(x - 14, k, 10, 1); f.fillRect(x + w + 4, k, 10, 1); }
        if (milanHash(r, c, style + 3) < .45) { l.fillStyle = warm[(r * 3 + c) % 4]; l.fillRect(x, y, w, h); }
      }
      if (style === 1 && r % 2 === 0) {                                                        // wrought-iron balcony
        f.fillStyle = '#2F2C2A'; f.fillRect(x - 15, y + h - 12, w + 30, 2); f.fillRect(x - 15, y + h, w + 30, 3);
        for (let k = x - 15; k < x + w + 15; k += 4) f.fillRect(k, y + h - 12, 1, 12);
      }
    }
  }
  [tex, lights].forEach(t => { t.t.wrapS = t.t.wrapT = THREE.RepeatWrapping; });
  return { tex, lights };
});
const milanMats = milanFacades.map(({ tex, lights }) => new THREE.MeshLambertMaterial({ color: '#FFFFFF', vertexColors: true,
  map: tex.t, emissiveMap: lights.t, emissive: '#FFFFFF', emissiveIntensity: 0 }));
const MILAN_STUCCO = ['#E2B36F', '#ECC685', '#D88C68', '#E6A585', '#EDDDBF', '#D9B48A', '#C97E5C', '#E9CFA0'];
const MILAN_MODERN = ['#D8D0C2', '#CBC3B5', '#E1D7C3', '#BDB6AA'];
const MILAN_ROOFS = ['#9B573F', '#8B5140', '#A9644A', '#7C5044', '#6E625B'];
const milanUV = top => ({
  generateTopUV: () => [0, 0, 0].map(() => new THREE.Vector2(.004, .6)),
  generateSideWallUV: (g, v, a, b, c, d) => {
    const dx = v[b * 3] - v[a * 3], dy = v[b * 3 + 1] - v[a * 3 + 1], length = Math.hypot(dx, dy) || 1;
    return [a, b, c, d].map(i => new THREE.Vector2(((v[i * 3] - v[a * 3]) * dx + (v[i * 3 + 1] - v[a * 3 + 1]) * dy) / length / 12, 1 + (v[i * 3 + 2] - top) / 12));
  }
});
// Art direction only: 15 m fallbacks become 5-7 storey palazzi (or low courtyard sheds); mapped heights are kept.
function milanProfile(b) {
  const r = b.rings[0], n = r.length; let area = 0, perimeter = 0, cx = 0, cz = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    area += r[j][0] * r[i][1] - r[i][0] * r[j][1]; perimeter += Math.hypot(r[i][0] - r[j][0], r[i][1] - r[j][1]); cx += r[i][0] / n; cz += r[i][1] / n;
  }
  area = Math.abs(area) / 2;
  const seed = milanHash(Math.round(cx), Math.round(cz)), tone = milanHash(Math.round(cx), Math.round(cz), 1), thickness = 2 * area / (perimeter || 1);
  const estimated = b.heightSource === 'default';
  const height = estimated ? Math.round((area < 70 || thickness < 3.5 ? 4 + seed * 5 : area < 260 ? 12 + seed * 10 : 18 + seed * 9) * 2) / 2 : b.h;
  const style = height > 30 || seed > .82 ? 2 : seed < .5 ? 0 : 1;
  return { height, estimated, seed, style,
    wall: style === 2 ? MILAN_MODERN[Math.floor(tone * MILAN_MODERN.length)] : MILAN_STUCCO[Math.floor(tone * MILAN_STUCCO.length)],
    roof: style === 2 && tone < .6 ? '#8E8B86' : MILAN_ROOFS[Math.floor(milanHash(cx, cz, 2) * MILAN_ROOFS.length)] };
}
function milanPaint(g, wall, roof) {
  gangnamColor(g, wall); const c = g.attributes.color, n = g.attributes.normal, top = new THREE.Color(roof);
  for (let i = 0; i < c.count; i++) if (n.getY(i) > .5) c.setXYZ(i, top.r, top.g, top.b);
  return g;
}

// Candoglia marble: one nave bay per tile, a tall lancet window between buttress pilasters with statue niches.
const duomoTex = canvasTex(256, 256);
{
  const f = duomoTex.x;
  f.fillStyle = '#F2EDE6'; f.fillRect(0, 0, 256, 256);
  for (let k = 0; k < 70; k++) { f.fillStyle = k % 2 ? '#EADDD6' : '#F8F4EF'; f.fillRect(milanHash(k, 1) * 256, milanHash(k, 2) * 256, 2 + milanHash(k, 3) * 16, 1 + milanHash(k, 4) * 2); }
  f.fillStyle = '#FBF8F3'; f.fillRect(0, 0, 22, 256); f.fillRect(234, 0, 22, 256);
  f.fillStyle = '#CEC6BB'; f.fillRect(22, 0, 3, 256); f.fillStyle = '#DED7CD'; f.fillRect(231, 0, 3, 256);
  f.fillStyle = '#B4AA9F'; for (let y = 30; y < 240; y += 64) { f.fillRect(10, y, 7, 18); f.fillRect(240, y, 7, 18); }
  f.fillStyle = '#FFFDF9'; f.fillRect(90, 46, 76, 196);
  for (let s = 0; s < 14; s++) f.fillRect(90 + s * 2.7, 46 - s * 3, 76 - s * 5.4, 3);
  f.fillStyle = '#4C4E58'; f.fillRect(96, 50, 64, 188);
  for (let s = 0; s < 12; s++) f.fillRect(96 + s * 2.7, 50 - s * 3, 64 - s * 5.4, 3);
  f.fillStyle = '#D8D0C6'; f.fillRect(116, 22, 3, 216); f.fillRect(137, 22, 3, 216); f.fillRect(96, 128, 64, 3); f.fillRect(96, 190, 64, 3);
  f.fillStyle = '#E2DAD0'; f.fillRect(0, 240, 256, 16); f.fillStyle = '#FFFFFF'; f.fillRect(0, 240, 256, 2);
  duomoTex.t.wrapS = duomoTex.t.wrapT = THREE.RepeatWrapping;
}
// Floodlit at night: the marble drawing is its own emissive map, so the windows stay dark.
const duomoMat = new THREE.MeshLambertMaterial({ color: '#FFFFFF', vertexColors: true, map: duomoTex.t, emissiveMap: duomoTex.t, emissive: '#FFE3B8', emissiveIntensity: 0 });
const duomoUV = depth => ({
  generateTopUV: () => [0, 0, 0].map(() => new THREE.Vector2(.012, .5)),
  generateSideWallUV: (g, v, a, b, c, d) => {
    const dx = v[b * 3] - v[a * 3], dy = v[b * 3 + 1] - v[a * 3 + 1], length = Math.hypot(dx, dy) || 1;
    return [a, b, c, d].map(i => new THREE.Vector2(((v[i * 3] - v[a * 3]) * dx + (v[i * 3 + 1] - v[a * 3 + 1]) * dy) / length / 9.6, v[i * 3 + 2] / depth));
  }
});

// Four tower drawings share one atlas: Velasca's pink concrete, Pirelli's curtain wall, Porta Nuova glass, Bosco Verticale.
const milanTowerFacade = canvasTex(1024, 1024), milanTowerLights = canvasTex(1024, 1024);
{
  const f = milanTowerFacade.x, l = milanTowerLights.x;
  l.fillStyle = '#000'; l.fillRect(0, 0, 1024, 1024);
  const lit = (x, y, w, h, k) => { if (milanHash(x, y, k) < .32) { l.fillStyle = milanHash(y, x, k) < .7 ? '#FFDDA6' : '#DDEBFF'; l.fillRect(x, y, w, h); } };
  // Velasca (0-106 m): 18 office floors in the shaft, 8 apartment floors in the overhang, sloped roof.
  const vy = m => (1 - m / 106) * 1024;
  f.fillStyle = '#C49A86'; f.fillRect(0, 0, 256, 1024); f.fillStyle = '#9B7564'; f.fillRect(0, 0, 256, vy(100));
  for (let k = 0; k < 18; k++) for (let c = 0; c < 10; c++) {
    const x = 8 + c * 25, y = vy(4 + k * 3.85) - 22; f.fillStyle = '#4A413C'; f.fillRect(x, y, 13, 20); lit(x, y, 13, 20, 1);
  }
  for (let k = 0; k < 8; k++) for (let c = 0; c < 9; c++) {
    const w = 9 + Math.floor(milanHash(k, c, 2) * 16), x = 6 + c * 27 + (k % 2) * 6, y = vy(73 + k * 3.3) - 24;
    f.fillStyle = '#463D39'; f.fillRect(x, y, w, 18); lit(x, y, w, 18, 2);
  }
  f.fillStyle = '#D6B19E'; for (let x = 20; x < 256; x += 50) f.fillRect(x, vy(72), 5, vy(0) - vy(72));
  // Pirelli (0-127 m): aluminium mullions every 8 px, dark spandrels, the recessed top floor under the floating roof.
  const py = m => (1 - m / 127.1) * 1024;
  f.fillStyle = '#86A0A7'; f.fillRect(256, 0, 256, 1024);
  for (let k = 0; k < 31; k++) { const y = py(4 + k * 3.7); f.fillStyle = '#55666B'; f.fillRect(256, y - 4, 256, 5); for (let x = 258; x < 512; x += 16) lit(x, y - 26, 12, 21, 3); }
  f.fillStyle = '#D3DCDD'; for (let x = 256; x < 512; x += 8) f.fillRect(x, py(119), 2, py(0) - py(119));
  f.fillStyle = '#2A3135'; f.fillRect(256, py(123.5), 256, py(119.5) - py(123.5)); f.fillStyle = '#C9CFCF'; f.fillRect(256, 0, 256, py(123.5));
  // Porta Nuova glass: blue-grey panels and white mullions.
  f.fillStyle = '#7193A9'; f.fillRect(512, 0, 256, 1024);
  for (let y = 6; y < 1024; y += 24) { f.fillStyle = '#4F6D80'; f.fillRect(512, y, 256, 3); for (let x = 514; x < 768; x += 16) lit(x, y + 4, 13, 18, 4); }
  f.fillStyle = '#C3D3DC'; for (let x = 512; x < 768; x += 16) f.fillRect(x, 0, 2, 1024);
  f.fillStyle = '#9DB1BC'; f.fillRect(512, 0, 256, 6);
  // Bosco Verticale: dark grey stoneware with tall windows; the planted balconies are geometry.
  f.fillStyle = '#5D5955'; f.fillRect(768, 0, 256, 1024);
  for (let y = 4; y < 1024; y += 38) for (let c = 0; c < 8; c++) {
    const x = 772 + c * 32; f.fillStyle = '#2E3236'; f.fillRect(x, y + 6, 20, 28); lit(x, y + 6, 20, 28, 5);
  }
  f.fillStyle = '#6A6661'; f.fillRect(768, 0, 256, 6);
}
const milanTowerMat = new THREE.MeshLambertMaterial({ map: milanTowerFacade.t, emissiveMap: milanTowerLights.t, emissive: '#FFFFFF', emissiveIntensity: 0 });
// landmarkLoft maps three atlas tiles; this atlas has four.
function milanLoft(rings, tile, height) {
  const g = landmarkLoft(rings, tile, height), uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * 3 / 4);
  return g;
}
// Flat-shaded convex faces, each turned to face `out`.
function milanFaces(faces, color) {
  const pos = [], nor = [];
  for (const [pts, out] of faces) {
    const [a, b, c] = pts.map(p => new THREE.Vector3(...p)), n = b.sub(a).cross(c.sub(a)).normalize();
    const list = n.dot(new THREE.Vector3(...out)) < 0 ? (n.negate(), [...pts].reverse()) : pts;
    for (let i = 1; i < list.length - 1; i++) for (const p of [list[0], list[i], list[i + 1]]) { pos.push(...p); nor.push(n.x, n.y, n.z); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(new Array(pos.length / 3 * 2).fill(0), 2));
  return gangnamColor(g, color);
}
function milanKit(out) {
  const add = (geo, color) => { const g = geo.index ? geo.toNonIndexed() : geo; if (g !== geo) geo.dispose(); out.push(gangnamColor(g, color)); return g; };
  const box = (w, h, d, x, y, z, color) => { const g = add(new THREE.BoxGeometry(w, h, d), color); g.translate(x, y, z); return g; };
  const beam = (a, b, w, color, d = w) => {
    const start = new THREE.Vector3(...a), delta = new THREE.Vector3(...b).sub(start), g = add(new THREE.BoxGeometry(w, delta.length(), d), color);
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.clone().normalize())));
    g.translate(...start.addScaledVector(delta, .5).toArray()); return g;
  };
  // A Gothic pinnacle: hexagonal shaft, pointed cap and a statue on top; total height h above base.
  const spire = (x, z, base, h, r, color = '#F3EEE7') => {
    add(new THREE.CylinderGeometry(r * .72, r, h * .6, 6, 1, true), color).translate(x, base + h * .3, z);
    add(new THREE.ConeGeometry(r * .9, h * .32, 6, 1, true), color).translate(x, base + h * .76, z);
    box(r * .45, h * .08, r * .45, x, base + h * .96, z, '#E1DAD0');
  };
  // Pitched roof between two eave lines: along x (alongX) or along z.
  const gable = (a0, a1, c, hw, y0, y1, color, alongX = true) => {
    const P = (s, y, t) => alongX ? [s, y, c + t] : [c + t, y, s];
    const O = (s, y, t) => alongX ? [s, y, t] : [t, y, s];
    out.push(milanFaces([
      [[P(a0, y0, hw), P(a1, y0, hw), P(a1, y1, 0), P(a0, y1, 0)], O(0, 1, 1)],
      [[P(a0, y1, 0), P(a1, y1, 0), P(a1, y0, -hw), P(a0, y0, -hw)], O(0, 1, -1)],
      [[P(a0, y0, -hw), P(a0, y0, hw), P(a0, y1, 0)], O(-1, 0, 0)],
      [[P(a1, y0, hw), P(a1, y0, -hw), P(a1, y1, 0)], O(1, 0, 0)]
    ], color));
  };
  return { add, box, beam, spire, gable };
}

// The cathedral in a local frame: x east along the nave (facade at x = -78), z south, y up from the piazza.
function buildDuomo(marble, trim) {
  const { add, box, beam, spire, gable } = milanKit(trim), ROOF = '#D3CDC3', MARBLE = '#F3EEE7', PINK = '#F5E6DF';
  const prism = (points, y0, y1, wall = '#FFFFFF') => {
    const shape = new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ExtrudeGeometry(shape, { depth: y1 - y0, bevelEnabled: false, UVGenerator: duomoUV(y1 - y0) });
    g.rotateX(-Math.PI / 2); g.translate(0, y0, 0); marble.push(milanPaint(g, wall, ROOF));
  };
  // Five aisles stepping up to the nave, the transept arms, the polygonal apse.
  prism([[-78,-30.5],[-3,-30.5],[-3,-43.5],[45,-43.5],[45,-30.5],[64,-30.5],[70,-21],[75,-13],[78,-5],[78,5],[75,13],[70,21],[64,30.5],[45,30.5],[45,43.5],[-3,43.5],[-3,30.5],[-78,30.5]], 0, 25);
  prism([[-78,-20],[3,-20],[3,-41],[39,-41],[39,-20],[64,-20],[69,-12],[72,-4],[72,4],[69,12],[64,20],[39,20],[39,41],[3,41],[3,20],[-78,20]], 25, 35);
  prism([[-78,-9.5],[12,-9.5],[12,-41],[30,-41],[30,-9.5],[64,-9.5],[67,-4],[67,4],[64,9.5],[30,9.5],[30,41],[12,41],[12,9.5],[-78,9.5]], 35, 45);
  gable(-78, 64, 0, 9.5, 45, 51.5, ROOF);
  gable(-41, 41, 21, 9, 45, 51.5, ROOF, false);
  // The west front: a stepped "capanna" gable in pinkish marble, 56 m at its apex.
  const front = new THREE.Shape([[-32,0],[32,0],[32,27],[21.5,32],[21.5,38],[10.5,45],[10.5,47],[0,57],[-10.5,47],[-10.5,45],[-21.5,38],[-21.5,32],[-32,27]].map(([z, y]) => new THREE.Vector2(z, y)));
  const facade = new THREE.ExtrudeGeometry(front, { depth: 3, bevelEnabled: false, UVGenerator: duomoUV(57) });
  facade.rotateY(Math.PI / 2); facade.translate(-81, 0, 0); marble.push(milanPaint(facade, PINK, PINK));
  for (const [z, top, h] of [[31, 29, 14], [20.5, 39, 13], [9.5, 48, 12]]) for (const s of [-1, 1]) {
    box(2.8, top, 2.8, -81.6, top / 2, s * z, '#F7ECE6'); spire(-81.6, s * z, top, h, 1.1, '#F7EEE9');
  }
  spire(-80, 0, 57, 5, .6);
  for (const [[z0, y0], [z1, y1], n] of [[[32, 27], [21.5, 32], 2], [[21.5, 38], [10.5, 45], 3], [[10.5, 47], [0, 57], 3]]) for (let k = 1; k <= n; k++) {
    const t = k / (n + 1); for (const s of [-1, 1]) spire(-80, s * (z0 + (z1 - z0) * t), y0 + (y1 - y0) * t, 4, .35);
  }
  for (const [z, w, h, win, wy] of [[0, 7, 12, 6.5, 20], [15, 4.6, 8.5, 3.6, 15], [26, 3.8, 7, 3, 13]]) for (const s of z ? [-1, 1] : [1]) {
    box(.3, h + 1.4, w + 1.8, -81.15, (h + 1.4) / 2, s * z, '#FFFAF5'); box(.3, h, w, -81.35, h / 2, s * z, '#433830');
    box(.3, win * 1.5, win, -81.2, wy + win * .75, s * z, '#5B5E68');
    box(.3, win * .3, win * .62, -81.2, wy + win * 1.65, s * z, '#5B5E68'); box(.3, win * .25, win * .25, -81.2, wy + win * 1.92, s * z, '#5B5E68');
  }
  box(.8, .6, 64, -81.3, 13.4, 0, '#FFFAF5');
  // Buttresses with pinnacles on every bay, flying buttresses up to the clerestory, and the forest of smaller spires.
  const nave = [-73.2, -63.6, -54, -44.4, -34.8, -25.2, -15.6, -6], choir = [49.5, 58.5];
  for (const x of [...nave, ...choir]) for (const s of [-1, 1]) {
    box(2, 25, 2.4, x, 12.5, s * 31.3, MARBLE); spire(x, s * 31.3, 25, 17, 1);
    beam([x, 24, s * 30.8], [x, 33.5, s * 20.6], .8, '#EEE8DF'); beam([x, 34.5, s * 20.2], [x, 43, s * 10.2], .7, '#EEE8DF');
    spire(x, s * 20.3, 35, 14, .85); spire(x, s * 9.9, 45, 7.5, .5);
  }
  for (let k = 0; k < nave.length - 1; k++) for (const s of [-1, 1]) spire((nave[k] + nave[k + 1]) / 2, s * 30.9, 25, 6, .45);
  for (const x of [-1.5, 9, 21, 33, 43.5]) for (const s of [-1, 1]) spire(x, s * 44, 25, 17, 1);
  for (const [x, z] of [[-3, 37], [45, 37], [3, 41.5], [39, 41.5]]) for (const s of [-1, 1]) spire(x, s * z, z > 40 ? 35 : 25, z > 40 ? 14 : 17, .9);
  for (const x of [12, 30]) for (const s of [-1, 1]) spire(x, s * 41.3, 45, 9, .6);
  for (const s of [-1, 1]) spire(21, s * 41.5, 51.5, 9, .7);
  for (const [x, z, base, h] of [[70, 21.5, 25, 17], [75, 13.5, 25, 17], [78.3, 5.3, 25, 17], [69, 12.5, 35, 13], [72, 4.4, 35, 13]]) for (const s of [-1, 1]) spire(x, s * z, base, h, .9);
  // The tiburio over the crossing, its four corner spires and the main spire with the gilded Madonnina at 108.5 m.
  const drum = new THREE.CylinderGeometry(10, 10.5, 15, 8, 1, true), uv = drum.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * 8);
  const drumGeo = drum.toNonIndexed(); drum.dispose(); drumGeo.translate(21, 52.5, 0); marble.push(gangnamColor(drumGeo, '#FFFFFF'));
  add(new THREE.ConeGeometry(10.6, 3, 8, 1, true), ROOF).translate(21, 61.5, 0);
  for (let k = 0; k < 8; k++) { const a = (k + .5) / 8 * Math.PI * 2; spire(21 + Math.cos(a) * 10.4, Math.sin(a) * 10.4, 60, 8, .55); }
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) spire(21 + dx * 9.8, dz * 9.8, 45, 27, 1.3);
  add(new THREE.CylinderGeometry(5.4, 6.2, 9, 8, 1, true), MARBLE).translate(21, 64.5, 0);
  add(new THREE.CylinderGeometry(2.3, 4.4, 26, 8, 1, true), MARBLE).translate(21, 82, 0);
  for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2, c = Math.cos(a), s = Math.sin(a); beam([21 + c * 4.7, 69, s * 4.7], [21 + c * 2.5, 95, s * 2.5], .35, '#D9D2C8'); }
  for (const [y, r] of [[74, 4.1], [81, 3.5], [88, 2.9]]) add(new THREE.CylinderGeometry(r + .25, r + .25, .5, 8, 1, true), '#E6E0D6').translate(21, y, 0);
  add(new THREE.ConeGeometry(2.3, 8.5, 8, 1, true), MARBLE).translate(21, 99.25, 0);
  add(new THREE.CylinderGeometry(.55, .9, .6, 8), '#D9B45A').translate(21, 103.8, 0);
  add(new THREE.ConeGeometry(.75, 3.2, 8), '#E8B83A').translate(21, 105.7, 0);
  add(new THREE.SphereGeometry(.42, 8, 6), '#F0C24A').translate(21, 107.6, 0);
  beam([21.5, 105.6, 0], [21.6, 108.5, 0], .1, '#E8B83A'); beam([20.3, 106.4, 0], [21.6, 106.6, 0], .22, '#E8B83A');
}

// The arcade in a local frame centred on the octagon: the main arm runs north-south (Piazza della Scala to the Duomo).
function buildGalleria(trim) {
  const { add, box, beam } = milanKit(trim), GLASS = '#AFC4CB', IRON = '#525C60', STUCCO = '#E5D2B1';
  const vault = (a0, a1, alongZ) => {
    const len = a1 - a0, mid = (a0 + a1) / 2;
    const g = add(new THREE.CylinderGeometry(7.3, 7.3, len, 12, 1, true, alongZ ? Math.PI / 2 : 0, Math.PI), GLASS);
    if (alongZ) { g.rotateX(Math.PI / 2); g.translate(0, 25, mid); } else { g.rotateZ(Math.PI / 2); g.translate(mid, 25, 0); }
    for (let t = a0 + 3; t < a1; t += 6) {
      const rib = add(new THREE.TorusGeometry(7.38, .2, 3, 8, Math.PI), IRON);
      if (alongZ) rib.translate(0, 25, t); else { rib.rotateY(Math.PI / 2); rib.translate(t, 25, 0); }
    }
    beam(alongZ ? [0, 32.4, a0] : [a0, 32.4, 0], alongZ ? [0, 32.4, a1] : [a1, 32.4, 0], .5, IRON);
    for (const s of [-1, 1]) box(alongZ ? 1.2 : len, 1, alongZ ? len : 1.2, alongZ ? s * 7.4 : mid, 24.6, alongZ ? mid : s * 7.4, STUCCO);
  };
  vault(-90.8, -18.5, true); vault(18.5, 83.7, true); vault(-52.3, -18.5, false); vault(18.5, 52.1, false);
  // The octagon: a drum and a glass dome with iron ribs, 47 m to the lantern.
  add(new THREE.CylinderGeometry(19.5, 19.5, 6, 8, 1, true), STUCCO).rotateY(Math.PI / 8).translate(0, 28, 0);
  add(new THREE.CylinderGeometry(20.3, 20.3, .9, 8, 1, true), '#F1E6D2').rotateY(Math.PI / 8).translate(0, 31, 0);
  const dome = add(new THREE.SphereGeometry(19.5, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), GLASS); dome.scale(1, 13.5 / 19.5, 1); dome.rotateY(Math.PI / 8); dome.translate(0, 31, 0);
  for (let k = 0; k < 8; k++) {
    const a = (k + .5) / 8 * Math.PI * 2, p = t => [19.7 * Math.sin(t) * Math.cos(a), 31 + 13.7 * Math.cos(t), 19.7 * Math.sin(t) * Math.sin(a)];
    for (let j = 0; j < 4; j++) beam(p(j / 8 * Math.PI), p((j + 1) / 8 * Math.PI), .35, IRON);
  }
  add(new THREE.CylinderGeometry(1.8, 2.2, 2.5, 8), IRON).translate(0, 45.75, 0);
  // Triumphal arches on Piazza del Duomo and Piazza della Scala, and the side entrances.
  const arch = (z, dir, half, open, h, spring) => {
    for (const s of [-1, 1]) box(half - open, h, 3.8, s * (open + half) / 2, h / 2, z + dir * 1.9, STUCCO);
    box(open * 2, h - spring, 3.8, 0, (h + spring) / 2, z + dir * 1.9, STUCCO);
    box(half * 2, 3.5, 4.2, 0, h + 1.75, z + dir * 1.9, '#EEE1C8');
    for (const x of [-half + 1.5, -open - 1.5, open + 1.5, half - 1.5]) box(1.4, spring, .8, x, spring / 2, z + dir * 4.1, '#F4EBD9');
  };
  arch(83.7, 1, 21, 7.5, 29.5, 21); arch(-90.8, -1, 15, 7, 24, 17);
  for (const s of [-1, 1]) {
    for (const z of [-1, 1]) box(3, 22, 4.5, s * 53.6, 11, z * 9.8, STUCCO);
    box(3, 6, 24, s * 53.6, 19, 0, STUCCO);
  }
}

function buildVelasca(bodies, trim) {
  const { box, beam } = milanKit(trim), R = (y, w, d) => [[w, y, d], [-w, y, d], [-w, y, -d], [w, y, -d]], RIB = '#B38573';
  bodies.push(milanLoft([R(0, 13.2, 22.2), R(70, 13.2, 22.2), R(70, 16.8, 25.8), R(99, 16.8, 25.8), R(99, 16.2, 25.2), R(102.5, 9, 18)], 0, 106));
  box(8, 3.5, 20, 0, 104.25, 0, '#9B7564'); box(3, 3.5, 3, 0, 104.25, 12, '#8E6B5B');
  // The ribs climb the shaft and splay out on struts to carry the overhanging top.
  for (const x of [-11, -5.5, 0, 5.5, 11]) for (const s of [-1, 1]) {
    beam([x, 0, s * 22.6], [x, 62, s * 22.6], .9, RIB); beam([x, 62, s * 22.6], [x * 1.27, 70.4, s * 26.2], .9, RIB); beam([x * 1.27, 70.4, s * 26.2], [x * 1.27, 99, s * 26.2], .7, RIB);
  }
  for (const z of [-17, -8.5, 0, 8.5, 17]) for (const s of [-1, 1]) {
    beam([s * 13.6, 0, z], [s * 13.6, 62, z], .9, RIB); beam([s * 13.6, 62, z], [s * 17.2, 70.4, z * 1.16], .9, RIB); beam([s * 17.2, 70.4, z * 1.16], [s * 17.2, 99, z * 1.16], .7, RIB);
  }
}

function buildMilanTowers(landmark, bodies, trim) {
  const { add, box, beam } = milanKit(trim), h = landmark.height;
  if (landmark.kind === 'pirelli') {
    const P = (y, s) => [[35.25 * s, y, 0], [23 * s, y, 9.3 * s], [0, y, 9.3 * s], [-23 * s, y, 9.3 * s], [-35.25 * s, y, 0], [-23 * s, y, -9.3 * s], [0, y, -9.3 * s], [23 * s, y, -9.3 * s]];
    bodies.push(milanLoft([P(0, 1), P(119.5, 1), P(119.5, .95), P(123.5, .95), P(123.5, 1.03), P(h, 1.03)], 1, h));
  } else if (landmark.kind === 'unicredit') {
    // A curved glass blade that rises to the east end and carries the spire; the concave side faces Piazza Gae Aulenti.
    const ring = y => [...Array.from({ length: 8 }, (_, i) => { const t = 1 - 2 * i / 7; return [36 * t, y(t), 6 + 14 * (1 - t * t)]; }),
      ...Array.from({ length: 8 }, (_, i) => { const t = -1 + 2 * i / 7; return [36 * t, y(t), -6 + 10 * (1 - t * t)]; })];
    bodies.push(milanLoft([ring(() => 0), ring(() => 120), ring(t => 128 + 18 * (t + 1) / 2)], 2, 146));
    add(new THREE.CylinderGeometry(.25, 2.2, h - 146, 6), '#DCE2E5').translate(33, (h + 146) / 2, 1.8);
    for (const [y, r] of [[150, 2.6], [158, 2.2], [166, 1.9]]) add(new THREE.CylinderGeometry(r, r, .6, 8, 1, true), '#C7D0D5').translate(33, y, 1.8);
  } else {
    // Bosco Verticale: staggered cantilevered balconies, each planted with a tree or shrub.
    const [w, d] = landmark.size, fh = h / landmark.floors, R = y => [[w, y, d], [-w, y, d], [-w, y, -d], [w, y, -d]];
    bodies.push(milanLoft([R(0), R(h)], 3, h));
    const greens = ['#4E7A39', '#5E8C45', '#3F6B34', '#6F9550', '#87903F', '#557F3C'];
    for (let k = 1; k <= landmark.floors - 2; k++) for (let side = 0; side < 4; side++) {
      const alongX = side < 2, len = (alongX ? w : d) * 2, out = (alongX ? d : w) + 1.5, sign = side % 2 ? -1 : 1, y = k * fh;
      for (const c of [-.25, .25]) {
        const t = (c + ((k + side) % 2 ? .12 : -.12)) * len, seed = milanHash(k, side * 2 + c, h);
        const [x, z] = alongX ? [t, sign * out] : [sign * out, t];
        box(alongX ? len * .42 : 3, .45, alongX ? 3 : len * .42, x, y, z, '#D9D6CF');
        const tree = add(new THREE.IcosahedronGeometry(1.4 + seed * 1.1, 0), greens[Math.floor(seed * greens.length)]);
        tree.scale(1, 1.25, 1); tree.translate(x, y + 1.6 + seed * .8, z);
      }
    }
  }
}

function buildMilanBackdrop(data) {
  const batches = milanMats.map(() => []), offset = cityPoint(data.center, MILAN_VIEW_CENTER), edge = (data.radius || 1200) + 75, extent = 3400, cell = 110;
  const avoid = [...MILAN_LANDMARKS, ...MILAN_CONTEXT].map(l => cityPoint(l.center, data.center));
  for (let x = -extent; x <= extent; x += cell) for (let z = -extent; z <= extent; z += cell) {
    if (Math.hypot(x, z) > extent || (Math.abs(x) < edge && Math.abs(z) < edge)) continue;
    if (avoid.some(p => Math.hypot(x - p[0], z - p[1]) < 110) || [...MILAN_PARKS, ...MILAN_WATER].some(ring => footprintNear(ring, [x, z], 50))) continue;
    const seed = milanHash(x, z), tone = milanHash(x, z, 1), w = 62 + milanHash(x, z, 2) * 30, d = 62 + milanHash(x, z, 3) * 30;
    const h = seed > .94 ? 38 + tone * 30 : seed > .62 ? 25 + tone * 10 : 17 + tone * 9, style = h > 30 ? 2 : seed < .3 ? 0 : 1;
    const box = new THREE.BoxGeometry(w, h, d), uv = box.attributes.uv;
    [[d, h], [d, h], null, null, [w, h], [w, h]].forEach((face, fi) => { for (let k = 0; k < 4; k++) { const i = fi * 4 + k;
      if (face) uv.setXY(i, uv.getX(i) * face[0] / 12, 1 - (1 - uv.getY(i)) * face[1] / 12); else uv.setXY(i, .004, .6); } });
    const g = box.toNonIndexed(); box.dispose();
    // Blocks follow the radial streets out of the centre.
    g.rotateY(-Math.atan2(z, x) + (milanHash(x, z, 4) - .5) * .3); g.translate(x + offset[0], GROUND_Y + h / 2, z + offset[1]);
    batches[style].push(milanPaint(g, style === 2 ? MILAN_MODERN[Math.floor(tone * 4)] : MILAN_STUCCO[Math.floor(tone * 8)], style === 2 ? '#8E8B86' : MILAN_ROOFS[Math.floor(seed * 5)]));
  }
  return batches;
}

function buildMilanGround(data, offset) {
  const world = ring => ring.map(([x, z]) => new THREE.Vector2(x + offset[0], -(z + offset[1])));
  const areas = [[MILAN_PARKS, '#7E9A60'], [MILAN_WATER, '#5F8792'], [[MILAN_PIAZZA], '#BEB6A9']], parts = [];
  const flat = (shape, color) => {
    const s = new THREE.ShapeGeometry(shape), g = s.toNonIndexed(); s.dispose();
    g.rotateX(-Math.PI / 2); g.translate(0, GROUND_Y - .1, 0); parts.push(gangnamColor(g, color));
  };
  // Parks, water and the piazza are holes in the paving, so no two surfaces share a plane.
  const paving = new THREE.Shape(world([[-8000, -8000], [8000, -8000], [8000, 8000], [-8000, 8000]]));
  paving.holes = areas.flatMap(([rings]) => rings.map(r => new THREE.Path(world(r))));
  flat(paving, '#9C978F');
  for (const [rings, color] of areas) for (const r of rings) flat(new THREE.Shape(world(r)), color);
  return parts;
}

function buildMilan(data) {
  const marble = [], bodies = [], trim = [];
  for (const landmark of MILAN_LANDMARKS) {
    const local = [], detail = [], localMarble = [];
    if (landmark.kind === 'duomo') buildDuomo(localMarble, detail);
    else if (landmark.kind === 'galleria') buildGalleria(detail);
    else if (landmark.kind === 'velasca') buildVelasca(local, detail);
    else buildMilanTowers(landmark, local, detail);
    const [x, z] = cityPoint(landmark.center, MILAN_VIEW_CENTER);
    for (const [parts, target] of [[local, bodies], [detail, trim], [localMarble, marble]]) for (const g of parts) {
      g.rotateY(landmark.angle); g.translate(x, GROUND_Y, z); target.push(g);
    }
  }
  for (const t of MILAN_CONTEXT) {
    const [w, d] = t.size, h = t.height, [x, z] = cityPoint(t.center, MILAN_VIEW_CENTER);
    const R = (y, s = 1, top = () => y) => [[w * s, top(w), d * s], [-w * s, top(-w), d * s], [-w * s, top(-w), -d * s], [w * s, top(w), -d * s]];
    const rings = t.taper ? [R(0), R(h * .72), R(h, t.taper)] : t.slope ? [R(0), R(h - t.slope), R(h, 1, sx => h - t.slope * (w - sx) / (2 * w))] : [R(0), R(h)];
    const g = milanLoft(rings, 2, h); g.rotateY(t.angle); g.translate(x, GROUND_Y, z); bodies.push(g);
  }
  const offset = cityPoint(data.center, MILAN_VIEW_CENTER), { box } = milanKit(trim), [mx, mz] = MILAN_MONUMENT.map((v, i) => v + offset[i]), BRONZE = '#46524A';
  box(17, 1.6, 18, mx, GROUND_Y + .8, mz, '#BDB4A6'); box(8, 6, 4.5, mx, GROUND_Y + 4.6, mz, '#D8D0C4');
  box(5.6, 2.2, 1.9, mx, GROUND_Y + 10, mz, BRONZE); box(1.5, 2.6, 1.4, mx + 3, GROUND_Y + 11.3, mz, BRONZE);
  for (const [dx, dz] of [[-2.2, -.6], [-2.2, .6], [2.2, -.6], [2.2, .6]]) box(.45, 2.6, .45, mx + dx, GROUND_Y + 8.3, mz + dz, BRONZE);
  box(1.1, 2.6, 1, mx - .3, GROUND_Y + 12.3, mz, BRONZE); box(.6, .7, .6, mx - .3, GROUND_Y + 13.95, mz, BRONZE);
  trim.push(...buildMilanGround(data, offset));
  [[marble, duomoMat], [bodies, milanTowerMat], [trim, landmarkTrimMat]].forEach(([parts, mat]) => skyline.add(new THREE.Mesh(mergeCityGeometry(parts), mat)));
}

function setCityAtmosphere(id) {
  const sf = id === 'sf', gangnam = id === 'gangnam', milan = id === 'milan';
  // Milan keeps the far landmarks (Porta Nuova at 2.4 km, CityLife at 3 km) out of the fog.
  scene.fog.near = sf ? 800 : gangnam ? 650 : milan ? 900 : 120; scene.fog.far = sf ? 6000 : gangnam ? 3800 : milan ? 6500 : 420;
  camera.fov = 40; camera.far = sf ? 7000 : gangnam ? 4200 : milan ? 7500 : 900; camera.updateProjectionMatrix(); skyDome.scale.setScalar(sf ? 10 : gangnam ? 9 : milan ? 11 : 1);
  city.children[1].visible = id === 'generic';
  $('#city-credit').textContent = gangnam ? 'Skyline artistico · altezze stimate · © contributori OpenStreetMap' : sf ? 'Monumenti stilizzati · © contributori OpenStreetMap'
    : milan ? 'Monumenti stilizzati · altezze stimate · © contributori OpenStreetMap' : '© contributori OpenStreetMap';
}

function buildRealCity(data) {
  if (!data.buildings?.length) throw new Error('Empty city');
  const milan = data.id === 'milan', materials = data.id === 'gangnam' ? gangnamMats : milan ? milanMats : cityMats, batches = materials.map(() => []);
  const offset = data.id === 'sf' ? cityPoint(data.center, SF_VIEW_CENTER) : data.id === 'gangnam' ? cityPoint(data.center, GANGNAM_VIEW_CENTER)
    : milan ? cityPoint(data.center, MILAN_VIEW_CENTER) : [0,0];
  try {
    data.buildings.forEach((b, i) => {
      if (!Number.isFinite(b.h) || b.h <= 0 || !b.rings?.length || b.rings.some(r => r.length < 3 || r.some(p => p.length !== 2 || !p.every(Number.isFinite)))) throw new Error('Invalid building');
      if (data.id === 'sf' && (footprintNear(b.rings[0], offset.map(v => -v), 25) ||
        SF_LANDMARKS.some(l => footprintNear(b.rings[0], cityPoint(l.center, data.center), 0)))) return;
      if (data.id === 'gangnam' && (footprintNear(b.rings[0], offset.map(v => -v), 25) ||
        GANGNAM_LANDMARKS.some(l => footprintNear(b.rings[0], cityPoint(l.center, data.center), 0)))) return;
      if (milan && (footprintNear(b.rings[0], offset.map(v => -v), 25) ||
        MILAN_LANDMARKS.some(l => footprintNear(b.rings[0], cityPoint(l.center, data.center), 0)) || footprintNear(b.rings[0], MILAN_MONUMENT, 0))) return;
      const profile = data.id === 'gangnam' ? gangnamProfile(b,data.center) : milan ? milanProfile(b) : {height:b.h};
      const tiers = profile.estimated && profile.height>80 && profile.seed>.35 ? (profile.seed>.72 ? [[0,.78,1],[.78,.94,.86],[.94,1,.7]] : [[0,.88,1],[.88,1,.8]]) : [[0,1,1]];
      const materialIndex = milan ? profile.style : data.id === 'gangnam' && profile.height>75 ? [0,3,4][i%3] : i%materials.length;
      for(const [bottom,top,scale] of tiers) {
        const paths = b.rings.map(r => r.map(([x,z]) => {
          if(scale!==1) { x=profile.point[0]+(x-profile.point[0])*scale; z=profile.point[1]+(z-profile.point[1])*scale; }
          return new THREE.Vector2(x+offset[0],-z-offset[1]);
        }));
        const shape = new THREE.Shape(paths[0]); shape.holes = paths.slice(1).map(p => new THREE.Path(p));
        const geo = new THREE.ExtrudeGeometry(shape, { depth:profile.height*(top-bottom), bevelEnabled:false, steps:1, UVGenerator:milan ? milanUV(profile.height*(top-bottom)) : cityUV });
        geo.rotateX(-Math.PI/2); geo.translate(0,GROUND_Y+profile.height*bottom,0);
        if (milan) milanPaint(geo, profile.wall, profile.roof);
        if(data.id==='gangnam') {
          const tint = profile.height>75 ? ['#B1C9CE','#C5D1D1','#94B3BE'][i%3] : ['#EBE1CC','#CFD7CE','#E3CFBD'][i%3];
          gangnamColor(geo,tint);
          const colors=geo.attributes.color, roof=new THREE.Color(profile.height>75?'#ABB9BC':['#719686','#99A89B','#BCBFB1'][i%3]);
          for(let v=0;v<colors.count;v++) if(geo.attributes.normal.getY(v)>.5) colors.setXYZ(v,roof.r,roof.g,roof.b);
        }
        batches[materialIndex].push(geo);
      }
    });
    if (data.id === 'gangnam') buildGangnamBackdrop(data).forEach((parts,i)=>batches[i].push(...parts));
    if (milan) buildMilanBackdrop(data).forEach((parts,i)=>batches[i].push(...parts));
    batches.forEach((parts, i) => { if (parts.length) skyline.add(new THREE.Mesh(mergeCityGeometry(parts), materials[i])); });
    if (data.id === 'sf') buildSFLandmarks();
    if (data.id === 'gangnam') buildGangnam(data);
    if (milan) buildMilan(data);
  } catch (err) { batches.flat().forEach(g => g.dispose()); throw err; }
}
const CITIES = { milan: 'Milano', gangnam: 'Seoul', sf: 'San Francisco', generic: 'Città generica' };
let cityKey = 'generic', cityRequest = 0, cityController;
function clearCity() { skyline.traverse(o => { if (o.geometry) o.geometry.dispose(); }); skyline.clear(); }
// Street level for this city: moves the generic ground and rebuilds the office tower's shaft down to it.
function setCityGround(id) {
  GROUND_Y = CITY_GROUND_Y[id] ?? -150; streetPlane.position.y = GROUND_Y;
  const shaft = facadeBox(28.6, -1.1 - GROUND_Y, 18.6, cityMats[3]);
  ownTower.geometry.dispose(); ownTower.geometry = shaft.geometry; ownTower.position.y = (GROUND_Y - 1.1) / 2;
}
// Customize → Milano → View Duomo: from the office roof across the rooftops to the facade, the flank and the Madonnina.
// The orbit centre sits 150 m out toward the cathedral, so the camera stands just behind the roof terrace.
function viewMilanDuomo() {
  const [x, z] = cityPoint(MILAN_LANDMARKS[0].center, MILAN_VIEW_CENTER), d = Math.hypot(x, z);
  setFollow(false); goRoofView(); camera.fov = 50; camera.updateProjectionMatrix();
  goal.phi = 1.52; goal.theta = Math.atan2(-x, -z); goal.radius = 168; goal.target.x = x / d * 150; goal.target.z = z / d * 150;
}
async function setCity(id) {
  if (!Object.hasOwn(CITIES, id)) return false;
  const request = ++cityRequest; if (cityController) cityController.abort();
  document.querySelectorAll('[data-city]').forEach(b => b.setAttribute('aria-busy', b.dataset.city === id && id !== cityKey));
  const controller = cityController = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    let data;
    if (id !== 'generic') {
      const response = await fetch(`cities/${id}.json`, { signal: controller.signal });
      if (!response.ok) throw new Error('City unavailable'); data = await response.json();
      if (data.id !== id) throw new Error('Wrong city');
    }
    if (request !== cityRequest) return false;
    clearCity(); setCityGround(id); if (data) buildRealCity(data); else { buildGenericCity(); batchGenericCity(); }
    setCityAtmosphere(id); refreshSkyLife(id); cityKey = id; uiPrefs.city = id; saveUi(); $('#city-credit').hidden = id === 'generic';
    $('#city-picker').close(); $('#city-status').hidden = true; buildCityChoices(); return true;
  } catch (err) {
    try { if (!STATIC_WEB && /^https?:$/.test(location.protocol)) officeAuth.fetch('/api/log', { method: 'POST', body: JSON.stringify({ kind: 'city', id, message: String(err && err.stack || err) }), keepalive: true }).catch(() => {}); } catch (_) {}
    if (request !== cityRequest) return false;
    clearCity(); setCityGround('generic'); buildGenericCity(); batchGenericCity(); cityKey = 'generic'; setCityAtmosphere('generic'); refreshSkyLife('generic'); $('#city-credit').hidden = true; buildCityChoices();
    const message = location.protocol === 'file:' ? 'Apri l’ufficio dal suo server per vedere le città vere.' : 'Non riesco a caricare questa città: mostro una città generica.'; toast(message);
    $('#city-status').textContent = message; $('#city-status').hidden = false; return false;
  } finally { clearTimeout(timeout); }
}

/* ---------- living sky: drifting clouds, blinking roof lights, a passing helicopter ---------- */
// Built once and shared. A frame turns one mesh, sets a few colors and, while it flies, moves the helicopter:
// no allocations and at most four extra draw calls. With reduced motion it all holds still.
// Coarse roof heights, mapped once per city, so the helicopter climbs over towers and lights go on the tallest.
const HGRID = { cell: 15, n: 100 };
['top', 'x', 'z'].forEach(k => { HGRID[k] = new Float32Array(HGRID.n * HGRID.n); });
function hCell(x, z) {
  const i = Math.floor(x / HGRID.cell + HGRID.n / 2), j = Math.floor(z / HGRID.cell + HGRID.n / 2);
  return i < 0 || j < 0 || i >= HGRID.n || j >= HGRID.n ? -1 : j * HGRID.n + i;
}
function mapRoofs() {
  HGRID.top.fill(GROUND_Y);
  skyline.children.forEach(o => { if (!o.isMesh) return; const a = o.geometry.attributes.position.array;
    for (let k = 0; k < a.length; k += 3) { const c = hCell(a[k], a[k + 2]);
      if (c >= 0 && a[k + 1] > HGRID.top[c]) { HGRID.top[c] = a[k + 1]; HGRID.x[c] = a[k]; HGRID.z[c] = a[k + 2]; } } });
}
// The highest roof in and around the cell, so a rotor never clips the tower next door.
function roofNear(x, z) {
  let h = GROUND_Y;
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const c = hCell(x + di * HGRID.cell, z + dj * HGRID.cell); if (c >= 0 && HGRID.top[c] > h) h = HGRID.top[c]; }
  return h;
}
const glowDot = canvasTex(32, 32);
{ const g = glowDot.x.createRadialGradient(16, 16, 0, 16, 16, 16); g.addColorStop(0, '#FFFFFF'); g.addColorStop(.35, 'rgba(255,255,255,.85)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  glowDot.x.fillStyle = g; glowDot.x.fillRect(0, 0, 32, 32); }
// Real cities have no modelled masts: a few pixels of light on the tallest roofs, the same size near or far.
const beaconDotMat = new THREE.PointsMaterial({ size: 6, sizeAttenuation: false, map: glowDot.t, transparent: true, depthWrite: false, fog: false });
const beaconBase = new THREE.Color('#C8453C');
function lightTallRoofs() {
  const order = [];
  for (let c = 0; c < HGRID.top.length; c++) if (HGRID.top[c] > GROUND_Y + 90) order.push(c);
  order.sort((a, b) => HGRID.top[b] - HGRID.top[a]);
  const pts = [];
  for (const c of order) {
    if (pts.length >= 40 * 3) break;
    let near = false; for (let k = 0; k < pts.length && !near; k += 3) near = Math.hypot(pts[k] - HGRID.x[c], pts[k + 2] - HGRID.z[c]) < 60;
    if (!near) pts.push(HGRID.x[c], HGRID.top[c] + 1.5, HGRID.z[c]);
  }
  if (!pts.length) return;
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  skyline.add(new THREE.Points(g, beaconDotMat));
}
// One soft cloud drawing, flipped and stretched into wisps that hang just over the nearby roofs, below the office:
// the camera looks down, so higher or farther clouds would sit above the top of the screen.
const cloudTex = canvasTex(256, 128);
for (let k = 0; k < 9; k++) {
  const cx = 40 + k * 22 + rand(-6, 6), cy = 64 + rand(-14, 14), r = rand(24, 44) * (1 - Math.abs(k - 4) / 7);
  const g = cloudTex.x.createRadialGradient(cx, cy, 0, cx, cy, r); g.addColorStop(0, 'rgba(255,255,255,.9)'); g.addColorStop(.5, 'rgba(255,255,255,.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  cloudTex.x.fillStyle = g; cloudTex.x.fillRect(cx - r, cy - r, r * 2, r * 2);
}
const cloudMat = new THREE.MeshBasicMaterial({ map: cloudTex.t, transparent: true, depthWrite: false, side: THREE.DoubleSide, opacity: .8 });
const clouds = (() => {
  const pos = [], uv = [], index = [];
  for (let k = 0; k < 16; k++) {
    const a = (k + Math.random() * .6) / 16 * Math.PI * 2, w = rand(30, 60), r = rand(w / 2 + 22, 110), d = w * rand(.35, .55), y = rand(-20, -8);
    const t = rand(0, Math.PI), c = Math.cos(t), s = Math.sin(t), cx = Math.cos(a) * r, cz = Math.sin(a) * r, flip = Math.random() < .5, base = pos.length / 3;
    for (const [u, v] of [[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]]) {
      const lx = u * w, lz = v * d; pos.push(cx + lx * c - lz * s, y, cz + lx * s + lz * c); uv.push(flip ? .5 - u : u + .5, v + .5);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(index);
  const m = new THREE.Mesh(g, cloudMat); m.renderOrder = -1;   // under the office glass, which is transparent too
  city.add(m); return m;
})();
cloudTex.t.anisotropy = 1;   // soft wisps look the same without it, and it is costly on slanted see-through surfaces
// A computer with no graphics card draws every pixel on the CPU, and these big see-through wisps cost it the most.
// There the clouds still drift but are not drawn; the lights and the helicopter are only a few pixels.
const softwareGL = (() => {
  try { const gl = renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
    return /swiftshader|llvmpipe|software/i.test(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : ''); } catch (_) { return false; }
})();
clouds.visible = !softwareGL;
const heli = new THREE.Group(); heli.rotation.order = 'YXZ'; heli.scale.setScalar(1.6); heli.visible = false; city.add(heli);
const heliRotor = new THREE.Mesh(mergeCityGeometry([new THREE.BoxGeometry(9.5, .06, .3).toNonIndexed(), new THREE.BoxGeometry(.3, .06, 9.5).toNonIndexed()]),
  new THREE.MeshBasicMaterial({ color: '#1E2328', transparent: true, opacity: .6, depthWrite: false }));
const heliLightMat = new THREE.PointsMaterial({ size: 5, sizeAttenuation: false, map: glowDot.t, vertexColors: true, transparent: true, depthWrite: false, fog: false });
{
  const parts = [], paint = (geo, color, x, y, z) => { geo = geo.toNonIndexed(); geo.translate(x, y, z); gangnamColor(geo, color); parts.push(geo); };
  paint(new THREE.BoxGeometry(2.2, 1.9, 4.2), '#D9543C', 0, 0, .4);      // cabin
  paint(new THREE.BoxGeometry(2, 1, 1.2), '#2B3640', 0, .25, 2.4);       // windscreen
  paint(new THREE.BoxGeometry(.45, .45, 5), '#D9543C', 0, .35, -4.2);    // tail boom
  paint(new THREE.BoxGeometry(.18, 1.5, 1), '#D9543C', 0, .9, -6.6);     // fin
  paint(new THREE.BoxGeometry(.3, .5, .3), '#3A3F45', 0, 1.2, .4);       // mast
  for (const x of [-1.05, 1.05]) paint(new THREE.BoxGeometry(.12, .12, 4.6), '#3A3F45', x, -1.35, .3);   // skids
  heli.add(new THREE.Mesh(mergeCityGeometry(parts), new THREE.MeshLambertMaterial({ color: '#FFFFFF', vertexColors: true })));
  heliRotor.position.set(0, 1.5, .4); heli.add(heliRotor);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, .4, 0, 1.7, -6.9], 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute([1, .23, .19, 1, 1, 1], 3)); heli.add(new THREE.Points(g, heliLightMat));
}
// A flight is a straight line across the view, behind the office; heights are sampled every SKY_STEP metres.
const SKY_STEP = 12, heliFlight = { on: false, wait: rand(20, 60), t: 0, len: 0, speed: 16, ox: 0, oz: 0, dx: 0, dz: 0, alt: new Float32Array(64) };
const skyCamDir = new THREE.Vector3(), skyProbe = new THREE.Vector3();
let skyT = 0;
function planHeliFlight() {
  const F = heliFlight, n = 51, half = (n - 1) * SKY_STEP / 2;
  camera.getWorldDirection(skyCamDir); const fl = Math.hypot(skyCamDir.x, skyCamDir.z) || 1, fx = skyCamDir.x / fl, fz = skyCamDir.z / fl;
  for (let tries = 0; tries < 16; tries++) {
    const ahead = rand(40, 80), turn = rand(-.45, .45), side = Math.random() < .5 ? 1 : -1, c = Math.cos(turn), s = Math.sin(turn);
    const dx = (-fz * c - fx * s) * side, dz = (fx * c - fz * s) * side, ox = fx * ahead - dx * half, oz = fz * ahead - dz * half, cruise = rand(-30, -14);
    for (let i = 0; i < n; i++) F.alt[i] = Math.max(cruise, roofNear(ox + dx * i * SKY_STEP, oz + dz * i * SKY_STEP) + 14);
    // climb before a tower and come down after it, never steeper than 1 in 2
    for (let i = 1; i < n; i++) F.alt[i] = Math.max(F.alt[i], F.alt[i - 1] - SKY_STEP / 2);
    for (let i = n - 2; i >= 0; i--) F.alt[i] = Math.max(F.alt[i], F.alt[i + 1] - SKY_STEP / 2);
    // keep only a crossing that passes through the picture, whatever way the camera looks
    skyProbe.set(ox + dx * half, F.alt[(n - 1) / 2] + city.position.y, oz + dz * half).project(camera);
    if (skyProbe.z > 1 || Math.abs(skyProbe.x) > .8 || skyProbe.y > .8 || skyProbe.y < -.6) continue;
    Object.assign(F, { on: true, t: 0, len: (n - 1) * SKY_STEP, ox, oz, dx, dz });
    heli.rotation.y = Math.atan2(dx, dz); heli.visible = true; return true;
  }
  return false;
}
function updateSkyLife(dt) {
  if (reduced) return;
  skyT += dt; clouds.rotation.y += dt * .015;
  // obstruction lights fade in and out together, about once every 1.6 s
  const k = .2 + .8 * Math.max(0, Math.sin(skyT * Math.PI * 2 / 1.6)) ** 2;
  beaconMat.color.copy(beaconBase).multiplyScalar(k); beaconDotMat.color.copy(beaconBase).multiplyScalar(k);
  const F = heliFlight;
  if (!F.on) { if ((F.wait -= dt) <= 0 && !planHeliFlight()) F.wait = rand(20, 40); return; }
  F.t += dt * F.speed;
  if (F.t >= F.len) { F.on = false; heli.visible = false; F.wait = rand(60, 150); return; }
  const f = F.t / SKY_STEP, i = Math.floor(f), rise = F.alt[i + 1] - F.alt[i];
  heli.position.set(F.ox + F.dx * F.t, F.alt[i] + rise * (f - i) + Math.sin(skyT * 1.3) * .3, F.oz + F.dz * F.t);
  heli.rotation.x = .1 - rise / SKY_STEP * .4;                       // nose down to cruise, up to climb
  heliRotor.rotation.y += dt * 40; heliLightMat.color.setScalar(.35 + .65 * (Math.sin(skyT * 7) > .6));
}
function tintSkyLife(T) {
  cloudMat.color.set(mix(mix('#FFFFFF', T.skyMid, .3), '#3B4766', T.cityDark)); cloudMat.opacity = T.dark ? .5 : .9;
  beaconBase.set(T.dark ? '#FF3B30' : '#C8453C'); beaconMat.color.copy(beaconBase); beaconDotMat.color.copy(beaconBase);
  beaconDotMat.visible = T.cityLit > 0;                              // no draw call by day
  // Milan's own materials: stucco and towers go dark with lit windows, the Duomo is floodlit.
  milanMats.forEach(m => { m.color.set(mix('#FFFFFF', '#26354C', T.cityDark)); m.emissiveIntensity = T.cityLit; });
  milanTowerMat.color.set(mix('#FFFFFF', '#26354C', T.cityDark)); milanTowerMat.emissiveIntensity = T.cityLit;
  duomoMat.color.set(mix('#FFFFFF', '#3A4660', T.cityDark)); duomoMat.emissiveIntensity = T.cityLit * .55;
}
// After each city is built: map its roofs, light the tall ones and send any helicopter home.
function refreshSkyLife(id) {
  // Milan's only tall roofs near the office are the Madonnina and Velasca: no red aviation dots on the cathedral.
  mapRoofs(); if (id !== 'generic' && id !== 'milan') lightTallRoofs();
  heliFlight.on = false; heli.visible = false; heliFlight.wait = rand(15, 40);
}
refreshSkyLife('generic');

// floor grid
const gridMat = new THREE.LineBasicMaterial({ color:'#888', transparent:true, opacity:.22 });
const grid = (() => { const pts = []; for (let x = -14; x <= 14; x++) pts.push(x, .014, -9, x, .014, 9); for (let z = -9; z <= 9; z++) pts.push(-14, .014, z, 14, .014, z);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const l = new THREE.LineSegments(g, gridMat); l.visible = false; scene.add(l); return l; })();
