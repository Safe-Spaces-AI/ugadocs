// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildExistingDocMap,
  buildExistingDocUrl,
  detectDuplicateImports,
  extractDocumentList,
  findDuplicateDoc,
  normalizeDocName,
} from "../src/ugadocs_import_dedup.mjs";

test("normalizeDocName trims, lowercases, and strips common document extensions", () => {
  assert.equal(normalizeDocName("  Quarterly Report.DOCX  "), "quarterly report");
  assert.equal(normalizeDocName("Specs.doc"), "specs");
  assert.equal(normalizeDocName("Invoice_2026.PDF"), "invoice_2026");
  assert.equal(normalizeDocName("Notes.odt"), "notes");
  assert.equal(normalizeDocName("Memo.rtf"), "memo");
  assert.equal(normalizeDocName("README.md"), "readme");
  assert.equal(normalizeDocName("Guide.markdown"), "guide");
  assert.equal(normalizeDocName("Page.html"), "page");
  assert.equal(normalizeDocName("Legacy.htm"), "legacy");
  assert.equal(normalizeDocName("Plain.txt"), "plain");
  assert.equal(normalizeDocName("Backup.json"), "backup");
  assert.equal(normalizeDocName("Release v1.2.docx"), "release v1.2");
  assert.equal(normalizeDocName("No Extension"), "no extension");
  assert.equal(normalizeDocName("   "), "");
  assert.equal(normalizeDocName(null), "");
  assert.equal(normalizeDocName(undefined), "");
});

test("extractDocumentList normalizes array and wrapped API responses", () => {
  const docs = [{ id: "d1", title: "Alpha" }];
  assert.deepEqual(extractDocumentList(docs), docs);
  assert.deepEqual(extractDocumentList({ documents: docs }), docs);
  assert.deepEqual(extractDocumentList({ items: docs }), docs);
  assert.deepEqual(extractDocumentList(null), []);
  assert.deepEqual(extractDocumentList({}), []);
});

test("findDuplicateDoc matches incoming filenames against workspace documents", () => {
  const existing = [
    { id: "doc-1", title: "Project Plan", roomId: "room-1" },
    { id: "doc-2", title: "Budget 2026.docx", room_id: "room-2" },
  ];
  const map = buildExistingDocMap(existing);
  assert.equal(findDuplicateDoc("project plan.pdf", map)?.id, "doc-1");
  assert.equal(findDuplicateDoc("  BUDGET 2026.rtf ", existing)?.id, "doc-2");
  assert.equal(findDuplicateDoc("New Proposal.docx", map), null);
  assert.equal(findDuplicateDoc("", map), null);
});

test("detectDuplicateImports partitions duplicates and unique files and indexes byId", () => {
  const existing = {
    documents: [
      { id: "d1", title: "Annual Report", roomId: "r1" },
      { id: "d2", title: "Meeting Notes.md", roomId: "r2" },
    ],
  };
  const incoming = [
    { id: "g1", name: "Annual Report.docx" },
    { id: "g2", name: "Fresh Draft.docx" },
    { id: "g3", name: "  meeting notes.txt " },
  ];

  const result = detectDuplicateImports(incoming, existing);
  assert.equal(result.duplicates.length, 2);
  assert.equal(result.unique.length, 1);
  assert.equal(result.unique[0].id, "g2");
  assert.equal(result.byId.get("g1")?.id, "d1");
  assert.equal(result.byId.get("g3")?.id, "d2");
  assert.equal(result.byId.has("g2"), false);
});

test("buildExistingDocUrl constructs editor links with document and room query params", () => {
  assert.equal(
    buildExistingDocUrl({ id: "doc-123", roomId: "room-456" }),
    "/editor.html?document=doc-123&room=room-456",
  );
  assert.equal(
    buildExistingDocUrl({ id: "doc/1", room_id: "room 2" }),
    "/editor.html?document=doc%2F1&room=room%202",
  );
  assert.equal(
    buildExistingDocUrl({ id: "doc-only" }),
    "/editor.html?document=doc-only",
  );
  assert.equal(buildExistingDocUrl(null), "/editor.html");
});
