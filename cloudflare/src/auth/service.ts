// SPDX-License-Identifier: Apache-2.0
// D1-backed authentication service.
//
// Behaviour, and why it is shaped this way:
//
// - Passwords keep the PBKDF2-SHA256/100k scheme the auth Durable Object already
//   uses, so every existing credential verifies on the first attempt after cutover
//   (no forced resets). `password_scheme` is stored per user so a future KDF can be
//   introduced with an upgrade-on-login path.
// - Session tokens stay opaque and are stored as SHA-256 hashes only.
// - `resolveToken` falls back to the legacy auth Durable Object on a miss and
//   imports the user and session idempotently. An open browser session therefore
//   survives the cutover instead of being logged out.
// - The first account ever created becomes `superadmin`; later accounts are `user`.
//   Platform authority is never accepted from a request body.
// - Agent token creation is bounded by the caller: scopes, document role and
//   workspace must all be within what the caller already holds.

import { D1Store, type UserRow, type WorkspaceRow } from "../db/d1.ts";
import { constantTimeEqual, hashPassword, randomId, sha256Hex, type AgentScope } from "../security.ts";
import type { AuthPrincipal, PublicUser } from "../durable-objects/ugadocs-auth.ts";
import type { EmbedRole } from "../types.ts";

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const ADMIN_SCOPE: AgentScope = "admin:tokens";

/** Scopes a normal user may delegate to an agent token. `admin:tokens` is never in it. */
export const USER_DELEGABLE_SCOPES: AgentScope[] = [
  "documents:read",
  "documents:write",
  "fields:fill",
  "files:read",
  "files:write",
  "ai:invoke",
  "mcp:call",
  "codemode:exec",
];

const ROLE_RANK: Record<EmbedRole, number> = {
  viewer: 1,
  commenter: 2,
  suggester: 3,
  editor: 4,
  owner: 5,
};

export function roleRank(role: string): number {
  return ROLE_RANK[role as EmbedRole] ?? 0;
}

/** The row shape the legacy auth Durable Object stores (no D1-only columns). */
export interface LegacyUserRecord {
  id: string;
  email: string;
  name: string;
  initials: string;
  color: string;
  role: string;
  password_hash: string;
  password_salt: string;
  created_at: string;
}

export interface LegacyAuthStore {
  resolveToken(rawToken: string): Promise<AuthPrincipal | null>;
  findUserByEmail(email: string): Promise<LegacyUserRecord | null>;
  listUsers(limit?: number): Promise<LegacyUserRecord[]>;
  listSessions(limit?: number): Promise<Array<{ token_hash: string; user_id: string; expires_at: string; created_at: string }>>;
  listAgentTokens(limit?: number): Promise<Array<Record<string, unknown>>>;
  importUser(row: Record<string, unknown>): Promise<void>;
  purgeExpired(nowIso: string): Promise<number>;
}

export type PlatformRole = "user" | "admin" | "superadmin";

/** A principal plus the platform authority D1 records for it. */
export interface Principal extends AuthPrincipal {
  platformRole?: PlatformRole;
}

export interface AuthEnvPolicy {
  sessionTtlMs?: number;
  requireAuth?: boolean;
}

export class AuthService {
  constructor(
    private readonly store: D1Store,
    private readonly legacy: LegacyAuthStore | null,
    private readonly policy: AuthEnvPolicy = {},
  ) {}

  private get ttlMs(): number {
    return this.policy.sessionTtlMs ?? SESSION_TTL_MS;
  }

  // -------------------------------------------------------------------------
  // Lookups with legacy read-through
  // -------------------------------------------------------------------------

  async findUserByEmail(email: string): Promise<UserRow | null> {
    const normalized = email.trim().toLowerCase();
    const local = await this.store.getUserByEmail(normalized);
    if (local) return local;
    if (!this.legacy) return null;
    const legacyUser = await this.legacy.findUserByEmail(normalized);
    if (!legacyUser) return null;
    await this.store.importUser(legacyUser);
    return this.store.getUserByEmail(normalized);
  }

  // -------------------------------------------------------------------------
  // Registration and login
  // -------------------------------------------------------------------------

