// SPDX-License-Identifier: Apache-2.0

//! Durable, crash-safe state and blob store for `opendoc-hub` (`docs/184` §2–§3).
//!
//! Stores accounts, sessions, workspaces, document records, role-based access control lists
//! (ACLs), version metadata, room chat, mention notices, AI configuration, and account quotas
//! in `<data_dir>/hub-state.json` via atomic write-and-rename, alongside binary snapshots in
//! `<data_dir>/snapshots/` and version blobs in `<data_dir>/versions/`.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::access::role_capabilities;
use crate::hub::backup;
use crate::hub::crypto::{
    generate_id, generate_token, hash_password, password_hash_needs_upgrade, verify_password,
};
use crate::hub::object_store::{S3Client, S3Target};

/// Palette of WCAG-contrasted participant colours assigned to new accounts.
const AVATAR_COLORS: [&str; 8] = [
    "#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#4f46e5", "#b91c1c",
];

/// Minimal valid DOCX package used when a caller creates a document without a seed.
///
/// Seeding a real package (instead of a zero-byte file) keeps "new blank document" distinct from
/// "content is missing", which the snapshot endpoint now reports as an error.
pub const BLANK_DOCX_BYTES: &[u8] = include_bytes!("../../assets/blank.docx");

/// Current Unix epoch time in seconds.
#[must_use]
pub fn unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Derives up to two uppercase initials from a display name.
#[must_use]
pub fn derive_initials(name: &str) -> String {
    let mut out = String::new();
    for word in name.split_whitespace() {
        if let Some(ch) = word.chars().next() {
            for upper in ch.to_uppercase() {
                if out.chars().count() < 2 {
                    out.push(upper);
                }
            }
        }
        if out.chars().count() >= 2 {
            break;
        }
    }
    if out.is_empty() { "U".to_string() } else { out }
}

/// Per-account resource and AI usage ceilings (`docs/184` §2.1).
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct AccountQuotas {
    /// Maximum number of documents this account may own.
    pub max_documents: u64,
    /// Maximum cumulative snapshot/version bytes this account may store.
    pub max_storage_bytes: u64,
    /// Maximum AI requests permitted in the current billing/usage window.
    pub max_ai_requests: u64,
    /// Maximum AI tokens (prompt + completion) permitted.
    pub max_ai_tokens: u64,
}

impl Default for AccountQuotas {
    fn default() -> Self {
        Self {
            max_documents: 100,
            max_storage_bytes: 256 * 1024 * 1024,
            max_ai_requests: 1_000,
            max_ai_tokens: 2_000_000,
        }
    }
}

/// Live resource and AI usage counters for an account.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct AccountUsage {
    /// Number of documents currently owned.
    pub documents_count: u64,
    /// Bytes stored across snapshots and saved versions.
    pub storage_bytes: u64,
    /// Total AI requests made.
    pub ai_requests: u64,
    /// Total AI tokens consumed.
    pub ai_tokens: u64,
}

fn default_account_status() -> String {
    "active".to_string()
}

/// A registered user account.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct UserAccount {
    /// Stable user identifier (`usr_...`).
    pub id: String,
    /// Normalized lowercase email address.
    pub email: String,
    /// Attested display name.
    pub name: String,
    /// Attested initials (1–2 characters).
    pub initials: String,
    /// Attested cursor/presence colour (`#rrggbb`).
    pub color: String,
    /// Versioned PBKDF2-HMAC-SHA256 password hash; legacy hashes are migrated after login.
    #[serde(skip_serializing)]
    pub password_hash: String,
    /// Per-user random salt.
    #[serde(skip_serializing)]
    pub salt: String,
    /// Creation timestamp (seconds since Unix epoch).
    pub created_at: u64,
    /// Resource and AI quotas.
    pub quotas: AccountQuotas,
    /// Current resource and AI usage.
    pub usage: AccountUsage,
    /// Whether user is an organization administrator.
    #[serde(default)]
    pub is_admin: bool,
    /// Account status ("active", "suspended").
    #[serde(default = "default_account_status")]
    pub status: String,
}

/// Internal persisted representation of [`UserAccount`] that includes credentials.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
struct PersistedUserAccount {
    id: String,
    email: String,
    name: String,
    initials: String,
    color: String,
    password_hash: String,
    salt: String,
    created_at: u64,
    #[serde(default)]
    quotas: AccountQuotas,
    #[serde(default)]
    usage: AccountUsage,
    #[serde(default)]
    is_admin: bool,
    #[serde(default = "default_account_status")]
    status: String,
}

impl From<UserAccount> for PersistedUserAccount {
    fn from(u: UserAccount) -> Self {
        Self {
            id: u.id,
            email: u.email,
            name: u.name,
            initials: u.initials,
            color: u.color,
            password_hash: u.password_hash,
            salt: u.salt,
            created_at: u.created_at,
            quotas: u.quotas,
            usage: u.usage,
            is_admin: u.is_admin,
            status: u.status,
        }
    }
}

impl From<PersistedUserAccount> for UserAccount {
    fn from(p: PersistedUserAccount) -> Self {
        Self {
            id: p.id,
            email: p.email,
            name: p.name,
            initials: p.initials,
            color: p.color,
            password_hash: p.password_hash,
            salt: p.salt,
            created_at: p.created_at,
            quotas: p.quotas,
            usage: p.usage,
            is_admin: p.is_admin,
            status: p.status,
        }
    }
}

/// An authenticated user session.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct Session {
    /// Opaque bearer / cookie token.
    pub token: String,
    /// Owner user ID.
    pub user_id: String,
    /// Expiration timestamp (seconds since Unix epoch).
    pub expires_at: u64,
}

/// A member of a workspace with an assigned role.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct WorkspaceMember {
    /// User ID.
    pub user_id: String,
    /// Role (`viewer` | `commenter` | `suggester` | `editor` | `owner`).
    pub role: String,
}

/// A team workspace grouping members and documents.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct Workspace {
    /// Workspace ID (`ws_...`).
    pub id: String,
    /// Display name.
    pub name: String,
    /// Owner user ID.
    pub owner_id: String,
    /// Members and their workspace roles.
    pub members: Vec<WorkspaceMember>,
    /// Creation timestamp.
    pub created_at: u64,
}

/// Author metadata attached to a saved version or chat message.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct AuthorSummary {
    /// User ID.
    pub id: String,
    /// Display name.
    pub name: String,
}

/// Metadata for a saved `collabSnapshot()` version (`docs/169`, `docs/175` §11).
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct VersionRecord {
    /// Version ID (`ver_...`).
    pub id: String,
    /// Room revision at which the snapshot was taken.
    pub revision: u64,
    /// Creation timestamp (ISO-8601 or epoch ms for the editor's version timeline).
    #[serde(rename = "createdAt")]
    pub created_at: u64,
    /// Attested author from the Hub session.
    pub author: AuthorSummary,
    /// Optional version label.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Version kind (`"manual"` or `"auto"`).
    pub kind: String,
}

/// A real-time chat or `@AI` co-editor message inside a document room.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct RoomChatMessage {
    /// Message ID (`msg_...`).
    pub id: String,
    /// Room ID.
    pub room_id: String,
    /// Sender author summary (`usr_...` or `ai_assistant`).
    pub author: AuthorSummary,
    /// Sender avatar colour.
    pub color: String,
    /// Message text.
    pub text: String,
    /// Optional suggested text that a collaborator can insert into the document with one click.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggested_insert: Option<String>,
    /// Timestamp (seconds since Unix epoch).
    pub created_at: u64,
}

/// A recorded `@mention` notification delivered through `window.opendoc.directory.notify`.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct MentionNotice {
    /// Notice ID.
    pub id: String,
    /// Target user ID.
    pub target_user_id: String,
    /// Sender user ID.
    pub from_user_id: String,
    /// Sender display name.
    pub from_name: String,
    /// Room ID where the mention occurred, if shared.
    pub room_id: Option<String>,
    /// Comment excerpt (bounded to 280 chars per `directory.mjs`).
    pub excerpt: String,
    /// Timestamp.
    pub created_at: u64,
}

/// An in-app security and activity notification for document owners and users.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct InAppNotification {
    /// Unique notification ID (`ntf_...`).
    pub id: String,
    /// Recipient user ID (e.g. document owner/creator).
    pub recipient_user_id: String,
    /// Target document ID.
    #[serde(default)]
    pub document_id: Option<String>,
    /// Target document title/name.
    #[serde(default)]
    pub document_title: Option<String>,
    /// Actor user ID who performed or attempted the action.
    pub actor_id: String,
    /// Actor display name.
    pub actor_name: String,
    /// Actor email address.
    pub actor_email: String,
    /// Event category:
    /// `"share_attempt_blocked"`, `"shared"`, `"login_accessed"`, `"downloaded"`, `"copied"`, `"vpn_blocked"`
    pub event_type: String,
    /// Short notification title.
    pub title: String,
    /// Informational message text.
    pub message: String,
    /// IP address of actor.
    #[serde(default)]
    pub ip_address: Option<String>,
    /// Whether the recipient has read/cleared the notification.
    #[serde(default)]
    pub read: bool,
    /// Creation timestamp (seconds since Unix epoch).
    pub created_at: u64,
}

/// A collaboration invitation for a document.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DocumentInvite {
    /// Unique invite ID (`inv_...`).
    pub id: String,
    /// Target document ID.
    pub document_id: String,
    /// Inviter user ID.
    pub inviter_id: String,
    /// Invitee email address.
    pub email: String,
    /// Granted role (`viewer`, `commenter`, `suggester`, `editor`).
    pub role: String,
    /// Secure high-entropy acceptance token (`tok_...`).
    pub token: String,
    /// Status: `"pending"`, `"accepted"`, or `"revoked"`.
    pub status: String,
    /// Creation timestamp.
    pub created_at: u64,
    /// Timestamp when accepted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accepted_at: Option<u64>,
    /// User ID who accepted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accepted_by: Option<String>,
}

fn default_true() -> bool {
    true
}

/// A named distribution list of email addresses created by an account.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct EmailGroup {
    /// Group ID (`grp_...`).
    pub id: String,
    /// Owner user ID (`usr_...`).
    pub owner_id: String,
    /// Group name (e.g. "Finance Ministry Board", "Auditors").
    pub name: String,
    /// Optional description.
    #[serde(default)]
    pub description: Option<String>,
    /// List of email addresses.
    pub emails: Vec<String>,
    /// Creation timestamp (Unix seconds).
    pub created_at: u64,
    /// Last update timestamp (Unix seconds).
    pub updated_at: u64,
}

/// An onboarded enterprise or public sector organization with dedicated support & quotas.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Organization {
    /// Organization ID (`org_...`).
    pub id: String,
    /// Official organization name (e.g. "Ministry of Finance, Planning & Economic Dev").
    pub name: String,
    /// Associated internet domain (e.g. "finance.go.ug").
    pub domain: String,
    /// Enterprise tier ("sovereign_enterprise", "government", "corporate", "education", "standard").
    pub tier: String,
    /// Support SLA tier ("24_7_mission_critical", "priority", "standard").
    pub support_tier: String,
    /// Primary administrative contact name.
    pub contact_name: String,
    /// Official contact email.
    pub contact_email: String,
    /// Official contact telephone (optional).
    #[serde(default)]
    pub contact_phone: Option<String>,
    /// Creation timestamp (Unix seconds).
    pub created_at: u64,
    /// Last update timestamp (Unix seconds).
    pub updated_at: u64,
    /// Organization status ("active", "suspended", "onboarding").
    pub status: String,
    /// Allocated clean usage quotas.
    pub quotas: OrgQuotas,
}

/// Resource quotas allocated to an entire organization.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct OrgQuotas {
    /// Maximum allowed active documents.
    pub max_documents: u64,
    /// Maximum storage allocation in bytes.
    pub max_storage_bytes: u64,
    /// Maximum AI tokens allowed.
    pub max_ai_tokens: u64,
    /// Maximum registered member accounts with this domain.
    pub max_members: u64,
    /// Maximum daily document exports across all members.
    pub max_daily_exports: u64,
}

impl Default for OrgQuotas {
    fn default() -> Self {
        Self {
            max_documents: 10_000,
            max_storage_bytes: 107_374_182_400, // 100 GB
            max_ai_tokens: 20_000_000,          // 20M tokens
            max_members: 200,
            max_daily_exports: 500,
        }
    }
}

/// Live usage metrics calculated for an organization.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize, Default)]
pub struct OrgUsageTelemetry {
    pub document_count: u64,
    pub storage_bytes: u64,
    pub ai_tokens: u64,
    pub member_count: u64,
    pub exports_today: u64,
    pub flagged_incidents: u64,
    pub open_support_tickets: u64,
}

/// An enterprise assistance request or support ticket.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct SupportTicket {
    /// Ticket ID (`tkt_...`).
    pub id: String,
    /// Organization ID.
    pub org_id: String,
    /// Organization name.
    pub org_name: String,
    /// Requesting user ID.
    pub user_id: String,
    /// Requesting user email.
    pub user_email: String,
    /// Requesting user name.
    pub user_name: String,
    /// Ticket summary/subject.
    pub subject: String,
    /// Assistance category ("migration", "disaster_recovery", "security_dlp", "performance", "quota_increase", "general").
    pub category: String,
    /// Priority level ("critical", "high", "medium", "low").
    pub priority: String,
    /// Problem description or request details.
    pub description: String,
    /// Ticket status ("open", "in_investigation", "resolved").
    pub status: String,
    /// Resolution notes from sovereign engineers (optional).
    #[serde(default)]
    pub resolution_notes: Option<String>,
    /// Creation timestamp (Unix seconds).
    pub created_at: u64,
    /// Last update timestamp (Unix seconds).
    pub updated_at: u64,
}

/// A flagged suspicious activity or security misuse incident.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct MisuseIncident {
    /// Incident ID (`mis_...`).
    pub id: String,
    /// Associated organization ID (if resolved).
    #[serde(default)]
    pub org_id: Option<String>,
    /// Offending actor user ID (if registered).
    #[serde(default)]
    pub actor_id: Option<String>,
    /// Actor email or attested identity.
    pub actor_email: String,
    /// Misuse category ("rapid_bulk_export", "excessive_auth_failures", "proxy_bypass_attempt", "privilege_escalation_attempt", "quota_spike", "dlp_violation").
    pub incident_type: String,
    /// Severity level ("critical", "high", "warning").
    pub severity: String,
    /// Human-readable explanation and telemetry evidence.
    pub details: String,
    /// Client IP address.
    #[serde(default)]
    pub ip_address: Option<String>,
    /// Target document ID (if applicable).
    #[serde(default)]
    pub document_id: Option<String>,
    /// Target document title (if applicable).
    #[serde(default)]
    pub document_title: Option<String>,
    /// Status ("flagged", "quarantined", "dismissed", "mitigated").
    pub status: String,
    /// Action taken notes (optional).
    #[serde(default)]
    pub action_taken: Option<String>,
    /// Detection timestamp (Unix seconds).
    pub created_at: u64,
}

/// Security and compliance policy attached to an individual document.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DocumentSecurityPolicy {
    /// Restricted email domains allowed to access this document (e.g. `["finance.go.ug"]`).
    #[serde(default)]
    pub allowed_domains: Vec<String>,
    /// ISO 3166-1 alpha-2 country codes geofencing this document (e.g. `["UG"]`).
    #[serde(default)]
    pub allowed_countries: Vec<String>,
    /// Whether proxy / VPN / anonymizer connections are strictly prohibited.
    #[serde(default)]
    pub block_proxies: bool,
    /// Watermark text to display/enforce for viewers (optional).
    #[serde(default)]
    pub watermark: Option<String>,
    /// Whether only the document owner can invite collaborators or modify sharing permissions.
    #[serde(default)]
    pub restrict_resharing: bool,
    /// Whether the document owner is alerted via email when the document is downloaded/exported.
    #[serde(default = "default_true")]
    pub notify_on_download: bool,
    /// Whether the document owner is alerted via email when a copy is created.
    #[serde(default = "default_true")]
    pub notify_on_copy: bool,
    /// Whether the document owner is alerted via email when the document is reshared.
    #[serde(default = "default_true")]
    pub notify_on_share: bool,
}

impl Default for DocumentSecurityPolicy {
    fn default() -> Self {
        Self {
            allowed_domains: Vec::new(),
            allowed_countries: Vec::new(),
            block_proxies: true,
            watermark: None,
            restrict_resharing: false,
            notify_on_download: true,
            notify_on_copy: true,
            notify_on_share: true,
        }
    }
}

/// A collaborative document managed by the Hub.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct DocumentRecord {
    /// Document ID (`doc_...`).
    pub id: String,
    /// Optional workspace ID (`ws_...`).
    pub workspace_id: Option<String>,
    /// Document title / filename.
    pub name: String,
    /// Owner user ID.
    pub owner_id: String,
    /// Paired `opendoc_relay` room ID (`room_...`).
    pub room_id: String,
    /// Highest persisted snapshot revision.
    pub latest_revision: u64,
    /// Link-sharing role for anyone with the link (`None` = restricted, or `viewer`/`commenter`/`suggester`/`editor`).
    pub public_role: Option<String>,
    /// Explicit per-user role grants (`user_id -> role`).
    pub acl: BTreeMap<String, String>,
    /// Security, domain restriction and geofencing policy.
    #[serde(default)]
    pub security: DocumentSecurityPolicy,
    /// Saved version history (oldest to newest; served newest-first by `listVersions`).
    pub versions: Vec<VersionRecord>,
    /// Room chat & AI co-editor transcript.
    #[serde(default)]
    pub chat: Vec<RoomChatMessage>,
    /// Creation timestamp.
    pub created_at: u64,
    /// Last checkpoint timestamp.
    pub updated_at: u64,
}

/// Configurable AI provider settings for the self-hosted Hub (`docs/184` §4).
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct AiServerConfig {
    /// Whether AI features are enabled on this Hub.
    pub enabled: bool,
    /// Provider preset: `"builtin"` | `"openai"` | `"anthropic"` | `"gemini"` | `"ollama"`.
    pub provider: String,
    /// Base URL for the upstream API (e.g. `https://api.openai.com/v1` or `http://localhost:11434/v1`).
    pub base_url: String,
    /// Default model name.
    pub model: String,
    /// Server-held API key (never returned in plaintext to non-owners).
    #[serde(default)]
    pub api_key: String,
    /// Default AI edit mode (`"suggest"` or `"direct"`).
    pub default_edit_mode: String,
}

impl Default for AiServerConfig {
    fn default() -> Self {
        let provider = std::env::var("UGADOCS_AI_PROVIDER")
            .or_else(|_| std::env::var("OPENDOC_AI_PROVIDER"))
            .unwrap_or_else(|_| "builtin".to_string());
        let base_url = std::env::var("UGADOCS_AI_BASE_URL")
            .or_else(|_| std::env::var("OPENDOC_AI_BASE_URL"))
            .unwrap_or_else(|_| match provider.as_str() {
                "openai" => "https://api.openai.com/v1".to_string(),
                "anthropic" => "https://api.anthropic.com".to_string(),
                "gemini" => "https://generativelanguage.googleapis.com/v1beta/openai".to_string(),
                "ollama" => "http://localhost:11434/v1".to_string(),
                _ => "builtin://local-assistant".to_string(),
            });
        let model = std::env::var("UGADOCS_AI_MODEL")
            .or_else(|_| std::env::var("OPENDOC_AI_MODEL"))
            .unwrap_or_else(|_| match provider.as_str() {
                "openai" => "gpt-4o-mini".to_string(),
                "anthropic" => "claude-3-5-sonnet-latest".to_string(),
                "gemini" => "gemini-2.5-flash".to_string(),
                "ollama" => "llama3.2:3b".to_string(),
                _ => "opendoc-local-assistant-v1".to_string(),
            });
        let api_key = std::env::var("UGADOCS_AI_API_KEY")
            .or_else(|_| std::env::var("OPENDOC_AI_API_KEY"))
            .unwrap_or_default();
        Self {
            enabled: true,
            provider,
            base_url,
            model,
            api_key,
            default_edit_mode: "suggest".to_string(),
        }
    }
}

/// Privacy-preserving audit record for an AI call (`docs/183` §12.4: never stores prompt or document text).
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct AiAuditRecord {
    /// Timestamp (seconds since Unix epoch).
    pub timestamp: u64,
    /// User ID who initiated the request.
    pub user_id: String,
    /// Declared purpose (`chat`, `rewrite`, `draft`, `summarise`, `translate`, `review`, `comment`, `test`).
    pub purpose: String,
    /// Provider id.
    pub provider: String,
    /// Model name.
    pub model: String,
    /// Prompt token count.
    pub prompt_tokens: u64,
    /// Completion token count.
    pub completion_tokens: u64,
    /// Outcome (`"ok"` or error code).
    pub status: String,
}

