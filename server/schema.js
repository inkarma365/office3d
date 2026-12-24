// The database schema, as numbered steps. `PRAGMA user_version` says which steps a database already has, so each
// step runs once, in order, inside one transaction. A database made by an older server (version 0) is upgraded in
// place; `sessions` and `chats` are never dropped or rewritten.
//
// Step 1 is the schema that `main` shipped before Karma (it only uses IF NOT EXISTS, so it is a no-op on such a
// database and creates it on an empty one). Never edit step 1: a test builds that old schema by hand and upgrades it.
// Step 2 adds Karma: wallets, the ledger, leases, and the rent price of each unit.
// Step 3 adds the agents' settings and the path from Nina's brief to the paid work.
// Step 4 adds what each call to the model costs, and the mails a client must get only once.
// Step 5 makes each document a draft until a person approves it.
// Step 6 adds the requests to talk to a person ("Parla con una persona").
// The later steps say what they add next to their code, below.
import { ROBOT_MODELS, KINDS, STATUSES, rentKarmaFor } from './catalog.js';
import { LEASE_STATES, END_REASONS, ACTORS, MAX_AMOUNT, MINT, TREASURY } from './karma.js';

const list = a => a.map(x => `'${x}'`).join(',');

const STEP_1 = `
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    client_name TEXT, company TEXT, email TEXT,
    project TEXT NOT NULL,
    brief TEXT NOT NULL,              -- JSON: what the client asked for
    viewer_hash TEXT NOT NULL,        -- sha256 of the token in the client's link
    orch_hash TEXT NOT NULL,          -- sha256 of the token the orchestrator posts events with
    stage TEXT NOT NULL DEFAULT 'brief',
    state TEXT                        -- JSON: the office (sessions + recent events)
  );
  CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    ip_hash TEXT NOT NULL,
    messages TEXT NOT NULL,           -- JSON: [{role, content}]
    turns INTEGER NOT NULL DEFAULT 0,
    session_id TEXT
  );
  CREATE INDEX IF NOT EXISTS chats_ip ON chats(ip_hash, created_at);
  CREATE TABLE IF NOT EXISTS buildings (
    id TEXT PRIMARY KEY CHECK (id GLOB '[a-z0-9]*:?*' AND id NOT GLOB '*[^a-zA-Z0-9:_-]*' AND length(id) <= 81),
    city TEXT NOT NULL CHECK (length(city) BETWEEN 2 AND 30),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    address TEXT NOT NULL CHECK (length(address) BETWEEN 1 AND 120),
    floors INTEGER NOT NULL CHECK (floors BETWEEN 1 AND 200)
  );
  CREATE TABLE IF NOT EXISTS units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    building_id TEXT NOT NULL REFERENCES buildings(id),
    floor INTEGER NOT NULL CHECK (floor >= 0),
    label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 30),
    kind TEXT NOT NULL CHECK (kind IN ('ufficio','negozio')),
    area_m2 INTEGER NOT NULL CHECK (area_m2 > 0),
    price_cents INTEGER NOT NULL CHECK (price_cents > 0),
    status TEXT NOT NULL DEFAULT 'libero' CHECK (status IN ('libero','riservato','affittato')),
    tenant_name TEXT CHECK (tenant_name IS NULL OR length(tenant_name) BETWEEN 1 AND 60),
    tenant_avatar TEXT CHECK (tenant_avatar IS NULL OR tenant_avatar IN ('round','tall','compact','orbita','prisma','modulo')),
    updated_at INTEGER NOT NULL,
    UNIQUE (building_id, label),
    CHECK ((status = 'affittato') = (tenant_name IS NOT NULL AND tenant_avatar IS NOT NULL)),
    CHECK ((tenant_name IS NULL) = (tenant_avatar IS NULL))
  );
  CREATE TRIGGER IF NOT EXISTS units_floor_ins BEFORE INSERT ON units
    WHEN NEW.floor >= (SELECT floors FROM buildings WHERE id = NEW.building_id)
    BEGIN SELECT RAISE(ABORT, 'floor out of range'); END;
  CREATE TRIGGER IF NOT EXISTS units_floor_upd BEFORE UPDATE OF floor, building_id ON units
    WHEN NEW.floor >= (SELECT floors FROM buildings WHERE id = NEW.building_id)
    BEGIN SELECT RAISE(ABORT, 'floor out of range'); END;
  CREATE TRIGGER IF NOT EXISTS buildings_floors_upd BEFORE UPDATE OF floors ON buildings
    WHEN EXISTS (SELECT 1 FROM units WHERE building_id = OLD.id AND floor >= NEW.floors)
    BEGIN SELECT RAISE(ABORT, 'units above the new top floor'); END;
  CREATE TRIGGER IF NOT EXISTS units_status_flow BEFORE UPDATE OF status ON units
    WHEN NEW.status <> OLD.status AND NOT (
      (OLD.status = 'libero' AND NEW.status = 'riservato') OR (OLD.status = 'riservato' AND NEW.status IN ('libero', 'affittato')) OR
      (OLD.status = 'affittato' AND NEW.status = 'libero'))
    BEGIN SELECT RAISE(ABORT, 'status change not allowed'); END;
`;

const int = col => `typeof(${col}) = 'integer'`;
const oneWord = (col, max) => `${col} GLOB '[a-z]*' AND ${col} NOT GLOB '*[^a-z_]*' AND length(${col}) <= ${max}`;
const treasury = `(SELECT id FROM wallets WHERE owner_kind = 'system' AND owner_id = '${TREASURY}')`;
const mint = `(SELECT id FROM wallets WHERE owner_kind = 'system' AND owner_id = '${MINT}')`;

