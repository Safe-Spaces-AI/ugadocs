import os,subprocess,collections
files=subprocess.check_output(['git','ls-files'],text=True).splitlines()
def loc(prefix,exts):
    n=0; f=0; code=0
    for rel in files:
        p=rel.replace('\\','/')
        if not p.startswith(prefix): continue
        if not any(p.endswith(e) for e in exts): continue
        try: text=open(p,encoding='utf-8',errors='ignore').read()
        except: continue
        f+=1; ls=text.splitlines(); n+=len(ls); code+=sum(1 for l in ls if l.strip() and not l.strip().startswith(('//','/*','*','#')))
    return f,n,code
for label,prefix,exts in [
 ('crates','crates/',['.rs']),('server','server/',['.rs']),('tools','tools/',['.rs']),
 ('webapp/src','webapp/src/',['.mjs','.js']),('webapp/tests','webapp/tests/',['.mjs','.js']),
 ('webapp/tools','webapp/tools/',['.mjs','.js']),('packages','packages/',['.mjs','.js','.ts']),
 ('bindings','bindings/',['.rs','.ts','.js'])]:
    f,n,c=loc(prefix,exts); print(f"{label:14} files={f:4} lines={n:7} code={c:7}")
