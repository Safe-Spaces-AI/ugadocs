-- UgaDocs metadata schema, migration 2: platform roles, isolation and migration bookkeeping.
--
-- Applied AFTER 0001_metadata.sql. Never edit 0001 once it has been applied anywhere:
-- this file is additive, and every statement is idempotent-safe for a fresh database.
--
-- What this migration adds, and why:
--
-- 1. `users.platform_role` separates PLATFORM authority (user | admin | superadmin)
--    from DOCUMENT authority. 0001's `users.role` keeps its meaning as the default
--    document role a person receives in new workspaces; it is not an admin flag.
--    Platform roles are constrained by triggers because SQLite cannot add a CHECK
--    to an existing table.
-- 2. `users.status` allows an account to be suspended without deleting it; login and
--    session resolution refuse non-active accounts.
-- 3. `users.password_scheme` records how a password hash was produced, so the
--    PBKDF2-SHA256-100k scheme imported from the auth Durable Object can be upgraded
--    on next login without breaking existing credentials.
-- 4. `documents` gains a checksum, a soft-delete marker and a content key convention
--    (`r2_key` already existed in 0001 and was never written).
-- 5. `document_versions` gains the R2 etag and checksum of the stored payload.
-- 6. `object_metadata` gains a soft-delete marker and etag, so R2 uploads have a
--    durable, queryable record and orphan detection is possible.
-- 7. `sessions` gains `last_seen_at` and `user_agent` for session hygiene, and
--    `comments` moves document comments out of the workspace Durable Object.
-- 8. `migration_runs` records every export/import/reconciliation so the cutover from
--    Durable Object SQLite to D1 is auditable and repeatable.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- users: platform authority, account status, credential scheme
-- ---------------------------------------------------------------------------

ALTER TABLE users ADD COLUMN platform_role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN password_scheme TEXT NOT NULL DEFAULT 'pbkdf2-sha256-100000';
ALTER TABLE users ADD COLUMN last_login_at TEXT;
ALTER TABLE users ADD COLUMN updated_at TEXT;

CREATE TRIGGER IF NOT EXISTS users_platform_role_insert
BEFORE INSERT ON users
FOR EACH ROW
WHEN NEW.platform_role NOT IN ('user', 'admin', 'superadmin')
BEGIN
  SELECT RAISE(ABORT, 'users.platform_role must be user, admin or superadmin');
END;

CREATE TRIGGER IF NOT EXISTS users_platform_role_update
BEFORE UPDATE OF platform_role ON users
FOR EACH ROW
WHEN NEW.platform_role NOT IN ('user', 'admin', 'superadmin')
BEGIN
  SELECT RAISE(ABORT, 'users.platform_role must be user, admin or superadmin');
END;

CREATE TRIGGER IF NOT EXISTS users_status_insert
BEFORE INSERT ON users
FOR EACH ROW
WHEN NEW.status NOT IN ('active', 'suspended', 'disabled')
BEGIN
  SELECT RAISE(ABORT, 'users.status must be active, suspended or disabled');
END;

CREATE TRIGGER IF NOT EXISTS users_status_update
BEFORE UPDATE OF status ON users
FOR EACH ROW
WHEN NEW.status NOT IN ('active', 'suspended', 'disabled')
BEGIN
  SELECT RAISE(ABORT, 'users.status must be active, suspended or disabled');
END;

CREATE INDEX IF NOT EXISTS users_platform_role_idx ON users(platform_role);
CREATE INDEX IF NOT EXISTS users_status_idx ON users(status);

-- ---------------------------------------------------------------------------
-- workspaces: a stable, unique slug so a workspace can be addressed by name
-- without letting two tenants collide. Legacy DO names are imported as slugs.
-- ---------------------------------------------------------------------------

ALTER TABLE workspaces ADD COLUMN slug TEXT;
ALTER TABLE workspaces ADD COLUMN deleted_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS workspaces_slug_unique ON workspaces(slug);

-- ---------------------------------------------------------------------------
-- documents: checksum, soft delete, and an index for live listings
-- ---------------------------------------------------------------------------

ALTER TABLE documents ADD COLUMN checksum_sha256 TEXT;
ALTER TABLE documents ADD COLUMN deleted_at TEXT;
ALTER TABLE documents ADD COLUMN deleted_by TEXT REFERENCES users(id);
ALTER TABLE documents ADD COLUMN metadata_revision INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS documents_live_idx ON documents(workspace_id, updated_at DESC)
  WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- document_versions: payload integrity
-- ---------------------------------------------------------------------------

ALTER TABLE document_versions ADD COLUMN r2_etag TEXT;
ALTER TABLE document_versions ADD COLUMN checksum_sha256 TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS document_versions_document_revision_unique
  ON document_versions(document_id, revision);

-- ---------------------------------------------------------------------------
-- object_metadata: soft delete + etag for orphan detection
-- ---------------------------------------------------------------------------

ALTER TABLE object_metadata ADD COLUMN r2_etag TEXT;
ALTER TABLE object_metadata ADD COLUMN deleted_at TEXT;
CREATE INDEX IF NOT EXISTS object_metadata_live_idx ON object_metadata(workspace_id, created_at DESC)
  WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- sessions: hygiene columns
-- ---------------------------------------------------------------------------

ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;
ALTER TABLE sessions ADD COLUMN user_agent TEXT;
ALTER TABLE sessions ADD COLUMN revoked_at TEXT;

-- ---------------------------------------------------------------------------
-- audit_events: request attribution
-- ---------------------------------------------------------------------------

ALTER TABLE audit_events ADD COLUMN ip TEXT;
ALTER TABLE audit_events ADD COLUMN user_agent TEXT;
ALTER TABLE audit_events ADD COLUMN request_id TEXT;

-- ---------------------------------------------------------------------------
-- comments: document review comments (moved out of the workspace DO)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  author_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  author_label TEXT NOT NULL,
  body TEXT NOT NULL,
  anchor_json TEXT,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS comments_document_idx ON comments(document_id, created_at ASC);

-- ---------------------------------------------------------------------------
-- migration_runs: every export/import/reconciliation is recorded
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS migration_runs (
  id TEXT PRIMARY KEY,
  store TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  counts_json TEXT NOT NULL DEFAULT '{}',
  notes TEXT
);
CREATE INDEX IF NOT EXISTS migration_runs_started_idx ON migration_runs(started_at DESC);

-- ---------------------------------------------------------------------------
-- agent_tokens: who minted a token, for revocation and audit
-- ---------------------------------------------------------------------------

ALTER TABLE agent_tokens ADD COLUMN created_by TEXT;
ALTER TABLE agent_tokens ADD COLUMN revoked_at TEXT;
CREATE INDEX IF NOT EXISTS agent_tokens_hash_idx ON agent_tokens(token_hash);
