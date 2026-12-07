# 192 — UgaDocs Public Platform, Tryability, MCP Excellence & Go-To-Market Specification

**Status:** Shipped (Phase 1 public site, interactive demo, templates API, onboarding checklist, MCP docs, self-hosting guide) + Living Roadmap (30/60/90 days)
**Date:** 2026-12-05
**Audience:** Engineering, Product, Design, Developer Relations, Institutional Partnerships

---

## 1. Executive Summary

UgaDocs already has strong core engineering: a deterministic Rust/WebAssembly document runtime, high-fidelity DOCX/ODT/PDF support, a Cloudflare Worker backend (D1 + R2 + Durable Objects) with 16 RBAC-enforced Remote MCP tools and Cloudflare Code Mode, typed structured fields, Organisational/Personal BYOK AI routing, and a standalone self-hostable Rust Hub (`opendoc-hub`).

Historically, `ugadocs.dev` presented only a minimal sign-in card and a blog post, hiding its depth and creating immediate friction for evaluators. This specification and accompanying implementation transform `ugadocs.dev` into a credible, tryable, self-documenting product across four concrete pillars:

1. **Public Face (`/` + `/features` + `/blog` + `/changelog`):** Clear positioning around three pillars (Agent-Native, Infrastructure & AI Sovereignty, Familiar Collaborative Editing) with zero third-party trackers and dark/light mode.
2. **Zero-Friction Tryability (`/demo` + First-Run Onboarding):** An interactive browser demo with 4 real institutional structured templates (live validation, live document merge, live MCP JSON payload inspection) plus a 5-step onboarding checklist in Studio backed by `GET /api/v1/templates`.
3. **Best-in-Class MCP Documentation (`/mcp-docs`):** Exact schemas for all 16 Streamable HTTP MCP tools, ready-to-copy client configs (Claude Code, Claude Desktop, Cursor, Continue, curl), RBAC scope matrix, Code Mode examples, and institutional agent prompts.
4. **Honest Self-Hosting & Sovereignty Proof (`/self-hosting`):** Clear distinction between what is 100% self-hostable today (`opendoc-hub` + Docker/Systemd + MinIO/Ceph + local Ollama/vLLM) vs Cloudflare-hosted features (Remote MCP port into Rust Hub on the 60-day roadmap).

---

## 2. Detailed Information Architecture (`ugadocs.dev`)

| Route | Source File / Handler | Purpose | Auth Required |
| --- | --- | --- | --- |
| `/` | `cloudflare/public/landing.html` | Public marketing homepage | No |
| `/features` | `cloudflare/public/features.html` | Deep-dive on Structured Fields, AI Architecture, RBAC, Storage | No |
| `/demo` | `cloudflare/public/demo.html` | Interactive structured-fields & live MCP payload playground | No |
| `/mcp-docs` | `cloudflare/public/mcp-docs.html` | Complete Remote MCP Server & Code Mode reference | No |
| `/self-hosting` | `cloudflare/public/self-hosting.html` | Cloudflare, Docker, bare-metal Rust Hub, storage, AI, DR | No |
| `/blog` & `/blog/:slug` | `cloudflare/src/cms.ts` | Manifesto + "Building Ugadocs in Public" engineering series | No |
| `/changelog` | `cloudflare/src/cms.ts` | Chronological release notes | No |
| `/signin` (`/ecosystem`, `/hub`) | `cloudflare/public/ecosystem.html` | Sign in & Create Account (`?mode=register`) | No |
| `/studio.html` | `cloudflare/public/studio.html` | Workspace Studio, Onboarding Checklist, Agent Tokens, AI, Mail, Sync | Session |
| `/editor.html` | `webapp/editor.html` (staged) | Full Rust/WASM collaborative document editor | Session / Grant |
| `/mcp` | `cloudflare/src/mcp.ts` | Streamable HTTP Remote MCP Server | Bearer Agent Token |
| `/.well-known/mcp.json` | `cloudflare/src/index.ts` | Machine-readable MCP discovery metadata | No |
| `/api/v1/templates` | `cloudflare/src/templates.ts` | Public institutional structured template catalog | No |
| `/api/v1/openapi.json` | `cloudflare/src/openapi.ts` | Full OpenAPI specification | No |

---

## 3. Complete Homepage Copy (Shipped in `cloudflare/public/landing.html`)

