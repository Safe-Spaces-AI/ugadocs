// SPDX-License-Identifier: Apache-2.0

export function buildOpenApiSpec(origin: string, version: string): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "Ugadocs Agentic Ecosystem API",
      version,
      description:
        "Uganda's sovereign enterprise document runtime and agentic platform on Cloudflare Workers: REST API, Remote MCP Server with Cloudflare Code Mode, SQLite Durable Objects, Structured Fields, FileFran Storage Proxy, BYOK Multi-Provider AI, RBAC, and Rate Limiting.",
      license: { name: "Apache-2.0" },
    },
    servers: [{ url: origin, description: "Ugadocs Production Edge" }],
    tags: [
      { name: "System", description: "Health, discovery, and MCP manifest" },
      { name: "Auth & RBAC", description: "User accounts, sessions, and scoped AI agent tokens" },
      { name: "Documents", description: "Document CRUD, revisions, comments, and audit logs" },
      { name: "Fields", description: "Structured fields, validation, extraction, and rendering" },
      { name: "File Storage", description: "Main binary storage proxied through FileFran" },
      { name: "Code Mode", description: "Cloudflare Code Mode typed catalog and multi-step execution" },
      { name: "AI & BYOK", description: "Workers AI, Gemini, ChatGPT, Claude, Copilot, and Self-Hosted models" },
    ],
    paths: {
      "/health": { get: { tags: ["System"], summary: "Health and runtime capabilities", responses: { "200": { description: "OK" } } } },
      "/mcp": { post: { tags: ["System"], summary: "Remote MCP Streamable HTTP endpoint (includes Code Mode)", responses: { "200": { description: "JSON-RPC 2.0" } } } },
      "/api/auth/register": { post: { tags: ["Auth & RBAC"], summary: "Register a Ugadocs user account", responses: { "201": { description: "Created" } } } },
      "/api/auth/login": { post: { tags: ["Auth & RBAC"], summary: "Sign in and mint session cookie + Bearer token", responses: { "200": { description: "OK" } } } },
      "/api/auth/me": { get: { tags: ["Auth & RBAC"], summary: "Inspect current authenticated principal", responses: { "200": { description: "Principal" } } } },
      "/api/v1/agent-tokens": {
        get: { tags: ["Auth & RBAC"], summary: "List scoped AI agent tokens", responses: { "200": { description: "Token list" } } },
        post: { tags: ["Auth & RBAC"], summary: "Mint a scoped RBAC AI agent token (ugdoc_agt_...)", responses: { "201": { description: "Created token" } } },
      },
      "/api/v1/documents": {
        get: { tags: ["Documents"], summary: "List workspace documents", responses: { "200": { description: "OK" } } },
        post: { tags: ["Documents"], summary: "Create document with {{field}} auto-discovery", responses: { "201": { description: "Created" } } },
      },
      "/api/v1/documents/{id}/fields/fill": {
        post: { tags: ["Fields"], summary: "Validate and fill structured fields", responses: { "200": { description: "Rendered output" } } },
      },
      "/api/v1/files": {
        get: { tags: ["File Storage"], summary: "List files in FileFran main storage", responses: { "200": { description: "OK" } } },
        post: { tags: ["File Storage"], summary: "Upload binary file to FileFran main storage", responses: { "201": { description: "Uploaded" } } },
      },
      "/api/v1/codemode/types": {
        get: { tags: ["Code Mode"], summary: "Compact TypeScript SDK definitions for Code Mode", responses: { "200": { description: "text/plain" } } },
      },
      "/api/v1/codemode/execute": {
        post: { tags: ["Code Mode"], summary: "Execute a multi-step RBAC-enforced Code Mode pipeline", responses: { "200": { description: "Execution trace and outputs" } } },
      },
      "/api/v1/ai/providers": {
        get: { tags: ["AI & BYOK"], summary: "List supported AI providers (Workers AI, Gemini, ChatGPT, Claude, Copilot, Self-Hosted)", responses: { "200": { description: "Catalog" } } },
      },
      "/api/ai/completions": {
        post: { tags: ["AI & BYOK"], summary: "Run AI completion using platform Workers AI or BYOK provider", responses: { "200": { description: "Completion" } } },
      },
    },
  };
}
