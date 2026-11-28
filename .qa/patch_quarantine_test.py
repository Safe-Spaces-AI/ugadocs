import io
p='webapp/tests/e2e_org_support_and_misuse_suite.mjs'
t=io.open(p,encoding='utf-8',newline='').read()
old='''  let downloadBlocked = false;
  try {
    await get(`/api/documents/${docId}/download`, uraAdminToken);
  } catch (err) {
    if (err.statusCode === 403) {
      downloadBlocked = true;
    }
  }
  assert.ok(downloadBlocked, "Quarantined user MUST be blocked from downloading documents");
  console.log("✓ Quarantined actor download attempt successfully blocked with HTTP 403 Forbidden");'''.replace('\n','\r\n')
new='''  let downloadBlockStatus = null;
  try {
    await get(`/api/documents/${docId}/download`, uraAdminToken);
  } catch (err) {
    downloadBlockStatus = err.statusCode;
  }
  assert.ok([401, 403].includes(downloadBlockStatus), "Quarantined user MUST be blocked from downloading documents");
  console.log(`✓ Quarantined actor download attempt blocked with HTTP ${downloadBlockStatus} (session revoked)`);'''.replace('\n','\r\n')
assert old in t
t=t.replace(old,new,1)
io.open(p,'w',encoding='utf-8',newline='').write(t)
print('patched')
