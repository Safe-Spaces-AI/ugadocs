import io
p = 'server/src/hub/store.rs'
t = io.open(p, encoding='utf-8', newline='').read()
old = '"share_attempt_blocked" => blocked_reshare += 1,'
new = '"share_attempt_blocked" | "owner_alert_share_attempt_blocked" => blocked_reshare += 1,'
assert old in t
t = t.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(t)
print('patched')
