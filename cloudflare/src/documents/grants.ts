import type { D1Store, DocumentRow } from "../db/d1.ts";
import { randomId, sha256Hex } from "../security.ts";

export type GrantRole = "viewer" | "commenter" | "editor";

export function recipients(input: unknown): string[] {
  if (!Array.isArray(input) || input.length > 20) throw new Error("Invalid recipient count");
  const emails = new Set<string>();
  for (const value of input) {
    if (typeof value !== "string") throw new Error("Invalid recipient");
    const email = value.trim().toLowerCase();
    if (email.length > 254 || !/^[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)) {
      throw new Error("Invalid recipient");
    }
    emails.add(email);
  }
  return [...emails];
}

export async function issueGrant(store: D1Store, doc: DocumentRow, email: string, role: GrantRole, creator: string, days: number) {
  const now = new Date().toISOString();
  const id = randomId("grant", 16);
  const token = randomId("doc", 32);
  const expires = new Date(Date.now() + days * 86400000).toISOString();
  const hash = await sha256Hex(token);
  const [_, insert] = await store.db.batch([
    store.db.prepare(`UPDATE document_access_grants SET revoked_at=?, updated_at=?
      WHERE document_id=? AND workspace_id=? AND invited_email=? AND revoked_at IS NULL
      AND (expires_at<=? OR (delivery='failed' AND accepted_at IS NULL))`)
      .bind(now, now, doc.id, doc.workspace_id, email, now),
    store.db.prepare(`INSERT INTO document_access_grants
      (id,document_id,workspace_id,invited_email,role,token_hash,expires_at,created_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(document_id,invited_email) WHERE revoked_at IS NULL DO NOTHING`)
      .bind(id, doc.id, doc.workspace_id, email, role, hash, expires, creator, now, now),
  ]);
  return insert.meta.changes === 1 ? { id, token } : null;
}

export async function upsertGrant(
  store: D1Store,
  doc: DocumentRow,
  email: string,
  role: GrantRole,
  creator: string,
  days: number,
): Promise<{ id: string; token: string | null; alreadyAccepted: boolean; userId: string | null }> {
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + days * 86400000).toISOString();
  const existing = await store.db
    .prepare(
      `SELECT id, user_id, accepted_at FROM document_access_grants
       WHERE document_id=? AND workspace_id=? AND invited_email=? AND revoked_at IS NULL AND expires_at>?
       LIMIT 1`,
    )
    .bind(doc.id, doc.workspace_id, email, now)
    .first<{ id: string; user_id: string | null; accepted_at: string | null }>();

  if (existing && existing.accepted_at) {
    await store.db
      .prepare(`UPDATE document_access_grants SET role=?, expires_at=?, updated_at=? WHERE id=?`)
      .bind(role, expires, now, existing.id)
      .run();
    return { id: existing.id, token: null, alreadyAccepted: true, userId: existing.user_id };
  }

  const id = randomId("grant", 16);
  const token = randomId("doc", 32);
  const hash = await sha256Hex(token);
  await store.db.batch([
    store.db
      .prepare(
        `UPDATE document_access_grants SET revoked_at=?, updated_at=?
         WHERE document_id=? AND workspace_id=? AND invited_email=? AND revoked_at IS NULL`,
      )
      .bind(now, now, doc.id, doc.workspace_id, email),
    store.db
      .prepare(
        `INSERT INTO document_access_grants
         (id,document_id,workspace_id,invited_email,role,token_hash,expires_at,created_by,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .bind(id, doc.id, doc.workspace_id, email, role, hash, expires, creator, now, now),
  ]);
  return { id, token, alreadyAccepted: false, userId: null };
}

export async function acceptGrant(store: D1Store, token: string, userId: string) {
  const now = new Date().toISOString();
  return store.db.prepare(`UPDATE document_access_grants SET user_id=?,accepted_at=?,updated_at=?
    WHERE token_hash=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>?
    AND EXISTS (SELECT 1 FROM users WHERE id=? AND email_verified_at IS NOT NULL
      AND lower(email)=document_access_grants.invited_email)
    AND EXISTS (SELECT 1 FROM documents d WHERE d.id=document_access_grants.document_id
      AND d.workspace_id=document_access_grants.workspace_id)
    RETURNING document_id`).bind(userId, now, now, await sha256Hex(token), now, userId)
    .first<{ document_id: string }>();
}

export async function grantRole(store: D1Store, doc: DocumentRow, userId: string) {
  const row = await store.db.prepare(`SELECT g.role FROM document_access_grants g
    JOIN users u ON u.id=g.user_id AND lower(u.email)=g.invited_email AND u.email_verified_at IS NOT NULL
    WHERE g.document_id=? AND g.workspace_id=? AND g.user_id=? AND g.accepted_at IS NOT NULL
    AND g.revoked_at IS NULL AND g.expires_at>?`)
    .bind(doc.id, doc.workspace_id, userId, new Date().toISOString()).first<{role: GrantRole}>();
  return row?.role ?? null;
}