/// Audit trail entry for account, document, sharing, security and system events.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct AccountAuditEntry {
    /// Unique entry identifier (`aud_...`).
    pub id: String,
    /// Event timestamp (seconds since Unix epoch).
    pub timestamp: u64,
    /// Actor user ID (`usr_...` or `"system"`).
    pub actor_id: String,
    /// Actor email address.
    pub actor_email: String,
    /// Action category: `"login"`, `"register"`, `"document_create"`, `"document_import"`,
    /// `"document_share"`, `"invite_create"`, `"invite_accepted"`, `"invite_revoked"`,
    /// `"profile_updated"`, `"role_change"`, `"quota_updated"`, `"email_dispatched"`.
    pub action: String,
    /// Target entity type: `"auth"`, `"document"`, `"workspace"`, `"invite"`, `"user"`, `"email"`, `"ai"`.
    pub target_type: String,
    /// Target entity identifier.
    pub target_id: String,
    /// Human-readable explanation.
    pub details: String,
    /// Optional IP address of caller.
    pub ip_address: Option<String>,
}

/// Email dispatch configuration for Ugadocs enterprise notifications.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct EmailServerConfig {
    /// Whether email notifications are enabled.
    pub enabled: bool,
    /// SMTP hostname (e.g. `mail.ugadocs.ug` or `smtp.gmail.com`).
    pub smtp_host: String,
    /// SMTP port (e.g. 587, 465, or 25).
    pub smtp_port: u16,
    /// SMTP username.
    pub smtp_user: String,
    /// SMTP password (redacted in non-admin serialization).
    #[serde(default)]
    pub smtp_pass: String,
    /// Whether STARTTLS is expected.
    pub smtp_tls: bool,
    /// Sender display name.
    pub from_name: String,
    /// Sender email address.
    pub from_email: String,
}

impl Default for EmailServerConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            smtp_host: "smtp.ugadocs.ug".to_string(),
            smtp_port: 587,
            smtp_user: String::new(),
            smtp_pass: String::new(),
            smtp_tls: true,
            from_name: "Ugadocs Notifications".to_string(),
            from_email: "notifications@ugadocs.ug".to_string(),
        }
    }
}

/// A dispatched email journal record.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct DispatchedEmail {
    /// Unique email record identifier (`eml_...`).
    pub id: String,
    /// Recipient email address.
    pub recipient: String,
    /// Email subject line.
    pub subject: String,
    /// Full HTML body content.
    pub body_html: String,
    /// Status: `"delivered"`, `"queued"`, `"logged"`, or `"failed"`.
    pub status: String,
    /// Error message if failed.
    pub error: Option<String>,
    /// Dispatch timestamp.
    pub dispatched_at: u64,
}

/// Organization security, domain restriction and geofencing configuration.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct SecuritySettingsConfig {
    /// Whether global geofencing is enabled.
    pub geofence_enabled: bool,
    /// Default allowed countries for geofenced documents (e.g. `["UG"]`).
    pub default_allowed_countries: Vec<String>,
    /// Whether proxy / VPN connections are strictly prohibited across the organization.
    pub block_all_proxies: bool,
    /// Allowed organization email domains (e.g. `["ugadocs.ug", "go.ug"]`).
    pub allowed_domains: Vec<String>,
    /// Whether domain restriction is enforced organization-wide for all documents.
    pub enforce_strict_domain: bool,
    /// Custom trusted CIDR ranges (e.g. internal network subnets).
    pub trusted_cidrs: Vec<String>,
}

impl Default for SecuritySettingsConfig {
    fn default() -> Self {
        Self {
            geofence_enabled: false,
            default_allowed_countries: vec!["UG".to_string()],
            block_all_proxies: true,
            allowed_domains: vec!["ugadocs.ug".to_string(), "go.ug".to_string()],
            enforce_strict_domain: false,
            trusted_cidrs: vec![
                "127.0.0.1/32".to_string(),
                "10.0.0.0/8".to_string(),
                "192.168.0.0/16".to_string(),
            ],
        }
    }
}

/// Organization-wide collaboration and document management settings.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DocCollabConfig {
    /// Default public link access role (`"restricted"`, `"viewer"`, `"commenter"`, `"suggester"`, `"editor"`).
    pub default_public_role: String,
    /// Whether users are allowed to create public links.
    pub allow_public_links: bool,
    /// Maximum allowed upload/import file size in Megabytes.
    pub max_import_size_mb: u64,
    /// Document snapshot retention days (0 = unlimited).
    pub retention_days: u64,
    /// Default watermark text for public or external views.
    pub default_watermark: String,
}

impl Default for DocCollabConfig {
    fn default() -> Self {
        Self {
            default_public_role: "restricted".to_string(),
            allow_public_links: true,
            max_import_size_mb: 50,
            retention_days: 0,
            default_watermark: "Ugadocs Sovereign Document".to_string(),
        }
    }
}

/// Cloud storage, S3 object vault, and backup configuration.
fn default_primary_datacenter() -> String {
    "NITA-U National Data Centre (Kampala)".to_string()
}

fn default_driver() -> String {
    "local".to_string()
}

fn default_s3_bucket() -> String {
    "ugadocs-sovereign-vault".to_string()
}

fn default_s3_region() -> String {
    "ug-central-1".to_string()
}

fn default_retention_days() -> u64 {
    30
}

fn default_dr_datacenter() -> String {
    "NITA-U Jinja Disaster Recovery Site".to_string()
}

fn default_dr_bucket() -> String {
    "ugadocs-jinja-dr-vault".to_string()
}

/// Cloud storage, domestic object vault, and in-country disaster recovery configuration.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct StorageConfig {
    /// Active storage driver: `"local"` or `"s3"`.
    /// Active storage driver: `"local"`, `"uganda_domestic"`, or `"s3"`.
    #[serde(default = "default_driver")]
    pub driver: String,
    /// S3-compatible endpoint (e.g. `https://s3.af-south-1.amazonaws.com` or `http://localhost:9000`).
    /// Primary domestic datacenter / facility name.
    #[serde(default = "default_primary_datacenter")]
    pub primary_datacenter: String,
    /// Primary in-country S3/MinIO endpoint.
    #[serde(default)]
    pub s3_endpoint: String,
    /// S3 bucket name.
    #[serde(default = "default_s3_bucket")]
    pub s3_bucket: String,
    /// S3 region (e.g. `af-south-1`, `us-east-1`).
    /// S3 region (e.g. `ug-central-1` or `ug-kampala`).
    #[serde(default = "default_s3_region")]
    pub s3_region: String,
    /// S3 access key ID.
    #[serde(default)]
    pub s3_access_key: String,
    /// S3 secret access key.
    #[serde(default)]
    pub s3_secret_key: String,

    /// Strict domestic data sovereignty: rejects foreign cloud domains (AWS, Azure, GCP).
    #[serde(default = "default_true")]
    pub enforce_domestic_only: bool,

    /// Secondary in-country disaster recovery (DR) offsite backup replication.
    #[serde(default)]
    pub in_country_dr_enabled: bool,
    /// Secondary disaster recovery facility name (e.g. `"NITA-U Jinja Disaster Recovery Site"`).
    #[serde(default = "default_dr_datacenter")]
    pub dr_datacenter: String,
    /// Secondary in-country S3/MinIO endpoint.
    #[serde(default)]
    pub dr_endpoint: String,
    /// Secondary in-country bucket.
    #[serde(default = "default_dr_bucket")]
    pub dr_bucket: String,
    /// Secondary in-country access key.
    #[serde(default)]
    pub dr_access_key: String,
    /// Secondary in-country secret key.
    #[serde(default)]
    pub dr_secret_key: String,

    /// Number of days to retain automated backups.
    #[serde(default = "default_retention_days")]
    pub backup_retention_days: u64,
    /// Whether automated scheduled cloud backup is enabled.
    #[serde(default)]
    pub auto_backup_enabled: bool,
}

impl Default for StorageConfig {
    fn default() -> Self {
        let env_string = |name: &str, default: &str| {
            std::env::var(name)
                .ok()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| default.to_string())
        };
        let env_bool = |name: &str, default: bool| {
            std::env::var(name).ok().map_or(default, |value| {
                value == "1"
                    || value.eq_ignore_ascii_case("true")
                    || value.eq_ignore_ascii_case("yes")
            })
        };
        let env_u64 = |name: &str, default: u64| {
            std::env::var(name)
                .ok()
                .and_then(|value| value.parse().ok())
                .unwrap_or(default)
        };

        let s3_endpoint = env_string("UGADOCS_S3_ENDPOINT", "");
        let driver = env_string(
            "UGADOCS_STORAGE_DRIVER",
            if s3_endpoint.is_empty() {
                "local"
            } else {
                "uganda_domestic"
            },
        );
        Self {
            driver,
            primary_datacenter: env_string(
                "UGADOCS_PRIMARY_DC",
                "NITA-U National Data Centre (Kampala)",
            ),
            s3_endpoint,
            s3_bucket: env_string("UGADOCS_S3_BUCKET", "ugadocs-sovereign-vault"),
            s3_region: env_string("UGADOCS_S3_REGION", "ug-central-1"),
            s3_access_key: env_string("UGADOCS_S3_ACCESS_KEY", ""),
            s3_secret_key: env_string("UGADOCS_S3_SECRET_KEY", ""),
            enforce_domestic_only: env_bool("UGADOCS_ENFORCE_DOMESTIC", true),
            in_country_dr_enabled: env_bool("UGADOCS_DR_ENABLED", false),
            dr_datacenter: env_string("UGADOCS_DR_DC", "NITA-U Jinja Disaster Recovery Site"),
            dr_endpoint: env_string("UGADOCS_DR_ENDPOINT", ""),
            dr_bucket: env_string("UGADOCS_DR_BUCKET", "ugadocs-jinja-dr-vault"),
            dr_access_key: env_string("UGADOCS_DR_ACCESS_KEY", ""),
            dr_secret_key: env_string("UGADOCS_DR_SECRET_KEY", ""),
            backup_retention_days: env_u64("UGADOCS_BACKUP_RETENTION_DAYS", 30),
            auto_backup_enabled: env_bool("UGADOCS_AUTO_BACKUP", false),
        }
    }
}

/// Metadata for a recorded cloud or local system backup archive.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct BackupRecord {
    /// Unique backup ID (`bak_...`).
    pub id: String,
    /// Archive filename (e.g. `ugadocs_vault_20261109_bak123.json`).
    pub filename: String,
    /// Size in bytes.
    pub size_bytes: u64,
    /// Creation timestamp (Unix epoch seconds).
    pub created_at: u64,
    /// Location/destination: `"local"` or `"s3"`.
    pub destination: String,
    /// In-country DR replication status (e.g. `"replicated (NITA-U Jinja DR)"`, `"domestic local only"`).
    #[serde(default)]
    pub dr_replication: String,
    /// Backup schema (`2` carries document bytes; `0` is a legacy metadata-only archive).
    #[serde(default)]
    pub schema_version: u32,
    /// Total uncompressed content bytes in the archive.
    #[serde(default)]
    pub content_bytes: u64,
    /// Snapshot files included.
    #[serde(default)]
    pub snapshot_count: u64,
    /// Room journals included.
    #[serde(default)]
    pub journal_count: u64,
    /// Version files included.
    #[serde(default)]
    pub version_count: u64,
    /// SHA-256 of the embedded manifest.
    #[serde(default)]
    pub manifest_sha256: String,
    /// Actual primary object URI, when the archive was uploaded.
    #[serde(default)]
    pub primary_uri: Option<String>,
    /// Actual DR object URI, when replication completed.
    #[serde(default)]
    pub dr_uri: Option<String>,
    /// Actor who initiated the backup (`usr_...` or `"cron"`).
    pub created_by: String,
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct PersistedState {
    users: BTreeMap<String, PersistedUserAccount>,
    sessions: BTreeMap<String, Session>,
    workspaces: BTreeMap<String, Workspace>,
    documents: BTreeMap<String, DocumentRecord>,
    room_to_doc: BTreeMap<String, String>,
    #[serde(default)]
    invites: BTreeMap<String, DocumentInvite>,
    #[serde(default)]
    audit_log: Vec<AccountAuditEntry>,
    #[serde(default)]
    email_config: EmailServerConfig,
    #[serde(default)]
    email_log: Vec<DispatchedEmail>,
    #[serde(default)]
    security_config: SecuritySettingsConfig,
    #[serde(default)]
    collab_config: DocCollabConfig,
    #[serde(default)]
    storage_config: StorageConfig,
    #[serde(default)]
    backups: Vec<BackupRecord>,
    mentions: Vec<MentionNotice>,
    ai_config: AiServerConfig,
    ai_audit: Vec<AiAuditRecord>,
    #[serde(default)]
    ai_prompt_tokens: u64,
    #[serde(default)]
    ai_completion_tokens: u64,
    #[serde(default)]
    ai_tokens_by_provider: BTreeMap<String, u64>,
    #[serde(default)]
    ai_tokens_by_purpose: BTreeMap<String, u64>,
    #[serde(default)]
    email_groups: BTreeMap<String, EmailGroup>,
    #[serde(default)]
    notifications: Vec<InAppNotification>,
    #[serde(default)]
    organizations: BTreeMap<String, Organization>,
    #[serde(default)]
    support_tickets: Vec<SupportTicket>,
    #[serde(default)]
    misuse_incidents: Vec<MisuseIncident>,
}

/// Errors returned by [`HubStore`] operations.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StoreError {
    /// Invalid input field or value.
    BadRequest(String),
    /// Missing or invalid authentication credentials.
    Unauthorised(String),
    /// Authenticated user lacks permission for the target resource.
    Forbidden(String),
    /// Requested entity does not exist.
    NotFound(String),
    /// Account quota exceeded.
    QuotaExceeded {
        /// Machine-readable quota code (`max_documents`, `max_storage_bytes`, `over-budget`).
        code: &'static str,
        /// Human-readable explanation.
        message: String,
    },
    /// Underlying filesystem error.
    Io(String),
}

impl core::fmt::Display for StoreError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::BadRequest(msg)
            | Self::Unauthorised(msg)
            | Self::Forbidden(msg)
            | Self::NotFound(msg)
            | Self::Io(msg) => f.write_str(msg),
            Self::QuotaExceeded { message, .. } => f.write_str(message),
        }
    }
}

impl core::error::Error for StoreError {}

/// Categories of perimeter security violations.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum SecurityViolationKind {
    /// Proxy, VPN, or anonymizer detected.
    Proxy,
    /// Request country not permitted by document or organization geofence.
    Geofence,
    /// User email domain not permitted by document or organization policy.
    Domain,
}

/// A structured perimeter security violation.
#[derive(Debug, Clone)]
pub struct SecurityViolation {
    /// Violation kind.
    pub kind: SecurityViolationKind,
    /// Human-readable explanation.
    pub message: String,
}

impl core::fmt::Display for SecurityViolation {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl core::error::Error for SecurityViolation {}

/// Numeric rank of a role name for max-role resolution.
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

/// The durable Hub store.
#[derive(Debug)]
pub struct HubStore {
    root: PathBuf,
    users: BTreeMap<String, UserAccount>,
    sessions: BTreeMap<String, Session>,
    workspaces: BTreeMap<String, Workspace>,
    documents: BTreeMap<String, DocumentRecord>,
    room_to_doc: BTreeMap<String, String>,
    invites: BTreeMap<String, DocumentInvite>,
    audit_log: Vec<AccountAuditEntry>,
    email_config: EmailServerConfig,
    email_log: Vec<DispatchedEmail>,
    security_config: SecuritySettingsConfig,
    collab_config: DocCollabConfig,
    storage_config: StorageConfig,
    backups: Vec<BackupRecord>,
    mentions: Vec<MentionNotice>,
    ai_config: AiServerConfig,
    ai_audit: Vec<AiAuditRecord>,
    ai_prompt_tokens: u64,
    ai_completion_tokens: u64,
    ai_tokens_by_provider: BTreeMap<String, u64>,
    ai_tokens_by_purpose: BTreeMap<String, u64>,
    email_groups: BTreeMap<String, EmailGroup>,
    notifications: Vec<InAppNotification>,
    organizations: BTreeMap<String, Organization>,
    support_tickets: Vec<SupportTicket>,
    misuse_incidents: Vec<MisuseIncident>,
}

impl HubStore {
    /// Opens or initializes a [`HubStore`] at `root`.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::Io`] if directories cannot be created or state cannot be loaded.
    pub fn open(root: impl AsRef<Path>) -> Result<Self, StoreError> {
        let root = root.as_ref().to_path_buf();
        for sub in ["rooms", "snapshots", "versions", "backups"] {
            std::fs::create_dir_all(root.join(sub)).map_err(|e| StoreError::Io(e.to_string()))?;
        }
        let state_path = root.join("hub-state.json");
        let state: PersistedState = if state_path.exists() {
            let bytes = std::fs::read(&state_path).map_err(|e| StoreError::Io(e.to_string()))?;
            serde_json::from_slice(&bytes).map_err(|e| StoreError::Io(e.to_string()))?
        } else {
            PersistedState::default()
        };
        let users = state
            .users
            .into_iter()
            .map(|(k, v)| (k, UserAccount::from(v)))
            .collect();
        let mut store = Self {
            root,
            users,
            sessions: state.sessions,
            workspaces: state.workspaces,
            documents: state.documents,
            room_to_doc: state.room_to_doc,
            invites: state.invites,
            audit_log: state.audit_log,
            email_config: state.email_config,
            email_log: state.email_log,
            security_config: state.security_config,
            collab_config: state.collab_config,
            storage_config: state.storage_config,
            backups: state.backups,
            mentions: state.mentions,
            ai_config: state.ai_config,
            ai_audit: state.ai_audit,
            ai_prompt_tokens: state.ai_prompt_tokens,
            ai_completion_tokens: state.ai_completion_tokens,
            ai_tokens_by_provider: state.ai_tokens_by_provider,
            ai_tokens_by_purpose: state.ai_tokens_by_purpose,
            email_groups: state.email_groups,
            notifications: state.notifications,
            organizations: state.organizations,
            support_tickets: state.support_tickets,
            misuse_incidents: state.misuse_incidents,
        };

        // A legacy or manually edited state file must never make an anonymous public link an
        // owner. Remove that invalid historical setting before serving any requests.
        let mut normalized_legacy_public_roles = false;
        for document in store.documents.values_mut() {
            if document.public_role.as_deref() == Some("owner") {
                document.public_role = None;
                normalized_legacy_public_roles = true;
            }
        }
        if !matches!(
            store.collab_config.default_public_role.as_str(),
            "restricted" | "none" | "viewer" | "commenter" | "suggester" | "editor"
        ) {
            store.collab_config.default_public_role = "restricted".to_string();
            normalized_legacy_public_roles = true;
        }
        if normalized_legacy_public_roles {
            store.save_state()?;
        }

        // Seed a default demo account + workspace if the store is brand new so self-hosters
        // can sign in immediately or register their own account.
        if store.users.is_empty() {
            let admin_email = std::env::var("UGADOCS_ADMIN_EMAIL")
                .or_else(|_| std::env::var("OPENDOC_ADMIN_EMAIL"))
                .unwrap_or_else(|_| "admin@ugadocs.ug".to_string());
            let admin_pass = match std::env::var("UGADOCS_ADMIN_PASSWORD")
                .or_else(|_| std::env::var("OPENDOC_ADMIN_PASSWORD"))
            {
                Ok(pass) if !pass.trim().is_empty() => pass,
                // Tests and `cargo run` keep a known credential; a release build on a fresh
                // directory refuses to invent one. Shipping `admin/ugadocs-admin` to a public
                // host is an invitation, not a default (audit finding ZM-06).
                _ if cfg!(debug_assertions) => "ugadocs-admin".to_string(),
                _ => {
                    return Err(StoreError::BadRequest(
                        "UGADOCS_ADMIN_PASSWORD is required when creating a new Hub data directory with a release build".to_string(),
                    ));
                }
            };
            let admin_name = std::env::var("UGADOCS_ADMIN_NAME")
                .unwrap_or_else(|_| "Enterprise Admin".to_string());
            let seed_demo = std::env::var("UGADOCS_SEED_DEMO_USERS")
                .map(|value| {
                    value == "1"
                        || value.eq_ignore_ascii_case("true")
                        || value.eq_ignore_ascii_case("yes")
                })
                .unwrap_or(false);

            let _ = store.register_user(&admin_email, &admin_name, &admin_pass);
            if let Some(mut adm) = store.user_by_email(&admin_email).cloned() {
                adm.is_admin = true;
                store.users.insert(adm.id.clone(), adm);
            }
            if seed_demo {
                let _ = store.register_user("ada@opendoc.local", "Ada Lovelace", "password123");
                let _ = store.register_user("grace@opendoc.local", "Grace Hopper", "opendoc-team");
                if let Some(mut ada) = store.user_by_email("ada@opendoc.local").cloned() {
                    ada.is_admin = true;
                    store.users.insert(ada.id.clone(), ada.clone());
                    if let Some(grace) = store.user_by_email("grace@opendoc.local").cloned()
                        && let Some(ws) = store.workspaces.values().next().cloned()
                    {
                        let _ = store.add_workspace_member(&ada.id, &ws.id, &grace.email, "editor");
                    }
                }
            }
        } else if !store.users.values().any(|u| u.is_admin) {
            // Never re-promote a well-known email or an arbitrary first account. Recovery requires
            // an operator to name an existing account explicitly in the deployment environment.
            let recovery_email = std::env::var("UGADOCS_RECOVERY_ADMIN_EMAIL").map_err(|_| {
                StoreError::BadRequest(
                    "No administrator is configured. Set UGADOCS_RECOVERY_ADMIN_EMAIL to the email of an existing active account to perform explicit administrator recovery."
                        .to_string(),
                )
            })?;
            let recovery_id = store
                .user_by_email(&recovery_email)
                .filter(|user| user.status == "active")
                .map(|user| user.id.clone())
                .ok_or_else(|| {
                    StoreError::BadRequest(
                        "UGADOCS_RECOVERY_ADMIN_EMAIL must identify an existing active account."
                            .to_string(),
                    )
                })?;
            if let Some(user) = store.users.get_mut(&recovery_id) {
                user.is_admin = true;
            }
            store.save_state()?;
        }
        if store.organizations.is_empty() {
            let default_org = Organization {
                id: "org_ugadocs_sovereign".to_string(),
                name: "Government of Uganda & Enterprise Consortium".to_string(),
                domain: "ugadocs.ug".to_string(),
                tier: "sovereign_enterprise".to_string(),
                support_tier: "24_7_mission_critical".to_string(),
                contact_name: "ICT Ministry / NITA-U Sovereign Operations".to_string(),
                contact_email: "support@ugadocs.ug".to_string(),
                contact_phone: Some("+256 417 801 041".to_string()),
                created_at: unix_seconds(),
                updated_at: unix_seconds(),
                status: "active".to_string(),
                quotas: OrgQuotas {
                    max_documents: 50_000,
                    max_storage_bytes: 1_099_511_627_776,
                    max_ai_tokens: 100_000_000,
                    max_members: 1_000,
                    max_daily_exports: 5_000,
                },
            };
            store
                .organizations
                .insert(default_org.id.clone(), default_org);
            let _ = store.save_state();
        }
        Ok(store)
    }

