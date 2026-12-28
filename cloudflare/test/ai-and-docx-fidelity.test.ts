// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  decryptOrgAiKeyStrict,
  isSafeHttpsEndpoint,
  resolveWorkspaceAiAccess,
  runAiCompletion,
} from "../src/ai.ts";
import { encryptSecret } from "../src/crypto.ts";
import { D1Store } from "../src/db/d1.ts";
import { DocumentsService, sanitizePreviewHtml } from "../src/documents/service.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";
import { FakeR2 } from "./helpers/fake-r2.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfRoot = path.resolve(__dirname, "..");

describe("AI Security Hardening (SSRF, ciphertext protection, org policy, /agents/* auth)", () => {
  it("blocks IPv6 loopback, IPv4-mapped IPv6, CGNAT, RFC1918, integer IPs, embedded credentials, and non-HTTPS", () => {
    const unsafe = [
      "http://api.openai.com/v1",
      "https://[::1]/v1",
      "https://[::ffff:127.0.0.1]/v1",
      "https://[fe80::1]/v1",
      "https://[fc00::1]/v1",
      "https://[fd12:3456::1]/v1",
      "https://127.0.0.2/v1",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.1/v1",
      "https://172.16.0.1/v1",
      "https://192.168.1.50/v1",
      "https://100.64.0.1/v1",
      "https://2130706433/v1",
      "https://0x7f000001/v1",
      "https://0177.0.0.1/v1",
      "https://localhost/v1",
      "https://api.localhost/v1",
      "https://metadata.google.internal/v1",
      "https://user:pass@api.openai.com/v1",
    ];
    for (const url of unsafe) {
      expect(isSafeHttpsEndpoint(url), `expected ${url} to be blocked`).toBe(false);
    }
    expect(isSafeHttpsEndpoint("https://api.openai.com/v1")).toBe(true);
    expect(isSafeHttpsEndpoint("https://ai.ministry.go.ug/v1")).toBe(true);
  });

  it("blocks SSRF baseUrl overrides on openai, gemini, and copilot providers", async () => {
    for (const provider of ["openai", "gemini", "copilot", "self-hosted"] as const) {
      await expect(
        runAiCompletion(undefined, {
          provider,
          apiKey: "sk-test",
          baseUrl: "https://169.254.169.254/latest/meta-data",
          messages: [{ role: "user", content: "hi" }],
        }),
      ).rejects.toThrow(/SSRF|public HTTPS/i);
    }
  });

  it("decrypts workspace Org-AI keys strictly and refuses to leak raw enc:v1 ciphertext", async () => {
    const encrypted = await encryptSecret("sk-org-secret-123", "master-secret-0123456789", "org-ai");
    expect(encrypted.startsWith("enc:v1:")).toBe(true);
    expect(await decryptOrgAiKeyStrict(encrypted, "master-secret-0123456789")).toBe("sk-org-secret-123");
    await expect(decryptOrgAiKeyStrict(encrypted, "wrong-master-secret-9999")).rejects.toThrow(/could not be decrypted/i);
    await expect(decryptOrgAiKeyStrict(encrypted, undefined)).rejects.toThrow(/could not be decrypted/i);
  });

  it("enforces organisation enforce_org_ai_only even when workspaceId is omitted", async () => {
    const sqlite = new SqliteD1();
    const store = new D1Store(sqlite as unknown as D1Database);
    const now = new Date().toISOString();
    await sqlite
      .prepare(
        `INSERT INTO users (id, email, name, initials, color, role, platform_role, status, password_hash, password_salt, password_scheme, created_at)
         VALUES ('usr_org1', 'officer@gov.ug', 'Officer', 'OF', '#176b45', 'editor', 'user', 'active', 'h', 's', 'pbkdf2', ?)`,
      )
      .bind(now)
      .run();
    await store.createOrganization({
      name: "Ministry of ICT",
      allowedDomains: ["gov.ug"],
      enforceOrgAiOnly: true,
      ownerUserId: "usr_org1",
    });

    const principal = {
      kind: "user" as const,
      id: "usr_org1",
      name: "Officer",
      role: "editor" as const,
      scopes: ["ai:invoke" as const],
      workspaceId: null,
      platformRole: "user" as const,
    };

    const blocked = await resolveWorkspaceAiAccess({}, store, principal, { provider: "openai" });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.status).toBe(403);
      expect(blocked.code).toBe("policy_org_ai_only");
    }

    const unscoped = await resolveWorkspaceAiAccess({}, store, principal, {provider:"org"});
    expect(unscoped).toMatchObject({ok:false,code:"workspace_required"});
    const workspace = await store.createWorkspace({
      name:"Ministry of ICT", slug:"ministry-ict",ownerUserId:principal.id,
    });
    await store.upsertMember(workspace.id,principal.id,"owner");
    const allowed = await resolveWorkspaceAiAccess(
      { ORG_AI_BASE_URL: "https://ai.gov.ug/v1", ORG_AI_MODEL: "gov-llm" },
      store,
      principal,
      { provider: "org" },
    );
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(allowed.workspaceId).toBe(workspace.id);
  });

  it("gates /agents/* behind authorize() + workspace checks and validates webhook URLs against SSRF", () => {
    const indexSrc = fs.readFileSync(path.join(cfRoot, "src", "index.ts"), "utf8");
    const agentSrc = fs.readFileSync(path.join(cfRoot, "src", "durable-objects", "opendoc-agent.ts"), "utf8");
    const agentsBlock = indexSrc.slice(indexSrc.indexOf('app.all("/agents/*"'), indexSrc.indexOf('app.all("/agents/*"') + 600);
    expect(agentsBlock).toContain('authorize(c.req.raw, c.env, "documents:write", "api")');
    expect(agentsBlock).toContain("resolveWorkspaceGate");
    expect(agentSrc).toContain("isSafeHttpsEndpoint(input.url)");
  });
});

