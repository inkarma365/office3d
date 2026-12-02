# Spaces to rent (units) and Karma rent

A unit is a space to rent in a catalogue building: a shop (`negozio`) or an office (`ufficio`). The rent is paid in **Karma**, the platform currency. Italian user docs: `docs/features.md`, "Spazi in affitto" and "Karma e affitti". Code: `server/catalog.js` (units), `server/karma.js` (wallets, leases; the invariants I1–I15 are at the top), `server/server.js` (routes), `server/schema.js` (tables and triggers).

## 1. Unit fields

`server/catalog.js`, `createUnit()` and `updateUnit()`. API names first, listing-file names in brackets.

| Field | Rule |
|---|---|
| `buildingId` | An existing building (404 if not). Set only at creation. |
| `floor` | Whole number, 0 to `floors - 1` of the building. |
| `label` (`code`) | Text, 1 to 30 characters, unique in the building (409). Use `N1`, `N2` for shops and `U1`, `U2` for offices, like the demo. |
| `kind` | `ufficio` or `negozio` (`KINDS`). |
| `areaM2` (`sqm`) | Whole number, 1 to 100,000. |
| `rentKarma` | Whole number, 1 to 1,000,000 Karma per period. Omitted or `null`: computed by `rentKarmaFor(kind, areaM2)`. |
| `priceCents` | Optional. Whole number, 1 to 1,000,000,000 (euro cents). Kept for a later phase. |

`rentKarmaFor(kind, area) = max(10, round(area × KARMA_PER_M2[kind] / 10) × 10)`, with `negozio: 6` and `ufficio: 4`. Examples: an 83 m² office costs 330; an 85 m² shop costs 510.

`updateUnit()`: a change of `kind` or `areaM2` keeps the old rent. Send `"rentKarma": null` to compute it again. A leased unit can change its description and price; its lease keeps the rent it was signed at.

The period is `KARMA_RENT_PERIOD_DAYS` days (default 30, `server/config.js`). The public catalogue shows it as `rentPeriodDays`.

## 2. Status

`STATUSES = ['libero', 'riservato', 'affittato']`, `FLOW` in `server/catalog.js` (the trigger `units_status_flow` repeats it):

- libero → riservato
- riservato → libero or affittato
- affittato → libero

Admin route: `POST /api/admin/catalog/units/<id>/status` with `{ "from", "to", "tenantName", "tenantAvatar" }`.
- `from` is the state the admin saw. If the unit changed, the answer is 409 and nothing changes.
- `tenantName` (1 to 60 characters, `text()`) and `tenantAvatar` (a robot model) are required for `affittato` and refused for any other target.
- A unit rented this way (or by the demo listing) has **no lease**: it pays nothing and never renews.
- A unit with a live Karma lease refuses status changes and deletion (409, "L’unità ha un contratto d’affitto in corso…"). So does its building. End the lease first (4, 6).

Robot models (`ROBOT_MODELS` in `server/catalog.js`, same list as `web/js/characters.js`): `round`, `tall`, `compact`, `orbita`, `prisma`, `modulo`.

Other unit routes: `POST /api/admin/catalog/units` (create, 201), `PUT /api/admin/catalog/units/<id>`, `DELETE /api/admin/catalog/units/<id>`.

## 3. Add units

- To a live office: write a listing file and run `scripts/listing.mjs push` (see `buildings.md`, 3A). It creates the unit, then sets `riservato` or `affittato` with the admin status route. An existing label is skipped, not changed.
- To the demo: change `scripts/demo-street.mjs` (function `units()`), run it, and commit the new `server/demo-catalog.json`. Never edit the JSON by hand.
- The public list: `GET /api/catalog?city=milan`, no token, 60 reads a minute per address, cached 60 s. It shows the tenant name and avatar of `affittato` units only.

## 4. The rent life of an office

### Who calls what

