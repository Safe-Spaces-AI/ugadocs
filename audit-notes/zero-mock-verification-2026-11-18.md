# Zero-Mock Verification Report — Opendoc / Ugadocs Hub & Editor

**Date:** 2026-11-18
**Target:** `opendoc-hub` (single-port HTTP + WebSocket) and the WebAssembly editor (`webapp/`)
**Source revision:** `a4faca5c` (`feat(hub): add background automation worker for daily DR backups and maintenance`)
**Binary under test:** `target/debug/opendoc-hub.exe` (70,090,119 bytes, built 2026-11-16 17:52), started as
`opendoc-hub serve .qa/hub-data 127.0.0.1:8787 webapp`
**Environment:** Windows 11, Rust 1.96.0, Node 24.20.0, Python 3.13. A native rebuild was not possible on this host (no MSVC linker / Windows SDK); the prebuilt debug binary from the same source revision was used. This is a debug build, not a release build.

**Verdict: FAIL — the platform is not mock-free.** Four capabilities that the Hub presents as production features have no real side effect: backup/restore, S3/DR replication, SMTP delivery, and country geofencing. Document content is silently lost in the exact disaster-recovery scenario the backup feature exists for.

> **Remediation status (2026-11-18):** all 12 findings were fixed and verified; see
> [zero-mock-remediation-2026-11-18.md](zero-mock-remediation-2026-11-18.md).

---

## 1. Executive summary

### 1.1 Mock-Free Certification

| Metric | Result |
|---|---|
| Audited platform capabilities | 13 |
| Backed by real side effects | 7 |
| Facades (config-only / simulated success) | 4 |
| Partial (real path exists, unsafe fallback) | 2 |
| **Mock-Free score** | **54 % (7/13)** |

The four facades are: **backup/restore**, **S3 object storage + in-country DR**, **SMTP delivery**, **country geofencing**. The two partials are **anti-proxy detection** (header signatures only) and **AI provider routing** (silent fallback to a local canned assistant while reporting the configured upstream provider).

### 1.2 Results by suite

| Suite | Executed here | Clean | Defect | Not executed (coverage gap) |
|---|---|---|---|---|
| 1. Editor core UX & Word features | DOCX import, canvas render, snapshot round-trip, editor chrome | 3 | 1 | Formatting, tables, headers/footers, notes, links, find/replace, spellcheck, review mode, PDF/OCR, export round-trips |
| 2. Collaboration & version history | Hub presence badge, room join | 1 (single user only) | 0 | Two-context OT convergence, role demotion, version history |
| 3. Hub governance, security, workflows | Auth, quotas, sharing, geofence, proxy, audit, backup, storage, SMTP, AI | 9 | 11 | Email-group UI, invitation portal UI, migration UI, download/copy alerts end-to-end |
| 4. Accessibility, i18n, performance | — | 0 | 0 | Entire suite (keyboard traversal, RTL, keystroke latency, zip-bomb) |

**12 findings:** 3 × P0, 4 × P1, 4 × P2, 1 × P3.

### 1.3 The three findings that decide the verdict

1. **Backups contain no document content.** `create_backup` writes only `hub-state.json` plus two integer counters. After wiping `snapshots/` and `rooms/`, the content endpoint returns **204 No Content**, and `POST /api/admin/storage/restore` returns **200 "Successfully restored"** while the document is still empty. This is silent, total data loss in a DR drill.
2. **S3/DR never touches the network.** There is no HTTP client dependency in `server/Cargo.toml` and no S3 request code. A local S3 sink received **0 requests** across config, import, snapshot, and backup, while the backup record reported `"replicated (QA DR Site)"`.
3. **The geofence is a client-supplied header check.** The same client, same IP: `X-Country-Code: US` → `403 geofence_forbidden`; `X-Country-Code: UG` → `200`. Any IP not in a short hardcoded table defaults to `"UG"`, so `X-Forwarded-For: 1.2.3.4` is also allowed.

---

## 2. Method

The audit combined four evidence sources, in this order:

