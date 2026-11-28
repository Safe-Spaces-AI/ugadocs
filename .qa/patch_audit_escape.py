import io

p = 'server/src/hub/ui.rs'
t = io.open(p, encoding='utf-8', newline='').read()
replacements = [
    ('<td><strong>${a.actor_email}</strong></td>', '<td><strong>${escapeHtml(a.actor_email)}</strong></td>'),
    ('<span class="badge ${badgeClass}">${a.action}</span>', '<span class="badge ${badgeClass}">${escapeHtml(a.action)}</span>'),
    ('<td><code>${a.target_type}:${a.target_id}</code></td>', '<td><code>${escapeHtml(a.target_type)}:${escapeHtml(a.target_id)}</code></td>'),
    ('<td>${a.details}</td>', '<td>${escapeHtml(a.details)}</td>'),
    ('<code>${ipStr}</code>', '<code>${escapeHtml(ipStr)}</code>'),
]
for old, new in replacements:
    if old not in t:
        raise SystemExit(f'missing: {old}')
    t = t.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(t)
print('audit rows escaped')
