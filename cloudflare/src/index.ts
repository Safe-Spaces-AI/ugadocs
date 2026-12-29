// SPDX-License-Identifier: Apache-2.0
// Ugadocs Cloudflare Agentic Development Ecosystem — Main Worker Entrypoint (`https://ugadocs.dev`)
//
// Data plane after the D1 cutover:
//   D1 (UGADOCS_DB)          authoritative metadata: users, sessions, workspaces,
//                            membership, documents, versions, object metadata,
//                            agent tokens, audit events, comments.
//   R2 (UGADOCS_R2)          authoritative payloads: document content per revision,
//                            version payloads, uploads, WASM assets.
//   Durable Objects          coordination only: real-time WebSocket fan-out and the
//                            operation journal (CollaborationRoom), agent sessions
//                            (OpenDocAgent), and the legacy auth store read-only
//                            during migration (UgadocsAuth).
//
// Authorization is resolved per document (see `authorization.ts`), never from a
// client-supplied workspace id alone.

import { acceptGrant, issueGrant, recipients, upsertGrant } from "./documents/grants.ts";
import { getAgentByName, routeAgentRequest } from "agents";
import { Hono } from "hono";
import {
  AI_PROVIDER_CATALOG,
  hasOrgAiConfig,
  isSafeHttpsEndpoint,
  resolveWorkspaceAiAccess,
  runAiCompletion,
  runAiCompletionStream,
  type AiProviderId,
} from "./ai.ts";
import { AuthService, SESSION_TTL_MS, isAdministrator, type LegacyAuthStore, type PlatformRole, type Principal } from "./auth/service.ts";
import {
  clampRole,
  delegableRole,
  effectiveDocumentRole,
  effectiveWorkspaceRole,
  resolveRoomAccess,
} from "./authorization.ts";
import { renderBlogIndexPage, renderBlogPostPage, renderChangelogPage } from "./cms.ts";
import { DOCUMENT_TEMPLATES } from "./templates.ts";
import { CODEMODE_TYPE_DEFS, executeCodeModePlan, type CodeModeStep } from "./codemode.ts";
import { decryptSecret, encryptSecret } from "./crypto.ts";
import { D1Store, type DocumentRow } from "./db/d1.ts";
import { CollaborationRoom } from "./durable-objects/collab-room.ts";
import { OpenDocAgent } from "./durable-objects/opendoc-agent.ts";
import { UgadocsAuth } from "./durable-objects/ugadocs-auth.ts";
import { documentKeyring, openBody, sealBody } from "./documents/envelope.ts";
import { decodeBase64Bytes, DocumentsService, type DocumentFormat, type LegacyDocumentStore } from "./documents/service.ts";
import { buildError, classifyAiError } from "./errors.ts";
import {
  renderContactFormEmail,
  renderDocumentDeliveryEmail,
  renderEmailVerificationEmail,
  renderNewsletterNotificationEmail,
  renderPasswordResetEmail,
  renderTeamInviteEmail,
  renderTeamJoinedEmail,
  renderTestMailEmail,
  sendMail,
  validateMailConfig,
  type MailDeliveryResult,
  type MailMessage,
  type MailProviderKind,
} from "./mail.ts";
import { dispatchDocumentSync, processSyncJob, type SyncJobMessage } from "./sync.ts";
import {
  handleGoogleDriveConfig,
  handleGoogleDriveImportRequest,
  handleGoogleDriveListRequest,
} from "./gdrive.ts";
import { handleMcpRequest } from "./mcp.ts";
import { buildOpenApiSpec } from "./openapi.ts";
import {
  checkRateLimit,
  constantTimeEqual,
  extractBearerToken,
  hashPassword,
  hasScope,
  randomId,
  resolveCorsOrigin,
  sha256Hex,
  signJwtGrant,
  verifyJwtGrant,
  type AgentScope,
} from "./security.ts";
import {
  r2DeleteFile,
  r2DownloadFile,
  r2ListFiles,
  r2UploadFile,
  serveWasmFromR2,
} from "./storage/r2.ts";
import type { AiCompletionRequest, EmbedRole, FieldDefinition, JsonValue } from "./types.ts";

export { CollaborationRoom, OpenDocAgent, UgadocsAuth };

const app = new Hono<{ Bindings: Env; Variables: { principal: Principal } }>();

app.onError((err, c) => {
  const requestId = randomId("req", 8);
  console.error(
    JSON.stringify({
      message: "ugadocs_unhandled_error",
      requestId,
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack?.split("\n").slice(0, 4).join(" | ") : undefined,
    }),
  );
  return c.json(
    {
      error: {
        code: "internal_error",
        message: "An internal error occurred. Quote the request id when reporting it.",
        requestId,
      },
    },
    500,
  );
});

// Strict CORS allowlist, CSRF/Origin validation for cookie-auth mutations, and security headers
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
          "X-Ugadocs-Revision, X-Ugadocs-Title, X-OpenDoc-Revision, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Mcp-Session-Id, X-Ugadocs-Import-Filename, X-Ugadocs-Import-Source",
        "Access-Control-Allow-Credentials": "true",
        Vary: "Origin",
      },
    });
  }

  // CSRF defense: reject cross-origin cookie-authenticated state-changing requests
  const method = c.req.method.toUpperCase();
  const isMutation = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
  if (isMutation && reqOrigin) {
    const cookie = c.req.header("Cookie") || "";
    const hasBearer = Boolean(c.req.header("Authorization") || c.req.header("X-API-Key") || c.req.header("X-Ugadocs-Key"));
    const requestSelfOrigin = new URL(c.req.url).origin;
    if (cookie.includes("ugadocs_session=") && !hasBearer && reqOrigin !== allowOrigin && reqOrigin !== requestSelfOrigin) {
      return c.json(
        { error: { code: "csrf_origin_mismatch", message: "Cross-origin cookie-authenticated mutation rejected." } },
        403,
      );
    }
  }

  await next();
  c.header("Access-Control-Allow-Origin", allowOrigin);
  c.header("Access-Control-Allow-Credentials", "true");
  c.header("Vary", "Origin");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
});

// ---------------------------------------------------------------------------
// Service wiring
// ---------------------------------------------------------------------------

function store(env: Env): D1Store {
  return new D1Store(env.UGADOCS_DB);
}

function getAuthStub(env: Env) {
  return env.UGADOCS_AUTH.get(env.UGADOCS_AUTH.idFromName("global"));
}

function legacyAuth(env: Env): LegacyAuthStore {
  const stub = getAuthStub(env);
  return {
    resolveToken: (token) => stub.resolveToken(token),
    findUserByEmail: (email) => stub.findUserByEmail(email),
    listUsers: (limit?: number) => stub.listUsers(limit),
    listSessions: (limit?: number) => stub.listSessions(limit),
    listAgentTokens: async (limit?: number) => (await stub.listAgentTokensRaw(limit)) as unknown as Array<Record<string, unknown>>,
    // The legacy store is read-only during migration; imports flow the other way.
    importUser: async () => undefined,
    purgeExpired: (nowIso) => stub.purgeExpired(nowIso),
  };
}

function authService(env: Env): AuthService {
  return new AuthService(store(env), legacyAuth(env), { sessionTtlMs: SESSION_TTL_MS });
}

function documentsService(env: Env): DocumentsService {
  return new DocumentsService(store(env), env.UGADOCS_R2 ?? null, (workspaceId) => legacyAgent(env, workspaceId), documentKeyring(env));
}

function legacyAgent(env: Env, workspaceId: string): LegacyDocumentStore | null {
  try {
    const stub = getAgentByName(env.OPENDOC_AGENT, workspaceId || "default");
    return stub as unknown as LegacyDocumentStore;
  } catch {
    return null;
  }
}

function getRoomStub(env: Env, roomId: string) {
  return env.COLLAB_ROOM.get(env.COLLAB_ROOM.idFromName(roomId));
}

function grantSecret(env: Env): string {
  if (!env.GRANT_SIGNING_SECRET || env.GRANT_SIGNING_SECRET.length < 32) {
    throw new Error("GRANT_SIGNING_SECRET must be configured with at least 32 characters.");
  }
  return env.GRANT_SIGNING_SECRET;
}

function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
}

function isAuthRequired(env: Env): boolean {
  // Authentication is the secure default. Explicit false is intended only for local development.
  return String(env.REQUIRE_AUTH).toLowerCase() !== "false" || Boolean(env.UGADOCS_API_KEY || env.OPENDOC_API_KEY);
}

function workspaceNameFrom(c: {
  req: { query: (k: string) => string | undefined; header: (k: string) => string | undefined };
}): string {
  return (c.req.query("workspaceId") || c.req.header("X-Workspace-Id") || "default").trim().slice(0, 100) || "default";
}

async function resolvePrincipal(request: Request, env: Env): Promise<Principal> {
  const token = extractBearerToken(request);
  const masterKey = env.UGADOCS_API_KEY || env.OPENDOC_API_KEY;

  if (token && masterKey && (await constantTimeEqual(token, masterKey))) {
    return {
      kind: "api-key",
      id: "master-api-key",
      name: "Ugadocs API Key",
      role: "owner",
      scopes: ["*"],
      workspaceId: null,
      platformRole: "superadmin",
    };
  }

  if (token) {
    const resolved = await authService(env).resolveToken(token);
    if (resolved) return resolved;
  }

  if (isAuthRequired(env)) {
    return { kind: "anonymous", id: `anon:${clientIp(request)}`, name: "Anonymous", role: "viewer", scopes: [], workspaceId: null };
  }

  // Anonymous identities never receive write scopes, even when local development disables login.
  return {
    kind: "anonymous",
    id: `anon:${clientIp(request)}`,
    name: "Ugadocs Guest",
    role: "viewer",
    scopes: ["documents:read"],
    workspaceId: null,
  };
}

async function authorize(
  request: Request,
  env: Env,
  requiredScope: AgentScope,
  tier: "api" | "ai" | "mcp" | "codemode" | "auth",
): Promise<{ ok: true; principal: Principal; rateHeaders: Record<string, string> } | { ok: false; response: Response }> {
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

  if (principal.workspaceId && requiredScope !== "admin:tokens") {
    // Agent tokens are workspace capabilities; enforced again per document below.
    const membership = await effectiveWorkspaceRole(store(env), principal, principal.workspaceId);
    if (!membership) {
      return {
        ok: false,
        response: Response.json(
          { error: { code: "workspace_forbidden", message: "Token workspace is no longer available." } },
          { status: 403, headers: rateHeaders },
        ),
      };
    }
  }

  return { ok: true, principal, rateHeaders };
}

/** Auth-only gate for endpoints whose authorization is finer-grained than a scope. */
async function requireIdentity(
  request: Request,
  env: Env,
  tier: "api" | "ai" | "mcp" | "codemode" | "auth" = "api",
): Promise<{ ok: true; principal: Principal; rateHeaders: Record<string, string> } | { ok: false; response: Response }> {
  const principal = await resolvePrincipal(request, env);
  if (principal.kind === "anonymous") {
    return {
      ok: false,
      response: Response.json(
        { error: { code: "unauthorized", message: "Authentication required. Sign in at /api/auth/login or pass a Bearer token." } },
        { status: 401 },
      ),
    };
  }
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
  return { ok: true, principal, rateHeaders };
}

interface WorkspaceGate {
  workspace: { id: string; name: string; slug: string | null; owner_user_id: string };
  role: EmbedRole;
}

/**
 * Resolves the workspace a request targets and proves the principal may use it.
 * The `default` workspace keeps the product's historical behaviour: an existing
 * authenticated account that predates D1 joins it as an editor on first touch.
 */
async function resolveWorkspaceGate(
  env: Env,
  principal: Principal,
  requestedName: string,
  requiredRole: EmbedRole,
): Promise<{ ok: true; gate: WorkspaceGate } | { ok: false; response: Response }> {
  const db = store(env);
  let workspace = (await db.getWorkspaceBySlug(requestedName)) ?? (await db.getWorkspaceById(requestedName));
  if (!workspace && requestedName === "default" && (principal.kind === "api-key" || isAdministrator(principal))) {
    workspace = await db.createWorkspace({
      name: "Default Workspace",
      slug: "default",
      ownerUserId: principal.id,
    });
  }
  if (!workspace) {
    return { ok: false, response: Response.json({ error: { code: "workspace_not_found", message: "Workspace not found." } }, { status: 404 }) };
  }
  let role = await effectiveWorkspaceRole(db, principal, workspace.id);
  if (!role && workspace.slug === "default" && principal.kind === "user") {
    await db.upsertMember(workspace.id, principal.id, "editor");
    role = "editor";
  }
  if (!role) {
    return { ok: false, response: Response.json({ error: { code: "workspace_forbidden", message: "No access to this workspace." } }, { status: 403 }) };
  }
  if (roleRank(role) < roleRank(requiredRole)) {
    return {
      ok: false,
      response: Response.json(
        { error: { code: "forbidden", message: `Requires "${requiredRole}" in this workspace; you hold "${role}".` } },
        { status: 403 },
      ),
    };
  }
  return { ok: true, gate: { workspace, role } };
}

function roleRank(role: string): number {
  const ranks: Record<string, number> = { viewer: 1, commenter: 2, suggester: 3, editor: 4, owner: 5 };
  return ranks[role] ?? 0;
}

/**
 * Resolves a document by id and the caller's role on it. Document-scoped routes
 * never trust a client-supplied workspace: the document's own row decides.
 */
async function resolveDocumentGate(
  env: Env,
  principal: Principal,
  documentId: string,
  requiredRole: EmbedRole,
): Promise<
  | { ok: true; document: DocumentRow; role: EmbedRole }
  | { ok: false; response: Response }
> {
  const db = store(env);
  const document = await db.getDocumentById(documentId);
  if (!document) {
    // One read-through import attempt keeps pre-cutover links working.
    const imported = await documentsService(env).getDocument(documentId);
    if (!imported) {
      return { ok: false, response: Response.json({ error: { code: "not_found", message: "Document not found." } }, { status: 404 }) };
    }
    const row = await db.getDocumentById(documentId);
    if (!row) {
      return { ok: false, response: Response.json({ error: { code: "not_found", message: "Document not found." } }, { status: 404 }) };
    }
    const role = await effectiveDocumentRole(db, principal, row);
    if (!role) {
      return { ok: false, response: Response.json({ error: { code: "not_found", message: "Document not found." } }, { status: 404 }) };
    }
    if (roleRank(role) < roleRank(requiredRole)) {
      return { ok: false, response: Response.json({ error: { code: "forbidden", message: `Requires "${requiredRole}".` } }, { status: 403 }) };
    }
    return { ok: true, document: row, role };
  }
  const role = await effectiveDocumentRole(db, principal, document);
  if (!role) {
    return { ok: false, response: Response.json({ error: { code: "not_found", message: "Document not found." } }, { status: 404 }) };
  }
  if (roleRank(role) < roleRank(requiredRole)) {
    return {
      ok: false,
      response: Response.json({ error: { code: "forbidden", message: `Requires "${requiredRole}"; you hold "${role}".` } }, { status: 403 }),
    };
  }
  return { ok: true, document, role };
}

