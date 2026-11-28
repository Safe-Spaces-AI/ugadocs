import io
p='server/src/hub/ui.rs'
text=io.open(p,encoding='utf-8',newline='').read()
start_marker='    <!-- Tab 2: Account Management Suite -->'
end_marker='    <!-- Tab 3: Security & Activity Audit Trail -->'
start=text.index(start_marker)
end=text.index(end_marker)
new=io.open('.qa/accounts_section.html',encoding='utf-8').read().replace('\r\n','\n').replace('\n','\r\n')
if not new.endswith('\r\n'):
    new += '\r\n'
text=text[:start]+new+text[end:]
io.open(p,'w',encoding='utf-8',newline='').write(text)
print('replaced', start, end, 'new_len', len(new))
