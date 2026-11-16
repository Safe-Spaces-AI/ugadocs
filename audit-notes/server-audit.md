# Audit — Hub Server & Deployment (`server/src/`, `deploy/`, `docker-compose*.yml`, `Dockerfile.*`, `scripts/`)

**Repository:** `D:\opendoc` (ugadocs / opendoc)
**Scope:** the self-hosted collaboration/accounts/AI server described in `docs/184` — `server/src/hub/**`, the relay stack (`relay.rs`, `room.rs`, `journal.rs`, `websocket.rs`, `transport.rs`, `access.rs`, `serve.rs`, `fanout.rs`), and all deployment artifacts.
**Date:** 2026-11-16
**Method:** static reading only. Nothing was built, run, or modified except this file. Line numbers are from the working tree at audit time.

---

## 0. Verdict in one paragraph

The **collaboration engine is real engineering** — the relay/journal/grant layer is the strongest code in the repository and is backed by meaningful tests (durable WAL with `sync_data`, decision-replay recovery, Ed25519 grant verification with subject binding, per-role capability ceilings). The **Hub layer wrapped around it is not production-grade**: state is a single JSON file rewritten on every mutation, password hashing is home-grown iterated SHA-256, there is no rate limiting, no password reset, no MFA, no email verification, and the session/ACL model leaks. Two defects are outright critical: `/api/rooms/share` mints a **room-owner JWT for any room ID supplied by any logged-in user**, and the Google/URL import endpoint is an unconstrained **`curl`-backed SSRF with local-file read**. Most of the perimeter-security marketing (geofencing, anti-VPN, immutable audit, watermarking, S3 storage) is either a header-name heuristic, a stored-but-unused field, or config with no implementation behind it. **Do not present this as a data-sovereign Google Docs alternative yet.** It is a credible collaboration engine with an early-stage control plane.

Overall confidence: **high** for everything below (every claim is anchored to a file + function). Confidence is *reduced* only where noted as "not verified at runtime".

---

## 1. Architecture map

Three distinct planes live in one process tree. They have very different maturity.

| Plane | Entry point | What it is | Maturity |
|---|---|---|---|
| **Relay / collab engine** | `server/src/main.rs` → `serve()`; lib at `server/src/lib.rs` | Dumb ordered relay: assigns order to opaque chunks, journals them, fans them out. Holds **no document, no transform** (ADR-047). | Strong |
| **Hub control plane** | `server/src/bin/opendoc-hub.rs` → `HubServer::open` (`hub/http.rs:163`) | Accounts, sessions, workspaces, per-doc ACLs, versions, chat, notifications, quotas, admin console, AI proxy, email, backups. | Early |
| **Multi-room multiplexer** | `hub/rooms.rs` → `RoomRegistry::serve_websocket` | Maps `room_id` → `Relay` instance + `<data>/rooms/<room_id>.journal`, verifies hub-signed JWTs. | Good |

### 1.1 What the hub stores
`HubStore` (`hub/store.rs:1058`) is one big in-memory struct of `BTreeMap`s/`Vec`s: `users`, `sessions`, `workspaces`, `documents`, `room_to_doc`, `invites`, `audit_log`, `email_config`, `email_log`, `security_config`, `collab_config`, `storage_config`, `backups`, `mentions`, `ai_config`, `ai_audit`, `email_groups`, `notifications`, `organizations`, `support_tickets`, `misuse_incidents`.

`DocumentRecord` (`hub/store.rs:561`) is the document's whole identity: `id`, `workspace_id`, `name`, `owner_id`, `room_id`, `latest_revision`, `public_role`, `acl: BTreeMap<user_id, role>`, `security: DocumentSecurityPolicy`, `versions: Vec<VersionRecord>`, `chat`. **There is no `org_id`** — see §13.

### 1.2 What the relay does
`Relay::handle` (`relay.rs:137`) takes one decoded `ClientMessage` and returns `Handled`. On `Join` it calls `self.access.admit(join)` (`relay.rs:154`, impl at `access.rs:186`) — which for `Access::Granted` verifies the JWT and **requires `verified.subject == join.identity`** (`access.rs:225-228`), then checks the room's occupancy ceiling *after* the grant (`relay.rs:169-180`), journals an `Admission` before answering, and returns a `Welcome` carrying `Capabilities`.

### 1.3 Rooms and sessions
- A room is `<data_dir>/rooms/<room_id>.journal` (`hub/rooms.rs:96`); `Room::open` replays it, `Room::create` refuses to overwrite (`journal.rs` docs; test `creating_over_an_existing_room_is_refused`).
- A participant number is assigned by the relay, never minted by the client; `Record::Admitted` is written **before** the join is answered (`journal.rs:390-395`) so a crash cannot hand out a number twice.
- Hub session ≠ room session. Hub session = opaque bearer/cookie token (`Session { token, user_id, expires_at }`, `store.rs:188`). Room session = short-lived Ed25519 JWT with `aud = room_id` (`crypto.rs:236-266`), TTL 3600 s (`http.rs:33`).

---

## 2. Persistence — no database, no transactions

**There is no SQLite, no Postgres, no schema, no migrations.** Everything is one JSON document.

| Artifact | Location | Written by |
|---|---|---|
| All metadata (users, password hashes, **sessions**, ACLs, audit, SMTP password, AI key, S3 keys) | `<data_dir>/hub-state.json` | `HubStore::save_state` (`store.rs:1249`) |
| Room journals | `<data_dir>/rooms/*.journal` | `Journal::append_*` (`journal.rs:390,417`) |
| Checkpoint snapshots | `<data_dir>/snapshots/<room>_rev<N>.json` | `publish_snapshot` (`store.rs:2168`), `save_version` (`store.rs:2216`), `create_document_in_room` (`store.rs:1670`) |
| Version blobs | `<data_dir>/versions/<ver_id>.json` | `save_version`, `create_document_in_room` |
| "Vault" backups | `<data_dir>/backups/ugadocs_vault_<ts>_<id>.json` | `create_backup` (`store.rs:3008`) |

### Findings
1. **Write amplification is O(entire state) per mutation.** `save_state` serialises *every* user, document, session, audit entry and chat message to `serde_json::to_vec_pretty`, writes a tmp file, `rename`s it (`store.rs:1280-1287`). `register_user`, `login`, `logout`, `update_profile`, every chat message, every audit entry all call it. At 1 000 documents with history this is a multi-megabyte rewrite per keystroke-adjacent action; at 100 k it stops working. This is the single biggest architectural blocker to "production-grade".
2. **No `fsync` anywhere in the hub store.** Grep for `sync_all|sync_data` in `hub/*.rs` returns **0**. `rename` gives atomicity of the directory entry, not durability of the bytes. Contrast the relay, which *does* call `sync_data` (`journal.rs:393,417,524`) and documents why. The metadata plane has weaker durability than the collaboration plane it fronts.
3. **No transactions.** Multi-step invariants (`create_document_in_room` writes snapshot + version file + mutates maps + `save_state`) are not atomic. A crash mid-sequence leaves a document record with a missing snapshot file, or an orphan blob. There is no recovery/reconciliation pass at startup — `HubStore::open` (`store.rs:1089`) just `serde_json::from_slice`s the file and fails hard on corruption.
4. **Single-process assumption, unenforced.** Concurrency is a `Mutex<HubStore>` (`http.rs:41`). A data dir has no lock file, so two `opendoc-hub` processes on the same volume silently last-writer-wins. Nothing detects it.
5. **The password hash and the SMTP password and the AI API key and the S3 secret all live in the same plaintext file as the documents' ACLs.** File permissions are whatever the process umask gives (container runs as uid 10001, `Dockerfile.hub`).

---

## 3. Accounts & authentication

| Capability | Status | Evidence |
|---|---|---|
| Self-registration | Implemented | `register_user` (`store.rs:1304`), `POST /api/auth/register` |
| Login | Implemented | `login` (`store.rs:1396`) |
| Password hashing | **Custom iterated SHA-256, 10 000 rounds** | `hash_password` (`crypto.rs:164-180`) |
| Salt | Per-user, 32 random bytes, hex | `register_user` (`store.rs:1367-1368`) |
| Constant-time compare | Yes (byte-loop) | `constant_time_eq` (`crypto.rs:110`), used by `verify_password` |
| Session | Opaque token, **30-day expiry**, server-side map, no rotation | `create_session` (`store.rs:1417-1426`) |
| Session transport | `Authorization: Bearer`, cookie `opendoc_session`, **and `?token=`/`?auth=` query param** | `authenticate` (`http.rs:296-330`) |
| Cookie flags | `HttpOnly; SameSite=Lax; Max-Age=604800` — **no `Secure`**, no `__Host-` | `http.rs:662-664`, `697-699` |
| Logout | Deletes token | `logout` (`store.rs:1429`) |
| Password reset | **Absent** | grep `reset` → only UI filter resets |
| Email verification | **Absent** | registration accepts any string containing `@` |
| MFA / TOTP / WebAuthn | **Absent** | grep `mfa|totp|otp|two.factor` → nothing |
| Rate limiting / lockout | **Absent** | grep `rate.limit|attempts|lockout|throttle` → only upstream HTTP 429 mapping |
| Account suspension | Flag exists, **not enforced at login** | `status` set by `update_user_by_admin` (`store.rs:2672`); only `record_document_download` checks `"quarantined"` (`store.rs:3461`) |
| Admin role | `is_admin: bool` on the user | `UserAccount` (`store.rs:96-127`); 23 `if !user.is_admin` guards in `http.rs` |

