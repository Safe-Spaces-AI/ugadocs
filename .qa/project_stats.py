import subprocess, os, json, re, collections

root = os.getcwd()

def tracked():
    out = subprocess.check_output(["git", "ls-files"], text=True, encoding="utf-8", errors="replace")
    return [line.strip().replace("\\", "/") for line in out.splitlines() if line.strip()]

files = tracked()

LANG = {
    ".rs": "Rust", ".mjs": "JavaScript", ".js": "JavaScript", ".cjs": "JavaScript",
    ".html": "HTML", ".css": "CSS", ".md": "Markdown", ".py": "Python",
    ".yml": "YAML", ".yaml": "YAML", ".toml": "TOML", ".json": "JSON",
    ".sh": "Shell", ".ps1": "PowerShell", ".txt": "Text", ".sql": "SQL",
}
BINARY = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2",
          ".ttf", ".otf", ".wasm", ".pdf", ".docx", ".doc", ".zip", ".bin", ".mp4"}

stats = collections.defaultdict(lambda: {"files": 0, "bytes": 0, "lines": 0, "code": 0, "blank": 0})
top = collections.defaultdict(lambda: {"files": 0, "bytes": 0})
total = {"files": len(files), "bytes": 0, "lines": 0}
ext_counts = collections.Counter()

for rel in files:
    path = os.path.join(root, rel)
    if not os.path.isfile(path):
        continue
    ext = os.path.splitext(rel)[1].lower()
    size = os.path.getsize(path)
    total["bytes"] += size
    first = rel.split("/", 1)[0] if "/" in rel else "(root)"
    top[first]["files"] += 1
    top[first]["bytes"] += size
    ext_counts[ext or "(none)"] += 1
    if ext in BINARY:
        continue
    try:
        text = open(path, "r", encoding="utf-8", errors="ignore").read()
    except Exception:
        continue
    lines = text.splitlines()
    blank = sum(1 for l in lines if not l.strip())
    if ext == ".rs":
        code = sum(1 for l in lines if l.strip() and not l.strip().startswith(("//", "/*", "*")))
    elif ext in (".mjs", ".js", ".cjs", ".css"):
        code = sum(1 for l in lines if l.strip() and not l.strip().startswith(("//", "/*", "*")))
    elif ext == ".py":
        code = sum(1 for l in lines if l.strip() and not l.strip().startswith("#"))
    else:
        code = sum(1 for l in lines if l.strip())
    lang = LANG.get(ext, "Other")
    entry = stats[lang]
    entry["files"] += 1
    entry["bytes"] += size
    entry["lines"] += len(lines)
    entry["code"] += code
    entry["blank"] += blank
    total["lines"] += len(lines)

# Rust specifics
rs_files = [f for f in files if f.endswith(".rs")]
test_attrs = 0
cfg_test = 0
pub_fns = 0
for rel in rs_files:
    path = os.path.join(root, rel)
    try:
        text = open(path, "r", encoding="utf-8", errors="ignore").read()
    except Exception:
        continue
    test_attrs += len(re.findall(r"#\[test\]", text))
    cfg_test += len(re.findall(r"#\[cfg\(test\)\]", text))
    pub_fns += len(re.findall(r"\bpub\s+(?:async\s+)?fn\s+", text))

# JS test specifics
js_test_files = [f for f in files if f.startswith("webapp/tests/") and f.endswith((".mjs", ".js"))]
js_test_calls = 0
js_describe = 0
for rel in js_test_files:
    try:
        text = open(os.path.join(root, rel), "r", encoding="utf-8", errors="ignore").read()
    except Exception:
        continue
    js_test_calls += len(re.findall(r"(?:^|\s)(?:test|it)\s*\(", text))
    js_describe += len(re.findall(r"\bdescribe\s*\(", text))

playwright = [f for f in files if rel_is_e2e(f)] if False else []
playwright = [f for f in files if f.startswith("webapp/tests/e2e/") and f.endswith(".spec.mjs")]

# Crates
cargo_toml = open(os.path.join(root, "Cargo.toml"), encoding="utf-8", errors="ignore").read()
members_block = re.search(r"members\s*=\s*\[(.*?)\]", cargo_toml, re.S)
members = re.findall(r'"([^"]+)"', members_block.group(1)) if members_block else []
crate_packages = []
for member in members:
    manifest = os.path.join(root, member, "Cargo.toml")
    name = member
    if os.path.isfile(manifest):
        m = re.search(r'^name\s*=\s*"([^"]+)"', open(manifest, encoding="utf-8", errors="ignore").read(), re.M)
        if m:
            name = m.group(1)
    crate_packages.append({"member": member, "package": name})

# Docs
doc_md = [f for f in files if f.startswith("docs/") and f.endswith(".md") and f.count("/") == 1]
decisions = [f for f in files if f.startswith("docs/decisions/") and f.endswith(".md")]
tracker_md = [f for f in files if f.startswith("docs/tracker/") and f.endswith(".md")]
audit_md = [f for f in files if f.startswith("audit-notes/") and f.endswith(".md")]

# Backlog
backlog_path = os.path.join(root, "docs/109-BACKLOG.md")
backlog = open(backlog_path, encoding="utf-8", errors="ignore").read().splitlines()
rows = []
for line in backlog:
    if re.match(r"^\|\s*\d+\s*\|", line):
        parts = line.split("|")
        if len(parts) >= 9:
            rows.append({
                "num": parts[1].strip(),
                "id": parts[2].strip(),
                "lane": parts[3].strip(),
                "priority": parts[5].strip(),
                "effort": parts[6].strip(),
                "status": parts[7].strip(),
            })

