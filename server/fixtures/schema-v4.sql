-- The schema as version 4 of server/schema.js made it (before documents could be drafts). Do not edit: the upgrade test starts here.
CREATE TABLE sessions (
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
CREATE TABLE chats (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    ip_hash TEXT NOT NULL,
    messages TEXT NOT NULL,           -- JSON: [{role, content}]
    turns INTEGER NOT NULL DEFAULT 0,
    session_id TEXT
  );
CREATE TABLE buildings (
    id TEXT PRIMARY KEY CHECK (id GLOB '[a-z0-9]*:?*' AND id NOT GLOB '*[^a-zA-Z0-9:_-]*' AND length(id) <= 81),
    city TEXT NOT NULL CHECK (length(city) BETWEEN 2 AND 30),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    address TEXT NOT NULL CHECK (length(address) BETWEEN 1 AND 120),
    floors INTEGER NOT NULL CHECK (floors BETWEEN 1 AND 200)
  );
CREATE TABLE "units" (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    building_id TEXT NOT NULL REFERENCES buildings(id),
    floor INTEGER NOT NULL CHECK (floor >= 0),
    label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 30),
    kind TEXT NOT NULL CHECK (kind IN ('ufficio','negozio')),
    area_m2 INTEGER NOT NULL CHECK (area_m2 > 0),
    price_cents INTEGER CHECK (price_cents IS NULL OR price_cents > 0),
    rent_karma INTEGER NOT NULL CHECK (typeof(rent_karma) = 'integer' AND rent_karma BETWEEN 1 AND 1000000000),
    status TEXT NOT NULL DEFAULT 'libero' CHECK (status IN ('libero','riservato','affittato')),
    tenant_name TEXT CHECK (tenant_name IS NULL OR length(tenant_name) BETWEEN 1 AND 60),
    tenant_avatar TEXT CHECK (tenant_avatar IS NULL OR tenant_avatar IN ('round','tall','compact','orbita','prisma','modulo')),
    lease_id INTEGER REFERENCES leases(id),
    updated_at INTEGER NOT NULL,
    UNIQUE (building_id, label),
    CHECK ((status = 'affittato') = (tenant_name IS NOT NULL AND tenant_avatar IS NOT NULL)),
    CHECK ((tenant_name IS NULL) = (tenant_avatar IS NULL)),
    CHECK (lease_id IS NULL OR status = 'affittato')
  );
CREATE TABLE wallets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_kind TEXT NOT NULL CHECK (owner_kind GLOB '[a-z]*' AND owner_kind NOT GLOB '*[^a-z_]*' AND length(owner_kind) <= 20),
    owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 80),
    balance INTEGER NOT NULL DEFAULT 0 CHECK (typeof(balance) = 'integer'),
    created_at INTEGER NOT NULL,
    UNIQUE (owner_kind, owner_id),
    -- The mint is the only wallet below zero (it shows the Karma in circulation); every other one is never below zero.
    CHECK (CASE WHEN owner_kind = 'system' AND owner_id = 'mint' THEN balance <= 0 ELSE balance >= 0 END)
  );
CREATE TABLE ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL CHECK (typeof(at) = 'integer'),
    from_wallet INTEGER NOT NULL REFERENCES wallets(id),
    to_wallet INTEGER NOT NULL REFERENCES wallets(id),
    amount INTEGER NOT NULL CHECK (typeof(amount) = 'integer' AND amount BETWEEN 1 AND 1000000000),
    kind TEXT NOT NULL CHECK (kind GLOB '[a-z]*' AND kind NOT GLOB '*[^a-z_]*' AND length(kind) <= 24),
    lease_id INTEGER REFERENCES leases(id),
    period INTEGER CHECK (period IS NULL OR (typeof(period) = 'integer' AND period >= 1)),
    unit_id INTEGER,
    note TEXT CHECK (note IS NULL OR length(note) <= 200),
    idem_key TEXT NOT NULL UNIQUE CHECK (length(idem_key) BETWEEN 1 AND 200),
    actor TEXT NOT NULL CHECK (actor IN ('admin','orchestrator','visitor','system')),
    CHECK (from_wallet <> to_wallet),
    CHECK ((kind = 'rent') = (period IS NOT NULL)),
    CHECK (kind NOT IN ('rent', 'refund') OR lease_id IS NOT NULL)
  );