function setSessionCookie(c: { header: (k: string, v: string) => void }, token: string): void {
  c.header(
    "Set-Cookie",
    `ugadocs_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  );
}

const DOCS_ORIGIN = "https://docs.ugadocs.dev";
const BLOG_ORIGIN = "https://blog.ugadocs.dev";
const MAIN_ORIGIN = "https://ugadocs.dev";
const NEWSLETTER_FROM_EMAIL = "newsletter@ugadocs.dev";
const NEWSLETTER_FROM_NAME = "UgaDocs Newsletter";

const VULGAR_WORD_RE =
  /\b(fuck|fucker|fucking|fucked|shit|shitty|bitch|asshole|bastard|cunt|dick|pussy|whore|slut|motherfucker|bullshit|dumbass|retard|nigger|faggot)\b/i;

function isDocsHost(url: URL): boolean {
  return url.hostname === "docs.ugadocs.dev";
}

function isBlogHost(url: URL): boolean {
  return url.hostname === "blog.ugadocs.dev";
}

function isMainProdHost(url: URL): boolean {
  return url.hostname === "ugadocs.dev";
}

async function renderBlogPostResponse(
  c: { env: Env; req: { url: string; raw: Request; header: (k: string) => string | undefined }; html: (s: string) => Response | Promise<Response> },
  slug: string,
): Promise<Response> {
  const db = store(c.env);
  const post = await db.getCmsPostBySlug(slug, true);
  if (!post || post.kind !== "blog") {
    const notFoundPage = await c.env.ASSETS.fetch(new Request(new URL("/404.html", c.req.url)));
    return new Response(notFoundPage.body, {
      status: 404,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  const ua = c.req.header("User-Agent") || "";
  let readCount = Number(post.read_count ?? 0);
  if (!BOT_UA_RE.test(ua)) {
    const rl = checkRateLimit(`blog-read:${clientIp(c.req.raw)}:${post.id}`, "api");
    if (rl.allowed) {
      readCount = await db.incrementCmsPostReads(post.id);
    }
  }
  const comments = await db.listCmsComments(post.id, 250);
  return c.html(renderBlogPostPage({ ...post, read_count: readCount }, comments));
}

async function notifyNewsletterSubscribers(
  env: Env,
  params: {
    kind: "blog" | "changelog" | "welcome";
    title: string;
    summary?: string;
    url: string;
    singleRecipient?: { email: string; unsubscribeToken: string };
  },
): Promise<{ attempted: number; delivered: number }> {
  const db = store(env);
  const recipients = params.singleRecipient
    ? [{ email: params.singleRecipient.email, unsubscribe_token: params.singleRecipient.unsubscribeToken }]
    : await db.listNewsletterSubscribers(true, 500);
  let delivered = 0;
  for (const sub of recipients) {
    try {
      const unsubscribeUrl = `${MAIN_ORIGIN}/api/v1/newsletter/unsubscribe?token=${encodeURIComponent(sub.unsubscribe_token)}`;
      const rendered = renderNewsletterNotificationEmail({
        kind: params.kind,
        title: params.title,
        summary: params.summary || "",
        url: params.url,
        unsubscribeUrl,
      });
      const res = await sendMail(
        {
          provider: "cloudflare",
          fromEmail: NEWSLETTER_FROM_EMAIL,
          fromName: NEWSLETTER_FROM_NAME,
        },
        {
          to: [sub.email],
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
        },
        fetch,
        env.EMAIL,
      );
      if (res.delivered) delivered++;
    } catch {
      // Never block or fail caller on an individual subscriber delivery failure
    }
  }
  return { attempted: recipients.length, delivered };
}

// ---------------------------------------------------------------------------
// Landing Page, Subdomains (`docs.ugadocs.dev`, `blog.ugadocs.dev`), Health & OpenAPI
// ---------------------------------------------------------------------------

app.get("/", async (c) => {
  const url = new URL(c.req.url);
  if (isDocsHost(url)) {
    return c.env.ASSETS.fetch(new Request(new URL("/docs.html", c.req.url), c.req.raw));
  }
  if (isBlogHost(url)) {
    const db = store(c.env);
    const [posts, commentCounts] = await Promise.all([
      db.listCmsPosts({ kind: "blog", status: "published", limit: 50 }),
      db.listCmsCommentCounts(),
    ]);
    return c.html(renderBlogIndexPage(posts, commentCounts));
  }
  if (url.searchParams.has("invite") || url.searchParams.has("next")) {
    return c.redirect(`/signin${url.search}`, 302);
  }
  return c.env.ASSETS.fetch(new Request(new URL("/landing.html", c.req.url), c.req.raw));
});
app.get("/signin", (c) => c.env.ASSETS.fetch(new Request(new URL("/ecosystem.html", c.req.url), c.req.raw)));
app.get("/ecosystem", (c) => c.env.ASSETS.fetch(new Request(new URL("/ecosystem.html", c.req.url), c.req.raw)));
app.get("/hub", (c) => c.env.ASSETS.fetch(new Request(new URL("/ecosystem.html", c.req.url), c.req.raw)));
app.get("/features", (c) => {
  const url = new URL(c.req.url);
  if (isMainProdHost(url)) return c.redirect(`${DOCS_ORIGIN}/features`, 301);
  return c.env.ASSETS.fetch(new Request(new URL("/features.html", c.req.url), c.req.raw));
});
app.get("/solutions", (c) => {
  const url = new URL(c.req.url);
  if (isMainProdHost(url)) return c.redirect(`${DOCS_ORIGIN}/solutions`, 301);
  return c.env.ASSETS.fetch(new Request(new URL("/solutions.html", c.req.url), c.req.raw));
});
app.get("/mcp-docs", (c) => {
  const url = new URL(c.req.url);
  if (isMainProdHost(url)) return c.redirect(`${DOCS_ORIGIN}/mcp`, 301);
  return c.env.ASSETS.fetch(new Request(new URL("/mcp-docs.html", c.req.url), c.req.raw));
});
app.get("/mcp", (c) => {
  const url = new URL(c.req.url);
  if (isDocsHost(url)) {
    return c.env.ASSETS.fetch(new Request(new URL("/mcp-docs.html", c.req.url), c.req.raw));
  }
  return c.json({ error: { code: "method_not_allowed", message: "Use POST /mcp for MCP JSON-RPC requests." } }, 405);
});
app.get("/self-hosting", (c) => {
  const url = new URL(c.req.url);
  if (isMainProdHost(url)) return c.redirect(`${DOCS_ORIGIN}/self-hosting`, 301);
  return c.env.ASSETS.fetch(new Request(new URL("/self-hosting.html", c.req.url), c.req.raw));
});
app.get("/openapi", (c) => c.json(buildOpenApiSpec(MAIN_ORIGIN, c.env.ECOSYSTEM_VERSION || "2.0.0")));
const serveLlmsTxt = async (c: { req: { url: string; raw: Request }; env: Env }) => {
  const resp = await c.env.ASSETS.fetch(new Request(new URL("/llms.txt", c.req.url), c.req.raw));
  if (!resp.ok) return resp;
  return new Response(resp.body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
};
app.get("/llms.txt", serveLlmsTxt);
app.get("/llm.txt", serveLlmsTxt);
app.get("/demo", (c) => c.env.ASSETS.fetch(new Request(new URL("/demo.html", c.req.url), c.req.raw)));
app.get("/contact", (c) => c.env.ASSETS.fetch(new Request(new URL("/contact.html", c.req.url), c.req.raw)));
app.get("/read/:id", (c) => c.env.ASSETS.fetch(new Request(new URL("/reader.html", c.req.url), c.req.raw)));

app.post("/api/v1/contact", async (c) => {
  const ip = clientIp(c.req.raw);
  const rl = await store(c.env).consumeDistributedRateLimit(`contact:${ip}`, 5, 60_000).catch(() => checkRateLimit(ip, "auth"));
  if (!rl.allowed) {
    return c.json({ error: { code: "rate_limited", message: "Too many messages. Please wait a minute and try again." } }, 429);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    email?: string;
    message?: string;
    website?: string;
  };
  if (body.website && body.website.trim().length > 0) {
    return c.json({ error: { code: "bad_request", message: "Invalid submission." } }, 400);
  }
  const name = (body.name || "").trim().slice(0, 80);
  const email = (body.email || "").trim().slice(0, 120);
  const message = (body.message || "").trim().slice(0, 3000);
  if (name.length < 2) return c.json({ error: { code: "bad_request", message: "Please enter your name." } }, 400);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.json({ error: { code: "bad_request", message: "Please enter a valid email address." } }, 400);
  }
  if (message.length < 5) {
    return c.json({ error: { code: "bad_request", message: "Please enter a short message (at least 5 characters)." } }, 400);
  }
  const rendered = renderContactFormEmail({ senderName: name, senderEmail: email, message });
  const result = await sendMail(
    {
      provider: "cloudflare",
      fromEmail: c.env.EMAIL_FROM || "amanya@ugadocs.dev",
      fromName: c.env.EMAIL_FROM_NAME || "UgaDocs",
    },
    {
      to: ["joronimoamanya@gmail.com"],
      cc: email.toLowerCase() !== "joronimoamanya@gmail.com" ? [email] : undefined,
      replyTo: email,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
    },
    fetch,
    c.env.EMAIL,
  );
  if (!result.delivered) {
    return c.json(
      { error: { code: "mail_delivery_failed", message: result.error || "Could not deliver message right now. Please try WhatsApp." } },
      502,
    );
  }
  await store(c.env).recordSiteMetric("contact_sent", "/contact").catch(() => undefined);
  return c.json({ ok: true, delivered: true });
});

const ALLOWED_METRIC_EVENTS = new Set(["page_view", "editor_open", "demo_interact", "doc_shared", "contact_sent"]);

app.post("/api/v1/metrics/event", async (c) => {
  const ua = c.req.header("User-Agent") || "";
  if (BOT_UA_RE.test(ua)) return c.json({ ok: true, ignored: true });
  const ip = clientIp(c.req.raw);
  const rl = checkRateLimit(`metric:${ip}`, "api");
  if (!rl.allowed) return c.json({ ok: true, throttled: true });
  const body = (await c.req.json().catch(() => ({}))) as { event?: string; path?: string };
  const ev = (body.event || "page_view").trim();
  if (!ALLOWED_METRIC_EVENTS.has(ev)) {
    return c.json({ error: { code: "bad_request", message: "Unsupported metric event." } }, 400);
  }
  const path = typeof body.path === "string" && body.path.startsWith("/") ? body.path.split("?")[0].slice(0, 120) : "/";
  await store(c.env).recordSiteMetric(ev, path).catch(() => undefined);
  return c.json({ ok: true });
});

app.get("/api/v1/metrics/summary", async (c) => {
  const gate = await requireIdentity(c.req.raw, c.env, "api");
  if (!gate.ok) return gate.response;
  if (!isAdministrator(gate.principal)) {
    return c.json({ error: { code: "forbidden", message: "Administrator access required." } }, 403);
  }
  const days = Math.max(1, Math.min(365, Number(c.req.query("days") || 30)));
  const summary = await store(c.env).getSiteMetricsSummary(days);
  return c.json({ days, ...summary });
});
app.get("/docs", (c) => {
  const url = new URL(c.req.url);
  if (isMainProdHost(url)) return c.redirect(`${DOCS_ORIGIN}/`, 301);
  return c.env.ASSETS.fetch(new Request(new URL("/docs.html", c.req.url), c.req.raw));
});

// ---------------------------------------------------------------------------
// Public Product Reviews (with optional R2 profile avatar), Newsletter & Live Site Content
// ---------------------------------------------------------------------------

const SITE_CONTENT_FIELDS: Array<{
  key: string;
  label: string;
  section: string;
  multiline?: boolean;
  maxLen: number;
  defaultValue: string;
}> = [
  {
    key: "announcement_banner",
    label: "Top Announcement Banner (optional)",
    section: "Banner",
    maxLen: 220,
    defaultValue: "",
  },
  {
    key: "hero_eyebrow",
    label: "Hero Eyebrow Label",
    section: "Hero",
    maxLen: 80,
    defaultValue: "Sovereign Collaborative Documents",
  },
  {
    key: "hero_title",
    label: "Hero Headline",
    section: "Hero",
    maxLen: 140,
    defaultValue: "Documents your organisation truly owns.",
  },
  {
    key: "hero_subtitle",
    label: "Hero Subtitle",
    section: "Hero",
    multiline: true,
    maxLen: 360,
    defaultValue:
      "Write, review, and share documents together in real time with complete control over where your data lives and which AI your team uses.",
  },
  {
    key: "sovereignty_title",
    label: "Sovereignty Section Headline",
    section: "Sovereignty",
    maxLen: 160,
    defaultValue: "Independent document infrastructure for Uganda, Africa, and beyond.",
  },
  {
    key: "sovereignty_subtitle",
    label: "Sovereignty Section Description",
    section: "Sovereignty",
    multiline: true,
    maxLen: 360,
    defaultValue:
      "Built for governments, universities, and companies that handle sensitive records and want modern collaboration without handing control to outside platforms.",
  },
  {
    key: "cta_title",
    label: "Bottom CTA Headline",
    section: "Call to Action",
    maxLen: 140,
    defaultValue: "Start writing on your own terms.",
  },
  {
    key: "cta_subtitle",
    label: "Bottom CTA Description",
    section: "Call to Action",
    multiline: true,
    maxLen: 320,
    defaultValue:
      "Open UgaDocs right now in your browser (no account required to try), or create a free workspace to save and share with your team.",
  },
  {
    key: "reviews_heading",
    label: "Reviews Dropdown Title",
    section: "Community",
    maxLen: 80,
    defaultValue: "Community Reviews",
  },
  {
    key: "newsletter_heading",
    label: "Newsletter Dropdown Title",
    section: "Community",
    maxLen: 80,
    defaultValue: "Subscribe to Newsletter",
  },
  {
    key: "footer_tagline",
    label: "Footer Tagline",
    section: "Footer",
    multiline: true,
    maxLen: 240,
    defaultValue: "Sovereign collaborative documents for teams, institutions, and governments. Zero third-party trackers.",
  },
];

const SITE_CONTENT_FIELD_MAP = new Map(SITE_CONTENT_FIELDS.map((f) => [f.key, f]));

app.get("/api/v1/site-content", async (c) => {
  const overrides = await store(c.env).getSiteContentMap().catch(() => ({} as Record<string, string>));
  const content: Record<string, string> = {};
  for (const f of SITE_CONTENT_FIELDS) {
    content[f.key] = overrides[f.key] !== undefined ? overrides[f.key] : f.defaultValue;
  }
  c.header("Cache-Control", "public, max-age=30");
  return c.json({ content });
});

app.get("/api/v1/reviews/avatar/:file", async (c) => {
  const file = c.req.param("file");
  if (!/^[a-z0-9_-]+\.(jpg|png|webp)$/i.test(file)) {
    return c.json({ error: { code: "not_found", message: "Avatar not found." } }, 404);
  }
  const obj = await c.env.UGADOCS_R2.get(`review-avatars/${file}`);
  if (!obj) {
    return c.json({ error: { code: "not_found", message: "Avatar not found." } }, 404);
  }
  const ct =
    obj.httpMetadata?.contentType ||
    (file.endsWith(".png") ? "image/png" : file.endsWith(".webp") ? "image/webp" : "image/jpeg");
  return new Response(obj.body, {
    status: 200,
    headers: {
      "Content-Type": ct,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
});

app.get("/api/v1/reviews", async (c) => {
  const limit = Math.max(1, Math.min(50, Number(c.req.query("limit") || 18)));
  const reviews = await store(c.env).listPublicProductReviews(limit);
  return c.json({
    reviews: reviews.map((r) => ({
      id: r.id,
      authorName: r.author_name,
      avatarUrl: r.avatar_url || null,
      rating: r.rating,
      reviewText: r.review_text,
      createdAt: r.created_at,
    })),
  });
});

app.post("/api/v1/reviews", async (c) => {
  const ip = clientIp(c.req.raw);
  const rl = await store(c.env)
    .consumeDistributedRateLimit(`reviews:${ip}`, 5, 10 * 60_000)
    .catch(() => checkRateLimit(ip, "auth"));
  if (!rl.allowed) {
    return c.json({ error: { code: "rate_limited", message: "Too many review submissions. Please try again later." } }, 429);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    email?: string;
    review?: string;
    rating?: number;
    avatarDataUrl?: string;
    website?: string;
  };
  if (body.website && body.website.trim().length > 0) {
    return c.json({ error: { code: "bad_request", message: "Invalid submission." } }, 400);
  }
  const name = (body.name || "").trim().slice(0, 80);
  const email = (body.email || "").trim().slice(0, 120);
  const reviewText = (body.review || "").trim().slice(0, 1000);
  const rating = Math.max(1, Math.min(5, Math.round(Number(body.rating || 5))));
  if (name.length < 2) {
    return c.json({ error: { code: "bad_request", message: "Please enter your name." } }, 400);
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.json({ error: { code: "bad_request", message: "Please enter a valid email address." } }, 400);
  }
  if (reviewText.length < 8) {
    return c.json({ error: { code: "bad_request", message: "Please write a short review (at least 8 characters)." } }, 400);
  }

  let avatarUrl: string | null = null;
  if (typeof body.avatarDataUrl === "string" && body.avatarDataUrl.trim().length > 0) {
    const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(body.avatarDataUrl.trim());
    if (!match) {
      return c.json({ error: { code: "bad_request", message: "Profile picture must be a JPEG, PNG, or WebP image." } }, 400);
    }
    const mime = match[1];
    const b64 = match[2];
    if (b64.length > 700_000) {
      return c.json({ error: { code: "bad_request", message: "Profile picture is too large (max 500 KB)." } }, 400);
    }
    const rawBin = atob(b64);
    const bytes = new Uint8Array(rawBin.length);
    for (let i = 0; i < rawBin.length; i++) bytes[i] = rawBin.charCodeAt(i);
    if (bytes.byteLength > 512 * 1024) {
      return c.json({ error: { code: "bad_request", message: "Profile picture is too large (max 500 KB)." } }, 400);
    }
    const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
    const filename = `${randomId("av", 10)}.${ext}`;
    await c.env.UGADOCS_R2.put(`review-avatars/${filename}`, bytes, {
      httpMetadata: { contentType: mime },
    });
    avatarUrl = `/api/v1/reviews/avatar/${filename}`;
  }

  const isVulgar = VULGAR_WORD_RE.test(`${name} ${reviewText}`);
  const created = await store(c.env).createProductReview({
    authorName: name,
    authorEmail: email,
    avatarUrl,
    rating,
    reviewText,
    flagged: isVulgar,
  });
  return c.json(
    {
      ok: true,
      moderated: isVulgar,
      message: isVulgar
        ? "Thank you! Your review has been held for moderation before appearing publicly."
        : "Thank you for your review! It is now live.",
      review: {
        id: created.id,
        authorName: created.author_name,
        avatarUrl: created.avatar_url || null,
        rating: created.rating,
        reviewText: created.review_text,
        status: created.status,
        createdAt: created.created_at,
      },
    },
    201,
  );
});

app.post("/api/v1/newsletter/subscribe", async (c) => {
  const ip = clientIp(c.req.raw);
  const rl = await store(c.env)
    .consumeDistributedRateLimit(`newsletter:${ip}`, 10, 10 * 60_000)
    .catch(() => checkRateLimit(ip, "auth"));
  if (!rl.allowed) {
    return c.json({ error: { code: "rate_limited", message: "Too many attempts. Please wait a few minutes." } }, 429);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    email?: string;
    name?: string;
    website?: string;
  };
  if (body.website && body.website.trim().length > 0) {
    return c.json({ error: { code: "bad_request", message: "Invalid submission." } }, 400);
  }
  const email = (body.email || "").trim().slice(0, 120);
  const name = (body.name || "").trim().slice(0, 80) || null;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.json({ error: { code: "bad_request", message: "Please enter a valid email address." } }, 400);
  }
  const sub = await store(c.env).upsertNewsletterSubscriber({ email, name, source: "newsletter" });
  const sendTask = notifyNewsletterSubscribers(c.env, {
    kind: "welcome",
    title: "Welcome to UgaDocs Updates",
    summary: "You are now subscribed to new blog posts, release notes, and changelog updates from UgaDocs.",
    url: `${BLOG_ORIGIN}/`,
    singleRecipient: { email: sub.email, unsubscribeToken: sub.unsubscribe_token },
  });
  try {
    c.executionCtx.waitUntil(sendTask);
  } catch {
    await sendTask;
  }
  return c.json({ ok: true, subscribed: true, message: "Subscribed! Updates will arrive from newsletter@ugadocs.dev." });
});

app.get("/api/v1/newsletter/unsubscribe", async (c) => {
  const token = (c.req.query("token") || "").trim();
  const removed = token ? await store(c.env).unsubscribeNewsletterByToken(token) : false;
  return c.html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Unsubscribe | UgaDocs</title><style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#faf9f6;color:#111915;display:grid;place-items:center;min-height:100vh;padding:20px}.card{max-width:440px;background:#fff;border:1px solid #e6e4de;border-radius:14px;padding:28px;text-align:center}.ribbon{height:4px;background:linear-gradient(90deg,#111 0 33.3%,#fcdc04 33.3% 66.6%,#d90000 66.6% 100%);border-radius:4px;margin-bottom:20px}h1{margin:0 0 8px;font-size:1.25rem}p{color:#4b5a52;line-height:1.55;font-size:0.95rem}a{display:inline-block;margin-top:14px;color:#0f5132;font-weight:700;text-decoration:none}</style></head><body><div class="card"><div class="ribbon"></div><h1>${removed ? "You have been unsubscribed" : "Unsubscribe link not found"}</h1><p>${removed ? "You will no longer receive blog or changelog emails from newsletter@ugadocs.dev." : "This link may have already been used or is invalid."}</p><a href="${MAIN_ORIGIN}/">Return to UgaDocs</a></div></body></html>`,
  );
});

app.get("/api/v1/templates", (c) => {
  return c.json({
    count: DOCUMENT_TEMPLATES.length,
    templates: DOCUMENT_TEMPLATES,
  });
});

// ---------------------------------------------------------------------------
// Public Blog (`/blog`, `/blog/:slug`) & Changelog (`/changelog`) CMS pages
// ---------------------------------------------------------------------------

const BOT_UA_RE = /bot|crawler|spider|slurp|facebookexternalhit|twitterbot|whatsapp|telegrambot|preview|curl|wget|headless/i;

app.get("/blog", async (c) => {
  const url = new URL(c.req.url);
  if (isMainProdHost(url) || isDocsHost(url)) return c.redirect(`${BLOG_ORIGIN}/`, 301);
  if (isBlogHost(url)) return c.redirect("/", 301);
  const db = store(c.env);
  const [posts, commentCounts] = await Promise.all([
    db.listCmsPosts({ kind: "blog", status: "published", limit: 50 }),
    db.listCmsCommentCounts(),
  ]);
  return c.html(renderBlogIndexPage(posts, commentCounts));
});
app.get("/blog/", (c) => {
  const url = new URL(c.req.url);
  if (isMainProdHost(url) || isDocsHost(url)) return c.redirect(`${BLOG_ORIGIN}/`, 301);
  if (isBlogHost(url)) return c.redirect("/", 301);
  return c.redirect("/blog", 301);
});

app.get("/blog/:slug", async (c) => {
  const url = new URL(c.req.url);
  const slug = c.req.param("slug");
  if (isMainProdHost(url) || isDocsHost(url)) return c.redirect(`${BLOG_ORIGIN}/${encodeURIComponent(slug)}`, 301);
  if (isBlogHost(url)) return c.redirect(`/${encodeURIComponent(slug)}`, 301);
  return renderBlogPostResponse(c, slug);
});

app.get("/changelog", async (c) => {
  const url = new URL(c.req.url);
  if (isMainProdHost(url) || isDocsHost(url)) return c.redirect(`${BLOG_ORIGIN}/changelog`, 301);
  const entries = await store(c.env).listCmsPosts({ kind: "changelog", status: "published", limit: 100 });
  return c.html(renderChangelogPage(entries));
});
app.get("/changelog/", (c) => {
  const url = new URL(c.req.url);
  if (isMainProdHost(url) || isDocsHost(url)) return c.redirect(`${BLOG_ORIGIN}/changelog`, 301);
  return c.redirect("/changelog", 301);
});

app.get("/media/:file", async (c) => {
  const file = c.req.param("file");
  if (!/^[a-z0-9_-]+\.(png|jpg|jpeg|webp|gif|avif)$/i.test(file)) {
    return c.json(buildError("media_not_found", "document", "Media asset not found."), 404);
  }
  const obj = await c.env.UGADOCS_R2.get(`cms/media/${file}`);
  if (!obj) {
    return c.json(buildError("media_not_found", "document", "Media asset not found."), 404);
  }
  const headers = new Headers();
  headers.set("Content-Type", obj.httpMetadata?.contentType || "application/octet-stream");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("X-Content-Type-Options", "nosniff");
  if (obj.httpEtag) headers.set("ETag", obj.httpEtag);
  return new Response(obj.body, { status: 200, headers });
});

app.get("/api/v1/cms/posts", async (c) => {
  const db = store(c.env);
  const kindParam = c.req.query("kind");
  const kind = kindParam === "blog" || kindParam === "changelog" ? kindParam : undefined;
  const [posts, commentCounts] = await Promise.all([
    db.listCmsPosts({ kind, status: "published", limit: 100 }),
    db.listCmsCommentCounts(),
  ]);
  return c.json({
    posts: posts.map((p) => ({
      id: p.id,
      kind: p.kind,
      slug: p.slug,
      title: p.title,
      summary: p.summary,
      versionTag: p.version_tag,
      category: p.category,
      authorName: p.author_name,
      readCount: Number(p.read_count ?? 0),
      commentCount: commentCounts[p.id] ?? 0,
      publishedAt: p.published_at,
      updatedAt: p.updated_at,
    })),
  });
});

app.post("/api/v1/cms/posts/:slug/read", async (c) => {
  const db = store(c.env);
  const post = await db.getCmsPostBySlug(c.req.param("slug"), true);
  if (!post || post.kind !== "blog") {
    return c.json({ error: { code: "not_found", message: "Blog post not found." } }, 404);
  }
  const rl = checkRateLimit(`blog-read-api:${clientIp(c.req.raw)}:${post.id}`, "api");
  if (!rl.allowed) {
    return c.json({ postId: post.id, slug: post.slug, readCount: Number(post.read_count ?? 0), throttled: true });
  }
  const readCount = await db.incrementCmsPostReads(post.id);
  return c.json({ postId: post.id, slug: post.slug, readCount });
});

app.get("/api/v1/cms/posts/:slug/comments", async (c) => {
  const db = store(c.env);
  const post = await db.getCmsPostBySlug(c.req.param("slug"), true);
  if (!post || post.kind !== "blog") {
    return c.json({ error: { code: "not_found", message: "Blog post not found." } }, 404);
  }
  const rows = await db.listCmsComments(post.id, 250);
  return c.json({
    postId: post.id,
    slug: post.slug,
    readCount: Number(post.read_count ?? 0),
    count: rows.length,
    comments: rows.map((r) => ({
      id: r.id,
      postId: r.post_id,
      parentId: r.parent_id,
      authorName: r.author_name,
      isMember: Boolean(r.author_user_id),
      body: r.body,
      createdAt: r.created_at,
    })),
  });
});

app.post("/api/v1/cms/posts/:slug/comments", async (c) => {
  const ip = clientIp(c.req.raw);
  const rl = checkRateLimit(`blog-comment:${ip}`, "auth");
  if (!rl.allowed) {
    return c.json(
      { error: { code: "rate_limited", message: `Too many comments. Retry in ${rl.retryAfterSec}s.` } },
      429,
    );
  }
  const db = store(c.env);
  const post = await db.getCmsPostBySlug(c.req.param("slug"), true);
  if (!post || post.kind !== "blog") {
    return c.json({ error: { code: "not_found", message: "Blog post not found." } }, 404);
  }
  const payload = await c.req
    .json<{ authorName?: string; body?: string; parentId?: string | null; website?: string }>()
    .catch(() => null);
  if (!payload || typeof payload.body !== "string") {
    return c.json({ error: { code: "bad_request", message: "Comment body is required." } }, 400);
  }
  if (payload.website && payload.website.trim().length > 0) {
    return c.json({ error: { code: "bad_request", message: "Invalid submission." } }, 400);
  }
  const principal = await resolvePrincipal(c.req.raw, c.env);
  const isSignedInUser = principal.kind === "user";
  const authorName = (payload.authorName?.trim() || (isSignedInUser ? principal.name : "")).slice(0, 60);
  if (authorName.length < 2) {
    return c.json({ error: { code: "bad_request", message: "Please provide a display name (at least 2 characters)." } }, 400);
  }
  try {
    const created = await db.createCmsComment({
      postId: post.id,
      parentId: payload.parentId ?? null,
      authorUserId: isSignedInUser ? principal.id : null,
      authorName,
      body: payload.body,
    });
    return c.json(
      {
        comment: {
          id: created.id,
          postId: created.post_id,
          parentId: created.parent_id,
          authorName: created.author_name,
          isMember: Boolean(created.author_user_id),
          body: created.body,
          createdAt: created.created_at,
        },
      },
      201,
    );
  } catch (err) {
    return c.json(
      { error: { code: "bad_request", message: err instanceof Error ? err.message : "Could not save comment." } },
      400,
    );
  }
});