1. **Source audit** of `server/src/hub/{store,http,email,geo,ai}.rs` and `webapp/src/collab_shell.mjs`.
2. **Live Hub** on an isolated data directory (`.qa/hub-data`), never the repository's `hub-data/`.
3. **Real payloads**: `webapp/sample.docx` (1,764 bytes) imported as base64, stored, snapshotted, backed up, wiped, restored, and re-fetched with SHA-256 comparison.
4. **Adversarial protocol sinks**: a local SMTP server on `127.0.0.1:2525` that advertises `AUTH`/`STARTTLS`, rejects `DATA` with `550`, and logs every command; a local S3-compatible HTTP sink on `127.0.0.1:9000` that logs every request. The Hub was configured to point at both.

The repository's own five hub E2E suites were also run as a baseline:

```
node webapp/tests/run_local_hub_tests.mjs
→ ALL LOCAL HUB E2E TEST SUITES PASSED
```

They pass, and they still do not catch any of the defects below. That is itself a finding: the suites assert configuration echoes and HTTP 200s, not side effects.

---

## 3. Mock / stub / facade detections

### ZM-01 — P0 — Backup archive omits all document content

**Where**
- `server/src/hub/store.rs:3044` `create_backup`
- `server/src/hub/store.rs:3076–3084` the entire bundle: `backup_id`, `created_at`, `created_by`, `room_count`, `snapshot_count`, `state_json`
- `server/src/hub/store.rs:3147` `restore_backup_from_json`
- `server/src/hub/store.rs:3170` `self.sessions = restored.sessions;`
- `server/src/hub/store.rs:3176` `self.email_log = restored.email_log;`

**Reproduction**
1. Import `webapp/sample.docx` (1,764 B) as a document; publish snapshot revision 1 with the same bytes.
2. `POST /api/admin/storage/backup` → record `bak_…` (14,660 B; `room_count: 0`, `snapshot_count: 6`).
3. Download it: `GET /api/admin/storage/backups/<id>/download`.
4. Stop the Hub; delete `.qa/hub-data/snapshots` and `.qa/hub-data/rooms`.
5. Restart; `GET /api/rooms/<room>/snapshot`.

**Observed**

| Step | Result |
|---|---|
| Archive keys | `backup_id, created_at, created_by, room_count, snapshot_count, state_json` |
| `state_json` size | 13,014 B |
| Snapshot bytes on disk | 12,348 B |
| DOCX magic (`UEsDB`, also base64) in archive | **absent** |
| After wipe, before restore | **HTTP 204, 0 bytes** |
| Restore response | **200** `"Successfully restored system state…"`, `documents_count: 3` |
| After restore, snapshot | **HTTP 204, 0 bytes** |

The restore is metadata-only. It rebuilds users, workspaces, document records, and ACLs, then reports success while every document body and every room journal is still gone. The doc comment at `store.rs:3044` says the archive covers "current state, rooms, and metadata"; it does not.

**Impact:** total loss of document content and collaboration history in the disaster-recovery path. The UI's own backup/restore buttons would report success.

---

### ZM-02 — P0 — S3 object storage and in-country DR are configuration-only

**Where**
- `server/Cargo.toml` — dependencies are `casual-doc-edit`, `casual-doc-transaction`, `serde`, `base64`, `ed25519-dalek`, `serde_json`. There is **no HTTP or TLS client**.
- `server/src/hub/store.rs:3092–3096` — `dr_replication` is set from the boolean `in_country_dr_enabled`, not from a completed transfer:
  ```rust
  let dr_replication = if self.storage_config.in_country_dr_enabled {
      format!("replicated ({})", self.storage_config.dr_datacenter)
  } else { "domestic local only".to_string() };
  ```
- `server/src/hub/store.rs:3103` — `storage_config.driver` is used exactly once, to fill `BackupRecord.destination`. No branch uploads, downloads, or validates objects.
- `server/src/hub/store.rs:2997` — `update_storage_config` validates endpoint *names* (including the foreign-cloud rejection) but performs no connectivity check.

