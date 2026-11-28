import io
p = 'server/src/hub/ui.rs'
t = io.open(p, encoding='utf-8', newline='').read()
old = 'document.getElementById("kpi-users").textContent = metrics.total_users || 0;'
new = 'document.getElementById("kpi-users").textContent = `${users.active || 0} / ${metrics.total_users || 0}`;'
assert old in t
t = t.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(t)
print('patched')
