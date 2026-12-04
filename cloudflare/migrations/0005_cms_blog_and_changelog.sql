-- UgaDocs metadata schema, migration 5: Dedicated CMS for Blog (`/blog`) and Changelog (`/changelog`).
-- Applied AFTER 0004_enterprise_team_controls.sql. Additive and idempotent-safe.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS cms_posts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('blog', 'changelog')),
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  body_markdown TEXT NOT NULL,
  version_tag TEXT,
  category TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  author_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL DEFAULT 'Ugadocs Team',
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS cms_posts_kind_status_idx
  ON cms_posts(kind, status, published_at DESC, created_at DESC);