app.get("/api/v1/cms/posts/:slug", async (c) => {
  const post = await store(c.env).getCmsPostBySlug(c.req.param("slug"), true);
  if (!post) return c.json(buildError("cms_post_not_found", "document", "Post not found."), 404);
  return c.json({ post });
});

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
      metadata: "cloudflare-d1",
      d1Configured: Boolean(c.env.UGADOCS_DB),
      primary: "cloudflare-r2",
      r2Configured: Boolean(c.env.UGADOCS_R2),
      durableObjects: true,
    },
    ai: {
      mode: "org-or-personal",
      orgConfigured: hasOrgAiConfig(c.env),
      byokProviders: AI_PROVIDER_CATALOG.map((p) => p.id),
    },
  });
});

app.get("/api/v1/health", (c) => c.redirect("/health", 307));

// Compatibility health endpoint used by `/workspace.html`
app.get("/healthz", (c) =>
  c.json({
    ok: true,
    status: "ok",
    service: "ugadocs-hub",
    name: c.env.ECOSYSTEM_NAME || "Ugadocs Agentic Ecosystem",
    version: c.env.ECOSYSTEM_VERSION || "2.0.0",
  }),
);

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
    capabilities: ["documents", "search", "templates", "fields", "files", "collaboration", "embed", "ai-org-byok", "codemode", "rbac", "teams"],
    docs: `${origin}/mcp-docs`,
    oauthProtectedResource: `${origin}/.well-known/oauth-protected-resource`,
  });
});

// RFC 9728 OAuth 2.0 Protected Resource Metadata for MCP clients (Claude, Cursor, Windsurf).
app.get("/.well-known/oauth-protected-resource", (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    resource: `${origin}/mcp`,
    bearer_methods_supported: ["header"],
    scopes_supported: [
      "documents:read",
      "documents:write",
      "fields:fill",
      "files:read",
      "files:write",
      "ai:invoke",
      "mcp:call",
      "codemode:exec",
    ],
    resource_documentation: `${origin}/docs`,
    resource_name: "Ugadocs MCP Server",
  });
});

function serializeWorkspace(w: {
  id: string;
  name: string;
  slug: string | null;
  kind?: string;
  owner_user_id: string;
  org_ai_base_url?: string | null;
  org_ai_model?: string | null;
  org_ai_api_key?: string | null;
  created_at: string;
  updated_at: string;
  member_role?: string;
}) {
  return {
    id: w.id,
    name: w.name,
    slug: w.slug,
    kind: w.kind || "personal",
    ownerUserId: w.owner_user_id,
    role: w.member_role || "owner",
    orgAiConfigured: Boolean(w.org_ai_base_url),
    orgAiBaseUrl: w.org_ai_base_url || null,
    orgAiModel: w.org_ai_model || null,
    orgAiHasKey: Boolean(w.org_ai_api_key),
    createdAt: w.created_at,
    updatedAt: w.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Authentication, Sessions & Scoped AI Agent Tokens (RBAC)
// ---------------------------------------------------------------------------

app.post("/api/auth/register", async (c) => {
  const ip = clientIp(c.req.raw);
  const rl = await store(c.env).consumeDistributedRateLimit(`auth:register:${ip}`, 15, 60_000).catch(() => checkRateLimit(ip, "auth"));
  if (!rl.allowed) return c.json({ error: { code: "rate_limited", message: "Too many auth attempts." } }, 429);
  const body = (await c.req.json().catch(() => ({}))) as {
    email?: string;
    password?: string;
    name?: string;
    display_name?: string;
    accountType?: "individual" | "team";
    teamName?: string;
    inviteToken?: string;
  };
  try {
    const res = await authService(c.env).register({
      email: body.email || "",
      password: body.password || "",
      name: body.name || body.display_name,
      accountType: body.accountType,
      teamName: body.teamName,
      inviteToken: body.inviteToken,
    });
    setSessionCookie(c, res.token);

    // Send sign-up email verification ONLY on registration (10-min single-use link from amanya@ugadocs.dev)
    let verificationSent = false;
    try {
      const origin = new URL(c.req.url).origin;
      const { rawToken } = await store(c.env).createAuthActionToken({
        userId: res.user.id,
        purpose: "email_verify",
        ttlMs: 10 * 60 * 1000,
      });
      const activationUrl = `${origin}/verify-email?token=${encodeURIComponent(rawToken)}`;
      const emailPayload = renderEmailVerificationEmail({
        recipientName: res.user.name,
        recipientEmail: res.user.email,
        activationUrl,
        expiresMinutes: 10,
      });
      const mailRes = await sendMail(
        {
          provider: "cloudflare",
          fromEmail: c.env.EMAIL_FROM || "amanya@ugadocs.dev",
          fromName: c.env.EMAIL_FROM_NAME || "UgaDocs",
        },
        {
          to: [res.user.email],
          subject: emailPayload.subject,
          text: emailPayload.text,
          html: emailPayload.html,
        },
        fetch,
        c.env.EMAIL,
      );
      verificationSent = mailRes.delivered;
    } catch {}

    // Auto-enroll new account in newsletter updates and send welcome note from newsletter@ugadocs.dev
    try {
      const sub = await store(c.env).upsertNewsletterSubscriber({
        email: res.user.email,
        name: res.user.name,
        source: "signup",
      });
      const welcomeTask = notifyNewsletterSubscribers(c.env, {
        kind: "welcome",
        title: `Welcome to UgaDocs, ${res.user.name}`,
        summary: "Your account is ready. You will also receive occasional blog posts and changelog release notes from newsletter@ugadocs.dev.",
        url: `${MAIN_ORIGIN}/editor.html`,
        singleRecipient: { email: sub.email, unsubscribeToken: sub.unsubscribe_token },
      });
      try {
        c.executionCtx.waitUntil(welcomeTask);
      } catch {
        // Ignore in test runtimes without executionCtx
      }
    } catch {}

    await store(c.env)
      .recordAudit({
        workspaceId: res.workspace.id,
        actorUserId: res.user.id,
        actorLabel: res.user.name,
        action: "auth.registered",
        detail: {
          email: res.user.email,
          accountType: body.accountType || "individual",
          workspaceId: res.workspace.id,
          verificationSent,
        },
        ip: clientIp(c.req.raw),
      })
      .catch(() => undefined);
    return c.json(
      {
        user: res.user,
        token: res.token,
        verificationSent,
        verificationExpiresInMinutes: 10,
        workspace: serializeWorkspace(res.workspace),
        workspaces: res.workspaces.map(serializeWorkspace),
      },
      201,
    );
  } catch (err) {
    return c.json({ error: { code: "register_failed", message: err instanceof Error ? err.message : String(err) } }, 400);
  }
});

function renderAuthActionHtml(title: string, heading: string, message: string, ok: boolean): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)} | UgaDocs</title>
  <link rel="icon" href="/opendoc-mark.svg" type="image/svg+xml" />
  <link rel="stylesheet" href="/site.css" />
  <script src="/site.js"></script>
</head>
<body>
  <div class="ug-ribbon" aria-hidden="true"></div>
  <main style="min-height:92vh;display:grid;place-items:center;padding:24px;">
    <section class="card" style="max-width:460px;width:100%;text-align:center;padding:36px 28px;">
      <img src="/brand-icon.png" alt="UgaDocs" width="44" height="44" style="border-radius:10px;margin-bottom:14px;" />
      <div class="eyebrow" style="${ok ? "" : "background:var(--danger-soft);color:var(--danger);"}">${ok ? "Email Verified" : "Activation Notice"}</div>
      <h1 style="font-size:1.55rem;margin-bottom:10px;">${esc(heading)}</h1>
      <p style="margin-bottom:24px;color:var(--muted);">${esc(message)}</p>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
        <a class="btn btn-primary" href="${ok ? "/workspace.html" : "/signin"}">${ok ? "Continue to UgaDocs" : "Go to Sign in"}</a>
        <a class="btn btn-secondary" href="/">Back Home</a>
      </div>
    </section>
  </main>
</body>
</html>`;
}

app.get("/verify-email", async (c) => {
  const token = (c.req.query("token") || "").trim();
  if (!token) {
    return c.html(
      renderAuthActionHtml(
        "Missing Activation Link",
        "Activation link is incomplete",
        "Please open the full activation link from your UgaDocs sign-up email.",
        false,
      ),
      400,
    );
  }
  const db = store(c.env);
  const result = await db.consumeAuthActionToken(token, "email_verify");
  if (!result.ok) {
    const msg =
      result.reason === "used"
        ? "This activation link has already been used. Sign in to continue."
        : result.reason === "expired"
          ? "This activation link expired after 10 minutes. Sign in to request a fresh link."
          : "This activation link is invalid.";
    return c.html(renderAuthActionHtml("Activation Link Unavailable", "Could not activate account", msg, false), 400);
  }
  await db.markUserEmailVerified(result.userId);
  return c.html(
    renderAuthActionHtml(
      "Account Activated",
      "Your email is verified",
      "Your UgaDocs account is now active. This single-use activation link has been invalidated.",
      true,
    ),
  );
});

app.post("/api/auth/verify-email", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { token?: string };
  const token = (body.token || "").trim();
  if (!token) return c.json({ error: { code: "bad_request", message: "Verification token is required." } }, 400);
  const db = store(c.env);
  const result = await db.consumeAuthActionToken(token, "email_verify");
  if (!result.ok) {
    const message =
      result.reason === "used"
        ? "Activation link has already been used."
        : result.reason === "expired"
          ? "Activation link expired (10-minute limit)."
          : "Invalid activation token.";
    return c.json({ error: { code: `token_${result.reason}`, message } }, 400);
  }
  await db.markUserEmailVerified(result.userId);
  return c.json({ verified: true });
});

app.post("/api/auth/resend-verification", async (c) => {
  const ip = clientIp(c.req.raw);
  const rl = await store(c.env).consumeDistributedRateLimit(`auth:resend:${ip}`, 5, 60_000).catch(() => checkRateLimit(ip, "auth"));
  if (!rl.allowed) return c.json({ error: { code: "rate_limited", message: "Too many verification requests. Please wait a minute." } }, 429);
  const gate = await requireIdentity(c.req.raw, c.env, "auth");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const user = await db.getUserById(gate.principal.id);
  if (!user) return c.json({ error: { code: "not_found", message: "Account not found." } }, 404);
  if (user.email_verified_at) return c.json({ alreadyVerified: true, sent: false });
  const origin = new URL(c.req.url).origin;
  const { rawToken } = await db.createAuthActionToken({
    userId: user.id,
    purpose: "email_verify",
    ttlMs: 10 * 60 * 1000,
  });
  const activationUrl = `${origin}/verify-email?token=${encodeURIComponent(rawToken)}`;
  const emailPayload = renderEmailVerificationEmail({
    recipientName: user.name,
    recipientEmail: user.email,
    activationUrl,
    expiresMinutes: 10,
  });
  const mailRes = await sendMail(
    {
      provider: "cloudflare",
      fromEmail: c.env.EMAIL_FROM || "amanya@ugadocs.dev",
      fromName: c.env.EMAIL_FROM_NAME || "UgaDocs",
    },
    { to: [user.email], subject: emailPayload.subject, text: emailPayload.text, html: emailPayload.html },
    fetch,
    c.env.EMAIL,
  );
  return c.json({ sent: mailRes.delivered, expiresInMinutes: 10 });
});

app.post("/api/auth/forgot-password", async (c) => {
  const ip = clientIp(c.req.raw);
  const rl = await store(c.env).consumeDistributedRateLimit(`auth:forgot:${ip}`, 6, 60_000).catch(() => checkRateLimit(ip, "auth"));
  if (!rl.allowed) return c.json({ error: { code: "rate_limited", message: "Too many reset requests. Please wait." } }, 429);
  const body = (await c.req.json().catch(() => ({}))) as { email?: string };
  const email = (body.email || "").trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.json({ error: { code: "bad_request", message: "Enter a valid email address." } }, 400);
  }
  const db = store(c.env);
  const user = await authService(c.env).findUserByEmail(email);
  if (user && user.status === "active") {
    try {
      const origin = new URL(c.req.url).origin;
      const { rawToken } = await db.createAuthActionToken({
        userId: user.id,
        purpose: "password_reset",
        ttlMs: 10 * 60 * 1000,
      });
      const resetUrl = `${origin}/signin?reset=${encodeURIComponent(rawToken)}`;
      const emailPayload = renderPasswordResetEmail({
        recipientName: user.name,
        recipientEmail: user.email,
        resetUrl,
        expiresMinutes: 10,
      });
      await sendMail(
        {
          provider: "cloudflare",
          fromEmail: c.env.EMAIL_FROM || "amanya@ugadocs.dev",
          fromName: c.env.EMAIL_FROM_NAME || "UgaDocs",
        },
        { to: [user.email], subject: emailPayload.subject, text: emailPayload.text, html: emailPayload.html },
        fetch,
        c.env.EMAIL,
      );
    } catch {}
  }
  return c.json({
    ok: true,
    expiresInMinutes: 10,
    message: "If an account exists for that email, a 10-minute single-use password reset link has been sent from amanya@ugadocs.dev.",
  });
});

app.post("/api/auth/reset-password", async (c) => {
  const ip = clientIp(c.req.raw);
  const rl = await store(c.env).consumeDistributedRateLimit(`auth:reset:${ip}`, 10, 60_000).catch(() => checkRateLimit(ip, "auth"));
  if (!rl.allowed) return c.json({ error: { code: "rate_limited", message: "Too many reset attempts. Please wait." } }, 429);
  const body = (await c.req.json().catch(() => ({}))) as { token?: string; password?: string };
  const token = (body.token || "").trim();
  const password = body.password || "";
  if (!token) return c.json({ error: { code: "bad_request", message: "Reset token is required." } }, 400);
  if (password.length < 10) {
    return c.json({ error: { code: "weak_password", message: "New password must be at least 10 characters long." } }, 400);
  }
  const db = store(c.env);
  const consumed = await db.consumeAuthActionToken(token, "password_reset");
  if (!consumed.ok) {
    const message =
      consumed.reason === "used"
        ? "This password reset link has already been used."
        : consumed.reason === "expired"
          ? "This password reset link expired after 10 minutes. Request a new one."
          : "Invalid password reset link.";
    return c.json({ error: { code: `token_${consumed.reason}`, message } }, 400);
  }
  const hashed = await hashPassword(password);
  await db.updateUserPasswordAndRevokeSessions(consumed.userId, hashed.hash, hashed.salt);
  return c.json({ ok: true, message: "Password updated. You can now sign in with your new password." });
});

app.post("/api/auth/login", async (c) => {
  const ip = clientIp(c.req.raw);
  const rl = await store(c.env).consumeDistributedRateLimit(`auth:login:${ip}`, 20, 60_000).catch(() => checkRateLimit(ip, "auth"));
  if (!rl.allowed) return c.json({ error: { code: "rate_limited", message: "Too many auth attempts." } }, 429);
  const body = (await c.req.json().catch(() => ({}))) as { email?: string; password?: string };
  try {
    const res = await authService(c.env).login({ email: body.email || "", password: body.password || "" });
    setSessionCookie(c, res.token);
    return c.json(res);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.startsWith("This account is not active") ? 403 : 401;
    return c.json({ error: { code: "invalid_credentials", message } }, status);
  }
});

app.post("/api/auth/logout", async (c) => {
  const token = extractBearerToken(c.req.raw);
  if (token) await authService(c.env).logout(token);
  c.header("Set-Cookie", "ugadocs_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
  return c.json({ ok: true });
});

app.get("/api/auth/me", async (c) => {
  const principal = await resolvePrincipal(c.req.raw, c.env);
  const db = store(c.env);
  const user = principal.kind === "user" ? await db.getUserById(principal.id) : null;
  const workspaces = principal.kind === "user" ? (await db.listWorkspacesForUser(principal.id)).map(serializeWorkspace) : [];
  return c.json({
    principal,
    user: user
      ? {
          id: user.id,
          email: user.email,
          name: user.name,
          initials: user.initials,
          color: user.color,
          role: user.role,
          platformRole: user.platform_role,
          status: user.status,
          createdAt: user.created_at,
        }
      : null,
    workspaces,
    deploymentOrgAiConfigured: hasOrgAiConfig(c.env),
  });
});

// ---------------------------------------------------------------------------
// Workspaces, Teams, Invitations & Organisational AI Settings
// ---------------------------------------------------------------------------

app.get("/api/v1/workspaces", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const rows =
    gate.principal.kind === "user"
      ? await db.listWorkspacesForUser(gate.principal.id)
      : (await db.listAllWorkspaces(200)).map((w) => ({ ...w, member_role: "owner" }));
  return c.json({ workspaces: rows.map(serializeWorkspace) });
});

app.post("/api/v1/workspaces", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  if (gate.principal.kind !== "user") {
    return c.json({ error: { code: "forbidden", message: "Sign in as a user account to create a team workspace." } }, 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as { name?: string; slug?: string };
  try {
    const workspace = await authService(c.env).createTeamWorkspace(gate.principal, body.name || "", body.slug);
    await store(c.env)
      .recordAudit({
        workspaceId: workspace.id,
        actorUserId: gate.principal.id,
        actorLabel: gate.principal.name,
        action: "workspace.created",
        detail: { name: workspace.name, slug: workspace.slug, kind: workspace.kind },
        ip: clientIp(c.req.raw),
      })
      .catch(() => undefined);
    return c.json({ workspace: serializeWorkspace({ ...workspace, member_role: "owner" }) }, 201);
  } catch (err) {
    return c.json({ error: { code: "invalid_request", message: err instanceof Error ? err.message : String(err) } }, 400);
  }
});

async function dispatchWorkspaceEmail(
  env: Env,
  db: D1Store,
  workspaceId: string,
  msg: MailMessage,
): Promise<MailDeliveryResult | null> {
  const custom = await db.getWorkspaceMail(workspaceId);
  if (custom && custom.enabled) {
    const apiKey = await decryptSecret(custom.api_key_enc, env.GRANT_SIGNING_SECRET, "mail").catch(() => null);
    return sendMail(
      {
        provider: custom.provider,
        fromEmail: custom.from_email,
        fromName: custom.from_name,
        endpointUrl: custom.endpoint_url,
        apiKey,
      },
      msg,
      fetch,
      env.EMAIL,
    );
  }
  if (env.EMAIL && typeof env.EMAIL.send === "function") {
    return sendMail(
      {
        provider: "cloudflare",
        fromEmail: env.EMAIL_FROM || "invites@ugadocs.dev",
        fromName: env.EMAIL_FROM_NAME || "Ugadocs",
      },
      msg,
      fetch,
      env.EMAIL,
    );
  }
  return null;
}

function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  if (!domain) return "***";
  const prefix = local.length <= 2 ? local[0] || "*" : `${local.slice(0, 2)}***`;
  return `${prefix}@${domain}`;
}

app.get("/api/v1/workspaces/invites/preview", async (c) => {
  const rawToken = (c.req.query("token") || "").trim();
  if (!rawToken || rawToken.length < 12) {
    return c.json({ valid: false, reason: "invalid_token" }, 400);
  }
  const db = store(c.env);
  const hash = await sha256Hex(rawToken);
  const inv = await db.getWorkspaceInviteByHash(hash);
  if (!inv) return c.json({ valid: false, reason: "not_found" }, 404);
  const ws = await db.getWorkspaceById(inv.workspace_id);
  const inviter = inv.invited_by ? await db.getUserById(inv.invited_by) : null;
  const expired = new Date(inv.expires_at).getTime() < Date.now();
  const used = Boolean(inv.accepted_at);
  const rejected = Boolean(inv.rejected_at);
  const revoked = Boolean(inv.revoked_at);
  return c.json({
    valid: !expired && !used && !rejected && !revoked,
    workspaceName: ws?.name || "Ugadocs Team Workspace",
    inviterName: inviter?.name || "A workspace owner",
    role: inv.role,
    maskedEmail: maskEmail(inv.email),
    expiresAt: inv.expires_at,
    expired,
    used,
    rejected,
    revoked,
  });
});

app.post("/api/v1/workspaces/invites/reject", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { token?: string };
  const rawToken = (body.token || "").trim();
  if (!rawToken || rawToken.length < 12) {
    return c.json({ error: { code: "invalid_request", message: "Invitation token is required." } }, 400);
  }
  const db = store(c.env);
  const hash = await sha256Hex(rawToken);
  const inv = await db.getWorkspaceInviteByHash(hash);
  if (!inv) return c.json({ error: { code: "not_found", message: "Invitation not found." } }, 404);
  if (inv.accepted_at) return c.json({ error: { code: "invite_already_accepted", message: "This invitation was already accepted." } }, 409);
  if (inv.revoked_at) return c.json({ error: { code: "invite_revoked", message: "This invitation was cancelled." } }, 410);
  if (inv.rejected_at) return c.json({ rejected: true, alreadyRejected: true });

  await db.markWorkspaceInviteRejected(inv.id);
  await db
    .recordAudit({
      workspaceId: inv.workspace_id,
      actorUserId: null,
      actorLabel: inv.email,
      action: "workspace.invite.rejected",
      detail: { inviteId: inv.id, email: inv.email, role: inv.role },
      ip: clientIp(c.req.raw),
    })
    .catch(() => undefined);

  return c.json({ rejected: true, email: maskEmail(inv.email) });
});

app.post("/api/v1/workspaces/invites/accept", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "auth");
  if (!gate.ok) return gate.response;
  if (gate.principal.kind !== "user") {
    return c.json({ error: { code: "forbidden", message: "Sign in as a user account to accept an invitation." } }, 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as { token?: string };
  if (!body.token?.trim()) {
    return c.json({ error: { code: "invalid_request", message: "Invitation `token` is required." } }, 400);
  }
  const db = store(c.env);
  const user = await db.getUserById(gate.principal.id);
  if (!user) return c.json({ error: { code: "unauthorized", message: "User not found." } }, 401);
  try {
    const joined = await authService(c.env).acceptWorkspaceInvite(user, body.token);
    await db
      .recordAudit({
        workspaceId: joined.workspace.id,
        actorUserId: user.id,
        actorLabel: user.name,
        action: "workspace.invite.accepted",
        detail: { email: user.email, role: joined.role },
        ip: clientIp(c.req.raw),
      })
      .catch(() => undefined);
    const origin = new URL(c.req.url).origin;
    const welcome = renderTeamJoinedEmail({
      workspaceName: joined.workspace.name,
      memberName: user.name,
      role: joined.role,
      workspaceUrl: `${origin}/workspace.html?joined=${encodeURIComponent(joined.workspace.id)}`,
    });
    const sendWelcome = dispatchWorkspaceEmail(c.env, db, joined.workspace.id, {
      to: [user.email],
      subject: welcome.subject,
      html: welcome.html,
      text: welcome.text,
    }).catch(() => null);
    try {
      c.executionCtx.waitUntil(sendWelcome);
    } catch {
      await sendWelcome;
    }
    return c.json({
      accepted: true,
      role: joined.role,
      workspace: serializeWorkspace({ ...joined.workspace, member_role: joined.role }),
    });
  } catch (err) {
    return c.json({ error: { code: "invite_failed", message: err instanceof Error ? err.message : String(err) } }, 400);
  }
});

app.get("/api/v1/workspaces/:id/members", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json({ error: { code: "not_found", message: "Workspace not found." } }, 404);
  const role = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (!role) return c.json({ error: { code: "forbidden", message: "No access to this workspace." } }, 403);
  const members = await db.listMembers(ws.id);
  const isOwner = role === "owner";
  const allInvites = isOwner ? await db.listAllWorkspaceInvites(ws.id) : [];
  const nowMs = Date.now();
  const serializeInvite = (i: {
    id: string;
    email: string;
    role: string;
    expires_at: string;
    created_at: string;
    accepted_at: string | null;
    rejected_at: string | null;
    revoked_at: string | null;
  }) => {
    let status: "pending" | "accepted" | "rejected" | "revoked" | "expired" = "pending";
    if (i.accepted_at) status = "accepted";
    else if (i.rejected_at) status = "rejected";
    else if (i.revoked_at) status = "revoked";
    else if (new Date(i.expires_at).getTime() < nowMs) status = "expired";
    return {
      id: i.id,
      email: i.email,
      role: i.role,
      status,
      expiresAt: i.expires_at,
      createdAt: i.created_at,
      acceptedAt: i.accepted_at,
      rejectedAt: i.rejected_at,
      revokedAt: i.revoked_at,
    };
  };
  return c.json({
    workspace: serializeWorkspace({ ...ws, member_role: role }),
    isOwner,
    members: members.map((m) => ({ userId: m.user_id, email: m.email, name: m.name, role: m.role, joinedAt: m.created_at })),
    invites: allInvites.map(serializeInvite),
  });
});

app.get("/api/v1/workspaces/:id/activity", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json(buildError("workspace_not_found", "workspace", "Workspace not found."), 404);
  const role = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (role !== "owner") {
    return c.json(
      buildError("workspace_owner_required", "authorization", "Only workspace owners can view the document views and activity log."),
      403,
    );
  }
  const limit = Math.max(1, Math.min(200, Number(c.req.query("limit") || 100)));
  const events = await db.listWorkspaceAudit(ws.id, limit);
  const docs = await db.listDocuments(ws.id);
  const docTitleById = new Map(docs.map((d) => [d.id, d.title]));
  const serialized = events.map((e) => {
    let detail: Record<string, unknown> = {};
    try {
      detail = JSON.parse(e.detail_json || "{}") as Record<string, unknown>;
    } catch {}
    const docTitle = (typeof detail.title === "string" && detail.title) || (e.document_id ? docTitleById.get(e.document_id) || null : null);
    return {
      id: e.id,
      action: e.action,
      actor: e.actor_label,
      documentId: e.document_id,
      documentTitle: docTitle,
      detail,
      createdAt: e.created_at,
    };
  });

  if (c.req.query("format") === "csv") {
    const csvCell = (val: unknown) => {
      const s = String(val ?? "");
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = "id,createdAt,action,actor,documentId,documentTitle,detail";
    const rows = serialized.map((ev) =>
      [ev.id, ev.createdAt, ev.action, ev.actor, ev.documentId ?? "", ev.documentTitle ?? "", JSON.stringify(ev.detail)]
        .map(csvCell)
        .join(","),
    );
    return new Response([header, ...rows].join("\r\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="ugadocs-audit-${ws.slug || ws.id}.csv"`,
      },
    });
  }

  return c.json({
    workspaceId: ws.id,
    events: serialized,
  });
});

