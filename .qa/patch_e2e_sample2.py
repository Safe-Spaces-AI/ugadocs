import io
p='webapp/tests/e2e_ugadocs_suite.mjs'
lines=io.open(p,encoding='utf-8',newline='').read().splitlines(True)
# lines 104-106 in 1-based are indexes 103..105
assert 'const sampleDocBase64' in lines[103], lines[103]
lines[103:106]=['  const sampleDocBase64 = fs.readFileSync(new URL("../sample.docx", import.meta.url)).toString("base64");\n']
t=''.join(lines)
t=t.replace('import assert from "node:assert/strict";\nimport http from "node:http";','import assert from "node:assert/strict";\nimport fs from "node:fs";\nimport http from "node:http";',1)
io.open(p,'w',encoding='utf-8',newline='').write(t)
print('patched')
