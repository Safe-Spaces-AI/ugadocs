// SPDX-License-Identifier: Apache-2.0
// Documents on D1 + R2: creation, R2 payloads, revision concurrency, cleanup,
// soft delete, comments/audit, legacy import and database integrity.

import { describe, expect, it } from "vitest";
import { D1Store } from "../src/db/d1.ts";
import { DocumentsService, contentKeyFor, MAX_CONTENT_BYTES } from "../src/documents/service.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";
import { FakeR2 } from "./helpers/fake-r2.ts";

function makeService() {
  const db = new SqliteD1();
  const store = new D1Store(db as unknown as D1Database);
  const r2 = new FakeR2();
  const service = new DocumentsService(store, r2 as unknown as R2Bucket, null);
  return { db, store, r2, service };
}

async function seedUserAndWorkspace(store: D1Store) {
  const user = await store.createUser({
    email: "owner@ugadocs.dev",
    name: "Owner",
    initials: "OW",
    color: "#1a73e8",
    role: "owner",
    platformRole: "superadmin",
    passwordHash: "hash",
    passwordSalt: "salt",
  });
  const workspace = await store.createWorkspace({ name: "Default Workspace", slug: "default", ownerUserId: user.id });
  await store.upsertMember(workspace.id, user.id, "owner");
  return { user, workspace };
}

