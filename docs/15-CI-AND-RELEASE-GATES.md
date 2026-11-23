# CI and Release Gates

**Status:** Accepted for Phase 0
**CI provider:** GitHub Actions
**Development toolchain:** Rust 1.96.0
**MSRV:** Rust 1.88.0
**Last updated:** 2026-10-26

## Purpose

CI is part of the product architecture. The runtime must be built with automated checks for correctness, compatibility, security, performance, and public API stability.

## Initial CI Goals

Before implementation is considered serious, CI should support:

- formatting;
- linting;
- unit tests;
- documentation checks;
- dependency audit;
- license checks;
- platform matrix build;
- WASM build;
- fixture/corpus test hooks;
- benchmark hooks;
- fuzz target hooks.

## Pull Request Contract

Every pull request and push to `main` runs required checks with stable job names:

- `format`;
- `lint`;
- `test`;
- `benchmark-smoke`;
- `fuzz-build`;
- `docs`;
- `wasm`;
- `platform`;
- `dependency-policy`;
- `repository-policy`.

The unit-test gate also checks documentation links and the tracker: relative
links in `docs/`, queue order and counts, unique IDs across `109` and
`tracker/completed.md`, and byte-for-byte freshness of the generated pending
and in-progress views. A status change in
`109` requires `node webapp/tools/build-tracker-views.mjs` in the same change.

Scheduled CI adds dependency advisories and a bounded seeded DOCX package fuzz
campaign. Pull-request CI builds the format-neutral ZIP, DOCX, and ODT package
fuzz targets; seeded ODT campaigns become required when the rights-reviewed ODT
corpus lands in MFIO-007.

The ODT semantic-import gate additionally requires namespace/prefix and
attribute-order invariance, strict version/document-kind checks, DTD and active
content refusal, bounded XML/text/paragraph/inline/list/table/note/report resources,
cooperative cancellation, normalized-model validation, and explicit findings
for every deferred construct family. Synthetic fixtures additionally lock table
block order, bounded repetition and nesting, empty-cell normalization, and
strict horizontal/vertical covered-cell topology. The independently locked
`odt_content` fuzz target compiles in pull-request CI. Rights-reviewed ODF
fixtures remain a Slice D completion requirement.

Synthetic note fixtures additionally require typed footnote/endnote reference
resolution, recursive note-body block placement (including notes referenced
from table cells), deterministic identity, custom-citation loss reporting, and
atomic rejection of nested, duplicate, malformed, or over-limit notes.

The matching ODT semantic-export gate requires deterministic recursive table
XML, independent row/cell/column bounds, model → ODT → model equality, byte-stable
re-export for the supported geometry, and explicit visible fallback for merge
topology that cannot be represented safely.

Note export additionally requires canonical footnote/endnote containers,
independent occurrence bounds, recursive note-body fixed points, unique IDs for
reused definitions, and explicit findings for shared, nested, or unreferenced
note shapes that do not map one-for-one to ODT's inline note ownership.

Release workflows are separate and receive no write permission during pull
request validation.

Workflow permissions default to read-only. Third-party actions are pinned to a
full commit SHA and annotated with the corresponding release. Dependabot keeps
action and Cargo updates reviewable.

Rust dependencies use the committed `Cargo.lock`, even for this library
workspace, so CI and security review operate on a reproducible graph.
The workspace and fuzz lockfiles both pin patched `zip` 9.0.5 after the
October 2026 extraction advisories. The runtime reads package entries through
its bounded package reader and does not invoke `zip` extraction APIs; both
lockfiles still pass separate RustSec checks without advisory exclusions.
The four browser smoke shards have a 45-minute job limit. Shard 1 of PR #838
passed 377 of its 387 tests before the former 30-minute limit cancelled it;
the longer limit lets the remaining tests finish while keeping a hard bound.
Repository policy also verifies every committed fixture against the SHA-256
record in `fixtures/manifest.json`.

## Rust Toolchain Policy

Every pull request continuously checks both supported compiler boundaries:

- Rust 1.96.0 runs formatting, strict Clippy, tests, documentation, WASM,
  benchmark smoke, repository policy, and dependency policy;
