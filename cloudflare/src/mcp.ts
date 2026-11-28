// SPDX-License-Identifier: Apache-2.0
// Ugadocs Remote MCP Server (Streamable HTTP) with RBAC and Cloudflare Code Mode.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getAgentByName } from "agents";
import { createMcpHandler } from "agents/mcp";
import { z } from "zod";
import { runAiCompletion, type AiProviderId } from "./ai.ts";
import { CODEMODE_TYPE_DEFS, executeCodeModePlan, type CodeModeStep } from "./codemode.ts";
import type { AuthPrincipal } from "./durable-objects/ugadocs-auth.ts";
import { hasScope } from "./security.ts";
import { fileFranListFiles } from "./storage/filefran.ts";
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
  "workers-ai",
  "gemini",
  "openai",
  "anthropic",
  "copilot",
  "self-hosted",
  "sovereign-builtin",
]);

function getWorkspaceAgent(env: Env, workspaceId = "default") {
  return getAgentByName(env.OPENDOC_AGENT, workspaceId || "default");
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

/**
 * Create a fresh per-request Ugadocs MCP server instance with RBAC & Code Mode.
 */
export function createUgadocsMcpServer(env: Env, origin: string, principal: AuthPrincipal): McpServer {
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
    "Execute a multi-step Ugadocs tool pipeline in a single isolated round-trip with $stepId.field bindings and per-step RBAC enforcement.",
    {
      workspaceId: z.string().optional().describe("Default workspace identifier."),
      steps: z
        .array(
          z.object({
            id: z.string().min(1).describe("Step identifier referenced by later steps as $id.path."),
            tool: z.enum([
              "listDocuments",
              "createDocument",
              "getDocument",
              "updateDocument",
              "listFields",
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
    async ({ workspaceId, steps }) => {
      if (!hasScope(principal.scopes, "codemode:exec")) {
        return denied('RBAC denied: token lacks "codemode:exec" scope.');
      }
      const result = await executeCodeModePlan(
        env,
        principal,
        steps as CodeModeStep[],
        workspaceId || principal.workspaceId || "default",
      );
      return jsonText(result);
    },
  );

  // -------------------------------------------------------------------------
  // Standard Document, Field, Storage, AI & Embed Tools
  // -------------------------------------------------------------------------

  server.tool(
    "list_documents",
    "List all Ugadocs documents in a workspace with revision, room ID, tags, and field counts.",
    {
      workspaceId: z.string().optional().describe("Workspace identifier (defaults to 'default')."),
      tag: z.string().optional().describe("Optional tag filter."),
    },
    async ({ workspaceId, tag }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const ws = workspaceId || principal.workspaceId || "default";
      if (principal.workspaceId && ws !== principal.workspaceId) return denied("Workspace isolation denied.");
      const agent = await getWorkspaceAgent(env, ws);
      const docs = await agent.listDocuments(tag);
      return jsonText({
        workspaceId: ws,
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
        })),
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
      publicRole: ROLE_ENUM.optional().describe("Default embed/collaboration role."),
      tags: z.array(z.string()).optional().describe("Optional tags."),
    },
    async ({ workspaceId, title, content, publicRole, tags }) => {
      if (!hasScope(principal.scopes, "documents:write")) return denied('RBAC denied: requires "documents:write".');
      const ws = workspaceId || principal.workspaceId || "default";
      if (principal.workspaceId && ws !== principal.workspaceId) return denied("Workspace isolation denied.");
      const agent = await getWorkspaceAgent(env, ws);
      const doc = await agent.createDocument({
        title,
        content: content ?? "",
        publicRole: (publicRole as EmbedRole | undefined) ?? "editor",
        tags: tags ?? [],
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
      workspaceId: z.string().optional().describe("Workspace identifier."),
    },
    async ({ documentId, workspaceId }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const ws = workspaceId || principal.workspaceId || "default";
      const agent = await getWorkspaceAgent(env, ws);
      const doc = await agent.getDocument(documentId);
      if (!doc) return denied(`Document "${documentId}" not found.`);
      return jsonText(doc);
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
    async ({ documentId, workspaceId, title, content, appendContent, baseRevision }) => {
      if (!hasScope(principal.scopes, "documents:write")) return denied('RBAC denied: requires "documents:write".');
      const ws = workspaceId || principal.workspaceId || "default";
      const agent = await getWorkspaceAgent(env, ws);
      const updated = await agent.updateDocument(documentId, {
        title,
        content,
        appendContent,
        baseRevision,
        actor: `mcp:${principal.name}`,
      });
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
    async ({ documentId, workspaceId }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const agent = await getWorkspaceAgent(env, workspaceId || principal.workspaceId || "default");
      const fields = await agent.listFields(documentId);
      return jsonText({ documentId, count: fields.length, fields });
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
    async ({ documentId, workspaceId, key, label, kind, required, defaultValue, placeholder, options }) => {
      if (!hasScope(principal.scopes, "documents:write")) return denied('RBAC denied: requires "documents:write".');
      const agent = await getWorkspaceAgent(env, workspaceId || principal.workspaceId || "default");
      const def: FieldDefinition = { key, label, kind: kind as FieldKind, required, defaultValue, placeholder, options };
      const updated = await agent.upsertFields(documentId, [def], `mcp:${principal.name}`);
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
    async ({ documentId, workspaceId, values, format, persistValues }) => {
      if (!hasScope(principal.scopes, "fields:fill")) return denied('RBAC denied: requires "fields:fill".');
      const agent = await getWorkspaceAgent(env, workspaceId || principal.workspaceId || "default");
      const result = await agent.fillFields(documentId, values as Record<string, JsonValue>, {
        format: format ?? "markdown",
        persistValues: persistValues ?? true,
        actor: `mcp:${principal.name}`,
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
    async ({ documentId, workspaceId, sourceText }) => {
      if (!hasScope(principal.scopes, "documents:read")) return denied('RBAC denied: requires "documents:read".');
      const agent = await getWorkspaceAgent(env, workspaceId || principal.workspaceId || "default");
      return jsonText(await agent.extractFields(documentId, sourceText));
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
    async ({ documentId, workspaceId, author, body, fieldKey, exact }) => {
      if (!hasScope(principal.scopes, "documents:write")) return denied('RBAC denied: requires "documents:write".');
      const agent = await getWorkspaceAgent(env, workspaceId || principal.workspaceId || "default");
      const comment = await agent.addComment({
        documentId,
        author: author || principal.name,
        body,
        anchor: fieldKey || exact ? { fieldKey, exact } : undefined,
      });
      return jsonText(comment);
    },
  );

  server.tool(
    "list_files",
    "List files stored in Ugadocs main FileFran storage (proxied server-side).",
    {
      query: z.string().optional().describe("Optional query string."),
    },
    async ({ query }) => {
      if (!hasScope(principal.scopes, "files:read")) return denied('RBAC denied: requires "files:read".');
      return jsonText(await fileFranListFiles(env, query || ""));
    },
  );

  server.tool(
    "ai_document_assist",
    "Run Ugadocs AI (Cloudflare Workers AI, BYOK Gemini/OpenAI/Claude/Copilot/Self-Hosted, or Sovereign Built-in).",
    {
      purpose: z.enum(["draft", "summarize", "proofread", "review", "translate", "extract_fields", "chat"]),
      instruction: z.string().min(1),
      documentText: z.string().optional(),
      provider: AI_PROVIDER_ENUM.optional(),
      model: z.string().optional(),
    },
    async ({ purpose, instruction, documentText, provider, model }) => {
      if (!hasScope(principal.scopes, "ai:invoke")) return denied('RBAC denied: requires "ai:invoke".');
      const completion = await runAiCompletion(env.AI, env.AI_DEFAULT_MODEL, {
        purpose,
        provider: provider as AiProviderId | undefined,
        model,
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
    async ({ documentId, workspaceId, role }) => {
      const ws = workspaceId || principal.workspaceId || "default";
      const agent = await getWorkspaceAgent(env, ws);
      const doc = await agent.getDocument(documentId);
      if (!doc) return denied(`Document "${documentId}" not found.`);
      const effectiveRole = role ?? doc.publicRole ?? "editor";
      const editorUrl = `${origin}/editor.html?room=${encodeURIComponent(doc.roomId)}&document=${encodeURIComponent(doc.id)}&role=${encodeURIComponent(effectiveRole)}&aiTools=webmcp`;
      return jsonText({
        documentId: doc.id,
        roomId: doc.roomId,
        role: effectiveRole,
        editorUrl,
        iframeHtml: `<iframe src="${editorUrl}" style="width:100%;height:760px;border:1px solid #dadce0;border-radius:12px;" allow="clipboard-read; clipboard-write"></iframe>`,
        jsSdkSnippet: `import { UgadocsEcosystem } from "${origin}/sdk/ugadocs.mjs";\n\nconst ugadocs = new UgadocsEcosystem({ baseUrl: "${origin}", workspaceId: "${doc.workspaceId}" });\nawait ugadocs.embed.mount(document.getElementById("editor"), {\n  documentId: "${doc.id}",\n  role: "${effectiveRole}",\n});`,
      });
    },
  );

  return server;
}

export function handleMcpRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  principal: AuthPrincipal,
): Promise<Response> {
  const origin = new URL(request.url).origin;
  const server = createUgadocsMcpServer(env, origin, principal);
  const handler = createMcpHandler(server, { route: "/mcp" });
  return handler(request, env, ctx);
}