app.get("/api/v1/workspaces/:id/audit/verify", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json(buildError("workspace_not_found", "workspace", "Workspace not found."), 404);
  const role = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (role !== "owner") {
    return c.json(buildError("workspace_owner_required", "authorization", "Only workspace owners can verify the audit chain."), 403);
  }
  const result = await db.verifyWorkspaceAuditChain(ws.id);
  return c.json({ workspaceId: ws.id, ...result });
});

app.get("/api/v1/organizations", async (c) => {
  const gate = await requireIdentity(c.req.raw, c.env, "api");
  if (!gate.ok) return gate.response;
  const orgs = await store(c.env).listOrganizationsForUser(gate.principal.id);
  return c.json({
    organizations: orgs.map((o) => ({
      id: o.id,
      name: o.name,
      slug: o.slug,
      allowedDomains: JSON.parse(o.allowed_domains_json || "[]"),
      enforceOrgAiOnly: Boolean(o.enforce_org_ai_only),
      status: o.status,
      role: o.member_role,
      createdAt: o.created_at,
    })),
  });
});

app.post("/api/v1/organizations", async (c) => {
  const gate = await requireIdentity(c.req.raw, c.env, "api");
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    slug?: string;
    allowedDomains?: string[];
    enforceOrgAiOnly?: boolean;
  };
  try {
    const org = await store(c.env).createOrganization({
      name: body.name || "",
      slug: body.slug,
      allowedDomains: body.allowedDomains,
      enforceOrgAiOnly: Boolean(body.enforceOrgAiOnly),
      ownerUserId: gate.principal.id,
    });
    return c.json(
      {
        organization: {
          id: org.id,
          name: org.name,
          slug: org.slug,
          allowedDomains: JSON.parse(org.allowed_domains_json || "[]"),
          enforceOrgAiOnly: Boolean(org.enforce_org_ai_only),
          status: org.status,
          role: "owner",
          createdAt: org.created_at,
        },
      },
      201,
    );
  } catch (err) {
    return c.json({ error: { code: "bad_request", message: err instanceof Error ? err.message : "Invalid organization." } }, 400);
  }
});

app.post("/api/v1/workspaces/:id/invites", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json({ error: { code: "not_found", message: "Workspace not found." } }, 404);
  if (ws.kind !== "team") {
    return c.json({ error: { code: "invalid_request", message: "Invitations are only supported on team workspaces. Create a team workspace first." } }, 400);
  }
  const callerRole = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (callerRole !== "owner") {
    return c.json({ error: { code: "forbidden", message: "Only workspace owners can invite team members." } }, 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as { email?: string; role?: EmbedRole; expiresInDays?: number };
  const email = (body.email || "").trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.json(
      buildError("invite_email_invalid", "validation", "A valid teammate email address is required.", {
        field: "email",
        action: "Provide a valid email address such as name@company.com.",
      }),
      400,
    );
  }
  // Enforce workspace domain guardrails if configured.
  const policy = await db.getWorkspacePolicy(ws.id);
  if (policy) {
    const allowedDomains = JSON.parse(policy.allowed_email_domains_json || "[]") as string[];
    const emailDomain = email.split("@")[1] || "";
    if (allowedDomains.length > 0 && !allowedDomains.includes(emailDomain)) {
      return c.json(
        buildError(
          "domain_guardrail_blocked",
          "policy",
          `Invitations for "${ws.name}" are restricted to: ${allowedDomains.join(", ")}.`,
          { field: "email", action: "Invite a teammate using an approved organisational email domain or update workspace domain guardrails." },
        ),
        403,
      );
    }
  }
  const invitedRole = delegableRole(body.role || "editor", "owner");
  const rawToken = randomId("ugdoc_inv", 24);
  const tokenHash = await sha256Hex(rawToken);
  const ttlDays = Math.max(1, Math.min(30, Number(body.expiresInDays) || 7));
  const expiresAt = new Date(Date.now() + ttlDays * 86_400_000).toISOString();
  const invite = await db.createWorkspaceInvite({
    workspaceId: ws.id,
    email,
    role: invitedRole,
    tokenHash,
    invitedBy: gate.principal.id,
    expiresAt,
  });
  const origin = new URL(c.req.url).origin;
  const inviteUrl = `${origin}/signin?invite=${encodeURIComponent(rawToken)}`;
  const emailTpl = renderTeamInviteEmail({
    workspaceName: ws.name,
    inviterName: gate.principal.name,
    recipientEmail: email,
    role: invitedRole,
    inviteUrl,
    expiresAt: invite.expires_at,
  });
  const emailDelivery = await dispatchWorkspaceEmail(c.env, db, ws.id, {
    to: [email],
    subject: emailTpl.subject,
    html: emailTpl.html,
    text: emailTpl.text,
    headers: { "X-Entity-Ref-ID": invite.id },
  });

  await db
    .recordAudit({
      workspaceId: ws.id,
      actorUserId: gate.principal.kind === "user" ? gate.principal.id : null,
      actorLabel: gate.principal.name,
      action: "workspace.invite.sent",
      detail: {
        inviteId: invite.id,
        email,
        role: invitedRole,
        delivered: Boolean(emailDelivery?.delivered),
        provider: emailDelivery?.provider || "link-only",
      },
      ip: clientIp(c.req.raw),
    })
    .catch(() => undefined);

  return c.json(
    {
      invite: { id: invite.id, workspaceId: ws.id, email: invite.email, role: invite.role, expiresAt: invite.expires_at },
      inviteToken: rawToken,
      inviteUrl,
      emailDelivery: emailDelivery ?? {
        delivered: false,
        provider: "cloudflare",
        status: 0,
        error: "No email transport configured; share the inviteUrl directly.",
      },
    },
    201,
  );
});

app.post("/api/v1/workspaces/:id/invites/:inviteId/resend", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json(buildError("workspace_not_found", "workspace", "Workspace not found."), 404);
  const callerRole = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (callerRole !== "owner") {
    return c.json(buildError("workspace_owner_required", "authorization", "Only workspace owners can resend invitations."), 403);
  }
  const existing = await db.getWorkspaceInviteById(ws.id, c.req.param("inviteId"));
  if (!existing || existing.accepted_at || existing.revoked_at) {
    return c.json(buildError("invite_not_found", "validation", "Pending invitation not found."), 404);
  }
  const rawToken = randomId("ugdoc_inv", 24);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const updated = await db.rotateWorkspaceInviteToken(ws.id, existing.id, tokenHash, expiresAt);
  if (!updated) {
    return c.json(buildError("invite_not_found", "validation", "Invitation could not be updated."), 404);
  }
  const origin = new URL(c.req.url).origin;
  const inviteUrl = `${origin}/signin?invite=${encodeURIComponent(rawToken)}`;
  const emailTpl = renderTeamInviteEmail({
    workspaceName: ws.name,
    inviterName: gate.principal.name,
    recipientEmail: updated.email,
    role: updated.role,
    inviteUrl,
    expiresAt: updated.expires_at,
  });
  const emailDelivery = await dispatchWorkspaceEmail(c.env, db, ws.id, {
    to: [updated.email],
    subject: emailTpl.subject,
    html: emailTpl.html,
    text: emailTpl.text,
    headers: { "X-Entity-Ref-ID": updated.id },
  });
  await db
    .recordAudit({
      workspaceId: ws.id,
      actorUserId: gate.principal.kind === "user" ? gate.principal.id : null,
      actorLabel: gate.principal.name,
      action: "workspace.invite.resent",
      detail: {
        inviteId: updated.id,
        email: updated.email,
        delivered: Boolean(emailDelivery?.delivered),
        provider: emailDelivery?.provider || "link-only",
      },
      ip: clientIp(c.req.raw),
    })
    .catch(() => undefined);

  return c.json({
    invite: { id: updated.id, workspaceId: ws.id, email: updated.email, role: updated.role, expiresAt: updated.expires_at },
    inviteToken: rawToken,
    inviteUrl,
    emailDelivery: emailDelivery ?? {
      delivered: false,
      provider: "cloudflare",
      status: 0,
      error: "No email transport configured; share the inviteUrl directly.",
    },
  });
});

app.delete("/api/v1/workspaces/:id/invites/:inviteId", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json({ error: { code: "not_found", message: "Workspace not found." } }, 404);
  const callerRole = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (callerRole !== "owner") {
    return c.json({ error: { code: "forbidden", message: "Only workspace owners can revoke invitations." } }, 403);
  }
  const revoked = await db.revokeWorkspaceInvite(ws.id, c.req.param("inviteId"));
  return c.json({ revoked }, revoked ? 200 : 404);
});

app.delete("/api/v1/workspaces/:id/members/:userId", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json({ error: { code: "not_found", message: "Workspace not found." } }, 404);
  const callerRole = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (callerRole !== "owner") {
    return c.json({ error: { code: "forbidden", message: "Only workspace owners can remove members." } }, 403);
  }
  const targetUserId = c.req.param("userId");
  if (targetUserId === ws.owner_user_id) {
    return c.json({ error: { code: "invalid_request", message: "Cannot remove the workspace owner." } }, 400);
  }
  const removed = await db.removeMember(ws.id, targetUserId);
  return c.json({ removed }, removed ? 200 : 404);
});

app.put("/api/v1/workspaces/:id/ai", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json({ error: { code: "not_found", message: "Workspace not found." } }, 404);
  const callerRole = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (callerRole !== "owner") {
    return c.json({ error: { code: "forbidden", message: "Only workspace owners can configure Organisational AI." } }, 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    baseUrl?: string | null;
    model?: string | null;
    apiKey?: string | null;
  };
  const baseUrl = body.baseUrl ? body.baseUrl.trim() : null;
  const model = body.model ? body.model.trim() : null;
  if (baseUrl && !isSafeHttpsEndpoint(baseUrl)) {
    return c.json(
      { error: { code: "invalid_request", message: "Organisational AI `baseUrl` must be a public HTTPS URL (private/loopback addresses are blocked)." } },
      400,
    );
  }
  if (baseUrl && !model) {
    return c.json({ error: { code: "invalid_request", message: "Organisational AI `model` is required when `baseUrl` is set." } }, 400);
  }
  let encryptedKey: string | null | undefined;
  if (!baseUrl) {
    encryptedKey = null;
  } else if (body.apiKey === undefined) {
    encryptedKey = undefined;
  } else if (!body.apiKey || !body.apiKey.trim()) {
    encryptedKey = null;
  } else {
    encryptedKey = c.env.GRANT_SIGNING_SECRET
      ? await encryptSecret(body.apiKey.trim(), c.env.GRANT_SIGNING_SECRET, "org-ai")
      : body.apiKey.trim();
  }
  const updated = await db.updateWorkspaceOrgAi(ws.id, {
    baseUrl,
    model: baseUrl ? model : null,
    apiKey: encryptedKey,
  });
  return c.json({ workspace: updated ? serializeWorkspace({ ...updated, member_role: callerRole }) : null });
});

// ---------------------------------------------------------------------------
// Workspace Mail Settings, Domain Guardrails & External Storage/DB Targets
// ---------------------------------------------------------------------------

app.get("/api/v1/workspaces/:id/mail", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json(buildError("workspace_not_found", "workspace", "Workspace not found."), 404);
  const role = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (role !== "owner") {
    return c.json(buildError("workspace_owner_required", "authorization", "Only workspace owners can view mail settings."), 403);
  }
  const mail = await db.getWorkspaceMail(ws.id);
  return c.json({
    configured: Boolean(mail),
    mail: mail
      ? {
          provider: mail.provider,
          fromEmail: mail.from_email,
          fromName: mail.from_name,
          endpointUrl: mail.endpoint_url,
          hasApiKey: Boolean(mail.api_key_enc),
          enabled: Boolean(mail.enabled),
          updatedAt: mail.updated_at,
        }
      : null,
  });
});

app.put("/api/v1/workspaces/:id/mail", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json(buildError("workspace_not_found", "workspace", "Workspace not found."), 404);
  const role = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (role !== "owner") {
    return c.json(buildError("workspace_owner_required", "authorization", "Only workspace owners can configure mail settings."), 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    provider?: MailProviderKind;
    fromEmail?: string;
    fromName?: string | null;
    endpointUrl?: string | null;
    apiKey?: string | null;
    enabled?: boolean;
  };
  const existing = await db.getWorkspaceMail(ws.id);
  const effectiveKey = body.apiKey === undefined ? (existing?.api_key_enc ? "existing" : "") : body.apiKey || "";
  const validationErr = validateMailConfig({
    provider: body.provider,
    fromEmail: body.fromEmail,
    fromName: body.fromName,
    endpointUrl: body.endpointUrl,
    apiKey: effectiveKey,
  });
  if (validationErr) {
    return c.json(buildError("mail_config_invalid", "mail", validationErr, { action: "Fix the mail provider fields and save again." }), 400);
  }
  let apiKeyEnc: string | null | undefined = undefined;
  if (body.apiKey !== undefined) {
    apiKeyEnc = body.apiKey?.trim()
      ? c.env.GRANT_SIGNING_SECRET
        ? await encryptSecret(body.apiKey.trim(), c.env.GRANT_SIGNING_SECRET, "mail")
        : body.apiKey.trim()
      : null;
  }
  const saved = await db.upsertWorkspaceMail({
    workspaceId: ws.id,
    provider: body.provider!,
    fromEmail: body.fromEmail!,
    fromName: body.fromName ?? null,
    endpointUrl: body.endpointUrl ?? null,
    apiKeyEnc,
    enabled: body.enabled !== false,
    updatedBy: gate.principal.kind === "user" ? gate.principal.id : null,
  });
  return c.json({
    mail: {
      provider: saved.provider,
      fromEmail: saved.from_email,
      fromName: saved.from_name,
      endpointUrl: saved.endpoint_url,
      hasApiKey: Boolean(saved.api_key_enc),
      enabled: Boolean(saved.enabled),
      updatedAt: saved.updated_at,
    },
  });
});

app.post("/api/v1/workspaces/:id/mail/test", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json(buildError("workspace_not_found", "workspace", "Workspace not found."), 404);
  const role = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (role !== "owner") {
    return c.json(buildError("workspace_owner_required", "authorization", "Only workspace owners can test mail delivery."), 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as { to?: string };
  const to = (body.to || "").trim();
  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
    return c.json(buildError("mail_recipient_invalid", "validation", "A valid `to` email address is required.", { field: "to" }), 400);
  }
  const mail = await db.getWorkspaceMail(ws.id);
  const activeProvider = mail && mail.enabled ? mail.provider : "cloudflare";
  const tpl = renderTestMailEmail(ws.name, activeProvider);
  const result = await dispatchWorkspaceEmail(c.env, db, ws.id, {
    to: [to],
    subject: tpl.subject,
    html: tpl.html,
    text: tpl.text,
  });
  if (!result) {
    return c.json(
      buildError("mail_not_configured", "mail", "No transactional mail provider or Cloudflare Email Service binding is active.", {
        action: "Save mail provider settings via PUT /api/v1/workspaces/:id/mail or bind Cloudflare Email Service.",
      }),
      400,
    );
  }
  return c.json(result, result.delivered ? 200 : 502);
});

app.get("/api/v1/workspaces/:id/policies", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json(buildError("workspace_not_found", "workspace", "Workspace not found."), 404);
  const role = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (role !== "owner") {
    return c.json(buildError("workspace_owner_required", "authorization", "Only workspace owners can view team safety rules and policies."), 403);
  }
  const p = await db.getWorkspacePolicy(ws.id);
  return c.json({
    policies: p
      ? {
          allowedEmailDomains: JSON.parse(p.allowed_email_domains_json || "[]"),
          allowPublicLinks: Boolean(p.allow_public_links),
          allowPersonalByok: Boolean(p.allow_personal_byok),
          requireEncryption: Boolean(p.require_encryption),
          syncRetentionDays: p.sync_retention_days,
          updatedAt: p.updated_at,
        }
      : {
          allowedEmailDomains: [],
          allowPublicLinks: true,
          allowPersonalByok: true,
          requireEncryption: false,
          syncRetentionDays: 90,
          updatedAt: null,
        },
  });
});

app.put("/api/v1/workspaces/:id/policies", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json(buildError("workspace_not_found", "workspace", "Workspace not found."), 404);
  const role = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (role !== "owner") {
    return c.json(buildError("workspace_owner_required", "authorization", "Only workspace owners can update guardrails and policies."), 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    allowedEmailDomains?: string[];
    allowPublicLinks?: boolean;
    allowPersonalByok?: boolean;
    requireEncryption?: boolean;
    syncRetentionDays?: number;
  };
  const saved = await db.upsertWorkspacePolicy({
    workspaceId: ws.id,
    allowedEmailDomains: Array.isArray(body.allowedEmailDomains) ? body.allowedEmailDomains : [],
    allowPublicLinks: body.allowPublicLinks !== false,
    allowPersonalByok: body.allowPersonalByok !== false,
    requireEncryption: body.requireEncryption === true,
    syncRetentionDays: Number(body.syncRetentionDays || 90),
    updatedBy: gate.principal.kind === "user" ? gate.principal.id : null,
  });
  return c.json({
    policies: {
      allowedEmailDomains: JSON.parse(saved.allowed_email_domains_json || "[]"),
      allowPublicLinks: Boolean(saved.allow_public_links),
      allowPersonalByok: Boolean(saved.allow_personal_byok),
      requireEncryption: Boolean(saved.require_encryption),
      syncRetentionDays: saved.sync_retention_days,
      updatedAt: saved.updated_at,
    },
  });
});

