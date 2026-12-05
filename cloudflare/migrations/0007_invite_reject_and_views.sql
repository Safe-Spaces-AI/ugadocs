-- UgaDocs metadata schema, migration 7:
-- Track declined/rejected team workspace invitations (`rejected_at`).

ALTER TABLE workspace_invites ADD COLUMN rejected_at TEXT;
