import { describe, expect, it } from "vitest";
import { sealBody, openBody } from "../src/documents/envelope.ts";
import { sendMail } from "../src/mail.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";
import { D1Store } from "../src/db/d1.ts";
import { acceptGrant, grantRole, upsertGrant } from "../src/documents/grants.ts";
import { accountLease } from "../src/documents/room-access.ts";
import { permitsTransfer } from "../src/transfer-policy.ts";
import { executeCodeModePlan } from "../src/codemode.ts";
import type { Principal } from "../src/auth/service.ts";

function key() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
}

function userPrincipal(id: string, name: string, scopes = ["documents:read", "documents:write", "ai:invoke", "codemode:exec"]): Principal {
  return { kind: "user", id, name, role: "owner", scopes, workspaceId: null, platformRole: "user" };
}

describe("document envelopes", () => {
  it("binds bytes to a tenant and object and supports staged key rotation", async () => {
    const keys = {a:key(), b:key()};
    const initial = JSON.stringify({active:"a",keys});
    const rotated = JSON.stringify({active:"b",keys});
    const body = new TextEncoder().encode("private content");
    const first = await sealBody(initial, "tenant", "doc/r1", body);
    const second = await sealBody(rotated, "tenant", "doc/r2", body);
    expect(second.objectKey.startsWith("sealed/v1/b/")).toBe(true);
    expect(new TextDecoder().decode(first.bytes)).not.toContain("private content");
    expect(await openBody(rotated, "tenant", first.objectKey, first.bytes)).toEqual(body);
    await expect(openBody(rotated, "other", first.objectKey, first.bytes)).rejects.toThrow();
    await expect(openBody(rotated, "tenant", first.objectKey+"x", first.bytes)).rejects.toThrow();
    await expect(openBody(undefined, "tenant", first.objectKey, first.bytes)).rejects.toThrow();
    await expect(sealBody(undefined, "tenant", "doc", body)).rejects.toThrow();
    first.bytes[53] ^= 1;
    await expect(openBody(rotated, "tenant", first.objectKey, first.bytes)).rejects.toThrow();
  });
});

describe("mail submission", () => {
  const msg = {to:["team@example.org"], bcc:["private@example.org"], subject:"Hello", text:"Notice"};
  it("keeps BCC separate across throttled submissions", async () => {
    let calls = 0;
    const result = await sendMail({provider:"resend",fromEmail:"mail@example.org"}, msg, async (_, init) => {
      expect(JSON.parse(String(init?.body))).toMatchObject(msg);
      expect(init?.redirect).toBe("error");
      calls++;
      if (calls === 1) return new Response(null,{status:429,headers:{"Retry-After":"0"}});
      return Response.json({id:"accepted"});
    });
    expect(result.delivered).toBe(true);
    expect(result.attempts).toBe(2);
    expect(calls).toBe(2);
  });
  it("rejects visible duplicates and provider error responses", async () => {
    const config = {provider:"postmark" as const, fromEmail:"mail@example.org"};
    const duplicate = await sendMail(config, {...msg,cc:msg.bcc}, async () => { throw new Error("unexpected send"); });
    expect(duplicate.delivered).toBe(false);
    const failed = await sendMail(config,msg,async () => Response.json({ErrorCode: 300}));
    expect(failed.delivered).toBe(false);
    expect(failed.retryable).toBe(false);
  });
  it("handles transport errors and long Retry-After without throwing", async () => {
    const config = {provider:"resend" as const, fromEmail:"mail@example.org", apiKey:"test-key"};
    const networkErr = await sendMail(config, msg, async () => {
      throw new TypeError("fetch failed: redirect blocked");
    });
    expect(networkErr.delivered).toBe(false);
    expect(networkErr.status).toBe(502);
    expect(networkErr.retryable).toBe(true);
    expect(networkErr.attempts).toBe(1);

    const longRetry = await sendMail(config, msg, async () => new Response(null, { status: 429, headers: { "Retry-After": "60" } }));
    expect(longRetry.delivered).toBe(false);
    expect(longRetry.status).toBe(429);
    expect(longRetry.retryable).toBe(true);
    expect(longRetry.attempts).toBe(1);

    const serverErr = await sendMail(config, msg, async () => new Response(JSON.stringify({ message: "unavailable" }), { status: 503 }));
    expect(serverErr.delivered).toBe(false);
    expect(serverErr.retryable).toBe(true);
  });
});