**Reproduction**
1. `PUT /api/admin/storage/config` with `driver: "uganda_domestic"`, `s3_endpoint: "http://127.0.0.1:9000"`, `in_country_dr_enabled: true`, `dr_endpoint: "http://127.0.0.1:9001"`, credentials.
2. Run an HTTP sink on `127.0.0.1:9000` that logs every request and returns `500` for writes.
3. Import a DOCX, publish a snapshot, create a backup.
4. Inspect the sink log.

**Observed**
- Sink log: **`LISTEN` only — zero `PUT`/`POST`/`GET`**.
- Backup response: `"dr_replication": "replicated (QA DR Site)"`.
- `"destination": "uganda_domestic"` — a driver label, not an object key or endpoint.

The repository's own suite asserts the same string without any network observation:

```
webapp/tests/e2e_migration_and_storage_suite.mjs:208
assert.equal(backup.dr_replication, "replicated (NITA-U Jinja Disaster Recovery Site)");
```

**Impact:** an operator can believe documents are replicated to an in-country DR site when the only copy is the local disk that the backup was meant to protect against. This is the most dangerous kind of false assurance in a sovereignty-focused deployment.

---

### ZM-03 — P0 — Geofencing trusts client headers and defaults unknown IPs to Uganda

**Where**
- `server/src/hub/geo.rs:196–201` — `cf-ipcountry`, `x-country-code`, `x-geo-country`, `x-client-country`, `x-test-country` are accepted from **any** request; the first two-letter value wins.
- `server/src/hub/geo.rs:140` — `lookup_country_by_ip` ends with `"UG".to_string()` for every address not matched by a short hardcoded CIDR list.
- `server/src/hub/geo.rs:177–181` — only a **comma-separated** `X-Forwarded-For` is treated as a proxy chain; a single hop is accepted as the client IP.
- `server/src/hub/store.rs:2434` — `is_trusted_ip` exists but is **never called**; `trusted_cidrs` has no effect.
- `webapp/tests/e2e_security_geofence_suite.mjs:325` — the suite's "legitimate sovereign Uganda access" case is literally `"X-Client-Country": "UG"`.

**Reproduction** — document with `allowed_countries: ["UG"]`, `block_proxies: true`; same client socket for every case:

| Request headers | Status | Meaning |
|---|---|---|
| `X-Country-Code: US` | 403 `geofence_forbidden` | control works for a declared header |
| `X-Country-Code: UG` | **200** | the same client declares itself Ugandan |
| `X-Forwarded-For: 8.8.8.8` | 403 `geofence_forbidden` | table resolves US |
| `X-Forwarded-For: 1.2.3.4` | **200** | unknown IP falls through to `"UG"` |
| `Via: 1.1 proxy.qa:8080` | 403 `proxy_forbidden` | header signature works |
| single-hop `X-Forwarded-For: 196.201.216.5` | **200** | not classified as a proxy |

**Impact:** the national geofence can be bypassed by any client that sets one header, and any IP outside the small table is treated as domestic. Combined with `block_proxies`, this is a perimeter that only stops clients that volunteer their real location and proxy status.

The header path is legitimate when the Hub sits behind a trusted edge; the defect is that the Hub cannot distinguish a trusted edge from the browser. There is no proxy allowlist and `trusted_cidrs` is dead code.

---

### ZM-04 — P1 — SMTP client is a stub: 550 is reported as "delivered", TLS/AUTH are never attempted

**Where**
- `server/src/hub/email.rs:294` `dispatch_email`
- `server/src/hub/email.rs:300` — disabled/empty host returns `Ok("logged")`
- `server/src/hub/email.rs:323–347` — six `let _ = stream.read(&mut buf);` calls; every server reply is discarded
- `server/src/hub/email.rs:351` — unconditional `Ok("delivered".to_string())`
- `smtp_tls`, `smtp_user`, `smtp_pass` are stored and returned by the API, but **never read** by `dispatch_email`