  async register(input: {
    email: string;
    password: string;
    name?: string;
    accountType?: "individual" | "team";
    teamName?: string;
    inviteToken?: string;
  }): Promise<{
    user: PublicUser;
    token: string;
    workspace: WorkspaceRow;
    workspaces: Array<WorkspaceRow & { member_role: string }>;
  }> {
    const email = (input.email || "").trim().toLowerCase();
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      throw new Error("A valid email address is required.");
    }
    if (!input.password || input.password.length < 8) {
      throw new Error("Password must be at least 8 characters.");
    }
    if (input.password.length > 1024) {
      throw new Error("Password is too long.");
    }
    const accountType = input.accountType === "team" ? "team" : "individual";
    const teamName = (input.teamName || "").trim().slice(0, 100);
    if (accountType === "team" && teamName.length < 2) {
      throw new Error("Team or organisation name must be at least 2 characters.");
    }
    if (await this.findUserByEmail(email)) {
      throw new Error("An account with this email already exists.");
    }

    const isFirstAccount = (await this.store.countUsers()) === 0;
    const displayName = (input.name || email.split("@")[0]).trim().slice(0, 120) || "Ugadocs User";
    const initials =
      displayName
        .split(/\s+/)
        .map((part) => part[0] || "")
        .join("")
        .slice(0, 2)
        .toUpperCase() || "UG";
    const palette = ["#1a73e8", "#188038", "#d93025", "#e37400", "#8430ce", "#007b83"];
    const color = palette[Math.floor(Math.random() * palette.length)];

    const { hash, salt } = await hashPassword(input.password);
    const user = await this.store.createUser({
      email,
      name: displayName,
      initials,
      color,
      role: isFirstAccount ? "owner" : "editor",
      platformRole: isFirstAccount ? "superadmin" : "user",
      passwordHash: hash,
      passwordSalt: salt,
    });

    // Every user gets an isolated private personal workspace (never auto-joined into another user's workspace).
    const personal = await this.ensurePersonalWorkspace(user);
    let activeWorkspace = personal;

    // Optional Team / Organisation workspace created during team sign-up.
    if (accountType === "team") {
      activeWorkspace = await this.createTeamWorkspace(user, teamName);
    }

    // Optional team invitation acceptance during sign-up.
    if (input.inviteToken && input.inviteToken.trim()) {
      const joined = await this.acceptWorkspaceInvite(user, input.inviteToken.trim());
      activeWorkspace = joined.workspace;
    }

