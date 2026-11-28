import io

EOL = "\r\n"

def read(p):
    return io.open(p, "rb").read().decode("utf-8")

def write(p, s):
    io.open(p, "wb").write(s.encode("utf-8"))

# ---------------------------------------------------------------- docs/15
p15 = "docs/15-CI-AND-RELEASE-GATES.md"
d = read(p15)
assert d.count("## Failure Policy" + EOL) == 1

section = """## Runner provisioning and Actions budget (2026-11-23)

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

""".replace("\n", EOL)

d = d.replace("## Failure Policy" + EOL, section + "## Failure Policy" + EOL, 1)

tracker_anchor = "| Release artifacts | Not started |"
assert d.count(tracker_anchor) == 1
new_row = (
    "| Workflow preflight and runner diagnostics | Implemented | A two-minute `preflight` "
    "job resolves the workspace and fuzz locks under `--locked` and gates every other job, "
    "so lockfile drift costs about two minutes instead of a full matrix. `runner-health.yml` "
    "(manual) proves runner provisioning, step reporting, log storage and artifact upload. "
    "Measured budget: 365 billable minutes per full run against a 2,000-minute monthly "
    "allowance on the current free plan. |" + EOL
)
d = d.replace(tracker_anchor, new_row + tracker_anchor, 1)
write(p15, d)
print("docs/15 updated")

# ---------------------------------------------------------------- docs/109
p109 = "docs/109-BACKLOG.md"
b = read(p109)
lines = b.split(EOL)
last = None
for i, line in enumerate(lines):
    if line.startswith("| 262 | RM-63 |"):
        last = i
assert last is not None, "row 262 anchor missing"

row = (
    "| 263 | RM-72 | Roadmap | CI jobs must reach a runner and report steps: the pipeline failed "
    "every job before execution, and `Cargo.lock` drift plus formatting drift on `main` would "
    "have failed it anyway | P0 | M | In progress - cause measured as Actions budget exhaustion, "
    "lockfile repaired, formatting repaired, preflight gate and runner probe added | New "
    "2026-11-23 (owner: pipeline failure report) | `docs/15` section \"Runner provisioning and "
    "Actions budget\", `audit-notes/ci-runner-outage-2026-11-23.md` | All 21 jobs in the `CI` and "
    "`Pages` runs returned `steps: []`, `runner_name: null` and `logs_url: null`, with the "
    "annotation \"The job was not started because recent account payments have failed or your "
    "spending limit needs to be increased\". The organization is on the free plan, where a "
    "private repository gets 2,000 Linux minutes per month; a full 21-job run measures 365 "
    "billable minutes (macOS at 10x is 205 of the matrix), so the allowance funds about five "
    "runs. Repository-side fixes: seven transitive packages locked (`digest`, `hybrid-array`, "
    "`const-oid`, `naga`, `naga-types`, `glifo`, `vello_cpu`) so `--locked` resolves again; "
    "`cargo fmt` applied to `server/src/bin/opendoc-hub.rs` and `server/src/hub/store.rs`; "
    "`preflight` job gates all 14 other jobs; `workflow_dispatch` added to `CI`; "
    "`runner-health.yml` probe added. Blocked on the owner for Actions capacity or a visibility "
    "or tiering decision; acceptance is a green `runner-probe` dispatch with a downloadable "
    "artifact. |"
)

lines.insert(last + 1, row)
write(p109, EOL.join(lines))
print("docs/109 updated")
