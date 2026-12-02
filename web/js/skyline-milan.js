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
// Footprints that the office clearance, the hand-built landmarks and the monument replace. The whole city and the
// tiles (skyline-tiles.js) both ask here, so each footprint is replaced exactly once, whichever path draws it.
function milanReplaced(ring, center, offset) {
  return footprintNear(ring, offset.map(v => -v), 25) || MILAN_LANDMARKS.some(l => footprintNear(ring, cityPoint(l.center, center), 0))
    || footprintNear(ring, MILAN_MONUMENT, 0);
}
// One mapped footprint as the city shows it near: the extruded outline with its facade, roof colour and height.
function milanFootprint(b, offset) {
  const profile = milanProfile(b), paths = b.rings.map(r => r.map(([x, z]) => new THREE.Vector2(x + offset[0], -z - offset[1])));
  const shape = new THREE.Shape(paths[0]); shape.holes = paths.slice(1).map(p => new THREE.Path(p));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: profile.height, bevelEnabled: false, steps: 1, UVGenerator: milanUV(profile.height) });
  geo.rotateX(-Math.PI / 2); geo.translate(0, GROUND_Y, 0);
  return { style: profile.style, geo: milanPaint(geo, profile.wall, profile.roof), height: profile.height };
}
// The same footprint far away: one plain block (10 triangles) along its longest wall, same height and colours, no
// courtyards. Every face samples the plain stucco texel, so it shares the near material and adds no draw call.
function milanBlock(b, offset) {
  const profile = milanProfile(b), r = b.rings[0];
  let ax = 1, az = 0, best = -1;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const dx = r[i][0] - r[j][0], dz = r[i][1] - r[j][1], l = Math.hypot(dx, dz); if (l > best) { best = l; ax = dx / (l || 1); az = dz / (l || 1); }
  }
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [x, z] of r) { const u = x * ax + z * az, v = -x * az + z * ax; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  const corner = (u, v) => [u * ax - v * az + offset[0], u * az + v * ax + offset[1]];
  const c = [corner(u0, v0), corner(u1, v0), corner(u1, v1), corner(u0, v1)], y0 = GROUND_Y, y1 = GROUND_Y + profile.height;
  const faces = [[[...c[0]], [...c[1]], [...c[2]], [...c[3]]].map(([x, z]) => [x, y1, z])];
  for (let i = 0; i < 4; i++) { const [a, b2] = [c[i], c[(i + 1) % 4]]; faces.push([[a[0], y0, a[1]], [b2[0], y0, b2[1]], [b2[0], y1, b2[1]], [a[0], y1, a[1]]]); }
  const cx = (c[0][0] + c[2][0]) / 2, cz = (c[0][1] + c[2][1]) / 2, pos = [], nor = [];
  for (const f of faces) {
    const fx = f.reduce((s, p) => s + p[0], 0) / 4 - cx, fy = f.reduce((s, p) => s + p[1], 0) / 4 - (y0 + y1) / 2, fz = f.reduce((s, p) => s + p[2], 0) / 4 - cz;
    const p = f.map(q => new THREE.Vector3(...q)), n = p[1].clone().sub(p[0]).cross(p[2].clone().sub(p[0])).normalize();
    const list = n.x * fx + n.y * fy + n.z * fz < 0 ? (n.negate(), [...f].reverse()) : f;
    for (const k of [0, 1, 2, 0, 2, 3]) { pos.push(...list[k]); nor.push(n.x, n.y, n.z); }
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(Array.from({ length: pos.length / 3 }, () => [.004, .6]).flat(), 2));
  return { style: profile.style, geo: milanPaint(geo, profile.wall, profile.roof), height: profile.height };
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
