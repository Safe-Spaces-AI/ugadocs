// SPDX-License-Identifier: Apache-2.0
// Tests for POST /api/v1/documents/organize: authorization, folder/tag updates,
// workspace moves, and sealed R2 body re-sealing (fail-closed without keyring).

import { describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));
import worker from "../src/index.ts";
import { D1Store } from "../src/db/d1.ts";
import { DocumentsService } from "../src/documents/service.ts";
import { openBody } from "../src/documents/envelope.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";
import { FakeR2 } from "./helpers/fake-r2.ts";

function makeKeyring() {
  const raw = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  return JSON.stringify({ active: "k1", keys: { k1: raw } });
}

async function seed(options: { keyring?: string } = {}) {
  const db = new SqliteD1();
  const store = new D1Store(db as unknown as D1Database);
  const r2 = new FakeR2();

  const alice = await store.createUser({
    email: "alice@ugadocs.dev",
    name: "Alice",
    initials: "AL",
    color: "#1a73e8",
    role: "owner",
    platformRole: "user",
    passwordHash: "h",
    passwordSalt: "s",
  });
  const bob = await store.createUser({
    email: "bob@ugadocs.dev",
    name: "Bob",
    initials: "BO",
    color: "#176b45",
    role: "owner",
    platformRole: "user",
    passwordHash: "h",
    passwordSalt: "s",
  });

  const wsAlice = await store.createWorkspace({
    id: "ws_alice",
    name: "Alice Personal",
    kind: "personal",
    ownerUserId: alice.id,
  });
  await store.addWorkspaceMember({ workspaceId: wsAlice.id, userId: alice.id, role: "owner" });

  const wsTeam = await store.createWorkspace({
    id: "ws_team",
    name: "Shared Team",
    kind: "team",
    ownerUserId: alice.id,
  });
  await store.addWorkspaceMember({ workspaceId: wsTeam.id, userId: alice.id, role: "owner" });
  await store.addWorkspaceMember({ workspaceId: wsTeam.id, userId: bob.id, role: "viewer" });

  const wsBob = await store.createWorkspace({
    id: "ws_bob",
    name: "Bob Personal",
    kind: "personal",
    ownerUserId: bob.id,
  });
  await store.addWorkspaceMember({ workspaceId: wsBob.id, userId: bob.id, role: "owner" });

  const aliceSession = await store.createSession(alice.id, "ua", "127.0.0.1", 3600);
  const bobSession = await store.createSession(bob.id, "ua", "127.0.0.1", 3600);

  const docs = new DocumentsService(store, r2 as unknown as R2Bucket, null, options.keyring);
  const env = {
    UGADOCS_DB: db as unknown as D1Database,
    UGADOCS_R2: r2 as unknown as R2Bucket,
    ...(options.keyring ? { DOCUMENT_KEYRING: options.keyring } : {}),
  } as unknown as Env;

  return {
    store,
    r2,
    docs,
    env,
    alice,
    bob,
    wsAlice,
    wsTeam,
    wsBob,
    aliceToken: aliceSession.token,
    bobToken: bobSession.token,
  };
}

