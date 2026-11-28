import io
p = "audit-notes/ci-runner-outage-2026-11-23.md"
d = io.open(p, "rb").read().decode("utf-8")
d = d.replace("4. **`quick-xml` 0.42 does not compile", "2. **`quick-xml` 0.42 does not compile", 1)
d = d.replace("2. **Formatting drift on `main`.**", "3. **Formatting drift on `main`.**", 1)
d = d.replace("3. **Historical failures in the last executed run**", "4. **Historical failures in the last executed run**", 1)
io.open(p, "wb").write(d.encode("utf-8"))
print("renumbered")