### Findings
**A1 — Password hashing is not a password KDF (High).** `hash_password` is `SHA256(salt:password)` then 10 000 × `SHA256(digest || round)`. There is no memory hardness, no parallelism parameter, no work-factor versioning, no algorithm identifier stored with the hash (`password_hash` is bare hex, `salt` separate). 10 k SHA-256 rounds ≈ single-digit milliseconds on a CPU and is trivially parallelised on a GPU. This is not PBKDF2/bcrypt/scrypt/Argon2 and would fail any security review. A leaked `hub-state.json` yields fast offline cracking of every account — including the admin.

**A2 — The RNG is not a CSPRNG on the shipped Windows target (High).** `random_bytes_32` (`crypto.rs:123-162`) hashes `domain || counter || nanos || pid || &stack_val || (/dev/urandom, unix only)`. The `/dev/urandom` read is inside `#[cfg(unix)]`. On Windows (a platform the README explicitly claims to support) salts and **session tokens** are `SHA256` of a counter, a timestamp, a PID and a stack address. That is guessable-in-principle and not a defined PRNG. Session tokens, invite tokens (`tok_...`) and IDs all derive from it. On unix it is opaque-but-still-homegrown; `getrandom`/`rand::OsRng` exists for exactly this.

**A3 — Suspension does not suspend (Medium-High).** `login()` (`store.rs:1396-1415`) verifies the password and issues a session without reading `account.status`. `authenticate()` (`store.rs:1436-1443`) likewise. An admin toggling "Suspend" in the dashboard (`ui.rs:1709`) leaves the account fully usable — documents, sharing, AI, chat — with only *downloads* blocked for the `"quarantined"` variant. The README's "instant account activation or suspension controls" is therefore **false**.

**A4 — Session tokens in URLs (Medium-High).** `authenticate` accepts `?token=` / `?auth=` (`http.rs:320-329`). Tokens then appear in browser history, `Referer` headers, proxy access logs (the shipped `Caddyfile` writes an access log), and any embedded subresource. A 30-day token in a query string is a 30-day credential in a log file. It also makes `GET`-based CSRF meaningful.

**A5 — Sessions never expire server-side except by timestamp, never rotate, and are stored in the same JSON as everything else (Medium).** Cookie `Max-Age` is 7 days while the server-side session lives 30 (`store.rs:1422` vs `http.rs:663`) — inconsistent, and the longer value governs. No "sign out all devices", no binding to UA/IP, no re-auth for sensitive actions.

**A6 — Default administrator with a published password (Critical in combination).** See §17 S3. On an empty data dir, `HubStore::open` seeds `admin@ugadocs.ug` / `ugadocs-admin` **from env or from the literal default** (`store.rs:1102-1120`), then two more accounts with `password123` and `opendoc-team` (`store.rs:1122-1128`), and marks `ada@opendoc.local` an admin. The README prints the admin credentials verbatim (`README.md:110-112`). Worse, the "never locked out" branch (`store.rs:1130-1148`) **re-grants `is_admin` to `admin@ugadocs.ug` and `ada@opendoc.local` on every start** if those users exist and an admin demoted them. An operator who deletes `ada@` and demotes `admin@` still has a published-credential path back to admin. `UGADOCS_SEED_DEMO_USERS=0` only suppresses the demo pair, not the admin pair.

---

## 4. Authorization

### 4.1 The model
Five roles with a total order (`role_rank`, `store.rs:1045`): `viewer=1 < commenter=2 < suggester=3 < editor=4 < owner=5`. Effective role for a user on a document = max over: `public_role` (**applies to anonymous too**), `acl[user]`, workspace ownership/membership, document ownership (`resolve_document_role`, `store.rs:1571-1610`).

### 4.2 Where it is enforced
| Operation | Guard | Verdict |
|---|---|---|
| List documents | filter by `resolve_document_role` (`store.rs:1731`) | OK |
| Read snapshot / versions / chat | `resolve_room_access` → role must exist (`http.rs:1577-1670`) | OK |
| Publish snapshot | `role_rank >= suggester` in `publish_snapshot` (`store.rs:2187`) | Weak (see S15) |
| Save version | `role_rank >= suggester` (`store.rs:2241`) | OK |
| Change ACL / `public_role` | **owner only**, else 403 + owner alert (`store.rs:1782-1801`) | OK |
| Create invite | owner **or editor**; editor cannot grant `owner`; honours `restrict_resharing` (`store.rs:1863-1912`) | OK |
| Download | role must exist (`store.rs:3474`) | OK |
| Copy/duplicate | role must exist (`store.rs:3405`) — **any viewer can duplicate the whole document** | Weak (S23) |
| Security policy edit | owner or admin (`store.rs:2830-2838`) | OK |
| Admin endpoints | 23 × `if !user.is_admin` | OK (verified none missing) |

### 4.3 Findings
**B1 — IDOR → owner grant on an arbitrary room (CRITICAL).** `handle_create_or_update_share` (`POST /api/rooms/share`, `http.rs:1466-1570`). For a caller-supplied `room_id` that already exists, the handler:
- calls `publish_snapshot` and `update_document_sharing` and **discards both results** with `let _ =` (`http.rs:1517-1526`), so the *store's* owner check silently fails while execution continues;
- then mints a room grant with `role: "owner"` **unconditionally** (`http.rs:1551-1556`):

```rust
let token = self.signing_key.mint_room_grant(&RoomGrantClaims {
    sub: user.id.clone(),
    aud: doc.room_id.clone(),
    exp,
    role: "owner".to_owned(),   // ← not the caller's effective role
    ...
```

The returned token is a valid Hub-signed JWT for `aud = <victim room>`, and `RoomRegistry` admits rooms with `Access::Granted(JwtVerifier::new(&self.public_key, room_id))` (`hub/rooms.rs:104-107`). Any authenticated user who learns a room ID therefore gets **owner capabilities on that room at the WebSocket layer** — full write access to somebody else's document — with no ACL relationship at all. Room IDs are not secret: they appear in every `editor.html?room=…` link and in `document_payload` responses. The contrast with the correct paths is instructive: `handle_room_grant` (`http.rs:1744-1750`) and `handle_room_seed` (`http.rs:1790-1796`) both use the *resolved* role. Only this one handler hardcodes `owner`.
*Not verified at runtime* (read-only audit), but the data flow is direct and there is no compensating check between mint and use.

**B2 — Default-open link sharing (Medium-High).** `handle_import_document` sets `public_role = Some("editor")` when the caller omits it (`http.rs:984-987`, `.unwrap_or_else(|| Some("editor".to_owned()))`). `handle_create_or_update_share` defaults `link_access` to `"editor"` (`http.rs:1490-1493`). Since `resolve_document_role` folds `public_role` in for anonymous callers, **every imported document is world-editable by anyone who learns the room ID** unless the user explicitly restricts it. The safe default for a sovereignty/government product is `restricted`.

**B3 — Auto-created rooms defeat "the host creates the room" (Low-Medium).** `resolve_room_access` (`http.rs:1601-1613`) creates a `DocumentRecord` named `"Collaborative Room <room_id>"` for **any authenticated user** hitting any unknown room ID. `lib.rs` and `docs/152` state the opposite ("a client cannot create one"). Functionally it means an attacker can pre-claim a room ID before the intended owner uses it.

**B4 — `restrict_resharing` is only half enforced (Medium).** It gates `create_email_invite` (`store.rs:1898-1911`) but nothing else. ACL mutation is already owner-only, so the net effect is "editors can't invite". Fine as far as it goes, but the README's phrasing implies a sharing restriction, not an invite restriction.

**B5 — Privilege escalation is *detected*, not *prevented*, in one path (Low).** `create_email_invite` correctly refuses editor→owner, but `update_document_sharing` never validates that an owner isn't granting `owner` to an arbitrary user (no limit on co-owners). Acceptable, but undocumented.

---

## 5. The seven security claims in the README, verified one by one

Source: `README.md:35-46` and `README.md:59`.