- Rust 1.88.0 runs a locked workspace check with all targets and features.

The development toolchain catches current compiler and tooling behavior. The
MSRV job prevents syntax, manifest, or dependency changes from silently raising
the minimum compiler version. A change is not mergeable if either boundary
fails.

The MSRV may be raised only through an accepted ADR, updated support matrix,
release note, and green replacement CI job.

## Target Matrix

| Target | Required |
| --- | --- |
| macOS | Yes |
| Windows | Yes |
| Linux | Yes |
| `wasm32-unknown-unknown` | Yes |
| Headless CLI/service | Yes |
| Rust 1.96.0 development toolchain | Yes |
| Rust 1.88.0 MSRV | Yes |

## Rust Gates

The core compiler checks are:

```sh
cargo +1.96.0 fmt --all -- --check
cargo +1.96.0 clippy --workspace --all-targets --all-features --locked -- -D warnings
cargo +1.96.0 test --workspace --all-features --locked
cargo +1.96.0 test --doc --workspace --all-features --locked
cargo +1.96.0 check --workspace --all-features --locked --target wasm32-unknown-unknown
cargo +1.88.0 check --workspace --all-targets --all-features --locked
```

The deterministic visual-containment gate is part of the workspace test run and
can be invoked directly with:

```sh
cargo +1.96.0 test -p casual-doc-render --test visual_containment --locked
```

It imports the repository-generated `visual-containment.docx`, paginates twice
for field-for-field determinism, validates drop-cap, cross-paragraph float, and
split-table collision invariants, then renders all five pages at 96 DPI through
the pinned bundled Roboto faces. The committed manifest records the physical
page size, renderer, font set, scale, page count, and raw RGBA FNV-1a hash.
System fonts and web-fetched host fonts are deliberately excluded from this
baseline.

Additional gates should be added as capabilities appear:

- structure-aware XML and relationship fuzzing;
- snapshot serialization tests;
- DOCX corpus import tests;
- per-format detection, ambiguity, and explicit-selection tests;
- per-format parser limits, corpus import, semantic reopen, and preservation tests;
- cross-format export compatibility reports proving that target-inexpressible
  source data is never dropped silently;
- schema/profile validation for every emitted standardized package format;
- round-trip tests;
- visual layout snapshot tests;
- benchmark regression checks;
- public API diff checks;
- schema migration tests.

### Pending comments and suggestions gates

The completeness audit in doc 81 found that the current review tests cover the
happy-path browser workflow but are not sufficient for a production-complete
tracked-change claim. The following gates are required before comments and
suggestions can graduate from a partial capability:

- validate all exported tracked-change attributes against the WordprocessingML
  schema; authored inline revision `w:id` lexical form already has a numeric
  regression gate;
- open and save editor-authored comments and revisions through at least Word
  and LibreOffice compatibility oracles, then verify semantic fixed points;
- exercise insertion, deletion, replacement, formatting, move, comment-thread,
  and decision Undo through export/reopen tests;
- run a mixed-revision editing matrix across normal text, pending revisions,
  hyperlinks, inline content controls, paragraph boundaries, lists, and tables;
- verify Original, Final, and markup projections consistently across layout,
  hit-testing, copy, search, statistics, outline, and accessibility text;
- enforce the Editing/Suggesting/Viewing command matrix for every public and UI
  mutation entry point;
- benchmark retained sidebar behavior at 100 and 1,000 review items; suggestion
  typing history is already coalesced and bounded, while scale/latency gates
  remain pending;
- run keyboard, focus-retention, screen-reader, high-contrast, narrow-viewport,
  and touch review checks.

These are tracked by P1G-REVIEW-035 through P1G-REVIEW-039. Until those slices
close the gates, CI may prove the implemented baseline but not Word/Google Docs
parity or complete tracked-change support.

### Experimental PDF semantic-reconstruction gates

Doc 131 and proposed ADR-034 describe an experimental future feature, not current
support. No PDF-import dependency, model, or product claim may land until PDFR-000
accepts the architecture and assigns owners to these future gates:

