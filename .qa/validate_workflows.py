import yaml, io, sys
ok = True
for path in [".github/workflows/ci.yml", ".github/workflows/runner-health.yml",
             ".github/workflows/pages.yml", ".github/workflows/security.yml",
             ".github/workflows/npm-publish.yml", ".github/workflows/oracle-geometry.yml"]:
    try:
        doc = yaml.safe_load(io.open(path, encoding="utf-8"))
    except Exception as e:
        print(f"PARSE FAIL {path}: {e}"); ok = False; continue
    jobs = doc.get("jobs", {})
    missing = [j for j, v in jobs.items() if j != "preflight" and "needs" not in v and path.endswith("ci.yml")]
    print(f"OK {path}: jobs={len(jobs)} on_keys={sorted(k for k in doc.get('on', {}) if k)}")
    if path.endswith("ci.yml"):
        print(f"   job names: {', '.join(jobs)}")
        print(f"   jobs without needs: {missing if missing else 'none'}")
print("ALL PARSED" if ok else "FAILURES PRESENT")
