const BASE="http://127.0.0.1:8787";
async function j(m,p,b,t){const r=await fetch(BASE+p,{method:m,headers:{...(b?{"Content-Type":"application/json"}:{}),...(t?{Authorization:`Bearer ${t}`}:{})},body:b?JSON.stringify(b):undefined});return{status:r.status,body:await r.json()}}
const login=await j("POST","/api/auth/login",{email:"admin@ugadocs.ug",password:"ugadocs-admin"});const t=login.body.token;
async function cfg(extra){return j("PUT","/api/admin/email/config",{enabled:true,smtp_host:"127.0.0.1",smtp_port:2525,smtp_user:"",smtp_pass:"",smtp_tls:false,from_name:"QA",from_email:"qa@ugadocs.ug",...extra},t)}
async function send(label){const r=await j("POST","/api/admin/emails/test",{to:"recipient@example.ug"},t);console.log(label,"http="+r.status,"status="+JSON.stringify(r.body.status));}
await cfg({});
await send("plain/550");
await cfg({smtp_tls:true});
await send("starttls/454");
await cfg({smtp_tls:false,smtp_user:"qa-user",smtp_pass:"qa-pass"});
await send("auth/535");
const log=await j("GET","/api/admin/emails",null,t);console.log("email log",JSON.stringify(log.body.emails.map(e=>({status:e.status,error:e.error}))))
