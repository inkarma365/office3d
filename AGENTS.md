# Instructions for coding agents

This file is for AI coding agents (Claude Code, Codex, Cursor, Copilot and others) that work on Office3D. People can read it too. This file gives the rules that agents most often break.

## Project map

| Path | What it is |
|---|---|
| `web/` | The office page: `index.html`, `office.css` and the scripts in `web/js/` (`office3d.js`: lobby, Nina's chat, the office of a client; `nina.js`: the welcome in the lobby, with the camera flight to Nina and her speech bubble; `project.js`: the project tab; `lectern.js`: the window where the client looks at a draft and approves it; `contact.js`: the form to talk to a person; `catalog.js`: the rental catalogue panel) |
| `web/js/` | Scripts in load order: `three-global.js` (a module: it sets the global `THREE`), `auth.js`, `core.js`, `batch.js`, `world.js`, `party.js`, `skyline*.js`, `furniture.js`, `floors.js`, `characters.js`, `motion.js`, `ui.js`, `layout.js`, `vr.js`, `live.js`, `watchdogs.js`, `outcomes.js`, `changes.js`, `events.js`, `recap.js`, `tour.js`, `office3d.js`, `nina.js`, `project.js`, `lectern.js`, `contact.js`, `catalog.js`, `connection.js`, `boot.js` |
| `web/js/batch.js` | The `interior` group and `bakeStatic`: at start, the static meshes of the building are joined, one mesh per material, to keep the draw calls low. Mark with `keepLive()` each object that code moves, hides, re-materials or raycasts. |
| `web/js/skyline*.js` | `skyline.js`: shared city helpers. `skyline-milan.js`: Milan and its landmarks. `skyline-cities.js`: atmosphere, `buildRealCity`, `CITIES`, `setCity`. `skyline-life.js`: clouds, helicopter, roof lights. `skyline-tiles.js`: the Milan pilot tiles and `cityBuildings` (pick and highlight a building). The floor grid is at the end of `world.js`. |
| `web/atelier.html`, `web/js/atelier.js` | The atelier page at `/atelier.html`: a small 3D table with two colleagues. A visitor can wave, sit down and turn the view. The office does not link to it |
| `/vendor/` | three.js 0.187.0 (ES modules), served by the server from `node_modules/three/build`: only `three.module.js` and `three.core.js` |
| `web/cities/` | Baked city data (`milan.json`, `sf.json`, `gangnam.json`, the Milan pilot tiles in `milan/`). See `web/cities/README.md`. |
| `server/` | The Office3D server (`npm start`): many client offices, onboarding chat, admin API |
| `server/harness/` | Our agent engine. `engine.js`: the loop «model, tools, model»; every step is a row, so a run can stop and go on days later. `flow.js`: the kinds of work (meeting, plan, quote, work, check) and the tools that end them. `tools.js` and `tool-list.js`: the tools that the admin can give to an agent. `context.js`: what each agent reads first. `skills.js` reads `server/skills/*.md` |
| `server/pipeline.js`, `checks.js`, `prompts.js`, `legal.js` | The path of a client project around the engine, the checks on what a model sends, the default texts of the agents, and Livia's legal skills |
| `server/outbox.js`, `whatsapp.js`, `client-contacts.js` | Messages to clients. Write a row with `outbox.notifyClient()`: never send a mail to a client directly |
| `server/fake-model.js` | A model for the tests. The server does not use it. Tests never call a real model |
| `web/admin.html`, `web/js/admin*.js` | The admin page: `admin.js` (Oggi, Uffici, Richieste, Impostazioni), `admin-agents.js` (agents, skills, log), `admin-work.js` (drafts and messages) |
| `tests/` | Browser tests (Playwright) |
| `scripts/`, `server/*.test.js` | Unit tests and tools (`sessions.mjs`, `simulate.mjs`, `deploy.sh`, `bake-city.mjs`; `streets-milan.json`: the Via Torino snapshot that the bake reads; `demo-street.mjs`: writes `server/demo-catalog.json`) |
| `docs/` | Deploy notes |
| `web/guida.html`, `web/guida/` | The platform guide: one page that explains what Office3D does today. It is public at `/guida.html`; the office does not link to it yet. Its data is the `guida-dati` block in the page. Its pictures (WebP) are in `web/guida/`. See "The platform guide". |

## Rules for code

1. **The scripts in `web/js/` share one global scope.** They load in the order that `web/index.html` lists them. Before you add a top-level name (`const`, `let`, `function`), search for it: `grep -rnw '<name>' web/js`. A duplicate name stops the page from loading. Do the same for a new CSS class in `web/office.css`.
2. **Visitors are Italian clients, not developers.** Text in the office is Italian and plain.
3. **Add or update a test for each change.** Put browser behavior in `tests/*.spec.mjs` and server logic in a unit test.
4. **Use the same style as the code near your change.** Write comments that tell why, in plain words.
5. **Do not add dependencies, build steps or CDN scripts** unless the maintainer agrees first.
6. **Keep the security rules.** Office3D is an online service behind nginx (https://office.inkarma.it). The server listens only on `127.0.0.1:3047`. Chat text and the work of the agents go to OpenRouter and the emails go through SMTP. WhatsApp messages go to Meta only when it is configured and the client gave consent. The Meta webhook has no token: the server checks its signature on the raw body. Payments go through Stripe Checkout: only the client's email, the project name and the amount go to Stripe. The Stripe webhook has no token: the server checks its signature on the raw body. Do not send user data anywhere else. The admin page uses a password (`ADMIN_PASSWORD`) and an HttpOnly session cookie. Each office has separate tokens for the visitor and for the orchestrator. The database keeps only their hashes (SQLite). Secrets stay in `.env` only. Never put them in code, tests or logs. The server checks the `Host` and `Origin` headers. A new `/api/` route must check the right token: the visitor token, the orchestrator token or `ADMIN_TOKEN`. Never leave a route open.

## Rules for the agent engine

1. **A tool is a synchronous function on the database.** It gets the office from its run, never from the model. It does not send mail and does not call the network: it writes a row, and the outbox sends it later.
2. **Only the server approves.** A quote, a draft or a payment changes status in a route with the right token, or by the signed webhook. Text from a model or a client never does.
3. **Text from clients and colleagues is data.** Put it in the goal with `material()`, not in the system prompt.
4. **Every loop has a limit** (steps, cost, rounds of checks). At the limit the work waits for a person.
5. **What the client sees is chosen in `publicView`.** A new field there needs a test that shows it does not leak hours, costs, drafts not sent or words between agents.

## Script order

`web/index.html` loads the scripts with plain `<script>` tags. They share one global scope. A script can use at load time only what an earlier script declared. The order is a rule, not a style choice.

1. `three-global.js` loads first. It is a module (`<script type="module">`): it imports three.js 0.187.0 from `/vendor/three-<version>/three.module.js` (the version is in the path so cached files never mix; change it when you upgrade three, a test checks it) and sets `window.THREE` to a plain copy of the library. It also turns off the colour management of three.js, so the colours stay as they were with three.js r128.
2. Every other script tag has `defer`: `<script defer src="js/name.js"></script>`. A module runs after the page is parsed, and `defer` makes a classic script do the same, in page order. A script without `defer`, or an inline script, runs before `THREE` exists. Do not add one. Do not use `document.write`.
3. `auth.js` and `core.js` load next. `auth.js` sets `STATIC_WEB`, `O3D_SESSION` and `HOSTED_OFFICE`. `core.js` sets `$`, `scene` and the shared materials. Every other script needs them. `batch.js` comes right after `core.js`: the scene files put their meshes in its `interior` group, and `boot.js` joins the static ones (`bakeStatic`) before the first frame.
4. The scene files come next: `world.js`, `party.js`, `skyline.js`, `skyline-milan.js`, `skyline-cities.js`, `skyline-life.js`, `skyline-tiles.js`, `furniture.js`, `floors.js`, `characters.js`, `motion.js`. Each `skyline-*.js` file loads after `skyline.js`. `skyline-tiles.js` loads after the other `skyline-*.js` files.
5. `ui.js` and `watchdogs.js` define `toast` and `chime`. `office3d.js` replaces both for the lobby, so it must load after them. `nina.js` comes right after `office3d.js`: it uses the lobby and its chat.
6. `project.js` and `lectern.js` need `office3d.js`. `lectern.js` shows a draft in a frame with an empty `sandbox` and a policy that loads nothing. Only the hidden twin that measures the height has `allow-same-origin`, and it lives for a moment. Never add `allow-scripts` to either one.
7. `live.js` needs `auth.js`. `events.js` needs `live.js`, `watchdogs.js` and `outcomes.js`.
8. `boot.js` loads last. It starts the office.
9. Code that runs at load time (not inside a function) belongs only in `boot.js`. The exception is the small setup that a script needs for its own constants.
10. If you add a script, put it after every script it uses. Do not move a tag without a reason.

The test `scripts/load-order.test.mjs` runs the scripts in this order in a sandbox. It fails at the first `ReferenceError` or temporal dead zone error. It also fails if `three-global.js` is not the first script or if a script has no `defer`, in `web/index.html` and in `web/atelier.html`. Run `npm test` after you change the order.

## Design tokens

The top of `web/office.css` defines the design tokens, for light and dark mode. Use them in the panels, cards, toasts and dialogs:

| For | Use |
|---|---|
| Colors | `--ink`, `--ink-2`, `--muted`, `--line`, `--panel`, `--panel-2`, `--panel-3`, `--accent`, and the status colors `--s-*` |
| Font family | `--font-d` (display), `--font-b` (body), `--font-m` (mono) |
| Font size | `--fs-*`, the type scale |
| Padding, margin and gap | `--sp-1` to `--sp-6` (4, 8, 12, 16, 24 and 32px) |
| Corner radius | `--r-sm`, `--r-md`, `--r-lg`. Each one has a comment that tells where to use it. |
| Shadows | `--e-1`, `--e-2`, `--e-raise` |
| Borders | `1px solid var(--line)` |

- Do not write a raw color, font size, spacing or radius value if a token fits. If no token fits, add a token, with its dark-mode value, and do not add a one-off value.
- `npm test` fails if `web/office.css` gets more raw values than it has now.
- The 3D scene (furniture, the city, agent colors) is art, not interface. These rules do not apply to it.

## Browser performance

For robot design, animation and profiling, read [Office3D avatar design](.agents/skills/office3d-avatar-design/SKILL.md).

Treat browser performance as a requirement for every change. Optimize furniture, avatars, scenery, effects, and every element the browser renders. Use the least geometry, texture memory, draw calls, and per-frame work needed for the intended result.

- Reuse geometry, materials, and textures. Batch or instance repeated objects where it reduces draw calls. Use simpler geometry, smaller textures, and fewer shadow casters where the difference is hard to see.
- Skip work for hidden, off-screen, or unchanged elements when possible. Release unused GPU resources when removing or replacing assets.
- Profile changes that affect rendering in a representative scene with several avatars and on modest hardware when available. Compare frame times, draw calls, and memory with the baseline. Fix avoidable regressions before calling the change complete.

## File claims (several agents in one checkout)

`.claude/settings.json` registers the hook `.claude/hooks/claims.mjs`. It stops two agents from editing one file at the same time.

- Before Edit, Write, MultiEdit or NotebookEdit, the hook claims the file for the agent. The claim lasts 15 minutes. Each new edit renews it.
- If another agent holds the file, the edit is denied. The message names the holder and tells when the claim started and when it ends. Work on another file or ask the coordinator. Do not retry in a loop.
- A subagent is a separate owner from its parent session. SubagentStop frees the claims of that subagent. Stop and SessionEnd free the claims of the session.
- The claims are in `office-claims.db` in the git common dir. All worktrees of the repository share it. The key is the real path of the file, so two worktrees never conflict.
- The hook never blocks because of its own failure. If the database is busy or broken, or the file is outside the repository, the edit is allowed.
- The hook does not see Bash. A `sed` or a redirect in Bash is not claimed.
- Tools: `node .claude/hooks/claims.mjs list`, `release <owner|session|--all>` and `check [--owner <owner>]`. `check` compares `git status` with the claims and shows the drift.

## The platform guide

`web/guida.html` is one page that explains, at a high level, everything the platform does today. It is public at `/guida.html` (the server serves it like any file in `web/`, with its Content-Security-Policy: no inline event handlers, no `javascript:` links). The office does not link to it yet. The owner and Italian clients read it. They are not developers.

- The data is the `<script type="application/json" id="guida-dati">` block in the page. The rest of the page is only the frame: do not edit its style or script when you change content.
- Each thing a person can see or do is one `voce` in a section. Its `stato` is `attivo` (works online), `prova` (a trial that works online) or `demo` (works only at the `?demo` address).
- Every change that adds, removes or changes something a person can see or do must, in the same pull request: (1) add or edit the voce, (2) add an entry at the top of `novita` with the date of the change, (3) set `aggiornato` to that date.
- A plan lives in `inArrivo`. When it is done, move it out of `inArrivo` and into a voce and a `novita` entry.
- Write in Italian, in plain words, for a person. Do not write file names, function names, routes or error codes in the text. A `scheda` may hold technical keys.
- A new robot body model (`BODIES`) or a new city (`CITIES`) needs its own voce. The test fails until it has one.
- Pictures go in `web/guida/`, as WebP under 250 KB, with relative paths (`guida/name.webp`), so the page also opens from disk.
- After a deploy, open `/guida.html` and check that the voci are there. An empty page means the browser refused the script (for example, line ends that do not match the policy hash).
- `npm test` runs `scripts/guide.test.mjs`; `tests/guida.spec.mjs` opens the page in a browser (CI only). They check that the block parses, that ids are unique, that every `novita` voce exists, that `stato` and the dates are valid, that `aggiornato` is the date of the first `novita` entry and the newest date, that each body model and each city has exactly one voce, and that the page stays one self-contained file (no outside script, style or address, no inline event handler), that every picture exists, and that the online page shows without errors.

## Check your work

Run all of these. All must pass.

```bash
npm test
npm run test:e2e
```

If you change something on screen, take a screenshot before and after the change.

### Tests on GitHub Actions

The file `.github/workflows/ci.yml` runs `npm test` and then `npm run test:e2e` on every push and pull request. The browser tests need about 10 minutes, because WebGL runs in software. If a run fails, open the log and the `playwright-report` artifact (traces of failed tests). The workflow uses no secrets: do not add any.

## Words

- Write user documentation in Italian, with short and simple sentences. Write this file in Simplified Technical English.
- Write text in the office for a person, not a developer. Say what happens and what to do next. Do not show internal names, error codes or file formats if a plain description is possible.

## Branches

- Start from `main`. Name the branch `feat/<short-name>`, `fix/<short-name>` or `docs/<short-name>`.
- Send the pull request to `main`.

## Commits

- Write the first line in the imperative mood. Tell what changes for the person who uses the office, in plain words. Examples from this project:
  - `Let finished subagents leave the office`
  - `Sprint back to the desk when called from a break`
- Use 72 characters or fewer on the first line. Do not use prefixes such as `feat:` or `fix:`.
- If necessary, add a blank line and then tell what changed and why.
- Make one commit for one logical change.
- Do not add an AI attribution line, such as `Co-Authored-By`, unless your user's setup adds one. Do not invent one.

## Pull requests

- One pull request does one thing.
- In the description, tell why you made the change, what changed and how you tested it. Add screenshots for changes on screen.
- Tell which tests you really ran. Write down what you did not test.
- Say which AI agent helped to write the change.
