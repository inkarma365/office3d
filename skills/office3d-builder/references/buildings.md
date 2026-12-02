# Buildings (immobili)

A catalogue building is a building of the catalogue of spaces to rent. The lobby and each client office list it in the **Spazi** tab (`web/js/catalog.js`); the demo office has no such tab. When its id is a building of the 3D city, a click on that building opens its card, and the card marks the building in yellow.

## 1. What a building is

The server stores a building in the `buildings` table: `id`, `city`, `name`, `address`, `floors` (`server/schema.js`, step 1). The rules are in `server/catalog.js`, `createBuilding()` and `updateBuilding()`:

| Field | Rule (server/catalog.js) | Meaning |
|---|---|---|
| `id` | `BUILDING_ID = /^[a-z0-9]+:[A-Za-z0-9_-]{1,40}$/`; unique; cannot change | The OpenStreetMap id of the building in the Milan tiles: `osm:w<way id>` or `osm:r<relation id>`. |
| `city` | `/^[a-z]{2,30}$/`; set only at creation | `milan`. The lobby asks only for `milan` (`web/js/catalog.js`, `catLoad()`: `/api/catalog?city=milan`). |
| `name` | text, 1 to 80 characters after trim, no control characters | The name in the card. Visitors read it: plain Italian. |
| `address` | text, 1 to 120 characters, no control characters | The address in the card. Use the real one (see 2). |
| `floors` | whole number, 1 to 200 | Floor count. A unit floor goes from 0 to `floors - 1`. Use the count the city draws: `cityBuildings.info(id).levels`, that is `max(1, round(h / 3.2))` (`scripts/demo-street.mjs`, `FLOOR_M`). |

Other limits: at most 200 buildings and 2000 units (`MAX_BUILDINGS`, `MAX_UNITS`). A building with units cannot be deleted (409). `floors` cannot go below the top floor of a unit (400, "Il piano non è compreso nell’edificio.", trigger `buildings_floors_upd`).

The server accepts any id with the right shape, for example `demo:x1`. Such a building shows in the list, but no building of the city matches it: no click, no highlight. Use a real tile id.

## 2. Find the id of a building

Only the buildings of the Milan **pilot tiles** have an id. The pilot is the rectangle x −300…300 m, z −400…600 m around Piazza del Duomo (`MILAN_TILES` in `scripts/bake-city.mjs`). The whole-city file `web/cities/milan.json` has no ids: a building outside the pilot cannot be linked today (see 5).

Three ways, from the easiest:

1. **From the street.** `web/cities/milan/manifest.json` has `streets[]`. Each street has `buildings: [{ id, side, order, numbers }]`, in order from the Duomo end. `numbers` are the real house numbers ("20", "30-32"); an empty list means that OpenStreetMap has no number for it. The tile record of each street building has `a`, the address ("Via Torino 20", or "Via Torino" alone). Source: `bakeStreet()` in `scripts/bake-city.mjs`.
2. **From the tile files.** `web/cities/milan/tile-<col>-<row>.json` has `buildings: [{ id, h, heightSource, c, rings, a? }]`. `c` is the centroid in metres east (x) and south (z) of the Duomo. Example: find a number on Via Torino:
   ```bash
   node -e "for (const f of require('fs').readdirSync('web/cities/milan').filter(f => f.startsWith('tile-'))) for (const b of require('./web/cities/milan/' + f).buildings) if (b.a) console.log(b.id, b.a, Math.round(b.h) + ' m', f)"
   ```
