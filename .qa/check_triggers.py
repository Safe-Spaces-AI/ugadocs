import yaml, io
for p in [".github/workflows/ci.yml", ".github/workflows/runner-health.yml"]:
    d = yaml.safe_load(io.open(p, encoding="utf-8"))
    trig = d.get(True, d.get("on"))
    print(p, "->", list(trig) if isinstance(trig, dict) else trig)