async function callOrganize(env: Env, token: string, payload: Record<string, unknown>) {
  const req = new Request("https://ugadocs.dev/api/v1/documents/organize", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  return worker.fetch(req, env, {
    waitUntil: () => {},
    passThroughOnException: () => {},
  } as unknown as ExecutionContext);
}

describe("POST /api/v1/documents/organize", () => {
  it("updates folder/tag and moves unsealed documents across authorized workspaces", async () => {
    const { store, docs, env, alice, wsAlice, wsTeam, aliceToken } = await seed();
    const doc = await docs.createDocument({
      workspaceId: wsAlice.id,
      title: "Quarterly Report",
      content: "Revenue summary",
      tags: ["finance"],
      createdBy: alice.id,
      actor: alice.name,
    });

    const res = await callOrganize(env, aliceToken, {
      documentIds: [doc.id],
      targetWorkspaceId: wsTeam.id,
      folder: "google-drive",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      updated: Array<{ id: string; workspaceId: string; tags: string[] }>;
      failed: Array<{ id: string; status: number; error: string }>;
    };
    expect(body.failed).toEqual([]);
    expect(body.updated).toEqual([
      { id: doc.id, workspaceId: wsTeam.id, tags: ["finance", "google-drive"] },
    ]);

    const row = await store.getDocumentById(doc.id);
    expect(row?.workspace_id).toBe(wsTeam.id);
    expect(JSON.parse(row?.tags_json || "[]")).toEqual(["finance", "google-drive"]);
  });

  it("denies unauthorized source documents and unauthorized target workspaces", async () => {
    const { store, docs, env, alice, bob, wsAlice, wsTeam, wsBob, aliceToken, bobToken } = await seed();
    const aliceDoc = await docs.createDocument({
      workspaceId: wsAlice.id,
      title: "Alice Private",
      content: "Secret",
      createdBy: alice.id,
      actor: alice.name,
    });
    const teamDoc = await docs.createDocument({
      workspaceId: wsTeam.id,
      title: "Team Doc",
      content: "Shared",
      createdBy: alice.id,
      actor: alice.name,
    });

    // Alice cannot move her doc into Bob's workspace (403/404 on target workspace)
    const deniedTarget = await callOrganize(env, aliceToken, {
      documentIds: [aliceDoc.id],
      targetWorkspaceId: wsBob.id,
      folder: "moved",
    });
    expect([403, 404]).toContain(deniedTarget.status);
    expect((await store.getDocumentById(aliceDoc.id))?.workspace_id).toBe(wsAlice.id);

    // Bob (viewer on wsTeam, no access on wsAlice) cannot organize either doc
    const deniedSource = await callOrganize(env, bobToken, {
      documentIds: [aliceDoc.id, teamDoc.id],
      folder: "hijacked",
    });
    expect(deniedSource.status).toBe(200);
    const body = (await deniedSource.json()) as {
      updated: unknown[];
      failed: Array<{ id: string; status: number }>;
    };
    expect(body.updated).toEqual([]);
    expect(body.failed.length).toBe(2);
    expect(JSON.parse((await store.getDocumentById(teamDoc.id))?.tags_json || "[]")).toEqual([]);
  });

  it("re-seals sealed R2 bodies under targetWorkspaceId and fails closed with 409 when keyring is missing", async () => {
    const keyring = makeKeyring();
    const { store, r2, docs, env, alice, wsAlice, wsTeam, aliceToken } = await seed({ keyring });
    const doc = await docs.createDocument({
      workspaceId: wsAlice.id,
      title: "Sealed Contract",
      content: "Confidential terms",
      createdBy: alice.id,
      actor: alice.name,
    });
    const beforeRow = await store.getDocumentById(doc.id);
    expect(beforeRow?.r2_key?.startsWith("sealed/v1/")).toBe(true);

    // Without keyring in env, moving a sealed doc must fail closed with 409
    const envWithoutKeyring = {
      UGADOCS_DB: env.UGADOCS_DB,
      UGADOCS_R2: env.UGADOCS_R2,
    } as unknown as Env;
    const conflictRes = await callOrganize(envWithoutKeyring, aliceToken, {
      documentIds: [doc.id],
      targetWorkspaceId: wsTeam.id,
    });
    expect(conflictRes.status).toBe(409);
    expect((await store.getDocumentById(doc.id))?.workspace_id).toBe(wsAlice.id);

    // With keyring, moving re-seals under wsTeam
    const okRes = await callOrganize(env, aliceToken, {
      documentIds: [doc.id],
      targetWorkspaceId: wsTeam.id,
      folder: "contracts",
    });
    expect(okRes.status).toBe(200);
    const afterRow = await store.getDocumentById(doc.id);
    expect(afterRow?.workspace_id).toBe(wsTeam.id);
    expect(afterRow?.r2_key).not.toBe(beforeRow?.r2_key);
    expect(afterRow?.r2_key?.startsWith("sealed/v1/")).toBe(true);

    const stored = await r2.get(afterRow!.r2_key!);
    expect(stored).not.toBeNull();
    const bytes = new Uint8Array(await stored!.arrayBuffer());
    // Old workspace AAD must fail; new workspace AAD must succeed
    await expect(openBody(keyring, wsAlice.id, afterRow!.r2_key!, bytes)).rejects.toThrow();
    const opened = await openBody(keyring, wsTeam.id, afterRow!.r2_key!, bytes);
    expect(new TextDecoder().decode(opened)).toBe("Confidential terms");
  });
});
