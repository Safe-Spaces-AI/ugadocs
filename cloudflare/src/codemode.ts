// SPDX-License-Identifier: Apache-2.0
// Cloudflare Code Mode implementation for Ugadocs MCP:
// 1. Compact TypeScript SDK surface (`codemode_search` / GET /api/v1/codemode/types)
// 2. Isolated, RBAC-enforced multi-step tool orchestration (`codemode_execute` / POST /api/v1/codemode/execute)

import { getAgentByName } from "agents";
import { runAiCompletion, type AiProviderId } from "./ai.ts";
import { hasScope, type AgentScope } from "./security.ts";
import { fileFranListFiles } from "./storage/filefran.ts";
import type { AuthPrincipal } from "./durable-objects/ugadocs-auth.ts";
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

/**
 * Execute a multi-step Code Mode workflow safely inside the Worker isolate
 * with zero eval/dynamic network egress, per-step RBAC scope verification,
 * and `$stepId.field` dataflow binding between steps.
 */
export async function executeCodeModePlan(
  env: Env,
  principal: AuthPrincipal,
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
    const ws = String(args.workspaceId || principal.workspaceId || defaultWorkspaceId);
    if (principal.workspaceId && ws !== principal.workspaceId) {
      const errMsg = `Workspace isolation denied: token is scoped to "${principal.workspaceId}".`;
      trace.push({ id: step.id, tool: step.tool, durationMs: Date.now() - started, ok: false, error: errMsg });
      return { ok: false, stepsExecuted: trace.length, outputs, finalOutput: null, trace };
    }

    try {
      const agent = await getAgentByName(env.OPENDOC_AGENT, ws);
      let result: unknown;

      switch (step.tool) {
        case "listDocuments":
          result = { documents: await agent.listDocuments(typeof args.tag === "string" ? args.tag : undefined) };
          break;
        case "createDocument":
          result = {
            document: await agent.createDocument({
              title: String(args.title || "Untitled Document"),
              content: typeof args.content === "string" ? args.content : "",
              publicRole: (args.publicRole as EmbedRole | undefined) ?? "editor",
              tags: Array.isArray(args.tags) ? (args.tags as string[]) : [],
              actor: `codemode:${principal.name}`,
            }),
          };
          break;
        case "getDocument":
          result = { document: await agent.getDocument(String(args.documentId || "")) };
          break;
        case "updateDocument":
          result = {
            document: await agent.updateDocument(String(args.documentId || ""), {
              title: typeof args.title === "string" ? args.title : undefined,
              content: typeof args.content === "string" ? args.content : undefined,
              appendContent: typeof args.appendContent === "string" ? args.appendContent : undefined,
              baseRevision: typeof args.baseRevision === "number" ? args.baseRevision : undefined,
              actor: `codemode:${principal.name}`,
            }),
          };
          break;
        case "listFields":
          result = { fields: await agent.listFields(String(args.documentId || "")) };
          break;
        case "upsertFields":
          result = await agent.upsertFields(
            String(args.documentId || ""),
            (args.fields as FieldDefinition[]) || [],
            `codemode:${principal.name}`,
          );
          break;
        case "fillFields":
          result = await agent.fillFields(
            String(args.documentId || ""),
            (args.values as Record<string, JsonValue>) || {},
            {
              format: (args.format as "markdown" | "html" | "text" | "opendoc-json" | undefined) ?? "markdown",
              actor: `codemode:${principal.name}`,
            },
          );
          break;
        case "addComment":
          result = {
            comment: await agent.addComment({
              documentId: String(args.documentId || ""),
              author: principal.name,
              body: String(args.body || ""),
              anchor: args.fieldKey || args.exact ? { fieldKey: args.fieldKey as string, exact: args.exact as string } : undefined,
            }),
          };
          break;
        case "listFiles":
          result = await fileFranListFiles(env, typeof args.query === "string" ? args.query : "");
          break;
        case "aiAssist": {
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