- strict versioned `PdfEvidenceV1` decoding with boundary, far-over-limit,
  cancellation, and no-partial-session tests;
- evidence-replay determinism that produces identical normalized models and
  compatibility reports without invoking a parser or OCR runtime;
- rights-safe born-digital, scanned, hybrid, multilingual, table, formula, and
  degraded-image corpora, plus malformed/encrypted/active-content/oversized hostile
  PDFs;
- native-text precedence and native/OCR conflict tests proving that OCR cannot
  silently replace valid PDF text;
- semantic `PDF -> model -> DOCX -> model`, edit-save-reopen, and model-validation
  gates for the declared supported surface;
- visual comparison against source page rasters, reported separately from semantic
  and editability results;
- Worker isolation, bounded cancellation latency, peak JS/WASM/GPU memory, and
  main-thread long-task budgets;
- an offline cached import and a network-interception proof that no document byte,
  raster, extracted text, OCR token, or reconstructed content leaves the browser;
- immutable parser/runtime/model artifact hashes, dependency/licence review, and
  browser operator-coverage tests;
- exact capability discovery and honest failure on devices that lack a required
  local profile; no cloud fallback;
- CPU/WASM cross-browser coverage for every browser claimed by the baseline profile,
  with separate named-device gates for any WebGPU profile;
- fuzz targets for evidence decoding and Rust reconstruction, and hostile-PDF browser
  tests around the selected native provider.

Until those gates exist and pass, CI proves only the implemented export-only PDF
capability in doc 98.

### Experimental document-assistance, semantic-search, and MCP gates

Doc 132 and proposed ADR-035 describe an experimental future feature, not current
support. No model/runtime dependency, MCP package, hosted provider, or product claim
may land until DAI-0 accepts the architecture and assigns owners to these future
gates:

- scenario-contract tests for selection, section, table, story, and whole-document
  scopes, including empty, ambiguous, protected, and unsupported scopes;
- proposal validation proving base-revision checks, stale-result refusal, explicit
  preview/accept/reject, one-transaction commit, one-step undo, and save/reopen
  preservation for every mutable recipe;
- prompt-injection and untrusted-content tests proving document text, comments,
  fields, hyperlinks, retrieved chunks, and provider output cannot grant tools,
  broaden scope, bypass host policy, or commit mutations;
- incremental semantic-index tests for transaction invalidation, deleted or moved
  anchors, event-journal gaps, full-rebuild recovery, deterministic chunk identities,
  and no influence on serialized document bytes;
- rights-safe multilingual retrieval and summarization corpora with named relevance,
  grounding/citation, faithfulness, structure-preservation, and abstention thresholds;
- Worker-isolation, cancellation, main-thread long-task, peak JS/WASM/GPU memory,
  model-load, query-latency, and million-paragraph incremental-update budgets;
- offline and network-interception proofs for every profile advertised as local-only,
  with no silent cloud fallback and explicit handling of unavailable WebGPU/WASM
  capabilities;
- model/runtime artifact hashes, licence/provenance review, cache-integrity tests,
  cross-browser operator coverage, and deterministic provider/profile discovery;
- MCP protocol/conformance, schema-version, capability-discovery, authorization,
  audit/redaction, rate/size-limit, cancellation, and approval-boundary tests for each
  supported transport and topology;
- browser-companion tests, if that topology is accepted, proving explicit user
  pairing, origin/session binding, least privilege, expiry/revocation, and no ambient
  access to unrelated tabs or documents.

Until these gates exist and pass, CI makes no document-assistance, semantic-search,
summarization, embedded-model, or MCP support claim.

### Durable version-history, restore, and diff gates

Docs 139–140 define the full phased behavior. Local H1/H2 history and restore are
implemented and reachable; H3 structural diff, H4 unified commits/attribution, and H5
collaboration integration are not. Before those remaining claims may graduate, CI must
include:

- version/checkpoint/commit schema compatibility, bounded decoding, unknown-version
  refusal, and deterministic metadata grouping tests;
- fidelity-complete checkpoint corpora across DOCX, ODT, RTF, TXT, and normalized JSON,
  including media, source envelopes, unknown safe parts, comments/revisions, drawings,
  tables, notes, fields, headers/footers, and metadata;
