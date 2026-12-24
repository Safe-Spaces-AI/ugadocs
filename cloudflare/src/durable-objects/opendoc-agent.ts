// SPDX-License-Identifier: Apache-2.0

import { Agent, callable } from "agents";
import { hasOrgAiConfig, isSafeHttpsEndpoint, orgAiConfigFromEnv, runAiCompletion } from "../ai.ts";
import { inferFieldDefinitions, renderWithFields, validateFieldValues } from "../fields.ts";
import { randomId } from "../security.ts";
import type {
  AuditEvent,
  CommentRecord,
  DocAgentState,
  DocumentRecord,
  EmbedRole,
  FieldDefinition,
  JsonValue,
  WebhookRecord,
} from "../types.ts";

interface DocumentRow {
  [key: string]: SqlStorageValue;
  id: string;
  workspace_id: string;
  room_id: string;
  title: string;
  content: string;
  format: string;
  revision: number;
  public_role: string | null;
  tags_json: string;
  fields_json: string;
  metadata_json: string;
  created_at: string;
  updated_at: string;
}

interface CommentRow {
  [key: string]: SqlStorageValue;
  id: string;
  document_id: string;
  author: string;
  body: string;
  anchor_json: string | null;
  resolved: number;
  created_at: string;
}

interface AuditRow {
  [key: string]: SqlStorageValue;
  id: string;
  document_id: string | null;
  actor: string;
  action: string;
  detail_json: string;
  timestamp: string;
}

interface WebhookRow {
  [key: string]: SqlStorageValue;
  id: string;
  url: string;
  events_json: string;
  secret: string | null;
  active: number;
  created_at: string;
}

export class OpenDocAgent extends Agent<Env, DocAgentState> {
  initialState: DocAgentState = {
    workspaceId: "default",
    documentCount: 0,
    fieldCount: 0,
    lastActivityAt: null,
    activeConnections: 0,
  };

  onStart(): void {
    this.sql`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        room_id TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        format TEXT NOT NULL DEFAULT 'markdown',
        revision INTEGER NOT NULL DEFAULT 1,
        public_role TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        fields_json TEXT NOT NULL DEFAULT '[]',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        author TEXT NOT NULL,
        body TEXT NOT NULL,
        anchor_json TEXT,
        resolved INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        document_id TEXT,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        detail_json TEXT NOT NULL DEFAULT '{}',
        timestamp TEXT NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        events_json TEXT NOT NULL DEFAULT '["*"]',
        secret TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      )
    `;

    this.syncSummaryState();
  }

  private safeWorkspaceName(): string {
    try {
      return this.name || "default";
    } catch {
      return "default";
    }
  }

  private syncSummaryState(): void {
    const docs = this.sql<{ cnt: number }>`SELECT COUNT(*) AS cnt FROM documents`;
    const documentCount = Number(docs[0]?.cnt ?? 0);
    const fieldRows = this.sql<{ fields_json: string }>`SELECT fields_json FROM documents`;
    let fieldCount = 0;
    for (const row of fieldRows) {
      try {
        const arr = JSON.parse(row.fields_json) as unknown[];
        fieldCount += Array.isArray(arr) ? arr.length : 0;
      } catch {
        // ignore malformed row
      }
    }
    this.setState({
      workspaceId: this.safeWorkspaceName(),
      documentCount,
      fieldCount,
      lastActivityAt: new Date().toISOString(),
      activeConnections: Array.from(this.getConnections()).length,
    });
  }

