const BASE="http://127.0.0.1:8787";
const l=await (await fetch(BASE+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@ugadocs.ug",password:"ugadocs-admin"})})).json();
const list=await (await fetch(BASE+"/api/documents",{headers:{Authorization:`Bearer ${l.token}`}})).json();
for (const item of list.documents) {
  const id=item.document.id;
  const r=await fetch(`${BASE}/api/documents/${id}/acl`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${l.token}`},body:JSON.stringify({link_access:"restricted"})});
  console.log(item.document.name, r.status);
}

