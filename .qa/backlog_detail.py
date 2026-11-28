import re
rows=[]
for line in open('docs/109-BACKLOG.md',encoding='utf-8'):
    if re.match(r'^\|\s*\d+\s*\|',line):
        p=line.split('|')
        if len(p)>=9: rows.append({'num':p[1].strip(),'id':p[2].strip(),'lane':p[3].strip(),'what':p[4].strip(),'pri':p[5].strip(),'eff':p[6].strip(),'status':p[7].strip()})
print('P0 rows:')
for r in rows:
    if r['pri']=='P0': print(r['num'],r['id'],r['status'][:80],'|',r['what'][:100])
print('\nLast 8 rows:')
for r in rows[-8:]: print(r['num'],r['id'],r['pri'],r['status'][:60],'|',r['what'][:80])
print('\nEffort distribution:')
from collections import Counter
print(Counter(r['eff'] for r in rows))
