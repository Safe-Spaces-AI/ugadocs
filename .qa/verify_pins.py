import json, re, os, subprocess

def token():
    out = subprocess.run(["git","credential","fill"], input="protocol=https\nhost=github.com\n\n",
                         capture_output=True, text=True).stdout
    for line in out.splitlines():
        if line.startswith("password="):
            return line.split("=",1)[1]
    return None

import urllib.request
tok = token()
def get(url):
    req = urllib.request.Request(url, headers={
        "User-Agent":"opendoc-ci-audit","Accept":"application/vnd.github+json",
        "Authorization":"Bearer "+tok})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except Exception as e:
        return {"__error__": str(e)}

uses = {}
for root, dirs, files in os.walk(".github"):
    for f in files:
        if f.endswith((".yml",".yaml")):
            p = os.path.join(root,f)
            for i, line in enumerate(open(p, encoding="utf-8", errors="replace"), 1):
                m = re.search(r"uses:\s*(\S+@[0-9a-f]{40}|\S+@v?\d[\w.]*|\./\S+)", line)
                if m:
                    uses.setdefault(m.group(1), []).append(f"{p}:{i}")

for key in sorted(uses):
    ref = key
    if ref.startswith("./"):
        print(f"LOCAL   {ref}")
        continue
    slug, sha = ref.split("@",1)
    if re.fullmatch(r"[0-9a-f]{40}", sha):
        d = get(f"https://api.github.com/repos/{slug}/commits/{sha}")
        if "__error__" in d:
            print(f"BROKEN  {ref}  {d['__error__']}")
        else:
            date = d.get("commit",{}).get("committer",{}).get("date","?")
            print(f"OK      {ref}  commit={date[:10]}")
    else:
        print(f"TAG     {ref}  (mutable ref)")
