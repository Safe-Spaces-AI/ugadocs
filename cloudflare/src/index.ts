// SPDX-License-Identifier: Apache-2.0
// Ugadocs Cloudflare Agentic Development Ecosystem — Main Worker Entrypoint (`https://ugadocs.dev`)

import { getAgentByName, routeAgentRequest } from "agents";
import { Hono } from "hono";
import { AI_PROVIDER_CATALOG, runAiCompletion, type AiProviderId } from "./ai.ts";
import { CODEMODE_TYPE_DEFS, executeCodeModePlan, type CodeModeStep } from "./codemode.ts";
import { CollaborationRoom } from "./durable-objects/collab-room.ts";
import { OpenDocAgent } from "./durable-objects/opendoc-agent.ts";
import { UgadocsAuth, type AuthPrincipal } from "./durable-objects/ugadocs-auth.ts";
import { handleMcpRequest } from "./mcp.ts";
import { buildOpenApiSpec } from "./openapi.ts";
import {
  checkRateLimit,
  constantTimeEqual,
  extractBearerToken,
  hasScope,
  randomId,
  resolveCorsOrigin,
  signJwtGrant,
  verifyJwtGrant,
  type AgentScope,
} from "./security.ts";
import {
  fileFranDeleteFile,
  fileFranDownloadFile,
  fileFranListFiles,
  fileFranUploadFile,
  isFileFranConfigured,
  serveWasmViaFileFranCached,
} from "./storage/filefran.ts";
import type { AiCompletionRequest, EmbedRole, FieldDefinition, JsonValue } from "./types.ts";

export { CollaborationRoom, OpenDocAgent, UgadocsAuth };

// Lazily initialized per-isolate CSPRNG fallback key (never called at global scope, never a static string).
let ephemeralIsolateKey = "";

const app = new Hono<{ Bindings: Env; Variables: { principal: AuthPrincipal } }>();

app.onError((err, c) => {
  console.error(
    JSON.stringify({
      message: "ugadocs_unhandled_error",
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  return c.json(
    { error: { code: "internal_error", message: err instanceof Error ? err.message : "Internal error" } },
    500,
  );
});

// Strict CORS allowlist (defaults to https://ugadocs.dev + ALLOWED_ORIGINS)
app.use("*", async (c, next) => {
  const reqOrigin = c.req.header("Origin") ?? null;
  const allowOrigin = resolveCorsOrigin(reqOrigin, c.env.ALLOWED_ORIGINS);
  if (c.req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": allowOrigin,
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers":
          "Content-Type, Authorization, X-API-Key, X-Ugadocs-Key, X-Workspace-Id, X-Filename, X-Provider-Api-Key, Mcp-Session-Id",
        "Access-Control-Expose-Headers":
          "X-Ugadocs-Revision, X-OpenDoc-Revision, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Mcp-Session-Id",
        "Access-Control-Allow-Credentials": "true",
        Vary: "Origin",
      },
    });
  }
  await next();
  c.header("Access-Control-Allow-Origin", allowOrigin);
  c.header("Access-Control-Allow-Credentials", "true");
  c.header("Vary", "Origin");
});

function workspaceIdFrom(c: {
  req: { query: (k: string) => string | undefined; header: (k: string) => string | undefined };
}): string {
  return c.req.query("workspaceId") || c.req.header("X-Workspace-Id") || "default";
}

function getWorkspaceAgent(env: Env, workspaceId = "default") {
  return getAgentByName(env.OPENDOC_AGENT, workspaceId || "default");
}

function getRoomStub(env: Env, roomId: string) {
  return env.COLLAB_ROOM.get(env.COLLAB_ROOM.idFromName(roomId));
}

function getAuthStub(env: Env) {
  return env.UGADOCS_AUTH.get(env.UGADOCS_AUTH.idFromName("global"));
}

function grantSecret(env: Env): string {
  if (env.GRANT_SIGNING_SECRET) return env.GRANT_SIGNING_SECRET;
  if (!ephemeralIsolateKey) ephemeralIsolateKey = randomId("ugdoc_ephem", 32);
  return ephemeralIsolateKey;
}

function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
}

function isAuthRequired(env: Env): boolean {
  return String(env.REQUIRE_AUTH) === "true" || Boolean(env.UGADOCS_API_KEY || env.OPENDOC_API_KEY);
}