// The rules SQLite can hold by itself. The comment block at the top of karma.js lists them in words.
const STEP_2_TABLES = `
  -- Units get the rent in Karma and the lease that holds them; the euro price stays for later and may be empty.
  CREATE TABLE units_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    building_id TEXT NOT NULL REFERENCES buildings(id),
    floor INTEGER NOT NULL CHECK (floor >= 0),
    label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 30),
    kind TEXT NOT NULL CHECK (kind IN (${list(KINDS)})),
    area_m2 INTEGER NOT NULL CHECK (area_m2 > 0),
    price_cents INTEGER CHECK (price_cents IS NULL OR price_cents > 0),
    rent_karma INTEGER NOT NULL CHECK (${int('rent_karma')} AND rent_karma BETWEEN 1 AND ${MAX_AMOUNT}),
    status TEXT NOT NULL DEFAULT 'libero' CHECK (status IN (${list(STATUSES)})),
    tenant_name TEXT CHECK (tenant_name IS NULL OR length(tenant_name) BETWEEN 1 AND 60),
    tenant_avatar TEXT CHECK (tenant_avatar IS NULL OR tenant_avatar IN (${list(ROBOT_MODELS)})),
    lease_id INTEGER REFERENCES leases(id),
    updated_at INTEGER NOT NULL,
    UNIQUE (building_id, label),
    CHECK ((status = 'affittato') = (tenant_name IS NOT NULL AND tenant_avatar IS NOT NULL)),
    CHECK ((tenant_name IS NULL) = (tenant_avatar IS NULL)),
    CHECK (lease_id IS NULL OR status = 'affittato')
  );

  CREATE TABLE wallets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_kind TEXT NOT NULL CHECK (${oneWord('owner_kind', 20)}),
    owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 80),
    balance INTEGER NOT NULL DEFAULT 0 CHECK (${int('balance')}),
    created_at INTEGER NOT NULL,
    UNIQUE (owner_kind, owner_id),
    -- The mint is the only wallet below zero (it shows the Karma in circulation); every other one is never below zero.
    CHECK (CASE WHEN owner_kind = 'system' AND owner_id = '${MINT}' THEN balance <= 0 ELSE balance >= 0 END)
  );

  CREATE TABLE ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL CHECK (${int('at')}),
    from_wallet INTEGER NOT NULL REFERENCES wallets(id),
    to_wallet INTEGER NOT NULL REFERENCES wallets(id),
    amount INTEGER NOT NULL CHECK (${int('amount')} AND amount BETWEEN 1 AND ${MAX_AMOUNT}),
    kind TEXT NOT NULL CHECK (${oneWord('kind', 24)}),
    lease_id INTEGER REFERENCES leases(id),
    period INTEGER CHECK (period IS NULL OR (${int('period')} AND period >= 1)),
    unit_id INTEGER,
    note TEXT CHECK (note IS NULL OR length(note) <= 200),
    idem_key TEXT NOT NULL UNIQUE CHECK (length(idem_key) BETWEEN 1 AND 200),
    actor TEXT NOT NULL CHECK (actor IN (${list(ACTORS)})),
    CHECK (from_wallet <> to_wallet),
    CHECK ((kind = 'rent') = (period IS NOT NULL)),
    CHECK (kind NOT IN ('rent', 'refund') OR lease_id IS NOT NULL)
  );
  CREATE INDEX ledger_from ON ledger(from_wallet, id);
  CREATE INDEX ledger_to ON ledger(to_wallet, id);
  -- One rent payment per lease and period, whatever the idempotency key says.
  CREATE UNIQUE INDEX ledger_rent_once ON ledger(lease_id, period) WHERE kind = 'rent';

  CREATE TABLE leases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    unit_id INTEGER NOT NULL,                 -- no foreign key: an ended lease outlives a deleted unit, as history
    building_id TEXT NOT NULL,
    unit_label TEXT NOT NULL,
    office_id TEXT NOT NULL REFERENCES sessions(id),
    wallet_id INTEGER NOT NULL REFERENCES wallets(id),
    tenant_name TEXT NOT NULL CHECK (length(tenant_name) BETWEEN 2 AND 40),
    robot TEXT NOT NULL CHECK (robot IN (${list(ROBOT_MODELS)})),
    rent_karma INTEGER NOT NULL CHECK (${int('rent_karma')} AND rent_karma BETWEEN 1 AND ${MAX_AMOUNT}),
    period_ms INTEGER NOT NULL CHECK (${int('period_ms')} AND period_ms > 0),
    started_at INTEGER NOT NULL CHECK (${int('started_at')}),
    periods_paid INTEGER NOT NULL DEFAULT 0 CHECK (${int('periods_paid')} AND periods_paid >= 0),
    paid_until INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN (${list(LEASE_STATES)})),
    ended_at INTEGER,
    end_reason TEXT CHECK (end_reason IS NULL OR end_reason IN (${list(END_REASONS)})),
    idem_key TEXT NOT NULL UNIQUE,
    actor TEXT NOT NULL CHECK (actor IN ('orchestrator', 'visitor')),
    CHECK (paid_until = started_at + periods_paid * period_ms),
    CHECK ((state = 'ended') = (ended_at IS NOT NULL)),
    CHECK ((state = 'ended') = (end_reason IS NOT NULL))
  );
  CREATE UNIQUE INDEX leases_live_unit ON leases(unit_id) WHERE state <> 'ended';
  CREATE INDEX leases_office ON leases(office_id, state);
  CREATE INDEX leases_due ON leases(paid_until) WHERE state <> 'ended';
`;

