import os,re
rows=[]
for d in os.listdir('crates'):
    p=os.path.join('crates',d)
    if not os.path.isdir(p): continue
    n=0; files=0
    for root,_,fs in os.walk(p):
        for f in fs:
            if f.endswith('.rs'):
                files+=1
                try: n+=open(os.path.join(root,f),encoding='utf-8',errors='ignore').read().count('#[test]')
                except: pass
    rows.append((n,files,d))
rows.sort(reverse=True)
for n,files,d in rows[:15]: print(f"{n:5} tests {files:4} files  {d}")
print('total crates',len(rows),'tests',sum(r[0] for r in rows))
