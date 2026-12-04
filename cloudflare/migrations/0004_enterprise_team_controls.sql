-- UgaDocs metadata schema, migration 4:
--   1. Per-workspace transactional mail settings (`workspace_mail_settings`)
--   2. Per-workspace domain & security guardrails (`workspace_policies`)
--   3. Per-workspace external storage / database sync targets (`workspace_storage_targets`)
--   4. Document delivery & distribution notification log (`document_deliveries`)
--
-- Applied AFTER 0003_workspaces_teams_org_ai.sql. Additive and idempotent-safe.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS workspace_mail_settings (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('resend', 'postmark', 'mailgun', 'webhook')),
  from_email TEXT NOT NULL,
  from_name TEXT,
  endpoint_url TEXT,
  api_key_enc TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_policies (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  allowed_email_domains_json TEXT NOT NULL DEFAULT '[]',
  allow_public_links INTEGER NOT NULL DEFAULT 1,
  allow_personal_byok INTEGER NOT NULL DEFAULT 1,
  require_encryption INTEGER NOT NULL DEFAULT 0,
  sync_retention_days INTEGER NOT NULL DEFAULT 90,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_storage_targets (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('s3-compatible', 'r2-external', 'postgres-http', 'webhook-sync')),
  endpoint_url TEXT NOT NULL,
  bucket_or_schema TEXT NOT NULL,
  region TEXT,
  credentials_enc TEXT,
  sync_mode TEXT NOT NULL DEFAULT 'mirror' CHECK (sync_mode IN ('mirror', 'archive', 'primary-external')),
  enabled INTEGER NOT NULL DEFAULT 1,
  last_sync_at TEXT,
  last_sync_status TEXT,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS document_deliveries (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  sender_user_id TEXT REFERENCES users(id),
  recipients_json TEXT NOT NULL,
  subject TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('mail', 'webhook', 'link')),
  status TEXT NOT NULL CHECK (status IN ('sent', 'queued', 'failed')),
  provider_message_id TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS document_deliveries_doc_idx
  ON document_deliveries(document_id, created_at DESC);
CREATE INDEX IF NOT EXISTS document_deliveries_ws_idx
  ON document_deliveries(workspace_id, created_at DESC);
