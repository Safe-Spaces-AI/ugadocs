// SPDX-License-Identifier: Apache-2.0
// Ugadocs Remote MCP Server (Streamable HTTP) with RBAC and Cloudflare Code Mode.
//
// Every tool resolves the caller's role from D1 (workspace membership and the
// document's own row), exactly like the HTTP API. An MCP client with a scoped
// agent token cannot reach a workspace or document the token does not cover.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpHandler } from "agents/mcp";
import { z } from "zod";
import { isSafeHttpsEndpoint, resolveWorkspaceAiAccess, runAiCompletion, type AiProviderId } from "./ai.ts";
import { roleRank, type Principal } from "./auth/service.ts";
import { delegableRole, effectiveDocumentRole, resolveWorkspaceByName } from "./authorization.ts";
import { CODEMODE_TYPE_DEFS, executeCodeModePlan, type CodeModeStep } from "./codemode.ts";
import { D1Store } from "./db/d1.ts";
import { documentKeyring } from "./documents/envelope.ts";
import { DocumentsService } from "./documents/service.ts";
import { hasScope } from "./security.ts";
import { r2ListFiles } from "./storage/r2.ts";
import { DOCUMENT_TEMPLATES } from "./templates.ts";
import type { EmbedRole, FieldDefinition, FieldKind, JsonValue } from "./types.ts";

const FIELD_KIND_ENUM = z.enum([
  "plainText",
  "richText",
  "number",
  "date",
  "checkbox",
  "dropDownList",
  "comboBox",
  "email",
  "url",
  "signature",
  "picture",
]);

const ROLE_ENUM = z.enum(["viewer", "commenter", "suggester", "editor", "owner"]);

const AI_PROVIDER_ENUM = z.enum([
  "org",
  "gemini",
  "openai",
  "anthropic",
  "copilot",
  "self-hosted",
]);

function db(env: Env): D1Store {
  return new D1Store(env.UGADOCS_DB);
}

function documents(env: Env): DocumentsService {
  return new DocumentsService(db(env), env.UGADOCS_R2 ?? null, () => null, documentKeyring(env));
}