### 5.1 "National Geofencing … via ISO-3166 code validation" — **claim not supported**
- The country is produced by `lookup_country_by_ip` (`geo.rs:75-136`): a **hand-written table of nine Ugandan ISP CIDRs**, two Kenyan, two Tanzanian, two Rwandan, five "US" and two "GB" blocks. Every other IPv4 address — Russia, China, Nigeria, a Tor exit — falls through to `"UG"` at `geo.rs:135`.
- IPv6 never parses (`parse_ipv4` returns `None`) → `"UG"`.
- Private ranges are hardcoded to `"UG"` (`geo.rs:83-90`).
- So the enforcement in `check_document_access_security` (`store.rs:2887-2905`) compares a country code that is *wrong by default*, and the default is the allowed country.
- **Bypass 1:** connect from any IP not in the table → classified `UG` → allowed.
- **Bypass 2:** send `X-Country-Code: UG` (or `CF-IPCountry`, `X-Geo-Country`, `GeoIP_Country_Code`, `X-Client-Country`, `X-Test-Country`). `inspect_origin` accepts these **from the client** and prefers them over any lookup (`geo.rs:196-201, 215`). One header defeats the whole control. There is no trusted-proxy allowlist and no signature on edge headers.
- **There is no geolocation database and no external API.** Not MaxMind, not ipapi, nothing. "Sovereign, self-contained country detection" (`geo.rs:4-6`) is a 60-line `if` chain.

### 5.2 "Anti-Proxy & VPN Defense … Tor exit nodes, hosting providers, spoofed forward headers" — **claim materially false**
- Detection is purely **HTTP header-name matching** (`inspect_origin`, `geo.rs:155-194`): `Via`, `Proxy-Connection`, `X-Proxy-Id`, `X-Forwarded-Server`, `X-Anonymizer`, `X-Tor-Exit-Node`, `Forwarded`, a comma in `X-Forwarded-For`, and self-declared flags like `X-Is-Proxy`, `X-VPN`.
- There is **no** Tor exit list, no ASN/hosting-provider lookup, no IP reputation feed, no MTProto/WireGuard detection. A commercial VPN that adds no headers is invisible.
- **Bypass:** just don't send those headers. The control is opt-in by the attacker.
- **Inverse failure — it trusts the exact headers the README says it defends against.** `X-Forwarded-For`, `X-Real-IP`, `CF-Connecting-IP` are used to *derive the client IP* (`geo.rs:177-193`) with no trusted-proxy check. Any client can claim any IP, which then feeds geofencing *and* the audit log (`ip_address`), i.e. audit attribution is attacker-controlled.
- **Note the default:** `block_all_proxies: true` (`store.rs:771`). A client that *does* send a comma-separated `X-Forwarded-For` (some corporate proxies, some CDNs, and any client behind two hops) is blocked outright — and misclassified as an attacker.

### 5.3 "Domain Restrictions" — **implemented, with an unverified-email hole**
`check_document_access_security` step 3 (`store.rs:2909-2950`) matches `user.email` domain against `allowed_domains` with suffix matching, and blocks anonymous users. `create_email_invite` checks the invitee domain (`store.rs:1914-1934`). Registration restriction also exists (`store.rs:1330-1343`).
**Hole:** there is **no email verification**. Anyone can register `someone@finance.go.ug` and satisfy the domain policy. The entire domain-restriction model rests on unverified claims. Also, domain matching is `ends_with(".<domain>")`, so a domain like `go.ug` admits every `*.go.ug` subdomain — intended, but worth stating.

### 5.4 "Immutable Audit Logging … immutable append-only journal" — **false**
- `record_audit` (`store.rs:2628-2656`) pushes onto a `Vec<AccountAuditEntry>`, then `if self.audit_log.len() > 5000 { self.audit_log.remove(0); }` — a **ring buffer that silently discards the oldest events**, then rewrites the whole JSON file.
- No hash chain, no signature, no append-only file, no WORM storage, no external sink. Anyone with filesystem access (or the admin restore path) can rewrite history.
- `restore_backup_from_json` (`store.rs:3110-3185`) **does not restore `audit_log` at all** — it is silently dropped on restore while the mismatch goes unmentioned.
- Coverage is also incomplete: `record_audit` is called for shares, downloads, creates, admin actions — but **not for reads/views of a document snapshot**, despite the README claiming "every … view … is logged". `handle_get_snapshot` has no audit call.

### 5.5 "Dynamic Watermarking … on screen views and exports" — **UI-only / absent**
`DocumentSecurityPolicy.watermark: Option<String>` (`store.rs:527-529`), `DocCollabConfig.default_watermark` (`store.rs:795`), settable via `PUT /api/documents/<id>/security` (`http.rs:2762-2767`). Grep shows **no other consumer**: no rendering, no PDF/DOCX stamping, no per-viewer tiling, no response header. It is a stored string that nothing acts on.

### 5.6 "Resharing Controls (`restrict_resharing`)" — **partial** (see B4).

### 5.7 "Owner Security Alerts" — **implemented, constrained**
`notify_owner_action` (`store.rs:3255`) writes an in-app notification and `render_owner_security_alert_email` (`email.rs:150`) builds a real HTML alert; wired for `downloaded`, `copied`, `shared`, `share_attempt_blocked`, `login_accessed`, `vpn_blocked`. Two caveats: the email only leaves the box if SMTP is configured, and SMTP is broken (§7); and "login_accessed" is fired for every non-owner room grant (`http.rs:1660-1675`) — noisy, not wrong.

**Scorecard:** 1 of 7 claims fully holds (domain restriction, modulo email verification), 1 partial (resharing), 1 real-but-dependent (owner alerts), 4 not supported by code (geofencing, anti-VPN, immutable audit, watermarking).

---

## 6. Document storage & backups

### 6.1 Storage
- **Local disk only, and that is the only implemented driver.** `StorageConfig` (`store.rs:841-920`) has `driver`, `s3_endpoint`, `s3_bucket`, `s3_region`, `s3_access_key`, `s3_secret_key`, `dr_endpoint`, `in_country_dr_enabled`. Grep for consumers: the fields are read in `update_storage_config` (validation), `create_backup` (to set the *label* `destination: self.storage_config.driver`), and the admin UI. **No code path ever uploads, downloads or lists an object.** Choosing `driver: "s3"` changes a string and an audit line; bytes still go to `<data>/snapshots/`.
- README: "Pluggable storage engine supporting local disk and AWS S3-compatible object stores (MinIO, Ceph, Wasabi, Cloudflare R2)" (`README.md:57`) — **absent implementation**.
- The sovereignty check in `update_storage_config` (`store.rs:2985-3006`) is a substring blacklist (`amazonaws.com`, `blob.core.windows.net`, `storage.googleapis.com`, …). It is bypassed by an IP literal, a CNAME, `*.r2.cloudflarestorage.com.evil.tld`, or any unlisted provider. It also cannot apply to anything real, because the endpoint is never dialled.

### 6.2 Backup / "vault"
`create_backup` (`store.rs:3008-3088`) writes `backups/ugadocs_vault_<ts>_<id>.json` containing exactly:
```
{ backup_id, created_at, created_by, room_count, snapshot_count, state_json: "<whole hub-state.json as a string>" }
```
- **It contains no documents.** Room journals, `snapshots/` and `versions/` are *counted* (`room_count`, `snapshot_count` from `read_dir`) but never copied. A restore therefore returns users, ACLs and version *metadata* pointing at snapshot files that may not exist on the target. The README's "One-click immutable backup download and restoration" (`README.md:59`) overstates this by a wide margin.
- **No encryption.** Plaintext JSON containing password hashes, salts, live session tokens, SMTP password, AI API key, S3 secret key.
- **No integrity or authenticity.** `restore_backup_from_json` (`store.rs:3110`) parses attacker-supplied JSON and installs it wholesale; it then promotes the restoring actor to admin. Admin-only, but there is no signature check, so a tampered backup file is indistinguishable from a real one.
- **Restore is lossy in ways that are not reported:** `audit_log`, `backups`, `organizations`, `support_tickets`, `misuse_incidents` exist in `PersistedState` but are **not restored** (`store.rs:3132-3150`). The success message reports only users/documents/workspaces (`store.rs:3158-3166`).
- **No retention, no scheduling.** `.env.example` advertises `UGADOCS_BACKUP_RETENTION_DAYS=30` and `UGADOCS_AUTO_BACKUP=true`; neither variable is read anywhere in `server/src` (verified by enumerating all `env::var` calls). No scheduler exists; `create_backup` is only reachable from `POST /api/admin/storage/backup`.

---

## 7. Email

`hub/email.rs` is a ~70-line hand-rolled SMTP client.

