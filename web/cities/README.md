# Office skylines

These compact snapshots contain OpenStreetMap building footprints and heights around the placeholder office centers. The app loads only the selected local JSON file; it never queries a map service.

Data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). These derived building databases remain under ODbL, independently of the application's MIT license. Each JSON records its source timestamp and height coverage.

To change an address, edit `CITIES` in `scripts/bake-city.mjs`, then run from the repository root with Node 18 or newer:

```sh
node scripts/bake-city.mjs          # every city
node scripts/bake-city.mjs milan    # one city
```

`--save-raw <file>` keeps the Overpass answer, and `node scripts/bake-city.mjs milan --raw <file>` bakes it again offline: the same answer gives the same bytes. Set `OVERPASS_URL` to use another public Overpass interpreter if the default endpoint is unavailable. The bake logs building counts, byte sizes, explicit height coverage, level-derived heights, and 15 m defaults. Commit the regenerated JSON files.

Coordinates are meters east (+x) and south (+z), rounded to 0.1 m. Each building has `h` (meters) and `rings` (outer footprint, followed by courtyard holes). The query covers 4.4 km square for SF and 1.2 km square for Gangnam, configured by `CITY_RADIUS_M` in the bake script; complete footprints crossing its edge are retained. Footprints within 25 m of the origin are excluded to leave room for the office tower.

## Milan landmark reconstructions

The Milan snapshot is centred on Piazza del Duomo (45.4642, 9.1900) with a 1.2 km radius (2.4 km square, the historic centre inside the Navigli ring). Since this bake, every record carries `heightSource` (`height`, `levels` or `default`). Only 2.9% of Milan's footprints have a height tag and 51.6% fall back to 15 m, so the runtime treats **only** `default` entries as art direction: 4–9 m for kiosks and courtyard sheds, 12–22 m for small footprints, 18–27 m for the 5–7 storey palazzi. Mapped and level-derived heights are never changed, and the JSON is untouched. The UI labels the result **“Stylized landmarks · estimated heights”**.

The fictional office is a tower off Via Torino at 45.46195, 9.18782, about 390 m south-west of the cathedral. It looks across the rooftops at the facade and south flank. Street level is 82.8 m below floor 18 (18 floors × 4.6 m, `CITY_GROUND_Y.milan`), so the office stands well above the ~25 m centre. Other cities keep their −150 m. Footprints within 25 m of the office are omitted.

Hand-modelled, original geometry. No downloaded imagery or meshes. Positions and headings come from the OSM footprints. Dimensions are approximate interpretations:

| Landmark | Latitude, longitude | Height | Notes |
| --- | --- | ---: | --- |
| Duomo di Milano | 45.464186, 9.191612 | 108.5 m | OSM footprint 156 × 89 m, axis ≈ E–W. Five stepped aisles, transept, polygonal apse, gabled nave and transept roofs, pink-white Candoglia facade with six pinnacled buttresses and five portals, about 170 spires and pinnacles, flying buttresses, the octagonal tiburio and the main spire with the gilded Madonnina |
| Galleria Vittorio Emanuele II | 45.465609, 9.190008 (octagon) | 47 m | Glass barrel vaults with iron ribs over the cross-shaped OSM arcade, octagonal glass dome, triumphal arches on Piazza del Duomo and Piazza della Scala. The flanking palazzi are the OSM buildings |
| Torre Velasca | 45.459881, 9.190696 | 106 m | OSM footprint 28 × 46 m, rotated 44°. Pink concrete shaft, ribs that splay on struts to carry the overhanging top block, sloped roof |
| Grattacielo Pirelli | 45.484796, 9.201170 | 127.1 m | OSM way 89444196. Lozenge plan 70.5 × 18.6 m, curtain wall, floating roof |
| Torre UniCredit | 45.483769, 9.189929 | 231 m (spire) | OSM way 166918105 (roof 152 m in OSM). Curved blade, concave side toward Piazza Gae Aulenti, spire |
| Bosco Verticale (Torre E / Torre D) | 45.485717, 9.190492 / 45.486014, 9.189965 | 111 m / 76 m | OSM ways 179244688 / 179244686. Staggered balconies planted with trees |