function jsonText(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

function denied(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

/** Resolves a document and the caller's role on it, or a refusal message. */
async function openDocument(
  env: Env,
  principal: Principal,
  documentId: string,
  requiredRole: EmbedRole,
): Promise<{ ok: true; doc: NonNullable<Awaited<ReturnType<DocumentsService["getDocument"]>>>; role: EmbedRole } | { ok: false; message: string }> {
  const store = db(env);
  const row = await store.getDocumentById(documentId);
  if (!row) return { ok: false, message: `Document "${documentId}" not found.` };
  const role = await effectiveDocumentRole(store, principal, row);
  if (!role) return { ok: false, message: `Document "${documentId}" not found.` };
  if (roleRank(role) < roleRank(requiredRole)) {
    return { ok: false, message: `Requires "${requiredRole}" on this document; the caller holds "${role}".` };
  }
  const doc = await documents(env).getDocument(documentId);
  if (!doc) return { ok: false, message: `Document "${documentId}" not found.` };
  return { ok: true, doc, role };
}

/**
 * Create a fresh per-request Ugadocs MCP server instance with RBAC & Code Mode.
 */
export function createUgadocsMcpServer(env: Env, origin: string, principal: Principal): McpServer {
  const server = new McpServer({
    name: "ugadocs-agentic-ecosystem",
    version: env.ECOSYSTEM_VERSION || "2.0.0",
  });

  // -------------------------------------------------------------------------
  // Cloudflare Code Mode Tools (minimal-token multi-step orchestration)
  // -------------------------------------------------------------------------

  server.tool(
    "codemode_search",
    "Return compact TypeScript SDK definitions for all Ugadocs tools so you can orchestrate multi-step workflows with codemode_execute in minimal tokens.",
    {},
    async () => ({
      content: [{ type: "text" as const, text: CODEMODE_TYPE_DEFS }],
    }),
  );

  server.tool(
    "codemode_execute",
    "Execute a multi-step Ugadocs tool pipeline in a single isolated round-trip with $stepId.field bindings, dryRun validation, and per-step RBAC enforcement.",
    {
      workspaceId: z.string().optional().describe("Default workspace identifier."),
      dryRun: z.boolean().optional().describe("Validate step IDs, tools, and RBAC scopes without mutating state."),
      steps: z
        .array(
          z.object({
            id: z.string().min(1).describe("Unique step identifier referenced by later steps as $id.path."),
            tool: z.enum([
              "listWorkspaces",
              "listDocuments",
              "createDocument",
              "getDocument",
              "updateDocument",
              "deleteDocument",
              "listVersions",
              "listFields",
              "extractFields",
              "upsertFields",
              "fillFields",
              "addComment",
              "listFiles",
              "aiAssist",
            ]),
            args: z.record(z.unknown()).optional(),
          }),
        )
        .min(1)
        .max(20),
    },
    async ({ workspaceId, dryRun, steps }) => {
      if (!hasScope(principal.scopes, "codemode:exec")) {
        return denied('RBAC denied: token lacks "codemode:exec" scope.');
      }
      try {
        const result = await executeCodeModePlan(
          env,
          principal,
          steps as CodeModeStep[],
          workspaceId || principal.workspaceId || "default",
          { dryRun: Boolean(dryRun) },
        );
        return jsonText(result);
      } catch (err) {
        return denied(err instanceof Error ? err.message : String(err));
      }
    },
  );

  // -------------------------------------------------------------------------
  // Workspace, Document, Field, Storage, AI & Embed Tools
  // -------------------------------------------------------------------------

  server.tool(
    "list_workspaces",
    "List the personal and team workspaces the caller can access, including Organisational AI status.",
    {},
    async () => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const rows =
        principal.kind === "user"
          ? await db(env).listWorkspacesForUser(principal.id)
          : (await db(env).listAllWorkspaces(200)).map((w) => ({ ...w, member_role: "owner" }));
      return jsonText({
        workspaces: rows.map((w) => ({
          id: w.id,
          name: w.name,
          slug: w.slug,
          kind: w.kind || "personal",
          role: w.member_role || "owner",
          orgAiConfigured: Boolean(w.org_ai_base_url),
        })),
      });
    },
  );

  server.tool(
    "delete_document",
    "Soft-delete a Ugadocs document (requires owner role on the document).",
    {
      documentId: z.string().min(1).describe("Document ID to delete."),
    },
    async ({ documentId }) => {
      if (!hasScope(principal.scopes, "documents:write")) return denied('RBAC denied: requires "documents:write".');
      const opened = await openDocument(env, principal, documentId, "owner");
      if (!opened.ok) return denied(opened.message);
      const { deleted } = await documents(env).deleteDocument(documentId, `mcp:${principal.name}`, principal.id);
      return jsonText({ deleted, documentId });
    },
  );

  server.tool(
    "list_versions",
    "List saved version snapshots for a Ugadocs document.",
    {
      documentId: z.string().min(1).describe("Document ID."),
    },
    async ({ documentId }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const opened = await openDocument(env, principal, documentId, "viewer");
      if (!opened.ok) return denied(opened.message);
      const versions = await db(env).listVersions(documentId);
      return jsonText({
        documentId,
        versions: versions.map((v) => ({
          id: v.id,
          revision: v.revision,
          name: v.name,
          sizeBytes: v.size_bytes,
          createdAt: v.created_at,
        })),
      });
    },
  );

  server.tool(
    "list_documents",
    "List all Ugadocs documents in a workspace with revision, room ID, tags, and field counts.",
    {
      workspaceId: z.string().optional().describe("Workspace identifier (defaults to 'default')."),
      tag: z.string().optional().describe("Optional tag filter."),
    },
    async ({ workspaceId, tag }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const gate = await resolveWorkspaceByName(db(env), principal, workspaceId || "default", "viewer");
      if (!gate.ok) return denied(gate.message);
      const docs = await documents(env).listDocuments(gate.context.workspaceId, tag, 0);
      return jsonText({
        workspaceId: gate.context.workspaceId,
        count: docs.length,
        documents: docs.map((d) => ({
          id: d.id,
          title: d.title,
          revision: d.revision,
          roomId: d.roomId,
          fieldCount: d.fields.length,
          tags: d.tags,
          updatedAt: d.updatedAt,
          editorUrl: `${origin}/editor.html?room=${encodeURIComponent(d.roomId)}&document=${encodeURIComponent(d.id)}`,
          readerUrl: `${origin}/reader.html?document=${encodeURIComponent(d.id)}`,
        })),
      });
    },
  );

  server.tool(
    "search_documents",
    "Search Ugadocs documents in a workspace across titles, tags, structured field keys/values, and content.",
    {
      query: z.string().min(1).describe("Case-insensitive search query."),
      workspaceId: z.string().optional().describe("Workspace identifier (defaults to 'default')."),
      tag: z.string().optional().describe("Optional tag filter."),
      limit: z.number().int().min(1).max(50).optional().describe("Maximum results to return (default 20)."),
    },
    async ({ query, workspaceId, tag, limit }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const gate = await resolveWorkspaceByName(db(env), principal, workspaceId || "default", "viewer");
      if (!gate.ok) return denied(gate.message);
      const needle = query.trim().toLowerCase();
      const maxResults = limit ?? 20;
      const docs = await documents(env).listDocuments(gate.context.workspaceId, tag, 0);
      const matches: Array<Record<string, unknown>> = [];

      for (const d of docs) {
        const matchedIn: string[] = [];
        let snippet = "";
        if (d.title.toLowerCase().includes(needle)) matchedIn.push("title");
        if (d.tags.some((t) => t.toLowerCase().includes(needle))) matchedIn.push("tags");
        if (
          d.fields.some(
            (f) =>
              f.key.toLowerCase().includes(needle) ||
              f.label.toLowerCase().includes(needle) ||
              String(f.value ?? "").toLowerCase().includes(needle),
          )
        ) {
          matchedIn.push("fields");
        }
        const contentLower = (d.content || "").toLowerCase();
        const idx = contentLower.indexOf(needle);
        if (idx >= 0) {
          matchedIn.push("content");
          const start = Math.max(0, idx - 60);
          const end = Math.min(d.content.length, idx + needle.length + 100);
          snippet = d.content.slice(start, end).replace(/\s+/g, " ").trim();
        }
        if (matchedIn.length > 0) {
          matches.push({
            id: d.id,
            title: d.title,
            revision: d.revision,
            tags: d.tags,
            matchedIn,
            snippet: snippet || d.content.slice(0, 140).replace(/\s+/g, " ").trim(),
            updatedAt: d.updatedAt,
            editorUrl: `${origin}/editor.html?room=${encodeURIComponent(d.roomId)}&document=${encodeURIComponent(d.id)}`,
            readerUrl: `${origin}/reader.html?document=${encodeURIComponent(d.id)}`,
          });
          if (matches.length >= maxResults) break;
        }
      }

      return jsonText({
        workspaceId: gate.context.workspaceId,
        query,
        count: matches.length,
        results: matches,
      });
    },
  );

  server.tool(
    "list_templates",
    "List curated institutional structured document templates (government memo, research note, meeting minutes, contract review).",
    {
      category: z.enum(["government", "research", "operations", "legal"]).optional().describe("Optional template category filter."),
    },
    async ({ category }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const items = category
        ? DOCUMENT_TEMPLATES.filter((t) => t.category === category)
        : DOCUMENT_TEMPLATES;
      return jsonText({
        count: items.length,
        templates: items,
      });
    },
  );

  server.tool(
    "create_document",
    "Create a new Ugadocs document with optional {{field}} template placeholders and structured field definitions.",
    {
      workspaceId: z.string().optional().describe("Workspace identifier (defaults to 'default')."),
      title: z.string().min(1).describe("Document title."),
      content: z.string().optional().describe("Initial Markdown/text content with {{field_key:type|default}} placeholders."),
      publicRole: ROLE_ENUM.optional().describe("Optional link-sharing role; omitted means restricted."),
      tags: z.array(z.string()).optional().describe("Optional tags."),
    },
    async ({ workspaceId, title, content, publicRole, tags }) => {
      if (!hasScope(principal.scopes, "documents:write")) return denied('RBAC denied: requires "documents:write".');
      const store = db(env);
      const gate = await resolveWorkspaceByName(store, principal, workspaceId || "default", "editor");
      if (!gate.ok) return denied(gate.message);
      if (publicRole) {
        const policy = await store.getWorkspacePolicy(gate.context.workspaceId);
        if (policy && !policy.allow_public_links) {
          return denied("Public links are disabled by workspace policy.");
        }
      }
      const doc = await documents(env).createDocument({
        workspaceId: gate.context.workspaceId,
        title,
        content: content ?? "",
        publicRole: (publicRole as EmbedRole | undefined) ?? null,
        tags: tags ?? [],
        createdBy: principal.id,
        actor: `mcp:${principal.name}`,
      });
      return jsonText({
        document: doc,
        editorUrl: `${origin}/editor.html?room=${encodeURIComponent(doc.roomId)}&document=${encodeURIComponent(doc.id)}`,
        apiUrl: `${origin}/api/v1/documents/${encodeURIComponent(doc.id)}`,
      });
    },
  );

  server.tool(
    "get_document",
    "Fetch a Ugadocs document's full content, revision, field schema, and current field values.",
    {
      documentId: z.string().min(1).describe("Document ID."),
      workspaceId: z.string().optional().describe("Workspace identifier (resolved from the document)."),
    },
    async ({ documentId }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const opened = await openDocument(env, principal, documentId, "viewer");
      if (!opened.ok) return denied(opened.message);
      return jsonText(opened.doc);
    },
  );

  server.tool(
    "update_document",
    "Update or append content to a Ugadocs document with optimistic concurrency (baseRevision).",
    {
      documentId: z.string().min(1),
      workspaceId: z.string().optional(),
      title: z.string().optional(),
      content: z.string().optional(),
      appendContent: z.string().optional(),
      baseRevision: z.number().int().optional(),
    },
    async ({ documentId, title, content, appendContent, baseRevision }) => {
      if (!hasScope(principal.scopes, "documents:write")) return denied('RBAC denied: requires "documents:write".');
      const opened = await openDocument(env, principal, documentId, "editor");
      if (!opened.ok) return denied(opened.message);
      const updated = await documents(env).updateDocument(
        documentId,
        { title, content, appendContent, baseRevision, actor: `mcp:${principal.name}` },
        { actorUserId: principal.id },
      );
      return jsonText(updated);
    },
  );

  server.tool(
    "list_fields",
    "List all structured fields / merge variables / content controls on a Ugadocs document.",
    {
      documentId: z.string().min(1),
      workspaceId: z.string().optional(),
    },
    async ({ documentId }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const opened = await openDocument(env, principal, documentId, "viewer");
      if (!opened.ok) return denied(opened.message);
      return jsonText({ documentId, count: opened.doc.fields.length, fields: opened.doc.fields });
    },
  );

  server.tool(
    "upsert_field",
    "Define or update a structured field schema on a Ugadocs document.",
    {
      documentId: z.string().min(1),
      workspaceId: z.string().optional(),
      key: z.string().min(1),
      label: z.string().min(1),
      kind: FIELD_KIND_ENUM,
      required: z.boolean().optional(),
      defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
      placeholder: z.string().optional(),
      options: z.array(z.object({ display: z.string(), value: z.string() })).optional(),
    },
    async ({ documentId, key, label, kind, required, defaultValue, placeholder, options }) => {
      if (!hasScope(principal.scopes, "documents:write")) return denied('RBAC denied: requires "documents:write".');
      const opened = await openDocument(env, principal, documentId, "editor");
      if (!opened.ok) return denied(opened.message);
      const def: FieldDefinition = { key, label, kind: kind as FieldKind, required, defaultValue, placeholder, options };
      const updated = await documents(env).upsertFields(documentId, [def], `mcp:${principal.name}`, principal.id);
      return jsonText({ documentId, revision: updated.revision, fields: updated.fields });
    },
  );

  server.tool(
    "fill_fields",
    "Validate and merge structured field values into a Ugadocs document.",
    {
      documentId: z.string().min(1),
      workspaceId: z.string().optional(),
      values: z.record(z.unknown()),
      format: z.enum(["markdown", "html", "text", "opendoc-json"]).optional(),
      persistValues: z.boolean().optional(),
    },
    async ({ documentId, values, format, persistValues }) => {
      if (!hasScope(principal.scopes, "fields:fill")) return denied('RBAC denied: requires "fields:fill".');
      const opened = await openDocument(env, principal, documentId, "editor");
      if (!opened.ok) return denied(opened.message);
      const result = await documents(env).fillFields(documentId, values as Record<string, JsonValue>, {
        format: format ?? "markdown",
        persistValues: persistValues ?? true,
        actor: `mcp:${principal.name}`,
        actorUserId: principal.id,
      });
      return jsonText(result);
    },
  );

  server.tool(
    "extract_fields",
    "Auto-discover {{field}} placeholders and optionally extract values from source text using AI.",
    {
      documentId: z.string().min(1),
      workspaceId: z.string().optional(),
      sourceText: z.string().optional(),
    },
    async ({ documentId, sourceText }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const opened = await openDocument(env, principal, documentId, "viewer");
      if (!opened.ok) return denied(opened.message);
      const result = await documents(env).extractFields(documentId);
      let aiSuggestions: string | undefined;
      if (sourceText && sourceText.trim() && hasScope(principal.scopes, "ai:invoke")) {
        const aiAccess = await resolveWorkspaceAiAccess(env, db(env), principal, {
          workspaceIdOrSlug: opened.doc.workspaceId,
          documentId,
          provider: "org",
        });
        if (aiAccess.ok && aiAccess.orgAi.baseUrl && isSafeHttpsEndpoint(aiAccess.orgAi.baseUrl)) {
          const completion = await runAiCompletion(aiAccess.orgAi, {
            purpose: "extract_fields",
            messages: [
              {
                role: "system",
                content:
                  "You extract structured JSON field values matching the requested field keys. Return ONLY a JSON object mapping field keys to extracted values.",
              },
              {
                role: "user",
                content: `Field keys: ${result.fields.map((f) => `${f.key} (${f.kind})`).join(", ")}\n\nSource text:\n${sourceText.slice(0, 20000)}`,
              },
            ],
          });
          aiSuggestions = completion.choices[0]?.message.content;
        }
      }
      return jsonText({ ...result, aiSuggestions });
    },
  );

  server.tool(
    "add_comment",
    "Add an anchored review comment to a Ugadocs document or field.",
    {
      documentId: z.string().min(1),
      workspaceId: z.string().optional(),
      author: z.string().optional(),
      body: z.string().min(1),
      fieldKey: z.string().optional(),
      exact: z.string().optional(),
    },
    async ({ documentId, author, body, fieldKey, exact }) => {
      if (!hasScope(principal.scopes, "documents:write")) return denied('RBAC denied: requires "documents:write".');
      const opened = await openDocument(env, principal, documentId, "commenter");
      if (!opened.ok) return denied(opened.message);
      const comment = await documents(env).addComment({
        documentId,
        author: author || principal.name,
        body,
        anchor: fieldKey || exact ? { fieldKey, exact } : undefined,
        authorUserId: principal.id,
      });
      return jsonText(comment);
    },
  );

  server.tool(
    "list_files",
    "List files owned by the authenticated user in the dedicated Ugadocs R2 bucket.",
    {
      query: z.string().optional().describe("Optional query string."),
    },
    async () => {
      if (!hasScope(principal.scopes, "files:read")) return denied('RBAC denied: requires "files:read".');
      return jsonText(await r2ListFiles(env, principal.id));
    },
  );

  server.tool(
    "ai_document_assist",
    "Run Ugadocs AI using Organisational AI or a Personal BYOK provider (OpenAI, Anthropic, Gemini, Copilot, Self-Hosted HTTPS).",
    {
      purpose: z.enum(["draft", "summarize", "proofread", "review", "translate", "extract_fields", "chat"]),
      instruction: z.string().min(1),
      documentText: z.string().optional(),
      provider: AI_PROVIDER_ENUM.optional(),
      model: z.string().optional(),
      apiKey: z.string().optional(),
      baseUrl: z.string().optional(),
      workspaceId: z.string().optional(),
      documentId: z.string().optional(),
    },
    async ({ purpose, instruction, documentText, provider, model, apiKey, baseUrl, workspaceId, documentId }) => {
      if (!hasScope(principal.scopes, "ai:invoke")) return denied('RBAC denied: requires "ai:invoke".');
      try {
        let resolvedWorkspace = workspaceId;
        if (documentId) {
          const opened = await openDocument(env, principal, documentId, "viewer");
          if (!opened.ok) return denied(opened.message);
          resolvedWorkspace = opened.doc.workspaceId;
        }
        const aiAccess = await resolveWorkspaceAiAccess(env, db(env), principal, {
          workspaceIdOrSlug: resolvedWorkspace,
          documentId,
          provider: provider as AiProviderId | undefined,
        });
        if (!aiAccess.ok) return denied(aiAccess.message);
        const completion = await runAiCompletion(aiAccess.orgAi, {
          purpose,
          provider: provider as AiProviderId | undefined,
          model,
          apiKey,
          baseUrl,
          messages: [
            {
              role: "system",
              content: `You are Ugadocs AI Assistant. Mode: ${purpose}. Preserve {{field}} placeholders when editing templates.`,
            },
            {
              role: "user",
              content: documentText ? `Instruction: ${instruction}\n\nDocument:\n${documentText}` : instruction,
            },
          ],
        });
        return jsonText({
          provider: completion.provider,
          model: completion.model,
          reply: completion.choices[0]?.message.content ?? "",
          usage: completion.usage,
        });
      } catch (err) {
        return denied(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "get_embed_snippet",
    "Generate ready-to-paste HTML and Ugadocs JS SDK snippets for embedding a document in any web app.",
    {
      documentId: z.string().min(1),
      workspaceId: z.string().optional(),
      role: ROLE_ENUM.optional(),
    },
    async ({ documentId, role }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const opened = await openDocument(env, principal, documentId, "viewer");
      if (!opened.ok) return denied(opened.message);
      const effectiveRole = delegableRole(role, opened.role);
      const editorUrl = `${origin}/editor.html?room=${encodeURIComponent(opened.doc.roomId)}&document=${encodeURIComponent(opened.doc.id)}&role=${encodeURIComponent(effectiveRole)}&aiTools=webmcp`;
      return jsonText({
        documentId: opened.doc.id,
        roomId: opened.doc.roomId,
        role: effectiveRole,
        editorUrl,
        iframeHtml: `<iframe src="${editorUrl}" style="width:100%;height:760px;border:1px solid #dadce0;border-radius:12px;" allow="clipboard-read; clipboard-write"></iframe>`,
        jsSdkSnippet: `import { UgadocsEcosystem } from "${origin}/sdk/ugadocs.mjs";\n\nconst ugadocs = new UgadocsEcosystem({ baseUrl: "${origin}", workspaceId: "${opened.doc.workspaceId}" });\nawait ugadocs.embed.mount(document.getElementById("editor"), {\n  documentId: "${opened.doc.id}",\n  role: "${effectiveRole}",\n});`,
      });
    },
  );

  return server;
}

export function handleMcpRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  principal: Principal,
): Promise<Response> {
  const origin = new URL(request.url).origin;
  const server = createUgadocsMcpServer(env, origin, principal);
  const handler = createMcpHandler(server, { route: "/mcp" });
  return handler(request, env, ctx);
}
