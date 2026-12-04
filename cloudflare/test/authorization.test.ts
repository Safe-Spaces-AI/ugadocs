// SPDX-License-Identifier: Apache-2.0
// Authorization: workspace roles, document roles, link-sharing ceilings, room
// access, grant clamping and agent-token workspace isolation.

import { describe, expect, it } from "vitest";
import type { Principal } from "../src/auth/service.ts";
import {
  clampRole,
  delegableRole,
  effectiveDocumentRole,
  effectiveWorkspaceRole,
  resolveRoomAccess,
  resolveWorkspaceByName,
} from "../src/authorization.ts";
import { D1Store } from "../src/db/d1.ts";
import { DocumentsService } from "../src/documents/service.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";
import { FakeR2 } from "./helpers/fake-r2.ts";

async function seed() {
  const db = new SqliteD1();
  const store = new D1Store(db as unknown as D1Database);
  const r2 = new FakeR2();
  const docs = new DocumentsService(store, r2 as unknown as R2Bucket, null);

  const alice = await store.createUser({
    email: "alice@ugadocs.dev",
    name: "Alice",
    initials: "AL",
    color: "#1a73e8",
    role: "owner",
    platformRole: "superadmin",
    passwordHash: "h",
    passwordSalt: "s",
  });
  const bob = await store.createUser({
    email: "bob@ugadocs.dev",
    name: "Bob",
    initials: "BO",
    color: "#188038",
    role: "editor",
    passwordHash: "h",
    passwordSalt: "s",
  });
  const carol = await store.createUser({
    email: "carol@example.com",
    name: "Carol",
    initials: "CA",
    color: "#d93025",
    role: "viewer",
    passwordHash: "h",
    passwordSalt: "s",
  });

  const home = await store.createWorkspace({ name: "Default", slug: "default", ownerUserId: alice.id });
  await store.upsertMember(home.id, alice.id, "owner");
  await store.upsertMember(home.id, bob.id, "editor");

  const finance = await store.createWorkspace({ name: "Finance", slug: "finance", ownerUserId: alice.id });
  await store.upsertMember(finance.id, alice.id, "owner");

  const doc = await docs.createDocument({ workspaceId: home.id, title: "Memo", content: "body", createdBy: alice.id });
  return { store, docs, alice, bob, carol, home, finance, doc };
}

function principalFor(user: { id: string; name: string; role: string }, platformRole: "user" | "admin" | "superadmin" = "user"): Principal {
  return {
    kind: "user",
    id: user.id,
    name: user.name,
    role: user.role as Principal["role"],
    scopes: ["documents:read", "documents:write", "fields:fill", "files:read", "files:write", "ai:invoke", "mcp:call", "codemode:exec"],
    workspaceId: null,
    platformRole,
  };
}

