# 190 — Production Hardening, Security Assurance and Release Gates

**Status:** Engineering remediation plan and review record  
**Scope:** UgaDocs Hub, document engine, collaboration relay, self-hosted deployment and GitHub Actions  
**Prepared:** 23 November 2026

## 1. Purpose and release position

UgaDocs has a substantial Rust document engine, browser editor, collaboration relay, SDK surfaces and self-hosting design. Those foundations should be preserved. The remaining production risk is concentrated in the Hub control plane, authorization boundaries, remote document ingestion, operational persistence and release verification.

A production claim must be supported by code, tests and deployment evidence. A feature flag, configuration field, architecture diagram or HTTP 200 response is not proof that a control works.

The security-hardening branch `security/production-hardening-nov-2026` is intended for review. Its changes are not considered merged or release-certified until the branch checks pass, the pull request is reviewed and the changes are merged.

## 2. Security changes proposed on the hardening branch

| Area | Proposed change | Regression evidence required |
|---|---|---|
| Collaboration authorization | Check effective document-owner role before minting owner room grants; propagate store errors | Unrelated signed-in user attempting to name another room receives 403 |
| Room lifecycle | Do not create arbitrary rooms as a side effect of access attempts | Unknown room IDs remain 404 until created by the host |
| Remote document import | Restrict remote import to verified Google document IDs/URLs, HTTPS allowlisted hosts and validated redirects | Reject file URLs, local/private/link-local targets, attacker-controlled domains and unapproved redirects |
| DNS rebinding | Resolve and validate the destination once, then pin the HTTP client's resolver to those validated addresses | Unit tests for private/special ranges and resolver host/port policy |
| Remote response limits | Bound redirects, connection/read/write timeouts and response bytes; require DOCX/ZIP signature | Oversized and malformed provider responses are rejected |
| Sharing defaults | New and imported documents are private unless the owner explicitly selects a public link role | Omitted sharing role returns restricted |
| Password storage | Versioned PBKDF2-HMAC-SHA256 with a 600,000-iteration production policy; verify legacy hashes and upgrade on successful login | Correct-password, wrong-password, hash-version and migration tests |
| Randomness | Use the OS CSPRNG for salts, identifiers and session material; fail closed on entropy failure | Platform builds and crypto unit tests |
| Account suspension | Deny new logins and authenticated requests for suspended accounts; revoke active sessions | Existing-session and fresh-login denial tests |
| Administrator recovery | Remove startup re-promotion of fixed email identities; require an explicit active recovery account if no administrator remains | Startup/recovery tests and operator runbook |
| Session transport | Stop accepting session tokens from query parameters; issue Secure, HttpOnly, SameSite host-prefixed cookies | Query-token rejection and cookie-header assertions |
| Deployment secrets | Require explicit MinIO credentials in the Uganda sovereign Compose profile | Compose config validation with and without required variables |

## 3. Known gaps that remain release blockers or deployment prerequisites

The hardening branch is not a complete production certification. The following work remains necessary:

1. **Hub persistence:** `hub-state.json` is still the metadata source of truth. Atomic file replacement is not a transactional multi-record database. There is no general schema migration framework, transactional isolation between multiple Hub processes or database-backed tenant boundary.
2. **Tenant isolation:** organization identity must become a first-class key on users, workspaces, documents, invitations, storage objects and audit events. Every lookup and mutation needs tenant-scoped authorization tests.
3. **Audit integrity:** the local audit records are not independently tamper-proof. Production deployments handling regulated or sensitive records should export events to a separately administered append-only/WORM store and verify retention.
4. **Identity assurance:** email verification, administrator MFA/WebAuthn, secure password reset, sign-out-all-devices, authentication rate limiting and explicit CSRF/origin validation for cookie-authenticated mutations need implementation and tests. The same-origin Hub client defaults to the HttpOnly cookie and does not persist its bearer token; hosts that explicitly inject a Storage implementation for cross-origin bearer integrations remain responsible for protecting that token from XSS and for its lifecycle. Prefer cookie-backed same-origin access where possible.
5. **Network location:** the built-in address table is not a complete global GeoIP source. Trusted edge headers must only be accepted from explicitly configured proxy CIDRs. Country restrictions should fail closed when the location is unknown, and should not be represented as VPN/Tor detection.
6. **Watermarking:** configuration metadata is not proof that watermarks are rendered into every screen, download and export. Test each path before describing it as enforced.
7. **External providers:** real MinIO/Ceph and TLS SMTP integration tests, provider failure tests, timeouts, retries and secret rotation remain required.
8. **Disaster recovery:** a successful backup or S3 probe is not a recovery drill. Restore into a clean environment, validate every document checksum, ACL, version and room journal, and record measured RPO/RTO.
9. **Operational deployment:** the Uganda topology is a target design. Repository contents do not prove that a named data centre, inter-site link, private peering arrangement or DR site is contracted or operational.
10. **Release management:** the project needs a versioned release train, signed artifacts, SBOMs, migration notes, a rollback path and an independently verified deployment.

