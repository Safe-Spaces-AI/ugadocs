import io, re
lines = io.open("docs/109-BACKLOG.md", encoding="utf-8").read().splitlines()
rows = []
for i, line in enumerate(lines):
    m = re.match(r"^\|\s*(\d+)\s*\|\s*([A-Z]{2,6}-\d+)\s*\|", line)
    if m:
        rows.append((int(m.group(1)), m.group(2), i))
rows.sort()
print("data rows:", len(rows), "max #:", rows[-1][0], "last:", rows[-1][1], "line", rows[-1][2]+1)
for r in rows[-3:]:
    print(f"  #{r[0]} {r[1]} at line {r[2]+1}")
print("--- lines after last row ---")
for line in lines[rows[-1][2]+1: rows[-1][2]+6]:
    print(repr(line[:90]))