**Reproduction**
1. Configure SMTP: `smtp_host: 127.0.0.1`, `smtp_port: 2525`, `smtp_tls: true`, `smtp_user: qa-user`, `smtp_pass: qa-pass`.
2. Sink advertises `250-AUTH PLAIN LOGIN` and `250 STARTTLS`, then rejects the message after `DATA` with `550 5.7.1`.
3. `POST /api/admin/emails/test`, then invite a collaborator and trigger an owner security alert.

**Observed** (`.qa/smtp.log`)
- 3 deliveries: test email, invitation, `share_attempt_blocked` owner alert.
- Every one ended with **`SENT 550 rejection`**.
- Client commands: `EHLO` ×3, **`AUTH` ×0**, **`STARTTLS` ×0**.
- API response and stored status: **`"delivered"`** for all three.
- The email log was later wiped by the restore test (ZM-05); before that, all entries were `delivered`.

Secondary defects in the same function: no dot-stuffing for lines beginning with `.`, no multi-line `250` parsing, no `4xx` retry / `5xx` fail distinction, no message-ID/Date headers, and the `MAIL FROM`/`RCPT TO` responses are ignored, so a rejected recipient still reaches `DATA`.

**Impact:** invitations, password flows, and owner DLP alerts are silently lost on any real SMTP error, while the admin UI reports success.

---

### ZM-05 — P1 — Restore logs the restoring admin out and wipes the email log

**Where**
- `server/src/hub/store.rs:3170` — `self.sessions = restored.sessions;` replaces the live session table with the backup's.
- `server/src/hub/store.rs:3176` — `self.email_log = restored.email_log;` rolls back delivery records.
- `server/src/hub/store.rs:3165–3182` — the assignment list does not include `organizations`, `support_tickets`, or `misuse_incidents`.

**Observed**
- Immediately after `POST /api/admin/storage/restore` returned 200, `GET /api/documents` with the pre-restore token returned **401**.
- `GET /api/admin/emails` returned **0** entries after three successful dispatches (before restore).
- The audit log survived (16 events, including the restore itself), because `audit_log` is not in the assignment list.

**Impact:** the operator performing disaster recovery is ejected mid-operation and must sign in again; delivery evidence disappears from the compliance view; organization/support/misuse state is left at whatever the current process holds, producing a mixed post-restore state that no summary reports.

---

### ZM-06 — P1 — Default admin and demo credentials are seeded on a fresh install

**Where**
- `server/src/hub/store.rs:1135–1145` — `admin@ugadocs.ug` / `ugadocs-admin` when the store is empty.
- `server/src/hub/store.rs:1150–1151` — `ada@opendoc.local` / `password123` and `grace@opendoc.local` / `opendoc-team`, with `ada` granted `is_admin = true`.
- Demo seeding is on unless `UGADOCS_SEED_DEMO_USERS` is explicitly false.

**Impact:** a self-hosted instance exposed before the operator changes credentials is trivially takeoverable. The demo accounts are admin accounts, not read-only samples. This is a documentation-and-defaults problem, but it is a real security exposure on the deployment path this repository ships (`Dockerfile.hub`, `docker-compose.*.yml`).

---

### ZM-07 — P1 — AI provider fallback returns local canned text labelled as the configured upstream model

**Where**
- `server/src/hub/ai.rs:191` — `provider == "builtin"` → `run_builtin_assistant`
- `server/src/hub/ai.rs:193–195`, `200–202` — for `openai`/`gemini`/`ollama`/`anthropic`, an empty `base_url` (or one beginning `builtin://`) silently calls `run_builtin_assistant`
- `server/src/hub/ai.rs:216` — the response reports `provider: config.provider.clone()`

**Reproduction**
1. `PUT /api/admin/ai/config` with `provider: "openai"`, `base_url: ""`, `model: "gpt-4o-mini"`.
2. `POST /api/ai/completions` with `action: "rewrite"` and a sentence.

**Observed**
```json
{"provider":"openai","model":"gpt-4o-mini","content":"The ministry will publish the budget."}
```
The content is the deterministic local assistant echoing/normalising the input; no upstream request occurred. The client, audit log, and UI all believe an OpenAI model processed the text.