- **Eyebrow:** `Built in Rust · Cloudflare & Self-Hosted · Zero Trackers`
- **H1:** `Collaborative documents built for humans, AI agents, and data sovereignty.`
- **Subheadline:** `Ugadocs combines familiar real-time document editing with typed structured fields, organisational or personal AI models, and a native remote MCP server. Keep your documents under your own rules, on Cloudflare or your own servers.`
- **CTAs:** `Start Free` (`/signin?mode=register`), `Try Live Demo` (`/demo`), `Read MCP Docs ->` (`/mcp-docs`).
- **Three Pillars:**
  1. *Agent-Native by Design* — Typed structured fields + permissioned Streamable HTTP MCP + Code Mode.
  2. *Infrastructure & AI Sovereignty* — Cloudflare Workers/D1/R2/DO or self-hosted Rust Hub + MinIO/Ceph + Org/BYOK AI.
  3. *Familiar Collaborative Editing* — Rust/WASM paginated engine, DOCX/ODT/PDF fidelity, comments, suggestions, version history.
- **Who It's For:** Governments & Public Institutions, Universities & Research Orgs, Regulated Enterprises, AI-Forward Teams.
- **Comparison Table:** Honest side-by-side vs Google Docs, Notion, and Microsoft 365 across Self-hosting, BYOK/Local AI, Native MCP, Typed Structured Fields, DOCX round-trip, and Zero Trackers.

---

## 4. MCP Documentation Specification (Shipped in `cloudflare/public/mcp-docs.html`)

- **Endpoint:** `https://ugadocs.dev/mcp` (Streamable HTTP, JSON-RPC 2.0, `Mcp-Session-Id`).
- **Authentication:** Scoped Bearer tokens minted via Studio or `POST /api/v1/agent-tokens` (SHA-256 hashed at rest, instant revocation, strict non-escalation).
- **Scopes:** `documents:read`, `documents:write`, `fields:fill`, `files:read`, `ai:invoke`, `codemode:exec`.
- **16 Production Tools (exact parity with `cloudflare/src/mcp.ts`):**
  - Workspace/Documents: `list_workspaces`, `list_documents`, `create_document`, `get_document`, `update_document` (with `baseRevision` concurrency guard), `delete_document` (soft-delete), `list_versions`.
  - Structured Fields: `list_fields`, `upsert_field`, `fill_fields`, `extract_fields`.
  - Collaboration/Storage/AI/Embed: `add_comment`, `list_files`, `ai_document_assist`, `get_embed_snippet`.
  - Orchestration: `codemode_search`, `codemode_execute` (up to 20 chained steps with `$stepId.path` references and `dryRun`).
- **Rate Limits & Errors:** Sliding-window rate limits with `X-RateLimit-*` headers; uniform "not found" responses to prevent cross-workspace document enumeration; structured `validation.errors[]` on invalid field values.

---

## 5. Self-Hosting & Sovereignty Plan (Shipped in `cloudflare/public/self-hosting.html`)

### Honest Parity Today
- **100% Self-Hostable Today (`opendoc-hub`):** Rust/WASM editor, real-time WebSocket OT collaboration, local accounts & RBAC, local disk / MinIO / Ceph / S3 storage & vault backups, direct LAN Ollama / vLLM AI inference, domain allowlists, audit trail.
- **Cloudflare-Native Today (`cloudflare/`):** Everything in the Cloudflare stack (Workers, D1, R2, Durable Objects, Cloudflare Email) can be deployed into the customer's own Cloudflare account today. Remote Streamable HTTP MCP + Code Mode currently live in `cloudflare/src/mcp.ts`.
- **60-Day Independence Target:** Port the exact 16-tool Streamable HTTP MCP server and structured-fields API into `crates/opendoc-relay` (`opendoc-hub`) so air-gapped on-premises deployments have 100% MCP parity with Cloudflare.

### Recommended Topologies
1. **Small Team (5–50 users):** Single 4 vCPU / 8 GB RAM Linux VPS running `docker-compose.ugadocs.yml` behind Caddy automatic TLS, with nightly encrypted Restic/S3 backups.
2. **University (500–10,000 users):** Rust Hub behind campus reverse proxy/SSO, MinIO cluster on campus SAN, and local GPU node running vLLM/Ollama inside faculty VLAN.
3. **Government Department:** Primary domestic facility (e.g., NITA-U or contracted Raxio DC), separately powered secondary DR site with Ceph/MinIO replication, strict email domain allowlists, and external SIEM/WORM audit replication.

---

## 6. Tryability & First-Run Onboarding Specification

