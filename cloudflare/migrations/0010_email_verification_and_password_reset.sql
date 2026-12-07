-- UgaDocs metadata schema, migration 10:
-- Sign-up email verification (`users.email_verified_at`) and 10-minute single-use
-- activation & password-reset tokens (`auth_action_tokens`).
-- Applied AFTER 0009_orgs_security_and_rate_limits.sql. Additive and idempotent-safe.

PRAGMA foreign_keys = ON;

ALTER TABLE users ADD COLUMN email_verified_at TEXT;

CREATE TABLE IF NOT EXISTS auth_action_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('email_verify', 'password_reset')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS auth_action_tokens_user_purpose_idx
  ON auth_action_tokens(user_id, purpose, created_at DESC);
