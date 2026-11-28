# 190 — Ugadocs Cloudflare Agentic Development Ecosystem (`ugadocs.dev`)

**Status:** Deployed on `https://ugadocs.dev` (`cloudflare/`).
**Opened:** 2026-11-27. **Updated:** 2026-11-28.
**Scope:** `cloudflare/**` — Workers entrypoint, `OpenDocAgent`, `CollaborationRoom`, and `UgadocsAuth` SQLite Durable Objects, FileFran main storage adapter, BYOK multi-provider AI engine, RBAC & rate limiting, Remote MCP Server with Cloudflare Code Mode, Ugadocs Web SDK (`/sdk/ugadocs.mjs`), and zero-external-domain static staging.

---

## 1. Architecture Overview

| Capability | Implementation | Endpoint on `https://ugadocs.dev` |
| --- | --- | --- |
| **Landing & Ecosystem Studio** | Workers Static Assets (`ecosystem.html`) | `/`, `/ecosystem`, `/hub` |
| **Collaborative WASM Editor** | Staged zero-external-domain editor | `/editor.html`, `/embed.html` |
| **Developer REST API & OpenAPI 3.1** | Workers + Hono | `/api/v1/*`, `/api/v1/openapi.json` |
| **Remote MCP Server (Streamable HTTP)** | Agents SDK (`createMcpHandler`) | `/mcp`, `/.well-known/mcp.json` |
| **Cloudflare Code Mode for MCP** | Typed SDK catalog + multi-step RBAC pipeline executor | `/api/v1/codemode/types`, `/api/v1/codemode/execute`, MCP `codemode_search` / `codemode_execute` |
| **Main Binary File Storage** | Server-side proxy to FileFran (`filefran.safespaceshub.com`) + Cloudflare Edge Cache | `/api/v1/files`, `/api/v1/files/:id/download`, `/pkg/*.wasm` |
| **BYOK Multi-Provider AI** | Workers AI, Gemini, ChatGPT, Claude, Copilot, Self-Hosted Ollama/vLLM, Sovereign Built-in | `/api/v1/ai/providers`, `/api/ai/completions` |
| **Auth, Agent Tokens & RBAC** | `UgadocsAuth` SQLite Durable Object + PBKDF2-SHA256 + SHA-256 token hashes | `/api/auth/*`, `/api/v1/agent-tokens` |
| **Real-Time Collaboration** | `CollaborationRoom` Hibernatable WebSocket SQLite DO | `/ws/rooms/:roomId`, `/api/rooms/*` |
| **Direct Web App SDK** | Zero-dependency ES module | `/sdk/ugadocs.mjs` |

---

## 2. FileFran Main File Storage

Ugadocs uses **`filefran.safespaceshub.com`** as its primary binary storage backend, **strictly server-side** so browsers never contact external domains and `FILEFRAN_API_KEY` never leaves the Cloudflare Worker:

1. Set the FileFran key as a Worker secret:
   ```bash
   cd cloudflare
   npx wrangler secret put FILEFRAN_API_KEY
   ```
2. Upload/list/download/delete files through `https://ugadocs.dev/api/v1/files`:
   - `POST /api/v1/files` (multipart `file` or raw binary with `X-Filename`)
   - `GET /api/v1/files`
   - `GET /api/v1/files/:id/download`
   - `DELETE /api/v1/files/:id`
3. For >25 MiB WASM binaries (`casual_doc_wasm_bg.wasm`, `casual_doc_wasm_pdf_bg.wasm`), upload them to FileFran, set `FILEFRAN_WASM_ID` and `FILEFRAN_PDF_WASM_ID` in `wrangler.jsonc`, and `ugadocs.dev/pkg/*.wasm` streams them through Cloudflare's edge cache (`caches.default`, `Cache-Control: immutable`).

---

## 3. Individual BYOK AI Models & Subscriptions

Users and agents can select their preferred AI model per request without sharing keys with third-party storage (keys are passed in `X-Provider-Api-Key` and never logged or persisted):

