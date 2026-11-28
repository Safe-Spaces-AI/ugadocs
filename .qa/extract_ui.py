import io,re,collections
t=io.open('server/src/hub/ui.rs',encoding='utf-8',errors='ignore').read()
s=t.lower().index('<!doctype html>'); e=t.lower().index('</html>',s)+7
html=t[s:e]
ids=re.findall(r'<[a-zA-Z][^>]*\sid="([^"]+)"',html)
c=collections.Counter(ids)
print('duplicate_ids',[k for k,v in c.items() if v>1])
refs=set(re.findall(r'getElementById\("([^"]+)"\)',html))
print('missing_ids',sorted(r for r in refs if r not in c))
scripts=re.findall(r'<script>(.*?)</script>',html,re.S)
io.open('.qa/ui_script.js','w',encoding='utf-8').write('\n'.join(scripts))
print('scripts',len(scripts),'ids',len(ids),'refs',len(refs))
