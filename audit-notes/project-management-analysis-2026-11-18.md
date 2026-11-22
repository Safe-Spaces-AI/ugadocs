# Project Analysis & Engineering Management Report — Opendoc / Ugadocs

**Date:** 2026-11-18
**Repository:** `D:\opendoc` (working tree, including the zero-mock remediation changes)
**Method:** `git ls-files` inventory, static line/test counts, backlog table parsing, git history, CI workflow parsing, dependency lockfile, and source inspection. Raw numbers are in the tables below; the generating script is `.qa/project_stats.py`.

---

## 1. Executive summary

Opendoc is a large, unusually well-instrumented document-engine project with a single-maintainer delivery risk. The engineering foundations are strong — 30 crates, ~690K authored code lines, 4,272 Rust test attributes, 3,763 JavaScript test calls, 77 ADRs, 153 design documents, and a 14-job PR pipeline. The management layer is weaker than the code: there are **no release tags**, **no named subsystem owners or CODEOWNERS**, **82 backlog rows in progress/partial**, **458 remote branches**, and **98.9 % of commits from one author**.

### Management scorecard

| Dimension | Status | Evidence |
|---|---|---|
| Architecture & code structure | 🟢 Green | 30 crates with separated model/layout/render/edit/IO; one mutation path; 77 ADRs |
| Test volume | 🟢 Green | 4,272 Rust tests; 3,763 JS test calls; 311 Playwright specs; 5 Hub E2E suites |
| Test assurance | 🟡 Amber | No coverage or mutation-score gate was found; volume is not the same as coverage |
| CI breadth | 🟡 Amber | 21 jobs across 5 workflows, but the lint gate has 38 pre-existing Rust 1.96 lints |
| Documentation | 🟡 Amber | 153 design docs and 77 ADRs, but the support matrix itself warns of drift |
| Delivery / release | 🔴 Red | 0 tags, 0 versioned releases, changelog has only “Unreleased”, version `0.0.1` |
| Team resilience | 🔴 Red | 98.9 % of 2,587 commits are one author; no CODEOWNERS; no named subsystem owners yet |
| Backlog hygiene | 🟡 Amber | 260 rows; 82 in progress/partial; no owner or age columns; 458 remote branches |
| Security management | 🟡 Amber | Zero-mock remediation landed; suspension is still not enforced on login/session |
| Operability | 🟢 Green | Admin dashboard, audit trail, backup/restore, storage probe, DR receipts |
| Supply chain | 🟡 Amber | 438 Cargo packages; cargo-deny/audit gates exist; large surface to review |

**The one-sentence management judgement:** the project is technically ahead of its process; it needs release discipline, ownership distribution, and WIP control more than it needs another feature.

---

## 2. What the product is

| Layer | What exists |
|---|---|
| **Engine** | Rust OOXML-first document model, layout, rendering, editing, review, import/export, PDF, OCR, AI seams |
| **Web editor** | Canvas/WASM editor (`webapp/`), 352 source modules, 19 locales, 288 host-contract declarations |
| **Hub** | Self-hosted account/workspace/sharing/audit/storage/AI/email server (`server/`), admin dashboard at `/hub` |
| **SDK / packages** | 3 packages (`opendoc`, `opendoc-embed`, `opendoc-viewer`), plus Rust SDK/FFI crates |
| **Formats** | DOCX, DOTX, ODT, RTF, PDF, HTML, Markdown, plain text, normalized JSON |
| **Deployment** | 3 Dockerfiles, 4 compose files, nginx/Caddy configs |
| **Collaboration** | Optional relay, OT over editor transactions, room roles, shared versions, presence |

---

## 3. Codebase statistics

### 3.1 Size