async function resolvePrincipal(request: Request, env: Env): Promise<AuthPrincipal> {
  const token = extractBearerToken(request);
  const masterKey = env.UGADOCS_API_KEY || env.OPENDOC_API_KEY;

  if (token && masterKey && (await constantTimeEqual(token, masterKey))) {
    return { kind: "api-key", id: "master-api-key", name: "Ugadocs API Key", role: "owner", scopes: ["*"], workspaceId: null };
  }

  if (token) {
    const resolved = await getAuthStub(env).resolveToken(token);
    if (resolved) return resolved;
  }

  if (isAuthRequired(env)) {
    return { kind: "anonymous", id: `anon:${clientIp(request)}`, name: "Anonymous", role: "viewer", scopes: [], workspaceId: null };
  }

  // Open workspace mode (default until REQUIRE_AUTH="true" or UGADOCS_API_KEY secret is set)
  return {
    kind: "anonymous",
    id: `anon:${clientIp(request)}`,
    name: "Ugadocs Guest",
    role: "editor",
    scopes: ["*"],
    workspaceId: null,
  };
}

async function authorize(
  request: Request,
  env: Env,
  requiredScope: AgentScope,
  tier: "api" | "ai" | "mcp" | "codemode" | "auth",
  targetWorkspace?: string,
): Promise<{ ok: true; principal: AuthPrincipal; rateHeaders: Record<string, string> } | { ok: false; response: Response }> {
  const principal = await resolvePrincipal(request, env);
  const rl = checkRateLimit(principal.id, tier, principal.rateLimitPerMin);
  const rateHeaders = {
    "X-RateLimit-Limit": String(rl.limit),
    "X-RateLimit-Remaining": String(rl.remaining),
    "X-RateLimit-Reset": String(Math.floor(rl.resetAt / 1000)),
  };

  if (!rl.allowed) {
    return {
      ok: false,
      response: Response.json(
        { error: { code: "rate_limited", message: `Rate limit exceeded. Retry in ${rl.retryAfterSec}s.` } },
        { status: 429, headers: { ...rateHeaders, "Retry-After": String(rl.retryAfterSec) } },
      ),
    };
  }

  if (!hasScope(principal.scopes, requiredScope)) {
    const status = principal.kind === "anonymous" ? 401 : 403;
    return {
      ok: false,
      response: Response.json(
        {
          error: {
            code: status === 401 ? "unauthorized" : "forbidden",
            message:
              status === 401
                ? "Authentication required. Sign in at /api/auth/login or pass a Bearer token."
                : `RBAC denied: missing required scope "${requiredScope}".`,
          },
        },
        { status, headers: rateHeaders },
      ),
    };
  }

  if (targetWorkspace && principal.workspaceId && principal.workspaceId !== targetWorkspace) {
    return {
      ok: false,
      response: Response.json(
        { error: { code: "workspace_forbidden", message: `Token is scoped to workspace "${principal.workspaceId}".` } },
        { status: 403, headers: rateHeaders },
      ),
    };
  }

  return { ok: true, principal, rateHeaders };
}

// ---------------------------------------------------------------------------
// Landing Page, Studio UI, Health, OpenAPI & MCP Discovery
// ---------------------------------------------------------------------------

app.get("/", (c) => c.env.ASSETS.fetch(new Request(new URL("/ecosystem.html", c.req.url), c.req.raw)));
app.get("/ecosystem", (c) => c.env.ASSETS.fetch(new Request(new URL("/ecosystem.html", c.req.url), c.req.raw)));
app.get("/hub", (c) => c.env.ASSETS.fetch(new Request(new URL("/ecosystem.html", c.req.url), c.req.raw)));
app.get("/docs", (c) => c.env.ASSETS.fetch(new Request(new URL("/docs.html", c.req.url), c.req.raw)));

app.get("/health", (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    status: "ok",
    name: c.env.ECOSYSTEM_NAME || "Ugadocs Agentic Ecosystem",
    version: c.env.ECOSYSTEM_VERSION || "2.0.0",
    runtime: "cloudflare-workers",
    endpoints: {
      home: origin,
      studio: `${origin}/ecosystem`,
      editor: `${origin}/editor.html`,
      docs: `${origin}/docs`,
      restApi: `${origin}/api/v1`,
      openApi: `${origin}/api/v1/openapi.json`,
      mcp: `${origin}/mcp`,
      codeModeTypes: `${origin}/api/v1/codemode/types`,
      codeModeExecute: `${origin}/api/v1/codemode/execute`,
      aiProviders: `${origin}/api/v1/ai/providers`,
      files: `${origin}/api/v1/files`,
      webSdk: `${origin}/sdk/ugadocs.mjs`,
      agentWs: `${origin.replace(/^http/, "ws")}/agents/opendoc-agent/{workspaceId}`,
      collabWs: `${origin.replace(/^http/, "ws")}/ws/rooms/{roomId}`,
    },
    security: {
      requireAuth: isAuthRequired(c.env),
      grantSigningConfigured: Boolean(c.env.GRANT_SIGNING_SECRET),
      rbacEnabled: true,
      rateLimitingEnabled: true,
    },
    storage: {
      primary: "filefran",
      fileFranConfigured: isFileFranConfigured(c.env),
      durableObjects: true,
    },
    ai: {
      workersAi: Boolean(c.env.AI),
      byokProviders: AI_PROVIDER_CATALOG.map((p) => p.id),
    },
  });
});

