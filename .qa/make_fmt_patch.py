import subprocess, io

diff = subprocess.run(
    ["git", "diff", "-U3", "--", "server/src/hub/store.rs"],
    capture_output=True,
).stdout

text = diff.decode("utf-8")
lines = text.split("\n")

# Header: everything before the first hunk.
first = next(i for i, l in enumerate(lines) if l.startswith("@@"))
header = lines[:first]

hunks = []
current = None
for line in lines[first:]:
    if line.startswith("@@"):
        if current:
            hunks.append(current)
        current = [line]
    elif current is not None:
        current.append(line)
if current:
    hunks.append(current)

fmt = [h for h in hunks if any("share_attempt_blocked" in l for l in h)]
assert len(fmt) == 1, f"expected exactly one fmt hunk, found {len(fmt)}"
print("selected hunk:", fmt[0][0])

out = "\n".join(header + fmt[0])
io.open(".qa/store-fmt.patch", "wb").write(out.encode("utf-8"))
print("wrote .qa/store-fmt.patch")
