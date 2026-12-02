-- The schema that main created before Karma (server/db.js and server/catalog.js at commit a257bb4).
-- Frozen on purpose: server/schema.test.js upgrades a database made with it. Do not edit.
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
