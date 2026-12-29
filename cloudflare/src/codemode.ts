// SPDX-License-Identifier: Apache-2.0
// Cloudflare Code Mode implementation for Ugadocs MCP:
// 1. Compact TypeScript SDK surface (`codemode_search` / GET /api/v1/codemode/types)
// 2. Isolated, RBAC-enforced multi-step tool orchestration (`codemode_execute` / POST /api/v1/codemode/execute)
//
// Every step resolves its own authority from D1: the workspace gate for workspace
// tools and the document's row for document tools. A token scoped to one workspace
// cannot address another, and a viewer cannot update.

import { resolveWorkspaceAiAccess, runAiCompletion, type AiProviderId } from "./ai.ts";
import { roleRank, type Principal } from "./auth/service.ts";
import { effectiveDocumentRole, resolveWorkspaceByName } from "./authorization.ts";
import { D1Store } from "./db/d1.ts";
import { documentKeyring } from "./documents/envelope.ts";
import { DocumentsService } from "./documents/service.ts";
import { hasScope, type AgentScope } from "./security.ts";
import { r2ListFiles } from "./storage/r2.ts";
import type { EmbedRole, FieldDefinition, JsonValue } from "./types.ts";

import { CODEMODE_TYPE_DEFS } from "./codemode-types.ts";
export { CODEMODE_TYPE_DEFS };

export interface CodeModeStep {
  id: string;
  tool:
    | "listWorkspaces"
    | "listDocuments"
    | "createDocument"
    | "getDocument"
    | "updateDocument"
    | "deleteDocument"
    | "listVersions"
    | "listFields"
    | "extractFields"
    | "upsertFields"
    | "fillFields"
    | "addComment"
    | "listFiles"
    | "aiAssist";
  args?: Record<string, unknown>;
}

export interface CodeModeExecutionResult {
  ok: boolean;
  dryRun?: boolean;
  stepsExecuted: number;
  outputs: Record<string, unknown>;
  finalOutput: unknown;
  trace: Array<{ id: string; tool: string; durationMs: number; ok: boolean; error?: string }>;
}

const TOOL_SCOPE: Record<CodeModeStep["tool"], AgentScope> = {
  listWorkspaces: "documents:read",
  listDocuments: "documents:read",
  createDocument: "documents:write",
  getDocument: "documents:read",
  updateDocument: "documents:write",
  deleteDocument: "documents:write",
  listVersions: "documents:read",
  listFields: "documents:read",
  extractFields: "documents:read",
  upsertFields: "documents:write",
  fillFields: "fields:fill",
  addComment: "documents:write",
  listFiles: "files:read",
  aiAssist: "ai:invoke",
};

/** Document role a tool needs on the document it names. */
const DOCUMENT_ROLE: Partial<Record<CodeModeStep["tool"], EmbedRole>> = {
  getDocument: "viewer",
  updateDocument: "editor",
  deleteDocument: "owner",
  listVersions: "viewer",
  listFields: "viewer",
  extractFields: "viewer",
  upsertFields: "editor",
  fillFields: "editor",
  addComment: "commenter",
};

const MAX_STEPS = 20;

function resolveRef(value: unknown, outputs: Record<string, unknown>): unknown {
  if (typeof value === "string" && value.startsWith("$") && value.length > 1) {
    const path = value.slice(1).split(".");
    let cur: unknown = outputs;
    for (const seg of path) {
      if (Array.isArray(cur) && /^\d+$/.test(seg)) {
        const idx = Number(seg);
        if (idx >= 0 && idx < cur.length) {
          cur = cur[idx];
          continue;
        }
        throw new Error(`Unresolved Code Mode reference "${value}": index ${idx} out of bounds.`);
      }
      if (cur && typeof cur === "object" && seg in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[seg];
      } else {
        throw new Error(`Unresolved Code Mode reference "${value}" at segment "${seg}".`);
      }
    }
    return cur;
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveRef(item, outputs));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = resolveRef(v, outputs);
    }
    return out;
  }
  return value;
}

function store(env: Env): D1Store {
  return new D1Store(env.UGADOCS_DB);
}

function documents(env: Env): DocumentsService {
  return new DocumentsService(store(env), env.UGADOCS_R2 ?? null, () => null, documentKeyring(env));
}

/**
 * Execute a multi-step Code Mode workflow safely inside the Worker isolate
 * with zero eval/dynamic network egress, per-step RBAC scope verification,
 * and `$stepId.field` dataflow binding between steps.
 */
