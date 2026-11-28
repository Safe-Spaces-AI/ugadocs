// SPDX-License-Identifier: Apache-2.0
// Ugadocs Multi-Provider & BYOK AI Engine:
// Supports Cloudflare Workers AI, Google Gemini, OpenAI/ChatGPT, Anthropic Claude,
// GitHub Copilot/Models, Self-Hosted (Ollama / vLLM / LM Studio), and Sovereign Offline Fallback.

import { extractPlaceholders } from "./fields.ts";
import { randomId } from "./security.ts";
import type { AiCompletionRequest, AiCompletionResponse } from "./types.ts";

export type AiProviderId =
  | "workers-ai"
  | "gemini"
  | "openai"
  | "anthropic"
  | "copilot"
  | "self-hosted"
  | "sovereign-builtin";

export interface AiProviderDescriptor {
  id: AiProviderId;
  name: string;
  authMode: "platform-binding" | "byok-api-key" | "self-hosted-url" | "offline-none";
  defaultModel: string;
  defaultBaseUrl?: string;
  description: string;
}

export const AI_PROVIDER_CATALOG: readonly AiProviderDescriptor[] = [
  {
    id: "workers-ai",
    name: "Cloudflare Workers AI",
    authMode: "platform-binding",
    defaultModel: "@cf/meta/llama-3.1-8b-instruct-fast",
    description: "Built-in edge inference via Ugadocs Cloudflare Workers AI binding.",
  },
  {
    id: "gemini",
    name: "Google Gemini (BYOK)",
    authMode: "byok-api-key",
    defaultModel: "gemini-2.5-flash",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    description: "Use your personal or workspace Google AI Studio / Gemini API key.",
  },
  {
    id: "openai",
    name: "OpenAI / ChatGPT (BYOK)",
    authMode: "byok-api-key",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "https://api.openai.com/v1",
    description: "Use your personal OpenAI / ChatGPT API key.",
  },
  {
    id: "anthropic",
    name: "Anthropic Claude (BYOK)",
    authMode: "byok-api-key",
    defaultModel: "claude-sonnet-4-20250514",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    description: "Use your personal Anthropic Claude API key (translated to/from Chat Completions).",
  },
  {
    id: "copilot",
    name: "GitHub Copilot / Models (BYOK)",
    authMode: "byok-api-key",
    defaultModel: "gpt-4o",
    defaultBaseUrl: "https://models.inference.ai.azure.com",
    description: "Use your GitHub Copilot / GitHub Models token via the OpenAI-compatible inference endpoint.",
  },
  {
    id: "self-hosted",
    name: "Self-Hosted (Ollama / vLLM / LM Studio)",
    authMode: "self-hosted-url",
    defaultModel: "llama3.1",
    defaultBaseUrl: "https://your-ollama-host.example/v1",
    description: "Point Ugadocs to your own HTTPS OpenAI-compatible inference server (zero third-party cloud).",
  },
  {
    id: "sovereign-builtin",
    name: "Ugadocs Sovereign Built-in",
    authMode: "offline-none",
    defaultModel: "ugadocs-sovereign-v1",
    description: "Deterministic zero-external-call document assistant for offline or air-gapped workflows.",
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

function builtinAssistantReply(req: AiCompletionRequest): string {
  const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const purpose = (req.purpose ?? "chat").toLowerCase();

  if (purpose === "extract_fields" || lastUser.toLowerCase().includes("extract field")) {
    const found = extractPlaceholders(lastUser);
    if (found.length > 0) {
      return JSON.stringify(
        {
          fields: found.map((f) => ({ key: f.key, kind: f.kindHint ?? "plainText", defaultValue: f.defaultHint })),
        },
        null,
        2,
      );
    }
    return "No {{field}} placeholders were found in the supplied text. Wrap dynamic values in double braces like {{client_name}} or {{effective_date:date}}.";
  }

  if (purpose === "summarise" || purpose === "summarize") {
    const sentences = lastUser
      .replace(/\s+/g, " ")
      .split(/(?<=[.!?])\s+/)
      .filter(Boolean);
    return sentences.slice(0, 3).join(" ") || "Document is currently empty.";
  }

  return [
    "Ugadocs Sovereign Assistant (built-in fallback):",
    `Processed ${req.messages.length} message(s) for purpose "${purpose}".`,
    lastUser
      ? `Draft response:\n\n${lastUser.slice(0, 600)}`
      : "Provide document text or an instruction to draft, review, or extract fields.",
  ].join("\n\n");
}

function isSafeHttpsEndpoint(rawUrl: string): boolean {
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
 * Execute an Ugadocs AI completion across BYOK providers (Gemini, OpenAI, Claude, Copilot,
 * self-hosted Ollama/vLLM), Cloudflare Workers AI, or Sovereign Built-in fallback.
 */
export async function runAiCompletion(
  aiBinding: Ai | undefined,
  defaultModel: string,
  req: ExtendedAiRequest,
): Promise<AiCompletionResponse> {
  const provider: AiProviderId = req.provider || "workers-ai";

  // 1. Explicit BYOK / External User-Chosen Providers
  if (provider === "gemini") {
    if (!req.apiKey) throw new Error("Gemini requires a BYOK API key (X-Provider-Api-Key or body.apiKey).");
    return runOpenAiCompatible(
      req.baseUrl || "https://generativelanguage.googleapis.com/v1beta/openai",
      req.apiKey,
      req.model || "gemini-2.5-flash",
      req,
      "gemini",
    );
  }

  if (provider === "openai") {
    if (!req.apiKey) throw new Error("OpenAI requires a BYOK API key (X-Provider-Api-Key or body.apiKey).");
    return runOpenAiCompatible(
      req.baseUrl || "https://api.openai.com/v1",
      req.apiKey,
      req.model || "gpt-4o-mini",
      req,
      "openai",
    );
  }

  if (provider === "copilot") {
    if (!req.apiKey) throw new Error("GitHub Copilot / Models requires a BYOK token (X-Provider-Api-Key or body.apiKey).");
    return runOpenAiCompatible(
      req.baseUrl || "https://models.inference.ai.azure.com",
      req.apiKey,
      req.model || "gpt-4o",
      req,
      "copilot",
    );
  }

  if (provider === "anthropic") {
    if (!req.apiKey) throw new Error("Anthropic Claude requires a BYOK API key (X-Provider-Api-Key or body.apiKey).");
    return runAnthropic(req.apiKey, req.model || "claude-sonnet-4-20250514", req);
  }

  if (provider === "self-hosted") {
    if (!req.baseUrl || !isSafeHttpsEndpoint(req.baseUrl)) {
      throw new Error("Self-hosted provider requires a public HTTPS `baseUrl` (SSRF private/loopback addresses are blocked).");
    }
    return runOpenAiCompatible(req.baseUrl, req.apiKey || "", req.model || "llama3.1", req, "self-hosted");
  }

  // 2. Cloudflare Workers AI (default platform binding)
  const promptText = req.messages.map((m) => m.content).join("\n");
  const promptTokens = estimateTokens(promptText);

  if (provider === "workers-ai" && aiBinding) {
    const candidates = [
      req.model,
      defaultModel,
      "@cf/meta/llama-3.1-8b-instruct-fast",
      "@cf/meta/llama-3.1-8b-instruct",
    ].filter((m): m is string => Boolean(m));

    for (const model of Array.from(new Set(candidates))) {
      try {
        const result = (await aiBinding.run(model as Parameters<Ai["run"]>[0], {
          messages: req.messages,
          max_tokens: req.max_tokens ?? 1024,
          temperature: req.temperature ?? 0.3,
        })) as { response?: string; choices?: Array<{ message?: { content?: string } }> };

        const content =
          result?.response ??
          result?.choices?.[0]?.message?.content ??
          (typeof result === "string" ? result : JSON.stringify(result));

        const completionTokens = estimateTokens(content);
        return {
          id: randomId("chatcmpl"),
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model,
          provider: "workers-ai",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            total_tokens: promptTokens + completionTokens,
          },
        };
      } catch (err) {
        console.error(
          JSON.stringify({
            message: "workers_ai_attempt_failed",
            model,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
  }

  // 3. Sovereign Offline Fallback
  const content = builtinAssistantReply(req);
  const completionTokens = estimateTokens(content);
  return {
    id: randomId("chatcmpl"),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: "ugadocs-sovereign-v1",
    provider: "sovereign-builtin",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
}
