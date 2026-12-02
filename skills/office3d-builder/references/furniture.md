# Furniture (arredi)

The office is one furnished floor, built once at page load. Every other floor of the tower is a glass shell (`web/js/floors.js`, comment above `FLOOR_H`). So a new piece of furniture appears on every floor, and it costs its draw calls once.

## 1. Where things are

| File | What it holds for furniture |
|---|---|
| `web/js/core.js` | `M()` (a material), `mats` (the shared materials), `box()`, `cyl()`, `part()`, `grp()`, `slot()`, `yawOf()`, `rand()`, `pick()`, `PLACE` (Italian names of spot types), `LOUNGE_WORK`, `LIGHT_UNITS` |
| `web/js/batch.js` | `interior` (the group of the furnished floor), `keepLive()`, `bakeStatic()` |
| `web/js/world.js` | `block()` (marks the walking grid), `spot()` and `SPOTS` (places a robot can use), `roofSpot()` and `ROOF_SPOTS` (the roof), the party and the roof |
| `web/js/furniture.js` | The builders (`sofa`, `armchair`, `taskChair`, `workbench`, `booth`, `plantBig`…) and the zones, as `/* ---------- zone: name ---------- */` blocks |
| `web/js/floors.js` | `cloneSpots()`: each floor gets its own copy of `SPOTS` (who sits where); the meshes are shared. `extraPlants` (theme greenhouse) |
| `web/js/motion.js`, `web/js/live.js`, `web/js/watchdogs.js` | Which spot types the robots choose (`IDLE_TYPES`, `LOUNGE_WORK`, `BREAK_SPOTS`, `SPARE_SEATS`) |
| `web/js/boot.js` | `bakeStatic` on `[interior, shell, building]`, once, before the first frame |

There is no furniture list in the "Personalizza" panel. `slot(name, g)` only names a group at its call site: nothing reads the name (`web/js/core.js`). Do not build a panel for it unless the owner asks.

## 2. The rules

1. **One global scope.** All scripts of `web/js/` share it (AGENTS.md, rule 1). Before you add a top-level `const`, `let` or `function`, run `grep -rnw '<name>' web/js`. Prefer a `{ … }` block for a zone, like the existing zones: its names stay local. `scripts/globals.test.mjs` fails on a duplicate.
2. **Script order.** `furniture.js` loads after `core.js`, `batch.js`, `world.js`, `party.js`, the `skyline*.js` files and before `floors.js`. Use only what an earlier script declares. Do not add a script tag without `defer`. `scripts/load-order.test.mjs` checks this.
3. **Build at load time, into `interior`.** `box()`, `cyl()` and `grp()` add to `interior` by default. Build before `floors.js` runs `makeFloor()`: `cloneSpots()` copies `SPOTS` then, so a spot added later is on no floor.
4. **Shared materials.** Use `mats.<name>` from `web/js/core.js`. A theme change re-colours them (`applyScene`), and the bake joins meshes by material. A new material is a new draw call (and a shadow draw call): add one only when no shared material fits, and define it once at top level or in the zone block, never inside a loop. See `hoopMats` in `furniture.js`.
5. **Geometry.** `box()` and `cyl()` make a new geometry per call. That is fine for static pieces: `bakeStatic` joins them and frees the copies. For a live piece (rule 6) or a repeated custom shape, make the geometry once and reuse it. Use few segments: `cyl()` takes `seg` as the last argument (20 by default; small parts use 6 to 12).
6. **`keepLive(o)`** marks an object that code moves, hides, shows, re-materials or raycasts after load. `bakeStatic` never joins it into anything outside it (`web/js/batch.js`, the header). Examples: `taskChair()` (turns with the sitter), `lift.l` and `lift.r` (doors slide), `term.mesh` (clicked), the hoop `ball` and `net`. A static piece needs nothing.
7. **The bake skips** meshes with `depthWrite: false` (glass, `mats.glass`), a `renderOrder`, an array of materials, children, or `visible = false`. Each such mesh stays one draw call. Keep them few.
8. **Shadows.** `box()` casts a shadow unless its last argument is `false`; `cyl()` always casts. Turn shadows off on flat and thin things (rugs, floor tiles, screens): `const rg = box(…, interior, false); rg.castShadow = false;` like the lounge rug. Each caster material adds a shadow draw call.
9. **Lights.** A `THREE.PointLight` costs every lit material on every frame. Add one only if the owner asks. Multiply intensity by `LIGHT_UNITS` and push it to `lamps` (see `pendant()`).
10. **The walking grid.** Call `block(x, z, w, d, pad)` with the footprint, so robots walk around the piece. The grid covers x −14…14, z −9…9 (`NAV` in `web/js/world.js`).
11. **Text on screen.** Any word a visitor reads (a sign, a `PLACE` name, an activity) is plain Italian.