app.get("/api/v1/workspaces/:id/storage-target", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json(buildError("workspace_not_found", "workspace", "Workspace not found."), 404);
  const role = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (role !== "owner") {
    return c.json(buildError("workspace_owner_required", "authorization", "Only workspace owners can inspect external storage targets."), 403);
  }
  const target = await db.getWorkspaceStorageTarget(ws.id);
  return c.json({
    configured: Boolean(target),
    storageTarget: target
      ? {
          kind: target.kind,
          endpointUrl: target.endpoint_url,
          bucketOrSchema: target.bucket_or_schema,
          region: target.region,
          syncMode: target.sync_mode,
          hasCredentials: Boolean(target.credentials_enc),
          enabled: Boolean(target.enabled),
          lastSyncAt: target.last_sync_at,
          lastSyncStatus: target.last_sync_status,
          updatedAt: target.updated_at,
        }
      : null,
  });
});

app.put("/api/v1/workspaces/:id/storage-target", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json(buildError("workspace_not_found", "workspace", "Workspace not found."), 404);
  const role = await effectiveWorkspaceRole(db, gate.principal, ws.id);
  if (role !== "owner") {
    return c.json(buildError("workspace_owner_required", "authorization", "Only workspace owners can configure external database or storage targets."), 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    kind?: "s3-compatible" | "r2-external" | "postgres-http" | "webhook-sync";
    endpointUrl?: string;
    bucketOrSchema?: string;
    region?: string | null;
    credentials?: string | null;
    syncMode?: "mirror" | "archive" | "primary-external";
    enabled?: boolean;
  };
  const validKinds = ["s3-compatible", "r2-external", "postgres-http", "webhook-sync"] as const;
  if (!body.kind || !validKinds.includes(body.kind)) {
    return c.json(
      buildError("storage_target_invalid", "storage", `\`kind\` must be one of: ${validKinds.join(", ")}.`, { field: "kind" }),
      400,
    );
  }
  if (!body.endpointUrl || !isSafeHttpsEndpoint(body.endpointUrl)) {
    return c.json(
      buildError("storage_endpoint_blocked", "policy", "External storage/database `endpointUrl` must be a public HTTPS URL (SSRF private/loopback addresses are blocked).", {
        field: "endpointUrl",
      }),
      400,
    );
  }
  if (!body.bucketOrSchema?.trim()) {
    return c.json(buildError("storage_target_invalid", "validation", "`bucketOrSchema` is required.", { field: "bucketOrSchema" }), 400);
  }
  let credentialsEnc: string | null | undefined = undefined;
  if (body.credentials !== undefined) {
    credentialsEnc = body.credentials?.trim()
      ? c.env.GRANT_SIGNING_SECRET
        ? await encryptSecret(body.credentials.trim(), c.env.GRANT_SIGNING_SECRET, "storage-target")
        : body.credentials.trim()
      : null;
  }
  const saved = await db.upsertWorkspaceStorageTarget({
    workspaceId: ws.id,
    kind: body.kind,
    endpointUrl: body.endpointUrl,
    bucketOrSchema: body.bucketOrSchema,
    region: body.region ?? null,
    credentialsEnc,
    syncMode: body.syncMode ?? "mirror",
    enabled: body.enabled !== false,
    updatedBy: gate.principal.kind === "user" ? gate.principal.id : null,
  });
  return c.json({
    storageTarget: {
      kind: saved.kind,
      endpointUrl: saved.endpoint_url,
      bucketOrSchema: saved.bucket_or_schema,
      region: saved.region,
      syncMode: saved.sync_mode,
      hasCredentials: Boolean(saved.credentials_enc),
      enabled: Boolean(saved.enabled),
      updatedAt: saved.updated_at,
    },
  });
});

app.post("/api/v1/documents/:id/deliver", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "editor");
  if (!docGate.ok) return docGate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    recipients?: string[];
    subject?: string;
    message?: string;
  };
  const recipients = (Array.isArray(body.recipients) ? body.recipients : [])
    .map((r) => String(r).trim().toLowerCase())
    .filter((r) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r));
  if (recipients.length === 0) {
    return c.json(
      buildError("delivery_recipients_required", "validation", "Provide at least one valid recipient email in `recipients`.", {
        field: "recipients",
      }),
      400,
    );
  }
  const db = store(c.env);
  const ws = await db.getWorkspaceById(docGate.document.workspace_id);
  const origin = new URL(c.req.url).origin;
  const docUrl = `${origin}/editor.html?room=${encodeURIComponent(docGate.document.room_id)}&document=${encodeURIComponent(docGate.document.id)}`;
  const tpl = renderDocumentDeliveryEmail({
    workspaceName: ws?.name || "Ugadocs",
    senderName: gate.principal.name,
    documentTitle: docGate.document.title,
    documentUrl: docUrl,
    message: body.message?.trim(),
  });
  const subject = (body.subject || tpl.subject).trim().slice(0, 200);
  const sent = await dispatchWorkspaceEmail(c.env, db, docGate.document.workspace_id, {
    to: recipients,
    subject,
    html: tpl.html,
    text: tpl.text,
  });

  if (!sent) {
    const logged = await db.recordDocumentDelivery({
      documentId: docGate.document.id,
      workspaceId: docGate.document.workspace_id,
      senderUserId: gate.principal.kind === "user" ? gate.principal.id : null,
      recipients,
      subject,
      channel: "link",
      status: "queued",
      errorMessage: "No mail transport configured; share the direct link or configure workspace mail settings.",
    });
    return c.json(
      {
        delivery: logged,
        documentUrl: docUrl,
        notice: "No mail transport configured; delivery recorded as queued with shareable link.",
      },
      202,
    );
  }

  const logged = await db.recordDocumentDelivery({
    documentId: docGate.document.id,
    workspaceId: docGate.document.workspace_id,
    senderUserId: gate.principal.kind === "user" ? gate.principal.id : null,
    recipients,
    subject,
    channel: "mail",
    status: sent.delivered ? "sent" : "failed",
    providerMessageId: sent.messageId ?? null,
    errorMessage: sent.error ?? null,
  });
  await db
    .recordAudit({
      workspaceId: docGate.document.workspace_id,
      documentId: docGate.document.id,
      actorUserId: gate.principal.kind === "user" ? gate.principal.id : null,
      actorLabel: gate.principal.name,
      action: "document.delivered",
      detail: { deliveryId: logged.id, recipients, status: logged.status },
      ip: clientIp(c.req.raw),
    })
    .catch(() => undefined);
  return c.json({ delivery: logged, documentUrl: docUrl }, sent.delivered ? 200 : 502);
});

app.post("/api/v1/documents/:id/draft-key", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  if (gate.principal.kind !== "user") return c.json({error:"Account required"}, 403);
  const access = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "editor");
  if (!access.ok) return access.response;
  const ring = documentKeyring(c.env);
  if (!ring) return c.json({error:"Offline key service unavailable"}, 503);
  const doc = access.document;
  const context = JSON.stringify(["draft-v1", doc.workspace_id, doc.id, gate.principal.id]);
  const body = await c.req.json().catch(() => null);
  c.header("Cache-Control", "private, no-store");
  if (body?.operation === "issue") {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const sealed = await sealBody(ring, context, "draft-key", key);
    return c.json({key:bytesToBase64(key), path:sealed.objectKey, wrapped:bytesToBase64(sealed.bytes)});
  }
  if (body?.operation !== "recover" || typeof body.path !== "string" || body.path.length > 180 ||
      typeof body.wrapped !== "string" || body.wrapped.length > 160) {
    return c.json({error:"Invalid recovery request"}, 400);
  }
  try {
    const key = await openBody(ring, context, body.path, decodeBase64Bytes(body.wrapped));
    if (key.length !== 32) throw new Error("Invalid draft key");
    return c.json({key:bytesToBase64(key)});
  } catch {
    return c.json({error:"Draft key unavailable"}, 403);
  }
});

app.post("/api/v1/document-invitations/accept", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const body = await c.req.json().catch(() => null);
  if (gate.principal.kind !== "user" || typeof body?.token !== "string" || !/^doc_[0-9a-f]{64}$/i.test(body.token)) {
    return c.json({ error: "Invalid invitation" }, 403);
  }
  const db = store(c.env);
  const row = await acceptGrant(db, body.token, gate.principal.id);
  const doc = row && await db.getDocumentById(row.document_id);
  if (!doc) return c.json({ error: "Invitation unavailable" }, 403);
  return c.json({ document: doc.id, room: doc.room_id });
});

app.get("/api/v1/documents/:id/grants", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const access = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "owner");
  if (!access.ok) return access.response;
  const rows = await store(c.env).db.prepare(`SELECT id, invited_email, role, expires_at,
    CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at<=? THEN 'expired'
    WHEN accepted_at IS NOT NULL THEN 'accepted' ELSE delivery END AS status
    FROM document_access_grants WHERE document_id=? AND workspace_id=?
    ORDER BY created_at DESC, id LIMIT 101`)
    .bind(new Date().toISOString(), access.document.id, access.document.workspace_id).all();
  c.header("Cache-Control", "private, no-store");
  return c.json({ grants: rows.results.slice(0, 100), more: rows.results.length > 100 });
});

app.delete("/api/v1/documents/:id/grants/:grant", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const access = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "owner");
  if (!access.ok) return access.response;
  const now = new Date().toISOString();
  const db = store(c.env);
  const grant = await db.db.prepare(`UPDATE document_access_grants
    SET revoked_at=COALESCE(revoked_at,?),updated_at=?
    WHERE id=? AND document_id=? AND workspace_id=? RETURNING user_id`)
    .bind(now, now, c.req.param("grant"), access.document.id, access.document.workspace_id)
    .first<{user_id:string|null}>();
  if (!grant) return c.json({error:"Invitation unavailable"}, 404);
  let roomDisconnected = false;
  if (grant.user_id) {
    try {
      await getRoomStub(c.env, access.document.room_id).disconnectSubject(grant.user_id);
      roomDisconnected = true;
    } catch {
      roomDisconnected = false;
    }
  }
  return c.json({ revoked: true, roomDisconnected });
});

app.post("/api/v1/documents/:id/share", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "owner");
  if (!docGate.ok) return docGate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    emails?: string[];
    domain?: string;
    days?: number;
    role?: EmbedRole;
    message?: string;
    enableLink?: boolean;
  };
  const db = store(c.env);
  const ws = await db.getWorkspaceById(docGate.document.workspace_id);
  if (!body || body.domain || (body.message !== undefined && (typeof body.message !== "string" || body.message.length > 2000))) {
    return c.json(buildError("invalid_share", "validation", "Use individual addresses and a note up to 2000 characters."), 400);
  }
  const shareRole = body.role ?? "viewer";
  const days = body.days ?? 7;
  if ((shareRole !== "viewer" && shareRole !== "commenter" && shareRole !== "editor") ||
      !Number.isInteger(days) || days < 1 || days > 90) {
    return c.json(buildError("invalid_share", "validation", "Choose a supported role and 1 to 90 days."), 400);
  }
  let emails: string[];
  try {
    emails = recipients(body.emails === undefined ? [] : body.emails);
  } catch {
    return c.json(buildError("invalid_share", "validation", "Enter up to 20 valid email addresses."), 400);
  }
  const origin = new URL(c.req.url).origin;
  const docUrl = origin + "/editor.html?" + new URLSearchParams({
    document: docGate.document.id, room: docGate.document.room_id, role: shareRole,
  });
  // Legacy clients also set enableLink on private email requests.
  if (!emails.length) {
    if (body.emails !== undefined || body.enableLink !== true) {
      return c.json(buildError("share_target_required", "validation", "Enter a recipient."), 400);
    }
    const policy = await db.getWorkspacePolicy(docGate.document.workspace_id);
    if (policy && !policy.allow_public_links) return c.json({error: {message: "Public links disabled."}}, 403);
    await documentsService(c.env).updateDocument(docGate.document.id,
      { publicRole: shareRole, actor: gate.principal.name }, { workspaceId: docGate.document.workspace_id });
  }
  const emailed: Array<{email: string; delivered: boolean; grantId?: string; alreadyAccepted?: boolean; error?: string}> = [];
  for (const email of emails) {
    const grant = await upsertGrant(db, docGate.document, email, shareRole, gate.principal.id, days);
    if (grant.alreadyAccepted && grant.userId) {
      await getRoomStub(c.env, docGate.document.room_id).disconnectSubject(grant.userId).catch(() => undefined);
    }
    const targetUrl = grant.token ? origin + "/document-invite.html#" + grant.token : docUrl;
    const tpl = renderDocumentDeliveryEmail({
      workspaceName: ws?.name || "UgaDocs",
      senderName: gate.principal.name,
      documentTitle: docGate.document.title,
      documentUrl: targetUrl,
      message: body.message?.trim() || (grant.alreadyAccepted
        ? `Your access (${shareRole}) to "${docGate.document.title}" has been updated.`
        : `You have been invited (${shareRole}) to open "${docGate.document.title}".`),
    });
    const sent = await dispatchWorkspaceEmail(c.env, db, docGate.document.workspace_id, {
      to: [email], subject: tpl.subject, html: tpl.html, text: tpl.text,
    }).catch(() => ({ delivered: false }));
    const delivered = sent?.delivered === true;
    if (!grant.alreadyAccepted) {
      await db.db.prepare("UPDATE document_access_grants SET delivery=?,updated_at=? WHERE id=?")
        .bind(delivered ? "submitted" : "failed", new Date().toISOString(), grant.id).run();
    }
    emailed.push({
      email,
      delivered,
      grantId: grant.id,
      ...(grant.alreadyAccepted ? { alreadyAccepted: true } : {}),
      ...(!delivered ? { error: "Mail submission failed" } : {}),
    });
  }
  await db.recordSiteMetric("doc_shared", "/editor.html").catch(() => undefined);

  await db
    .recordAudit({
      workspaceId: docGate.document.workspace_id,
      documentId: docGate.document.id,
      actorUserId: gate.principal.kind === "user" ? gate.principal.id : null,
      actorLabel: gate.principal.name,
      action: "document.shared",
      detail: { recipientCount: emails.length, role: shareRole },
      ip: clientIp(c.req.raw),
    })
    .catch(() => undefined);

  return c.json({
    shared: true,
    role: shareRole,
    documentUrl: docUrl,
    emailed,
  });
});

app.get("/api/v1/documents/:id/deliveries", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "viewer");
  if (!docGate.ok) return docGate.response;
  const deliveries = await store(c.env).listDocumentDeliveries(docGate.document.id, 50);
  return c.json({ documentId: docGate.document.id, deliveries });
});

// Agent tokens: any authenticated principal may manage ITS OWN tokens; platform
// administrators and the master key see the whole instance. Creation is bounded by
// the caller's own role and scopes inside AuthService.
app.get("/api/v1/agent-tokens", async (c) => {
  const gate = await requireIdentity(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const tokens = await authService(c.env).listAgentTokens(gate.principal);
  return c.json({ tokens });
});

app.post("/api/v1/agent-tokens", async (c) => {
  const gate = await requireIdentity(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    role?: EmbedRole;
    scopes?: AgentScope[];
    workspaceId?: string | null;
    rateLimitPerMin?: number;
    expiresInDays?: number;
  };
  try {
    const created = await authService(c.env).createAgentToken(gate.principal, {
      name: body.name || "AI Agent",
      role: body.role,
      scopes: body.scopes,
      workspaceId: body.workspaceId ?? null,
      rateLimitPerMin: body.rateLimitPerMin,
      expiresInDays: body.expiresInDays ?? 30,
    });
    await store(c.env)
      .recordAudit({
        actorUserId: gate.principal.id,
        actorLabel: gate.principal.name,
        action: "agent_token.created",
        detail: { tokenId: created.meta.id, scopes: created.meta.scopes as string[] },
        ip: clientIp(c.req.raw),
      })
      .catch(() => undefined);
    return c.json(created, 201);
  } catch (err) {
    return c.json({ error: { code: "agent_token_refused", message: err instanceof Error ? err.message : String(err) } }, 403);
  }
});

app.delete("/api/v1/agent-tokens/:id", async (c) => {
  const gate = await requireIdentity(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const result = await authService(c.env).revokeAgentToken(gate.principal, c.req.param("id"));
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
  const ws = workspaceNameFrom(c);
  const gate = await authorize(c.req.raw, c.env, "codemode:exec", "codemode");
  if (!gate.ok) return gate.response;
  const wsGate = await resolveWorkspaceGate(c.env, gate.principal, ws, "viewer");
  if (!wsGate.ok) return wsGate.response;
  const body = (await c.req.json().catch(() => ({}))) as { steps?: CodeModeStep[]; workspaceId?: string; dryRun?: boolean };
  try {
    const result = await executeCodeModePlan(c.env, gate.principal, body.steps || [], body.workspaceId || ws, {
      dryRun: Boolean(body.dryRun),
    });
    return c.json(result, result.ok ? 200 : 400);
  } catch (err) {
    return c.json({ error: { code: "codemode_error", message: err instanceof Error ? err.message : String(err) } }, 400);
  }
});

// ---------------------------------------------------------------------------
// Native Cloudflare R2 file storage (`/api/v1/files/*`)
// Objects are isolated by authenticated principal; ids are never raw R2 keys.
// ---------------------------------------------------------------------------

app.get("/api/v1/files", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "files:read", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const cursor = c.req.query("cursor") || null;
  const limit = Number(c.req.query("limit") || 100);
  const records = await db.listObjects(gate.principal.id, limit, cursor);
  if (records.length > 0) {
    return c.json({
      files: records.map((r) => ({
        id: r.id,
        name: r.filename,
        size: Number(r.size_bytes),
        mimeType: r.content_type,
        createdAt: r.created_at,
        etag: r.r2_etag,
        checksum: r.checksum_sha256,
      })),
      truncated: records.length === Math.min(limit, 200),
      cursor: records.length > 0 ? records[records.length - 1].created_at : null,
      source: "d1",
    });
  }
  // First read after cutover: objects uploaded before D1 existed are only in R2.
  const res = await r2ListFiles(c.env, gate.principal.id, cursor, limit);
  return c.json(res.data as Record<string, unknown>, res.status as 200);
});

app.post("/api/v1/files", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "files:write", "api");
  if (!gate.ok) return gate.response;
  const contentType = c.req.header("Content-Type") || "";
  let bytes: ArrayBuffer;
  let filename: string;
  let mime: string;
  if (contentType.includes("multipart/form-data")) {
    const form = await c.req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return c.json({ error: { code: "invalid_payload", message: "Multipart field `file` is required." } }, 400);
    }
    bytes = await file.arrayBuffer();
    filename = file.name;
    mime = file.type || "application/octet-stream";
  } else {
    bytes = await c.req.arrayBuffer();
    filename = c.req.header("X-Filename") || `upload_${Date.now()}.bin`;
    mime = contentType || "application/octet-stream";
  }
  if (bytes.byteLength === 0) return c.json({ error: { code: "empty_file", message: "Request body is empty." } }, 400);

  const wsName = workspaceNameFrom(c);
  const wsGate = await resolveWorkspaceGate(c.env, gate.principal, wsName, "editor");
  const res = await r2UploadFile(c.env, gate.principal.id, bytes, filename, mime);
  if (!res.ok || !res.data.r2Key) {
    return c.json(res.data as Record<string, unknown>, res.status as 400);
  }
  try {
    const record = await store(c.env).recordObject({
      id: res.data.id,
      workspaceId: wsGate.ok ? wsGate.gate.workspace.id : "default",
      ownerUserId: gate.principal.id,
      r2Key: res.data.r2Key,
      filename: res.data.name || filename,
      contentType: res.data.mimeType || mime,
      sizeBytes: res.data.size ?? bytes.byteLength,
      checksum: res.data.checksum ?? null,
      r2Etag: res.data.etag ?? null,
    });
    return c.json({ ...res.data, id: record.id }, 201);
  } catch (err) {
    // Metadata failed: remove the object so no orphan is left behind.
    await c.env.UGADOCS_R2?.delete(res.data.r2Key).catch(() => undefined);
    throw err;
  }
});

app.get("/api/v1/files/:id/download", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "files:read", "api");
  if (!gate.ok) return gate.response;
  const record = await store(c.env).getObject(c.req.param("id"), gate.principal.id);
  if (!record) {
    // Legacy object with no D1 row: R2 ownership metadata still decides.
    return r2DownloadFile(c.env, gate.principal.id, c.req.param("id"));
  }
  return r2DownloadFile(c.env, gate.principal.id, record.id);
});

app.delete("/api/v1/files/:id", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "files:write", "api");
  if (!gate.ok) return gate.response;
  const res = await r2DeleteFile(c.env, gate.principal.id, c.req.param("id"));
  if (res.ok) {
    await store(c.env).softDeleteObject(c.req.param("id"), gate.principal.id).catch(() => false);
  }
  return c.json(res.data as Record<string, unknown>, res.status as 200);
});

// ---------------------------------------------------------------------------
// Cloudflare Agents SDK WebSocket / HTTP Routing (`/agents/*`)
// ---------------------------------------------------------------------------

app.all("/agents/*", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const parts = new URL(c.req.url).pathname.split("/").filter(Boolean);
  // `/agents/:agent/:instanceName/...` — verify workspace membership on the target instance.
  const instanceName = parts[2] ? decodeURIComponent(parts[2]) : "default";
  const wsGate = await resolveWorkspaceGate(c.env, gate.principal, instanceName, "editor");
  if (!wsGate.ok) return wsGate.response;
  const routed = await routeAgentRequest(c.req.raw, c.env);
  if (routed) return routed;
  return c.json({ error: { code: "agent_not_found", message: "No matching Agent route." } }, 404);
});

// ---------------------------------------------------------------------------
// Developer REST API v1 — Documents, Fields, Rendering, Embeds, Comments, Audit
// ---------------------------------------------------------------------------

app.get("/api/v1/documents", async (c) => {
  const ws = workspaceNameFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const wsGate = await resolveWorkspaceGate(c.env, gate.principal, ws, "viewer");
  if (!wsGate.ok) return wsGate.response;
  const tag = c.req.query("tag");
  // Content is included for the first 50 documents (the previous contract) and
  // omitted beyond that so a large workspace cannot turn a list into 1,000 R2 reads.
  const docs = await documentsService(c.env).listDocuments(wsGate.gate.workspace.id, tag, 50);
  return c.json({ workspaceId: wsGate.gate.workspace.id, count: docs.length, documents: docs });
});