**Impact:** users may send sensitive text expecting a configured provider and receive a local transform; conversely, operators may believe an external model is active when it is not. Either direction is a compliance problem. A fallback is defensible only if it is explicit (`provider: "builtin"`, a `fallback_used` flag, and a UI notice).

---

### ZM-08 — P2 — A missing snapshot returns 204 empty instead of an error

**Where**
- `server/src/hub/http.rs:1912` — `_ => HttpResponse::bytes(204, "application/octet-stream", Vec::new())`
- `server/src/hub/http.rs:1901–1910` — a present-but-empty file returns `200` with `styled.docx`, while a missing file returns `204`.

**Impact:** the editor/host sees "no content" with no error code and no reason. In the wipe test this is exactly what happened. A 404/409 with `snapshot_missing` would let the host show a recovery banner instead of an empty page. The blank-DOCX branch (`200`) is equally silent: an empty file is indistinguishable from a deliberately blank document.

---

### ZM-09 — P2 — `trusted_cidrs` is dead configuration

**Where**
- `server/src/hub/store.rs:2434` defines `is_trusted_ip`.
- A repository-wide search finds no caller. The field is exposed in `GET/PUT /api/admin/security/config` and shown in the UI, but changing it has no effect.

**Impact:** an operator can configure a trusted proxy range believing country/proxy headers from that range are trusted; nothing reads the list.

---

### ZM-10 — P2 — `PUT /api/documents/:id/security` replaces the whole policy with insecure defaults

**Where**
- `server/src/hub/http.rs:2794–2830` — every field is optional and absent booleans become `false`:
  ```rust
  let block_proxies = body.get("block_proxies")
      .and_then(serde_json::Value::as_bool).unwrap_or(false);
  ```
  `allowed_countries`/`allowed_domains` default to empty, `restrict_resharing` to `false`.

**Impact:** a partial update intended to change only the watermark silently disables the geofence, proxy block, and resharing restriction. The API needs PATCH semantics or a required full policy with explicit versioning.

---

### ZM-11 — P2 — Restore is not a full-state restore

**Where**
- `server/src/hub/store.rs:3165–3182` — `organizations`, `support_tickets`, and `misuse_incidents` are present in `PersistedState` but not assigned during restore.

**Impact:** after a restore, these three domains keep the current process's values while everything else is rolled back. The restore summary does not mention it. A DR restore should be all-or-nothing, or the summary must enumerate what was and was not restored.

---

### ZM-12 — P3 — Editor hardcodes the document name `shared-document.json`

**Where**
- `webapp/src/collab_shell.mjs:191` — `await load(source, "shared-document.json"); return true;`

**Observed:** opening `QA Editor Render.docx` from the Hub produced the tab title `shared-document.json — OpenDoc` and the same value in the document-name field.

**Impact:** cosmetic but confusing; the real title is available from the Hub document record and should be passed as a `name` parameter (or read from `Content-Disposition`).

---

## 4. What genuinely works

These were exercised with real side effects and are clean:

| Capability | Evidence |
|---|---|
| Real DOCX import | 1,764-byte `webapp/sample.docx` stored; snapshot round-trip SHA-256 match (`e6a42914…`) before the wipe |
| Canvas rendering | `canvas.page` 432×79, **11.98 % non-white pixels**, `html.class = "doc-expected engine-ready"` |
| Snapshot publication | `PUT /api/rooms/<room>/snapshot?revision=1` → 200, correct size and hash |
| AI request quota | `max_ai_requests: 1`: first completion 200, second **429 `over-budget`** |
| Restrict resharing | editor's invite of a third party → **403 `forbidden`**; owner alert dispatched; audit `owner_alert_share_attempt_blocked` |
| Domain restriction | external-domain invite → 400; intruder room grant → **403 `domain_forbidden`** (repo suite) |
| Proxy header signatures | `Via`, multi-hop `X-Forwarded-For`, `X-Is-Proxy` → **403 `proxy_forbidden`** |
| Audit trail | 16 events incl. `security_geofence_blocked`, `security_proxy_blocked`; `GET /api/admin/audit/export` → 200 CSV (3,603 B) |
| Email groups / org-support / migration | repo's five suites pass |
| Presence | editor shows "1 person in this document" |