3. **From the page** (Milan, tiles on: the default). In the browser console of the office (not on the owner's PC: see `verify.md`):
   - `cityBuildings.at(clientX, clientY)`: the id under a screen point.
   - `cityBuildings.info(id)`: `{ id, h, heightSource, levels, center, tile, address, street }`.
   - `cityBuildings.street('via-torino')`: `{ id, name, line, buildings }`, ids from the Duomo end.
   - `cityBuildings.ids()`: the ids loaded so far.
   The API is documented at the end of `web/js/skyline-tiles.js`.

`scripts/streets-milan.json` is the OpenStreetMap snapshot of the street (ways and address nodes). It has no building ids. It is the source of the addresses only.

## 3. Add a building: choose the way

| Situation | Way |
|---|---|
| A live office (local test server or https://office.inkarma.it) needs a building now | A. Admin API, or the helper `scripts/listing.mjs push` |
| The demo listing in the repository must show more or other buildings | B. `scripts/demo-street.mjs` and `server/demo-catalog.json` |
| The building is outside the pilot, or the street is not baked | C. The bake. Ask the owner first. |

### A. Admin API (live office)

All admin routes need `Authorization: Bearer <ADMIN_TOKEN>` (`server/server.js`, the `/api/admin/catalog/` block). If the server has no `ADMIN_TOKEN`, every admin route answers 403. Errors are `{ "error": "<Italian text>" }`: 400 bad data, 401/403 token, 404 not found, 409 conflict.

| Method and path | Body |
|---|---|
| `POST /api/admin/catalog/buildings` | `{ "id", "city", "name", "address", "floors" }`, all required, no other field. 201 with the row. |
| `PUT /api/admin/catalog/buildings/<id>` | any of `{ "name", "address", "floors" }`. `id` and `city` do not change. |
| `DELETE /api/admin/catalog/buildings/<id>` | none. 409 if it still has units. |

The `<id>` in the path can be `osm:w123` or `osm%3Aw123`: the server decodes it.

The easy way is the helper. Write a listing file (format in 3B), then:

```bash
node skills/office3d-builder/scripts/listing.mjs check my-listing.json
node skills/office3d-builder/scripts/listing.mjs push my-listing.json --url <base> --dry-run
# ADMIN_TOKEN must already be in the environment (see verify.md, "Secrets").
node skills/office3d-builder/scripts/listing.mjs push my-listing.json --url <base>
```

`push` skips a building or unit that already exists (same id; same label in the building) and says so. It never changes an existing one: use `PUT` for that. It stops at the first error with the server's message.

### B. Demo listing (`server/demo-catalog.json`)

- `server/main.js` calls `seedDemo(db.raw, cfg.catalogDemoSeed)`. It loads the file **only** when `CATALOG_DEMO_SEED=1` **and** the catalogue has no building and no unit (`server/catalog.js`, `seedDemo()`). On a catalogue with data it does nothing. It is all or nothing: one error and nothing loads.
- The format (checked by `readDemo()`):
  ```json
  { "city": "milan", "buildings": [
    { "id": "osm:w501465867", "name": "Via Torino 20", "address": "Via Torino 20", "floors": 8, "units": [
      { "floor": 0, "code": "N1", "kind": "negozio", "sqm": 185, "status": "libero", "tenant": null, "robot": null, "rentKarma": null }
    ] } ] }
  ```
  Unit keys: `floor`, `code` (the label), `kind`, `sqm` (area), `status`, `tenant`, `robot`, `rentKarma` (null: computed), `priceCents` (optional). `tenant` and `robot` are set only, and always, for `affittato`. No other key is allowed, at any level.
- **Do not edit `server/demo-catalog.json` by hand.** `scripts/demo-street.mjs` writes it, and `scripts/demo-street.test.mjs` fails unless the file is the script output byte for byte. To change the demo, change the script or its input (the street in the manifest), then run `node scripts/demo-street.mjs`.
- What the script does (`demoStreet()` in `scripts/demo-street.mjs`). Today the file has 18 buildings and 90 units (60 `libero`, 8 `riservato`, 22 `affittato`).
  - It takes the buildings of one street of the manifest (`via-torino`), in street order from the Duomo. `floors = max(1, round(h / 3.2))` (`FLOOR_M`). `address` is the tile `a`.
  - `name` is the address when the number is known, else a place among the numbered neighbours ("Via Torino, tra il 20 e il 22", "Via Torino, accanto al 21"). It never guesses a number. When two names are the same, it adds ", primo palazzo dal Duomo", ", secondo …" in street order. It throws an error if two names are still the same.
  - A footprint under 40 m² (`KIOSK_M2`, a kiosk) gets `floors: 1` and one shop only, even when the city draws it taller. Today only `osm:w166623702` is such a kiosk.
  - The units of one floor never cover more than the footprint: a unit area is rounded down to 5 m² (`round5`), minimum 5.
  - At least 10 free units must cost 2000 Karma or less (`MIN_AFFORDABLE`, `WELCOME_KARMA`), so a new office can rent one with the welcome grant. Else the script throws an error.
  - Units, areas, states, tenants and robots are invented, from a generator seeded by the building id (no `Math.random`). Tenants are a trade and a surname, never a real brand.
  - `node scripts/demo-street.mjs` writes the file and prints its totals, for example "18 buildings, 90 units: 60 libero, 8 riservato, 22 affittato; N free units cost 2000 Karma or less". Put these numbers in the commit message. Then run `node --test scripts/demo-street.test.mjs`.
- To see the demo locally: an empty database, `CATALOG_DEMO_SEED=1`, then `npm start`. A database with old data keeps its data.

### C. A building the city does not draw yet (the bake)

`scripts/bake-city.mjs` makes the city files from OpenStreetMap. `web/cities/README.md` explains each file.

- `node scripts/bake-city.mjs --streets` adds the streets of `MILAN_STREETS` to the committed tiles, from `scripts/streets-milan.json`. It fetches nothing and moves no footprint. It writes `streets` in the manifest and `a` in the tile records.
- `node scripts/bake-city.mjs --streets --refresh` first asks Overpass again for the street snapshot (one request, network).
- `node scripts/bake-city.mjs milan` fetches all of Milan again from Overpass and rewrites `milan.json`, the tiles and the manifest. Heights, ids and counts can change. `--save-raw <file>` keeps the answer and `--raw <file>` bakes it again offline, byte for byte.

**A new street** (for example Via Dante) needs code changes, not only data:
1. Add `{ id, name, width, frontage }` to `MILAN_STREETS` in `scripts/bake-city.mjs`.
2. Change `STREETS_QUERY`: today it names "Via Torino" only. The new query must also fetch the ways and address nodes of the new street.
3. Run `node scripts/bake-city.mjs --streets --refresh` (network), then `node scripts/bake-city.mjs --streets`.
4. The street must lie in the pilot rectangle. `streetLine()` keeps only the first run of the line inside it.
5. Expect test changes: `scripts/streets.test.mjs` checks the exact Via Torino buildings and a manifest under 4,500 bytes; `scripts/city-tiles.test.mjs` checks tile counts and bytes.
6. The page draws every valid street of the manifest (`drawStreets()` in `web/js/skyline-tiles.js`). The view button is only for Via Torino: `#milan-street` in `web/index.html` and `viewMilanStreet('via-torino')` in `web/js/skyline-cities.js`. A second button is new UI.
7. `scripts/demo-street.mjs` lists one street (`demoStreet(manifest, tiles, streetId)`, `main()` uses the default). Listing two streets is a script change.
8. Record a new perf baseline if the counts change (see `furniture.md`, "Performance").

## 4. How the page links city and catalogue

- `web/js/ui.js`, `cityPick()`: a click on the lobby or a client office (not the demo) that hits nothing else calls `cityBuildings.at(x, y)` once, then `catalogPick(id)`.
- `web/js/catalog.js`, `catalogPick()`: if the id is in the catalogue, `openCatalogBuilding(id)` opens the panel on its card. If not, nothing opens. Before the list is in, it loads the list first.
- `catSetOpen(id)` calls `cityBuildings.highlight(id)`: a yellow see-through shell. Closing the tab clears it (`catalogSync()`). A highlight asked before the tile is in is drawn when the tile arrives.
- `catMarkSync()` calls `cityBuildings.mark(ids)` with every listed building that has a `libero` unit, while the tab is seen (else `[]`). The marks are a fainter green shell, all in one mesh (one draw call). The yellow highlight wins on the same building. `cityBuildings.marked()` reads the list back.
- **Personalizza → Milano → Guarda Via Torino** (`#milan-street`, `viewMilanStreet()`) looks down the street. The button is hidden without the tiles (`?tiles=0`).
- Browser tests: `tests/catalog.spec.mjs` (list, Nina, click on a building), `tests/karma.spec.mjs` (rent from the page), `tests/street.spec.mjs` (marks, retry keys, cancel and 409 answers), `tests/city-tiles.spec.mjs`.

## 5. Not possible today

Say these plainly. Do not invent a procedure.

- A catalogue building outside the Milan pilot rectangle cannot be clicked or highlighted: those buildings have no id. Enlarging the pilot means a new full bake (`MILAN_TILES.bounds`) and new test numbers. Ask the owner.
- Catalogue buildings in another city (Gangnam, San Francisco): the server stores them, but the lobby asks only for `milan`, and only Milan has tiles (`TILED_CITIES` in `web/js/skyline-tiles.js`).
- A building that OpenStreetMap does not have: there is no way to draw a new footprint.
- The admin API has no list route for buildings. Read them with the public `GET /api/catalog?city=milan`.
- The unit card shows only the Karma rent ("320 Karma ogni 30 giorni", `catPrice()` in `web/js/catalog.js`). `priceCents` (euros) is stored but no screen shows it.
