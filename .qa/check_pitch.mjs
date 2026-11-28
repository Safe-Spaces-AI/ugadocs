const BASE="http://127.0.0.1:8787";
const l=await (await fetch(BASE+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@ugadocs.ug",password:"ugadocs-admin"})})).json();
const m=await (await fetch(BASE+"/api/admin/misuse/incidents",{headers:{Authorization:`Bearer ${l.token}`}})).json();
console.log(JSON.stringify(m.incidents.map(i=>({actor:i.actor_email,type:i.incident_type,severity:i.severity,status:i.status})),null,2));
const met=await (await fetch(BASE+"/api/admin/metrics",{headers:{Authorization:`Bearer ${l.token}`}})).json();
console.log(JSON.stringify({users:met.users_by_status,docs:met.total_documents,security:met.security_summary,email:met.email_summary,orgs:met.organizations,tickets:met.open_support_tickets},null,2));