| Caller | Header | Routes |
|---|---|---|
| The client (visitor) | `Authorization: Bearer <key from the office link>` (the part after `#k=` in `/s/<office id>#k=<key>`) | `/api/s/<office id>/karma…` |
| An agent of the office (orchestrator) | `X-Office-Token: <orchestrator token>` | the same routes. If `X-Office-Token` is present it must be right: no fall back to the Bearer key. |
| The owner (admin) | `Authorization: Bearer <ADMIN_TOKEN>` | `/api/admin/…` |

A wrong or missing key gives 401 "Serve la chiave di questo ufficio." Limits: 60 reads and 20 writes a minute per office and address (429).

### Steps for an agent

1. **Read the wallet.** `GET /api/s/<office id>/karma`. Answer: `{ currency, balance, periodDays, maxLeases, movements, leases }`. The first call creates the wallet and gives the welcome grant once: `KARMA_WELCOME` Karma (default 2000), ledger key `welcome:<office id>`.
2. **Choose a free unit.** `GET /api/catalog?city=milan`. Note `id`, `status` (must be `libero`) and `rentKarma`.
3. **Get the tenant name and robot from the person.** The tenant name is public: every lobby visitor sees it. The server never makes one up (I11). **Never invent it. Never use the office or company name unless the person said so.** Ask. Rules (`tenantName()` in `server/karma.js`): 2 to 40 characters after spaces are collapsed; letters, digits, spaces and `. , ' & ( ) + -` only; it starts with a letter or digit. No `@`, `/` or `:`. The robot is one of the six models.
4. **Rent.** `POST /api/s/<office id>/karma/rent`:
   ```json
   { "unitId": 2, "tenantName": "Studio Prova", "robot": "prisma", "rentKarma": 300, "idempotencyKey": "rent-u2-studio-prova-1" }
   ```
   - `rentKarma` is the price you saw in step 2. It is required.
   - `idempotencyKey`: 8 to 80 characters from `A-Z a-z 0-9 _ . : -`. Make one key for one set of details. Send the **same** key when you retry the **same** request (a timeout, a lost answer). Make a **new** key when any detail changes (unit, name, robot, price).
   - Answers: **201** new lease (`{ lease, replayed: false, balance }`). **200** the same key and details again (`replayed: true`, the lease as it is now; nothing more is paid). **402** not enough Karma (`missing`, `balance`, `price`). **404** no such unit. **409** the unit is not free; or the price changed (`price` has the new one: show it to the person, then send a new request with a new key); or the office has `KARMA_MAX_LEASES` live leases (default 3; an `ending` lease counts); or the key was used with other details. **400** bad field, with the Italian reason.
   - Before it rents, the server pays the due periods of the other leases of the office (I14). Old debts can turn the answer into 402.
5. **Renewal.** The server job runs at start and every `KARMA_RENEW_MINUTES` minutes (default 10). At `paidUntil` it pays one more period from the wallet. Without enough Karma the lease ends `unpaid` and the unit is free again. There is no call to make.
6. **Cancel.** `POST /api/s/<office id>/karma/leases/<lease id>/cancel` with body `{}`. The lease goes to `ending`: no refund, the unit stays the office's until `paidUntil`, then it is free (`ended`, `cancelled`). A second cancel changes nothing. 404 if the lease is not of this office; 409 if it is already `ended`.
7. **Top-up.** Only the admin can add Karma: `POST /api/admin/karma/grant` with `{ "officeId", "amount" (1 to 1,000,000), "idempotencyKey", "note"? }`.

Lease states: `active` → `ending` → `ended`, or `active` → `ended` directly. `endReason`: `unpaid`, `cancelled`, `admin`. `ended` is final.

### Messages on the office page

Each open page of the office gets `{ "type": "karma", "event": { type, at, lease, … } }` on its WebSocket (`notify()` in `server/server.js`):

| `event.type` | When | More fields |
|---|---|---|
| `LeaseStarted` | rent succeeded | — |
| `LeaseRenewed` | next period paid | `period` |
| `LeaseEnding` | cancel | — |
| `LeaseEnded` | lease ended | `reason`; `missing` if `unpaid`; `refund` if `admin` |

