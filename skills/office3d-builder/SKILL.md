---
name: office3d-builder
description: Add to Office3D (office.inkarma.it, the 3D office of inKarma in Milan) new buildings, new spaces to rent and new furniture, from start to a verified finish. Use it for requests such as "aggiungi un immobile", "nuovo edificio", "nuova via", "spazio in affitto", "nuova unità", "negozio o ufficio da affittare", "listino", "catalogo degli spazi", "affitto in Karma", "affitta un'unità", "Via Torino", "nuovo arredo", "nuovo mobile", "add a building", "rental unit", "catalogue listing", "Karma rent", "lease", "add furniture", "new piece of furniture in the office". Covers the admin and office APIs, the demo listing, the city bake, the 3D furniture code, the tests and the CI checks.
---

# Office3D builder

Office3D is a Node server (`server/`) and a three.js page (`web/`). The lobby shows Milan, a catalogue of spaces to rent in real buildings (tab **Spazi**), and an office floor with robot agents. A client office also rents those spaces for Karma from the same tab. This skill tells you how to add three things. Each job ends only when the checks in "Verify" pass.

Read `AGENTS.md` in the repository before you change anything. Its rules win over this file.

## Where the repository is

- On the owner's PC: `C:\Users\echo\Desktop\projects\office3d` (branch `main`). Public copy: https://github.com/inkarma365/office3d.
- Do not work on `main`. Make a branch from `main` in your own worktree: `feat/<short-name>`, `fix/<short-name>` or `docs/<short-name>`.
- If you are not inside the repository, go there first. Every path in this skill is relative to the repository root, except the paths that start with `skills/office3d-builder/`: those are also this skill's own folder.
- Push only the branch you made, by name. Never push other local branches: some hold old history that must stay private.

## What do you want to add?

| You want to… | Read | Main files |
|---|---|---|
| Put a real Milan building in the catalogue of a live or local server | `references/buildings.md` 1–3A | `server/catalog.js`, admin API, `scripts/listing.mjs` (this skill) |
| Find the id or address of a building | `references/buildings.md` 2 | `web/cities/milan/manifest.json`, `tile-*.json`, `cityBuildings` |
| Change the demo listing (Via Torino) | `references/buildings.md` 3B | `scripts/demo-street.mjs` → `server/demo-catalog.json` |
| Draw a building or street that the city does not have | `references/buildings.md` 3C and 5 | `scripts/bake-city.mjs`, `scripts/streets-milan.json` |
| Add units (shops, offices) to a building | `references/rentals.md` 1–3 | `server/catalog.js` |
| Rent a unit for an office, cancel, end a lease (API) | `references/rentals.md` 4, 6 | `server/karma.js`, `server/server.js` |
| Tell a person where to click to rent or cancel | `references/rentals.md` 5 | `web/js/catalog.js` (tab **Spazi**) |
| Add a piece of furniture, or a place where robots sit | `references/furniture.md` | `web/js/furniture.js`, `core.js`, `batch.js`, `world.js` |
| Run a local server, push for CI, deploy | `references/verify.md` | `scripts/deploy.sh` |

## Hard rules

1. **Never invent a tenant name.** The tenant name of a rented unit is public. Ask the person who rents. Do not use the office or company name unless they say so (`server/karma.js`, I11).
2. **Never print or store a token.** `ADMIN_TOKEN`, the office token and the visitor key come from environment variables only. Not in a command argument, a file, a test, a commit or a log. Do not open `.env`, `.secrets/` or `data/`.
3. **Use real ids.** A catalogue building id is an OpenStreetMap id of the Milan pilot tiles (`osm:w…` or `osm:r…`). Find it; never guess it. Never guess a house number either.
4. **Do not edit `server/demo-catalog.json` by hand.** It is the output of `scripts/demo-street.mjs`, and a test compares them byte for byte.
5. **The demo seed fills only an empty catalogue** (`seedDemo()`, `CATALOG_DEMO_SEED=1`). To add to a catalogue with data, use the admin API or `scripts/listing.mjs push`.
6. **Send the price you saw.** A rent request carries `rentKarma` from the catalogue. Use one `idempotencyKey` per set of details; reuse it only to retry the same request.
7. **One global scope in `web/js/`.** Grep a new top-level name before you add it: `grep -rnw '<name>' web/js`.
8. **Shared materials, few draw calls.** Use `mats.*`. Call `keepLive()` only on what code moves, hides, re-materials or raycasts. The perf guard allows 10% growth.
9. **Italian, plain, for visitors.** Every word on screen. English, Simplified Technical English, for code comments and agent docs.
10. **No browser and no Docker on the owner's PC.** Browser tests run only on GitHub Actions.
11. **No new dependency** without the owner's agreement. Touch the live office (https://office.inkarma.it) only when the owner asks.
12. **Say what is not possible.** `references/buildings.md` 5 lists the limits. Do not invent a way around them; tell the owner.

