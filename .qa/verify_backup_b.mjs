import fs from "node:fs"; import crypto from "node:crypto";
const BASE="http://127.0.0.1:8787"; const st=JSON.parse(fs.readFileSync(".qa/verify_backup.json","utf8"));
async function j(m,p,b,t){const r=await fetch(BASE+p,{method:m,headers:{...(b?{"Content-Type":"application/json"}:{}),...(t?{Authorization:`Bearer ${t}`}:{})},body:b?JSON.stringify(b):undefined});const ct=r.headers.get("content-type")||"";return{status:r.status,body:ct.includes("json")?await r.json():Buffer.from(await r.arrayBuffer())}}
const login=await j("POST","/api/auth/login",{email:"admin@ugadocs.ug",password:"ugadocs-admin"});const t=login.body.token;
const before=await j("GET",`/api/rooms/${st.roomId}/snapshot`,undefined,t);
console.log("before restore",before.status,JSON.stringify(before.body).slice(0,120));
const restore=await j("POST","/api/admin/storage/restore",{backup_id:st.backupId},t);
console.log("restore",restore.status,JSON.stringify({snapshots:restore.body.snapshots_restored,sessions:restore.body.sessions_preserved,metadataOnly:restore.body.metadata_only,message:restore.body.message}));
const after=await j("GET",`/api/rooms/${st.roomId}/snapshot`,undefined,t);
const hash=crypto.createHash("sha256").update(after.body).digest("hex");
console.log("after restore",after.status,"bytes="+after.body.length,"hashMatch="+(hash===st.hash));
const docs=await j("GET","/api/documents",undefined,t);console.log("same token documents",docs.status,docs.body.documents?.length);
const emails=await j("GET","/api/admin/emails",null,t);console.log("email log preserved",emails.status,emails.body.emails?.length);
const audit=await j("GET","/api/admin/audit",null,t);console.log("audit events",audit.body.audit?.length,"hasRestore",audit.body.audit?.some(a=>a.action==="system_backup_restored"));
