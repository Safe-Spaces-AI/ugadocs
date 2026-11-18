# 184 — Self-Hosted Collaboration, Accounts, Workspaces and AI Hub (`opendoc-hub`)

**Status:** Implemented (`RM-55`).
**Opened:** 2026-11-07.
**Scope:** `server/src/hub/**`, `server/src/bin/opendoc-hub.rs`, `webapp/src/hub_client.mjs`, `webapp/tests/hub_client.test.mjs`, `Dockerfile.hub`, and `docker-compose.hub.yml`.

---

## 1. Purpose and boundary

OpenDoc's engine (`crates/**`) and browser editor (`webapp/**`) are local-first and require no server to open, lay out, edit, or save a document (`docs/162`). At the same time, organisations that self-host OpenDoc as a complete alternative to Google Docs or ONLYOFFICE Docs need an out-of-the-box host platform that implements all four host contracts the editor defines:

1. **Accounts, authentication, workspaces, and role-based document permissions** ("account concepts"), including per-account storage and AI token/request quotas.
2. **Multi-room real-time collaboration and shared version history** (`globalThis.OPENDOC_COLLABORATION` per `docs/169` and `docs/175`, plus `opendoc_relay` WebSocket rooms with Ed25519-signed JWT grants per ADR-060 / ADR-070).
3. **Host identity and workspace directory** (`window.opendoc.identify` and `window.opendoc.directory = { search, notify }` for `@mention` typeahead and notifications in comments).
4. **Configurable server-side AI integration and room co-editing** (`window.opendoc.aiProvider` per `docs/183` / ADR-077, proxying to OpenAI-compatible endpoints, Anthropic Messages, Google Gemini, local Ollama, or a built-in deterministic offline assistant, with per-account usage tracking and tracked-change suggestions authored `"Casual AI on behalf of <Person>"`).

### Structural invariants preserved

- **No engine dependency on the server:** `crates/**` remains 100% independent of `server/` (`nothing_under_crates_depends_on_the_relay`).
- **The standalone editor and single-room relay remain untouched:** `Dockerfile.editor`, `Dockerfile.relay`, `docker-compose.yml`, and `opendoc-relay`'s CLI remain unchanged (`webapp/tests/deployment_contract.test.mjs`).
- **One binary, zero external database required:** `opendoc-hub` is a second binary in `server/` (`[[bin]] name = "opendoc-hub"`) using a crash-safe atomic JSON/blob store and `opendoc_relay` durable room journals on disk, ready via `cargo run -p opendoc-relay --bin opendoc-hub` or `docker compose -f docker-compose.hub.yml up --build`.

---

## 2. Account, Workspace, Quota, and Permission Model

### 2.1 User accounts and sessions

- Every account holds `{ id, email, name, initials, color, password_hash, salt, created_at, quotas, usage }`.
- Passwords are salted with 16 random bytes and hashed with 10,000 rounds of keyed SHA-256; verification is constant-time.
- Signing in or registering issues an opaque session token accepted via `Authorization: Bearer <token>` or the `opendoc_hub_session` `HttpOnly; SameSite=Lax` cookie.
- Each account has explicit quotas (`AccountQuotas`) and live counters (`AccountUsage`):
  - `max_documents` (default `100`) and `documents_count`
  - `max_storage_bytes` (default `256 MiB`) and `storage_bytes`
  - `max_ai_requests` (default `1,000`) and `ai_requests`
  - `max_ai_tokens` (default `2,000,000`) and `ai_tokens`

### 2.2 Workspaces and role-based access control (RBAC)

- A `Workspace` groups members (`owner`, `editor`, `suggester`, `commenter`, `viewer`) and documents.
- Every document (`DocumentRecord`) belongs to an owner and optionally a workspace, and is paired 1:1 with a durable `opendoc_relay` room (`room_id`).
- Effective role resolution (`resolve_document_role`) evaluates, from strongest to weakest:
  1. Document owner → `owner`
  2. Explicit per-document ACL entry (`document.acl[user_id]`)
  3. Workspace membership role (`workspace.members[user_id]`)
  4. Document link-sharing ceiling (`document.public_role`: `None` or one of `viewer | commenter | suggester | editor`)
