// SPDX-License-Identifier: Apache-2.0
// Document service: D1 is authoritative for metadata, R2 for payloads.
//
// Every document body is an immutable R2 object per revision
// (`docs/<id>/content/r<revision>.<ext>`), so a write never overwrites the bytes a
// concurrent reader is using and a version record can always point at real bytes.
// D1 holds the row that names the current object, its size and its SHA-256.
//
// Cutover compatibility: when a document is not in D1 yet, the legacy workspace
// Durable Object is consulted once, its document is imported into D1 + R2
// (idempotently, `ON CONFLICT DO NOTHING`) and returned. Existing rooms keep their
// `room_id` across the import, so open editor links keep working.

import { D1Store, type DocumentRow, type VersionRow } from "../db/d1.ts";
import { randomId, sha256Hex, sha256HexBytes } from "../security.ts";
import { inferFieldDefinitions, renderWithFields, validateFieldValues } from "../fields.ts";
import type { DocumentRecord, EmbedRole, FieldDefinition, JsonValue } from "../types.ts";

export type DocumentFormat = DocumentRecord["format"];

const FORMAT_META: Record<DocumentFormat, { ext: string; contentType: string; binary?: boolean }> = {
  markdown: { ext: "md", contentType: "text/markdown; charset=utf-8" },
  text: { ext: "txt", contentType: "text/plain; charset=utf-8" },
  html: { ext: "html", contentType: "text/html; charset=utf-8" },
  "opendoc-json": { ext: "json", contentType: "application/json" },
  docx: {
    ext: "docx",
    contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    binary: true,
  },
};

export function isBinaryFormat(format: string): boolean {
  return Boolean(FORMAT_META[format as DocumentFormat]?.binary);
}