- **No STARTTLS, no implicit TLS, no `AUTH`.** `dispatch_email` (`email.rs:497-580`) connects a raw `TcpStream`, reads the banner, sends `EHLO`, `MAIL FROM`, `RCPT TO`, `DATA`, `QUIT`. `smtp_pass` (`store.rs:711`) is **never referenced** outside config/UI. `smtp_tls` is never consulted. Port 587/465 will fail or silently not authenticate. README: "Built-in SMTP engine supporting STARTTLS" — **false**.
- **Response codes are ignored.** Every read is `let _ = stream.read(&mut buf);` and the function returns `Ok("delivered")` regardless of what the server said (`email.rs:575-579`). The admin "test email" therefore reports success for a refused message. Dispatch status written into the audit/outbox is fiction.
- **Header injection.** `to`, `subject`, `from_name`, `from_email` are interpolated straight into the message (`email.rs:556-560`) with no CR/LF rejection. `to` comes from `create_email_invite`, which validates only `contains('@')` (`store.rs:1858-1861`). `subject` embeds the document title, which the user controls (`email.rs:14`). A title or address containing `\r\n` injects headers / extra recipients (Bcc) → the hub becomes a spam relay and can exfiltrate invite tokens.
- **Outbox stores full bodies.** `record_dispatched_email` keeps `body_html` verbatim in `hub-state.json`, capped at 1 000 (`store.rs:2751-2776`). Bodies contain invite tokens (`/invite.html?token=tok_…`), so a state-file leak is an invite-acceptance leak. `list_dispatched_emails` is admin-gated, so this is a storage/PII issue rather than direct exposure.
- **Templates are competent** — responsive HTML, role badges, Uganda flag stripe. This is the one part of the email story that works as advertised.

---

## 8. AI hub

`hub/ai.rs` + `handle_ai_completions` (`http.rs:2341`) + `AiServerConfig` (`store.rs:594-647`).

### 8.1 `builtin` is a rule-based stub, not a model
`run_builtin_assistant` (`ai.rs:203-262`) dispatches on the `action` string and on prefixes of the user's text:
- `summarise` → `summarize_text` (`ai.rs:290`) = **first three sentences as bullets**.
- `rewrite` → `rewrite_text` (`ai.rs:306`) = capitalise first char, append a period.
- `translate` → `ai.rs:243-249` returns the **unchanged** source text prefixed `"[Translated by OpenDoc Local AI]"`. It does not translate anything.
- `review` → a word/sentence count plus two canned sentences (`ai.rs:320`).
- `draft` → a fixed three-line template (`ai.rs:337`).
- `test` → `"OK"`.

README: "offline built-in document assistant (`builtin`) providing zero-leakage drafting, summarization, proofreading, and translation without internet access" (`README.md:63`). Drafting and summarization are templates; **proofreading and translation do not exist**. This is fine as a deterministic demo/offline fallback, but it must not be described as an AI assistant. There is no local model, no llama.cpp, no ONNX, no embeddings.

### 8.2 Provider routing
`complete` (`ai.rs:155-200`): `openai | ollama | gemini` all go through `call_openai_compatible` → `POST {base_url}/chat/completions`. Gemini works only because the default base URL points at Google's OpenAI-compat shim (`store.rs:620`); there is **no native Gemini or native Anthropic streaming**, no tool-calling, no vision, no streaming for any provider (`"stream": false` hardcoded, `ai.rs:379`).
Transport: `http://` → hand-written `TcpStream` POST (`ai.rs:467`); `https://` → **shells out to `curl`** (`ai.rs:543`) with the API key in `argv`. Consequences: `curl` must exist in the image (it does, `Dockerfile.hub` installs it); the key is visible in the process table; no certificate pinning; a 30 s hard timeout; no redirect policy control.

### 8.3 Findings
**C1 — Any authenticated user can rewrite global AI config, including `base_url` (High).** `handle_put_ai_config` (`http.rs:2272-2279`) checks only `authenticate`, never `is_admin`:
```rust
let Some((_token, _user)) = self.authenticate(req) else { … 401 … };
```
There is no role check anywhere in the handler. Any registered user can set `provider: "openai"`, `base_url: "http://10.0.0.5:8080"` and `api_key`, redirecting **every other user's** prompts to an endpoint they control (data exfiltration of document excerpts), or point it at internal services (SSRF, response not returned verbatim but errors are). Note the route table exposes the same handler at both `/api/ai/config` and `/api/admin/ai/config`.

**C2 — `/api/ai/completions` is anonymous (Medium-High).** `handle_ai_completions` (`http.rs:2341-2343`) treats auth as optional: `let authed = self.authenticate(req).map(|(_, u)| u);`. Quota is checked **only if** `authed` is `Some` (`http.rs:2355-2361`). An unauthenticated caller therefore consumes the server's provider quota and API key without limit. No IP rate limit exists.

**C3 — Per-request key override (Medium).** `X-AI-API-Key` from the request (`http.rs:2371`) overrides the server key (`ai.rs:172-175`). Combined with C1 this lets a user point prompts anywhere; even alone it means the "server-side proxy" is not the only egress path.

**C4 — Token accounting is estimation, not measurement (Low-Medium).** `estimate_tokens` = `bytes/4` (`ai.rs:117`). Upstream `usage` is parsed but discarded — `call_openai_compatible` returns only the content string. Quotas (`check_ai_quota`, `store.rs:2543`) can be gamed by content that tokenises unusually, and the audit numbers do not match provider billing.

**C5 — AI audit is privacy-preserving, which is correct (positive).** `AiAuditRecord` (`store.rs:649`) stores no prompt or completion text — only purpose/provider/model/token counts/status, per `docs/183` §12.4. `record_ai_usage` is called on both success and failure (`http.rs:2378-2412`). This is the right design.

---

## 9. Google Docs / Drive import — an open SSRF proxy

`handle_migrate_document` (`POST /api/documents/migrate`, `http.rs:2926`) and `fetch_external_document` (`http.rs:3557-3637`).

- **Auth:** any authenticated user. No admin gate, no allowlist, no per-tenant policy.
- **Google path:** `parse_google_doc_id` (`http.rs:3529`) extracts an ID from `/document/d/<id>` or `/file/d/<id>`, then fetches `https://docs.google.com/document/d/<id>/export?format=docx`. **This is a public-URL fetch, not OAuth.** Private Google Docs return a sign-in HTML page (HTTP 200), which is stored as the "document" — a silent wrong-result, not an error. `auth_bearer` is passed through as an `Authorization:` header if the caller supplies one, but there is **no OAuth consent flow, no refresh token, no Drive API listing**. README's "or OAuth token" and the provider description "Document ID, or OAuth token" (`http.rs:2904`) describe a passthrough, not an integration.
- **Arbitrary path:** if the URL is not a Google link, `target_url = trimmed` — **any string** (`http.rs:3587-3605`).
- **SSRF:** executed via `curl -sS -L --max-time 45 -o <tmp> <url>` (`http.rs:3606-3618`). No scheme restriction, no host allowlist, no private-IP blocking, redirects followed (`-L`). Consequences:
  - `http://127.0.0.1:8787/api/admin/users` with the caller's own bearer → internal-API read;
  - `http://169.254.169.254/latest/meta-data/…` → cloud metadata on cloud deployments;
  - any internal service reachable from the server.
- **Local file read:** `file:///etc/passwd` (or `file:///var/lib/opendoc-hub/hub-state.json`) is a valid `curl` URL, is not a Google ID, and is downloaded into a document the attacker can then view or download. This exposes the state file — **password hashes, sessions, SMTP/AI/S3 secrets, every document's ACL** — to any registered user. This is the second critical finding.
- **Batch path** is safe by comparison: it takes base64 payloads in JSON (`http.rs:2960-2998`), no network.
- **What leaves the perimeter when configured:** the Google/Docs URL fetch originates **from the server**, so Google sees the server's IP and any `auth_bearer`, and the resulting DOCX transits Google's infrastructure. That is inherent to the feature, and it is not disabled by the "domestic only" storage flag.

---

## 10. WebSocket collaboration

This is the well-built part; documenting it accurately matters for the overall judgement.

**Protocol.** `ODC1` binary frames over RFC 6455 (`websocket.rs:1-70`), application framing from `casual_doc_transaction::codec` (`encode_frame`, `MAX_FRAME_BYTES`). Client messages: `Join`, `Submit`, `Presence`, …; server: `Welcome { capabilities }`, ordered `Chunk`/ack, presence, `Left`.

**Auth on WS.** Terminal handshake, then the **first application frame must be `Join`**, carrying `grant: Option<GrantToken>`, an `Identity`, and `Resume { key, revision }`. `Access::admit` (`access.rs:186`) verifies EdDSA signature against the hub public key, `aud == room_id`, `exp` with 60 s leeway, `alg` pinned to `EdDSA` (explicitly refuses `none` and `crit`), `verify_strict` for the signature, and **subject binding** (`access.rs:225`). `handle()` refuses any submission before `Join` (`relay_tests.rs:592`) and any submission claiming somebody else (`relay_tests.rs:520`).

**Journal / fanout.** `Journal` = checkpoint + WAL (`Record::{Checkpoint, Retained, Admitted, Ordered}`), one `sync_data` per append, compaction every `CHECKPOINT_EVERY = 1024` records (`journal.rs:216`). `Participants::fan_out` (`fanout.rs:101`) skips the author and returns the list of writers that failed so the caller can evict. `Relay::evict_unreachable` (`relay.rs:587`).

