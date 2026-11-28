const BASE="http://127.0.0.1:8787";
const j=async(m,p,b,t)=>{const r=await fetch(BASE+p,{method:m,headers:{...(b?{"Content-Type":"application/json"}:{}),...(t?{Authorization:`Bearer ${t}`}:{})},body:b?JSON.stringify(b):undefined});return{status:r.status,body:await r.json()}};
const l=await j("POST","/api/auth/login",{email:"admin@ugadocs.ug",password:"ugadocs-admin"});const t=l.body.token;
const a=await j("GET","/api/admin/audit",null,t);
console.log("audit events",a.body.audit.length);
console.log(a.body.audit.map(e=>e.action+" @"+e.timestamp).join("\n"));
const e=await j("GET","/api/admin/emails",null,t);console.log("emails",e.body.emails.length);
