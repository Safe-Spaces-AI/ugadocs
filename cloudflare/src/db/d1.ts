// SPDX-License-Identifier: Apache-2.0
// D1 metadata repository for UgaDocs.
//
// One module owns every SQL statement that touches the authoritative metadata
// database (`UGADOCS_DB`). Routes, services and admin tooling call these methods
// instead of composing SQL, so parameterization, workspace scoping and the exact
// column list live in one reviewable place.
//
// Rules enforced here:
// - every value is bound, never interpolated;
// - multi-statement invariants go through `batch()` (atomic in D1);
// - inserts used by the Durable Object migration are idempotent (`ON CONFLICT DO NOTHING`);
// - reads exclude soft-deleted rows unless a caller explicitly asks for them.

import { randomId, sha256Hex } from "../security.ts";

export interface UserRow {
  id: string;
  email: string;
  name: string;
  initials: string;
  color: string;
  role: string;
  platform_role: string;
  status: string;
  password_hash: string;
  password_salt: string;
  password_scheme: string;
  created_at: string;
  last_login_at: string | null;
  updated_at: string | null;
  email_verified_at?: string | null;
}

export interface AuthActionTokenRow {
  id: string;
  user_id: string;
  purpose: "email_verify" | "password_reset";
  token_hash: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface SessionRow {
  token_hash: string;
  user_id: string;
  expires_at: string;
  created_at: string;
  last_seen_at: string | null;
  user_agent: string | null;
  revoked_at: string | null;
}

export interface AgentTokenRow {
  id: string;
  name: string;
  owner_user_id: string;
  token_hash: string;
  role: string;
  scopes_json: string;
  workspace_id: string | null;
  rate_limit_per_min: number;
  expires_at: string | null;
  revoked: number;
  created_at: string;
  last_used_at: string | null;
  created_by: string | null;
  revoked_at: string | null;
}

export type WorkspaceKind = "personal" | "team";

export interface WorkspaceRow {
  id: string;
  name: string;
  slug: string | null;
  kind: WorkspaceKind;
  owner_user_id: string;
  org_ai_base_url: string | null;
  org_ai_model: string | null;
  org_ai_api_key: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface WorkspaceInviteRow {
  id: string;
  workspace_id: string;
  email: string;
  role: string;
  token_hash: string;
  invited_by: string;
  expires_at: string;
  accepted_at: string | null;
  rejected_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface WorkspaceMailRow {
  workspace_id: string;
  provider: "cloudflare" | "resend" | "postmark" | "mailgun" | "webhook";
  from_email: string;
  from_name: string | null;
  endpoint_url: string | null;
  api_key_enc: string | null;
  enabled: number;
  updated_by: string | null;
  updated_at: string;
}

export interface WorkspacePolicyRow {
  workspace_id: string;
  allowed_email_domains_json: string;
  allow_public_links: number;
  allow_personal_byok: number;
  require_encryption: number;
  sync_retention_days: number;
  updated_by: string | null;
  updated_at: string;
}

export interface WorkspaceStorageTargetRow {
  workspace_id: string;
  kind: "s3-compatible" | "r2-external" | "postgres-http" | "webhook-sync";
  endpoint_url: string;
  bucket_or_schema: string;
  region: string | null;
  credentials_enc: string | null;
  sync_mode: "mirror" | "archive" | "primary-external";
  enabled: number;
  last_sync_at: string | null;
  last_sync_status: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface DocumentDeliveryRow {
  id: string;
  document_id: string;
  workspace_id: string;
  sender_user_id: string | null;
  recipients_json: string;
  subject: string;
  channel: "mail" | "webhook" | "link";
  status: "sent" | "queued" | "failed";
  provider_message_id: string | null;
  error_message: string | null;
  created_at: string;
}

export interface CmsPostRow {
  id: string;
  kind: "blog" | "changelog";
  slug: string;
  title: string;
  summary: string;
  body_markdown: string;
  version_tag: string | null;
  category: string | null;
  status: "draft" | "published";
  author_user_id: string | null;
  author_name: string;
  published_at: string | null;
  read_count?: number;
  created_at: string;
  updated_at: string;
}

export interface CmsCommentRow {
  id: string;
  post_id: string;
  parent_id: string | null;
  author_user_id: string | null;
  author_name: string;
  body: string;
  status: "visible" | "hidden";
  created_at: string;
}

export interface MemberRow {
  workspace_id: string;
  user_id: string;
  role: string;
  created_at: string;
}

export interface DocumentRow {
  id: string;
  workspace_id: string;
  room_id: string;
  title: string;
  format: string;
  revision: number;
  r2_key: string | null;
  content_type: string;
  size_bytes: number;
  public_role: string | null;
  tags_json: string;
  fields_json: string;
  metadata_json: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  checksum_sha256: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  metadata_revision: number;
}

export interface VersionRow {
  id: string;
  document_id: string;
  revision: number;
  name: string;
  author_user_id: string | null;
  r2_key: string;
  size_bytes: number;
  created_at: string;
  r2_etag: string | null;
  checksum_sha256: string | null;
}

export interface ObjectRow {
  id: string;
  workspace_id: string;
  owner_user_id: string;
  r2_key: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  checksum_sha256: string | null;
  created_at: string;
  r2_etag: string | null;
  deleted_at: string | null;
}

export interface CommentRow {
  id: string;
  document_id: string;
  author_user_id: string | null;
  author_label: string;
  body: string;
  anchor_json: string | null;
  resolved: number;
  created_at: string;
  updated_at: string | null;
}

export interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  allowed_domains_json: string;
  enforce_org_ai_only: number;
  status: "active" | "suspended";
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrganizationMemberRow {
  org_id: string;
  user_id: string;
  role: "owner" | "admin" | "member";
  created_at: string;
}

export interface ProductReviewRow {
  id: string;
  author_name: string;
  author_email: string;
  avatar_url: string | null;
  rating: number;
  review_text: string;
  status: "approved" | "flagged" | "hidden";
  created_at: string;
}

export interface SiteContentRow {
  key: string;
  value: string;
  updated_by: string | null;
  updated_at: string;
}

export interface NewsletterSubscriberRow {
  id: string;
  email: string;
  name: string | null;
  source: "newsletter" | "review" | "signup" | "admin";
  unsubscribe_token: string;
  status: "active" | "unsubscribed";
  created_at: string;
  updated_at: string;
}

export interface AuditRow {
  id: string;
  workspace_id: string | null;
  document_id: string | null;
  actor_user_id: string | null;
  actor_label: string;
  action: string;
  detail_json: string;
  created_at: string;
  ip: string | null;
  user_agent: string | null;
  request_id: string | null;
}

export interface MigrationRunRow {
  id: string;
  store: string;
  source: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  counts_json: string;
  notes: string | null;
}

export interface TableCount {
  table: string;
  count: number;
}

export const DEFAULT_WORKSPACE_SLUG = "default";

export class D1Store {
  constructor(readonly db: D1Database) {}

  private stmt(sql: string, ...params: unknown[]): D1PreparedStatement {
    const prepared = this.db.prepare(sql);
    return params.length > 0 ? prepared.bind(...params) : prepared;
  }

  private async one<T>(sql: string, ...params: unknown[]): Promise<T | null> {
    return this.stmt(sql, ...params).first<T>();
  }

  private async all<T>(sql: string, ...params: unknown[]): Promise<T[]> {
    const result = await this.stmt(sql, ...params).all<T>();
    return result.results ?? [];
  }

  // -------------------------------------------------------------------------
  // Users
  // -------------------------------------------------------------------------

  getUserByEmail(email: string): Promise<UserRow | null> {
    return this.one<UserRow>("SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1", email.trim().toLowerCase());
  }

  getUserById(id: string): Promise<UserRow | null> {
    return this.one<UserRow>("SELECT * FROM users WHERE id = ? LIMIT 1", id);
  }

  countUsers(): Promise<number> {
    return this.one<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM users").then((r) => Number(r?.cnt ?? 0));
  }

  listUsers(limit = 200, offset = 0): Promise<UserRow[]> {
    return this.all<UserRow>(
      "SELECT * FROM users ORDER BY created_at ASC LIMIT ? OFFSET ?",
      Math.max(1, Math.min(1000, limit)),
      Math.max(0, offset),
    );
  }

  async createUser(input: {
    id?: string;
    email: string;
    name: string;
    initials: string;
    color: string;
    role?: string;
    platformRole?: string;
    passwordHash: string;
    passwordSalt: string;
    passwordScheme?: string;
    createdAt?: string;
  }): Promise<UserRow> {
    const id = input.id ?? randomId("usr");
    const now = input.createdAt ?? new Date().toISOString();
    await this.stmt(
      `INSERT INTO users (id, email, name, initials, color, role, platform_role, status,
                          password_hash, password_salt, password_scheme, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
      id,
      input.email.trim().toLowerCase(),
      input.name,
      input.initials,
      input.color,
      input.role ?? "editor",
      input.platformRole ?? "user",
      input.passwordHash,
      input.passwordSalt,
      input.passwordScheme ?? "pbkdf2-sha256-100000",
      now,
      now,
    ).run();
    const row = await this.getUserById(id);
    if (!row) throw new Error("user insert did not persist");
    return row;
  }

  /** Idempotent insert used by the Durable Object import. Returns true when a row was written. */
  async importUser(row: Omit<UserRow, "platform_role" | "status" | "password_scheme" | "last_login_at" | "updated_at"> & {
    platform_role?: string;
    status?: string;
    password_scheme?: string;
    last_login_at?: string | null;
    updated_at?: string | null;
  }): Promise<boolean> {
    const res = await this.stmt(
      `INSERT INTO users (id, email, name, initials, color, role, platform_role, status,
                          password_hash, password_salt, password_scheme, created_at, last_login_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      row.id,
      row.email.trim().toLowerCase(),
      row.name,
      row.initials,
      row.color,
      row.role,
      row.platform_role ?? "user",
      row.status ?? "active",
      row.password_hash,
      row.password_salt,
      row.password_scheme ?? "pbkdf2-sha256-100000",
      row.created_at,
      row.last_login_at ?? null,
      row.updated_at ?? row.created_at,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async recordLogin(userId: string): Promise<void> {
    const now = new Date().toISOString();
    await this.stmt("UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?", now, now, userId).run();
  }

  async setPlatformRole(userId: string, platformRole: string): Promise<boolean> {
    const res = await this.stmt(
      "UPDATE users SET platform_role = ?, updated_at = ? WHERE id = ?",
      platformRole,
      new Date().toISOString(),
      userId,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async setStatus(userId: string, status: string): Promise<boolean> {
    const res = await this.stmt(
      "UPDATE users SET status = ?, updated_at = ? WHERE id = ?",
      status,
      new Date().toISOString(),
      userId,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async countPlatformAdmins(): Promise<number> {
    const row = await this.one<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM users WHERE platform_role IN ('admin','superadmin') AND status = 'active'",
    );
    return Number(row?.cnt ?? 0);
  }

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  async createSession(input: {
    tokenHash: string;
    userId: string;
    expiresAt: string;
    createdAt?: string;
    userAgent?: string | null;
  }): Promise<void> {
    const now = input.createdAt ?? new Date().toISOString();
    await this.stmt(
      `INSERT INTO sessions (token_hash, user_id, expires_at, created_at, last_seen_at, user_agent)
       VALUES (?, ?, ?, ?, ?, ?)`,
      input.tokenHash,
      input.userId,
      input.expiresAt,
      now,
      now,
      input.userAgent ?? null,
    ).run();
  }

  async importSession(row: {
    token_hash: string;
    user_id: string;
    expires_at: string;
    created_at: string;
  }): Promise<boolean> {
    const res = await this.stmt(
      `INSERT INTO sessions (token_hash, user_id, expires_at, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(token_hash) DO NOTHING`,
      row.token_hash,
      row.user_id,
      row.expires_at,
      row.created_at,
      row.created_at,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  resolveSession(tokenHash: string): Promise<SessionRow | null> {
    return this.one<SessionRow>(
      "SELECT * FROM sessions WHERE token_hash = ? AND revoked_at IS NULL LIMIT 1",
      tokenHash,
    );
  }

  async touchSession(tokenHash: string): Promise<void> {
    await this.stmt(
      "UPDATE sessions SET last_seen_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
      new Date().toISOString(),
      tokenHash,
    ).run();
  }

  async revokeSession(tokenHash: string): Promise<void> {
    await this.stmt(
      "UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
      new Date().toISOString(),
      tokenHash,
    ).run();
  }

  async revokeUserSessions(userId: string): Promise<number> {
    const res = await this.stmt(
      "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
      new Date().toISOString(),
      userId,
    ).run();
    return res.meta?.changes ?? 0;
  }

  async purgeExpiredSessions(nowIso = new Date().toISOString()): Promise<number> {
    const res = await this.stmt(
      "DELETE FROM sessions WHERE expires_at < ? OR revoked_at IS NOT NULL",
      nowIso,
    ).run();
    return res.meta?.changes ?? 0;
  }

  listSessionsForUser(userId: string): Promise<SessionRow[]> {
    return this.all<SessionRow>(
      "SELECT * FROM sessions WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 50",
      userId,
    );
  }

  // -------------------------------------------------------------------------
  // Agent tokens
  // -------------------------------------------------------------------------

  async createAgentToken(input: {
    id?: string;
    name: string;
    ownerUserId: string;
    tokenHash: string;
    role: string;
    scopes: string[];
    workspaceId?: string | null;
    rateLimitPerMin?: number;
    expiresAt?: string | null;
    createdBy?: string | null;
  }): Promise<AgentTokenRow> {
    const id = input.id ?? randomId("agt");
    await this.stmt(
      `INSERT INTO agent_tokens (id, name, owner_user_id, token_hash, role, scopes_json,
                                 workspace_id, rate_limit_per_min, expires_at, revoked, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      id,
      input.name,
      input.ownerUserId,
      input.tokenHash,
      input.role,
      JSON.stringify(input.scopes),
      input.workspaceId ?? null,
      input.rateLimitPerMin ?? 60,
      input.expiresAt ?? null,
      new Date().toISOString(),
      input.createdBy ?? input.ownerUserId,
    ).run();
    const row = await this.one<AgentTokenRow>("SELECT * FROM agent_tokens WHERE id = ? LIMIT 1", id);
    if (!row) throw new Error("agent token insert did not persist");
    return row;
  }

  async importAgentToken(row: AgentTokenRow): Promise<boolean> {
    const res = await this.stmt(
      `INSERT INTO agent_tokens (id, name, owner_user_id, token_hash, role, scopes_json, workspace_id,
                                 rate_limit_per_min, expires_at, revoked, created_at, last_used_at, created_by, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      row.id,
      row.name,
      row.owner_user_id,
      row.token_hash,
      row.role,
      row.scopes_json,
      row.workspace_id,
      row.rate_limit_per_min,
      row.expires_at,
      row.revoked,
      row.created_at,
      row.last_used_at,
      row.created_by ?? row.owner_user_id,
      row.revoked_at ?? (row.revoked ? row.created_at : null),
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  getAgentTokenByHash(tokenHash: string): Promise<AgentTokenRow | null> {
    return this.one<AgentTokenRow>("SELECT * FROM agent_tokens WHERE token_hash = ? LIMIT 1", tokenHash);
  }

  listAgentTokens(ownerUserId: string, limit = 100): Promise<AgentTokenRow[]> {
    return this.all<AgentTokenRow>(
      "SELECT * FROM agent_tokens WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT ?",
      ownerUserId,
      Math.max(1, Math.min(500, limit)),
    );
  }

  listAllAgentTokens(limit = 500): Promise<AgentTokenRow[]> {
    return this.all<AgentTokenRow>("SELECT * FROM agent_tokens ORDER BY created_at DESC LIMIT ?", Math.max(1, Math.min(2000, limit)));
  }

  async revokeAgentToken(id: string, ownerUserId?: string): Promise<boolean> {
    const now = new Date().toISOString();
    const res = ownerUserId
      ? await this.stmt(
          "UPDATE agent_tokens SET revoked = 1, revoked_at = ? WHERE id = ? AND owner_user_id = ? AND revoked = 0",
          now,
          id,
          ownerUserId,
        ).run()
      : await this.stmt("UPDATE agent_tokens SET revoked = 1, revoked_at = ? WHERE id = ? AND revoked = 0", now, id).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async touchAgentToken(id: string): Promise<void> {
    await this.stmt("UPDATE agent_tokens SET last_used_at = ? WHERE id = ?", new Date().toISOString(), id).run();
  }

  // -------------------------------------------------------------------------
  // Workspaces and membership
  // -------------------------------------------------------------------------

  getWorkspaceById(id: string): Promise<WorkspaceRow | null> {
    return this.one<WorkspaceRow>("SELECT * FROM workspaces WHERE id = ? AND deleted_at IS NULL LIMIT 1", id);
  }

  getWorkspaceBySlug(slug: string): Promise<WorkspaceRow | null> {
    return this.one<WorkspaceRow>(
      "SELECT * FROM workspaces WHERE slug = ? AND deleted_at IS NULL LIMIT 1",
      slug,
    );
  }

  listWorkspacesForUser(userId: string): Promise<Array<WorkspaceRow & { member_role: string }>> {
    return this.all<WorkspaceRow & { member_role: string }>(
      `SELECT w.*, COALESCE(m.role, CASE WHEN w.owner_user_id = ? THEN 'owner' ELSE 'viewer' END) AS member_role
         FROM workspaces w
         LEFT JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = ?
        WHERE w.deleted_at IS NULL AND (w.owner_user_id = ? OR m.user_id IS NOT NULL)
        ORDER BY w.updated_at DESC`,
      userId,
      userId,
      userId,
    );
  }

  listAllWorkspaces(limit = 200): Promise<WorkspaceRow[]> {
    return this.all<WorkspaceRow>(
      "SELECT * FROM workspaces WHERE deleted_at IS NULL ORDER BY created_at ASC LIMIT ?",
      Math.max(1, Math.min(1000, limit)),
    );
  }

  async createWorkspace(input: {
    id?: string;
    name: string;
    slug?: string | null;
    kind?: WorkspaceKind;
    ownerUserId: string;
    orgAiBaseUrl?: string | null;
    orgAiModel?: string | null;
    orgAiApiKey?: string | null;
    createdAt?: string;
  }): Promise<WorkspaceRow> {
    const id = input.id ?? randomId("wsp");
    const now = input.createdAt ?? new Date().toISOString();
    const kind: WorkspaceKind = input.kind ?? "personal";
    await this.stmt(
      `INSERT INTO workspaces (id, name, slug, kind, owner_user_id, org_ai_base_url, org_ai_model, org_ai_api_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.name,
      input.slug ?? null,
      kind,
      input.ownerUserId,
      input.orgAiBaseUrl ?? null,
      input.orgAiModel ?? null,
      input.orgAiApiKey ?? null,
      now,
      now,
    ).run();
    const row = await this.getWorkspaceById(id);
    if (!row) throw new Error("workspace insert did not persist");
    return row;
  }

  async updateWorkspaceOrgAi(
    workspaceId: string,
    input: { baseUrl: string | null; model: string | null; apiKey?: string | null },
  ): Promise<WorkspaceRow | null> {
    const existing = await this.getWorkspaceById(workspaceId);
    if (!existing) return null;
    const nextApiKey = input.apiKey === undefined ? existing.org_ai_api_key : input.apiKey;
    await this.stmt(
      `UPDATE workspaces
          SET org_ai_base_url = ?, org_ai_model = ?, org_ai_api_key = ?, updated_at = ?
        WHERE id = ? AND deleted_at IS NULL`,
      input.baseUrl,
      input.model,
      nextApiKey,
      new Date().toISOString(),
      workspaceId,
    ).run();
    return this.getWorkspaceById(workspaceId);
  }

  getPersonalWorkspaceForUser(userId: string): Promise<WorkspaceRow | null> {
    return this.one<WorkspaceRow>(
      "SELECT * FROM workspaces WHERE owner_user_id = ? AND kind = 'personal' AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1",
      userId,
    );
  }

  // -------------------------------------------------------------------------
  // Workspace invitations
  // -------------------------------------------------------------------------

  async createWorkspaceInvite(input: {
    workspaceId: string;
    email: string;
    role: string;
    tokenHash: string;
    invitedBy: string;
    expiresAt: string;
  }): Promise<WorkspaceInviteRow> {
    const id = randomId("inv");
    const now = new Date().toISOString();
    await this.stmt(
      `INSERT INTO workspace_invites (id, workspace_id, email, role, token_hash, invited_by, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.workspaceId,
      input.email.trim().toLowerCase(),
      input.role,
      input.tokenHash,
      input.invitedBy,
      input.expiresAt,
      now,
    ).run();
    const row = await this.one<WorkspaceInviteRow>("SELECT * FROM workspace_invites WHERE id = ? LIMIT 1", id);
    if (!row) throw new Error("workspace invite insert did not persist");
    return row;
  }

  getWorkspaceInviteByHash(tokenHash: string): Promise<WorkspaceInviteRow | null> {
    return this.one<WorkspaceInviteRow>(
      "SELECT * FROM workspace_invites WHERE token_hash = ? LIMIT 1",
      tokenHash,
    );
  }

  getWorkspaceInviteById(workspaceId: string, inviteId: string): Promise<WorkspaceInviteRow | null> {
    return this.one<WorkspaceInviteRow>(
      "SELECT * FROM workspace_invites WHERE id = ? AND workspace_id = ? LIMIT 1",
      inviteId,
      workspaceId,
    );
  }

  async rotateWorkspaceInviteToken(workspaceId: string, inviteId: string, tokenHash: string, expiresAt: string): Promise<WorkspaceInviteRow | null> {
    await this.stmt(
      "UPDATE workspace_invites SET token_hash = ?, expires_at = ? WHERE id = ? AND workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL",
      tokenHash,
      expiresAt,
      inviteId,
      workspaceId,
    ).run();
    return this.getWorkspaceInviteById(workspaceId, inviteId);
  }

  listWorkspaceInvites(workspaceId: string): Promise<WorkspaceInviteRow[]> {
    return this.all<WorkspaceInviteRow>(
      `SELECT * FROM workspace_invites
        WHERE workspace_id = ? AND accepted_at IS NULL AND rejected_at IS NULL AND revoked_at IS NULL
        ORDER BY created_at DESC LIMIT 100`,
      workspaceId,
    );
  }

  listAllWorkspaceInvites(workspaceId: string): Promise<WorkspaceInviteRow[]> {
    return this.all<WorkspaceInviteRow>(
      `SELECT * FROM workspace_invites
        WHERE workspace_id = ?
        ORDER BY created_at DESC LIMIT 200`,
      workspaceId,
    );
  }

  async markWorkspaceInviteAccepted(inviteId: string): Promise<void> {
    await this.stmt(
      "UPDATE workspace_invites SET accepted_at = ? WHERE id = ? AND accepted_at IS NULL",
      new Date().toISOString(),
      inviteId,
    ).run();
  }

  async markWorkspaceInviteRejected(inviteId: string): Promise<boolean> {
    const res = await this.stmt(
      "UPDATE workspace_invites SET rejected_at = ? WHERE id = ? AND accepted_at IS NULL AND rejected_at IS NULL AND revoked_at IS NULL",
      new Date().toISOString(),
      inviteId,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async revokeWorkspaceInvite(workspaceId: string, inviteId: string): Promise<boolean> {
    const res = await this.stmt(
      "UPDATE workspace_invites SET revoked_at = ? WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL",
      new Date().toISOString(),
      inviteId,
      workspaceId,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // -------------------------------------------------------------------------
  // Workspace mail settings, guardrails/policies, external storage & deliveries
  // -------------------------------------------------------------------------

  getWorkspaceMail(workspaceId: string): Promise<WorkspaceMailRow | null> {
    return this.one<WorkspaceMailRow>("SELECT * FROM workspace_mail_settings WHERE workspace_id = ? LIMIT 1", workspaceId);
  }

  async upsertWorkspaceMail(input: {
    workspaceId: string;
    provider: WorkspaceMailRow["provider"];
    fromEmail: string;
    fromName?: string | null;
    endpointUrl?: string | null;
    apiKeyEnc?: string | null;
    enabled?: boolean;
    updatedBy?: string | null;
  }): Promise<WorkspaceMailRow> {
    const existing = await this.getWorkspaceMail(input.workspaceId);
    const keyEnc = input.apiKeyEnc === undefined ? (existing?.api_key_enc ?? null) : input.apiKeyEnc;
    const now = new Date().toISOString();
    await this.stmt(
      `INSERT INTO workspace_mail_settings (workspace_id, provider, from_email, from_name, endpoint_url, api_key_enc, enabled, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET
         provider = excluded.provider,
         from_email = excluded.from_email,
         from_name = excluded.from_name,
         endpoint_url = excluded.endpoint_url,
         api_key_enc = excluded.api_key_enc,
         enabled = excluded.enabled,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
      input.workspaceId,
      input.provider,
      input.fromEmail.trim(),
      input.fromName?.trim() || null,
      input.endpointUrl?.trim() || null,
      keyEnc,
      input.enabled === false ? 0 : 1,
      input.updatedBy ?? null,
      now,
    ).run();
    const row = await this.getWorkspaceMail(input.workspaceId);
    if (!row) throw new Error("workspace mail settings did not persist");
    return row;
  }

  async deleteWorkspaceMail(workspaceId: string): Promise<boolean> {
    const res = await this.stmt("DELETE FROM workspace_mail_settings WHERE workspace_id = ?", workspaceId).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  getWorkspacePolicy(workspaceId: string): Promise<WorkspacePolicyRow | null> {
    return this.one<WorkspacePolicyRow>("SELECT * FROM workspace_policies WHERE workspace_id = ? LIMIT 1", workspaceId);
  }

  async upsertWorkspacePolicy(input: {
    workspaceId: string;
    allowedEmailDomains: string[];
    allowPublicLinks: boolean;
    allowPersonalByok: boolean;
    requireEncryption: boolean;
    syncRetentionDays: number;
    updatedBy?: string | null;
  }): Promise<WorkspacePolicyRow> {
    const now = new Date().toISOString();
    const cleanDomains = Array.from(
      new Set(
        input.allowedEmailDomains
          .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
          .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)),
      ),
    );
    await this.stmt(
      `INSERT INTO workspace_policies (workspace_id, allowed_email_domains_json, allow_public_links, allow_personal_byok, require_encryption, sync_retention_days, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET
         allowed_email_domains_json = excluded.allowed_email_domains_json,
         allow_public_links = excluded.allow_public_links,
         allow_personal_byok = excluded.allow_personal_byok,
         require_encryption = excluded.require_encryption,
         sync_retention_days = excluded.sync_retention_days,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
      input.workspaceId,
      JSON.stringify(cleanDomains),
      input.allowPublicLinks ? 1 : 0,
      input.allowPersonalByok ? 1 : 0,
      input.requireEncryption ? 1 : 0,
      Math.max(1, Math.min(3650, Math.floor(input.syncRetentionDays || 90))),
      input.updatedBy ?? null,
      now,
    ).run();
    const row = await this.getWorkspacePolicy(input.workspaceId);
    if (!row) throw new Error("workspace policy did not persist");
    return row;
  }

  getWorkspaceStorageTarget(workspaceId: string): Promise<WorkspaceStorageTargetRow | null> {
    return this.one<WorkspaceStorageTargetRow>(
      "SELECT * FROM workspace_storage_targets WHERE workspace_id = ? LIMIT 1",
      workspaceId,
    );
  }

  async upsertWorkspaceStorageTarget(input: {
    workspaceId: string;
    kind: WorkspaceStorageTargetRow["kind"];
    endpointUrl: string;
    bucketOrSchema: string;
    region?: string | null;
    credentialsEnc?: string | null;
    syncMode?: WorkspaceStorageTargetRow["sync_mode"];
    enabled?: boolean;
    updatedBy?: string | null;
  }): Promise<WorkspaceStorageTargetRow> {
    const existing = await this.getWorkspaceStorageTarget(input.workspaceId);
    const credEnc = input.credentialsEnc === undefined ? (existing?.credentials_enc ?? null) : input.credentialsEnc;
    const now = new Date().toISOString();
    await this.stmt(
      `INSERT INTO workspace_storage_targets (workspace_id, kind, endpoint_url, bucket_or_schema, region, credentials_enc, sync_mode, enabled, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET
         kind = excluded.kind,
         endpoint_url = excluded.endpoint_url,
         bucket_or_schema = excluded.bucket_or_schema,
         region = excluded.region,
         credentials_enc = excluded.credentials_enc,
         sync_mode = excluded.sync_mode,
         enabled = excluded.enabled,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
      input.workspaceId,
      input.kind,
      input.endpointUrl.trim(),
      input.bucketOrSchema.trim(),
      input.region?.trim() || null,
      credEnc,
      input.syncMode ?? "mirror",
      input.enabled === false ? 0 : 1,
      input.updatedBy ?? null,
      now,
    ).run();
    const row = await this.getWorkspaceStorageTarget(input.workspaceId);
    if (!row) throw new Error("workspace storage target did not persist");
    return row;
  }

  async deleteWorkspaceStorageTarget(workspaceId: string): Promise<boolean> {
    const res = await this.stmt("DELETE FROM workspace_storage_targets WHERE workspace_id = ?", workspaceId).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async updateWorkspaceStorageSyncStatus(workspaceId: string, status: string): Promise<void> {
    await this.stmt(
      "UPDATE workspace_storage_targets SET last_sync_at = ?, last_sync_status = ? WHERE workspace_id = ?",
      new Date().toISOString(),
      status.slice(0, 200),
      workspaceId,
    ).run();
  }

  listRecentAuditEvents(limit = 100): Promise<AuditRow[]> {
    return this.all<AuditRow>(
      "SELECT * FROM audit_events ORDER BY created_at DESC LIMIT ?",
      Math.max(1, Math.min(500, limit)),
    );
  }

  // -------------------------------------------------------------------------
  // Dedicated CMS: Blog (`/blog`) & Changelog (`/changelog`)
  // -------------------------------------------------------------------------

  listCmsPosts(options: { kind?: "blog" | "changelog"; status?: "draft" | "published"; limit?: number } = {}): Promise<CmsPostRow[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.kind) {
      clauses.push("kind = ?");
      params.push(options.kind);
    }
    if (options.status) {
      clauses.push("status = ?");
      params.push(options.status);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(200, options.limit ?? 50));
    params.push(limit);
    return this.all<CmsPostRow>(
      `SELECT * FROM cms_posts ${where} ORDER BY COALESCE(published_at, created_at) DESC, created_at DESC LIMIT ?`,
      ...params,
    );
  }

  getCmsPostById(id: string): Promise<CmsPostRow | null> {
    return this.one<CmsPostRow>("SELECT * FROM cms_posts WHERE id = ? LIMIT 1", id);
  }

  getCmsPostBySlug(slug: string, onlyPublished = false): Promise<CmsPostRow | null> {
    return this.one<CmsPostRow>(
      onlyPublished
        ? "SELECT * FROM cms_posts WHERE slug = ? AND status = 'published' LIMIT 1"
        : "SELECT * FROM cms_posts WHERE slug = ? LIMIT 1",
      slug.trim().toLowerCase(),
    );
  }

  async createCmsPost(input: {
    kind: "blog" | "changelog";
    title: string;
    slug?: string;
    summary?: string;
    bodyMarkdown: string;
    versionTag?: string | null;
    category?: string | null;
    status?: "draft" | "published";
    authorUserId?: string | null;
    authorName?: string;
  }): Promise<CmsPostRow> {
    const id = randomId(input.kind === "changelog" ? "chg" : "blg");
    const now = new Date().toISOString();
    const baseSlug = (input.slug || input.title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || id;
    let slug = baseSlug;
    if (await this.getCmsPostBySlug(slug)) {
      slug = `${baseSlug}-${id.slice(-4)}`;
    }
    const status = input.status === "published" ? "published" : "draft";
    const publishedAt = status === "published" ? now : null;
    await this.stmt(
      `INSERT INTO cms_posts (id, kind, slug, title, summary, body_markdown, version_tag, category, status, author_user_id, author_name, published_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.kind,
      slug,
      input.title.trim().slice(0, 200),
      (input.summary || "").trim().slice(0, 500),
      input.bodyMarkdown,
      input.versionTag?.trim().slice(0, 40) || null,
      input.category?.trim().slice(0, 60) || null,
      status,
      input.authorUserId ?? null,
      (input.authorName || "Ugadocs Team").trim().slice(0, 120),
      publishedAt,
      now,
      now,
    ).run();
    const row = await this.getCmsPostById(id);
    if (!row) throw new Error("CMS post insert did not persist");
    return row;
  }

  async updateCmsPost(
    id: string,
    patch: {
      title?: string;
      slug?: string;
      summary?: string;
      bodyMarkdown?: string;
      versionTag?: string | null;
      category?: string | null;
      status?: "draft" | "published";
    },
  ): Promise<CmsPostRow | null> {
    const existing = await this.getCmsPostById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const nextStatus = patch.status ?? existing.status;
    const nextPublishedAt =
      nextStatus === "published" ? (existing.published_at || now) : existing.published_at;
    const nextSlug = patch.slug
      ? patch.slug
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 80) || existing.slug
      : existing.slug;
    await this.stmt(
      `UPDATE cms_posts
          SET title = ?, slug = ?, summary = ?, body_markdown = ?, version_tag = ?, category = ?, status = ?, published_at = ?, updated_at = ?
        WHERE id = ?`,
      (patch.title ?? existing.title).trim().slice(0, 200),
      nextSlug,
      (patch.summary ?? existing.summary).trim().slice(0, 500),
      patch.bodyMarkdown ?? existing.body_markdown,
      patch.versionTag === undefined ? existing.version_tag : patch.versionTag?.trim().slice(0, 40) || null,
      patch.category === undefined ? existing.category : patch.category?.trim().slice(0, 60) || null,
      nextStatus,
      nextPublishedAt,
      now,
      id,
    ).run();
    return this.getCmsPostById(id);
  }

  async deleteCmsPost(id: string): Promise<boolean> {
    const res = await this.stmt("DELETE FROM cms_posts WHERE id = ?", id).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async incrementCmsPostReads(postId: string): Promise<number> {
    await this.stmt(
      "UPDATE cms_posts SET read_count = COALESCE(read_count, 0) + 1 WHERE id = ?",
      postId,
    ).run();
    const row = await this.one<{ read_count: number }>(
      "SELECT COALESCE(read_count, 0) AS read_count FROM cms_posts WHERE id = ? LIMIT 1",
      postId,
    );
    return Number(row?.read_count ?? 0);
  }

  async listCmsCommentCounts(): Promise<Record<string, number>> {
    const rows = await this.all<{ post_id: string; cnt: number }>(
      "SELECT post_id, COUNT(*) AS cnt FROM cms_comments WHERE status = 'visible' GROUP BY post_id",
    );
    const out: Record<string, number> = {};
    for (const r of rows) out[r.post_id] = Number(r.cnt ?? 0);
    return out;
  }

  listCmsComments(postId: string, limit = 250): Promise<CmsCommentRow[]> {
    return this.all<CmsCommentRow>(
      "SELECT * FROM cms_comments WHERE post_id = ? AND status = 'visible' ORDER BY created_at ASC LIMIT ?",
      postId,
      Math.max(1, Math.min(500, limit)),
    );
  }

  getCmsCommentById(id: string): Promise<CmsCommentRow | null> {
    return this.one<CmsCommentRow>("SELECT * FROM cms_comments WHERE id = ? LIMIT 1", id);
  }

  async createCmsComment(input: {
    postId: string;
    parentId?: string | null;
    authorUserId?: string | null;
    authorName: string;
    body: string;
  }): Promise<CmsCommentRow> {
    const id = randomId("cmtc", 10);
    const now = new Date().toISOString();
    const authorName = input.authorName.trim().slice(0, 60);
    const body = input.body.trim().slice(0, 2000);
    if (!authorName || authorName.length < 2) {
      throw new Error("Author name must be at least 2 characters.");
    }
    if (!body || body.length < 2) {
      throw new Error("Comment body must be at least 2 characters.");
    }
    let parentId: string | null = input.parentId?.trim() || null;
    if (parentId) {
      const parent = await this.getCmsCommentById(parentId);
      if (!parent || parent.post_id !== input.postId || parent.status !== "visible") {
        throw new Error("Parent comment not found on this post.");
      }
    }
    await this.stmt(
      `INSERT INTO cms_comments (id, post_id, parent_id, author_user_id, author_name, body, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'visible', ?)`,
      id,
      input.postId,
      parentId,
      input.authorUserId ?? null,
      authorName,
      body,
      now,
    ).run();
    const created = await this.getCmsCommentById(id);
    if (!created) throw new Error("Failed to persist blog comment.");
    return created;
  }

  async recordDocumentDelivery(input: {
    documentId: string;
    workspaceId: string;
    senderUserId?: string | null;
    recipients: string[];
    subject: string;
    channel: DocumentDeliveryRow["channel"];
    status: DocumentDeliveryRow["status"];
    providerMessageId?: string | null;
    errorMessage?: string | null;
  }): Promise<DocumentDeliveryRow> {
    const id = randomId("dlv");
    const now = new Date().toISOString();
    await this.stmt(
      `INSERT INTO document_deliveries (id, document_id, workspace_id, sender_user_id, recipients_json, subject, channel, status, provider_message_id, error_message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.documentId,
      input.workspaceId,
      input.senderUserId ?? null,
      JSON.stringify(input.recipients),
      input.subject.slice(0, 200),
      input.channel,
      input.status,
      input.providerMessageId ?? null,
      input.errorMessage?.slice(0, 500) ?? null,
      now,
    ).run();
    const row = await this.one<DocumentDeliveryRow>("SELECT * FROM document_deliveries WHERE id = ? LIMIT 1", id);
    if (!row) throw new Error("document delivery record did not persist");
    return row;
  }

  listDocumentDeliveries(documentId: string, limit = 50): Promise<DocumentDeliveryRow[]> {
    return this.all<DocumentDeliveryRow>(
      "SELECT * FROM document_deliveries WHERE document_id = ? ORDER BY created_at DESC LIMIT ?",
      documentId,
      Math.max(1, Math.min(200, limit)),
    );
  }

  async importWorkspace(row: WorkspaceRow): Promise<boolean> {
    const res = await this.stmt(
      `INSERT INTO workspaces (id, name, slug, owner_user_id, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      row.id,
      row.name,
      row.slug,
      row.owner_user_id,
      row.created_at,
      row.updated_at,
      row.deleted_at,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  getMembership(workspaceId: string, userId: string): Promise<MemberRow | null> {
    return this.one<MemberRow>(
      "SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1",
      workspaceId,
      userId,
    );
  }

  listMembers(workspaceId: string): Promise<Array<MemberRow & { email: string; name: string }>> {
    return this.all<MemberRow & { email: string; name: string }>(
      `SELECT m.*, u.email, u.name
         FROM workspace_members m JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = ?
        ORDER BY m.created_at ASC`,
      workspaceId,
    );
  }

  async upsertMember(workspaceId: string, userId: string, role: string): Promise<void> {
    await this.stmt(
      `INSERT INTO workspace_members (workspace_id, user_id, role, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = excluded.role`,
      workspaceId,
      userId,
      role,
      new Date().toISOString(),
    ).run();
  }

  async removeMember(workspaceId: string, userId: string): Promise<boolean> {
    const res = await this.stmt(
      "DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?",
      workspaceId,
      userId,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async countWorkspaceMembers(workspaceId: string): Promise<number> {
    const row = await this.one<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM workspace_members WHERE workspace_id = ?",
      workspaceId,
    );
    return Number(row?.cnt ?? 0);
  }

  // -------------------------------------------------------------------------
  // Documents
  // -------------------------------------------------------------------------

  getDocumentById(id: string, includeDeleted = false): Promise<DocumentRow | null> {
    return this.one<DocumentRow>(
      includeDeleted
        ? "SELECT * FROM documents WHERE id = ? LIMIT 1"
        : "SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL LIMIT 1",
      id,
    );
  }

  getDocumentByRoom(roomId: string, includeDeleted = false): Promise<DocumentRow | null> {
    return this.one<DocumentRow>(
      includeDeleted
        ? "SELECT * FROM documents WHERE room_id = ? LIMIT 1"
        : "SELECT * FROM documents WHERE room_id = ? AND deleted_at IS NULL LIMIT 1",
      roomId,
    );
  }

  listDocuments(workspaceId: string, tag?: string, limit = 200): Promise<DocumentRow[]> {
    const limitClamped = Math.max(1, Math.min(1000, limit));
    if (tag) {
      return this.all<DocumentRow>(
        `SELECT * FROM documents
          WHERE workspace_id = ? AND deleted_at IS NULL AND tags_json LIKE ?
          ORDER BY updated_at DESC LIMIT ?`,
        workspaceId,
        `%"${tag.replaceAll('"', '')}"%`,
        limitClamped,
      );
    }
    return this.all<DocumentRow>(
      `SELECT * FROM documents
        WHERE workspace_id = ? AND deleted_at IS NULL
        ORDER BY updated_at DESC LIMIT ?`,
      workspaceId,
      limitClamped,
    );
  }

  async createDocument(input: {
    id?: string;
    workspaceId: string;
    roomId?: string;
    title: string;
    format: string;
    revision?: number;
    r2Key?: string | null;
    contentType?: string;
    sizeBytes?: number;
    publicRole?: string | null;
    tags?: string[];
    fields?: unknown[];
    metadata?: Record<string, unknown>;
    createdBy?: string | null;
    checksum?: string | null;
    createdAt?: string;
  }): Promise<DocumentRow> {
    const id = input.id ?? randomId("doc");
    const now = input.createdAt ?? new Date().toISOString();
    await this.stmt(
      `INSERT INTO documents (id, workspace_id, room_id, title, format, revision, r2_key, content_type,
                              size_bytes, public_role, tags_json, fields_json, metadata_json, created_by,
                              created_at, updated_at, checksum_sha256, metadata_revision)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      id,
      input.workspaceId,
      input.roomId ?? randomId("room"),
      input.title,
      input.format,
      input.revision ?? 1,
      input.r2Key ?? null,
      input.contentType ?? "text/markdown; charset=utf-8",
      input.sizeBytes ?? 0,
      input.publicRole ?? null,
      JSON.stringify(input.tags ?? []),
      JSON.stringify(input.fields ?? []),
      JSON.stringify(input.metadata ?? {}),
      input.createdBy ?? null,
      now,
      now,
      input.checksum ?? null,
    ).run();
    const row = await this.getDocumentById(id);
    if (!row) throw new Error("document insert did not persist");
    return row;
  }

  async importDocument(row: DocumentRow): Promise<boolean> {
    const res = await this.stmt(
      `INSERT INTO documents (id, workspace_id, room_id, title, format, revision, r2_key, content_type,
                              size_bytes, public_role, tags_json, fields_json, metadata_json, created_by,
                              created_at, updated_at, checksum_sha256, deleted_at, deleted_by, metadata_revision)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      row.id,
      row.workspace_id,
      row.room_id,
      row.title,
      row.format,
      row.revision,
      row.r2_key,
      row.content_type,
      row.size_bytes,
      row.public_role,
      row.tags_json,
      row.fields_json,
      row.metadata_json,
      row.created_by,
      row.created_at,
      row.updated_at,
      row.checksum_sha256,
      row.deleted_at,
      row.deleted_by,
      row.metadata_revision ?? 0,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  /**
   * Updates a document's metadata (never its payload) with optimistic concurrency.
   * Returns the updated row, or null when `expectedRevision` no longer matches.
   */
  async updateDocument(
    id: string,
    patch: {
      workspaceId?: string;
      title?: string;
      format?: string;
      revision?: number;
      r2Key?: string | null;
      contentType?: string;
      sizeBytes?: number;
      publicRole?: string | null;
      tags?: string[];
      fields?: unknown[];
      metadata?: Record<string, unknown>;
      checksum?: string | null;
      expectedRevision?: number;
    },
  ): Promise<DocumentRow | null> {
    const existing = await this.getDocumentById(id);
    if (!existing) return null;
    if (patch.expectedRevision !== undefined && patch.expectedRevision !== existing.revision) {
      return null;
    }
    const nextRevision = patch.revision ?? existing.revision;
    const res = await this.stmt(
      `UPDATE documents
          SET workspace_id = ?, title = ?, format = ?, revision = ?, r2_key = ?, content_type = ?, size_bytes = ?,
              public_role = ?, tags_json = ?, fields_json = ?, metadata_json = ?, checksum_sha256 = ?,
              metadata_revision = metadata_revision + 1, updated_at = ?
        WHERE id = ? AND revision = ? AND deleted_at IS NULL`,
      patch.workspaceId ?? existing.workspace_id,
      patch.title ?? existing.title,
      patch.format ?? existing.format,
      nextRevision,
      patch.r2Key !== undefined ? patch.r2Key : existing.r2_key,
      patch.contentType ?? existing.content_type,
      patch.sizeBytes ?? existing.size_bytes,
      patch.publicRole !== undefined ? patch.publicRole : existing.public_role,
      JSON.stringify(patch.tags ?? JSON.parse(existing.tags_json)),
      JSON.stringify(patch.fields ?? JSON.parse(existing.fields_json)),
      JSON.stringify(patch.metadata ?? JSON.parse(existing.metadata_json)),
      patch.checksum !== undefined ? patch.checksum : existing.checksum_sha256,
      new Date().toISOString(),
      id,
      existing.revision,
    ).run();
    if ((res.meta?.changes ?? 0) === 0) return null;
    return this.getDocumentById(id);
  }

  async softDeleteDocument(id: string, deletedBy: string | null): Promise<boolean> {
    const res = await this.stmt(
      "UPDATE documents SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
      new Date().toISOString(),
      deletedBy,
      new Date().toISOString(),
      id,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // -------------------------------------------------------------------------
  // Document versions
  // -------------------------------------------------------------------------

  listVersions(documentId: string, limit = 25): Promise<VersionRow[]> {
    return this.all<VersionRow>(
      "SELECT * FROM document_versions WHERE document_id = ? ORDER BY created_at DESC LIMIT ?",
      documentId,
      Math.max(1, Math.min(200, limit)),
    );
  }

  getVersion(documentId: string, versionId: string): Promise<VersionRow | null> {
    return this.one<VersionRow>(
      "SELECT * FROM document_versions WHERE document_id = ? AND id = ? LIMIT 1",
      documentId,
      versionId,
    );
  }

  async createVersion(input: {
    id?: string;
    documentId: string;
    revision: number;
    name: string;
    authorUserId?: string | null;
    r2Key: string;
    sizeBytes?: number;
    r2Etag?: string | null;
    checksum?: string | null;
    createdAt?: string;
  }): Promise<VersionRow> {
    const id = input.id ?? randomId("ver");
    await this.stmt(
      `INSERT INTO document_versions (id, document_id, revision, name, author_user_id, r2_key,
                                      size_bytes, created_at, r2_etag, checksum_sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.documentId,
      input.revision,
      input.name,
      input.authorUserId ?? null,
      input.r2Key,
      input.sizeBytes ?? 0,
      input.createdAt ?? new Date().toISOString(),
      input.r2Etag ?? null,
      input.checksum ?? null,
    ).run();
    const row = await this.one<VersionRow>("SELECT * FROM document_versions WHERE id = ? LIMIT 1", id);
    if (!row) throw new Error("version insert did not persist");
    return row;
  }

  async importVersion(row: VersionRow): Promise<boolean> {
    const res = await this.stmt(
      `INSERT INTO document_versions (id, document_id, revision, name, author_user_id, r2_key,
                                      size_bytes, created_at, r2_etag, checksum_sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      row.id,
      row.document_id,
      row.revision,
      row.name,
      row.author_user_id,
      row.r2_key,
      row.size_bytes,
      row.created_at,
      row.r2_etag,
      row.checksum_sha256,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // -------------------------------------------------------------------------
  // R2 object metadata
  // -------------------------------------------------------------------------

  async recordObject(input: {
    id?: string;
    workspaceId: string;
    ownerUserId: string;
    r2Key: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
    checksum?: string | null;
    r2Etag?: string | null;
    createdAt?: string;
  }): Promise<ObjectRow> {
    const id = input.id ?? randomId("file");
    await this.stmt(
      `INSERT INTO object_metadata (id, workspace_id, owner_user_id, r2_key, filename, content_type,
                                    size_bytes, checksum_sha256, created_at, r2_etag)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.workspaceId,
      input.ownerUserId,
      input.r2Key,
      input.filename,
      input.contentType,
      input.sizeBytes,
      input.checksum ?? null,
      input.createdAt ?? new Date().toISOString(),
      input.r2Etag ?? null,
    ).run();
    const row = await this.one<ObjectRow>("SELECT * FROM object_metadata WHERE id = ? LIMIT 1", id);
    if (!row) throw new Error("object metadata insert did not persist");
    return row;
  }

  getObject(id: string, ownerUserId?: string): Promise<ObjectRow | null> {
    return ownerUserId
      ? this.one<ObjectRow>(
          "SELECT * FROM object_metadata WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL LIMIT 1",
          id,
          ownerUserId,
        )
      : this.one<ObjectRow>("SELECT * FROM object_metadata WHERE id = ? AND deleted_at IS NULL LIMIT 1", id);
  }

  listObjects(ownerUserId: string, limit = 100, cursor?: string | null): Promise<ObjectRow[]> {
    if (cursor) {
      return this.all<ObjectRow>(
        `SELECT * FROM object_metadata
          WHERE owner_user_id = ? AND deleted_at IS NULL AND created_at < ?
          ORDER BY created_at DESC LIMIT ?`,
        ownerUserId,
        cursor,
        Math.max(1, Math.min(200, limit)),
      );
    }
    return this.all<ObjectRow>(
      `SELECT * FROM object_metadata
        WHERE owner_user_id = ? AND deleted_at IS NULL
        ORDER BY created_at DESC LIMIT ?`,
      ownerUserId,
      Math.max(1, Math.min(200, limit)),
    );
  }

  async softDeleteObject(id: string, ownerUserId: string): Promise<boolean> {
    const res = await this.stmt(
      "UPDATE object_metadata SET deleted_at = ? WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL",
      new Date().toISOString(),
      id,
      ownerUserId,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // -------------------------------------------------------------------------
  // Comments
  // -------------------------------------------------------------------------

  listComments(documentId: string): Promise<CommentRow[]> {
    return this.all<CommentRow>(
      "SELECT * FROM comments WHERE document_id = ? ORDER BY created_at ASC",
      documentId,
    );
  }

  async addComment(input: {
    id?: string;
    documentId: string;
    authorUserId?: string | null;
    authorLabel: string;
    body: string;
    anchor?: unknown;
    createdAt?: string;
  }): Promise<CommentRow> {
    const id = input.id ?? randomId("cmt");
    await this.stmt(
      `INSERT INTO comments (id, document_id, author_user_id, author_label, body, anchor_json, resolved, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      id,
      input.documentId,
      input.authorUserId ?? null,
      input.authorLabel,
      input.body,
      input.anchor ? JSON.stringify(input.anchor) : null,
      input.createdAt ?? new Date().toISOString(),
    ).run();
    const row = await this.one<CommentRow>("SELECT * FROM comments WHERE id = ? LIMIT 1", id);
    if (!row) throw new Error("comment insert did not persist");
    return row;
  }

  async importComment(row: CommentRow): Promise<boolean> {
    const res = await this.stmt(
      `INSERT INTO comments (id, document_id, author_user_id, author_label, body, anchor_json, resolved, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      row.id,
      row.document_id,
      row.author_user_id,
      row.author_label,
      row.body,
      row.anchor_json,
      row.resolved,
      row.created_at,
      row.updated_at,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // -------------------------------------------------------------------------
  // Audit
  // -------------------------------------------------------------------------

  async recordAudit(input: {
    id?: string;
    workspaceId?: string | null;
    documentId?: string | null;
    actorUserId?: string | null;
    actorLabel: string;
    action: string;
    detail?: Record<string, unknown>;
    ip?: string | null;
    userAgent?: string | null;
    requestId?: string | null;
  }): Promise<string> {
    const id = input.id ?? randomId("aud");
    const createdAt = new Date().toISOString();
    const detailJson = JSON.stringify(input.detail ?? {});
    const scopeKey = input.workspaceId ?? "__global__";
    const prevRow = input.workspaceId
      ? await this.one<{ event_hash: string | null }>(
          "SELECT event_hash FROM audit_events WHERE workspace_id = ? AND event_hash IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1",
          input.workspaceId,
        )
      : null;
    const prevHash = prevRow?.event_hash ?? "GENESIS";
    const canonical = [
      prevHash,
      id,
      scopeKey,
      input.documentId ?? "",
      input.actorUserId ?? "",
      input.actorLabel,
      input.action,
      detailJson,
      createdAt,
    ].join("|");
    const eventHash = await sha256Hex(canonical);
    await this.stmt(
      `INSERT INTO audit_events (id, workspace_id, document_id, actor_user_id, actor_label, action,
                                 detail_json, created_at, ip, user_agent, request_id, prev_hash, event_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.workspaceId ?? null,
      input.documentId ?? null,
      input.actorUserId ?? null,
      input.actorLabel,
      input.action,
      detailJson,
      createdAt,
      input.ip ?? null,
      input.userAgent ?? null,
      input.requestId ?? null,
      prevHash,
      eventHash,
    ).run();
    return id;
  }

  async verifyWorkspaceAuditChain(workspaceId: string): Promise<{
    valid: boolean;
    checked: number;
    brokenAtId: string | null;
    reason: string | null;
  }> {
    const rows = await this.all<{
      id: string;
      workspace_id: string | null;
      document_id: string | null;
      actor_user_id: string | null;
      actor_label: string;
      action: string;
      detail_json: string;
      created_at: string;
      prev_hash: string | null;
      event_hash: string | null;
    }>(
      "SELECT id, workspace_id, document_id, actor_user_id, actor_label, action, detail_json, created_at, prev_hash, event_hash FROM audit_events WHERE workspace_id = ? AND event_hash IS NOT NULL ORDER BY created_at ASC, id ASC",
      workspaceId,
    );
    let expectedPrev = "GENESIS";
    for (const r of rows) {
      if ((r.prev_hash ?? "") !== expectedPrev) {
        return { valid: false, checked: rows.length, brokenAtId: r.id, reason: "prev_hash mismatch" };
      }
      const canonical = [
        expectedPrev,
        r.id,
        r.workspace_id ?? "__global__",
        r.document_id ?? "",
        r.actor_user_id ?? "",
        r.actor_label,
        r.action,
        r.detail_json ?? "{}",
        r.created_at,
      ].join("|");
      const computed = await sha256Hex(canonical);
      if (computed !== r.event_hash) {
        return { valid: false, checked: rows.length, brokenAtId: r.id, reason: "event_hash tampered" };
      }
      expectedPrev = r.event_hash;
    }
    return { valid: true, checked: rows.length, brokenAtId: null, reason: null };
  }

  // -------------------------------------------------------------------------
  // First-class Organizations (multi-tenant isolation) & Distributed Rate Limits
  // -------------------------------------------------------------------------

  async createOrganization(input: {
    name: string;
    slug?: string;
    allowedDomains?: string[];
    enforceOrgAiOnly?: boolean;
    ownerUserId: string;
  }): Promise<OrganizationRow> {
    const id = randomId("org", 10);
    const now = new Date().toISOString();
    const cleanName = input.name.trim().slice(0, 100);
    if (cleanName.length < 2) throw new Error("Organization name must be at least 2 characters.");
    const baseSlug = (input.slug || cleanName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || id;
    const slug = (await this.one("SELECT id FROM organizations WHERE slug = ? LIMIT 1", baseSlug))
      ? `${baseSlug}-${id.slice(-4)}`
      : baseSlug;
    const domains = (input.allowedDomains ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean);
    await this.db.batch([
      this.stmt(
        `INSERT INTO organizations (id, name, slug, allowed_domains_json, enforce_org_ai_only, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        id,
        cleanName,
        slug,
        JSON.stringify(domains),
        input.enforceOrgAiOnly ? 1 : 0,
        input.ownerUserId,
        now,
        now,
      ),
      this.stmt(
        `INSERT INTO organization_members (org_id, user_id, role, created_at)
         VALUES (?, ?, 'owner', ?)`,
        id,
        input.ownerUserId,
        now,
      ),
    ]);
    const row = await this.getOrganizationById(id);
    if (!row) throw new Error("Failed to create organization.");
    return row;
  }

  getOrganizationById(id: string): Promise<OrganizationRow | null> {
    return this.one<OrganizationRow>("SELECT * FROM organizations WHERE id = ? LIMIT 1", id);
  }

  listOrganizationsForUser(userId: string): Promise<Array<OrganizationRow & { member_role: string }>> {
    return this.all<OrganizationRow & { member_role: string }>(
      `SELECT o.*, m.role AS member_role
         FROM organizations o
         JOIN organization_members m ON m.org_id = o.id
        WHERE m.user_id = ?
        ORDER BY o.created_at DESC`,
      userId,
    );
  }

  async getOrganizationMemberRole(orgId: string, userId: string): Promise<"owner" | "admin" | "member" | null> {
    const row = await this.one<{ role: "owner" | "admin" | "member" }>(
      "SELECT role FROM organization_members WHERE org_id = ? AND user_id = ? LIMIT 1",
      orgId,
      userId,
    );
    return row?.role ?? null;
  }

  async consumeDistributedRateLimit(
    bucketKey: string,
    limit: number,
    windowMs: number,
  ): Promise<{ allowed: boolean; remaining: number; resetAt: number; retryAfterSec: number }> {
    const now = Date.now();
    const cutoff = now - windowMs;
    const row = await this.one<{ count: number; window_start_ms: number }>(
      `INSERT INTO rate_limits (bucket_key, count, window_start_ms)
       VALUES (?, 1, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start_ms <= ? THEN 1 ELSE rate_limits.count + 1 END,
         window_start_ms = CASE WHEN rate_limits.window_start_ms <= ? THEN ? ELSE rate_limits.window_start_ms END
       RETURNING count, window_start_ms`,
      bucketKey,
      now,
      cutoff,
      cutoff,
      now,
    );
    const count = Number(row?.count ?? 1);
    const start = Number(row?.window_start_ms ?? now);
    const resetAt = start + windowMs;
    const allowed = count <= limit;
    return {
      allowed,
      remaining: Math.max(0, limit - count),
      resetAt,
      retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((resetAt - now) / 1000)),
    };
  }

  // -------------------------------------------------------------------------
  // Sign-up Email Verification & Password Reset (10-minute single-use tokens)
  // -------------------------------------------------------------------------

  async createAuthActionToken(input: {
    userId: string;
    purpose: "email_verify" | "password_reset";
    ttlMs?: number;
  }): Promise<{ id: string; rawToken: string; expiresAt: string }> {
    const ttlMs = input.ttlMs ?? 10 * 60 * 1000; // 10 minutes default
    const id = randomId("atk", 10);
    const rawToken = randomId(input.purpose === "email_verify" ? "ugv" : "ugr", 24);
    const tokenHash = await sha256Hex(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
    // Invalidate any prior unused tokens for the same user + purpose so only the latest link works
    await this.db.batch([
      this.stmt(
        "UPDATE auth_action_tokens SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL",
        now.toISOString(),
        input.userId,
        input.purpose,
      ),
      this.stmt(
        `INSERT INTO auth_action_tokens (id, user_id, purpose, token_hash, expires_at, used_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
        id,
        input.userId,
        input.purpose,
        tokenHash,
        expiresAt,
        now.toISOString(),
      ),
    ]);
    return { id, rawToken, expiresAt };
  }

  /**
   * Atomically consumes a 10-minute single-use token. Once tapped, `used_at` is set
   * so any second tap fails immediately.
   */
  async consumeAuthActionToken(
    rawToken: string,
    expectedPurpose: "email_verify" | "password_reset",
    nowMs = Date.now(),
  ): Promise<{ ok: true; userId: string } | { ok: false; reason: "invalid" | "used" | "expired" }> {
    const tokenHash = await sha256Hex(rawToken.trim());
    const row = await this.one<AuthActionTokenRow>(
      "SELECT * FROM auth_action_tokens WHERE token_hash = ? AND purpose = ? LIMIT 1",
      tokenHash,
      expectedPurpose,
    );
    if (!row) return { ok: false, reason: "invalid" };
    if (row.used_at) return { ok: false, reason: "used" };
    if (Date.parse(row.expires_at) <= nowMs) return { ok: false, reason: "expired" };
    const nowIso = new Date(nowMs).toISOString();
    const res = await this.stmt(
      "UPDATE auth_action_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL",
      nowIso,
      row.id,
    ).run();
    if ((res.meta?.changes ?? 0) === 0) return { ok: false, reason: "used" };
    return { ok: true, userId: row.user_id };
  }

  async markUserEmailVerified(userId: string): Promise<void> {
    const now = new Date().toISOString();
    await this.stmt(
      "UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?",
      now,
      now,
      userId,
    ).run();
  }

  async updateUserPasswordAndRevokeSessions(
    userId: string,
    passwordHash: string,
    passwordSalt: string,
    passwordScheme = "pbkdf2-sha256-100k",
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.db.batch([
      this.stmt(
        "UPDATE users SET password_hash = ?, password_salt = ?, password_scheme = ?, updated_at = ? WHERE id = ?",
        passwordHash,
        passwordSalt,
        passwordScheme,
        now,
        userId,
      ),
      this.stmt("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", now, userId),
    ]);
  }

  // -------------------------------------------------------------------------
  // First-party privacy-safe site metrics (aggregate daily counters, zero PII)
  // -------------------------------------------------------------------------

  async recordSiteMetric(eventName: string, path: string): Promise<void> {
    const now = new Date().toISOString();
    const day = now.slice(0, 10);
    const cleanEvent = eventName.trim().slice(0, 40) || "page_view";
    const cleanPath = (path.trim().split("?")[0] || "/").slice(0, 120);
    await this.stmt(
      `INSERT INTO site_metrics (day_utc, event_name, path, count, updated_at)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(day_utc, event_name, path) DO UPDATE SET
         count = site_metrics.count + 1,
         updated_at = excluded.updated_at`,
      day,
      cleanEvent,
      cleanPath,
      now,
    ).run();
  }

  async getSiteMetricsSummary(days = 30): Promise<{
    totalsByEvent: Record<string, number>;
    topPaths: Array<{ path: string; count: number }>;
    daily: Array<{ day: string; eventName: string; path: string; count: number }>;
  }> {
    const cutoff = new Date(Date.now() - Math.max(1, Math.min(365, days)) * 86_400_000).toISOString().slice(0, 10);
    const rows = await this.all<{ day_utc: string; event_name: string; path: string; count: number }>(
      "SELECT day_utc, event_name, path, count FROM site_metrics WHERE day_utc >= ? ORDER BY day_utc DESC, count DESC LIMIT 500",
      cutoff,
    );
    const totalsByEvent: Record<string, number> = {};
    const pathCounts = new Map<string, number>();
    for (const r of rows) {
      const c = Number(r.count ?? 0);
      totalsByEvent[r.event_name] = (totalsByEvent[r.event_name] ?? 0) + c;
      if (r.event_name === "page_view") {
        pathCounts.set(r.path, (pathCounts.get(r.path) ?? 0) + c);
      }
    }
    const topPaths = Array.from(pathCounts.entries())
      .map(([path, count]) => ({ path, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20);
    return {
      totalsByEvent,
      topPaths,
      daily: rows.map((r) => ({ day: r.day_utc, eventName: r.event_name, path: r.path, count: Number(r.count ?? 0) })),
    };
  }

  // -------------------------------------------------------------------------
  // Product Reviews (public display hides emails; admin can delete vulgar items)
  // & Newsletter Subscribers (notified from newsletter@ugadocs.dev)
  // -------------------------------------------------------------------------

  async upsertNewsletterSubscriber(input: {
    email: string;
    name?: string | null;
    source: NewsletterSubscriberRow["source"];
  }): Promise<NewsletterSubscriberRow> {
    const email = input.email.trim().toLowerCase().slice(0, 120);
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      throw new Error("A valid email address is required.");
    }
    const now = new Date().toISOString();
    const existing = await this.one<NewsletterSubscriberRow>(
      "SELECT * FROM newsletter_subscribers WHERE email = ? LIMIT 1",
      email,
    );
    if (existing) {
      await this.stmt(
        "UPDATE newsletter_subscribers SET name = COALESCE(?, name), status = 'active', updated_at = ? WHERE id = ?",
        input.name?.trim().slice(0, 80) || null,
        now,
        existing.id,
      ).run();
      return (await this.one<NewsletterSubscriberRow>("SELECT * FROM newsletter_subscribers WHERE id = ? LIMIT 1", existing.id))!;
    }
    const id = randomId("sub", 10);
    const unsubToken = randomId("unsub", 20);
    await this.stmt(
      `INSERT INTO newsletter_subscribers (id, email, name, source, unsubscribe_token, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
      id,
      email,
      input.name?.trim().slice(0, 80) || null,
      input.source,
      unsubToken,
      now,
      now,
    ).run();
    return (await this.one<NewsletterSubscriberRow>("SELECT * FROM newsletter_subscribers WHERE id = ? LIMIT 1", id))!;
  }

  async unsubscribeNewsletterByToken(token: string): Promise<boolean> {
    const res = await this.stmt(
      "UPDATE newsletter_subscribers SET status = 'unsubscribed', updated_at = ? WHERE unsubscribe_token = ? AND status = 'active'",
      new Date().toISOString(),
      token.trim(),
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  listNewsletterSubscribers(onlyActive = true, limit = 500): Promise<NewsletterSubscriberRow[]> {
    return this.all<NewsletterSubscriberRow>(
      onlyActive
        ? "SELECT * FROM newsletter_subscribers WHERE status = 'active' ORDER BY created_at DESC LIMIT ?"
        : "SELECT * FROM newsletter_subscribers ORDER BY created_at DESC LIMIT ?",
      Math.max(1, Math.min(1000, limit)),
    );
  }

  async createProductReview(input: {
    authorName: string;
    authorEmail: string;
    avatarUrl?: string | null;
    rating?: number;
    reviewText: string;
    flagged?: boolean;
  }): Promise<ProductReviewRow> {
    const id = randomId("rev", 10);
    const now = new Date().toISOString();
    const authorName = input.authorName.trim().slice(0, 80);
    const authorEmail = input.authorEmail.trim().toLowerCase().slice(0, 120);
    const avatarUrl = input.avatarUrl ? input.avatarUrl.trim().slice(0, 260) : null;
    const reviewText = input.reviewText.trim().slice(0, 1000);
    const rating = Math.max(1, Math.min(5, Math.round(Number(input.rating ?? 5) || 5)));
    if (authorName.length < 2) throw new Error("Please enter your name (at least 2 characters).");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(authorEmail)) throw new Error("Please enter a valid email address.");
    if (reviewText.length < 5) throw new Error("Please write a short review (at least 5 characters).");
    const status: ProductReviewRow["status"] = input.flagged ? "flagged" : "approved";
    await this.stmt(
      `INSERT INTO product_reviews (id, author_name, author_email, avatar_url, rating, review_text, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      authorName,
      authorEmail,
      avatarUrl,
      rating,
      reviewText,
      status,
      now,
    ).run();
    // Always capture email into newsletter_subscribers (hidden from public reviews!)
    await this.upsertNewsletterSubscriber({ email: authorEmail, name: authorName, source: "review" }).catch(() => undefined);
    return (await this.one<ProductReviewRow>("SELECT * FROM product_reviews WHERE id = ? LIMIT 1", id))!;
  }

  getProductReviewById(id: string): Promise<ProductReviewRow | null> {
    return this.one<ProductReviewRow>("SELECT * FROM product_reviews WHERE id = ? LIMIT 1", id);
  }

  listPublicProductReviews(
    limit = 12,
  ): Promise<Array<{ id: string; author_name: string; avatar_url: string | null; rating: number; review_text: string; created_at: string }>> {
    return this.all(
      "SELECT id, author_name, avatar_url, rating, review_text, created_at FROM product_reviews WHERE status = 'approved' ORDER BY created_at DESC LIMIT ?",
      Math.max(1, Math.min(50, limit)),
    );
  }

  listAllProductReviewsForAdmin(limit = 200): Promise<ProductReviewRow[]> {
    return this.all<ProductReviewRow>(
      "SELECT * FROM product_reviews ORDER BY CASE status WHEN 'flagged' THEN 0 ELSE 1 END, created_at DESC LIMIT ?",
      Math.max(1, Math.min(500, limit)),
    );
  }

  async updateProductReviewStatus(id: string, status: ProductReviewRow["status"]): Promise<boolean> {
    const res = await this.stmt("UPDATE product_reviews SET status = ? WHERE id = ?", status, id).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async deleteProductReview(id: string): Promise<boolean> {
    const res = await this.stmt("DELETE FROM product_reviews WHERE id = ?", id).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // -------------------------------------------------------------------------
  // Superadmin Live Site Content Overrides (`site_content`)
  // -------------------------------------------------------------------------

  async getSiteContentMap(): Promise<Record<string, string>> {
    const rows = await this.all<SiteContentRow>("SELECT key, value, updated_by, updated_at FROM site_content");
    const out: Record<string, string> = {};
    for (const r of rows) out[r.key] = r.value;
    return out;
  }

  listSiteContentRows(): Promise<SiteContentRow[]> {
    return this.all<SiteContentRow>("SELECT key, value, updated_by, updated_at FROM site_content ORDER BY key ASC");
  }

  async upsertSiteContent(entries: Record<string, string>, updatedBy: string): Promise<Record<string, string>> {
    const now = new Date().toISOString();
    const stmts = Object.entries(entries).map(([key, value]) =>
      this.stmt(
        `INSERT INTO site_content (key, value, updated_by, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
        key,
        value,
        updatedBy,
        now,
      ),
    );
    if (stmts.length > 0) await this.db.batch(stmts);
    return this.getSiteContentMap();
  }

  async deleteSiteContentKey(key: string): Promise<boolean> {
    const res = await this.stmt("DELETE FROM site_content WHERE key = ?", key).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async importAudit(row: AuditRow): Promise<boolean> {
    const res = await this.stmt(
      `INSERT INTO audit_events (id, workspace_id, document_id, actor_user_id, actor_label, action,
                                 detail_json, created_at, ip, user_agent, request_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      row.id,
      row.workspace_id,
      row.document_id,
      row.actor_user_id,
      row.actor_label,
      row.action,
      row.detail_json,
      row.created_at,
      row.ip,
      row.user_agent,
      row.request_id,
    ).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  listAudit(documentId?: string | null, limit = 50): Promise<AuditRow[]> {
    const clamped = Math.max(1, Math.min(200, limit));
    return documentId
      ? this.all<AuditRow>(
          "SELECT * FROM audit_events WHERE document_id = ? ORDER BY created_at DESC LIMIT ?",
          documentId,
          clamped,
        )
      : this.all<AuditRow>("SELECT * FROM audit_events ORDER BY created_at DESC LIMIT ?", clamped);
  }

  listWorkspaceAudit(workspaceId: string, limit = 100): Promise<AuditRow[]> {
    const clamped = Math.max(1, Math.min(200, limit));
    return this.all<AuditRow>(
      "SELECT * FROM audit_events WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?",
      workspaceId,
      clamped,
    );
  }

  // -------------------------------------------------------------------------
  // Migration bookkeeping and integrity checks
  // -------------------------------------------------------------------------

  async startMigrationRun(store: string, source: string): Promise<string> {
    const id = randomId("mig");
    await this.stmt(
      `INSERT INTO migration_runs (id, store, source, status, started_at)
       VALUES (?, ?, ?, 'running', ?)`,
      id,
      store,
      source,
      new Date().toISOString(),
    ).run();
    return id;
  }

  async finishMigrationRun(
    id: string,
    status: string,
    counts: Record<string, number>,
    notes?: string,
  ): Promise<void> {
    await this.stmt(
      "UPDATE migration_runs SET status = ?, finished_at = ?, counts_json = ?, notes = ? WHERE id = ?",
      status,
      new Date().toISOString(),
      JSON.stringify(counts),
      notes ?? null,
      id,
    ).run();
  }

  listMigrationRuns(limit = 50): Promise<MigrationRunRow[]> {
    return this.all<MigrationRunRow>(
      "SELECT * FROM migration_runs ORDER BY started_at DESC LIMIT ?",
      Math.max(1, Math.min(200, limit)),
    );
  }

  async tableCounts(): Promise<TableCount[]> {
    const tables = [
      "users",
      "sessions",
      "workspaces",
      "workspace_members",
      "documents",
      "document_versions",
      "object_metadata",
      "agent_tokens",
      "audit_events",
      "comments",
      "migration_runs",
    ];
    const rows = await this.db.batch<{ cnt: number }>(
      tables.map((t) => this.db.prepare(`SELECT COUNT(*) AS cnt FROM ${t}`)),
    );
    return tables.map((table, i) => ({ table, count: Number(rows[i]?.results?.[0]?.cnt ?? 0) }));
  }

  /**
   * Referential and uniqueness checks run after an import. SQLite's
   * `foreign_key_check` returns one row per violated foreign key.
   */
  async integrityReport(): Promise<{
    foreignKeyViolations: Array<Record<string, unknown>>;
    orphanDocuments: number;
    orphanVersions: number;
    orphanComments: number;
    duplicateEmails: number;
    documentsWithoutRoom: number;
  }> {
    const fk = await this.all<Record<string, unknown>>("PRAGMA foreign_key_check");
    const orphanDocuments = await this.one<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM documents d LEFT JOIN workspaces w ON w.id = d.workspace_id WHERE w.id IS NULL",
    );
    const orphanVersions = await this.one<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM document_versions v LEFT JOIN documents d ON d.id = v.document_id WHERE d.id IS NULL",
    );
    const orphanComments = await this.one<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM comments c LEFT JOIN documents d ON d.id = c.document_id WHERE d.id IS NULL",
    );
    const duplicateEmails = await this.one<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM (SELECT email FROM users GROUP BY email COLLATE NOCASE HAVING COUNT(*) > 1)",
    );
    const documentsWithoutRoom = await this.one<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM documents WHERE room_id IS NULL OR room_id = ''",
    );
    return {
      foreignKeyViolations: fk,
      orphanDocuments: Number(orphanDocuments?.cnt ?? 0),
      orphanVersions: Number(orphanVersions?.cnt ?? 0),
      orphanComments: Number(orphanComments?.cnt ?? 0),
      duplicateEmails: Number(duplicateEmails?.cnt ?? 0),
      documentsWithoutRoom: Number(documentsWithoutRoom?.cnt ?? 0),
    };
  }
}
