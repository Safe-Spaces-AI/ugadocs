import io,re
t=io.open('server/src/hub/ui.rs',encoding='utf-8',errors='ignore').read()
s=t.lower().index('<!doctype html>'); e=t.lower().index('</html>',s)+7
html=t[s:e]
m=re.search(r'<script[^>]*>(.*?)</script>',html,re.S)
io.open('.qa/ui_script.js','w',encoding='utf-8').write(m.group(1) if m else '')
print('script_len',len(m.group(1)) if m else 0)