## 4. Recommended Hub persistence migration

Do not replace the collaboration relay or document model as part of the Hub database migration. Retain the append-only room journals and define a separate persistence boundary for Hub metadata.

### 4.1 Target architecture

- SQLite may serve small, single-node self-hosted instances where one Hub process owns the database.
- PostgreSQL should be the reference backend for multi-user, multi-organization and high-availability deployments.
- The Hub should depend on a repository/service abstraction rather than serializing a single global state object.
- Use schema migrations, explicit foreign keys, unique constraints, transaction boundaries and tenant-scoped queries.
- Store document bytes, snapshots and backup archives in an S3-compatible object service; keep object IDs, hashes, sizes, ownership and lifecycle metadata in the database.
- Store only secret references or ciphertext in database rows. Encryption keys must be administered outside the application database.
- Use a transactional outbox for audit, notification and room-checkpoint events so a committed business mutation cannot silently lose its corresponding operational event.

### 4.2 Suggested migration sequence

1. Write a versioned schema and a source-to-target migration specification for every persisted Hub entity.
2. Introduce a repository interface around the current store without changing HTTP or browser contracts.
3. Implement and test the SQLite backend for one-process deployments.
4. Implement PostgreSQL transactions and tenant-boundary tests.
5. Build a one-way importer for existing `hub-state.json` files. Compare counts and hashes before allowing cutover.
6. Run a read-only shadow comparison against representative existing data.
7. Cut over one test environment, then run restore, concurrency, crash-recovery and multi-tenant isolation drills.
8. Retain a signed, encrypted pre-migration backup and tested rollback procedure until the migration is accepted.

Do not dual-write two independent sources of truth indefinitely. A migration must define a single authoritative writer at every stage.

## 5. CI and release assurance

The existing CI design has useful breadth: formatting, Clippy, workspace and doc tests, WASM, browser shards, SDK packages, platform checks, dependency policy, fuzz builds and repository policy. Keep those gates.

On 22 November 2026, the observed main CI and Pages runs reported broad job failures. A rerun produced job records with no step list or downloadable logs. This does not identify the source-code failure; the Actions execution environment must first produce normal runner logs.

### 5.1 Actions execution diagnosis

Repository and organization administrators should verify:

- GitHub Actions is enabled for the organization and repository.
- The organization permits the actions used by the workflows.
- Runner groups and repository access are correctly configured.
- GitHub Actions minutes, budget limits and payment restrictions do not prevent jobs starting.
- Required checks and branch protection are not configured to require stale or renamed jobs.

When job setup logs become available, diagnose the first failing setup step before touching application source.

### 5.2 Required release pipeline

1. Validate the pull request with the complete required checks.
2. Build a versioned release candidate once.
3. Publish immutable Docker images, Rust binaries, WASM bundles and npm packages using the tested artifact digests.
4. Generate an SBOM, checksums and signed provenance.
5. Deploy the same immutable artifact to staging.
6. Run health checks, registration/login, authorization, collaboration, storage and email smoke tests.
7. Restore a backup into an isolated environment and record RPO/RTO.
8. Promote the same artifact digest to production with a tested rollback path.

## 6. Product and deployment claims

Product documentation should distinguish:

- implemented and tested in code;
- implemented but not independently verified;
- supported through operator configuration;
- proposed infrastructure requiring contracts or external provisioning;
- planned or not yet implemented.

Do not describe the local audit file as WORM, header heuristics as VPN detection, a bundled CIDR table as complete national geolocation, or a deployment diagram as an active government data-centre installation.

## 7. Acceptance criteria for production readiness

A production candidate is not ready until all of the following are evidenced:

- The security regression tests pass on supported platforms.
- The complete Rust workspace, docs, WASM and browser suites pass on clean runners.
- Strict Clippy and dependency policy are green.
- Owner, editor, viewer, anonymous and cross-tenant authorization tests pass.
- Remote import rejects private, link-local, loopback and unapproved redirect destinations.
- Suspended accounts lose all active access.
- Production administrator bootstrap has no published credentials or silent privilege restoration.
- Real object-storage and TLS email integration tests pass.
- A destructive backup/restore drill verifies content, versions, journals and permissions.
- Versioned, signed artifacts and rollback instructions exist.
- The selected hosting facilities and data-location claims are supported by operational evidence.

Until then, describe UgaDocs as a serious pre-release document engine and self-hostable platform under security hardening, not as a certified or production-proven sovereign government document service.
