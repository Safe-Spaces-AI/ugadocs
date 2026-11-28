# UgaDocs + FileFran: hybrid public-asset integration

## Deployment choice

This deployment uses the cloud topology selected for this release:

- Cloudflare provides DNS, TLS, WAF and Tunnel ingress for `ugadocs.dev`.
- The UgaDocs Rust Hub remains on a persistent cloud VM/container host with its named data volume. It is not deployed as a stateless Cloudflare Worker.
- FileFran remains its own Node.js service on a persistent cloud runtime. Its SQLite database must use a persistent volume and its binary objects must use an S3-compatible object store.
- Cloudflare is the public edge, not the document database or binary object store.

This is a cloud-hosted deployment choice, not an assertion that documents are stored in Uganda. Confirm the cloud provider's region, backups, subprocessors and data-processing terms before placing regulated or confidential records there.

## Hybrid storage boundary

UgaDocs remains authoritative for:

- user and workspace identities;
- document metadata and document ACLs;
- document bodies, revisions, room journals and recovery backups;
- sharing policy, audit events and retention decisions.

FileFran is an optional delivery/optimization service for explicitly public assets only, such as published logos, thumbnails and public website media. It is not the storage authority for private UgaDocs documents.

The first integration phase must not send private DOCX/PDF files, working drafts, comments, version snapshots, collaboration journals, exports or user uploads to FileFran. Those remain in the UgaDocs storage path.

## Required server-side integration contract

A future publish action must be implemented as a Hub-side authenticated route, never as a browser-to-FileFran call:

1. Authenticate the UgaDocs session and resolve the document/asset ACL in the Hub.
2. Require an explicit owner/admin action to publish. A public document flag or public share link alone must not silently publish a binary to FileFran.
3. Accept only bounded, allow-listed public asset types. Reject private or classified documents and reject arbitrary remote URLs.
4. Read the asset bytes from the Hub's authorized storage path and send them server-to-server to FileFran using a dedicated, least-privilege FileFran API key.
5. Keep that key in the Hub runtime secret store. Never return it to JavaScript, HTML, source maps, logs, browser storage or Git.
6. Record the FileFran asset ID, owner, source document, content hash, publication actor and timestamp in Hub audit metadata.
7. Return only the public delivery URL and FileFran asset ID to the browser.
8. On unpublish, remove public album membership or delete the FileFran object and verify the public URL no longer serves the object. A cache purge or bounded cache lifetime is required for revocation.
9. Keep the Hub source copy authoritative so a FileFran outage never prevents opening or editing a private UgaDocs document.

## FileFran access model

FileFran's delivery endpoint now has the following intended access rules:

- An owner or administrator may retrieve their file.
- An anonymous visitor may retrieve a file only when it is explicitly associated with a public album.
- A private file may be delivered to an unauthenticated recipient only through a valid, expiring signed URL.
- A bare file ID is not an access credential.
- Public album responses use bounded caching because public visibility can be revoked. Private and signed responses use `Cache-Control: private, no-store`.

The FileFran API key must be a dedicated service identity, not a human superadmin's browser key. It should be limited to the upload/publication operations required by UgaDocs and rotated independently.

## Cloud operations and secrets

Keep these secrets only in the cloud runtime secret manager:

- FileFran service API key;
- UgaDocs session/signing secrets;
- S3-compatible object-store credentials;
- database encryption/backup credentials;
- Cloudflare Tunnel token.

Do not put secret values in this repository, GitHub Actions logs, deployment manifests, issue comments or frontend environment variables. GitHub Actions should use OIDC where the cloud provider supports it; avoid long-lived cloud keys in repository secrets.

FileFran production must use a persistent SQLite volume and S3-compatible object storage. Local file fallback is disabled in production. Back up the SQLite database using a WAL-consistent backup procedure and independently verify that referenced object keys exist in the bucket.

## Acceptance tests before enabling publishing

The Hub-side adapter is not considered production-ready until these tests pass:

- unauthenticated publish request returns 401;
- non-owner/non-admin publish request returns 403;
- a private document cannot be published by guessing its ID;
- oversized, unsupported and malformed files are rejected before upload;
- the FileFran key is absent from all browser responses and built assets;
- failed FileFran upload leaves the UgaDocs source document unchanged;
- retries are idempotent and do not create duplicate public assets;
- unpublish revokes public delivery and records an audit event;
- FileFran outage does not affect private document open/edit/save;
- public delivery works from the configured domain and private delivery remains denied without a signed URL.

## Current implementation boundary

The FileFran repository contains the API and the changes described in this release's security pull request. The current UgaDocs Hub does not yet expose a FileFran publish route or a server-side FileFran client. Therefore the integration remains deliberately disabled until that Hub adapter, its ACL checks, persistence and tests are implemented. Do not add a FileFran API key to UgaDocs deployment secrets or enable publishing before that code exists.

This explicit boundary prevents a misleading half-integration from exposing private documents. It also gives the next implementation change a testable contract without changing existing UgaDocs document storage or collaboration behaviour.
