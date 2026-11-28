import io
p = 'server/src/hub/tests.rs'
t = io.open(p, encoding='utf-8', newline='').read()
old = '    assert!(store.user(&admin.id).expect("admin exists").is_admin);'
new = '    assert!(metrics["users_by_status"]["admins"].as_u64().unwrap_or(0) >= 1);'
assert old in t
t = t.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(t)
print('patched')
