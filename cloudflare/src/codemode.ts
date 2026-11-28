// SPDX-License-Identifier: Apache-2.0
// Cloudflare Code Mode implementation for Ugadocs MCP:
// 1. Compact TypeScript SDK surface (`codemode_search` / GET /api/v1/codemode/types)
// 2. Isolated, RBAC-enforced multi-step tool orchestration (`codemode_execute` / POST /api/v1/codemode/execute)
//
// Every step resolves its own authority from D1: the workspace gate for workspace
// tools and the document's row for document tools. A token scoped to one workspace
// cannot address another, and a viewer cannot update.

import { runAiCompletion, type AiProviderId } from "./ai.ts";
import { roleRank, type Principal } from "./auth/service.ts";
import { effectiveDocumentRole, resolveWorkspaceByName } from "./authorization.ts";
import { D1Store } from "./db/d1.ts";
import { DocumentsService } from "./documents/service.ts";
import { hasScope, type AgentScope } from "./security.ts";
import { r2ListFiles } from "./storage/r2.ts";
import type { EmbedRole, FieldDefinition, JsonValue } from "./types.ts";

import { CODEMODE_TYPE_DEFS } from "./codemode-types.ts";
export { CODEMODE_TYPE_DEFS };

export interface CodeModeStep {
  id: string;
  tool:
    | "listDocuments"
    | "createDocument"
    | "getDocument"
    | "updateDocument"
    | "listFields"
    | "upsertFields"
    | "fillFields"
    | "addComment"
    | "listFiles"
    | "aiAssist";
  args?: Record<string, unknown>;
}

export interface CodeModeExecutionResult {
  ok: boolean;
  stepsExecuted: number;
  outputs: Record<string, unknown>;
  finalOutput: unknown;
  trace: Array<{ id: string; tool: string; durationMs: number; ok: boolean; error?: string }>;
}

const TOOL_SCOPE: Record<CodeModeStep["tool"], AgentScope> = {
  listDocuments: "documents:read",
  createDocument: "documents:write",
  getDocument: "documents:read",
  updateDocument: "documents:write",
  listFields: "documents:read",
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
  listFields: "viewer",
  upsertFields: "editor",
  fillFields: "editor",
  addComment: "commenter",
};

const MAX_STEPS = 20;

function resolveRef(value: unknown, outputs: Record<string, unknown>): unknown {
  if (typeof value === "string" && value.startsWith("$")) {
    const path = value.slice(1).split(".");
    let cur: unknown = outputs;
    for (const seg of path) {
      if (cur && typeof cur === "object" && seg in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[seg];
      } else {
        return value;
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
  return new DocumentsService(store(env), env.UGADOCS_R2 ?? null, () => null);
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
): Promise<CodeModeExecutionResult> {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error("Code Mode requires at least 1 step.");
  }
  if (steps.length > MAX_STEPS) {
    throw new Error(`Code Mode allows at most ${MAX_STEPS} steps per execution.`);
  }

  const outputs: Record<string, unknown> = {};
  const trace: CodeModeExecutionResult["trace"] = [];
  let finalOutput: unknown = null;

  for (const step of steps) {
    const started = Date.now();
    const requiredScope = TOOL_SCOPE[step.tool];
    if (!requiredScope) {
      throw new Error(`Unknown Code Mode tool: ${String(step.tool)}`);
    }
    if (!hasScope(principal.scopes, requiredScope)) {
      const errMsg = `RBAC denied: tool "${step.tool}" requires scope "${requiredScope}".`;
      trace.push({ id: step.id, tool: step.tool, durationMs: Date.now() - started, ok: false, error: errMsg });
      return { ok: false, stepsExecuted: trace.length, outputs, finalOutput: null, trace };
    }

    const args = (resolveRef(step.args ?? {}, outputs) as Record<string, unknown>) || {};
    const requestedWs = String(args.workspaceId || principal.workspaceId || defaultWorkspaceId);

    try {
      const db = store(env);
      const service = documents(env);
      let result: unknown;

      const documentId = String(args.documentId || "");
      const requiredDocRole = DOCUMENT_ROLE[step.tool];
      if (requiredDocRole && documentId) {
        const docView = await service.getDocument(documentId);
        const row = docView ? await db.getDocumentById(documentId) : null;
        if (!docView || !row) throw new Error(`Document "${documentId}" not found.`);
        const role = await effectiveDocumentRole(db, principal, row);
        if (!role) throw new Error(`Document "${documentId}" not found.`);
        if (roleRank(role) < roleRank(requiredDocRole)) {
          throw new Error(`Requires "${requiredDocRole}" on this document; the caller holds "${role}".`);
        }
      }

      switch (step.tool) {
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
          result = {
            document: await service.createDocument({
              workspaceId: gate.context.workspaceId,
              title: String(args.title || "Untitled Document"),
              content: typeof args.content === "string" ? args.content : "",
              publicRole: (args.publicRole as EmbedRole | undefined) ?? null,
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
        case "listFields": {
          const doc = await service.getDocument(documentId);
          if (!doc) throw new Error(`Document "${documentId}" not found.`);
          result = { fields: doc.fields };
          break;
        }
        case "upsertFields":
          result = await service.upsertFields(
            documentId,
            (args.fields as FieldDefinition[]) || [],
            `codemode:${principal.name}`,
            principal.id,
          );
          break;
        case "fillFields":
          result = await service.fillFields(documentId, (args.values as Record<string, JsonValue>) || {}, {
            format: (args.format as "markdown" | "html" | "text" | "opendoc-json" | undefined) ?? "markdown",
            actor: `codemode:${principal.name}`,
            actorUserId: principal.id,
          });
          break;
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
          if (!env.AI) throw new Error("Workers AI is not configured for this deployment.");
          const completion = await runAiCompletion(env.AI, env.AI_DEFAULT_MODEL, {
            purpose: String(args.purpose || "chat"),
            provider: args.provider as AiProviderId | undefined,
            model: typeof args.model === "string" ? args.model : undefined,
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
      return { ok: false, stepsExecuted: trace.length, outputs, finalOutput, trace };
    }
  }

  return { ok: true, stepsExecuted: trace.length, outputs, finalOutput, trace };
}
