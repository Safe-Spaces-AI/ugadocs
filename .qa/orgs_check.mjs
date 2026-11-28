const BASE="http://127.0.0.1:8787";
const l=await (await fetch(BASE+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@ugadocs.ug",password:"ugadocs-admin"})})).json();
const o=await (await fetch(BASE+"/api/organizations",{headers:{Authorization:`Bearer ${l.token}`}})).json();
console.log(JSON.stringify((o.organizations||[]).map(x=>x.organization?.name||x.name),null,2));
