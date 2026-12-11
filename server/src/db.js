'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

/**
 * AntiDetect Browser v2 schema.
 *
 * Account model: every user is a team leader of their own team until a
 * leader adds them to theirs. `users.leader_id` is NULL for a leader and
 * points at the leader's user id for a member; `users.permissions` is the
 * member's granted permission list (JSON array, ignored for leaders, who
 * implicitly hold every permission in their own team).
 *
 * Profiles belong to a TEAM: `profiles.owner_id` stores the team leader's
 * user id (column name kept from v1 so existing databases migrate in
 * place). `profiles.created_by` records which user created the profile.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL,
  email         TEXT,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  leader_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  permissions   TEXT NOT NULL DEFAULT '[]',
  joined_at     TEXT,
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (lower(username));

-- Pending email-code registrations: a code is emailed, the account is
-- created only after the code is verified (see /api/auth/verify).
CREATE TABLE IF NOT EXISTS pending_registrations (
  email         TEXT PRIMARY KEY, -- lowercased, for case-insensitive lookup
  email_display TEXT NOT NULL,    -- email as typed, stored on the user row
  username      TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  code_hash     TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_by TEXT,
  metadata   TEXT NOT NULL,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- Legacy v1 per-profile sharing. In v2 every team member can already see
-- all of the leader's profiles; assignments remain only as an explicit
-- cross-team share (implicit profile.open / profile.edit / proxy.view on
-- that one profile, granted by the owning team's leader).
CREATE TABLE IF NOT EXISTS profile_assignments (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (profile_id, user_id)
);

CREATE TABLE IF NOT EXISTS profile_locks (
  profile_id   TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  username     TEXT NOT NULL,
  acquired_at  TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  expires_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS blobs (
  profile_id     TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  size           INTEGER NOT NULL,
  encrypted_size INTEGER NOT NULL,
  sha256         TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  updated_by     TEXT
);

-- Team proxy library. username/password are stored AES-256-GCM encrypted
-- (enc:v1:<base64>, see app.js) and only decrypted for proxy.view holders.
CREATE TABLE IF NOT EXISTS proxies (
  id         TEXT PRIMARY KEY,
  leader_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  type       TEXT,
  host       TEXT NOT NULL,
  port       INTEGER,
  username   TEXT,
  password   TEXT,
  metadata   TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_proxies_leader ON proxies (leader_id);

-- Team extension metadata (the extension files themselves live in the
-- desktop app / web store; the server syncs which extensions exist and
-- which profiles/groups they are assigned to).
CREATE TABLE IF NOT EXISTS extensions (
  id                   TEXT PRIMARY KEY,
  leader_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  source               TEXT NOT NULL CHECK (source IN ('webstore', 'zip')),
  store_id             TEXT,
  file_name            TEXT,
  assigned_profile_ids TEXT NOT NULL DEFAULT '[]',
  assigned_group_ids   TEXT NOT NULL DEFAULT '[]',
  metadata             TEXT NOT NULL DEFAULT '{}',
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  updated_by           TEXT
);
CREATE INDEX IF NOT EXISTS idx_extensions_leader ON extensions (leader_id);

-- Profile transfer codes. Only the SHA-256 hash of the code is stored.
-- metadata is a snapshot of the profile taken when the code was created
-- (proxy credentials stripped unless include_proxy = 1, and encrypted at
-- rest either way); the blob snapshot is an encrypted file
-- blobs/transfer-<id>.enc, removed on redeem.
CREATE TABLE IF NOT EXISTS transfers (
  id               TEXT PRIMARY KEY,
  code_hash        TEXT NOT NULL UNIQUE,
  source_profile_id TEXT,
  profile_name     TEXT,
  metadata         TEXT NOT NULL,
  include_proxy    INTEGER NOT NULL DEFAULT 0,
  has_blob         INTEGER NOT NULL DEFAULT 0,
  blob_size        INTEGER,
  blob_sha256      TEXT,
  source_leader_id TEXT,
  created_by       TEXT,
  created_by_username TEXT,
  created_at       TEXT NOT NULL,
  expires_at       TEXT NOT NULL,
  redeemed_by      TEXT,
  redeemed_by_username TEXT,
  redeemed_at      TEXT,
  new_profile_id   TEXT
);
CREATE INDEX IF NOT EXISTS idx_transfers_source_leader ON transfers (source_leader_id);

-- Operation / audit log. team_id is the leader id of the team the action
-- belonged to (the actor's team at the time), which is what GET /api/logs
-- scopes on.
CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL,
  team_id     TEXT,
  user_id     TEXT,
  username    TEXT,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   TEXT,
  details     TEXT,
  ip          TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log (id DESC);
`;

/** Columns added in v2; applied to v1 databases in place. */
const MIGRATIONS = [
  ['users', 'email', 'TEXT'],
  ['users', 'leader_id', 'TEXT REFERENCES users(id) ON DELETE SET NULL'],
  ['users', 'permissions', "TEXT NOT NULL DEFAULT '[]'"],
  ['users', 'joined_at', 'TEXT'],
  ['profiles', 'created_by', 'TEXT'],
  ['profiles', 'deleted_at', 'TEXT'],
  ['audit_log', 'team_id', 'TEXT'],
  ['pending_registrations', 'email_display', "TEXT NOT NULL DEFAULT ''"],
];

function migrate(db) {
  for (const [table, column, type] of MIGRATIONS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (cols.length && !cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }
  // Indexes that depend on migrated columns (no-ops on fresh DBs).
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email)) WHERE email IS NOT NULL'
  );
  db.exec('CREATE INDEX IF NOT EXISTS idx_profiles_owner ON profiles (owner_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_audit_team ON audit_log (team_id, id DESC)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_log (user_id, id DESC)');
}

/**
 * Opens (creating if needed) the SQLite database inside dataDir.
 * Returns { db, dataDir, blobsDir, dbPath }.
 */
function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const blobsDir = path.join(dataDir, 'blobs');
  fs.mkdirSync(blobsDir, { recursive: true });
  const dbPath = path.join(dataDir, 'antidetect.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);
  return { db, dataDir, blobsDir, dbPath };
}

function audit(
  db,
  {
    teamId = null,
    userId = null,
    username = null,
    action,
    targetType = null,
    targetId = null,
    details = null,
    ip = null,
  }
) {
  try {
    db.prepare(
      'INSERT INTO audit_log (ts, team_id, user_id, username, action, target_type, target_id, details, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      new Date().toISOString(),
      teamId,
      userId,
      username,
      action,
      targetType,
      targetId,
      details ? JSON.stringify(details) : null,
      ip
    );
  } catch (err) {
    // Auditing must never break the request path, but do not fail silently.
    console.error('[antidetect] audit write failed:', err.message);
  }
}

module.exports = { openDb, audit };
