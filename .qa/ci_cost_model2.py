import json, subprocess, urllib.request, collections, datetime, statistics

def token():
    out = subprocess.run(["git","credential","fill"], input="protocol=https\nhost=github.com\n\n",
                         capture_output=True, text=True).stdout
    for line in out.splitlines():
        if line.startswith("password="):
            return line.split("=",1)[1]

TOK = token()
def get(url):
    req = urllib.request.Request(url, headers={
        "User-Agent":"opendoc-ci-audit","Accept":"application/vnd.github+json",
        "Authorization":"Bearer "+TOK})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)

def parse(ts):
    return datetime.datetime.fromisoformat(ts.replace("Z","+00:00"))

def mult(labels):
    for l in labels:
        if l.startswith("macos"): return 10.0
        if l.startswith("windows"): return 2.0
    return 1.0

runs = []
page = 1
while page <= 3:
    d = get(f"https://api.github.com/repos/Safe-Spaces-AI/ugadocs/actions/runs?per_page=100&page={page}")
    runs.extend(d["workflow_runs"])
    if len(d["workflow_runs"]) < 100: break
    page += 1

ci_runs = [r for r in runs if r["name"] == "CI" and r["status"] == "completed"]
print(f"CI runs: {len(ci_runs)}")

totals = []
detail_rows = []
for r in ci_runs:
    try:
        jobs = get(f"https://api.github.com/repos/Safe-Spaces-AI/ugadocs/actions/runs/{r['id']}/jobs?per_page=100")["jobs"]
    except Exception:
        continue
    executed = [j for j in jobs if j.get("steps") and j.get("started_at") and j.get("completed_at")]
    if len(executed) < 5:
        continue
    total = 0.0
    for j in executed:
        mins = (parse(j["completed_at"]) - parse(j["started_at"])).total_seconds()/60
        total += mins * mult(j.get("labels") or [])
    totals.append((r["id"], r["created_at"][:10], r["conclusion"], len(executed), total))
    detail_rows.append((r["id"], r["created_at"][:10], r["conclusion"], executed))

print(f"\n{'run':<13}{'date':<12}{'concl':<9}{'jobs':>5}{'billable_min':>14}")
for rid, day, concl, n, total in totals:
    print(f"{rid:<13}{day:<12}{concl:<9}{n:>5}{total:>14.0f}")

if totals:
    vals = [t[4] for t in totals]
    print(f"\nper-run billable: min={min(vals):.0f} median={statistics.median(vals):.0f} max={max(vals):.0f} mean={statistics.mean(vals):.0f}")
    print(f"free allowance 2000/month -> runs affordable at median: {2000/statistics.median(vals):.1f}")

# Detailed breakdown of the most complete run
if detail_rows:
    best = max(detail_rows, key=lambda x: len(x[3]))
    print(f"\nbreakdown of run {best[0]} ({best[1]}, {best[2]}, {best[3]} jobs):")
    agg = collections.defaultdict(lambda: [0,0,0.0])
    for j in best[3]:
        mins = (parse(j["completed_at"]) - parse(j["started_at"])).total_seconds()/60
        key = j["name"].split(" (")[0]
        m = mult(j.get("labels") or [])
        agg[key][0] += 1
        agg[key][1] += 1
        agg[key][2] += mins*m
    for k, v in sorted(agg.items(), key=lambda kv: -kv[1][2]):
        print(f"  {k:<22} instances={v[0]:>2} billable={v[2]:>6.0f} min")
    print(f"  {'TOTAL':<22}{'':>12}{sum(v[2] for v in agg.values()):>6.0f} min")

