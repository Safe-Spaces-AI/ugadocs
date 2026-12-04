-- UgaDocs metadata schema, migration 3: personal & team workspaces, team invites, and per-organisation AI settings.
--
-- Applied AFTER 0002_identity_and_isolation.sql. Additive and idempotent-safe.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- workspaces: distinguish personal vs team workspaces + organisational AI config
-- ---------------------------------------------------------------------------

ALTER TABLE workspaces ADD COLUMN kind TEXT NOT NULL DEFAULT 'personal';
ALTER TABLE workspaces ADD COLUMN org_ai_base_url TEXT;
ALTER TABLE workspaces ADD COLUMN org_ai_model TEXT;
ALTER TABLE workspaces ADD COLUMN org_ai_api_key TEXT;

CREATE TRIGGER IF NOT EXISTS workspaces_kind_insert
BEFORE INSERT ON workspaces
FOR EACH ROW
WHEN NEW.kind NOT IN ('personal', 'team')
BEGIN
  SELECT RAISE(ABORT, 'workspaces.kind must be personal or team');
END;

CREATE TRIGGER IF NOT EXISTS workspaces_kind_update
BEFORE UPDATE OF kind ON workspaces
FOR EACH ROW
WHEN NEW.kind NOT IN ('personal', 'team')
BEGIN
  SELECT RAISE(ABORT, 'workspaces.kind must be personal or team');
END;

CREATE INDEX IF NOT EXISTS workspaces_owner_kind_idx ON workspaces(owner_user_id, kind)
  WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- workspace_invites: email-targeted, time-limited team invitations
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS workspace_invites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('viewer','commenter','suggester','editor','owner')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS workspace_invites_workspace_idx
  ON workspace_invites(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS workspace_invites_email_idx
  ON workspace_invites(email) WHERE accepted_at IS NULL AND revoked_at IS NULL;
