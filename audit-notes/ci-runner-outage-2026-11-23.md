# CI runner outage — investigation, 2026-11-23

**Scope:** `Safe-Spaces-AI/ugadocs`, workflows `CI`, `Deploy developer site and WASM editor
(Pages)`, and the Dependabot pull requests, 2026-11-22 to 2026-11-23.

**Conclusion in one line:** no runner was ever provisioned. The jobs failed at creation
because the organization's Actions allowance is exhausted on a free plan, not because a
test, a gate or a workflow file failed. Two repository defects that would have failed the
pipeline anyway were found and fixed while verifying that.

---

## 1. What was observed

| Run | Workflow | Event | Jobs | Result |
| --- | --- | --- | ---: | --- |
| 45080982598 | `CI` | push to `main` | 21 | all `failure` |
| 45085790580 | `CI` | `pull_request` (hardening) | 21 | all `failure` |
| 45080982590 | Pages | push to `main` | 2 | build failed, deploy skipped |
| 45085790657 | Pages | `pull_request` | 2 | build failed, deploy skipped |

Jobs API output for every job on both `CI` runs:

```
conclusion=failure   started_at=2026-11-22T23:54:59Z   runner=null   steps=0
```

- `steps: []` — the jobs never recorded even `Set up job`.
- `runner_name: null`, `runner_id: null`, `runner_group_id: 0`.
- `logs_url: null`; downloading the job log archive answers `BlobNotFound`.

## 2. Why `steps: []` is the discriminator

A job that reaches a runner always records `Set up job` as step 1, including a job that
fails in its first user step. A job that is never provisioned records no steps and stores
no log archive, which is exactly the `steps: []` + `BlobNotFound` pair. So these runs
cannot be read as "the tests failed", and they carry no information about the source
tree. Reading them as a red build was the original mistake.

The check-run annotation on each job states the cause directly:

> The job was not started because recent account payments have failed or your spending
> limit needs to be increased. Please check the 'Billing & plans' section in your settings

Reproduced on `format` (job 137403975789):

```
GET /repos/Safe-Spaces-AI/ugadocs/check-runs/137403975789/annotations
annotation_level = failure
message = "The job was not started because recent account payments have failed or your
           spending limit needs to be increased. Please check the 'Billing & plans'
           section in your settings"
```

## 3. What was ruled out

| Hypothesis from the brief | Result | Evidence |
| --- | --- | --- |
| Actions disabled at repo level | Ruled out | `GET /repos/.../actions/permissions` → `enabled: true`, `allowed_actions: all`, `sha_pinning_required: false` |
| Organization action policy blocking a pinned action | Ruled out | All 12 pinned SHAs resolve against the commits API; no job was rejected for its `uses:` |
| Runner groups / repository access misconfigured | Ruled out | Jobs name the standard `GitHub Actions` group and standard hosted labels (`ubuntu-24.04`, `ubuntu-latest`, `macos-15`, `windows-2025`); `GET /repos/.../actions/runners` → `total_count: 0`, which is normal for hosted runners |
| Invalid workflow YAML / expressions | Ruled out | All six workflow files parse; every job declares a valid hosted label; the same files ran 21 jobs on 2026-11-09 |
| Branch protection required checks pointing at stale job names | Not applicable here | `GET /branches/main/protection` → 403 "Upgrade to GitHub Pro or make this repository public"; no protection rule exists to be stale |
| Hosted-runner availability incident | Ruled out as the cause | The annotation is account-specific, not a platform availability error |

## 4. Measured cause

- `GET /orgs/Safe-Spaces-AI` → `plan: free`, `filled_seats: 2`, `private_repos: 10000`.
- The repository is private (`private: true`).
- On the free plan a **private** repository receives 2,000 included Linux minutes per
  month. macOS is billed at 10x and Windows at 2x. When the allowance or the spending
  limit is exhausted, job creation fails with the annotation above — before any runner,
  any step, and any log archive exist.

## 5. Measured cost

Per-job billable minutes for run 42681204220 (21 jobs, 2026-11-09), each job multiplied by
its own runner's multiplier:

| Leg | Billable minutes |
| --- | ---: |
| `platform` — macOS-arm64 ~12 min at 10x, Windows-x64 ~36 min at 2x, MSRV ~2 min at 1x | 205 |
| `browser-smoke` — six shards at ~15 min | 92 |
| `fuzz-build` | 22 |
| `sdk-bindings` | 17 |
| `test` | 8 |
| `sdk-package`, `viewer-package`, `docs`, `wasm`, `lint`, `benchmark-smoke`, policy jobs | 21 |
| **One full run** | **365** |

Across eight complete runs: minimum 330, median 334, maximum 370 billable minutes.

**2,000 ÷ 335 ≈ 6 full runs per month.** The repository produced 34 CI runs on
2026-11-22 alone. The matrix is structurally unaffordable on the current plan at the
current merge cadence, which is why the allowance ran out — and why it will run out again
if only the billing limit is raised.

## 6. Repository defects found while verifying (independent of the outage)

These would have turned the pipeline red once runners came back:

1. **`Cargo.lock` was inconsistent with `Cargo.toml` on `main`.** The Dependabot merge
   train (`b93ff4d9`, merged as `b08529a6`) bumped `sha2` 0.11, `skrifa` 0.46, `hayro`
   0.9, `zip` 9.6, `rten` 0.27 and others, but the lock was seven packages short:

   ```
   cargo check --locked
   error: cannot update the lock file D:\opendoc\Cargo.lock because --locked was
          passed to prevent this

   cargo update --dry-run --workspace
   Locking 7 packages to latest Rust 1.88.0 compatible versions
     Adding const-oid v0.10.3
     Adding digest v0.11.3
     Adding glifo v0.3.0
     Adding hybrid-array v0.4.15
     Adding naga v30.0.2
     Adding naga-types v30.0.2
     Adding vello_cpu v0.2.0
   ```

   Every job in `ci.yml`, `pages.yml` and `security.yml` runs cargo with `--locked`, and
   `repository-policy` runs `cargo metadata --locked`. All of them fail on this before
   testing anything. Fixed by locking exactly those seven packages.

2. **`quick-xml` 0.42 does not compile against this workspace.** The same merge train
   bumped `quick-xml` 0.41 -> 0.42, where element names and attribute values became
   `str` rather than bytes:

   ```
   crates\casual-doc-ooxml\src\discovery.rs:273:48: error[E0308]: mismatched types:
       expected `&[u8]`, found `&str`
   crates\casual-doc-ooxml\src\discovery.rs:277:22: error[E0308]: mismatched types:
       expected `&[u8]`, found `&str`
   crates\casual-doc-ooxml\src\discovery.rs:281:15: error[E0308]: mismatched types:
       expected `&[u8]`, found `&str`
   error: could not compile `casual-doc-ooxml` (lib)
   ```

   `LocalName` is now `pub struct LocalName<'a>(&'a str)` with only `AsRef<str>`, and
   `Attribute::value` is `Cow<'a, str>`. About twenty further call sites in
   `casual-doc-export`, `casual-doc-import` and `casual-doc-odf` compare
   `local_name().as_ref()` to byte literals or run `String::from_utf8_lossy`, and would
   need the same conversion. Reverted to 0.41 here; the migration is its own change.


3. **Formatting drift on `main`.** `cargo fmt --all -- --check` failed in
   `server/src/bin/opendoc-hub.rs` and `server/src/hub/store.rs`, so the `format` job was
   standing-red. Both reformatted.

4. **Historical failures in the last executed run** (42681204220, 2026-11-09, i.e. before
   the allowance ran out) — recorded here so they are not mistaken for the outage:
   `format` failed, `lint` failed (`cargo clippy -D warnings`), `test` failed
   (`Run workspace tests`), and all six `browser-smoke` shards failed in
   `Build the webapp`. This change fixes the first; the clippy baseline, the workspace
   test failure and the webapp build failure are **not** fixed here and need their own
   rows.

## 7. What changed in the repository

| Change | Why |
| --- | --- |
| `Cargo.lock` — seven packages locked | `--locked` must resolve; without it every job fails |
| `server/src/bin/opendoc-hub.rs`, `server/src/hub/store.rs` reformatted | the `format` gate was standing-red |
| `quick-xml` reverted 0.42 -> 0.41 | 0.42 is a `str` migration across ~20 call sites; it does not compile as merged |
| New `preflight` job in `ci.yml`; all 14 other jobs `needs: preflight` | a lockfile drift now costs ~2 minutes, not 365; no gate removed |
| `workflow_dispatch` added to `ci.yml` | re-verify `main` after an infrastructure fix without an empty commit |
| New `.github/workflows/runner-health.yml` | one manual dispatch proves runner assignment, step reporting, log storage and artifact upload |
| `docs/15-CI-AND-RELEASE-GATES.md` — "Runner provisioning and Actions budget" | the budget arithmetic and the owner decision, in the place gates are recorded |

## 8. What remains, and whose it is

**Owner decisions (not doable from the repository):**

1. Restore Actions capacity: organization Billing and plans → raise the Actions spending
   limit above zero, or add minutes.
2. Choose the structural fix, because 365 minutes per run does not fit 2,000 per month:
   - make the repository public — standard runners are free for public repositories, and
     branch protection becomes available; or
   - fund the private matrix; or
   - tier the matrix (`platform`, `browser-smoke`, `fuzz-build`, `sdk-bindings` on `main`
     and nightly only). Tiering changes what a pull request proves, so it needs an ADR.

**Engineering follow-ups (need rows):** clippy baseline on 1.96, the `test` job failure,
the `browser-smoke` webapp build failure, and a coverage gate.

## 9. Acceptance

1. Dispatch **Runner health** (`workflow_dispatch`, one job, under two minutes).
2. Require `runner-probe` green with visible steps and a downloadable
   `runner-health-probe` artifact.
3. Only then does a failing `CI` job count as a real result. `steps: []` with the billing
   annotation is an infrastructure failure and must be reported as one.

## 10. Reproducing the diagnosis

```powershell
# the annotation that names the cause
$job = (Invoke-RestMethod -Uri "https://api.github.com/repos/Safe-Spaces-AI/ugadocs/actions/runs/<run_id>/jobs" -Headers $h).jobs[0]
Invoke-RestMethod -Uri "https://api.github.com/repos/Safe-Spaces-AI/ugadocs/check-runs/$($job.id)/annotations" -Headers $h

# the plan that sets the allowance
Invoke-RestMethod -Uri "https://api.github.com/orgs/Safe-Spaces-AI" -Headers $h | Select-Object -ExpandProperty plan

# the two repository defects
cargo metadata --locked --format-version 1 --no-deps
cargo fmt --all -- --check
```