app.get("/api/v1/health", (c) => c.redirect("/health", 307));

app.get("/api/v1/openapi.json", (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json(buildOpenApiSpec(origin, c.env.ECOSYSTEM_VERSION || "2.0.0"));
});

app.get("/.well-known/mcp.json", (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    name: "ugadocs-agentic-ecosystem",
    version: c.env.ECOSYSTEM_VERSION || "2.0.0",
    transport: "streamable-http",
    endpoint: `${origin}/mcp`,
    openApi: `${origin}/api/v1/openapi.json`,
    webSdk: `${origin}/sdk/ugadocs.mjs`,
    codeMode: {
      types: `${origin}/api/v1/codemode/types`,
      execute: `${origin}/api/v1/codemode/execute`,
    },
    capabilities: ["documents", "fields", "files", "collaboration", "embed", "ai-byok", "codemode", "rbac"],
  });
});

// ---------------------------------------------------------------------------
// Authentication, Sessions & Scoped AI Agent Tokens (RBAC)
// ---------------------------------------------------------------------------

app.post("/api/auth/register", async (c) => {
  const rl = checkRateLimit(clientIp(c.req.raw), "auth");
  if (!rl.allowed) return c.json({ error: { code: "rate_limited", message: "Too many auth attempts." } }, 429);
  const body = (await c.req.json().catch(() => ({}))) as { email?: string; password?: string; name?: string; display_name?: string };
  try {
    const res = await getAuthStub(c.env).register({
      email: body.email || "",
      password: body.password || "",
      name: body.name || body.display_name,
    });
    c.header(
      "Set-Cookie",
      `ugadocs_session=${encodeURIComponent(res.token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800`,
    );
    return c.json(res, 201);
  } catch (err) {
    return c.json({ error: { code: "register_failed", message: err instanceof Error ? err.message : String(err) } }, 400);
  }
});

app.post("/api/auth/login", async (c) => {
  const rl = checkRateLimit(clientIp(c.req.raw), "auth");
  if (!rl.allowed) return c.json({ error: { code: "rate_limited", message: "Too many auth attempts." } }, 429);
  const body = (await c.req.json().catch(() => ({}))) as { email?: string; password?: string };
  try {
    const res = await getAuthStub(c.env).login({ email: body.email || "", password: body.password || "" });
    c.header(
      "Set-Cookie",
      `ugadocs_session=${encodeURIComponent(res.token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800`,
    );
    return c.json(res);
  } catch (err) {
    return c.json({ error: { code: "invalid_credentials", message: err instanceof Error ? err.message : String(err) } }, 401);
  }
});

app.post("/api/auth/logout", async (c) => {
  const token = extractBearerToken(c.req.raw);
  if (token) await getAuthStub(c.env).logout(token);
  c.header("Set-Cookie", "ugadocs_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
  return c.json({ ok: true });
});

app.get("/api/auth/me", async (c) => {
  const principal = await resolvePrincipal(c.req.raw, c.env);
  return c.json({ principal });
});

app.get("/api/v1/agent-tokens", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "admin:tokens", "api");
  if (!gate.ok) return gate.response;
  const tokens = await getAuthStub(c.env).listAgentTokens();
  return c.json({ tokens });
});

app.post("/api/v1/agent-tokens", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "admin:tokens", "api");
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    role?: EmbedRole;
    scopes?: AgentScope[];
    workspaceId?: string | null;
    rateLimitPerMin?: number;
    expiresInDays?: number;
  };
  const defaultScopes: AgentScope[] = ["documents:read", "documents:write", "fields:fill", "mcp:call", "codemode:exec", "ai:invoke"];
  const created = await getAuthStub(c.env).createAgentToken({
    name: body.name || "AI Agent",
    ownerUserId: gate.principal.id,
    role: body.role || "suggester",
    scopes: Array.isArray(body.scopes) && body.scopes.length > 0 ? body.scopes : defaultScopes,
    workspaceId: body.workspaceId ?? null,
    rateLimitPerMin: body.rateLimitPerMin ?? 60,
    expiresInDays: body.expiresInDays ?? 30,
  });
  return c.json(created, 201);
});

