-- UgaDocs metadata schema, migration 12:
-- Public Product Reviews (moderated in Admin, emails never exposed publicly)
-- and Newsletter Subscribers (notified from newsletter@ugadocs.dev on new blog/changelog/signups).
-- Applied AFTER 0011_first_party_metrics.sql.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS product_reviews (
  id TEXT PRIMARY KEY,
  author_name TEXT NOT NULL,
  author_email TEXT NOT NULL,
  rating INTEGER NOT NULL DEFAULT 5 CHECK (rating BETWEEN 1 AND 5),
  review_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'flagged', 'hidden')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS product_reviews_status_created_idx
  ON product_reviews(status, created_at DESC);

CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  source TEXT NOT NULL DEFAULT 'newsletter' CHECK (source IN ('newsletter', 'review', 'signup', 'admin')),
  unsubscribe_token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unsubscribed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS newsletter_subscribers_status_idx
  ON newsletter_subscribers(status, created_at DESC);
