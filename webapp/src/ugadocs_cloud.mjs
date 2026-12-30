// SPDX-License-Identifier: Apache-2.0
// Ugadocs cloud editor bridge: full-fidelity DOCX export, format-aware cloud open,
// real-time ODC1 collaboration provider wiring, and Workspace Organisational AI.

import { pluginPlatform } from "./ai_platform.mjs";
import { hostIdentity } from "./host_identity.mjs";

const DOCX_FORMAT_ID = "org.openxmlformats.wordprocessingml.document";
const MAX_PREVIEW_HTML_BYTES = 96_000;
const MAX_PREVIEW_TEXT_CHARS = 32_000;
const VALID_ROOM_ID_RE = /^[a-zA-Z0-9_-]{2,128}$/;
const VALID_DOC_ID_RE = /^doc_[a-zA-Z0-9_-]+$/;
const VALID_ROLES = new Set(["viewer", "commenter", "suggester", "editor", "owner"]);
const DEFAULT_SAVE_TIMEOUT_MS = 20_000;
const DEFAULT_SEED_TIMEOUT_MS = 8_000;
const DEFAULT_DOC_TITLE = "Untitled Document";

export const UGADOCS_EXPORT_FORMATS = Object.freeze([
  Object.freeze({
    key: "docx",
    ext: ".docx",
    formatId: DOCX_FORMAT_ID,
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    mode: "preserve_when_safe",
  }),
  Object.freeze({
    key: "pdf",
    ext: ".pdf",
    formatId: "application.pdf",
    mimeType: "application/pdf",
    mode: "semantic",
  }),
  Object.freeze({
    key: "odt",
    ext: ".odt",
    formatId: "org.oasis.opendocument.text",
    mimeType: "application/vnd.oasis.opendocument.text",
    mode: "semantic",
  }),
  Object.freeze({
    key: "rtf",
    ext: ".rtf",
    formatId: "application.rtf",
    mimeType: "application/rtf",
    mode: "semantic",
  }),
  Object.freeze({
    key: "html",
    ext: ".html",
    formatId: "text.html",
    mimeType: "text/html;charset=utf-8",
    mode: "semantic",
  }),
  Object.freeze({
    key: "md",
    ext: ".md",
    formatId: "text.markdown",
    mimeType: "text/markdown;charset=utf-8",
    mode: "semantic",
  }),
  Object.freeze({
    key: "txt",
    ext: ".txt",
    formatId: "text.plain",
    mimeType: "text/plain;charset=utf-8",
    mode: "semantic",
  }),
  Object.freeze({
    key: "json",
    ext: ".json",
    formatId: "org.casualoffice.normalized-json",
    mimeType: "application/json;charset=utf-8",
    mode: "semantic",
  }),
]);

export const UGADOCS_IMPORT_EXTENSIONS = Object.freeze([
  ".docx",
  ".odt",
  ".rtf",
  ".pdf",
  ".md",
  ".markdown",
  ".html",
  ".htm",
  ".txt",
  ".json",
]);

/** Deterministic RTF 1.0 generator used when the engine build has no RTF writer. */
export function buildRtfFromText(text) {
  const src = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  let out = "{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Calibri;}}\\fs22 ";
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const code = src.charCodeAt(i);
    if (ch === "\\") out += "\\\\";
    else if (ch === "{") out += "\\{";
    else if (ch === "}") out += "\\}";
    else if (ch === "\n") out += "\\par\n";
    else if (ch === "\t") out += "\\tab ";
    else if (code > 127) {
      const signed = code > 32767 ? code - 65536 : code;
      out += `\\u${signed}?`;
    } else {
      out += ch;
    }
  }
  out += "}";
  return new TextEncoder().encode(out);
}

