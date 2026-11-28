const BASE="http://127.0.0.1:8787";
async function j(m,p,b,t){const r=await fetch(BASE+p,{method:m,headers:{...(b?{"Content-Type":"application/json"}:{}),...(t?{Authorization:`Bearer ${t}`}:{})},body:b?JSON.stringify(b):undefined});return{status:r.status,body:await r.json()}}
const l=await j("POST","/api/auth/login",{email:"admin@ugadocs.ug",password:"ugadocs-admin"});const t=l.body.token;const uid=l.body.user.id;
console.log("admin",uid);
const q=await j("PUT",`/api/admin/users/${uid}`,{quotas:{max_documents:100,max_storage_bytes:268435456,max_ai_requests:1,max_ai_tokens:2000000}},t);
console.log("quota set",q.status,q.body.user?.usage);
const body={contract_version:1,messages:[{role:"user",content:"rewrite: the ministry will publish the budget"}],action:"rewrite"};
const r1=await j("POST","/api/ai/completions",body,t);console.log("first",r1.status,r1.body.provider,JSON.stringify(r1.body.content||r1.body.error).slice(0,120));
const r2=await j("POST","/api/ai/completions",body,t);console.log("second",r2.status,JSON.stringify(r2.body).slice(0,160));
const q2=await j("PUT",`/api/admin/users/${uid}`,{quotas:{max_documents:100,max_storage_bytes:268435456,max_ai_requests:1000,max_ai_tokens:2000000}},t);
const cfg=await j("PUT","/api/admin/ai/config",{enabled:true,provider:"openai",base_url:"",model:"gpt-4o-mini",api_key:"",default_edit_mode:"suggest"},t);
console.log("ai cfg",cfg.status,cfg.body.provider,JSON.stringify(cfg.body.base_url));
const r3=await j("POST","/api/ai/completions",body,t);
console.log("fallback",r3.status,"provider="+r3.body.provider,"model="+r3.body.model,"content="+JSON.stringify((r3.body.content||"").slice(0,100)));