| Metric | Value |
|---|---:|
| Tracked files | **2,348** |
| Tracked size | **95.5 MB** |
| Total text lines (all tracked text) | 1,556,489 |
| **Authored code lines (approx.)** | **~690K** |
| Rust workspace members | **39** (30 crates + 1 server + 8 tools) |
| Rust source files | **621** |
| Rust code lines | **414K** (crates 386K, server 18K, tools 10.5K) |
| JavaScript/TypeScript files | **977** |
| JS app code | **65K** lines (352 modules in `webapp/src`) |
| JS test code | **85K** lines (561 files) |
| HTML / CSS | 27K / 18K lines |
| Markdown | 67K lines (198 files) |
| Python | 3.1K lines (tooling) |
| YAML / TOML | 3.5K lines |
| Cargo packages resolved | **438** |
| npm runtime dependencies | **0** (Playwright only, dev) |

The headline is not raw size; it is the **test-to-application ratio in JavaScript**: 85K lines of tests against 65K lines of app code (1.3:1), plus 4,272 Rust test attributes. This is a test-heavy codebase.

### 3.2 Where the code lives

| Area | Files | Size | Code lines |
|---|---:|---:|---:|
| `webapp/` | 1,123 | 33.2 MB | 65K app + 85K tests |
| `crates/` | 629 | 31.7 MB | 386K Rust |
| `docs/` | 177 | 19.0 MB | 67K Markdown |
| `server/` | 31 | 0.9 MB | 18K Rust |
| `fixtures/` | 119 | 2.5 MB | corpus |
| `tools/` | 39 | 1.1 MB | 10.5K Rust |
| `packages/` | 57 | 0.5 MB | 5.4K JS/TS |
| `bindings/` | 31 | 0.2 MB | FFI |

### 3.3 Test concentration by crate

| Crate | Rust tests | Rust files |
|---|---:|---:|
| `casual-doc-layout` | 867 | 77 |
| `casual-doc-wasm` | 755 | 62 |
| `casual-doc-import` | 436 | 40 |
| `casual-doc-export` | 292 | 29 |
| `casual-doc-model` | 272 | 32 |
| `casual-doc-edit` | 264 | 15 |
| `casual-doc-io` | 181 | 37 |
| `casual-doc-render` | 171 | 30 |
| `casual-doc-odf` | 165 | 11 |
| `casual-doc-transaction` | 150 | 20 |
| Other 20 crates | 566 | 203 |
| **Crates total** | **4,119** | **556** |
| Server + tools | **153** | **55** |
| **Repository total** | **4,272** | **611** |

### 3.4 Feature surface

- **288 host-contract declarations** (exact commands plus command families) in `webapp/src/host_contract.mjs`.
- **19 locales** under `webapp/locales`.
- **9 registered document formats**.
- **3 Dockerfiles**, **4 compose files** (hub, editor, sovereign Uganda, generic).
- **48 DOCX**, **31 PDF**, **9 ODT** fixtures, plus JSON manifests and hostile PDFs (2.5 MB total).

### 3.5 Artifact weight

| Artifact | Size |
|---|---:|
| Release main WASM (documented in `build.sh`) | 24.3 MB |
| Release PDF WASM with SIMD | 8.6 MB |
| Current local `webapp/pkg` main WASM | 31.4 MB |
| Current local PDF WASM | 61.7 MB |
| OCR models in docs assets | 12.3 MB |

The release numbers are the ones to quote; the local `pkg/` files are a cached/debug-shaped build and are not a product claim.

---

## 4. Quality and test statistics

| Metric | Value |
|---|---:|
| Rust `#[test]` attributes | **4,272** |
| Rust `#[cfg(test)]` modules | **306** |
| Rust public functions | **2,820** |
| JS/TS test files | **561** |
| JS/TS `test()` / `it()` calls | **3,763** |
| Playwright specs | **311** |
| Hub end-to-end suites | **5** (documents, security/geofence, migration/storage, email/alerts, org/support/misuse) |

Interpretation:

