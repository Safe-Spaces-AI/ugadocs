import io
p='server/src/hub/tests.rs'
t=io.open(p,encoding='utf-8',newline='').read()
block='''

#[test]
fn suspending_a_user_revokes_sessions_and_blocks_login() {
    let temp = TempDir::new("dashboard_suspension");
    let mut store = HubStore::open(&temp.path).expect("open store");
    let (admin, _admin_session) = store
        .register_user("dash-admin@ugadocs.ug", "Dash Admin", "dash-admin-pass")
        .expect("admin");
    let (user, session) = store
        .register_user("dash-user@ugadocs.ug", "Dash User", "dash-user-pass")
        .expect("user");
    assert!(store.authenticate(&session.token).is_some());
    store
        .update_user_by_admin(&user.id, None, Some("suspended"), None, None)
        .expect("suspend");
    assert!(
        store.authenticate(&session.token).is_none(),
        "suspension must revoke live sessions"
    );
    let error = store
        .login("dash-user@ugadocs.ug", "dash-user-pass")
        .unwrap_err();
    assert!(matches!(error, StoreError::Unauthorised(_)));
    let metrics = store.get_metrics();
    assert_eq!(metrics["users_by_status"]["suspended"], 1);
    assert_eq!(metrics["users_by_status"]["admins"], 1);
    assert!(metrics["storage_breakdown"]["snapshots_bytes"].as_u64().is_some());
    assert_eq!(store.user(&admin.id).expect("admin exists").is_admin, true);
}

#[test]
fn audit_filter_reports_only_matching_entries() {
    let temp = TempDir::new("dashboard_audit_filter");
    let mut store = HubStore::open(&temp.path).expect("open store");
    let (admin, _session) = store
        .register_user("audit-admin@ugadocs.ug", "Audit Admin", "audit-admin-pass")
        .expect("admin");
    store.record_audit(
        &admin.id,
        &admin.email,
        "security_proxy_blocked",
        "platform",
        "/api/documents",
        "VPN/proxy blocked for dashboard test",
        Some("8.8.8.8"),
    );
    store.record_audit(
        &admin.id,
        &admin.email,
        "document_create",
        "document",
        "doc_test",
        "Created a document",
        None,
    );
    let filtered = store.list_audit_filtered(
        50,
        Some("proxy"),
        None,
        Some("audit-admin"),
        Some("blocked"),
    );
    assert_eq!(filtered.len(), 1);
    assert_eq!(filtered[0].action, "security_proxy_blocked");
    let none = store.list_audit_filtered(50, Some("proxy"), Some("US"), None, None);
    assert_eq!(none.len(), 1, "8.8.8.8 resolves to the US table entry");
    let no_country = store.list_audit_filtered(50, Some("proxy"), Some("UG"), None, None);
    assert!(no_country.is_empty());
}
'''.replace('\n','\r\n')
io.open(p,'w',encoding='utf-8',newline='').write(t+block)
print('tests appended')