**Crash recovery.** `Room::open` replays the journal and **re-executes each logged submission through `ServerSession::commit`, comparing the resulting revision** — a mismatch is `JournalError::DecisionDiffers` (`journal.rs`, tests `recovery_checks_the_decision_and_refuses_a_journal_that_disagrees`, `a_client_whose_work_was_acknowledged_can_still_resume_after_a_crash`). Torn final frame is discarded and counted; a torn middle is fatal (`a_corrupt_frame_in_the_middle_is_refused_rather_than_skipped`). This is genuinely correct WAL discipline.

**Concurrency.** Ordering is the relay's; contention cost is documented as `(W−1)/2` wasted round trips per chunk (`lib.rs:44-48`). Thread-per-connection `std` (`handle_connection` spawns per socket, `http.rs:209-220`) — fine at moderate room counts, no async runtime, no per-connection memory bound beyond the 15 s read timeout.

**Gaps in the collab plane.**
- **Roles are capability presets, not document semantics.** `suggester` gets `Capabilities::suggester()` at the relay (`role_capabilities`, `access.rs:246`), but over HTTP a `suggester` may also `publish_snapshot` the entire document (§15 S15) — the two planes disagree about what a role means.
- **HTTP snapshot publish bypasses the transaction system entirely.** This violates the repo's own Design Rule "Public mutation must go through commands and transactions" (`AGENTS.md`). Document bytes can be replaced wholesale by a plain `PUT`.
- No backpressure/rate limits on `Submit`; no message-size limit beyond `MAX_FRAME_BYTES`; no per-user connection cap.
- No end-to-end encryption, despite the invite email's "end-to-end security" copy (`email.rs:130`).

---

## 11. HTTP security

| Control | Status | Evidence |
|---|---|---|
| Path traversal on static serve | **Handled correctly** | `serve_static` rejects any non-`Component::Normal` (`http.rs:2425-2434`); percent-encoding is not decoded, so `%2e%2e` is inert |
| Body size limit | 32 MiB | `MAX_HTTP_BODY_BYTES` (`http.rs:31`), enforced pre-read (`http.rs:247-261`) |
| Header size limit | 64 KiB | `MAX_HTTP_HEADER_BYTES` (`http.rs:29`) |
| Read/write timeouts | 15 s / 30 s | `handle_connection` (`http.rs:222-224`) |
| Upload content-type validation | **None** | `handle_import_document` accepts any bytes, base64 or raw (`http.rs:955-1030`); no magic-byte check, no size-per-type, no AV |
| Malware scanning | **Absent** | — |
| CORS | `Access-Control-Allow-Origin: *` on **every** response, including authenticated ones | `write_response` (`http.rs:3810-3816`); preflight `http.rs:346` |
| CSRF protection | **None** (no token, no origin check, `SameSite=Lax` only) | `authenticate` (`http.rs:296`) |
| CSP | **Absent** | only `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` |
| TLS | **Not in the server.** Plain HTTP only; TLS delegated to Caddy/nginx | `opendoc-hub.rs` binds `0.0.0.0:8787`; `deploy/Caddyfile`, `deploy/ugadocs-nginx.conf` |
| Secrets in defaults | **Yes** — admin password, demo passwords, MinIO root passwords | see S3, S16 |
| SSRF | **Wide open** via migrate | §9 |
| Response splitting | Not found (headers are fixed literals; `Content-Disposition` uses `doc.name` — see below) | `http.rs:1207` |

### Findings
**D1 — `Access-Control-Allow-Origin: *` is emitted unconditionally** (`http.rs:3813`). With `Authorization: Bearer` auth, `*` is enough for any website to read any response **if** it can obtain a token; combined with `?token=` URLs (§A4) that is not hypothetical. It also makes the API readable by any origin for unauthenticated endpoints (directory search, invite lookup, healthz). No `Access-Control-Allow-Credentials`, so cookie auth is not *directly* exposed — but the pattern is wrong and should be an explicit allowlist.

**D2 — `Content-Disposition` is built from the document title without sanitising quotes/CRLF** (`http.rs:1207`: `format!("attachment; filename=\"{filename}\"")` where `filename = doc.name.replace(' ', "_")`). A title containing `"` or `\r\n` breaks the header. Low severity (titles are 180 chars, capped in `create_document_in_room`), but it is the same class as the SMTP injection.

**D3 — No security headers on the API.** No `Content-Security-Policy`, no `Permissions-Policy`, no `Cache-Control: no-store` on authenticated JSON. The dashboard (`ui.rs`, 2 963 lines of inline HTML/JS served at `/hub`) has no CSP, so any XSS in a document title rendered into the admin table executes with admin session context.

**D4 — `handle_get_invite` is unauthenticated and returns the full invite object** including `email` and `token` (`http.rs:1414-1437`). Token possession is the capability, so this is defensible, but it leaks invitee email addresses to anyone holding a forwarded link.

**D5 — `/api/directory/search` and `/api/directory/notify` are unauthenticated.** `handle_directory_search` (`http.rs:2205-2223`) → `search_directory` (`store.rs:2319`) returns `id`, `name`, `initials` and `mailto:<email>` for every matching user. That is **unauthenticated user enumeration across the whole instance**. `handle_directory_notify` (`http.rs:2225`) lets anyone inject `@mention` notifications to any user ID (spam/phishing vector).

---

## 12. Deployment

### 12.1 What actually runs

| File | Services | Verdict |
|---|---|---|
| `docker-compose.yml` | `editor` (nginx static, `read_only`, `tmpfs`, `no-new-privileges`) + `relay` behind `--profile relay` | Honest and well-documented; the editor genuinely needs no server |
| `docker-compose.hub.yml` | single `hub` service, `8787`, named volume, webapp mounted `:ro` | Minimal, no healthcheck, no limits |
| `docker-compose.ugadocs.yml` | same `hub` + healthcheck (`curl /healthz`) | Same as above + healthcheck |
| `docker-compose.uganda-sovereign.yml` | `ugadocs-hub` + `minio-kla` + `minio-jja` | **Cosmetic** — see below |
| `Dockerfile.hub` | multi-stage rust:1.96 → debian-slim, non-root uid 10001, `HEALTHCHECK`, `VOLUME` | Good baseline |
| `Dockerfile.editor` | nginx static | Good |
| `Dockerfile.relay` | relay binary, no `CMD` (deliberate: role is mandatory) | Good |
| `deploy/Caddyfile` | automatic TLS, HSTS, body limit 100 MB, WS-aware `reverse_proxy` | Real TLS story, but the server itself is plaintext behind it |
| `deploy/ugadocs-nginx.conf` | 80→443 redirect, TLS 1.2/1.3, HSTS, `X-Forwarded-For` | Real TLS story |
| `deploy/systemd/ugadocs.service` | hardened unit (`ProtectSystem=strict`, `PrivateTmp`, `NoNewPrivileges`, `ReadWritePaths`) | Good |

### 12.2 Is "Uganda sovereign" materially different? **No.**
`docker-compose.uganda-sovereign.yml` builds the **same `Dockerfile.hub` image** with the same command, the same volume and the same webapp mount. It adds two `minio/minio:RELEASE.2024-05-10T01-41-38Z` containers named `minio-kla` / `minio-jja`, publishes their consoles on 9000/9001 and 9002/9003, and passes `UGADOCS_S3_ENDPOINT`, `UGADOCS_S3_BUCKET`, `UGADOCS_DR_*`, `UGADOCS_ENFORCE_DOMESTIC`, `UGADOCS_PRIMARY_DC`, `UGADOCS_DR_DC`.

**None of those variables is read by the server.** Enumerating every `env::var` call in `server/src` yields exactly: `UGADOCS_DATA_DIR`, `UGADOCS_PORT`, `UGADOCS_LISTEN_ADDR`, `UGADOCS_WEBAPP_DIR`, `UGADOCS_ADMIN_{EMAIL,PASSWORD,NAME}`, `UGADOCS_SEED_DEMO_USERS`, `UGADOCS_AI_{PROVIDER,BASE_URL,MODEL,API_KEY}` (+ `OPENDOC_*` aliases), `PORT`, `OPENDOC_CONVERGENCE_SEEDS`. Nothing else. So:
- the two MinIO instances are **never contacted** (S3 has no implementation, §6.1);
- `ENFORCE_DOMESTIC` does nothing (the check is a UI string test in `update_storage_config`);
- "Jinja DR" is a container name on the same Docker bridge network as Kampala, on the same host — it is not a second site, and no replication code exists;
- `depends_on` makes the hub wait for MinIO it will never use, adding failure surface for no function.

**Conclusion: the sovereign variant is naming plus two unused containers.** The same is true of `deploy/.env.example`, which documents 14 variables of which 8 (`UGADOCS_STORAGE_DRIVER`, `UGADOCS_S3_*`, `UGADOCS_BACKUP_RETENTION_DAYS`, `UGADOCS_AUTO_BACKUP`, `UGADOCS_SMTP_*`, `UGADOCS_PUBLIC_BASE_URL`, `UGADOCS_DEFAULT_GEOFENCE`, `UGADOCS_ALLOWED_DOMAINS`, `UGADOCS_BLOCK_PROXIES`) **are never read**.