Context towers use the OSM height tags as plain glass volumes: Torre Diamante (140 m), Torre Solaria (143 m), Palazzo Lombardia (161.3 m), Gioia 22 (121 m), Torre Breda (117 m), UniCredit B and C (100 / 50 m) and Torre Allianz (209.2 m). The Vittorio Emanuele II monument replaces its 2 m OSM plinth. Beyond the snapshot, about 2,400 deterministic scenic blocks (17–68 m, aligned with the radial streets) fill a ring out to 3.4 km. They are not OSM records. They avoid the parks, the Darsena and the landmarks. Ground cover uses simplified OSM outlines of Parco Sempione, Giardini Montanelli, Parco delle Basiliche, Guastalla, Formentano, Ravizza, the Darsena and the piazza paving, cut as holes in one ground mesh so no two surfaces share a plane.

The palazzi use original canvas facades (ochre, giallo Milano, terracotta, salmon and cream stucco with green or brown louvred shutters, wrought-iron balconies and roller-blind 1950s–60s blocks) and terracotta or grey roofs through vertex colours. The facade texture is aligned to each roof line, so every building gets its cornice. At night windows light up and the Duomo is floodlit. Milan does not place red aviation dots: the only tall roofs near the office are the Madonnina and Velasca. Fog spans 900–6,500 m with a 7,500 m far plane.

Draw calls: three stucco batches (mapped city plus the scenic ring), Duomo marble, the tower atlas and one trim/ground batch. That makes six city meshes plus the office tower (SF: eight, Gangnam: eleven). Geometry is about 248k triangles / 31 MiB (SF: 480k / 44.6 MiB). Screenshots: `docs/images/milan-*.png`.

## Milan tiles (pilot)

The part of Milan between the Duomo and the office is also baked as tiles in `milan/`: `manifest.json` and one `tile-<col>-<row>.json` per tile. The pilot is the rectangle x −300…300 m, z −400…600 m in the snapshot's frame (metres east and south of Piazza del Duomo), cut into 3 × 5 tiles of 200 m. It holds the Duomo, the piazza, the Galleria, Torre Velasca and the office with a margin. A building belongs to the one tile that holds the area centroid of its outer ring (the largest ring for a relation with several). The pilot holds 377 buildings in 118,018 bytes of tiles; the manifest is 3,701 bytes (1,962 before the street).

Each tile building has `id` (`osm:w<way id>` or `osm:r<relation id>`, the OpenStreetMap identity: it does not depend on the tile size or the file order), `h`, `heightSource`, `c` (centroid) and `rings`; a relation with several outer rings keeps the others in `more`. The manifest records the source, the licence (ODbL-1.0), `sourceDate`, the pilot bounds, the tile size, the level-of-detail distances and, per tile, its bounds, building count, file name and bytes. `milan.json` keeps its fields and still holds every building: the office leaves out of it the footprints whose centroid falls in a tile it shows.

`web/js/skyline-tiles.js` requests the manifest, every tile and the whole city file at once (by XHR, which hands over the parsed file in one task), and builds the tiles nearest first, from the tile around the camera target. The whole city then fills in what lies outside the tiles. A tile that fails twice is drawn from the whole city file, so it never leaves a hole. A tile shows its buildings as the whole city draws them when the camera is less than 700 m away, and as one plain block per building beyond 800 m (in between it keeps what it has). The pilot adds three draw calls (one merged mesh per facade material), and one more for the street. Other code reads the buildings through `cityBuildings` (see the comment in that file). `?tiles=0` draws the whole city the old way.

### Via Torino

The pilot knows one complete street: Via Torino, from Piazza del Duomo toward the office. Its data comes from a small OpenStreetMap snapshot next to the bake script, `scripts/streets-milan.json` (source date in the file, ODbL): the street's ways and the address nodes with `addr:street=Via Torino`. The buildings themselves carry no address in OpenStreetMap; the bake gives one to a building when an address node falls inside its footprint.

