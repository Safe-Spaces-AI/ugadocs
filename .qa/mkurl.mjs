import fs from "node:fs";
const BASE="http://127.0.0.1:8787";
const login=await (await fetch(BASE+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@ugadocs.ug",password:"ugadocs-admin"})})).json();
const st=JSON.parse(fs.readFileSync(".qa/verify_backup.json","utf8"));
const doc=encodeURIComponent(`/api/rooms/${st.roomId}/snapshot?token=${login.token}`);
const url=`${BASE}/editor.html?room=${st.roomId}&document=${doc}&name=${encodeURIComponent("QA Runtime Backup.docx")}`;
fs.writeFileSync(".qa/editor_url.txt",url);
console.log(url.slice(0,220));
