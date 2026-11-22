# Zero-Mock Remediation Report — Opendoc / Ugadocs Hub

**Date:** 2026-11-18
**Audit:** [zero-mock-verification-2026-11-18.md](zero-mock-verification-2026-11-18.md)
**Scope:** all 12 findings (ZM-01 … ZM-12) from the audit
**Result:** fixed and verified. The four facades now perform real side effects; the security
controls fail closed; restore is content-complete.

---

## 1. What changed

### ZM-01 — Backup archive carries document bytes

- **New module** `server/src/hub/backup.rs` builds a deterministic tar archive:
  `manifest.json` (schema 2, per-file SHA-256), `state/hub-state.json`, `snapshots/**`,
  `rooms/**`, `versions/**`.
- `HubStore::create_backup` writes the archive through a `.partial` file and renames it
  only after a successful `sync_all`.
- `HubStore::restore_backup` extracts to a staging tree, verifies every size and hash,
  refuses traversal entries, then swaps `snapshots/`, `rooms/` and `versions/` with
  rollback. A truncated or tampered archive leaves the live Hub untouched.
- Legacy JSON archives (schema 0) are refused by default with an explicit message;
  `POST /api/admin/storage/restore {"backup_id": "...", "metadata_only": true}` is the
  opt-in for accepting that they contain no content.
- Restore summary reports `snapshots_restored`, `journals_restored`,
  `versions_restored`, `content_bytes`, `sessions_preserved` and `metadata_only`.

### ZM-02 — S3 and in-country DR perform real signed I/O

- **New module** `server/src/hub/object_store.rs` implements AWS Signature V4 over
  `ureq` with `native-tls`, for `PUT`, `GET` and `DELETE`:
  - path-style addressing for MinIO/Ceph, virtual-host addressing for `*.amazonaws.com`;
  - canonical URI/header signing, `x-amz-content-sha256`, UTC timestamps without a date
    dependency;
  - a `probe()` that writes, reads back and deletes an object.
- `create_backup` uploads the archive to the primary **and** the DR endpoint before the
  record is inserted. `dr_replication` says `replicated (...)` only after both uploads
  return 2xx; primary failure removes the local archive and returns an error; DR failure
  is audited as `system_backup_failed` and no record is written.
- Snapshots are mirrored on `publish_snapshot` and on initial document creation. A local
  snapshot miss falls back to `GET` from the primary store.
- `POST /api/admin/storage/probe` proves write/read/delete on both sites.
- `StorageConfig::default()` now reads `UGADOCS_STORAGE_DRIVER`, `UGADOCS_S3_*` and
  `UGADOCS_DR_*`, so the sovereign compose file's variables are no longer decorative.
- `Dockerfile.hub` installs `libssl-dev`/`pkg-config` in the builder and `libssl3` in the
  runtime image (`native-tls` on Linux).

### ZM-03 — Geofence trusts only a trusted edge and fails closed

- `geo::inspect_origin(headers, peer_addr, trusted_cidrs)` resolves the **peer socket**
  first. Country headers (`CF-IPCountry`, `X-Country-Code`, …) and `X-Forwarded-For` are
  honoured only when that peer is inside `security_config.trusted_cidrs`.
- An untrusted peer that sends forwarding/proxy headers is recorded as a proxy signal,
  not believed.
- Unknown addresses resolve to `ZZ` instead of `"UG"`; every configured allow-list
  therefore denies them.
- `Via`/multi-hop `X-Forwarded-For` from a trusted reverse proxy are accepted as normal
  edge behaviour; explicit `X-Is-Proxy`/`X-VPN` flags still block.
- `trusted_cidrs` is now used (the previous `is_trusted_ip` had no callers).

### ZM-04 — SMTP is a real client

- `server/src/hub/email.rs` uses `lettre` with `native-tls`:
  - STARTTLS required for ports other than 465, implicit TLS (`Tls::Wrapper`) on 465;
  - `AUTH PLAIN`/`LOGIN` when credentials are configured;
  - 15-second timeout, multipart/alternative, dot-stuffing and message building handled
    by the library;
  - `delivered` is returned only after a 2xx acceptance. `550`, `454`, `535` and
    connection failures return an error string.
