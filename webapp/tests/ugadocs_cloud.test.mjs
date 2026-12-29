import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCloudRoomWsUrl,
  buildExportFilename,
  buildRtfFromText,
  bytesToBase64,
  createOrgAiProvider,
  createUgadocsCollaborationProvider,
  exportCloudSnapshot,
  exportDocumentFormat,
  extractCloudRoomId,
  importDocumentAsDocx,
  isZipDocxBytes,
  resolveCloudOpenFormat,
  saveDocumentToCloud,
  UGADOCS_EXPORT_FORMATS,
} from "../src/ugadocs_cloud.mjs";

test("resolveCloudOpenFormat detects binary DOCX from magic bytes and prevents Formal-Letter HTML collapse", () => {
  const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
  assert.equal(isZipDocxBytes(zipBytes), true);
  assert.deepEqual(
    resolveCloudOpenFormat({ bytes: zipBytes, contentType: "application/octet-stream", formatHeader: "" }),
    { formatOverride: null, isBinaryDocx: true },
  );

  // Legacy plain-text Formal-Letter.html saved as markdown must NOT be parsed as text.html.
  const plainBytes = new TextEncoder().encode("Your Organisation Name\nPlot 12, Kampala Road\n\nDear Sir / Madam,");
  assert.deepEqual(
    resolveCloudOpenFormat({
      bytes: plainBytes,
      contentType: "text/markdown; charset=utf-8",
      formatHeader: "markdown",
    }),
    { formatOverride: "text.markdown", isBinaryDocx: false },
  );

  assert.deepEqual(
    resolveCloudOpenFormat({ bytes: plainBytes, contentType: "text/html; charset=utf-8", formatHeader: "html" }),
    { formatOverride: "text.html", isBinaryDocx: false },
  );
  assert.deepEqual(
    resolveCloudOpenFormat({ bytes: plainBytes, contentType: "text/plain; charset=utf-8", formatHeader: "text" }),
    { formatOverride: "text.plain", isBinaryDocx: false },
  );
});

test("exportCloudSnapshot exports exact DOCX bytes, searchableText, and semantic HTML preview while freeing artifact", () => {
  const docxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5]);
  let freed = false;
  const fakeDoc = {
    exportDocx: () => docxBytes,
    searchableText: () => "Your Organisation Name\nDear Sir / Madam,",
    exportAs: (fmt) => {
      assert.equal(fmt, "text.html");
      return {
        bytes: new TextEncoder().encode("<p><strong>Your Organisation Name</strong></p>"),
        free() {
          freed = true;
        },
      };
    },
  };
  const snap = exportCloudSnapshot(fakeDoc);
  assert.ok(snap);
  assert.equal(snap.format, "docx");
  assert.equal(snap.contentBase64, bytesToBase64(docxBytes));
  assert.equal(snap.byteLength, docxBytes.byteLength);
  assert.equal(snap.previewText, "Your Organisation Name\nDear Sir / Madam,");
  assert.equal(snap.previewHtml, "<p><strong>Your Organisation Name</strong></p>");
  assert.equal(freed, true);
});

test("createOrgAiProvider streams SSE chat.completion.chunk frames and forwards workspaceId", async () => {
  const receivedBodies = [];
  const sseText =
    'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"org-m","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello "},"finish_reason":null}]}\n\n' +
    'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"org-m","choices":[{"index":0,"delta":{"content":"Uganda"},"finish_reason":"stop"}]}\n\n' +
    "data: [DONE]\n\n";

  const provider = createOrgAiProvider({
    workspaceId: "ws_123",
    authHeaders: { Authorization: "Bearer tok" },
    fetchImpl: async (url, init) => {
      assert.equal(url, "/api/ai/completions");
      receivedBodies.push(JSON.parse(init.body));
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sseText));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    },
  });

  const chunks = [];
  const result = await provider(
    { model: "org-m", messages: [{ role: "user", content: "Hi" }], stream: true, max_completion_tokens: 256 },
    { purpose: "chat", onChunk: (c) => chunks.push(c) },
  );
  assert.equal(result, null);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].choices[0].delta.content, "Hello ");
  assert.equal(chunks[1].choices[0].delta.content, "Uganda");
  assert.equal(receivedBodies[0].provider, "org");
  assert.equal(receivedBodies[0].workspaceId, "ws_123");
  assert.equal(receivedBodies[0].stream, true);
  assert.equal(receivedBodies[0].max_completion_tokens, 256);
});

