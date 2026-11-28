# Cloudflare storage migration

## Current rollout boundary

- Document snapshots and named version payloads are written to the dedicated `UGADOCS_R2` binding when it is configured. Existing Durable Object SQLite rows remain readable; rows containing legacy base64 payloads are read as before.
- File API uploads, listing, downloads and deletion use principal-scoped R2 object keys.
- Durable Objects remain responsible for live room coordination and the current account/document metadata path.
- `migrations/0001_metadata.sql` defines the target D1 schema. It is deliberately not wired into production until a dedicated D1 database has been created and a verified export/import of the existing auth and document records has been completed. Do not point this migration at another project's database.

## Provision dedicated resources

Create a new R2 bucket named `ugadocs-documents`. Do not reuse any bucket or database belonging to another project.

Create a new D1 database named `ugadocs-metadata`. After creation, add its returned database ID to a D1 binding named `UGADOCS_DB` in `wrangler.jsonc`, then configure the same binding in preview environments. Add the D1 binding only after the database exists.

## Required Worker secrets

Set a stable, random signing secret of at least 32 characters:

```powershell
npx wrangler secret put GRANT_SIGNING_SECRET
```

Do not put the secret in `wrangler.jsonc`, source control, build logs or Actions variables.

## Apply D1 schema after provisioning

```powershell
npx wrangler d1 migrations apply ugadocs-metadata --remote
```

Before moving auth or metadata reads/writes from Durable Objects to D1, implement and run a one-time export/import with row counts, foreign-key checks and checksum verification. Keep Durable Object data intact until the cutover has been validated and a rollback path exists.

## Deploy prerequisites

```powershell
npx wrangler r2 bucket list
npx wrangler types
npm test
npm run typecheck
npm run deploy:dry-run
```

The R2 bucket must exist before deployment. Authentication is enabled by default; anonymous identities never receive write scopes. Public room WebSockets require a valid signed room grant.

## Data retention

The R2 object keys are namespaced by opaque Durable Object ID and room revision/version. Do not delete legacy Durable Object rows until R2 object existence, byte length, retrieval and version restore have been verified for every migrated record.
