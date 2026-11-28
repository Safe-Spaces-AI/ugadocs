// SPDX-License-Identifier: Apache-2.0
// SQLite-backed Durable Object for Ugadocs Accounts, Sessions, and Scoped AI Agent Tokens (RBAC).

import { DurableObject } from "cloudflare:workers";
import { constantTimeEqual, hashPassword, randomId, sha256Hex, type AgentScope } from "../security.ts";
import type { EmbedRole } from "../types.ts";

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  initials: string;
  color: string;
  role: EmbedRole;
  createdAt: string;
}

export interface AgentTokenMeta {
  id: string;
  name: string;
  ownerUserId: string;
  role: EmbedRole;
  scopes: AgentScope[];
  workspaceId: string | null;
  rateLimitPerMin: number;
  expiresAt: string | null;
  revoked: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface AuthPrincipal {
  kind: "user" | "agent" | "api-key" | "anonymous";
  id: string;
  name: string;
  role: EmbedRole;
  scopes: string[];
  workspaceId: string | null;
  rateLimitPerMin?: number;
}

interface UserRow {
  [key: string]: SqlStorageValue;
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

interface SessionRow {
  [key: string]: SqlStorageValue;
  token_hash: string;
  user_id: string;
  expires_at: string;
  created_at: string;
}

interface AgentTokenRow {
  [key: string]: SqlStorageValue;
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
}

const COLORS = ["#1a73e8", "#188038", "#d93025", "#e37400", "#8430ce", "#007b83"];

export class UgadocsAuth extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          email TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          initials TEXT NOT NULL,
          color TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'editor',
          password_hash TEXT NOT NULL,
          password_salt TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_tokens (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          owner_user_id TEXT NOT NULL,
          token_hash TEXT UNIQUE NOT NULL,
          role TEXT NOT NULL DEFAULT 'suggester',
          scopes_json TEXT NOT NULL,
          workspace_id TEXT,
          rate_limit_per_min INTEGER NOT NULL DEFAULT 60,
          expires_at TEXT,
          revoked INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          last_used_at TEXT
        );
      `);
    });
  }

  private toPublicUser(row: UserRow): PublicUser {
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

  async register(input: {
    email: string;
    password: string;
    name?: string;
  }): Promise<{ user: PublicUser; token: string }> {
    const email = input.email.trim().toLowerCase();
    if (!email || !email.includes("@")) throw new Error("Valid email is required.");
    if (!input.password || input.password.length < 8) {
      throw new Error("Password must be at least 8 characters.");
    }

    const existing = this.ctx.storage.sql
      .exec<{ id: string }>("SELECT id FROM users WHERE email = ? LIMIT 1", email)
      .toArray();
    if (existing.length > 0) throw new Error("An account with this email already exists.");

    const userCount = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM users")
      .one().cnt;
    // First registered user becomes workspace owner
    const role: EmbedRole = Number(userCount) === 0 ? "owner" : "editor";

    const id = randomId("usr");
    const displayName = (input.name || email.split("@")[0]).trim();
    const initials = displayName
      .split(/\s+/)
      .map((p) => p[0] || "")
      .join("")
      .slice(0, 2)
      .toUpperCase() || "UG";
    const color = COLORS[Number(userCount) % COLORS.length];
    const { hash, salt } = await hashPassword(input.password);
    const now = new Date().toISOString();

    this.ctx.storage.sql.exec(
      "INSERT INTO users (id, email, name, initials, color, role, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      email,
      displayName,
      initials,
      color,
      role,
      hash,
      salt,
      now,
    );

    const token = await this.mintSession(id);
    return {
      user: { id, email, name: displayName, initials, color, role, createdAt: now },
      token,
    };
  }

  async login(input: { email: string; password: string }): Promise<{ user: PublicUser; token: string }> {
    const email = input.email.trim().toLowerCase();
    const rows = this.ctx.storage.sql
      .exec<UserRow>("SELECT * FROM users WHERE email = ? LIMIT 1", email)
      .toArray();
    if (rows.length === 0) throw new Error("Invalid email or password.");
    const userRow = rows[0];
    const { hash } = await hashPassword(input.password, userRow.password_salt);
    if (!(await constantTimeEqual(hash, userRow.password_hash))) {
      throw new Error("Invalid email or password.");
    }
    const token = await this.mintSession(userRow.id);
    return { user: this.toPublicUser(userRow), token };
  }

  private async mintSession(userId: string): Promise<string> {
    const rawToken = randomId("ugdoc_ses", 24);
    const tokenHash = await sha256Hex(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    this.ctx.storage.sql.exec(
      "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
      tokenHash,
      userId,
      expiresAt,
      now.toISOString(),
    );
    return rawToken;
  }

  async logout(rawToken: string): Promise<{ ok: true }> {
    const tokenHash = await sha256Hex(rawToken);
    this.ctx.storage.sql.exec("DELETE FROM sessions WHERE token_hash = ?", tokenHash);
    return { ok: true };
  }

  async createAgentToken(input: {
    name: string;
    ownerUserId: string;
    role: EmbedRole;
    scopes: AgentScope[];
    workspaceId?: string | null;
    rateLimitPerMin?: number;
    expiresInDays?: number;
  }): Promise<{ token: string; meta: AgentTokenMeta }> {
    const id = randomId("agt");
    const rawToken = randomId("ugdoc_agt", 24);
    const tokenHash = await sha256Hex(rawToken);
    const now = new Date();
    const expiresAt =
      input.expiresInDays && input.expiresInDays > 0
        ? new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
        : null;
    const rateLimit = Math.max(5, Math.min(600, input.rateLimitPerMin ?? 60));

    this.ctx.storage.sql.exec(
      `INSERT INTO agent_tokens (id, name, owner_user_id, token_hash, role, scopes_json, workspace_id, rate_limit_per_min, expires_at, revoked, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      id,
      input.name.trim() || "AI Agent",
      input.ownerUserId,
      tokenHash,
      input.role,
      JSON.stringify(input.scopes),
      input.workspaceId ?? null,
      rateLimit,
      expiresAt,
      now.toISOString(),
    );

