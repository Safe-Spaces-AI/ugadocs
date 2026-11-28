import json
s=json.load(open('.qa/project_stats.json',encoding='utf-8'))
print('FILES',s['tracked_files'],'MB',s['tracked_mb'],'LINES',s['text_lines'])
print('\nLANG code/files:')
for k,v in s['languages'].items():
    print(f"  {k:12} files={v['files']:5} code={v['code']:8} total={v['lines']:8} mb={v['bytes']/1048576:7.1f}")
print('\nBACKLOG rows',s['backlog']['rows'])
print(' status',dict(s['backlog']['status']))
print(' priority',dict(s['backlog']['priority']))
print(' lanes',dict(s['backlog']['lane']))
print('\nDOCS',s['docs'])
print('\nGIT',{k:v for k,v in s['git'].items() if k!='authors'})
print(' authors',s['git']['authors'])
print('\nCI:')
for w in s['ci']:
    print(' ',w['name'],'lines',w['lines'],'jobs',w['jobs'])
print('\nDEPS',s['deps'])
print('ARTIFACTS',s['artifacts'])
print('FIXTURES',s['fixtures'])
print('\nTOP DIRS:')
for k,v in s['top_dirs'].items():
    print(f"  {k:14} files={v['files']:5} mb={v['bytes']/1048576:7.1f}")
