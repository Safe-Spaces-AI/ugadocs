// SPDX-License-Identifier: Apache-2.0

//! Single-port HTTP + WebSocket server for `opendoc-hub`.

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;

use crate::access::role_capabilities;
use crate::hub::ai::{self, AiCompletionRequest, AiMessage};
use crate::hub::crypto::{HubSigningKey, RoomGrantClaims, generate_id};
use crate::hub::geo::{self, NetworkOrigin};
use crate::hub::rooms::RoomRegistry;
use crate::hub::store::{
    AiServerConfig, AuthorSummary, DocCollabConfig, DocumentRecord, HubStore, OrgQuotas,
    RoomChatMessage, SecuritySettingsConfig, StorageConfig, StoreError, UserAccount, unix_seconds,
};
use crate::hub::ui::DASHBOARD_HTML;

/// Maximum HTTP header size accepted on a single request (64 KiB).
const MAX_HTTP_HEADER_BYTES: usize = 64 * 1024;
/// Maximum HTTP request body size accepted (32 MiB, sufficient for DOCX/snapshot uploads).
const MAX_HTTP_BODY_BYTES: usize = 32 * 1024 * 1024;
/// Default room JWT lifetime in seconds (1 hour).
const DEFAULT_ROOM_JWT_TTL_SECS: u64 = 3600;

/// Shared state for a running `opendoc-hub` server.
#[derive(Debug)]
pub struct HubServer {
    /// Persistent account/workspace/document/AI store.
    pub store: Arc<Mutex<HubStore>>,
    /// Multi-room WebSocket relay registry.
    pub rooms: Arc<RoomRegistry>,
    /// Ed25519 signing key for room access JWTs.
    pub signing_key: Arc<HubSigningKey>,
    /// Optional path to the static `webapp/` directory.
    pub webapp_dir: Option<PathBuf>,
}

/// Parsed HTTP request.
#[derive(Debug)]
struct HttpRequest {
    method: String,
    path: String,
    query: String,
    headers: BTreeMap<String, String>,
    body: Vec<u8>,
    peer_addr: Option<String>,
}

/// Outbound HTTP response.
#[derive(Debug)]
struct HttpResponse {
    status: u16,
    reason: &'static str,
    content_type: &'static str,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpResponse {
    fn json(status: u16, value: &serde_json::Value) -> Self {
        let reason = match status {
            200 => "OK",
            201 => "Created",
            204 => "No Content",
            400 => "Bad Request",
            401 => "Unauthorized",
            403 => "Forbidden",
            404 => "Not Found",
            409 => "Conflict",
            413 => "Payload Too Large",
            429 => "Too Many Requests",
            _ => "Internal Server Error",
        };
        Self {
            status,
            reason,
            content_type: "application/json; charset=utf-8",
            headers: Vec::new(),
            body: value.to_string().into_bytes(),
        }
    }

    fn error(status: u16, code: &str, message: &str) -> Self {
        Self::json(
            status,
            &serde_json::json!({
                "error": {
                    "code": code,
                    "message": message,
                }
            }),
        )
    }

    fn store_err(err: &StoreError) -> Self {
        match err {
            StoreError::BadRequest(msg) => Self::error(400, "bad_request", msg),
            StoreError::Unauthorised(msg) => Self::error(401, "unauthorized", msg),
            StoreError::Forbidden(msg) => Self::error(403, "forbidden", msg),
            StoreError::NotFound(msg) => Self::error(404, "not_found", msg),
            StoreError::QuotaExceeded { code, message } => Self::error(429, code, message),
            StoreError::Io(msg) => Self::error(500, "io_error", msg),
        }
    }

    fn bytes(status: u16, content_type: &'static str, body: Vec<u8>) -> Self {
        let reason = match status {
            200 => "OK",
            204 => "No Content",
            404 => "Not Found",
            _ => "OK",
        };
        Self {
            status,
            reason,
            content_type,
            headers: Vec::new(),
            body,
        }
    }

    fn redirect(status: u16, location: &str) -> Self {
        Self {
            status,
            reason: match status {
                301 => "Moved Permanently",
                307 => "Temporary Redirect",
                308 => "Permanent Redirect",
                _ => "Found",
            },
            content_type: "text/plain",
            headers: vec![("Location".to_string(), location.to_string())],
            body: Vec::new(),
        }
    }

    fn with_header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }
}

impl HubServer {
    /// Opens or initializes a [`HubServer`] backed by `data_dir` and optionally serving static
    /// editor assets from `webapp_dir`.
    ///
    /// # Errors
    ///
    /// Returns an error if `data_dir`, the signing key, the store, or the room registry cannot
    /// be initialized.
    pub fn open(data_dir: &Path, webapp_dir: Option<PathBuf>) -> Result<Arc<Self>, String> {
        std::fs::create_dir_all(data_dir)
            .map_err(|e| format!("failed to create hub data directory: {e}"))?;
        let key_path = data_dir.join("hub_ed25519.key");
        let signing_key = Arc::new(
            HubSigningKey::load_or_create(&key_path)
                .map_err(|e| format!("failed to initialize Ed25519 key: {e}"))?,
        );
        let store =
            HubStore::open(data_dir).map_err(|e| format!("failed to open HubStore: {e}"))?;
        let rooms = Arc::new(RoomRegistry::new(
            &data_dir.join("rooms"),
            signing_key.public_key_bytes(),
        )?);
        Ok(Arc::new(Self {
            store: Arc::new(Mutex::new(store)),
            rooms,
            signing_key,
            webapp_dir,
        }))
    }

    /// Binds a [`TcpListener`] on `addr` and spawns a background accept loop, returning the bound
    /// local [`SocketAddr`].
    ///
    /// # Errors
    ///
    /// Returns an error if binding fails.
    pub fn spawn_on(self: &Arc<Self>, addr: &str) -> Result<SocketAddr, String> {
        let listener =
            TcpListener::bind(addr).map_err(|e| format!("failed to bind {addr}: {e}"))?;
        let local_addr = listener
            .local_addr()
            .map_err(|e| format!("failed to query local_addr: {e}"))?;
        let server = Arc::clone(self);
        std::thread::spawn(move || {
            let _ = server.accept_loop(&listener);
        });
        Ok(local_addr)
    }

