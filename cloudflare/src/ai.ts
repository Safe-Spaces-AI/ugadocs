// SPDX-License-Identifier: Apache-2.0
// Ugadocs AI Engine:
// Accepts ONLY Organisational AI (org-configured endpoint) or Personally set AI (BYOK:
// OpenAI, Anthropic Claude, Google Gemini, GitHub Copilot/Models, or Self-Hosted HTTPS).
// Never falls back to unconfigured platform bindings or canned/echo responses.

import { decryptSecret } from "./crypto.ts";
import { permitsTransfer } from "./transfer-policy.ts";
import { effectiveWorkspaceRole } from "./authorization.ts";
import type { Principal } from "./auth/service.ts";
import type { D1Store } from "./db/d1.ts";
import { randomId } from "./security.ts";
import type { AiChatMessage, AiCompletionRequest, AiCompletionResponse } from "./types.ts";

export type AiProviderId =
  | "org"
  | "gemini"
  | "openai"
  | "anthropic"
  | "copilot"
  | "self-hosted";

export interface AiProviderDescriptor {
  id: AiProviderId;
  name: string;
  authMode: "org-configured" | "byok-api-key" | "self-hosted-url";
  defaultModel: string;
  defaultBaseUrl?: string;
  description: string;
}

export interface OrgAiConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export function orgAiConfigFromEnv(env: {
  ORG_AI_BASE_URL?: string;
  ORG_AI_API_KEY?: string;
  ORG_AI_MODEL?: string;
}): OrgAiConfig {
  return {
    baseUrl: env.ORG_AI_BASE_URL?.trim() || undefined,
    apiKey: env.ORG_AI_API_KEY?.trim() || undefined,
    model: env.ORG_AI_MODEL?.trim() || undefined,
  };
}

export function hasOrgAiConfig(env: { ORG_AI_BASE_URL?: string }): boolean {
  return Boolean(env.ORG_AI_BASE_URL?.trim() && isSafeHttpsEndpoint(env.ORG_AI_BASE_URL.trim()));
}

export const AI_PROVIDER_CATALOG: readonly AiProviderDescriptor[] = [
  {
    id: "org",
    name: "Organisational AI",
    authMode: "org-configured",
    defaultModel: "",
    description: "Use your organisation's configured AI endpoint (set by your administrator via ORG_AI_BASE_URL).",
  },
  {
    id: "openai",
    name: "OpenAI / ChatGPT (Personal BYOK)",
    authMode: "byok-api-key",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "https://api.openai.com/v1",
    description: "Use your personal OpenAI / ChatGPT API key.",
  },
  {
    id: "anthropic",
    name: "Anthropic Claude (Personal BYOK)",
    authMode: "byok-api-key",
    defaultModel: "claude-sonnet-4-20250514",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    description: "Use your personal Anthropic Claude API key (translated to/from Chat Completions).",
  },
  {
    id: "gemini",
    name: "Google Gemini (Personal BYOK)",
    authMode: "byok-api-key",
    defaultModel: "gemini-2.5-flash",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    description: "Use your personal Google AI Studio / Gemini API key.",
  },
  {
    id: "copilot",
    name: "GitHub Copilot / Models (Personal BYOK)",
    authMode: "byok-api-key",
    defaultModel: "gpt-4o",
    defaultBaseUrl: "https://models.inference.ai.azure.com",
    description: "Use your personal GitHub Copilot / GitHub Models token via the OpenAI-compatible inference endpoint.",
  },
  {
    id: "self-hosted",
    name: "Self-Hosted / Organisational Endpoint (HTTPS)",
    authMode: "self-hosted-url",
    defaultModel: "llama3.1",
    defaultBaseUrl: "https://ai.your-org.example/v1",
    description: "Point Ugadocs AI to your organisation's or personal HTTPS OpenAI-compatible inference server.",
  },
];

export interface ExtendedAiRequest extends AiCompletionRequest {
  provider?: AiProviderId;
  apiKey?: string;
  baseUrl?: string;
}