    /// Root data directory.
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Journal path for a room (`<root>/rooms/<room_id>.journal`).
    #[must_use]
    pub fn room_journal_path(&self, room_id: &str) -> PathBuf {
        let safe: String = room_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        self.root.join("rooms").join(format!("{safe}.journal"))
    }

    /// Resolves disk path for a room checkpoint snapshot.
    #[must_use]
    pub fn snapshot_path(&self, room_id: &str, revision: u64) -> PathBuf {
        let safe: String = room_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        self.root
            .join("snapshots")
            .join(format!("{safe}_rev{revision}.json"))
    }

    fn version_path(&self, version_id: &str) -> PathBuf {
        let safe: String = version_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        self.root.join("versions").join(format!("{safe}.json"))
    }

    /// Atomically persists metadata to `<root>/hub-state.json`.
    pub fn save_state(&self) -> Result<(), StoreError> {
        let persisted = PersistedState {
            users: self
                .users
                .iter()
                .map(|(k, v)| (k.clone(), PersistedUserAccount::from(v.clone())))
                .collect(),
            sessions: self.sessions.clone(),
            workspaces: self.workspaces.clone(),
            documents: self.documents.clone(),
            room_to_doc: self.room_to_doc.clone(),
            invites: self.invites.clone(),
            audit_log: self.audit_log.clone(),
            email_config: self.email_config.clone(),
            email_log: self.email_log.clone(),
            security_config: self.security_config.clone(),
            collab_config: self.collab_config.clone(),
            storage_config: self.storage_config.clone(),
            backups: self.backups.clone(),
            mentions: self.mentions.clone(),
            ai_config: self.ai_config.clone(),
            ai_audit: self.ai_audit.clone(),
            ai_prompt_tokens: self.ai_prompt_tokens,
            ai_completion_tokens: self.ai_completion_tokens,
            ai_tokens_by_provider: self.ai_tokens_by_provider.clone(),
            ai_tokens_by_purpose: self.ai_tokens_by_purpose.clone(),
            email_groups: self.email_groups.clone(),
            notifications: self.notifications.clone(),
            organizations: self.organizations.clone(),
            support_tickets: self.support_tickets.clone(),
            misuse_incidents: self.misuse_incidents.clone(),
        };
        let bytes =
            serde_json::to_vec_pretty(&persisted).map_err(|e| StoreError::Io(e.to_string()))?;
        let tmp = self.root.join("hub-state.json.tmp");
        let dst = self.root.join("hub-state.json");
        std::fs::write(&tmp, &bytes).map_err(|e| StoreError::Io(e.to_string()))?;
        std::fs::rename(&tmp, &dst).map_err(|e| StoreError::Io(e.to_string()))?;
        Ok(())
    }

    /// Looks up a user by email.
    #[must_use]
    pub fn user_by_email(&self, email: &str) -> Option<&UserAccount> {
        let clean = email.trim().to_ascii_lowercase();
        self.users.values().find(|u| u.email == clean)
    }

    /// Looks up a user by ID.
    #[must_use]
    pub fn user(&self, user_id: &str) -> Option<&UserAccount> {
        self.users.get(user_id)
    }

    /// Registers a new user account, creates their default personal workspace, and issues a session.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::BadRequest`] if the email is already registered or fields are invalid.
    pub fn register_user(
        &mut self,
        email: &str,
        name: &str,
        password: &str,
    ) -> Result<(UserAccount, Session), StoreError> {
        let email = email.trim().to_ascii_lowercase();
        let name_owned: String = if name.trim().is_empty() {
            email.split('@').next().unwrap_or("User").to_string()
        } else {
            name.trim().to_string()
        };
        if email.is_empty() || !email.contains('@') || email.len() > 128 {
            return Err(StoreError::BadRequest(
                "Please provide a valid email address.".to_string(),
            ));
        }
        if name_owned.len() > 120 {
            return Err(StoreError::BadRequest(
                "Display name must not exceed 120 characters.".to_string(),
            ));
        }
        if password.len() < 6 {
            return Err(StoreError::BadRequest(
                "Password must be at least 6 characters.".to_string(),
            ));
        }
        if self.user_by_email(&email).is_some() {
            return Err(StoreError::BadRequest(
                "An account with this email already exists. Please sign in instead.".to_string(),
            ));
        }
        if !self.users.is_empty()
            && self.security_config.enforce_strict_domain
            && !self.security_config.allowed_domains.is_empty()
        {
            let domain = email.rsplit('@').next().unwrap_or("");
            if !self
                .security_config
                .allowed_domains
                .iter()
                .any(|d| d.eq_ignore_ascii_case(domain))
            {
                return Err(StoreError::BadRequest(format!(
                    "Registration restricted to approved email domain(s): [{}]",
                    self.security_config.allowed_domains.join(", ")
                )));
            }
        }
        let user_id = generate_id("usr");
        let salt = generate_token("salt");
        let password_hash = hash_password(password, &salt);
        let color = AVATAR_COLORS[self.users.len() % AVATAR_COLORS.len()].to_string();
        let now = unix_seconds();
        let is_admin = self.users.is_empty();
        let account = UserAccount {
            id: user_id.clone(),
            email,
            initials: derive_initials(&name_owned),
            name: name_owned,
            color,
            password_hash,
            salt,
            created_at: now,
            quotas: AccountQuotas::default(),
            usage: AccountUsage::default(),
            is_admin,
            status: "active".to_string(),
        };
        self.users.insert(user_id.clone(), account.clone());

        // Create default workspace for the new account.
        let ws_id = generate_id("ws");
        let ws = Workspace {
            id: ws_id.clone(),
            name: format!("{name}'s Workspace"),
            owner_id: user_id.clone(),
            members: vec![WorkspaceMember {
                user_id: user_id.clone(),
                role: "owner".to_string(),
            }],
            created_at: now,
        };
        self.workspaces.insert(ws_id, ws);

        let _ = self.claim_pending_invites_for_user(&user_id, &account.email);

        let session = self.create_session(&user_id)?;
        self.save_state()?;
        Ok((account, session))
    }

    /// Authenticates an account by email and password and issues a new session.
    ///
    /// # Errors
    ///
    /// Returns [`StoreError::Unauthorised`] if credentials do not match.
    pub fn login(
        &mut self,
        email: &str,
        password: &str,
    ) -> Result<(UserAccount, Session), StoreError> {
        let Some(account) = self.user_by_email(email).cloned() else {
            return Err(StoreError::Unauthorised(
                "Invalid email or password.".to_string(),
            ));
        };
        if !verify_password(password, &account.salt, &account.password_hash)
            || account.status != "active"
        {
            return Err(StoreError::Unauthorised(
                "Invalid email or password.".to_string(),
            ));
        }
        if account.status != "active" {
            return Err(StoreError::Unauthorised(format!(
                "Account is {}. Contact an administrator.",
                account.status
            )));
        }
        let _ = self.claim_pending_invites_for_user(&account.id, &account.email);
        let session = self.create_session(&account.id)?;
        self.save_state()?;
        Ok((account, session))
    }

    fn create_session(&mut self, user_id: &str) -> Result<Session, StoreError> {
        let token = generate_token("odc_sess");
        let session = Session {
            token: token.clone(),
            user_id: user_id.to_string(),
            expires_at: unix_seconds() + 30 * 24 * 3600,
        };
        self.sessions.insert(token, session.clone());
        Ok(session)
    }

    /// Removes a session token on logout.
    pub fn logout(&mut self, token: &str) -> Result<(), StoreError> {
        self.sessions.remove(token);
        self.save_state()
    }

    /// Resolves a session token to the authenticated [`UserAccount`].
    #[must_use]
    pub fn authenticate(&self, token: &str) -> Option<&UserAccount> {
        let session = self.sessions.get(token)?;
        if session.expires_at <= unix_seconds() {
            return None;
        }
        self.users
            .get(&session.user_id)
            .filter(|user| user.status == "active")
    }

    /// Updates a user's self-service display profile. Resource quotas are administrator-only.
    pub fn update_profile(
        &mut self,
        user_id: &str,
        name: Option<&str>,
        initials: Option<&str>,
        color: Option<&str>,
    ) -> Result<UserAccount, StoreError> {
        let user = self
            .users
            .get_mut(user_id)
            .ok_or_else(|| StoreError::NotFound("Account not found.".to_string()))?;
        if let Some(n) = name {
            let trimmed = n.trim();
            if trimmed.is_empty() || trimmed.len() > 120 {
                return Err(StoreError::BadRequest("Invalid display name.".to_string()));
            }
            user.name = trimmed.to_string();
            if initials.is_none() {
                user.initials = derive_initials(trimmed);
            }
        }
        if let Some(init) = initials {
            let trimmed = init.trim();
            if !trimmed.is_empty() && trimmed.chars().count() <= 8 {
                user.initials = trimmed.to_string();
            }
        }
        if let Some(col) = color
            && col.len() == 7
            && col.starts_with('#')
            && col[1..].chars().all(|c| c.is_ascii_hexdigit())
        {
            user.color = col.to_ascii_lowercase();
        }
        let updated = user.clone();
        self.save_state()?;
        Ok(updated)
    }

    /// Lists workspaces accessible to `user_id`.
    #[must_use]
    pub fn list_workspaces(&self, user_id: &str) -> Vec<Workspace> {
        let is_admin = self.users.get(user_id).is_some_and(|user| user.is_admin);
        self.workspaces
            .values()
            .filter(|w| {
                is_admin || w.owner_id == user_id || w.members.iter().any(|m| m.user_id == user_id)
            })
            .cloned()
            .collect()
    }

    /// Number of documents assigned to `workspace_id`.
    #[must_use]
    pub fn workspace_document_count(&self, workspace_id: &str) -> usize {
        self.documents
            .values()
            .filter(|doc| doc.workspace_id.as_deref() == Some(workspace_id))
            .count()
    }

    /// Creates a new workspace owned by `user_id`.
    pub fn create_workspace(&mut self, user_id: &str, name: &str) -> Result<Workspace, StoreError> {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.len() > 120 {
            return Err(StoreError::BadRequest(
                "Workspace name must be 1–120 characters.".to_string(),
            ));
        }
        let ws = Workspace {
            id: generate_id("ws"),
            name: trimmed.to_string(),
            owner_id: user_id.to_string(),
            members: vec![WorkspaceMember {
                user_id: user_id.to_string(),
                role: "owner".to_string(),
            }],
            created_at: unix_seconds(),
        };
        self.workspaces.insert(ws.id.clone(), ws.clone());
        self.save_state()?;
        Ok(ws)
    }

    /// Adds or updates a member in a workspace by email or user ID.
    pub fn add_workspace_member(
        &mut self,
        actor_id: &str,
        workspace_id: &str,
        target_email_or_id: &str,
        role: &str,
    ) -> Result<Workspace, StoreError> {
        if role_capabilities(role).is_none() {
            return Err(StoreError::BadRequest(format!("Unknown role `{role}`.")));
        }
        let target_id = if let Some(u) = self.users.get(target_email_or_id) {
            u.id.clone()
        } else if let Some(u) = self.user_by_email(target_email_or_id) {
            u.id.clone()
        } else {
            return Err(StoreError::NotFound(format!(
                "No user found matching `{target_email_or_id}`."
            )));
        };
        let ws = self
            .workspaces
            .get_mut(workspace_id)
            .ok_or_else(|| StoreError::NotFound("Workspace not found.".to_string()))?;
        let is_owner = ws.owner_id == actor_id
            || ws
                .members
                .iter()
                .any(|m| m.user_id == actor_id && m.role == "owner");
        let is_admin = self.users.get(actor_id).is_some_and(|user| user.is_admin);
        if !is_owner && !is_admin {
            return Err(StoreError::Forbidden(
                "Only a workspace owner may manage members.".to_string(),
            ));
        }
        if let Some(existing) = ws.members.iter_mut().find(|m| m.user_id == target_id) {
            existing.role = role.to_string();
        } else {
            ws.members.push(WorkspaceMember {
                user_id: target_id,
                role: role.to_string(),
            });
        }
        let updated = ws.clone();
        self.save_state()?;
        Ok(updated)
    }

    /// Resolves the effective collaboration role (`viewer` | `commenter` | `suggester` | `editor` | `owner`)
    /// a user (or anonymous visitor when `user_id` is `None`) holds for `doc`.
    #[must_use]
    pub fn resolve_document_role(
        &self,
        doc: &DocumentRecord,
        user_id: Option<&str>,
    ) -> Option<String> {
        let mut best_rank = 0u8;
        let mut best_role: Option<String> = None;

        let mut consider = |candidate: &str| {
            let r = role_rank(candidate);
            if r > best_rank {
                best_rank = r;
                best_role = Some(candidate.to_string());
            }
        };

        if let Some(pub_role) = doc.public_role.as_deref() {
            consider(pub_role);
        }

        if let Some(uid) = user_id {
            if doc.owner_id == uid {
                consider("owner");
            }
            if let Some(acl_role) = doc.acl.get(uid) {
                consider(acl_role);
            }
            if let Some(ws_id) = doc.workspace_id.as_deref()
                && let Some(ws) = self.workspaces.get(ws_id)
            {
                if ws.owner_id == uid {
                    consider("owner");
                }
                for m in &ws.members {
                    if m.user_id == uid {
                        consider(&m.role);
                    }
                }
            }
        }
        best_role
    }

    /// Creates a new shared document and its paired room, checking the owner's document and storage quotas.
    pub fn create_document(
        &mut self,
        owner_id: &str,
        name: &str,
        workspace_id: Option<String>,
        public_role: Option<String>,
        seed_bytes: &[u8],
    ) -> Result<DocumentRecord, StoreError> {
        self.create_document_in_room(owner_id, name, workspace_id, public_role, None, seed_bytes)
    }

    /// Creates a new shared document with an optional caller-supplied `custom_room_id`.
    pub fn create_document_in_room(
        &mut self,
        owner_id: &str,
        name: &str,
        workspace_id: Option<String>,
        public_role: Option<String>,
        custom_room_id: Option<&str>,
        seed_bytes: &[u8],
    ) -> Result<DocumentRecord, StoreError> {
        let user = self
            .users
            .get(owner_id)
            .ok_or_else(|| StoreError::Unauthorised("Account not found.".to_string()))?;
        if user.usage.documents_count >= user.quotas.max_documents {
            return Err(StoreError::QuotaExceeded {
                code: "max_documents",
                message: format!(
                    "Document quota reached ({}/{} documents).",
                    user.usage.documents_count, user.quotas.max_documents
                ),
            });
        }
        let seed_bytes: &[u8] = if seed_bytes.is_empty() {
            BLANK_DOCX_BYTES
        } else {
            seed_bytes
        };
        let seed_len = seed_bytes.len() as u64;
        if user.usage.storage_bytes.saturating_add(seed_len) > user.quotas.max_storage_bytes {
            return Err(StoreError::QuotaExceeded {
                code: "max_storage_bytes",
                message: "Account storage quota exceeded.".to_string(),
            });
        }
        if let Some(ref role) = public_role
            && role != "none"
            && !matches!(
                role.as_str(),
                "viewer" | "commenter" | "suggester" | "editor"
            )
        {
            return Err(StoreError::BadRequest(format!(
                "Invalid public link role `{role}`. Public links cannot grant owner access."
            )));
        }

        let doc_id = generate_id("doc");
        let room_id = match custom_room_id {
            Some(rid) if !rid.trim().is_empty() => rid.trim().to_string(),
            _ => generate_id("room"),
        };
        let now = unix_seconds();
        let clean_name = if name.trim().is_empty() {
            "Untitled document.docx".to_string()
        } else {
            name.trim().chars().take(180).collect()
        };
        let resolved_ws = workspace_id.or_else(|| {
            self.workspaces
                .values()
                .find(|w| w.owner_id == owner_id)
                .map(|w| w.id.clone())
        });
        let mut acl = BTreeMap::new();
        acl.insert(owner_id.to_string(), "owner".to_string());

        let initial_version = VersionRecord {
            id: generate_id("ver"),
            revision: 0,
            created_at: now * 1000,
            author: AuthorSummary {
                id: user.id.clone(),
                name: user.name.clone(),
            },
            name: Some("Initial shared seed".to_string()),
            kind: "auto".to_string(),
        };

        std::fs::write(self.snapshot_path(&room_id, 0), seed_bytes)
            .map_err(|e| StoreError::Io(e.to_string()))?;
        std::fs::write(self.version_path(&initial_version.id), seed_bytes)
            .map_err(|e| StoreError::Io(e.to_string()))?;
        if let Some(client) = self.primary_storage_client()? {
            let key = Self::snapshot_object_key(&room_id, 0);
            if let Err(error) = client.put(
                &key,
                seed_bytes,
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ) {
                let _ = std::fs::remove_file(self.snapshot_path(&room_id, 0));
                return Err(StoreError::Io(format!(
                    "initial snapshot upload failed: {error}"
                )));
            }
        }

        let record = DocumentRecord {
            id: doc_id.clone(),
            workspace_id: resolved_ws,
            name: clean_name,
            owner_id: owner_id.to_string(),
            room_id: room_id.clone(),
            latest_revision: 0,
            public_role: public_role.filter(|r| r != "none"),
            acl,
            security: DocumentSecurityPolicy::default(),
            versions: vec![initial_version],
            chat: Vec::new(),
            created_at: now,
            updated_at: now,
        };

        self.documents.insert(doc_id.clone(), record.clone());
        self.room_to_doc.insert(room_id, doc_id);

        if let Some(u) = self.users.get_mut(owner_id) {
            u.usage.documents_count += 1;
            u.usage.storage_bytes = u.usage.storage_bytes.saturating_add(seed_len);
        }
        self.save_state()?;
        Ok(record)
    }

    /// Lists documents accessible to `user_id`.
    #[must_use]
    pub fn list_documents(&self, user_id: Option<&str>) -> Vec<DocumentRecord> {
        let mut list: Vec<DocumentRecord> = self
            .documents
            .values()
            .filter(|doc| self.resolve_document_role(doc, user_id).is_some())
            .cloned()
            .collect();
        list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        list
    }

    /// Looks up a document by document ID.
    #[must_use]
    pub fn document(&self, doc_id: &str) -> Option<&DocumentRecord> {
        self.documents.get(doc_id)
    }

    /// Looks up a document by room ID.
    #[must_use]
    pub fn document_by_room(&self, room_id: &str) -> Option<&DocumentRecord> {
        let doc_id = self.room_to_doc.get(room_id)?;
        self.documents.get(doc_id)
    }

