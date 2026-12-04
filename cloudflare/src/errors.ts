// SPDX-License-Identifier: Apache-2.0
// Structured, category-typed error responses for Ugadocs APIs.
// Every error names WHAT failed (`code`, `category`), explains why (`message`),
// and tells the caller what to do next (`action`, `retryable`).

export type ErrorCategory =
  | "auth"
  | "authorization"
  | "validation"
  | "ai"
  | "mail"
  | "storage"
  | "workspace"
  | "document"
  | "rate_limit"
  | "policy"
  | "system";

export interface StructuredErrorBody {
  error: {
    code: string;
    category: ErrorCategory;
    message: string;
    action?: string;
    retryable: boolean;
    field?: string;
    requestId?: string;
  };
}

export function buildError(
  code: string,
  category: ErrorCategory,
  message: string,
  options: { action?: string; retryable?: boolean; field?: string; requestId?: string } = {},
): StructuredErrorBody {
  return {
    error: {
      code,
      category,
      message,
      ...(options.action ? { action: options.action } : {}),
      retryable: options.retryable ?? false,
      ...(options.field ? { field: options.field } : {}),
      ...(options.requestId ? { requestId: options.requestId } : {}),
    },
  };
}

export function errorResponse(
  status: number,
  code: string,
  category: ErrorCategory,
  message: string,
  options: { action?: string; retryable?: boolean; field?: string; requestId?: string; headers?: Record<string, string> } = {},
): Response {
  const { headers, ...rest } = options;
  return Response.json(buildError(code, category, message, rest), {
    status,
    headers,
  });
}

/** Classifies a thrown AI error into a structured code, category, HTTP status, and next action. */
export function classifyAiError(err: unknown): {
  status: number;
  code: string;
  category: ErrorCategory;
  message: string;
  action: string;
  retryable: boolean;
} {
  const message = err instanceof Error ? err.message : String(err);
  if (/No AI provider configured|Organisational AI is not configured/i.test(message)) {
    return {
      status: 400,
      code: "ai_provider_unconfigured",
      category: "ai",
      message,
      action: "Configure Organisational AI in workspace settings or supply your personal BYOK provider and API key.",
      retryable: false,
    };
  }
  if (/requires a personal BYOK|requires ORG_AI_MODEL|Unsupported AI provider/i.test(message)) {
    return {
      status: 400,
      code: "ai_configuration_invalid",
      category: "ai",
      message,
      action: "Check the selected AI provider, model name, and API key header (X-Provider-Api-Key).",
      retryable: false,
    };
  }
  if (/SSRF|public HTTPS/i.test(message)) {
    return {
      status: 400,
      code: "ai_endpoint_blocked",
      category: "policy",
      message,
      action: "Use a public HTTPS endpoint for self-hosted or organisational AI.",
      retryable: false,
    };
  }
  if (/HTTP 401|HTTP 403/i.test(message)) {
    return {
      status: 502,
      code: "ai_upstream_auth_failed",
      category: "ai",
      message,
      action: "Verify that your organisational or personal AI API key is valid and has not expired.",
      retryable: false,
    };
  }
  if (/HTTP 429/i.test(message)) {
    return {
      status: 502,
      code: "ai_upstream_rate_limited",
      category: "rate_limit",
      message,
      action: "Wait a moment and retry, or check your AI provider quota.",
      retryable: true,
    };
  }
  return {
    status: 502,
    code: "ai_upstream_failed",
    category: "ai",
    message,
    action: "Check the AI provider endpoint status and retry.",
    retryable: true,
  };
}
