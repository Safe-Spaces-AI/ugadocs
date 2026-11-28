import io

P = "docs/109-BACKLOG.md"
d = io.open(P, "rb").read().decode("utf-8")
EOL = "\r\n"

def must(old, new):
    global d
    assert d.count(old) == 1, f"anchor not unique: {old!r} -> {d.count(old)}"
    d = d.replace(old, new, 1)

# One new Roadmap row at P0: rows 262 -> 263, Roadmap 74 -> 75, P0 5 -> 6.
must(
    "**262 rows in the one queue: 91 Hotfix, 97 Audit, 74 Roadmap.**",
    "**263 rows in the one queue: 91 Hotfix, 97 Audit, 75 Roadmap.**",
)
must(
    "| Roadmap | 74 | 3 | 3 | 33 | 22 | 13 |",
    "| Roadmap | 75 | 4 | 3 | 33 | 22 | 13 |",
)
must(
    "| **Total** | **262** | **5** | **48** | **119** | **77** | **13** |",
    "| **Total** | **263** | **6** | **48** | **119** | **77** | **13** |",
)

io.open(P, "wb").write(d.encode("utf-8"))
print("summary recount applied")