- **Strength:** every layer has tests, including layout, import/export, WASM facade, PDF, Hub HTTP, WebSocket, and backup/restore.
- **Weakness:** there is no committed coverage report or threshold in the repository, and no automated mutation score. The project uses “guards red on mutation” prose in many rows, but that is a manual discipline, not a CI metric.
- **Recent verified subset:** 96 `opendoc-relay` tests, 83 affected JS contract tests, and all 5 Hub E2E suites pass on the remediation build. The full workspace suite was not executed in this analysis.

---

## 5. Documentation and decision system

| Artifact | Count |
|---|---:|
| Numbered design docs (`docs/NN-*.md`) | **153** |
| ADRs (`docs/08-ADR-REGISTER.md`) | **77** |
| Tracker files (`docs/tracker/`) | **6** |
| Backlog rows (`docs/109-BACKLOG.md`) | **260** |
| Audit notes | **3** |
| Markdown files | **198** |
| Governance / contribution / security docs | 4 root docs |
| CI workflows | **5** |

The process is explicit and unusually complete:

1. **Design-first** (`docs/11`): problem → research → numbered design note → discussion → ADR if a boundary changes → backlog row → implementation → verification → docs.
2. **Single queue** (`docs/109`): every open item is one row; closed work moves to `docs/tracker/completed.md`; generated pending/in-progress views are checked by `tracker_counts.test.mjs`.
3. **ADR register** (`docs/08`): 77 decisions, from “Rust core” to “AI over open wire formats”.
4. **Support matrix** (`docs/18`): per-construct fidelity and known limits; `fidelity.js` is the machine-checked gradient.
5. **CI gates** (`docs/15`): format, lint, test, docs, wasm, packages, browser, platform, dependency policy, repository policy.

**Management risk:** 153 design docs for 30 crates is roughly 5 docs per crate. That is a strength for a document engine, but it creates a maintenance surface. `docs/18` itself carries a staleness warning and says the per-construct data in `fidelity.js` is the artifact to trust. Documentation freshness needs an owner and a cadence, not just volume.

---

## 6. Delivery and backlog health

### 6.1 Queue composition

| Dimension | Count | Share |
|---|---:|---:|
| Total rows | 260 | 100 % |
| Open | 170 | 65.4 % |
| In progress / partly fixed | **82** | **31.5 %** |
| Closed/fixed still listed | 7 | 2.7 % |
| Other | 1 | 0.4 % |

| Priority | Count | Share |
|---|---:|---:|
| P0 | 5 | 1.9 % |
| P1 | 47 | 18.1 % |
| P2 | 118 | 45.4 % |
| P3 | 77 | 29.6 % |
| Ungraded | 13 | 5.0 % |

| Lane | Count |
|---|---:|
| Audit | 97 |
| Hotfix | 91 |
| Roadmap | 72 |

| Effort | Count |
|---|---:|
| M | 102 |
| L | 73 |
| S | 65 |
| XS | 6 |
| Unset | 14 |

### 6.2 What the numbers say

- **WIP is high.** 82 rows are “in progress” or “partly fixed”, against 170 open. For a single-maintainer project this is the clearest process risk: too many long-running epics, each with a different context.
- **The P0 list is small and real.** Five P0 rows: two editor UX defects (caret in footer, list indent) and the three zero-mock remediation rows (backup content, S3/DR, geofence). That is a healthy P0 count, but the two editor P0s are marked in progress on a branch.
- **Large work dominates.** 73 L rows + 102 M rows = 67 % of the queue. These are not quick fixes; they need decomposition into reviewable slices.
- **The queue has no owner or age columns.** The ten columns are `#`, `Id`, `Lane`, `What`, `Priority`, `Effort`, `Status`, `Source`, `Supersedes`, `Notes`. There is no assignee and no created/updated timestamp, so “who is on this?” and “how old is this P0?” cannot be answered from the queue itself.
- **Closed work leaves the queue.** Only 7 closed rows remain; history is in `docs/tracker/completed.md`. That is a deliberate one-queue design, but it makes throughput reporting depend on parsing prose.

---

## 7. Team and repository health

