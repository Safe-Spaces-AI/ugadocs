import io
p = 'webapp/tests/e2e_org_support_and_misuse_suite.mjs'
lines = io.open(p, encoding='utf-8', newline='').read().splitlines(True)
assert 'let downloadBlocked' in lines[218], lines[218]
new = [
    '  let downloadBlockStatus = null;\n',
    '  try {\n',
    '    await get(`/api/documents/${docId}/download`, uraAdminToken);\n',
    '  } catch (err) {\n',
    '    downloadBlockStatus = err.statusCode;\n',
    '  }\n',
    '  assert.ok([401, 403].includes(downloadBlockStatus), "Quarantined user MUST be blocked from downloading documents");\n',
    '  console.log(`✓ Quarantined actor download attempt blocked with HTTP ${downloadBlockStatus} (session revoked)`);\n',
]
lines[218:228] = new
io.open(p, 'w', encoding='utf-8', newline='').write(''.join(lines))
print('patched')