- The five roles map directly to `opendoc_relay::role_capabilities`:
  - `viewer`: read-only broadcast participant
  - `commenter`: may add/reply to comments
  - `suggester`: may propose tracked changes and comments
  - `editor`: may edit directly, suggest, and comment
  - `owner`: full document and sharing control

---

## 3. Real-Time Collaboration and Ed25519 Room Grants

1. **Keypair:** On startup, `opendoc-hub` loads or generates a 32-byte Ed25519 signing key (`hub.ed25519.key`).
2. **Grant minting (`POST /api/rooms/<room_id>/grant`):**
   - Authenticates the caller (or admits a guest when `public_role` allows link access), resolves their role for `<room_id>`, and signs an RFC 7515 / RFC 8037 EdDSA JWT:
     - Header: `{"alg":"EdDSA","typ":"JWT"}`
     - Claims: `{ sub, aud: room_id, exp, role, name, initials, color }`
3. **WebSocket room multiplexing (`GET /ws/rooms/<room_id>`):**
   - On the same HTTP listener port, `opendoc-hub` inspects the HTTP upgrade request. When `Upgrade: websocket` targets `/ws/rooms/<room_id>`, it completes the RFC 6455 handshake (`websocket::accept_key`) and hands the upgraded stream and any pipelined bytes to `opendoc_relay::serve::participant_after_handshake`.
   - Each room runs `Relay::new(room, Access::Granted(Box::new(JwtVerifier::new(&public_key, room_id))))`, so every join is cryptographically verified and every operation is capability-checked by the engine.
4. **Snapshots and shared version history:**
   - `POST /api/rooms/share` (`createShare`) creates a document + room, persists the initial `collabSnapshot()` seed package at revision `0`, and returns `{ room, documentUrl, revision: 0 }`.
   - `GET /api/rooms/<room_id>/seed.json` and `GET /api/rooms/<room_id>/snapshot` serve the authoritative snapshot package (`snapshotFor`).
   - `POST /api/rooms/<room_id>/snapshot` (`publishSnapshot`) monotonically persists checkpoints at higher revisions.
   - `GET/POST /api/rooms/<room_id>/versions` and `GET /api/rooms/<room_id>/versions/<version_id>` implement `listVersions`, `saveVersion` (attesting the author from the authenticated session), and `versionBytes`.

---

## 4. AI Integration and Multi-User Co-Editing

1. **Unified AI Provider Endpoint (`POST /api/ai/completions`):**
   - Speaks the OpenDoc AI Provider Contract (`docs/183` §3): OpenAI Chat Completions request/response JSON.
   - Supports five configurable backend presets (`GET/PUT /api/ai/config` or environment variables `OPENDOC_AI_PROVIDER`, `OPENDOC_AI_BASE_URL`, `OPENDOC_AI_MODEL`, `OPENDOC_AI_API_KEY`):
     - `openai` (OpenAI, Azure/vLLM/LM Studio/OpenRouter/Mistral OpenAI-compatible `/v1/chat/completions`)
     - `gemini` (Google Gemini OpenAI-compatible endpoint)
     - `anthropic` (Anthropic Messages `/v1/messages`, automatically translated to/from the Chat Completions contract)
     - `ollama` (Local Ollama `http://localhost:11434/v1/chat/completions`)
     - `builtin` (Deterministic local document assistant for offline/self-hosted environments without external API keys — supports `draft`, `rewrite`, `summarise`, `translate`, `review`, `comment`, and `chat`)