  private rowToDocument(row: DocumentRow): DocumentRecord {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      roomId: row.room_id,
      title: row.title,
      content: row.content,
      format: (row.format as DocumentRecord["format"]) || "markdown",
      revision: Number(row.revision),
      publicRole: (row.public_role as EmbedRole | null) ?? null,
      tags: safeJsonParse<string[]>(row.tags_json, []),
      fields: safeJsonParse<FieldDefinition[]>(row.fields_json, []),
      metadata: safeJsonParse<Record<string, JsonValue>>(row.metadata_json, {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private recordAudit(
    actor: string,
    action: string,
    detail: Record<string, JsonValue>,
    documentId?: string,
  ): AuditEvent {
    const event: AuditEvent = {
      id: randomId("aud"),
      documentId,
      actor,
      action,
      detail,
      timestamp: new Date().toISOString(),
    };
    this.sql`
      INSERT INTO audit_events (id, document_id, actor, action, detail_json, timestamp)
      VALUES (${event.id}, ${event.documentId ?? null}, ${event.actor}, ${event.action}, ${JSON.stringify(event.detail)}, ${event.timestamp})
    `;
    return event;
  }

  @callable()
  async listDocuments(tag?: string): Promise<DocumentRecord[]> {
    const rows = this.sql<DocumentRow>`SELECT * FROM documents ORDER BY updated_at DESC`;
    const docs = rows.map((r) => this.rowToDocument(r));
    if (!tag) return docs;
    return docs.filter((d) => d.tags.includes(tag));
  }

  @callable()
  async getDocument(documentId: string): Promise<DocumentRecord | null> {
    const rows = this.sql<DocumentRow>`SELECT * FROM documents WHERE id = ${documentId} LIMIT 1`;
    if (rows.length === 0) return null;
    return this.rowToDocument(rows[0]);
  }

  @callable()
  async createDocument(input: {
    title: string;
    content?: string;
    format?: DocumentRecord["format"];
    publicRole?: EmbedRole | null;
    tags?: string[];
    fields?: FieldDefinition[];
    metadata?: Record<string, JsonValue>;
    actor?: string;
  }): Promise<DocumentRecord> {
    const now = new Date().toISOString();
    const id = randomId("doc");
    const roomId = randomId("room");
    const content = input.content ?? "";
    const fields = inferFieldDefinitions(content, input.fields ?? []);
    const doc: DocumentRecord = {
      id,
      workspaceId: this.safeWorkspaceName(),
      roomId,
      title: input.title.trim() || "Untitled Document",
      content,
      format: input.format ?? "markdown",
      revision: 1,
      publicRole: input.publicRole ?? "editor",
      tags: input.tags ?? [],
      fields,
      metadata: input.metadata ?? {},
      createdAt: now,
      updatedAt: now,
    };

    this.sql`
      INSERT INTO documents (
        id, workspace_id, room_id, title, content, format, revision,
        public_role, tags_json, fields_json, metadata_json, created_at, updated_at
      ) VALUES (
        ${doc.id}, ${doc.workspaceId}, ${doc.roomId}, ${doc.title}, ${doc.content},
        ${doc.format}, ${doc.revision}, ${doc.publicRole},
        ${JSON.stringify(doc.tags)}, ${JSON.stringify(doc.fields)}, ${JSON.stringify(doc.metadata)},
        ${doc.createdAt}, ${doc.updatedAt}
      )
    `;

    this.recordAudit(input.actor ?? "api", "document.created", { title: doc.title, fieldCount: fields.length }, doc.id);
    this.syncSummaryState();
    this.broadcast(JSON.stringify({ type: "document.created", document: doc }));
    return doc;
  }

  @callable()
  async updateDocument(
    documentId: string,
    patch: {
      title?: string;
      content?: string;
      appendContent?: string;
      publicRole?: EmbedRole | null;
      tags?: string[];
      metadata?: Record<string, JsonValue>;
      baseRevision?: number;
      actor?: string;
    },
  ): Promise<DocumentRecord> {
    const existing = await this.getDocument(documentId);
    if (!existing) {
      throw new Error(`Document ${documentId} not found.`);
    }
    if (patch.baseRevision !== undefined && patch.baseRevision !== existing.revision) {
      throw new Error(
        `Revision conflict: expected baseRevision ${existing.revision}, received ${patch.baseRevision}.`,
      );
    }

    const nextContent =
      patch.content !== undefined
        ? patch.content
        : patch.appendContent !== undefined
          ? `${existing.content}${existing.content.endsWith("\n") || !existing.content ? "" : "\n\n"}${patch.appendContent}`
          : existing.content;

    const nextFields = inferFieldDefinitions(nextContent, existing.fields);
    const updated: DocumentRecord = {
      ...existing,
      title: patch.title !== undefined ? patch.title.trim() || existing.title : existing.title,
      content: nextContent,
      publicRole: patch.publicRole !== undefined ? patch.publicRole : existing.publicRole,
      tags: patch.tags !== undefined ? patch.tags : existing.tags,
      fields: nextFields,
      metadata: patch.metadata !== undefined ? { ...existing.metadata, ...patch.metadata } : existing.metadata,
      revision: existing.revision + 1,
      updatedAt: new Date().toISOString(),
    };

    this.sql`
      UPDATE documents
      SET title = ${updated.title},
          content = ${updated.content},
          public_role = ${updated.publicRole},
          tags_json = ${JSON.stringify(updated.tags)},
          fields_json = ${JSON.stringify(updated.fields)},
          metadata_json = ${JSON.stringify(updated.metadata)},
          revision = ${updated.revision},
          updated_at = ${updated.updatedAt}
      WHERE id = ${documentId}
    `;

    this.recordAudit(patch.actor ?? "api", "document.updated", { revision: updated.revision }, documentId);
    this.syncSummaryState();
    this.broadcast(JSON.stringify({ type: "document.updated", document: updated }));
    return updated;
  }

  @callable()
  async deleteDocument(documentId: string, actor = "api"): Promise<{ deleted: boolean }> {
    const existing = await this.getDocument(documentId);
    if (!existing) return { deleted: false };
    this.sql`DELETE FROM documents WHERE id = ${documentId}`;
    this.sql`DELETE FROM comments WHERE document_id = ${documentId}`;
    this.recordAudit(actor, "document.deleted", { title: existing.title }, documentId);
    this.syncSummaryState();
    this.broadcast(JSON.stringify({ type: "document.deleted", documentId }));
    return { deleted: true };
  }

  @callable()
  async listFields(documentId: string): Promise<FieldDefinition[]> {
    const doc = await this.getDocument(documentId);
    if (!doc) throw new Error(`Document ${documentId} not found.`);
    return doc.fields;
  }

  @callable()
  async upsertFields(
    documentId: string,
    fields: FieldDefinition[],
    actor = "api",
  ): Promise<DocumentRecord> {
    const existing = await this.getDocument(documentId);
    if (!existing) throw new Error(`Document ${documentId} not found.`);

    const byKey = new Map(existing.fields.map((f) => [f.key, f]));
    for (const field of fields) {
      byKey.set(field.key, { ...(byKey.get(field.key) ?? {}), ...field });
    }
    const mergedFields = Array.from(byKey.values());
    const nextRevision = existing.revision + 1;
    const now = new Date().toISOString();

    this.sql`
      UPDATE documents
      SET fields_json = ${JSON.stringify(mergedFields)},
          revision = ${nextRevision},
          updated_at = ${now}
      WHERE id = ${documentId}
    `;

    this.recordAudit(actor, "fields.upserted", { keys: fields.map((f) => f.key), revision: nextRevision }, documentId);
    this.syncSummaryState();
    const updated = { ...existing, fields: mergedFields, revision: nextRevision, updatedAt: now };
    this.broadcast(JSON.stringify({ type: "fields.updated", documentId, fields: mergedFields }));
    return updated;
  }

  @callable()
  async fillFields(
    documentId: string,
    values: Record<string, JsonValue>,
    options: {
      format?: "markdown" | "html" | "text" | "opendoc-json";
      persistValues?: boolean;
      actor?: string;
    } = {},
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
      revision = doc.revision + 1;
      const now = new Date().toISOString();
      this.sql`
        UPDATE documents
        SET fields_json = ${JSON.stringify(updatedFields)},
            revision = ${revision},
            updated_at = ${now}
        WHERE id = ${documentId}
      `;
      this.recordAudit(
        options.actor ?? "api",
        "fields.filled",
        { keys: Object.keys(validation.resolved), valid: validation.valid, revision },
        documentId,
      );
      this.syncSummaryState();
      this.broadcast(JSON.stringify({ type: "fields.filled", documentId, values: validation.resolved, revision }));
    }

    const { rendered, unresolvedFields } = renderWithFields(
      doc.title,
      doc.content,
      doc.fields,
      validation.resolved,
      options.format ?? "markdown",
    );

    return {
      valid: validation.valid,
      errors: validation.errors,
      resolved: validation.resolved,
      rendered,
      unresolvedFields,
      revision,
    };
  }

  @callable()
  async extractFields(documentId: string, sourceText?: string): Promise<{
    fields: FieldDefinition[];
    aiSuggestions?: string;
  }> {
    const doc = await this.getDocument(documentId);
    if (!doc) throw new Error(`Document ${documentId} not found.`);

    const discovered = inferFieldDefinitions(doc.content, doc.fields);
    await this.upsertFields(documentId, discovered, "field-extractor");

    let aiSuggestions: string | undefined;
    if (sourceText && sourceText.trim() && hasOrgAiConfig(this.env)) {
      const completion = await runAiCompletion(orgAiConfigFromEnv(this.env), {
        purpose: "extract_fields",
        messages: [
          {
            role: "system",
            content:
              "You extract structured JSON field values matching the requested field keys. Return ONLY a JSON object mapping field keys to extracted values.",
          },
          {
            role: "user",
            content: `Field keys: ${discovered.map((f) => `${f.key} (${f.kind})`).join(", ")}\n\nSource text:\n${sourceText}`,
          },
        ],
      });
      aiSuggestions = completion.choices[0]?.message.content;
    }

    return { fields: discovered, aiSuggestions };
  }

  @callable()
  async listComments(documentId: string): Promise<CommentRecord[]> {
    const rows = this.sql<CommentRow>`
      SELECT * FROM comments WHERE document_id = ${documentId} ORDER BY created_at ASC
    `;
    return rows.map((r) => ({
      id: r.id,
      documentId: r.document_id,
      author: r.author,
      body: r.body,
      anchor: r.anchor_json ? safeJsonParse(r.anchor_json, undefined) : undefined,
      resolved: Boolean(r.resolved),
      createdAt: r.created_at,
    }));
  }

  @callable()
  async addComment(input: {
    documentId: string;
    author: string;
    body: string;
    anchor?: CommentRecord["anchor"];
  }): Promise<CommentRecord> {
    const comment: CommentRecord = {
      id: randomId("cmt"),
      documentId: input.documentId,
      author: input.author || "Agent",
      body: input.body,
      anchor: input.anchor,
      resolved: false,
      createdAt: new Date().toISOString(),
    };
    this.sql`
      INSERT INTO comments (id, document_id, author, body, anchor_json, resolved, created_at)
      VALUES (${comment.id}, ${comment.documentId}, ${comment.author}, ${comment.body}, ${comment.anchor ? JSON.stringify(comment.anchor) : null}, 0, ${comment.createdAt})
    `;
    this.recordAudit(comment.author, "comment.added", { commentId: comment.id }, comment.documentId);
    this.broadcast(JSON.stringify({ type: "comment.added", comment }));
    return comment;
  }

  @callable()
  async listAuditEvents(documentId?: string, limit = 50): Promise<AuditEvent[]> {
    const clamped = Math.max(1, Math.min(200, limit));
    const rows = documentId
      ? this.sql<AuditRow>`SELECT * FROM audit_events WHERE document_id = ${documentId} ORDER BY timestamp DESC LIMIT ${clamped}`
      : this.sql<AuditRow>`SELECT * FROM audit_events ORDER BY timestamp DESC LIMIT ${clamped}`;
    return rows.map((r) => ({
      id: r.id,
      documentId: r.document_id ?? undefined,
      actor: r.actor,
      action: r.action,
      detail: safeJsonParse<Record<string, JsonValue>>(r.detail_json, {}),
      timestamp: r.timestamp,
    }));
  }

  @callable()
  async registerWebhook(input: { url: string; events?: string[]; secret?: string }): Promise<WebhookRecord> {
    if (!isSafeHttpsEndpoint(input.url)) {
      throw new Error("Webhook URL must be a public HTTPS URL (SSRF private/loopback addresses are blocked).");
    }
    const parsed = new URL(input.url);
    const record: WebhookRecord = {
      id: randomId("whk"),
      url: parsed.toString(),
      events: input.events && input.events.length > 0 ? input.events : ["*"],
      secret: input.secret,
      active: true,
      createdAt: new Date().toISOString(),
    };
    this.sql`
      INSERT INTO webhooks (id, url, events_json, secret, active, created_at)
      VALUES (${record.id}, ${record.url}, ${JSON.stringify(record.events)}, ${record.secret ?? null}, 1, ${record.createdAt})
    `;
    this.recordAudit("api", "webhook.registered", { webhookId: record.id, events: record.events });
    return record;
  }

  @callable()
  async listWebhooks(): Promise<WebhookRecord[]> {
    const rows = this.sql<WebhookRow>`SELECT * FROM webhooks ORDER BY created_at DESC`;
    return rows.map((r) => ({
      id: r.id,
      url: r.url,
      events: safeJsonParse<string[]>(r.events_json, ["*"]),
      active: Boolean(r.active),
      createdAt: r.created_at,
    }));
  }

  // -------------------------------------------------------------------------
  // Migration support (Durable Object -> D1 + R2). Read-only; nothing deleted.
  // -------------------------------------------------------------------------

  /** Every row this workspace DO holds, for the one-time D1 migration/backfill. */
  async exportAll(): Promise<{
    documents: DocumentRow[];
    comments: CommentRow[];
    auditEvents: AuditRow[];
    webhooks: WebhookRow[];
    counts: Record<string, number>;
  }> {
    const documents = this.sql<DocumentRow>`SELECT * FROM documents ORDER BY created_at ASC`;
    const comments = this.sql<CommentRow>`SELECT * FROM comments ORDER BY created_at ASC`;
    const auditEvents = this.sql<AuditRow>`SELECT * FROM audit_events ORDER BY timestamp ASC LIMIT 5000`;
    const webhooks = this.sql<WebhookRow>`SELECT * FROM webhooks ORDER BY created_at ASC`;
    return {
      documents,
      comments,
      auditEvents,
      webhooks,
      counts: {
        documents: documents.length,
        comments: comments.length,
        auditEvents: auditEvents.length,
        webhooks: webhooks.length,
      },
    };
  }

  /** Fan a document event out to connected agent clients. Best effort. */
  async broadcastEvent(payload: string): Promise<void> {
    this.broadcast(payload);
  }
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