## 3. Worked example: the armchair

`armchair()` in `web/js/furniture.js`:

```js
function armchair(x, z, f) {
  const g = grp(x, z, yawOf(f));                               // a group at (x, z), turned to face f
  box(.78, .12, .74, mats.leather, 0, .38, .02, g);            // seat: shared material, local coordinates
  const back = box(.78, .72, .12, mats.leather, 0, .72, -.34, g); back.rotation.x = -.22;
  [-.42, .42].forEach(ax => box(.08, .2, .68, mats.leather, ax, .52, 0, g));   // arms
  box(.84, .05, .78, mats.black, 0, .3, 0, g);
  [[-.35, -.3], [.35, -.3], [-.35, .3], [.35, .3]].forEach(([a, b]) => box(.04, .28, .04, mats.black, a, .14, b, g));
  slot('armchair', g);
  block(x, z, .9, .9, .15);                                    // robots walk around it
}
```

Placed in the lounge zone, with its spots:

```js
armchair(7.6, 3.9, [1, 0]); armchair(7.6, 6.4, [1, 0]);
const armrest = { y: .62, x: -.42 };   // a cup goes on the left armrest
spot('armchair', 7.62, 3.9, [1, 0], { y: .2, from: 'front', laptop: true, rest: armrest });
```

What makes it cheap: two shared materials (`mats.leather`, `mats.black`), no `keepLive`, so `bakeStatic` joins all its boxes into the existing leather and black meshes. It adds triangles, not draw calls.

What makes it usable: the `spot()`. Fields (`web/js/world.js`, above `spot()`; `web/js/motion.js`):
- `type`: a key of `PLACE`. The robots look for spots by type: `LOUNGE_WORK = ['sofa','armchair','hightable','stool','booth']` (work away from the desk), `IDLE_TYPES = ['coffee','hoops','arcade','beanbag','pouf','sofa']` (breaks), `SPARE_SEATS` in `watchdogs.js`, `'meeting'` for plans, `'library'` for reading.
- `x`, `z`: where the robot stands or sits. `face`: the direction it looks, `[dx, dz]`.
- `y`: the seat height. `y > 0` means it sits, at `y + .29` for the pelvis (`motion.js`, `seated`). `0` means it stands.
- `from`: `'back'` (default), `'front'` or `null`: the side it walks in from. `ax`, `az` set the approach point by hand.
- `laptop: true` lets it work there. `table: { y, d }` puts the laptop on a table instead of the lap. `rest: { y, x }` is where a cup goes.
- A spot with `chair` (a `keepLive` group) turns the chair with the sitter.

## 4. Recipe: a new piece

