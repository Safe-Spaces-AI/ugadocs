import fs from "node:fs";
const BASE="http://127.0.0.1:8787";
const login=await (await fetch(BASE+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@ugadocs.ug",password:"ugadocs-admin"})})).json();
const st=JSON.parse(fs.readFileSync(".qa/stage1.json","utf8")).state;
const r=await fetch(`${BASE}/api/admin/storage/backups/${st.backupId}/download`,{headers:{Authorization:`Bearer ${login.token}`}});
const text=await r.text();
const b=JSON.parse(text);
fs.writeFileSync(".qa/backup-download.json", text);
console.log(r.status, Object.keys(b).join(","), "room_count="+b.room_count, "snapshot_count="+b.snapshot_count, "hasUEsDB="+/UEsDB/.test(text));
