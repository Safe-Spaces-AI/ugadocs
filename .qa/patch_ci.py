import io, sys

P = ".github/workflows/ci.yml"
raw = io.open(P, "rb").read().decode("utf-8")
assert "\r\n" in raw
EOL = "\r\n"

def must(old, new, label):
    global raw
    assert raw.count(old) == 1, f"{label}: found {raw.count(old)}"
    raw = raw.replace(old, new, 1)

# 1. workflow_dispatch
must(
    "on:" + EOL + "  pull_request:" + EOL + "  push:" + EOL + "    branches:" + EOL + "      - main" + EOL,
    "on:" + EOL + "  pull_request:" + EOL + "  push:" + EOL + "    branches:" + EOL + "      - main" + EOL
    + "  # Deliberate runs, for re-verifying `main` after an infrastructure fix without" + EOL
    + "  # pushing an empty commit. Costs a full run, so it is manual only." + EOL
    + "  workflow_dispatch:" + EOL,
    "dispatch",
)

PREFLIGHT = """  # The cheapest job in the pipeline, and the one every other job waits for.
  #
  # WHY THIS EXISTS: on 2026-11-22 the Dependabot merge train bumped 13 crates and
  # six actions. The action bumps were fine; the crate bumps updated the manifests
  # but left `Cargo.lock` seven packages short (digest, hybrid-array, const-oid,
  # naga, naga-types, glifo, vello_cpu). Every job runs with `--locked`, so all 21
  # jobs died in their first cargo invocation -- but only after each one had
  # already been provisioned: 365 billable minutes to learn one fact that takes
  # ten seconds to establish.
  #
  # This job establishes that fact first: the workspace lock and the fuzz lock both
  # resolve under `--locked`. Everything expensive depends on it, so lockfile drift
  # costs ~2 minutes instead of a full matrix. It removes no gate: when preflight
  # passes, every existing job still runs exactly as before.
  #
  # Budget context: this is a private repository on a free organization plan. The
  # 2,000 included Linux minutes per month buy about five full runs of the matrix
  # below -- measured at 365 billable minutes per run, of which the macOS leg alone
  # is ~120 at the 10x multiplier. See `docs/15-CI-AND-RELEASE-GATES.md`.
  preflight:
    name: preflight
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - name: Check out repository
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Install Rust
        uses: dtolnay/rust-toolchain@683b588c487a69d01f6c6ddf40f036ff682cc2c8
        with:
          toolchain: 1.96.0
      - name: Restore Cargo cache
        uses: Swatinem/rust-cache@c8037a86dde8214a8310e9f54a8fc61ab362aa31 # v2
      - name: Resolve the locked workspace
        run: cargo metadata --locked --format-version 1 --no-deps > /dev/null
      - name: Resolve the locked fuzz workspace
        run: >-
          cargo metadata --manifest-path fuzz/Cargo.toml --locked
          --format-version 1 --no-deps > /dev/null

  format:
    name: format
    needs: preflight
""".replace("\n", EOL)

must("jobs:" + EOL + "  format:" + EOL + "    name: format" + EOL, "jobs:" + EOL + PREFLIGHT, "preflight")

# format keeps its own runs-on line, now following `needs`.
# 2. needs: preflight on every remaining job
for key, header in [
    ("lint", "  lint:" + EOL + "    name: lint" + EOL),
    ("test", "  test:" + EOL + "    name: test" + EOL),
    ("benchmark-smoke", "  benchmark-smoke:" + EOL + "    name: benchmark-smoke" + EOL),
    ("fuzz-build", "  fuzz-build:" + EOL + "    name: fuzz-build" + EOL),
    ("docs", "  docs:" + EOL + "    name: docs" + EOL),
    ("wasm", "  wasm:" + EOL + "    name: wasm" + EOL),
    ("viewer-package", "  viewer-package:" + EOL + "    name: viewer-package" + EOL),
    ("sdk-package", "  sdk-package:" + EOL + "    name: sdk-package" + EOL),
    ("sdk-bindings", "  sdk-bindings:" + EOL + "    name: sdk-bindings" + EOL),
    ("browser-smoke", "  browser-smoke:" + EOL + "    name: browser-smoke (${{ matrix.shard }}/6)" + EOL),
    ("platform", "  platform:" + EOL + "    name: platform (${{ matrix.name }})" + EOL),
    ("dependency-policy", "  dependency-policy:" + EOL + "    name: dependency-policy" + EOL),
    ("repository-policy", "  repository-policy:" + EOL + "    name: repository-policy" + EOL),
]:
    must(header, header + "    needs: preflight" + EOL, key)

io.open(P, "wb").write(raw.encode("utf-8"))
print("ci.yml updated")