    /// Runs the blocking connection accept loop on `listener`.
    ///
    /// Spawns a background periodic maintenance worker to execute automated daily DR backups,
    /// quota monitoring, and system maintenance.
    ///
    /// # Errors
    ///
    /// Returns an I/O error only if the listener itself fails.
    pub fn accept_loop(self: &Arc<Self>, listener: &TcpListener) -> std::io::Result<()> {
        let server_auto = Arc::clone(self);
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(60));
                server_auto.run_periodic_automations();
            }
        });

        for incoming in listener.incoming() {
            let stream = incoming?;
            let server = Arc::clone(self);
            std::thread::spawn(move || {
                server.handle_connection(stream);
            });
        }
        Ok(())
    }

    /// Executes scheduled system automations (daily in-country backups, replication, quota audits).
    pub fn run_periodic_automations(&self) {
        let Ok(mut store) = self.store.lock() else {
            return;
        };
        let now = unix_seconds();
        // 1. Automated Sovereign DR Backups
        if store.storage_config().auto_backup_enabled {
            let backups = store.list_backups();
            let should_backup = match backups.first() {
                Some(latest) => now.saturating_sub(latest.created_at) >= 86400,
                None => true,
            };
            if should_backup {
                let _ = store.create_backup("system", "automated-daily-scheduler");
            }
        }
    }

    /// Handles a single incoming TCP connection (either an HTTP request or a WebSocket room
    /// upgrade).
    pub fn handle_connection(&self, mut stream: TcpStream) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

        let Some((header_text, leftover)) = read_http_header(&mut stream) else {
            return;
        };

        let Some((method, raw_target, headers)) = parse_request_header(&header_text) else {
            let _ = write_response(
                &mut stream,
                &HttpResponse::error(400, "bad_request", "malformed HTTP request header"),
            );
            return;
        };

        let (path, query) = match raw_target.split_once('?') {
            Some((p, q)) => (p.to_owned(), q.to_owned()),
            None => (raw_target, String::new()),
        };

        // Check if this is a WebSocket upgrade for `/ws/rooms/<room_id>`
        if method == "GET"
            && let Some(room_id) = path.strip_prefix("/ws/rooms/")
        {
            let room_id = room_id.trim_matches('/');
            let _ = self
                .rooms
                .serve_websocket(room_id, stream, &header_text, leftover);
            return;
        }

        // Read HTTP request body if Content-Length is present
        let content_length: usize = headers
            .get("content-length")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        if content_length > MAX_HTTP_BODY_BYTES {
            let _ = write_response(
                &mut stream,
                &HttpResponse::error(
                    413,
                    "payload_too_large",
                    "request body exceeds 32 MiB limit",
                ),
            );
            return;
        }

        let mut body = leftover;
        if body.len() < content_length {
            let remaining = content_length - body.len();
            let mut tail = vec![0u8; remaining];
            if stream.read_exact(&mut tail).is_err() {
                return;
            }
            body.extend_from_slice(&tail);
        } else if body.len() > content_length {
            body.truncate(content_length);
        }

        let peer_addr = stream.peer_addr().ok().map(|a| a.to_string());
        let req = HttpRequest {
            method,
            path,
            query,
            headers,
            body,
            peer_addr,
        };
        let resp = self.route_http(&req);
        let _ = write_response(&mut stream, &resp);
    }

    fn authenticate(&self, req: &HttpRequest) -> Option<(String, UserAccount)> {
        let store = self.store.lock().ok()?;
        if let Some(auth) = req.headers.get("authorization")
            && let Some(token) = auth
                .strip_prefix("Bearer ")
                .or_else(|| auth.strip_prefix("bearer "))
        {
            let trimmed = token.trim();
            if let Some(user) = store.authenticate(trimmed) {
                return Some((trimmed.to_owned(), user.clone()));
            }
        }
        if let Some(cookie_hdr) = req.headers.get("cookie") {
            for part in cookie_hdr.split(';') {
                let part = part.trim();
                if let Some(val) = part
                    .strip_prefix("ugadocs_session=")
                    .or_else(|| part.strip_prefix("opendoc_session="))
                {
                    let trimmed = val.trim();
                    if let Some(user) = store.authenticate(trimmed) {
                        return Some((trimmed.to_owned(), user.clone()));
                    }
                }
            }
        }
        if let Some(tok) =
            parse_query_param(&req.query, "token").or_else(|| parse_query_param(&req.query, "auth"))
        {
            let trimmed = tok.trim();
            if let Some(user) = store.authenticate(trimmed) {
                return Some((trimmed.to_owned(), user.clone()));
            }
        }
        None
    }

    fn trusted_cidrs(&self) -> Vec<String> {
        self.store
            .lock()
            .map(|store| store.security_config().trusted_cidrs.clone())
            .unwrap_or_default()
    }

    fn client_origin(&self, req: &HttpRequest, trusted_cidrs: &[String]) -> NetworkOrigin {
        let headers_vec: Vec<(String, String)> = req
            .headers
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        geo::inspect_origin(&headers_vec, req.peer_addr.as_deref(), trusted_cidrs)
    }

    #[allow(clippy::too_many_lines)]
    fn route_http(&self, req: &HttpRequest) -> HttpResponse {
        if req.method == "OPTIONS" {
            return HttpResponse::bytes(204, "text/plain", Vec::new())
                .with_header("Access-Control-Allow-Origin", "*")
                .with_header(
                    "Access-Control-Allow-Methods",
                    "GET, POST, PUT, DELETE, OPTIONS",
                )
                .with_header(
                    "Access-Control-Allow-Headers",
                    "Content-Type, Authorization, X-AI-API-Key, X-Export-Format, X-Requested-With, X-Country-Code",
                );
        }

        let m = req.method.as_str();
        let p = req.path.as_str();

        if m == "GET" && p == "/healthz" {
            return HttpResponse::json(
                200,
                &serde_json::json!({
                    "status": "ok",
                    "service": "ugadocs-hub",
                    "brand": "Ugadocs",
                    "tagline": "Uganda's Enterprise Docs",
                }),
            );
        }

        // Platform-wide VPN and proxy security perimeter check
        let trusted = self.trusted_cidrs();
        let origin = self.client_origin(req, &trusted);
        if origin.is_proxy {
            let authed = self.authenticate(req);
            let should_block = if let Ok(mut store) = self.store.lock() {
                if store.security_config().block_all_proxies {
                    let actor_email = authed
                        .as_ref()
                        .map(|(_, u)| u.email.clone())
                        .unwrap_or_else(|| "guest".to_string());
                    let actor_id = authed
                        .as_ref()
                        .map(|(_, u)| u.id.clone())
                        .unwrap_or_else(|| "guest".to_string());
                    let reason = origin
                        .proxy_reason
                        .as_deref()
                        .unwrap_or("Proxy or VPN signature detected");
                    store.record_audit(
                        &actor_id,
                        &actor_email,
                        "security_proxy_blocked",
                        "platform",
                        p,
                        &format!("Platform access denied: VPN/proxy detected ({reason})"),
                        Some(&origin.ip),
                    );
                    true
                } else {
                    false
                }
            } else {
                false
            };
            if should_block {
                return HttpResponse::json(
                    403,
                    &serde_json::json!({
                        "error": {
                            "code": "proxy_forbidden",
                            "message": format!(
                                "Access denied: proxy, VPN or anonymizer connections are strictly prohibited across this platform ({}).",
                                origin.proxy_reason.as_deref().unwrap_or("Proxy/VPN detected")
                            ),
                            "origin": {
                                "ip": origin.ip,
                                "country": origin.country,
                                "is_proxy": origin.is_proxy,
                                "proxy_reason": origin.proxy_reason,
                            }
                        }
                    }),
                );
            }
        }

        match (m, p) {
            ("GET", "/" | "/hub" | "/hub/") => HttpResponse::bytes(
                200,
                "text/html; charset=utf-8",
                DASHBOARD_HTML.as_bytes().to_vec(),
            ),
            ("POST", "/api/auth/register") => self.handle_register(req),
            ("POST", "/api/auth/login") => self.handle_login(req),
            ("POST", "/api/auth/logout") => self.handle_logout(req),
            ("GET", "/api/auth/me") => self.handle_me(req),
            ("PUT", "/api/account/profile") => self.handle_update_profile(req),
            ("GET", "/api/workspaces") => self.handle_list_workspaces(req),
            ("POST", "/api/workspaces") => self.handle_create_workspace(req),
            ("GET", "/api/documents") => self.handle_list_documents(req),
            ("POST", "/api/documents") => self.handle_create_document(req),
            ("POST", "/api/documents/import") => self.handle_import_document(req),
            ("POST", "/api/rooms/share") => self.handle_create_or_update_share(req),
            ("GET", "/api/directory/search") => self.handle_directory_search(req),
            ("POST", "/api/directory/notify") => self.handle_directory_notify(req),
            ("GET", "/api/ai/config") => self.handle_get_ai_config(),
            ("PUT", "/api/ai/config") => self.handle_put_ai_config(req),
            ("POST", "/api/ai/completions") => self.handle_ai_completions(req),
            ("GET", "/api/ai/audit") => self.handle_ai_audit(req),
            ("GET", "/api/admin/metrics") => self.handle_admin_metrics(req),
            ("GET", "/api/admin/users") => self.handle_admin_list_users(req),
            ("POST", "/api/admin/users") => self.handle_admin_create_user(req),
            ("GET", "/api/admin/audit") => self.handle_admin_audit(req),
            ("GET", "/api/admin/emails") => self.handle_admin_list_emails(req),
            ("GET", "/api/admin/email/config") => self.handle_admin_get_email_config(req),
            ("PUT", "/api/admin/email/config") => self.handle_admin_put_email_config(req),
            ("POST", "/api/admin/emails/test") => self.handle_admin_test_email(req),
            ("GET", "/api/admin/security/config") => self.handle_admin_get_security_config(req),
            ("PUT", "/api/admin/security/config") => self.handle_admin_put_security_config(req),
            ("GET", "/api/admin/collab/config") => self.handle_admin_get_collab_config(req),
            ("PUT", "/api/admin/collab/config") => self.handle_admin_put_collab_config(req),
            ("GET", "/api/admin/ai/config") => self.handle_get_ai_config(),
            ("GET", "/api/admin/ai/audit") => self.handle_admin_ai_audit(req),
            ("PUT", "/api/admin/ai/config") => self.handle_put_ai_config(req),
            ("GET", "/api/admin/storage/config") => self.handle_admin_get_storage_config(req),
            ("PUT", "/api/admin/storage/config") => self.handle_admin_put_storage_config(req),
            ("POST", "/api/admin/storage/backup") => self.handle_admin_create_backup(req),
            ("GET", "/api/admin/storage/backups") => self.handle_admin_list_backups(req),
            ("POST", "/api/admin/storage/probe") => self.handle_admin_storage_probe(req),
            ("POST", "/api/admin/storage/restore") => self.handle_admin_restore_backup(req),
            ("GET", "/api/admin/audit/export") => self.handle_admin_export_audit(req),
            ("GET", "/api/documents/migrate/providers") => self.handle_migrate_providers(req),
            ("POST", "/api/documents/migrate") => self.handle_migrate_document(req),
            ("GET", "/api/email-groups") => self.handle_list_email_groups(req),
            ("POST", "/api/email-groups") => self.handle_create_email_group(req),
            ("GET", "/api/notifications") => self.handle_list_notifications(req),
            ("POST", "/api/notifications/read-all") => self.handle_mark_all_notifications_read(req),
            ("POST", "/api/organizations/onboard") => self.handle_onboard_organization(req),
            ("GET", "/api/organizations") => self.handle_list_organizations(req),
            ("GET", "/api/organizations/support/all") => self.handle_list_all_support_tickets(req),
            ("GET", "/api/admin/misuse/incidents") => self.handle_admin_list_misuse(req),
            ("GET", "/api/admin/usage/telemetry") => self.handle_admin_usage_telemetry(req),
            _ => {
                if let Some(rest) = p.strip_prefix("/api/organizations/support/") {
                    if let Some(ticket_id) = rest.strip_suffix("/resolve")
                        && m == "PUT"
                    {
                        return self.handle_resolve_support_ticket(req, ticket_id);
                    }
                }
                if let Some(rest) = p.strip_prefix("/api/organizations/") {
                    if let Some(org_id) = rest.strip_suffix("/quotas")
                        && m == "PUT"
                    {
                        return self.handle_update_org_quotas(req, org_id);
                    }
                    if let Some(org_id) = rest.strip_suffix("/support") {
                        if m == "POST" {
                            return self.handle_create_org_support_ticket(req, org_id);
                        } else if m == "GET" {
                            return self.handle_list_org_support_tickets(req, org_id);
                        }
                    }
                    if m == "GET" && !rest.contains('/') {
                        return self.handle_get_organization(req, rest);
                    }
                }
                if let Some(rest) = p.strip_prefix("/api/admin/misuse/incidents/") {
                    if let Some(incident_id) = rest.strip_suffix("/action")
                        && m == "POST"
                    {
                        return self.handle_admin_misuse_action(req, incident_id);
                    }
                }
                if let Some(rest) = p.strip_prefix("/api/notifications/") {
                    if let Some(id) = rest.strip_suffix("/read")
                        && m == "POST"
                    {
                        return self.handle_mark_notification_read(req, id);
                    }
                }
                if let Some(group_id) = p.strip_prefix("/api/email-groups/") {
                    if m == "PUT" {
                        return self.handle_update_email_group(req, group_id);
                    } else if m == "DELETE" {
                        return self.handle_delete_email_group(req, group_id);
                    }
                }
                if let Some(bak_id) = p.strip_prefix("/api/admin/storage/backups/")
                    && let Some(id) = bak_id.strip_suffix("/download")
                    && m == "GET"
                {
                    return self.handle_admin_download_backup(req, id);
                }
                if let Some(user_id) = p.strip_prefix("/api/admin/users/")
                    && m == "PUT"
                {
                    return self.handle_admin_update_user(req, user_id);
                }
                if let Some(rest) = p.strip_prefix("/api/workspaces/")
                    && let Some(ws_id) = rest.strip_suffix("/members")
                    && m == "POST"
                {
                    return self.handle_add_workspace_member(req, ws_id);
                }
                if p.starts_with("/doc_") {
                    let doc_id = &p[1..];
                    return self.handle_get_document_content(req, doc_id);
                }
                if let Some(rest) = p.strip_prefix("/api/documents/") {
                    if let Some(doc_id) = rest.strip_suffix("/snapshot") {
                        if m == "GET" {
                            return self.handle_get_document_content(req, doc_id);
                        }
                    }
                    if let Some(doc_id) = rest.strip_suffix("/activity")
                        && m == "GET"
                    {
                        return self.handle_get_document_activity(req, doc_id);
                    }
                    if let Some(doc_id) = rest.strip_suffix("/copy")
                        && m == "POST"
                    {
                        return self.handle_copy_document(req, doc_id);
                    }
                    if let Some(doc_id) = rest.strip_suffix("/download")
                        && m == "GET"
                    {
                        return self.handle_download_document(req, doc_id);
                    }
                    if let Some(doc_id) = rest.strip_suffix("/security") {
                        if m == "GET" {
                            return self.handle_document_get_security(req, doc_id);
                        } else if m == "PUT" || m == "POST" {
                            return self.handle_document_put_security(req, doc_id);
                        }
                    }
                    if let Some(doc_id) = rest.strip_suffix("/acl")
                        && m == "POST"
                    {
                        return self.handle_document_acl(req, doc_id);
                    }
                    if let Some(doc_id) = rest.strip_suffix("/invites") {
                        if m == "GET" {
                            return self.handle_list_document_invites(req, doc_id);
                        } else if m == "POST" {
                            return self.handle_create_document_invite(req, doc_id);
                        }
                    }
                    if let Some((doc_id, invite_id)) = rest.split_once("/invites/") {
                        if m == "DELETE" {
                            return self.handle_revoke_document_invite(req, doc_id, invite_id);
                        }
                    }
                    if m == "GET" && !rest.contains('/') {
                        return self.handle_get_document_content(req, rest);
                    }
                }
                if let Some(rest) = p.strip_prefix("/api/invites/") {
                    if let Some(token) = rest.strip_suffix("/accept")
                        && m == "POST"
                    {
                        return self.handle_accept_invite(req, token);
                    } else if m == "GET" {
                        return self.handle_get_invite(req, rest);
                    }
                }
                if let Some(rest) = p.strip_prefix("/api/rooms/") {
                    return self.route_room_api(req, rest);
                }
                self.serve_static(p)
            }
        }
    }

    fn route_room_api(&self, req: &HttpRequest, rest: &str) -> HttpResponse {
        let m = req.method.as_str();
        if let Some(room_id) = rest.strip_suffix("/grant")
            && (m == "POST" || m == "GET")
        {
            return self.handle_room_grant(req, room_id);
        }
        if let Some(room_id) = rest.strip_suffix("/seed.json")
            && m == "GET"
        {
            return self.handle_room_seed(req, room_id);
        }
        if let Some(room_id) = rest.strip_suffix("/snapshot") {
            return match m {
                "GET" => self.handle_get_snapshot(req, room_id),
                "PUT" | "POST" => self.handle_put_snapshot(req, room_id),
                _ => HttpResponse::error(400, "bad_method", "unsupported method for snapshot"),
            };
        }
        if let Some(room_id) = rest.strip_suffix("/versions") {
            return match m {
                "GET" => self.handle_list_versions(req, room_id),
                "POST" => self.handle_save_version(req, room_id),
                _ => HttpResponse::error(400, "bad_method", "unsupported method for versions"),
            };
        }
        if let Some((room_id, ver_id)) = rest.split_once("/versions/")
            && m == "GET"
        {
            return self.handle_get_version_bytes(req, room_id, ver_id);
        }
        if let Some(room_id) = rest.strip_suffix("/chat") {
            return match m {
                "GET" => self.handle_list_chat(req, room_id),
                "POST" => self.handle_post_chat(req, room_id),
                _ => HttpResponse::error(400, "bad_method", "unsupported method for chat"),
            };
        }
        HttpResponse::error(404, "not_found", "unknown room endpoint")
    }

    fn handle_register(&self, req: &HttpRequest) -> HttpResponse {
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let email = body
            .get("email")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        let password = body
            .get("password")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let fallback_name = email.split('@').next().unwrap_or("User");
        let display_name = body
            .get("display_name")
            .or_else(|| body.get("name"))
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(fallback_name);

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.register_user(email, display_name, password) {
            Ok((user, session)) => {
                let cookie = format!(
                    "opendoc_session={}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800",
                    session.token
                );
                HttpResponse::json(
                    201,
                    &serde_json::json!({
                        "token": session.token,
                        "user": user_payload(&user),
                    }),
                )
                .with_header("Set-Cookie", cookie)
            }
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_login(&self, req: &HttpRequest) -> HttpResponse {
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let email = body
            .get("email")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let password = body
            .get("password")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.login(email, password) {
            Ok((user, session)) => {
                let cookie = format!(
                    "opendoc_session={}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800",
                    session.token
                );
                HttpResponse::json(
                    200,
                    &serde_json::json!({
                        "token": session.token,
                        "user": user_payload(&user),
                    }),
                )
                .with_header("Set-Cookie", cookie)
            }
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_logout(&self, req: &HttpRequest) -> HttpResponse {
        if let Some((token, _user)) = self.authenticate(req)
            && let Ok(mut store) = self.store.lock()
        {
            let _ = store.logout(&token);
        }
        HttpResponse::json(200, &serde_json::json!({ "ok": true })).with_header(
            "Set-Cookie",
            "opendoc_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
        )
    }

    fn handle_me(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        HttpResponse::json(200, &serde_json::json!({ "user": user_payload(&user) }))
    }

    fn handle_update_profile(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let name = body
            .get("display_name")
            .or_else(|| body.get("name"))
            .and_then(serde_json::Value::as_str);
        let initials = body.get("initials").and_then(serde_json::Value::as_str);
        let color = body.get("color").and_then(serde_json::Value::as_str);
        let quotas = body
            .get("quotas")
            .and_then(|q| serde_json::from_value(q.clone()).ok());

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.update_profile(&user.id, name, initials, color, quotas) {
            Ok(updated) => {
                HttpResponse::json(200, &serde_json::json!({ "user": user_payload(&updated) }))
            }
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_list_workspaces(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let workspaces: Vec<serde_json::Value> = store
            .list_workspaces(&user.id)
            .into_iter()
            .map(|ws| {
                let member_count = ws.members.len();
                let document_count = store.workspace_document_count(&ws.id);
                serde_json::json!({
                    "id": ws.id,
                    "workspace_id": ws.id,
                    "name": ws.name,
                    "owner_id": ws.owner_id,
                    "members": ws.members,
                    "member_count": member_count,
                    "document_count": document_count,
                    "created_at": ws.created_at,
                })
            })
            .collect();
        HttpResponse::json(200, &serde_json::json!({ "workspaces": workspaces }))
    }

    fn handle_create_workspace(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let name = body
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.create_workspace(&user.id, name) {
            Ok(ws) => HttpResponse::json(
                201,
                &serde_json::json!({
                    "workspace": {
                        "id": ws.id,
                        "workspace_id": ws.id,
                        "name": ws.name,
                        "owner_id": ws.owner_id,
                        "members": ws.members,
                    }
                }),
            ),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_add_workspace_member(&self, req: &HttpRequest, ws_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let email = body
            .get("email")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let role = body
            .get("role")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("viewer");
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.add_workspace_member(&user.id, ws_id, email, role) {
            Ok(ws) => HttpResponse::json(200, &serde_json::json!({ "workspace": ws })),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_list_documents(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let docs = store.list_documents(Some(&user.id));
        let items: Vec<serde_json::Value> = docs
            .into_iter()
            .map(|doc| {
                let role = store
                    .resolve_document_role(&doc, Some(&user.id))
                    .unwrap_or_else(|| "viewer".to_owned());
                let active = self.rooms.active_count(&doc.room_id);
                serde_json::json!({
                    "document": document_payload(&doc),
                    "role": role,
                    "active_collaborators": active,
                })
            })
            .collect();
        HttpResponse::json(200, &serde_json::json!({ "documents": items }))
    }

    fn handle_create_document(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let title = body
            .get("title")
            .or_else(|| body.get("name"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("Untitled Document");
        let workspace_id = body
            .get("workspace_id")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let room_id = body
            .get("room_id")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.is_empty());
        let public_role = body
            .get("link_access")
            .or_else(|| body.get("public_role"))
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.is_empty() && *s != "restricted")
            .map(str::to_owned);
        let initial_bytes = body
            .get("snapshot_base64")
            .and_then(serde_json::Value::as_str)
            .and_then(|b64| BASE64_STD.decode(b64).ok())
            .unwrap_or_default();

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.create_document_in_room(
            &user.id,
            title,
            workspace_id,
            public_role,
            room_id,
            &initial_bytes,
        ) {
            Ok(doc) => HttpResponse::json(
                201,
                &serde_json::json!({
                    "document": document_payload(&doc),
                    "role": "owner",
                }),
            ),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_document_acl(&self, req: &HttpRequest, doc_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let link_access = body
            .get("link_access")
            .or_else(|| body.get("public_role"))
            .and_then(serde_json::Value::as_str)
            .map(|s| if s == "restricted" { "none" } else { s });
        let target_email_or_id = body
            .get("email")
            .or_else(|| body.get("user_id"))
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.trim().is_empty());
        let role = body
            .get("role")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.trim().is_empty());

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.update_document_sharing(&user.id, doc_id, target_email_or_id, role, link_access)
        {
            Ok(doc) => HttpResponse::json(
                200,
                &serde_json::json!({ "document": document_payload(&doc) }),
            ),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_import_document(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let (name, workspace_id, public_role, bytes) =
            if let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) {
                let name = body
                    .get("name")
                    .or_else(|| body.get("title"))
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("Imported Document.docx");
                let ws_id = body
                    .get("workspace_id")
                    .and_then(serde_json::Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                let pub_role = body
                    .get("public_role")
                    .or_else(|| body.get("link_access"))
                    .and_then(serde_json::Value::as_str)
                    .map(|s| {
                        if s == "restricted" || s == "none" {
                            None
                        } else {
                            Some(s.to_owned())
                        }
                    })
                    .unwrap_or_else(|| Some("editor".to_owned()));
                let b = body
                    .get("file_base64")
                    .or_else(|| body.get("content_base64"))
                    .and_then(serde_json::Value::as_str)
                    .and_then(|b64| BASE64_STD.decode(b64).ok())
                    .unwrap_or_default();
                (name.to_string(), ws_id, pub_role, b)
            } else {
                let filename = req
                    .headers
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case("x-filename"))
                    .map(|(_, v)| v.as_str())
                    .unwrap_or("Imported Document.docx");
                let ws_id = req
                    .headers
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case("x-workspace-id"))
                    .map(|(_, v)| v.clone());
                (filename.to_string(), ws_id, None, req.body.clone())
            };

        if bytes.is_empty() {
            return HttpResponse::error(
                400,
                "empty_file",
                "No document file content provided for import.",
            );
        }

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };

        match store.create_document_in_room(
            &user.id,
            &name,
            workspace_id,
            public_role,
            None,
            &bytes,
        ) {
            Ok(doc) => {
                let snap_url = format!("/api/rooms/{}/snapshot", doc.room_id);
                let editor_url = if doc.name.to_ascii_lowercase().ends_with(".pdf") {
                    format!(
                        "/editor.html?room={}&document={}&mode=view",
                        doc.room_id, snap_url
                    )
                } else {
                    format!("/editor.html?room={}&document={}", doc.room_id, snap_url)
                };
                HttpResponse::json(
                    201,
                    &serde_json::json!({
                        "document": document_payload(&doc),
                        "role": "owner",
                        "editor_url": editor_url,
                    }),
                )
            }
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_create_document_invite(&self, req: &HttpRequest, doc_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };

        let role = body
            .get("role")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("editor");

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };

        // Optionally update security flags if specified in the share payload
        if let Some(doc) = store.document(doc_id).cloned() {
            let mut sec = doc.security.clone();
            let mut sec_changed = false;
            if let Some(rr) = body
                .get("restrict_resharing")
                .and_then(serde_json::Value::as_bool)
            {
                sec.restrict_resharing = rr;
                sec_changed = true;
            }
            if let Some(nd) = body
                .get("notify_on_download")
                .and_then(serde_json::Value::as_bool)
            {
                sec.notify_on_download = nd;
                sec_changed = true;
            }
            if let Some(nc) = body
                .get("notify_on_copy")
                .and_then(serde_json::Value::as_bool)
            {
                sec.notify_on_copy = nc;
                sec_changed = true;
            }
            if let Some(ns) = body
                .get("notify_on_share")
                .and_then(serde_json::Value::as_bool)
            {
                sec.notify_on_share = ns;
                sec_changed = true;
            }
            if sec_changed {
                let _ = store.update_document_security(&user.id, doc_id, sec);
            }
        }

        // Collect recipient targets from:
        // 1. "selected_emails": ["a@b.com", "192.168.1.50"]
        // 2. "emails": ["a@b.com", "10.0.0.12"]
        // 3. "group_id": look up group and use its members
        // 4. "email": "a@b.com, 192.168.1.50"
        let mut recipients: Vec<String> = Vec::new();
        if let Some(arr) = body
            .get("selected_emails")
            .and_then(serde_json::Value::as_array)
        {
            for item in arr {
                if let Some(s) = item.as_str() {
                    recipients.push(s.trim().to_string());
                }
            }
        } else if let Some(arr) = body.get("emails").and_then(serde_json::Value::as_array) {
            for item in arr {
                if let Some(s) = item.as_str() {
                    recipients.push(s.trim().to_string());
                }
            }
        } else if let Some(gid) = body.get("group_id").and_then(serde_json::Value::as_str) {
            if let Some(grp) = store.get_email_group(gid) {
                recipients.extend(grp.emails.clone());
            }
        } else if let Some(raw_email) = body.get("email").and_then(serde_json::Value::as_str) {
            for part in raw_email.split(&[',', ';'][..]) {
                let em = part.trim();
                if !em.is_empty() {
                    recipients.push(em.to_string());
                }
            }
        }

        recipients.retain(|e| {
            !e.is_empty() && (e.contains('@') || crate::hub::store::is_ip_or_lan_target(e))
        });
        if recipients.is_empty() {
            return HttpResponse::error(
                400,
                "missing_target",
                "at least one valid recipient email or local network IP (e.g. 192.168.1.50) is required",
            );
        }

        let mut created_invites = Vec::new();
        let mut last_err = None;

        for target in &recipients {
            match store.create_email_invite(&user.id, doc_id, target, role) {
                Ok(invite) => created_invites.push(invite),
                Err(err) => {
                    last_err = Some(err);
                }
            }
        }

        if created_invites.is_empty() {
            if let Some(err) = last_err {
                return HttpResponse::store_err(&err);
            }
            return HttpResponse::error(400, "invite_failed", "failed to create invitations");
        }

        let last_invite = created_invites.last().unwrap();
        let invite_url = format!("/invite.html?token={}", last_invite.token);
        HttpResponse::json(
            201,
            &serde_json::json!({
                "invite": last_invite,
                "invites": created_invites,
                "count": created_invites.len(),
                "invite_url": invite_url,
                "target": last_invite.email,
                "is_local_lan": crate::hub::store::is_ip_or_lan_target(&last_invite.email),
            }),
        )
    }

    fn handle_copy_document(&self, req: &HttpRequest, doc_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let body: serde_json::Value =
            serde_json::from_slice(&req.body).unwrap_or(serde_json::Value::Null);
        let new_name = body.get("name").and_then(serde_json::Value::as_str);

        let ip = req
            .headers
            .get("x-forwarded-for")
            .and_then(|v| v.split(',').next())
            .map(str::trim)
            .or_else(|| req.headers.get("x-real-ip").map(|s| s.as_str()));

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };

        match store.duplicate_document(&user.id, doc_id, new_name, ip) {
            Ok(new_doc) => HttpResponse::json(
                201,
                &serde_json::json!({
                    "document": new_doc,
                    "message": "Document copied successfully"
                }),
            ),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_download_document(&self, req: &HttpRequest, doc_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let format = req
            .headers
            .get("x-export-format")
            .map(|s| s.as_str())
            .unwrap_or("html");
        let ip = req
            .headers
            .get("x-forwarded-for")
            .and_then(|v| v.split(',').next())
            .map(str::trim)
            .or_else(|| req.headers.get("x-real-ip").map(|s| s.as_str()));

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };

        if let Err(err) = store.record_document_download(&user.id, doc_id, format, ip) {
            return HttpResponse::store_err(&err);
        }

        let Some(doc) = store.document(doc_id).cloned() else {
            return HttpResponse::error(404, "not_found", "document not found");
        };

        let path = store.snapshot_path(&doc.room_id, doc.latest_revision);
        if path.exists() {
            if let Ok(bytes) = std::fs::read(&path) {
                let filename = format!("{}.html", doc.name.replace(' ', "_"));
                let mut resp = HttpResponse::bytes(200, "text/html; charset=utf-8", bytes);
                resp.headers.push((
                    "Content-Disposition".to_string(),
                    format!("attachment; filename=\"{filename}\""),
                ));
                return resp;
            }
        }

        let export_json = serde_json::json!({
            "id": doc.id,
            "name": doc.name,
            "room_id": doc.room_id,
            "created_at": doc.created_at,
            "updated_at": doc.updated_at,
            "exported_at": unix_seconds(),
            "exported_by": user.email,
        });
        HttpResponse::json(200, &export_json)
    }

    fn handle_list_email_groups(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let groups = store.list_email_groups(&user.id);
        HttpResponse::json(200, &serde_json::json!({ "groups": groups }))
    }

    fn handle_create_email_group(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let Some(name) = body.get("name").and_then(serde_json::Value::as_str) else {
            return HttpResponse::error(400, "missing_name", "group name is required");
        };
        let description = body
            .get("description")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let mut emails = Vec::new();
        if let Some(arr) = body.get("emails").and_then(serde_json::Value::as_array) {
            for item in arr {
                if let Some(s) = item.as_str() {
                    emails.push(s.to_string());
                }
            }
        }
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.create_email_group(&user.id, name, description, emails) {
            Ok(group) => HttpResponse::json(201, &serde_json::json!({ "group": group })),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_update_email_group(&self, req: &HttpRequest, group_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let name = body.get("name").and_then(serde_json::Value::as_str);
        let description = body.get("description").and_then(serde_json::Value::as_str);
        let emails = body
            .get("emails")
            .and_then(serde_json::Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(serde_json::Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            });
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.update_email_group(&user.id, group_id, name, description, emails) {
            Ok(group) => HttpResponse::json(200, &serde_json::json!({ "group": group })),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_delete_email_group(&self, req: &HttpRequest, group_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.delete_email_group(&user.id, group_id) {
            Ok(()) => HttpResponse::json(200, &serde_json::json!({ "deleted": true })),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_list_notifications(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let limit = parse_query_param(&req.query, "limit")
            .and_then(|s| s.parse().ok())
            .unwrap_or(50);
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let notifs = store.list_notifications(&user.id, limit);
        let unread_count = store.unread_notification_count(&user.id);
        HttpResponse::json(
            200,
            &serde_json::json!({
                "notifications": notifs,
                "unread_count": unread_count,
            }),
        )
    }

    fn handle_mark_all_notifications_read(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.mark_all_notifications_read(&user.id) {
            Ok(count) => HttpResponse::json(
                200,
                &serde_json::json!({
                    "marked_read": count,
                    "unread_count": 0,
                }),
            ),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_mark_notification_read(&self, req: &HttpRequest, notif_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.mark_notification_read(&user.id, notif_id) {
            Ok(_) => HttpResponse::json(
                200,
                &serde_json::json!({
                    "id": notif_id,
                    "read": true,
                    "unread_count": store.unread_notification_count(&user.id),
                }),
            ),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_get_document_activity(&self, req: &HttpRequest, doc_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let limit = parse_query_param(&req.query, "limit")
            .and_then(|s| s.parse().ok())
            .unwrap_or(50);
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let Some(doc) = store.document(doc_id) else {
            return HttpResponse::error(404, "not_found", "document not found");
        };
        let role = store.resolve_document_role(doc, Some(&user.id));
        if role.as_deref() != Some("owner") && !user.is_admin {
            return HttpResponse::error(
                403,
                "forbidden",
                "only the document owner can inspect activity logs",
            );
        }
        let activity = store.list_document_activity(doc_id, limit);
        HttpResponse::json(
            200,
            &serde_json::json!({
                "document_id": doc_id,
                "document_name": doc.name,
                "activity": activity,
            }),
        )
    }

    fn handle_list_document_invites(&self, req: &HttpRequest, doc_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let Some(doc) = store.document(doc_id) else {
            return HttpResponse::error(404, "not_found", "document not found");
        };
        let role = store.resolve_document_role(doc, Some(&user.id));
        if role.as_deref() != Some("owner") && role.as_deref() != Some("editor") {
            return HttpResponse::error(
                403,
                "forbidden",
                "cannot view invitations for this document",
            );
        }
        let list = store.list_document_invites(doc_id);
        HttpResponse::json(200, &serde_json::json!({ "invites": list }))
    }

    fn handle_revoke_document_invite(
        &self,
        req: &HttpRequest,
        doc_id: &str,
        invite_id: &str,
    ) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.revoke_document_invite(&user.id, doc_id, invite_id) {
            Ok(()) => HttpResponse::json(200, &serde_json::json!({ "status": "revoked" })),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_get_invite(&self, _req: &HttpRequest, token: &str) -> HttpResponse {
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let Some(invite) = store.invite_by_token(token) else {
            return HttpResponse::error(
                404,
                "not_found",
                "invitation not found or already accepted",
            );
        };
        let doc_title = store
            .document(&invite.document_id)
            .map(|d| d.name.clone())
            .unwrap_or_else(|| "Untitled Document".to_string());
        let inviter_name = store
            .user(&invite.inviter_id)
            .map(|u| u.name.clone())
            .unwrap_or_else(|| "A colleague".to_string());
        HttpResponse::json(
            200,
            &serde_json::json!({
                "invite": invite,
                "document_title": doc_title,
                "inviter_name": inviter_name,
            }),
        )
    }

    fn handle_accept_invite(&self, req: &HttpRequest, token: &str) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "sign in to accept this invitation");
        };
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.accept_invite(&user.id, token) {
            Ok(doc) => {
                let snap_url = format!("/api/rooms/{}/snapshot", doc.room_id);
                let editor_url = if doc.name.to_ascii_lowercase().ends_with(".pdf") {
                    format!(
                        "/editor.html?room={}&document={}&mode=view",
                        doc.room_id, snap_url
                    )
                } else {
                    format!("/editor.html?room={}&document={}", doc.room_id, snap_url)
                };
                HttpResponse::json(
                    200,
                    &serde_json::json!({
                        "document": document_payload(&doc),
                        "editor_url": editor_url,
                    }),
                )
            }
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_create_or_update_share(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(
                401,
                "unauthorized",
                "sign in to create a shared collaborative room",
            );
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let title = body
            .get("title")
            .or_else(|| body.get("name"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("Shared Document");
        let requested_room = body
            .get("room_id")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.is_empty());
        let link_access = body
            .get("link_access")
            .or_else(|| body.get("role"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("editor");
        let public_role = if link_access == "restricted" || link_access == "none" {
            None
        } else {
            Some(link_access.to_owned())
        };
        let snapshot_bytes = body
            .get("snapshot_base64")
            .and_then(serde_json::Value::as_str)
            .and_then(|b64| BASE64_STD.decode(b64).ok())
            .unwrap_or_default();

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };

        let existing = requested_room.and_then(|r| store.document_by_room(r).cloned());
        let doc = if let Some(existing_doc) = existing {
            if !snapshot_bytes.is_empty() {
                let next_rev = existing_doc.latest_revision + 1;
                let _ = store.publish_snapshot(
                    Some(&user.id),
                    &existing_doc.room_id,
                    next_rev,
                    &snapshot_bytes,
                );
            }
            let _ = store.update_document_sharing(
                &user.id,
                &existing_doc.id,
                None,
                None,
                Some(if link_access == "restricted" {
                    "none"
                } else {
                    link_access
                }),
            );
            store
                .document_by_room(&existing_doc.room_id)
                .cloned()
                .unwrap_or(existing_doc)
        } else {
            match store.create_document_in_room(
                &user.id,
                title,
                None,
                public_role,
                requested_room,
                &snapshot_bytes,
            ) {
                Ok(created) => created,
                Err(err) => return HttpResponse::store_err(&err),
            }
        };
        drop(store);

        let _ = self.rooms.get_or_open(&doc.room_id);
        let exp = unix_seconds() + DEFAULT_ROOM_JWT_TTL_SECS;
        let token = self
            .signing_key
            .mint_room_grant(&RoomGrantClaims {
                sub: user.id.clone(),
                aud: doc.room_id.clone(),
                exp,
                role: "owner".to_owned(),
                name: Some(user.name),
                initials: Some(user.initials),
                color: Some(user.color),
            })
            .unwrap_or_default();

        HttpResponse::json(
            200,
            &serde_json::json!({
                "room_id": doc.room_id,
                "document_id": doc.id,
                "url": format!("/editor.html?room={}&document=/api/rooms/{}/snapshot", doc.room_id, doc.room_id),
                "relay_url": format!("/ws/rooms/{}", doc.room_id),
                "snapshot_url": format!("/api/rooms/{}/snapshot", doc.room_id),
                "token": token,
                "role": "owner",
                "link_access": doc.public_role.as_deref().unwrap_or("restricted"),
            }),
        )
    }

    fn resolve_room_access(
        &self,
        req: &HttpRequest,
        room_id: &str,
    ) -> Result<(DocumentRecord, String, Option<UserAccount>), HttpResponse> {
        let authed = self.authenticate(req).map(|(_, u)| u);
        let user_id = authed.as_ref().map(|u| u.id.as_str());

        let mut store = self
            .store
            .lock()
            .map_err(|_| HttpResponse::error(500, "lock_poisoned", "store lock poisoned"))?;

        let doc = if let Some(d) = store.document_by_room(room_id).cloned() {
            d
        } else if let Some(ref u) = authed {
            store
                .create_document_in_room(
                    &u.id,
                    &format!("Collaborative Room {room_id}"),
                    None,
                    Some("editor".to_owned()),
                    Some(room_id),
                    &[],
                )
                .map_err(|e| HttpResponse::store_err(&e))?
        } else {
            return Err(HttpResponse::error(
                404,
                "room_not_found",
                "collaborative room does not exist or requires authentication",
            ));
        };

        // Enforce anti-proxy, geofencing, and domain restrictions
        let trusted = store.security_config().trusted_cidrs.clone();
        let origin = self.client_origin(req, &trusted);
        if let Err(violation) = store.check_document_access_security(&doc, authed.as_ref(), &origin)
        {
            let actor_id = authed.as_ref().map(|u| u.id.as_str()).unwrap_or("guest");
            let actor_email = authed.as_ref().map(|u| u.email.as_str()).unwrap_or("guest");
            let (action, code) = match violation.kind {
                crate::hub::store::SecurityViolationKind::Proxy => {
                    ("security_proxy_blocked", "proxy_forbidden")
                }
                crate::hub::store::SecurityViolationKind::Geofence => {
                    ("security_geofence_blocked", "geofence_forbidden")
                }
                crate::hub::store::SecurityViolationKind::Domain => {
                    ("security_domain_blocked", "domain_forbidden")
                }
            };
            if violation.kind == crate::hub::store::SecurityViolationKind::Proxy {
                let _ = store.notify_owner_action(
                    &doc.id,
                    "vpn_blocked",
                    actor_id,
                    Some(&origin.ip),
                    &format!(
                        "attempted to access file over VPN/proxy ({})",
                        violation.message
                    ),
                );
            }
            store.record_audit(
                actor_id,
                actor_email,
                action,
                "document",
                &doc.id,
                &violation.message,
                Some(&origin.ip),
            );
            return Err(HttpResponse::json(
                403,
                &serde_json::json!({
                    "error": {
                        "code": code,
                        "message": violation.message,
                        "origin": {
                            "ip": origin.ip,
                            "country": origin.country,
                            "is_proxy": origin.is_proxy,
                            "proxy_reason": origin.proxy_reason,
                        }
                    }
                }),
            ));
        }

        let Some(role) = store.resolve_document_role(&doc, user_id) else {
            return Err(HttpResponse::error(
                403,
                "forbidden",
                "you do not have permission to access this room",
            ));
        };

        Ok((doc, role, authed))
    }

    fn handle_room_grant(&self, req: &HttpRequest, room_id: &str) -> HttpResponse {
        let (doc, effective_role, authed) = match self.resolve_room_access(req, room_id) {
            Ok(tuple) => tuple,
            Err(resp) => return resp,
        };

        let requested_role = serde_json::from_slice::<serde_json::Value>(&req.body)
            .ok()
            .and_then(|v| {
                v.get("requested_role")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_owned)
            });

        let granted_role = if let Some(ref req_role) = requested_role
            && role_capabilities(req_role).is_some()
            && role_rank(req_role) <= role_rank(&effective_role)
        {
            req_role.clone()
        } else {
            effective_role
        };

        if let Err(msg) = self.rooms.get_or_open(room_id) {
            return HttpResponse::error(400, "invalid_room", &msg);
        }

        if let Some(ref u) = authed {
            if u.id != doc.owner_id {
                let trusted = self.trusted_cidrs();
                let origin = self.client_origin(req, &trusted);
                if let Ok(mut store) = self.store.lock() {
                    let _ = store.notify_owner_action(
                        &doc.id,
                        "login_accessed",
                        &u.id,
                        Some(&origin.ip),
                        &format!(
                            "logged in and accessed the document room with role `{granted_role}`"
                        ),
                    );
                }
            }
        }

        let exp = unix_seconds() + DEFAULT_ROOM_JWT_TTL_SECS;
        let (sub, name, initials, color, user_json) = match authed {
            Some(u) => (
                u.id.clone(),
                Some(u.name.clone()),
                Some(u.initials.clone()),
                Some(u.color.clone()),
                user_payload(&u),
            ),
            None => (
                "guest".to_owned(),
                Some("Guest Collaborator".to_owned()),
                Some("GC".to_owned()),
                Some("#0891b2".to_owned()),
                serde_json::json!({
                    "id": "guest",
                    "user_id": "guest",
                    "name": "Guest Collaborator",
                    "display_name": "Guest Collaborator",
                    "initials": "GC",
                    "color": "#0891b2",
                    "email": "",
                    "authenticated": false,
                }),
            ),
        };

        let token = self
            .signing_key
            .mint_room_grant(&RoomGrantClaims {
                sub: sub.clone(),
                aud: room_id.to_owned(),
                exp,
                role: granted_role.clone(),
                name,
                initials,
                color,
            })
            .unwrap_or_default();

        HttpResponse::json(
            200,
            &serde_json::json!({
                "room_id": room_id,
                "document_id": doc.id,
                "title": doc.name,
                "token": token,
                "identity": sub,
                "role": granted_role,
                "expires_at_unix": exp,
                "relay_url": format!("/ws/rooms/{room_id}"),
                "snapshot_url": format!("/api/rooms/{room_id}/snapshot"),
                "active_collaborators": self.rooms.active_count(room_id),
                "user": user_json,
            }),
        )
    }

    fn handle_room_seed(&self, req: &HttpRequest, room_id: &str) -> HttpResponse {
        let (_doc, effective_role, authed) = match self.resolve_room_access(req, room_id) {
            Ok(tuple) => tuple,
            Err(resp) => return resp,
        };
        let exp = unix_seconds() + DEFAULT_ROOM_JWT_TTL_SECS;
        let (sub, name, initials, color) = match authed {
            Some(u) => (u.id, Some(u.name), Some(u.initials), Some(u.color)),
            None => (
                "guest".to_owned(),
                Some("Guest Collaborator".to_owned()),
                Some("GC".to_owned()),
                Some("#0891b2".to_owned()),
            ),
        };
        let token = self
            .signing_key
            .mint_room_grant(&RoomGrantClaims {
                sub: sub.clone(),
                aud: room_id.to_owned(),
                exp,
                role: effective_role.clone(),
                name,
                initials,
                color,
            })
            .unwrap_or_default();
        HttpResponse::json(
            200,
            &serde_json::json!({
                "relay": format!("/ws/rooms/{room_id}"),
                "room": room_id,
                "token": token,
                "identity": sub,
                "snapshot": format!("/api/rooms/{room_id}/snapshot"),
                "role": effective_role,
            }),
        )
    }

    fn handle_get_document_content(&self, req: &HttpRequest, doc_id: &str) -> HttpResponse {
        let (room_id, doc_name) = {
            let Ok(store) = self.store.lock() else {
                return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
            };
            let Some(doc) = store.document(doc_id) else {
                return HttpResponse::error(404, "not_found", "document not found");
            };
            (doc.room_id.clone(), doc.name.clone())
        };

        let accept = req.headers.get("accept").map(String::as_str).unwrap_or("");

        if accept.contains("text/html") && !accept.contains("application/octet-stream") {
            let is_pdf = doc_name.to_ascii_lowercase().ends_with(".pdf");
            let mode_param = if is_pdf { "&mode=view" } else { "" };
            let target = format!(
                "/editor.html?room={}&document=/api/rooms/{}/snapshot{}",
                room_id, room_id, mode_param
            );
            return HttpResponse::redirect(302, &target);
        }

        self.handle_get_snapshot(req, &room_id)
    }

    fn handle_get_snapshot(&self, req: &HttpRequest, room_id: &str) -> HttpResponse {
        if let Err(resp) = self.resolve_room_access(req, room_id) {
            return resp;
        }
        let min_rev: u64 = parse_query_param(&req.query, "min_revision")
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let exact_seed = parse_query_param(&req.query, "seed").is_some_and(|s| s == "1");
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.read_snapshot(room_id, min_rev, exact_seed) {
            Ok((bytes, rev)) if !bytes.is_empty() => {
                let content_type = if bytes.starts_with(b"%PDF-") {
                    "application/pdf"
                } else if bytes.starts_with(b"PK\x03\x04") {
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                } else if bytes.starts_with(b"{") || bytes.starts_with(b"[") {
                    "application/json"
                } else {
                    "application/octet-stream"
                };
                HttpResponse::bytes(200, content_type, bytes)
                    .with_header("X-OpenDoc-Revision", rev.to_string())
            }
            Ok((_bytes, _rev)) => HttpResponse::error(
                409,
                "snapshot_empty",
                "The stored snapshot is empty. Refusing to serve a blank page as if it were the document.",
            ),
            Err(error) => HttpResponse::store_err(&error),
        }
    }

    fn handle_put_snapshot(&self, req: &HttpRequest, room_id: &str) -> HttpResponse {
        let (_doc, _role, authed) = match self.resolve_room_access(req, room_id) {
            Ok(tuple) => tuple,
            Err(resp) => return resp,
        };
        let user_id = authed.as_ref().map(|u| u.id.as_str());
        let revision: u64 = parse_query_param(&req.query, "revision")
            .and_then(|s| s.parse().ok())
            .unwrap_or(1);

        let raw_bytes = if req
            .headers
            .get("content-type")
            .is_some_and(|ct| ct.contains("application/json"))
        {
            let Ok(v) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
                return HttpResponse::error(400, "invalid_json", "invalid JSON snapshot payload");
            };
            let Some(b64) = v.get("snapshot_base64").and_then(serde_json::Value::as_str) else {
                return HttpResponse::error(400, "missing_field", "missing snapshot_base64");
            };
            match BASE64_STD.decode(b64) {
                Ok(decoded) => decoded,
                Err(e) => return HttpResponse::error(400, "invalid_base64", &e.to_string()),
            }
        } else {
            req.body.clone()
        };

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.publish_snapshot(user_id, room_id, revision, &raw_bytes) {
            Ok(rev) => HttpResponse::json(
                200,
                &serde_json::json!({
                    "room_id": room_id,
                    "revision": rev,
                    "size_bytes": raw_bytes.len(),
                }),
            ),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_list_versions(&self, req: &HttpRequest, room_id: &str) -> HttpResponse {
        if let Err(resp) = self.resolve_room_access(req, room_id) {
            return resp;
        }
        let before = parse_query_param(&req.query, "before");
        let limit: usize = parse_query_param(&req.query, "limit")
            .and_then(|s| s.parse().ok())
            .unwrap_or(25);
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.list_versions(room_id, before.as_deref(), limit) {
            Ok((versions, more)) => HttpResponse::json(
                200,
                &serde_json::json!({
                    "versions": versions,
                    "more": more,
                }),
            ),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_save_version(&self, req: &HttpRequest, room_id: &str) -> HttpResponse {
        let (_doc, _role, authed) = match self.resolve_room_access(req, room_id) {
            Ok(tuple) => tuple,
            Err(resp) => return resp,
        };
        let Some(user) = authed else {
            return HttpResponse::error(401, "unauthorized", "sign in to save a named version");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let label = body
            .get("name")
            .or_else(|| body.get("label"))
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned);
        let revision = body
            .get("revision")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(1);
        let bytes = body
            .get("snapshot_base64")
            .and_then(serde_json::Value::as_str)
            .and_then(|b64| BASE64_STD.decode(b64).ok())
            .unwrap_or_default();

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.save_version(&user.id, room_id, revision, label, &bytes) {
            Ok(ver) => HttpResponse::json(201, &serde_json::json!({ "version": ver })),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_get_version_bytes(
        &self,
        req: &HttpRequest,
        room_id: &str,
        ver_id: &str,
    ) -> HttpResponse {
        if let Err(resp) = self.resolve_room_access(req, room_id) {
            return resp;
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.version_bytes(room_id, ver_id) {
            Ok((bytes, rev)) => HttpResponse::bytes(200, "application/octet-stream", bytes)
                .with_header("X-OpenDoc-Revision", rev.to_string()),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_list_chat(&self, req: &HttpRequest, room_id: &str) -> HttpResponse {
        let (doc, _role, _authed) = match self.resolve_room_access(req, room_id) {
            Ok(tuple) => tuple,
            Err(resp) => return resp,
        };
        HttpResponse::json(200, &serde_json::json!({ "messages": doc.chat }))
    }

    fn handle_post_chat(&self, req: &HttpRequest, room_id: &str) -> HttpResponse {
        let (doc, _role, authed) = match self.resolve_room_access(req, room_id) {
            Ok(tuple) => tuple,
            Err(resp) => return resp,
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let text = body
            .get("body")
            .or_else(|| body.get("text"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        if text.is_empty() {
            return HttpResponse::error(400, "empty_message", "chat message body is empty");
        }
        let invoke_ai = body
            .get("invoke_ai")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
            || text.to_ascii_lowercase().contains("@ai");
        let doc_context = body
            .get("document_excerpt")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");

        let (sender_id, sender_name, sender_color) = match authed {
            Some(ref u) => (u.id.clone(), u.name.clone(), u.color.clone()),
            None => (
                "guest".to_owned(),
                "Guest Collaborator".to_owned(),
                "#0891b2".to_owned(),
            ),
        };

        let mut added: Vec<RoomChatMessage> = Vec::new();
        {
            let Ok(mut store) = self.store.lock() else {
                return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
            };
            match store.append_room_chat(
                room_id,
                AuthorSummary {
                    id: sender_id.clone(),
                    name: sender_name.clone(),
                },
                sender_color,
                text.to_owned(),
                None,
            ) {
                Ok(msg) => added.push(msg),
                Err(err) => return HttpResponse::store_err(&err),
            }
        }

        if invoke_ai {
            let ai_reply = self.run_room_ai_copilot(
                room_id,
                &doc.id,
                &doc.name,
                &sender_id,
                &sender_name,
                text,
                doc_context,
            );
            if let Ok(mut store) = self.store.lock()
                && let Ok(ai_msg) = store.append_room_chat(
                    room_id,
                    AuthorSummary {
                        id: "ai_assistant".to_owned(),
                        name: "OpenDoc AI".to_owned(),
                    },
                    "#7c3aed".to_owned(),
                    ai_reply.clone(),
                    Some(ai_reply),
                )
            {
                added.push(ai_msg);
            }
        }

        let all_messages = self
            .store
            .lock()
            .ok()
            .and_then(|s| s.document_by_room(room_id).map(|d| d.chat.clone()))
            .unwrap_or_default();
        HttpResponse::json(
            201,
            &serde_json::json!({
                "added": added,
                "messages": all_messages,
            }),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn run_room_ai_copilot(
        &self,
        room_id: &str,
        doc_id: &str,
        title: &str,
        user_id: &str,
        user_name: &str,
        prompt: &str,
        doc_context: &str,
    ) -> String {
        let clean_prompt = prompt
            .replace("@AI", "")
            .replace("@ai", "")
            .trim()
            .to_owned();
        let effective_prompt = if clean_prompt.is_empty() {
            format!("Summarize and review '{title}'.")
        } else {
            clean_prompt
        };
        let system_content = if doc_context.trim().is_empty() {
            format!(
                "You are OpenDoc AI, a real-time collaborative co-editor in room '{room_id}' for document '{title}'."
            )
        } else {
            format!(
                "You are OpenDoc AI, a real-time collaborative co-editor in room '{room_id}' for document '{title}'. Current document excerpt:\n{doc_context}"
            )
        };
        let ai_req = AiCompletionRequest {
            contract_version: ai::AI_CONTRACT_VERSION,
            model: String::new(),
            messages: vec![
                AiMessage {
                    role: "system".to_owned(),
                    content: system_content,
                },
                AiMessage {
                    role: "user".to_owned(),
                    content: format!("{user_name}: {effective_prompt}"),
                },
            ],
            temperature: Some(0.3),
            max_tokens: Some(512),
            action: Some("chat".to_owned()),
            document_id: Some(doc_id.to_owned()),
        };

        let est = ai::estimate_messages_tokens(&ai_req.messages);
        let cfg = {
            let Ok(store) = self.store.lock() else {
                return "AI error: store lock poisoned".to_owned();
            };
            if user_id != "guest"
                && let Err(quota_err) = store.check_ai_quota(user_id, est)
            {
                return format!("AI quota limit reached: {quota_err}");
            }
            store.ai_config().clone()
        };

        match ai::complete(&cfg, &ai_req, None) {
            Ok(resp) => {
                if user_id != "guest"
                    && let Ok(mut store) = self.store.lock()
                {
                    let _ = store.record_ai_usage(
                        user_id,
                        "room_chat",
                        &resp.provider,
                        &resp.model,
                        resp.usage.prompt_tokens,
                        resp.usage.completion_tokens,
                        "ok",
                    );
                }
                resp.content
            }
            Err((code, msg)) => {
                if user_id != "guest"
                    && let Ok(mut store) = self.store.lock()
                {
                    let _ = store.record_ai_usage(
                        user_id,
                        "room_chat",
                        &cfg.provider,
                        &cfg.model,
                        est,
                        0,
                        code,
                    );
                }
                format!("AI error: {msg}")
            }
        }
    }

    fn handle_directory_search(&self, req: &HttpRequest) -> HttpResponse {
        let query = parse_query_param(&req.query, "q").unwrap_or_default();
        let limit: usize = parse_query_param(&req.query, "limit")
            .and_then(|s| s.parse().ok())
            .unwrap_or(10);
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let (matches, more) = store.search_directory(&query, limit);
        HttpResponse::json(
            200,
            &serde_json::json!({
                "people": matches,
                "matches": matches,
                "more": more,
            }),
        )
    }

    fn handle_directory_notify(&self, req: &HttpRequest) -> HttpResponse {
        let sender_id = self.authenticate(req).map(|(_, u)| u.id);
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let recipient_id = body
            .get("recipient_id")
            .or_else(|| body.get("id"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let room_id = body
            .get("room_id")
            .or_else(|| body.get("document_id"))
            .and_then(serde_json::Value::as_str);
        let excerpt = body
            .get("excerpt")
            .or_else(|| body.get("text"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.record_mention(sender_id.as_deref(), recipient_id, room_id, excerpt) {
            Ok(status) => HttpResponse::json(200, &serde_json::json!({ "status": status })),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_get_ai_config(&self) -> HttpResponse {
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let cfg = store.ai_config();
        HttpResponse::json(
            200,
            &serde_json::json!({
                "config": {
                    "enabled": cfg.enabled,
                    "provider": cfg.provider,
                    "base_url": cfg.base_url,
                    "model": cfg.model,
                    "edit_mode": cfg.default_edit_mode,
                    "has_api_key": !cfg.api_key.is_empty(),
                }
            }),
        )
    }

    fn handle_put_ai_config(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, _user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let current = store.ai_config().clone();
        let enabled = body
            .get("enabled")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(current.enabled);
        let provider = body
            .get("provider")
            .and_then(serde_json::Value::as_str)
            .unwrap_or(&current.provider)
            .to_owned();
        let base_url = body
            .get("base_url")
            .and_then(serde_json::Value::as_str)
            .unwrap_or(&current.base_url)
            .to_owned();
        let model = body
            .get("model")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&current.model)
            .to_owned();
        let default_edit_mode = body
            .get("edit_mode")
            .or_else(|| body.get("default_edit_mode"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or(&current.default_edit_mode)
            .to_owned();
        let api_key = body
            .get("api_key")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_owned();

        let updated = AiServerConfig {
            enabled,
            provider,
            base_url,
            model,
            api_key,
            default_edit_mode,
        };
        match store.update_ai_config(updated) {
            Ok(saved) => HttpResponse::json(
                200,
                &serde_json::json!({
                    "config": {
                        "enabled": saved.enabled,
                        "provider": saved.provider,
                        "base_url": saved.base_url,
                        "model": saved.model,
                        "edit_mode": saved.default_edit_mode,
                        "has_api_key": !saved.api_key.is_empty(),
                    }
                }),
            ),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_ai_completions(&self, req: &HttpRequest) -> HttpResponse {
        let authed = self.authenticate(req).map(|(_, u)| u);
        let Ok(ai_req) = serde_json::from_slice::<AiCompletionRequest>(&req.body) else {
            return HttpResponse::error(
                400,
                "invalid_request",
                "request body must conform to AiCompletionRequest JSON schema",
            );
        };

        let est_prompt = ai::estimate_messages_tokens(&ai_req.messages);
        let cfg = {
            let Ok(store) = self.store.lock() else {
                return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
            };
            if let Some(ref user) = authed
                && let Err(quota_err) = store.check_ai_quota(&user.id, est_prompt)
            {
                return HttpResponse::store_err(&quota_err);
            }
            store.ai_config().clone()
        };

        let header_key = req.headers.get("x-ai-api-key").map(String::as_str);
        let action = ai_req
            .action
            .clone()
            .unwrap_or_else(|| "completion".to_owned());

        match ai::complete(&cfg, &ai_req, header_key) {
            Ok(resp) => {
                if let Some(ref user) = authed
                    && let Ok(mut store) = self.store.lock()
                {
                    let _ = store.record_ai_usage(
                        &user.id,
                        &action,
                        &resp.provider,
                        &resp.model,
                        resp.usage.prompt_tokens,
                        resp.usage.completion_tokens,
                        "ok",
                    );
                }
                let val = serde_json::to_value(&resp).unwrap_or_else(|_| serde_json::json!({}));
                HttpResponse::json(200, &val)
            }
            Err((code, msg)) => {
                if let Some(ref user) = authed
                    && let Ok(mut store) = self.store.lock()
                {
                    let _ = store.record_ai_usage(
                        &user.id,
                        &action,
                        &cfg.provider,
                        &cfg.model,
                        est_prompt,
                        0,
                        code,
                    );
                }
                let status = match code {
                    "invalid_request" => 400,
                    "auth_error" => 401,
                    "provider_disabled" => 403,
                    "rate_limited" => 429,
                    _ => 502,
                };
                HttpResponse::error(status, code, &msg)
            }
        }
    }

    fn handle_ai_audit(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let records = store.ai_audit_for(&user.id);
        HttpResponse::json(200, &serde_json::json!({ "records": records }))
    }

    fn serve_static(&self, url_path: &str) -> HttpResponse {
        let Some(ref webapp_root) = self.webapp_dir else {
            return HttpResponse::error(404, "not_found", "route not found");
        };

        let rel = url_path.trim_start_matches('/');
        let rel_path = Path::new(rel);
        for comp in rel_path.components() {
            if !matches!(comp, Component::Normal(_)) {
                return HttpResponse::error(403, "forbidden", "path traversal refused");
            }
        }

        let full_path = webapp_root.join(rel_path);
        let Ok(bytes) = std::fs::read(&full_path) else {
            return HttpResponse::error(404, "not_found", "static asset not found");
        };

        if (url_path == "/editor.html" || url_path == "/embed.html")
            && let Ok(html) = String::from_utf8(bytes.clone())
        {
            let tag = r#"<script type="module" src="/src/hub_client.mjs"></script></head>"#;
            let injected = if html.contains("/src/hub_client.mjs") {
                html
            } else {
                html.replacen("</head>", tag, 1)
            };
            return HttpResponse::bytes(200, "text/html; charset=utf-8", injected.into_bytes());
        }

        let mime = content_type_for(&full_path);
        HttpResponse::bytes(200, mime, bytes)
    }

    fn handle_admin_metrics(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let mut metrics = store.get_metrics();
        let (active_ws_rooms, active_collaborators) = self.rooms.live_telemetry();
        metrics["active_rooms"] = serde_json::json!(active_ws_rooms);
        metrics["active_ws_rooms"] = serde_json::json!(active_ws_rooms);
        metrics["active_collaborators"] = serde_json::json!(active_collaborators);
        HttpResponse::json(200, &metrics)
    }

    fn handle_admin_list_users(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let users: Vec<serde_json::Value> =
            store.list_all_users().iter().map(user_payload).collect();
        HttpResponse::json(200, &serde_json::json!({ "users": users }))
    }

    fn handle_admin_create_user(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let email = body
            .get("email")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        let name = body
            .get("name")
            .or_else(|| body.get("display_name"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let password = body
            .get("password")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let status = body
            .get("status")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("active");
        if !matches!(status, "active" | "suspended" | "quarantined") {
            return HttpResponse::error(
                400,
                "invalid_status",
                "status must be active, suspended, or quarantined",
            );
        }
        let is_admin = body
            .get("is_admin")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        let quotas = body.get("quotas").and_then(|value| {
            serde_json::from_value::<crate::hub::store::AccountQuotas>(value.clone()).ok()
        });

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let (created, session) = match store.register_user(email, name, password) {
            Ok(value) => value,
            Err(error) => return HttpResponse::store_err(&error),
        };
        // Provisioning is an administrative act, not a login; discard the auto-issued token.
        let _ = store.logout(&session.token);
        match store.update_user_by_admin(&created.id, None, Some(status), Some(is_admin), quotas) {
            Ok(updated) => {
                store.record_audit(
                    &user.id,
                    &user.email,
                    "user_created",
                    "user",
                    &updated.id,
                    &format!(
                        "Administrator provisioned {} (status: {}, admin: {})",
                        updated.email, updated.status, updated.is_admin
                    ),
                    None,
                );
                HttpResponse::json(201, &serde_json::json!({ "user": user_payload(&updated) }))
            }
            Err(error) => HttpResponse::store_err(&error),
        }
    }

    fn handle_admin_update_user(&self, req: &HttpRequest, target_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let name = body.get("name").and_then(serde_json::Value::as_str);
        let status = body.get("status").and_then(serde_json::Value::as_str);
        if target_id == user.id && status.is_some_and(|value| value != "active") {
            return HttpResponse::error(
                400,
                "self_suspension_refused",
                "An administrator cannot suspend or quarantine their own active session",
            );
        }
        let is_admin = body.get("is_admin").and_then(serde_json::Value::as_bool);
        let quotas = body.get("quotas").and_then(|q| {
            serde_json::from_value::<crate::hub::store::AccountQuotas>(q.clone()).ok()
        });

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.update_user_by_admin(target_id, name, status, is_admin, quotas) {
            Ok(updated) => {
                store.record_audit(
                    &user.id,
                    &user.email,
                    "user_updated",
                    "user",
                    target_id,
                    &format!("Administrator updated user {}", updated.email),
                    None,
                );
                HttpResponse::json(200, &serde_json::json!({ "user": user_payload(&updated) }))
            }
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_admin_ai_audit(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let limit: usize = parse_query_param(&req.query, "limit")
            .and_then(|value| value.parse().ok())
            .unwrap_or(100);
        let user_id = parse_query_param(&req.query, "user_id");
        let provider = parse_query_param(&req.query, "provider");
        let status = parse_query_param(&req.query, "status");
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let records = store.list_ai_audit_all(
            limit,
            user_id.as_deref(),
            provider.as_deref(),
            status.as_deref(),
        );
        let audit: Vec<serde_json::Value> = records
            .iter()
            .map(|record| {
                let account = store.user(&record.user_id);
                serde_json::json!({
                    "timestamp": record.timestamp,
                    "user_id": record.user_id,
                    "user_email": account.map(|value| value.email.clone()),
                    "user_name": account.map(|value| value.name.clone()),
                    "purpose": record.purpose,
                    "provider": record.provider,
                    "model": record.model,
                    "prompt_tokens": record.prompt_tokens,
                    "completion_tokens": record.completion_tokens,
                    "total_tokens": record.prompt_tokens.saturating_add(record.completion_tokens),
                    "status": record.status,
                })
            })
            .collect();
        HttpResponse::json(
            200,
            &serde_json::json!({ "audit": audit, "count": audit.len() }),
        )
    }

    fn handle_admin_audit(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let limit: usize = parse_query_param(&req.query, "limit")
            .and_then(|value| value.parse().ok())
            .unwrap_or(100);
        let action = parse_query_param(&req.query, "action");
        let country = parse_query_param(&req.query, "country");
        let actor = parse_query_param(&req.query, "actor");
        let search =
            parse_query_param(&req.query, "search").or_else(|| parse_query_param(&req.query, "q"));
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let audit = store.list_audit_filtered(
            limit,
            action.as_deref(),
            country.as_deref(),
            actor.as_deref(),
            search.as_deref(),
        );
        HttpResponse::json(200, &serde_json::json!({ "audit": audit }))
    }

    fn handle_admin_list_emails(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let limit: usize = req
            .query
            .strip_prefix("limit=")
            .and_then(|l| l.parse().ok())
            .unwrap_or(50);
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let emails = store.list_dispatched_emails(limit);
        HttpResponse::json(200, &serde_json::json!({ "emails": emails }))
    }

    fn handle_admin_get_email_config(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let cfg = store.email_config();
        HttpResponse::json(
            200,
            &serde_json::json!({
                "enabled": cfg.enabled,
                "smtp_host": cfg.smtp_host,
                "smtp_port": cfg.smtp_port,
                "smtp_user": cfg.smtp_user,
                "smtp_tls": cfg.smtp_tls,
                "from_name": cfg.from_name,
                "from_email": cfg.from_email,
                "has_password": !cfg.smtp_pass.is_empty(),
            }),
        )
    }

    fn handle_admin_put_email_config(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let mut cfg = store.email_config().clone();
        if let Some(en) = body.get("enabled").and_then(serde_json::Value::as_bool) {
            cfg.enabled = en;
        }
        if let Some(host) = body.get("smtp_host").and_then(serde_json::Value::as_str) {
            cfg.smtp_host = host.trim().to_string();
        }
        if let Some(port) = body.get("smtp_port").and_then(serde_json::Value::as_u64) {
            cfg.smtp_port = port as u16;
        }
        if let Some(user_str) = body.get("smtp_user").and_then(serde_json::Value::as_str) {
            cfg.smtp_user = user_str.trim().to_string();
        }
        if let Some(pass) = body.get("smtp_pass").and_then(serde_json::Value::as_str) {
            if !pass.is_empty() {
                cfg.smtp_pass = pass.to_string();
            }
        }
        if let Some(tls) = body.get("smtp_tls").and_then(serde_json::Value::as_bool) {
            cfg.smtp_tls = tls;
        }
        if let Some(fn_str) = body.get("from_name").and_then(serde_json::Value::as_str) {
            cfg.from_name = fn_str.trim().to_string();
        }
        if let Some(fe) = body.get("from_email").and_then(serde_json::Value::as_str) {
            cfg.from_email = fe.trim().to_string();
        }
        match store.update_email_config(cfg.clone()) {
            Ok(_) => {
                store.record_audit(
                    &user.id,
                    &user.email,
                    "email_config_updated",
                    "email",
                    "smtp",
                    "Updated SMTP email dispatch settings",
                    None,
                );
                HttpResponse::json(200, &serde_json::json!({ "ok": true, "email_config": cfg }))
            }
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_admin_test_email(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let recipient = serde_json::from_slice::<serde_json::Value>(&req.body)
            .ok()
            .and_then(|v| {
                v.get("to")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_string)
            })
            .unwrap_or_else(|| user.email.clone());

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let (subject, body_html) = crate::hub::email::render_test_email(&recipient);
        let delivery_status = match crate::hub::email::dispatch_email(
            store.email_config(),
            &recipient,
            &subject,
            &body_html,
        ) {
            Ok(s) => s,
            Err(e) => format!("failed: {e}"),
        };
        let log_entry =
            store.record_dispatched_email(&recipient, &subject, &body_html, &delivery_status, None);
        store.record_audit(
            &user.id,
            &user.email,
            "email_test_dispatched",
            "email",
            &log_entry.id,
            &format!("Sent test dispatch to {recipient}"),
            None,
        );
        HttpResponse::json(
            200,
            &serde_json::json!({
                "ok": true,
                "status": delivery_status,
                "email": log_entry,
            }),
        )
    }

    fn handle_document_get_security(&self, req: &HttpRequest, doc_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let Some(doc) = store.document(doc_id) else {
            return HttpResponse::error(404, "not_found", "document not found");
        };
        let role = store.resolve_document_role(doc, Some(&user.id));
        if role.as_deref() != Some("owner") && !user.is_admin {
            return HttpResponse::error(
                403,
                "forbidden",
                "only document owners or administrators can inspect security policy",
            );
        }
        HttpResponse::json(
            200,
            &serde_json::json!({
                "document_id": doc.id,
                "security": doc.security,
            }),
        )
    }

    fn handle_document_put_security(&self, req: &HttpRequest, doc_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let Some(existing) = store.document(doc_id).map(|doc| doc.security.clone()) else {
            return HttpResponse::error(404, "not_found", "Document not found");
        };

        // PATCH semantics: an omitted field keeps its current value. The previous handler
        // defaulted every absent boolean to `false`, so updating only the watermark silently
        // disabled the geofence and the proxy block (audit finding ZM-10).
        let mut sec = existing;
        if body.get("allowed_domains").is_some() {
            sec.allowed_domains = body
                .get("allowed_domains")
                .and_then(serde_json::Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(serde_json::Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
        }
        if body.get("allowed_countries").is_some() {
            sec.allowed_countries = body
                .get("allowed_countries")
                .and_then(serde_json::Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(serde_json::Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_ascii_uppercase())
                        .collect()
                })
                .unwrap_or_default();
        }
        if body.get("watermark").is_some() {
            sec.watermark = body
                .get("watermark")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
        }
        for (key, target) in [
            ("block_proxies", &mut sec.block_proxies),
            ("restrict_resharing", &mut sec.restrict_resharing),
            ("notify_on_download", &mut sec.notify_on_download),
            ("notify_on_copy", &mut sec.notify_on_copy),
            ("notify_on_share", &mut sec.notify_on_share),
        ] {
            if let Some(value) = body.get(key).and_then(serde_json::Value::as_bool) {
                *target = value;
            }
        }

        match store.update_document_security(&user.id, doc_id, sec) {
            Ok(updated) => HttpResponse::json(200, &document_payload(&updated)),
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_admin_get_security_config(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        HttpResponse::json(
            200,
            &serde_json::to_value(store.security_config()).unwrap_or_default(),
        )
    }

    fn handle_admin_put_security_config(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(cfg) = serde_json::from_slice::<SecuritySettingsConfig>(&req.body) else {
            return HttpResponse::error(
                400,
                "invalid_json",
                "expected SecuritySettingsConfig JSON",
            );
        };
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let origin = self.client_origin(req, &store.security_config().trusted_cidrs.clone());
        store.record_audit(
            &user.id,
            &user.email,
            "security_config_updated",
            "security",
            "system",
            &format!(
                "Geofence: {}, Countries: {:?}, Anti-Proxy: {}, Domains: {:?}",
                cfg.geofence_enabled,
                cfg.default_allowed_countries,
                cfg.block_all_proxies,
                cfg.allowed_domains
            ),
            Some(&origin.ip),
        );
        match store.update_security_config(cfg) {
            Ok(saved) => HttpResponse::json(200, &serde_json::to_value(saved).unwrap_or_default()),
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_admin_get_collab_config(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        HttpResponse::json(
            200,
            &serde_json::to_value(store.collab_config()).unwrap_or_default(),
        )
    }

    fn handle_admin_put_collab_config(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(cfg) = serde_json::from_slice::<DocCollabConfig>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected DocCollabConfig JSON");
        };
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let origin = self.client_origin(req, &store.security_config().trusted_cidrs.clone());
        store.record_audit(
            &user.id,
            &user.email,
            "collab_config_updated",
            "collab",
            "system",
            &format!(
                "Default role: {}, Allow public: {}, Max size: {}MB",
                cfg.default_public_role, cfg.allow_public_links, cfg.max_import_size_mb
            ),
            Some(&origin.ip),
        );
        match store.update_collab_config(cfg) {
            Ok(saved) => HttpResponse::json(200, &serde_json::to_value(saved).unwrap_or_default()),
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_migrate_providers(&self, _req: &HttpRequest) -> HttpResponse {
        HttpResponse::json(
            200,
            &serde_json::json!({
                "providers": [
                    {
                        "id": "google_docs",
                        "name": "Google Docs & Drive",
                        "description": "Migrate documents directly from Google Docs via public or shared URL, Document ID, or OAuth token. Automatically converts Google Docs into full-fidelity Ugadocs collaborative documents.",
                        "supported_inputs": ["url", "doc_id", "oauth_token"]
                    },
                    {
                        "id": "batch",
                        "name": "Bulk Enterprise Folder / Files",
                        "description": "Batch migrate multiple documents or whole directory structures (Word DOCX, PDF, ODT, RTF, TXT) with automatic parallel processing.",
                        "supported_inputs": ["files_array", "folder_upload"]
                    },
                    {
                        "id": "url",
                        "name": "Third-Party Cloud Link",
                        "description": "Import from any cloud storage or web link (Microsoft OneDrive, SharePoint, Dropbox, Nextcloud, S3).",
                        "supported_inputs": ["url"]
                    }
                ]
            }),
        )
    }

    fn handle_migrate_document(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };

        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };

        let provider = body
            .get("provider")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("google_docs");
        let ws_id = body
            .get("workspace_id")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);

        // 1. Batch Migration
        if provider == "batch" {
            let Some(doc_list) = body
                .get("documents")
                .or_else(|| body.get("batch_files"))
                .or_else(|| body.get("files"))
                .and_then(serde_json::Value::as_array)
            else {
                return HttpResponse::error(400, "invalid_batch", "expected 'documents' array");
            };

            let Ok(mut store) = self.store.lock() else {
                return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
            };

            let mut imported = Vec::new();
            for item in doc_list {
                let title = item
                    .get("filename")
                    .or_else(|| item.get("title"))
                    .or_else(|| item.get("name"))
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("Migrated Document.docx");
                let b64 = item
                    .get("data_base64")
                    .or_else(|| item.get("file_base64"))
                    .or_else(|| item.get("content_base64"))
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("");
                let bytes = BASE64_STD.decode(b64).unwrap_or_default();
                if bytes.is_empty() {
                    continue;
                }
                if let Ok(doc) = store.create_document_in_room(
                    &user.id,
                    title,
                    ws_id.clone(),
                    None,
                    None,
                    &bytes,
                ) {
                    let snap_url = format!("/api/rooms/{}/snapshot", doc.room_id);
                    let editor_url = if title.to_ascii_lowercase().ends_with(".pdf") {
                        format!(
                            "/editor.html?room={}&document={}&mode=view",
                            doc.room_id, snap_url
                        )
                    } else {
                        format!("/editor.html?room={}&document={}", doc.room_id, snap_url)
                    };
                    imported.push(serde_json::json!({
                        "title": title,
                        "success": true,
                        "document": document_payload(&doc),
                        "editor_url": editor_url,
                    }));
                }
            }
            let count = imported.len();
            let origin = self.client_origin(req, &store.security_config().trusted_cidrs.clone());
            store.record_audit(
                &user.id,
                &user.email,
                "batch_migration_completed",
                "migration",
                "batch",
                &format!("Batch migrated {count} documents"),
                Some(&origin.ip),
            );
            return HttpResponse::json(
                200,
                &serde_json::json!({
                    "status": "completed",
                    "provider": "batch",
                    "count": count,
                    "migrated_count": count,
                    "imported": imported,
                    "results": imported,
                }),
            );
        }

        // 2. Google Docs & Direct URL Migration
        let url_str = body
            .get("url")
            .or_else(|| body.get("source_url"))
            .or_else(|| body.get("link"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        if url_str.trim().is_empty() {
            return HttpResponse::error(
                400,
                "missing_url",
                "Please provide a valid document URL or Google Docs link.",
            );
        }

        let custom_title = body.get("title").and_then(serde_json::Value::as_str);
        let auth_bearer = body.get("auth_bearer").and_then(serde_json::Value::as_str);

        let (inferred_name, bytes) = match fetch_external_document(url_str, auth_bearer) {
            Ok(res) => res,
            Err((status, code, msg)) => return HttpResponse::error(status, code, &msg),
        };

        let final_title = custom_title.unwrap_or(&inferred_name);

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };

        match store.create_document_in_room(&user.id, final_title, ws_id, None, None, &bytes) {
            Ok(doc) => {
                let snap_url = format!("/api/rooms/{}/snapshot", doc.room_id);
                let editor_url = if final_title.to_ascii_lowercase().ends_with(".pdf") {
                    format!(
                        "/editor.html?room={}&document={}&mode=view",
                        doc.room_id, snap_url
                    )
                } else {
                    format!("/editor.html?room={}&document={}", doc.room_id, snap_url)
                };
                let origin =
                    self.client_origin(req, &store.security_config().trusted_cidrs.clone());
                store.record_audit(
                    &user.id,
                    &user.email,
                    "document_migrated",
                    "document",
                    &doc.id,
                    &format!("Migrated from {provider} ({url_str}) as '{}'", doc.name),
                    Some(&origin.ip),
                );
                HttpResponse::json(
                    201,
                    &serde_json::json!({
                        "status": "migrated",
                        "provider": provider,
                        "document": document_payload(&doc),
                        "editor_url": editor_url,
                    }),
                )
            }
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_admin_get_storage_config(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        HttpResponse::json(
            200,
            &serde_json::to_value(store.storage_config()).unwrap_or_default(),
        )
    }

    fn handle_admin_put_storage_config(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(cfg) = serde_json::from_slice::<StorageConfig>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected StorageConfig JSON");
        };
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let origin = self.client_origin(req, &store.security_config().trusted_cidrs.clone());
        store.record_audit(
            &user.id,
            &user.email,
            "storage_config_updated",
            "storage",
            "system",
            &format!(
                "Driver: {}, Bucket: {}, S3: {}",
                cfg.driver, cfg.s3_bucket, cfg.s3_endpoint
            ),
            Some(&origin.ip),
        );
        match store.update_storage_config(cfg) {
            Ok(saved) => HttpResponse::json(200, &serde_json::to_value(saved).unwrap_or_default()),
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_admin_create_backup(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.create_backup(&user.id, &user.email) {
            Ok(bak) => HttpResponse::json(201, &serde_json::to_value(bak).unwrap_or_default()),
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_admin_storage_probe(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.probe_storage() {
            Ok(result) => HttpResponse::json(200, &result),
            Err(error) => HttpResponse::store_err(&error),
        }
    }

    fn handle_admin_list_backups(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        HttpResponse::json(
            200,
            &serde_json::json!({
                "backups": store.list_backups(),
            }),
        )
    }

    fn handle_admin_download_backup(&self, req: &HttpRequest, backup_id: &str) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let Some(path) = store.backup_path(backup_id) else {
            return HttpResponse::error(404, "not_found", "Backup archive not found");
        };
        let bytes = match std::fs::read(&path) {
            Ok(b) => b,
            Err(e) => return HttpResponse::error(500, "io_error", &e.to_string()),
        };
        let filename = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("ugadocs_backup.tar");
        HttpResponse::bytes(200, "application/x-tar", bytes).with_header(
            "Content-Disposition",
            format!("attachment; filename=\"{filename}\""),
        )
    }

    fn handle_admin_restore_backup(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let backup_id = body
            .get("backup_id")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        if backup_id.is_empty() {
            return HttpResponse::error(400, "bad_request", "backup_id is required");
        }
        let allow_metadata_only = body
            .get("metadata_only")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);

        // Release journal handles before the store swaps the rooms directory.
        self.rooms.close_all();

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };

        match store.restore_backup(&user.id, &user.email, backup_id, allow_metadata_only) {
            Ok(summary) => HttpResponse::json(200, &summary),
            Err(err) => HttpResponse::store_err(&err),
        }
    }

    fn handle_admin_export_audit(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_token, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "administrator privileges required");
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };

        let mut action: Option<String> = None;
        let mut country: Option<String> = None;
        let mut search: Option<String> = None;

        for pair in req.query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                match k {
                    "action" => action = Some(v.to_string()),
                    "country" => country = Some(v.to_string()),
                    "search" | "q" => search = Some(v.to_string()),
                    _ => {}
                }
            }
        }

        let csv = store.export_audit_csv(action.as_deref(), country.as_deref(), search.as_deref());
        HttpResponse::bytes(200, "text/csv; charset=utf-8", csv.into_bytes()).with_header(
            "Content-Disposition",
            "attachment; filename=\"ugadocs-audit-trail.csv\"",
        )
    }

    fn handle_onboard_organization(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "sign in to onboard an organization");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let name = body
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        let domain = body
            .get("domain")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        if name.is_empty() || domain.is_empty() {
            return HttpResponse::error(
                400,
                "missing_fields",
                "organization name and domain are required",
            );
        }
        let tier = body
            .get("tier")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("sovereign_enterprise");
        let support_tier = body
            .get("support_tier")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("sovereign_24_7");
        let contact_name = body
            .get("contact_name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or(&user.name);
        let contact_email = body
            .get("contact_email")
            .and_then(serde_json::Value::as_str)
            .unwrap_or(&user.email);
        let contact_phone = body
            .get("contact_phone")
            .and_then(serde_json::Value::as_str);

        let quotas = body
            .get("quotas")
            .and_then(|q| serde_json::from_value::<OrgQuotas>(q.clone()).ok());

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };

        match store.onboard_organization(
            &user.id,
            name,
            domain,
            tier,
            support_tier,
            contact_name,
            contact_email,
            contact_phone,
            quotas,
        ) {
            Ok(org) => {
                let telemetry = store.calculate_org_usage(&org.id);
                HttpResponse::json(
                    201,
                    &serde_json::json!({
                        "organization": org,
                        "telemetry": telemetry,
                    }),
                )
            }
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_list_organizations(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "sign in to view organizations");
        };
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };

        match store.list_organizations(&user.id) {
            Ok(list) => {
                let mapped: Vec<serde_json::Value> = list
                    .into_iter()
                    .map(|(org, telemetry)| {
                        serde_json::json!({
                            "organization": org,
                            "telemetry": telemetry,
                        })
                    })
                    .collect();
                HttpResponse::json(200, &serde_json::json!({ "organizations": mapped }))
            }
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_get_organization(&self, req: &HttpRequest, org_id: &str) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.get_organization(&user.id, org_id) {
            Ok((org, telemetry)) => HttpResponse::json(
                200,
                &serde_json::json!({
                    "organization": org,
                    "telemetry": telemetry,
                }),
            ),
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_update_org_quotas(&self, req: &HttpRequest, org_id: &str) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "admin authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(
                403,
                "forbidden",
                "administrator privileges required to adjust quotas",
            );
        }
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let Ok(quotas) =
            serde_json::from_value::<OrgQuotas>(body.get("quotas").cloned().unwrap_or(body))
        else {
            return HttpResponse::error(400, "invalid_quotas", "malformed quota parameters");
        };
        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.update_org_quotas(&user.id, org_id, quotas) {
            Ok(org) => {
                let telemetry = store.calculate_org_usage(org_id);
                HttpResponse::json(
                    200,
                    &serde_json::json!({
                        "organization": org,
                        "telemetry": telemetry,
                    }),
                )
            }
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_create_org_support_ticket(&self, req: &HttpRequest, org_id: &str) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "sign in to submit support request");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let subject = body
            .get("subject")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        let description = body
            .get("description")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        if subject.is_empty() || description.is_empty() {
            return HttpResponse::error(
                400,
                "missing_fields",
                "subject and description are required",
            );
        }
        let category = body
            .get("category")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("general");
        let priority = body
            .get("priority")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("standard");

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.create_support_ticket(
            &user.id,
            org_id,
            subject,
            category,
            priority,
            description,
        ) {
            Ok(ticket) => HttpResponse::json(201, &serde_json::json!({ "ticket": ticket })),
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_list_org_support_tickets(&self, req: &HttpRequest, org_id: &str) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.list_support_tickets(&user.id, Some(org_id)) {
            Ok(tickets) => HttpResponse::json(200, &serde_json::json!({ "tickets": tickets })),
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_list_all_support_tickets(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.list_support_tickets(&user.id, None) {
            Ok(tickets) => HttpResponse::json(200, &serde_json::json!({ "tickets": tickets })),
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_resolve_support_ticket(&self, req: &HttpRequest, ticket_id: &str) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "authentication required");
        };
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let notes = body
            .get("resolution_notes")
            .or_else(|| body.get("notes"))
            .and_then(serde_json::Value::as_str);
        let status = body
            .get("status")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("resolved");

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.resolve_support_ticket(&user.id, ticket_id, status, notes) {
            Ok(ticket) => HttpResponse::json(200, &serde_json::json!({ "ticket": ticket })),
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_admin_list_misuse(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "admin authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "admin privileges required");
        }
        let org_filter = parse_query_param(&req.query, "org_id");
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.list_misuse_incidents(&user.id) {
            Ok(mut incidents) => {
                if let Some(ref org_id) = org_filter {
                    incidents.retain(|i| i.org_id.as_deref() == Some(org_id));
                }
                HttpResponse::json(200, &serde_json::json!({ "incidents": incidents }))
            }
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_admin_misuse_action(&self, req: &HttpRequest, incident_id: &str) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "admin authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "admin privileges required");
        }
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&req.body) else {
            return HttpResponse::error(400, "invalid_json", "expected JSON object");
        };
        let action = body
            .get("action")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("quarantine");
        let notes = body.get("notes").and_then(serde_json::Value::as_str);

        let Ok(mut store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        match store.take_misuse_action(&user.id, incident_id, action, notes) {
            Ok(incident) => HttpResponse::json(200, &serde_json::json!({ "incident": incident })),
            Err(e) => HttpResponse::store_err(&e),
        }
    }

    fn handle_admin_usage_telemetry(&self, req: &HttpRequest) -> HttpResponse {
        let Some((_tok, user)) = self.authenticate(req) else {
            return HttpResponse::error(401, "unauthorized", "admin authentication required");
        };
        if !user.is_admin {
            return HttpResponse::error(403, "forbidden", "admin privileges required");
        }
        let Ok(store) = self.store.lock() else {
            return HttpResponse::error(500, "lock_poisoned", "store lock poisoned");
        };
        let mut system = store.get_metrics();
        let (active_ws_rooms, active_collaborators) = self.rooms.live_telemetry();
        system["active_rooms"] = serde_json::json!(active_ws_rooms);
        system["active_ws_rooms"] = serde_json::json!(active_ws_rooms);
        system["active_collaborators"] = serde_json::json!(active_collaborators);
        match store.list_organizations(&user.id) {
            Ok(pairs) => {
                let mut total_docs = 0u64;
                let mut total_storage = 0u64;
                let mut total_ai_tokens = 0u64;
                let mut total_members = 0u64;
                let mut total_exports = 0u64;
                let mut total_incidents = 0u64;

                let breakdown: Vec<serde_json::Value> = pairs
                    .iter()
                    .map(|(org, t)| {
                        total_docs += t.document_count;
                        total_storage += t.storage_bytes;
                        total_ai_tokens += t.ai_tokens;
                        total_members += t.member_count;
                        total_exports += t.exports_today;
                        total_incidents += t.flagged_incidents;
                        serde_json::json!({
                            "organization_id": org.id,
                            "organization_name": org.name,
                            "domain": org.domain,
                            "tier": org.tier,
                            "support_tier": org.support_tier,
                            "telemetry": t,
                            "quotas": org.quotas,
                        })
                    })
                    .collect();

                HttpResponse::json(
                    200,
                    &serde_json::json!({
                        "totals": {
                            "organizations": pairs.len(),
                            "documents": total_docs,
                            "storage_bytes": total_storage,
                            "ai_tokens": total_ai_tokens,
                            "members": total_members,
                            "exports_today": total_exports,
                            "flagged_incidents": total_incidents,
                        },
                        "organizations": breakdown,
                        "system": system,
                        "live_collaboration": {
                            "active_ws_rooms": active_ws_rooms,
                            "active_collaborators": active_collaborators,
                        },
                    }),
                )
            }
            Err(e) => HttpResponse::store_err(&e),
        }
    }
}

fn parse_google_doc_id(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if let Some(idx) = trimmed.find("/document/d/") {
        let rest = &trimmed[idx + "/document/d/".len()..];
        let id: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        if !id.is_empty() {
            return Some(id);
        }
    }
    if let Some(idx) = trimmed.find("/file/d/") {
        let rest = &trimmed[idx + "/file/d/".len()..];
        let id: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        if !id.is_empty() {
            return Some(id);
        }
    }
    if !trimmed.contains('/') && !trimmed.contains('?') && trimmed.len() >= 25 {
        return Some(trimmed.to_string());
    }
    None
}

fn fetch_external_document(
    url: &str,
    auth_bearer: Option<&str>,
) -> Result<(String, Vec<u8>), (u16, &'static str, String)> {
    let trimmed = url.trim();
    let (target_url, default_title) = if let Some(doc_id) = parse_google_doc_id(trimmed) {
        (
            format!("https://docs.google.com/document/d/{doc_id}/export?format=docx"),
            format!("Google Doc {doc_id}.docx"),
        )
    } else {
        let last_seg = trimmed
            .split('?')
            .next()
            .unwrap_or(trimmed)
            .split('/')
            .last()
            .unwrap_or("migrated_document.docx");
        let name = if last_seg.is_empty() {
            "migrated_document.docx"
        } else {
            last_seg
        };
        (trimmed.to_string(), name.to_string())
    };

    let tmp_path = std::env::temp_dir().join(format!("ugadocs_mig_{}.bin", generate_id("tmp")));
    let mut cmd = Command::new("curl");
    cmd.arg("-sS")
        .arg("-L")
        .arg("--max-time")
        .arg("45")
        .arg("-o")
        .arg(&tmp_path);

    if let Some(tok) = auth_bearer {
        let t = tok.trim();
        if !t.is_empty() {
            cmd.arg("-H").arg(format!("Authorization: Bearer {t}"));
        }
    }
    cmd.arg(&target_url);

    let output = cmd.output().map_err(|e| {
        (
            502,
            "migration_fetch_failed",
            format!("Failed to execute external migration fetch: {e}"),
        )
    })?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        let _ = std::fs::remove_file(&tmp_path);
        return Err((
            502,
            "migration_fetch_failed",
            format!("External fetch error for {target_url}: {err}"),
        ));
    }

    let bytes = std::fs::read(&tmp_path).map_err(|e| {
        (
            500,
            "io_error",
            format!("Failed to read downloaded document: {e}"),
        )
    })?;
    let _ = std::fs::remove_file(&tmp_path);

    if bytes.is_empty() {
        return Err((
            400,
            "empty_document",
            format!("Downloaded document from {target_url} was 0 bytes."),
        ));
    }

    Ok((default_title, bytes))
}

fn user_payload(user: &UserAccount) -> serde_json::Value {
    serde_json::json!({
        "id": user.id,
        "user_id": user.id,
        "email": user.email,
        "name": user.name,
        "display_name": user.name,
        "initials": user.initials,
        "color": user.color,
        "is_admin": user.is_admin,
        "status": user.status,
        "created_at": user.created_at,
        "quotas": {
            "max_documents": user.quotas.max_documents,
            "max_storage_bytes": user.quotas.max_storage_bytes,
            "max_ai_requests": user.quotas.max_ai_requests,
            "max_ai_tokens": user.quotas.max_ai_tokens,
        },
        "usage": {
            "documents_count": user.usage.documents_count,
            "document_count": user.usage.documents_count,
            "storage_bytes": user.usage.storage_bytes,
            "storage_bytes_used": user.usage.storage_bytes,
            "ai_requests": user.usage.ai_requests,
            "ai_requests_used": user.usage.ai_requests,
            "ai_tokens": user.usage.ai_tokens,
            "ai_tokens_used": user.usage.ai_tokens,
        }
    })
}

fn document_payload(doc: &DocumentRecord) -> serde_json::Value {
    serde_json::json!({
        "id": doc.id,
        "document_id": doc.id,
        "title": doc.name,
        "name": doc.name,
        "room_id": doc.room_id,
        "owner_id": doc.owner_id,
        "workspace_id": doc.workspace_id,
        "latest_revision": doc.latest_revision,
        "link_access": doc.public_role.as_deref().unwrap_or("restricted"),
        "public_role": doc.public_role,
        "acl": doc.acl,
        "security": doc.security,
        "created_at": doc.created_at,
        "updated_at": doc.updated_at,
    })
}

fn role_rank(role: &str) -> u8 {
    match role {
        "viewer" => 1,
        "commenter" => 2,
        "suggester" => 3,
        "editor" => 4,
        "owner" => 5,
        _ => 0,
    }
}

fn content_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "wasm" => "application/wasm",
        "pdf" => "application/pdf",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        "jpeg" | "jpg" => "image/jpeg",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "txt" | "md" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn parse_query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let Some((k, v)) = pair.split_once('=') else {
            continue;
        };
        if k == key {
            return Some(percent_decode(v));
        }
    }
    None
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo)
                && let Ok(byte) = u8::try_from((h << 4) | l)
            {
                out.push(byte);
                i += 3;
                continue;
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn read_http_header(stream: &mut TcpStream) -> Option<(String, Vec<u8>)> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let header_end = loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
        if buf.len() >= MAX_HTTP_HEADER_BYTES {
            return None;
        }
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let leftover = buf.split_off(header_end);
    let header_text = String::from_utf8(buf).ok()?;
    Some((header_text, leftover))
}

fn parse_request_header(header_text: &str) -> Option<(String, String, BTreeMap<String, String>)> {
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_ascii_uppercase();
    let target = parts.next()?.to_owned();
    let _version = parts.next()?;

    let mut headers = BTreeMap::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((name, val)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), val.trim().to_owned());
        }
    }
    Some((method, target, headers))
}

fn write_response(stream: &mut TcpStream, resp: &HttpResponse) -> std::io::Result<()> {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: strict-origin-when-cross-origin\r\nX-Frame-Options: SAMEORIGIN\r\n",
        resp.status,
        resp.reason,
        resp.content_type,
        resp.body.len()
    );
    for (k, v) in &resp.headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    if !resp.body.is_empty() {
        stream.write_all(&resp.body)?;
    }
    stream.flush()
}
