// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { AuthService } from "../src/auth/service.ts";
import { decryptSecret, encryptSecret, isEncryptedSecret } from "../src/crypto.ts";
import { D1Store } from "../src/db/d1.ts";
import { buildError, classifyAiError } from "../src/errors.ts";
import { renderTeamInviteEmail, sendMail, validateMailConfig } from "../src/mail.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";

describe("Structured error taxonomy", () => {
  it("builds category-typed error bodies with action and retryable flags", () => {
    const body = buildError("domain_guardrail_blocked", "policy", "Domain not allowed.", {
      field: "email",
      action: "Use an approved company domain.",
      retryable: false,
    });
    expect(body.error).toEqual({
      code: "domain_guardrail_blocked",
      category: "policy",
      message: "Domain not allowed.",
      field: "email",
      action: "Use an approved company domain.",
      retryable: false,
    });
  });

  it("classifies AI configuration, auth, and rate-limit failures accurately", () => {
    expect(classifyAiError(new Error("No AI provider configured."))).toMatchObject({
      status: 400,
      code: "ai_provider_unconfigured",
      category: "ai",
      retryable: false,
    });
    expect(classifyAiError(new Error("OpenAI HTTP 401: invalid key"))).toMatchObject({
      status: 502,
      code: "ai_upstream_auth_failed",
      retryable: false,
    });
    expect(classifyAiError(new Error("Gemini HTTP 429: quota exceeded"))).toMatchObject({
      status: 502,
      code: "ai_upstream_rate_limited",
      retryable: true,
    });
  });
});

describe("Envelope encryption (AES-256-GCM)", () => {
  it("encrypts and decrypts workspace secrets with random IVs and rejects wrong master keys", async () => {
    const master = "a-very-strong-32-byte-master-signing-secret!";
    const c1 = await encryptSecret("sk-live-secret-value", master, "org-ai");
    const c2 = await encryptSecret("sk-live-secret-value", master, "org-ai");
    expect(isEncryptedSecret(c1)).toBe(true);
    expect(c1).not.toBe(c2);
    expect(c1).not.toContain("sk-live-secret-value");
    expect(await decryptSecret(c1, master, "org-ai")).toBe("sk-live-secret-value");
    await expect(decryptSecret(c1, "different-master-secret-key-here", "org-ai")).rejects.toThrow();
  });
});

describe("Transactional mail settings & D1 enterprise controls", () => {
  it("validates mail config and dispatches via Resend adapter", async () => {
    expect(validateMailConfig({ provider: "resend", fromEmail: "bad", apiKey: "k" })).toMatch(/valid `fromEmail`/i);
    expect(validateMailConfig({ provider: "webhook", fromEmail: "docs@acme.ug", endpointUrl: "http://127.0.0.1/hook" })).toMatch(/public HTTPS/i);
    expect(validateMailConfig({ provider: "resend", fromEmail: "docs@acme.ug", apiKey: "re_123" })).toBeNull();

    const result = await sendMail(
      { provider: "resend", fromEmail: "docs@acme.ug", fromName: "Acme Docs", apiKey: "re_123" },
      { to: ["alice@acme.ug"], subject: "Hello", text: "Delivered" },
      async () => new Response(JSON.stringify({ id: "msg_1" }), { status: 200 }),
    );
    expect(result).toEqual({ delivered: true, provider: "resend", status: 200, messageId: "msg_1", attempts: 1 });
  });

  it("persists workspace mail, domain policies, external storage target, and document deliveries in D1", async () => {
    const db = new SqliteD1();
    const store = new D1Store(db as unknown as D1Database);
    const auth = new AuthService(store, null, { sessionTtlMs: 60_000 });
    const reg = await auth.register({
      email: "admin@acme.ug",
      password: "strong password 123",
      name: "Admin",
      accountType: "team",
      teamName: "Acme Corp",
    });

    const mail = await store.upsertWorkspaceMail({
      workspaceId: reg.workspace.id,
      provider: "resend",
      fromEmail: "docs@acme.ug",
      fromName: "Acme Docs",
      apiKeyEnc: "enc:v1:abc:def",
      updatedBy: reg.user.id,
    });
    expect(mail.provider).toBe("resend");

    const policy = await store.upsertWorkspacePolicy({
      workspaceId: reg.workspace.id,
      allowedEmailDomains: ["@Acme.ug", "partner.org", "not-a-domain"],
      allowPublicLinks: false,
      allowPersonalByok: false,
      requireEncryption: true,
      syncRetentionDays: 365,
      updatedBy: reg.user.id,
    });
    expect(JSON.parse(policy.allowed_email_domains_json)).toEqual(["acme.ug", "partner.org"]);
    expect(policy.allow_personal_byok).toBe(0);
    expect(policy.require_encryption).toBe(1);

    const target = await store.upsertWorkspaceStorageTarget({
      workspaceId: reg.workspace.id,
      kind: "s3-compatible",
      endpointUrl: "https://s3.acme.ug",
      bucketOrSchema: "acme-docs-vault",
      region: "af-south-1",
      credentialsEnc: "enc:v1:iv:ct",
      syncMode: "mirror",
      updatedBy: reg.user.id,
    });
    expect(target.bucket_or_schema).toBe("acme-docs-vault");

    const cfMail = await store.upsertWorkspaceMail({
      workspaceId: reg.workspace.id,
      provider: "cloudflare",
      fromEmail: "invites@ugadocs.dev",
      fromName: "Ugadocs",
      updatedBy: reg.user.id,
    });
    expect(cfMail.provider).toBe("cloudflare");
  });

  it("dispatches team invite emails natively via Cloudflare Email Service binding with XSS-safe HTML and text", async () => {
    expect(validateMailConfig({ provider: "cloudflare", fromEmail: "invites@ugadocs.dev" })).toBeNull();

    const tpl = renderTeamInviteEmail({
      workspaceName: "Acme <Legal> Team",
      inviterName: "Ada Nakato",
      recipientEmail: "bob@acme.ug",
      role: "editor",
      inviteUrl: "https://ugadocs.dev/?invite=ugdoc_inv_123",
      expiresAt: "2026-12-12T00:00:00.000Z",
    });
    expect(tpl.html).toContain("Acme &lt;Legal&gt; Team");
    expect(tpl.html).not.toContain("<Legal>");
    expect(tpl.text).toContain("https://ugadocs.dev/?invite=ugdoc_inv_123");

    let sentPayload: Record<string, unknown> | null = null;
    const mockBinding = {
      send: async (msg: Record<string, unknown>) => {
        sentPayload = msg;
        return { messageId: "cf_msg_001" };
      },
    };
    const res = await sendMail(
      { provider: "cloudflare", fromEmail: "invites@ugadocs.dev", fromName: "Ugadocs" },
      { to: ["bob@acme.ug"], subject: tpl.subject, html: tpl.html, text: tpl.text },
      fetch,
      mockBinding,
    );
    expect(res.delivered).toBe(true);
    expect(res.provider).toBe("cloudflare");
    expect(res.messageId).toBe("cf_msg_001");
    expect(sentPayload?.from).toEqual({ email: "invites@ugadocs.dev", name: "Ugadocs" });
    expect(sentPayload?.to).toBe("bob@acme.ug");
  });
});