app.delete("/api/v1/agent-tokens/:id", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "admin:tokens", "api");
  if (!gate.ok) return gate.response;
  const result = await getAuthStub(c.env).revokeAgentToken(c.req.param("id"));
  return c.json(result);
});

// ---------------------------------------------------------------------------
// Cloudflare Code Mode API (`/api/v1/codemode/*`)
// ---------------------------------------------------------------------------

app.get("/api/v1/codemode/types", (c) => {
  return new Response(CODEMODE_TYPE_DEFS, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" },
  });
});

app.post("/api/v1/codemode/execute", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "codemode:exec", "codemode", ws);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as { steps?: CodeModeStep[]; workspaceId?: string };
  try {
    const result = await executeCodeModePlan(c.env, gate.principal, body.steps || [], body.workspaceId || ws);
    return c.json(result, result.ok ? 200 : 400);
  } catch (err) {
    return c.json({ error: { code: "codemode_error", message: err instanceof Error ? err.message : String(err) } }, 400);
  }
});

// ---------------------------------------------------------------------------
// FileFran Main File Storage Proxy (`/api/v1/files/*`)
// ---------------------------------------------------------------------------

app.get("/api/v1/files", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "files:read", "api");
  if (!gate.ok) return gate.response;
  const qs = new URL(c.req.url).search.replace(/^\?/, "");
  const res = await fileFranListFiles(c.env, qs);
  return c.json(res.data as Record<string, unknown>, res.status as 200);
});

app.post("/api/v1/files", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "files:write", "api");
  if (!gate.ok) return gate.response;

  const contentType = c.req.header("Content-Type") || "";
  if (contentType.includes("multipart/form-data")) {
    const form = await c.req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return c.json({ error: { code: "invalid_payload", message: "Multipart field `file` is required." } }, 400);
    }
    const res = await fileFranUploadFile(c.env, await file.arrayBuffer(), file.name, file.type || "application/octet-stream");
    return c.json(res.data as Record<string, unknown>, (res.ok ? 201 : res.status) as 201);
  }

  const filename = c.req.header("X-Filename") || `upload_${Date.now()}.bin`;
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength === 0) {
    return c.json({ error: { code: "empty_file", message: "Request body is empty." } }, 400);
  }
  const res = await fileFranUploadFile(c.env, bytes, filename, contentType || "application/octet-stream");
  return c.json(res.data as Record<string, unknown>, (res.ok ? 201 : res.status) as 201);
});

app.get("/api/v1/files/:id/download", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "files:read", "api");
  if (!gate.ok) return gate.response;
  return fileFranDownloadFile(c.env, c.req.param("id"));
});

app.delete("/api/v1/files/:id", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "files:write", "api");
  if (!gate.ok) return gate.response;
  const res = await fileFranDeleteFile(c.env, c.req.param("id"));
  return c.json(res.data as Record<string, unknown>, res.status as 200);
});

// ---------------------------------------------------------------------------
// Cloudflare Agents SDK WebSocket / HTTP Routing (`/agents/*`)
// ---------------------------------------------------------------------------

app.all("/agents/*", async (c) => {
  const routed = await routeAgentRequest(c.req.raw, c.env);
  if (routed) return routed;
  return c.json({ error: { code: "agent_not_found", message: "No matching Agent route." } }, 404);
});

// ---------------------------------------------------------------------------
// Developer REST API v1 — Documents, Fields, Rendering, Embeds, Comments, Audit
// ---------------------------------------------------------------------------

app.get("/api/v1/documents", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api", ws);
  if (!gate.ok) return gate.response;
  const tag = c.req.query("tag");
  const docs = await (await getWorkspaceAgent(c.env, ws)).listDocuments(tag);
  return c.json({ workspaceId: ws, count: docs.length, documents: docs });
});