2. **Quota enforcement and privacy-preserving audit:**
   - Before executing a completion, `opendoc-hub` checks the user's `ai_requests` and `ai_tokens` against their `AccountQuotas`. If exceeded, it returns HTTP `429` with OpenDoc AI error code `"over-budget"`.
   - After completion, it increments `ai_requests` and `ai_tokens` and appends an audit entry recording `{ timestamp, user_id, purpose, provider, model, prompt_tokens, completion_tokens, status }` — never storing prompt or document text.
3. **Room Chat & `@AI` Co-Editor (`GET/POST /api/rooms/<room_id>/chat`):**
   - Collaborators in a room can exchange real-time chat messages and invoke `@ai <instruction>` in shared rooms, which replies in the room transcript and can be inserted into the document as a tracked suggestion (`"Casual AI on behalf of <User>"`).

---

## 5. Email Collaboration Invitations & External Document Import

### 5.1 Email invitations and role-based sharing

1. **Invite Generation (`POST /api/documents/<id>/invites`):**
   - Document owners or editors can invite collaborators by email address with a specified role (`viewer`, `commenter`, `suggester`, `editor`).
   - If the invitee already has an account, access is granted directly in the document ACL and the invitation is recorded as `accepted`.
   - If the invitee does not have an account yet, a secure high-entropy token is minted (`tok_<secret>`) and a shareable invitation link (`/invite.html?token=tok_...`) is generated.
2. **Dedicated Invitation Landing Page (`webapp/invite.html`):**
   - Public preview endpoint (`GET /api/invites/<token>`) displays document title, inviter name, and granted role without requiring credentials.
   - Invitees can sign in with an existing account or register a new account directly on the landing page.
   - When an invited user registers or logs in with their email, all pending invitations for that email are automatically claimed (`claim_pending_invites_for_user`) and bound to the user's account with the designated role.
   - Direct acceptance endpoint (`POST /api/invites/<token>/accept`) provides idempotent role attribution and returns the editor URL (`/editor.html?room=<room_id>&document=<doc_id>`).
3. **Revocation and Audit:**
   - Document owners can list all pending/accepted invitations (`GET /api/documents/<id>/invites`) and revoke pending invitations (`DELETE /api/documents/<id>/invites/<invite_id>`).

### 5.2 External Document Import

1. **Universal Import Endpoint (`POST /api/documents/import`):**
   - Accepts document file payloads as base64 JSON (`file_base64` or `content_base64`) or binary uploads with `X-Filename` and optional `X-Workspace-Id` headers.
   - Supports Word (`.docx`), OpenDocument (`.odt`), Rich Text (`.rtf`), plain text (`.txt`), and OpenDoc state (`.json`).
   - Automatically initializes a persistent document record, pairs it with an append-only collaborative room journal, writes the initial revision `0` snapshot seed, and returns the document metadata and collaborative editor URL.
2. **Dashboard Integration:**
   - The Hub Dashboard (`/hub`) features an "Import Document" control with drag-and-drop / file-picker support that reads file bytes, calls `/api/documents/import`, and opens the collaborative room in the WebAssembly editor.

### 5.3 WebAssembly Engine & Container Deployment

- **Engine Compilation:** Built with `--target wasm32-unknown-unknown --features web-host-fonts --release` and `wasm-bindgen-cli` web bindings in `webapp/pkg/`.
- **Docker Compose:** `docker-compose.hub.yml` mounts persistent `/var/lib/opendoc-hub` for state and `./webapp:/opt/opendoc/webapp:ro` for instant updates.
- **Verification Gates:**
  - `node webapp/tests/e2e_ugadocs_suite.mjs` (13/13 comprehensive integration tests passing).
  - `node webapp/tests/e2e_hub_integration.mjs` (12/12 integration tests passing against live container).
  - `node webapp/tests/hub_client.test.mjs` (4/4 client tests passing).
  - `node webapp/tests/tracker_single_queue.test.mjs` (9/9 backlog and archive coverage assertions passing).

---