CREATE TABLE leases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    unit_id INTEGER NOT NULL,                 -- no foreign key: an ended lease outlives a deleted unit, as history
    building_id TEXT NOT NULL,
    unit_label TEXT NOT NULL,
    office_id TEXT NOT NULL REFERENCES sessions(id),
    wallet_id INTEGER NOT NULL REFERENCES wallets(id),
    tenant_name TEXT NOT NULL CHECK (length(tenant_name) BETWEEN 2 AND 40),
    robot TEXT NOT NULL CHECK (robot IN ('round','tall','compact','orbita','prisma','modulo')),
    rent_karma INTEGER NOT NULL CHECK (typeof(rent_karma) = 'integer' AND rent_karma BETWEEN 1 AND 1000000000),
    period_ms INTEGER NOT NULL CHECK (typeof(period_ms) = 'integer' AND period_ms > 0),
    started_at INTEGER NOT NULL CHECK (typeof(started_at) = 'integer'),
    periods_paid INTEGER NOT NULL DEFAULT 0 CHECK (typeof(periods_paid) = 'integer' AND periods_paid >= 0),
    paid_until INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','ending','ended')),
    ended_at INTEGER,
    end_reason TEXT CHECK (end_reason IS NULL OR end_reason IN ('unpaid','cancelled','admin')),
    idem_key TEXT NOT NULL UNIQUE,
    actor TEXT NOT NULL CHECK (actor IN ('orchestrator', 'visitor')),
    CHECK (paid_until = started_at + periods_paid * period_ms),
    CHECK ((state = 'ended') = (ended_at IS NOT NULL)),
    CHECK ((state = 'ended') = (end_reason IS NOT NULL))
  );
CREATE TABLE agents (
    id TEXT PRIMARY KEY CHECK (id GLOB '[a-z]*' AND id NOT GLOB '*[^a-z0-9_-]*' AND length(id) <= 40),
    model TEXT CHECK (model IS NULL OR length(model) BETWEEN 3 AND 100),
    system_prompt TEXT CHECK (system_prompt IS NULL OR length(system_prompt) BETWEEN 1 AND 12000),
    temperature REAL CHECK (temperature IS NULL OR (typeof(temperature) IN ('real', 'integer') AND temperature BETWEEN 0 AND 2)),
    max_tokens INTEGER CHECK (max_tokens IS NULL OR (typeof(max_tokens) = 'integer' AND max_tokens BETWEEN 100 AND 8000)),
    updated_at INTEGER NOT NULL
  );
CREATE TABLE prompts (
    agent_id TEXT NOT NULL CHECK (agent_id GLOB '[a-z]*' AND agent_id NOT GLOB '*[^a-z0-9_-]*' AND length(agent_id) <= 40),
    step TEXT NOT NULL CHECK (step GLOB '[a-z]*' AND step NOT GLOB '*[^a-z_]*' AND length(step) <= 30),
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 12000),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (agent_id, step)
  );
CREATE TABLE settings (
    key TEXT PRIMARY KEY CHECK (key GLOB '[a-z]*' AND key NOT GLOB '*[^a-z_]*' AND length(key) <= 40),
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
CREATE TABLE quotes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'superseded', 'accepted')),
    items TEXT NOT NULL CHECK (json_valid(items) AND json_type(items) = 'array'),
    net_cents INTEGER NOT NULL CHECK (typeof(net_cents) = 'integer' AND net_cents >= 0),
    vat_percent INTEGER NOT NULL CHECK (typeof(vat_percent) = 'integer' AND vat_percent BETWEEN 0 AND 100),
    vat_cents INTEGER NOT NULL CHECK (typeof(vat_cents) = 'integer' AND vat_cents >= 0),
    total_cents INTEGER NOT NULL CHECK (typeof(total_cents) = 'integer' AND total_cents >= 0),
    deposit_cents INTEGER NOT NULL CHECK (typeof(deposit_cents) = 'integer' AND deposit_cents >= 0),
    tempi TEXT CHECK (tempi IS NULL OR length(tempi) <= 1000),
    note TEXT CHECK (note IS NULL OR length(note) <= 4000),
    valid_until INTEGER CHECK (valid_until IS NULL OR typeof(valid_until) = 'integer'),
    created_at INTEGER NOT NULL,
    sent_at INTEGER,
    UNIQUE (session_id, version),
    CHECK (total_cents = net_cents + vat_cents),
    CHECK (deposit_cents <= total_cents),
    CHECK (status NOT IN ('sent', 'accepted') OR sent_at IS NOT NULL)
  );