- checkpoint -> restore -> save -> reopen semantic and preservation fixed points, proving
  that normalized JSON is never used alone when it would lose resources;
- injected failure before and after every restore state-machine transition, proving the
  visible head is always either the complete old state or complete restored state;
- restore-as-new-commit, retained later history, idempotent retry, stale-head refusal,
  in-session one-step Undo, and after-reload reversibility tests;
- golden structure-aware diffs for every declared construct family, stable-ID and
  independently imported alignment, deterministic ordering, exact navigation anchors,
  and explicit `not_compared`/ambiguous/missing-resource findings;
- author/origin attribution tests and an explicit incomplete state when compaction or
  snapshot-only history prevents per-change attribution;
- capability tests for read, name, create, restore, copy, download, delete, and audit at
  the UI, host-contract, SDK, and service boundaries;
- metadata-only panel reads, pagination, cancellation, storage byte limits, quota/eviction
  disclosure, pin-preserving compaction, corruption isolation, and cross-tab collision
  tests;
- offline/network-interception proof for local history and a check that ordinary
  DOCX/ODT export contains no hidden OpenDoc timeline;
- keyboard, screen-reader, high-contrast, locale/time-zone, narrow-viewport, and touch
  journeys for list -> preview -> diff -> restore -> return;
- main-thread long-task, checkpoint, preview-open, restore, replay, diff, peak-memory, and
  storage benchmarks on small, media-heavy, 500-paragraph, 8,000-paragraph, and
  pathological documents;
- crash/reload tests during checkpoint, compaction, version deletion, and restore, plus a
  browser-store schema upgrade from doc 112 without draft loss.

Until the remaining gates pass, support is limited to the local H1/H2 behaviors named
in docs 18 and 140. It does not include structural diff, shared history, collaborative
restore, or durable per-change attribution.

### Real-time collaboration and provider gates

Docs 143–144 define an experimental architecture and execution plan, not current
support. Collaboration may be claimed only after the applicable C0–C8 gates are
blocking and green. Required evidence includes:

- one operation vocabulary and a mechanically enforced one-transaction mutation path;
- versioned operation/protocol golden vectors, bounded decode, negotiation, and
  incompatible-client refusal;
- deterministic simulator coverage for delay, reorder, duplicate, drop, partition,
  reconnect, permission loss, stale bases, compaction, and corrupt checkpoints;
- TP1 property tests, pairwise transform/fuzz coverage, deterministic tombstones, and
  accepted table/review conflict semantics;
- native/WASM replay and state-hash equality for two, five, and the eventual claimed
  participant count;
- provider conformance against both the reference relay and an independent fake;
- authentication, revocation, tenant/document/branch isolation, origin, replay,
  injection, rate/size, pre-auth resource, and malicious-presence tests;
- late join, bounded catch-up, browser kill/reload, offline rebase, duplicate
  submission, provider restart/failover, and recovery-artifact tests;
- permission enforcement at provider, host contract, engine, and chrome layers;
- collaboration-aware comments, suggestions, per-user undo, history, restore, and diff
  race tests;
- Chromium, Firefox, and WebKit multi-context runs plus declared keyboard,
  screen-reader, high-contrast, reduced-motion, touch, and narrow-view journeys;
- named-environment load/soak/chaos reports and the doc 107 B1–B7 budgets;
- a network-interception proof that local-only editing sends nothing and a content
  inspection proof that the default collaboration profile sends operations, not source
  document files.

No CI or support claim may treat lossy presence delivery as evidence that durable
content commits are safe. The detailed ownership and per-phase checkboxes live in doc
144.

## Release Gates

### Preview

- workspace builds;
- basic docs complete;
- design docs current;
- no known critical security issue;
- tracker current.

### Alpha

- feature slice complete;
- relevant tests passing;
- compatibility limitations documented;
- benchmark numbers captured;
- public API marked unstable.

### Beta

- public API reviewed;
- compatibility profile published;
- corpus thresholds met;
- security threat model reviewed;
- schema migration tests passing;
- docs and examples complete.

