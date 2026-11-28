import io
p = 'webapp/tests/e2e_ugadocs_suite.mjs'
t = io.open(p, encoding='utf-8', newline='').read()
old = '/<[a-zA-Z][^>]*\\bid="([^"]+)"/g'
new = '/<[a-zA-Z][^>]*\\sid="([^"]+)"/g'
assert old in t, 'regex not found'
t = t.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(t)
print('regex patched')
