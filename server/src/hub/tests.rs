// SPDX-License-Identifier: Apache-2.0

//! Unit and integration tests for `opendoc-hub` (accounts, workspaces, RBAC, quotas, Ed25519
//! room grants, AI proxy, and single-port HTTP + WebSocket room multiplexing).

use std::io::{Read as _, Write as _};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use casual_doc_edit::access::Capabilities;
use casual_doc_transaction::codec::encode_frame;
use casual_doc_transaction::protocol::{
    ClientMessage, GrantToken, Identity, Join, PROTOCOL_VERSION, Resume, ResumeKey, Revision,
    ServerMessage,
};

use crate::access::{GrantVerifier as _, JwtVerifier};
use crate::hub::ai::{self, AI_CONTRACT_VERSION, AiCompletionRequest, AiMessage};
use crate::hub::crypto::{HubSigningKey, RoomGrantClaims, hash_password, sha256, verify_password};
use crate::hub::http::HubServer;
use crate::hub::store::{AccountQuotas, AiServerConfig, HubStore, StoreError, unix_seconds};
use crate::transport::Frames;
use crate::websocket::{self, Framed, Role, Unframed};

static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(prefix: &str) -> Self {
        let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let path = std::env::temp_dir().join(format!("opendoc_hub_{prefix}_{pid}_{id}"));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

#[test]
fn sha256_matches_nist_vectors_and_password_hash_verifies() {
    let empty = sha256(b"");
    assert_eq!(
        empty[..4],
        [0xe3, 0xb0, 0xc4, 0x42],
        "empty SHA-256 prefix must match FIPS 180-4"
    );
    let abc = sha256(b"abc");
    assert_eq!(
        abc[..4],
        [0xba, 0x78, 0x16, 0xbf],
        "'abc' SHA-256 prefix must match FIPS 180-4"
    );

    let salt = "salt_test_123";
    let digest = hash_password("correct-horse-battery-staple", salt);
    assert!(digest.starts_with("pbkdf2-sha256$"));
    assert!(verify_password(
        "correct-horse-battery-staple",
        salt,
        &digest
    ));
    assert!(!verify_password("wrong-password", salt, &digest));
}

#[test]
fn ed25519_hub_signing_key_mints_jwt_accepted_by_relay_verifier() {
    let dir = TempDir::new("jwt");
    let key_path = dir.path.join("hub.key");
    let key = HubSigningKey::load_or_create(&key_path).expect("generate key");
    let reloaded = HubSigningKey::load_or_create(&key_path).expect("reload key");
    assert_eq!(key.public_key_bytes(), reloaded.public_key_bytes());

    let exp = unix_seconds() + 600;
    let token = key
        .mint_room_grant(&RoomGrantClaims {
            sub: "usr_1".to_owned(),
            aud: "room-alpha".to_owned(),
            exp,
            role: "editor".to_owned(),
            name: Some("Ada Lovelace".to_owned()),
            initials: Some("AL".to_owned()),
            color: Some("#2563eb".to_owned()),
        })
        .expect("mint grant");

    let verifier = JwtVerifier::new(&key.public_key_bytes(), "room-alpha").expect("verifier");
    let grant_tok = GrantToken::new(token).expect("valid GrantToken");
    let verified = verifier
        .verify(&grant_tok)
        .expect("relay JwtVerifier must accept hub-minted Ed25519 JWT");
    assert_eq!(verified.capabilities, Capabilities::editor());
    assert_eq!(verified.subject.as_str(), "usr_1");
}

#[test]
fn store_enforces_account_quotas_and_rbac_hierarchy() {
    let dir = TempDir::new("store");
    let mut store = HubStore::open(&dir.path).expect("open store");

    let (alice, _) = store
        .register_user("alice@example.org", "Alice", "password123")
        .expect("register alice");
    let (bob, _) = store
        .register_user("bob@example.org", "Bob", "password123")
        .expect("register bob");

    // Set Alice's document quota to 1 and storage quota to 16 bytes
    store
        .update_profile(
            &alice.id,
            None,
            None,
            None,
            Some(AccountQuotas {
                max_documents: 1,
                max_storage_bytes: 16,
                max_ai_requests: 1,
                max_ai_tokens: 100,
            }),
        )
        .expect("update quotas");

    let doc = store
        .create_document_in_room(
            &alice.id,
            "Spec v1",
            None,
            None,
            Some("room_spec"),
            b"hello world",
        )
        .expect("create first doc within quota");

    // Second document must be refused by document count quota
    let second = store.create_document(&alice.id, "Spec v2", None, None, b"");
    assert!(
        second.is_err(),
        "second document must fail when max_documents == 1"
    );

    // Oversized snapshot must be refused by storage quota
    let oversized = store.publish_snapshot(Some(&alice.id), "room_spec", 2, &[0u8; 64]);
    assert!(
        oversized.is_err(),
        "snapshot exceeding max_storage_bytes must fail"
    );

    // RBAC: Bob has no access while restricted
    assert_eq!(store.resolve_document_role(&doc, Some(&bob.id)), None);

    // Grant Bob 'suggester' role via email and set public_role to 'viewer'
    let updated_doc = store
        .update_document_sharing(
            &alice.id,
            &doc.id,
            Some("bob@example.org"),
            Some("suggester"),
            Some("viewer"),
        )
        .expect("grant bob suggester");

    assert_eq!(
        store
            .resolve_document_role(&updated_doc, Some(&bob.id))
            .as_deref(),
        Some("suggester")
    );
    // Unauthenticated guest gets public_role ('viewer')
    assert_eq!(
        store.resolve_document_role(&updated_doc, None).as_deref(),
        Some("viewer")
    );

    // AI quota check: 1st request allowed, 2nd refused
    store
        .check_ai_quota(&alice.id, 10)
        .expect("first AI request within quota");
    store
        .record_ai_usage(
            &alice.id,
            "summarise",
            "builtin",
            "opendoc-local-assistant-v1",
            10,
            15,
            "ok",
        )
        .expect("record AI usage");
    let second_ai = store.check_ai_quota(&alice.id, 10);
    assert!(
        second_ai.is_err(),
        "second AI request must fail when max_ai_requests == 1"
    );
}

#[test]
fn ai_builtin_and_openai_upstream_proxy_work() {
    let cfg = AiServerConfig::default();
    let test_req = AiCompletionRequest {
        contract_version: AI_CONTRACT_VERSION,
        model: String::new(),
        messages: vec![AiMessage {
            role: "user".to_owned(),
            content: "Reply with the single word OK.".to_owned(),
        }],
        temperature: Some(0.0),
        max_tokens: Some(16),
        action: Some("test".to_owned()),
        document_id: None,
    };
    let resp = ai::complete(&cfg, &test_req, None).expect("builtin test completion");
    assert_eq!(resp.content, "OK");

    // Spin up a mock local OpenAI-compatible server on 127.0.0.1:0
    let mock_listener = TcpListener::bind("127.0.0.1:0").expect("bind mock openai");
    let mock_addr = mock_listener.local_addr().expect("mock local_addr");
    std::thread::spawn(move || {
        if let Ok((mut s, _)) = mock_listener.accept() {
            let mut buf = [0u8; 4096];
            let _ = s.read(&mut buf);
            let body = r#"{"choices":[{"message":{"content":"Mocked OpenAI completion."}}]}"#;
            let reply = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = s.write_all(reply.as_bytes());
        }
    });

    let openai_cfg = AiServerConfig {
        enabled: true,
        provider: "openai".to_owned(),
        base_url: format!("http://{mock_addr}/v1"),
        api_key: "sk-test-key".to_owned(),
        model: "gpt-4o-mini".to_owned(),
        default_edit_mode: "suggest".to_owned(),
    };
    let rewrite_req = AiCompletionRequest {
        contract_version: AI_CONTRACT_VERSION,
        model: "gpt-4o-mini".to_owned(),
        messages: vec![AiMessage {
            role: "user".to_owned(),
            content: "Rewrite: hello world".to_owned(),
        }],
        temperature: Some(0.2),
        max_tokens: Some(64),
        action: Some("rewrite".to_owned()),
        document_id: None,
    };
    let upstream_resp =
        ai::complete(&openai_cfg, &rewrite_req, None).expect("upstream openai completion");
    assert_eq!(upstream_resp.content, "Mocked OpenAI completion.");
}

#[test]
fn full_http_and_websocket_room_collaboration_round_trip() {
    let dir = TempDir::new("e2e");
    let server = HubServer::open(&dir.path, None).expect("open HubServer");
    let addr = server.spawn_on("127.0.0.1:0").expect("spawn HubServer");

    // 1. Register user via HTTP
    let (status, reg_json) = http_json(
        addr,
        "POST",
        "/api/auth/register",
        None,
        Some(
            r#"{"email":"ada@example.org","password":"password123","display_name":"Ada Lovelace"}"#,
        ),
    );
    assert_eq!(status, 201);
    let session_token = reg_json["token"]
        .as_str()
        .expect("session token")
        .to_owned();

    // 2. Create collaborative room via /api/rooms/share
    let (status, share_json) = http_json(
        addr,
        "POST",
        "/api/rooms/share",
        Some(&session_token),
        Some(
            r#"{"title":"Analytical Engine Notes","room_id":"engine_room","link_access":"editor"}"#,
        ),
    );
    assert_eq!(status, 200);
    assert_eq!(share_json["room_id"], "engine_room");
    assert_eq!(share_json["link_access"], "editor");

    // A second account must not receive an owner grant by naming the first account's room.
    let (attacker_status, attacker_json) = http_json(
        addr,
        "POST",
        "/api/auth/register",
        None,
        Some(
            r#"{"email":"mallory@example.org","password":"password123","display_name":"Mallory"}"#,
        ),
    );
    assert_eq!(attacker_status, 201);
    let attacker_token = attacker_json["token"].as_str().expect("attacker token");
    let (attack_status, _) = http_json(
        addr,
        "POST",
        "/api/rooms/share",
        Some(attacker_token),
        Some(r#"{"room_id":"engine_room","link_access":"editor"}"#),
    );
    assert_eq!(
        attack_status, 403,
        "unrelated user must not mint an owner grant"
    );

    // Session tokens in query strings are not accepted.
    let (query_auth_status, _) = http_json(
        addr,
        "GET",
        &format!("/api/workspaces?token={session_token}"),
        None,
        None,
    );
    assert_eq!(query_auth_status, 401);

    // Omitted sharing permission must remain private.
    let (private_status, private_json) = http_json(
        addr,
        "POST",
        "/api/rooms/share",
        Some(&session_token),
        Some(r#"{"title":"Private room","room_id":"private_engine_room"}"#),
    );
    assert_eq!(private_status, 200);
    assert_eq!(private_json["link_access"], "restricted");

    // 3. Mint room grant via /api/rooms/engine_room/grant
    let (status, grant_json) = http_json(
        addr,
        "POST",
        "/api/rooms/engine_room/grant",
        Some(&session_token),
        Some("{}"),
    );
    assert_eq!(status, 200);
    let room_jwt = grant_json["token"].as_str().expect("room jwt").to_owned();
    let identity_str = grant_json["identity"]
        .as_str()
        .expect("identity")
        .to_owned();

    // 4. Post room chat with @AI co-pilot trigger
    let (status, chat_json) = http_json(
        addr,
        "POST",
        "/api/rooms/engine_room/chat",
        Some(&session_token),
        Some(r#"{"body":"@AI summarize our plan for the Analytical Engine."}"#),
    );
    assert_eq!(status, 201);
    let messages = chat_json["messages"].as_array().expect("messages array");
    assert_eq!(
        messages.len(),
        2,
        "room chat with @AI must record both user message and OpenDoc AI reply"
    );
    assert_eq!(messages[1]["author"]["name"], "OpenDoc AI");

    // 5. Connect over WebSocket to `/ws/rooms/engine_room` and complete the relay Join handshake
    let mut ws_stream = TcpStream::connect(addr).expect("connect ws");
    ws_stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .expect("set timeout");
    let nonce = [7u8; 16];
    let leftover = websocket::connect(&mut ws_stream, "127.0.0.1", "/ws/rooms/engine_room", nonce)
        .expect("websocket upgrade on /ws/rooms/engine_room");
    let mut writer = Framed::new(ws_stream.try_clone().expect("clone"), Role::Client);
    let mut frames = Frames::new(Unframed::new(ws_stream, Role::Client, leftover));

    let join_msg = ClientMessage::Join(Join {
        profile: None,
        protocol: PROTOCOL_VERSION,
        identity: Identity::new(identity_str).expect("valid identity"),
        grant: Some(GrantToken::new(room_jwt).expect("valid GrantToken")),
        resume: Some(Resume {
            key: ResumeKey::new("ada-key-1").expect("valid resume key"),
            revision: Revision::default(),
        }),
    });
    writer
        .write_all(&encode_frame(&join_msg))
        .expect("send Join");
    writer.flush().expect("flush Join");

    let server_msg: ServerMessage = frames.next_frame().expect("read ServerMessage");
    match server_msg {
        ServerMessage::Welcome { capabilities, .. } => {
            assert_eq!(capabilities, Capabilities::owner());
        }
        other => panic!("expected ServerMessage::Welcome, got {other:?}"),
    }

    // An explicit restricted selection must revoke a previously public link.
    let (restrict_status, restricted_json) = http_json(
        addr,
        "POST",
        "/api/rooms/share",
        Some(&session_token),
        Some(r#"{"room_id":"engine_room","link_access":"restricted"}"#),
    );
    assert_eq!(restrict_status, 200);
    assert_eq!(restricted_json["link_access"], "restricted");
}

fn http_json(
    addr: std::net::SocketAddr,
    method: &str,
    path: &str,
    bearer: Option<&str>,
    body: Option<&str>,
) -> (u16, serde_json::Value) {
    let mut stream = TcpStream::connect(addr).expect("connect http");
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .expect("timeout");
    let payload = body.unwrap_or("");
    let auth_hdr = bearer.map_or_else(String::new, |t| format!("Authorization: Bearer {t}\r\n"));
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\n{auth_hdr}Content-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    stream.write_all(req.as_bytes()).expect("write request");
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).expect("read response");
    let text = String::from_utf8_lossy(&resp);
    let (head, resp_body) = text.split_once("\r\n\r\n").expect("split response");
    let status: u16 = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse().ok())
        .unwrap_or(500);
    let json = serde_json::from_str(resp_body).unwrap_or_else(|_| serde_json::json!({}));
    (status, json)
}

#[test]
fn backup_archive_restores_document_bytes_after_disk_loss() {
    let temp = TempDir::new("backup_content");
    let mut store = HubStore::open(&temp.path).expect("open store");
    let (admin, _session) = store
        .register_user("qa-backup@ugadocs.ug", "QA Backup", "qa-backup-pass")
        .expect("register");
    let doc = store
        .create_document(&admin.id, "QA.docx", None, None, b"SEED-BYTES")
        .expect("create document");
    store
        .publish_snapshot(Some(&admin.id), &doc.room_id, 1, b"REVISION-ONE")
        .expect("publish snapshot");

    let backup = store
        .create_backup(&admin.id, "qa-backup@ugadocs.ug")
        .expect("create backup");
    assert_eq!(backup.schema_version, 2);
    assert_eq!(backup.snapshot_count, 2, "seed + revision");
    assert!(backup.content_bytes >= 20);
    assert!(
        backup.primary_uri.is_none(),
        "local driver writes no object"
    );

    // Simulate the loss the backup exists for.
    std::fs::remove_dir_all(temp.path.join("snapshots")).expect("remove snapshots");
    std::fs::remove_dir_all(temp.path.join("rooms")).expect("remove rooms");
    let missing = store.read_snapshot(&doc.room_id, 0, true).unwrap_err();
    assert!(matches!(missing, StoreError::NotFound(_)));

    let summary = store
        .restore_backup(&admin.id, "qa-backup@ugadocs.ug", &backup.id, false)
        .expect("restore content-complete archive");
    assert_eq!(summary["snapshots_restored"], 2);
    assert_eq!(summary["metadata_only"], false);

    let (seed, _) = store
        .read_snapshot(&doc.room_id, 0, true)
        .expect("seed restored");
    assert_eq!(seed, b"SEED-BYTES");
    let (revision, _) = store
        .read_snapshot(&doc.room_id, 1, false)
        .expect("revision restored");
    assert_eq!(revision, b"REVISION-ONE");
}

#[test]
fn legacy_metadata_only_restore_requires_explicit_opt_in() {
    let temp = TempDir::new("backup_legacy");
    let mut store = HubStore::open(&temp.path).expect("open store");
    let (admin, _session) = store
        .register_user("qa-legacy@ugadocs.ug", "QA Legacy", "qa-legacy-pass")
        .expect("register");
    let legacy = serde_json::json!({
        "backup_id": "bak_legacy",
        "state_json": "{}",
    })
    .to_string();
    let error = store
        .restore_backup_bytes(
            &admin.id,
            "qa-legacy@ugadocs.ug",
            legacy.as_bytes(),
            Some("bak_legacy"),
            false,
        )
        .unwrap_err();
    assert!(matches!(error, StoreError::BadRequest(_)));
    assert!(error.to_string().contains("legacy metadata-only"));
}

#[test]
fn ai_provider_without_base_url_is_not_silently_local() {
    let config = AiServerConfig {
        enabled: true,
        provider: "openai".to_string(),
        base_url: String::new(),
        model: "gpt-4o-mini".to_string(),
        api_key: String::new(),
        default_edit_mode: "suggest".to_string(),
    };
    let request = AiCompletionRequest {
        contract_version: AI_CONTRACT_VERSION,
        model: String::new(),
        messages: vec![AiMessage {
            role: "user".to_string(),
            content: "rewrite: hello".to_string(),
        }],
        temperature: None,
        max_tokens: None,
        action: Some("rewrite".to_string()),
        document_id: None,
    };
    let (code, _message) = ai::complete(&config, &request, None).unwrap_err();
    assert_eq!(code, "provider_misconfigured");
}

#[test]
fn suspending_a_user_revokes_sessions_and_blocks_login() {
    let temp = TempDir::new("dashboard_suspension");
    let mut store = HubStore::open(&temp.path).expect("open store");
    let (_admin, _admin_session) = store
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
    assert_eq!(metrics["users_by_status"]["suspended"].as_u64(), Some(1));
    assert_eq!(metrics["users_by_status"]["admins"].as_u64(), Some(1));
    assert!(
        metrics["storage_breakdown"]["snapshots_bytes"]
            .as_u64()
            .is_some()
    );
    assert!(metrics["users_by_status"]["admins"].as_u64().unwrap_or(0) >= 1);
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