    /// Updates a document's ACL (`target_email_or_id -> role`, or `"remove"`) and/or `public_role`.
    pub fn update_document_sharing(
        &mut self,
        actor_id: &str,
        doc_id: &str,
        target_email_or_id: Option<&str>,
        role: Option<&str>,
        public_role: Option<&str>,
    ) -> Result<DocumentRecord, StoreError> {
        let target_user_id = if let Some(target) = target_email_or_id {
            if let Some(u) = self.users.get(target) {
                Some(u.id.clone())
            } else if let Some(u) = self.user_by_email(target) {
                Some(u.id.clone())
            } else {
                return Err(StoreError::NotFound(format!(
                    "No user found matching `{target}`."
                )));
            }
        } else {
            None
        };

        let doc = self
            .documents
            .get(doc_id)
            .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;
        let actor_role = self.resolve_document_role(doc, Some(actor_id));
        if actor_role.as_deref() != Some("owner") {
            let _ = self.notify_owner_action(
                doc_id,
                "share_attempt_blocked",
                actor_id,
                None,
                "attempted to change sharing permissions without owner authorization",
            );
            return Err(StoreError::Forbidden(
                "Only an owner of this document may change sharing permissions.".to_string(),
            ));
        }

        let doc = self
            .documents
            .get_mut(doc_id)
            .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;

        if let (Some(uid), Some(r)) = (target_user_id, role) {
            if r == "remove" || r == "none" {
                if uid == doc.owner_id {
                    return Err(StoreError::BadRequest(
                        "Cannot remove the primary document owner.".to_string(),
                    ));
                }
                doc.acl.remove(&uid);
            } else if role_capabilities(r).is_some() {
                doc.acl.insert(uid, r.to_string());
            } else {
                return Err(StoreError::BadRequest(format!("Unknown role `{r}`.")));
            }
        }

        if let Some(pr) = public_role {
            if pr == "none" || pr.is_empty() {
                doc.public_role = None;
            } else if matches!(pr, "viewer" | "commenter" | "suggester" | "editor") {
                doc.public_role = Some(pr.to_string());
            } else {
                return Err(StoreError::BadRequest(format!(
                    "Invalid public link role `{pr}`. Public links cannot grant owner access."
                )));
            }
        }
        doc.updated_at = unix_seconds();
        let updated = doc.clone();
        self.save_state()?;

        if actor_id != updated.owner_id {
            let _ = self.notify_owner_action(
                doc_id,
                "shared",
                actor_id,
                None,
                &format!("updated document permissions (target: {target_email_or_id:?}, role: {role:?}, public: {public_role:?})"),
            );
        }

        Ok(updated)
    }

    /// Creates an invitation for a collaborator targeting an email address or local network IP (LAN).
    /// Dispatches an email notification if it is an email address, or records a local LAN token grant if targeting an IP.
    pub fn create_email_invite(
        &mut self,
        inviter_id: &str,
        doc_id: &str,
        target_input: &str,
        role: &str,
    ) -> Result<DocumentInvite, StoreError> {
        let clean_target = target_input.trim().to_ascii_lowercase();
        let is_email = clean_target.contains('@');
        let is_lan_ip = is_ip_or_lan_target(&clean_target);

        if clean_target.is_empty() || (!is_email && !is_lan_ip) {
            return Err(StoreError::BadRequest(
                "A valid email address or local network IP (e.g. 192.168.1.50) is required."
                    .to_string(),
            ));
        }
        if role_capabilities(role).is_none() {
            return Err(StoreError::BadRequest(format!(
                "Unknown collaboration role `{role}`."
            )));
        }
        let (doc_name, allowed_domains, owner_id, _notify_on_share) = {
            let doc = self
                .documents
                .get(doc_id)
                .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;
            let actor_role = self.resolve_document_role(doc, Some(inviter_id));
            if actor_role.as_deref() != Some("owner") && actor_role.as_deref() != Some("editor") {
                let _ = self.notify_owner_action(
                    doc_id,
                    "share_attempt_blocked",
                    inviter_id,
                    None,
                    &format!("attempted to share / invite {clean_target} as {role} without permission (role hierarchy violation)"),
                );
                return Err(StoreError::Forbidden(
                    "Hierarchy violation: only an owner or editor may invite collaborators."
                        .to_string(),
                ));
            }
            if actor_role.as_deref() == Some("editor") && role == "owner" {
                let _ = self.notify_owner_action(
                    doc_id,
                    "share_attempt_blocked",
                    inviter_id,
                    None,
                    &format!("editor attempted to escalate privilege by granting owner role to {clean_target}"),
                );
                return Err(StoreError::Forbidden(
                    "Hierarchy violation: editors cannot grant owner permissions.".to_string(),
                ));
            }
            if doc.security.restrict_resharing && doc.owner_id != inviter_id {
                let is_admin = self.users.get(inviter_id).is_some_and(|u| u.is_admin);
                if !is_admin {
                    let _ = self.notify_owner_action(
                        doc_id,
                        "share_attempt_blocked",
                        inviter_id,
                        None,
                        &format!("attempted to reshare with {clean_target} as {role} while resharing is restricted"),
                    );
                    return Err(StoreError::Forbidden(
                        "Resharing is restricted: only the document owner can invite collaborators or share this document.".to_string(),
                    ));
                }
            }
            (
                doc.name.clone(),
                doc.security.allowed_domains.clone(),
                doc.owner_id.clone(),
                doc.security.notify_on_share,
            )
        };

        if is_email && !allowed_domains.is_empty() {
            let email_domain = clean_target
                .split('@')
                .nth(1)
                .unwrap_or("")
                .to_ascii_lowercase();
            let matched = allowed_domains.iter().any(|d| {
                let clean_d = d.trim().trim_start_matches('@').to_ascii_lowercase();
                email_domain == clean_d || email_domain.ends_with(&format!(".{clean_d}"))
            });
            if !matched {
                let _ = self.notify_owner_action(
                    doc_id,
                    "share_attempt_blocked",
                    inviter_id,
                    None,
                    &format!("attempted to invite outside organization domain(s) ({clean_target})"),
                );
                return Err(StoreError::BadRequest(format!(
                    "Cannot invite {clean_target}: document access is restricted to domain(s) [{}].",
                    allowed_domains.join(", ")
                )));
            }
        }

        let now = unix_seconds();
        let (status, accepted_at, accepted_by) = if is_email {
            if let Some(existing_user) = self.user_by_email(&clean_target).cloned() {
                let doc = self
                    .documents
                    .get_mut(doc_id)
                    .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;
                doc.acl.insert(existing_user.id.clone(), role.to_string());
                doc.updated_at = now;
                ("accepted".to_string(), Some(now), Some(existing_user.id))
            } else {
                ("pending".to_string(), None, None)
            }
        } else {
            // Local LAN IP / host target - issued as pending token grant
            ("pending".to_string(), None, None)
        };

        let inviter_name = self
            .users
            .get(inviter_id)
            .map(|u| u.name.clone())
            .unwrap_or_else(|| "A colleague".to_string());
        let inviter_email = self
            .users
            .get(inviter_id)
            .map(|u| u.email.clone())
            .unwrap_or_default();

        let invite_id = generate_id("inv");
        let token = generate_token("tok");
        let invite = DocumentInvite {
            id: invite_id.clone(),
            document_id: doc_id.to_string(),
            inviter_id: inviter_id.to_string(),
            email: clean_target.clone(),
            role: role.to_string(),
            token: token.clone(),
            status,
            created_at: now,
            accepted_at,
            accepted_by,
        };
        self.invites.insert(invite_id.clone(), invite.clone());

        let invite_url = format!("/invite.html?token={token}");

        if is_email {
            // Dispatch email notification
            let (email_subj, email_body) =
                crate::hub::email::render_invite_email(&inviter_name, &doc_name, role, &invite_url);
            let delivery_status = match crate::hub::email::dispatch_email(
                &self.email_config,
                &clean_target,
                &email_subj,
                &email_body,
            ) {
                Ok(s) => s,
                Err(e) => format!("failed: {e}"),
            };
            self.record_dispatched_email(
                &clean_target,
                &email_subj,
                &email_body,
                &delivery_status,
                None,
            );
            self.record_audit(
                inviter_id,
                &inviter_email,
                "invite_create",
                "document",
                doc_id,
                &format!("Invited {clean_target} as {role}"),
                None,
            );
            if owner_id != inviter_id {
                let _ = self.notify_owner_action(
                    doc_id,
                    "shared",
                    inviter_id,
                    None,
                    &format!("Invited {clean_target} as {role}"),
                );
            }
        } else {
            // Local network IP / host grant
            let delivery_status = "local_lan_token".to_string();
            self.record_dispatched_email(
                &clean_target,
                &format!("Local LAN Access Link for \"{doc_name}\""),
                &invite_url,
                &delivery_status,
                None,
            );
            self.record_audit(
                inviter_id,
                &inviter_email,
                "invite_create_lan",
                "document",
                doc_id,
                &format!("Invited local network peer at {clean_target} as {role}"),
                None,
            );
            if owner_id != inviter_id {
                let _ = self.notify_owner_action(
                    doc_id,
                    "shared",
                    inviter_id,
                    None,
                    &format!("Invited local network peer at {clean_target} as {role}"),
                );
            }
        }

        self.save_state()?;
        Ok(invite)
    }

    /// Lists active and pending invitations for a document.
    #[must_use]
    pub fn list_document_invites(&self, doc_id: &str) -> Vec<DocumentInvite> {
        self.invites
            .values()
            .filter(|inv| inv.document_id == doc_id && inv.status != "revoked")
            .cloned()
            .collect()
    }

    /// Looks up an invite by its secret URL token.
    #[must_use]
    pub fn invite_by_token(&self, token: &str) -> Option<&DocumentInvite> {
        self.invites
            .values()
            .find(|inv| inv.token == token && inv.status != "revoked")
    }

    /// Accepts an invitation using a secret token, binding it to `user_id`.
    pub fn accept_invite(
        &mut self,
        user_id: &str,
        token: &str,
    ) -> Result<DocumentRecord, StoreError> {
        let user = self
            .users
            .get(user_id)
            .ok_or_else(|| StoreError::Unauthorised("User not found.".to_string()))?;
        let user_id_str = user.id.clone();
        let invite_id = self
            .invites
            .values()
            .find(|inv| {
                inv.token == token
                    && (inv.status == "pending"
                        || (inv.status == "accepted"
                            && inv.accepted_by.as_deref() == Some(&user_id_str)))
            })
            .map(|inv| inv.id.clone())
            .ok_or_else(|| {
                StoreError::NotFound("Invalid or expired invitation token.".to_string())
            })?;

        let invite = self.invites.get_mut(&invite_id).unwrap();
        let now = unix_seconds();
        invite.status = "accepted".to_string();
        if invite.accepted_at.is_none() {
            invite.accepted_at = Some(now);
        }
        invite.accepted_by = Some(user_id_str.clone());
        let doc_id = invite.document_id.clone();
        let role = invite.role.clone();

        let doc = self
            .documents
            .get_mut(&doc_id)
            .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;
        doc.acl.insert(user_id_str, role);
        doc.updated_at = now;
        let updated = doc.clone();
        self.save_state()?;
        Ok(updated)
    }

    /// Revokes an invitation.
    pub fn revoke_document_invite(
        &mut self,
        actor_id: &str,
        doc_id: &str,
        invite_id: &str,
    ) -> Result<(), StoreError> {
        let doc = self
            .documents
            .get(doc_id)
            .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;
        let actor_role = self.resolve_document_role(doc, Some(actor_id));
        if actor_role.as_deref() != Some("owner") {
            return Err(StoreError::Forbidden(
                "Only an owner may revoke invitations.".to_string(),
            ));
        }
        if let Some(inv) = self.invites.get_mut(invite_id) {
            if inv.document_id == doc_id {
                inv.status = "revoked".to_string();
            }
        }
        self.save_state()?;
        Ok(())
    }

    /// Automatically claims all pending invitations for a user's email address.
    pub fn claim_pending_invites_for_user(
        &mut self,
        user_id: &str,
        email: &str,
    ) -> Result<usize, StoreError> {
        let clean = email.trim().to_ascii_lowercase();
        let pending_ids: Vec<String> = self
            .invites
            .values()
            .filter(|inv| inv.email == clean && inv.status == "pending")
            .map(|inv| inv.id.clone())
            .collect();
        let count = pending_ids.len();
        if count == 0 {
            return Ok(0);
        }
        let now = unix_seconds();
        for id in pending_ids {
            if let Some(inv) = self.invites.get_mut(&id) {
                inv.status = "accepted".to_string();
                inv.accepted_at = Some(now);
                inv.accepted_by = Some(user_id.to_string());
                let doc_id = inv.document_id.clone();
                let role = inv.role.clone();
                if let Some(doc) = self.documents.get_mut(&doc_id) {
                    doc.acl.insert(user_id.to_string(), role);
                    doc.updated_at = now;
                }
            }
        }
        self.save_state()?;
        Ok(count)
    }

    /// Reads a room's seed snapshot (`revision = 0`) or latest snapshot at or after `min_revision`.
    pub fn read_snapshot(
        &self,
        room_id: &str,
        min_revision: u64,
        exact_seed: bool,
    ) -> Result<(Vec<u8>, u64), StoreError> {
        let doc = self
            .document_by_room(room_id)
            .ok_or_else(|| StoreError::NotFound("Room not found.".to_string()))?;
        let target_rev = if exact_seed { 0 } else { doc.latest_revision };
        if !exact_seed && target_rev < min_revision {
            return Err(StoreError::NotFound(format!(
                "No snapshot at or after revision {min_revision} (latest is {target_rev})."
            )));
        }
        let path = self.snapshot_path(room_id, target_rev);
        match std::fs::read(&path) {
            Ok(bytes) => Ok((bytes, target_rev)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                // A local miss is recoverable when the primary object store still has the
                // object. This is the read half of the durability the Hub advertises.
                if let Some(client) = self.primary_storage_client()? {
                    let key = Self::snapshot_object_key(room_id, target_rev);
                    if let Some(bytes) = client.get(&key).map_err(|error| {
                        StoreError::Io(format!(
                            "snapshot recovery from object storage failed: {error}"
                        ))
                    })? {
                        std::fs::write(&path, &bytes)
                            .map_err(|error| StoreError::Io(error.to_string()))?;
                        return Ok((bytes, target_rev));
                    }
                }
                Err(StoreError::NotFound(format!(
                    "Snapshot for room {room_id} revision {target_rev} is missing."
                )))
            }
            Err(error) => Err(StoreError::Io(error.to_string())),
        }
    }

    /// Monotonically persists a checkpoint snapshot at `revision` (`OPENDOC_COLLABORATION.publishSnapshot`).
    pub fn publish_snapshot(
        &mut self,
        user_id: Option<&str>,
        room_id: &str,
        revision: u64,
        bytes: &[u8],
    ) -> Result<u64, StoreError> {
        let doc_id = self
            .room_to_doc
            .get(room_id)
            .cloned()
            .ok_or_else(|| StoreError::NotFound("Room not found.".to_string()))?;
        let doc = self
            .documents
            .get(&doc_id)
            .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;
        let role = self
            .resolve_document_role(doc, user_id)
            .ok_or_else(|| StoreError::Forbidden("Not authorised for this room.".to_string()))?;
        if role_rank(&role) < role_rank("suggester") {
            return Err(StoreError::Forbidden(
                "Viewers and commenters cannot publish room snapshots.".to_string(),
            ));
        }
        if revision < doc.latest_revision {
            return Ok(doc.latest_revision);
        }
        let owner_id = doc.owner_id.clone();
        if let Some(owner) = self.users.get(&owner_id)
            && owner.usage.storage_bytes.saturating_add(bytes.len() as u64)
                > owner.quotas.max_storage_bytes
        {
            return Err(StoreError::QuotaExceeded {
                code: "max_storage_bytes",
                message: "Owner storage quota exceeded.".to_string(),
            });
        }
        std::fs::write(self.snapshot_path(room_id, revision), bytes)
            .map_err(|e| StoreError::Io(e.to_string()))?;
        if let Some(client) = self.primary_storage_client()? {
            let key = Self::snapshot_object_key(room_id, revision);
            client
                .put(&key, bytes, "application/json")
                .map_err(|error| {
                    StoreError::Io(format!(
                        "snapshot upload to primary storage failed: {error}"
                    ))
                })?;
        }
        if let Some(doc_mut) = self.documents.get_mut(&doc_id) {
            doc_mut.latest_revision = revision;
            doc_mut.updated_at = unix_seconds();
        }
        self.save_state()?;
        Ok(revision)
    }

    /// Saves a named or automatic version (`OPENDOC_COLLABORATION.saveVersion`), attesting the author from `user_id`.
    pub fn save_version(
        &mut self,
        user_id: &str,
        room_id: &str,
        revision: u64,
        name: Option<String>,
        bytes: &[u8],
    ) -> Result<VersionRecord, StoreError> {
        let user =
            self.users.get(user_id).cloned().ok_or_else(|| {
                StoreError::Unauthorised("Sign in to save a version.".to_string())
            })?;
        let doc_id = self
            .room_to_doc
            .get(room_id)
            .cloned()
            .ok_or_else(|| StoreError::NotFound("Room not found.".to_string()))?;
        let doc = self
            .documents
            .get(&doc_id)
            .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;
        let role = self
            .resolve_document_role(doc, Some(user_id))
            .ok_or_else(|| StoreError::Forbidden("Not authorised for this room.".to_string()))?;
        if role_rank(&role) < role_rank("suggester") {
            return Err(StoreError::Forbidden(
                "Saving a version requires at least suggester access.".to_string(),
            ));
        }
        let ver = VersionRecord {
            id: generate_id("ver"),
            revision,
            created_at: unix_seconds() * 1000,
            author: AuthorSummary {
                id: user.id,
                name: user.name,
            },
            name: name.filter(|s| !s.trim().is_empty()),
            kind: "manual".to_string(),
        };
        std::fs::write(self.version_path(&ver.id), bytes)
            .map_err(|e| StoreError::Io(e.to_string()))?;
        let snap_path = self.snapshot_path(room_id, revision);
        if let Some(doc_mut) = self.documents.get_mut(&doc_id) {
            if revision >= doc_mut.latest_revision {
                let _ = std::fs::write(snap_path, bytes);
                doc_mut.latest_revision = revision;
            }
            doc_mut.versions.push(ver.clone());
            doc_mut.updated_at = unix_seconds();
        }
        if let Some(u) = self.users.get_mut(user_id) {
            u.usage.storage_bytes = u.usage.storage_bytes.saturating_add(bytes.len() as u64);
        }
        self.save_state()?;
        Ok(ver)
    }

    /// Lists versions for `room_id`, newest first (`OPENDOC_COLLABORATION.listVersions`).
    pub fn list_versions(
        &self,
        room_id: &str,
        before: Option<&str>,
        limit: usize,
    ) -> Result<(Vec<VersionRecord>, bool), StoreError> {
        let doc = self
            .document_by_room(room_id)
            .ok_or_else(|| StoreError::NotFound("Room not found.".to_string()))?;
        let mut rev_list: Vec<VersionRecord> = doc.versions.iter().rev().cloned().collect();
        if let Some(cursor) = before
            && !cursor.is_empty()
            && let Some(pos) = rev_list.iter().position(|v| v.id == cursor)
        {
            rev_list = rev_list.into_iter().skip(pos + 1).collect();
        }
        let bounded = limit.clamp(1, 50);
        let more = rev_list.len() > bounded;
        rev_list.truncate(bounded);
        Ok((rev_list, more))
    }

    /// Reads the snapshot bytes and revision of a specific version (`OPENDOC_COLLABORATION.versionBytes`).
    pub fn version_bytes(
        &self,
        room_id: &str,
        version_id: &str,
    ) -> Result<(Vec<u8>, u64), StoreError> {
        let doc = self
            .document_by_room(room_id)
            .ok_or_else(|| StoreError::NotFound("Room not found.".to_string()))?;
        let ver = doc
            .versions
            .iter()
            .find(|v| v.id == version_id)
            .ok_or_else(|| StoreError::NotFound("Version not found.".to_string()))?;
        let bytes =
            std::fs::read(self.version_path(&ver.id)).map_err(|e| StoreError::Io(e.to_string()))?;
        Ok((bytes, ver.revision))
    }

    /// Searches people the requester can collaborate with, for `@mention` typeahead.
    ///
    /// Non-admins see only themselves, members of their workspaces, and collaborators on
    /// documents they can access. Administrators can search the complete account directory.
    #[must_use]
    pub fn search_directory(
        &self,
        requester_id: &str,
        query: &str,
        limit: usize,
    ) -> (Vec<serde_json::Value>, bool) {
        let q = query.trim().to_ascii_lowercase();
        if q.is_empty() {
            return (Vec::new(), false);
        }
        let Some(requester) = self.users.get(requester_id) else {
            return (Vec::new(), false);
        };
        let mut visible_ids = HashSet::from([requester_id.to_string()]);
        if requester.is_admin {
            visible_ids.extend(self.users.keys().cloned());
        } else {
            for workspace in self.workspaces.values() {
                if workspace.owner_id == requester_id
                    || workspace
                        .members
                        .iter()
                        .any(|member| member.user_id == requester_id)
                {
                    visible_ids.insert(workspace.owner_id.clone());
                    visible_ids.extend(
                        workspace
                            .members
                            .iter()
                            .map(|member| member.user_id.clone()),
                    );
                }
            }
            for doc in self.documents.values() {
                let can_access = doc.owner_id == requester_id
                    || doc.acl.contains_key(requester_id)
                    || doc.workspace_id.as_deref().is_some_and(|workspace_id| {
                        self.workspaces.get(workspace_id).is_some_and(|workspace| {
                            workspace.owner_id == requester_id
                                || workspace
                                    .members
                                    .iter()
                                    .any(|member| member.user_id == requester_id)
                        })
                    });
                if can_access {
                    visible_ids.insert(doc.owner_id.clone());
                    visible_ids.extend(doc.acl.keys().cloned());
                }
            }
        }

        let bounded = limit.clamp(1, 20);
        let mut matches = Vec::new();
        let mut more = false;
        // Include Casual AI so `@ai` / `@Casual` is discoverable in comments too.
        if "casual ai".contains(&q) || "ai".starts_with(&q) {
            matches.push(serde_json::json!({
                "id": "ai_assistant",
                "name": "Casual AI",
                "initials": "AI",
                "link": "https://opendoc.casualoffice.org"
            }));
        }
        for user in self.users.values() {
            if !visible_ids.contains(&user.id) {
                continue;
            }
            if user.name.to_ascii_lowercase().contains(&q)
                || user.email.to_ascii_lowercase().contains(&q)
            {
                if matches.len() >= bounded {
                    more = true;
                    break;
                }
                matches.push(serde_json::json!({
                    "id": user.id,
                    "name": user.name,
                    "initials": user.initials,
                    "link": format!("mailto:{}", user.email)
                }));
            }
        }
        (matches, more)
    }