const STEP_2_TRIGGERS = `
  -- Catalogue rules of step 1, again (dropping the old units table took its triggers with it).
  CREATE TRIGGER units_floor_ins BEFORE INSERT ON units
    WHEN NEW.floor >= (SELECT floors FROM buildings WHERE id = NEW.building_id)
    BEGIN SELECT RAISE(ABORT, 'floor out of range'); END;
  CREATE TRIGGER units_floor_upd BEFORE UPDATE OF floor, building_id ON units
    WHEN NEW.floor >= (SELECT floors FROM buildings WHERE id = NEW.building_id)
    BEGIN SELECT RAISE(ABORT, 'floor out of range'); END;
  CREATE TRIGGER buildings_floors_upd BEFORE UPDATE OF floors ON buildings
    WHEN EXISTS (SELECT 1 FROM units WHERE building_id = OLD.id AND floor >= NEW.floors)
    BEGIN SELECT RAISE(ABORT, 'units above the new top floor'); END;
  -- libero -> affittato only by a lease (the admin goes through riservato).
  CREATE TRIGGER units_status_flow BEFORE UPDATE OF status ON units
    WHEN NEW.status <> OLD.status AND NOT (
      (OLD.status = 'libero' AND NEW.status = 'riservato') OR (OLD.status = 'riservato' AND NEW.status IN ('libero', 'affittato')) OR
      (OLD.status = 'affittato' AND NEW.status = 'libero') OR (OLD.status = 'libero' AND NEW.status = 'affittato' AND NEW.lease_id IS NOT NULL))
    BEGIN SELECT RAISE(ABORT, 'status change not allowed'); END;
  -- A unit held by a live lease keeps its status, tenant and lease until the lease ends.
  CREATE TRIGGER units_lease_guard BEFORE UPDATE ON units
    WHEN (OLD.lease_id IS NOT NULL AND (SELECT state FROM leases WHERE id = OLD.lease_id) <> 'ended'
          AND (NEW.lease_id IS NOT OLD.lease_id OR NEW.status <> 'affittato' OR NEW.tenant_name IS NOT OLD.tenant_name OR NEW.tenant_avatar IS NOT OLD.tenant_avatar))
      OR (NEW.lease_id IS NOT NULL AND NEW.lease_id IS NOT OLD.lease_id AND NOT EXISTS (
          SELECT 1 FROM leases l WHERE l.id = NEW.lease_id AND l.unit_id = NEW.id AND l.state = 'active'
            AND l.tenant_name = NEW.tenant_name AND l.robot = NEW.tenant_avatar))
    BEGIN SELECT RAISE(ABORT, 'lease: unit is leased'); END;
  CREATE TRIGGER units_lease_insert BEFORE INSERT ON units WHEN NEW.lease_id IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'lease: unit is leased'); END;
  CREATE TRIGGER units_lease_delete BEFORE DELETE ON units WHEN OLD.lease_id IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'lease: unit is leased'); END;

  -- Wallets: start at zero, keep their owner, are never deleted, and the balance is always the sum of the ledger.
  CREATE TRIGGER wallets_start_empty BEFORE INSERT ON wallets WHEN NEW.balance IS NOT 0
    BEGIN SELECT RAISE(ABORT, 'karma: a wallet starts empty'); END;
  CREATE TRIGGER wallets_keep_owner BEFORE UPDATE OF id, owner_kind, owner_id, created_at ON wallets
    BEGIN SELECT RAISE(ABORT, 'karma: a wallet keeps its owner'); END;
  CREATE TRIGGER wallets_no_delete BEFORE DELETE ON wallets
    BEGIN SELECT RAISE(ABORT, 'karma: wallets are never deleted'); END;
  CREATE TRIGGER wallets_balance_is_ledger BEFORE UPDATE OF balance ON wallets
    WHEN NEW.balance IS NOT (SELECT COALESCE(SUM(amount), 0) FROM ledger WHERE to_wallet = NEW.id)
                          - (SELECT COALESCE(SUM(amount), 0) FROM ledger WHERE from_wallet = NEW.id)
    BEGIN SELECT RAISE(ABORT, 'karma: the balance must equal the ledger'); END;

  -- Ledger: append only. Each row moves the two balances; a rent row also pays the next period of its lease.
  CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'karma: the ledger is append only'); END;
  CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'karma: the ledger is append only'); END;
  CREATE TRIGGER ledger_mint_grants BEFORE INSERT ON ledger
    WHEN (NEW.from_wallet = ${mint}) IS NOT (NEW.kind = 'grant') OR NEW.to_wallet = ${mint}
    BEGIN SELECT RAISE(ABORT, 'karma: only the mint makes grants'); END;
  CREATE TRIGGER ledger_rent_rules BEFORE INSERT ON ledger
    WHEN NEW.kind = 'rent' AND NOT EXISTS (
      SELECT 1 FROM leases l WHERE l.id = NEW.lease_id AND l.state = 'active' AND NEW.period = l.periods_paid + 1
        AND NEW.from_wallet = l.wallet_id AND NEW.to_wallet = ${treasury} AND NEW.amount = l.rent_karma AND NEW.unit_id IS l.unit_id)
    BEGIN SELECT RAISE(ABORT, 'karma: the rent does not match its lease'); END;
  CREATE TRIGGER ledger_apply AFTER INSERT ON ledger BEGIN
    UPDATE wallets SET balance = balance - NEW.amount WHERE id = NEW.from_wallet;
    UPDATE wallets SET balance = balance + NEW.amount WHERE id = NEW.to_wallet;
    UPDATE leases SET periods_paid = periods_paid + 1, paid_until = paid_until + period_ms WHERE NEW.kind = 'rent' AND id = NEW.lease_id;
  END;

  -- Leases: born active on a free unit, with nothing paid yet (the first rent row in the same transaction pays it).
  CREATE TRIGGER leases_born BEFORE INSERT ON leases
    WHEN NEW.state IS NOT 'active' OR NEW.periods_paid IS NOT 0
      OR NOT EXISTS (SELECT 1 FROM wallets WHERE id = NEW.wallet_id AND owner_kind = 'office' AND owner_id = NEW.office_id)
    BEGIN SELECT RAISE(ABORT, 'lease: a lease starts active and unpaid, from the office wallet'); END;
  CREATE TRIGGER leases_unit_free BEFORE INSERT ON leases
    WHEN NOT EXISTS (SELECT 1 FROM units WHERE id = NEW.unit_id AND status = 'libero' AND lease_id IS NULL
                       AND building_id = NEW.building_id AND label = NEW.unit_label AND rent_karma = NEW.rent_karma)
    BEGIN SELECT RAISE(ABORT, 'lease: unit not free'); END;
  CREATE TRIGGER leases_take_unit AFTER INSERT ON leases BEGIN
    UPDATE units SET status = 'affittato', tenant_name = NEW.tenant_name, tenant_avatar = NEW.robot, lease_id = NEW.id, updated_at = NEW.started_at
      WHERE id = NEW.unit_id;
  END;
  -- What a lease may change: state forward only (active -> ending -> ended, or active -> ended), one paid period at
  -- a time and only with its rent row in the ledger. Everything else is fixed, and an ended lease is fixed entirely.
  CREATE TRIGGER leases_fixed BEFORE UPDATE ON leases
    WHEN OLD.state = 'ended'
      OR NEW.id IS NOT OLD.id OR NEW.unit_id IS NOT OLD.unit_id OR NEW.building_id IS NOT OLD.building_id OR NEW.unit_label IS NOT OLD.unit_label
      OR NEW.office_id IS NOT OLD.office_id OR NEW.wallet_id IS NOT OLD.wallet_id OR NEW.tenant_name IS NOT OLD.tenant_name
      OR NEW.robot IS NOT OLD.robot OR NEW.rent_karma IS NOT OLD.rent_karma OR NEW.period_ms IS NOT OLD.period_ms
      OR NEW.started_at IS NOT OLD.started_at OR NEW.idem_key IS NOT OLD.idem_key OR NEW.actor IS NOT OLD.actor
      OR NOT (NEW.periods_paid = OLD.periods_paid OR (NEW.periods_paid = OLD.periods_paid + 1 AND OLD.state = 'active'
              AND NEW.periods_paid = (SELECT COUNT(*) FROM ledger WHERE kind = 'rent' AND lease_id = OLD.id)))
      OR NOT (NEW.state = OLD.state OR (OLD.state = 'active' AND NEW.state IN ('ending', 'ended')) OR (OLD.state = 'ending' AND NEW.state = 'ended'))
    BEGIN SELECT RAISE(ABORT, 'lease: change not allowed'); END;
  CREATE TRIGGER leases_no_delete BEFORE DELETE ON leases BEGIN SELECT RAISE(ABORT, 'lease: leases are never deleted'); END;
  -- The end of a lease frees its unit in the same statement: no unit stays rented by a dead lease.
  CREATE TRIGGER leases_free_unit AFTER UPDATE OF state ON leases WHEN NEW.state = 'ended' AND OLD.state <> 'ended' BEGIN
    UPDATE units SET status = 'libero', tenant_name = NULL, tenant_avatar = NULL, lease_id = NULL, updated_at = NEW.ended_at WHERE lease_id = NEW.id;
  END;
`;