app.post("/api/v1/documents", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api", ws);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    content?: string;
    format?: "markdown" | "text" | "html" | "opendoc-json";
    publicRole?: EmbedRole | null;
    tags?: string[];
    fields?: FieldDefinition[];
    metadata?: Record<string, JsonValue>;
  };
  const doc = await (await getWorkspaceAgent(c.env, ws)).createDocument({
    title: body.title || "Untitled Document",
    content: body.content ?? "",
    format: body.format ?? "markdown",
    publicRole: body.publicRole ?? "editor",
    tags: body.tags ?? [],
    fields: body.fields ?? [],
    metadata: body.metadata ?? {},
    actor: gate.principal.name,
  });
  const origin = new URL(c.req.url).origin;
  return c.json(
    {
      document: doc,
      editorUrl: `${origin}/editor.html?room=${encodeURIComponent(doc.roomId)}&document=${encodeURIComponent(doc.id)}`,
    },
    201,
  );
});

app.get("/api/v1/documents/:id", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api", ws);
  if (!gate.ok) return gate.response;
  const doc = await (await getWorkspaceAgent(c.env, ws)).getDocument(c.req.param("id"));
  if (!doc) return c.json({ error: { code: "not_found", message: "Document not found." } }, 404);
  return c.json({ document: doc });
});

app.patch("/api/v1/documents/:id", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api", ws);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const doc = await (await getWorkspaceAgent(c.env, ws)).updateDocument(c.req.param("id"), {
      title: typeof body.title === "string" ? body.title : undefined,
      content: typeof body.content === "string" ? body.content : undefined,
      appendContent: typeof body.appendContent === "string" ? body.appendContent : undefined,
      publicRole: body.publicRole as EmbedRole | null | undefined,
      tags: Array.isArray(body.tags) ? (body.tags as string[]) : undefined,
      metadata: typeof body.metadata === "object" && body.metadata ? (body.metadata as Record<string, JsonValue>) : undefined,
      baseRevision: typeof body.baseRevision === "number" ? body.baseRevision : undefined,
      actor: gate.principal.name,
    });
    return c.json({ document: doc });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = msg.includes("Revision conflict") ? 409 : msg.includes("not found") ? 404 : 400;
    return c.json({ error: { code: "update_failed", message: msg } }, status);
  }
});

app.delete("/api/v1/documents/:id", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api", ws);
  if (!gate.ok) return gate.response;
  const result = await (await getWorkspaceAgent(c.env, ws)).deleteDocument(c.req.param("id"), gate.principal.name);
  return c.json(result);
});

app.get("/api/v1/documents/:id/fields", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api", ws);
  if (!gate.ok) return gate.response;
  try {
    const fields = await (await getWorkspaceAgent(c.env, ws)).listFields(c.req.param("id"));
    return c.json({ documentId: c.req.param("id"), count: fields.length, fields });
  } catch (err) {
    return c.json({ error: { code: "not_found", message: err instanceof Error ? err.message : String(err) } }, 404);
  }
});

app.put("/api/v1/documents/:id/fields", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api", ws);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as { fields?: FieldDefinition[] };
  if (!Array.isArray(body.fields)) {
    return c.json({ error: { code: "invalid_payload", message: "Body must include a `fields` array." } }, 400);
  }
  try {
    const doc = await (await getWorkspaceAgent(c.env, ws)).upsertFields(c.req.param("id"), body.fields, gate.principal.name);
    return c.json({ documentId: doc.id, revision: doc.revision, fields: doc.fields });
  } catch (err) {
    return c.json({ error: { code: "not_found", message: err instanceof Error ? err.message : String(err) } }, 404);
  }
});

app.post("/api/v1/documents/:id/fields/fill", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "fields:fill", "api", ws);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    values?: Record<string, JsonValue>;
    format?: "markdown" | "html" | "text" | "opendoc-json";
    persistValues?: boolean;
  };
  try {
    const result = await (await getWorkspaceAgent(c.env, ws)).fillFields(c.req.param("id"), body.values ?? {}, {
      format: body.format ?? "markdown",
      persistValues: body.persistValues ?? true,
      actor: gate.principal.name,
    });
    return c.json(result, result.valid ? 200 : 422);
  } catch (err) {
    return c.json({ error: { code: "not_found", message: err instanceof Error ? err.message : String(err) } }, 404);
  }
});

app.post("/api/v1/documents/:id/fields/extract", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:read", "ai", ws);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as { sourceText?: string };
  try {
    const result = await (await getWorkspaceAgent(c.env, ws)).extractFields(c.req.param("id"), body.sourceText);
    return c.json(result);
  } catch (err) {
    return c.json({ error: { code: "not_found", message: err instanceof Error ? err.message : String(err) } }, 404);
  }
});