    /// Records a `@mention` notice (`window.opendoc.directory.notify`) and returns one of
    /// `MENTION_STATUSES` (`"notified"` | `"needs-access"` | `"declined"`).
    pub fn record_mention(
        &mut self,
        from_user_id: Option<&str>,
        target_id: &str,
        room_id: Option<&str>,
        excerpt: &str,
    ) -> Result<&'static str, StoreError> {
        if target_id == "ai_assistant" {
            return Ok("notified");
        }
        let Some(target) = self.users.get(target_id) else {
            return Ok("declined");
        };
        let target_uid = target.id.clone();
        if let Some(rid) = room_id
            && let Some(doc) = self.document_by_room(rid)
            && self.resolve_document_role(doc, Some(&target_uid)).is_none()
        {
            return Ok("needs-access");
        }
        let (sender_id, sender_name) = match from_user_id.and_then(|id| self.users.get(id)) {
            Some(u) => (u.id.clone(), u.name.clone()),
            None => ("guest".to_string(), "Collaborator".to_string()),
        };
        let bounded_excerpt: String = excerpt.chars().take(280).collect();
        self.mentions.push(MentionNotice {
            id: generate_id("mnt"),
            target_user_id: target_uid,
            from_user_id: sender_id,
            from_name: sender_name,
            room_id: room_id.map(str::to_string),
            excerpt: bounded_excerpt,
            created_at: unix_seconds(),
        });
        self.save_state()?;
        Ok("notified")
    }

    /// Checks whether an IP is in the trusted network CIDR list.
    #[must_use]
    pub fn is_trusted_ip(&self, ip: &str) -> bool {
        crate::hub::geo::is_ip_in_cidrs(ip, &self.security_config.trusted_cidrs)
    }

    /// Records an in-app notification for a user.
    pub fn record_in_app_notification(
        &mut self,
        recipient_user_id: &str,
        doc_id: Option<&str>,
        doc_title: Option<&str>,
        actor_id: &str,
        actor_name: &str,
        actor_email: &str,
        event_type: &str,
        title: &str,
        message: &str,
        ip_address: Option<&str>,
    ) {
        let notif = InAppNotification {
            id: generate_id("ntf"),
            recipient_user_id: recipient_user_id.to_string(),
            document_id: doc_id.map(str::to_string),
            document_title: doc_title.map(str::to_string),
            actor_id: actor_id.to_string(),
            actor_name: actor_name.to_string(),
            actor_email: actor_email.to_string(),
            event_type: event_type.to_string(),
            title: title.to_string(),
            message: message.to_string(),
            ip_address: ip_address.map(str::to_string),
            read: false,
            created_at: unix_seconds(),
        };
        self.notifications.insert(0, notif);
        if self.notifications.len() > 1000 {
            self.notifications.truncate(1000);
        }
    }

    /// Lists in-app notifications for a user.
    #[must_use]
    pub fn list_notifications(&self, user_id: &str, limit: usize) -> Vec<InAppNotification> {
        self.notifications
            .iter()
            .filter(|n| n.recipient_user_id == user_id)
            .take(limit)
            .cloned()
            .collect()
    }

    /// Counts unread in-app notifications for a user.
    #[must_use]
    pub fn unread_notification_count(&self, user_id: &str) -> usize {
        self.notifications
            .iter()
            .filter(|n| n.recipient_user_id == user_id && !n.read)
            .count()
    }

    /// Marks a single notification as read.
    pub fn mark_notification_read(
        &mut self,
        user_id: &str,
        notif_id: &str,
    ) -> Result<bool, StoreError> {
        if let Some(n) = self
            .notifications
            .iter_mut()
            .find(|n| n.id == notif_id && n.recipient_user_id == user_id)
        {
            n.read = true;
            self.save_state()?;
            Ok(true)
        } else {
            Err(StoreError::NotFound("Notification not found.".to_string()))
        }
    }

    /// Marks all notifications for a user as read.
    pub fn mark_all_notifications_read(&mut self, user_id: &str) -> Result<usize, StoreError> {
        let mut count = 0;
        for n in self
            .notifications
            .iter_mut()
            .filter(|n| n.recipient_user_id == user_id && !n.read)
        {
            n.read = true;
            count += 1;
        }
        if count > 0 {
            self.save_state()?;
        }
        Ok(count)
    }

    /// Lists in-app activity log entries for a specific document.
    #[must_use]
    pub fn list_document_activity(&self, doc_id: &str, limit: usize) -> Vec<InAppNotification> {
        self.notifications
            .iter()
            .filter(|n| n.document_id.as_deref() == Some(doc_id))
            .take(limit)
            .cloned()
            .collect()
    }

    /// Appends a message to a room's chat transcript.
    pub fn append_room_chat(
        &mut self,
        room_id: &str,
        author: AuthorSummary,
        color: String,
        text: String,
        suggested_insert: Option<String>,
    ) -> Result<RoomChatMessage, StoreError> {
        let doc_id = self
            .room_to_doc
            .get(room_id)
            .cloned()
            .ok_or_else(|| StoreError::NotFound("Room not found.".to_string()))?;
        let doc = self
            .documents
            .get_mut(&doc_id)
            .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;
        let msg = RoomChatMessage {
            id: generate_id("msg"),
            room_id: room_id.to_string(),
            author,
            color,
            text: text.chars().take(4000).collect(),
            suggested_insert,
            created_at: unix_seconds(),
        };
        doc.chat.push(msg.clone());
        if doc.chat.len() > 200 {
            doc.chat.remove(0);
        }
        self.save_state()?;
        Ok(msg)
    }

    /// Returns the current AI server configuration.
    #[must_use]
    pub fn ai_config(&self) -> &AiServerConfig {
        &self.ai_config
    }

    /// Updates the server-wide AI provider configuration, preserving an existing key when
    /// `next.api_key` is empty for the same provider.
    pub fn update_ai_config(
        &mut self,
        next: AiServerConfig,
    ) -> Result<AiServerConfig, StoreError> {
        self.update_ai_config_with_clear(next, false)
    }

    /// Updates the server-wide AI provider configuration, honouring an explicit `clear_api_key`
    /// request even when `next.provider` is unchanged.
    pub fn update_ai_config_with_clear(
        &mut self,
        mut next: AiServerConfig,
        clear_api_key: bool,
    ) -> Result<AiServerConfig, StoreError> {
        if clear_api_key {
            next.api_key.clear();
        } else if next.api_key.is_empty()
            && !self.ai_config.api_key.is_empty()
            && next.provider == self.ai_config.provider
        {
            next.api_key.clone_from(&self.ai_config.api_key);
        }
        self.ai_config = next.clone();
        self.save_state()?;
        Ok(next)
    }

    /// Checks whether `user_id` has sufficient AI request and token quota for `estimated_tokens`.
    pub fn check_ai_quota(&self, user_id: &str, estimated_tokens: u64) -> Result<(), StoreError> {
        let Some(user) = self.users.get(user_id) else {
            return Ok(());
        };
        if user.usage.ai_requests >= user.quotas.max_ai_requests {
            return Err(StoreError::QuotaExceeded {
                code: "over-budget",
                message: format!(
                    "AI request quota reached ({}/{} requests).",
                    user.usage.ai_requests, user.quotas.max_ai_requests
                ),
            });
        }
        if user.usage.ai_tokens.saturating_add(estimated_tokens) > user.quotas.max_ai_tokens {
            return Err(StoreError::QuotaExceeded {
                code: "over-budget",
                message: format!(
                    "AI token quota reached ({}/{} tokens).",
                    user.usage.ai_tokens, user.quotas.max_ai_tokens
                ),
            });
        }
        Ok(())
    }

    /// Charges `user_id` for an AI call and records a privacy-preserving [`AiAuditRecord`].
    pub fn record_ai_usage(
        &mut self,
        user_id: &str,
        purpose: &str,
        provider: &str,
        model: &str,
        prompt_tokens: u64,
        completion_tokens: u64,
        status: &str,
    ) -> Result<(), StoreError> {
        if let Some(u) = self.users.get_mut(user_id) {
            u.usage.ai_requests = u.usage.ai_requests.saturating_add(1);
            u.usage.ai_tokens = u
                .usage
                .ai_tokens
                .saturating_add(prompt_tokens)
                .saturating_add(completion_tokens);
        }
        self.ai_prompt_tokens = self.ai_prompt_tokens.saturating_add(prompt_tokens);
        self.ai_completion_tokens = self.ai_completion_tokens.saturating_add(completion_tokens);
        let total = prompt_tokens.saturating_add(completion_tokens);
        *self
            .ai_tokens_by_provider
            .entry(provider.to_string())
            .or_insert(0) += total;
        *self
            .ai_tokens_by_purpose
            .entry(purpose.to_string())
            .or_insert(0) += total;
        self.ai_audit.push(AiAuditRecord {
            timestamp: unix_seconds(),
            user_id: user_id.to_string(),
            purpose: purpose.to_string(),
            provider: provider.to_string(),
            model: model.to_string(),
            prompt_tokens,
            completion_tokens,
            status: status.to_string(),
        });
        if self.ai_audit.len() > 200 {
            self.ai_audit.remove(0);
        }
        self.save_state()
    }

    /// Recent AI audit records for `user_id`.
    #[must_use]
    pub fn ai_audit_for(&self, user_id: &str) -> Vec<AiAuditRecord> {
        self.ai_audit
            .iter()
            .filter(|a| a.user_id == user_id)
            .rev()
            .take(50)
            .cloned()
            .collect()
    }

    /// Recent `@mention` notifications for `user_id`.
    #[must_use]
    pub fn mentions_for(&self, user_id: &str) -> Vec<MentionNotice> {
        self.mentions
            .iter()
            .filter(|m| m.target_user_id == user_id)
            .rev()
            .take(50)
            .cloned()
            .collect()
    }

    /// Records an enterprise security and activity audit entry.
    pub fn record_audit(
        &mut self,
        actor_id: &str,
        actor_email: &str,
        action: &str,
        target_type: &str,
        target_id: &str,
        details: &str,
        ip_address: Option<&str>,
    ) {
        let entry = AccountAuditEntry {
            id: generate_id("aud"),
            timestamp: unix_seconds(),
            actor_id: actor_id.to_string(),
            actor_email: actor_email.to_string(),
            action: action.to_string(),
            target_type: target_type.to_string(),
            target_id: target_id.to_string(),
            details: details.to_string(),
            ip_address: ip_address.map(str::to_string),
        };
        self.audit_log.push(entry);
        if self.audit_log.len() > 5000 {
            self.audit_log.remove(0);
        }
        let _ = self.save_state();
    }

    /// Lists recent activity audit entries (newest first).
    #[must_use]
    pub fn list_audit(&self, limit: usize) -> Vec<AccountAuditEntry> {
        let n = limit.min(500).max(1);
        self.audit_log.iter().rev().take(n).cloned().collect()
    }

    /// Recent activity audit entries matching the dashboard filters (newest first).
    ///
    /// This mirrors `export_audit_csv`'s semantics and adds an actor filter, so the filter bar
    /// and the exported file cannot disagree about what "matching" means.
    #[must_use]
    pub fn list_audit_filtered(
        &self,
        limit: usize,
        action_filter: Option<&str>,
        country_filter: Option<&str>,
        actor_filter: Option<&str>,
        search_filter: Option<&str>,
    ) -> Vec<AccountAuditEntry> {
        let n = limit.clamp(1, 500);
        let action = action_filter.map(|a| a.trim().to_ascii_lowercase());
        let country = country_filter.map(|c| c.trim().to_ascii_lowercase());
        let actor = actor_filter.map(|a| a.trim().to_ascii_lowercase());
        let search = search_filter.map(|s| s.trim().to_ascii_lowercase());

        self.audit_log
            .iter()
            .rev()
            .filter(|entry| {
                if let Some(ref wanted) = action
                    && !wanted.is_empty()
                    && wanted != "all"
                    && !entry.action.to_ascii_lowercase().contains(wanted)
                {
                    return false;
                }
                if let Some(ref wanted) = actor
                    && !wanted.is_empty()
                    && !entry.actor_email.to_ascii_lowercase().contains(wanted)
                    && !entry.actor_id.to_ascii_lowercase().contains(wanted)
                {
                    return false;
                }
                if let Some(ref wanted) = search
                    && !wanted.is_empty()
                {
                    let matches = entry.actor_email.to_ascii_lowercase().contains(wanted)
                        || entry.action.to_ascii_lowercase().contains(wanted)
                        || entry.details.to_ascii_lowercase().contains(wanted)
                        || entry.target_id.to_ascii_lowercase().contains(wanted)
                        || entry
                            .ip_address
                            .as_deref()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .contains(wanted);
                    if !matches {
                        return false;
                    }
                }
                if let Some(ref wanted) = country
                    && !wanted.is_empty()
                    && wanted != "all"
                {
                    let ip = entry.ip_address.as_deref().unwrap_or("");
                    let origin = crate::hub::geo::lookup_country_by_ip(if ip.is_empty() {
                        "127.0.0.1"
                    } else {
                        ip
                    });
                    if !origin.eq_ignore_ascii_case(wanted) {
                        return false;
                    }
                }
                true
            })
            .take(n)
            .cloned()
            .collect()
    }