describe("DocumentsService (D1 + R2)", () => {
  it("stores metadata in D1 and the payload in R2", async () => {
    const { store, r2, service } = makeService();
    const { user, workspace } = await seedUserAndWorkspace(store);

    const doc = await service.createDocument({
      workspaceId: workspace.id,
      title: "Board memo",
      content: "Hello {{client_name}}, the board meets on {{meeting_date:date}}.",
      createdBy: user.id,
      actor: user.name,
    });

    expect(doc.revision).toBe(1);
    expect(doc.roomId).toMatch(/^room_/);
    const key = contentKeyFor(doc.id, 1, "markdown");
    expect(r2.objects.has(key)).toBe(true);
    expect(new TextDecoder().decode(r2.objects.get(key)!.bytes)).toContain("Board memo".length > 0 ? "Hello" : "");

    const row = await store.getDocumentById(doc.id);
    expect(row?.r2_key).toBe(key);
    expect(row?.checksum_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Number(row?.size_bytes)).toBeGreaterThan(0);

    // Field inference still runs over the content.
    const loaded = await service.getDocument(doc.id);
    expect(loaded?.content).toContain("{{client_name}}");
    expect(loaded?.fields.map((f) => f.key)).toContain("client_name");

    // Audit is recorded in D1.
    const audit = await service.listAuditEvents(doc.id);
    expect(audit.some((e) => e.action === "document.created")).toBe(true);
  });

  it("writes a new immutable object per revision and removes the superseded one", async () => {
    const { store, r2, service } = makeService();
    const { workspace } = await seedUserAndWorkspace(store);
    const doc = await service.createDocument({ workspaceId: workspace.id, title: "Draft", content: "one" });

    const updated = await service.updateDocument(doc.id, { content: "two" }, { actorUserId: null });
    expect(updated.revision).toBe(2);

    const first = contentKeyFor(doc.id, 1, "markdown");
    const second = contentKeyFor(doc.id, 2, "markdown");
    expect(r2.objects.has(first)).toBe(false);
    expect(r2.objects.has(second)).toBe(true);
    expect(await r2.get(second).then((o) => (o as { text(): Promise<string> }).text())).toBe("two");
  });

  it("refuses a stale baseRevision and keeps the current bytes", async () => {
    const { store, r2, service } = makeService();
    const { workspace } = await seedUserAndWorkspace(store);
    const doc = await service.createDocument({ workspaceId: workspace.id, title: "Doc", content: "v1" });
    await service.updateDocument(doc.id, { content: "v2" }, {});

    await expect(service.updateDocument(doc.id, { content: "v3", baseRevision: 1 }, {})).rejects.toThrow(/Revision conflict/);
    const current = await service.getDocument(doc.id);
    expect(current?.content).toBe("v2");
    expect(r2.objects.size).toBe(1);
  });

  it("soft-deletes a document and keeps its bytes for recovery", async () => {
    const { store, r2, service } = makeService();
    const { user, workspace } = await seedUserAndWorkspace(store);
    const doc = await service.createDocument({ workspaceId: workspace.id, title: "Doomed", content: "keep me" });
    const key = contentKeyFor(doc.id, 1, "markdown");

    const result = await service.deleteDocument(doc.id, user.name, user.id);
    expect(result.deleted).toBe(true);
    expect(await store.getDocumentById(doc.id)).toBeNull();
    const deleted = await store.getDocumentById(doc.id, true);
    expect(deleted?.deleted_at).toBeTruthy();
    expect(r2.objects.has(key)).toBe(true);
    const audit = await service.listAuditEvents(doc.id);
    expect(audit.some((e) => e.action === "document.deleted")).toBe(true);
  });

  it("keeps comments in D1 with their document", async () => {
    const { store, service } = makeService();
    const { user, workspace } = await seedUserAndWorkspace(store);
    const doc = await service.createDocument({ workspaceId: workspace.id, title: "Reviewed", content: "text" });
    const comment = await service.addComment({
      documentId: doc.id,
      author: user.name,
      body: "Please tighten this paragraph.",
      anchor: { exact: "text" },
      authorUserId: user.id,
    });
    expect(comment.documentId).toBe(doc.id);
    const listed = await service.listComments(doc.id);
    expect(listed).toHaveLength(1);
    expect(listed[0].body).toContain("tighten");
  });

  it("enforces the content size limit and clears the failed write", async () => {
    const { store, r2, service } = makeService();
    const { workspace } = await seedUserAndWorkspace(store);
    const huge = "a".repeat(MAX_CONTENT_BYTES + 1);
    await expect(service.createDocument({ workspaceId: workspace.id, title: "Too big", content: huge })).rejects.toThrow(/exceeds/);
    expect(r2.objects.size).toBe(0);
  });

  it("imports a legacy workspace document with its room id preserved", async () => {
    const { store, r2 } = makeService();
    const { workspace } = await seedUserAndWorkspace(store);
    const legacyDoc = {
      id: "doc_legacy_1",
      roomId: "room_legacy_1",
      title: "Legacy memo",
      content: "Imported body {{amount:number}}",
      format: "markdown",
      revision: 3,
      publicRole: "viewer",
      tags: ["legacy"],
      fields: [],
      metadata: {},
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-02T00:00:00.000Z",
    };
    const legacy = {
      getDocument: async (id: string) => (id === legacyDoc.id ? legacyDoc : null),
      listDocuments: async () => [legacyDoc],
      listComments: async () => [],
      listAuditEvents: async () => [],
    };
    const service = new DocumentsService(store, r2 as unknown as R2Bucket, () => legacy);

    const loaded = await service.getDocument("doc_legacy_1", "default");
    expect(loaded?.id).toBe("doc_legacy_1");
    expect(loaded?.content).toContain("Imported body");
    const row = await store.getDocumentById("doc_legacy_1");
    expect(row?.workspace_id).toBe(workspace.id);
    expect(row?.room_id).toBe("room_legacy_1");
    expect(row?.revision).toBe(3);

    // A second read is served from D1, not the legacy DO.
    const again = await service.getDocument("doc_legacy_1", "default");
    expect(again?.storage).toBe("r2");
  });

  it("refuses a document whose workspace does not exist (foreign keys are on)", async () => {
    const { store } = makeService();
    await expect(
      store.createDocument({
        workspaceId: "wsp_missing",
        roomId: "room_x",
        title: "Orphan",
        format: "markdown",
        revision: 1,
      }),
    ).rejects.toThrow(/FOREIGN KEY|constraint/i);
  });

  it("reports a clean integrity state after normal operation", async () => {
    const { store, service } = makeService();
    const { workspace } = await seedUserAndWorkspace(store);
    const doc = await service.createDocument({ workspaceId: workspace.id, title: "A", content: "a" });
    await service.addComment({ documentId: doc.id, author: "A", body: "b" });
    const report = await store.integrityReport();
    expect(report.foreignKeyViolations).toHaveLength(0);
    expect(report.orphanDocuments).toBe(0);
    expect(report.orphanVersions).toBe(0);
    expect(report.orphanComments).toBe(0);
    expect(report.duplicateEmails).toBe(0);
    expect(report.documentsWithoutRoom).toBe(0);
  });
});
