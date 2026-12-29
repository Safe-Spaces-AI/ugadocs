// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  base64ToBytes,
  buildRoomWsUrl,
  bytesToBase64,
  createHubClient,
  extractRoomId,
} from "../src/hub_client.mjs";

describe("hub_client", () => {
  it("extracts bare room IDs and builds ws/wss URLs", () => {
    assert.equal(extractRoomId("room_alpha"), "room_alpha");
    assert.equal(
      extractRoomId("ws://localhost:8787/ws/rooms/room_alpha"),
      "room_alpha",
    );
    assert.equal(
      extractRoomId("wss://docs.example.org/ws/rooms/room_beta"),
      "room_beta",
    );
    assert.equal(
      buildRoomWsUrl("http://localhost:8787", "room_alpha"),
      "ws://localhost:8787/ws/rooms/room_alpha",
    );
    assert.equal(
      buildRoomWsUrl("https://docs.example.org", "room_beta"),
      "wss://docs.example.org/ws/rooms/room_beta",
    );
  });

  it("round-trips binary snapshots through base64", () => {
    const sample = new Uint8Array([0, 1, 2, 128, 254, 255]);
    const b64 = bytesToBase64(sample);
    const decoded = base64ToBytes(b64);
    assert.deepEqual(Array.from(decoded), Array.from(sample));
  });

  it("implements OPENDOC_COLLABORATION, directory, and AI provider contracts", async () => {
    const calls = [];
    let identified = null;

    const fakeFetch = async (url, options = {}) => {
      calls.push({ url, method: options.method || "GET", body: options.body });
      if (url.endsWith("/api/auth/register")) {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            token: "sess_token_1",
            user: {
              id: "usr_ada",
              name: "Ada Lovelace",
              initials: "AL",
              color: "#2563eb",
            },
          }),
        };
      }
      if (url.endsWith("/api/rooms/share")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            room_id: "room_shared_1",
            document_id: "doc_1",
          }),
        };
      }
      if (url.endsWith("/api/rooms/room_shared_1/grant")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            room_id: "room_shared_1",
            token: "jwt_grant_ed25519",
            role: "owner",
            user: {
              id: "usr_ada",
              name: "Ada Lovelace",
              initials: "AL",
              color: "#2563eb",
            },
          }),
        };
      }
      if (url.includes("/api/rooms/room_shared_1/snapshot?min_revision=")) {
        const payload = new Uint8Array([10, 20, 30]);
        return {
          ok: true,
          status: 200,
          headers: new Map([["X-OpenDoc-Revision", "4"]]),
          arrayBuffer: async () => payload.buffer,
        };
      }
      if (url.includes("/api/rooms/room_shared_1/versions") && (options.method || "GET") === "POST") {
        return {
          ok: true,
          status: 201,
          json: async () => ({ version: { id: "ver_101" } }),
        };
      }
      if (url.includes("/api/directory/search")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            matches: [{ id: "usr_grace", name: "Grace Hopper", initials: "GH" }],
            more: false,
          }),
        };
      }
      if (url.endsWith("/api/directory/notify")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: "notified" }),
        };
      }
      if (url.endsWith("/api/ai/completions")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            contract_version: 1,
            content: "OK",
            model: "opendoc-local-assistant-v1",
            provider: "builtin",
            usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const client = createHubClient({
      origin: "http://localhost:8787",
      fetchImpl: fakeFetch,
      storage: null,
      identityTarget: {
        identify(who) {
          identified = who;
          return true;
        },
      },
    });

    await client.auth.register({
      email: "ada@example.org",
      password: "password123",
      displayName: "Ada Lovelace",
    });
    assert.equal(identified.id, "usr_ada");
    assert.equal(identified.name, "Ada Lovelace");

    const shared = await client.collaborationProvider.createShare({
      bytes: new Uint8Array([1, 2, 3]),
      name: "Analytical Spec",
    });
    assert.equal(shared.room, "ws://localhost:8787/ws/rooms/room_shared_1");
    assert.equal(
      shared.documentUrl,
      "http://localhost:8787/api/rooms/room_shared_1/snapshot?seed=1",
    );
    assert.equal(shared.revision, 0);

    const creds = await client.collaborationProvider.credentialsFor({
      room: shared.room,
    });
    assert.equal(creds.grant, "jwt_grant_ed25519");

    const snap = await client.collaborationProvider.snapshotFor({
      room: shared.room,
      minimumRevision: 2,
    });
    assert.equal(snap.revision, 4);
    assert.deepEqual(Array.from(snap.bytes), [10, 20, 30]);

    const savedVer = await client.collaborationProvider.saveVersion({
      room: shared.room,
      revision: 4,
      name: "Milestone 1",
      bytes: new Uint8Array([9, 9]),
    });
    assert.equal(savedVer.id, "ver_101");

    const dirSearch = await client.directoryProvider.search({ query: "gr" });
    assert.equal(dirSearch.matches.length, 1);
    assert.equal(dirSearch.matches[0].name, "Grace Hopper");

    const dirNotify = await client.directoryProvider.notify({
      recipient: { id: "usr_grace" },
      room: shared.room,
      commentText: "Please review @Grace",
    });
    assert.equal(dirNotify.status, "notified");

    const aiRes = await client.aiProvider.complete({
      action: "test",
      messages: [{ role: "user", content: "Reply with the single word OK." }],
    });
    assert.equal(aiRes.content, "OK");
    assert.equal(aiRes.usage.total_tokens, 9);
  });

  it("supports document importing and email collaboration invitations", async () => {
    const requests = [];
    const fakeFetch = async (url, options = {}) => {
      requests.push({ url, method: options.method || "GET", body: options.body });
      if (url.endsWith("/api/documents/import")) {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            document: {
              document_id: "doc_import_1",
              room_id: "room_import_1",
              title: "Imported Contract.docx",
            },
            role: "owner",
            editor_url: "/editor.html?room=room_import_1&document=doc_import_1",
          }),
        };
      }
      if (url.endsWith("/api/documents/doc_import_1/invites") && (options.method || "GET") === "POST") {
        const body = JSON.parse(options.body);
        return {
          ok: true,
          status: 201,
          json: async () => ({
            invite: {
              id: "inv_123",
              email: body.email,
              role: body.role,
              status: "pending",
              token: "tok_secret_1",
            },
            invite_url: "/invite.html?token=tok_secret_1",
          }),
        };
      }
      if (url.endsWith("/api/documents/doc_import_1/invites") && (options.method || "GET") === "GET") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            invites: [
              {
                id: "inv_123",
                email: "colleague@example.org",
                role: "editor",
                status: "pending",
                token: "tok_secret_1",
              },
            ],
          }),
        };
      }
      if (url.endsWith("/api/invites/tok_secret_1") && (options.method || "GET") === "GET") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            invite: {
              id: "inv_123",
              email: "colleague@example.org",
              role: "editor",
              token: "tok_secret_1",
            },
            document_title: "Imported Contract.docx",
            inviter_name: "Ada Lovelace",
          }),
        };
      }
      if (url.endsWith("/api/invites/tok_secret_1/accept") && (options.method || "GET") === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            document: {
              document_id: "doc_import_1",
              room_id: "room_import_1",
              title: "Imported Contract.docx",
            },
            editor_url: "/editor.html?room=room_import_1&document=doc_import_1",
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ error: { message: "not found" } }) };
    };

    const client = createHubClient({
      origin: "http://localhost:8787",
      fetchImpl: fakeFetch,
    });

    const imp = await client.documents.importDocument({
      name: "Imported Contract.docx",
      bytes: new Uint8Array([80, 75, 3, 4]),
    });
    assert.equal(imp.document.title, "Imported Contract.docx");
    assert.equal(imp.role, "owner");
    assert.match(imp.editor_url, /room_import_1/);

    const inv = await client.documents.invite({
      documentId: imp.document.document_id,
      email: "colleague@example.org",
      role: "editor",
    });
    assert.equal(inv.invite.email, "colleague@example.org");
    assert.equal(inv.invite.role, "editor");
    assert.equal(inv.invite_url, "/invite.html?token=tok_secret_1");

    const list = await client.documents.listInvites(imp.document.document_id);
    assert.equal(list.length, 1);
    assert.equal(list[0].email, "colleague@example.org");

    const info = await client.invites.get("tok_secret_1");
    assert.equal(info.document_title, "Imported Contract.docx");
    assert.equal(info.inviter_name, "Ada Lovelace");

    const accept = await client.invites.accept("tok_secret_1");
    assert.equal(accept.document.document_id, "doc_import_1");
    assert.match(accept.editor_url, /room_import_1/);
  });
});



