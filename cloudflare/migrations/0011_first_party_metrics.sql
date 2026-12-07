-- UgaDocs metadata schema, migration 11:
-- Privacy-preserving first-party metric tracking (`site_metrics`).
-- Stores daily aggregate counters by (day_utc, event_name, path) with zero PII or cookies.
-- Applied AFTER 0010_email_verification_and_password_reset.sql.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS site_metrics (
  day_utc TEXT NOT NULL,
  event_name TEXT NOT NULL,
  path TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day_utc, event_name, path)
);

CREATE INDEX IF NOT EXISTS site_metrics_event_day_idx
  ON site_metrics(event_name, day_utc DESC);
