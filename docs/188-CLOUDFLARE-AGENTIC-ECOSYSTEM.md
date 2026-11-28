# 188 — Cloudflare Agentic Development Ecosystem

**Status:** Implemented (`cloudflare/`).
**Opened:** 2026-11-27.
**Scope:** `cloudflare/**` (Workers entrypoint, `OpenDocAgent` & `CollaborationRoom` Durable Objects, Structured Fields Engine, Remote MCP Server, OpenAPI 3.1 spec, Web App Integration SDK, Ecosystem Studio UI, and R2 WASM staging).

---

## 1. Architecture Overview

OpenDoc's core Rust/WASM engine (`crates/**`) and local-first browser editor (`webapp/**`) remain 100% independent of any server. The `cloudflare/` workspace layers an optional, globally distributed **Cloudflare Agentic Development Ecosystem** on top of them:

| Capability | Cloudflare Primitive | Endpoint / Entrypoint |
| --- | --- | --- |
| **Developer REST API & OpenAPI 3.1** | Workers + Hono | `/api/v1/*`, `/api/v1/openapi.json` |
| **Remote MCP Server (Streamable HTTP)** | Agents SDK (`createMcpHandler`) | `/mcp`, `/.well-known/mcp.json` |
| **Stateful Workspace & Document Agent** | `OpenDocAgent` (SQLite Durable Object) | `/agents/opendoc-agent/<workspaceId>` |
| **Real-Time Collaboration & Room Journals** | `CollaborationRoom` (Hibernatable WebSocket SQLite DO) | `/ws/rooms/<roomId>`, `/api/rooms/*` |
| **Structured Fields & Template Engine** | Deterministic O(n) parser, validator, & renderer | `/api/v1/documents/:id/fields/*` |
| **Edge AI Document Assistant** | Workers AI (`AI` binding) + deterministic offline fallback | `/api/ai/completions` |
| **Direct Web App Integration SDK** | Zero-dependency ES Module | `/sdk/opendoc-ecosystem.mjs` |
| **Interactive Ecosystem Studio UI** | Workers Static Assets | `/ecosystem`, `/hub` |
| **Large WebAssembly Binaries (>25 MiB)** | Cloudflare R2 (`OPENDOC_STORAGE`) streamed with `application/wasm` | `/pkg/*.wasm`, `/pkg-pdf/*.wasm` |

---

## 2. Structured Fields Engine

Documents support Word Content Control kinds (`plainText`, `richText`, `number`, `date`, `checkbox`, `dropDownList`, `comboBox`, `picture`) plus web-app form fields (`email`, `url`, `signature`).

- Placeholders follow `{{field_key}}`, `{{field_key:type}}`, or `{{field_key:type|default}}`.
- Creating or updating a document automatically discovers and merges field definitions.
- `POST /api/v1/documents/:id/fields/fill` validates every value (required, type, bounds, options, email, URL, regex) and renders Markdown, HTML (escaped), plain text, or OpenDoc JSON snapshots (`opendoc.snapshot.v1`).

---

## 3. Remote MCP Server

Mounted at `/mcp` using Streamable HTTP (`createMcpHandler` from `agents/mcp`), creating a fresh `McpServer` instance per request. Exposes 11 tools:

`list_documents`, `create_document`, `get_document`, `update_document`, `list_fields`, `upsert_field`, `fill_fields`, `extract_fields`, `add_comment`, `ai_document_assist`, and `get_embed_snippet`.

---

## 4. Deployment & Operations

```bash
cd cloudflare
npm install
npm run types        # Regenerate worker-configuration.d.ts from wrangler.jsonc
npm run typecheck    # TypeScript strict check
npm test             # Vitest unit tests
npm run stage        # Stage webapp + Studio + SDK (skips >24 MiB WASM)
npm run upload-wasm  # Upload >25 MiB WASM binaries to R2 bucket
npm run deploy       # Stage and deploy Worker + Durable Objects + Static Assets
```

Optional secrets (set with `npx wrangler secret put <NAME>`):
- `OPENDOC_API_KEY`: If set, protects all write/mutation endpoints via constant-time Web Crypto verification (`Authorization: Bearer <key>` or `X-API-Key`).
- `GRANT_SIGNING_SECRET`: HMAC-SHA256 signing key for room and embed JWT grants.
