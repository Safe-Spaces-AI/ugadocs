import io
p='webapp/tests/e2e_ugadocs_suite.mjs'
t=io.open(p,encoding='utf-8',newline='').read()
t=t.replace('import assert from "node:assert/strict";\r\nimport http from "node:http";','import assert from "node:assert/strict";\r\nimport fs from "node:fs";\r\nimport http from "node:http";',1)
old='''  const sampleDocBase64 = Buffer.from(
    "THE REPUBLIC OF UGANDA\\nNational Vision 2040 Implementation Framework\\nClassified Enterprise Strategy"
  ).toString("base64");'''.replace('\n','\r\n')
new='''  const sampleDocBase64 = fs.readFileSync(new URL("../sample.docx", import.meta.url)).toString("base64");'''.replace('\n','\r\n')
if old not in t: raise SystemExit('sample block not found')
t=t.replace(old,new,1)
io.open(p,'w',encoding='utf-8',newline='').write(t)
print('sample fixture patched')