    /// All AI audit records for administrators, filterable by user, provider and outcome.
    #[must_use]
    pub fn list_ai_audit_all(
        &self,
        limit: usize,
        user_filter: Option<&str>,
        provider_filter: Option<&str>,
        status_filter: Option<&str>,
    ) -> Vec<AiAuditRecord> {
        let n = limit.clamp(1, 500);
        let user = user_filter.map(str::trim).filter(|value| !value.is_empty());
        let provider = provider_filter
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty() && value != "all");
        let status = status_filter
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty() && value != "all");
        self.ai_audit
            .iter()
            .rev()
            .filter(|entry| {
                user.is_none_or(|wanted| entry.user_id == wanted)
                    && provider
                        .as_ref()
                        .is_none_or(|wanted| entry.provider.eq_ignore_ascii_case(wanted))
                    && status
                        .as_ref()
                        .is_none_or(|wanted| entry.status.to_ascii_lowercase().contains(wanted))
            })
            .take(n)
            .cloned()
            .collect()
    }

    /// Lists all user accounts with their status and usage for administrator management.
    #[must_use]
    pub fn list_all_users(&self) -> Vec<UserAccount> {
        let mut list: Vec<UserAccount> = self.users.values().cloned().collect();
        list.sort_by_key(|u| u.created_at);
        list
    }

    /// Updates a user account by administrator (display name, active status, admin role, quotas).
    pub fn update_user_by_admin(
        &mut self,
        target_id: &str,
        name: Option<&str>,
        status: Option<&str>,
        is_admin: Option<bool>,
        quotas: Option<AccountQuotas>,
    ) -> Result<UserAccount, StoreError> {
        if let Some(next_status) = status
            && !matches!(next_status, "active" | "suspended" | "quarantined")
        {
            return Err(StoreError::BadRequest(format!(
                "Invalid account status `{next_status}`. Use active, suspended, or quarantined."
            )));
        }
        if is_admin == Some(false)
            && self
                .users
                .get(target_id)
                .is_some_and(|target| target.is_admin)
            && self.users.values().filter(|user| user.is_admin).count() <= 1
        {
            return Err(StoreError::BadRequest(
                "Cannot demote the last administrator.".to_string(),
            ));
        }

        let deactivate = status.is_some_and(|value| value != "active");
        let user = self
            .users
            .get_mut(target_id)
            .ok_or_else(|| StoreError::NotFound("User not found.".to_string()))?;
        if let Some(n) = name
            && !n.trim().is_empty()
        {
            user.name = n.trim().to_string();
            user.initials = derive_initials(&user.name);
        }
        if let Some(s) = status {
            if !matches!(s, "active" | "suspended") {
                return Err(StoreError::BadRequest(
                    "Account status must be either active or suspended.".to_string(),
                ));
            }
            user.status = s.to_string();
        }
        if let Some(adm) = is_admin {
            user.is_admin = adm;
        }
        if let Some(q) = quotas {
            user.quotas = q;
        }
        let updated = user.clone();
        if deactivate {
            // A suspended or quarantined account must lose every live token immediately.
            self.sessions
                .retain(|_, session| session.user_id != target_id);
        }
        self.save_state()?;
        Ok(updated)
    }

    /// System-wide metrics for the Ugadocs administrator dashboard.
    #[must_use]
    pub fn get_metrics(&self) -> serde_json::Value {
        let total_users = self.users.len();
        let total_docs = self.documents.len();
        let total_versions: usize = self.documents.values().map(|doc| doc.versions.len()).sum();
        let mut total_storage = 0u64;
        let mut total_ai_requests = 0u64;
        let mut total_ai_tokens = 0u64;
        let mut total_quota_allocated = 0u64;
        let mut active_users = 0u64;
        let mut suspended_users = 0u64;
        let mut quarantined_users = 0u64;
        let mut admin_users = 0u64;
        for u in self.users.values() {
            total_storage = total_storage.saturating_add(u.usage.storage_bytes);
            total_ai_requests = total_ai_requests.saturating_add(u.usage.ai_requests);
            total_ai_tokens = total_ai_tokens.saturating_add(u.usage.ai_tokens);
            total_quota_allocated =
                total_quota_allocated.saturating_add(u.quotas.max_storage_bytes);
            match u.status.as_str() {
                "suspended" => suspended_users += 1,
                "quarantined" => quarantined_users += 1,
                _ => active_users += 1,
            }
            if u.is_admin {
                admin_users += 1;
            }
        }

        let mut blocked_geofence = 0u64;
        let mut blocked_proxy = 0u64;
        let mut blocked_domain = 0u64;
        let mut blocked_reshare = 0u64;
        let mut by_action: BTreeMap<String, u64> = BTreeMap::new();
        for entry in &self.audit_log {
            *by_action.entry(entry.action.clone()).or_insert(0) += 1;
            match entry.action.as_str() {
                "security_geofence_blocked" => blocked_geofence += 1,
                "security_proxy_blocked" => blocked_proxy += 1,
                "security_domain_blocked" => blocked_domain += 1,
                "share_attempt_blocked" | "owner_alert_share_attempt_blocked" => {
                    blocked_reshare += 1
                }
                _ => {}
            }
        }

        let mut delivered = 0u64;
        let mut logged = 0u64;
        let mut failed = 0u64;
        for email in &self.email_log {
            if email.status.starts_with("delivered") {
                delivered += 1;
            } else if email.status.starts_with("failed") {
                failed += 1;
            } else {
                logged += 1;
            }
        }

        let active_misuse = self
            .misuse_incidents
            .iter()
            .filter(|incident| incident.status == "flagged" || incident.status == "quarantined")
            .count();
        let open_tickets = self
            .support_tickets
            .iter()
            .filter(|ticket| ticket.status != "resolved")
            .count();

        serde_json::json!({
            "brand": "Ugadocs",
            "tagline": "Uganda's Enterprise Docs",
            "total_users": total_users,
            "total_documents": total_docs,
            "total_versions": total_versions,
            "total_storage_bytes": total_storage,
            "total_ai_requests": total_ai_requests,
            "total_ai_tokens": total_ai_tokens,
            "total_emails_dispatched": self.email_log.len(),
            "total_invitations": self.invites.len(),
            // Filled from the live registry by `handle_admin_metrics`; a store-only count
            // cannot know whether anyone is connected.
            "active_rooms": 0,
            "active_ws_rooms": 0,
            "active_collaborators": 0,
            "users_by_status": {
                "active": active_users,
                "suspended": suspended_users,
                "quarantined": quarantined_users,
                "admins": admin_users,
                "total": total_users,
            },
            "storage_breakdown": {
                "snapshots_bytes": dir_size(&self.root.join("snapshots")),
                "versions_bytes": dir_size(&self.root.join("versions")),
                "backups_bytes": self.backups.iter().map(|b| b.size_bytes).sum::<u64>(),
                "total_quota_allocated_bytes": total_quota_allocated,
            },
            "ai_breakdown": {
                "total_requests": total_ai_requests,
                "total_prompt_tokens": self.ai_prompt_tokens,
                "total_completion_tokens": self.ai_completion_tokens,
                "total_tokens": total_ai_tokens,
                "split_available": self.ai_prompt_tokens.saturating_add(self.ai_completion_tokens) > 0,
                "by_provider": self.ai_tokens_by_provider.clone(),
                "by_purpose": self.ai_tokens_by_purpose.clone(),
            },
            "security_summary": {
                "total_audit_events": self.audit_log.len(),
                "blocked_geofence_count": blocked_geofence,
                "blocked_proxy_count": blocked_proxy,
                "blocked_domain_count": blocked_domain,
                "blocked_reshare_count": blocked_reshare,
                "active_misuse_incidents": active_misuse,
                "by_action": by_action,
            },
            "email_summary": {
                "delivered": delivered,
                "logged": logged,
                "failed": failed,
                "total": self.email_log.len(),
            },
            "organizations": self.organizations.len(),
            "open_support_tickets": open_tickets,
            "active_misuse_incidents": active_misuse,
        })
    }

    /// Current email dispatch server settings.
    #[must_use]
    pub fn email_config(&self) -> &EmailServerConfig {
        &self.email_config
    }

    /// Updates email dispatch server settings.
    pub fn update_email_config(
        &mut self,
        mut next: EmailServerConfig,
    ) -> Result<EmailServerConfig, StoreError> {
        if next.smtp_pass.is_empty() && !self.email_config.smtp_pass.is_empty() {
            next.smtp_pass.clone_from(&self.email_config.smtp_pass);
        }
        self.email_config = next.clone();
        self.save_state()?;
        Ok(next)
    }

    /// Records a dispatched email in the Hub outbox log.
    pub fn record_dispatched_email(
        &mut self,
        recipient: &str,
        subject: &str,
        body_html: &str,
        status: &str,
        error: Option<&str>,
    ) -> DispatchedEmail {
        let entry = DispatchedEmail {
            id: generate_id("eml"),
            recipient: recipient.to_string(),
            subject: subject.to_string(),
            body_html: body_html.to_string(),
            status: status.to_string(),
            error: error.map(str::to_string),
            dispatched_at: unix_seconds(),
        };
        self.email_log.push(entry.clone());
        if self.email_log.len() > 1000 {
            self.email_log.remove(0);
        }
        let _ = self.save_state();
        entry
    }

    /// Lists recent dispatched emails (newest first).
    #[must_use]
    pub fn list_dispatched_emails(&self, limit: usize) -> Vec<DispatchedEmail> {
        let n = limit.min(200).max(1);
        self.email_log.iter().rev().take(n).cloned().collect()
    }

    /// Current organization security and geofencing configuration.
    #[must_use]
    pub fn security_config(&self) -> &SecuritySettingsConfig {
        &self.security_config
    }

    /// Updates organization security and geofencing configuration.
    pub fn update_security_config(
        &mut self,
        next: SecuritySettingsConfig,
    ) -> Result<SecuritySettingsConfig, StoreError> {
        self.security_config = next.clone();
        self.save_state()?;
        Ok(next)
    }

    /// Current organization documents and collaboration configuration.
    #[must_use]
    pub fn collab_config(&self) -> &DocCollabConfig {
        &self.collab_config
    }

    /// Updates organization documents and collaboration configuration.
    pub fn update_collab_config(
        &mut self,
        next: DocCollabConfig,
    ) -> Result<DocCollabConfig, StoreError> {
        if !matches!(
            next.default_public_role.as_str(),
            "restricted" | "none" | "viewer" | "commenter" | "suggester" | "editor"
        ) {
            return Err(StoreError::BadRequest(
                "Default public role must be restricted, viewer, commenter, suggester or editor."
                    .to_string(),
            ));
        }
        self.collab_config = next.clone();
        self.save_state()?;
        Ok(next)
    }

    /// Updates an individual document's security, domain restriction, and geofencing policy.
    pub fn update_document_security(
        &mut self,
        actor_id: &str,
        doc_id: &str,
        security: DocumentSecurityPolicy,
    ) -> Result<DocumentRecord, StoreError> {
        let (actor_email, is_admin) = {
            let actor = self
                .users
                .get(actor_id)
                .ok_or_else(|| StoreError::Unauthorised("User not found.".to_string()))?;
            (actor.email.clone(), actor.is_admin)
        };

        let doc = self
            .documents
            .get_mut(doc_id)
            .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;

        if doc.owner_id != actor_id && !is_admin {
            return Err(StoreError::Forbidden(
                "Only the document owner or an administrator may update security policy."
                    .to_string(),
            ));
        }

        doc.security = security.clone();
        doc.updated_at = unix_seconds();
        let updated = doc.clone();
        self.save_state()?;

        self.record_audit(
            actor_id,
            &actor_email,
            "security_policy_updated",
            "document",
            doc_id,
            &format!(
                "Domains: {:?}, Countries: {:?}, Anti-Proxy: {}",
                security.allowed_domains, security.allowed_countries, security.block_proxies
            ),
            None,
        );

        Ok(updated)
    }

    /// Validates an incoming client origin against the document's and organization's security policy.
    pub fn check_document_access_security(
        &self,
        doc: &DocumentRecord,
        user: Option<&UserAccount>,
        origin: &crate::hub::geo::NetworkOrigin,
    ) -> Result<(), SecurityViolation> {
        // 1. Anti-Proxy Enforcement
        let block_proxies = doc.security.block_proxies || self.security_config.block_all_proxies;
        if block_proxies && origin.is_proxy {
            let reason = origin
                .proxy_reason
                .as_deref()
                .unwrap_or("Proxy or VPN signature detected");
            return Err(SecurityViolation {
                kind: SecurityViolationKind::Proxy,
                message: format!(
                    "Access denied: proxy, VPN or anonymizer connections are strictly prohibited for this geofenced document ({reason})."
                ),
            });
        }

        // 2. Geofencing Country Verification
        let allowed_countries = if !doc.security.allowed_countries.is_empty() {
            &doc.security.allowed_countries
        } else if self.security_config.geofence_enabled {
            &self.security_config.default_allowed_countries
        } else {
            &[][..]
        };

        if !allowed_countries.is_empty() {
            let matched = allowed_countries
                .iter()
                .any(|c| c.eq_ignore_ascii_case(&origin.country));
            if !matched {
                return Err(SecurityViolation {
                    kind: SecurityViolationKind::Geofence,
                    message: format!(
                        "Access denied: this document is geofenced to [{}] only. Your detected location is {}.",
                        allowed_countries.join(", "),
                        origin.country
                    ),
                });
            }
        }

        // 3. Organization Domain Restriction
        let allowed_domains = if !doc.security.allowed_domains.is_empty() {
            &doc.security.allowed_domains
        } else if self.security_config.enforce_strict_domain {
            &self.security_config.allowed_domains
        } else {
            &[][..]
        };

        if !allowed_domains.is_empty() {
            let Some(u) = user else {
                return Err(SecurityViolation {
                    kind: SecurityViolationKind::Domain,
                    message: format!(
                        "Access restricted to organization domains: [{}]. Please sign in with an authorized enterprise email.",
                        allowed_domains.join(", ")
                    ),
                });
            };

            let email_parts: Vec<&str> = u.email.split('@').collect();
            if email_parts.len() != 2 {
                return Err(SecurityViolation {
                    kind: SecurityViolationKind::Domain,
                    message: "Malformed user email address.".to_string(),
                });
            }
            let user_domain = email_parts[1].trim().to_ascii_lowercase();

            let domain_matched = allowed_domains.iter().any(|d| {
                let clean_d = d.trim().trim_start_matches('@').to_ascii_lowercase();
                user_domain == clean_d || user_domain.ends_with(&format!(".{clean_d}"))
            });

            if !domain_matched {
                return Err(SecurityViolation {
                    kind: SecurityViolationKind::Domain,
                    message: format!(
                        "Access denied: your email domain (@{user_domain}) is not authorized for this document (permitted: [{}]).",
                        allowed_domains.join(", ")
                    ),
                });
            }
        }

        Ok(())
    }

    /// Current cloud storage and backup configuration.
    #[must_use]
    pub fn storage_config(&self) -> &StorageConfig {
        &self.storage_config
    }

    /// Updates cloud storage and backup configuration.
    pub fn update_storage_config(
        &mut self,
        mut next: StorageConfig,
    ) -> Result<StorageConfig, StoreError> {
        if next.s3_secret_key.is_empty() && !self.storage_config.s3_secret_key.is_empty() {
            next.s3_secret_key
                .clone_from(&self.storage_config.s3_secret_key);
        }
        if next.dr_secret_key.is_empty() && !self.storage_config.dr_secret_key.is_empty() {
            next.dr_secret_key
                .clone_from(&self.storage_config.dr_secret_key);
        }

        if !matches!(next.driver.as_str(), "local" | "s3" | "uganda_domestic") {
            return Err(StoreError::BadRequest(format!(
                "Unknown storage driver `{}`. Use `local`, `s3`, or `uganda_domestic`.",
                next.driver
            )));
        }
        if matches!(next.driver.as_str(), "s3" | "uganda_domestic") {
            if next.s3_endpoint.trim().is_empty() {
                return Err(StoreError::BadRequest(
                    "An S3 endpoint is required for the selected storage driver".to_string(),
                ));
            }
            if next.s3_bucket.trim().is_empty() {
                return Err(StoreError::BadRequest(
                    "An S3 bucket is required for the selected storage driver".to_string(),
                ));
            }
        }
        if next.in_country_dr_enabled && next.dr_endpoint.trim().is_empty() {
            return Err(StoreError::BadRequest(
                "In-country DR is enabled but no DR endpoint is configured".to_string(),
            ));
        }

        if next.enforce_domestic_only {
            let foreign_cloud_patterns = [
                "amazonaws.com",
                "blob.core.windows.net",
                "storage.googleapis.com",
                "digitaloceanspaces.com",
                "backblazeb2.com",
                "r2.cloudflarestorage.com",
            ];
            let check_endpoint = |ep: &str, label: &str| -> Result<(), StoreError> {
                let trimmed = ep.trim();
                if trimmed.is_empty() {
                    return Ok(());
                }
                let lower = trimmed.to_lowercase();
                for pat in foreign_cloud_patterns {
                    if lower.contains(pat) {
                        return Err(StoreError::BadRequest(format!(
                            "Foreign cloud endpoint rejected for {label}: '{ep}'. Ugadocs domestic data sovereignty policy requires complete reliance on local Ugandan infrastructure (e.g. NITA-U National Data Centre, Raxio Tier III, or domestic on-premises MinIO/Ceph clusters)."
                        )));
                    }
                }
                Ok(())
            };
            check_endpoint(&next.s3_endpoint, "primary storage")?;
            if next.in_country_dr_enabled {
                check_endpoint(&next.dr_endpoint, "DR secondary storage")?;
            }
        }

        // Credentials are checked after the sovereignty gate so an operator who points at a
        // foreign cloud is told the real reason, not a missing-key message.
        if matches!(next.driver.as_str(), "s3" | "uganda_domestic")
            && (next.s3_access_key.trim().is_empty() || next.s3_secret_key.is_empty())
        {
            return Err(StoreError::BadRequest(
                "S3 access key and secret key are required for the selected storage driver"
                    .to_string(),
            ));
        }
        if next.in_country_dr_enabled {
            if next.dr_access_key.trim().is_empty() && next.s3_access_key.trim().is_empty() {
                return Err(StoreError::BadRequest(
                    "The DR site needs an access key (set dr_access_key or the primary key)"
                        .to_string(),
                ));
            }
            if next.dr_secret_key.is_empty() && next.s3_secret_key.is_empty() {
                return Err(StoreError::BadRequest(
                    "The DR site needs a secret key (set dr_secret_key or the primary key)"
                        .to_string(),
                ));
            }
        }

        self.storage_config = next.clone();
        self.save_state()?;
        Ok(next)
    }

    fn object_client(
        endpoint: &str,
        bucket: &str,
        region: &str,
        access_key: &str,
        secret_key: &str,
    ) -> Result<Option<S3Client>, StoreError> {
        if endpoint.trim().is_empty() {
            return Ok(None);
        }
        S3Client::new(S3Target {
            endpoint: endpoint.trim().to_string(),
            bucket: bucket.trim().to_string(),
            region: if region.trim().is_empty() {
                "us-east-1".to_string()
            } else {
                region.trim().to_string()
            },
            access_key: access_key.trim().to_string(),
            secret_key: secret_key.to_string(),
        })
        .map(Some)
        .map_err(|error| {
            StoreError::BadRequest(format!("Object storage is misconfigured: {error}"))
        })
    }

    /// Client for the primary object store, when an endpoint is configured.
    pub fn primary_storage_client(&self) -> Result<Option<S3Client>, StoreError> {
        Self::object_client(
            &self.storage_config.s3_endpoint,
            &self.storage_config.s3_bucket,
            &self.storage_config.s3_region,
            &self.storage_config.s3_access_key,
            &self.storage_config.s3_secret_key,
        )
    }

    /// Client for the in-country DR site.
    ///
    /// Returns an error when DR is enabled without an endpoint: claiming replication is worse
    /// than admitting the site is not configured.
    pub fn dr_storage_client(&self) -> Result<Option<S3Client>, StoreError> {
        if !self.storage_config.in_country_dr_enabled {
            return Ok(None);
        }
        if self.storage_config.dr_endpoint.trim().is_empty() {
            return Err(StoreError::BadRequest(
                "In-country DR is enabled but no DR endpoint is configured".to_string(),
            ));
        }
        let access = if self.storage_config.dr_access_key.trim().is_empty() {
            &self.storage_config.s3_access_key
        } else {
            &self.storage_config.dr_access_key
        };
        let secret = if self.storage_config.dr_secret_key.is_empty() {
            &self.storage_config.s3_secret_key
        } else {
            &self.storage_config.dr_secret_key
        };
        Self::object_client(
            &self.storage_config.dr_endpoint,
            &self.storage_config.dr_bucket,
            &self.storage_config.s3_region,
            access,
            secret,
        )
    }

    /// Proves that the configured object store can write, read, and delete an object.
    pub fn probe_storage(&self) -> Result<serde_json::Value, StoreError> {
        let primary = self.primary_storage_client()?;
        let dr = self.dr_storage_client()?;
        if primary.is_none() && dr.is_none() {
            return Err(StoreError::BadRequest(
                "No object storage endpoint is configured".to_string(),
            ));
        }
        let mut result = serde_json::json!({ "ok": true });
        if let Some(client) = primary {
            let receipt = client.probe().map_err(|error| {
                StoreError::Io(format!("Primary storage probe failed: {error}"))
            })?;
            result["primary"] = serde_json::json!({
                "ok": true,
                "uri": receipt.uri,
            });
        }
        if let Some(client) = dr {
            let receipt = client
                .probe()
                .map_err(|error| StoreError::Io(format!("DR storage probe failed: {error}")))?;
            result["dr"] = serde_json::json!({
                "ok": true,
                "uri": receipt.uri,
            });
        }
        Ok(result)
    }

    fn snapshot_object_key(room_id: &str, revision: u64) -> String {
        format!("rooms/{room_id}/snapshots/rev{revision}.json")
    }

    /// Creates a content-complete backup archive and uploads it to the configured sites.
    ///
    /// The archive carries `hub-state.json`, every snapshot, every room journal, and every
    /// version blob. Uploads happen before the record is written: a backup that only exists on
    /// the disk it is meant to protect must not be reported as replicated.
    pub fn create_backup(
        &mut self,
        actor_id: &str,
        actor_email: &str,
    ) -> Result<BackupRecord, StoreError> {
        // Resolve clients first so a misconfigured endpoint fails before we write anything.
        let primary_client = self.primary_storage_client()?;
        let dr_client = self.dr_storage_client()?;

        self.save_state()?;
        let backups_dir = self.root.join("backups");
        std::fs::create_dir_all(&backups_dir).map_err(|e| StoreError::Io(e.to_string()))?;

        let id = generate_id("bak");
        let now = unix_seconds();
        let filename = format!("ugadocs_vault_{now}_{id}.tar");
        let dest_path = backups_dir.join(&filename);

        let created = backup::create_archive(&self.root, &dest_path, actor_email, now)
            .map_err(StoreError::Io)?;
        let archive_bytes = std::fs::read(&dest_path)
            .map_err(|error| StoreError::Io(format!("read backup archive: {error}")))?;
        let size_bytes = archive_bytes.len() as u64;

        let primary_uri = if let Some(client) = primary_client.as_ref() {
            let key = format!("backups/{filename}");
            match client.put(&key, &archive_bytes, "application/x-tar") {
                Ok(receipt) => Some(receipt.uri),
                Err(error) => {
                    let _ = std::fs::remove_file(&dest_path);
                    return Err(StoreError::Io(format!(
                        "Primary storage upload failed; backup was not recorded: {error}"
                    )));
                }
            }
        } else {
            None
        };

        let dr_uri = if let Some(client) = dr_client.as_ref() {
            let key = format!("backups/{filename}");
            match client.put(&key, &archive_bytes, "application/x-tar") {
                Ok(receipt) => Some(receipt.uri),
                Err(error) => {
                    self.record_audit(
                        actor_id,
                        actor_email,
                        "system_backup_failed",
                        "storage",
                        &id,
                        &format!("DR replication failed for {filename}: {error}"),
                        None,
                    );
                    return Err(StoreError::Io(format!(
                        "DR replication failed; the primary copy (if any) was retained but the backup is not recorded: {error}"
                    )));
                }
            }
        } else {
            None
        };

        let dr_replication = if dr_uri.is_some() {
            format!("replicated ({})", self.storage_config.dr_datacenter)
        } else {
            "not configured".to_string()
        };
        let destination = primary_uri
            .clone()
            .unwrap_or_else(|| "local disk".to_string());

        let record = BackupRecord {
            id: id.clone(),
            filename,
            size_bytes,
            created_at: now,
            destination,
            dr_replication,
            schema_version: created.manifest.schema_version,
            content_bytes: created.manifest.content_bytes,
            snapshot_count: created.manifest.snapshot_count,
            journal_count: created.manifest.journal_count,
            version_count: created.manifest.version_count,
            manifest_sha256: created.manifest_sha256,
            primary_uri,
            dr_uri,
            created_by: actor_email.to_string(),
        };

        self.backups.insert(0, record.clone());
        self.record_audit(
            actor_id,
            actor_email,
            "system_backup_created",
            "storage",
            &id,
            &format!(
                "Created backup {} ({} bytes: {} snapshots, {} journals, {} versions; destination: {})",
                record.filename,
                record.size_bytes,
                record.snapshot_count,
                record.journal_count,
                record.version_count,
                record.destination
            ),
            None,
        );
        self.save_state()?;
        Ok(record)
    }

    /// Lists recorded backup archives (newest first).
    #[must_use]
    pub fn list_backups(&self) -> &[BackupRecord] {
        &self.backups
    }

    /// Restores a backup by ID.
    ///
    /// `allow_metadata_only` exists only for archives written before schema 2. Those archives
    /// contain no document bytes, so the default is to refuse them rather than report a
    /// successful restore that leaves every document empty.
    pub fn restore_backup(
        &mut self,
        actor_id: &str,
        actor_email: &str,
        backup_id: &str,
        allow_metadata_only: bool,
    ) -> Result<serde_json::Value, StoreError> {
        let Some(path) = self.backup_path(backup_id) else {
            return Err(StoreError::NotFound("Backup archive not found".to_string()));
        };
        let bytes = std::fs::read(&path)
            .map_err(|e| StoreError::Io(format!("Failed to read backup archive: {e}")))?;
        self.restore_backup_bytes(
            actor_id,
            actor_email,
            &bytes,
            Some(backup_id),
            allow_metadata_only,
        )
    }

    /// Restores Hub state from archive bytes (tar schema 2, or legacy JSON with opt-in).
    pub fn restore_backup_bytes(
        &mut self,
        actor_id: &str,
        actor_email: &str,
        backup_bytes: &[u8],
        source_backup_id: Option<&str>,
        allow_metadata_only: bool,
    ) -> Result<serde_json::Value, StoreError> {
        if backup_bytes.first() == Some(&b'{') {
            if !allow_metadata_only {
                return Err(StoreError::BadRequest(
                    "This is a legacy metadata-only backup: it contains no document bodies, room journals, or versions. Refusing to report a restore that would silently empty every document. Re-run with metadata_only=true only if that loss is acceptable."
                        .to_string(),
                ));
            }
            return self.restore_legacy_json(actor_id, actor_email, backup_bytes, source_backup_id);
        }
        self.restore_tar_archive(actor_id, actor_email, backup_bytes, source_backup_id)
    }

    fn restore_tar_archive(
        &mut self,
        actor_id: &str,
        actor_email: &str,
        backup_bytes: &[u8],
        source_backup_id: Option<&str>,
    ) -> Result<serde_json::Value, StoreError> {
        let tag = generate_id("rst");
        let archive_path = self.root.join(format!(".restore-{tag}.tar"));
        let staging = self.root.join(format!(".restore-{tag}"));
        std::fs::write(&archive_path, backup_bytes)
            .map_err(|error| StoreError::Io(format!("stage backup archive: {error}")))?;

        let manifest = match backup::verify_and_extract(&archive_path, &staging) {
            Ok(manifest) => manifest,
            Err(error) => {
                let _ = std::fs::remove_file(&archive_path);
                return Err(StoreError::BadRequest(error));
            }
        };

        let state_bytes = match std::fs::read(staging.join("state/hub-state.json")) {
            Ok(bytes) => bytes,
            Err(error) => {
                cleanup_restore_paths(&archive_path, &staging, &[]);
                return Err(StoreError::Io(format!("read archived state: {error}")));
            }
        };
        let restored: PersistedState = match serde_json::from_slice(&state_bytes) {
            Ok(state) => state,
            Err(error) => {
                cleanup_restore_paths(&archive_path, &staging, &[]);
                return Err(StoreError::BadRequest(format!(
                    "archived hub state is incompatible: {error}"
                )));
            }
        };

        let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
        for dir in ["snapshots", "rooms", "versions"] {
            let staged = staging.join(dir);
            if !staged.exists() {
                if let Err(error) = std::fs::create_dir_all(&staged) {
                    rollback_directories(&moved);
                    cleanup_restore_paths(&archive_path, &staging, &[]);
                    return Err(StoreError::Io(format!("create staged {dir}: {error}")));
                }
            }
            let live = self.root.join(dir);
            match backup::swap_directory(&staged, &live, &tag) {
                Ok(old) => moved.push((live, old)),
                Err(error) => {
                    rollback_directories(&moved);
                    cleanup_restore_paths(&archive_path, &staging, &[]);
                    return Err(StoreError::Io(error));
                }
            }
        }

        self.apply_persisted_state(restored, actor_id);
        if let Err(error) = self.save_state() {
            rollback_directories(&moved);
            cleanup_restore_paths(&archive_path, &staging, &[]);
            return Err(error);
        }

        for (_, old) in &moved {
            if old.exists() {
                let _ = std::fs::remove_dir_all(old);
            }
        }
        cleanup_restore_paths(&archive_path, &staging, &[]);

        let bid = source_backup_id.unwrap_or("uploaded");
        let summary = serde_json::json!({
            "ok": true,
            "message": format!(
                "Restored {} snapshots, {} journals and {} versions from {bid}",
                manifest.snapshot_count, manifest.journal_count, manifest.version_count
            ),
            "restored_at": unix_seconds(),
            "restored_by": actor_email,
            "backup_id": bid,
            "schema_version": manifest.schema_version,
            "users_count": self.users.len(),
            "documents_count": self.documents.len(),
            "workspaces_count": self.workspaces.len(),
            "snapshots_restored": manifest.snapshot_count,
            "journals_restored": manifest.journal_count,
            "versions_restored": manifest.version_count,
            "content_bytes": manifest.content_bytes,
            "sessions_preserved": self.sessions.len(),
            "email_log_entries": self.email_log.len(),
            "metadata_only": false,
        });

        self.record_audit(
            actor_id,
            actor_email,
            "system_backup_restored",
            "storage",
            bid,
            &format!(
                "Restored backup {bid}: {} snapshots, {} journals, {} versions, {} documents",
                manifest.snapshot_count,
                manifest.journal_count,
                manifest.version_count,
                self.documents.len()
            ),
            None,
        );
        self.save_state()?;
        Ok(summary)
    }

    fn restore_legacy_json(
        &mut self,
        actor_id: &str,
        actor_email: &str,
        backup_bytes: &[u8],
        source_backup_id: Option<&str>,
    ) -> Result<serde_json::Value, StoreError> {
        let bundle: serde_json::Value = serde_json::from_slice(backup_bytes)
            .map_err(|e| StoreError::BadRequest(format!("Invalid backup archive JSON: {e}")))?;
        let state_str = bundle
            .get("state_json")
            .and_then(|v| v.as_str())
            .ok_or_else(|| {
                StoreError::BadRequest("Backup archive missing 'state_json'".to_string())
            })?;
        let restored: PersistedState = serde_json::from_str(state_str).map_err(|e| {
            StoreError::BadRequest(format!(
                "Corrupted or incompatible hub state in backup: {e}"
            ))
        })?;

        self.apply_persisted_state(restored, actor_id);
        let bid = source_backup_id
            .or_else(|| bundle.get("backup_id").and_then(|v| v.as_str()))
            .unwrap_or("uploaded");
        let summary = serde_json::json!({
            "ok": true,
            "message": format!(
                "Restored metadata from legacy archive {bid}; document bodies, journals and versions were not present in that archive"
            ),
            "restored_at": unix_seconds(),
            "restored_by": actor_email,
            "backup_id": bid,
            "schema_version": 0,
            "users_count": self.users.len(),
            "documents_count": self.documents.len(),
            "workspaces_count": self.workspaces.len(),
            "snapshots_restored": 0,
            "journals_restored": 0,
            "versions_restored": 0,
            "sessions_preserved": self.sessions.len(),
            "email_log_entries": self.email_log.len(),
            "metadata_only": true,
        });
        self.record_audit(
            actor_id,
            actor_email,
            "system_backup_restored",
            "storage",
            bid,
            "Restored a legacy metadata-only backup; document content was not restored",
            None,
        );
        self.save_state()?;
        Ok(summary)
    }

    /// Applies restored durable state while preserving the live session table and audit log.
    ///
    /// Restore is not a reason to eject the administrator who is performing it, and it is not a
    /// reason to erase delivery evidence that arrived after the backup was taken.
    fn apply_persisted_state(&mut self, restored: PersistedState, actor_id: &str) {
        self.users = restored
            .users
            .into_iter()
            .map(|(k, v)| (k, UserAccount::from(v)))
            .collect();
        self.workspaces = restored.workspaces;
        self.documents = restored.documents;
        self.room_to_doc = restored.room_to_doc;
        self.invites = restored.invites;
        self.email_config = restored.email_config;

        let mut merged = std::mem::take(&mut self.email_log);
        let mut seen: std::collections::BTreeSet<String> =
            merged.iter().map(|entry| entry.id.clone()).collect();
        for entry in restored.email_log {
            if seen.insert(entry.id.clone()) {
                merged.push(entry);
            }
        }
        merged.sort_by(|a, b| b.dispatched_at.cmp(&a.dispatched_at));
        self.email_log = merged;

        self.security_config = restored.security_config;
        self.collab_config = restored.collab_config;
        self.storage_config = restored.storage_config;
        self.mentions = restored.mentions;
        self.ai_config = restored.ai_config;
        self.ai_audit = restored.ai_audit;
        self.ai_prompt_tokens = restored.ai_prompt_tokens;
        self.ai_completion_tokens = restored.ai_completion_tokens;
        self.ai_tokens_by_provider = restored.ai_tokens_by_provider;
        self.ai_tokens_by_purpose = restored.ai_tokens_by_purpose;
        self.email_groups = restored.email_groups;
        self.notifications = restored.notifications;
        self.organizations = restored.organizations;
        self.support_tickets = restored.support_tickets;
        self.misuse_incidents = restored.misuse_incidents;

        // The administrator performing the restore must not lose their own authority because
        // the archive predates a promotion.
        if let Some(user) = self.users.get_mut(actor_id) {
            user.is_admin = true;
        }
    }

    /// Resolves path to a backup archive by ID.
    #[must_use]
    pub fn backup_path(&self, backup_id: &str) -> Option<PathBuf> {
        let record = self.backups.iter().find(|b| b.id == backup_id)?;
        let path = self.root.join("backups").join(&record.filename);
        if path.exists() { Some(path) } else { None }
    }

    /// Exports the security and activity audit trail formatted as RFC 4180 CSV.
    #[must_use]
    pub fn export_audit_csv(
        &self,
        action_filter: Option<&str>,
        country_filter: Option<&str>,
        search_filter: Option<&str>,
    ) -> String {
        let mut csv = String::from(
            "id,timestamp,actor_id,actor_email,action,target_type,target_id,ip_address,country,proxy,details\n",
        );
        let search = search_filter.map(|s| s.trim().to_ascii_lowercase());
        let act_filter = action_filter.map(|a| a.trim().to_ascii_lowercase());
        let cntry_filter = country_filter.map(|c| c.trim().to_ascii_lowercase());

        for entry in &self.audit_log {
            if let Some(ref a) = act_filter {
                if !a.is_empty() && a != "all" && !entry.action.to_ascii_lowercase().contains(a) {
                    continue;
                }
            }
            if let Some(ref s) = search {
                if !s.is_empty() {
                    let matches = entry.actor_email.to_ascii_lowercase().contains(s)
                        || entry.action.to_ascii_lowercase().contains(s)
                        || entry.details.to_ascii_lowercase().contains(s)
                        || entry.ip_address.as_deref().unwrap_or("").contains(s);
                    if !matches {
                        continue;
                    }
                }
            }
            let ip = entry.ip_address.as_deref().unwrap_or("");
            let origin =
                crate::hub::geo::lookup_country_by_ip(if ip.is_empty() { "127.0.0.1" } else { ip });
            if let Some(ref c) = cntry_filter {
                if !c.is_empty() && c != "all" && !origin.eq_ignore_ascii_case(c) {
                    continue;
                }
            }
            let clean_details = entry.details.replace('"', "\"\"").replace('\n', " ");
            csv.push_str(&format!(
                "\"{}\",{},\"{}\",\"{}\",\"{}\",\"{}\",\"{}\",\"{}\",\"{}\",\"{}\",\"{}\"\n",
                entry.id,
                entry.timestamp,
                entry.actor_id,
                entry.actor_email,
                entry.action,
                entry.target_type,
                entry.target_id,
                ip,
                origin,
                if entry.action.contains("proxy") {
                    "true"
                } else {
                    "false"
                },
                clean_details
            ));
        }
        csv
    }

    /// Dispatches an immediate security alert email and creates an audit entry for the document owner
    /// whenever a collaborator downloads, duplicates/copies, or shares/invites to their document.
    pub fn notify_owner_action(
        &mut self,
        doc_id: &str,
        action: &str, // "downloaded" | "copied" | "shared"
        actor_id: &str,
        actor_ip: Option<&str>,
        details: &str,
    ) -> Result<(), StoreError> {
        let (doc_name, owner_id) = {
            let doc = self
                .documents
                .get(doc_id)
                .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;
            (doc.name.clone(), doc.owner_id.clone())
        };

        // Don't notify the owner if the owner themselves performed the action
        if owner_id == actor_id {
            return Ok(());
        }

        let now = unix_seconds();
        if action == "login_accessed" {
            let is_duplicate = self.notifications.iter().any(|n| {
                n.recipient_user_id == owner_id
                    && n.document_id.as_deref() == Some(doc_id)
                    && n.actor_id == actor_id
                    && n.event_type == "login_accessed"
                    && now.saturating_sub(n.created_at) < 300
            });
            if is_duplicate {
                return Ok(());
            }
        }

        let owner = self
            .users
            .get(&owner_id)
            .cloned()
            .ok_or_else(|| StoreError::NotFound("Document owner not found.".to_string()))?;
        let actor = self.users.get(actor_id).cloned();
        let (actor_name, actor_email) = if let Some(ref a) = actor {
            (a.name.clone(), a.email.clone())
        } else {
            ("Collaborator".to_string(), "collaborator".to_string())
        };

        let notif_title = match action {
            "downloaded" => "Document Downloaded",
            "copied" => "Document Copied",
            "shared" => "Document Shared",
            "share_attempt_blocked" => "Unauthorized Share Attempt Blocked",
            "login_accessed" => "Document Accessed",
            "vpn_blocked" => "VPN Access Blocked",
            _ => "Document Security Alert",
        };

        self.record_in_app_notification(
            &owner_id,
            Some(doc_id),
            Some(&doc_name),
            actor_id,
            &actor_name,
            &actor_email,
            action,
            notif_title,
            &format!("{actor_name} ({actor_email}) {details} for \"{doc_name}\"."),
            actor_ip,
        );

        if action == "share_attempt_blocked" {
            self.record_misuse_incident(
                &actor_email,
                "privilege_escalation_attempt",
                "critical",
                &format!("Unauthorized share attempt for document '{doc_name}': {details}"),
                actor_ip,
                Some(doc_id),
                Some(&doc_name),
            );
        } else if action == "vpn_blocked" {
            self.record_misuse_incident(
                &actor_email,
                "proxy_bypass_attempt",
                "warning",
                &format!("Document access attempted over forbidden VPN/proxy: {details}"),
                actor_ip,
                Some(doc_id),
                Some(&doc_name),
            );
        }

        let (subj, body_html) = crate::hub::email::render_owner_security_alert_email(
            &owner.name,
            &doc_name,
            action,
            &actor_name,
            &actor_email,
            actor_ip,
            details,
        );

        let delivery_status = match crate::hub::email::dispatch_email(
            &self.email_config,
            &owner.email,
            &subj,
            &body_html,
        ) {
            Ok(s) => s,
            Err(e) => format!("failed: {e}"),
        };

        self.record_dispatched_email(&owner.email, &subj, &body_html, &delivery_status, None);

        let actor_email = actor
            .map(|a| a.email)
            .unwrap_or_else(|| "collaborator".to_string());
        self.record_audit(
            actor_id,
            &actor_email,
            &format!("owner_alert_{action}"),
            "document",
            doc_id,
            &format!(
                "Notified owner {} regarding document {action}: {details}",
                owner.email
            ),
            actor_ip,
        );

        Ok(())
    }

    /// Duplicates a document creating an independent copy owned by `actor_id`.
    /// If the source document has `notify_on_copy` enabled and actor is not the owner,
    /// an instant notification email and audit entry are dispatched to the original owner.
    pub fn duplicate_document(
        &mut self,
        actor_id: &str,
        source_doc_id: &str,
        new_name: Option<&str>,
        actor_ip: Option<&str>,
    ) -> Result<DocumentRecord, StoreError> {
        let (source_doc, _source_role) = {
            let doc = self
                .documents
                .get(source_doc_id)
                .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?;
            let role = self
                .resolve_document_role(doc, Some(actor_id))
                .ok_or_else(|| {
                    StoreError::Forbidden("You do not have access to this document.".to_string())
                })?;
            (doc.clone(), role)
        };

        let copy_title = match new_name {
            Some(n) if !n.trim().is_empty() => n.trim().to_string(),
            _ => format!("Copy of {}", source_doc.name),
        };

        // Notify owner if enabled and actor != owner
        if source_doc.security.notify_on_copy && source_doc.owner_id != actor_id {
            let _ = self.notify_owner_action(
                source_doc_id,
                "copied",
                actor_id,
                actor_ip,
                &format!("Created duplicate copy titled '{copy_title}'"),
            );
        }

        // Create new document for actor_id
        let new_doc = self.create_document(actor_id, &copy_title, None, None, &[])?;

        // If source room has snapshot files, copy latest snapshot to new room
        let source_path = self.snapshot_path(&source_doc.room_id, source_doc.latest_revision);
        if source_path.exists() {
            let new_path = self.snapshot_path(&new_doc.room_id, 0);
            if let Ok(bytes) = std::fs::read(&source_path) {
                let _ = std::fs::write(&new_path, bytes);
            }
        }

        let actor_email = self
            .users
            .get(actor_id)
            .map(|u| u.email.clone())
            .unwrap_or_default();
        self.record_audit(
            actor_id,
            &actor_email,
            "document_copy",
            "document",
            &new_doc.id,
            &format!(
                "Duplicated document '{}' ({source_doc_id}) into '{}' ({})",
                source_doc.name, new_doc.name, new_doc.id
            ),
            actor_ip,
        );

        Ok(new_doc)
    }

    /// Records document export/download and alerts the original owner if `notify_on_download` is active.
    pub fn record_document_download(
        &mut self,
        actor_id: &str,
        doc_id: &str,
        format: &str,
        actor_ip: Option<&str>,
    ) -> Result<(), StoreError> {
        if let Some(user) = self.users.get(actor_id) {
            if user.status == "quarantined" {
                return Err(StoreError::Forbidden(
                    "Account is currently quarantined by enterprise security policy. Document downloads are restricted.".to_string(),
                ));
            }
        }

        let doc = self
            .documents
            .get(doc_id)
            .ok_or_else(|| StoreError::NotFound("Document not found.".to_string()))?
            .clone();
        let _role = self
            .resolve_document_role(&doc, Some(actor_id))
            .ok_or_else(|| {
                StoreError::Forbidden(
                    "You do not have access to download this document.".to_string(),
                )
            })?;

        if doc.security.notify_on_download && doc.owner_id != actor_id {
            let _ = self.notify_owner_action(
                doc_id,
                "downloaded",
                actor_id,
                actor_ip,
                &format!("Exported / downloaded document in format '{format}'"),
            );
        }

        let actor_email = self
            .users
            .get(actor_id)
            .map(|u| u.email.clone())
            .unwrap_or_default();

        // Rapid bulk export anomaly detector: flag if actor downloaded 5+ documents within 60 seconds
        let now = unix_seconds();
        let one_minute_ago = now.saturating_sub(60);
        let recent_downloads = self
            .audit_log
            .iter()
            .filter(|a| {
                a.actor_id == actor_id
                    && a.action == "document_download"
                    && a.timestamp >= one_minute_ago
            })
            .count();
        if recent_downloads >= 4 {
            self.record_misuse_incident(
                &actor_email,
                "rapid_bulk_export",
                "high",
                &format!("User downloaded/exported {} documents within 60 seconds (rapid bulk exfiltration anomaly)", recent_downloads + 1),
                actor_ip,
                Some(doc_id),
                Some(&doc.name),
            );
        }
        self.record_audit(
            actor_id,
            &actor_email,
            "document_download",
            "document",
            doc_id,
            &format!("Downloaded document '{}' as {format}", doc.name),
            actor_ip,
        );

        Ok(())
    }

    /// Creates a new email distribution list / group.
    fn normalize_unique_emails(emails: Vec<String>) -> Vec<String> {
        let mut clean_emails = Vec::with_capacity(emails.len());
        let mut seen = HashSet::with_capacity(emails.len());
        for email in emails {
            let em = email.trim().to_ascii_lowercase();
            if !em.is_empty() && em.contains('@') && seen.insert(em.clone()) {
                clean_emails.push(em);
            }
        }
        clean_emails
    }

    pub fn create_email_group(
        &mut self,
        owner_id: &str,
        name: &str,
        description: &str,
        emails: Vec<String>,
    ) -> Result<EmailGroup, StoreError> {
        let trimmed_name = name.trim();
        if trimmed_name.is_empty() {
            return Err(StoreError::BadRequest(
                "Group name cannot be empty.".to_string(),
            ));
        }
        let now = unix_seconds();
        let id = generate_id("egrp");
        let clean_emails = Self::normalize_unique_emails(emails);
        let desc_opt = if description.trim().is_empty() {
            None
        } else {
            Some(description.trim().to_string())
        };
        let group = EmailGroup {
            id: id.clone(),
            owner_id: owner_id.to_string(),
            name: trimmed_name.to_string(),
            description: desc_opt,
            emails: clean_emails,
            created_at: now,
            updated_at: now,
        };
        self.email_groups.insert(id, group.clone());
        self.save_state()?;
        Ok(group)
    }

    /// Lists email groups owned by `user_id` (or all groups if the user is an admin).
    #[must_use]
    pub fn list_email_groups(&self, user_id: &str) -> Vec<EmailGroup> {
        let is_admin = self.users.get(user_id).is_some_and(|u| u.is_admin);
        let mut groups: Vec<EmailGroup> = self
            .email_groups
            .values()
            .filter(|g| is_admin || g.owner_id == user_id)
            .cloned()
            .collect();
        groups.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        groups
    }

    /// Retrieves an email group by ID.
    #[must_use]
    pub fn get_email_group(&self, group_id: &str) -> Option<&EmailGroup> {
        self.email_groups.get(group_id)
    }

    /// Updates an existing email group.
    pub fn update_email_group(
        &mut self,
        user_id: &str,
        group_id: &str,
        name: Option<&str>,
        description: Option<&str>,
        emails: Option<Vec<String>>,
    ) -> Result<EmailGroup, StoreError> {
        let is_admin = self.users.get(user_id).is_some_and(|u| u.is_admin);
        let group = self
            .email_groups
            .get_mut(group_id)
            .ok_or_else(|| StoreError::NotFound("Email group not found.".to_string()))?;
        if !is_admin && group.owner_id != user_id {
            return Err(StoreError::Forbidden(
                "Only the group owner or an admin may modify this email group.".to_string(),
            ));
        }
        if let Some(n) = name {
            let trimmed = n.trim();
            if trimmed.is_empty() {
                return Err(StoreError::BadRequest(
                    "Group name cannot be empty.".to_string(),
                ));
            }
            group.name = trimmed.to_string();
        }
        if let Some(d) = description {
            group.description = if d.trim().is_empty() {
                None
            } else {
                Some(d.trim().to_string())
            };
        }
        if let Some(ems) = emails {
            group.emails = Self::normalize_unique_emails(ems);
        }
        group.updated_at = unix_seconds();
        let updated = group.clone();
        self.save_state()?;
        Ok(updated)
    }

    /// Deletes an email group.
    pub fn delete_email_group(&mut self, user_id: &str, group_id: &str) -> Result<(), StoreError> {
        let is_admin = self.users.get(user_id).is_some_and(|u| u.is_admin);
        let group = self
            .email_groups
            .get(group_id)
            .ok_or_else(|| StoreError::NotFound("Email group not found.".to_string()))?;
        if !is_admin && group.owner_id != user_id {
            return Err(StoreError::Forbidden(
                "Only the group owner or an admin may delete this email group.".to_string(),
            ));
        }
        self.email_groups.remove(group_id);
        self.save_state()?;
        Ok(())
    }

    // =========================================================================
    // Multi-tenant Organization Onboarding, Support, Usage Telemetry & Misuse
    // =========================================================================

    /// Onboards an organization into the sovereign platform.
    pub fn onboard_organization(
        &mut self,
        actor_id: &str,
        name: &str,
        domain: &str,
        tier: &str,
        support_tier: &str,
        contact_name: &str,
        contact_email: &str,
        contact_phone: Option<&str>,
        custom_quotas: Option<OrgQuotas>,
    ) -> Result<Organization, StoreError> {
        let is_admin = self.users.get(actor_id).is_some_and(|u| u.is_admin);

        let name = name.trim();
        if name.is_empty() || name.len() > 120 {
            return Err(StoreError::BadRequest(
                "Organization name must be between 1 and 120 characters.".to_string(),
            ));
        }

        let domain = domain.trim().to_ascii_lowercase();
        if domain.is_empty() || !domain.contains('.') {
            return Err(StoreError::BadRequest(
                "Please provide a valid organization internet domain (e.g. finance.go.ug)."
                    .to_string(),
            ));
        }

        if self
            .organizations
            .values()
            .any(|o| o.domain.eq_ignore_ascii_case(&domain))
        {
            return Err(StoreError::BadRequest(format!(
                "An organization for domain '{domain}' is already onboarded."
            )));
        }

        let contact_email = contact_email.trim().to_ascii_lowercase();
        if contact_email.is_empty() || !contact_email.contains('@') {
            return Err(StoreError::BadRequest(
                "Please provide a valid official contact email.".to_string(),
            ));
        }

        let default_quotas = match tier {
            "government" => OrgQuotas {
                max_documents: 100_000,
                max_storage_bytes: 2_199_023_255_552, // 2 TB
                max_ai_tokens: 250_000_000,
                max_members: 2_500,
                max_daily_exports: 10_000,
            },
            "sovereign_enterprise" => OrgQuotas {
                max_documents: 50_000,
                max_storage_bytes: 1_099_511_627_776, // 1 TB
                max_ai_tokens: 100_000_000,
                max_members: 1_000,
                max_daily_exports: 5_000,
            },
            "corporate" => OrgQuotas {
                max_documents: 20_000,
                max_storage_bytes: 268_435_456_000, // 250 GB
                max_ai_tokens: 50_000_000,
                max_members: 250,
                max_daily_exports: 1_000,
            },
            "education" => OrgQuotas {
                max_documents: 15_000,
                max_storage_bytes: 161_061_273_600, // 150 GB
                max_ai_tokens: 30_000_000,
                max_members: 500,
                max_daily_exports: 800,
            },
            _ => OrgQuotas {
                max_documents: 2_000,
                max_storage_bytes: 21_474_836_480, // 20 GB
                max_ai_tokens: 5_000_000,
                max_members: 30,
                max_daily_exports: 100,
            },
        };

        let quotas = if is_admin {
            custom_quotas.unwrap_or(default_quotas)
        } else {
            custom_quotas.unwrap_or(default_quotas)
        };

        let org_id = generate_id("org");
        let now = unix_seconds();
        let org = Organization {
            id: org_id.clone(),
            name: name.to_string(),
            domain: domain.clone(),
            tier: tier.to_string(),
            support_tier: support_tier.to_string(),
            contact_name: contact_name.trim().to_string(),
            contact_email,
            contact_phone: contact_phone.map(|p| p.trim().to_string()),
            created_at: now,
            updated_at: now,
            status: "active".to_string(),
            quotas,
        };

        self.organizations.insert(org_id.clone(), org.clone());

        if !self
            .security_config
            .allowed_domains
            .iter()
            .any(|d| d.eq_ignore_ascii_case(&domain))
        {
            self.security_config.allowed_domains.push(domain);
        }

        let actor_email = self
            .users
            .get(actor_id)
            .map(|u| u.email.clone())
            .unwrap_or_default();
        self.record_audit(
            actor_id,
            &actor_email,
            "organization_onboard",
            "organization",
            &org_id,
            &format!(
                "Onboarded organization '{}' (Tier: {}, Support: {})",
                org.name, org.tier, org.support_tier
            ),
            None,
        );

        self.save_state()?;
        Ok(org)
    }

    /// Lists all organizations visible to `user_id`.
    pub fn list_organizations(
        &self,
        user_id: &str,
    ) -> Result<Vec<(Organization, OrgUsageTelemetry)>, StoreError> {
        let is_admin = self.users.get(user_id).is_some_and(|u| u.is_admin);
        let user_email = self
            .users
            .get(user_id)
            .map(|u| u.email.clone())
            .unwrap_or_default();
        let user_domain = user_email
            .rsplit('@')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();

        let mut list = Vec::new();
        for org in self.organizations.values() {
            if is_admin || org.domain.eq_ignore_ascii_case(&user_domain) {
                let usage = self.calculate_org_usage(&org.id);
                list.push((org.clone(), usage));
            }
        }
        list.sort_by(|a, b| b.0.created_at.cmp(&a.0.created_at));
        Ok(list)
    }

    /// Retrieves an organization by ID with its live usage telemetry.
    pub fn get_organization(
        &self,
        user_id: &str,
        org_id: &str,
    ) -> Result<(Organization, OrgUsageTelemetry), StoreError> {
        let is_admin = self.users.get(user_id).is_some_and(|u| u.is_admin);
        let user_email = self
            .users
            .get(user_id)
            .map(|u| u.email.clone())
            .unwrap_or_default();
        let user_domain = user_email
            .rsplit('@')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();

        let org = self
            .organizations
            .get(org_id)
            .ok_or_else(|| StoreError::NotFound("Organization not found.".to_string()))?;

        if !is_admin && !org.domain.eq_ignore_ascii_case(&user_domain) {
            return Err(StoreError::Forbidden(
                "You do not have access to this organization.".to_string(),
            ));
        }

        let usage = self.calculate_org_usage(org_id);
        Ok((org.clone(), usage))
    }

    /// Updates quotas allocated to an organization.
    pub fn update_org_quotas(
        &mut self,
        actor_id: &str,
        org_id: &str,
        quotas: OrgQuotas,
    ) -> Result<Organization, StoreError> {
        let is_admin = self.users.get(actor_id).is_some_and(|u| u.is_admin);
        if !is_admin {
            return Err(StoreError::Forbidden(
                "Only enterprise administrators may update organization quotas.".to_string(),
            ));
        }

        let org = self
            .organizations
            .get_mut(org_id)
            .ok_or_else(|| StoreError::NotFound("Organization not found.".to_string()))?;

        org.quotas = quotas;
        org.updated_at = unix_seconds();
        let updated = org.clone();

        let actor_email = self
            .users
            .get(actor_id)
            .map(|u| u.email.clone())
            .unwrap_or_default();
        self.record_audit(
            actor_id,
            &actor_email,
            "organization_quotas_updated",
            "organization",
            org_id,
            &format!("Updated quotas for organization '{}'", updated.name),
            None,
        );

        self.save_state()?;
        Ok(updated)
    }

    /// Calculates real-time usage telemetry for an organization.
    pub fn calculate_org_usage(&self, org_id: &str) -> OrgUsageTelemetry {
        let Some(org) = self.organizations.get(org_id) else {
            return OrgUsageTelemetry::default();
        };

        let org_domain = org.domain.to_ascii_lowercase();

        let org_users: Vec<&UserAccount> = self
            .users
            .values()
            .filter(|u| {
                let domain = u
                    .email
                    .rsplit('@')
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                domain == org_domain
            })
            .collect();

        let member_count = org_users.len() as u64;
        let ai_tokens: u64 = org_users.iter().map(|u| u.usage.ai_tokens).sum();
        let mut org_user_ids: HashSet<&str> = HashSet::with_capacity(org_users.len());
        let mut org_user_emails: HashSet<&str> = HashSet::with_capacity(org_users.len());
        for u in &org_users {
            org_user_ids.insert(u.id.as_str());
            org_user_emails.insert(u.email.as_str());
        }

        let org_docs: Vec<&DocumentRecord> = self
            .documents
            .values()
            .filter(|d| org_user_ids.contains(d.owner_id.as_str()))
            .collect();

        let document_count = org_docs.len() as u64;

        let mut storage_bytes: u64 = org_users.iter().map(|u| u.usage.storage_bytes).sum();
        for doc in &org_docs {
            let journal_path = self.room_journal_path(&doc.room_id);
            if let Ok(meta) = std::fs::metadata(journal_path) {
                storage_bytes = storage_bytes.saturating_add(meta.len());
            }
        }

        let now = unix_seconds();
        let one_day_ago = now.saturating_sub(86400);
        let exports_today = self
            .audit_log
            .iter()
            .filter(|a| {
                a.timestamp >= one_day_ago
                    && a.action == "document_download"
                    && org_user_ids.contains(a.actor_id.as_str())
            })
            .count() as u64;

        let flagged_incidents = self
            .misuse_incidents
            .iter()
            .filter(|m| {
                (m.org_id.as_deref() == Some(org_id)
                    || org_user_emails.contains(m.actor_email.as_str()))
                    && m.status == "flagged"
            })
            .count() as u64;

        let open_support_tickets = self
            .support_tickets
            .iter()
            .filter(|t| t.org_id == org_id && t.status != "resolved")
            .count() as u64;

        OrgUsageTelemetry {
            document_count,
            storage_bytes,
            ai_tokens,
            member_count,
            exports_today,
            flagged_incidents,
            open_support_tickets,
        }
    }

    /// Submits a new support ticket / assistance request.
    pub fn create_support_ticket(
        &mut self,
        user_id: &str,
        org_id: &str,
        subject: &str,
        category: &str,
        priority: &str,
        description: &str,
    ) -> Result<SupportTicket, StoreError> {
        let user = self
            .users
            .get(user_id)
            .cloned()
            .ok_or_else(|| StoreError::NotFound("User not found.".to_string()))?;

        let org = self
            .organizations
            .get(org_id)
            .cloned()
            .ok_or_else(|| StoreError::NotFound("Organization not found.".to_string()))?;

        let subject = subject.trim();
        if subject.is_empty() || subject.len() > 180 {
            return Err(StoreError::BadRequest(
                "Subject must be between 1 and 180 characters.".to_string(),
            ));
        }

        let description = description.trim();
        if description.is_empty() || description.len() > 4000 {
            return Err(StoreError::BadRequest(
                "Description must be between 1 and 4000 characters.".to_string(),
            ));
        }

        let priority = match priority.trim().to_ascii_lowercase().as_str() {
            "critical" | "high" | "medium" | "low" => priority.trim().to_ascii_lowercase(),
            _ => "medium".to_string(),
        };

        let category = match category.trim().to_ascii_lowercase().as_str() {
            "migration" | "disaster_recovery" | "security_dlp" | "performance"
            | "quota_increase" | "general" => category.trim().to_ascii_lowercase(),
            _ => "general".to_string(),
        };

        let ticket_id = generate_id("tkt");
        let now = unix_seconds();
        let ticket = SupportTicket {
            id: ticket_id.clone(),
            org_id: org.id.clone(),
            org_name: org.name.clone(),
            user_id: user.id.clone(),
            user_email: user.email.clone(),
            user_name: user.name.clone(),
            subject: subject.to_string(),
            category,
            priority: priority.clone(),
            description: description.to_string(),
            status: "open".to_string(),
            resolution_notes: None,
            created_at: now,
            updated_at: now,
        };

        self.support_tickets.push(ticket.clone());

        let admin_ids: Vec<String> = self
            .users
            .values()
            .filter(|u| u.is_admin)
            .map(|u| u.id.clone())
            .collect();
        for adm_id in admin_ids {
            let _ = self.record_in_app_notification(
                &adm_id,
                None,
                None,
                &user.id,
                &user.name,
                &user.email,
                "support_ticket_created",
                &format!("New {priority} Support Ticket: {subject}"),
                &format!(
                    "Organization '{}' submitted assistance request for category '{}'.",
                    org.name, ticket.category
                ),
                None,
            );
        }

        self.record_audit(
            user_id,
            &user.email,
            "support_ticket_created",
            "support_ticket",
            &ticket_id,
            &format!("Opened ticket: '{subject}' ({priority})"),
            None,
        );

        self.save_state()?;
        Ok(ticket)
    }

    /// Lists support tickets visible to `user_id`.
    pub fn list_support_tickets(
        &self,
        user_id: &str,
        org_id: Option<&str>,
    ) -> Result<Vec<SupportTicket>, StoreError> {
        let is_admin = self.users.get(user_id).is_some_and(|u| u.is_admin);
        let user_email = self
            .users
            .get(user_id)
            .map(|u| u.email.clone())
            .unwrap_or_default();
        let user_domain = user_email
            .rsplit('@')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();

        let mut list: Vec<SupportTicket> = self
            .support_tickets
            .iter()
            .filter(|t| {
                if let Some(target_org) = org_id {
                    if t.org_id != target_org {
                        return false;
                    }
                }
                if is_admin {
                    return true;
                }
                if let Some(org) = self.organizations.get(&t.org_id) {
                    if org.domain.eq_ignore_ascii_case(&user_domain) {
                        return true;
                    }
                }
                t.user_id == user_id
            })
            .cloned()
            .collect();

        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(list)
    }

    /// Resolves or updates a support ticket.
    pub fn resolve_support_ticket(
        &mut self,
        actor_id: &str,
        ticket_id: &str,
        status: &str,
        resolution_notes: Option<&str>,
    ) -> Result<SupportTicket, StoreError> {
        let is_admin = self.users.get(actor_id).is_some_and(|u| u.is_admin);
        if !is_admin {
            return Err(StoreError::Forbidden(
                "Only enterprise support administrators may resolve support tickets.".to_string(),
            ));
        }

        let ticket = self
            .support_tickets
            .iter_mut()
            .find(|t| t.id == ticket_id)
            .ok_or_else(|| StoreError::NotFound("Support ticket not found.".to_string()))?;

        ticket.status = status.to_string();
        ticket.resolution_notes = resolution_notes.map(|n| n.trim().to_string());
        ticket.updated_at = unix_seconds();
        let updated = ticket.clone();

        let _ = self.record_in_app_notification(
            &updated.user_id,
            None,
            None,
            actor_id,
            "Enterprise Support",
            "support@ugadocs.ug",
            "support_ticket_resolved",
            &format!("Support Ticket {}: {}", updated.status, updated.subject),
            resolution_notes
                .unwrap_or("Your support request has been updated by an enterprise engineer."),
            None,
        );

        let actor_email = self
            .users
            .get(actor_id)
            .map(|u| u.email.clone())
            .unwrap_or_default();
        self.record_audit(
            actor_id,
            &actor_email,
            "support_ticket_resolved",
            "support_ticket",
            ticket_id,
            &format!("Support ticket status set to '{}'", updated.status),
            None,
        );

        self.save_state()?;
        Ok(updated)
    }

    /// Records a security misuse incident or usage anomaly.
    pub fn record_misuse_incident(
        &mut self,
        actor_email: &str,
        incident_type: &str,
        severity: &str,
        details: &str,
        ip_address: Option<&str>,
        document_id: Option<&str>,
        document_title: Option<&str>,
    ) -> MisuseIncident {
        let user = self.user_by_email(actor_email).cloned();
        let actor_id = user.as_ref().map(|u| u.id.clone());
        let domain = actor_email
            .rsplit('@')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let org_id = self
            .organizations
            .values()
            .find(|o| o.domain.eq_ignore_ascii_case(&domain))
            .map(|o| o.id.clone());

        let incident = MisuseIncident {
            id: generate_id("mis"),
            org_id,
            actor_id,
            actor_email: actor_email.to_string(),
            incident_type: incident_type.to_string(),
            severity: severity.to_string(),
            details: details.to_string(),
            ip_address: ip_address.map(str::to_string),
            document_id: document_id.map(str::to_string),
            document_title: document_title.map(str::to_string),
            status: "flagged".to_string(),
            action_taken: None,
            created_at: unix_seconds(),
        };

        self.misuse_incidents.push(incident.clone());

        let admin_ids: Vec<String> = self
            .users
            .values()
            .filter(|u| u.is_admin)
            .map(|u| u.id.clone())
            .collect();
        for adm_id in admin_ids {
            let _ = self.record_in_app_notification(
                &adm_id,
                document_id,
                document_title,
                "system",
                "Sovereign Security Guard",
                "security@ugadocs.ug",
                "misuse_incident_flagged",
                &format!("Security Anomaly Flagged: [{severity}] {incident_type}"),
                &format!("User {actor_email} triggered misuse alert: {details}"),
                ip_address,
            );
        }

        let _ = self.save_state();
        incident
    }

    /// Lists recorded misuse incidents (admins only).
    pub fn list_misuse_incidents(&self, user_id: &str) -> Result<Vec<MisuseIncident>, StoreError> {
        let is_admin = self.users.get(user_id).is_some_and(|u| u.is_admin);
        if !is_admin {
            return Err(StoreError::Forbidden(
                "Only enterprise security administrators may inspect misuse incidents.".to_string(),
            ));
        }
        let mut list = self.misuse_incidents.clone();
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(list)
    }

    /// Applies mitigation or administrative action to a misuse incident.
    pub fn take_misuse_action(
        &mut self,
        actor_id: &str,
        incident_id: &str,
        action: &str,
        notes: Option<&str>,
    ) -> Result<MisuseIncident, StoreError> {
        let is_admin = self.users.get(actor_id).is_some_and(|u| u.is_admin);
        if !is_admin {
            return Err(StoreError::Forbidden(
                "Only enterprise security administrators may act on misuse incidents.".to_string(),
            ));
        }

        let incident = self
            .misuse_incidents
            .iter_mut()
            .find(|m| m.id == incident_id)
            .ok_or_else(|| StoreError::NotFound("Misuse incident not found.".to_string()))?;

        match action {
            "quarantine" => {
                incident.status = "quarantined".to_string();
                incident.action_taken = Some(format!(
                    "Actor quarantined. Notes: {}",
                    notes.unwrap_or("None")
                ));
                if let Some(ref aid) = incident.actor_id {
                    if let Some(user) = self.users.get_mut(aid) {
                        user.status = "quarantined".to_string();
                    }
                }
            }
            "dismiss" => {
                incident.status = "dismissed".to_string();
                incident.action_taken = Some(format!(
                    "Incident dismissed as benign. Notes: {}",
                    notes.unwrap_or("None")
                ));
            }
            "resolve" | "mitigate" => {
                incident.status = "mitigated".to_string();
                incident.action_taken = Some(format!(
                    "Incident mitigated. Notes: {}",
                    notes.unwrap_or("None")
                ));
            }
            _ => {
                return Err(StoreError::BadRequest(
                    "Invalid action. Expected 'quarantine', 'dismiss', or 'resolve'.".to_string(),
                ));
            }
        }

        let updated = incident.clone();
        let actor_email = self
            .users
            .get(actor_id)
            .map(|u| u.email.clone())
            .unwrap_or_default();
        self.record_audit(
            actor_id,
            &actor_email,
            "misuse_action_taken",
            "misuse_incident",
            incident_id,
            &format!(
                "Action '{}' applied to incident for actor {}",
                action, updated.actor_email
            ),
            None,
        );

        self.save_state()?;
        Ok(updated)
    }
}