def classify(status):
    s = status.lower()
    if "closed" in s or s.startswith("fixed") or "done" in s or "completed" in s:
        return "Closed/Fixed"
    if "progress" in s or "partly" in s or "partial" in s:
        return "In progress/Partial"
    if s.startswith("open"):
        return "Open"
    return "Other"

status_counts = collections.Counter(classify(r["status"]) for r in rows)
priority_counts = collections.Counter(r["priority"] for r in rows)
lane_counts = collections.Counter(r["lane"] for r in rows)

# Git
def git(*args):
    return subprocess.check_output(["git", *args], text=True, encoding="utf-8", errors="replace").strip()

git_stats = {
    "commits": int(git("rev-list", "--count", "HEAD")),
    "first_commit": git("log", "--reverse", "--format=%cI").splitlines()[0],
    "last_commit": git("log", "-1", "--format=%cI"),
    "commits_90d": len(git("log", "--since=90.days", "--format=%H").splitlines()),
    "commits_30d": len(git("log", "--since=30.days", "--format=%H").splitlines()),
    "tags": len(git("tag").splitlines()),
    "branches": len(git("branch", "-a").splitlines()),
    "authors": [],
}
for line in git("shortlog", "-sne", "HEAD").splitlines()[:8]:
    m = re.match(r"\s*(\d+)\s+(.*)", line)
    if m:
        git_stats["authors"].append({"commits": int(m.group(1)), "name": m.group(2)})

# CI
workflows = []
wf_dir = os.path.join(root, ".github/workflows")
if os.path.isdir(wf_dir):
    for name in sorted(os.listdir(wf_dir)):
        if not name.endswith((".yml", ".yaml")):
            continue
        text = open(os.path.join(wf_dir, name), encoding="utf-8", errors="ignore").read()
        jobs = []
        in_jobs = False
        for line in text.splitlines():
            if re.match(r"^jobs:\s*$", line):
                in_jobs = True
                continue
            if in_jobs:
                if re.match(r"^\S", line):
                    break
                m = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line)
                if m:
                    jobs.append(m.group(1))
        workflows.append({"name": name, "lines": len(text.splitlines()), "jobs": jobs})

# Dependencies
lock = open(os.path.join(root, "Cargo.lock"), encoding="utf-8", errors="ignore").read()
packages = len(re.findall(r"^\[\[package\]\]", lock, re.M))
pkg_json = json.load(open(os.path.join(root, "webapp/package.json"), encoding="utf-8"))
npm_deps = pkg_json.get("devDependencies", {})

# Artifacts
artifacts = []
for rel in ["webapp/pkg/casual_doc_wasm_bg.wasm", "webapp/pkg/casual_doc_wasm.js",
            "webapp/pkg-pdf/casual_doc_wasm_pdf_bg.wasm"]:
    p = os.path.join(root, rel)
    if os.path.isfile(p):
        artifacts.append({"path": rel, "mb": round(os.path.getsize(p) / 1048576, 1)})

# Fixtures
fixtures = collections.Counter()
fixture_bytes = 0
for rel in files:
    if rel.startswith("fixtures/"):
        ext = os.path.splitext(rel)[1].lower()
        fixtures[ext or "(none)"] += 1
        try:
            fixture_bytes += os.path.getsize(os.path.join(root, rel))
        except OSError:
            pass

result = {
    "generated_at": "2026-11-18",
    "tracked_files": total["files"],
    "tracked_mb": round(total["bytes"] / 1048576, 1),
    "text_lines": total["lines"],
    "languages": {k: v for k, v in sorted(stats.items(), key=lambda kv: -kv[1]["code"])},
    "top_dirs": {k: v for k, v in sorted(top.items(), key=lambda kv: -kv[1]["bytes"])[:15]},
    "rust": {"files": len(rs_files), "test_attrs": test_attrs, "cfg_test_modules": cfg_test, "pub_fns": pub_fns},
    "js": {"test_files": len(js_test_files), "test_calls": js_test_calls, "describe": js_describe, "playwright_specs": len(playwright)},
    "workspace": {"members": len(members), "packages": crate_packages},
    "docs": {"numbered": len(doc_md), "decisions": len(decisions), "tracker": len(tracker_md), "audit_notes": len(audit_md)},
    "backlog": {
        "rows": len(rows),
        "status": status_counts,
        "priority": priority_counts,
        "lane": lane_counts,
    },
    "git": git_stats,
    "ci": workflows,
    "deps": {"cargo_packages": packages, "npm_dev": npm_deps},
    "artifacts": artifacts,
    "fixtures": {"by_ext": fixtures, "mb": round(fixture_bytes / 1048576, 1)},
}

out = os.path.join(root, ".qa", "project_stats.json")
os.makedirs(os.path.dirname(out), exist_ok=True)
json.dump(result, open(out, "w", encoding="utf-8"), indent=2, default=dict)
print(json.dumps({k: result[k] for k in ["tracked_files", "tracked_mb", "text_lines", "rust", "js", "workspace", "docs", "backlog", "git", "deps", "artifacts", "fixtures"]}, indent=2, default=dict))