function step2(db, now) {
  for (const t of ['units_floor_ins', 'units_floor_upd', 'buildings_floors_upd', 'units_status_flow']) db.exec(`DROP TRIGGER IF EXISTS ${t}`);
  db.exec(STEP_2_TABLES);
  // Copy the units over, with a rent in Karma computed from kind and size. Ids stay the same.
  const ins = db.prepare(`INSERT INTO units_new (id, building_id, floor, label, kind, area_m2, price_cents, rent_karma, status, tenant_name, tenant_avatar, updated_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const u of db.prepare('SELECT * FROM units ORDER BY id').all())
    ins.run(u.id, u.building_id, u.floor, u.label, u.kind, u.area_m2, u.price_cents, rentKarmaFor(u.kind, u.area_m2), u.status, u.tenant_name, u.tenant_avatar, u.updated_at);
  // Keep the AUTOINCREMENT high-water mark: the id of a unit deleted before the upgrade is never given out again.
  const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'units'").get()?.seq ?? 0;
  db.exec('DROP TABLE units; ALTER TABLE units_new RENAME TO units;');
  db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('units', 'units_new')").run();
  db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('units', MAX(?, (SELECT COALESCE(MAX(id), 0) FROM units)))").run(seq);
  db.exec(STEP_2_TRIGGERS);
  const wallet = db.prepare("INSERT INTO wallets (owner_kind, owner_id, balance, created_at) VALUES ('system', ?, 0, ?)");
  wallet.run(MINT, now); wallet.run(TREASURY, now);
}

// Step 3: from Nina's brief to paid work (docs/design/2026-12-03-nina-preventivi.md). The admin's choices for each
// agent (only what differs from the defaults in prompts.js), the office settings, and per office: the meeting, the
// quotes, the client's questions, the payments and the documents. Money is whole euro cents, never below zero.
const agentId = col => `${col} GLOB '[a-z]*' AND ${col} NOT GLOB '*[^a-z0-9_-]*' AND length(${col}) <= 40`;
const cents = col => `${int(col)} AND ${col} >= 0`;
const STEP_3 = `
  CREATE TABLE agents (
    id TEXT PRIMARY KEY CHECK (${agentId('id')}),
    model TEXT CHECK (model IS NULL OR length(model) BETWEEN 3 AND 100),
    system_prompt TEXT CHECK (system_prompt IS NULL OR length(system_prompt) BETWEEN 1 AND 12000),
    temperature REAL CHECK (temperature IS NULL OR (typeof(temperature) IN ('real', 'integer') AND temperature BETWEEN 0 AND 2)),
    max_tokens INTEGER CHECK (max_tokens IS NULL OR (${int('max_tokens')} AND max_tokens BETWEEN 100 AND 8000)),
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE prompts (
    agent_id TEXT NOT NULL CHECK (${agentId('agent_id')}),
    step TEXT NOT NULL CHECK (${oneWord('step', 30)}),
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 12000),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (agent_id, step)
  );
  CREATE TABLE settings (
    key TEXT PRIMARY KEY CHECK (${oneWord('key', 40)}),
    value TEXT NOT NULL CHECK (json_valid(value)),
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE meetings (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'error', 'waiting')),
    attendees TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attendees) AND json_type(attendees) = 'array'),
    contributions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(contributions) AND json_type(contributions) = 'array'),
    agenda TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(agenda) AND json_type(agenda) = 'array'),
    procedure TEXT CHECK (procedure IS NULL OR json_valid(procedure)),
    error TEXT CHECK (error IS NULL OR length(error) <= 2000),
    -- The work after the deposit: one document per phase of the procedure.
    work_status TEXT NOT NULL DEFAULT 'idle' CHECK (work_status IN ('idle', 'running', 'done', 'error')),
    work_error TEXT CHECK (work_error IS NULL OR length(work_error) <= 2000),
    created_at INTEGER NOT NULL,            -- counts the automatic meetings of a day
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX meetings_created ON meetings(created_at);

  CREATE TABLE quotes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    version INTEGER NOT NULL CHECK (${int('version')} AND version >= 1),
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'superseded', 'accepted')),
    items TEXT NOT NULL CHECK (json_valid(items) AND json_type(items) = 'array'),
    net_cents INTEGER NOT NULL CHECK (${cents('net_cents')}),
    vat_percent INTEGER NOT NULL CHECK (${int('vat_percent')} AND vat_percent BETWEEN 0 AND 100),
    vat_cents INTEGER NOT NULL CHECK (${cents('vat_cents')}),
    total_cents INTEGER NOT NULL CHECK (${cents('total_cents')}),
    deposit_cents INTEGER NOT NULL CHECK (${cents('deposit_cents')}),
    tempi TEXT CHECK (tempi IS NULL OR length(tempi) <= 1000),
    note TEXT CHECK (note IS NULL OR length(note) <= 4000),
    valid_until INTEGER CHECK (valid_until IS NULL OR ${int('valid_until')}),
    created_at INTEGER NOT NULL,
    sent_at INTEGER,
    UNIQUE (session_id, version),
    CHECK (total_cents = net_cents + vat_cents),
    CHECK (deposit_cents <= total_cents),
    CHECK (status NOT IN ('sent', 'accepted') OR sent_at IS NOT NULL)
  );
  -- The client sees one quote at a time: at most one sent or accepted per office.
  CREATE UNIQUE INDEX quotes_one_live ON quotes(session_id) WHERE status IN ('sent', 'accepted');

  CREATE TABLE quote_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    quote_id INTEGER NOT NULL REFERENCES quotes(id),
    question TEXT NOT NULL CHECK (length(question) BETWEEN 1 AND 1000),
    answer TEXT CHECK (answer IS NULL OR length(answer) <= 8000),
    wants_change INTEGER NOT NULL DEFAULT 0 CHECK (wants_change IN (0, 1)),
    created_at INTEGER NOT NULL
  );
  CREATE INDEX quote_questions_quote ON quote_questions(quote_id, id);

  CREATE TABLE payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    quote_id INTEGER NOT NULL REFERENCES quotes(id),
    kind TEXT NOT NULL CHECK (kind IN ('deposit', 'balance')),
    amount_cents INTEGER NOT NULL CHECK (${int('amount_cents')} AND amount_cents > 0),
    method TEXT NOT NULL CHECK (method IN ('stripe', 'manual')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
    stripe_session_id TEXT UNIQUE CHECK (stripe_session_id IS NULL OR length(stripe_session_id) BETWEEN 1 AND 255),
    stripe_event_id TEXT CHECK (stripe_event_id IS NULL OR length(stripe_event_id) BETWEEN 1 AND 255),
    created_at INTEGER NOT NULL,
    paid_at INTEGER,
    CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
    CHECK (method = 'stripe' OR stripe_session_id IS NULL)
  );
  -- An office pays its deposit and its balance once each, and a Stripe event counts once.
  CREATE UNIQUE INDEX payments_paid_once ON payments(session_id, kind) WHERE status = 'paid';
  CREATE UNIQUE INDEX payments_event_once ON payments(stripe_event_id) WHERE stripe_event_id IS NOT NULL;

  CREATE TABLE documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    phase INTEGER NOT NULL CHECK (${int('phase')} AND phase >= 0),   -- the phase of the procedure it belongs to, from 0
    member_id TEXT NOT NULL CHECK (${agentId('member_id')}),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
    created_at INTEGER NOT NULL,
    UNIQUE (session_id, phase)             -- a retry writes only the missing documents
  );