---

## 5. Remediation patch plan

### P0 — before any DR or sovereignty claim is repeated

**1. Backup archive v2 (Rust, `server/src/hub/store.rs`)**
- Define `BackupManifest { schema_version: 2, created_at, created_by, files: [{path, bytes, sha256}], counts }`.
- Stream a ZIP/tar (or a JSON envelope with base64 only for small files) containing **all** of: `hub-state.json`, `snapshots/**`, `rooms/**`, `versions/**`, and the retained `backups/**` as configured.
- Write to a temp path, `fsync`, then atomic rename. Compute and store a manifest digest.
- `restore_backup_from_json` must extract to a staging directory, verify every SHA-256 and count, then swap directories atomically; on any mismatch, leave current state untouched and return `409 backup_corrupt`.
- Response must include `restored: {documents, snapshots, journals, versions}` and `skipped: []`. Never report success when document content is absent.
- Add a `metadata_only: true` opt-in for the old behaviour; default must be full.

**2. S3 + DR with real I/O**
- Add a small HTTP client (`reqwest` with `rustls`, or an in-tree SigV4 client over `std::net` + `rustls`). Implement path-style `PUT`/`GET`/`HEAD` for MinIO/Ceph, SigV4 signing, and per-object keys (`rooms/<id>/rev<n>.json`, `journals/<id>.journal`, `backups/<file>`).
- `create_backup` uploads the archive; only set `dr_replication` after **2xx from primary and secondary**, storing `etag`, `bytes`, `completed_at`, and endpoint per site.
- Add a replication queue with retry/backoff and a `GET /api/admin/storage/health` that performs a real `HEAD`/`PUT` probe. Failures must surface in the UI and audit.
- `BackupRecord.destination` must be the actual URI, not a driver enum.

**3. Geofence that fails closed**
- Only honour country headers when the peer IP is in `security_config.trusted_cidrs` (wire up `is_trusted_ip`); otherwise resolve the peer address.
- Replace the hardcoded CIDR table with a maintained GeoIP database (MaxMind GeoLite2 or an operator-supplied MMDB) behind a trait, with an explicit `Unknown` result.
- When a document has `allowed_countries`, `Unknown` must **deny**; remove the `"UG"` fallback.
- Add regression tests: header spoof from an untrusted peer must not change the country; `1.2.3.4` must not resolve to UG; a trusted-proxy header must work only from a trusted CIDR.

### P1

**4. SMTP client (`server/src/hub/email.rs`)**
- Parse replies with a reader that handles multi-line `250-…`; require `250` for `MAIL FROM`, `RCPT TO`, and the post-`DATA` reply.
- Implement `EHLO` capability parsing, `STARTTLS` (rustls/native-tls) when `smtp_tls`, and `AUTH PLAIN`/`LOGIN` when credentials are present.
- Dot-stuff lines beginning with `.`; add `Date`, `Message-ID`, and `MIME-Version`; cap message size.
- Return a structured `DeliveryOutcome { status, code, response }`; only `250` after `DATA` is `delivered`, `4xx` is `deferred` (retry), `5xx` is `failed`.
- Regression test against a sink that returns `550` and a TLS sink that requires `AUTH`; assert failure is recorded.

**5. Restore session and log policy**
- Preserve the current admin session (re-issue a token for the restoring actor) and invalidate all other sessions deliberately, or require re-authentication before the restore completes.
- Do not overwrite `email_log`; merge by id, or preserve current entries and append the restore event.
- Include `organizations`, `support_tickets`, `misuse_incidents` in the restore, or explicitly list them as not restored.

**6. Safe first-run credentials**
- Do not seed demo users unless `UGADOCS_SEED_DEMO_USERS=1` is explicit; default admin password must come from env or a generated one-time secret printed once.
- Refuse to bind a non-loopback address while the default password is unchanged.
- Add a startup audit event and a UI banner when default credentials are active.