app.post("/api/v1/documents", async (c) => {
  const ws = workspaceNameFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const wsGate = await resolveWorkspaceGate(c.env, gate.principal, ws, "editor");
  if (!wsGate.ok) return wsGate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    content?: string;
    contentBase64?: string;
    previewText?: string;
    previewHtml?: string;
    format?: DocumentFormat;
    publicRole?: EmbedRole | null;
    tags?: string[];
    fields?: FieldDefinition[];
    metadata?: Record<string, JsonValue>;
  };
  let contentBytes: Uint8Array | undefined;
  if (typeof body.contentBase64 === "string" && body.contentBase64.trim()) {
    try {
      contentBytes = decodeBase64Bytes(body.contentBase64);
    } catch {
      return c.json({ error: { code: "invalid_payload", message: "Invalid base64 document payload." } }, 400);
    }
  }
  const doc = await documentsService(c.env).createDocument({
    workspaceId: wsGate.gate.workspace.id,
    title: body.title || "Untitled Document",
    content: body.content ?? "",
    contentBytes,
    previewText: typeof body.previewText === "string" ? body.previewText : undefined,
    previewHtml: typeof body.previewHtml === "string" ? body.previewHtml : undefined,
    format: body.format ?? (contentBytes ? "docx" : "markdown"),
    // Restricted by default: link sharing is an explicit act, never a side effect.
    publicRole: body.publicRole ?? null,
    tags: body.tags ?? [],
    fields: body.fields ?? [],
    metadata: body.metadata ?? {},
    createdBy: gate.principal.id,
    actor: gate.principal.name,
  });
  await broadcastBestEffort(c.env, wsGate.gate.workspace.id, { type: "document.created", document: doc });
  await dispatchDocumentSync(
    c.env,
    {
      workspaceId: wsGate.gate.workspace.id,
      documentId: doc.id,
      revision: doc.revision,
      action: "upsert",
      enqueuedAt: new Date().toISOString(),
    },
    c.executionCtx,
  );
  const origin = new URL(c.req.url).origin;
  return c.json(
    {
      document: doc,
      editorUrl: `${origin}/editor.html?room=${encodeURIComponent(doc.roomId)}&document=${encodeURIComponent(doc.id)}`,
    },
    201,
  );
});

app.post("/api/v1/documents/organize", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    documentIds?: unknown;
    targetWorkspaceId?: unknown;
    folder?: unknown;
  };
  if (!Array.isArray(body.documentIds) || body.documentIds.length === 0) {
    return c.json(
      { error: { code: "invalid_payload", message: "documentIds must be a non-empty array." } },
      400,
    );
  }
  const uniqueIds = Array.from(
    new Set(
      body.documentIds
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim()),
    ),
  );
  if (uniqueIds.length === 0) {
    return c.json(
      { error: { code: "invalid_payload", message: "documentIds must contain at least one valid ID." } },
      400,
    );
  }
  if (uniqueIds.length > 50) {
    return c.json(
      { error: { code: "batch_limit_exceeded", message: "Maximum 50 documents per organize batch." } },
      400,
    );
  }

  const rawTargetWs =
    typeof body.targetWorkspaceId === "string" && body.targetWorkspaceId.trim()
      ? body.targetWorkspaceId.trim()
      : null;
  const hasFolder = typeof body.folder === "string";
  const cleanFolder = hasFolder ? body.folder.trim().slice(0, 64) : null;

  if (!rawTargetWs && !cleanFolder) {
    return c.json(
      { error: { code: "invalid_payload", message: "Specify targetWorkspaceId or folder." } },
      400,
    );
  }

  let resolvedTargetWsId: string | null = null;
  if (rawTargetWs) {
    const wsGate = await resolveWorkspaceGate(c.env, gate.principal, rawTargetWs, "editor");
    if (!wsGate.ok) return wsGate.response;
    resolvedTargetWsId = wsGate.gate.workspace.id;
  }

  const db = store(c.env);
  const updated: Array<{ id: string; workspaceId: string; tags: string[] }> = [];
  const failed: Array<{ id: string; status: number; error: string }> = [];

  for (const docId of uniqueIds) {
    const docGate = await resolveDocumentGate(c.env, gate.principal, docId, "editor");
    if (!docGate.ok) {
      failed.push({
        id: docId,
        status: docGate.response.status,
        error: docGate.response.status === 403 ? "Forbidden" : "Document not found",
      });
      continue;
    }
    const existing = docGate.document;
    let existingTags: string[] = [];
    try {
      const parsed = JSON.parse(existing.tags_json);
      if (Array.isArray(parsed)) {
        existingTags = parsed.filter((t): t is string => typeof t === "string" && t.trim().length > 0);
      }
    } catch {
      existingTags = [];
    }
    const nextTags = cleanFolder
      ? [...existingTags.filter((t) => t !== cleanFolder), cleanFolder]
      : existingTags;

    const movingWorkspace = Boolean(resolvedTargetWsId && resolvedTargetWsId !== existing.workspace_id);
    let nextR2Key = existing.r2_key;

    if (movingWorkspace && existing.r2_key && existing.r2_key.startsWith("sealed/v1/")) {
      const keyring = documentKeyring(c.env);
      if (!keyring || !c.env.UGADOCS_R2) {
        failed.push({
          id: docId,
          status: 409,
          error: "Cannot move sealed document without active document keyring and storage.",
        });
        continue;
      }
      try {
        const obj = await c.env.UGADOCS_R2.get(existing.r2_key);
        if (!obj) {
          failed.push({
            id: docId,
            status: 409,
            error: "Sealed document body not found in storage.",
          });
          continue;
        }
        const plaintext = await openBody(
          keyring,
          existing.workspace_id,
          existing.r2_key,
          new Uint8Array(await obj.arrayBuffer()),
        );
        const logicalPath = `${resolvedTargetWsId}/${docId}/r${existing.revision}`;
        const resealed = await sealBody(keyring, resolvedTargetWsId!, logicalPath, plaintext);
        await c.env.UGADOCS_R2.put(resealed.objectKey, resealed.bytes, {
          httpMetadata: { contentType: "application/octet-stream" },
        });
        nextR2Key = resealed.objectKey;
      } catch {
        failed.push({
          id: docId,
          status: 409,
          error: "Failed to re-seal document for target workspace.",
        });
        continue;
      }
    }

    const row = await db.updateDocument(docId, {
      workspaceId: movingWorkspace ? resolvedTargetWsId! : undefined,
      r2Key: nextR2Key,
      tags: nextTags,
    });
    if (!row) {
      failed.push({ id: docId, status: 409, error: "Document update conflict." });
      continue;
    }

    await db
      .recordAudit({
        workspaceId: row.workspace_id,
        documentId: row.id,
        actorUserId: gate.principal.kind === "user" ? gate.principal.id : null,
        actorLabel: gate.principal.name,
        action: "document.organized",
        detail: {
          movedFromWorkspaceId: movingWorkspace ? existing.workspace_id : null,
          targetWorkspaceId: row.workspace_id,
          folder: cleanFolder,
        },
        ip: clientIp(c.req.raw),
      })
      .catch(() => undefined);

    updated.push({ id: row.id, workspaceId: row.workspace_id, tags: nextTags });
  }

  const allConflict = updated.length === 0 && failed.length > 0 && failed.every((f) => f.status === 409);
  return c.json({ updated, failed }, allConflict ? 409 : 200);
});

app.get("/api/v1/documents/:id", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "viewer");
  if (!docGate.ok) return docGate.response;
  const doc = await documentsService(c.env).getDocument(c.req.param("id"), docGate.document.workspace_id);
  if (!doc) return c.json({ error: { code: "not_found", message: "Document not found." } }, 404);
  const logView = store(c.env)
    .recordAudit({
      workspaceId: docGate.document.workspace_id,
      documentId: doc.id,
      actorUserId: gate.principal.kind === "user" ? gate.principal.id : null,
      actorLabel: gate.principal.name,
      action: "document.viewed",
      detail: { title: doc.title },
      ip: clientIp(c.req.raw),
    })
    .catch(() => undefined);
  try {
    c.executionCtx.waitUntil(logView);
  } catch {
    await logView;
  }
  return c.json({ document: doc });
});

app.get("/api/v1/documents/:id/raw", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "viewer");
  if (!docGate.ok) return docGate.response;
  const raw = await documentsService(c.env).getRawDocument(c.req.param("id"), docGate.document.workspace_id);
  if (!raw) return c.json({ error: { code: "not_found", message: "Document not found." } }, 404);
  const bodyBytes = new Uint8Array(raw.bytes.byteLength);
  bodyBytes.set(raw.bytes);
  return new Response(bodyBytes, {
    status: 200,
    headers: {
      "Content-Type": raw.contentType,
      "X-Ugadocs-Title": encodeURIComponent(raw.title || "Untitled"),
      "X-Ugadocs-Format": raw.format,
      "X-Ugadocs-Revision": String(raw.revision ?? 1),
      "X-Ugadocs-Role": docGate.role,
      "Cache-Control": "no-store",
    },
  });
});

app.patch("/api/v1/documents/:id", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "editor");
  if (!docGate.ok) return docGate.response;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (body.publicRole !== undefined && docGate.role !== "owner") {
    return c.json({ error: { message: "Only owners may change link access." } }, 403);
  }
  let contentBytes: Uint8Array | undefined;
  if (typeof body.contentBase64 === "string" && body.contentBase64.trim()) {
    try {
      contentBytes = decodeBase64Bytes(body.contentBase64);
    } catch {
      return c.json({ error: { code: "invalid_payload", message: "Invalid base64 document payload." } }, 400);
    }
  }
  try {
    const doc = await documentsService(c.env).updateDocument(
      c.req.param("id"),
      {
        title: typeof body.title === "string" ? body.title : undefined,
        content: typeof body.content === "string" ? body.content : undefined,
        contentBytes,
        previewText: typeof body.previewText === "string" ? body.previewText : undefined,
        previewHtml: typeof body.previewHtml === "string" ? body.previewHtml : undefined,
        format: typeof body.format === "string" ? (body.format as DocumentFormat) : undefined,
        appendContent: typeof body.appendContent === "string" ? body.appendContent : undefined,
        publicRole: body.publicRole === undefined ? undefined : (body.publicRole as EmbedRole | null),
        tags: Array.isArray(body.tags) ? (body.tags as string[]) : undefined,
        metadata: typeof body.metadata === "object" && body.metadata ? (body.metadata as Record<string, JsonValue>) : undefined,
        baseRevision: typeof body.baseRevision === "number" ? body.baseRevision : undefined,
        actor: gate.principal.name,
      },
      { workspaceId: docGate.document.workspace_id, actorUserId: gate.principal.id },
    );
    const hasContentChange =
      typeof body.content === "string" ||
      contentBytes !== undefined ||
      typeof body.appendContent === "string";
    if (hasContentChange && body.preserveRoomSnapshot !== true && doc.roomId) {
      await getRoomStub(c.env, doc.roomId)
        .resetForExternalWrite()
        .catch(() => undefined);
    }
    await broadcastBestEffort(c.env, docGate.document.workspace_id, { type: "document.updated", document: doc });
    await dispatchDocumentSync(
      c.env,
      {
        workspaceId: docGate.document.workspace_id,
        documentId: doc.id,
        revision: doc.revision,
        action: "upsert",
        enqueuedAt: new Date().toISOString(),
      },
      c.executionCtx,
    );
    return c.json({ document: doc });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = msg.includes("Revision conflict") ? 409 : msg.includes("not found") ? 404 : 400;
    return c.json({ error: { code: "update_failed", message: msg } }, status);
  }
});

app.delete("/api/v1/documents/:id", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "editor");
  if (!docGate.ok) return docGate.response;
  const result = await documentsService(c.env).deleteDocument(c.req.param("id"), gate.principal.name, gate.principal.id);
  await broadcastBestEffort(c.env, docGate.document.workspace_id, { type: "document.deleted", documentId: c.req.param("id") });
  await dispatchDocumentSync(
    c.env,
    {
      workspaceId: docGate.document.workspace_id,
      documentId: c.req.param("id"),
      revision: docGate.document.revision,
      action: "delete",
      enqueuedAt: new Date().toISOString(),
    },
    c.executionCtx,
  );
  return c.json(result);
});

app.get("/api/v1/documents/:id/fields", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "viewer");
  if (!docGate.ok) return docGate.response;
  try {
    const fields = await documentsService(c.env).listFields(c.req.param("id"), docGate.document.workspace_id);
    return c.json({ documentId: c.req.param("id"), count: fields.length, fields });
  } catch (err) {
    return c.json({ error: { code: "not_found", message: err instanceof Error ? err.message : String(err) } }, 404);
  }
});

app.put("/api/v1/documents/:id/fields", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "editor");
  if (!docGate.ok) return docGate.response;
  const body = (await c.req.json().catch(() => ({}))) as { fields?: FieldDefinition[] };
  if (!Array.isArray(body.fields)) {
    return c.json({ error: { code: "invalid_payload", message: "Body must include a `fields` array." } }, 400);
  }
  try {
    const doc = await documentsService(c.env).upsertFields(c.req.param("id"), body.fields, gate.principal.name, gate.principal.id);
    return c.json({ documentId: doc.id, revision: doc.revision, fields: doc.fields });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ error: { code: "not_found", message: msg } }, msg.includes("Revision conflict") ? 409 : 404);
  }
});

app.post("/api/v1/documents/:id/fields/fill", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "fields:fill", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "editor");
  if (!docGate.ok) return docGate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    values?: Record<string, JsonValue>;
    format?: "markdown" | "html" | "text" | "opendoc-json";
    persistValues?: boolean;
  };
  try {
    const result = await documentsService(c.env).fillFields(c.req.param("id"), body.values ?? {}, {
      format: body.format ?? "markdown",
      persistValues: body.persistValues ?? true,
      actor: gate.principal.name,
      actorUserId: gate.principal.id,
    });
    return c.json(result, result.valid ? 200 : 422);
  } catch (err) {
    return c.json({ error: { code: "not_found", message: err instanceof Error ? err.message : String(err) } }, 404);
  }
});

app.post("/api/v1/documents/:id/fields/extract", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "viewer");
  if (!docGate.ok) return docGate.response;
  const body = (await c.req.json().catch(() => ({}))) as { sourceText?: string };
  try {
    const result = await documentsService(c.env).extractFields(c.req.param("id"), docGate.document.workspace_id);
    let aiSuggestions: string | undefined;
    if (body.sourceText && body.sourceText.trim() && hasScope(gate.principal.scopes, "ai:invoke")) {
      const aiAccess = await resolveWorkspaceAiAccess(c.env, store(c.env), gate.principal, {
        workspaceIdOrSlug: docGate.document.workspace_id,
        documentId: docGate.document.id,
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
              content: `Field keys: ${result.fields.map((f) => `${f.key} (${f.kind})`).join(", ")}\n\nSource text:\n${body.sourceText.slice(0, 20000)}`,
            },
          ],
        });
        aiSuggestions = completion.choices[0]?.message.content;
      }
    }
    return c.json({ ...result, aiSuggestions });
  } catch (err) {
    return c.json({ error: { code: "not_found", message: err instanceof Error ? err.message : String(err) } }, 404);
  }
});

app.post("/api/v1/documents/:id/render", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "viewer");
  if (!docGate.ok) return docGate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    values?: Record<string, JsonValue>;
    format?: "markdown" | "html" | "text" | "opendoc-json";
  };
  try {
    const result = await documentsService(c.env).fillFields(c.req.param("id"), body.values ?? {}, {
      format: body.format ?? "html",
      persistValues: false,
      actor: gate.principal.name,
      actorUserId: gate.principal.id,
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
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "viewer");
  if (!docGate.ok) return docGate.response;
  const doc = docGate.document;
  const origin = new URL(c.req.url).origin;
  // Clamp the requested role to what the caller actually holds; owner is never
  // delegable through an embed.
  const role = delegableRole(c.req.query("role"), docGate.role);
  const token = await signJwtGrant(
    { sub: gate.principal.id, aud: doc.room_id, role, exp: Math.floor(Date.now() / 1000) + 3600 },
    grantSecret(c.env),
  );
  const editorUrl = `${origin}/editor.html?room=${encodeURIComponent(doc.room_id)}&document=${encodeURIComponent(doc.id)}&role=${encodeURIComponent(role)}&aiTools=webmcp`;
  return c.json({
    documentId: doc.id,
    roomId: doc.room_id,
    role,
    grant: token,
    editorUrl,
    wsUrl: `${origin.replace(/^http/, "ws")}/ws/rooms/${encodeURIComponent(doc.room_id)}?grant=${encodeURIComponent(token)}`,
    iframeHtml: `<iframe src="${editorUrl}" style="width:100%;height:760px;border:1px solid #dadce0;border-radius:12px;" allow="clipboard-read; clipboard-write"></iframe>`,
    sdkUrl: `${origin}/sdk/ugadocs.mjs`,
  });
});

app.get("/api/v1/documents/:id/comments", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "viewer");
  if (!docGate.ok) return docGate.response;
  const comments = await documentsService(c.env).listComments(c.req.param("id"));
  return c.json({ documentId: c.req.param("id"), comments });
});

app.post("/api/v1/documents/:id/comments", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "commenter");
  if (!docGate.ok) return docGate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    author?: string;
    body?: string;
    anchor?: { node?: string; exact?: string; fieldKey?: string };
  };
  if (!body.body?.trim()) {
    return c.json({ error: { code: "invalid_payload", message: "Comment `body` is required." } }, 400);
  }
  const comment = await documentsService(c.env).addComment({
    documentId: c.req.param("id"),
    author: gate.principal.name,
    body: body.body.trim().slice(0, 10000),
    anchor: body.anchor,
    authorUserId: gate.principal.id,
  });
  return c.json({ comment }, 201);
});

app.get("/api/v1/documents/:id/audit", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const docGate = await resolveDocumentGate(c.env, gate.principal, c.req.param("id"), "viewer");
  if (!docGate.ok) return docGate.response;
  const limit = Number(c.req.query("limit") || 50);
  const events = await documentsService(c.env).listAuditEvents(c.req.param("id"), limit);
  return c.json({ documentId: c.req.param("id"), events });
});

// ---------------------------------------------------------------------------
// Ugadocs Hub Compatibility Layer (`/api/documents`, `/api/rooms/*`, `/ws/rooms/*`)
// Every room route resolves the room's document and the caller's role on it.
// ---------------------------------------------------------------------------

app.get("/api/documents", async (c) => {
  const ws = workspaceNameFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const wsGate = await resolveWorkspaceGate(c.env, gate.principal, ws, "viewer");
  if (!wsGate.ok) return wsGate.response;
  const docs = await documentsService(c.env).listDocuments(wsGate.gate.workspace.id);
  return c.json({ documents: docs });
});

app.post("/api/documents", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    workspace_id?: string | null;
    public_role?: EmbedRole | null;
    snapshot_base64?: string;
  };
  const ws = (body.workspace_id || workspaceNameFrom(c)).trim().slice(0, 100) || "default";
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const wsGate = await resolveWorkspaceGate(c.env, gate.principal, ws, "editor");
  if (!wsGate.ok) return wsGate.response;
  const doc = await documentsService(c.env).createDocument({
    workspaceId: wsGate.gate.workspace.id,
    title: body.title || "Untitled Document",
    publicRole: body.public_role ?? null,
    createdBy: gate.principal.id,
    actor: gate.principal.name,
  });
  if (body.snapshot_base64) {
    await getRoomStub(c.env, doc.roomId).putSnapshot(doc.roomId, 0, body.snapshot_base64);
  }
  return c.json({ document: doc, room_id: doc.roomId }, 201);
});

app.post("/api/rooms/share", async (c) => {
  const ws = workspaceNameFrom(c);
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const wsGate = await resolveWorkspaceGate(c.env, gate.principal, ws, "editor");
  if (!wsGate.ok) return wsGate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    snapshot_base64?: string;
    link_access?: EmbedRole;
  };
  const doc = await documentsService(c.env).createDocument({
    workspaceId: wsGate.gate.workspace.id,
    title: body.title || "Shared Document",
    publicRole: body.link_access ?? null,
    createdBy: gate.principal.id,
    actor: gate.principal.name,
  });
  if (body.snapshot_base64) {
    await getRoomStub(c.env, doc.roomId).putSnapshot(doc.roomId, 0, body.snapshot_base64);
  }
  return c.json({ room_id: doc.roomId, document_id: doc.id, revision: doc.revision }, 201);
});

app.post("/api/rooms/:roomId/grant", async (c) => {
  const roomId = c.req.param("roomId");
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const access = await resolveRoomAccess(db, gate.principal, roomId, "viewer");
  if (!access.ok) return c.json({ error: { code: access.code, message: access.message } }, access.status);
  const requested = (await c.req.json().catch(() => ({}))) as { role?: EmbedRole };
  const role = clampRole(requested.role, access.role);
  const userRow = gate.principal.kind === "user" ? await db.getUserById(gate.principal.id) : null;
  const displayName = (userRow?.name || gate.principal.name || "Collaborator").trim().slice(0, 128);
  const initials = (userRow?.initials || displayName.slice(0, 2).toUpperCase()).trim().slice(0, 4);
  const palette = ["#1a73e8", "#188038", "#9334e6", "#d93025", "#e37400", "#007b83"];
  let hash = 0;
  for (let i = 0; i < gate.principal.id.length; i++) hash = (hash * 31 + gate.principal.id.charCodeAt(i)) >>> 0;
  const color =
    userRow?.color && /^#[0-9a-fA-F]{6}$/.test(userRow.color) ? userRow.color : palette[hash % palette.length];
  const token = await signJwtGrant(
    {
      sub: gate.principal.id,
      aud: roomId,
      role,
      name: displayName,
      initials,
      color,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    grantSecret(c.env),
  );
  return c.json({
    token,
    role,
    user: { id: gate.principal.id, name: displayName, initials, color },
  });
});

app.get("/api/rooms/:roomId/snapshot", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const roomId = c.req.param("roomId");
  const access = await resolveRoomAccess(store(c.env), gate.principal, roomId, "viewer");
  if (!access.ok) return c.json({ error: { code: access.code, message: access.message } }, access.status);
  const minRev = Number(c.req.query("min_revision") || 0);
  const snap = await getRoomStub(c.env, roomId).getSnapshot(roomId, minRev);
  if (!snap || !snap.bytesBase64) return new Response(null, { status: 204 });
  const bytes = base64ToBytes(snap.bytesBase64);
  return new Response(bytes, {
    headers: {
      "Content-Type": "application/octet-stream",
      "X-OpenDoc-Revision": String(snap.revision),
      "X-Ugadocs-Revision": String(snap.revision),
      "X-Ugadocs-Title": encodeURIComponent(access.document.title || "Untitled"),
      "X-Ugadocs-Role": access.role,
      "Cache-Control": "no-store",
    },
  });
});

