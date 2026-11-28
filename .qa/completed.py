import re,os
p='docs/tracker/completed.md'
text=open(p,encoding='utf-8',errors='ignore').read().splitlines()
rows=[l for l in text if re.match(r'^\|\s*\d+\s*\|',l)]
print('completed_rows',len(rows))
print('completed_lines',len(text))
p2='docs/tracker/pending.md'
print('pending_rows',len([l for l in open(p2,encoding='utf-8',errors='ignore') if re.match(r'^\|\s*\d+\s*\|',l)]))
p3='docs/tracker/in-progress.md'
print('in_progress_rows',len([l for l in open(p3,encoding='utf-8',errors='ignore') if re.match(r'^\|\s*\d+\s*\|',l)]))
# changelog entries
ch=open('CHANGELOG.md',encoding='utf-8',errors='ignore').read()
print('changelog_h2',len(re.findall(r'^## ',ch,re.M)))