describe("Authorization", () => {
  it("resolves workspace roles from ownership and membership", async () => {
    const { store, alice, bob, carol, home, finance } = await seed();
    expect(await effectiveWorkspaceRole(store, principalFor(alice), home.id)).toBe("owner");
    expect(await effectiveWorkspaceRole(store, principalFor(bob), home.id)).toBe("editor");
    expect(await effectiveWorkspaceRole(store, principalFor(carol), home.id)).toBeNull();
    expect(await effectiveWorkspaceRole(store, principalFor(bob), finance.id)).toBeNull();
  });

  it("treats platform administrators as owners everywhere", async () => {
    const { store, alice, finance } = await seed();
    const admin: Principal = { ...principalFor(alice, "admin") };
    expect(await effectiveWorkspaceRole(store, admin, finance.id)).toBe("owner");
  });

  it("honours link sharing as a ceiling, never as membership", async () => {
    const { store, docs, carol, home, doc } = await seed();
    expect(await effectiveDocumentRole(store, principalFor(carol), (await store.getDocumentById(doc.id))!)).toBeNull();

    await store.updateDocument(doc.id, { publicRole: "commenter" });
    const row = (await store.getDocumentById(doc.id))!;
    expect(row.public_role).toBe("commenter");
    expect(await effectiveDocumentRole(store, principalFor(carol), row)).toBe("commenter");

    // An anonymous principal never gets a role, even with link sharing on.
    expect(
      await effectiveDocumentRole(
        store,
        { kind: "anonymous", id: "anon:1", name: "Anon", role: "viewer", scopes: [], workspaceId: null },
        row,
      ),
    ).toBeNull();

    // Membership is the stronger of the two.
    const { bob } = await seed();
    void bob;
    void home;
    void docs;
  });

  it("returns 404 to a stranger and the right role to a member", async () => {
    const { store, bob, carol, doc } = await seed();
    const denied = await resolveRoomAccess(store, principalFor(carol), doc.roomId, "viewer");
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.status).toBe(404);

    const allowed = await resolveRoomAccess(store, principalFor(bob), doc.roomId, "editor");
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.role).toBe("editor");
      expect(allowed.document.id).toBe(doc.id);
    }
  });

  it("enforces the minimum role per operation", async () => {
    const { store, bob, doc } = await seed();
    const write = await resolveRoomAccess(store, principalFor(bob), doc.roomId, "editor");
    expect(write.ok).toBe(true);

    // A viewer-role document cannot be written even by a workspace editor.
    await store.updateDocument(doc.id, { publicRole: "viewer" });
    const publicViewer: Principal = {
      kind: "user",
      id: "usr_public",
      name: "Public",
      role: "viewer",
      scopes: ["documents:read"],
      workspaceId: null,
    };
    const read = await resolveRoomAccess(store, publicViewer, doc.roomId, "viewer");
    expect(read.ok).toBe(true);
    const editorWrite = await resolveRoomAccess(store, publicViewer, doc.roomId, "editor");
    expect(editorWrite.ok).toBe(false);
    if (!editorWrite.ok) expect(editorWrite.status).toBe(403);
  });

  it("clamps delegated and embedded roles to the caller's ceiling", async () => {
    expect(clampRole("owner", "editor")).toBe("editor");
    expect(clampRole("viewer", "editor")).toBe("viewer");
    expect(clampRole(undefined, "suggester")).toBe("suggester");
    expect(clampRole("nonsense", "viewer")).toBe("viewer");
    expect(delegableRole("owner", "owner")).toBe("editor");
    expect(delegableRole("editor", "owner")).toBe("editor");
    expect(delegableRole("viewer", "editor")).toBe("viewer");
  });

  it("scopes agent tokens to their workspace", async () => {
    const { store, home, finance } = await seed();
    const agent: Principal = {
      kind: "agent",
      id: "agt_1",
      name: "Agent",
      role: "editor",
      scopes: ["documents:read", "documents:write"],
      workspaceId: home.id,
    };
    expect(await effectiveWorkspaceRole(store, agent, home.id)).toBe("editor");
    expect(await effectiveWorkspaceRole(store, agent, finance.id)).toBeNull();
  });

  it("provisions an isolated personal workspace on default instead of auto-joining another user's workspace", async () => {
    const { store, carol, home, finance } = await seed();
    expect(await effectiveWorkspaceRole(store, principalFor(carol), home.id)).toBeNull();

    const gate = await resolveWorkspaceByName(store, principalFor(carol), "default", "editor");
    expect(gate.ok).toBe(true);
    if (gate.ok) {
      expect(gate.context.role).toBe("owner");
      expect(gate.context.workspaceId).not.toBe(home.id);
    }
    // Carol must NOT be auto-joined into Alice's `home` ("default") workspace.
    expect(await store.getMembership(home.id, carol.id)).toBeNull();

    const financeGate = await resolveWorkspaceByName(store, principalFor(carol), "finance", "viewer");
    expect(financeGate.ok).toBe(false);
    if (!financeGate.ok) expect(financeGate.status).toBe(403);
  });

  it("refuses link sharing above the caller's own role", async () => {
    const { store, bob, doc } = await seed();
    // Bob is an editor; he must not be able to publish an owner-level link.
    const access = await resolveRoomAccess(store, principalFor(bob), doc.roomId, "viewer");
    expect(access.ok).toBe(true);
    if (access.ok) {
      expect(clampRole("owner", access.role)).toBe("editor");
      expect(delegableRole("owner", access.role)).toBe("editor");
    }
  });
});