`;

const STEP_4 = `
  CREATE TABLE model_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT REFERENCES sessions(id),        -- NULL: Nina's chat before the office exists
    agent_id TEXT NOT NULL CHECK (${agentId('agent_id')}),
    step TEXT NOT NULL CHECK (${oneWord('step', 30)}),
    model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
    prompt_tokens INTEGER NOT NULL CHECK (${int('prompt_tokens')} AND prompt_tokens >= 0),
    completion_tokens INTEGER NOT NULL CHECK (${int('completion_tokens')} AND completion_tokens >= 0),
    cost_usd REAL CHECK (cost_usd IS NULL OR cost_usd >= 0),     -- NULL: OpenRouter did not say
    created_at INTEGER NOT NULL
  );
  CREATE INDEX model_calls_office ON model_calls(session_id);
  CREATE INDEX model_calls_created ON model_calls(created_at);

  CREATE TABLE mails_once (
    session_id TEXT NOT NULL REFERENCES sessions(id),
    kind TEXT NOT NULL CHECK (${oneWord('kind', 30)}),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (session_id, kind)
  );
`;

// Step 5: a new document is a draft; the client sees it only once a person has approved it. The documents written before
// this step were on the client's page from the moment they were written, so they count as approved from that moment.
const STEP_5 = `
  ALTER TABLE documents ADD COLUMN status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved'));
  ALTER TABLE documents ADD COLUMN approved_at INTEGER CHECK ((status = 'approved') = (approved_at IS NOT NULL));
  UPDATE documents SET status = 'approved', approved_at = created_at;