/** Strips active markup before storing optional reader HTML previews. */
export function sanitizePreviewHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<(iframe|object|embed|form|input|button|meta|link|base)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(iframe|object|embed|form|input|button|meta|link|base)[^>]*\/?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\b(href|src)\s*=\s*(["'])\s*(javascript|vbscript|data:text\/html)[^"']*\2/gi, '$1="#"')
    .slice(0, 96_000);
}

export function decodeBase64Bytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const MAX_CONTENT_BYTES = 16 * 1024 * 1024;

export interface LegacyDocumentStore {
  getDocument(documentId: string): Promise<DocumentRecord | null>;
  listDocuments(tag?: string): Promise<DocumentRecord[]>;
  listComments(documentId: string): Promise<unknown[]>;
  listAuditEvents(documentId?: string, limit?: number): Promise<unknown[]>;
}

export type LegacyAgentResolver = (workspaceId: string) => LegacyDocumentStore | null;

export interface DocumentView extends DocumentRecord {
  sizeBytes: number;
  checksum?: string | null;
  storage: "r2" | "legacy";
}

function formatMeta(format: string): { ext: string; contentType: string } {
  return FORMAT_META[(format as DocumentFormat) ?? "markdown"] ?? FORMAT_META.markdown;
}

export function contentKeyFor(documentId: string, revision: number, format: string): string {
  return `docs/${documentId}/content/r${revision}.${formatMeta(format).ext}`;
}

import { sealBody, openBody } from "./envelope.ts";

export class DocumentsService {
  constructor(
    private readonly store: D1Store,
    private readonly bucket: R2Bucket | null,
    private readonly legacyAgent: LegacyAgentResolver | null = null,
    private readonly keyring?: string,
  ) {}

  private async protect(workspace: string, objectKey: string, bytes: Uint8Array, wasProtected = false) {
    const policy = await this.store.getWorkspacePolicy(workspace);
    if (wasProtected || policy?.require_encryption || this.keyring !== undefined) {
      return sealBody(this.keyring, workspace, objectKey, bytes);
    }
    return {objectKey, bytes};
  }

  private async readBody(row: DocumentRow) {
    if (!row.r2_key) throw new Error("Missing object reference");
    const object = await this.requireBucket().get(row.r2_key);
    if (!object) throw new Error("Missing document body");
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (row.r2_key.startsWith("sealed/")) {
      return openBody(this.keyring, row.workspace_id, row.r2_key, bytes);
    }
    if ((await this.store.getWorkspacePolicy(row.workspace_id))?.require_encryption) {
      throw new Error("Protected workspace requires legacy object migration");
    }
    return bytes;
  }

  private requireBucket(): R2Bucket {
    if (!this.bucket) {
      throw new Error("Document storage is not configured (UGADOCS_R2).");
    }
    return this.bucket;
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  async getDocument(documentId: string, workspaceId?: string | null): Promise<DocumentView | null> {
    const row = await this.store.getDocumentById(documentId);
    if (row) return this.rowToView(row);
    return this.importFromLegacy(documentId, workspaceId);
  }

  /** Reads the exact stored bytes (binary `.docx` or UTF-8 text) without lossy UTF-8 re-encoding. */
  async getRawDocument(
    documentId: string,
    workspaceId?: string | null,
  ): Promise<{ bytes: Uint8Array; contentType: string; format: DocumentFormat; title: string; revision: number } | null> {
    let row = await this.store.getDocumentById(documentId);
    if (!row) {
      await this.importFromLegacy(documentId, workspaceId);
      row = await this.store.getDocumentById(documentId);
    }
    if (!row) return null;
    const format = (row.format as DocumentFormat) || "markdown";
    const meta = formatMeta(format);
    let bytes: Uint8Array = new Uint8Array(0);
    if (row.r2_key) {
      bytes = await this.readBody(row);
    } else if (this.legacyAgent) {
      if ((await this.store.getWorkspacePolicy(row.workspace_id))?.require_encryption) {
        throw new Error("Protected workspace requires legacy object migration");
      }
      const legacy = await this.legacyAgent(workspaceId || "default")?.getDocument(row.id);
      bytes = new TextEncoder().encode(legacy?.content ?? "");
    }
    return {
      bytes,
      contentType: row.content_type || meta.contentType,
      format,
      title: row.title,
      revision: Number(row.revision),
    };
  }

  async getDocumentRowByRoom(roomId: string): Promise<DocumentRow | null> {
    return this.store.getDocumentByRoom(roomId);
  }

  async listDocuments(workspaceId: string, tag?: string, contentLimit = 50): Promise<DocumentView[]> {
    let rows = await this.store.listDocuments(workspaceId, tag);
    if (rows.length === 0 && this.legacyAgent) {
      // First read after cutover for a workspace that has not been imported yet.
      await this.importWorkspace(workspaceId);
      rows = await this.store.listDocuments(workspaceId, tag);
    }
    return Promise.all(rows.map((row, index) => this.rowToView(row, index < contentLimit)));
  }

  private async rowToView(row: DocumentRow, includeContent = true): Promise<DocumentView> {
    const metadata = parseJson<Record<string, JsonValue>>(row.metadata_json, {});
    const format = (row.format as DocumentFormat) || "markdown";
    let content = "";
    if (includeContent) {
      if (isBinaryFormat(format)) {
        // Never decode binary ZIP/DOCX bytes as UTF-8 text; expose clean preview text for API/list/search.
        content = typeof metadata.previewText === "string" ? metadata.previewText : "";
      } else if (row.r2_key) {
        content = new TextDecoder().decode(await this.readBody(row));
      } else if (this.legacyAgent) {
        if ((await this.store.getWorkspacePolicy(row.workspace_id))?.require_encryption) {
          throw new Error("Protected workspace requires legacy object migration");
        }
        const legacy = await this.legacyAgent("default")?.getDocument(row.id);
        content = legacy?.content ?? "";
      }
    }
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      roomId: row.room_id,
      title: row.title,
      content,
      format,
      revision: Number(row.revision),
      publicRole: (row.public_role as EmbedRole | null) ?? null,
      tags: parseJson<string[]>(row.tags_json, []),
      fields: parseJson<FieldDefinition[]>(row.fields_json, []),
      metadata,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      sizeBytes: Number(row.size_bytes),
      checksum: row.checksum_sha256,
      storage: row.r2_key ? "r2" : "legacy",
    };
  }

  // -------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------

  async createDocument(input: {
    workspaceId: string;
    title: string;
    content?: string;
    contentBytes?: Uint8Array;
    previewText?: string;
    previewHtml?: string;
    format?: DocumentFormat;
    publicRole?: EmbedRole | null;
    tags?: string[];
    fields?: FieldDefinition[];
    metadata?: Record<string, JsonValue>;
    createdBy?: string | null;
    actor?: string;
  }): Promise<DocumentView> {
    const bucket = this.requireBucket();
    const format: DocumentFormat = input.format ?? (input.contentBytes ? "docx" : "markdown");
    const content = input.content ?? "";
    const bytes = input.contentBytes ?? new TextEncoder().encode(content);
    if (bytes.byteLength > MAX_CONTENT_BYTES) {
      throw new Error(`Document content exceeds ${MAX_CONTENT_BYTES} bytes.`);
    }
    const id = randomId("doc");
    const roomId = randomId("room");
    const revision = 1;
    const stored = await this.protect(input.workspaceId, contentKeyFor(id, revision, format), bytes);
    const key = stored.objectKey;
    const checksum = input.contentBytes ? await sha256HexBytes(bytes) : await sha256Hex(content);
    await bucket.put(key, stored.bytes, {
      httpMetadata: { contentType: formatMeta(format).contentType },
      customMetadata: { documentId: id, revision: String(revision), workspaceId: input.workspaceId },
    });
    const textForFields = input.contentBytes ? (input.previewText ?? content) : content;
    const fields = inferFieldDefinitions(textForFields, input.fields ?? []);
    const mergedMetadata: Record<string, JsonValue> = { ...(input.metadata ?? {}) };
    if (typeof input.previewText === "string") {
      mergedMetadata.previewText = input.previewText.slice(0, 32_000);
    }
    if (typeof input.previewHtml === "string" && input.previewHtml.trim()) {
      mergedMetadata.previewHtml = sanitizePreviewHtml(input.previewHtml);
    }
    let row: DocumentRow;
    try {
      row = await this.store.createDocument({
        id,
        workspaceId: input.workspaceId,
        roomId,
        title: input.title.trim().slice(0, 300) || "Untitled Document",
        format,
        revision,
        r2Key: key,
        contentType: formatMeta(format).contentType,
        sizeBytes: bytes.byteLength,
        publicRole: input.publicRole ?? null,
        tags: input.tags ?? [],
        fields,
        metadata: mergedMetadata,
        createdBy: input.createdBy ?? null,
        checksum,
      });
    } catch (err) {
      // The metadata write failed: remove the object this request just created so a
      // retry cannot leave an unreferenced payload behind.
      await bucket.delete(key).catch(() => undefined);
      throw err;
    }
    await this.store
      .recordAudit({
        workspaceId: row.workspace_id,
        documentId: row.id,
        actorUserId: input.createdBy ?? null,
        actorLabel: input.actor ?? "api",
        action: "document.created",
        detail: { title: row.title, format, bytes: bytes.byteLength },
      })
      .catch(() => undefined);
    return this.rowToView(row, false);
  }

  async updateDocument(
    documentId: string,
    patch: {
      title?: string;
      content?: string;
      contentBytes?: Uint8Array;
      previewText?: string;
      previewHtml?: string;
      format?: DocumentFormat;
      appendContent?: string;
      publicRole?: EmbedRole | null;
      tags?: string[];
      metadata?: Record<string, JsonValue>;
      fields?: FieldDefinition[];
      baseRevision?: number;
      actor?: string;
    },
    options: { workspaceId?: string | null; actorUserId?: string | null } = {},
  ): Promise<DocumentView> {
    const existing = await this.store.getDocumentById(documentId);
    if (!existing) {
      const imported = await this.importFromLegacy(documentId, options.workspaceId);
      if (!imported) throw new Error(`Document ${documentId} not found.`);
      return this.updateDocument(documentId, patch, options);
    }
    if (patch.baseRevision !== undefined && patch.baseRevision !== existing.revision) {
      throw new Error(
        `Revision conflict: expected baseRevision ${existing.revision}, received ${patch.baseRevision}.`,
      );
    }

    const bucket = this.requireBucket();
    const isBinaryWrite = patch.contentBytes !== undefined;
    const format: DocumentFormat =
      patch.format ?? (isBinaryWrite ? "docx" : ((existing.format as DocumentFormat) || "markdown"));
    const contentChanged = isBinaryWrite || patch.content !== undefined || patch.appendContent !== undefined;
    const nextRevision = existing.revision + (contentChanged ? 1 : 0);

    let nextKey = existing.r2_key;
    let sizeBytes = Number(existing.size_bytes);
    let checksum = existing.checksum_sha256;
    let textForFields = "";

    if (isBinaryWrite && patch.contentBytes) {
      const bytes = patch.contentBytes;
      if (bytes.byteLength > MAX_CONTENT_BYTES) {
        throw new Error(`Document content exceeds ${MAX_CONTENT_BYTES} bytes.`);
      }
      nextKey = contentKeyFor(documentId, nextRevision, format);
      checksum = await sha256HexBytes(bytes);
      sizeBytes = bytes.byteLength;
      const stored = await this.protect(existing.workspace_id, nextKey, bytes, existing.r2_key?.startsWith("sealed/"));
      nextKey = stored.objectKey;
      await bucket.put(nextKey, stored.bytes, {
        httpMetadata: { contentType: formatMeta(format).contentType },
        customMetadata: { documentId, revision: String(nextRevision), workspaceId: existing.workspace_id },
      });
      textForFields = patch.previewText ?? patch.content ?? "";
    } else if (contentChanged) {
      const currentText = existing.r2_key && !isBinaryFormat(existing.format)
        ? new TextDecoder().decode(await this.readBody(existing)) : "";
      const nextContent =
        patch.content !== undefined
          ? patch.content
          : patch.appendContent !== undefined
            ? `${currentText}${currentText.endsWith("\n") || !currentText ? "" : "\n\n"}${patch.appendContent}`
            : currentText;
      const bytes = new TextEncoder().encode(nextContent);
      if (bytes.byteLength > MAX_CONTENT_BYTES) {
        throw new Error(`Document content exceeds ${MAX_CONTENT_BYTES} bytes.`);
      }
      nextKey = contentKeyFor(documentId, nextRevision, format);
      checksum = await sha256Hex(nextContent);
      sizeBytes = bytes.byteLength;
      const stored = await this.protect(existing.workspace_id, nextKey, bytes, existing.r2_key?.startsWith("sealed/"));
      nextKey = stored.objectKey;
      await bucket.put(nextKey, stored.bytes, {
        httpMetadata: { contentType: formatMeta(format).contentType },
        customMetadata: { documentId, revision: String(nextRevision), workspaceId: existing.workspace_id },
      });
      textForFields = nextContent;
    }

    const nextFields = contentChanged
      ? inferFieldDefinitions(textForFields, patch.fields ?? parseJson<FieldDefinition[]>(existing.fields_json, []))
      : patch.fields ?? parseJson<FieldDefinition[]>(existing.fields_json, []);

    const hasMetadataPatch =
      Boolean(patch.metadata) || patch.previewText !== undefined || patch.previewHtml !== undefined;
    const nextMetadata: Record<string, JsonValue> | undefined = hasMetadataPatch
      ? {
          ...parseJson<Record<string, JsonValue>>(existing.metadata_json, {}),
          ...(patch.metadata ?? {}),
          ...(typeof patch.previewText === "string" ? { previewText: patch.previewText.slice(0, 32_000) } : {}),
          ...(typeof patch.previewHtml === "string" && patch.previewHtml.trim()
            ? { previewHtml: sanitizePreviewHtml(patch.previewHtml) }
            : {}),
        }
      : undefined;

    const updated = await this.store.updateDocument(documentId, {
      title: patch.title !== undefined ? patch.title.trim().slice(0, 300) || existing.title : existing.title,
      format,
      revision: nextRevision,
      r2Key: nextKey,
      contentType: formatMeta(format).contentType,
      sizeBytes,
      publicRole: patch.publicRole !== undefined ? patch.publicRole : undefined,
      tags: patch.tags,
      fields: nextFields,
      metadata: nextMetadata,
      checksum,
      expectedRevision: existing.revision,
    });
    if (!updated) {
      if (contentChanged && nextKey && nextKey !== existing.r2_key) {
        await bucket.delete(nextKey).catch(() => undefined);
      }
      throw new Error(`Revision conflict: document ${documentId} changed while writing.`);
    }
    if (contentChanged && existing.r2_key && existing.r2_key !== nextKey) {
      // The previous current-revision object is no longer referenced by the row.
      // Version records use their own keys, so deleting it cannot break history.
      await bucket.delete(existing.r2_key).catch(() => undefined);
    }
    await this.store
      .recordAudit({
        workspaceId: updated.workspace_id,
        documentId: updated.id,
        actorUserId: options.actorUserId ?? null,
        actorLabel: patch.actor ?? "api",
        action: "document.updated",
        detail: { revision: updated.revision, contentChanged },
      })
      .catch(() => undefined);
    return this.rowToView(updated, false);
  }

  async deleteDocument(documentId: string, actor = "api", actorUserId: string | null = null): Promise<{ deleted: boolean }> {
    const existing = await this.store.getDocumentById(documentId);
    if (!existing) return { deleted: false };
    // Soft delete: payload objects stay in R2 so a mistaken delete is recoverable by
    // an administrator; a purge tool is the only path that removes bytes.
    const deleted = await this.store.softDeleteDocument(documentId, actorUserId);
    if (deleted) {
      await this.store
        .recordAudit({
          workspaceId: existing.workspace_id,
          documentId,
          actorUserId,
          actorLabel: actor,
          action: "document.deleted",
          detail: { title: existing.title, revision: existing.revision },
        })
        .catch(() => undefined);
    }
    return { deleted };
  }

  // -------------------------------------------------------------------------
  // Fields
  // -------------------------------------------------------------------------

  async listFields(documentId: string, workspaceId?: string | null): Promise<FieldDefinition[]> {
    const doc = await this.getDocument(documentId, workspaceId);
    if (!doc) throw new Error(`Document ${documentId} not found.`);
    return doc.fields;
  }

  async upsertFields(documentId: string, fields: FieldDefinition[], actor = "api", actorUserId: string | null = null): Promise<DocumentView> {
    const doc = await this.getDocument(documentId);
    if (!doc) throw new Error(`Document ${documentId} not found.`);
    const byKey = new Map(doc.fields.map((f) => [f.key, f]));
    for (const field of fields) byKey.set(field.key, { ...(byKey.get(field.key) ?? {}), ...field });
    const merged = Array.from(byKey.values());
    const updated = await this.store.updateDocument(documentId, {
      fields: merged,
      revision: doc.revision + 1,
      expectedRevision: doc.revision,
    });
    if (!updated) throw new Error(`Revision conflict: document ${documentId} changed while writing fields.`);
    await this.store
      .recordAudit({
        workspaceId: updated.workspace_id,
        documentId,
        actorUserId,
        actorLabel: actor,
        action: "fields.upserted",
        detail: { keys: fields.map((f) => f.key), revision: updated.revision },
      })
      .catch(() => undefined);
    return this.rowToView(updated, false);
  }

  async fillFields(
    documentId: string,
    values: Record<string, JsonValue>,
    options: { format?: DocumentFormat; persistValues?: boolean; actor?: string; actorUserId?: string | null } = {},
  ): Promise<{
    valid: boolean;
    errors: Array<{ key: string; code: string; message: string }>;
    resolved: Record<string, string | number | boolean>;
    rendered: string;
    unresolvedFields: string[];
    revision: number;
  }> {
    const doc = await this.getDocument(documentId);
    if (!doc) throw new Error(`Document ${documentId} not found.`);
    const validation = validateFieldValues(doc.fields, values);
    let revision = doc.revision;
    if (options.persistValues !== false) {
      const updatedFields = doc.fields.map((f) =>
        Object.prototype.hasOwnProperty.call(validation.resolved, f.key)
          ? { ...f, value: validation.resolved[f.key] }
          : f,
      );
      const updated = await this.store.updateDocument(documentId, {
        fields: updatedFields,
        revision: doc.revision + 1,
        expectedRevision: doc.revision,
      });
      if (updated) revision = updated.revision;
      await this.store
        .recordAudit({
          workspaceId: doc.workspaceId,
          documentId,
          actorUserId: options.actorUserId ?? null,
          actorLabel: options.actor ?? "api",
          action: "fields.filled",
          detail: { keys: Object.keys(validation.resolved), valid: validation.valid, revision },
        })
        .catch(() => undefined);
    }
    const renderFormat = options.format && options.format !== "docx" ? options.format : "markdown";
    const { rendered, unresolvedFields } = renderWithFields(
      doc.title,
      doc.content,
      doc.fields,
      validation.resolved,
      renderFormat,
    );
    return { ...validation, rendered, unresolvedFields, revision };
  }

  async extractFields(documentId: string, workspaceId?: string | null): Promise<{ fields: FieldDefinition[] }> {
    const doc = await this.getDocument(documentId, workspaceId);
    if (!doc) throw new Error(`Document ${documentId} not found.`);
    const discovered = inferFieldDefinitions(doc.content, doc.fields);
    if (discovered.length !== doc.fields.length) {
      const updated = await this.store.updateDocument(documentId, {
        fields: discovered,
        revision: doc.revision + 1,
        expectedRevision: doc.revision,
      });
      if (updated) {
        await this.store
          .recordAudit({
            workspaceId: doc.workspaceId,
            documentId,
            actorLabel: "field-extractor",
            action: "fields.extracted",
            detail: { count: discovered.length },
          })
          .catch(() => undefined);
      }
    }
    return { fields: discovered };
  }

  // -------------------------------------------------------------------------
  // Comments and audit
  // -------------------------------------------------------------------------

  async listComments(documentId: string): Promise<Array<Record<string, unknown>>> {
    const rows = await this.store.listComments(documentId);
    return rows.map((r) => ({
      id: r.id,
      documentId: r.document_id,
      author: r.author_label,
      body: r.body,
      anchor: r.anchor_json ? parseJson(r.anchor_json, undefined) : undefined,
      resolved: Boolean(r.resolved),
      createdAt: r.created_at,
    }));
  }

  async addComment(input: {
    documentId: string;
    author: string;
    body: string;
    anchor?: unknown;
    authorUserId?: string | null;
  }): Promise<Record<string, unknown>> {
    const doc = await this.store.getDocumentById(input.documentId);
    if (!doc) throw new Error(`Document ${input.documentId} not found.`);
    const row = await this.store.addComment({
      documentId: input.documentId,
      authorUserId: input.authorUserId ?? null,
      authorLabel: input.author,
      body: input.body,
      anchor: input.anchor,
    });
    await this.store
      .recordAudit({
        workspaceId: doc.workspace_id,
        documentId: doc.id,
        actorUserId: input.authorUserId ?? null,
        actorLabel: input.author,
        action: "comment.added",
        detail: { commentId: row.id },
      })
      .catch(() => undefined);
    return {
      id: row.id,
      documentId: row.document_id,
      author: row.author_label,
      body: row.body,
      anchor: row.anchor_json ? parseJson(row.anchor_json, undefined) : undefined,
      resolved: false,
      createdAt: row.created_at,
    };
  }

  async listAuditEvents(documentId?: string | null, limit = 50): Promise<Array<Record<string, unknown>>> {
    const rows = await this.store.listAudit(documentId, limit);
    return rows.map((r) => ({
      id: r.id,
      documentId: r.document_id ?? undefined,
      actor: r.actor_label,
      action: r.action,
      detail: parseJson<Record<string, JsonValue>>(r.detail_json, {}),
      timestamp: r.created_at,
    }));
  }

  // -------------------------------------------------------------------------
  // Versions (metadata in D1; bytes in R2, written by the room DO)
  // -------------------------------------------------------------------------

  async listVersions(documentId: string, limit = 25): Promise<VersionRow[]> {
    return this.store.listVersions(documentId, limit);
  }

  async saveVersionMetadata(input: {
    documentId: string;
    id: string;
    revision: number;
    name: string;
    authorUserId: string | null;
    r2Key: string;
    sizeBytes: number;
    r2Etag?: string | null;
    checksum?: string | null;
  }): Promise<VersionRow> {
    return this.store.createVersion(input);
  }

  /**
   * Resolves a workspace slug (or id) to the D1 row id. The legacy DO names its
   * workspace "default"; D1 stores generated ids, so imports must translate.
   */
  private async resolveWorkspaceId(nameOrId: string): Promise<string> {
    const existing = (await this.store.getWorkspaceById(nameOrId)) ?? (await this.store.getWorkspaceBySlug(nameOrId));
    if (existing) return existing.id;
    if (nameOrId === "default") {
      const users = await this.store.listUsers(50);
      const owner = users.find((u) => u.platform_role === "superadmin" || u.platform_role === "admin") ?? users[0];
      if (owner) {
        const created = await this.store.createWorkspace({
          name: "Default Workspace",
          slug: "default",
          ownerUserId: owner.id,
        });
        return created.id;
      }
    }
    throw new Error(`Workspace "${nameOrId}" does not exist; create it before importing documents.`);
  }

  // -------------------------------------------------------------------------
  // Legacy import
  // -------------------------------------------------------------------------

  private legacyWorkspaceFor(row: DocumentRow): string {
    return row.workspace_id || "default";
  }

  /** Imports one legacy document into D1 + R2. Returns null when it does not exist. */
  private async importFromLegacy(documentId: string, workspaceId?: string | null): Promise<DocumentView | null> {
    if (!this.legacyAgent || !this.bucket) return null;
    const candidates = [workspaceId, "default"].filter(Boolean) as string[];
    for (const ws of candidates) {
      const legacy = this.legacyAgent(ws);
      const doc = await legacy?.getDocument(documentId);
      if (!doc) continue;
      await this.importDocumentRecord(doc, await this.resolveWorkspaceId(ws));
      const row = await this.store.getDocumentById(documentId);
      return row ? this.rowToView(row) : null;
    }
    return null;
  }

  /** Imports every document of a legacy workspace (bounded). */
  async importWorkspace(workspaceId: string): Promise<{ imported: number; skipped: number }> {
    if (!this.legacyAgent || !this.bucket) return { imported: 0, skipped: 0 };
    const legacy = this.legacyAgent(workspaceId);
    if (!legacy) return { imported: 0, skipped: 0 };
    const resolvedWorkspaceId = await this.resolveWorkspaceId(workspaceId);
    const docs = await legacy.listDocuments();
    let imported = 0;
    let skipped = 0;
    for (const doc of docs) {
      const existed = await this.store.getDocumentById(doc.id, true);
      if (existed) {
        skipped += 1;
        continue;
      }
      await this.importDocumentRecord(doc, resolvedWorkspaceId);
      imported += 1;
    }
    return { imported, skipped };
  }

  /**
   * Public import entry used by the admin migration endpoint. Accepts either a raw
   * Durable Object SQL row (snake_case) or a typed DocumentRecord. Idempotent.
   */
  async importLegacyDocument(workspaceId: string, raw: Record<string, unknown>): Promise<boolean> {
    if (!this.bucket) return false;
    const id = String(raw.id ?? "");
    if (!id) return false;
    if (await this.store.getDocumentById(id, true)) return false;
    const rawFormat = String(raw.format ?? "markdown");
    const format: DocumentFormat = (["markdown", "text", "html", "opendoc-json"] as string[]).includes(rawFormat)
      ? (rawFormat as DocumentFormat)
      : "markdown";
    const record: DocumentRecord = {
      id,
      workspaceId: String(raw.workspace_id ?? raw.workspaceId ?? workspaceId),
      roomId: String(raw.room_id ?? raw.roomId ?? "") || randomId("room"),
      title: String(raw.title ?? "Untitled Document"),
      content: String(raw.content ?? ""),
      format,
      revision: Number(raw.revision ?? 1),
      publicRole: ((raw.public_role ?? raw.publicRole ?? null) as EmbedRole | null),
      tags: parseJson<string[]>(typeof raw.tags_json === "string" ? raw.tags_json : JSON.stringify(raw.tags ?? []), []),
      fields: parseJson<FieldDefinition[]>(
        typeof raw.fields_json === "string" ? raw.fields_json : JSON.stringify(raw.fields ?? []),
        [],
      ),
      metadata: parseJson<Record<string, JsonValue>>(
        typeof raw.metadata_json === "string" ? raw.metadata_json : JSON.stringify(raw.metadata ?? {}),
        {},
      ),
      createdAt: String(raw.created_at ?? raw.createdAt ?? new Date().toISOString()),
      updatedAt: String(raw.updated_at ?? raw.updatedAt ?? new Date().toISOString()),
    };
    await this.importDocumentRecord(record, await this.resolveWorkspaceId(workspaceId));
    return true;
  }

  private async importDocumentRecord(doc: DocumentRecord, workspaceId: string): Promise<void> {
    const bucket = this.requireBucket();
    const format = (doc.format as DocumentFormat) || "markdown";
    const revision = Number(doc.revision) || 1;
    const bytes = new TextEncoder().encode(doc.content ?? "");
    const stored = await this.protect(workspaceId, contentKeyFor(doc.id, revision, format), bytes);
    const key = stored.objectKey;
    const checksum = await sha256Hex(doc.content ?? "");
    await bucket.put(key, stored.bytes, {
      httpMetadata: { contentType: formatMeta(format).contentType },
      customMetadata: { documentId: doc.id, revision: String(revision), workspaceId },
    });
    await this.store.importDocument({
      id: doc.id,
      workspace_id: workspaceId,
      room_id: doc.roomId,
      title: doc.title,
      format,
      revision,
      r2_key: key,
      content_type: formatMeta(format).contentType,
      size_bytes: bytes.byteLength,
      public_role: doc.publicRole ?? null,
      tags_json: JSON.stringify(doc.tags ?? []),
      fields_json: JSON.stringify(doc.fields ?? []),
      metadata_json: JSON.stringify(doc.metadata ?? {}),
      created_by: null,
      created_at: doc.createdAt,
      updated_at: doc.updatedAt,
      checksum_sha256: checksum,
      deleted_at: null,
      deleted_by: null,
      metadata_revision: 0,
    });
    // Comments and audit events follow their document; both are idempotent.
    const comments = await this.legacyAgent?.(workspaceId)?.listComments(doc.id).catch(() => []);
    for (const comment of comments ?? []) {
      const c = comment as Record<string, unknown>;
      if (typeof c.id !== "string") continue;
      await this.store
        .importComment({
          id: c.id,
          document_id: doc.id,
          author_user_id: null,
          author_label: String(c.author ?? "Collaborator"),
          body: String(c.body ?? ""),
          anchor_json: c.anchor ? JSON.stringify(c.anchor) : null,
          resolved: c.resolved ? 1 : 0,
          created_at: String(c.createdAt ?? new Date().toISOString()),
          updated_at: null,
        })
        .catch(() => false);
    }
    const events = await this.legacyAgent?.(workspaceId)?.listAuditEvents(doc.id, 200).catch(() => []);
    for (const event of events ?? []) {
      const e = event as Record<string, unknown>;
      if (typeof e.id !== "string") continue;
      await this.store
        .importAudit({
          id: e.id,
          workspace_id: workspaceId,
          document_id: doc.id,
          actor_user_id: null,
          actor_label: String(e.actor ?? "api"),
          action: String(e.action ?? "document.event"),
          detail_json: JSON.stringify(e.detail ?? {}),
          created_at: String(e.timestamp ?? new Date().toISOString()),
          ip: null,
          user_agent: null,
          request_id: null,
        })
        .catch(() => false);
    }
  }
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