CREATE TABLE quote_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    quote_id INTEGER NOT NULL REFERENCES quotes(id),
    question TEXT NOT NULL CHECK (length(question) BETWEEN 1 AND 1000),
    answer TEXT CHECK (answer IS NULL OR length(answer) <= 8000),
    wants_change INTEGER NOT NULL DEFAULT 0 CHECK (wants_change IN (0, 1)),
    created_at INTEGER NOT NULL
  );
CREATE TABLE payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    quote_id INTEGER NOT NULL REFERENCES quotes(id),
    kind TEXT NOT NULL CHECK (kind IN ('deposit', 'balance')),
    amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
    method TEXT NOT NULL CHECK (method IN ('stripe', 'manual')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
    stripe_session_id TEXT UNIQUE CHECK (stripe_session_id IS NULL OR length(stripe_session_id) BETWEEN 1 AND 255),
    stripe_event_id TEXT CHECK (stripe_event_id IS NULL OR length(stripe_event_id) BETWEEN 1 AND 255),
    created_at INTEGER NOT NULL,
    paid_at INTEGER,
    CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
    CHECK (method = 'stripe' OR stripe_session_id IS NULL)
  );
CREATE TABLE documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    phase INTEGER NOT NULL CHECK (typeof(phase) = 'integer' AND phase >= 0),   -- the phase of the procedure it belongs to, from 0
    member_id TEXT NOT NULL CHECK (member_id GLOB '[a-z]*' AND member_id NOT GLOB '*[^a-z0-9_-]*' AND length(member_id) <= 40),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
    created_at INTEGER NOT NULL,
    UNIQUE (session_id, phase)             -- a retry writes only the missing documents
  );
CREATE TABLE model_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT REFERENCES sessions(id),        -- NULL: Nina's chat before the office exists
    agent_id TEXT NOT NULL CHECK (agent_id GLOB '[a-z]*' AND agent_id NOT GLOB '*[^a-z0-9_-]*' AND length(agent_id) <= 40),
    step TEXT NOT NULL CHECK (step GLOB '[a-z]*' AND step NOT GLOB '*[^a-z_]*' AND length(step) <= 30),
    model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
    prompt_tokens INTEGER NOT NULL CHECK (typeof(prompt_tokens) = 'integer' AND prompt_tokens >= 0),
    completion_tokens INTEGER NOT NULL CHECK (typeof(completion_tokens) = 'integer' AND completion_tokens >= 0),
    cost_usd REAL CHECK (cost_usd IS NULL OR cost_usd >= 0),     -- NULL: OpenRouter did not say
    created_at INTEGER NOT NULL
  );
CREATE TABLE mails_once (
    session_id TEXT NOT NULL REFERENCES sessions(id),
    kind TEXT NOT NULL CHECK (kind GLOB '[a-z]*' AND kind NOT GLOB '*[^a-z_]*' AND length(kind) <= 30),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (session_id, kind)
  );