test("createUgadocsCollaborationProvider resolves room URLs, mints grants with identity, and syncs snapshots/versions", async () => {
  assert.equal(extractCloudRoomId("room_alpha_1"), "room_alpha_1");
  assert.equal(extractCloudRoomId("wss://ugadocs.dev/ws/rooms/room_alpha_1"), "room_alpha_1");
  assert.equal(extractCloudRoomId("javascript:alert(1)"), "");
  assert.equal(
    buildCloudRoomWsUrl("https://ugadocs.dev", "room_alpha_1"),
    "wss://ugadocs.dev/ws/rooms/room_alpha_1",
  );

  let identified = null;
  let uploadedBytes = null;
  const fakeFetch = async (url, init = {}) => {
    if (url === "https://ugadocs.dev/api/rooms/room_alpha_1/grant") {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(init.body), { role: "editor" });
      return new Response(
        JSON.stringify({
          token: "jwt_room_grant_1",
          role: "editor",
          user: { id: "usr_ada", name: "Ada Lovelace", initials: "AL", color: "#1a73e8" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.startsWith("https://ugadocs.dev/api/rooms/room_alpha_1/snapshot?min_revision=3")) {
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { "X-OpenDoc-Revision": "7" },
      });
    }
    if (url === "https://ugadocs.dev/api/rooms/room_alpha_1/snapshot?revision=8") {
      assert.equal(init.method, "PUT");
      uploadedBytes = new Uint8Array(init.body);
      return new Response(JSON.stringify({ ok: true, revision: 8 }), { status: 200 });
    }
    if (url.startsWith("https://ugadocs.dev/api/rooms/room_alpha_1/versions?")) {
      return new Response(
        JSON.stringify({
          versions: [
            {
              id: "ver_1",
              revision: 7,
              name: "Draft 1",
              kind: "named",
              createdAt: "2026-12-16T00:00:00Z",
              author: { id: "usr_ada", name: "Ada Lovelace" },
            },
          ],
          more: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const provider = createUgadocsCollaborationProvider({
    origin: "https://ugadocs.dev",
    roleHint: "editor",
    fetchImpl: fakeFetch,
    identityTarget: {
      identify(who) {
        identified = who;
        return { ok: true };
      },
    },
  });

  assert.equal(provider.roomUrl("room_alpha_1"), "wss://ugadocs.dev/ws/rooms/room_alpha_1");
  const creds = await provider.credentialsFor({ room: "wss://ugadocs.dev/ws/rooms/room_alpha_1" });
  assert.deepEqual(creds, { grant: "jwt_room_grant_1" });
  assert.deepEqual(identified, { id: "usr_ada", name: "Ada Lovelace", initials: "AL", color: "#1a73e8" });

  const snap = await provider.snapshotFor({ room: "room_alpha_1", minimumRevision: 3 });
  assert.equal(snap.revision, 7);
  assert.deepEqual(Array.from(snap.bytes), [1, 2, 3, 4]);

  await provider.publishSnapshot({ room: "room_alpha_1", revision: 8, bytes: new Uint8Array([9, 8]) });
  assert.deepEqual(Array.from(uploadedBytes), [9, 8]);

  const list = await provider.listVersions({ room: "room_alpha_1", limit: 10 });
  assert.equal(list.versions.length, 1);
  assert.equal(list.versions[0].author.name, "Ada Lovelace");
});

test("late saves cannot mark a different revision or document clean", async () => {
  const { installUgadocsBridge } = await import("../src/ugadocs_cloud.mjs");
  let saved = 0;
  const ed = { doc: {}, currentRevision: 7, markDocumentSaved: () => saved++ };
  const api = installUgadocsBridge(ed, {});
  const acknowledge = api.captureSave();
  ed.currentRevision++;
  assert.equal(acknowledge(), false);
  const next = api.captureSave();
  ed.doc = {};
  assert.equal(next(), false);
  assert.equal(api.captureSave()(), true);
  assert.equal(saved, 1);
});

test("saveDocumentToCloud enforces revision checks, preserves DOCX payload, handles conflicts, and seeds new rooms", async () => {
  const docxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 8, 7]);
  const api = {
    isLoaded: () => true,
    captureSave: () => () => true,
    exportCloudPayload: () => ({
      format: "docx",
      contentBase64: bytesToBase64(docxBytes),
      previewText: "Hello Uganda",
      previewHtml: "<p>Hello Uganda</p>",
      byteLength: docxBytes.byteLength,
    }),
    exportCollabSnapshot: () => new Uint8Array([1, 2, 3]),
  };

  // Missing revision fails closed.
  const missingRev = await saveDocumentToCloud({
    api,
    title: "Policy",
    docId: "doc_123",
    baseRevision: null,
  });
  assert.equal(missingRev.ok, false);
  assert.equal(missingRev.conflict, true);
  assert.equal(missingRev.reason, "missing_revision");

  // 409 conflict returns structured conflict result.
  const conflictRes = await saveDocumentToCloud({
    api,
    title: "Policy",
    docId: "doc_123",
    baseRevision: 2,
    fetchImpl: async () =>
      new Response(JSON.stringify({ currentRevision: 5 }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      }),
  });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.conflict, true);
  assert.equal(conflictRes.serverRevision, 5);

  // 403 read-only returns readOnly: true.
  const roRes = await saveDocumentToCloud({
    api,
    title: "Policy",
    docId: "doc_123",
    baseRevision: 2,
    fetchImpl: async () => new Response("", { status: 403 }),
  });
  assert.equal(roRes.ok, false);
  assert.equal(roRes.readOnly, true);

  // Successful PATCH sends DOCX payload + baseRevision + preserveRoomSnapshot.
  let patchedBody = null;
  const patchRes = await saveDocumentToCloud({
    api,
    title: "Policy",
    docId: "doc_123",
    baseRevision: 2,
    fetchImpl: async (url, init) => {
      assert.equal(url, "/api/v1/documents/doc_123");
      assert.equal(init.method, "PATCH");
      patchedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({ document: { id: "doc_123", roomId: "room_123", revision: 3 } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });
  assert.equal(patchRes.ok, true);
  assert.equal(patchRes.revision, 3);
  assert.equal(patchedBody.format, "docx");
  assert.equal(patchedBody.baseRevision, 2);
  assert.equal(patchedBody.preserveRoomSnapshot, true);

  // New document POST creates doc and seeds room snapshot.
  let seededUrl = "";
  const postRes = await saveDocumentToCloud({
    api,
    title: "New Brief",
    workspaceId: "ws_ug",
    fetchImpl: async (url, init) => {
      if (init.method === "POST") {
        assert.equal(url, "/api/v1/documents?workspaceId=ws_ug");
        const body = JSON.parse(init.body);
        assert.equal(body.format, "docx");
        return new Response(
          JSON.stringify({ document: { id: "doc_new", roomId: "room_new", revision: 1 } }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (init.method === "PUT") {
        seededUrl = url;
        return new Response("", { status: 200 });
      }
      throw new Error(`Unexpected ${init.method} ${url}`);
    },
  });
  assert.equal(postRes.ok, true);
  assert.equal(postRes.created, true);
  assert.equal(postRes.docId, "doc_new");
  assert.equal(seededUrl, "/api/rooms/room_new/snapshot?revision=0");
});

test("exportDocumentFormat supports all 8 formats and falls back to deterministic RTF when engine has no RTF writer", () => {
  assert.equal(UGADOCS_EXPORT_FORMATS.length, 8);
  assert.equal(buildExportFilename("Quarterly Report.odt", ".pdf"), "Quarterly Report.pdf");
  const rtfText = new TextDecoder().decode(buildRtfFromText("Hello {World}\\nLine 2"));
  assert.ok(rtfText.startsWith("{\\rtf1"));
  assert.ok(rtfText.includes("\\{World\\}"));

  let freedCount = 0;
  const fakeDoc = {
    exportDocx: () => new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    searchableText: () => "Sovereign Document\nLine 2",
    availableExportFormats: () => [
      "org.openxmlformats.wordprocessingml.document",
      "application.pdf",
      "org.oasis.opendocument.text",
      "text.html",
      "text.markdown",
      "text.plain",
      "org.casualoffice.normalized-json",
    ],
    exportAs: (fmt) => ({
      bytes: new TextEncoder().encode(`payload:${fmt}`),
      mimeType: "application/octet-stream",
      free() {
        freedCount += 1;
      },
    }),
  };

  for (const spec of UGADOCS_EXPORT_FORMATS) {
    const out = exportDocumentFormat(fakeDoc, spec.key, { title: "Budget 2026" });
    assert.equal(out.formatKey, spec.key);
    assert.equal(out.filename, `Budget 2026${spec.ext}`);
    assert.ok(out.bytes.byteLength > 0);
  }
  // 6 non-docx, non-rtf formats went through exportAs and freed their artifacts.
  assert.equal(freedCount, 6);
});

test("importDocumentAsDocx opens non-DOCX file and automatically wraps it as DOCX for cloud save", async () => {
  let openedName = "";
  let persistedFormat = "";
  const fakeApi = {
    openBytes: async (_bytes, name) => {
      openedName = name;
    },
    exportCloudPayload: () => ({
      format: "docx",
      contentBase64: bytesToBase64(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1])),
      previewText: "Imported",
      previewHtml: "<p>Imported</p>",
      byteLength: 5,
    }),
  };

  const result = await importDocumentAsDocx({
    api: fakeApi,
    bytes: new TextEncoder().encode("# Imported Markdown"),
    filename: "notes.md",
    persistToCloud: async ({ docxSnapshot }) => {
      persistedFormat = docxSnapshot.format;
      return { ok: true, docId: "doc_imported" };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(openedName, "notes.md");
  assert.equal(result.docxReady, true);
  assert.equal(result.docxByteLength, 5);
  assert.equal(persistedFormat, "docx");
  assert.equal(result.cloudResult.docId, "doc_imported");

  await assert.rejects(
    () => importDocumentAsDocx({ api: fakeApi, bytes: new Uint8Array(0), filename: "empty.txt" }),
    /empty/i,
  );
});
