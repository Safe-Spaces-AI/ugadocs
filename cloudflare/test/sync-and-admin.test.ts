// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AuthService } from "../src/auth/service.ts";
import {
  renderBlogIndexPage,
  renderBlogPostPage,
  renderChangelogBodyHtml,
  renderChangelogPage,
  renderMarkdownHtml,
} from "../src/cms.ts";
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
    await store.db.prepare("INSERT INTO transfer_policy(workspace_id,document_id) VALUES(?,?)")
      .bind(reg.workspace.id, doc.id).run();
    let attempts = 0;
    const blocked = await processSyncJob(env, {
      workspaceId:reg.workspace.id, documentId:doc.id, revision:doc.revision,
      action:"upsert", enqueuedAt:new Date().toISOString(),
    }, async () => { attempts++; return new Response(); });
    expect(blocked.reason).toBe("document_export_disabled");
    expect(attempts).toBe(0);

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

  it("captures blog read counts and supports XSS-safe threaded comments and replies", async () => {
    const { store, auth } = makeSyncEnv();
    const admin = await auth.register({ email: "editor@ugadocs.dev", password: "strong password 123", name: "Editor" });

    const postA = await store.createCmsPost({
      kind: "blog",
      title: "Why Sovereignty Matters",
      summary: "Ownership of institutional documents.",
      bodyMarkdown: "Full ownership of your data.",
      status: "published",
      authorUserId: admin.user.id,
      authorName: admin.user.name,
    });
    const postB = await store.createCmsPost({
      kind: "blog",
      title: "Second Post",
      summary: "Another update.",
      bodyMarkdown: "Details here.",
      status: "published",
      authorUserId: admin.user.id,
      authorName: admin.user.name,
    });

    expect(await store.incrementCmsPostReads(postA.id)).toBe(1);
    expect(await store.incrementCmsPostReads(postA.id)).toBe(2);

    const topComment = await store.createCmsComment({
      postId: postA.id,
      authorName: "Grace Nambi",
      body: "Great manifesto! <script>alert('xss')</script>",
    });
    const reply = await store.createCmsComment({
      postId: postA.id,
      parentId: topComment.id,
      authorUserId: admin.user.id,
      authorName: admin.user.name,
      body: "Thank you Grace, glad it resonated.",
    });
    expect(reply.parent_id).toBe(topComment.id);

    // Cross-post parentId must be rejected
    await expect(
      store.createCmsComment({
        postId: postB.id,
        parentId: topComment.id,
        authorName: "Mallory",
        body: "Cross-post reply attempt",
      }),
    ).rejects.toThrow("Parent comment not found");

    const counts = await store.listCmsCommentCounts();
    expect(counts[postA.id]).toBe(2);
    expect(counts[postB.id] ?? 0).toBe(0);

    const updatedPostA = (await store.getCmsPostById(postA.id))!;
    const comments = await store.listCmsComments(postA.id);
    const html = renderBlogPostPage(updatedPostA, comments);
    expect(html).toContain("2 reads");
    expect(html).toContain("2 comments");
    expect(html).toContain("Grace Nambi");
    expect(html).toContain("comment-children");
    expect(html).toContain("Thank you Grace, glad it resonated.");
    expect(html).not.toContain("<script>alert('xss')</script>");
    expect(html).not.toContain("\u2014");

    const indexHtml = renderBlogIndexPage([updatedPostA], counts);
    expect(indexHtml).toContain("2 reads");
    expect(indexHtml).toContain("2 comments");
  });

  it("preserves exact indentation, line breaks, and alignment for uploaded .txt changelogs while escaping XSS", async () => {
    const { store, auth } = makeSyncEnv();
    const admin = await auth.register({ email: "release@ugadocs.dev", password: "strong password 123", name: "Release Bot" });

    const rawTxt = [
      "UgaDocs v2.5.0 Release Notes",
      "============================",
      "",
      "  Highlights:",
      "    - Google Drive import     [OAuth + Public]",
      "\t- DOCUMENT_KEYRING        [AES-256-GCM]",
      "",
      "  Security:",
      "    <script>alert('xss')</script> & <img src=x onerror=alert(1)>",
    ].join("\r\n");

    const renderedBody = renderChangelogBodyHtml(rawTxt);
    expect(renderedBody).toContain('class="changelog-body"');
    expect(renderedBody).toContain("  Highlights:\n    - Google Drive import     [OAuth + Public]\n\t- DOCUMENT_KEYRING        [AES-256-GCM]");
    expect(renderedBody).not.toContain("<script>");
    expect(renderedBody).not.toContain("<img ");
    expect(renderedBody).toContain("&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;");

    await store.createCmsPost({
      kind: "changelog",
      title: "UgaDocs v2.5.0 Release Notes",
      summary: "Exact-structure .txt changelog release.",
      bodyMarkdown: rawTxt,
      versionTag: "v2.5.0",
      category: "Release",
      status: "published",
      authorUserId: admin.user.id,
      authorName: admin.user.name,
    });

    const pageHtml = renderChangelogPage(await store.listCmsPosts({ kind: "changelog", status: "published" }));
    expect(pageHtml).toContain("white-space: pre-wrap");
    expect(pageHtml).toContain('class="changelog-body"');
    expect(pageHtml).toContain("    - Google Drive import     [OAuth + Public]");
    expect(pageHtml).not.toContain("<script>alert('xss')</script>");
    expect(pageHtml).not.toContain("\u2014");
  });

  it("ships Admin Panel with .txt changelog upload, platform status cards, and zero em-dashes", () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const adminHtmlPath = path.resolve(__dirname, "..", "admin-worker", "public", "index.html");
    const html = fs.readFileSync(adminHtmlPath, "utf8");
    expect(html).not.toContain("\u2014");
    expect(html).not.toContain("&mdash;");
    expect(html).toContain('id="btn-upload-changelog"');
    expect(html).toContain('id="cms-txt-input"');
    expect(html).toContain("white-space: pre-wrap");
    expect(html).toContain('id="kpi-gdrive"');
    expect(html).toContain('id="kpi-keyring"');
    expect(html).toContain("/llms.txt");
    expect(html).toContain("/mcp");
    expect(html).toContain("npm install -g ugadocs");
  });
});
