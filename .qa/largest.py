import subprocess, os, collections
files=subprocess.check_output(['git','ls-files'],text=True).splitlines()
rows=[]
for rel in files:
    p=rel.replace('\\','/')
    if os.path.isfile(p):
        rows.append((os.path.getsize(p),p))
rows.sort(reverse=True)
print('LARGEST TRACKED FILES')
for size,p in rows[:15]: print(f"{size/1048576:7.1f} MB  {p}")
print('\nOTHER-EXT FILES BY SIZE')
for size,p in rows:
    ext=os.path.splitext(p)[1].lower()
    if ext not in {'.rs','.mjs','.js','.cjs','.html','.css','.md','.py','.yml','.yaml','.toml','.json','.sh','.ps1','.txt','.sql','.png','.jpg','.jpeg','.gif','.webp','.ico','.woff','.woff2','.ttf','.otf','.wasm','.pdf','.docx','.doc','.zip','.bin'}:
        print(f"{size/1048576:7.1f} MB  {p}")
        if size < 100000: break