`;

// Step 6: who asked to talk to a person: a visitor of the lobby (they leave a name and an email or a phone number), or a
// client from their office (the server knows them, so name and contact may be missing). `done_at` is the admin's
// "Fatto"; NULL means that somebody still has to answer.
const STEP_6 = `
  CREATE TABLE contact_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT REFERENCES sessions(id),        -- NULL: from the lobby
    name TEXT CHECK (name IS NULL OR length(name) BETWEEN 1 AND 80),
    email TEXT CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254),
    phone TEXT CHECK (phone IS NULL OR length(phone) BETWEEN 6 AND 30),
    message TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
    ip_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    done_at INTEGER,
    CHECK (session_id IS NOT NULL OR (name IS NOT NULL AND (email IS NOT NULL OR phone IS NOT NULL)))
  );
  CREATE INDEX contact_requests_created ON contact_requests(created_at);
  CREATE INDEX contact_requests_office ON contact_requests(session_id);
`;

// Step 7: how a row leaves «Oggi» (server/today.js) when nothing else in the office changes. `handled_at`: the admin took
// care of the change the client asked for. `set_aside_at`: the admin put the office aside; only what comes later shows up.
const STEP_7 = `
  ALTER TABLE quote_questions ADD COLUMN handled_at INTEGER;
  ALTER TABLE sessions ADD COLUMN set_aside_at INTEGER;
`;

// Step 8: the meeting decides. `decisions` holds what Paolo decided on each objection (the objections are in
// `contributions`). `client_questions` are the team's questions for the client: the client sees one only after a person sent
// it (`sent_at`), and answers it once. A question the person took out is deleted, never sent.
const STEP_8 = `
  ALTER TABLE meetings ADD COLUMN decisions TEXT CHECK (decisions IS NULL OR json_valid(decisions));
  CREATE TABLE client_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    question TEXT NOT NULL CHECK (length(question) BETWEEN 1 AND 300),
    answer TEXT CHECK (answer IS NULL OR length(answer) BETWEEN 1 AND 1000),
    created_at INTEGER NOT NULL,
    sent_at INTEGER,
    answered_at INTEGER,
    CHECK ((answer IS NULL) = (answered_at IS NULL)),
    CHECK (answered_at IS NULL OR sent_at IS NOT NULL)
  );
  CREATE INDEX client_questions_office ON client_questions(session_id);
`;

// Step 9: a colleague checks each document before a person reads it. `review` holds who checked it, what was wrong and
// whether the author corrected it; NULL means not checked (yet, or written before this step).
const STEP_9 = `
  ALTER TABLE documents ADD COLUMN review TEXT CHECK (review IS NULL OR json_valid(review));
`;

// Step 10: `off_catalog` lists what the client asked for and the catalogue does not sell (server/services.js): it has no price
// in the quote, and only the admin reads it. NULL on quotes written before this step.
const STEP_10 = `
  ALTER TABLE quotes ADD COLUMN off_catalog TEXT CHECK (off_catalog IS NULL OR json_valid(off_catalog));
`;

// Step 11: what Livia decided about the legal texts of the work: which ones, why, from which pieces, and what is missing.
const STEP_11 = `
  ALTER TABLE meetings ADD COLUMN legal TEXT CHECK (legal IS NULL OR json_valid(legal));
