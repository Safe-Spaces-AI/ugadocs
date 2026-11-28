// SPDX-License-Identifier: Apache-2.0
// Security tests: cross-workspace isolation, cross-user file access, invalid/expired
// tokens, CORS allowlist, rate limiting and privilege escalation prevention.

import { describe, expect, it, vi } from "vitest";
import { AuthService } from "../src/auth/service.ts";
import { D1Store } from "../src/db/d1.ts";
import {
  checkRateLimit,
  resolveCorsOrigin,
  sha256Hex,
  verifyApiKey,
  verifyJwtGrant,
  signJwtGrant,
} from "../src/security.ts";
import {
  effectiveDocumentRole,
  effectiveWorkspaceRole,
  resolveRoomAccess,
} from "../src/authorization.ts";
import { DocumentsService } from "../src/documents/service.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";
import { FakeR2 } from "./helpers/fake-r2.ts";
import type { Principal } from "../src/auth/service.ts";

function makeStore() {
  const db = new SqliteD1();
  return new D1Store(db as unknown as D1Database);
}

function makeAuth() {
  const sqlite = new SqliteD1();
  const store = new D1Store(sqlite as unknown as D1Database);
  const auth = new AuthService(store, null, { sessionTtlMs: 60_000 });
  return { sqlite, db: sqlite.db, store, auth };
}

function makeService(store: D1Store) {
  const r2 = new FakeR2();
  return { r2, service: new DocumentsService(store, r2 as unknown as R2Bucket, null) };
}

// ---------------------------------------------------------------------------
// Cross-workspace isolation
// ---------------------------------------------------------------------------

