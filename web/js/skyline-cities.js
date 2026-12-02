function setCityAtmosphere(id) {
  const sf = id === 'sf', gangnam = id === 'gangnam', milan = id === 'milan';
  // Milan keeps the far landmarks (Porta Nuova at 2.4 km, CityLife at 3 km) out of the fog.
  scene.fog.near = sf ? 800 : gangnam ? 650 : milan ? 900 : 120; scene.fog.far = sf ? 6000 : gangnam ? 3800 : milan ? 6500 : 420;
  camera.fov = 40; camera.far = sf ? 7000 : gangnam ? 4200 : milan ? 7500 : 900; camera.updateProjectionMatrix(); skyDome.scale.setScalar(sf ? 10 : gangnam ? 9 : milan ? 11 : 1);
  city.children[1].visible = id === 'generic';
  $('#city-credit').textContent = gangnam ? 'Skyline artistico · altezze stimate · © contributori OpenStreetMap' : sf ? 'Monumenti stilizzati · © contributori OpenStreetMap'
    : milan ? 'Monumenti stilizzati · altezze stimate · © contributori OpenStreetMap' : '© contributori OpenStreetMap';
}

// skip(b): footprints that another path draws (the Milan tiles), left out here so no building is built twice.
function buildRealCity(data, skip = null) {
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
      if (milan) {
        if (!(skip && skip(b)) && !milanReplaced(b.rings[0], data.center, offset)) { const { style, geo } = milanFootprint(b, offset); batches[style].push(geo); }
        return;
      }
      const profile = data.id === 'gangnam' ? gangnamProfile(b,data.center) : {height:b.h};
      const tiers = profile.estimated && profile.height>80 && profile.seed>.35 ? (profile.seed>.72 ? [[0,.78,1],[.78,.94,.86],[.94,1,.7]] : [[0,.88,1],[.88,1,.8]]) : [[0,1,1]];
      const materialIndex = data.id === 'gangnam' && profile.height>75 ? [0,3,4][i%3] : i%materials.length;
      for(const [bottom,top,scale] of tiers) {
        const paths = b.rings.map(r => r.map(([x,z]) => {
          if(scale!==1) { x=profile.point[0]+(x-profile.point[0])*scale; z=profile.point[1]+(z-profile.point[1])*scale; }
          return new THREE.Vector2(x+offset[0],-z-offset[1]);
        }));
        const shape = new THREE.Shape(paths[0]); shape.holes = paths.slice(1).map(p => new THREE.Path(p));
        const geo = new THREE.ExtrudeGeometry(shape, { depth:profile.height*(top-bottom), bevelEnabled:false, steps:1, UVGenerator:cityUV });
        geo.rotateX(-Math.PI/2); geo.translate(0,GROUND_Y+profile.height*bottom,0);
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
buildGenericCity(); batchGenericCity();   // first paint: generic city (moved here from skyline.js; needs clearCity)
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
// Customize → Milano → Via Torino: from high above the Duomo end, down the street toward the office, so the whole
// street and both rows of buildings are in the picture. The roof view keeps the orbit centre at the roof's height, so
// the centre is put where the line from the camera to the middle of the street passes that height.
function viewMilanStreet(id = 'via-torino') {
  const street = cityBuildings.street(id); if (!street || street.line.length < 2) return false;
  const line = street.line, lengths = line.slice(1).map((p, i) => Math.hypot(p[0] - line[i][0], p[1] - line[i][1]));
  let half = lengths.reduce((a, b) => a + b, 0) / 2, k = 0; while (k < lengths.length - 1 && half > lengths[k]) half -= lengths[k++];
  const t = half / (lengths[k] || 1), px = line[k][0] + (line[k + 1][0] - line[k][0]) * t, pz = line[k][1] + (line[k + 1][1] - line[k][1]) * t;   // the middle
  const [sx, sz] = line[0], d = Math.hypot(px - sx, pz - sz) || 1, ux = (px - sx) / d, uz = (pz - sz) / d;
  setFollow(false); goRoofView(); camera.fov = 50; camera.updateProjectionMatrix();
  const roofY = yOff + (floors.length - 1) * FLOOR_H + ROOF_Y, camH = roofY + 110;          // camera 110 m above the roof line
  const cx = sx - ux * 150, cz = sz - uz * 150;                                               // and 150 m behind the Duomo end
  const f = (camH - roofY) / (camH - GROUND_Y), tx = cx + (px - cx) * f, tz = cz + (pz - cz) * f;
  const dx = cx - tx, dz = cz - tz, flat = Math.hypot(dx, dz), dy = camH - roofY;
  goal.target.x = tx; goal.target.z = tz; goal.theta = Math.atan2(dx, dz); goal.radius = Math.hypot(flat, dy); goal.phi = Math.atan2(flat, dy);
  return true;
}
async function setCity(id) {
  if (!Object.hasOwn(CITIES, id)) return false;
  const request = ++cityRequest; if (cityController) cityController.abort();
  document.querySelectorAll('[data-city]').forEach(b => b.setAttribute('aria-busy', b.dataset.city === id && id !== cityKey));
  const controller = cityController = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  // cityJSON (skyline-tiles.js): one task to hand over the parsed file, where fetch() and json() take about three.
  const whole = () => cityJSON(`cities/${id}.json`, controller.signal).then(data => {
    if (data.id !== id) throw new Error('Wrong city'); return data;
  });
  try {
    let data, tiled = false;
    // The whole city and, for a tiled city, the manifest and then every tile are all requested at once. The tiles
    // near the office are built first: the old city gives way as soon as the manifest is in, the nearest tile shows
    // while the rest of the city is still on its way, and the rest is built around the tiles (skyline-tiles.js).
    // No wait for a frame before that build: on a slow machine the robots' loading would slip into it.
    const rest = id !== 'generic' ? whole() : null; if (rest) rest.catch(() => {});   // read below; no "unhandled" error
    if (cityTiles.covers(id) && await cityTiles.open(id, controller.signal)) {
      if (request !== cityRequest) return false;
      clearCity(); setCityGround(id); setCityAtmosphere(id); cityTiles.start(); tiled = true;
      await cityTiles.whenReady(); if (request !== cityRequest) return false;
    } else cityTiles.none();
    if (rest) data = await rest;
    if (request !== cityRequest) return false;
    if (!tiled) { clearCity(); cityTiles.close(); setCityGround(id); }
    if (data) buildRealCity(data, tiled ? cityTiles.skip(data) : null); else { buildGenericCity(); batchGenericCity(); }
    if (tiled) { await cityTiles.loaded(); if (request !== cityRequest) return false; }   // the city counts as shown when its tiles are in
    setCityAtmosphere(id); refreshSkyLife(id); cityKey = id; uiPrefs.city = id; saveUi(); $('#city-credit').hidden = id === 'generic';
    $('#city-picker').close(); $('#city-status').hidden = true; buildCityChoices(); return true;
  } catch (err) {
    if (request !== cityRequest) return false;
    clearCity(); cityTiles.close(); cityTiles.none(); setCityGround('generic'); buildGenericCity(); batchGenericCity(); cityKey = 'generic'; setCityAtmosphere('generic'); refreshSkyLife('generic'); $('#city-credit').hidden = true; buildCityChoices();
    const message = location.protocol === 'file:' ? 'Apri l’ufficio dal suo server per vedere le città vere.' : 'Non riesco a caricare questa città: mostro una città generica.'; toast(message);
    $('#city-status').textContent = message; $('#city-status').hidden = false; return false;
  } finally { clearTimeout(timeout); }
}