app.put("/api/rooms/:roomId/snapshot", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const roomId = c.req.param("roomId");
  const access = await resolveRoomAccess(store(c.env), gate.principal, roomId, "editor");
  if (!access.ok) return c.json({ error: { code: access.code, message: access.message } }, access.status);
  const revision = Number(c.req.query("revision") || 0);
  const buf = new Uint8Array(await c.req.arrayBuffer());
  if (buf.byteLength > 32 * 1024 * 1024) {
    return c.json({ error: { code: "snapshot_too_large", message: "Snapshots are limited to 32 MiB." } }, 413);
  }
  const res = await getRoomStub(c.env, roomId).putSnapshot(roomId, revision, bytesToBase64(buf));
  return c.json({ ok: true, revision: res.revision });
});

app.get("/api/rooms/:roomId/versions", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const roomId = c.req.param("roomId");
  const db = store(c.env);
  const access = await resolveRoomAccess(db, gate.principal, roomId, "viewer");
  if (!access.ok) return c.json({ error: { code: access.code, message: access.message } }, access.status);
  const versions = await db.listVersions(access.document.id, Number(c.req.query("limit") || 25));
  if (versions.length > 0) {
    const uniqueAuthors = [...new Set(versions.map((v) => v.author_user_id).filter((id): id is string => Boolean(id)))];
    const authorNames = new Map<string, string>();
    for (const uid of uniqueAuthors) {
      const u = await db.getUserById(uid).catch(() => null);
      if (u?.name) authorNames.set(uid, u.name);
    }
    return c.json({
      versions: versions.map((v) => {
        const authorId = v.author_user_id || "collaborator";
        const authorName = (v.author_user_id ? authorNames.get(v.author_user_id) : null) || "Collaborator";
        return {
          id: v.id,
          revision: Number(v.revision),
          name: v.name,
          kind: v.name ? "named" : "manual",
          author: { id: authorId, name: authorName },
          createdAt: v.created_at,
          created_at: v.created_at,
        };
      }),
      more: false,
      source: "d1",
    });
  }
  const legacy = await getRoomStub(c.env, roomId).listVersions(Number(c.req.query("limit") || 25));
  return c.json({
    versions: legacy.map((v) => ({
      id: v.id,
      revision: Number(v.revision),
      name: v.name,
      kind: v.name ? "named" : "manual",
      author: { id: v.author || "collaborator", name: v.author || "Collaborator" },
      createdAt: v.created_at,
      created_at: v.created_at,
    })),
    more: false,
    source: "room",
  });
});

app.post("/api/rooms/:roomId/versions", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const roomId = c.req.param("roomId");
  const access = await resolveRoomAccess(store(c.env), gate.principal, roomId, "editor");
  if (!access.ok) return c.json({ error: { code: access.code, message: access.message } }, access.status);
  const body = (await c.req.json().catch(() => ({}))) as { revision?: number; name?: string; snapshot_base64?: string };
  const version = await getRoomStub(c.env, roomId).saveVersion(roomId, {
    revision: Number(body.revision) || 0,
    name: body.name || "",
    author: gate.principal.name,
    bytesBase64: body.snapshot_base64 || "",
  });
  // D1 becomes the authoritative version ledger whenever the DO wrote real bytes.
  if (version.r2Key) {
    await store(c.env)
      .createVersion({
        id: version.id,
        documentId: access.document.id,
        revision: Number(version.revision),
        name: version.name,
        authorUserId: gate.principal.kind === "user" ? gate.principal.id : null,
        r2Key: version.r2Key,
        sizeBytes: version.sizeBytes,
        createdAt: version.created_at,
      })
      .catch(() => undefined);
  }
  return c.json({ version }, 201);
});

app.get("/api/rooms/:roomId/versions/:versionId", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const roomId = c.req.param("roomId");
  const access = await resolveRoomAccess(store(c.env), gate.principal, roomId, "viewer");
  if (!access.ok) return c.json({ error: { code: access.code, message: access.message } }, access.status);
  const ver = await getRoomStub(c.env, roomId).getVersion(roomId, c.req.param("versionId"));
  if (!ver) return c.json({ error: { code: "not_found", message: "Version not found." } }, 404);
  const bytes = base64ToBytes(ver.bytesBase64);
  return new Response(bytes, {
    headers: {
      "Content-Type": "application/octet-stream",
      "X-OpenDoc-Revision": String(ver.revision),
      "X-Ugadocs-Revision": String(ver.revision),
    },
  });
});

app.get("/api/rooms/:roomId/chat", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
  if (!gate.ok) return gate.response;
  const roomId = c.req.param("roomId");
  const access = await resolveRoomAccess(store(c.env), gate.principal, roomId, "viewer");
  if (!access.ok) return c.json({ error: { code: access.code, message: access.message } }, access.status);
  const messages = await getRoomStub(c.env, roomId).listChat();
  return c.json({ messages });
});

app.post("/api/rooms/:roomId/chat", async (c) => {
  const gate = await authorize(c.req.raw, c.env, "documents:write", "api");
  if (!gate.ok) return gate.response;
  const roomId = c.req.param("roomId");
  const access = await resolveRoomAccess(store(c.env), gate.principal, roomId, "commenter");
  if (!access.ok) return c.json({ error: { code: access.code, message: access.message } }, access.status);
  const body = (await c.req.json().catch(() => ({}))) as {
    body?: string;
    author?: string;
    invoke_ai?: boolean;
    document_excerpt?: string;
  };
  const text = (body.body || "").slice(0, 20000);
  const stub = getRoomStub(c.env, roomId);
  const userMsg = await stub.postChat(gate.principal.name, text, "user");
  let aiMsg = null;
  if ((body.invoke_ai || text.toLowerCase().includes("@ai")) && hasScope(gate.principal.scopes, "ai:invoke")) {
    const aiAccess = await resolveWorkspaceAiAccess(c.env, store(c.env), gate.principal, {
      workspaceIdOrSlug: access.document.workspace_id,
      documentId: access.document.id,
      provider: "org",
    });
    if (aiAccess.ok && aiAccess.orgAi.baseUrl && isSafeHttpsEndpoint(aiAccess.orgAi.baseUrl)) {
      const completion = await runAiCompletion(aiAccess.orgAi, {
        purpose: "chat",
        messages: [
          { role: "system", content: "You are Ugadocs AI Co-Editor inside a collaborative room." },
          {
            role: "user",
            content: body.document_excerpt ? `${text}\n\nDocument excerpt:\n${body.document_excerpt.slice(0, 20000)}` : text,
          },
        ],
      });
      aiMsg = await stub.postChat("Ugadocs AI", completion.choices[0]?.message.content ?? "", "assistant");
    }
  }
  return c.json({ message: userMsg, ai_message: aiMsg }, 201);
});

app.get("/ws/rooms/:roomId", async (c) => {
  const roomId = c.req.param("roomId");
  const grant = c.req.query("grant");
  const db = store(c.env);

  let authMode: "query-grant" | "join-grant";
  let verifiedSub = "";
  let accountSocket = false;
  let effectiveRole: EmbedRole = "viewer";
  let verifiedProfile: { id: string; name: string; initials?: string; color?: string } | null = null;

  if (grant) {
    let verified: Awaited<ReturnType<typeof verifyJwtGrant>>;
    try {
      verified = await verifyJwtGrant(grant, grantSecret(c.env), roomId);
    } catch {
      return c.json({ error: { code: "service_misconfigured", message: "Room grant signing is not configured." } }, 503);
    }
    if (!verified.valid) {
      return c.json({ error: { code: "forbidden", message: `Invalid room grant: ${verified.reason}` } }, 403);
    }
    const document = await db.getDocumentByRoom(roomId);
    if (!document) return c.json({ error: { code: "not_found", message: "Room not found." } }, 404);

    // A grant is a capability with an expiry, but it must not outlive the
    // principal's actual access: re-check the subject's current role and active status.
    const sub = String(verified.claims.sub || "");
    const grantRole = String(verified.claims.role || "viewer") as EmbedRole;
    if (!sub || sub.startsWith("anon:")) {
      return c.json({ error: { code: "forbidden", message: "Anonymous room grants are not permitted." } }, 403);
    }
    let userName = typeof verified.claims.name === "string" ? verified.claims.name : sub;
    let userInitials = typeof verified.claims.initials === "string" ? verified.claims.initials : undefined;
    let userColor = typeof verified.claims.color === "string" ? verified.claims.color : undefined;
    if (sub !== "master-api-key" && !sub.startsWith("agt_")) {
      accountSocket = true;
      const subject = await db.getUserById(sub);
      if (!subject || subject.status !== "active") {
        return c.json({ error: { code: "forbidden", message: "Grant subject is no longer active." } }, 403);
      }
      const current = await effectiveDocumentRole(
        db,
        {
          kind: "user",
          id: subject.id,
          name: subject.name,
          role: "viewer",
          scopes: [],
          workspaceId: null,
          platformRole: subject.platform_role as PlatformRole,
        },
        document,
      );
      if (!current || roleRank(current) < roleRank(grantRole)) {
        return c.json({ error: { code: "forbidden", message: "Grant no longer matches your access." } }, 403);
      }
      userName = subject.name;
      userInitials = subject.initials || userInitials;
      userColor = subject.color || userColor;
    }
    authMode = "query-grant";
    verifiedSub = sub;
    effectiveRole = grantRole;
    verifiedProfile = { id: sub, name: userName, initials: userInitials, color: userColor };
  } else {
    // ODC1 v7 browser clients connect with session cookie / bearer auth and present the
    // signed JWT grant inside the first `ClientMessage::Join` binary frame.
    const gate = await authorize(c.req.raw, c.env, "documents:read", "api");
    if (!gate.ok) return gate.response;
    const access = await resolveRoomAccess(db, gate.principal, roomId, "viewer");
    if (!access.ok) return c.json({ error: { code: access.code, message: access.message } }, access.status);
    const userRow = gate.principal.kind === "user" ? await db.getUserById(gate.principal.id) : null;
    authMode = "join-grant";
    accountSocket = gate.principal.kind === "user";
    verifiedSub = gate.principal.id;
    effectiveRole = access.role;
    verifiedProfile = {
      id: gate.principal.id,
      name: userRow?.name || gate.principal.name,
      initials: userRow?.initials || undefined,
      color: userRow?.color || undefined,
    };
  }

  // Clone headers, stripping any client-supplied internal headers before injecting verified identity.
  const forwardedHeaders = new Headers();
  c.req.raw.headers.forEach((value, key) => {
    if (!key.toLowerCase().startsWith("x-ugadocs-internal-")) {
      forwardedHeaders.set(key, value);
    }
  });
  forwardedHeaders.set("X-Ugadocs-Internal-Room-Id", roomId);
  forwardedHeaders.set("X-Ugadocs-Internal-Auth-Mode", authMode);
  forwardedHeaders.set("X-Ugadocs-Internal-Sub", verifiedSub);
  forwardedHeaders.set("X-Ugadocs-Internal-Account", accountSocket ? "yes" : "no");
  forwardedHeaders.set("X-Ugadocs-Internal-Role", effectiveRole);
  if (verifiedProfile) {
    forwardedHeaders.set("X-Ugadocs-Internal-Profile", JSON.stringify(verifiedProfile));
  }
  const forwarded = new Request(c.req.raw.url, {
    method: c.req.raw.method,
    headers: forwardedHeaders,
  });
  return getRoomStub(c.env, roomId).fetch(forwarded);
});

// ---------------------------------------------------------------------------
// Administration (platform admin + superadmin)
// ---------------------------------------------------------------------------

async function requireAdmin(
  request: Request,
  env: Env,
): Promise<{ ok: true; principal: Principal } | { ok: false; response: Response }> {
  const principal = await resolvePrincipal(request, env);
  if (principal.kind === "anonymous") {
    return { ok: false, response: Response.json({ error: { code: "unauthorized", message: "Authentication required." } }, { status: 401 }) };
  }
  if (!isAdministrator(principal)) {
    return { ok: false, response: Response.json({ error: { code: "forbidden", message: "Platform administrator required." } }, { status: 403 }) };
  }
  return { ok: true, principal };
}

app.get("/api/v1/admin/users", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const users = await store(c.env).listUsers(500);
  return c.json({
    users: users.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      platformRole: u.platform_role,
      status: u.status,
      createdAt: u.created_at,
      lastLoginAt: u.last_login_at,
    })),
  });
});

app.patch("/api/v1/admin/users/:id", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as { platformRole?: PlatformRole; status?: "active" | "suspended" | "disabled" };
  const db = store(c.env);
  const target = await db.getUserById(c.req.param("id"));
  if (!target) return c.json({ error: { code: "not_found", message: "User not found." } }, 404);

  if (body.platformRole) {
    if (gate.principal.platformRole !== "superadmin" && gate.principal.kind !== "api-key") {
      return c.json({ error: { code: "forbidden", message: "Only a superadmin may change platform roles." } }, 403);
    }
    if (target.platform_role === "superadmin" && body.platformRole !== "superadmin") {
      const admins = await db.countPlatformAdmins();
      if (admins <= 1) {
        return c.json({ error: { code: "last_admin", message: "Refusing to demote the last active administrator." } }, 409);
      }
    }
    await db.setPlatformRole(target.id, body.platformRole);
  }
  if (body.status) {
    if (target.id === gate.principal.id && body.status !== "active") {
      return c.json({ error: { code: "self_lockout", message: "Refusing to suspend your own account." } }, 409);
    }
    await db.setStatus(target.id, body.status);
    if (body.status !== "active") await db.revokeUserSessions(target.id);
  }
  await db
    .recordAudit({
      actorUserId: gate.principal.id,
      actorLabel: gate.principal.name,
      action: "admin.user_updated",
      detail: { targetUserId: target.id, ...body },
      ip: clientIp(c.req.raw),
    })
    .catch(() => undefined);
  const updated = await db.getUserById(target.id);
  return c.json({ user: updated ? { id: updated.id, email: updated.email, platformRole: updated.platform_role, status: updated.status } : null });
});

app.get("/api/v1/admin/workspaces", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const workspaces = await db.listAllWorkspaces(500);
  const rows = await Promise.all(
    workspaces.map(async (w) => {
      const [members, storage, mail] = await Promise.all([
        db.countWorkspaceMembers(w.id),
        db.getWorkspaceStorageTarget(w.id),
        db.getWorkspaceMail(w.id),
      ]);
      return {
        id: w.id,
        name: w.name,
        slug: w.slug,
        kind: w.kind || "personal",
        ownerUserId: w.owner_user_id,
        members,
        orgAiConfigured: Boolean(w.org_ai_base_url),
        mailConfigured: Boolean(mail && mail.enabled),
        storageTarget: storage
          ? {
              kind: storage.kind,
              endpointUrl: storage.endpoint_url,
              bucketOrSchema: storage.bucket_or_schema,
              syncMode: storage.sync_mode,
              enabled: Boolean(storage.enabled),
              lastSyncAt: storage.last_sync_at,
              lastSyncStatus: storage.last_sync_status,
            }
          : null,
        createdAt: w.created_at,
      };
    }),
  );
  return c.json({ workspaces: rows });
});

app.get("/api/v1/admin/audit", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const limit = Number(c.req.query("limit") || 100);
  const events = await store(c.env).listRecentAuditEvents(limit);
  return c.json({
    events: events.map((e) => ({
      id: e.id,
      workspaceId: e.workspace_id,
      documentId: e.document_id,
      actorUserId: e.actor_user_id,
      actorLabel: e.actor_label,
      action: e.action,
      detail: (() => {
        try {
          return JSON.parse(e.detail_json || "{}");
        } catch {
          return {};
        }
      })(),
      ip: e.ip,
      createdAt: e.created_at,
    })),
  });
});

app.post("/api/v1/admin/workspaces/:id/sync", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const ws = (await db.getWorkspaceById(c.req.param("id"))) ?? (await db.getWorkspaceBySlug(c.req.param("id")));
  if (!ws) return c.json(buildError("workspace_not_found", "workspace", "Workspace not found."), 404);
  const target = await db.getWorkspaceStorageTarget(ws.id);
  if (!target || !target.enabled) {
    return c.json(
      buildError("storage_target_not_configured", "storage", "No enabled external storage or database target is configured for this workspace.", {
        action: "Configure a storage target via PUT /api/v1/workspaces/:id/storage-target first.",
      }),
      400,
    );
  }
  const docs = await db.listDocuments(ws.id, undefined, 100);
  const results = [];
  for (const d of docs) {
    const res = await processSyncJob(c.env, {
      workspaceId: ws.id,
      documentId: d.id,
      revision: d.revision,
      action: "upsert",
      enqueuedAt: new Date().toISOString(),
    });
    results.push({ documentId: d.id, revision: d.revision, ...res });
  }
  return c.json({
    workspaceId: ws.id,
    totalDocuments: docs.length,
    synced: results.filter((r) => r.synced).length,
    failed: results.filter((r) => !r.synced && !r.skipped).length,
    results,
  });
});

// ---------------------------------------------------------------------------
// Superadmin CMS Management APIs (`/api/v1/admin/cms/posts`)
// ---------------------------------------------------------------------------

