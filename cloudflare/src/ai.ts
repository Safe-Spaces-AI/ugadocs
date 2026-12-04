// SPDX-License-Identifier: Apache-2.0
// Ugadocs AI Engine:
// Accepts ONLY Organisational AI (org-configured endpoint) or Personally set AI (BYOK:
// OpenAI, Anthropic Claude, Google Gemini, GitHub Copilot/Models, or Self-Hosted HTTPS).
// Never falls back to unconfigured platform bindings or canned/echo responses.

import { randomId } from "./security.ts";
import type { AiCompletionRequest, AiCompletionResponse } from "./types.ts";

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

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function isSafeHttpsEndpoint(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    // Block SSRF targets (loopback, link-local metadata IPs, private RFC1918 ranges)
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.startsWith("169.254.") ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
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
    body: JSON.stringify({
      model,
      messages: req.messages,
      temperature: req.temperature ?? 0.3,
      max_tokens: req.max_tokens ?? 1024,
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`${providerLabel} HTTP ${resp.status}: ${errText.slice(0, 240)}`);
  }
  const data = (await resp.json()) as {
    id?: string;
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  const promptTokens = data.usage?.prompt_tokens ?? estimateTokens(req.messages.map((m) => m.content).join("\n"));
  const completionTokens = data.usage?.completion_tokens ?? estimateTokens(content);
  return {
    id: data.id || randomId("chatcmpl"),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: data.model || model,
    provider: providerLabel,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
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
    .map((m) => m.content)
    .join("\n\n");
  const userMessages = req.messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role, content: m.content }));

  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: req.max_tokens ?? 1024,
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
  const promptTokens = data.usage?.input_tokens ?? estimateTokens(req.messages.map((m) => m.content).join("\n"));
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

/**
 * Execute a Ugadocs AI completion using ONLY an organisationally configured AI endpoint
 * or a personally supplied BYOK provider (OpenAI, Anthropic, Gemini, Copilot, or Self-Hosted HTTPS).
 */
export async function runAiCompletion(
  orgConfig: OrgAiConfig | undefined,
  req: ExtendedAiRequest,
): Promise<AiCompletionResponse> {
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
    return runOpenAiCompatible(orgConfig.baseUrl, orgConfig.apiKey || "", model, req, "org");
  }

  // 2. Personally set BYOK Providers
  if (provider === "gemini") {
    if (!req.apiKey) throw new Error("Gemini requires a personal BYOK API key (X-Provider-Api-Key or body.apiKey).");
    return runOpenAiCompatible(
      req.baseUrl || "https://generativelanguage.googleapis.com/v1beta/openai",
      req.apiKey,
      req.model || "gemini-2.5-flash",
      req,
      "gemini",
    );
  }

  if (provider === "openai") {
    if (!req.apiKey) throw new Error("OpenAI requires a personal BYOK API key (X-Provider-Api-Key or body.apiKey).");
    return runOpenAiCompatible(
      req.baseUrl || "https://api.openai.com/v1",
      req.apiKey,
      req.model || "gpt-4o-mini",
      req,
      "openai",
    );
  }

  if (provider === "copilot") {
    if (!req.apiKey) throw new Error("GitHub Copilot / Models requires a personal BYOK token (X-Provider-Api-Key or body.apiKey).");
    return runOpenAiCompatible(
      req.baseUrl || "https://models.inference.ai.azure.com",
      req.apiKey,
      req.model || "gpt-4o",
      req,
      "copilot",
    );
  }

  if (provider === "anthropic") {
    if (!req.apiKey) throw new Error("Anthropic Claude requires a personal BYOK API key (X-Provider-Api-Key or body.apiKey).");
    return runAnthropic(req.apiKey, req.model || "claude-sonnet-4-20250514", req);
  }

  if (provider === "self-hosted") {
    if (!req.baseUrl || !isSafeHttpsEndpoint(req.baseUrl)) {
      throw new Error("Self-hosted provider requires a public HTTPS `baseUrl` (SSRF private/loopback addresses are blocked).");
    }
    return runOpenAiCompatible(req.baseUrl, req.apiKey || "", req.model || "llama3.1", req, "self-hosted");
  }

  throw new Error(
    `Unsupported AI provider "${String(provider)}". Ugadocs AI accepts only organisational AI ("org", "self-hosted") or personal BYOK ("openai", "anthropic", "gemini", "copilot").`,
  );
}