| Metric | Value |
|---|---:|
| Commits | **2,587** |
| First commit | 2026-07-24 |
| Last commit | 2026-11-16 |
| Repository age | ~115 days |
| Commits in last 90 days | 1,236 (13.7/day) |
| Commits in last 30 days | 145 (4.8/day) |
| Branches (all refs) | **459** (458 remote-tracking names, including the `origin` symbolic ref) |
| Tags | **0** |
| Version | `0.0.1` |
| Changelog sections | 1 (`Unreleased`) |

### Author concentration

| Author | Commits | Share |
|---|---:|---:|
| sachin sarwa (3 identities combined) | 2,558 | **98.9 %** |
| dependabot | 14 | 0.5 % |
| joro-nimo | 13 | 0.5 % |
| others | 2 | 0.1 % |

**Bus factor: 1.** The project has no named subsystem owners in `GOVERNANCE.md` (“will be recorded before the first public preview”) and no `CODEOWNERS` file. With 30 crates, 352 editor modules, a Hub, and 77 ADRs, this is the largest management risk in the repository — larger than any single bug.

**Branch sprawl:** 458 remote branches is not a working set; it is an archive. It makes CI, review, and “what is actually in flight?” harder to answer.

**Release gap:** zero tags and an `Unreleased`-only changelog mean there is no reproducible “version 1” to manage against. The Dockerfiles, release gates, and npm-publish workflow exist, but the release train has not left the station.

---

## 8. CI/CD and dependency posture

| Workflow | Jobs | Purpose |
|---|---:|---|
| `ci.yml` | 14 | format, lint, test, benchmark-smoke, fuzz-build, docs, wasm, viewer-package, sdk-package, sdk-bindings, browser-smoke, platform, dependency-policy, repository-policy |
| `security.yml` | 3 | RustSec, dependency policy, DOCX package fuzz |
| `pages.yml` | 2 | build and deploy site |
| `npm-publish.yml` | 1 | publish packages |
| `oracle-geometry.yml` | 1 | rebless geometry oracle |
| **Total** | **21** | |

What is good:

- The PR pipeline is broader than most projects at this stage: formatting, clippy, tests, docs, WASM, packages, browser smoke, platform, dependency policy, and repository policy.
- Security has a separate scheduled workflow with RustSec and fuzzing.
- Supply-chain policy is enforced with `cargo-deny` and license allowlists.
- The new zero-mock gates add backup content, S3 sinks, geofence spoofing, and AI fallback to the test surface.

What is missing or red:

- **Lint gate is not green on Rust 1.96:** 38 pre-existing lints in untouched code (RM-69). New modules are clean, but the documented `cargo clippy -- -D warnings` gate fails.
- **No release workflow:** no tag-triggered build of Docker images, binaries, or checksums.
- **No coverage gate:** test volume is high, coverage is unknown.
- **No real MinIO/TLS SMTP integration job:** the new tests use local sinks; a deployment smoke test is still needed.
- **No performance budget job:** WASM size is checked, but keystroke latency/open time are not enforced in CI.

---

## 9. Operations and security management

The Hub provides a real admin console at `/hub` (see the previous answer for detail). For engineering management, the relevant operational controls are:

| Control | Current state |
|---|---|
| Admin authentication | Session token + `is_admin` server-side check on every `/api/admin/*` |
| Account monitoring | Per-user storage, AI usage, quota, status, join date; aggregate metrics |
| Suspend account | UI toggle writes `status: "suspended"` — **not enforced by `login`/`authenticate`** |
| Quarantine | Misuse action sets `quarantined`; blocks document downloads |
| Misuse detection | Rapid bulk export, blocked reshare, blocked VPN/proxy |
| Audit | Filterable trail + CSV export |
| Backup | Schema-2 tar with content; SHA-256 verified restore |
| S3/DR | SigV4 PUT/GET/DELETE; backup only marked replicated after both sites accept |
| Storage probe | Write/read/delete on primary and DR |
| Email | STARTTLS/AUTH, 5xx failures recorded |
| Support / orgs | Org onboarding, quotas, tickets, telemetry |