### Stable

- semantic versioning active;
- no known critical or high data-loss issue;
- conformance report published;
- performance report published;
- release artifacts signed or checksummed;
- changelog and migration notes complete.

## CI Tracker

| Gate | Status | Notes |
| --- | --- | --- |
| Formatting | Implemented | Required Phase 0 workflow gate. |
| Linting | Implemented | Clippy denies warnings for all targets/features. |
| Unit tests | Implemented | Native workspace and doc tests. |
| WASM build | Implemented | Foundation crates compile for `wasm32-unknown-unknown`. |
| Platform/MSRV | Implemented | macOS 15 ARM64, Windows 2025 x64, pinned Rust 1.96, and Rust 1.88 checks run on every PR. |
| Dependency policy | Implemented | Licenses, sources, versions, and RustSec advisories. |
| Fuzzing | Initial package target implemented | Pull requests compile the independently locked target; scheduled security CI runs a bounded seeded campaign. |
| Corpus tests | Package, semantic, round-trip, and generated rendering corpus implemented | Generated package/security/notes/visual fixtures plus real-producer round-trip fixtures run in workspace tests; repository policy rejects missing, unmanifested, or checksum-mismatched DOCX files. |
| Visual regression | Initial deterministic gate implemented | Rights-safe five-page containment DOCX; collision invariants and raw RGBA hash use the bundled Roboto set at a pinned page size and 96 DPI. |
| Benchmarking | Initial harness implemented | Package/model smoke is required; named-environment comparison is manual until a controlled runner is provisioned. |
| Comments and suggestions integrity | Partial | P1G-REVIEW-035 supplies numeric authored inline revision ids, scoped atomic review inverses, coalesced/bounded suggestion history, and fail-closed editor-group decisions. P1G-REVIEW-036 adds one deterministic Final-with-markup byte projection and standard one-copy `w:rPrChange` formatting with structured card deltas and import/export decisions. Doc 81 retains the pending full-schema/consumer, command-matrix, mixed-editing, scale, accessibility, and responsive gates in P1G-REVIEW-037 through P1G-REVIEW-039. |
| Durable version history / restore / diff | Partial | Local H1/H2 checkpoints, timeline/preview, naming/pinning/deletion, retention, and atomic append-only restore are implemented. H3 diff, H4 unified commits/attribution, and H5 collaboration remain gated by docs 139–140. |
| Real-time collaboration / provider | Experimental design only | Not implemented or supported. Docs 143–144 and proposed ADR-033 define the future provider-neutral protocol, OT, relay, UX, history integration, and conformance gates. |
| Hub storage and DR (zero-mock) | Implemented | Backup archives are schema-2 tar files carrying `hub-state.json`, snapshots, journals and versions; restore verifies SHA-256 and refuses legacy metadata-only archives unless explicitly opted in. S3/MinIO uploads are signed (SigV4) and the DR record is written only after both sites accept the object. Guards: `backup_archive_restores_document_bytes_after_disk_loss`, `legacy_metadata_only_restore_requires_explicit_opt_in`, and the S3 sink in `e2e_migration_and_storage_suite.mjs`. |
| Hub dashboard telemetry (zero-mock) | Implemented | `GET /api/admin/metrics` merges persisted store state with `RoomRegistry::live_telemetry`; account rows derive from `list_all_users`; AI audit from persisted `AiAuditRecord`s; audit filters share the export semantics. Guards: `suspending_a_user_revokes_sessions_and_blocks_login`, `audit_filter_reports_only_matching_entries`, and the HTML duplicate-id/reference checks in `e2e_ugadocs_suite.mjs`. |
| Hub perimeter (zero-mock) | Implemented | Country and forwarding headers are honoured only from peers in `trusted_cidrs`; unknown addresses resolve to `ZZ` and fail closed. Guards: `untrusted_peer_cannot_spoof_country`, `unknown_ip_fails_closed_instead_of_defaulting_to_uganda`, `trusted_edge_forwarding_headers_are_not_treated_as_a_proxy`, and `e2e_security_geofence_suite.mjs`. |
| PDF semantic reconstruction | Experimental design only | Not implemented or supported. Doc 131 defines future evidence, privacy, offline, determinism, security, semantic, visual, editability, memory, cancellation, and browser-profile gates. Current PDF CI covers export only. |
| Document assistance / semantic search / MCP | Experimental design only | Not implemented or supported. Doc 132 and proposed ADR-035 define future scenario, proposal, preservation, injection-resistance, semantic-index, retrieval/summarization-quality, privacy/offline, resource, cross-browser, MCP-conformance, authorization, approval, and optional-companion gates. |
| Workflow preflight and runner diagnostics | Implemented | A two-minute `preflight` job resolves the workspace and fuzz locks under `--locked` and gates every other job, so lockfile drift costs about two minutes instead of a full matrix. `runner-health.yml` (manual) proves runner provisioning, step reporting, log storage and artifact upload. Measured budget: 365 billable minutes per full run against a 2,000-minute monthly allowance on the current free plan. |
| Release artifacts | Not started | Define before beta. |

