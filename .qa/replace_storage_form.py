import io
p='server/src/hub/ui.rs'
text=io.open(p,encoding='utf-8',newline='').read()
start_marker='        <form id="storage-config-form" style="margin-top:16px;">'
start=text.index(start_marker)
end=text.index('        </form>',start)+len('        </form>')
new=io.open('.qa/storage_form.html',encoding='utf-8').read().replace('\r\n','\n').replace('\n','\r\n')
if not new.endswith('\r\n'):
    new += '\r\n'
text=text[:start]+new+text[end:]
io.open(p,'w',encoding='utf-8',newline='').write(text)
print('replaced',start,end)
