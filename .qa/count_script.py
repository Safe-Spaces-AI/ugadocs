import io,re
t=io.open('audit-notes/ugadocs-5-minute-pitch-script-2026-11-19.md',encoding='utf-8').read()
spoken=' '.join(line[1:].strip() for line in t.splitlines() if line.startswith('>'))
words=re.findall(r"[A-Za-z0-9$%.,'’-]+",spoken)
print('spoken_words',len(words),'minutes_at_140',round(len(words)/140,2))
