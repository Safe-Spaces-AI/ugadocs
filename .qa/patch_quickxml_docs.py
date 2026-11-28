import io

def patch(path, pairs):
    d = io.open(path, "rb").read().decode("utf-8")
    for old, new in pairs:
        assert d.count(old) == 1, f"{path}: anchor count {d.count(old)} for {old[:60]!r}"
        d = d.replace(old, new, 1)
    io.open(path, "wb").write(d.encode("utf-8"))
    print("patched", path)

# Backlog row note
patch("docs/109-BACKLOG.md", [(
    "`runner-health.yml` probe added. Blocked on the owner",
    "`runner-health.yml` probe added. `quick-xml` reverted 0.42 -> 0.41: 0.42 made element "
    "names and attribute values `str`, breaking about twenty call sites across "
    "`casual-doc-ooxml`, `casual-doc-export`, `casual-doc-import` and `casual-doc-odf`; that "
    "migration is deferred to its own reviewed change. Blocked on the owner",
)])

# docs/15 changed-with-this-gate
patch("docs/15-CI-AND-RELEASE-GATES.md", [(
    "- `CI` gained `workflow_dispatch`, so `main` can be re-verified after an infrastructure\n  fix without an empty commit.",
    "- `quick-xml` reverted from 0.42 to 0.41. 0.42 changed element names and attribute values\n"
    "  from bytes to `str`, which breaks about twenty call sites in `casual-doc-ooxml`,\n"
    "  `casual-doc-export`, `casual-doc-import` and `casual-doc-odf` that compare names to byte\n"
    "  literals or decode values. The bump had been merged without a CI verdict; the migration\n"
    "  is its own change.\n"
    "- `CI` gained `workflow_dispatch`, so `main` can be re-verified after an infrastructure\n  fix without an empty commit.",
)])

# Audit note: extend defect 1 and the change table
patch("audit-notes/ci-runner-outage-2026-11-23.md", [
    (
        "   testing anything. Fixed by locking exactly those seven packages.",
        "   testing anything. Fixed by locking exactly those seven packages.\n\n"
        "4. **`quick-xml` 0.42 does not compile against this workspace.** The same merge train\n"
        "   bumped `quick-xml` 0.41 -> 0.42, where element names and attribute values became\n"
        "   `str` rather than bytes:\n\n"
        "   ```\n"
        "   crates\\casual-doc-ooxml\\src\\discovery.rs:273:48: error[E0308]: mismatched types:\n"
        "       expected `&[u8]`, found `&str`\n"
        "   crates\\casual-doc-ooxml\\src\\discovery.rs:277:22: error[E0308]: mismatched types:\n"
        "       expected `&[u8]`, found `&str`\n"
        "   crates\\casual-doc-ooxml\\src\\discovery.rs:281:15: error[E0308]: mismatched types:\n"
        "       expected `&[u8]`, found `&str`\n"
        "   error: could not compile `casual-doc-ooxml` (lib)\n"
        "   ```\n\n"
        "   `LocalName` is now `pub struct LocalName<'a>(&'a str)` with only `AsRef<str>`, and\n"
        "   `Attribute::value` is `Cow<'a, str>`. About twenty further call sites in\n"
        "   `casual-doc-export`, `casual-doc-import` and `casual-doc-odf` compare\n"
        "   `local_name().as_ref()` to byte literals or run `String::from_utf8_lossy`, and would\n"
        "   need the same conversion. Reverted to 0.41 here; the migration is its own change.\n",
    ),
    (
        "| `server/src/bin/opendoc-hub.rs`, `server/src/hub/store.rs` reformatted | the `format` gate was standing-red |",
        "| `server/src/bin/opendoc-hub.rs`, `server/src/hub/store.rs` reformatted | the `format` gate was standing-red |\n"
        "| `quick-xml` reverted 0.42 -> 0.41 | 0.42 is a `str` migration across ~20 call sites; it does not compile as merged |",
    ),
])
