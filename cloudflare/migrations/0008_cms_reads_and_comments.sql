-- UgaDocs metadata schema, migration 8: Blog read counts and threaded comments.
-- Applied AFTER 0007_invite_reject_and_views.sql. Additive and idempotent-safe.

PRAGMA foreign_keys = ON;

ALTER TABLE cms_posts ADD COLUMN read_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS cms_comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES cms_posts(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES cms_comments(id) ON DELETE CASCADE,
  author_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS cms_comments_post_created_idx
  ON cms_comments(post_id, status, created_at ASC);

CREATE INDEX IF NOT EXISTS cms_comments_parent_idx
  ON cms_comments(parent_id);