## The helper: `scripts/listing.mjs`

Run it from the repository (it uses the repository's `server/catalog.js`, so its rules are the server's rules):

```bash
node skills/office3d-builder/scripts/listing.mjs check <file>
node skills/office3d-builder/scripts/listing.mjs push <file> --url <base> --dry-run
node skills/office3d-builder/scripts/listing.mjs push <file> --url <base>     # needs ADMIN_TOKEN in the environment
```

- The file has the format of `server/demo-catalog.json` (see `references/buildings.md` 3B).
- `check` loads the whole file into an empty in-memory database with the server's code. Outside the repository it stops and checks nothing (exit 2); use `--repo <dir>`.
- `push` creates buildings, then units, then sets `riservato` or `affittato`. It skips what exists (same building id; same unit label in that building) and says so. It never changes an existing item. It stops at the first error with the server's message. Two runs give the same result.
- `--dry-run` prints each request with its body. It only reads the public catalogue (to show what it would skip), changes nothing and needs no token.

If the skill folder is not inside the repository, call the script by its full path and pass `--repo <repository dir>`.

## Steps for each job

**A building.** Find the id (`buildings.md` 2). Read its height from the tile (`h`) and set `floors = max(1, round(h / 3.2))`. Use the real address (tile `a`) or a plain Italian place. Write a listing file in a temp folder (format: `buildings.md` 3B). Run the three helper commands above in order: `check`, `push … --dry-run`, `push`. Then `curl -s <base>/api/catalog?city=milan` must list it.

**Units.** Add them to the listing file of their building, or to a new file with that building. `floor` from 0 to `floors - 1`; labels unique in the building; `rentKarma: null` computes the rent. Run the three helper commands above (`check`, `push … --dry-run`, `push`): existing items are skipped.

**A rent.** With `curl` and the routes of `rentals.md` 4: read the wallet, choose a `libero` unit, ask for the tenant name and robot, send the rent with the price and a key, check the answer code (`rentals.md` 4). A person rents from the page: **Spazi** → **Affitta** (`rentals.md` 5). An admin ends a lease with `POST /api/admin/karma/leases/<id>/end`.

**Furniture.** Follow the recipe in `furniture.md` 4. Check it against the armchair example in `furniture.md` 3.

## Verify (all must pass)

1. `npm test` (Node only). It also runs the helper's test, `skills/office3d-builder/scripts/listing.test.mjs`.
2. A demo listing change: `node scripts/demo-street.mjs` prints the totals; put them in the commit message.
3. Catalogue or Karma work: the steps on a local server (`verify.md` 3), then `GET /api/admin/karma/audit` gives `{"problems":[]}`.
4. A new or changed test for the change: server logic in `server/*.test.js`, scene and scripts in `scripts/*.test.mjs`, the page in `tests/*.spec.mjs`.
5. If a person can now see or do something new, update the platform guide as AGENTS.md says (`docs/piattaforma.html`: the voce, a `novita` entry at the top, `aggiornato`). `npm test` checks it.
6. Commit in the AGENTS.md style. Push your one named branch with `bash /c/Users/echo/Desktop/projects/gh-push.sh "<worktree dir>" <branch>` (a plain `git push` answers 403).
7. `gh run watch <run id> --repo inkarma365/office3d --exit-status`: the unit and the browser jobs are green, including `tests/perf.spec.mjs`.
8. Report what you ran, what passed, and what you did not test. Deploy (`scripts/deploy.sh`) only when the owner asks.