## 6. Ugadocs Rebranding & Google Docs Enterprise Aesthetic

`opendoc-hub` provides a complete rebranding to **Ugadocs-uganda's Enterprise Docs**, designed for sovereign public and private sector deployments.

### 6.1 Visual Identity and Design System
- **Google Docs Palette:** Clean white document surface cards (`#ffffff`), neutral canvas background (`#f8f9fa`), primary Google action blue (`#1a73e8`), hover blue (`#174ea6`), subtle accent tint (`#e8f0fe`), border contours (`#dadce0`), high-contrast typography (`#202124`), and secondary metadata (`#5f6368`).
- **National Accent:** Integrated patriotic Ugandan tricolor ribbon (Black, Yellow, Red) and national insignia badges.
- **Pill Navigation & Cards:** Material/Google Docs styled rounded pill buttons (`border-radius: 24px`), tabbed navigation headers, and segmented panels.

### 6.2 Application Scope
- **Interactive Hub Dashboard (`/hub`):** Tabbed interface featuring Documents & Collaboration, Account Management Suite, Security & Audit Trail, Email Dispatch Engine, and Sovereign AI Copilot.
- **Branded Invitation Experience (`/invite.html`):** Sovereign invitation portal showing document metadata, inviter profile, role badge, and one-click account creation or sign-in.
- **Document Editor (`/editor.html`):** Rebranded application title and collaborative co-editing presence.

---

## 7. Account Management Suite & Security Audit Logging

For self-hosted enterprise administration, `opendoc-hub` includes an integrated administrative governance suite accessible to organization administrators.

### 7.1 Administration & Metrics API
- `GET /api/admin/metrics`: Aggregates organization-wide analytics:
  - `total_users`: Registered accounts.
  - `total_documents`: Active collaborative documents.
  - `total_storage_bytes`: Cumulative bytes across document snapshots and journals.
  - `total_ai_tokens`: Cumulative sovereign AI token consumption.
  - `total_emails_dispatched`: Total outbound emails dispatched.
- `GET /api/admin/users`: Lists all registered accounts with live usage, quota allocations, account status (`active` | `suspended`), and administrative flags.
- `PUT /api/admin/users/:id`: Updates an account's quota limits (`max_documents`, `max_storage_bytes`, `max_ai_requests`, `max_ai_tokens`), administrative role, and lifecycle status (`active` or `suspended`). Suspended accounts are immediately denied login and token issuance.

### 7.2 Immutable Audit Trail
- `GET /api/admin/audit`: Chronological security and activity audit journal recording actor ID, actor email, action category (`login`, `register`, `document_create`, `document_import`, `document_share`, `invite_create`, `invite_accepted`, `role_change`, `quota_updated`, `email_dispatched`), target entity, structured details, and caller IP address.

---

## 8. Outbound Email Dispatch Engine

The Hub features a built-in email notification subsystem for collaboration invitations and administrative notifications.

### 8.1 Dispatch Capabilities
- **Branded Responsive HTML Templates:** Responsive email templates with Uganda's national tricolor ribbon, document title, inviter display name, permission badge (`Viewer`, `Commenter`, `Suggester`, `Editor`), and Google Docs blue call-to-action button linking directly to the invitation token endpoint.
- **Zero-Dependency Safe Outbox:** When SMTP credentials are not configured or in air-gapped intranet environments, all outgoing notifications are safely logged to an internal durable journal (`dispatched_emails`) viewable in the Admin UI.
- **SMTP Delivery (`dispatch_email`):** Direct TCP/TLS socket communication supporting STARTTLS, custom SMTP ports (587, 465, 25), and authentication.
- **Admin Configuration & Outbox Inspection:**
  - `GET /api/admin/email/config` & `PUT /api/admin/email/config`: Manage SMTP host, port, credentials, TLS, and sender identity.
  - `POST /api/admin/emails/test`: Send a test notification to verify outbound transport.
  - `GET /api/admin/emails`: Inspect outbox delivery status, recipient, timestamp, and error logs.