/** Sanitizes a document title into a safe download filename with `ext`. */
export function buildExportFilename(title, ext) {
  const cleanExt = ext.startsWith(".") ? ext : `.${ext}`;
  const base = String(title || "Untitled Document")
    .trim()
    .replace(/\.(docx|pdf|odt|rtf|html|htm|md|markdown|txt|json)$/i, "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .slice(0, 120)
    .trim();
  return `${base || "Untitled Document"}${cleanExt}`;
}

/**
 * Exports a loaded `WasmDocument` into one of the 8 supported UgaDocs formats.
 * Always frees the engine artifact in a `finally` block.
 */
export function exportDocumentFormat(doc, formatKey, { title = DEFAULT_DOC_TITLE } = {}) {
  if (!doc) throw new Error("Document is still loading.");
  const key = String(formatKey || "").trim().toLowerCase();
  const spec = UGADOCS_EXPORT_FORMATS.find((f) => f.key === key || f.formatId === formatKey);
  if (!spec) throw new Error(`Unsupported export format: ${formatKey}`);

  let bytes = null;
  let mimeType = spec.mimeType;

  if (spec.key === "docx" && typeof doc.exportDocx === "function") {
    bytes = doc.exportDocx();
  } else if (typeof doc.exportAs === "function") {
    const writable = typeof doc.availableExportFormats === "function" ? doc.availableExportFormats() : null;
    const canEngineWrite = !Array.isArray(writable) || writable.includes(spec.formatId);
    if (canEngineWrite) {
      const artifact = doc.exportAs(spec.formatId, spec.mode);
      try {
        bytes = new Uint8Array(artifact.bytes);
        if (artifact.mimeType) mimeType = artifact.mimeType;
      } finally {
        artifact.free?.();
      }
    } else if (spec.key === "rtf") {
      const text = typeof doc.searchableText === "function" ? doc.searchableText() : "";
      bytes = buildRtfFromText(text);
    } else {
      throw new Error(`Export format ${spec.ext} is not available in this engine build.`);
    }
  } else if (spec.key === "rtf" && typeof doc.searchableText === "function") {
    bytes = buildRtfFromText(doc.searchableText());
  }

  if (!bytes || bytes.byteLength === 0) {
    throw new Error(`Export produced an empty ${spec.ext} file.`);
  }
  return {
    bytes,
    mimeType,
    filename: buildExportFilename(title, spec.ext),
    formatKey: spec.key,
    formatId: spec.formatId,
  };
}

/** Timeout-guarded fetch helper for deterministic cloud operations. */
export async function fetchWithTimeout(
  url,
  options = {},
  timeoutMs = DEFAULT_SAVE_TIMEOUT_MS,
  fetchImpl = globalThis.fetch?.bind(globalThis),
) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: ctrl.signal });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("Server took too long to respond. Please try again.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Deterministic, timeout-guarded cloud save formula.
 * Always preserves full-fidelity DOCX payload + preview, validates revisions
 * before PATCHing existing documents, and seeds collab snapshots on creation.
 */
export async function saveDocumentToCloud({
  api,
  title = DEFAULT_DOC_TITLE,
  docId = "",
  baseRevision = null,
  authHeaders = {},
  workspaceId = "default",
  tags = undefined,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  timeoutMs = DEFAULT_SAVE_TIMEOUT_MS,
} = {}) {
  if (!api || !api.isLoaded?.()) {
    throw new Error("Document is still loading.");
  }
  const cleanTitle = String(title || "").trim() || "Untitled Document";
  const acknowledge = typeof api.captureSave === "function" ? api.captureSave() : () => false;
  const exported = typeof api.exportCloudPayload === "function" ? api.exportCloudPayload() : null;
  const cleanTags = Array.isArray(tags)
    ? tags.map((tag) => String(tag || "").trim()).filter(Boolean)
    : undefined;
  const bodyPayload = exported
    ? {
        title: cleanTitle,
        format: exported.format,
        contentBase64: exported.contentBase64,
        previewText: exported.previewText,
        previewHtml: exported.previewHtml,
        ...(cleanTags?.length ? { tags: cleanTags } : {}),
      }
    : {
        title: cleanTitle,
        content: api.getTextContent?.() || "",
        ...(cleanTags?.length ? { tags: cleanTags } : {}),
      };

  const headers = { "Content-Type": "application/json", ...authHeaders };
  const isExistingCloudDoc = Boolean(docId && VALID_DOC_ID_RE.test(docId));

  if (isExistingCloudDoc) {
    const rev = Number(baseRevision);
    if (!Number.isSafeInteger(rev) || rev < 1) {
      return { ok: false, conflict: true, reason: "missing_revision", docId };
    }
    const patchPayload = { ...bodyPayload, baseRevision: rev, preserveRoomSnapshot: true };
    const res = await fetchWithTimeout(
      `/api/v1/documents/${encodeURIComponent(docId)}`,
      {
        method: "PATCH",
        headers,
        credentials: "include",
        body: JSON.stringify(patchPayload),
      },
      timeoutMs,
      fetchImpl,
    );
    if (res.status === 401) return { ok: false, unauthorized: true, docId };
    if (res.status === 403) return { ok: false, readOnly: true, docId };
    if (res.status === 409) {
      const conflictData = await res.json().catch(() => null);
      return {
        ok: false,
        conflict: true,
        reason: "revision_conflict",
        serverRevision: Number(conflictData?.currentRevision || conflictData?.document?.revision) || null,
        docId,
      };
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.error?.message || "Save failed");
    const nextRevision = Number(data?.document?.revision) || rev + 1;
    const roomId = data?.document?.roomId || docId;
    return {
      ok: true,
      created: false,
      docId,
      roomId,
      revision: nextRevision,
      document: data?.document || null,
      format: bodyPayload.format || "text",
      acknowledge,
    };
  }

  const res = await fetchWithTimeout(
    `/api/v1/documents?workspaceId=${encodeURIComponent(workspaceId || "default")}`,
    {
      method: "POST",
      headers,
      credentials: "include",
      body: JSON.stringify(bodyPayload),
    },
    timeoutMs,
    fetchImpl,
  );
  if (res.status === 401) return { ok: false, unauthorized: true, docId: "" };
  const created = await res.json().catch(() => null);
  if (!res.ok || !created?.document?.id) {
    throw new Error(created?.error?.message || "Could not save document.");
  }
  const newDocId = created.document.id;
  const roomId = created.document.roomId || newDocId;
  const revision = Number(created.document.revision) || 1;

  try {
    const seedBytes = api.exportCollabSnapshot?.();
    if (seedBytes && seedBytes.byteLength > 0) {
      await fetchWithTimeout(
        `/api/rooms/${encodeURIComponent(roomId)}/snapshot?revision=0`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream", ...authHeaders },
          credentials: "include",
          body: seedBytes,
        },
        DEFAULT_SEED_TIMEOUT_MS,
        fetchImpl,
      );
    }
  } catch {
    // Non-fatal: the document itself is already persisted in cloud storage.
  }

  return {
    ok: true,
    created: true,
    docId: newDocId,
    roomId,
    revision,
    document: created.document,
    format: bodyPayload.format || "text",
    acknowledge,
  };
}