### Public Demo (`/demo`)
- Zero-signup browser experience running 100% client-side with zero trackers.
- Pre-loaded with 4 institutional templates: Government Cabinet Memo, University Research Note, Executive Meeting Minutes with Action Items, and Vendor Contract Review Sheet.
- Real-time field validation (`required`, `email`, `date`, `number`, `dropDownList`, `checkbox`), live rendered document preview, raw `{{field:type|default}}` token viewer, and live MCP `fill_fields` JSON payload preview.
- Direct bridge to `/editor.html` (full Rust/WASM editor) and `/signin?mode=register`.

### First-Run Onboarding (Shipped in `cloudflare/public/studio.html`)
Dismissible 5-step checklist shown on first entry into Studio:
1. **Create First Structured Document:** Pick from `/api/v1/templates` and create a live document in the active workspace in one click.
2. **Inspect Structured Fields:** Jump directly to Smart Templates to test schema extraction and validated merge.
3. **Select AI Model:** Configure Organisational AI (owners) or test Personal BYOK (members).
4. **Connect MCP Client:** Copy ready-to-paste Claude/Cursor config from Studio or `/mcp-docs`.
5. **Invite Teammates:** Jump to Workspace member management to send domain-validated team invites.

---

## 7. Structured Fields & AI Model Architecture

### Structured Fields (`cloudflare/src/fields.ts`)
- **Syntax:** `{{key}}`, `{{key:kind}}`, `{{key:kind|default}}`, parsed in O(n).
- **11 Field Kinds:** `plainText`, `richText`, `number`, `date`, `checkbox`, `dropDownList`, `comboBox`, `email`, `url`, `signature`, `picture`.
- **Validation:** Enforces `required`, ISO `YYYY-MM-DD` dates, RFC-style email/URL formats, numeric bounds, dropdown option membership, and regex patterns before any merge or persistence.
- **Outputs:** Deterministic rendering to `markdown`, XSS-escaped `html`, `text`, or `opendoc-json`.

### AI Model Architecture (`cloudflare/src/ai.ts`)
- **Strict Policy:** Only `org` (Organisational AI configured by workspace admin, AES-256-GCM envelope-encrypted in D1) or explicit Personal BYOK (`openai`, `anthropic`, `gemini`, `copilot`, `self-hosted`).
- **Zero Silent Fallback:** Never falls back to shared platform models or canned responses when unconfigured.
- **SSRF Defense:** Cloudflare Worker enforces `https:` and blocks loopback, link-local metadata (`169.254.0.0/16`), and private RFC1918 ranges. Self-hosted `opendoc-hub` allows direct `http://127.0.0.1:11434/v1` for air-gapped Ollama/vLLM.

---

## 8. Feature Prioritization Roadmap (30 / 60 / 90 Days)

### Next 30 Days (Conversion, Tryability & Core Institutional Workflows)
- [x] Ship public marketing site (`/`, `/features`, `/mcp-docs`, `/self-hosting`, `/demo`) with dark mode and zero trackers.
- [x] Ship `GET /api/v1/templates` and Studio first-run onboarding checklist.
- [ ] Add ephemeral 2-hour sandbox demo workspaces (auto-purged via Cloudflare Cron Trigger) for full live collaborative testing without sign-up.
- [ ] Add one-click "Export Structured DOCX / PDF" preserving typed field metadata and clean print layout.

### Days 31–60 (Sovereignty Parity & Governance)
- [ ] Port the 16-tool Streamable HTTP MCP server into `crates/opendoc-relay` (`opendoc-hub`) for 100% air-gapped MCP parity.
- [ ] Add workspace audit log CSV/JSON export + webhook streaming to external SIEM / WORM buckets.
- [ ] Add per-document RBAC inheritance rules and read-only mobile reader view optimization (`@media` touch typography & outline drawer).

### Days 61–90 (Enterprise Scale & Ecosystem)
- [ ] Official Helm chart for Kubernetes deployments of `opendoc-hub` + MinIO + Ollama.
- [ ] Workspace-level AI policy controls (e.g., "Disable personal BYOK — enforce Organisational AI only").
- [ ] Expanded institutional template library (Procurement RFP, Parliamentary Bill Brief, Grant Budget Narrative) with org-custom template publishing.

---

## 9. Design System Notes (`cloudflare/public/site.css`)

