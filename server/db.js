// Everything Office3D keeps: client sessions (with their brief and office state) and onboarding chats.
// SQLite through Node's built-in node:sqlite (Node 22.13+), so there is nothing native to build on the server.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CATALOG_SCHEMA } from './catalog.js';

export const hashToken = t => crypto.createHash('sha256').update(String(t)).digest('hex');
export const newId = (bytes = 16) => crypto.randomBytes(bytes).toString('base64url');

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    PRAGMA foreign_keys = ON;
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
  `);
  db.exec(CATALOG_SCHEMA);

  const q = {
    insertSession: db.prepare(`INSERT INTO sessions (id, created_at, updated_at, client_name, company, email, project, brief, viewer_hash, orch_hash, stage, state)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    getSession: db.prepare('SELECT * FROM sessions WHERE id = ?'),
    listSessions: db.prepare('SELECT id, created_at, client_name, company, email, project, stage FROM sessions ORDER BY created_at DESC LIMIT ?'),
    saveState: db.prepare('UPDATE sessions SET state = ?, updated_at = ? WHERE id = ?'),
    setStage: db.prepare('UPDATE sessions SET stage = ?, updated_at = ? WHERE id = ?'),
    setViewer: db.prepare('UPDATE sessions SET viewer_hash = ?, updated_at = ? WHERE id = ?'),
    setOrch: db.prepare('UPDATE sessions SET orch_hash = ?, updated_at = ? WHERE id = ?'),
    insertChat: db.prepare('INSERT INTO chats (id, created_at, updated_at, ip_hash, messages, turns) VALUES (?, ?, ?, ?, ?, 0)'),
    getChat: db.prepare('SELECT * FROM chats WHERE id = ?'),
    saveChat: db.prepare('UPDATE chats SET messages = ?, turns = ?, updated_at = ?, session_id = ? WHERE id = ?'),
    chatsSince: db.prepare('SELECT COUNT(*) AS n FROM chats WHERE ip_hash = ? AND created_at > ?'),
    turnsSince: db.prepare('SELECT COALESCE(SUM(turns), 0) AS n FROM chats WHERE updated_at > ?'),
  };

  return {
    raw: db,
    close: () => db.close(),
    createSession({ clientName, company, email, project, brief, stage = 'brief' }) {
      const id = newId(16), viewer = newId(24), orch = newId(24), now = Date.now();
      q.insertSession.run(id, now, now, clientName || null, company || null, email || null, project, JSON.stringify(brief || {}), hashToken(viewer), hashToken(orch), stage, null);
      return { id, viewer, orch };
    },
    getSession(id) {
      const r = typeof id === 'string' ? q.getSession.get(id) : null;
      if (!r) return null;
      return { ...r, brief: JSON.parse(r.brief || '{}'), state: r.state ? JSON.parse(r.state) : null };
    },
    listSessions: (limit = 50) => q.listSessions.all(limit),
    saveState: (id, state) => q.saveState.run(JSON.stringify(state), Date.now(), id),
    setStage: (id, stage) => q.setStage.run(stage, Date.now(), id),
    /** New link for the client (the old one stops working). Returns the token. */
    rotateViewer(id) { const t = newId(24); q.setViewer.run(hashToken(t), Date.now(), id); return t; },
    rotateOrch(id) { const t = newId(24); q.setOrch.run(hashToken(t), Date.now(), id); return t; },

    createChat(ipHash, messages = []) { const id = newId(16), now = Date.now(); q.insertChat.run(id, now, now, ipHash, JSON.stringify(messages)); return id; },
    getChat(id) { const r = typeof id === 'string' ? q.getChat.get(id) : null; return r ? { ...r, messages: JSON.parse(r.messages) } : null; },
    saveChat: (id, messages, turns, sessionId = null) => q.saveChat.run(JSON.stringify(messages), turns, Date.now(), sessionId, id),
    chatsSince: (ipHash, since) => q.chatsSince.get(ipHash, since).n,
    turnsSince: since => q.turnsSince.get(since).n,
  };
}