/**
 * Imports any supported document format into the editor and immediately prepares
 * a full-fidelity `.docx` cloud snapshot (persisting to cloud when requested).
 */
export async function importDocumentAsDocx({
  api,
  bytes,
  filename,
  persistToCloud = null,
} = {}) {
  if (!api || typeof api.openBytes !== "function") {
    throw new Error("Editor is still loading.");
  }
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (u8.byteLength === 0) {
    throw new Error("Selected file is empty.");
  }
  const cleanName = String(filename || "Imported Document").trim() || "Imported Document";
  await api.openBytes(u8, cleanName);
  const docxSnapshot = typeof api.exportCloudPayload === "function" ? api.exportCloudPayload() : null;
  let cloudResult = null;
  if (typeof persistToCloud === "function") {
    cloudResult = await persistToCloud({ filename: cleanName, docxSnapshot });
  }
  return {
    ok: true,
    filename: cleanName,
    docxReady: Boolean(docxSnapshot && docxSnapshot.format === "docx" && docxSnapshot.byteLength > 0),
    docxByteLength: docxSnapshot?.byteLength || 0,
    cloudResult,
  };
}

/** Chunked O(N) Uint8Array -> Base64 encoder safe for multi-megabyte DOCX payloads. */
export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (typeof Buffer !== "undefined") {
    return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64");
  }
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < u8.length; i += chunkSize) {
    const slice = u8.subarray(i, Math.min(i + chunkSize, u8.length));
    parts.push(String.fromCharCode.apply(null, slice));
  }
  return globalThis.btoa(parts.join(""));
}

