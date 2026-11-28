import fs from "node:fs";
const BASE="http://127.0.0.1:8787";
const login=await (await fetch(BASE+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@ugadocs.ug",password:"ugadocs-admin"})})).json();
const id=JSON.parse(fs.readFileSync(".qa/stage1.json","utf8")).state.backupId;
const r=await fetch(`${BASE}/api/admin/storage/backups/${id}`,{headers:{Authorization:`Bearer ${login.token}`}});
console.log(r.status, r.headers.get("content-type"), (await r.text()).slice(0,300));
const l=await (await fetch(BASE+"/api/admin/storage/backups",{headers:{Authorization:`Bearer ${login.token}`}})).json();
console.log(JSON.stringify(l).slice(0,600));
