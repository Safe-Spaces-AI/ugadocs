# Cloudflare storage and data migration

UgaDocs on Cloudflare runs on three storage planes. This document is the operator
runbook for the D1 cutover: what is authoritative where, how to move the existing
Durable Object data without losing a row, how to verify it, and how to roll back.

## 1. Authority after the cutover

| Plane | Holds | Authority |
| --- | --- | --- |
| **D1 `UGADOCS_DB`** (`ugadocs-metadata`, `d465cc81-3b2a-47d3-9e8d-bbd500a92da6`) | users, sessions, agent tokens, workspaces, workspace membership, documents (metadata), document versions (metadata), object metadata, comments, audit events, migration runs | **Authoritative** for all metadata. Deploying this code without applying migrations leaves the API unable to read users; see §4. |
| **R2 `UGADOCS_R2`** (`ugadocs-documents`) | document content per revision (`docs/<id>/content/r<rev>.<ext>`), version payloads (`rooms/<do>/versions/<id>.bin`), snapshot payloads (`rooms/<do>/snapshots/<rev>.bin`), uploads (`users/<owner>/files/<id>`), WASM (`pkg/`, `pkg-pdf/`) | **Authoritative** for payload bytes. D1 names the current object and its SHA-256. |
| **Durable Objects** | `CollaborationRoom`: live WebSocket fan-out, operation journal, chat, and the room's version/snapshot objects. `OpenDocAgent`: agent sessions and legacy document rows (read-only after cutover). `UgadocsAuth`: the legacy account store (read-only after cutover). | **Coordination and legacy read-through.** No new metadata is written to them after the cutover except the room's own payload objects and journal. |

Document content is never stored in D1. Every content write creates a new immutable
R2 object named for its revision; the previous current-revision object is deleted
after the D1 row points at the new one. Version objects use a different key space,
so history is never deleted by a content update.

## 2. Roles

Two independent role systems, deliberately separated:

- **Platform role** (`users.platform_role`): `user` | `admin` | `superadmin`.
  Stored in D1, constrained by triggers, never accepted from a request body.
  `admin` reads the admin API; `superadmin` may also change platform roles.
  The first account created in an empty database becomes `superadmin`.
- **Document role** (`workspace_members.role`, `documents.public_role`):
  `viewer` | `commenter` | `suggester` | `editor` | `owner`.
  Effective role = strongest of: master API key, platform admin, workspace owner,
  explicit membership, link-sharing ceiling (`public_role`).

`users.role` from `0001` is retained as the default document role for new
workspaces. It is **not** an admin flag and never was.

Authorization is resolved per document on every request: a caller who knows a
`room_id` but has no role on the document receives `404`, and a caller whose grant
outlives their membership is refused at the WebSocket handshake.

## 3. What the migration preserves

`cloudflare/migrations/0001_metadata.sql` and `0002_identity_and_isolation.sql` are
additive and idempotent at the schema level. `0002` adds platform roles, account
status, password scheme, soft deletes, checksums, comments, migration runs and the
indexes the queries need. Do not edit `0001` once it has been applied anywhere.

The importer (`POST /api/v1/admin/migration/import`) is **insert-only**:

- users import with their original `password_hash` / `password_salt` and the
  `pbkdf2-sha256-100000` scheme, so **every existing password keeps working** and no
  account is forced to reset;
- sessions import with their existing expiry, so open browsers stay signed in;
- agent tokens import with their existing `token_hash`, so issued agent credentials
  keep working;
- documents import with their original `id`, `room_id`, `revision` and timestamps,
  and their content is written to R2 (`docs/<id>/content/r<rev>.<ext>`);
- comments and audit events import under their document;
- duplicate rows are skipped and counted, never overwritten.

Nothing in the migration deletes, rewrites or truncates Durable Object storage or
R2 objects. The legacy stores remain readable, which is what makes the rollback in
§6 possible.

## 4. Cutover, step by step

Prerequisites: `wrangler` authenticated to the UgaDocs account, the D1 database and
R2 bucket already created (they are), and a master API key set as the Worker secret
`UGADOCS_API_KEY`. `REQUIRE_AUTH=true` stays on throughout.

**Step 0 — read-only inspection (safe at any time).**

```powershell
cd cloudflare
npx wrangler d1 migrations list ugadocs-metadata --remote
npx wrangler d1 execute ugadocs-metadata --remote --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"
```

On 2026-11-28 production reported `0001_metadata.sql` pending and zero tables.

**Step 1 — apply the schema.**

```powershell
npx wrangler d1 migrations apply ugadocs-metadata --remote
```

Both `0001` and `0002` apply in order. This creates empty tables only; it does not
touch the Durable Objects.