**Security gap to manage now:** suspension is a label, not a control. A suspended user keeps existing sessions and can log in again. Quarantine is enforced only on downloads. This should be a P0/P1 management item even though it was outside the 12 zero-mock findings.

---

## 10. How product engineers should manage this project

### 10.1 Operating model (already defined — enforce it)

| Role | Responsibility | Current gap |
|---|---|---|
| Maintainer | Repository admin, releases, security response, compatibility | Not named publicly |
| Subsystem owner | Design, tests, fixtures, tracker state for an area | No CODEOWNERS, no names |
| Contributor | Design proposal, PR, tests, docs | Process documented |
| Product/engineering lead | Queue order, WIP, release readiness | No explicit owner of the queue |

Add a `CODEOWNERS` mapping for the 30 crates, `webapp/src` domains, `server/`, `docs/`, and CI. Even with one active maintainer, named ownership makes review routing and succession explicit.

### 10.2 The weekly management cockpit

Track these ten numbers every week; they are cheap to produce and hard to fake:

| Metric | Target / signal | Source |
|---|---|---|
| Open rows | Flat or falling | `docs/109` |
| WIP rows | ≤ 15 % of queue (currently 31.5 %) | `docs/109` |
| P0 count and age | 0 unowned; age < 7 days | `docs/109` + dates in Source |
| Rows closed this week | ≥ rows opened | tracker views |
| CI pass rate | ≥ 95 %, no flaky retries | GitHub Actions |
| Lint warnings | 0 | `cargo clippy` |
| Coverage | Baseline + no regression | to be added |
| Branches | ≤ 20 active; delete merged | `git branch -r` |
| Release cadence | ≥ monthly tag | `git tag` |
| Security drills | Backup restore + storage probe monthly | Hub admin |

A committed `tools/project-stats.py` (the script used for this report) can regenerate the inventory, backlog, and branch numbers in seconds.

### 10.3 Queue mechanics

1. **Pick the lowest `#` you can start**, per `docs/109`'s own rule.
2. **One row per deliverable**, not one row per epic. The 73 L rows need child rows with acceptance gates.
3. **Add owner and “last reviewed” fields** (or a sibling table) so P0 age and ownership are visible.
4. **Cap WIP per lane**: e.g. 5 Audit, 5 Hotfix, 5 Roadmap. Move the rest to “next”.
5. **Close or explicitly defer** the 82 partial rows in a monthly review; “partly fixed” without a next action is not a status.
6. **Regenerate tracker views** after every queue change:
   `node webapp/tools/build-tracker-views.mjs`

### 10.4 Release train

The repository has release gates but no releases. A minimal train:

1. Cut `v0.1.0` from `main` only when `docs/15` gates pass.
2. Build and publish: Docker images (`hub`, `editor`, `relay`), WASM artifacts with checksums, npm packages, changelog entry, migration notes.
3. Tag the commit; attach the SBOM and test report.
4. Run a post-release drill: restore a schema-2 backup, probe primary + DR, send a test email through a real TLS relay.
5. Repeat monthly, even if the only change is dependency/security updates.

Without tags, “production-grade” is a claim about code, not a verifiable product state.

### 10.5 30 / 60 / 90-day management plan

**First 30 days — control**
- Name subsystem owners and add `CODEOWNERS`.
- Fix the lint baseline (RM-69) and make the documented gate green.
- Enforce suspension/quarantine in `login`, `authenticate`, and mutation paths; add regression tests.
- Prune merged branches; freeze new branches without a queue row.
- Add coverage measurement (baseline only, no threshold yet).

**60 days — release**
- Cut and publish `v0.1.0` with reproducible artifacts.
- Add a release workflow and a post-release restore/probe drill.
- Add a real MinIO + TLS SMTP integration job (not just sinks).
- Convert the top 10 L rows into child rows with owners and acceptance gates.