app.post("/api/v1/documents/:id/render", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api", ws);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    values?: Record<string, JsonValue>;
    format?: "markdown" | "html" | "text" | "opendoc-json";
  };
  try {
    const result = await (await getWorkspaceAgent(c.env, ws)).fillFields(c.req.param("id"), body.values ?? {}, {
      format: body.format ?? "html",
      persistValues: false,
      actor: gate.principal.name,
    });
    if (body.format === "html") {
      return new Response(result.rendered, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    return c.json(result);
  } catch (err) {
    return c.json({ error: { code: "not_found", message: err instanceof Error ? err.message : String(err) } }, 404);
  }
});

app.get("/api/v1/documents/:id/embed", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api", ws);
  if (!gate.ok) return gate.response;
  const doc = await (await getWorkspaceAgent(c.env, ws)).getDocument(c.req.param("id"));
  if (!doc) return c.json({ error: { code: "not_found", message: "Document not found." } }, 404);

  const origin = new URL(c.req.url).origin;
  const role = (c.req.query("role") as EmbedRole | undefined) || doc.publicRole || "editor";
  const token = await signJwtGrant(
    { sub: gate.principal.id, aud: doc.roomId, role, exp: Math.floor(Date.now() / 1000) + 3600 },
    grantSecret(c.env),
  );
  const editorUrl = `${origin}/editor.html?room=${encodeURIComponent(doc.roomId)}&document=${encodeURIComponent(doc.id)}&role=${encodeURIComponent(role)}&aiTools=webmcp`;
  return c.json({
    documentId: doc.id,
    roomId: doc.roomId,
    role,
    grant: token,
    editorUrl,
    wsUrl: `${origin.replace(/^http/, "ws")}/ws/rooms/${encodeURIComponent(doc.roomId)}?grant=${encodeURIComponent(token)}`,
    iframeHtml: `<iframe src="${editorUrl}" style="width:100%;height:760px;border:1px solid #dadce0;border-radius:12px;" allow="clipboard-read; clipboard-write"></iframe>`,
    sdkUrl: `${origin}/sdk/ugadocs.mjs`,
  });
});

app.get("/api/v1/documents/:id/comments", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api", ws);
  if (!gate.ok) return gate.response;
  const comments = await (await getWorkspaceAgent(c.env, ws)).listComments(c.req.param("id"));
  return c.json({ documentId: c.req.param("id"), comments });
});

app.post("/api/v1/documents/:id/comments", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api", ws);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    author?: string;
    body?: string;
    anchor?: { node?: string; exact?: string; fieldKey?: string };
  };
  if (!body.body?.trim()) {
    return c.json({ error: { code: "invalid_payload", message: "Comment `body` is required." } }, 400);
  }
  const comment = await (await getWorkspaceAgent(c.env, ws)).addComment({
    documentId: c.req.param("id"),
    author: body.author || gate.principal.name,
    body: body.body.trim(),
    anchor: body.anchor,
  });
  return c.json({ comment }, 201);
});

app.get("/api/v1/documents/:id/audit", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api", ws);
  if (!gate.ok) return gate.response;
  const limit = Number(c.req.query("limit") || 50);
  const events = await (await getWorkspaceAgent(c.env, ws)).listAuditEvents(c.req.param("id"), limit);
  return c.json({ documentId: c.req.param("id"), events });
});

// ---------------------------------------------------------------------------
// Ugadocs Hub Compatibility Layer (`/api/documents`, `/api/rooms/*`, `/ws/rooms/*`)
// ---------------------------------------------------------------------------

app.get("/api/documents", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api", ws);
  if (!gate.ok) return gate.response;
  const docs = await (await getWorkspaceAgent(c.env, ws)).listDocuments();
  return c.json({ documents: docs });
});

app.post("/api/documents", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    workspace_id?: string | null;
    public_role?: EmbedRole | null;
    snapshot_base64?: string;
  };
  const ws = body.workspace_id || workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api", ws);
  if (!gate.ok) return gate.response;
  const doc = await (await getWorkspaceAgent(c.env, ws)).createDocument({
    title: body.title || "Untitled Document",
    publicRole: body.public_role ?? "editor",
    actor: gate.principal.name,
  });
  if (body.snapshot_base64) {
    await getRoomStub(c.env, doc.roomId).putSnapshot(0, body.snapshot_base64);
  }
  return c.json({ document: doc, room_id: doc.roomId }, 201);
});

