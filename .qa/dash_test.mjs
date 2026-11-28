const BASE="http://127.0.0.1:8788";
async function j(m,p,b,t,h={}){const r=await fetch(BASE+p,{method:m,headers:{...(b?{"Content-Type":"application/json"}:{}),...(t?{Authorization:`Bearer ${t}`}:{}),...h},body:b?JSON.stringify(b):undefined});const ct=r.headers.get("content-type")||"";return{status:r.status,body:ct.includes("json")?await r.json():await r.text()}}
const admin=await j("POST","/api/auth/login",{email:"admin@ugadocs.ug",password:"ugadocs-admin"});const at=admin.body.token;
console.log("admin",admin.status);
const metrics0=await j("GET","/api/admin/metrics",null,at);console.log("metrics keys",Object.keys(metrics0.body).filter(k=>["users_by_status","storage_breakdown","ai_breakdown","security_summary","email_summary","active_ws_rooms"].includes(k)));
const email=`dash_${Date.now()}@ugadocs.ug`;
const created=await j("POST","/api/admin/users",{email,name:"Dashboard QA",password:"dash-pass-123",status:"active",is_admin:false,quotas:{max_documents:1,max_storage_bytes:1048576,max_ai_requests:10,max_ai_tokens:10000}},at);
console.log("create",created.status,created.body.user?.email,created.body.user?.quotas?.max_documents);
const login=await j("POST","/api/auth/login",{email,password:"dash-pass-123"});const ut=login.body.token;console.log("user login",login.status);
const d1=await j("POST","/api/documents",{title:"one.docx"},ut);console.log("doc1",d1.status);
const d2=await j("POST","/api/documents",{title:"two.docx"},ut);console.log("doc2",d2.status,d2.body.error?.code);
const ai=await j("POST","/api/ai/completions",{messages:[{role:"user",content:"rewrite: hello world"}],action:"rewrite"},at);console.log("ai",ai.status,ai.body.provider,ai.body.usage);
const aiAudit=await j("GET","/api/admin/ai/audit?provider=builtin",null,at);console.log("ai audit",aiAudit.status,aiAudit.body.count,aiAudit.body.audit?.[0]?.total_tokens);
const met=await j("GET","/api/admin/metrics",null,at);console.log("metrics",JSON.stringify({users:met.body.users_by_status,ai:met.body.ai_breakdown,storage:met.body.storage_breakdown,security:met.body.security_summary,email:met.body.email_summary,rooms:met.body.active_ws_rooms}));
await j("PUT",`/api/admin/users/${created.body.user.id}`,{status:"suspended"},at);
const old=await j("GET","/api/documents",null,ut);console.log("old token after suspend",old.status);
const relog=await j("POST","/api/auth/login",{email,password:"dash-pass-123"});console.log("relogin suspended",relog.status,relog.body.error?.code);
// produce a proxy-blocked audit entry as admin by explicit flag
const blocked=await j("GET","/api/documents",null,at,{"X-Is-Proxy":"1"});console.log("proxy blocked",blocked.status,blocked.body.error?.code);
const filtered=await j("GET","/api/admin/audit?action=security_proxy_blocked",null,at);console.log("filtered audit",filtered.status,filtered.body.audit?.length,filtered.body.audit?.every(a=>a.action.includes("proxy")));
