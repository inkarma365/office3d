# Rules, secrets and verification

Read `AGENTS.md` in the repository first. This file repeats the rules that agents break most, for the three jobs.

## 1. Rules for every change

- **Branch.** Start from `main` (or the branch the owner names). Name it `feat/<short-name>`, `fix/<short-name>` or `docs/<short-name>`.
- **Italian for visitors.** Every word a visitor reads is plain Italian: building names, addresses, unit labels, tenant names you were given, `PLACE` names, signs, errors. No internal names, codes or file formats on screen.
- **Design tokens.** Panels, cards, toasts and dialogs use the tokens at the top of `web/office.css` (`--ink`, `--sp-*`, `--r-*`, `--fs-*`…). `scripts/design-tokens.test.mjs` fails if `web/office.css` gets more raw values. The 3D scene is art: the tokens do not apply to it.
- **No new dependency, build step or CDN script** without the owner's agreement. The helper `scripts/listing.mjs` of this skill uses Node only.
- **One test per change.** Server logic: a `server/*.test.js` (see `server/catalog.test.js`, `server/karma-routes.test.js`). Scripts and scene build: a `scripts/*.test.mjs`. Browser behaviour: a `tests/*.spec.mjs`.
- **Comments** tell why, in plain words. Copy the style of the code near the change.
- **Commits.** First line in the imperative, what changes for the person who uses the office, 72 characters or fewer, no `feat:` prefix. Example: `List demo spaces to rent in the 18 buildings of Via Torino`. One logical change per commit. Add an AI attribution line only if your setup adds one. The commit author e-mail must be a GitHub `noreply` address: the push helper refuses any other.
- **Pull request.** Why, what, how you tested, which tests you really ran, what you did not test, which AI agent helped. Screenshots for changes on screen come from the CI run.

## 2. Secrets and data

- Tokens come only from environment variables: `ADMIN_TOKEN` (admin), the office token as `X-Office-Token` (orchestrator), the visitor key from the office link. Put them in a variable; never write them in a command line argument, a file in the repository, a test, a commit or a log. Never print them (`echo`, `set -x`, a debug log of headers).
- Do not read, change or commit `.env`, `.secrets/` or `data/`. Tests start their own server with throw-away values; never take a value from `.env`.
- The server sends data to OpenRouter (Nina's chat) and SMTP (mails) only. Do not add another service. Do not send catalogue or office data anywhere else.
- A new `/api/` route checks the visitor key, the orchestrator token or `ADMIN_TOKEN`. Never an open route (AGENTS.md, rule 6).
- Data on the live office (https://office.inkarma.it) is real. Change it only when the owner asks. Prefer a local test server.

## 3. Run a local server (Node only)

For the admin API, the helper and the rent life. No browser, no Docker.

```bash
TMP=$(mktemp -d)
export ADMIN_TOKEN=$(node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))")
PORT=3999 HOST=127.0.0.1 PUBLIC_URL=http://127.0.0.1:3999 DB_FILE="$TMP/office.sqlite" \
  OPENROUTER_API_KEY= SMTP_HOST= CATALOG_DEMO_SEED=0 node server/main.js &
curl -s http://127.0.0.1:3999/healthz          # {"ok":true}
```

- `server/main.js` reads `.env` only for the variables that are not set (`loadEnvFile()` in `server/config.js`). Setting each one above, also to an empty value, keeps the values of `.env` out.
- Add `CATALOG_DEMO_SEED=1` to load the demo listing into this new, empty database.
- Add `KARMA_RENT_PERIOD_DAYS=1` for short periods. `KARMA_RENEW_MINUTES` is at least 1.
- Stop the server when you are done, and delete `$TMP`.

## 4. Verify

Run all of these. All must pass.

1. `npm test` on your PC. It runs `server/*.test.js`, `scripts/*.test.mjs` and the helper's test `skills/office3d-builder/scripts/*.test.mjs` (Node, no browser; the list is the `test` script in `package.json`).
2. Only the helper: `node --test skills/office3d-builder/scripts/`.
3. Browser tests (`npm run test:e2e`, Playwright) run **only on GitHub Actions**. Never start a browser or Docker on the owner's PC. Commit, then push your one named branch:
   ```bash
   bash /c/Users/echo/Desktop/projects/gh-push.sh "<your worktree dir>" <branch>
   ```
   A plain `git push` answers 403. Never push `main` unless the owner asks.
   A new performance baseline is never recorded on the owner's PC: use the sandbox VM, as `furniture.md` 5 says, and only with the owner's agreement.
4. Watch the run:
   ```bash
   gh run list --repo inkarma365/office3d --branch <branch> --limit 3
   gh run watch <run id> --repo inkarma365/office3d --exit-status
   ```
   The browser job needs about 10 to 30 minutes (software WebGL). If it fails, read the log (`gh run view <run id> --repo inkarma365/office3d --log-failed`) and the `playwright-report` artifact.
5. For catalogue or Karma work, also run the steps on a local server (3) and finish with `GET /api/admin/karma/audit`: `{"problems":[]}`.

## 5. Deploy

Deploy to https://office.inkarma.it only when the owner asks. Use `scripts/deploy.sh` (it needs the owner's SSH alias; it keeps the server's `.env` and `data/`). After a deploy, `curl -s https://office.inkarma.it/healthz`. A new demo listing does not reach a live catalogue that has data: `seedDemo` fills only an empty one. Use the admin API (or the helper) for the live catalogue.