## Zero-mock Hub gates (2026-11-18)

The audit in `audit-notes/zero-mock-verification-2026-11-18.md` showed that four Hub
features reported success without a side effect. These gates make that class of defect a
red build, not a review finding:

- `cargo test -p opendoc-relay backup_archive_restores_document_bytes_after_disk_loss`
  builds an archive, deletes `snapshots/` and `rooms/`, restores, and compares bytes.
- `cargo test -p opendoc-relay legacy_metadata_only_restore_requires_explicit_opt_in`
  keeps a schema-0 archive from being accepted as a content restore.
- `cargo test -p opendoc-relay ai_provider_without_base_url_is_not_silently_local`
  prevents the built-in assistant from being labelled as an upstream provider.
- `cargo test -p opendoc-relay geo::tests` covers header spoofing, trusted edges and
  unknown addresses.
- `node webapp/tests/run_local_hub_tests.mjs` runs the five Hub suites. The migration
  suite now starts two HTTP sinks and fails unless the Hub issues real PUTs to both the
  primary and DR endpoints; the security suite asserts that a partial policy update keeps
  the existing geofence and proxy block.
- SMTP delivery is expected to be covered by a local sink that answers `550` after
  `DATA`: `dispatch_email` must return an error, and the stored email status must be
  `failed: ...`, never `delivered`.

A change that touches `server/src/hub/{store,email,geo,object_store,backup}.rs` or the
Hub E2E suites runs all of the above before merge.

## Runner provisioning and Actions budget (2026-11-23)

Between 2026-11-22T23:02Z and 2026-11-23 the `CI` and `Pages` workflows failed every
job before a single step ran. For all 21 jobs the Jobs API returned `steps: []`,
`runner_name: null` and `logs_url: null`, and a job-log download answered
`BlobNotFound`. Each job carried one check-run annotation:

> The job was not started because recent account payments have failed or your
> spending limit needs to be increased.

`steps: []` is the discriminator. A job that reaches a runner always records at least
`Set up job`, even when it fails immediately; a job that is never provisioned records no
steps and stores no log archive. So this was not a test result and not a workflow-syntax
error, and reading it as "the tests failed" would have been wrong in both directions.

### Measured cause

- `GET /repos/Safe-Spaces-AI/ugadocs/actions/permissions` returns `enabled: true` and
  `allowed_actions: all`: Actions is enabled and no action is restricted.
- All twelve pinned action SHAs resolve against the commits API, so no pin is stale.
- Every workflow file parses, and every job declares a runner label the hosted pool
  provides (`ubuntu-24.04`, `ubuntu-latest`, `macos-15`, `windows-2025`).
- `GET /orgs/Safe-Spaces-AI` returns `plan: free`, and branch protection answers
  "Upgrade to GitHub Pro or make this repository public to enable this feature".
- A private repository on a free plan receives 2,000 included Linux minutes per month,
  with macOS billed at 10x and Windows at 2x. Once those are exhausted, job creation
  fails with the annotation above, which is exactly the observed behaviour.

### Measured cost

Billable minutes for run 42681204220 (21 jobs, 2026-11-09), computed from each job's own
runner label:

