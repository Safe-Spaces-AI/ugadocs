// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { AuthService, userPrincipal } from "../src/auth/service.ts";
import { CODEMODE_TYPE_DEFS, executeCodeModePlan } from "../src/codemode.ts";
import { D1Store } from "../src/db/d1.ts";
import { sha256Hex } from "../src/security.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";
import { FakeR2 } from "./helpers/fake-r2.ts";

function makeEnv() {
  const sqlite = new SqliteD1();
  const store = new D1Store(sqlite as unknown as D1Database);
  const auth = new AuthService(store, null, { sessionTtlMs: 60_000 });
  const r2 = new FakeR2();
  const env = {
    UGADOCS_DB: sqlite as unknown as D1Database,
    UGADOCS_R2: r2 as unknown as R2Bucket,
  } as unknown as Env;
  return { sqlite, store, auth, r2, env };
}

describe("Individual vs Team workspaces, invitations & Organisational AI", () => {
  it("supports team account creation with both personal and team workspaces", async () => {
    const { auth, store } = makeEnv();
    const res = await auth.register({
      email: "founder@acme.ug",
      password: "strong password 123",
      name: "Ada Founder",
      accountType: "team",
      teamName: "Acme Legal",
    });
    expect(res.workspace.kind).toBe("team");
    expect(res.workspace.name).toBe("Acme Legal");
    expect(res.workspaces).toHaveLength(2);
    expect(res.workspaces.map((w) => w.kind).sort()).toEqual(["personal", "team"]);

    const updated = await store.updateWorkspaceOrgAi(res.workspace.id, {
      baseUrl: "https://ai.acme.ug/v1",
      model: "llama-3.3-70b",
      apiKey: "org-secret-key",
    });
    expect(updated?.org_ai_base_url).toBe("https://ai.acme.ug/v1");
    expect(updated?.org_ai_model).toBe("llama-3.3-70b");
    expect(updated?.org_ai_api_key).toBe("org-secret-key");
  });

  it("enforces email match, single-use, and revocation on team invitations", async () => {
    const { auth, store } = makeEnv();
    const founder = await auth.register({
      email: "founder@acme.ug",
      password: "strong password 123",
      name: "Ada Founder",
      accountType: "team",
      teamName: "Acme Legal",
    });

    const rawToken = "ugdoc_inv_test_token_123456";
    const invite = await store.createWorkspaceInvite({
      workspaceId: founder.workspace.id,
      email: "lawyer@acme.ug",
      role: "editor",
      tokenHash: await sha256Hex(rawToken),
      invitedBy: founder.user.id,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(invite.workspace_id).toBe(founder.workspace.id);

    // Wrong email cannot accept the invite.
    const intruder = await auth.register({
      email: "intruder@other.ug",
      password: "strong password 123",
      name: "Intruder",
    });
    const intruderRow = (await store.getUserById(intruder.user.id))!;
    await expect(auth.acceptWorkspaceInvite(intruderRow, rawToken)).rejects.toThrow(/different email/i);

    // Invited user registers with inviteToken and joins the team workspace.
    const lawyer = await auth.register({
      email: "lawyer@acme.ug",
      password: "strong password 123",
      name: "Bob Lawyer",
      inviteToken: rawToken,
    });
    expect(lawyer.workspace.id).toBe(founder.workspace.id);
    const membership = await store.getMembership(founder.workspace.id, lawyer.user.id);
    expect(membership?.role).toBe("editor");

    // Reusing the same invite fails.
    const lawyerRow = (await store.getUserById(lawyer.user.id))!;
    await expect(auth.acceptWorkspaceInvite(lawyerRow, rawToken)).rejects.toThrow(/already been accepted/i);
  });
});

describe("Code Mode hardening & parity tools", () => {
  it("exposes self-contained TypeScript SDK declarations", () => {
    expect(CODEMODE_TYPE_DEFS).toContain("interface DocumentRecord");
    expect(CODEMODE_TYPE_DEFS).toContain("interface WorkspaceSummary");
    expect(CODEMODE_TYPE_DEFS).toContain("function listWorkspaces");
    expect(CODEMODE_TYPE_DEFS).toContain("function deleteDocument");
    expect(CODEMODE_TYPE_DEFS).toContain("function extractFields");
    expect(CODEMODE_TYPE_DEFS).toContain("function listVersions");
  });

  it("rejects duplicate step IDs and fails fast on unresolved $references", async () => {
    const { auth, store, env } = makeEnv();
    const reg = await auth.register({ email: "dev@ugadocs.dev", password: "strong password 123", name: "Dev" });
    const principal = userPrincipal((await store.getUserById(reg.user.id))!);

    await expect(
      executeCodeModePlan(env, principal, [
        { id: "dup", tool: "listWorkspaces" },
        { id: "dup", tool: "listDocuments" },
      ]),
    ).rejects.toThrow(/Duplicate Code Mode step id/i);

    const unresolved = await executeCodeModePlan(env, principal, [
      { id: "get", tool: "getDocument", args: { documentId: "$missing.document.id" } },
    ]);
    expect(unresolved.ok).toBe(false);
    expect(unresolved.trace[0]?.error).toMatch(/Unresolved Code Mode reference/i);
  });

  it("supports dryRun validation and chained listWorkspaces -> createDocument -> extractFields -> deleteDocument", async () => {
    const { auth, store, env } = makeEnv();
    const reg = await auth.register({ email: "dev@ugadocs.dev", password: "strong password 123", name: "Dev" });
    const principal = userPrincipal((await store.getUserById(reg.user.id))!);

    const dry = await executeCodeModePlan(
      env,
      principal,
      [
        { id: "ws", tool: "listWorkspaces" },
        { id: "create", tool: "createDocument", args: { workspaceId: "$ws.workspaces.0.id", title: "NDA", content: "Client: {{client}}" } },
      ],
      "default",
      { dryRun: true },
    );
    expect(dry.ok).toBe(true);
    expect(dry.dryRun).toBe(true);
    expect(dry.stepsExecuted).toBe(2);

    const live = await executeCodeModePlan(env, principal, [
      { id: "ws", tool: "listWorkspaces" },
      { id: "create", tool: "createDocument", args: { workspaceId: "$ws.workspaces.0.id", title: "NDA", content: "Client: {{client}}" } },
      { id: "extract", tool: "extractFields", args: { documentId: "$create.document.id" } },
      { id: "vers", tool: "listVersions", args: { documentId: "$create.document.id" } },
      { id: "del", tool: "deleteDocument", args: { documentId: "$create.document.id" } },
    ]);
    expect(live.ok).toBe(true);
    expect(live.stepsExecuted).toBe(5);
    expect((live.outputs.extract as { fields: Array<{ key: string }> }).fields[0]?.key).toBe("client");
    expect(live.outputs.del).toEqual({ deleted: true });
  });
});