app.post("/api/rooms/share", async (c) => {
  const ws = workspaceIdFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api", ws);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    snapshot_base64?: string;
    link_access?: EmbedRole;
  };
  const doc = await (await getWorkspaceAgent(c.env, ws)).createDocument({
    title: body.title || "Shared Document",
    publicRole: body.link_access || "editor",
    actor: gate.principal.name,
  });
  if (body.snapshot_base64) {
    await getRoomStub(c.env, doc.roomId).putSnapshot(0, body.snapshot_base64);
  }
  return c.json({ room_id: doc.roomId, document_id: doc.id, revision: 0 }, 201);
});

app.post("/api/rooms/:roomId/grant", async (c) => {
  const roomId = c.req.param("roomId");
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const token = await signJwtGrant(
    {
      sub: gate.principal.id,
      aud: roomId,
      role: gate.principal.role,
      name: gate.principal.name,
      initials: gate.principal.name.slice(0, 2).toUpperCase(),
      color: "#1a73e8",
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    grantSecret(c.env),
  );
  return c.json({
    token,
    user: { id: gate.principal.id, name: gate.principal.name, initials: gate.principal.name.slice(0, 2).toUpperCase(), color: "#1a73e8" },
  });
});

app.get("/api/rooms/:roomId/snapshot", async (c) => {
  const roomId = c.req.param("roomId");
  const minRev = Number(c.req.query("min_revision") || 0);
  const snap = await getRoomStub(c.env, roomId).getSnapshot(minRev);
  if (!snap || !snap.bytesBase64) return new Response(null, { status: 204 });
  const binary = atob(snap.bytesBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Response(bytes, {
    headers: { "Content-Type": "application/octet-stream", "X-OpenDoc-Revision": String(snap.revision), "X-Ugadocs-Revision": String(snap.revision) },
  });
});

app.put("/api/rooms/:roomId/snapshot", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const roomId = c.req.param("roomId");
  const revision = Number(c.req.query("revision") || 0);
  const buf = new Uint8Array(await c.req.arrayBuffer());
  let binary = "";
  for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]);
  const res = await getRoomStub(c.env, roomId).putSnapshot(revision, btoa(binary));
  return c.json({ ok: true, revision: res.revision });
});

app.get("/api/rooms/:roomId/versions", async (c) => {
  const versions = await getRoomStub(c.env, c.req.param("roomId")).listVersions(Number(c.req.query("limit") || 25));
  return c.json({ versions, more: false });
});

app.post("/api/rooms/:roomId/versions", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as { revision?: number; name?: string; snapshot_base64?: string };
  const version = await getRoomStub(c.env, c.req.param("roomId")).saveVersion({
    revision: Number(body.revision) || 0,
    name: body.name || "",
    author: gate.principal.name,
    bytesBase64: body.snapshot_base64 || "",
  });
  return c.json({ version }, 201);
});

app.get("/api/rooms/:roomId/versions/:versionId", async (c) => {
  const ver = await getRoomStub(c.env, c.req.param("roomId")).getVersion(c.req.param("versionId"));
  if (!ver) return c.json({ error: { code: "not_found", message: "Version not found." } }, 404);
  const binary = atob(ver.bytesBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Response(bytes, {
    headers: { "Content-Type": "application/octet-stream", "X-OpenDoc-Revision": String(ver.revision), "X-Ugadocs-Revision": String(ver.revision) },
  });
});

app.get("/api/rooms/:roomId/chat", async (c) => {
  const messages = await getRoomStub(c.env, c.req.param("roomId")).listChat();
  return c.json({ messages });
});

app.post("/api/rooms/:roomId/chat", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const roomId = c.req.param("roomId");
  const body = (await c.req.json().catch(() => ({}))) as {
    body?: string;
    author?: string;
    invoke_ai?: boolean;
    document_excerpt?: string;
  };
  const stub = getRoomStub(c.env, roomId);
  const userMsg = await stub.postChat(body.author || gate.principal.name, body.body || "", "user");
  let aiMsg = null;
  if (body.invoke_ai || (body.body || "").toLowerCase().includes("@ai")) {
    const completion = await runAiCompletion(c.env.AI, c.env.AI_DEFAULT_MODEL, {
      purpose: "chat",
      messages: [
        { role: "system", content: "You are Ugadocs AI Co-Editor inside a collaborative room." },
        {
          role: "user",
          content: body.document_excerpt ? `${body.body}\n\nDocument excerpt:\n${body.document_excerpt}` : body.body || "",
        },
      ],
    });
    aiMsg = await stub.postChat("Ugadocs AI", completion.choices[0]?.message.content ?? "", "assistant");
  }
  return c.json({ message: userMsg, ai_message: aiMsg }, 201);
});