| Leg | Billable minutes |
| --- | ---: |
| `platform` (3 legs: macOS ~12 min at 10x, Windows ~36 min at 2x, MSRV 1x) | 205 |
| `browser-smoke` (6 shards) | 92 |
| `fuzz-build` | 22 |
| `sdk-bindings` | 17 |
| `test` | 8 |
| SDK and viewer packages, docs, wasm, lint, benchmark, policy jobs | ~21 |
| **One full run** | **365** |

Median across eight complete runs: 335 billable minutes; maximum 370. The 2,000-minute
allowance therefore funds **about five full runs per month**, while the repository
produced 34 CI runs on 2026-11-22 alone. The matrix is not affordable on the current
plan at the current merge cadence, which is why it exhausted the allowance.

### Changed with this gate

- `Cargo.lock` repaired. The Dependabot merge train updated the manifests for `sha2`
  0.11, `skrifa` 0.46, `hayro` 0.9, `zip` 9.6 and `rten` 0.27 without locking seven new
  transitive packages (`digest`, `hybrid-array`, `const-oid`, `naga`, `naga-types`,
  `glifo`, `vello_cpu`). Every job runs `--locked`, so every job would have failed at
  its first cargo invocation even with runners available.
- `cargo fmt --all -- --check` was failing on `main` in `server/src/bin/opendoc-hub.rs`
  and `server/src/hub/store.rs`. Both are reformatted, so the `format` gate is honest
  again rather than standing-red.
- A new `preflight` job resolves the workspace lock and the fuzz lock under `--locked`;
  every other job declares `needs: preflight`. A lockfile drift now costs about two
  minutes instead of a full matrix. No gate was removed: when it passes, every existing
  job still runs.
- `quick-xml` reverted from 0.42 to 0.41. 0.42 changed element names and attribute values
  from bytes to `str`, which breaks about twenty call sites in `casual-doc-ooxml`,
  `casual-doc-export`, `casual-doc-import` and `casual-doc-odf` that compare names to byte
  literals or decode values. The bump had been merged without a CI verdict; the migration
  is its own change.
- `CI` gained `workflow_dispatch`, so `main` can be re-verified after an infrastructure
  fix without an empty commit.
- New `runner-health.yml` probe, manual only, one job, under two minutes. It proves
  runner assignment, step reporting, log storage and artifact upload in one dispatch,
  and it is the acceptance test below.

### Owner actions

These cannot be done from the repository:

1. **Restore Actions capacity.** Organization settings, Billing and plans, set an
   Actions spending limit above zero or add minutes. Until then every workflow fails at
   job creation, whatever the workflow says.
2. **Choose the structural fix**, because 365 minutes per run cannot fit a 2,000-minute
   allowance at this cadence:
   - make the repository public: standard runners are free for public repositories and
     branch protection becomes available; or
   - keep it private and fund the matrix; or
   - tier the matrix so `platform`, `browser-smoke`, `fuzz-build` and `sdk-bindings` run
     on `main` and nightly rather than on every pull request. Tiering is a deliberate
     gate change and needs an ADR.

### Acceptance

Dispatch **Runner health** and require a green `runner-probe` with visible steps and a
downloadable `runner-health-probe` artifact. Only after that is a failing `CI` job a real
result rather than an unprovisioned one.

## Failure Policy

- `main` must not knowingly remain red;
- flaky tests are bugs and cannot be solved by unconditional retry;
- platform-only failures receive a reproducer or explicit blocked tracker item;
- a security advisory is evaluated before dependency update automation is
  merged;
- checks may be temporarily relaxed only through a documented, time-bounded ADR.

## Collaboration Share and recovery (ADR-067)

Workspace tests include 24 seeded three-client convergence schedules through the real
relay. Browser shards build `opendoc-relay` for `collaboration.spec.mjs`, which starts
and stops its own optional Share host and checks seed loading, late-join replay, remote
editing, cursor/selection geometry, checkpoints and departure cleanup. Native WASM
facade guards verify safe pending-text replay, uncertain-work backups and atomic invalid
snapshot refusal. New collaboration strings use English fallback until translation review.