- `manifest.json` gets `streetsSource` (source, licence, date of the snapshot) and `streets`: `{ id: "via-torino", name, line, width, buildings }`. `line` is the centre line in the tile frame, from the Duomo end, clipped to the pilot (32 points, about 300 m). `width` is the carriageway in metres (9: OpenStreetMap has no width for it). `buildings` lists the 18 buildings with an edge within 12 m of the line: `{ id, side: "L" | "R" (walking away from the Duomo), order (1 = nearest the Duomo), numbers }`.
- A tile record on the street gets `a`, its address: `"Via Torino 20"`. House numbers are cleaned for people (`17n02` → `17`, `30;32` → `30-32`, each once). 7 of the 18 buildings have no address node: they get `"Via Torino"` only. A number is never guessed.
- The footprints, ids and other bytes of the tiles do not change: a test checks the hash of the tiles without `a`.

`node scripts/bake-city.mjs --streets` adds the street to the committed tiles without fetching the buildings again; `--streets --refresh` first asks Overpass again for the snapshot (one request). A full Milan bake adds the street too.

The office draws the street as one flat strip (asphalt between lighter pavement edges, vertex colours, one draw call) and `cityBuildings.info(id)` gives `address` and `street`; `cityBuildings.street('via-torino')` gives the line and the buildings in order. **Personalizza → Milano → Guarda Via Torino** looks down the street from above its Duomo end.

`node scripts/demo-street.mjs` writes `server/demo-catalog.json`, a demo listing of the 18 buildings in street order. The addresses and floors come from the tiles; the units, tenants and robots are invented demo data. A footprint under 40 m² (`osm:w166623702`, 16 m²) is listed as one shop with `floors: 1`, so the catalogue's `floors` can be lower than the levels the office draws (`cityBuildings.info(id).levels`). Two buildings carry the number 15: their names add "primo" or "secondo palazzo dal Duomo". The script fails on a duplicate name, and when fewer than 10 free units cost 2000 Karma or less.

## Gangnam landmark reconstructions

Gangnam uses original, photo-guided models of Gangnam Finance Center, GS Tower, the two Centerfield towers completed in 2021, and the wavy GT Tower near Gangnam Station. GFC has a stepped crown and horizontal facade bands; Centerfield has pale vertical fins and recessed crowns. The former oversized Lotte proxy at 380 m has been removed; Lotte is in Songpa and is not an adjacent Gangnam building.

The fictional rooftop viewpoint is 37.4992, 127.0338. Four source footprints are replaced at runtime; GT Tower lies just outside the baked area. GFC (204 m), GS Tower (167 m), and both Centerfield towers (159 m each) use heights and positions from the existing OSM snapshot, not newly surveyed dimensions. GS Tower's OSM height differs from published tip heights. GT uses 130.1 m from the Council on Vertical Urbanism and its OSM position (37.49806, 127.02594). Model dimensions, facade drawings, and crown details are approximate artistic interpretations. No third-party image or mesh is bundled.