1. Decide where it goes. Read the zone blocks in `web/js/furniture.js`. Check the free floor area with the `block()` calls near it. Keep the skyline view free: the library shelving is low for that reason.
2. Check the names: `grep -rnw 'myPiece' web/js` must find nothing.
3. Write a builder function near the similar builders, or a `{ … }` block in the zone. Use `grp()` for a piece with a rotation, local coordinates inside it, and `mats.*`.
4. Call `block()` with its footprint.
5. If a robot should use it, add `spot()` calls with an existing type. A new type needs: a `PLACE` entry in `web/js/core.js` (Italian), the type in the list that should pick it (`LOUNGE_WORK`, `IDLE_TYPES`, `SPARE_SEATS`), and `IDLE_ACTIVITY` text if it is a break spot. Grep each list name to see who reads it.
6. Use `keepLive()` only for the parts that code changes after load.
7. Turn shadows off for flat or hidden parts.
8. Add a test (see 6).
9. Run `npm test`. Then push the branch and let GitHub Actions run the browser tests and the perf guard (`verify.md`).

## 5. Performance

AGENTS.md, "Browser performance", is a requirement. The guard:

- `tests/perf.spec.mjs` measures the lobby and the demo with 9 robots. It fails if draw calls, shadow draw calls, triangles, geometries or textures grow by more than 10% over `docs/perf-baseline.json` (`LIMIT = 1.10`). Times are never checked.
- `scripts/perf-probe.mjs` (`npm run perf`) makes the baseline. It starts its own server and a Chromium. **It does not run on the owner's PC** (no browser there). A static piece with shared materials usually stays well inside 10%: no new baseline is needed.
- A new baseline is allowed only when the change is heavier on purpose and the owner agrees after seeing the numbers before and after the change. **It cannot be recorded on the owner's PC** (no browser there). The way that exists is the sandbox VM, with the helper `C:\Users\echo\Desktop\projects\sandbox-run.ps1` (PowerShell; it copies the worktree to the VM without `.git`, `.env`, `data/` and `node_modules`). Run it from the worktree. Use one `-Name` per agent and a simple ASCII command in single quotes only:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -Command "& 'C:\Users\echo\Desktop\projects\sandbox-run.ps1' -Sync '<worktree dir>' -Name <name> -Run 'npm ci && PERF_NO_SANDBOX=1 node scripts/perf-probe.mjs'"
  powershell -NoProfile -ExecutionPolicy Bypass -Command "& 'C:\Users\echo\Desktop\projects\sandbox-run.ps1' -Name <name> -Get docs/perf-baseline.json -To '<worktree dir>\docs\perf-baseline.json'"
  ```
  `PERF_NO_SANDBOX=1` is needed because Chromium runs as root on the VM. The full run writes `docs/perf-baseline.json` on the VM; the second call copies it back (`-Get` runs before `-Run`, so it needs its own call). Options of `scripts/perf-probe.mjs` (comments at the top and in `main()`): `PERF_FRAMES` (frames per scene, default 60), `PERF_ONLY=<scene,…>` (a partial run that writes nothing unless `PERF_OUT` is set), `PERF_OUT=<file>` (another output file), `PERF_COMPARE=1` (more console output). For the "before" numbers, sync a worktree at the old commit with another `-Name` and run `-Run 'npm ci && PERF_NO_SANDBOX=1 node scripts/perf-probe.mjs'` there; fetch its `docs/perf-baseline.json` with `-Get … -To '<temp dir>\perf-before.json'` (outside the repository). Never record the baseline with `npm run perf` on the owner's PC. Show both tables to the owner. Commit the new baseline alone, and say the change in counts in the message, like `f3f9867 Record the performance baseline with the Via Torino street` ("One more draw call, 310 more triangles and one more geometry in the city").
- `scripts/batch.test.mjs` (in `npm test`) builds the scene in Node and checks the bake: every triangle kept, live pieces still in the scene, **exactly 22 task chairs** (a new `taskChair` changes this number), materials still in use.
- `tests/batching.spec.mjs` checks the joined building in the browser.

## 6. Tests for furniture

- Shape, bake and live pieces: extend `scripts/batch.test.mjs` (Node, runs in `npm test`). It reads globals by name with `run('<expression>')`; for example `run('lift.l')`.
- Behaviour in the page (a robot sits there, a click works): `tests/*.spec.mjs`, run only on GitHub Actions.
- If the piece changes what is on screen, the browser tests take the screenshots; say in the pull request that you did not see it yourself.
