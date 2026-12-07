-- UgaDocs metadata schema, migration 9:
-- 1. First-class multi-tenant Organizations (`organizations`, `organization_members`, `workspaces.org_id`).
-- 2. Distributed D1 rate limiting (`rate_limits`) for cross-isolate enforcement.
-- 3. Tamper-evident hash-chained audit trail (`audit_events.prev_hash`, `audit_events.event_hash`).
-- Applied AFTER 0008_cms_reads_and_comments.sql. Additive and idempotent-safe.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  allowed_domains_json TEXT NOT NULL DEFAULT '[]',
  enforce_org_ai_only INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organization_members (
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, user_id)
);

CREATE INDEX IF NOT EXISTS org_members_user_idx ON organization_members(user_id);

ALTER TABLE workspaces ADD COLUMN org_id TEXT REFERENCES organizations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS workspaces_org_idx ON workspaces(org_id);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  window_start_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS rate_limits_window_idx ON rate_limits(window_start_ms);

ALTER TABLE audit_events ADD COLUMN prev_hash TEXT;
ALTER TABLE audit_events ADD COLUMN event_hash TEXT;
