const BASE="http://127.0.0.1:8788";
const l=await (await fetch(BASE+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@ugadocs.ug",password:"ugadocs-admin"})})).json();
const r=await fetch(BASE+"/api/ai/completions",{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${l.token}`},body:JSON.stringify({messages:[{role:"user",content:"rewrite: test"}],action:"rewrite"})});
console.log(r.status, (await r.json()).usage);