describe("sovereign grant, room lease, transfer policy, and codemode negative security tests", () => {
  async function setupFixture() {
    const rawD1 = new SqliteD1() as unknown as D1Database;
    const store = new D1Store(rawD1);
    const now = new Date().toISOString();
    const owner = await store.createUser({
      email: "owner@example.org",
      name: "Owner",
      initials: "OW",
      color: "#176b45",
      passwordHash: "hash",
      passwordSalt: "salt",
      emailVerifiedAt: now,
    });
    const guest = await store.createUser({
      email: "guest@example.org",
      name: "Guest",
      initials: "GU",
      color: "#2255aa",
      passwordHash: "hash",
      passwordSalt: "salt",
      emailVerifiedAt: now,
    });
    const unverified = await store.createUser({
      email: "unverified@example.org",
      name: "Unverified",
      initials: "UN",
      color: "#666666",
      passwordHash: "hash",
      passwordSalt: "salt",
      emailVerifiedAt: null,
    });
    const outsider = await store.createUser({
      email: "outsider@example.org",
      name: "Outsider",
      initials: "OU",
      color: "#aa2222",
      passwordHash: "hash",
      passwordSalt: "salt",
      emailVerifiedAt: now,
    });
    await store.db.prepare("UPDATE users SET email_verified_at=? WHERE id IN (?, ?, ?)").bind(now, owner.id, guest.id, outsider.id).run();
    const ws = await store.createWorkspace({
      name: "Sovereign Ministry",
      slug: "sovereign-ministry",
      kind: "team",
      ownerUserId: owner.id,
    });
    await store.upsertMember(ws.id, owner.id, "owner");
    const doc = await store.createDocument({
      workspaceId: ws.id,
      title: "Cabinet Memo",
      format: "markdown",
      createdBy: owner.id,
      publicRole: null,
    });
    return { rawD1, store, owner, guest, unverified, outsider, ws, doc };
  }

  it("enforces verified email, single-use grant acceptance, role update userId, and room lease revocation", async () => {
    const { store, owner, guest, unverified, outsider, doc } = await setupFixture();

    // Unverified user cannot accept a grant addressed to them
    const unverifiedGrant = await upsertGrant(store, doc, "unverified@example.org", "viewer", owner.id, 7);
    expect(unverifiedGrant.token).toBeTruthy();
    expect(await acceptGrant(store, unverifiedGrant.token!, unverified.id)).toBeNull();

    // Outsider cannot redeem a grant addressed to guest
    const guestGrant = await upsertGrant(store, doc, "guest@example.org", "editor", owner.id, 7);
    expect(guestGrant.token).toBeTruthy();
    expect(await acceptGrant(store, guestGrant.token!, outsider.id)).toBeNull();

    // Guest redeems grant once; second redemption fails (single-use)
    const accepted = await acceptGrant(store, guestGrant.token!, guest.id);
    expect(accepted?.document_id).toBe(doc.id);
    expect(await acceptGrant(store, guestGrant.token!, guest.id)).toBeNull();
    expect(await grantRole(store, doc, guest.id)).toBe("editor");

    // Active room lease succeeds for editor and includes expiry deadline
    const lease = await accountLease(store, doc.room_id, guest.id, "editor");
    expect(lease).not.toBe(false);
    expect(typeof (lease as { deadline: number | null }).deadline).toBe("number");

    // Re-inviting accepted guest returns alreadyAccepted=true and userId for room disconnect
    const downgraded = await upsertGrant(store, doc, "guest@example.org", "viewer", owner.id, 7);
    expect(downgraded.alreadyAccepted).toBe(true);
    expect(downgraded.userId).toBe(guest.id);
    expect(await grantRole(store, doc, guest.id)).toBe("viewer");

    // Room lease now denies editor role after downgrade
    expect(await accountLease(store, doc.room_id, guest.id, "editor")).toBe(false);

    // Revoking grant denies room lease even for viewer
    await store.db.prepare("UPDATE document_access_grants SET revoked_at=? WHERE id=?")
      .bind(new Date().toISOString(), guestGrant.id).run();
    expect(await accountLease(store, doc.room_id, guest.id, "viewer")).toBe(false);
  });

  it("enforces transfer policy defaults and strictest document restrictions", async () => {
    const { store, ws, doc } = await setupFixture();
    // Default with no rows: org and storage permitted, BYOK denied
    expect(await permitsTransfer(store, ws.id, doc.id, "org")).toBe(true);
    expect(await permitsTransfer(store, ws.id, doc.id, "storage")).toBe(true);
    expect(await permitsTransfer(store, ws.id, doc.id, "byok")).toBe(false);

    // Document-specific restriction blocks AI and storage on that doc AND unscoped prompts
    await store.db.prepare(
      "INSERT INTO transfer_policy (workspace_id, document_id, ai_mode, storage_allowed) VALUES (?, ?, 'disabled', 0)",
    ).bind(ws.id, doc.id).run();

    expect(await permitsTransfer(store, ws.id, doc.id, "org")).toBe(false);
    expect(await permitsTransfer(store, ws.id, doc.id, "storage")).toBe(false);
    expect(await permitsTransfer(store, ws.id, undefined, "org")).toBe(false);
  });

  it("denies unauthorized codemode document access, publicLink creation when disabled, and policy-blocked AI", async () => {
    const { rawD1, store, owner, outsider, ws, doc } = await setupFixture();
    const env = { UGADOCS_DB: rawD1 } as unknown as Env;

    // Outsider cannot read or mutate document via Code Mode
    const readDenied = await executeCodeModePlan(
      env,
      userPrincipal(outsider.id, outsider.name),
      [{ id: "s1", tool: "getDocument", args: { documentId: doc.id } }],
      ws.id,
    );
    expect(readDenied.ok).toBe(false);
    expect(readDenied.trace[0]?.error).toContain("not found");

    // Disable public links in workspace policy -> Code Mode createDocument with publicRole is denied
    await store.db.prepare(
      "INSERT INTO workspace_policies (workspace_id, allow_public_links, updated_at) VALUES (?, 0, ?) ON CONFLICT(workspace_id) DO UPDATE SET allow_public_links=0",
    ).bind(ws.id, new Date().toISOString()).run();

    const publicDenied = await executeCodeModePlan(
      env,
      userPrincipal(owner.id, owner.name),
      [{ id: "s1", tool: "createDocument", args: { workspaceId: ws.id, title: "Leaked", publicRole: "viewer" } }],
      ws.id,
    );
    expect(publicDenied.ok).toBe(false);
    expect(publicDenied.trace[0]?.error).toContain("Public links are disabled");

    // Outsider cannot invoke aiAssist targeting a document they cannot access
    const aiDenied = await executeCodeModePlan(
      env,
      userPrincipal(outsider.id, outsider.name),
      [{ id: "s1", tool: "aiAssist", args: { documentId: doc.id, instruction: "summarize" } }],
      ws.id,
    );
    expect(aiDenied.ok).toBe(false);
    expect(aiDenied.trace[0]?.error).toContain("not found");
  });
});