/** True when `bytes` starts with a ZIP local-file-header signature (`PK\x03\x04`). */
export function isZipDocxBytes(bytes) {
  return Boolean(
    bytes &&
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04,
  );
}

/**
 * Extracts a safe room identifier from a bare room ID (`room_abc`) or a full
 * WebSocket/HTTP room URL (`wss://ugadocs.dev/ws/rooms/room_abc`).
 */
export function extractCloudRoomId(roomOrUrl) {
  if (typeof roomOrUrl !== "string") return "";
  const trimmed = roomOrUrl.trim();
  if (!trimmed) return "";
  if (/^(?:wss?|https?):\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const parts = parsed.pathname.split("/").filter(Boolean);
      const tail = parts[parts.length - 1] || "";
      return VALID_ROOM_ID_RE.test(tail) ? tail : "";
    } catch {
      return "";
    }
  }
  return VALID_ROOM_ID_RE.test(trimmed) ? trimmed : "";
}

/** Builds the canonical `ws:` / `wss:` room URL for Ugadocs Cloudflare Workers DO rooms. */
export function buildCloudRoomWsUrl(origin, roomId) {
  const cleanId = extractCloudRoomId(roomId);
  if (!origin || !cleanId) return null;
  try {
    const u = new URL(origin);
    const proto = u.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${u.host}/ws/rooms/${encodeURIComponent(cleanId)}`;
  } catch {
    return null;
  }
}

/**
 * Resolves the exact import format for a `/api/v1/documents/:id/raw` response from
 * bytes + server format/content-type headers before falling back to filename extension.
 */
export function resolveCloudOpenFormat({ bytes, contentType = "", formatHeader = "" } = {}) {
  const ct = String(contentType || "").toLowerCase();
  const fmt = String(formatHeader || "").trim().toLowerCase();
  if (isZipDocxBytes(bytes) || fmt === "docx" || ct.includes("wordprocessingml.document")) {
    return { formatOverride: null, isBinaryDocx: true };
  }
  if (fmt === "html" || ct.includes("text/html")) {
    return { formatOverride: "text.html", isBinaryDocx: false };
  }
  if (fmt === "markdown" || ct.includes("text/markdown")) {
    return { formatOverride: "text.markdown", isBinaryDocx: false };
  }
  if (fmt === "text" || ct.includes("text/plain")) {
    return { formatOverride: "text.plain", isBinaryDocx: false };
  }
  if (fmt === "opendoc-json" || ct.includes("application/json")) {
    return { formatOverride: null, isBinaryDocx: false };
  }
  return { formatOverride: undefined, isBinaryDocx: false };
}

/**
 * Serializes the live `WasmDocument` into a full-fidelity binary `.docx` package plus
 * clean searchable text and optional semantic HTML preview for mobile reading.
 */
export function exportCloudSnapshot(doc) {
  if (!doc) return null;
  let docxBytes = null;
  if (typeof doc.exportDocx === "function") {
    docxBytes = doc.exportDocx();
  } else if (typeof doc.exportAs === "function") {
    const artifact = doc.exportAs(DOCX_FORMAT_ID, "preserve_when_safe");
    try {
      docxBytes = new Uint8Array(artifact.bytes);
    } finally {
      artifact.free?.();
    }
  }
  if (!docxBytes || docxBytes.byteLength === 0) return null;

  let previewText = "";
  try {
    if (typeof doc.searchableText === "function") {
      previewText = String(doc.searchableText() || "").slice(0, MAX_PREVIEW_TEXT_CHARS);
    }
  } catch {
    previewText = "";
  }

  let previewHtml = "";
  try {
    if (typeof doc.exportAs === "function") {
      const htmlArtifact = doc.exportAs("text.html", "semantic");
      try {
        if (htmlArtifact?.bytes && htmlArtifact.bytes.byteLength <= MAX_PREVIEW_HTML_BYTES) {
          previewHtml = new TextDecoder().decode(htmlArtifact.bytes);
        }
      } finally {
        htmlArtifact?.free?.();
      }
    }
  } catch {
    previewHtml = "";
  }

  return {
    format: "docx",
    contentBase64: bytesToBase64(docxBytes),
    previewText,
    previewHtml,
    byteLength: docxBytes.byteLength,
  };
}

/**
 * Creates a `globalThis.OPENDOC_COLLABORATION` host provider backed by Ugadocs
 * Cloudflare Workers (`/api/rooms/:roomId/*` and `/ws/rooms/:roomId`).
 */
export function createUgadocsCollaborationProvider({
  origin,
  authHeaders = {},
  roleHint = "",
  fetchImpl = globalThis.fetch?.bind(globalThis),
  identityTarget = hostIdentity,
} = {}) {
  const baseOrigin = String(origin || "").replace(/\/+$/, "");
  const cleanRole = VALID_ROLES.has(String(roleHint || "").toLowerCase())
    ? String(roleHint).toLowerCase()
    : "";

  function headersWith(extra = {}) {
    return { ...authHeaders, ...extra };
  }

  function identifyFromUser(user) {
    if (!user || typeof user.id !== "string" || !user.id.trim()) return;
    try {
      identityTarget?.identify?.({
        id: user.id.trim(),
        name: String(user.name || user.id).trim().slice(0, 128),
        ...(user.initials ? { initials: String(user.initials).trim().slice(0, 4) } : {}),
        ...(user.color && /^#[0-9a-fA-F]{6}$/.test(user.color) ? { color: user.color } : {}),
      });
    } catch {
      // Ignore once the mount's identity is fixed.
    }
  }

  return Object.freeze({
    roomUrl(rawRoom) {
      return buildCloudRoomWsUrl(baseOrigin, rawRoom);
    },

    async credentialsFor({ room } = {}) {
      const roomId = extractCloudRoomId(room);
      if (!roomId) return undefined;
      const body = cleanRole ? { role: cleanRole } : {};
      const resp = await fetchImpl(`${baseOrigin}/api/rooms/${encodeURIComponent(roomId)}/grant`, {
        method: "POST",
        headers: headersWith({ "Content-Type": "application/json" }),
        credentials: "include",
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = await resp.json();
      if (data?.user) identifyFromUser(data.user);
      return typeof data?.token === "string" && data.token ? { grant: data.token } : undefined;
    },

    async snapshotFor({ room, minimumRevision = 0 } = {}) {
      const roomId = extractCloudRoomId(room);
      if (!roomId) return { bytes: new Uint8Array(0), revision: Number(minimumRevision) || 0 };
      const resp = await fetchImpl(
        `${baseOrigin}/api/rooms/${encodeURIComponent(roomId)}/snapshot?min_revision=${Number(minimumRevision) || 0}`,
        { headers: headersWith(), credentials: "include" },
      );
      if (!resp.ok || resp.status === 204) {
        return { bytes: new Uint8Array(0), revision: Number(minimumRevision) || 0 };
      }
      const revHeader = resp.headers?.get?.("X-OpenDoc-Revision");
      const revision =
        revHeader !== null && revHeader !== undefined
          ? Number(revHeader)
          : Number(minimumRevision) || 0;
      const buf = await resp.arrayBuffer();
      return { bytes: new Uint8Array(buf), revision };
    },

    async publishSnapshot({ room, revision = 0, bytes } = {}) {
      const roomId = extractCloudRoomId(room);
      if (!roomId) return;
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
      if (u8.byteLength === 0) return;
      await fetchImpl(
        `${baseOrigin}/api/rooms/${encodeURIComponent(roomId)}/snapshot?revision=${Number(revision) || 0}`,
        {
          method: "PUT",
          headers: headersWith({ "Content-Type": "application/octet-stream" }),
          credentials: "include",
          body: u8,
        },
      );
    },

    async listVersions({ room, before = null, limit = 25, signal } = {}) {
      const roomId = extractCloudRoomId(room);
      if (!roomId) return { versions: [], more: false };
      const qs = new URLSearchParams();
      if (before) qs.set("before", String(before));
      qs.set("limit", String(limit));
      const resp = await fetchImpl(
        `${baseOrigin}/api/rooms/${encodeURIComponent(roomId)}/versions?${qs.toString()}`,
        { method: "GET", headers: headersWith(), credentials: "include", signal },
      );
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      return {
        versions: Array.isArray(data?.versions) ? data.versions : [],
        more: Boolean(data?.more),
      };
    },

    async saveVersion({ room, revision = 0, name = "", bytes } = {}) {
      const roomId = extractCloudRoomId(room);
      if (!roomId) throw new Error("HTTP 400");
      const resp = await fetchImpl(
        `${baseOrigin}/api/rooms/${encodeURIComponent(roomId)}/versions`,
        {
          method: "POST",
          headers: headersWith({ "Content-Type": "application/json" }),
          credentials: "include",
          body: JSON.stringify({
            revision: Number(revision) || 0,
            name: String(name || ""),
            snapshot_base64: bytesToBase64(bytes),
          }),
        },
      );
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      return { id: data?.version?.id || "" };
    },

    async versionBytes({ room, id, signal } = {}) {
      const roomId = extractCloudRoomId(room);
      const resp = await fetchImpl(
        `${baseOrigin}/api/rooms/${encodeURIComponent(roomId)}/versions/${encodeURIComponent(id)}`,
        { method: "GET", headers: headersWith(), credentials: "include", signal },
      );
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const revHeader = resp.headers?.get?.("X-OpenDoc-Revision");
      const buf = await resp.arrayBuffer();
      return {
        bytes: new Uint8Array(buf),
        revision: revHeader !== null && revHeader !== undefined ? Number(revHeader) : 0,
      };
    },
  });
}

/**
 * Parses an OpenAI-compatible Server-Sent Events stream into `chat.completion.chunk`
 * objects, invoking `onChunk` for each valid frame.
 */
export async function parseOpenAiSseStream(body, onChunk) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let chunks = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep = buffer.indexOf("\n\n");
      while (sep !== -1) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        for (const rawLine of block.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          try {
            const parsed = JSON.parse(data);
            onChunk?.(parsed);
            chunks += 1;
          } catch {
            // Skip malformed SSE data lines without aborting stream.
          }
        }
        sep = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock?.();
  }
  return chunks;
}

/**
 * Builds an OpenDoc AI Provider Contract v1 host callback backed by Ugadocs
 * `/api/ai/completions` (workspace or deployment Organisational AI, SSE streaming).
 */
export function createOrgAiProvider({
  workspaceId = "",
  authHeaders = {},
  endpoint = "/api/ai/completions",
  fetchImpl = globalThis.fetch?.bind(globalThis),
} = {}) {
  return async function ugadocsOrgAiProvider(request, { signal, onChunk, purpose = "chat" } = {}) {
    const wantsStream = Boolean(request?.stream && typeof onChunk === "function");
    const payload = {
      ...request,
      provider: "org",
      purpose,
      ...(workspaceId ? { workspaceId } : {}),
      stream: wantsStream,
    };
    const resp = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      credentials: "include",
      signal,
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const errJson = await resp.json().catch(() => null);
      return {
        error: errJson?.error ?? { message: `HTTP ${resp.status}` },
        status: resp.status,
      };
    }
    const ct = (resp.headers?.get?.("Content-Type") || "").toLowerCase();
    if (wantsStream && ct.includes("text/event-stream") && resp.body) {
      await parseOpenAiSseStream(resp.body, onChunk);
      return null;
    }
    return await resp.json();
  };
}

/** Installs `window.__ugadocsEditorApi` without adding lines to `main.js`. */
export function installUgadocsBridge(ed, { newBlankDocument, openBytes }) {
  const api = {
    newBlankDocument,
    openBytes,
    isLoaded: () => Boolean(ed.doc),
    isDirty: () => (typeof ed.documentIsDirty === "function" ? Boolean(ed.documentIsDirty()) : false),
    isCollabActive: () => {
      try {
        return Boolean(ed.doc && JSON.parse(ed.doc.collabState || "{}").joined);
      } catch {
        return false;
      }
    },
    // A save can finish after the next keystroke or after opening another file.
    captureSave: () => {
      const doc = ed.doc;
      const revision = ed.currentRevision;
      return () => {
        if (!doc || ed.doc !== doc || ed.currentRevision !== revision) return false;
        ed.markDocumentSaved();
        return true;
      };
    },
    markSaved: () => {
      try {
        ed.markDocumentSaved?.();
      } catch {
        // Ignore if no document is loaded.
      }
    },
    getTextContent: () => {
      try {
        if (ed.doc && typeof ed.doc.searchableText === "function") return ed.doc.searchableText();
      } catch {
        // Fall through to empty string if engine unavailable.
      }
      return "";
    },
    exportCloudPayload: () => exportCloudSnapshot(ed.doc),
    exportFormat: (formatKey, opts) => exportDocumentFormat(ed.doc, formatKey, opts),
    exportCollabSnapshot: () => {
      try {
        if (ed.doc && typeof ed.doc.collabSnapshot === "function") return ed.doc.collabSnapshot();
      } catch {
        // Fall through if document cannot produce a collab snapshot.
      }
      return null;
    },
    applyCloudRole: (role) => {
      const r = String(role || "").toLowerCase();
      if (r === "viewer" && typeof ed.setReviewMode === "function") {
        ed.setReviewMode("viewing", { restoreFocus: false });
      } else if ((r === "commenter" || r === "suggester") && typeof ed.setReviewMode === "function") {
        ed.setReviewMode("suggesting", { restoreFocus: false });
      }
    },
    identifyUser: (user) => {
      if (!user || typeof user.id !== "string" || !user.id.trim()) return false;
      try {
        const res = hostIdentity.identify({
          id: user.id.trim(),
          name: String(user.name || user.id).trim().slice(0, 128),
          ...(user.initials ? { initials: String(user.initials).trim().slice(0, 4) } : {}),
          ...(user.color && /^#[0-9a-fA-F]{6}$/.test(user.color) ? { color: user.color } : {}),
        });
        if (res?.ok && ed.doc) ed.applyActiveAuthorToDocument?.();
        return Boolean(res?.ok);
      } catch {
        return false;
      }
    },
    connectCloudRoom: ({ origin, authHeaders = {}, roleHint = "", user = null, roomId = "", revision } = {}) => {
      if (user) api.identifyUser(user);
      if (!globalThis.OPENDOC_COLLABORATION && origin) {
        globalThis.OPENDOC_COLLABORATION = createUgadocsCollaborationProvider({
          origin,
          authHeaders,
          roleHint,
        });
      }
      if (Number.isSafeInteger(revision) && revision >= 0) {
        globalThis.__ugadocsRoomRevision = revision;
      }
      const activeRoom = extractCloudRoomId(roomId);
      if (ed.doc && activeRoom && !api.isCollabActive() && typeof ed.startCollaboration === "function") {
        ed.startCollaboration();
        return true;
      }
      return false;
    },
    connectOrgAi: ({ workspaceId = "", authHeaders = {} } = {}) => {
      const session = ed.hostSession || globalThis.opendoc;
      if (!session || session.aiProvider) return false;
      session.aiProvider = createOrgAiProvider({ workspaceId, authHeaders });
      void pluginPlatform()?.then((platform) => platform?.refresh?.());
      return true;
    },
  };
  globalThis.__ugadocsEditorApi = api;
  globalThis.dispatchEvent?.(new CustomEvent("ugadocs:editor-ready"));
  return api;
}
