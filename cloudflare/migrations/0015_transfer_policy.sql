-- Explicit restrictions for a workspace (empty document_id) or one document.
-- Both levels must authorize a transfer when both exist.
CREATE TABLE transfer_policy (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL DEFAULT '',
  ai_mode TEXT NOT NULL DEFAULT 'disabled' CHECK(ai_mode IN ('disabled','org','byok')),
  storage_allowed INTEGER NOT NULL DEFAULT 0 CHECK(storage_allowed IN (0,1)),
  PRIMARY KEY(workspace_id, document_id)
);
