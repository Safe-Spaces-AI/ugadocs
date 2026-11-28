const BASE="http://127.0.0.1:8788";
const l=await (await fetch(BASE+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@ugadocs.ug",password:"ugadocs-admin"})})).json();
const email=`member_${Date.now()}@ugadocs.ug`;
const r=await fetch(BASE+"/api/admin/users",{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${l.token}`},body:JSON.stringify({email,name:"Member Tester",password:"member-pass-123",status:"active",is_admin:false})});
console.log(r.status,email);