`;

// Step 12: the engine of the agents (server/harness/). A run is one agent with one goal; run_events is its whole story, only
// ever added to; run_waits holds the calls that will be answered later. Then what the agents make together: messages, notes,
// tasks and drafts. The agents get their own tools, skills and number of steps (NULL: all, the default).
const STEP_12 = `
  ALTER TABLE agents ADD COLUMN tools TEXT CHECK (tools IS NULL OR json_type(tools) = 'array');
  ALTER TABLE agents ADD COLUMN skills TEXT CHECK (skills IS NULL OR json_type(skills) = 'array');
  ALTER TABLE agents ADD COLUMN max_steps INTEGER CHECK (max_steps IS NULL OR (${int('max_steps')} AND max_steps BETWEEN 2 AND 40));
  ALTER TABLE agents ADD COLUMN effort TEXT CHECK (effort IS NULL OR effort IN ('low', 'medium', 'high'));
  CREATE TABLE skills (                                    -- only what the admin wrote or changed: the others are files in server/skills/
    id TEXT PRIMARY KEY CHECK (${agentId('id')}),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
    use_when TEXT NOT NULL CHECK (length(use_when) BETWEEN 1 AND 400),
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 12000),
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    agent_id TEXT NOT NULL CHECK (${agentId('agent_id')}),
    kind TEXT NOT NULL CHECK (${oneWord('kind', 30)}),
    parent_id INTEGER REFERENCES runs(id),
    key TEXT UNIQUE CHECK (key IS NULL OR length(key) BETWEEN 1 AND 200),        -- starting the same thing twice finds the first
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting', 'done', 'failed', 'cancelled')),
    steps INTEGER NOT NULL DEFAULT 0 CHECK (${int('steps')} AND steps >= 0),
    data TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data)),
    result TEXT CHECK (result IS NULL OR json_valid(result)),
    error TEXT CHECK (error IS NULL OR length(error) <= 2000),
    code TEXT CHECK (code IS NULL OR ${oneWord('code', 20)}),                    -- why it failed, when it is not the agent's fault: it can go on from there
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX runs_office ON runs(session_id, id);
  CREATE INDEX runs_open ON runs(status) WHERE status IN ('queued', 'running', 'waiting');
  CREATE TABLE run_events (
    run_id INTEGER NOT NULL REFERENCES runs(id),
    seq INTEGER NOT NULL CHECK (${int('seq')} AND seq >= 1),
    at INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('message', 'system', 'note')),
    data TEXT NOT NULL CHECK (json_valid(data)),
    PRIMARY KEY (run_id, seq)
  ) WITHOUT ROWID;
  CREATE TABLE run_waits (
    run_id INTEGER NOT NULL REFERENCES runs(id),
    call_id TEXT NOT NULL,
    key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
    n INTEGER NOT NULL DEFAULT 0,                                                -- one call can wait for several answers: their order
    value TEXT CHECK (value IS NULL OR json_valid(value)),                       -- what has arrived while the others are missing
    PRIMARY KEY (run_id, call_id, key)
  ) WITHOUT ROWID;
  CREATE INDEX run_waits_key ON run_waits(key);
  CREATE TABLE run_answers (                                                     -- an answer that came before anybody waited for it
    key TEXT PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 200),
    session_id TEXT NOT NULL REFERENCES sessions(id),
    value TEXT NOT NULL CHECK (json_valid(value)),
    created_at INTEGER NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE agent_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    from_id TEXT NOT NULL CHECK (${agentId('from_id')}),
    to_id TEXT CHECK (to_id IS NULL OR (${agentId('to_id')})),                   -- NULL: for the whole team
    kind TEXT NOT NULL CHECK (kind IN ('domanda', 'risposta', 'nota')),
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 4000),
    public TEXT CHECK (public IS NULL OR length(public) BETWEEN 1 AND 300),      -- the sentence the client may read; NULL: none
    reply_to INTEGER REFERENCES agent_messages(id),
    run_id INTEGER REFERENCES runs(id),
    created_at INTEGER NOT NULL
  );
  CREATE INDEX agent_messages_office ON agent_messages(session_id, id);
  CREATE TABLE project_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    agent_id TEXT NOT NULL CHECK (${agentId('agent_id')}),
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 1000),
    source TEXT CHECK (source IS NULL OR length(source) <= 200),
    certain INTEGER NOT NULL DEFAULT 0 CHECK (certain IN (0, 1)),                -- 0: the agent supposes it
    created_at INTEGER NOT NULL
  );
  CREATE INDEX project_notes_office ON project_notes(session_id, id);

  CREATE TABLE tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    n INTEGER NOT NULL CHECK (${int('n')} AND n >= 1),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    owner_id TEXT NOT NULL CHECK (${agentId('owner_id')}),
    goal TEXT NOT NULL CHECK (length(goal) BETWEEN 1 AND 2000),
    done_when TEXT NOT NULL CHECK (length(done_when) BETWEEN 1 AND 1000),        -- agreed before the work starts; the check reads it
    hours INTEGER NOT NULL DEFAULT 0 CHECK (${int('hours')} AND hours BETWEEN 0 AND 2000),
    after TEXT NOT NULL DEFAULT '[]' CHECK (json_type(after) = 'array'),         -- the n of the tasks that must be done before
    status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'doing', 'check', 'admin', 'client', 'done', 'stuck')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (session_id, n)
  );
  CREATE TABLE drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    version INTEGER NOT NULL CHECK (${int('version')} AND version >= 1),
    kind TEXT NOT NULL CHECK (kind IN ('testo', 'pagina')),                      -- 'pagina': HTML, shown only in a closed frame
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 600),             -- what the client reads beside it
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 100000),
    status TEXT NOT NULL DEFAULT 'check' CHECK (status IN ('check', 'admin', 'client', 'approved', 'changes', 'superseded')),
    review TEXT CHECK (review IS NULL OR json_valid(review)),
    created_at INTEGER NOT NULL,
    sent_at INTEGER,
    decided_at INTEGER,
    UNIQUE (task_id, version)
  );
  CREATE TABLE draft_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    draft_id INTEGER NOT NULL REFERENCES drafts(id),
    author TEXT NOT NULL CHECK (author IN ('client', 'admin')),
    x REAL CHECK (x IS NULL OR x BETWEEN 0 AND 1),                               -- the point on the preview, as a part of its width and height
    y REAL CHECK (y IS NULL OR y BETWEEN 0 AND 1),
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 2000),
    created_at INTEGER NOT NULL,
    CHECK ((x IS NULL) = (y IS NULL))
  );
  CREATE INDEX draft_comments_draft ON draft_comments(draft_id, id);
  ALTER TABLE client_questions ADD COLUMN agent_id TEXT CHECK (agent_id IS NULL OR (${agentId('agent_id')}));   -- who waits for the answer; NULL: asked by the meeting
  CREATE TABLE client_chat (                                                     -- the client writes to one of the agents
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    agent_id TEXT NOT NULL CHECK (${agentId('agent_id')}),
    author TEXT NOT NULL CHECK (author IN ('client', 'agent')),
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 3000),
    draft_id INTEGER REFERENCES drafts(id),
    person INTEGER NOT NULL DEFAULT 0 CHECK (person IN (0, 1)),                  -- 1: the agent passed it to a person
    created_at INTEGER NOT NULL
  );
  CREATE INDEX client_chat_office ON client_chat(session_id, id);