### 12.3 Other deployment findings
- **Ports:** hub `8787` published on all interfaces (`0.0.0.0`), no TLS, default admin password — the `ugadocs.yml` quick start exposes an admin console with published credentials on the LAN.
- **Secrets:** MinIO root passwords are committed as compose defaults; SMTP/AI/S3 secrets live in `hub-state.json`; the Ed25519 signing key is a raw 32-byte file `hub_ed25519.key` (`hub/http.rs:170-175`) with no permissions hardening (mode follows umask; container runs uid 10001). Anyone who reads that key can mint room grants for **any** room — noting that the relay's ADR-060 argument ("a compromised relay cannot mint grants") does not hold when the minting key sits next to the relay's data.
- **Resource limits:** **none** in any compose file — no `mem_limit`, no `cpus`, no `pids_limit`. A single 32 MiB upload plus JSON rewriting is enough to OOM a small VPS.
- **Volumes:** hub data is a named volume (good). No log volume, no journald config.
- **Health:** only `ugadocs.yml` has a healthcheck; `hub.yml` does not. `Dockerfile.hub` has one, so `docker run` is covered.
- **`deploy/` contains a 1-byte `deploy/systemd` entry** (a directory placeholder) — harmless but sloppy.

---

## 13. Multi-tenancy & organizations

**There is no tenant isolation.** `Organization` (`store.rs:377`) is a billing/quota label: `id`, `name`, `domain`, `tier`, `support_tier`, contact fields, `OrgQuotas`, `status`. Crucially:
- `DocumentRecord` has **no `org_id`** (§1.1) — documents are never associated with an organization;
- `UserAccount` has **no `org_id`** either; org membership is *inferred from the email domain at read time*: `list_organizations` / `get_organization` compare `user.email.rsplit('@')` against `org.domain` (`store.rs:3780-3812`);
- storage, snapshots, journals and versions are all flat under one data dir with no org prefix.

Consequences:
1. **Anyone who registers `x@ugadocs.ug` joins the seeded "Government of Uganda & Enterprise Consortium" tenant** — because registration has no email verification (§5.3). They can then read that org's usage telemetry and support tickets.
2. **Quotas are per-user, not per-org.** `OrgQuotas` (50 000 docs, 1 TiB, 100 M tokens, 1 000 members, 5 000 daily exports) is stored but never enforced against anything: grep shows `OrgQuotas` used only in onboarding/update/list. Per-user `AccountQuotas` (100 docs / 256 MiB / 1 000 requests / 2 M tokens, `store.rs:66-77`) is what actually applies.
3. **No tenant-scoped admin.** `is_admin` is instance-global; an admin of one org is admin of all.
4. **The seeded default org is fictional-but-present:** `org_ugadocs_sovereign`, "Government of Uganda & Enterprise Consortium", `contact_phone: "+256 417 801 041"` (`store.rs:1155-1185`). It ships on every fresh install and appears in the dashboard.

If multi-tenancy is a requirement, this needs `org_id` on users and documents, an org-scoped admin role, per-org storage prefixes, and enforced `OrgQuotas` — i.e. a schema change, not a patch.

---

## 14. Test evidence

### 14.1 Rust — the relay stack is well covered
`server/src/*_tests.rs`, ~4 500 lines:

| File | Coverage | Assessment |
|---|---|---|
| `journal_tests.rs` (780 l., 17 tests) | durable order survives restart; torn tail discarded and counted; corrupt middle refused; decision-replay mismatch refused; create-over-existing refused; compaction; frame bound; one-write-per-chunk; participant number not reused across crash; acknowledged work resumable; unadmitted participant refused; admission durable before welcome | **Strong** |
| `relay_tests.rs` (1 683 l.) | ordering, dedupe, presence, departure, identity impersonation refused, pre-join submit refused, read-only room refuses edits, review-only room orders the review vehicle, grant required, narrowed grant on rejoin, ceiling by name, eviction of unreachable peers | **Strong** |
| `relay_identity_tests.rs` (361 l.) | grant-for-one-presented-as-another refused; malformed JWT refused; granted room ignores claimed profile; open room marks claims unverified; profile bounds | **Strong** |
| `websocket_tests.rs` (289 l.) | masking rules, handshake, fragmentation | Good |
| `serve_tests.rs` (921 l.) | accept loop, eviction notices | Good |
| `fanout_tests.rs` (98 l.), `transport_tests.rs` (90 l.), `room_tests.rs` (110 l.) | fanout failure reporting, reconnection replacing a writer, framing | Good |
| `policy_tests.rs` (53 l.) | `nothing_under_crates_depends_on_the_relay` — reads manifests, keeps the dependency direction a build-level fact | **Excellent** |
| `hub/tests.rs` (363 l., **4 tests**) | SHA-256 NIST vectors + password verify; Ed25519 mint→verify; store quota + RBAC hierarchy; builtin + OpenAI-compat proxy; **one** happy-path HTTP+WS round trip asserting `Capabilities::owner()` | **Weak for the surface it covers** |

### 14.2 What the hub tests do **not** cover (verified by reading `hub/tests.rs`)
No test for: the `/api/rooms/share` authorization path; geofencing or proxy blocking end-to-end; suspended-account login; invite accept/revoke; backup/restore round trip; SMTP; path traversal; static serving; admin authorization (the 23 `is_admin` guards); AI quota enforcement; the `suggester`-can-publish-snapshot inconsistency; SSRF on migrate. The one WS test asserts the *owner* capability set for the room creator — it cannot catch B1, because it never has a second user try to join someone else's room.

### 14.3 JavaScript suites
`webapp/tests/` holds ~230 files including the ones the README cites: `e2e_security_geofence_suite.mjs` (13.5 KB), `e2e_email_groups_and_alerts_suite.mjs` (16.9 KB), `e2e_migration_and_storage_suite.mjs` (13.7 KB), `e2e_org_support_and_misuse_suite.mjs` (10.5 KB), `e2e_hub_integration.mjs` (6.8 KB), `e2e_ugadocs_suite.mjs` (8.6 KB), plus `deployment_contract.test.mjs` (53.5 KB).

These are **real suites against a live hub** (`run_local_hub_tests.mjs` spawns the binary and drives HTTP), and `deployment_contract.test.mjs` parsing the compose files against the CLI is a genuinely good practice. *I did not execute them* (read-only, no build), so I cannot confirm they pass. What I can say from reading `hub/tests.rs` is that the **Rust-side** coverage does not independently corroborate the security behaviour the JS suites assert; the security guarantees rest on JS-level tests plus documentation.

---

## 15. Feature classification

Status vocabulary: **FIV** fully-implemented-verified · **IBI** implemented-but-incomplete · **PART** partial · **UI** UI-only · **EXT** external-service-dependent · **APO** architecturally-possible-only · **ABS** absent.

