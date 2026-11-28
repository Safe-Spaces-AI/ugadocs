import io
p='server/src/hub/ui.rs'
text=io.open(p,encoding='utf-8',newline='').read()
start_marker='    <!-- Tab 5: Sovereign AI Copilot -->'
end_marker='    <!-- Tab 5: Document Migration Suite -->'
start=text.index(start_marker)
end=text.index(end_marker)
new=io.open('.qa/ai_section.html',encoding='utf-8').read().replace('\r\n','\n').replace('\n','\r\n')
if not new.endswith('\r\n'):
    new += '\r\n'
text=text[:start]+new+text[end:]
io.open(p,'w',encoding='utf-8',newline='').write(text)
print('replaced',start,end)