    const token = await this.mintSession(user.id);
    const workspaces = await this.store.listWorkspacesForUser(user.id);
    return { user: toPublicUser(user), token, workspace: activeWorkspace, workspaces };
  }

  async login(input: { email: string; password: string }): Promise<{ user: PublicUser; token: string }> {
    const user = await this.findUserByEmail(input.email || "");
    if (!user) {
      // Constant-ish work on a miss keeps the timing of "no such user" and
      // "wrong password" close enough not to be a useful oracle.
      await hashPassword(input.password || "", "00".repeat(16));
      throw new Error("Invalid email or password.");
    }
    if (user.status !== "active") {
      throw new Error("This account is not active. Contact your administrator.");
    }
    const { hash } = await hashPassword(input.password || "", user.password_salt);
    if (!(await constantTimeEqual(hash, user.password_hash))) {
      throw new Error("Invalid email or password.");
    }
    await this.store.recordLogin(user.id);
    await this.store.purgeExpiredSessions().catch(() => 0);
    const token = await this.mintSession(user.id);
    return { user: toPublicUser(user), token };
  }

  async logout(rawToken: string): Promise<void> {
    if (!rawToken) return;
    const tokenHash = await sha256Hex(rawToken);
    await this.store.revokeSession(tokenHash);
  }

  private async mintSession(userId: string, userAgent?: string | null): Promise<string> {
    const rawToken = randomId("ugdoc_ses", 32);
    const tokenHash = await sha256Hex(rawToken);
    const now = Date.now();
    await this.store.createSession({
      tokenHash,
      userId,
      expiresAt: new Date(now + this.ttlMs).toISOString(),
      userAgent: userAgent ?? null,
    });
    return rawToken;
  }

  /**
   * Resolves an opaque token to a principal. D1 first; on a miss the legacy auth
   * Durable Object is consulted and its answer is imported, so sessions minted
   * before the cutover keep working.
   */
  async resolveToken(rawToken: string): Promise<AuthPrincipal | null> {
    if (!rawToken) return null;
    const tokenHash = await sha256Hex(rawToken);

    if (rawToken.startsWith("ugdoc_agt_")) {
      const agent = await this.store.getAgentTokenByHash(tokenHash);
      if (agent) {
        if (agent.revoked) return null;
        if (agent.expires_at && agent.expires_at < new Date().toISOString()) return null;
        await this.store.touchAgentToken(agent.id).catch(() => undefined);
        return {
          kind: "agent",
          id: agent.id,
          name: agent.name,
          role: (agent.role as EmbedRole) || "suggester",
          scopes: JSON.parse(agent.scopes_json) as string[],
          workspaceId: agent.workspace_id,
          rateLimitPerMin: Number(agent.rate_limit_per_min),
        };
      }
    }

    const session = await this.store.resolveSession(tokenHash);
    if (session) {
      if (session.expires_at < new Date().toISOString()) return null;
      const user = await this.store.getUserById(session.user_id);
      if (!user || user.status !== "active") return null;
      await this.store.touchSession(tokenHash).catch(() => undefined);
      return userPrincipal(user);
    }

    if (this.legacy) {
      const legacyPrincipal = await this.legacy.resolveToken(rawToken);
      if (legacyPrincipal && legacyPrincipal.kind === "user") {
        const imported = await this.importUserById(legacyPrincipal.id);
        if (!imported) return null;
        await this.store.importSession({
          token_hash: tokenHash,
          user_id: imported.id,
          expires_at: new Date(Date.now() + this.ttlMs).toISOString(),
          created_at: new Date().toISOString(),
        });
        return userPrincipal(imported);
      }
      if (legacyPrincipal && legacyPrincipal.kind === "agent") {
        return legacyPrincipal;
      }
    }
    return null;
  }

  private async importUserById(userId: string): Promise<UserRow | null> {
    if (!this.legacy) return null;
    const users = await this.legacy.listUsers(1000);
    const match = users.find((u) => u.id === userId);
    if (!match) return null;
    await this.store.importUser(match);
    return this.store.getUserById(userId);
  }

  // -------------------------------------------------------------------------
  // Workspace bootstrap, teams & invitations
  // -------------------------------------------------------------------------

  async ensurePersonalWorkspace(user: UserRow): Promise<WorkspaceRow> {
    const existing = await this.store.getPersonalWorkspaceForUser(user.id);
    if (existing) {
      await this.store.upsertMember(existing.id, user.id, "owner");
      return existing;
    }
    const workspace = await this.store.createWorkspace({
      name: `${user.name}'s Workspace`,
      slug: `personal-${user.id}`,
      kind: "personal",
      ownerUserId: user.id,
    });
    await this.store.upsertMember(workspace.id, user.id, "owner");
    return workspace;
  }

  async createTeamWorkspace(owner: { id: string }, name: string, requestedSlug?: string): Promise<WorkspaceRow> {
    const cleanName = name.trim().slice(0, 100);
    if (cleanName.length < 2) throw new Error("Team workspace name must be at least 2 characters.");
    const baseSlug = (requestedSlug || cleanName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "team";
    let slug = baseSlug;
    if (slug === "default" || (await this.store.getWorkspaceBySlug(slug))) {
      slug = `${baseSlug}-${randomId("t", 4).slice(2)}`;
    }
    const workspace = await this.store.createWorkspace({
      name: cleanName,
      slug,
      kind: "team",
      ownerUserId: owner.id,
    });
    await this.store.upsertMember(workspace.id, owner.id, "owner");
    return workspace;
  }

  async acceptWorkspaceInvite(
    user: { id: string; email: string },
    rawToken: string,
  ): Promise<{ workspace: WorkspaceRow; role: EmbedRole }> {
    const tokenHash = await sha256Hex(rawToken.trim());
    const invite = await this.store.getWorkspaceInviteByHash(tokenHash);
    if (!invite || invite.revoked_at) {
      throw new Error("Invitation is invalid or has been revoked.");
    }
    if (invite.accepted_at) {
      throw new Error("Invitation has already been accepted.");
    }
    if (invite.rejected_at) {
      throw new Error("Invitation was declined.");
    }
    if (invite.expires_at < new Date().toISOString()) {
      throw new Error("Invitation has expired.");
    }
    if (invite.email.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
      throw new Error("This invitation was issued for a different email address.");
    }
    const workspace = await this.store.getWorkspaceById(invite.workspace_id);
    if (!workspace) {
      throw new Error("Workspace no longer exists.");
    }
    const role = (invite.role as EmbedRole) || "editor";
    await this.store.upsertMember(workspace.id, user.id, role);
    await this.store.markWorkspaceInviteAccepted(invite.id);
    return { workspace, role };
  }

  // -------------------------------------------------------------------------
  // Agent tokens
  // -------------------------------------------------------------------------

  /**
   * Creates a scoped agent token, refusing anything the caller cannot itself do.
   * `admin:tokens` can only be granted by a platform administrator.
   */
  async createAgentToken(
    caller: AuthPrincipal,
    input: {
      name: string;
      role?: EmbedRole;
      scopes?: AgentScope[];
      workspaceId?: string | null;
      rateLimitPerMin?: number;
      expiresInDays?: number;
    },
  ): Promise<{ token: string; meta: Record<string, unknown> }> {
    const isMasterKey = caller.kind === "api-key";
    const scopes = sanitizeScopes(caller, input.scopes);
    const role = input.role ?? "suggester";
    if (!isMasterKey && roleRank(role) > roleRank(caller.role)) {
      throw new Error(`Role escalation refused: you hold "${caller.role}" and cannot delegate "${role}".`);
    }
    if (input.workspaceId) {
      const membership = await this.store.getMembership(input.workspaceId, caller.id);
      const workspace = await this.store.getWorkspaceById(input.workspaceId);
      const ownsWorkspace = workspace?.owner_user_id === caller.id;
      if (!isMasterKey && !membership && !ownsWorkspace) {
        throw new Error("Workspace not found for this account.");
      }
    }
    const tokenId = randomId("agt");
    const rawToken = randomId("ugdoc_agt", 32);
    const tokenHash = await sha256Hex(rawToken);
    const expiresAt =
      input.expiresInDays && input.expiresInDays > 0
        ? new Date(Date.now() + Math.min(input.expiresInDays, 3650) * 86_400_000).toISOString()
        : null;
    await this.store.createAgentToken({
      id: tokenId,
      name: (input.name || "AI Agent").trim().slice(0, 120),
      ownerUserId: caller.id,
      tokenHash,
      role,
      scopes,
      workspaceId: input.workspaceId ?? null,
      rateLimitPerMin: Math.max(5, Math.min(600, input.rateLimitPerMin ?? 60)),
      expiresAt,
      createdBy: caller.id,
    });
    return {
      token: rawToken,
      meta: {
        id: tokenId,
        name: input.name,
        ownerUserId: caller.id,
        role,
        scopes,
        workspaceId: input.workspaceId ?? null,
        expiresAt,
        createdAt: new Date().toISOString(),
      },
    };
  }

  async listAgentTokens(caller: AuthPrincipal): Promise<Array<Record<string, unknown>>> {
    const rows = isAdministrator(caller)
      ? await this.store.listAllAgentTokens()
      : await this.store.listAgentTokens(caller.id);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      ownerUserId: row.owner_user_id,
      role: row.role,
      scopes: JSON.parse(row.scopes_json) as string[],
      workspaceId: row.workspace_id,
      rateLimitPerMin: Number(row.rate_limit_per_min),
      expiresAt: row.expires_at,
      revoked: Boolean(row.revoked),
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    }));
  }

  async revokeAgentToken(caller: AuthPrincipal, tokenId: string): Promise<{ revoked: boolean }> {
    const revoked = isAdministrator(caller)
      ? await this.store.revokeAgentToken(tokenId)
      : await this.store.revokeAgentToken(tokenId, caller.id);
    return { revoked };
  }
}