**7. AI fallback must be explicit**
- If `provider != "builtin"` and `base_url` is empty or `builtin://`, return `502 provider_misconfigured`.
- If a fallback is desired, add `fallback_used: true`, report `provider: "builtin"`, and show a UI notice. Never label local output with the upstream provider/model.

### P2 / P3

- **Snapshot errors:** return `404 snapshot_missing` for a missing file and `409 snapshot_empty` for an empty one; never `204` with no explanation. Add a host-contract test.
- **Security policy:** switch to PATCH semantics or require all fields with a policy version; default secure (`block_proxies: true`, geofence deny).
- **`trusted_cidrs`:** use it or remove it from the API and UI.
- **Editor name:** pass `name` in the editor URL or read the Hub document record; remove `"shared-document.json"`.
- **Tests:** replace config assertions with side-effect assertions. Specifically:
  - `e2e_migration_and_storage_suite.mjs:208` must assert an object exists at the sink, not a string.
  - `e2e_security_geofence_suite.mjs:325` must prove the header is trusted only from a trusted proxy.
  - Add a DR drill that wipes `snapshots/` and `rooms/`, restores, and compares the SHA-256 of every document.
- **CI gates (`docs/15-CI-AND-RELEASE-GATES.md`):** add a zero-mock job that runs the SMTP 550 sink, the S3 request-count sink, the backup content round-trip, and the geofence spoof test. These are currently absent; the five local suites pass without them.

---

## 6. Coverage limitations (explicit)

Not executed in this pass, and therefore not certified either way:

- Editor formatting, tables, images, headers/footers, footnotes, hyperlinks, TOC, find/replace, spellcheck/grammar, tracked changes, comments, review modes.
- DOCX/ODT/RTF/PDF export round-trips and `fidelity.html`; PDF import, read-first mode, OCR worker, fixed-layout typing.
- Two-browser OT convergence, role demotion (`suggester`/`commenter`/`viewer`), version history and named checkpoints.
- Email-group UI, invitation portal (`/invite.html`), migration UI, download/copy alert end-to-end flows.
- Accessibility keyboard/screen-reader traversal, RTL locales, keystroke latency, zip-bomb rejection.
- Real MinIO/S3 and a real TLS SMTP server (the sinks were local plaintext by design; the absence of TLS/AUTH is proven by the command log and by source).

Reason: single-turn audit against a prebuilt debug binary, with no native rebuild available on this host.

---

## 7. Evidence index

| Artifact | Contents |
|---|---|
| `.qa/audit_stage1.mjs` | adversarial API harness (import, snapshot, backup, SMTP, geofence, resharing, audit) |
| `.qa/audit_stage2.mjs` | wipe → restore → re-fetch harness |
| `.qa/stage1.json`, `.qa/stage2.json` | recorded results (IDs, hashes, statuses) |
| `.qa/backup-download.json` | downloaded backup archive showing `state_json`-only bundle |
| `.qa/smtp.log` | every SMTP command, 3 × `550`, 0 × `AUTH`, 0 × `STARTTLS` |
| `.qa/s3.log` | `LISTEN` only — zero S3 requests |
| `.qa/hub.log`, `.qa/hub-restart.log` | Hub lifecycle |
| `webapp/tests/run_local_hub_tests.mjs` | baseline; all five suites pass |

**Reproduce the headline failure in four commands**

```powershell
.\target\debug\opendoc-hub.exe serve .qa\hub-data 127.0.0.1:8787 webapp
node .qa\audit_stage1.mjs
# stop the hub, delete .qa\hub-data\snapshots and .qa\hub-data\rooms, restart
node .qa\audit_stage2.mjs
```

---

## 8. Bottom line

The Hub's account, ACL, audit, quota, sharing, and snapshot paths are real and work. The platform's **disaster-recovery, object-storage, email-delivery, and national-geofence** stories are not: they are configuration surfaces that report success without performing the work. Until ZM-01 through ZM-04 are fixed and covered by side-effect tests, the correct public claim is "local single-node hub with metadata backups and header-based perimeter hints", not "sovereign, in-country DR, S3-backed, geofenced document platform".