- The stored email status becomes `failed: ...`; the admin test endpoint reports it.

### ZM-05 / ZM-11 — Restore is safe for the operator and complete

- `apply_persisted_state` preserves the live session table and the audit log, merges
  `email_log` by id (current entries survive), and restores `organizations`,
  `support_tickets` and `misuse_incidents`.
- The restoring admin keeps their authority even if the archive predates a promotion.
- `RoomRegistry::close_all()` releases journal handles before the directory swap; without
  it Windows returned `os error 5` when `rooms/` was renamed.

### ZM-06 — No default production credentials

- A fresh **release** data directory refuses to start without `UGADOCS_ADMIN_PASSWORD`.
  Debug builds keep `ugadocs-admin` so the test suites remain deterministic.
- Demo users (`ada`, `grace`) are seeded only when `UGADOCS_SEED_DEMO_USERS` is explicitly
  `1`/`true`/`yes`; the default is off.
- `docker-compose.hub.yml` and `docker-compose.uganda-sovereign.yml` require the password
  via `${…:?set …}` and pass the MinIO credentials to the Hub.

### ZM-07 — AI fallback is explicit

- `provider` other than `builtin` with an empty or `builtin://` base URL returns
  `502 provider_misconfigured`. The local assistant is never labelled `openai`,
  `anthropic`, `gemini` or `ollama`.

### ZM-08 — Missing and empty snapshots are errors

- Missing file → `404 snapshot_missing` with the room and revision.
- Empty file → `409 snapshot_empty`.
- New documents are seeded with `server/assets/blank.docx` (a real blank package), so
  "blank document" is a valid 200 and absence is unambiguous.

### ZM-09 / ZM-10 — Configuration that means what it says

- `trusted_cidrs` is wired into the origin check.
- `PUT /api/documents/:id/security` now has PATCH semantics: omitted fields keep their
  current value. Updating only the watermark no longer clears the geofence, domains or
  proxy block.

### ZM-12 — Editor uses the real document name

- `webapp/src/collab_shell.mjs` reads `name` from the URL (falling back to
  `shared-document.json`).
- Hub dashboard edit/share URLs include `&name=<document name>`.

---

## 2. Verification

### Rust

```
cargo test -p opendoc-relay --target x86_64-pc-windows-gnu
→ 96 passed; 0 failed
```

New guards include:

- `backup_archive_restores_document_bytes_after_disk_loss` — creates a document, backs
  up, deletes `snapshots/` and `rooms/`, restores, compares both seed and revision bytes.
- `legacy_metadata_only_restore_requires_explicit_opt_in`.
- `ai_provider_without_base_url_is_not_silently_local`.
- `untrusted_peer_cannot_spoof_country`,
  `unknown_ip_fails_closed_instead_of_defaulting_to_uganda`,
  `trusted_edge_forwarding_headers_are_not_treated_as_a_proxy`, and the updated trusted
  edge tests.
- `backup.rs` archive round-trip and traversal rejection; `object_store.rs` timestamp,
  encoding, URL and credential tests.

### Hub end-to-end

```
node webapp/tests/run_local_hub_tests.mjs
→ ALL LOCAL HUB E2E TEST SUITES PASSED
```

The migration suite now starts two HTTP sinks and fails unless:

- `POST /api/admin/storage/probe` reaches both;
- the backup record carries both object URIs;
- both sinks received the archive (`hits.put > 0`);
- the downloaded archive is a tar containing `manifest.json`,
  `state/hub-state.json` and `snapshots/`;
- restore succeeds after the archive is swapped in;
- storage is reset to local before the next suite.

### Runtime checks (not just unit tests)

| Check | Result |
|---|---|
| Backup → delete `snapshots/` + `rooms/` → snapshot read | `404 snapshot_missing` (previously `204` empty) |
| Restore the archive | `200`, `snapshots_restored: 1`, `metadata_only: false` |
| Snapshot after restore | `200`, 1,764 bytes, SHA-256 matches the original DOCX |
| Same admin token after restore | `200` on `/api/documents` (session preserved) |
| Email log after restore | 3 entries preserved |
| SMTP sink replies `550` after DATA | `failed: ... permanent error (550)`; log status `failed` |
| SMTP sink replies `454` to STARTTLS | `failed: ... transient error (454)` |
| SMTP sink replies `535` to AUTH | `failed: ... permanent error (535)` |
| Editor URL with `&name=QA Runtime Backup.docx` | tab title and name field show the real name; canvas renders 12 % non-white pixels; `engine-ready` |

