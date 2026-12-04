// SPDX-License-Identifier: Apache-2.0
// Authentication against the real D1 schema: registration, duplicate emails,
// password verification, sessions, expiry, logout, suspension and delegable
// agent tokens (including privilege-escalation refusals).

import { describe, expect, it } from "vitest";
import { AuthService, roleRank, sanitizeScopes, userPrincipal } from "../src/auth/service.ts";
import { D1Store } from "../src/db/d1.ts";
import { sha256Hex } from "../src/security.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";

function makeAuth() {
  const db = new SqliteD1();
  const store = new D1Store(db as unknown as D1Database);
  const auth = new AuthService(store, null, { sessionTtlMs: 60_000 });
  return { db, store, auth };
}

const ALICE = { email: "alice@ugadocs.dev", password: "correct horse battery", name: "Alice Nakato" };
const BOB = { email: "bob@ugadocs.dev", password: "another long secret", name: "Bob Okello" };

describe("AuthService (D1)", () => {
  it("registers the first account as superadmin with an isolated personal workspace", async () => {
    const { store, auth, db } = makeAuth();
    const { user, token, workspace } = await auth.register(ALICE);
    expect(user.email).toBe("alice@ugadocs.dev");
    expect(user.role).toBe("owner");

    const row = await store.getUserById(user.id);
    expect(row?.platform_role).toBe("superadmin");
    expect(row?.status).toBe("active");
    expect(row?.password_hash).not.toContain(ALICE.password);
    expect(row?.password_scheme).toBe("pbkdf2-sha256-100000");

    expect(workspace.kind).toBe("personal");
    expect(workspace.owner_user_id).toBe(user.id);
    const membership = await store.getMembership(workspace.id, user.id);
    expect(membership?.role).toBe("owner");

    const principal = await auth.resolveToken(token);
    expect(principal?.kind).toBe("user");
    expect(principal?.platformRole).toBe("superadmin");
    expect(principal?.scopes).toContain("documents:write");
    // Users never hold the wildcard scope, so scope checks are meaningful.
    expect(principal?.scopes).not.toContain("*");

    // Exactly one users table row, and the password columns are hashes.
    const raw = db.db.prepare("SELECT password_hash, password_salt FROM users").all() as Array<Record<string, string>>;
    expect(raw).toHaveLength(1);
    expect(raw[0].password_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(raw[0].password_salt).toMatch(/^[0-9a-f]{32}$/);
  });

  it("gives later individual accounts the user platform role and their own isolated personal workspace", async () => {
    const { store, auth } = makeAuth();
    const alice = await auth.register(ALICE);
    const bob = await auth.register(BOB);
    const row = await store.getUserById(bob.user.id);
    expect(row?.platform_role).toBe("user");
    expect(bob.workspace.kind).toBe("personal");
    expect(bob.workspace.id).not.toBe(alice.workspace.id);
    expect(await store.getMembership(bob.workspace.id, bob.user.id)).toMatchObject({ role: "owner" });
    // Bob is NOT auto-joined into Alice's workspace.
    expect(await store.getMembership(alice.workspace.id, bob.user.id)).toBeNull();
  });

  it("refuses duplicate registration regardless of email case", async () => {
    const { auth } = makeAuth();
    await auth.register(ALICE);
    await expect(auth.register({ ...ALICE, email: "ALICE@ugadocs.dev" })).rejects.toThrow(/already exists/);
  });

  it("refuses weak passwords and malformed emails", async () => {
    const { auth } = makeAuth();
    await expect(auth.register({ email: "x@y.dev", password: "short" })).rejects.toThrow(/at least 8/);
    await expect(auth.register({ email: "not-an-email", password: "long enough password" })).rejects.toThrow(/valid email/);
  });

  it("verifies the password with the same scheme and refuses a wrong one", async () => {
    const { auth } = makeAuth();
    const { user, token } = await auth.register(ALICE);
    await expect(auth.login({ email: ALICE.email, password: "wrong password" })).rejects.toThrow(/Invalid email or password/);
    const session = await auth.login({ email: ALICE.email, password: ALICE.password });
    expect(session.user.id).toBe(user.id);
    expect(session.token).not.toBe(token);

    const row = await auth.resolveToken(session.token);
    expect(row?.id).toBe(user.id);
  });

  it("refuses a session whose expiry has passed", async () => {
    const { store, auth } = makeAuth();
    const { user } = await auth.register(ALICE);
    const raw = "expired-token-value";
    await store.createSession({
      tokenHash: await sha256Hex(raw),
      userId: user.id,
      expiresAt: new Date(Date.now() - 5_000).toISOString(),
    });
    expect(await auth.resolveToken(raw)).toBeNull();
  });

  it("logout revokes the session", async () => {
    const { auth } = makeAuth();
    const { token } = await auth.register(ALICE);
    expect(await auth.resolveToken(token)).not.toBeNull();
    await auth.logout(token);
    expect(await auth.resolveToken(token)).toBeNull();
  });

  it("refuses login for a suspended account", async () => {
    const { store, auth } = makeAuth();
    const { user } = await auth.register(ALICE);
    await store.setStatus(user.id, "suspended");
    await expect(auth.login({ email: ALICE.email, password: ALICE.password })).rejects.toThrow(/not active/);
  });

  it("scopes agent tokens to the caller and refuses escalation", async () => {
    const { auth } = makeAuth();
    const { token: adminToken } = await auth.register(ALICE);
    const admin = (await auth.resolveToken(adminToken))!;

    const created = await auth.createAgentToken(admin, {
      name: "Reporting agent",
      role: "editor",
      scopes: ["documents:read", "documents:write"],
      expiresInDays: 1,
    });
    const agent = await auth.resolveToken(created.token);
    expect(agent?.kind).toBe("agent");
    expect(agent?.role).toBe("editor");
    expect(agent?.scopes).toEqual(["documents:read", "documents:write"]);

    // A plain editor may not mint an owner-role token.
    await auth.register(BOB);
    const bob = (await auth.login({ email: BOB.email, password: BOB.password })).token;
    const bobPrincipal = (await auth.resolveToken(bob))!;
    expect(bobPrincipal.role).toBe("editor");
    await expect(auth.createAgentToken(bobPrincipal, { name: "x", role: "owner" })).rejects.toThrow(/escalation/);

    // An editor cannot ask for an admin scope: it is filtered out, and a request
    // for nothing else is refused outright.
    await expect(auth.createAgentToken(bobPrincipal, { name: "x", scopes: ["admin:tokens"] })).rejects.toThrow(/delegable/);
    const limited = await auth.createAgentToken(bobPrincipal, { name: "y", scopes: ["documents:read", "admin:tokens"] });
    expect(limited.meta.scopes).toEqual(["documents:read"]);

    // Listing is scoped: the editor sees only its own token.
    expect((await auth.listAgentTokens(bobPrincipal)).length).toBe(1);
    expect((await auth.listAgentTokens(admin)).length).toBe(2);

    // Revocation is owner-scoped.
    await auth.revokeAgentToken(bobPrincipal, String(created.meta.id));
    expect(await auth.resolveToken(created.token)).not.toBeNull(); // not Bob's token: still valid
    await auth.revokeAgentToken(admin, String(created.meta.id));
    expect(await auth.resolveToken(created.token)).toBeNull();
  });

  it("sanitizeScopes keeps only what the caller holds", () => {
    const viewer = {
      kind: "user" as const,
      id: "usr_1",
      name: "V",
      role: "viewer" as const,
      scopes: ["documents:read"],
      workspaceId: null,
    };
    expect(sanitizeScopes(viewer, ["documents:read", "documents:write"])).toEqual(["documents:read"]);
    expect(roleRank("owner")).toBeGreaterThan(roleRank("editor"));
    const p = userPrincipal({
      id: "usr_2",
      email: "e@x.dev",
      name: "E",
      initials: "E",
      color: "#fff",
      role: "editor",
      platform_role: "user",
      status: "active",
      password_hash: "h",
      password_salt: "s",
      password_scheme: "pbkdf2-sha256-100000",
      created_at: "2026-01-01T00:00:00.000Z",
      last_login_at: null,
      updated_at: null,
    });
    expect(p.scopes).not.toContain("admin:tokens");
    expect(p.scopes).toContain("documents:read");
  });
});