---

## 9. Perimeter Security, Domain Restriction, Sovereign Geofencing & Anti-Proxy Engine

To safeguard classified government and enterprise records, `opendoc-hub` includes an autonomous, zero-cloud-dependency network perimeter security engine (`server/src/hub/geo.rs`).

### 9.1 Sovereign Geolocation & IP Resolution
- **Offline Autonomous IP Lookup:** Embedded matcher recognizing major sovereign Ugandan subnets (MTN Uganda `196.201.216.0/21`, `41.220.0.0/16`; Airtel Uganda `197.239.0.0/16`, `41.222.0.0/16`; RENU Research and Education Network `196.43.128.0/18`; Uganda Telecom `196.0.8.0/22`; Africell `41.210.128.0/18`; National loopback & intranet `127.0.0.1`, `10.0.0.0/8`, `192.168.0.0/16`, `172.16.0.0/12`), alongside East African partner states (KE, TZ, RW) and international allocations.
- **Zero Third-Party SaaS Calls:** No runtime calls to commercial GeoIP services or external APIs, preserving sovereign confidentiality and ensuring 100% functionality on air-gapped intranet networks.
- **Edge Header Interoperability:** Safely reads upstream reverse-proxy/CDN geolocation headers (`CF-IPCountry`, `X-Country-Code`, `X-Geo-Country`, `X-Client-Country`) when present, falling back to autonomous IP subnet inspection.

### 9.2 Strict Anti-Proxy & VPN Interception
- When `block_proxies` is enabled on a document or globally (`block_all_proxies: true`), incoming client requests are inspected before admission:
  - Detection of proxy intermediaries via `Via` header presence;
  - Detection of forwarder proxy chains in `Forwarded` (`by=`, `for=`);
  - Multi-hop detection in chained `X-Forwarded-For` headers (multiple comma-separated IP hops);
  - Direct proxy signatures (`Proxy-Connection`, `X-Proxy-ID`, `X-Is-Proxy: 1`, `X-Force-Proxy: 1`).
- Proxy violations immediately reject connection with HTTP `403 Forbidden` (`code: "proxy_forbidden"`), log a `security_proxy_blocked` audit event, and block room token issuance.

### 9.3 Organizational Email Domain Restrictions
- Documents and organizations can restrict access to specified email domains (e.g., `["finance.go.ug", "gou.go.ug"]`).
- **Enforcement Points:**
  1. **Collaborator Invitations:** Creating an email invitation (`POST /api/documents/:id/invites`) validates the recipient domain. If not permitted, the invitation is rejected upfront with HTTP `400 Validation Error`.
  2. **Room Admission & JWT Issuance:** Entering a collaborative room (`POST /api/rooms/:room_id/grant`) cross-references the user's verified account email domain against the document's allowed domain policy. Unauthorized domains are denied with HTTP `403 Forbidden` (`code: "domain_forbidden"`).

### 9.4 Document-Level & Organization-Level Geofencing
- Document creators and administrators can specify an allowlist of approved countries (e.g. `["UG"]`).
- Any attempt to access the document from an unapproved country is blocked at the perimeter with HTTP `403 Forbidden` (`code: "geofence_forbidden"`).
- Watermark enforcement: documents can specify a visual classification watermark (e.g. `"CONFIDENTIAL - MINISTRY OF FINANCE UGANDA"`).

---

## 10. Centralized Administration & Governance Panel (`/hub`)

All configuration knobs that power Ugadocs are retained directly within the verified Admin Panel (`/hub`), organized into dedicated enterprise suites:

1. **📄 Documents & Collaboration:**
   - Global link-sharing policy (`default_public_role`);
   - Public link creation toggle (`allow_public_links`);
   - Maximum external document upload quota (`max_import_size_mb`);
   - Document version snapshot retention period (`retention_days`);
   - Default organizational watermark.
   - Interactive document management table with per-document "Share & Security" perimeter modal.