CREATE INDEX chats_ip ON chats(ip_hash, created_at);
CREATE INDEX ledger_from ON ledger(from_wallet, id);
CREATE INDEX ledger_to ON ledger(to_wallet, id);
CREATE UNIQUE INDEX ledger_rent_once ON ledger(lease_id, period) WHERE kind = 'rent';
CREATE UNIQUE INDEX leases_live_unit ON leases(unit_id) WHERE state <> 'ended';
CREATE INDEX leases_office ON leases(office_id, state);
CREATE INDEX leases_due ON leases(paid_until) WHERE state <> 'ended';
CREATE INDEX meetings_created ON meetings(created_at);
CREATE UNIQUE INDEX quotes_one_live ON quotes(session_id) WHERE status IN ('sent', 'accepted');
CREATE INDEX quote_questions_quote ON quote_questions(quote_id, id);
CREATE UNIQUE INDEX payments_paid_once ON payments(session_id, kind) WHERE status = 'paid';
CREATE UNIQUE INDEX payments_event_once ON payments(stripe_event_id) WHERE stripe_event_id IS NOT NULL;
CREATE INDEX model_calls_office ON model_calls(session_id);
CREATE INDEX model_calls_created ON model_calls(created_at);
CREATE TRIGGER units_floor_ins BEFORE INSERT ON units
    WHEN NEW.floor >= (SELECT floors FROM buildings WHERE id = NEW.building_id)
    BEGIN SELECT RAISE(ABORT, 'floor out of range'); END;
CREATE TRIGGER units_floor_upd BEFORE UPDATE OF floor, building_id ON units
    WHEN NEW.floor >= (SELECT floors FROM buildings WHERE id = NEW.building_id)
    BEGIN SELECT RAISE(ABORT, 'floor out of range'); END;
CREATE TRIGGER buildings_floors_upd BEFORE UPDATE OF floors ON buildings
    WHEN EXISTS (SELECT 1 FROM units WHERE building_id = OLD.id AND floor >= NEW.floors)
    BEGIN SELECT RAISE(ABORT, 'units above the new top floor'); END;
CREATE TRIGGER units_status_flow BEFORE UPDATE OF status ON units
    WHEN NEW.status <> OLD.status AND NOT (
      (OLD.status = 'libero' AND NEW.status = 'riservato') OR (OLD.status = 'riservato' AND NEW.status IN ('libero', 'affittato')) OR
      (OLD.status = 'affittato' AND NEW.status = 'libero') OR (OLD.status = 'libero' AND NEW.status = 'affittato' AND NEW.lease_id IS NOT NULL))
    BEGIN SELECT RAISE(ABORT, 'status change not allowed'); END;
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
CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'karma: the ledger is append only'); END;
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'karma: the ledger is append only'); END;
CREATE TRIGGER ledger_mint_grants BEFORE INSERT ON ledger
    WHEN (NEW.from_wallet = (SELECT id FROM wallets WHERE owner_kind = 'system' AND owner_id = 'mint')) IS NOT (NEW.kind = 'grant') OR NEW.to_wallet = (SELECT id FROM wallets WHERE owner_kind = 'system' AND owner_id = 'mint')
    BEGIN SELECT RAISE(ABORT, 'karma: only the mint makes grants'); END;
CREATE TRIGGER ledger_rent_rules BEFORE INSERT ON ledger
    WHEN NEW.kind = 'rent' AND NOT EXISTS (
      SELECT 1 FROM leases l WHERE l.id = NEW.lease_id AND l.state = 'active' AND NEW.period = l.periods_paid + 1
        AND NEW.from_wallet = l.wallet_id AND NEW.to_wallet = (SELECT id FROM wallets WHERE owner_kind = 'system' AND owner_id = 'treasury') AND NEW.amount = l.rent_karma AND NEW.unit_id IS l.unit_id)
    BEGIN SELECT RAISE(ABORT, 'karma: the rent does not match its lease'); END;
CREATE TRIGGER ledger_apply AFTER INSERT ON ledger BEGIN
    UPDATE wallets SET balance = balance - NEW.amount WHERE id = NEW.from_wallet;
    UPDATE wallets SET balance = balance + NEW.amount WHERE id = NEW.to_wallet;
    UPDATE leases SET periods_paid = periods_paid + 1, paid_until = paid_until + period_ms WHERE NEW.kind = 'rent' AND id = NEW.lease_id;
  END;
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
CREATE TRIGGER leases_free_unit AFTER UPDATE OF state ON leases WHEN NEW.state = 'ended' AND OLD.state <> 'ended' BEGIN
    UPDATE units SET status = 'libero', tenant_name = NULL, tenant_avatar = NULL, lease_id = NULL, updated_at = NEW.ended_at WHERE lease_id = NEW.id;
  END;
PRAGMA user_version = 4;