**Step 2 — deploy the Worker** (the CI workflow does this on `main`, or run
`npm run deploy` locally). Until step 3 runs, the API reads through to the legacy
Durable Objects on a cache miss, so the deployment is not a data-loss event: a
document missing from D1 is imported on first read, and a session missing from D1 is
imported on first use.

**Step 3 — export, back up, import, verify.**

```powershell
cd cloudflare
$env:UGADOCS_API_KEY = "<master API key>"
node scripts/migrate-do-to-d1.mjs --base-url https://ugadocs.dev --workspace default
# review the printed counts and the backup under cloudflare/migration-artifacts/<stamp>/
node scripts/migrate-do-to-d1.mjs --base-url https://ugadocs.dev --workspace default --apply --promote you@your-domain
```

The driver: exports the auth DO and each workspace DO; writes a SHA-256 manifest;
imports idempotently; calls the integrity endpoint; prints a reconciliation table.
`--promote` makes the named account a `superadmin` so administration continues in D1
(platform roles are never inferred from the legacy document role).

**Step 4 — verify by hand.**

```powershell
curl.exe -s https://ugadocs.dev/api/v1/admin/migration/verify -H "Authorization: Bearer $env:UGADOCS_API_KEY"
```

`ok: true` means: no foreign-key violations, no orphaned documents/versions/comments,
no duplicate emails, no documents without a room. Until that is true, do not treat
the cutover as complete.

**Step 5 — smoke the product.** Sign in with an existing account, open an existing
document by its editor URL, edit, save, reload, list versions. The counts from step 3
should equal the exports.

## 5. Reconciliation and failure handling

- The migration driver exits non-zero on a failed verification and leaves the backup
  in place. Durable Object data is untouched, so the legacy path still works.
- `GET /api/v1/admin/migration/status` returns table counts, the integrity report and
  the last 20 runs (`migration_runs` records every import with its counts).
- A partially failed import is safe to re-run: rows are inserted once and skipped
  afterwards. Re-running never duplicates.
- If an import fails because a workspace does not exist, create it first
  (`POST /api/v1/admin/workspaces` is not implemented yet; register an account, which
  creates the `default` workspace, or insert the row with the admin API of your
  choice) and re-run.
- **Known limitation:** Cloudflare has no API to enumerate Durable Object instances.
  The driver can only export workspaces it is told about (`--workspace`), plus every
  workspace recorded in D1. Any workspace name that has never been recorded must be
  supplied explicitly. The room exports are discovered from each workspace's document
  rows, so a room whose document was never listed cannot be discovered either.

## 6. Rollback

The rollback is **code-level, not data-level**: the Durable Objects and R2 objects are
never modified by the migration, so redeploying the previous Worker version restores
the pre-cutover read path for everything that existed before it.

What rollback does **not** cover: documents, users, comments or versions created
*after* the cutover live in D1 only. Rolling back the Worker makes them invisible to
the old code (the data is not lost; it is in D1 and R2, and a forward fix is the
recommended path). Treat rollback as a read-continuity measure, not a symmetric undo.

Before any rollback:

```powershell
npx wrangler d1 export ugadocs-metadata --remote --output udagocs-d1-backup-$(Get-Date -Format yyyyMMdd-HHmm).sql
```

## 7. Deletion and retention

- Deleting a document is a **soft delete** (`documents.deleted_at`). Its R2 objects
  remain so an administrator can recover it. There is no purge endpoint yet; a purge
  is a deliberate, separate change.
- Deleting a file removes the R2 object and soft-deletes its `object_metadata` row.
- Sessions are revoked on logout and on account suspension, and expired sessions are
  purged on login.
- Audit events are append-only from the application's point of view: no route updates
  or deletes them. They are still only as trustworthy as the database's access
  control; hash-chaining them is a future change, not a current claim.

## 8. Local verification

```powershell
cd cloudflare
npm ci
npm run typecheck
npm test                 # 43 tests, including the real 0001+0002 migrations against SQLite
npx wrangler d1 migrations list ugadocs-metadata --local
npm run deploy:dry-run
```

The unit tests run the migration files against Node's built-in SQLite, so a broken
constraint or trigger fails locally rather than in production.

## 9. Secrets

- `GRANT_SIGNING_SECRET` (≥32 chars) signs room grants. Rotating it invalidates every
  outstanding grant; users simply request a new one.
- `UGADOCS_API_KEY` is the master key. It maps to `platformRole: superadmin` and must
  never appear in a bundle, a log line or an artifact; the CI job greps the built
  bundle for secret assignments.
- Cloudflare credentials live only in GitHub Actions secrets on the `production`
  environment. The workflow passes them to single steps and never echoes them.
