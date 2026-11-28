import io,re,collections
t=io.open('server/src/hub/ui.rs',encoding='utf-8',errors='ignore').read()
s=t.lower().index('<!doctype html>'); e=t.lower().index('</html>',s)+7
html=t[s:e]
ids=re.findall(r'\bid="([^"]+)"',html)
c=collections.Counter(ids)
print('ids',len(ids),'unique',len(c))
print('duplicates',[k for k,v in c.items() if v>1])
refs=set(re.findall(r'getElementById\("([^"]+)"\)',html))
missing=sorted(r for r in refs if r not in c)
print('missing_ids',missing)
print('refs',len(refs))
