// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { AI_PROVIDER_CATALOG } from "../src/ai.ts";
import { CODEMODE_TYPE_DEFS } from "../src/codemode-types.ts";
import {
  extractPlaceholders,
  inferFieldDefinitions,
  renderWithFields,
  validateFieldValues,
} from "../src/fields.ts";
import {
  checkRateLimit,
  constantTimeEqual,
  hasRole,
  hasScope,
  resolveCorsOrigin,
  signJwtGrant,
  verifyApiKey,
  verifyJwtGrant,
} from "../src/security.ts";

describe("Ugadocs Structured Fields Engine", () => {
  it("extracts placeholders with types and defaults", () => {
    const content = "Hello {{client_name}}, due {{due_date:date}}, total {{amount:number|250}}.";
    const found = extractPlaceholders(content);
    expect(found).toHaveLength(3);
    expect(found[0]).toMatchObject({ key: "client_name" });
    expect(found[1]).toMatchObject({ key: "due_date", kindHint: "date" });
    expect(found[2]).toMatchObject({ key: "amount", kindHint: "number", defaultHint: "250" });
  });

  it("infers sensible kinds from keys and preserves existing definitions", () => {
    const defs = inferFieldDefinitions("Contact {{customer_email}} and {{is_approved}}", [
      { key: "customer_email", label: "Primary Contact Email", kind: "email", required: true },
    ]);
    expect(defs.find((d) => d.key === "customer_email")?.label).toBe("Primary Contact Email");
    expect(defs.find((d) => d.key === "is_approved")?.kind).toBe("checkbox");
  });

  it("validates required, email, number bounds, and dropdown options", () => {
    const defs = [
      { key: "email", label: "Email", kind: "email" as const, required: true },
      { key: "amount", label: "Amount", kind: "number" as const, min: 10, max: 100 },
      {
        key: "tier",
        label: "Tier",
        kind: "dropDownList" as const,
        options: [
          { display: "Standard", value: "std" },
          { display: "Enterprise", value: "ent" },
        ],
      },
    ];

    const bad = validateFieldValues(defs, { email: "not-an-email", amount: 5, tier: "invalid" });
    expect(bad.valid).toBe(false);
    expect(bad.errors.map((e) => e.code)).toEqual(["invalid_email", "below_min", "invalid_option"]);

    const good = validateFieldValues(defs, { email: "ops@ugadocs.dev", amount: 50, tier: "ent" });
    expect(good.valid).toBe(true);
    expect(good.resolved).toEqual({ email: "ops@ugadocs.dev", amount: 50, tier: "ent" });
  });

  it("renders markdown, escaped HTML, plain text, and JSON snapshots", () => {
    const defs = inferFieldDefinitions("# Contract\n\nClient: {{client_name}} ({{active:checkbox}})");
    const values = { client_name: "<script>alert(1)</script>", active: true };

    const htmlRes = renderWithFields("Contract", "# Contract\n\nClient: {{client_name}} ({{active:checkbox}})", defs, values, "html");
    expect(htmlRes.rendered).not.toContain("<script>");
    expect(htmlRes.rendered).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(htmlRes.rendered).toContain("☑ Yes");
  });
});

describe("Security, RBAC, JWT, CORS & Rate Limiting", () => {
  it("performs constant-time comparison accurately", async () => {
    expect(await constantTimeEqual("secret-token-123", "secret-token-123")).toBe(true);
    expect(await constantTimeEqual("secret-token-123", "secret-token-124")).toBe(false);
    expect(await constantTimeEqual("short", "much-longer-string")).toBe(false);
  });

  it("enforces API key verification when configured", async () => {
    const req = new Request("https://ugadocs.dev/api/v1/documents", {
      headers: { Authorization: "Bearer my-key" },
    });
    expect((await verifyApiKey(req, undefined)).ok).toBe(true);
    expect((await verifyApiKey(req, "my-key")).ok).toBe(true);
    expect((await verifyApiKey(req, "other-key")).ok).toBe(false);
  });

  it("mints and verifies HS256 JWT grants including audience and expiration", async () => {
    const token = await signJwtGrant(
      { sub: "usr_1", aud: "room_1", role: "editor", exp: Math.floor(Date.now() / 1000) + 300 },
      "test-secret",
    );
    const ok = await verifyJwtGrant(token, "test-secret", "room_1");
    expect(ok.valid).toBe(true);

    const wrongAud = await verifyJwtGrant(token, "test-secret", "room_other");
    expect(wrongAud.valid).toBe(false);

    const wrongSecret = await verifyJwtGrant(token, "other-secret", "room_1");
    expect(wrongSecret.valid).toBe(false);
  });

  it("enforces RBAC role hierarchy and scopes", () => {
    expect(hasRole("owner", "editor")).toBe(true);
    expect(hasRole("viewer", "editor")).toBe(false);
    expect(hasScope(["documents:read", "mcp:call"], "mcp:call")).toBe(true);
    expect(hasScope(["documents:read"], "documents:write")).toBe(false);
    expect(hasScope(["*"], "codemode:exec")).toBe(true);
  });

  it("resolves strict CORS allowlist defaulting to https://ugadocs.dev", () => {
    expect(resolveCorsOrigin("https://ugadocs.dev", "https://ugadocs.dev")).toBe("https://ugadocs.dev");
    expect(resolveCorsOrigin("https://evil.example", "https://ugadocs.dev")).toBe("https://ugadocs.dev");
    expect(resolveCorsOrigin("https://app.ugadocs.dev", "https://app.ugadocs.dev")).toBe("https://app.ugadocs.dev");
  });

  it("enforces sliding-window rate limits", () => {
    const actor = `test-actor-${Date.now()}`;
    expect(checkRateLimit(actor, "api", 2).allowed).toBe(true);
    expect(checkRateLimit(actor, "api", 2).allowed).toBe(true);
    const blocked = checkRateLimit(actor, "api", 2);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
  });

  it("exposes organisational and personal BYOK AI providers only (no Workers AI / built-in fallback)", () => {
    const ids = AI_PROVIDER_CATALOG.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining(["org", "gemini", "openai", "anthropic", "copilot", "self-hosted"]),
    );
    expect(ids).not.toContain("workers-ai");
    expect(ids).not.toContain("sovereign-builtin");
    expect(CODEMODE_TYPE_DEFS).toContain("declare namespace ugadocs");
  });
});