`web/js/connection.js` passes them to `catKarmaMessage()` in `web/js/catalog.js`. The page shows one toast per event (for example "Hai affittato U1 in Via Torino 20.") and reads the catalogue and the wallet again. The robot code never sees them. An unknown `event.type` is ignored.

## 5. Rent from the page (what the person clicks)

The rent screen is in the client office only: the page at `/s/<office id>#k=<key>`, the link the person received by e-mail. The code is `web/js/catalog.js` (from `catKarmaRender()` to the end) and `#cat-karma`, `#rent-dlg` in `web/index.html`. Italian user docs: `docs/features.md`, "Cosa vede il cliente". Browser test: `tests/karma.spec.mjs`.

Tell the owner or the client to do this:

1. Open the office link. Open the side panel and the tab **Spazi**.
2. At the top: the balance ("Hai 2.000 Karma") and **I tuoi spazi** (building, unit, sign name, paid until, "In corso" or "Disdetto").
3. Open a building, then find a unit with the status **Libero**. Its price is "N Karma ogni D giorni". If the wallet is too small, the unit says "Ti mancano N Karma.".
4. Click **Affitta**. The dialog shows the price. Type the **Nome sull'insegna** (empty at start, 2 to 40 characters, everyone can see it). Choose the robot. Click **Conferma** (it stays off until the name has 2 to 40 characters).
5. To cancel: in **I tuoi spazi**, click **Disdici**, then **Disdici** again in the question. **Non disdire** closes it. The space stays until the paid date; no refund.

In the lobby (no office) there is no balance and no **Affitta**: each free unit says "Uno spazio si affitta dal proprio ufficio." and has **Chiedi a Nina**. The demo has no **Spazi** tab.

What the page sends and does with the answer (`catRentSubmit()`, `catCancelSubmit()`):

- It sends `rentKarma` as the price shown when the dialog opened, and one `idempotencyKey` (`crypto.randomUUID()`) per dialog. A retry with the same name and robot keeps the key; a changed name or robot gets a new key.
- **200/201**: the dialog closes, the toast says "Hai affittato …", balance and list update.
- **402**: the dialog stays open and says "Non hai abbastanza Karma: ne mancano N.". The balance on screen takes the server's `balance`. Nothing changes on the server.
- **409** on rent: the page reads the catalogue and the wallet again. Then:
  - the unit is now the office's own lease (the first try got through): the dialog closes, toast "… è già tuo: l'affitto era già partito.";
  - the price changed (`price` in the answer) or the unit is no longer free: the dialog closes and the toast shows the server's text. The person opens **Affitta** again and sees the new price;
  - else (for example the limit of live leases): the dialog stays open with the server's text.
- **409** on cancel (the lease is already over): the dialog closes, the toast shows the server's text, the list updates.
- **401, 404, 429, no network**: the dialog stays open with a plain Italian sentence (`catFail()`).

## 6. Admin: end a lease

- `GET /api/admin/karma/leases?state=active` lists the leases (`active`, `ending`, `ended`, or all).
- `POST /api/admin/karma/leases/<lease id>/end`, no body. The server first pays the started periods (I14). Then it ends the lease now (`admin`), frees the unit, and pays back the unused part of the last period, rounded down (a `refund` row from the treasury, I12). Answer: `{ lease, refund }`. 409 if already ended.
- After that the unit can change status or be deleted. The lease stays in the history.
- `GET /api/admin/karma/audit` checks every invariant. `{ "problems": [] }` means all is well. Run it after a test.
- Also: `GET /api/admin/karma/wallets`, `GET /api/admin/karma/ledger?wallet=&before=&limit=`.

## 7. Make an office for a test

On a local test server only (see `verify.md`, "Run a local server"):

```bash
curl -s -X POST "$BASE/api/admin/sessions" -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"brief":{"nome":"Prova","email":"prova@example.test","progetto":"Prova","descrizione":"Ufficio di prova"},"mail":false}' > office.json
```

The answer has `id`, `url` (the visitor key is after `#k=`), `mailed`, `orchestratorToken` and `hook`. Keep `office.json` in a temp folder, never in the repository. Always send `"mail": false`: without it the server mails the link.