| Feature | Status | Evidence / why |
|---|---|---|
| Account registration & login | **FIV** | `register_user`/`login` `store.rs:1304,1396`; tested `hub/tests.rs:267` |
| Password hashing | **IBI** | iterated SHA-256 ×10 000, no KDF params `crypto.rs:164` |
| Session management | **IBI** | 30-day, no rotation, `?token=` accepted, no `Secure` cookie |
| Password reset | **ABS** | no route, no token, no email |
| MFA / TOTP / WebAuthn | **ABS** | grep clean |
| Email verification | **ABS** | registration trusts the string |
| Rate limiting / brute-force protection | **ABS** | login has no counter, no delay, no lockout |
| Account suspension enforcement | **PART** | flag stored (`store.rs:2672`), only downloads blocked for `"quarantined"` (`store.rs:3461`) |
| Admin roles & console | **FIV** | `is_admin`, 23 guards, `ui.rs` dashboard |
| Workspaces | **IBI** | create/list/add-member only; no delete, no rename, no per-workspace policy |
| Per-document ACL (5 roles) | **FIV** | `resolve_document_role` `store.rs:1571`; owner-only mutation `store.rs:1782` |
| Link sharing (`public_role`) | **IBI** | works, but defaults to `editor` on import/share |
| Email invites | **FIV** | `create_email_invite`/`accept_invite`, hierarchy checks, revocation |
| Email groups | **FIV** | CRUD, owner/admin scoped `store.rs:3522-3655` |
| Role hierarchy enforcement | **PART** | owner-only ACL change, editor-cannot-grant-owner; `suggester` may publish whole snapshots |
| Real-time collab relay | **FIV** | `relay.rs`, 17 journal tests, 20+ relay tests |
| Durable journal / crash recovery | **FIV** | `journal.rs`, `sync_data`, decision replay |
| Ed25519 room grants | **FIV** | `crypto.rs:236`, `access.rs:280`, subject binding |
| Multi-room multiplexing | **FIV** | `RoomRegistry::get_or_open` `hub/rooms.rs:79` |
| Version history (save/list/fetch) | **FIV** | `save_version`/`list_versions`/`version_bytes` `store.rs:2216-2317` |
| Snapshot publish/quota accounting | **IBI** | client-supplied `revision`, no quota increment, no pruning |
| Room chat + `@AI` | **FIV** | `append_room_chat`, `handle_post_chat` `http.rs:2010` |
| @mentions & notifications | **PART** | works, but `notify` endpoint unauthenticated |
| Directory search | **PART** | works, **unauthenticated** → user enumeration |
| Audit log | **PART** | in-memory ring buffer (5 000, drops oldest), no chain, not restored; misses reads |
| Audit CSV export | **FIV** | `export_audit_csv` `store.rs:3199` |
| National geofencing | **PART** | 9-CIDR table + default `"UG"`; client header overrides `geo.rs:75-215` |
| Anti-VPN / anti-proxy | **PART** | header-name heuristics only `geo.rs:155-194` |
| Domain restriction | **FIV** | `check_document_access_security` step 3; undermined by no email verification |
| Dynamic watermarking | **UI** | string stored, never rendered |
| Owner security alerts | **FIV** | `notify_owner_action` + `render_owner_security_alert_email`; depends on SMTP |
| Restrict resharing | **PART** | enforced in invite path only |
| Misuse/anomaly detection | **IBI** | bulk-export heuristic at 5/60 s `store.rs:3490-3510`; no other signals |
| Account quarantine action | **PART** | sets `status`, download-only block |
| SMTP engine | **IBI** | no TLS, no AUTH, ignores responses, header injection `email.rs:497` |
| Email outbox | **FIV** | `record_dispatched_email`, capped 1 000 |
| Local disk storage | **FIV** | `snapshots/`, `versions/` |
| S3 / MinIO / Ceph / R2 storage | **APO** | config struct only; **no client code** |
| In-country DR replication | **ABS** | two MinIO containers, no replication logic |
| Backup vault | **IBI** | metadata only, plaintext, lossy restore, no schedule/retention |
| Backup encryption | **ABS** | plaintext JSON |
| Restore | **PART** | restores 16 of 21 state fields; no blobs |
| AI `builtin` provider | **IBI** | deterministic templates; translate/proofread are no-ops `ai.rs:203` |
| AI OpenAI/Ollama | **FIV** | OpenAI-compatible POST `ai.rs:360` |
| AI Gemini | **EXT** | only via Google's OpenAI-compat shim |
| AI Anthropic | **FIV** | `/v1/messages` `ai.rs:404` |
| AI streaming | **ABS** | `"stream": false` |
| AI quotas | **IBI** | `bytes/4` estimate; anonymous callers bypass entirely |
| AI audit | **FIV** | privacy-preserving `AiAuditRecord` |
| AI provider config | **IBI** | works, but **any user** can change it `http.rs:2272` |
| Google Docs import | **PART** | public-URL/`export?format=docx`; no OAuth flow; silent HTML-page failure |
| Google Drive listing / OAuth | **ABS** | none |
| Generic URL import | **IBI** | works — and is an open SSRF + `file://` read `http.rs:3557` |
| Batch import | **FIV** | base64 array `http.rs:2960` |
| Batch "folder / parallel processing" | **UI** | described in provider metadata `http.rs:2913`; loop is sequential |
| Organizations / multi-tenancy | **PART** | labels + domain inference; **no data isolation** |
| Org quotas enforcement | **ABS** | `OrgQuotas` stored, never checked |
| Support tickets | **FIV** | create/list/resolve, domain-scoped `store.rs:3930-4110` |
| Misuse incidents | **FIV** | record/list/act `store.rs:4111-4230` |
| Usage telemetry | **FIV** | `get_metrics`, `calculate_org_usage` |
| HTTPS / TLS in server | **ABS** | plaintext; delegated to Caddy/nginx |
| CORS allowlist | **ABS** | `*` on every response |
| CSRF protection | **ABS** | none |
| Upload validation / AV | **ABS** | any bytes accepted |
| Static file path traversal defence | **FIV** | `serve_static` component check |
| Deployment contract tests | **FIV** | `deployment_contract.test.mjs` parses compose vs CLI |

---

## 16. Weakness register

Severity: **C**ritical / **H**igh / **M**edium / **L**ow. Each is reproducible from the cited function.