function messageContentText(content: AiChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n");
  return "";
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function isSafeHttpsEndpoint(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    const rawHost = u.hostname.toLowerCase();
    if (!rawHost) return false;
    const host = rawHost.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    if (!host) return false;
    // Block SSRF targets: loopback, link-local metadata IPs, private RFC1918/CGNAT,
    // IPv6 loopback/unspecified/ULA/link-local/IPv4-mapped, and integer/octal IP aliases.
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host.endsWith(".home.arpa") ||
      host === "metadata" ||
      host === "0.0.0.0" ||
      host === "::" ||
      host === "::1" ||
      /^0+:0+:0+:0+:0+:0+:0+:[01]$/.test(host) ||
      host.startsWith("::ffff:") ||
      /^0+:0+:0+:0+:0+:ffff:/i.test(host) ||
      /^fe[89ab][0-9a-f]:/i.test(host) ||
      /^f[cd][0-9a-f]{2}:/i.test(host) ||
      host.startsWith("127.") ||
      host.startsWith("0.") ||
      host.startsWith("169.254.") ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
      /^(0x[0-9a-f]+|\d+)$/i.test(host) ||
      /(^|\.)0\d+(\.|$)/.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function decryptOrgAiKeyStrict(
  stored: string | null | undefined,
  masterSecret: string | undefined,
): Promise<string | undefined> {
  if (!stored) return undefined;
  const trimmed = stored.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("enc:v1:")) {
    const decrypted = await decryptSecret(trimmed, masterSecret, "org-ai").catch(() => null);
    if (!decrypted) {
      throw new Error(
        "Workspace Organisational AI API key could not be decrypted. Ask your workspace administrator to re-save the key.",
      );
    }
    return decrypted;
  }
  return trimmed;
}

export interface ResolvedWorkspaceAi {
  ok: true;
  orgAi: OrgAiConfig;
  workspaceId: string | null;
}

export interface DeniedWorkspaceAi {
  ok: false;
  status: 403;
  code: string;
  message: string;
  action: string;
}

/**
 * Resolves workspace Organisational AI configuration (with strict decryption) and
 * enforces BOTH organization-level `enforce_org_ai_only` and workspace-level
 * `allow_personal_byok` policies.
 */
export async function resolveWorkspaceAiAccess(
  env: {
    ORG_AI_BASE_URL?: string;
    ORG_AI_API_KEY?: string;
    ORG_AI_MODEL?: string;
    GRANT_SIGNING_SECRET?: string;
  },
  db: D1Store,
  principal: Principal,
  options: { workspaceIdOrSlug?: string | null; provider?: AiProviderId; documentId?: string } = {},
): Promise<ResolvedWorkspaceAi | DeniedWorkspaceAi> {
  const isPersonalByok = Boolean(options.provider && options.provider !== "org");

  if (isPersonalByok && principal.kind === "user") {
    const orgs = await db.listOrganizationsForUser(principal.id);
    const enforced = orgs.find((o) => Boolean(o.enforce_org_ai_only));
    if (enforced) {
      return {
        ok: false,
        status: 403,
        code: "policy_org_ai_only",
        message: `Organisation "${enforced.name}" restricts AI usage to Organisational AI only.`,
        action: "Use provider 'org' or contact your organisation administrator.",
      };
    }
  }

  let orgAi: OrgAiConfig = orgAiConfigFromEnv(env);
  let resolvedWorkspaceId: string | null = null;
  const requestedWs = options.workspaceIdOrSlug?.trim() || "";

  let ws = requestedWs
    ? ((await db.getWorkspaceById(requestedWs)) ?? (await db.getWorkspaceBySlug(requestedWs)))
    : null;
  if (requestedWs && (!ws || !(await effectiveWorkspaceRole(db, principal, ws.id)))) {
    return { ok: false, status: 403, code: "workspace_denied", message: "Workspace unavailable.",
      action: "Choose an authorized workspace." };
  }
  if (!ws && principal.kind === "user") {
    const userWorkspaces = await db.listWorkspacesForUser(principal.id);
    ws = userWorkspaces.find((w) => Boolean(w.org_ai_base_url)) ?? userWorkspaces[0] ?? null;
  }

  if (ws && (await effectiveWorkspaceRole(db, principal, ws.id))) {
    resolvedWorkspaceId = ws.id;
    const policy = await db.getWorkspacePolicy(ws.id);
    if (policy?.require_encryption) {
      return { ok: false, status: 403, code: "protected_workspace", message: "AI processing disabled for protected documents.",
        action: "Contact the workspace administrator." };
    }
    if (policy && !policy.allow_personal_byok && isPersonalByok) {
      return {
        ok: false,
        status: 403,
        code: "policy_personal_byok_disabled",
        message: `Workspace "${ws.name}" restricts AI usage to Organisational AI only.`,
        action: "Use provider 'org' or contact your workspace administrator.",
      };
    }
    if (!(await permitsTransfer(db, ws.id, options.documentId, isPersonalByok ? "byok" : "org"))) {
      return {ok:false,status:403,code:"transfer_denied",message:"AI transfer is disabled by policy.",
        action:"Contact the workspace administrator."};
    }
    if (ws.org_ai_base_url) {
      const apiKey = await decryptOrgAiKeyStrict(ws.org_ai_api_key, env.GRANT_SIGNING_SECRET);
      orgAi = {
        baseUrl: ws.org_ai_base_url,
        model: ws.org_ai_model || undefined,
        apiKey,
      };
    }
  }

  if (!resolvedWorkspaceId) {
    return {ok:false,status:403,code:"workspace_required",message:"AI requires an authorized workspace.",
      action:"Choose a workspace."};
  }
  return { ok: true, orgAi, workspaceId: resolvedWorkspaceId };
}

function buildOpenAiBody(model: string, req: AiCompletionRequest, stream: boolean): Record<string, unknown> {
  const maxTokens = req.max_completion_tokens ?? req.max_tokens ?? 1024;
  const payload: Record<string, unknown> = {
    model,
    messages: req.messages,
    temperature: req.temperature ?? 0.3,
    max_tokens: maxTokens,
  };
  if (req.max_completion_tokens !== undefined) payload.max_completion_tokens = req.max_completion_tokens;
  if (req.stop !== undefined) payload.stop = req.stop;
  if (req.tools !== undefined) payload.tools = req.tools;
  if (req.tool_choice !== undefined) payload.tool_choice = req.tool_choice;
  if (req.response_format !== undefined) payload.response_format = req.response_format;
  if (stream) {
    payload.stream = true;
    if (req.stream_options !== undefined) payload.stream_options = req.stream_options;
  }
  return payload;
}

async function runOpenAiCompatible(
  baseUrl: string,
  apiKey: string,
  model: string,
  req: AiCompletionRequest,
  providerLabel: string,
): Promise<AiCompletionResponse> {
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const resp = await fetch(endpoint, {
    method: "POST",
    headers,
    redirect: "error",
    body: JSON.stringify(buildOpenAiBody(model, req, false)),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`${providerLabel} HTTP ${resp.status}: ${errText.slice(0, 240)}`);
  }
  const data = (await resp.json()) as {
    id?: string;
    model?: string;
    choices?: Array<{ message?: { content?: string; tool_calls?: unknown[] }; finish_reason?: string }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  const promptTokens =
    data.usage?.prompt_tokens ?? estimateTokens(req.messages.map((m) => messageContentText(m.content)).join("\n"));
  const completionTokens = data.usage?.completion_tokens ?? estimateTokens(content);
  return {
    id: data.id || randomId("chatcmpl"),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: data.model || model,
    provider: providerLabel,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: data.choices?.[0]?.finish_reason || "stop",
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: data.usage?.total_tokens ?? promptTokens + completionTokens,
    },
  };
}

async function runAnthropic(
  apiKey: string,
  model: string,
  req: AiCompletionRequest,
): Promise<AiCompletionResponse> {
  const systemText = req.messages
    .filter((m) => m.role === "system")
    .map((m) => messageContentText(m.content))
    .join("\n\n");
  const userMessages = req.messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: messageContentText(m.content) }));

  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: req.max_completion_tokens ?? req.max_tokens ?? 1024,
      temperature: req.temperature ?? 0.3,
      ...(systemText ? { system: systemText } : {}),
      messages: userMessages.length > 0 ? userMessages : [{ role: "user", content: "Hello" }],
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Anthropic HTTP ${resp.status}: ${errText.slice(0, 240)}`);
  }
  const data = (await resp.json()) as {
    id?: string;
    model?: string;
    content?: Array<{ type: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const content = (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text || "")
    .join("\n");
  const promptTokens =
    data.usage?.input_tokens ?? estimateTokens(req.messages.map((m) => messageContentText(m.content)).join("\n"));
  const completionTokens = data.usage?.output_tokens ?? estimateTokens(content);
  return {
    id: data.id || randomId("chatcmpl"),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: data.model || model,
    provider: "anthropic",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
}

interface ResolvedTarget {
  kind: "openai-compatible" | "anthropic";
  providerLabel: AiProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
}

function resolveProviderTarget(orgConfig: OrgAiConfig | undefined, req: ExtendedAiRequest): ResolvedTarget {
  const provider: AiProviderId | undefined = req.provider || (orgConfig?.baseUrl ? "org" : undefined);

  if (!provider) {
    throw new Error(
      "No AI provider configured. Configure an organisational AI endpoint (ORG_AI_BASE_URL) or select a personal BYOK provider with your API key.",
    );
  }

  // 1. Organisational AI (administrator-configured HTTPS OpenAI-compatible endpoint)
  if (provider === "org") {
    if (!orgConfig?.baseUrl || !isSafeHttpsEndpoint(orgConfig.baseUrl)) {
      throw new Error(
        "Organisational AI is not configured for this deployment. Ask your administrator to set ORG_AI_BASE_URL, or use your personal BYOK AI provider.",
      );
    }
    const model = req.model || orgConfig.model;
    if (!model) {
      throw new Error("Organisational AI requires ORG_AI_MODEL or a request model.");
    }
    return { kind: "openai-compatible", providerLabel: "org", baseUrl: orgConfig.baseUrl, apiKey: orgConfig.apiKey || "", model };
  }

  // Validate any caller-supplied baseUrl against SSRF across ALL BYOK providers.
  if (req.baseUrl && !isSafeHttpsEndpoint(req.baseUrl)) {
    throw new Error("Custom AI `baseUrl` must be a public HTTPS URL (SSRF private/loopback addresses are blocked).");
  }

  // 2. Personally set BYOK Providers
  if (provider === "gemini") {
    if (!req.apiKey) throw new Error("Gemini requires a personal BYOK API key (X-Provider-Api-Key or body.apiKey).");
    return {
      kind: "openai-compatible",
      providerLabel: "gemini",
      baseUrl: req.baseUrl || "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: req.apiKey,
      model: req.model || "gemini-2.5-flash",
    };
  }

  if (provider === "openai") {
    if (!req.apiKey) throw new Error("OpenAI requires a personal BYOK API key (X-Provider-Api-Key or body.apiKey).");
    return {
      kind: "openai-compatible",
      providerLabel: "openai",
      baseUrl: req.baseUrl || "https://api.openai.com/v1",
      apiKey: req.apiKey,
      model: req.model || "gpt-4o-mini",
    };
  }

  if (provider === "copilot") {
    if (!req.apiKey) throw new Error("GitHub Copilot / Models requires a personal BYOK token (X-Provider-Api-Key or body.apiKey).");
    return {
      kind: "openai-compatible",
      providerLabel: "copilot",
      baseUrl: req.baseUrl || "https://models.inference.ai.azure.com",
      apiKey: req.apiKey,
      model: req.model || "gpt-4o",
    };
  }

  if (provider === "anthropic") {
    if (!req.apiKey) throw new Error("Anthropic Claude requires a personal BYOK API key (X-Provider-Api-Key or body.apiKey).");
    return {
      kind: "anthropic",
      providerLabel: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      apiKey: req.apiKey,
      model: req.model || "claude-sonnet-4-20250514",
    };
  }

  if (provider === "self-hosted") {
    if (!req.baseUrl || !isSafeHttpsEndpoint(req.baseUrl)) {
      throw new Error("Self-hosted provider requires a public HTTPS `baseUrl` (SSRF private/loopback addresses are blocked).");
    }
    return {
      kind: "openai-compatible",
      providerLabel: "self-hosted",
      baseUrl: req.baseUrl,
      apiKey: req.apiKey || "",
      model: req.model || "llama3.1",
    };
  }

  throw new Error(
    `Unsupported AI provider "${String(provider)}". Ugadocs AI accepts only organisational AI ("org", "self-hosted") or personal BYOK ("openai", "anthropic", "gemini", "copilot").`,
  );
}

function completionToSseResponse(completion: AiCompletionResponse): Response {
  const chunk = {
    id: completion.id,
    object: "chat.completion.chunk",
    created: completion.created,
    model: completion.model,
    choices: [
      {
        index: 0,
        delta: { role: "assistant", content: completion.choices[0]?.message?.content ?? "" },
        finish_reason: null,
      },
    ],
  };
  const finishChunk = {
    id: completion.id,
    object: "chat.completion.chunk",
    created: completion.created,
    model: completion.model,
    choices: [{ index: 0, delta: {}, finish_reason: completion.choices[0]?.finish_reason || "stop" }],
    usage: completion.usage,
  };
  const body = `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finishChunk)}\n\ndata: [DONE]\n\n`;
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Execute a Ugadocs AI completion using ONLY an organisationally configured AI endpoint
 * or a personally supplied BYOK provider (OpenAI, Anthropic, Gemini, Copilot, or Self-Hosted HTTPS).
 */
export async function runAiCompletion(
  orgConfig: OrgAiConfig | undefined,
  req: ExtendedAiRequest,
): Promise<AiCompletionResponse> {
  const target = resolveProviderTarget(orgConfig, req);
  if (target.kind === "anthropic") {
    return runAnthropic(target.apiKey, target.model, req);
  }
  return runOpenAiCompatible(target.baseUrl, target.apiKey, target.model, req, target.providerLabel);
}

/**
 * Streaming SSE variant of `runAiCompletion` (OpenDoc AI Provider Contract v1).
 * Proxies upstream OpenAI-compatible `text/event-stream` directly, or emits valid
 * `chat.completion.chunk` SSE frames for non-streaming / Anthropic responses.
 */
export async function runAiCompletionStream(
  orgConfig: OrgAiConfig | undefined,
  req: ExtendedAiRequest,
): Promise<Response> {
  const target = resolveProviderTarget(orgConfig, req);
  if (target.kind === "anthropic") {
    const completion = await runAnthropic(target.apiKey, target.model, req);
    return completionToSseResponse(completion);
  }
  const endpoint = `${target.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "text/event-stream" };
  if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`;
  const resp = await fetch(endpoint, {
    method: "POST",
    headers,
    redirect: "error",
    body: JSON.stringify(buildOpenAiBody(target.model, req, true)),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`${target.providerLabel} HTTP ${resp.status}: ${errText.slice(0, 240)}`);
  }
  const ct = (resp.headers.get("Content-Type") || "").toLowerCase();
  if (ct.includes("text/event-stream") && resp.body) {
    return new Response(resp.body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }
  const data = (await resp.json()) as {
    id?: string;
    model?: string;
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  const promptTokens =
    data.usage?.prompt_tokens ?? estimateTokens(req.messages.map((m) => messageContentText(m.content)).join("\n"));
  const completionTokens = data.usage?.completion_tokens ?? estimateTokens(content);
  return completionToSseResponse({
    id: data.id || randomId("chatcmpl"),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: data.model || target.model,
    provider: target.providerLabel,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: data.choices?.[0]?.finish_reason || "stop" }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: data.usage?.total_tokens ?? promptTokens + completionTokens,
    },
  });
}
