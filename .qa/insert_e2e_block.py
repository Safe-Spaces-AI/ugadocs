import io
p='webapp/tests/e2e_ugadocs_suite.mjs'
t=io.open(p,encoding='utf-8',newline='').read()
anchor='  assert.ok(aiRes.content && aiRes.content.length > 0);'
assert anchor in t
block=io.open('.qa/e2e_dashboard_block.js',encoding='utf-8').read().replace('\r\n','\n').replace('\n','\r\n')
if not block.endswith('\r\n'): block+='\r\n'
t=t.replace(anchor, anchor+'\r\n'+block,1)
t=t.replace('ALL 13 UGADOCS ENTERPRISE VERIFICATIONS','ALL 17 UGADOCS ENTERPRISE VERIFICATIONS',1)
io.open(p,'w',encoding='utf-8',newline='').write(t)
print('inserted', len(block))
