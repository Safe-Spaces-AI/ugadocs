// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderBlogIndexPage } from "../src/cms.ts";
import { D1Store } from "../src/db/d1.ts";
import { extractPlaceholders } from "../src/fields.ts";
import { renderEmailVerificationEmail, renderNewsletterNotificationEmail, renderPasswordResetEmail } from "../src/mail.ts";
import { DOCUMENT_TEMPLATES } from "../src/templates.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, "..", "public");

describe("Ugadocs public platform, templates, and zero-tracker guarantees", () => {
  it("ships 4 institutional structured document templates with extractable placeholders", () => {
    expect(DOCUMENT_TEMPLATES.length).toBe(4);
    const ids = DOCUMENT_TEMPLATES.map((t) => t.id);
    expect(ids).toEqual([
      "gov-cabinet-memo",
      "university-research-note",
      "meeting-minutes-actions",
      "contract-review-sheet",
    ]);

    for (const tpl of DOCUMENT_TEMPLATES) {
      const tokens = extractPlaceholders(tpl.content);
      expect(tokens.length).toBeGreaterThanOrEqual(5);
      expect(tpl.fields.length).toBeGreaterThanOrEqual(5);
    }
  });

  it("keeps all public marketing & docs assets free of em-dashes and third-party trackers", () => {
    const files = [
      "landing.html",
      "features.html",
      "solutions.html",
      "mcp-docs.html",
      "self-hosting.html",
      "demo.html",
      "contact.html",
      "reader.html",
      "site.css",
      "site.js",
    ];
    for (const file of files) {
      const content = fs.readFileSync(path.join(publicDir, file), "utf8");
      expect(content.length).toBeGreaterThan(200);
      expect(content, `${file} must not contain em-dashes`).not.toContain("\u2014");
      expect(content, `${file} must not load Google Tag Manager`).not.toMatch(/googletagmanager\.com/i);
      expect(content, `${file} must not load Google Analytics`).not.toMatch(/google-analytics\.com/i);
      expect(content, `${file} must not load Segment`).not.toMatch(/cdn\.segment\.com/i);
    }
  });

  it("renders Blog index with unified nav, dark mode hooks, and Building Ugadocs series", () => {
    const html = renderBlogIndexPage([]);
    expect(html).toContain(">Product<");
    expect(html).toContain(">Technology<");
    expect(html).toContain(">Developers<");
    expect(html).toContain(">Documentation<");
    expect(html).toContain(">About<");
    expect(html).toContain(">Open UgaDocs<");
    expect(html).toContain("Building Ugadocs in Public");
    expect(html).not.toContain("\u2014");
  });

  it("keeps auth/invite redirects pointing to /signin and keeps OpenAPI free of legacy FileFran/Workers AI copy", () => {
    const cfRoot = path.resolve(__dirname, "..");
    const repoRoot = path.resolve(cfRoot, "..");
    const indexSrc = fs.readFileSync(path.join(cfRoot, "src", "index.ts"), "utf8");
    const openApiSrc = fs.readFileSync(path.join(cfRoot, "src", "openapi.ts"), "utf8");
    const workspaceHtml = fs.readFileSync(path.join(repoRoot, "webapp", "workspace.html"), "utf8");
    const editorHtml = fs.readFileSync(path.join(repoRoot, "webapp", "editor.html"), "utf8");

    expect(indexSrc).not.toContain("/?invite=");
    expect(workspaceHtml).not.toContain('href="/?next=');
    expect(editorHtml).not.toContain('href="/?next=');
    expect(openApiSrc).not.toMatch(/FileFran|Workers AI/i);
    expect(openApiSrc).toContain("/api/v1/templates");
    expect(openApiSrc).toContain("/api/v1/workspaces/{id}/activity");
    expect(indexSrc).toContain('/api/v1/documents/:id/raw');
    expect(editorHtml).not.toMatch(/uganda'?s\s+enterprise\s+docs/i);

    const collabShell = fs.readFileSync(path.join(repoRoot, "webapp", "src", "collab_shell.mjs"), "utf8");
    const shareChrome = fs.readFileSync(path.join(repoRoot, "webapp", "src", "share_chrome.mjs"), "utf8");
    const fileOpen = fs.readFileSync(path.join(repoRoot, "webapp", "src", "editor_file_open.mjs"), "utf8");
    expect(collabShell).toContain("/api/v1/documents/");
    expect(collabShell).toContain("roomUrl(rawRoom)");
    expect(collabShell).toContain("provider.roomUrl(rawRoom)");
    expect(shareChrome).toContain("ugEditorShareBtn");
    const editorShell = fs.readFileSync(path.join(repoRoot, "webapp", "src", "ugadocs_editor_shell.js"), "utf8");
    const ugadocsCloud = fs.readFileSync(path.join(repoRoot, "webapp", "src", "ugadocs_cloud.mjs"), "utf8");
    expect(editorHtml).toContain("ugadocs_editor_shell.js");
    expect(editorShell).toContain("if (!isSharedDocView) banner.hidden = false;");
    expect(editorShell).toContain('if (!force && isExistingCloudDoc && docState !== "edited") return;');
    expect(ugadocsCloud).toContain("if (res.status === 403)");
    expect(fileOpen).toContain("const isCloudDocument =");
    expect(fileOpen).toContain('t("collab.notAuthorised")');

    const siteCss = fs.readFileSync(path.join(publicDir, "site.css"), "utf8");
    expect(siteCss).toContain("prefers-reduced-motion: reduce");

    const landingHtml = fs.readFileSync(path.join(publicDir, "landing.html"), "utf8");
    expect(landingHtml).toContain('rel="canonical" href="https://ugadocs.dev/"');
    expect(landingHtml).toContain("application/ld+json");
    expect(landingHtml).toContain("twitter:card");
    expect(landingHtml).not.toMatch(/Powered by OpenDoc/i);

    const contactHtml = fs.readFileSync(path.join(publicDir, "contact.html"), "utf8");
    expect(contactHtml).toContain("https://wa.me/256726128513");
    expect(contactHtml).toContain("info@ugadocs.dev");
    expect(contactHtml).not.toContain("joronimoamanya@gmail.com");
    expect(contactHtml).toContain("/api/v1/contact");

    expect(landingHtml).toContain("https://docs.ugadocs.dev/features");
    expect(landingHtml).toContain("https://docs.ugadocs.dev/self-hosting");
    expect(landingHtml).toContain("https://docs.ugadocs.dev/mcp");
    expect(landingHtml).toContain("https://docs.ugadocs.dev/");
    expect(landingHtml).toContain("https://blog.ugadocs.dev/");
    expect(landingHtml).toContain('target="_blank" rel="noopener noreferrer"');
    expect(landingHtml).toContain('class="ug-drawer"');
    expect(landingHtml).toContain('id="rev-avatar"');
    expect(landingHtml).toContain('data-cms-key="hero_title"');
    expect(landingHtml).toContain("/api/v1/site-content");
    expect(landingHtml).toContain("/api/v1/reviews");
    expect(landingHtml).toContain("/api/v1/newsletter/subscribe");

    const siteJs = fs.readFileSync(path.join(publicDir, "site.js"), "utf8");
    expect(siteJs).toContain("Back to top");
    expect(siteJs).toContain("Go to bottom");

    for (const page of ["features.html", "solutions.html", "demo.html", "mcp-docs.html", "self-hosting.html"]) {
      const html = fs.readFileSync(path.join(publicDir, page), "utf8");
      expect(html, `${page} should declare canonical URL`).toContain('rel="canonical"');
      for (const route of ["/features", "/self-hosting", "/mcp-docs", "/docs", "/blog", "/editor.html"]) {
        expect(html, `${page} should include nav/action link ${route}`).toContain(`href="${route}"`);
      }
    }
  });

  it("enforces first-class organizations, distributed D1 rate limits, and tamper-evident SHA-256 audit chains", async () => {
    const sqlite = new SqliteD1();
    const store = new D1Store(sqlite as unknown as D1Database);
    const now = new Date().toISOString();
    await sqlite
      .prepare(
        `INSERT INTO users (id, email, name, initials, color, role, platform_role, status, password_hash, password_salt, password_scheme, created_at)
         VALUES ('usr_1', 'admin@gov.ug', 'Admin', 'AD', '#176b45', 'owner', 'user', 'active', 'h', 's', 'pbkdf2', ?)`,
      )
      .bind(now)
      .run();
    await sqlite
      .prepare(
        `INSERT INTO workspaces (id, name, slug, kind, owner_user_id, created_at, updated_at)
         VALUES ('ws_1', 'Ministry ICT', 'ministry-ict', 'team', 'usr_1', ?, ?)`,
      )
      .bind(now, now)
      .run();

    // 1. First-class organization creation and member lookup
    const org = await store.createOrganization({
      name: "Republic of Uganda ICT",
      allowedDomains: ["ict.go.ug"],
      enforceOrgAiOnly: true,
      ownerUserId: "usr_1",
    });
    expect(org.slug).toBe("republic-of-uganda-ict");
    expect(await store.getOrganizationMemberRole(org.id, "usr_1")).toBe("owner");
    expect((await store.listOrganizationsForUser("usr_1")).length).toBe(1);

    // 2. Distributed D1 rate limiting
    const r1 = await store.consumeDistributedRateLimit("auth:login:1.2.3.4", 2, 60_000);
    const r2 = await store.consumeDistributedRateLimit("auth:login:1.2.3.4", 2, 60_000);
    const r3 = await store.consumeDistributedRateLimit("auth:login:1.2.3.4", 2, 60_000);
    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
    expect(r3.retryAfterSec).toBeGreaterThanOrEqual(1);

    // 3. Tamper-evident SHA-256 hash-chained audit trail
    const a1 = await store.recordAudit({ workspaceId: "ws_1", actorUserId: "usr_1", actorLabel: "Admin", action: "document.created", detail: { title: "Memo 1" } });
    await store.recordAudit({ workspaceId: "ws_1", actorUserId: "usr_1", actorLabel: "Admin", action: "document.shared", detail: { domain: "ict.go.ug" } });
    const valid = await store.verifyWorkspaceAuditChain("ws_1");
    expect(valid.valid).toBe(true);
    expect(valid.checked).toBe(2);

    // Tampering with an audit row must break verification
    await sqlite.prepare("UPDATE audit_events SET action = 'tampered' WHERE id = ?").bind(a1).run();
    const tampered = await store.verifyWorkspaceAuditChain("ws_1");
    expect(tampered.valid).toBe(false);
    expect(tampered.brokenAtId).toBe(a1);
  });

  it("enforces 10-minute single-use email verification and password reset tokens with branded UgaDocs logo emails", async () => {
    const sqlite = new SqliteD1();
    const store = new D1Store(sqlite as unknown as D1Database);
    const now = new Date().toISOString();
    await sqlite
      .prepare(
        `INSERT INTO users (id, email, name, initials, color, role, platform_role, status, password_hash, password_salt, password_scheme, created_at)
         VALUES ('usr_v1', 'new@org.ug', 'Amanya', 'AM', '#176b45', 'owner', 'user', 'active', 'h1', 's1', 'pbkdf2', ?)`,
      )
      .bind(now)
      .run();

    // 1. Branded emails include UgaDocs logo, Ugandan flag ribbon, amanya@ugadocs.dev, and 10-minute notice
    const verifyMail = renderEmailVerificationEmail({
      recipientName: "Amanya",
      recipientEmail: "new@org.ug",
      activationUrl: "https://ugadocs.dev/verify-email?token=abc",
    });
    expect(verifyMail.html).toContain("https://ugadocs.dev/brand-icon.png");
    expect(verifyMail.html).toContain("amanya@ugadocs.dev");
    expect(verifyMail.html).toContain("10 minutes");
    expect(verifyMail.html).toContain("#fcdc04");

    const resetMail = renderPasswordResetEmail({
      recipientName: "Amanya",
      recipientEmail: "new@org.ug",
      resetUrl: "https://ugadocs.dev/signin?reset=xyz",
    });
    expect(resetMail.html).toContain("https://ugadocs.dev/brand-icon.png");
    expect(resetMail.html).toContain("amanya@ugadocs.dev");
    expect(resetMail.html).toContain("10 minutes");

    // 2. Email verification token: works once, second tap fails immediately ("used")
    const { rawToken } = await store.createAuthActionToken({ userId: "usr_v1", purpose: "email_verify" });
    const firstTap = await store.consumeAuthActionToken(rawToken, "email_verify");
    expect(firstTap).toEqual({ ok: true, userId: "usr_v1" });
    await store.markUserEmailVerified("usr_v1");
    const verifiedUser = await store.getUserById("usr_v1");
    expect(verifiedUser?.email_verified_at).toBeTruthy();

    const secondTap = await store.consumeAuthActionToken(rawToken, "email_verify");
    expect(secondTap).toEqual({ ok: false, reason: "used" });

    // 3. Expired token (> 10 minutes) fails immediately ("expired")
    const { rawToken: resetTok } = await store.createAuthActionToken({ userId: "usr_v1", purpose: "password_reset" });
    const expiredTap = await store.consumeAuthActionToken(resetTok, "password_reset", Date.now() + 11 * 60 * 1000);
    expect(expiredTap).toEqual({ ok: false, reason: "expired" });

    // 4. First-party privacy-safe site metrics
    await store.recordSiteMetric("page_view", "/");
    await store.recordSiteMetric("page_view", "/");
    await store.recordSiteMetric("doc_shared", "/editor.html");
    const summary = await store.getSiteMetricsSummary(30);
    expect(summary.totalsByEvent.page_view).toBe(2);
    expect(summary.totalsByEvent.doc_shared).toBe(1);
    expect(summary.topPaths[0]).toEqual({ path: "/", count: 2 });
  });

  it("supports moderated product reviews (hiding reviewer emails) and newsletter@ugadocs.dev notifications", async () => {
    const sqlite = new SqliteD1();
    const store = new D1Store(sqlite as unknown as D1Database);

    // 1. Approved review is visible publicly WITH optional avatar and WITHOUT email, and enrolls email in newsletter
    const good = await store.createProductReview({
      authorName: "Grace Nambi",
      authorEmail: "grace@example.ug",
      avatarUrl: "/api/v1/reviews/avatar/av_test123.jpg",
      rating: 5,
      reviewText: "Fast, clean, and works smoothly with our Word documents.",
      flagged: false,
    });
    // 2. Flagged vulgar review is hidden from public list until moderated/deleted
    const bad = await store.createProductReview({
      authorName: "Troll",
      authorEmail: "troll@example.com",
      rating: 1,
      reviewText: "This is bullshit.",
      flagged: true,
    });

    const publicReviews = await store.listPublicProductReviews(10);
    expect(publicReviews.length).toBe(1);
    expect(publicReviews[0].id).toBe(good.id);
    expect(publicReviews[0].author_name).toBe("Grace Nambi");
    expect(publicReviews[0].avatar_url).toBe("/api/v1/reviews/avatar/av_test123.jpg");
    expect("author_email" in publicReviews[0]).toBe(false);

    // 6. Superadmin live site content overrides
    const updatedContent = await store.upsertSiteContent(
      { hero_title: "Uganda's Sovereign Document Workspace", announcement_banner: "UgaDocs v2.1 is live!" },
      "Superadmin",
    );
    expect(updatedContent.hero_title).toBe("Uganda's Sovereign Document Workspace");
    expect(updatedContent.announcement_banner).toBe("UgaDocs v2.1 is live!");
    expect(await store.deleteSiteContentKey("announcement_banner")).toBe(true);
    expect((await store.getSiteContentMap()).announcement_banner).toBeUndefined();

    // 3. Admin sees both reviews and can delete vulgar ones permanently
    const adminReviews = await store.listAllProductReviewsForAdmin(10);
    expect(adminReviews.length).toBe(2);
    expect(await store.deleteProductReview(bad.id)).toBe(true);
    expect((await store.listAllProductReviewsForAdmin(10)).length).toBe(1);

    // 4. Reviewer email is stored in newsletter_subscribers and can unsubscribe via token
    const subscribers = await store.listNewsletterSubscribers(true, 50);
    const graceSub = subscribers.find((s) => s.email === "grace@example.ug");
    expect(graceSub).toBeTruthy();
    expect(graceSub?.source).toBe("review");
    expect(await store.unsubscribeNewsletterByToken(graceSub!.unsubscribe_token)).toBe(true);
    expect((await store.listNewsletterSubscribers(true, 50)).find((s) => s.email === "grace@example.ug")).toBeUndefined();

    // 5. Branded newsletter notification email uses newsletter@ugadocs.dev, UgaDocs logo, and zero em-dashes
    const mail = renderNewsletterNotificationEmail({
      kind: "changelog",
      title: "Subdomains & Reviews Release",
      summary: "Docs and blog now live on dedicated subdomains.",
      url: "https://blog.ugadocs.dev/changelog",
      unsubscribeUrl: "https://ugadocs.dev/api/v1/newsletter/unsubscribe?token=tok123",
    });
    expect(mail.html).toContain("https://ugadocs.dev/brand-icon.png");
    expect(mail.html).toContain("newsletter@ugadocs.dev");
    expect(mail.html).toContain("unsubscribe?token=tok123");
    expect(mail.html).not.toContain("\u2014");
    expect(mail.text).not.toContain("\u2014");
  });
});