`;

// Step 13: what the office writes to a client. outbox (server/outbox.js) is a row for each message and channel, written together
// with the event it tells and sent later; it holds no address and no number. client_contacts: the number a client gave for
// WhatsApp, with the words they agreed to. whatsapp_seen: the ids of the messages Meta already gave us, because it repeats them.
const STEP_13 = `
  CREATE TABLE outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    channel TEXT NOT NULL CHECK (channel IN ('email', 'whatsapp')),
    kind TEXT NOT NULL CHECK (${oneWord('kind', 30)}),
    key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
    payload TEXT NOT NULL CHECK (json_type(payload) = 'object'),
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (${int('attempts')} AND attempts >= 0),
    next_try INTEGER NOT NULL,
    provider_id TEXT CHECK (provider_id IS NULL OR length(provider_id) <= 300),
    error TEXT CHECK (error IS NULL OR length(error) <= 60),                     -- a short code, never the provider's words
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    sent_at INTEGER,
    UNIQUE (session_id, channel, key)                                            -- the same message never leaves twice
  );
  CREATE INDEX outbox_open ON outbox(channel, id) WHERE status IN ('queued', 'sending');
  CREATE INDEX outbox_provider ON outbox(provider_id) WHERE provider_id IS NOT NULL;

  CREATE TABLE client_contacts (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id),
    phone TEXT NOT NULL CHECK (phone GLOB '+[1-9]*' AND substr(phone, 2) NOT GLOB '*[^0-9]*' AND length(phone) BETWEEN 9 AND 16),
    consent TEXT NOT NULL CHECK (length(consent) BETWEEN 1 AND 1000),            -- the exact words the client agreed to
    consent_at INTEGER NOT NULL,
    opted_out_at INTEGER,
    last_in_at INTEGER,                                                          -- their last message: it opens 24 hours for free text
    wa_id TEXT,                                                                  -- how WhatsApp writes this number, not always the same
    user_id TEXT                                                                 -- who hides the number on WhatsApp has only this
  );
  CREATE INDEX client_contacts_phone ON client_contacts(phone);

  CREATE TABLE whatsapp_seen (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL
  ) WITHOUT ROWID;
`;

const STEPS = [db => db.exec(STEP_1), step2, db => db.exec(STEP_3), db => db.exec(STEP_4), db => db.exec(STEP_5), db => db.exec(STEP_6), db => db.exec(STEP_7), db => db.exec(STEP_8), db => db.exec(STEP_9), db => db.exec(STEP_10), db => db.exec(STEP_11), db => db.exec(STEP_12), db => db.exec(STEP_13)];
export const SCHEMA_VERSION = STEPS.length;

/** Brings the database to SCHEMA_VERSION. Each step and its version number commit together, or not at all. */
export function migrate(db, now = Date.now()) {
  let v = db.prepare('PRAGMA user_version').get().user_version;
  if (v > SCHEMA_VERSION) throw new Error(`Il database è di una versione più nuova (${v}) di questo server (${SCHEMA_VERSION}).`);
  if (v === SCHEMA_VERSION) return v;
  // A table rebuild needs the foreign keys off; they are checked again by hand before the commit.
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    while (v < SCHEMA_VERSION) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const again = db.prepare('PRAGMA user_version').get().user_version;      // another process may have done it meanwhile
        if (again === v) {
          STEPS[v](db, now);
          const broken = db.prepare('PRAGMA foreign_key_check').all();
          if (broken.length) throw new Error(`Aggiornamento del database non riuscito: ${broken.length} riferimenti non validi.`);
          db.exec(`PRAGMA user_version = ${v + 1}`);
        }
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      v = db.prepare('PRAGMA user_version').get().user_version;
    }
  } finally { db.exec('PRAGMA foreign_keys = ON'); }
  return v;
}