app.get("/ws/rooms/:roomId", async (c) => {
  const roomId = c.req.param("roomId");
  const grant = c.req.query("grant");
  if (isAuthRequired(c.env)) {
    if (!grant) return c.json({ error: { code: "unauthorized", message: "Room WebSocket requires `?grant=<jwt>`." } }, 401);
    const verified = await verifyJwtGrant(grant, grantSecret(c.env), roomId);
    if (!verified.valid) {
      return c.json({ error: { code: "forbidden", message: `Invalid room grant: ${verified.reason}` } }, 403);
    }
  }
  return getRoomStub(c.env, roomId).fetch(c.req.raw);
});

// ---------------------------------------------------------------------------
// Ugadocs Multi-Provider & BYOK AI Endpoints
// ---------------------------------------------------------------------------

app.get("/api/v1/ai/providers", (c) => {
  return c.json({
    defaultProvider: "workers-ai",
    providers: AI_PROVIDER_CATALOG,
    usageNote:
      "Pass `provider` ('workers-ai' | 'gemini' | 'openai' | 'anthropic' | 'copilot' | 'self-hosted' | 'sovereign-builtin') and optional BYOK key in `X-Provider-Api-Key` header (never logged or persisted).",
  });
});

app.post("/api/ai/completions", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "ai:invoke", "ai");
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as Partial<AiCompletionRequest> & {
    provider?: AiProviderId;
    apiKey?: string;
    baseUrl?: string;
  };
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return c.json({ error: { code: "invalid_request", message: "`messages` array is required." } }, 400);
  }
  const providerApiKey = c.req.header("X-Provider-Api-Key") || body.apiKey;
  try {
    const completion = await runAiCompletion(c.env.AI, c.env.AI_DEFAULT_MODEL, {
      provider: body.provider,
      apiKey: providerApiKey,
      baseUrl: body.baseUrl,
      model: body.model,
      messages: body.messages,
      temperature: body.temperature,
      max_tokens: body.max_tokens,
      purpose: body.purpose,
    });
    return c.json(completion);
  } catch (err) {
    return c.json(
      { error: { code: "ai_provider_error", message: err instanceof Error ? err.message : String(err) } },
      502,
    );
  }
});

// ---------------------------------------------------------------------------
// Edge-Cached Large WASM Delivery via FileFran (or R2 if configured)
// ---------------------------------------------------------------------------

async function serveWasmAsset(
  request: Request,
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  key: string,
  fileFranId: string,
): Promise<Response> {
  if (fileFranId && isFileFranConfigured(env)) {
    return serveWasmViaFileFranCached(request, env, ctx, fileFranId);
  }
  if (env.OPENDOC_STORAGE) {
    const obj = await env.OPENDOC_STORAGE.get(key);
    if (obj) {
      const headers = new Headers();
      headers.set("Content-Type", "application/wasm");
      headers.set("Cache-Control", "public, max-age=31536000, immutable");
      headers.set("ETag", obj.httpEtag);
      return new Response(obj.body, { headers });
    }
  }
  return Response.json(
    {
      error: {
        code: "wasm_not_uploaded",
        message: `WASM binary "${key}" is >25 MiB and not yet uploaded to FileFran storage. Set FILEFRAN_API_KEY secret and FILEFRAN_WASM_ID / FILEFRAN_PDF_WASM_ID.`,
      },
    },
    { status: 404 },
  );
}

app.get("/pkg/:file{.+\\.wasm$}", (c) =>
  serveWasmAsset(c.req.raw, c.env, c.executionCtx, `pkg/${c.req.param("file")}`, c.env.FILEFRAN_WASM_ID),
);
app.get("/pkg-pdf/:file{.+\\.wasm$}", (c) =>
  serveWasmAsset(c.req.raw, c.env, c.executionCtx, `pkg-pdf/${c.req.param("file")}`, c.env.FILEFRAN_PDF_WASM_ID),
);

app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === "www.ugadocs.dev") {
      url.hostname = "ugadocs.dev";
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Ugadocs-Key, Mcp-Session-Id",
            "Access-Control-Expose-Headers": "Mcp-Session-Id",
          },
        });
      }
      const gate = await authorize(request, env, "mcp:call", "mcp");
      if (!gate.ok) return gate.response;
      const res = await handleMcpRequest(request, env, ctx, gate.principal);
      const headers = new Headers(res.headers);
      headers.set("Access-Control-Allow-Origin", "*");
      headers.set("Access-Control-Expose-Headers", "Mcp-Session-Id");
      for (const [k, v] of Object.entries(gate.rateHeaders)) headers.set(k, v);
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