| # | Sev | Weakness | Evidence | Bypass / impact |
|---|---|---|---|---|
| S1 | **C** | `/api/rooms/share` mints an `owner` room JWT for any caller-supplied `room_id`; store rejections discarded with `let _ =` | `http.rs:1466-1556` (mint at `1551-1555`) | Any logged-in user + a room ID (visible in any share link) → write access to another tenant's document at the WS layer |
| S2 | **C** | Migrate endpoint is an open SSRF: arbitrary URL → `curl -L`, no scheme/host/IP restriction | `handle_migrate_document` `http.rs:2926`; `fetch_external_document` `http.rs:3557-3637` | `file:///var/lib/opendoc-hub/hub-state.json` → password hashes, sessions, SMTP/AI/S3 secrets; `http://169.254.169.254/…` on cloud |
| S3 | **C** | Default admin `admin@ugadocs.ug` / `ugadocs-admin` published in README; two seeded accounts (`password123`, `opendoc-team`); admin re-granted on every start | `store.rs:1102-1148`; `README.md:110-112` | Trivial admin takeover of any untouched instance; demotion does not stick |
| S4 | **H** | Password hashing = 10 000 × SHA-256, no memory hardness, no algorithm tag | `crypto.rs:164-180` | Offline cracking of a leaked state file |
| S5 | **H** | Homegrown RNG: no OS entropy on Windows; session/invite/salt tokens derived from counter+clock+pid+stack addr | `crypto.rs:123-162` (`/dev/urandom` under `#[cfg(unix)]`) | Token/predictability risk on the advertised Windows deployment |
| S6 | **H** | Session tokens accepted as `?token=` / `?auth=` query params | `http.rs:320-329` | Token leakage via Referer, browser history, proxy/Caddy access logs |
| S7 | **H** | Geofencing: 9-CIDR Ugandan table, **default `"UG"`**, no IPv6, client-supplied `X-Country-Code`/`CF-IPCountry` trusted | `geo.rs:75-136,196-215`; enforcement `store.rs:2887-2905` | Any unlisted IP is "Uganda"; one header sets the country |
| S8 | **H** | Anti-VPN is header-name matching; `X-Forwarded-For`/`X-Real-IP` trusted from any peer | `geo.rs:155-194` | Omit headers → bypass; add header → frame someone else; commercial VPNs invisible |
| S9 | **H** | Any authenticated user can rewrite global AI provider + `base_url` + key | `handle_put_ai_config` `http.rs:2272-2279` | Redirect all users' prompts to attacker endpoint; SSRF into the internal network |
| S10 | **H** | `/api/ai/completions` is anonymous; quota only if authenticated | `http.rs:2341-2361` | Free use of the server's provider budget/key |
| S11 | **H** | "Immutable" audit is a 5 000-entry in-memory ring buffer in a rewritable JSON file; dropped by restore | `record_audit` `store.rs:2628-2656`; `restore_backup_from_json` `store.rs:3132-3150` | Tamper/erase; oldest events silently lost; no forensic value in court |
| S12 | **H** | SMTP: no STARTTLS, no AUTH, response codes ignored, returns `"delivered"` unconditionally | `dispatch_email` `email.rs:497-580` | Mail silently fails; TLS downgrade; false delivery reports |
| S13 | **H** | SMTP header injection via recipient email, document title, sender name | `email.rs:556-560`; `create_email_invite` `store.rs:1858` | Inject `Bcc:` / extra `RCPT TO` → spam relay, token exfiltration |
| S14 | **M-H** | Imported documents default to `public_role: "editor"`; `/api/rooms/share` defaults `link_access: "editor"` | `http.rs:984-987,1490-1493` | Any room-ID holder edits the document anonymously |
| S15 | **M-H** | `publish_snapshot` trusts the client's `revision` (no upper bound); writes a new file per revision; never increments `storage_bytes`; no pruning | `store.rs:2168-2214` | A `suggester` can replace the whole document; set `revision = u64::MAX` to freeze the log; unbounded disk growth bypassing the quota |
| S16 | **M-H** | S3/MinIO/Ceph storage is config-only; "sovereign" compose adds two MinIO containers the hub never contacts | `StorageConfig` `store.rs:841`; no consumer code; `docker-compose.uganda-sovereign.yml` | Data-sovereignty claim has no storage layer behind it; operators believe documents are in MinIO |
| S17 | **M-H** | No email verification + org membership inferred from email domain | `register_user` `store.rs:1304`; `list_organizations` `store.rs:3780-3796` | Register `x@agency.go.ug` → join that org's view, bypass domain restrictions |
| S18 | **M** | `Access-Control-Allow-Origin: *` on every response, including authenticated JSON | `write_response` `http.rs:3810-3816` | Any origin reads any response it can authenticate to; token URLs make this exploitable |
| S19 | **M** | Unauthenticated directory search returns every user's name + email + id; unauthenticated mention injection | `http.rs:2205-2250`; `store.rs:2319-2345` | Full user enumeration; notification spam/phishing |
| S20 | **M** | No rate limiting anywhere: login, register, AI, invite, import, chat | login `store.rs:1396`; no counter in `HubStore` | Credential stuffing, resource exhaustion, invite/token brute force |
| S21 | **M** | Suspended accounts still authenticate; only `"quarantined"` blocks downloads | `login` `store.rs:1396`; `authenticate` `store.rs:1436` | Admin suspension is a no-op for access, sharing, AI |
| S22 | **M** | Backup contains metadata only, unencrypted, unauthenticated, lossy restore (drops `audit_log`, `organizations`, `support_tickets`, `misuse_incidents`, `backups`) | `create_backup` `store.rs:3008`; `restore_backup_from_json` `store.rs:3110` | "Restore" cannot recover a document; secrets exposed in the vault file; silent history loss |
| S23 | **M** | Any `viewer` can duplicate a document into their own workspace (`/copy`), taking the full snapshot | `duplicate_document` `store.rs:3392-3445` | Read-only collaborators can exfiltrate; owner alert only if `notify_on_copy` |
| S24 | **M** | HTTP snapshot publish bypasses the command/transaction system and disagrees with relay capabilities | `handle_put_snapshot` `http.rs:1880-1923`; `publish_snapshot` `store.rs:2187` | Violates the project's own mutation rule; `suggester` semantics inconsistent across planes |
| S25 | **M** | No TLS in the server; all compose quick-starts publish plaintext `8787`; no resource limits on any service | `opendoc-hub.rs`; `docker-compose*.yml` | Credentials and documents in cleartext unless an external proxy is configured correctly |
| S26 | **M** | `save_state` has no `fsync`; whole-state rewrite per mutation; no process lock on the data dir | `store.rs:1249-1287`; 0 `sync_data` in `hub/` | Torn metadata on power loss; O(n) rewrite; two processes clobber each other |
| S27 | **M** | Ed25519 signing key is a raw file beside the data, no permissions hardening | `HubSigningKey::load_or_create` `crypto.rs:228`; `hub/http.rs:170` | Key read → mint grants for any room (defeats ADR-060's "compromised relay cannot mint") |
| S28 | **L-M** | Document titles flow into `Content-Disposition` and email `Subject` without quote/CRLF sanitisation | `http.rs:1207`; `email.rs:14,556` | Header breaking / injection |
| S29 | **L-M** | DocCollabConfig `default_watermark`, `trusted_cidrs` / `is_trusted_ip` are dead code | `store.rs:2397`, `795` | Operators configure controls that do nothing |
| S30 | **L** | `.env.example` documents 8 variables the binary never reads | `deploy/.env.example` vs `env::var` inventory | Operators believe storage/SMTP/geofence are env-configured |
| S31 | **L** | Unauthenticated `/hub` dashboard: 2 963 lines of inline HTML/JS, no CSP | `hub/ui.rs`; `http.rs:427-431` | Any reflected XSS in an admin table runs with admin session |
| S32 | **L** | `restore_backup_from_json` promotes the restoring actor to admin without re-check | `store.rs:3151-3153` | Admin-only, but bypasses role demotion |

---

## 17. What would have to change before "production-grade"

Ordered by blocking severity, not effort.

1. **Fix S1 and S2 before anything else.** S1: mint with the resolved role and propagate the store errors (`?` instead of `let _ =`). S2: allowlist schemes (`https` only), resolve and reject private/loopback/link-local addresses, drop `-L` or re-validate redirects, and remove `file://` entirely.
2. **Remove seeded credentials.** No default admin, no demo accounts, no re-grant-on-start. Force a first-run admin password (env or one-time token printed to the console). Make `UGADOCS_SEED_DEMO_USERS` default to `false`.
3. **Replace `hub-state.json` with a real store.** SQLite (WAL) at minimum — the project already depends on nothing, and `rusqlite` is one crate — with per-table writes, real transactions, `fsync`, and a schema migration path. This single change fixes S26, most of S22, and the O(n) rewrite that caps scale.
4. **Replace `hash_password`/`random_bytes_32`.** Argon2id (or `pbkdf2` if the dependency budget forbids it) with a versioned `$argon2id$…` string; `getrandom` for every token and salt. Both are small, well-audited crates.
5. **Enforce suspension** in `login` and `authenticate`; add login throttling (per-account and per-IP); add password reset with single-use expiring tokens; add TOTP for admins.
6. **Fix the perimeter honestly.** Either implement geofencing properly (bundled MaxMind GeoLite2 or IP→country table with an explicit `unknown` country that fails closed) or remove the claim. Rewrite anti-VPN as: trusted-proxy allowlist → real client IP → ASN/Tor list, and **never** trust `X-Forwarded-For` from an untrusted peer. `unknown ≠ UG`.
7. **Make the audit log append-only and tamper-evident**: hash-chained records in an append-only file (or SQLite table with `prev_hash`), no ring-buffer truncation, restore never drops it, and reads are logged.
8. **Fix SMTP or drop it**: `AUTH` + STARTTLS via a real crate (`lettre`), check every response code, CRLF-reject addresses/subjects, and never store full bodies with tokens.
9. **Fix AI config authorization** (`is_admin` on `handle_put_ai_config`), require auth on `/api/ai/completions`, and stop accepting `X-AI-API-Key` from unprivileged callers.
10. **Default `public_role` to `None`** on import and share; make link-editing an explicit opt-in.
11. **Make the storage claim true or delete it.** If `driver: "s3"` is offered, implement PUT/GET with the configured endpoint; if not, remove the fields, the UI panel, the compose env vars, and the two MinIO services.
12. **Implement org isolation or stop calling it multi-tenancy.** `org_id` on users and documents, org-scoped admin, enforced `OrgQuotas`, org-prefixed storage paths.
13. **Harden deployment defaults:** non-root (already), read-only rootfs where possible, resource limits, no published credentials, TLS termination *documented as mandatory* in every quick start, and a startup warning if `8787` is bound on a public interface without a proxy.
14. **Add the missing tests:** a second user attempting `S1` (must 403), geofence bypass via country header (must 403), suspended login (must 401), SSRF attempts (`file://`, `127.0.0.1`, `169.254.169.254` — must 400), backup/restore round trip including a document, and `restrict_resharing`.

---

## 18. Verification gaps (explicitly not established)

- I did **not** build or run the server, so S1/S2 are established by code path, not by a live exploit. The data flow is unambiguous, but a runtime PoC is the right next step.
- I did **not** run `cargo test`, the `webapp/tests/e2e_*` suites, or any compose file. Statements about test coverage come from reading the test sources, not from a green run.
- I did **not** audit `webapp/` (JS client), `crates/`, or the OOXML/rendering path — out of scope for this pass. The `hub_client.mjs` / `editor.html` side of the auth flow (how the session token and room grant are stored in the browser) is a real attack surface I have not examined.
- `docs/184` itself was not read in full; where the code and the README conflict I reported the code. A follow-up should diff `docs/184`'s stated design against §1-§13 here to find intent-vs-implementation drift.
- Timings/DoS characteristics (§2.1 write amplification, §10 fanout costs) are complexity arguments, not measurements.

---

## 19. Bottom line

| Layer | Grade | One-line reason |
|---|---|---|
| Relay / journal / grants | **A−** | Real WAL, real crypto, real tests, honest documentation of costs |
| Hub auth & accounts | **D** | Homegrown hashing and RNG, no reset/MFA/throttle/verification, unenforced suspension, published admin password |
| Hub authorization | **D+** | Correct in 22 places, catastrophically wrong in one (S1); default-open sharing |
| Hub persistence | **D** | One JSON file, no fsync, no transactions, O(n) rewrite |
| Perimeter security claims | **F** | 4 of 7 claims have no implementation; 2 are bypassable with one header |
| Storage / backup | **D−** | S3 absent, backups exclude documents, no encryption |
| Email | **D** | No TLS/AUTH, injectable, fabricates delivery |
| AI | **C−** | Proxy works, `builtin` is templates, config is world-writable, anonymous abuse |
| Deployment | **C** | Good Dockerfiles and hardened systemd; cosmetic "sovereign" compose, no limits, plaintext defaults |
| Tests | **B−** | Excellent for the relay, near-absent for the hub's security surface |

**Can this become a production-grade, data-sovereign alternative to Google Docs?** The *engine* can — the collaboration core is better than most commercial relays and its invariants are tested. The *server* cannot, in its current shape: it needs a real database, real crypto, an enforced authorization model, and an honest perimeter story. Those are rewrite-class changes to `server/src/hub/`, not hardening. The single most misleading thing in the repository today is the README's security section, which describes a product that the code does not implement.
