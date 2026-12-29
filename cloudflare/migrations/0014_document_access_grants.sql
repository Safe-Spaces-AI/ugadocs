CREATE TABLE document_access_grants (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  invited_email TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('viewer','commenter','editor')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  revoked_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivery TEXT NOT NULL DEFAULT 'pending' CHECK(delivery IN ('pending','submitted','failed')),
  CHECK ((accepted_at IS NULL) = (user_id IS NULL))
);
CREATE UNIQUE INDEX active_document_invitation ON document_access_grants(document_id, invited_email)
  WHERE revoked_at IS NULL;
CREATE INDEX document_grantee ON document_access_grants(document_id,user_id,workspace_id);