### JavaScript

```
node --test webapp/tests/collab_transport.test.mjs webapp/tests/host_contract.test.mjs webapp/tests/deployment_contract.test.mjs
→ 83 passed; 0 failed
```

### Formatting

`rustfmt --check` passes on every changed Rust file. `node --check` passes on the changed
JavaScript suites.

---

## 3. Deployment and migration notes

1. **Create a new backup after upgrading.** Schema-0 `.json` archives contain no document
   bodies. Restore now refuses them by default; `metadata_only: true` is the explicit
   opt-out. This is deliberate: the old archive cannot restore content because it never
   had it.
2. **Set `UGADOCS_ADMIN_PASSWORD`.** A release build on a fresh data directory will not
   start without it. Demo accounts are off unless `UGADOCS_SEED_DEMO_USERS=1`.
3. **Configure object storage through the environment** (`UGADOCS_S3_ENDPOINT`,
   `UGADOCS_S3_BUCKET`, `UGADOCS_S3_ACCESS_KEY`, `UGADOCS_S3_SECRET_KEY`, and the
   `UGADOCS_DR_*` equivalents) or the admin UI. Use the new **Probe** endpoint before
   trusting a backup record.
4. **Put the reverse proxy's address in `trusted_cidrs`.** Only that peer may supply
   `CF-IPCountry`/`X-Country-Code`/`X-Forwarded-For`. Direct clients that send those
   headers are treated as proxy signals.
5. **SMTP on 465/587.** Port 465 uses implicit TLS; every other port requires STARTTLS.
   Plaintext SMTP is only used when `smtp_tls` is explicitly false.
6. **Backup download is now `application/x-tar`** with a `.tar` filename. Automation that
   parsed the old JSON should read the manifest instead.

---

## 4. Known gaps (explicit)

- **Clippy baseline:** Rust 1.96 clippy reports 38 pre-existing lints in untouched code
  (`collapsible_if`, `sort_by_key`, `too_many_arguments`, `clamp_like_pattern`, unit-value
  `let`s). The new modules and the changed geofence code are clean. Fixing the baseline in
  this change would make the zero-mock diff unreviewable; it is queued as RM-69.
- **No live MinIO or TLS SMTP server was available on this host.** S3 was verified against
  a request-recording HTTP sink with the Hub's real SigV4 path, and SMTP against a sink
  that advertised STARTTLS/AUTH and rejected at each stage. A deployment smoke test
  against real MinIO and a real TLS relay is still recommended.
- **Debug build only.** The host has no MSVC linker; the verification build is
  `x86_64-pc-windows-gnu` debug. Release behaviour differs only in the fresh-directory
  password rule, which is compiled but not exercised here.
- **Editor feature matrix and multi-user OT** remain outside this remediation; the audit's
  coverage limits still apply.

---

## 5. Files touched

**New**
- `server/src/hub/backup.rs`
- `server/src/hub/object_store.rs`
- `server/assets/blank.docx`
- `audit-notes/zero-mock-remediation-2026-11-18.md`

**Changed**
- `server/src/hub/{store,http,email,geo,ai,rooms,mod}.rs`
- `server/src/hub/tests.rs`
- `server/Cargo.toml`, `Cargo.lock`
- `Dockerfile.hub`, `docker-compose.hub.yml`, `docker-compose.uganda-sovereign.yml`
- `webapp/src/collab_shell.mjs`
- `webapp/tests/{e2e_migration_and_storage_suite,e2e_security_geofence_suite,e2e_email_groups_and_alerts_suite,run_local_hub_tests}.mjs`
- `docs/15-CI-AND-RELEASE-GATES.md`, `docs/109-BACKLOG.md`, `docs/186-…DR.md`,
  `docs/tracker/{pending,in-progress}.md`
