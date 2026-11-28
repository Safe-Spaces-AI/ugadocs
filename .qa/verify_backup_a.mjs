import fs from "node:fs"; import crypto from "node:crypto";
const BASE="http://127.0.0.1:8787";
async function j(m,p,b,t){const r=await fetch(BASE+p,{method:m,headers:{...(b?{"Content-Type":"application/json"}:{}),...(t?{Authorization:`Bearer ${t}`}:{})},body:b?JSON.stringify(b):undefined});const ct=r.headers.get("content-type")||"";return{status:r.status,body:ct.includes("json")?await r.json():Buffer.from(await r.arrayBuffer())}}
const login=await j("POST","/api/auth/login",{email:"admin@ugadocs.ug",password:"ugadocs-admin"});const t=login.body.token;
const docx=fs.readFileSync("webapp/sample.docx");
const imp=await j("POST","/api/documents/import",{title:"QA Runtime Backup.docx",file_base64:docx.toString("base64")},t);
const doc=imp.body.document;
const bak=await j("POST","/api/admin/storage/backup",{},t);
const b=bak.body.backup||bak.body;
const snap=await j("GET",`/api/rooms/${doc.room_id}/snapshot`,undefined,t);
const st={docId:doc.id,roomId:doc.room_id,backupId:b.id,hash:crypto.createHash("sha256").update(docx).digest("hex"),snapStatus:snap.status,snapBytes:snap.body.length,backup:b};
fs.writeFileSync(".qa/verify_backup.json",JSON.stringify(st,null,2));
console.log(JSON.stringify({import:imp.status,backup:bak.status,backupId:b.id,snapStatus:snap.status,snapBytes:snap.body.length,contentBytes:b.content_bytes,snapshots:b.snapshot_count,size:b.size_bytes,dr:b.dr_replication}));