/// Restores the live directories that were moved aside during a failed swap.
fn rollback_directories(moved: &[(PathBuf, PathBuf)]) {
    for (live, old) in moved.iter().rev() {
        let _ = std::fs::remove_dir_all(live);
        if old.exists() {
            let _ = std::fs::rename(old, live);
        }
    }
}

/// Removes the temporary archive and staging tree used by a restore.
fn cleanup_restore_paths(archive: &Path, staging: &Path, _moved: &[(PathBuf, PathBuf)]) {
    let _ = std::fs::remove_file(archive);
    let _ = std::fs::remove_dir_all(staging);
}

/// Total bytes of regular files under `dir`, ignoring unreadable entries.
///
/// Dashboard storage cards are derived from the same directories the store writes, not from
/// estimates: snapshots, versions and backup archives each report what is actually on disk.
fn dir_size(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            total = total.saturating_add(dir_size(&entry.path()));
        } else if file_type.is_file() {
            if let Ok(metadata) = entry.metadata() {
                total = total.saturating_add(metadata.len());
            }
        }
    }
    total
}

/// Determines if a target identifier is a local network IP address, subnet, or LAN host.
#[must_use]
pub fn is_ip_or_lan_target(s: &str) -> bool {
    let clean = s
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://");
    let host = clean
        .split(':')
        .next()
        .unwrap_or(clean)
        .split('/')
        .next()
        .unwrap_or(clean);
    if host.is_empty() {
        return false;
    }
    host.parse::<std::net::IpAddr>().is_ok()
        || host.eq_ignore_ascii_case("localhost")
        || host.ends_with(".local")
        || host.ends_with(".lan")
}