| Provider ID | Use Case | Default Model |
| --- | --- | --- |
| `workers-ai` | Built-in Cloudflare Workers AI binding | `@cf/meta/llama-3.1-8b-instruct-fast` |
| `gemini` | Personal Google Gemini / AI Studio key | `gemini-2.5-flash` |
| `openai` | Personal OpenAI / ChatGPT API key | `gpt-4o-mini` |
| `anthropic` | Personal Anthropic Claude API key | `claude-sonnet-4-20250514` |
| `copilot` | GitHub Copilot / GitHub Models token | `gpt-4o` |
| `self-hosted` | Self-hosted HTTPS Ollama / vLLM / LM Studio (`baseUrl`, SSRF-filtered) | `llama3.1` |
| `sovereign-builtin` | Offline deterministic assistant (zero external calls) | `ugadocs-sovereign-v1` |

---

## 4. Authentication, AI Agent Auth, RBAC & Rate Limiting

- **Human Accounts (`/api/auth/register`, `/api/auth/login`, `/api/auth/me`, `/api/auth/logout`):** PBKDF2-SHA256 salted passwords (100,000 iterations), `HttpOnly; Secure; SameSite=Lax` cookies, and Bearer session tokens (`ugdoc_ses_...`).
- **Scoped AI Agent Tokens (`/api/v1/agent-tokens`):**
  - Prefix `ugdoc_agt_...`, stored as SHA-256 hashes (raw token shown once at creation), instant revocation (`DELETE /api/v1/agent-tokens/:id`), optional expiry, and optional `workspaceId` pinning.
  - **RBAC Role Hierarchy:** `owner (5) > editor (4) > suggester (3) > commenter (2) > viewer (1)`.
  - **Granular Scopes:** `documents:read`, `documents:write`, `fields:fill`, `files:read`, `files:write`, `ai:invoke`, `mcp:call`, `codemode:exec`, `admin:tokens`.
- **Fail-Closed Mode:** Set `REQUIRE_AUTH = "true"` in `wrangler.jsonc` or set `npx wrangler secret put UGADOCS_API_KEY` + `npx wrangler secret put GRANT_SIGNING_SECRET` to enforce authentication on all write, MCP, Code Mode, and WebSocket room routes.
- **Rate Limiting:** Sliding-window per-actor/per-IP limits across `api` (120/min), `ai` (30/min), `mcp` (90/min), `codemode` (30/min), and `auth` (20/min), plus per-agent custom `rateLimitPerMin`, emitting `X-RateLimit-*` and `429 Retry-After`.
- **Strict CORS:** Defaults to `https://ugadocs.dev` and `https://www.ugadocs.dev` (configurable via `ALLOWED_ORIGINS`).

---

## 5. Cloudflare Code Mode for MCP

Connect any MCP client to `https://ugadocs.dev/mcp`:
```bash
claude mcp add --transport http ugadocs https://ugadocs.dev/mcp
```

Instead of loading every tool schema and making N sequential LLM round-trips:
1. Call `codemode_search` (or `GET /api/v1/codemode/types`) to fetch the compact `declare namespace ugadocs` TypeScript SDK.
2. Call `codemode_execute` (or `POST /api/v1/codemode/execute`) with a multi-step pipeline referencing prior outputs via `$stepId.path` (up to 20 steps, zero dynamic `eval`, zero external network egress, per-step RBAC enforcement).

---

## 6. Zero External Domains on `ugadocs.dev`

`cloudflare/scripts/stage-assets.mjs` rewrites all staged web assets so `https://ugadocs.dev` emits zero third-party requests:
- Rewrites `opendoc.casualoffice.org` and upstream repo links to `https://ugadocs.dev`.
- Replaces `src/analytics.js` with a no-op stub (no `googletagmanager.com`).
- Rewrites `cdn.jsdelivr.net` font URLs in `src/web_fonts.mjs` to same-origin `/assets/fonts`.
- Rebrands visible titles and headers to **Ugadocs**.
