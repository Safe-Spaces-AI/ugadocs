import io
p = "Cargo.toml"
d = io.open(p, "rb").read().decode("utf-8")
old = 'quick-xml = { version = "0.42.0", default-features = false }'
new = ('# 0.42 made element names and attribute values `str` instead of bytes, which\n'
       '# breaks ~20 call sites across casual-doc-ooxml/export/import/odf that compare\n'
       '# names to byte literals and decode values with from_utf8. The bump was merged\n'
       '# by dependency automation without a CI verdict. Stay on 0.41 until the\n'
       '# migration is its own reviewed change (RM-72).\n'
       'quick-xml = { version = "0.41.0", default-features = false }')
assert d.count(old) == 1
io.open(p, "wb").write(d.replace(old, new, 1).encode("utf-8"))
print("reverted to 0.41.0")