describe("hub_client session transport", () => {
  it("uses the same-origin HttpOnly cookie by default and does not expose a bearer token", async () => {
    const requests = [];
    const client = createHubClient({
      origin: "https://docs.example.org",
      fetchImpl: async (url, options = {}) => {
        requests.push({ url, options });
        if (url.endsWith("/api/auth/login")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              token: "must-not-be-exposed",
              user: { id: "usr_cookie", name: "Cookie User" },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ user: { id: "usr_cookie", name: "Cookie User" } }),
        };
      },
    });

    const login = await client.auth.login({
      email: "cookie@example.org",
      password: "password123",
    });
    assert.equal("token" in login, false);

    await client.auth.me();
    assert.equal(requests[0].options.credentials, "same-origin");
    assert.equal(requests[1].options.credentials, "same-origin");
    assert.equal(requests[1].options.headers.Authorization, undefined);
  });

  it("supports explicit storage for host-managed bearer integrations", async () => {
    const values = new Map();
    const requests = [];
    const storage = {
      getItem(key) { return values.get(key) ?? null; },
      setItem(key, value) { values.set(key, value); },
    };
    const client = createHubClient({
      origin: "https://api.example.org",
      storage,
      fetchImpl: async (url, options = {}) => {
        requests.push({ url, options });
        if (url.endsWith("/api/auth/login")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              token: "explicit-bearer-token",
              user: { id: "usr_bearer", name: "Bearer User" },
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ user: {} }) };
      },
    });

    const login = await client.auth.login({
      email: "bearer@example.org",
      password: "password123",
    });
    assert.equal(login.token, "explicit-bearer-token");
    assert.equal(values.get("opendoc.hub.token"), "explicit-bearer-token");

    await client.auth.me();
    assert.equal(
      requests[1].options.headers.Authorization,
      "Bearer explicit-bearer-token",
    );
  });

  it("identifies guest grant subjects so Join.identity matches JWT sub without ODC-7003", async () => {
    let identified = null;
    const client = createHubClient({
      origin: "https://hub.example.org",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          token: "guest-jwt",
          user: { id: "guest", name: "Guest Reviewer", initials: "GR", color: "#188038" },
        }),
      }),
      identityTarget: {
        identify(who) {
          identified = who;
          return { ok: true };
        },
      },
    });
    const creds = await client.collaborationProvider.credentialsFor({ room: "room_pub" });
    assert.equal(creds.grant, "guest-jwt");
    assert.equal(identified?.id, "guest");
    assert.equal(identified?.name, "Guest Reviewer");
  });
});