- **Palette:** Light mode canvas `#fafaf8`, crisp surface `#ffffff`, deep forest ink `#111915`, primary sovereign green `#176b45` (`#34d399` in dark mode), familiar action blue `#1a73e8` (`#60a5fa` in dark mode), subtle 3px Ugandan national ribbon top accent.
- **Typography:** Self-hosted `Inter` (UI/prose) and `JetBrains Mono` (code/schemas/field tokens) via `/src/fonts.css` — zero external Google Fonts requests.
- **Accessibility:** Skip-to-content links, visible `2px` focus rings, semantic landmarks (`header`, `nav`, `main`, `article`, `aside`, `footer`), `aria-selected` tabs, high-contrast light and dark tokens.

---

## 10. Positioning, Messaging & Go-To-Market Assets

### Master Positioning Statement
For governments, universities, regulated enterprises, and AI-forward teams who refuse to hand their institutional memory to opaque SaaS monopolies, **UgaDocs** is the sovereign, agent-native collaborative document platform built in Rust. Unlike Google Docs, Notion, or Microsoft 365, UgaDocs combines familiar DOCX-grade collaborative editing with typed structured fields, your choice of local/organisational AI models, and a native remote MCP server — deployable on Cloudflare or your own servers with zero trackers.

### Audience One-Pagers (Core Talking Points)
1. **Governments & Public Institutions:** Domestic hosting (NITA-U / Raxio / on-prem), zero foreign SaaS lock-in, email domain allowlists, resharing restrictions, audit trails, and Cabinet-ready structured memo templates.
2. **Universities & Research Organisations:** Self-hosted campus deployment with local GPU LLMs (Ollama/vLLM) so unpublished research and IRB/ethics data never leave campus; structured grant & protocol metadata.
3. **Private Enterprises:** High-fidelity DOCX round-trip, strict per-document RBAC, envelope-encrypted credentials, automatic S3/MinIO mirroring, and native Claude/Cursor MCP automation without data leakage.

### "Building UgaDocs in Public" Content Series Outline
1. *Why We Built a Sovereign Document Engine in Rust (Manifesto)*
2. *Designing Typed Structured Fields That Both Humans and LLMs Can Edit Safely*
3. *Shipping a 16-Tool Streamable HTTP MCP Server + Code Mode on Cloudflare Workers*
4. *Zero-Fallback AI Architecture: Why UgaDocs Refuses to Silently Route Your Prompts*
5. *Running Collaborative DOCX Editing Inside National Borders: MinIO, Ceph, and Local Ollama*

### Launch Announcement Draft (Beta Public Relaunch)
> Today we are opening the new **ugadocs.dev** — a sovereign, agent-native collaborative document platform built in Rust.
>
> Most teams are forced to choose between familiar editing (Google Docs/Word), AI agent automation, and data sovereignty. With UgaDocs you get all three:
> - **Interactive Demo (no sign-up):** Try typed structured fields and live MCP payloads at `https://ugadocs.dev/demo`
> - **Native Remote MCP Server:** Connect Claude or Cursor in 30 seconds (`https://ugadocs.dev/mcp-docs`)
> - **Organisational & Personal AI:** Bring your own local Ollama/vLLM or personal BYOK keys — zero silent model fallbacks
> - **Self-Hostable & Zero Trackers:** Apache-2.0 licensed, deployable on Cloudflare or your own Docker/Linux servers (`https://ugadocs.dev/self-hosting`)
>
> Try the live demo, inspect the code on GitHub, and tell us what institutional workflow you want to automate next.

---

## 11. Risks & Open Questions

1. **MCP Parity Gap on Self-Hosted Hub:** Until the 16-tool Streamable HTTP MCP server is ported from `cloudflare/src/mcp.ts` into `crates/opendoc-relay`, fully air-gapped deployments use the REST API rather than MCP. Mitigation: prioritized in Days 31–60 and disclosed transparently on `/self-hosting`.
2. **Ephemeral vs Client-Side Demo:** The shipped `/demo` runs 100% client-side (zero abuse/spam risk, instant load). Adding full multi-user ephemeral sandbox rooms requires strict rate-limiting, Turnstile/abuse controls, and automated TTL cleanup.
3. **Org-Level "Disable Personal BYOK" Policy:** High-security ministries may want to forbid personal external API keys entirely and enforce `org`-only AI. Tracked for Days 61–90.
4. **Mobile Reader Experience:** The Rust/WASM canvas editor is desktop-first; adding a lightweight responsive HTML reader mode for mobile review/commenting is tracked for Days 31–60.