app.post("/api/v1/admin/cms/media", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
  const ctHeader = (c.req.header("Content-Type") || "").toLowerCase();
  let bytes: Uint8Array;
  let declaredType = ctHeader.split(";")[0].trim();

  if (ctHeader.startsWith("multipart/form-data")) {
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || typeof file === "string") {
      return c.json(buildError("media_invalid", "validation", "Expected a `file` field with image bytes."), 400);
    }
    declaredType = (file.type || "").toLowerCase();
    bytes = new Uint8Array(await file.arrayBuffer());
  } else {
    bytes = new Uint8Array(await c.req.arrayBuffer());
  }

  if (bytes.byteLength === 0 || bytes.byteLength > MAX_MEDIA_BYTES) {
    return c.json(
      buildError("media_size_invalid", "validation", `Image must be between 1 byte and ${MAX_MEDIA_BYTES / (1024 * 1024)} MiB.`),
      400,
    );
  }

  // Sniff magic bytes so only safe raster images can be stored in public R2 media.
  let ext = "";
  let contentType = "";
  if (bytes.byteLength >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    ext = "png";
    contentType = "image/png";
  } else if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    ext = "jpg";
    contentType = "image/jpeg";
  } else if (bytes.byteLength >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    ext = "gif";
    contentType = "image/gif";
  } else if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    ext = "webp";
    contentType = "image/webp";
  } else if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 &&
    (declaredType === "image/avif" || new TextDecoder().decode(bytes.subarray(8, 12)).includes("avif"))
  ) {
    ext = "avif";
    contentType = "image/avif";
  } else {
    return c.json(
      buildError("media_type_unsupported", "validation", "Only PNG, JPEG, GIF, WebP, and AVIF images are supported."),
      415,
    );
  }

  const id = `img_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const filename = `${id}.${ext}`;
  const key = `cms/media/${filename}`;
  await c.env.UGADOCS_R2.put(key, bytes, {
    httpMetadata: { contentType, cacheControl: "public, max-age=31536000, immutable" },
  });

  return c.json(
    {
      ok: true,
      key,
      filename,
      url: `${BLOG_ORIGIN}/media/${filename}`,
      path: `/media/${filename}`,
      contentType,
      size: bytes.byteLength,
    },
    201,
  );
});

app.get("/api/v1/admin/cms/posts", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const kindParam = c.req.query("kind");
  const kind = kindParam === "blog" || kindParam === "changelog" ? kindParam : undefined;
  const posts = await store(c.env).listCmsPosts({ kind, limit: 200 });
  return c.json({ posts });
});

app.post("/api/v1/admin/cms/posts", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    kind?: "blog" | "changelog";
    title?: string;
    slug?: string;
    summary?: string;
    bodyMarkdown?: string;
    versionTag?: string | null;
    category?: string | null;
    status?: "draft" | "published";
  };
  const kind = body.kind === "changelog" ? "changelog" : "blog";
  if (!body.title?.trim() || !body.bodyMarkdown?.trim()) {
    return c.json(
      buildError("cms_post_invalid", "validation", "`title` and `bodyMarkdown` are required.", {
        field: !body.title?.trim() ? "title" : "bodyMarkdown",
      }),
      400,
    );
  }
  const cleanText = (s: string) => s.replace(/\s*\u2014\s*/g, ": ").replace(/\u2014/g, "-");
  const post = await store(c.env).createCmsPost({
    kind,
    title: cleanText(body.title),
    slug: body.slug,
    summary: body.summary ? cleanText(body.summary) : "",
    bodyMarkdown: cleanText(body.bodyMarkdown),
    versionTag: body.versionTag ?? null,
    category: body.category ?? null,
    status: body.status === "published" ? "published" : "draft",
    authorUserId: gate.principal.kind === "user" ? gate.principal.id : null,
    authorName: gate.principal.name,
  });
  await store(c.env)
    .recordAudit({
      actorUserId: gate.principal.kind === "user" ? gate.principal.id : null,
      actorLabel: gate.principal.name,
      action: "cms.post_created",
      detail: { postId: post.id, kind: post.kind, slug: post.slug, status: post.status },
      ip: clientIp(c.req.raw),
    })
    .catch(() => undefined);
  if (post.status === "published") {
    const postUrl = post.kind === "changelog" ? `${BLOG_ORIGIN}/changelog` : `${BLOG_ORIGIN}/${encodeURIComponent(post.slug)}`;
    const broadcast = notifyNewsletterSubscribers(c.env, {
      kind: post.kind,
      title: post.title,
      summary: post.summary || "",
      url: postUrl,
    });
    try {
      c.executionCtx.waitUntil(broadcast);
    } catch {
      await broadcast;
    }
  }
  return c.json({ post }, 201);
});

app.patch("/api/v1/admin/cms/posts/:id", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    slug?: string;
    summary?: string;
    bodyMarkdown?: string;
    versionTag?: string | null;
    category?: string | null;
    status?: "draft" | "published";
  };
  const cleanText = (s: string) => s.replace(/\s*\u2014\s*/g, ": ").replace(/\u2014/g, "-");
  const existing = await store(c.env).getCmsPostById(c.req.param("id"));
  const updated = await store(c.env).updateCmsPost(c.req.param("id"), {
    title: body.title !== undefined ? cleanText(body.title) : undefined,
    slug: body.slug,
    summary: body.summary !== undefined ? cleanText(body.summary) : undefined,
    bodyMarkdown: body.bodyMarkdown !== undefined ? cleanText(body.bodyMarkdown) : undefined,
    versionTag: body.versionTag,
    category: body.category,
    status: body.status,
  });
  if (!updated) return c.json(buildError("cms_post_not_found", "document", "CMS post not found."), 404);
  if (existing && existing.status !== "published" && updated.status === "published") {
    const postUrl = updated.kind === "changelog" ? `${BLOG_ORIGIN}/changelog` : `${BLOG_ORIGIN}/${encodeURIComponent(updated.slug)}`;
    const broadcast = notifyNewsletterSubscribers(c.env, {
      kind: updated.kind,
      title: updated.title,
      summary: updated.summary || "",
      url: postUrl,
    });
    try {
      c.executionCtx.waitUntil(broadcast);
    } catch {
      await broadcast;
    }
  }
  return c.json({ post: updated });
});

app.delete("/api/v1/admin/cms/posts/:id", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const deleted = await store(c.env).deleteCmsPost(c.req.param("id"));
  return c.json({ deleted }, deleted ? 200 : 404);
});

// ---------------------------------------------------------------------------
// Admin Product Reviews Moderation & Newsletter Subscribers
// ---------------------------------------------------------------------------

app.get("/api/v1/admin/reviews", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const reviews = await store(c.env).listAllProductReviewsForAdmin(200);
  const summary = {
    total: reviews.length,
    approved: reviews.filter((r) => r.status === "approved").length,
    flagged: reviews.filter((r) => r.status === "flagged").length,
    hidden: reviews.filter((r) => r.status === "hidden").length,
  };
  return c.json({ summary, reviews });
});

app.patch("/api/v1/admin/reviews/:id", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as { status?: "approved" | "flagged" | "hidden" };
  if (body.status !== "approved" && body.status !== "flagged" && body.status !== "hidden") {
    return c.json(buildError("invalid_status", "validation", "status must be approved, flagged, or hidden."), 400);
  }
  const updated = await store(c.env).updateProductReviewStatus(c.req.param("id"), body.status);
  if (!updated) return c.json(buildError("review_not_found", "document", "Review not found."), 404);
  return c.json({ review: updated });
});

app.delete("/api/v1/admin/reviews/:id", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const id = c.req.param("id");
  const existing = await store(c.env).getProductReviewById(id);
  const deleted = await store(c.env).deleteProductReview(id);
  if (deleted) {
    if (existing?.avatar_url && existing.avatar_url.startsWith("/api/v1/reviews/avatar/")) {
      const file = existing.avatar_url.slice("/api/v1/reviews/avatar/".length);
      if (/^[a-z0-9_-]+\.(jpg|png|webp)$/i.test(file)) {
        await c.env.UGADOCS_R2.delete(`review-avatars/${file}`).catch(() => undefined);
      }
    }
    await store(c.env)
      .recordAudit({
        actorUserId: gate.principal.kind === "user" ? gate.principal.id : null,
        actorLabel: gate.principal.name,
        action: "review.deleted",
        detail: { reviewId: id },
        ip: clientIp(c.req.raw),
      })
      .catch(() => undefined);
  }
  return c.json({ deleted }, deleted ? 200 : 404);
});

app.get("/api/v1/admin/site-content", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const rows = await store(c.env).listSiteContentRows();
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return c.json({
    fields: SITE_CONTENT_FIELDS.map((f) => {
      const row = byKey.get(f.key);
      return {
        key: f.key,
        label: f.label,
        section: f.section,
        multiline: Boolean(f.multiline),
        maxLen: f.maxLen,
        defaultValue: f.defaultValue,
        value: row ? row.value : f.defaultValue,
        overridden: Boolean(row),
        updatedBy: row?.updated_by ?? null,
        updatedAt: row?.updated_at ?? null,
      };
    }),
  });
});

app.put("/api/v1/admin/site-content", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as { values?: Record<string, string> };
  const input = body.values && typeof body.values === "object" ? body.values : {};
  const cleanText = (s: string) => s.replace(/\s*\u2014\s*/g, ": ").replace(/\u2014/g, "-").trim();
  const toUpsert: Record<string, string> = {};
  const toDelete: string[] = [];
  for (const [k, rawVal] of Object.entries(input)) {
    const spec = SITE_CONTENT_FIELD_MAP.get(k);
    if (!spec || typeof rawVal !== "string") continue;
    const cleaned = cleanText(rawVal).slice(0, spec.maxLen);
    if (cleaned === spec.defaultValue) {
      toDelete.push(k);
    } else {
      toUpsert[k] = cleaned;
    }
  }
  const db = store(c.env);
  if (Object.keys(toUpsert).length > 0) {
    await db.upsertSiteContent(toUpsert, gate.principal.name);
  }
  for (const k of toDelete) {
    await db.deleteSiteContentKey(k);
  }
  await db
    .recordAudit({
      actorUserId: gate.principal.kind === "user" ? gate.principal.id : null,
      actorLabel: gate.principal.name,
      action: "site_content.updated",
      detail: { updatedKeys: Object.keys(toUpsert), resetKeys: toDelete },
      ip: clientIp(c.req.raw),
    })
    .catch(() => undefined);
  const overrides = await db.getSiteContentMap();
  return c.json({ ok: true, overrides });
});

app.delete("/api/v1/admin/site-content/:key", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const key = c.req.param("key");
  if (!SITE_CONTENT_FIELD_MAP.has(key)) {
    return c.json(buildError("unknown_content_key", "validation", "Unknown site content key."), 400);
  }
  const deleted = await store(c.env).deleteSiteContentKey(key);
  return c.json({ ok: true, reset: deleted });
});

app.get("/api/v1/admin/newsletter/subscribers", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const subscribers = await store(c.env).listNewsletterSubscribers(false, 500);
  return c.json({
    total: subscribers.length,
    activeCount: subscribers.filter((s) => s.status === "active").length,
    subscribers: subscribers.map((s) => ({
      id: s.id,
      email: s.email,
      name: s.name,
      source: s.source,
      status: s.status,
      createdAt: s.created_at,
    })),
  });
});

// ---------------------------------------------------------------------------
// Migration endpoints (Durable Object -> D1). Admin only, non-destructive.
// ---------------------------------------------------------------------------

app.get("/api/v1/admin/migration/status", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const [counts, integrity, runs] = await Promise.all([db.tableCounts(), db.integrityReport(), db.listMigrationRuns(20)]);
  return c.json({ counts, integrity, runs });
});

app.get("/api/v1/admin/migration/export", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const which = (c.req.query("store") || "auth").toLowerCase();
  if (which === "auth") {
    const payload = await getAuthStub(c.env).exportAll();
    return c.json({ store: "auth", exportedAt: new Date().toISOString(), counts: payload.counts, payload });
  }
  if (which === "workspace") {
    const workspaceId = (c.req.query("workspaceId") || "default").trim();
    const agent = getAgentByName(c.env.OPENDOC_AGENT, workspaceId);
    const payload = await (agent as unknown as { exportAll(): Promise<Record<string, unknown>> }).exportAll();
    return c.json({ store: "workspace", workspaceId, exportedAt: new Date().toISOString(), payload });
  }
  if (which === "room") {
    const roomId = (c.req.query("roomId") || "").trim();
    if (!roomId) return c.json({ error: { code: "invalid_request", message: "roomId is required." } }, 400);
    const payload = await getRoomStub(c.env, roomId).exportAll(roomId);
    return c.json({ store: "room", roomId, exportedAt: new Date().toISOString(), payload });
  }
  return c.json({ error: { code: "invalid_request", message: "store must be auth, workspace or room." } }, 400);
});

app.post("/api/v1/admin/migration/import", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as {
    store?: string;
    workspaceId?: string;
    roomId?: string;
    payload?: Record<string, unknown>;
  };
  const db = store(c.env);
  const which = (body.store || "").toLowerCase();
  const runId = await db.startMigrationRun(which || "unknown", "durable-object-export");
  try {
    if (which === "auth") {
      const payload = (body.payload || {}) as {
        users?: Array<Record<string, unknown>>;
        sessions?: Array<Record<string, unknown>>;
        agentTokens?: Array<Record<string, unknown>>;
      };
      const counts: Record<string, number> = { users: 0, sessions: 0, agentTokens: 0, skipped: 0 };
      for (const u of payload.users ?? []) {
        const imported = await db.importUser({
          id: String(u.id),
          email: String(u.email),
          name: String(u.name ?? "Ugadocs User"),
          initials: String(u.initials ?? "UG"),
          color: String(u.color ?? "#1a73e8"),
          role: String(u.role ?? "editor"),
          // Platform roles are never inferred from the legacy document role.
          platform_role: "user",
          status: "active",
          password_hash: String(u.password_hash),
          password_salt: String(u.password_salt),
          password_scheme: "pbkdf2-sha256-100000",
          created_at: String(u.created_at ?? new Date().toISOString()),
        });
        imported ? counts.users++ : counts.skipped++;
      }
      for (const s of payload.sessions ?? []) {
        importedCheck(await db.importSession({
          token_hash: String(s.token_hash),
          user_id: String(s.user_id),
          expires_at: String(s.expires_at),
          created_at: String(s.created_at ?? new Date().toISOString()),
        }), counts, "sessions");
      }
      // Keep the historical single-workspace product behaviour: every imported
      // account is a member of the default workspace, with the legacy "owner"
      // mapped to owner and everything else to editor.
      const defaultWorkspace = await db.getWorkspaceBySlug("default");
      if (defaultWorkspace) {
        for (const u of payload.users ?? []) {
          const legacyRole = String(u.role ?? "editor");
          await db.upsertMember(defaultWorkspace.id, String(u.id), legacyRole === "owner" ? "owner" : "editor");
        }
        counts.memberships = Number((await db.countWorkspaceMembers(defaultWorkspace.id)) ?? 0);
      }
      for (const t of payload.agentTokens ?? []) {
        // Agent tokens stored a workspace NAME; D1 rows are keyed by id.
        const rawWorkspace = (t.workspace_id as string | null) ?? null;
        const mappedWorkspace = rawWorkspace
          ? ((await db.getWorkspaceById(rawWorkspace)) ?? (await db.getWorkspaceBySlug(rawWorkspace)))?.id ?? null
          : null;
        importedCheck(
          await db.importAgentToken({
            id: String(t.id),
            name: String(t.name ?? "AI Agent"),
            owner_user_id: String(t.owner_user_id),
            token_hash: String(t.token_hash),
            role: String(t.role ?? "suggester"),
            scopes_json: String(t.scopes_json ?? "[]"),
            workspace_id: mappedWorkspace,
            rate_limit_per_min: Number(t.rate_limit_per_min ?? 60),
            expires_at: (t.expires_at as string | null) ?? null,
            revoked: Number(t.revoked ?? 0),
            created_at: String(t.created_at ?? new Date().toISOString()),
            last_used_at: (t.last_used_at as string | null) ?? null,
            created_by: (t.created_by as string | null) ?? null,
            revoked_at: (t.revoked_at as string | null) ?? null,
          }),
          counts,
          "agentTokens",
        );
      }
      await db.finishMigrationRun(runId, "completed", counts);
      return c.json({ runId, store: "auth", counts });
    }
    if (which === "workspace") {
      const workspaceId = (body.workspaceId || "default").trim();
      const payload = (body.payload || {}) as {
        documents?: Array<Record<string, unknown>>;
        comments?: Array<Record<string, unknown>>;
        auditEvents?: Array<Record<string, unknown>>;
      };
      const counts: Record<string, number> = { documents: 0, comments: 0, auditEvents: 0, skipped: 0 };
      for (const d of payload.documents ?? []) {
        const doc = await documentsService(c.env).importLegacyDocument(workspaceId, d);
        doc ? counts.documents++ : counts.skipped++;
      }
      await db.finishMigrationRun(runId, "completed", counts);
      return c.json({ runId, store: "workspace", workspaceId, counts });
    }
    if (which === "room") {
      const roomId = (body.roomId || "").trim();
      const payload = (body.payload || {}) as { versions?: Array<Record<string, unknown>> };
      const document = roomId ? await db.getDocumentByRoom(roomId) : null;
      const counts: Record<string, number> = { versions: 0, skipped: 0 };
      if (document) {
        for (const v of payload.versions ?? []) {
          const r2Key = typeof v.bytesBase64 === "string" && v.bytesBase64.startsWith("r2:")
            ? v.bytesBase64.slice(3)
            : null;
          if (!r2Key) {
            counts.skipped++;
            continue;
          }
          await db.createVersion({
            id: String(v.id),
            documentId: document.id,
            revision: Number(v.revision ?? 0),
            name: String(v.name ?? ""),
            authorUserId: null,
            r2Key,
            sizeBytes: Math.floor((String(v.bytesBase64 ?? "").length * 3) / 4),
            createdAt: String(v.created_at ?? new Date().toISOString()),
          });
          counts.versions++;
        }
      }
      await db.finishMigrationRun(runId, "completed", counts);
      return c.json({ runId, store: "room", roomId, counts });
    }
    await db.finishMigrationRun(runId, "failed", {}, "unknown store");
    return c.json({ error: { code: "invalid_request", message: "store must be auth, workspace or room." } }, 400);
  } catch (err) {
    await db.finishMigrationRun(runId, "failed", {}, err instanceof Error ? err.message : String(err));
    return c.json({ error: { code: "import_failed", message: err instanceof Error ? err.message : String(err) } }, 500);
  }
});

app.get("/api/v1/admin/migration/verify", async (c) => {
  const gate = await requireAdmin(c.req.raw, c.env);
  if (!gate.ok) return gate.response;
  const db = store(c.env);
  const [counts, integrity] = await Promise.all([db.tableCounts(), db.integrityReport()]);
  const ok =
    integrity.foreignKeyViolations.length === 0 &&
    integrity.orphanDocuments === 0 &&
    integrity.orphanVersions === 0 &&
    integrity.orphanComments === 0 &&
    integrity.duplicateEmails === 0 &&
    integrity.documentsWithoutRoom === 0;
  return c.json({ ok, counts, integrity, checkedAt: new Date().toISOString() });
});

function importedCheck(inserted: boolean, counts: Record<string, number>, key: string): void {
  if (inserted) counts[key] = (counts[key] ?? 0) + 1;
  else counts.skipped = (counts.skipped ?? 0) + 1;
}

// ---------------------------------------------------------------------------
// Ugadocs Multi-Provider & BYOK AI Endpoints
// ---------------------------------------------------------------------------

app.get("/api/v1/ai/providers", (c) => {
  return c.json({
    defaultProvider: hasOrgAiConfig(c.env) ? "org" : null,
    orgConfigured: hasOrgAiConfig(c.env),
    providers: AI_PROVIDER_CATALOG,
    usageNote:
      "Ugadocs AI accepts only Organisational AI ('org' / 'self-hosted') or Personal BYOK ('openai' | 'anthropic' | 'gemini' | 'copilot') with your key in `X-Provider-Api-Key` (never logged or persisted).",
  });
});

async function handleAiCompletion(c: {
  req: {
    raw: Request;
    json: () => Promise<unknown>;
    header: (name: string) => string | undefined;
  };
  env: Env;
  json: (data: unknown, status?: number) => Response;
}) {
  const gate = await authorize(c.req.raw, c.env, "ai:invoke", "ai");
  if (!gate.ok) return gate.response;
  const body = (await c.req.json().catch(() => ({}))) as Partial<AiCompletionRequest> & {
    provider?: AiProviderId;
    apiKey?: string;
    baseUrl?: string;
    workspaceId?: string;
  };
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return c.json({ error: { code: "invalid_request", message: "`messages` array is required." } }, 400);
  }
  const providerApiKey = c.req.header("X-Provider-Api-Key") || body.apiKey;
  const requestedWs = body.workspaceId || c.req.header("X-Workspace-Id");

  let aiAccess: Awaited<ReturnType<typeof resolveWorkspaceAiAccess>>;
  try {
    aiAccess = await resolveWorkspaceAiAccess(c.env, store(c.env), gate.principal, {
      workspaceIdOrSlug: requestedWs,
      provider: body.provider,
    });
  } catch (err) {
    const classified = classifyAiError(err);
    return c.json(
      buildError(classified.code, classified.category, classified.message, {
        action: classified.action,
        retryable: classified.retryable,
      }),
      classified.status,
    );
  }
  if (!aiAccess.ok) {
    return c.json(
      buildError(aiAccess.code, "policy", aiAccess.message, {
        field: "provider",
        action: aiAccess.action,
      }),
      aiAccess.status,
    );
  }

  const aiReq = {
    provider: body.provider,
    apiKey: providerApiKey,
    baseUrl: body.baseUrl,
    model: body.model,
    messages: body.messages,
    temperature: body.temperature,
    max_tokens: body.max_tokens,
    max_completion_tokens: body.max_completion_tokens,
    stop: body.stop,
    stream: body.stream,
    stream_options: body.stream_options,
    tools: body.tools,
    tool_choice: body.tool_choice,
    response_format: body.response_format,
    purpose: body.purpose,
  };

  try {
    if (body.stream) {
      return await runAiCompletionStream(aiAccess.orgAi, aiReq);
    }
    const completion = await runAiCompletion(aiAccess.orgAi, aiReq);
    return c.json(completion);
  } catch (err) {
    const classified = classifyAiError(err);
    return c.json(
      buildError(classified.code, classified.category, classified.message, {
        action: classified.action,
        retryable: classified.retryable,
      }),
      classified.status,
    );
  }
}

app.post("/api/ai/completions", (c) => handleAiCompletion(c as never));
app.post("/api/ai/chat/completions", (c) => handleAiCompletion(c as never));

// ---------------------------------------------------------------------------
// Large WASM Delivery from the dedicated UgaDocs R2 bucket
// ---------------------------------------------------------------------------

app.get("/pkg/:file{[^/]+\\.wasm$}", (c) => serveWasmFromR2(c.req.raw, c.env, `pkg/${c.req.param("file")}`));
app.get("/pkg-pdf/:file{[^/]+\\.wasm$}", (c) => serveWasmFromR2(c.req.raw, c.env, `pkg-pdf/${c.req.param("file")}`));

// ---------------------------------------------------------------------------
// Google Drive Import
// ---------------------------------------------------------------------------

app.get("/api/v1/import/google-drive/config", (c) => {
  return handleGoogleDriveConfig(c.env);
});

app.post("/api/v1/import/google-drive/list", async (c) => {
  return handleGoogleDriveListRequest(c.req.raw, {
    authorize: () => authorize(c.req.raw, c.env, "documents:write", "api"),
  });
});

app.post("/api/v1/import/google-drive", async (c) => {
  return handleGoogleDriveImportRequest(c.req.raw, {
    authorize: () => authorize(c.req.raw, c.env, "documents:write", "api"),
  });
});

app.all("*", async (c) => {
  const resp = await c.env.ASSETS.fetch(c.req.raw);
  if (resp.status === 404 && c.req.method === "GET") {
    const url = new URL(c.req.url);
    const pathname = url.pathname;
    if (isBlogHost(url) && /^\/[a-z0-9][a-z0-9-]*\/?$/i.test(pathname)) {
      return renderBlogPostResponse(c, pathname.replace(/^\/|\/$/g, ""));
    }
    const accept = c.req.header("Accept") || "";
    const isAssetFile = /\.(js|mjs|css|wasm|json|png|jpg|jpeg|webp|svg|ico|woff2|ttf|otf|map|xml|txt)$/i.test(pathname);
    if (!isAssetFile && !pathname.startsWith("/api/") && (accept.includes("text/html") || accept === "*/*" || !accept)) {
      const notFound = await c.env.ASSETS.fetch(new Request(new URL("/404.html", c.req.url)));
      if (notFound.ok) {
        return new Response(notFound.body, {
          status: 404,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
    }
  }
  return resp;
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function broadcastBestEffort(env: Env, workspaceId: string, payload: unknown): Promise<void> {
  try {
    const agent = getAgentByName(env.OPENDOC_AGENT, workspaceId || "default");
    await (agent as unknown as { broadcastEvent(payload: string): Promise<void> }).broadcastEvent(JSON.stringify(payload));
  } catch {
    // A disconnected agent never fails a write.
  }
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

app.notFound(async (c) => {
  const url = new URL(c.req.url);
  if (isBlogHost(url) && /^\/[a-z0-9][a-z0-9-]*$/i.test(url.pathname)) {
    return renderBlogPostResponse(c, url.pathname.slice(1));
  }
  const notFoundPage = await c.env.ASSETS.fetch(new Request(new URL("/404.html", c.req.url)));
  return new Response(notFoundPage.body, {
    status: 404,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === "www.ugadocs.dev") {
      url.hostname = "ugadocs.dev";
      return Response.redirect(url.toString(), 301);
    }
    if (!isDocsHost(url) && (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/"))) {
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

  /**
   * Cloudflare Queues consumer for asynchronous external storage / database sync.
   * Each message syncs one document revision to the workspace's configured target
   * (S3-compatible, external R2, Postgres HTTP, or Webhook) with per-message ack/retry.
   */
  async queue(batch: MessageBatch<SyncJobMessage>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      try {
        const result = await processSyncJob(env, msg.body);
        if (result.synced || result.skipped || result.reason === "blocked_unsafe_endpoint") {
          msg.ack();
        } else {
          msg.retry();
        }
      } catch (err) {
        console.error(
          JSON.stringify({
            message: "ugadocs_sync_queue_error",
            documentId: msg.body?.documentId,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        msg.retry();
      }
    }
  },
} satisfies ExportedHandler<Env, SyncJobMessage>;
