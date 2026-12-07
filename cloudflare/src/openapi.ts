// SPDX-License-Identifier: Apache-2.0

export function buildOpenApiSpec(origin: string, version: string): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "Ugadocs Agentic Ecosystem API",
      version,
      description:
        "Sovereign collaborative document runtime and agentic platform on Cloudflare Workers: REST API, Remote Streamable HTTP MCP Server (18 tools + Cloudflare Code Mode), Cloudflare D1 metadata, dedicated R2 document storage, Durable Object real-time collaboration, Typed Structured Fields, Organisational & Personal BYOK AI, RBAC, and Audit Logs.",
      license: { name: "Apache-2.0" },
    },
    servers: [{ url: origin, description: "Ugadocs Production Edge" }],
    tags: [
      { name: "System", description: "Health, discovery, and MCP manifest" },
      { name: "Auth & RBAC", description: "User accounts, sessions, and scoped AI agent tokens" },
      { name: "Workspaces & Audit", description: "Workspaces, team invitations, policies, and JSON/CSV audit logs" },
      { name: "Documents & Templates", description: "Document CRUD, institutional templates, revisions, and comments" },
      { name: "Fields", description: "Typed structured fields, validation, extraction, and rendering" },
      { name: "File Storage", description: "Per-principal isolated binary storage in Cloudflare R2" },
      { name: "Code Mode", description: "Cloudflare Code Mode typed catalog and multi-step execution" },
      { name: "AI & BYOK", description: "Organisational AI and Personal BYOK (OpenAI, Anthropic, Gemini, Copilot, Self-Hosted HTTPS)" },
    ],
    paths: {
      "/health": { get: { tags: ["System"], summary: "Health and runtime capabilities", responses: { "200": { description: "OK" } } } },
      "/mcp": { post: { tags: ["System"], summary: "Remote MCP Streamable HTTP endpoint (18 tools + Code Mode)", responses: { "200": { description: "JSON-RPC 2.0" } } } },
      "/.well-known/mcp.json": { get: { tags: ["System"], summary: "MCP server discovery metadata", responses: { "200": { description: "Discovery JSON" } } } },
      "/api/auth/register": { post: { tags: ["Auth & RBAC"], summary: "Register a Ugadocs user account", responses: { "201": { description: "Created" } } } },
      "/api/auth/login": { post: { tags: ["Auth & RBAC"], summary: "Sign in and mint session cookie + Bearer token", responses: { "200": { description: "OK" } } } },
      "/api/auth/me": { get: { tags: ["Auth & RBAC"], summary: "Inspect current authenticated principal", responses: { "200": { description: "Principal" } } } },
      "/api/v1/agent-tokens": {
        get: { tags: ["Auth & RBAC"], summary: "List scoped AI agent tokens", responses: { "200": { description: "Token list" } } },
        post: { tags: ["Auth & RBAC"], summary: "Mint a scoped RBAC AI agent token", responses: { "201": { description: "Created token" } } },
      },
      "/api/v1/workspaces/{id}/activity": {
        get: { tags: ["Workspaces & Audit"], summary: "List workspace audit events (supports ?format=csv export)", responses: { "200": { description: "JSON or CSV audit trail" } } },
      },
      "/api/v1/templates": {
        get: { tags: ["Documents & Templates"], summary: "List curated institutional structured document templates", responses: { "200": { description: "Template list" } } },
      },
      "/api/v1/documents": {
        get: { tags: ["Documents & Templates"], summary: "List workspace documents", responses: { "200": { description: "OK" } } },
        post: { tags: ["Documents & Templates"], summary: "Create document with {{field}} auto-discovery", responses: { "201": { description: "Created" } } },
      },
      "/api/v1/documents/{id}/fields/fill": {
        post: { tags: ["Fields"], summary: "Validate and fill structured fields", responses: { "200": { description: "Rendered output" } } },
      },
      "/api/v1/files": {
        get: { tags: ["File Storage"], summary: "List files in the authenticated principal's isolated R2 prefix", responses: { "200": { description: "OK" } } },
        post: { tags: ["File Storage"], summary: "Upload binary file to Cloudflare R2", responses: { "201": { description: "Uploaded" } } },
      },
      "/api/v1/codemode/types": {
        get: { tags: ["Code Mode"], summary: "Compact TypeScript SDK definitions for Code Mode", responses: { "200": { description: "text/plain" } } },
      },
      "/api/v1/codemode/execute": {
        post: { tags: ["Code Mode"], summary: "Execute a multi-step RBAC-enforced Code Mode pipeline", responses: { "200": { description: "Execution trace and outputs" } } },
      },
      "/api/v1/ai/providers": {
        get: { tags: ["AI & BYOK"], summary: "List supported AI providers (Organisational AI and Personal BYOK only)", responses: { "200": { description: "Catalog" } } },
      },
      "/api/ai/completions": {
        post: { tags: ["AI & BYOK"], summary: "Run AI completion using Organisational AI or Personal BYOK provider", responses: { "200": { description: "Completion" } } },
      },
    },
  };
}
