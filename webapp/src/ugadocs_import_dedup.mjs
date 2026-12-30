// SPDX-License-Identifier: Apache-2.0
// Pure duplicate-import detection and document name normalization helpers.

const COMMON_DOC_EXT_RE = /\.(docx|doc|pdf|odt|rtf|md|markdown|html|htm|txt|json)$/i;

/**
 * Normalize a document title or filename for duplicate comparison:
 * trim whitespace, strip common document extensions, lowercase, and trim again.
 */
export function normalizeDocName(name) {
  if (typeof name !== "string") return "";
  const trimmed = name.trim();
  if (!trimmed) return "";
  const stripped = trimmed.replace(COMMON_DOC_EXT_RE, "").trim();
  return (stripped || trimmed).toLowerCase();
}

/**
 * Extract an array of document metadata records from a `/api/v1/documents` payload.
 */
export function extractDocumentList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.documents)) return payload.documents;
  if (Array.isArray(payload?.items)) return payload.items;
  return [];
}

/**
 * Build a lookup map from normalized document title to existing document record.
 */
export function buildExistingDocMap(existingDocs) {
  const map = new Map();
  const list = extractDocumentList(existingDocs);
  for (const doc of list) {
    if (!doc || typeof doc !== "object") continue;
    const rawTitle = doc.title ?? doc.name ?? "";
    const key = normalizeDocName(rawTitle);
    if (!key) continue;
    if (!map.has(key)) {
      map.set(key, doc);
    }
  }
  return map;
}

/**
 * Find an existing document matching the given filename or title.
 */
export function findDuplicateDoc(filenameOrTitle, existingDocsOrMap) {
  const key = normalizeDocName(filenameOrTitle);
  if (!key) return null;
  const map =
    existingDocsOrMap instanceof Map
      ? existingDocsOrMap
      : buildExistingDocMap(existingDocsOrMap);
  return map.get(key) || null;
}

/**
 * Match incoming files against existing workspace documents.
 * Each incoming item may be a `{ id, name }` (or `{ id, title }`) object or a string.
 */
export function detectDuplicateImports(incomingFiles, existingDocs) {
  const existingMap =
    existingDocs instanceof Map ? existingDocs : buildExistingDocMap(existingDocs);
  const duplicates = [];
  const unique = [];
  const byId = new Map();

  const items = Array.isArray(incomingFiles) ? incomingFiles : [];
  for (const file of items) {
    const rawName =
      typeof file === "string" ? file : String(file?.name ?? file?.title ?? "");
    const normalizedName = normalizeDocName(rawName);
    const existing = normalizedName ? existingMap.get(normalizedName) || null : null;
    if (existing) {
      duplicates.push({ file, existing, normalizedName });
      if (file && typeof file === "object" && file.id != null) {
        byId.set(String(file.id), existing);
      }
    } else {
      unique.push(file);
    }
  }

  return { duplicates, unique, byId, existingMap };
}

/**
 * Build a direct editor URL to open an existing workspace document.
 */
export function buildExistingDocUrl(doc) {
  if (!doc || typeof doc !== "object") return "/editor.html";
  const id = doc.id ?? doc.documentId ?? doc.docId ?? "";
  const roomId = doc.roomId ?? doc.room_id ?? "";
  if (!id) return "/editor.html";
  if (roomId) {
    return `/editor.html?document=${encodeURIComponent(String(id))}&room=${encodeURIComponent(String(roomId))}`;
  }
  return `/editor.html?document=${encodeURIComponent(String(id))}`;
}
