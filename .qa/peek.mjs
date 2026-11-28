import fs from "node:fs";
const BASE="http://127.0.0.1:8787";
const l=await (await fetch(BASE+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@ugadocs.ug",password:"ugadocs-admin"})})).json();
const doc=JSON.parse(fs.readFileSync(".qa/editor-doc.json","utf8"));
const r=await fetch(`${BASE}/api/rooms/${doc.room_id}/snapshot?revision=0`,{headers:{Authorization:`Bearer ${l.token}`}});
const t=await r.text();
console.log(t.slice(0,600));