2. **🛡️ Security & Audit Trail:**
   - Global geofencing toggle (`geofence_enabled`);
   - Allowed countries list (`default_allowed_countries`);
   - Strict anti-proxy enforcement toggle (`block_all_proxies`);
   - Allowed organization email domains (`allowed_domains`);
   - Strict organization-only domain enforcement (`enforce_strict_domain`);
   - Trusted network CIDRs (`trusted_cidrs`);
   - Live immutable enterprise audit trail with IP address, origin country, and proxy flags.

3. **✉️ Email Dispatch:**
   - Outbound SMTP server configuration (Host, Port, Credentials, TLS);
   - Default sender name and email address;
   - Interactive "Test Dispatch" action;
   - Real-time outbox delivery log.

4. **🧠 Sovereign AI Copilot:**
   - Upstream AI provider selection (`builtin`, `openai`, `gemini`, `anthropic`, `ollama`);
   - Upstream API Base URL and Model identifier;
   - Secure API token persistence;
   - Default edit mode (`suggest` vs `direct`).

5. **🚀 Universal Document Migration Suite (`tab-migrate`):**
   - Google Docs & Google Drive importer: resolves `/document/d/<id>` URLs and retrieves the full DOCX binary stream with formatting, tables, and styles preserved.
   - External remote document importer: downloads DOCX, ODT, RTF, PDF, or TXT documents from internal intranet or public URLs with optional Bearer authentication.
   - Batch enterprise documents migration: ingests multi-file batches simultaneously, providing visual upload progress and bulk registration into the workspace.

6. **💾 Sovereign Storage & Cloud Backups (`tab-storage`):**
   - Storage driver selection (`local` sovereign disk vs `s3`-compatible cloud storage: AWS S3, MinIO, Cloudflare R2, GCS).
   - S3 endpoint URL, bucket name, region, and access credentials.
   - Configurable backup retention policy (`backup_retention_days`) and automated daily backups toggle (`auto_backup_enabled`).
   - On-demand sovereign vault backup creation (`POST /api/admin/storage/backup`) generating immutable snapshot archives (`ugadocs_vault_<timestamp>_<id>.json`) ready for one-click download (`GET /api/admin/storage/backups/:id/download`).
   - Filterable enterprise audit trail with RFC 4180 CSV export (`GET /api/admin/audit/export`).

---

## 11. PDF Read Mode First with Tap-to-Edit

1. **Default Read Mode Presentation:**
   - When documents with `.pdf` extensions are imported or opened, the hub automatically provisions URL parameters with `&mode=view` (`/editor.html?room=...&document=...&mode=view`).
   - The editor opens directly in `viewing` mode with editing ribbons and invasive toolbars subdued.
2. **Tap-to-Edit Gesture & Floating Action Pill:**
   - A floating, high-visibility `#tapToEditPill` is presented in `viewing` mode with smooth hover transitions.
   - Double-clicking or double-tapping anywhere on the document canvas automatically switches the reviewer mode from `viewing` to `editing` via `ed.setReviewMode("editing")`.

---

## 12. Verification Gates

- `cargo test --package opendoc-relay --lib` (84/84 unit & integration tests passing).
- `cargo build --package opendoc-relay --bin opendoc-hub` (clean compilation).
- `node webapp/tests/e2e_ugadocs_suite.mjs` (13/13 comprehensive enterprise tests passing).
- `node webapp/tests/e2e_security_geofence_suite.mjs` (11/11 perimeter security, domain restriction, and geofencing tests passing).
- `node webapp/tests/e2e_migration_and_storage_suite.mjs` (migration, S3 storage config, vault backups, CSV export & PDF read-first tests passing).
- `node webapp/tests/e2e_email_groups_and_alerts_suite.mjs` (email groups, multi-recipient sharing, resharing boundary & owner alerts on download/copy/share passing).
- `node webapp/tests/e2e_hub_integration.mjs` (12/12 integration tests passing).
- `node webapp/tests/tracker_single_queue.test.mjs` (9/9 backlog consistency checks passing).