**90 days — flow**
- Reduce WIP from 31.5 % to ≤ 15 %.
- Publish a weekly management report from the stats script.
- Add a performance budget gate (WASM size, open time, keystroke latency).
- Review the 438-package dependency surface and the top 10 security-sensitive crates.

---

### 10.6 Local gate commands (the PR contract, locally)

```bash
# Rust gates
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
cargo test --workspace --all-features --locked
cargo test --doc --workspace --all-features --locked
cargo check --workspace --all-features --locked --target wasm32-unknown-unknown
RUSTDOCFLAGS="-D warnings" cargo doc --workspace --all-features --no-deps --locked
cargo deny --locked check
cargo audit --deny warnings

# Web / Hub gates
node webapp/tests/run_local_hub_tests.mjs       # 5 Hub E2E suites, real sinks
npm --prefix webapp run test:unit               # node --test webapp/tests/*.test.mjs
npm --prefix webapp run test:e2e                # Playwright specs

# Queue views after editing docs/109
node webapp/tools/build-tracker-views.mjs

# Repeatable inventory for the weekly cockpit
python .qa/project_stats.py                    # analysis snapshot; promote to tools/ before relying on it
```

The `docs/15` contract maps these to the 14 `ci.yml` jobs. A change that touches
the Hub runs the Hub suites as well; a change that touches a crate runs the
workspace tests and the WASM check.

## 11. Risk register (management view)

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Single-maintainer bus factor | High | Critical | CODEOWNERS, pairing, documented runbooks, succession plan |
| No release/tag to roll back to | High | High | Monthly release train, immutable artifacts |
| WIP overload / context switching | High | High | WIP caps, child rows, monthly partial-row review |
| Lint gate red | Certain | Medium | RM-69 mechanical cleanup before next release |
| Suspension not enforced | Certain | High | Auth-path status check + session revocation |
| No coverage metric | High | Medium | Add llvm-cov/c8 baseline, no-regression gate |
| Docs drift | Medium | Medium | Owner per design doc, last-reviewed dates, generated matrices |
| 438 Cargo dependencies | Medium | Medium | cargo-deny/audit cadence, upgrade budget, SBOM |
| Real DR untested outside sinks | Medium | High | MinIO/DR integration job, quarterly restore drill |
| 458 stale branches | Certain | Low/Medium | Branch policy, delete-on-merge, archive tags |

---

## 12. Method and caveats

- Counts are **static**: `#[test]` attributes, `test()` calls, and file/line counts include feature-gated and ignored tests. They are not a claim that every test runs or passes.
- Line counts are approximate: blank lines and `//`/`/*` comments are excluded; Rust test code is inline and therefore included in the Rust total.
- The “authored code” figure excludes generated dictionaries, `webapp/generated`, `Cargo.lock`, OCR `.onnx` models, and binary assets.
- Git author identities were merged by name/email for the 98.9 % figure; the same person appears under three identities.
- PR cycle time, review latency, and issue throughput are **not** computed because no GitHub API/PR history is available locally.
- The working tree includes the uncommitted zero-mock remediation (6 new backlog rows), so backlog counts are 260 rather than the 254 at `HEAD`.
- Source of the raw numbers: `.qa/project_stats.json`, generated by `.qa/project_stats.py` on 2026-11-18.

---

## 13. Bottom line

This is not an early prototype. It is a serious, deeply tested document engine with a real Hub, a real editor, real SDK surfaces, and an explicit decision record. Its engineering problem is no longer “can it be built?” — it is **“can it be operated, released, and handed over?”**

The three management moves that matter most:

1. **Make ownership explicit** — CODEOWNERS and named subsystem owners.
2. **Start releasing** — tags, artifacts, changelog, drills; a release cadence turns quality gates into a product.
3. **Cut WIP** — 82 partial rows and 458 branches are the backlog telling you it is overloaded.

Do those three and the existing code quality, test volume, and documentation become an asset instead of a hidden liability.