The 2020+ visual references are [Seoul Institute's January 2020 Teheran-ro aerial](https://data.si.re.kr/photo/06a07511db22000), [Gangnam's April 2021 Yeoksam night archive](https://www.gangnam.go.kr/board/photoarchives/6336/view.do?mid=ID01_031201), [Gangnam's July 27, 2024 drone views](https://www.gangnam.go.kr/board/photo_archive/1794/view.do?mid=ID01_0414), and [Centerfield's architect project photographs (2021)](https://www.jma.co.jp/en/works/center-field/). GT's geometry reference is [Convex Architects](https://convexarchitecten.nl/projecten/kantoren/gt-tower-east); height reference: [Council on Vertical Urbanism](https://www.skyscrapercenter.com/seoul/seocho-garak-tower-east/10696).

Teheran-ro and Nonhyeon-ro are schematic avenues aligned through the snapshot's Yeoksam intersection, with approximate widths, lane markings, crosswalks, and trees. These are authored scenery, not a downloaded road survey. Neighborhood facades mix ribbon windows, masonry and brick colors, with green/gray roof surfaces and small rooftop equipment. **The original JSON and source footprints remain unchanged.** Following approval for an artistic reconstruction, the runtime now estimates heights for 15 m entries: taller offices follow Teheran-ro, medium buildings follow Nonhyeon-ro, and side streets remain predominantly low-rise. Footprint area and thickness constrain the height; a coordinate-based seed keeps the composition stable across reloads. Estimated towers have flat, single-setback or double-setback crowns and three facade styles. This is art direction, not recovered height data. The older snapshot lacks per-building height provenance, so a 15 m entry may also be a genuinely mapped 15 m building; these entries are all candidates unless a future record explicitly supplies a non-default `heightSource`. Other supplied heights and the five landmark heights remain intact.

The UI labels the result **“Artistic skyline · estimated heights”**. Before runtime landmark replacement/office clearance, the profile produces 77 estimated buildings at least 90 m high, 17 total buildings at least 150 m, and 1,380 below 40 m. The real map coverage remains 1.2 km square. Beyond it, 2,192 lightweight, deterministic scenic building meshes fill all four directions out to about 2.4 km, with illustrative hills at 2.85–3.65 km. These are explicitly artistic background geometry, not additional OSM records or claims about real building locations. They avoid the mapped center and landmark locations. The background reuses the six neighborhood material batches; the hills share the scenery batch.

Choose **Customize → Seoul → View Seoul skyline** to look northeast toward GFC and Centerfield. Fog spans 650–3,800 m with a 4,200 m camera far plane. The main avenues continue into the background, with detailed markings and trees limited to the nearer 900 m. Six neighborhood batches, one landmark batch, one scenery batch, three street layers and the office produce twelve city meshes. Pavement, asphalt and paint are flat surfaces with distinct polygon depth offsets, preventing z-fighting at rooftop distances. Geometry is 70,440 triangles / 8.84 MiB for the eleven skyline batches (plus the unchanged office tower), versus the previous 25,204 triangles / 2.3 MiB; Draw-call count and geometry cost both matter. Browser FPS, mobile and VR have not been benchmarked for this revision. Validation: 40 Node tests pass, including Gangnam landmark replacement, finite geometry, preservation of non-default heights and source data, deterministic artistic profiles, office clearance, geometry budgets, atmosphere restoration, separated street depth layers, background coverage in every quadrant, source-area clearance and upward-facing terrain. Browser checked daytime and night facades, the skyline camera, switching to Generic and back, and front/rear rooftop views of the extended background.

## San Francisco landmark reconstructions

SF adds three hand-modeled, stylized buildings: Salesforce Tower (326.1 m), Transamerica Pyramid (260 m), and 181 Fremont (250.1 m to the tip). Their curved crown, pyramid/spire, and diagonal frame use original geometry and canvas facade drawings. These are visual interpretations, not scans or survey-accurate models; no Google/VWorld imagery, mesh data, API key, or streaming service is used.

The fictional office viewpoint is at 37.7843, -122.3995, roughly 630 m southwest of the baked center. All SF footprints are translated together into that coordinate frame; building landmark positions and heights are not compressed. The two existing landmark footprints are replaced at runtime, while Salesforce fills the original bake's office clearance. The runtime does not alter source footprints. Footprints within 25 m of the new office are omitted. The SF snapshot now covers all four sides of the office, extending roughly 1.6–2.8 km from this offset viewpoint.

| Landmark | Latitude, longitude | Reference |
| --- | --- | --- |
| Salesforce Tower | 37.7897, -122.3972 | [Building facts](https://salesforcetower.com/about/), [crown designer](https://front.global/project/salesforce-tower-crown-illumination/) |
| Transamerica Pyramid | 37.795169, -122.402602 | [Building site](https://transamericapyramid.com/transamerica-pyramid); center/height from baked OSM footprint |
| 181 Fremont | 37.789788, -122.395356 | [Council on Vertical Urbanism](https://www.skyscrapercenter.com/building/181-fremont/664); center from baked OSM footprint |

Choose **Customize → San Francisco → View SF skyline** for a wider rooftop camera angle. The 3D button restores the office camera. SF uses fog from 800–6,000 m and a 7,000 m camera far plane; switching cities restores the shorter range. Both facade lights and structural trim follow the selected office theme.

**View Golden Gate** turns northwest toward a handmade suspension bridge with two open steel towers, curved main cables, suspenders, deck trusses, and orange paint. It retains the bearing of the approximate bridge center (37.8199, -122.4783), but is brought to 3,600 m from the fictional office, beyond the enlarged city sample, with a 1,280 m main span. The towers use 227 m height, with simplified decorative caps. Continuous water, a shaped peninsula and three-dimensional hill surfaces replace the rectangular water patch and flat shore cards. These are illustrative scenery, not surveyed coastline/terrain data. This is deliberately a scenic reconstruction, not the real visibility or scale from this address. Design references: [Bridge District dimensions](https://www.goldengate.org/bridge/history-research/statistics-data/design-construction-stats/) and [International Orange / Art Deco styling](https://www.goldengate.org/bridge/history-research/bridge-features/color-art-deco-styling/).

The bridge, coastline, water and hills share the structural-trim batch through vertex colors. SF hides the generic ground plane and uses its own land/water geometry in that batch: six surrounding-building batches, two landmark/backdrop batches, and the office tower, for nine city meshes. Switching cities disposes all SF geometry and restores the generic ground.

`npm test`: 35 passed. Tests execute the geometry with three.js r128, checking finite positions/normals/UVs, landmark heights, footprint replacement, source preservation, NW bridge placement, upward terrain faces, mapped buildings in all four quadrants, and the batch limit. Browser checked the bridge-facing view, hills beyond the span, and a steep camera rotation over the formerly empty side. The expanded JSON is 2.28 MB, with more geometry to build and render despite the fixed batch count; mobile/VR performance has not been benchmarked for this larger snapshot. The measurements below predate the expanded SF data and handmade scenery.

## Baked snapshots

| City | Buildings | JSON bytes | Explicit height | Levels fallback | Default 15 m | OSM snapshot (UTC) |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| San Francisco | 11,054 | 2,282,586 | 7,594 (68.7%) | 431 | 3,029 | 2026-09-28 13:44:36 |
| Gangnam | 1,643 | 147,090 | 235 (14.3%) | 18 | 1,390 | 2026-09-28 12:01:57 |
| Milan | 4,176 | 976,909 | 121 (2.9%) | 1,901 | 2,154 | 2026-12-02 03:11:50 |

Gangnam is missing useful height data for 84.6% of its footprints, so most buildings use 15 m. VWorld or another height source could improve this later. San Francisco was refreshed from Overpass for the expanded area; timestamps above are the source data dates.

## Verification (2026-09-28)

Chromium, three.js r128, 1440 × 1000, fixed initial office camera, no agents, daylight. Measurements use `renderer.info.render.calls`. “Before” renders each generated building separately in a diagnostic version; “after” uses the shipped material batches. Generic generation is seeded for reproducibility. City-only totals include the ground, office tower, rooftop details, and Gangnam landmark; frustum culling is disabled for those totals to measure the entire city. Full-frame counts use normal culling and include the office and its shadow passes.

| City | Entire city before → after | Full frame before → after |
| --- | ---: | ---: |
| Generic | 494 → 9 | 1,100 → 1,017 |
| San Francisco | 624 → 8 | 1,102 → 1,016 |
| Gangnam | 1,646 → 9 | 1,151 → 1,016 |

The original unchanged app measured 1,124 full-frame calls, 92 visible city calls, and 494 city calls without culling with the same seeded skyline. Full-frame counts vary with procedural office details, camera, and agents; the material batch limits do not.

Verified first-run selection, saved reload, Customize switching, lazy city requests, failed requests without saving, rapid switching, night emission, flat roof UVs, geometry disposal across repeated switches, and light/dark layouts at 320/390 px. `npm test`: 30 passed. Desktop Rust tests: 31 passed. The Node server serves city files as `application/json`; the desktop server's existing `mime_guess` mapping does too. The packaged macOS UI and VR were not exercised.
