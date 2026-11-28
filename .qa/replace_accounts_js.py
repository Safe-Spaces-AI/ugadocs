import io
p='server/src/hub/ui.rs'
text=io.open(p,encoding='utf-8',newline='').read()
marker='    // Audit Trail'
start=text.index('    async function loadAccounts() {')
end=text.index(marker, start)+len(marker)
new=io.open('.qa/accounts.js',encoding='utf-8').read().replace('\r\n','\n').replace('\n','\r\n')
if not new.endswith('\r\n'):
    new += '\r\n'
text=text[:start]+new+text[end:]
io.open(p,'w',encoding='utf-8',newline='').write(text)
print('replaced',start,end,'new_len',len(new))
