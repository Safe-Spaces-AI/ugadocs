// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { AuthService } from "../src/auth/service.ts";
import { renderBlogIndexPage, renderBlogPostPage, renderChangelogPage, renderMarkdownHtml } from "../src/cms.ts";
import { encryptSecret } from "../src/crypto.ts";
import { D1Store } from "../src/db/d1.ts";
import { DocumentsService } from "../src/documents/service.ts";
import { dispatchDocumentSync, processSyncJob, type SyncJobMessage } from "../src/sync.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";
import { FakeR2 } from "./helpers/fake-r2.ts";

function makeSyncEnv() {
  const sqlite = new SqliteD1();
  const store = new D1Store(sqlite as unknown as D1Database);
  const auth = new AuthService(store, null, { sessionTtlMs: 60_000 });
  const r2 = new FakeR2();
  const docs = new DocumentsService(store, r2 as unknown as R2Bucket, () => null);
  const env = {
    UGADOCS_DB: sqlite as unknown as D1Database,
    UGADOCS_R2: r2 as unknown as R2Bucket,
    GRANT_SIGNING_SECRET: "test-master-secret-for-sync-encryption-32b",
  } as unknown as Env;
  return { sqlite, store, auth, r2, docs, env };
}

describe("Cloudflare Queue external storage/DB sync worker", () => {
  it("enqueues sync jobs to UGADOCS_SYNC_QUEUE when bound", async () => {
    const { env } = makeSyncEnv();
    const sent: SyncJobMessage[] = [];
    (env as unknown as { UGADOCS_SYNC_QUEUE: { send: (m: SyncJobMessage) => Promise<void> } }).UGADOCS_SYNC_QUEUE = {
      send: async (m) => {
        sent.push(m);
      },
    };
    const job: SyncJobMessage = {
      workspaceId: "wsp_1",
      documentId: "doc_1",
      revision: 3,
      action: "upsert",
      enqueuedAt: new Date().toISOString(),
    };
    await dispatchDocumentSync(env, job);
    expect(sent).toEqual([job]);
  });

  it("skips cleanly when workspace has no external storage target", async () => {
    const { auth, env } = makeSyncEnv();
    const reg = await auth.register({ email: "solo@ugadocs.dev", password: "strong password 123", name: "Solo" });
    const res = await processSyncJob(env, {
      workspaceId: reg.workspace.id,
      documentId: "doc_none",
      revision: 1,
      action: "upsert",
      enqueuedAt: new Date().toISOString(),
    });
    expect(res).toMatchObject({ synced: false, skipped: true, reason: "no_enabled_storage_target" });
  });

  it("decrypts credentials, syncs document to S3-compatible target, updates D1 status, and logs audit event", async () => {
    const { auth, store, docs, env } = makeSyncEnv();
    const reg = await auth.register({
      email: "lead@acme.ug",
      password: "strong password 123",
      name: "Lead",
      accountType: "team",
      teamName: "Acme Corp",
    });
    const encCred = await encryptSecret("s3-bearer-token-xyz", env.GRANT_SIGNING_SECRET, "storage-target");
    await store.upsertWorkspaceStorageTarget({
      workspaceId: reg.workspace.id,
      kind: "s3-compatible",
      endpointUrl: "https://s3.acme.ug",
      bucketOrSchema: "acme-vault",
      credentialsEnc: encCred,
      syncMode: "mirror",
      updatedBy: reg.user.id,
    });
    const doc = await docs.createDocument({
      workspaceId: reg.workspace.id,
      title: "Board Minutes",
      content: "Approved Q4 budget.",
      createdBy: reg.user.id,
      actor: reg.user.name,
    });

    let capturedUrl = "";
    let capturedAuth = "";
    let capturedMethod = "";
    const res = await processSyncJob(
      env,
      {
        workspaceId: reg.workspace.id,
        documentId: doc.id,
        revision: doc.revision,
        action: "upsert",
        enqueuedAt: new Date().toISOString(),
      },
      async (input, init) => {
        capturedUrl = String(input);
        capturedMethod = String(init?.method || "");
        capturedAuth = String((init?.headers as Record<string, string>)?.Authorization || "");
        return new Response(null, { status: 200 });
      },
    );

    expect(res).toEqual({ synced: true, status: 200, targetKind: "s3-compatible" });
    expect(capturedMethod).toBe("PUT");
    expect(capturedUrl).toBe(`https://s3.acme.ug/acme-vault/docs/${doc.id}/r${doc.revision}.json`);
    expect(capturedAuth).toBe("Bearer s3-bearer-token-xyz");

    const updatedTarget = await store.getWorkspaceStorageTarget(reg.workspace.id);
    expect(updatedTarget?.last_sync_status).toMatch(/^ok: r/);
    const audits = await store.listRecentAuditEvents(10);
    expect(audits.some((a) => a.action === "storage.synced")).toBe(true);
  });
});

describe("Dedicated Blog and Changelog CMS", () => {
  it("creates, updates, lists, and renders XSS-safe blog posts and changelog releases with zero em-dashes", async () => {
    const { store, auth } = makeSyncEnv();
    const admin = await auth.register({ email: "ceo@ugadocs.dev", password: "strong password 123", name: "Founder" });

    const blog = await store.createCmsPost({
      kind: "blog",
      title: "Launching Ugadocs Team Workspaces",
      summary: "Private personal spaces and shared team workspaces.",
      bodyMarkdown: "# Overview\n\nBuilt with **D1** and <script>alert(1)</script> safety.\n\n- Isolated workspaces\n- Organisational AI",
      category: "Engineering",
      status: "published",
      authorUserId: admin.user.id,
      authorName: admin.user.name,
    });
    expect(blog.slug).toBe("launching-ugadocs-team-workspaces");

    const change = await store.createCmsPost({
      kind: "changelog",
      title: "Release 2.1.0: Teams, Mail and CMS",
      summary: "Added team workspaces, mail delivery, and dedicated blog CMS.",
      bodyMarkdown: "- Added isolated personal and team workspaces\n- Added encrypted mail settings",
      versionTag: "v2.1.0",
      category: "Release",
      status: "published",
      authorUserId: admin.user.id,
      authorName: admin.user.name,
    });
    expect(change.version_tag).toBe("v2.1.0");

    const renderedMd = renderMarkdownHtml(blog.body_markdown);
    expect(renderedMd).toContain("<strong>D1</strong>");
    expect(renderedMd).not.toContain("<script>");

    const blogIndex = renderBlogIndexPage(await store.listCmsPosts({ kind: "blog", status: "published" }));
    const blogPage = renderBlogPostPage(blog);
    const changelogPage = renderChangelogPage(await store.listCmsPosts({ kind: "changelog", status: "published" }));
    expect(blogIndex).toContain("Launching Ugadocs Team Workspaces");
    expect(blogPage).toContain("Isolated workspaces");
    expect(changelogPage).toContain("v2.1.0");
    expect(blogIndex).not.toContain("\u2014");
    expect(blogPage).not.toContain("\u2014");
    expect(changelogPage).not.toContain("\u2014");
  });
});