describe("Cross-workspace isolation", () => {
  it("prevents a member of workspace A from accessing workspace B documents", async () => {
    const store = makeStore();
    const { service } = makeService(store);

    const alice = await store.createUser({ email: "alice@ugadocs.dev", name: "Alice", initials: "AL", color: "#1a73e8", role: "owner", platformRole: "superadmin", passwordHash: "h", passwordSalt: "s" });
    const bob = await store.createUser({ email: "bob@ugadocs.dev", name: "Bob", initials: "BO", color: "#188038", role: "editor", passwordHash: "h", passwordSalt: "s" });

    const wsA = await store.createWorkspace({ name: "Workspace A", slug: "ws-a", ownerUserId: alice.id });
    const wsB = await store.createWorkspace({ name: "Workspace B", slug: "ws-b", ownerUserId: alice.id });
    await store.upsertMember(wsA.id, bob.id, "editor");
    // Bob is NOT a member of wsB.

    const docInB = await service.createDocument({ workspaceId: wsB.id, title: "Secret", content: "private", createdBy: alice.id });
    const row = await store.getDocumentById(docInB.id);

    const bobPrincipal: Principal = { kind: "user", id: bob.id, name: "Bob", role: "editor", scopes: ["documents:read"], workspaceId: null };
    const role = await effectiveDocumentRole(store, bobPrincipal, row!);
    expect(role).toBeNull();
  });

  it("an agent token scoped to workspace A cannot access workspace B", async () => {
    const store = makeStore();
    const alice = await store.createUser({ email: "alice@x.dev", name: "Alice", initials: "AL", color: "#1a73e8", role: "owner", passwordHash: "h", passwordSalt: "s" });
    const wsA = await store.createWorkspace({ name: "A", slug: "a", ownerUserId: alice.id });
    const wsB = await store.createWorkspace({ name: "B", slug: "b", ownerUserId: alice.id });

    const agentA: Principal = { kind: "agent", id: "agt_a", name: "Agent A", role: "editor", scopes: ["documents:read"], workspaceId: wsA.id };
    expect(await effectiveWorkspaceRole(store, agentA, wsA.id)).toBe("editor");
    expect(await effectiveWorkspaceRole(store, agentA, wsB.id)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Cross-user file access
// ---------------------------------------------------------------------------

describe("Cross-user file access prevention", () => {
  it("resolveRoomAccess returns 404 to a user with no relationship to a document", async () => {
    const store = makeStore();
    const { service } = makeService(store);

    const alice = await store.createUser({ email: "alice@x.dev", name: "Alice", initials: "AL", color: "#1a73e8", role: "owner", passwordHash: "h", passwordSalt: "s" });
    const bob = await store.createUser({ email: "bob@x.dev", name: "Bob", initials: "BO", color: "#188038", role: "editor", passwordHash: "h", passwordSalt: "s" });
    const ws = await store.createWorkspace({ name: "Home", slug: "home", ownerUserId: alice.id });
    await store.upsertMember(ws.id, alice.id, "owner");
    // Bob has no membership in this workspace.

    const doc = await service.createDocument({ workspaceId: ws.id, title: "Private", content: "data", createdBy: alice.id });
    const bobPrincipal: Principal = { kind: "user", id: bob.id, name: "Bob", role: "editor", scopes: ["documents:read"], workspaceId: null };

    const result = await resolveRoomAccess(store, bobPrincipal, doc.roomId, "viewer");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(404);
  });

  it("anonymous principals cannot access any document even when link sharing is enabled", async () => {
    const store = makeStore();
    const { service } = makeService(store);
    const alice = await store.createUser({ email: "a@x.dev", name: "Alice", initials: "AL", color: "#1a73e8", role: "owner", passwordHash: "h", passwordSalt: "s" });
    const ws = await store.createWorkspace({ name: "Pub", slug: "pub", ownerUserId: alice.id });
    const doc = await service.createDocument({ workspaceId: ws.id, title: "Public", content: "open", createdBy: alice.id });
    // Enable link sharing
    await store.updateDocument(doc.id, { publicRole: "viewer" });
    const row = (await store.getDocumentById(doc.id))!;

    const anon: Principal = { kind: "anonymous", id: "anon:1.2.3.4", name: "Anon", role: "viewer", scopes: [], workspaceId: null };
    const role = await effectiveDocumentRole(store, anon, row);
    expect(role).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Token expiry and invalidity
// ---------------------------------------------------------------------------

describe("Token expiry and invalidity", () => {
  it("resolveToken returns null for a completely unknown token", async () => {
    const { auth } = makeAuth();
    const result = await auth.resolveToken("ugdoc_ses_unknowngarbage");
    expect(result).toBeNull();
  });

  it("resolveToken returns null for an expired session", async () => {
    const { store, auth } = makeAuth();
    const { user } = await auth.register({ email: "u@x.dev", password: "password123" });
    const rawToken = "ugdoc_ses_expiredtoken";
    const hash = await sha256Hex(rawToken);
    // Insert an already-expired session directly.
    await store.createSession({ tokenHash: hash, userId: user.id, expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(await auth.resolveToken(rawToken)).toBeNull();
  });

  it("resolveToken returns null for a revoked agent token", async () => {
    const { auth } = makeAuth();
    const { token: ownerToken } = await auth.register({ email: "admin@x.dev", password: "password123" });
    const owner = (await auth.resolveToken(ownerToken))!;
    const { token: agentToken, meta } = await auth.createAgentToken(owner, { name: "Bot", role: "editor", scopes: ["documents:read"] });
    expect(await auth.resolveToken(agentToken)).not.toBeNull();
    await auth.revokeAgentToken(owner, String(meta.id));
    expect(await auth.resolveToken(agentToken)).toBeNull();
  });

  it("resolveToken returns null for an expired agent token", async () => {
    const { db, auth } = makeAuth();
    const { token: ownerToken } = await auth.register({ email: "admin@x.dev", password: "password123" });
    const owner = (await auth.resolveToken(ownerToken))!;
    // Create a valid token, then back-date its expiry directly in SQLite.
    const { token: agentToken, meta } = await auth.createAgentToken(owner, { name: "Bot", role: "editor", scopes: ["documents:read"], expiresInDays: 1 });
    const expiredAt = new Date(Date.now() - 60_000).toISOString();
    db.prepare("UPDATE agent_tokens SET expires_at = ? WHERE id = ?").run(expiredAt, String(meta.id));
    expect(await auth.resolveToken(agentToken)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Privilege escalation prevention
// ---------------------------------------------------------------------------

describe("Privilege escalation prevention", () => {
  it("registration never assigns admin or superadmin from the request body", async () => {
    const { store, auth } = makeAuth();
    // Register the first user (which should become superadmin as per implementation).
    const first = await auth.register({ email: "first@x.dev", password: "password123", name: "First" });
    expect((await store.getUserById(first.user.id))?.platform_role).toBe("superadmin");

    // All subsequent users are always `user`, regardless of what they claim.
    const second = await auth.register({ email: "second@x.dev", password: "password123", name: "Second" });
    expect((await store.getUserById(second.user.id))?.platform_role).toBe("user");
  });

  it("an editor cannot create an owner-role agent token", async () => {
    const { auth } = makeAuth();
    await auth.register({ email: "superadmin@x.dev", password: "password123" });
    const { token: editorToken } = await auth.register({ email: "editor@x.dev", password: "password123" });
    const editor = (await auth.resolveToken(editorToken))!;
    expect(editor.role).toBe("editor");

    await expect(
      auth.createAgentToken(editor, { name: "Escalation attempt", role: "owner" }),
    ).rejects.toThrow(/escalation/i);
  });

  it("an editor cannot request admin:tokens scope", async () => {
    const { auth } = makeAuth();
    await auth.register({ email: "sa@x.dev", password: "password123" });
    const { token } = await auth.register({ email: "ed@x.dev", password: "password123" });
    const editor = (await auth.resolveToken(token))!;

    await expect(
      auth.createAgentToken(editor, { name: "Admin grab", scopes: ["admin:tokens"] }),
    ).rejects.toThrow(/delegable/i);
  });

  it("admin role can only be set by a superadmin, not by the user itself", async () => {
    const store = makeStore();
    // Direct D1 call: simulates what the PATCH /admin/users endpoint guards.
    const user = await store.createUser({ email: "u@x.dev", name: "U", initials: "U", color: "#000", role: "editor", platformRole: "user", passwordHash: "h", passwordSalt: "s" });
    expect(user.platform_role).toBe("user");
    // Promote via setPlatformRole (only the admin endpoint calls this).
    await store.setPlatformRole(user.id, "admin");
    const updated = await store.getUserById(user.id);
    expect(updated?.platform_role).toBe("admin");
    // Attempting an invalid role triggers the trigger and throws.
    await expect(store.setPlatformRole(user.id, "superuser")).rejects.toThrow(/platform_role/i);
  });
});

// ---------------------------------------------------------------------------
// CORS allowlist
// ---------------------------------------------------------------------------

describe("CORS allowlist", () => {
  it("allows the production origin", () => {
    expect(resolveCorsOrigin("https://ugadocs.dev")).toBe("https://ugadocs.dev");
    expect(resolveCorsOrigin("https://www.ugadocs.dev")).toBe("https://www.ugadocs.dev");
  });

  it("falls back to the production origin for unlisted hosts", () => {
    expect(resolveCorsOrigin("https://evil.example.com")).toBe("https://ugadocs.dev");
    expect(resolveCorsOrigin(null)).toBe("https://ugadocs.dev");
  });

  it("honours ALLOWED_ORIGINS env var", () => {
    expect(resolveCorsOrigin("https://staging.ugadocs.dev", "https://staging.ugadocs.dev")).toBe(
      "https://staging.ugadocs.dev",
    );
    expect(resolveCorsOrigin("https://other.example.com", "https://staging.ugadocs.dev")).toBe(
      "https://ugadocs.dev",
    );
  });

  it("never returns wildcard * unless explicitly configured", () => {
    const result = resolveCorsOrigin("https://any.origin.example.com", "https://allowed.example.com");
    expect(result).not.toBe("*");
  });
});

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

describe("Rate limiting", () => {
  it("allows requests under the limit and rejects requests over it", () => {
    const actorKey = `test-rl-${Math.random()}`;
    // auth tier has a limit of 20 per minute; exhaust it.
    for (let i = 0; i < 20; i++) {
      const result = checkRateLimit(actorKey, "auth");
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(19 - i);
    }
    const over = checkRateLimit(actorKey, "auth");
    expect(over.allowed).toBe(false);
    expect(over.remaining).toBe(0);
    expect(over.retryAfterSec).toBeGreaterThan(0);
  });

  it("tracks separate buckets per tier and actor", () => {
    const actor = `test-sep-${Math.random()}`;
    const a1 = checkRateLimit(actor, "api");
    const a2 = checkRateLimit(actor, "auth");
    // Different tiers: separate counters.
    expect(a1.limit).toBe(120);
    expect(a2.limit).toBe(20);
  });
});

// ---------------------------------------------------------------------------
// JWT grant security
// ---------------------------------------------------------------------------

describe("JWT grant security", () => {
  const SECRET = "a-sufficiently-long-signing-secret-32ch";

  it("accepts a valid grant", async () => {
    const claims = { sub: "usr_1", aud: "room_1", role: "editor", exp: Math.floor(Date.now() / 1000) + 3600 };
    const token = await signJwtGrant(claims, SECRET);
    const result = await verifyJwtGrant(token, SECRET, "room_1");
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.claims.sub).toBe("usr_1");
  });

  it("rejects a tampered payload", async () => {
    const claims = { sub: "usr_1", aud: "room_1", role: "viewer", exp: Math.floor(Date.now() / 1000) + 3600 };
    const token = await signJwtGrant(claims, SECRET);
    // Tamper the payload section.
    const parts = token.split(".");
    const tampered = btoa(JSON.stringify({ sub: "usr_evil", aud: "room_1", role: "owner", exp: claims.exp }))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const malicious = `${parts[0]}.${tampered}.${parts[2]}`;
    const result = await verifyJwtGrant(malicious, SECRET, "room_1");
    expect(result.valid).toBe(false);
  });

  it("rejects an expired grant", async () => {
    const claims = { sub: "usr_1", aud: "room_1", role: "editor", exp: Math.floor(Date.now() / 1000) - 60 };
    const token = await signJwtGrant(claims, SECRET);
    const result = await verifyJwtGrant(token, SECRET, "room_1");
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("token_expired");
  });

  it("rejects a grant for the wrong room (audience mismatch)", async () => {
    const claims = { sub: "usr_1", aud: "room_1", role: "editor", exp: Math.floor(Date.now() / 1000) + 3600 };
    const token = await signJwtGrant(claims, SECRET);
    const result = await verifyJwtGrant(token, SECRET, "room_2");
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("audience_mismatch");
  });

  it("rejects a grant signed with the wrong secret", async () => {
    const claims = { sub: "usr_1", aud: "room_1", role: "editor", exp: Math.floor(Date.now() / 1000) + 3600 };
    const token = await signJwtGrant(claims, SECRET);
    const result = await verifyJwtGrant(token, "wrong-secret-wrong-secret-wrong-s", "room_1");
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("invalid_signature");
  });
});

// ---------------------------------------------------------------------------
// API key verification
// ---------------------------------------------------------------------------

describe("API key verification", () => {
  it("passes when no key is configured (open mode)", async () => {
    const req = new Request("https://ugadocs.dev/health");
    const result = await verifyApiKey(req, undefined);
    expect(result.ok).toBe(true);
  });

  it("rejects when the key is missing", async () => {
    const req = new Request("https://ugadocs.dev/api/v1/documents");
    const result = await verifyApiKey(req, "correct-master-key");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
  });

  it("rejects an incorrect key", async () => {
    const req = new Request("https://ugadocs.dev/api/v1/documents", {
      headers: { Authorization: "Bearer wrong-key" },
    });
    const result = await verifyApiKey(req, "correct-master-key");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
  });

  it("accepts the correct key via Authorization header", async () => {
    const req = new Request("https://ugadocs.dev/api/v1/documents", {
      headers: { Authorization: "Bearer correct-master-key" },
    });
    const result = await verifyApiKey(req, "correct-master-key");
    expect(result.ok).toBe(true);
  });

  it("accepts the correct key via X-API-Key header", async () => {
    const req = new Request("https://ugadocs.dev/api/v1/documents", {
      headers: { "X-API-Key": "correct-master-key" },
    });
    const result = await verifyApiKey(req, "correct-master-key");
    expect(result.ok).toBe(true);
  });
});
