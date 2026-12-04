-- UgaDocs metadata schema, migration 6:
-- Allow native Cloudflare Email Service (`cloudflare`) as a first-class workspace mail provider.

PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS workspace_mail_settings_v2 (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('cloudflare', 'resend', 'postmark', 'mailgun', 'webhook')),
  from_email TEXT NOT NULL,
  from_name TEXT,
  endpoint_url TEXT,
  api_key_enc TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO workspace_mail_settings_v2
SELECT workspace_id, provider, from_email, from_name, endpoint_url, api_key_enc, enabled, updated_by, updated_at
FROM workspace_mail_settings;

DROP TABLE workspace_mail_settings;
ALTER TABLE workspace_mail_settings_v2 RENAME TO workspace_mail_settings;

PRAGMA foreign_keys = ON;
