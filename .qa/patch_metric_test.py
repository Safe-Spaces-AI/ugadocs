import io
p='server/src/hub/tests.rs'
t=io.open(p,encoding='utf-8',newline='').read()
t=t.replace('    assert_eq!(metrics["users_by_status"]["suspended"], 1);\r\n    assert_eq!(metrics["users_by_status"]["admins"], 1);', '    assert_eq!(metrics["users_by_status"]["suspended"].as_u64(), Some(1));\r\n    assert_eq!(metrics["users_by_status"]["admins"].as_u64(), Some(1));',1)
t=t.replace('    assert_eq!(store.user(&admin.id).expect("admin exists").is_admin, true);', '    assert!(store.user(&admin.id).expect("admin exists").is_admin);',1)
io.open(p,'w',encoding='utf-8',newline='').write(t)
print('patched')