---

## 14. Email Groups, Resharing Restrictions & Owner Security Alerts

1. **Email Distribution Groups (`EmailGroup`):**
   - Users can create, update, and manage named distribution lists / groups of email addresses (e.g., "Finance Ministry Reviewers", "Budget Oversight Committee").
   - Endpoints:
     - `GET /api/email-groups`: Lists all groups owned by the authenticated user (or all groups for system administrators).
     - `POST /api/email-groups`: Creates a new email group with validated emails.
     - `PUT /api/email-groups/:id`: Updates name, description, or member email list.
     - `DELETE /api/email-groups/:id`: Deletes an email group.

2. **Granular Multi-Recipient Document Sharing:**
   - The Share modal and `/api/documents/:id/invites` endpoint support selecting an email group and toggling specific individual members (`selected_emails: [...]` or `emails: [...]`).
   - Dispatches invites to all selected recipients in a single atomic transaction.

3. **Document Resharing Restrictions (`restrict_resharing`):**
   - Document owners can restrict resharing on sensitive documents (`doc.security.restrict_resharing = true`).
   - When active, any non-owner collaborator attempting to invite others or grant access receives `403 Forbidden` (`Resharing is restricted: only the document owner can invite collaborators or share this document.`).

4. **Automated Owner Security Alert Notifications:**
   - Real-time notification emails are automatically dispatched to the document's original owner whenever a collaborator:
     - **Downloads or exports** the document (`GET /api/documents/:id/download` -> `notify_on_download`).
     - **Makes a duplicate / copy** of the document (`POST /api/documents/:id/copy` -> `notify_on_copy`).
     - **Shares or reshares** the document (`POST /api/documents/:id/invites` -> `notify_on_share`).
   - Alerts include actor name, actor email, IP address, exact action taken, timestamp, and are styled with Uganda's national colors and Google Docs enterprise aesthetic.
   - Every security alert is also permanently logged in the audit trail (`owner_alert_downloaded`, `owner_alert_copied`, `owner_alert_shared`).

## Usage, Accounts & Telemetry Dashboard (2026-11-18)

The `/hub` Account Management tab is a live telemetry surface, not a static report:

- `GET /api/admin/metrics` merges persisted store metrics with live WebSocket state:
  `active_ws_rooms` and `active_collaborators` come from `RoomRegistry::live_telemetry`;
  `users_by_status` distinguishes active, suspended, quarantined and administrators;
  `storage_breakdown` reports actual snapshot, version, backup and allocated quota bytes;
  `ai_breakdown` reports prompt/completion/total tokens and provider/purpose maps;
  `security_summary` counts geofence, proxy, domain and reshare blocks plus active misuse;
  `email_summary` counts delivered, logged and failed dispatches.
- `GET /api/admin/usage/telemetry` now also returns `system` and `live_collaboration`.
- `GET /api/admin/audit` parses `limit`, `action`, `country`, `actor`, `search`/`q` and applies
  the same matching rules as `export_audit_csv`.
- `POST /api/admin/users` provisions an account with optional `is_admin`, `status` and all four
  `AccountQuotas`; `PUT /api/admin/users/:id` updates them and revokes every live session when
  the status becomes non-active. `login` and `authenticate` reject non-active accounts.
- `GET /api/admin/ai/audit` returns all users' privacy-preserving AI records, filterable by
  `user_id`, `provider` and `status`.
- The dashboard renders eight live KPI cards, pure-SVG storage/AI/security charts, an account
  toolbar with search/role/status/quota filters, per-user quota bars, provision/edit modals,
  a workspace directory with member-role management, and an AI token audit table.

