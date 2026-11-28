import json, subprocess, urllib.request, collections, datetime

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

runs = []
page = 1
while page <= 4:
    d = get(f"https://api.github.com/repos/Safe-Spaces-AI/ugadocs/actions/runs?per_page=100&page={page}")
    runs.extend(d["workflow_runs"])
    if len(d["workflow_runs"]) < 100:
        break
    page += 1

print(f"runs fetched: {len(runs)}")
by_day = collections.Counter()
for r in runs:
    by_day[r["created_at"][:10]] += 1
print("runs per day (last 14 with activity):")
for day, n in sorted(by_day.items())[-14:]:
    print(f"  {day}  {n}")

# Per-job durations from runs that actually executed steps.
per_name = collections.defaultdict(list)
labels = {}
sampled = 0
for r in runs:
    if r["status"] != "completed":
        continue
    if r["conclusion"] not in ("success", "failure"):
        continue
    if sampled >= 12:
        break
    try:
        jobs = get(f"https://api.github.com/repos/Safe-Spaces-AI/ugadocs/actions/runs/{r['id']}/jobs?per_page=100")["jobs"]
    except Exception:
        continue
    executed = [j for j in jobs if j.get("steps") and j.get("started_at") and j.get("completed_at")]
    if not executed:
        continue
    sampled += 1
    for j in executed:
        mins = (parse(j["completed_at"]) - parse(j["started_at"])).total_seconds()/60
        key = j["name"].split(" (")[0]
        per_name[key].append(mins)
        labels[key] = tuple(j.get("labels") or [])

print(f"\nsampled runs with executed steps: {sampled}")
if not sampled:
    print("no run in history executed steps; cannot build a cost model from data")
    raise SystemExit(0)

mult = {"macos":10.0, "windows":2.0}
total = 0.0
print(f"\n{'job':<22}{'n':>3}{'avg_min':>9}{'mult':>6}{'billable':>10}  runner")
for name, vals in sorted(per_name.items(), key=lambda kv: -sum(kv[1])/len(kv[1])):
    avg = sum(vals)/len(vals)
    lab = labels.get(name, ())
    m = 1.0
    for l in lab:
        for k, v in mult.items():
            if l.startswith(k):
                m = v
    total += avg*m
    print(f"{name:<22}{len(vals):>3}{avg:>9.1f}{m:>6.0f}{avg*m:>10.1f}  {','.join(lab)}")
print(f"\nbillable minutes per full run: {total:.0f}")
print(f"free private-repo allowance:   2000 / month")
print(f"full runs affordable per month: {2000/total:.1f}" if total else "")