describe("Full-fidelity binary DOCX storage & zero-downtime backward compatibility", () => {
  it("stores and serves bit-exact binary DOCX bytes, sanitized previewHtml, and upgrades legacy markdown in place", async () => {
    const sqlite = new SqliteD1();
    const store = new D1Store(sqlite as unknown as D1Database);
    const r2 = new FakeR2();
    const docs = new DocumentsService(store, r2 as unknown as R2Bucket);
    const now = new Date().toISOString();
    await sqlite
      .prepare(
        `INSERT INTO users (id, email, name, initials, color, role, platform_role, status, password_hash, password_salt, password_scheme, created_at)
         VALUES ('usr_1', 'author@gov.ug', 'Author', 'AU', '#176b45', 'owner', 'user', 'active', 'h', 's', 'pbkdf2', ?)`,
      )
      .bind(now)
      .run();
    await sqlite
      .prepare(
        `INSERT INTO workspaces (id, name, slug, kind, owner_user_id, created_at, updated_at)
         VALUES ('ws_docx', 'Letters', 'letters', 'personal', 'usr_1', ?, ?)`,
      )
      .bind(now, now)
      .run();

    // 1. Binary DOCX creation preserves exact ZIP bytes and returns clean text + sanitized HTML preview
    const docxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x08, 0x00, 0x99, 0xaa, 0xbb]);
    const created = await docs.createDocument({
      workspaceId: "ws_docx",
      title: "Formal-Letter.docx",
      format: "docx",
      contentBytes: docxBytes,
      previewText: "Your Organisation Name\nDear Sir / Madam,",
      previewHtml: '<p><strong>Your Organisation Name</strong></p><script>alert(1)</script><p onclick="evil()">Dear Sir / Madam,</p>',
      createdBy: "usr_1",
      actor: "Author",
    });
    expect(created.format).toBe("docx");

    const raw = await docs.getRawDocument(created.id, "ws_docx");
    expect(raw).not.toBeNull();
    expect(raw!.format).toBe("docx");
    expect(raw!.contentType).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(Array.from(raw!.bytes)).toEqual(Array.from(docxBytes));

    const view = await docs.getDocument(created.id, "ws_docx");
    expect(view!.content).toBe("Your Organisation Name\nDear Sir / Madam,");
    expect(String(view!.metadata.previewHtml)).toContain("<strong>Your Organisation Name</strong>");
    expect(String(view!.metadata.previewHtml)).not.toContain("<script");
    expect(String(view!.metadata.previewHtml)).not.toContain("onclick");

    // 2. Existing legacy markdown doc stays readable and can upgrade in-place to binary DOCX keeping same id & roomId
    const legacy = await docs.createDocument({
      workspaceId: "ws_docx",
      title: "Legacy-Memo.md",
      format: "markdown",
      content: "# Legacy Memo\n\nStill works identically.",
      createdBy: "usr_1",
      actor: "Author",
    });
    const legacyRaw = await docs.getRawDocument(legacy.id, "ws_docx");
    expect(legacyRaw!.format).toBe("markdown");
    expect(new TextDecoder().decode(legacyRaw!.bytes)).toContain("Still works identically.");

    const upgraded = await docs.updateDocument(
      legacy.id,
      {
        title: "Legacy-Memo.docx",
        format: "docx",
        contentBytes: docxBytes,
        previewText: "Legacy Memo upgraded",
        baseRevision: 1,
        actor: "Author",
      },
      { workspaceId: "ws_docx", actorUserId: "usr_1" },
    );
    expect(upgraded.id).toBe(legacy.id);
    expect(upgraded.roomId).toBe(legacy.roomId);
    expect(upgraded.revision).toBe(2);
    expect(upgraded.format).toBe("docx");

    const upgradedRaw = await docs.getRawDocument(legacy.id, "ws_docx");
    expect(Array.from(upgradedRaw!.bytes)).toEqual(Array.from(docxBytes));

    expect(sanitizePreviewHtml('<a href="javascript:alert(1)">x</a>')).not.toContain("javascript:");
  });

  it("removes dead Workers AI config from wrangler.jsonc and wires self-hosted baseUrl in studio.html", () => {
    const wranglerJsonc = fs.readFileSync(path.join(cfRoot, "wrangler.jsonc"), "utf8");
    expect(wranglerJsonc).not.toMatch(/"ai"\s*:/);
    expect(wranglerJsonc).not.toContain("AI_DEFAULT_MODEL");

    const studioHtml = fs.readFileSync(path.join(cfRoot, "public", "studio.html"), "utf8");
    expect(studioHtml).toContain('id="ai-base-url"');
    expect(studioHtml).toContain('id="ai-base-url-wrap"');
    expect(studioHtml).toContain("baseUrl");
    expect(studioHtml).not.toContain("\u2014");
  });
});