export function isAdministrator(principal: { kind: string; platformRole?: PlatformRole; scopes?: readonly string[] }): boolean {
  if (principal.kind === "api-key") return true;
  return principal.platformRole === "admin" || principal.platformRole === "superadmin";
}

/** Expands the caller's own authority into the scope ceiling for a delegated token. */
export function sanitizeScopes(caller: Principal, requested?: AgentScope[]): AgentScope[] {
  const isMasterKey = caller.kind === "api-key";
  const permitted = isMasterKey || isAdministrator(caller)
    ? [...USER_DELEGABLE_SCOPES, ADMIN_SCOPE]
    : USER_DELEGABLE_SCOPES.filter((scope) => caller.scopes.includes(scope));
  const wanted = requested && requested.length > 0 ? requested : USER_DELEGABLE_SCOPES;
  const allowed = wanted.filter((scope) => permitted.includes(scope));
  if (allowed.length === 0) {
    throw new Error("No delegable scopes: the caller holds no scopes an agent token may carry.");
  }
  return allowed;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    initials: row.initials,
    color: row.color,
    role: (row.role as EmbedRole) || "editor",
    createdAt: row.created_at,
  };
}

export function userPrincipal(row: UserRow): Principal {
  const platformRole = (row.platform_role as PlatformRole) || "user";
  const scopes: AgentScope[] = [
    ...USER_DELEGABLE_SCOPES,
    ...(platformRole === "admin" || platformRole === "superadmin" ? [ADMIN_SCOPE] : []),
  ];
  return {
    kind: "user",
    id: row.id,
    name: row.name,
    role: (row.role as EmbedRole) || "editor",
    scopes,
    workspaceId: null,
    platformRole,
  };
}