export async function executeCodeModePlan(
  env: Env,
  principal: Principal,
  steps: CodeModeStep[],
  defaultWorkspaceId = "default",
  options: { dryRun?: boolean } = {},
): Promise<CodeModeExecutionResult> {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error("Code Mode requires at least 1 step.");
  }
  if (steps.length > MAX_STEPS) {
    throw new Error(`Code Mode allows at most ${MAX_STEPS} steps per execution.`);
  }

  // Up-front validation: reject duplicate step IDs and unknown tools before any mutation.
  const seenIds = new Set<string>();
  for (const step of steps) {
    if (!step.id || !step.id.trim()) {
      throw new Error("Every Code Mode step requires a non-empty `id`.");
    }
    if (seenIds.has(step.id)) {
      throw new Error(`Duplicate Code Mode step id "${step.id}".`);
    }
    seenIds.add(step.id);
    if (!TOOL_SCOPE[step.tool]) {
      throw new Error(`Unknown Code Mode tool: ${String(step.tool)}`);
    }
  }

  const dryRun = options.dryRun === true;
  const outputs: Record<string, unknown> = {};
  const trace: CodeModeExecutionResult["trace"] = [];
  let finalOutput: unknown = null;

  for (const step of steps) {
    const started = Date.now();
    const requiredScope = TOOL_SCOPE[step.tool];
    if (!hasScope(principal.scopes, requiredScope)) {
      const errMsg = `RBAC denied: tool "${step.tool}" requires scope "${requiredScope}".`;
      trace.push({ id: step.id, tool: step.tool, durationMs: Date.now() - started, ok: false, error: errMsg });
      return { ok: false, dryRun, stepsExecuted: trace.length, outputs, finalOutput: null, trace };
    }

    let args: Record<string, unknown>;
    try {
      args = dryRun
        ? ((step.args ?? {}) as Record<string, unknown>)
        : ((resolveRef(step.args ?? {}, outputs) as Record<string, unknown>) || {});
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      trace.push({ id: step.id, tool: step.tool, durationMs: Date.now() - started, ok: false, error: errMsg });
      return { ok: false, dryRun, stepsExecuted: trace.length, outputs, finalOutput, trace };
    }

    if (dryRun) {
      trace.push({ id: step.id, tool: step.tool, durationMs: Date.now() - started, ok: true });
      continue;
    }

    const requestedWs = String(args.workspaceId || principal.workspaceId || defaultWorkspaceId);

    try {
      const db = store(env);
      const service = documents(env);
      let result: unknown;

      const documentId = String(args.documentId || "");
      const requiredDocRole = DOCUMENT_ROLE[step.tool];
      if (requiredDocRole) {
        if (!documentId) throw new Error(`Tool "${step.tool}" requires "documentId".`);
        const row = await db.getDocumentById(documentId);
        if (!row) throw new Error(`Document "${documentId}" not found.`);
        const role = await effectiveDocumentRole(db, principal, row);
        if (!role) throw new Error(`Document "${documentId}" not found.`);
        if (roleRank(role) < roleRank(requiredDocRole)) {
          throw new Error(`Requires "${requiredDocRole}" on this document; the caller holds "${role}".`);
        }
      }

      switch (step.tool) {
        case "listWorkspaces": {
          const rows =
            principal.kind === "user"
              ? await db.listWorkspacesForUser(principal.id)
              : (await db.listAllWorkspaces(200)).map((w) => ({ ...w, member_role: "owner" }));
          result = {
            workspaces: rows.map((w) => ({
              id: w.id,
              name: w.name,
              slug: w.slug,
              kind: w.kind || "personal",
              role: w.member_role || "owner",
              orgAiConfigured: Boolean(w.org_ai_base_url),
            })),
          };
          break;
        }
        case "listDocuments": {
          const gate = await resolveWorkspaceByName(db, principal, requestedWs, "viewer");
          if (!gate.ok) throw new Error(gate.message);
          const docs = await service.listDocuments(gate.context.workspaceId, typeof args.tag === "string" ? args.tag : undefined, 0);
          result = { workspaceId: gate.context.workspaceId, documents: docs };
          break;
        }
        case "createDocument": {
          const gate = await resolveWorkspaceByName(db, principal, requestedWs, "editor");
          if (!gate.ok) throw new Error(gate.message);
          const publicRole = (args.publicRole as EmbedRole | undefined) ?? null;
          if (publicRole) {
            const policy = await db.getWorkspacePolicy(gate.context.workspaceId);
            if (policy && !policy.allow_public_links) {
              throw new Error("Public links are disabled by workspace policy.");
            }
          }
          result = {
            document: await service.createDocument({
              workspaceId: gate.context.workspaceId,
              title: String(args.title || "Untitled Document"),
              content: typeof args.content === "string" ? args.content : "",
              publicRole,
              tags: Array.isArray(args.tags) ? (args.tags as string[]) : [],
              createdBy: principal.id,
              actor: `codemode:${principal.name}`,
            }),
          };
          break;
        }
        case "getDocument":
          result = { document: await service.getDocument(documentId) };
          break;
        case "updateDocument":
          result = {
            document: await service.updateDocument(
              documentId,
              {
                title: typeof args.title === "string" ? args.title : undefined,
                content: typeof args.content === "string" ? args.content : undefined,
                appendContent: typeof args.appendContent === "string" ? args.appendContent : undefined,
                baseRevision: typeof args.baseRevision === "number" ? args.baseRevision : undefined,
                actor: `codemode:${principal.name}`,
              },
              { actorUserId: principal.id },
            ),
          };
          break;
        case "deleteDocument":
          result = await service.deleteDocument(documentId, `codemode:${principal.name}`, principal.id);
          break;
        case "listVersions": {
          const versions = await db.listVersions(documentId);
          result = {
            versions: versions.map((v) => ({
              id: v.id,
              revision: v.revision,
              name: v.name,
              sizeBytes: v.size_bytes,
              createdAt: v.created_at,
            })),
          };
          break;
        }
        case "listFields": {
          const doc = await service.getDocument(documentId);
          if (!doc) throw new Error(`Document "${documentId}" not found.`);
          result = { fields: doc.fields };
          break;
        }
        case "extractFields":
          result = await service.extractFields(documentId);
          break;
        case "upsertFields":
          result = await service.upsertFields(
            documentId,
            (args.fields as FieldDefinition[]) || [],
            `codemode:${principal.name}`,
            principal.id,
          );
          break;
        case "fillFields": {
          const fmt = args.format === "ugadocs-json" ? "opendoc-json" : args.format;
          result = await service.fillFields(documentId, (args.values as Record<string, JsonValue>) || {}, {
            format: (fmt as "markdown" | "html" | "text" | "opendoc-json" | undefined) ?? "markdown",
            actor: `codemode:${principal.name}`,
            actorUserId: principal.id,
          });
          break;
        }
        case "addComment":
          result = {
            comment: await service.addComment({
              documentId,
              author: principal.name,
              body: String(args.body || ""),
              anchor: args.fieldKey || args.exact ? { fieldKey: args.fieldKey as string, exact: args.exact as string } : undefined,
              authorUserId: principal.id,
            }),
          };
          break;
        case "listFiles":
          result = await r2ListFiles(env, principal.id);
          break;
        case "aiAssist": {
          let aiWorkspace = requestedWs;
          const aiDocId = typeof args.documentId === "string" && args.documentId ? args.documentId : undefined;
          if (aiDocId) {
            const row = await db.getDocumentById(aiDocId);
            if (!row) throw new Error(`Document "${aiDocId}" not found.`);
            const role = await effectiveDocumentRole(db, principal, row);
            if (!role) throw new Error(`Document "${aiDocId}" not found.`);
            aiWorkspace = row.workspace_id;
          }
          const aiAccess = await resolveWorkspaceAiAccess(env, db, principal, {
            workspaceIdOrSlug: aiWorkspace,
            documentId: aiDocId,
            provider: args.provider as AiProviderId | undefined,
          });
          if (!aiAccess.ok) {
            throw new Error(aiAccess.message);
          }
          const completion = await runAiCompletion(aiAccess.orgAi, {
            purpose: String(args.purpose || "chat"),
            provider: args.provider as AiProviderId | undefined,
            model: typeof args.model === "string" ? args.model : undefined,
            apiKey: typeof args.apiKey === "string" ? args.apiKey : undefined,
            baseUrl: typeof args.baseUrl === "string" ? args.baseUrl : undefined,
            messages: [
              { role: "system", content: "You are Ugadocs AI Assistant executing inside Code Mode." },
              {
                role: "user",
                content: args.documentText
                  ? `${String(args.instruction || "")}\n\nDocument:\n${String(args.documentText)}`
                  : String(args.instruction || ""),
              },
            ],
          });
          result = {
            provider: completion.provider,
            model: completion.model,
            reply: completion.choices[0]?.message.content ?? "",
          };
          break;
        }
      }

      outputs[step.id] = result;
      finalOutput = result;
      trace.push({ id: step.id, tool: step.tool, durationMs: Date.now() - started, ok: true });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      trace.push({ id: step.id, tool: step.tool, durationMs: Date.now() - started, ok: false, error: errMsg });
      return { ok: false, dryRun, stepsExecuted: trace.length, outputs, finalOutput, trace };
    }
  }

  return { ok: true, dryRun, stepsExecuted: trace.length, outputs, finalOutput, trace };
}
