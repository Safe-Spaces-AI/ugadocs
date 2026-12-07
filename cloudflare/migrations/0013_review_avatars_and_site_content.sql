-- SPDX-License-Identifier: Apache-2.0
-- Migration 0013: Optional reviewer profile avatars + Superadmin live site content overrides.

ALTER TABLE product_reviews ADD COLUMN avatar_url TEXT;

CREATE TABLE IF NOT EXISTS site_content (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