    return {
      token: rawToken,
      meta: {
        id,
        name: input.name.trim() || "AI Agent",
        ownerUserId: input.ownerUserId,
        role: input.role,
        scopes: input.scopes,
        workspaceId: input.workspaceId ?? null,
        rateLimitPerMin: rateLimit,
        expiresAt,
        revoked: false,
        createdAt: now.toISOString(),
        lastUsedAt: null,
      },
    };
  }

  async listAgentTokens(): Promise<AgentTokenMeta[]> {
    const rows = this.ctx.storage.sql
      .exec<AgentTokenRow>("SELECT * FROM agent_tokens ORDER BY created_at DESC LIMIT 100")
      .toArray();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      ownerUserId: r.owner_user_id,
      role: (r.role as EmbedRole) || "suggester",
      scopes: JSON.parse(r.scopes_json) as AgentScope[],
      workspaceId: r.workspace_id,
      rateLimitPerMin: Number(r.rate_limit_per_min),
      expiresAt: r.expires_at,
      revoked: Boolean(r.revoked),
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
    }));
  }

  async revokeAgentToken(tokenId: string): Promise<{ revoked: boolean }> {
    this.ctx.storage.sql.exec("UPDATE agent_tokens SET revoked = 1 WHERE id = ?", tokenId);
    return { revoked: true };
  }

  // -------------------------------------------------------------------------
  // Migration support (Durable Object -> D1). Read-only; nothing is deleted.
  // -------------------------------------------------------------------------

  /** Full user rows, including password material, for a one-time server-side export. */
  async listUsers(limit = 1000): Promise<UserRow[]> {
    return this.ctx.storage.sql
      .exec<UserRow>("SELECT * FROM users ORDER BY created_at ASC LIMIT ?", Math.max(1, Math.min(5000, limit)))
      .toArray();
  }

  async findUserByEmail(email: string): Promise<UserRow | null> {
    const rows = this.ctx.storage.sql
      .exec<UserRow>("SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1", email.trim().toLowerCase())
      .toArray();
    return rows[0] ?? null;
  }

  async listSessions(limit = 5000): Promise<SessionRow[]> {
    return this.ctx.storage.sql
      .exec<SessionRow>("SELECT * FROM sessions ORDER BY created_at DESC LIMIT ?", Math.max(1, Math.min(20000, limit)))
      .toArray();
  }

  async listAgentTokensRaw(limit = 5000): Promise<AgentTokenRow[]> {
    return this.ctx.storage.sql
      .exec<AgentTokenRow>("SELECT * FROM agent_tokens ORDER BY created_at DESC LIMIT ?", Math.max(1, Math.min(20000, limit)))
      .toArray();
  }

  async purgeExpired(nowIso = new Date().toISOString()): Promise<number> {
    const before = this.ctx.storage.sql.exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM sessions").one().cnt;
    this.ctx.storage.sql.exec("DELETE FROM sessions WHERE expires_at < ?", nowIso);
    const after = this.ctx.storage.sql.exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM sessions").one().cnt;
    return Math.max(0, Number(before) - Number(after));
  }

  /** One-call export for the migration script: users, sessions and agent tokens. */
  async exportAll(): Promise<{
    users: UserRow[];
    sessions: SessionRow[];
    agentTokens: AgentTokenRow[];
    counts: Record<string, number>;
  }> {
    const users = await this.listUsers(5000);
    const sessions = await this.listSessions(20000);
    const agentTokens = await this.listAgentTokensRaw(20000);
    return {
      users,
      sessions,
      agentTokens,
      counts: { users: users.length, sessions: sessions.length, agentTokens: agentTokens.length },
    };
  }

  async resolveToken(rawToken: string): Promise<AuthPrincipal | null> {
    if (!rawToken) return null;
    const tokenHash = await sha256Hex(rawToken);
    const nowIso = new Date().toISOString();

    if (rawToken.startsWith("ugdoc_agt_")) {
      const rows = this.ctx.storage.sql
        .exec<AgentTokenRow>("SELECT * FROM agent_tokens WHERE token_hash = ? LIMIT 1", tokenHash)
        .toArray();
      if (rows.length === 0) return null;
      const row = rows[0];
      if (row.revoked) return null;
      if (row.expires_at && row.expires_at < nowIso) return null;
      this.ctx.storage.sql.exec("UPDATE agent_tokens SET last_used_at = ? WHERE id = ?", nowIso, row.id);
      return {
        kind: "agent",
        id: row.id,
        name: row.name,
        role: (row.role as EmbedRole) || "suggester",
        scopes: JSON.parse(row.scopes_json) as string[],
        workspaceId: row.workspace_id,
        rateLimitPerMin: Number(row.rate_limit_per_min),
      };
    }

    const sessions = this.ctx.storage.sql
      .exec<SessionRow>("SELECT * FROM sessions WHERE token_hash = ? LIMIT 1", tokenHash)
      .toArray();
    if (sessions.length === 0) return null;
    if (sessions[0].expires_at < nowIso) return null;

    const users = this.ctx.storage.sql
      .exec<UserRow>("SELECT * FROM users WHERE id = ? LIMIT 1", sessions[0].user_id)
      .toArray();
    if (users.length === 0) return null;
    const u = users[0];
    return {
      kind: "user",
      id: u.id,
      name: u.name,
      role: (u.role as EmbedRole) || "editor",
      scopes: ["*"],
      workspaceId: null,
    };
  }
}
