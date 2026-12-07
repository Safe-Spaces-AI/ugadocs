// SPDX-License-Identifier: Apache-2.0

//! Self-hosted OpenDoc Hub (`184`): accounts, workspaces, RBAC, storage/AI quotas, multi-room
//! WebSocket relay multiplexing, and AI provider proxy.

pub mod ai;
pub mod auth_tokens;
pub mod backup;
pub mod crypto;
pub mod email;
pub mod geo;
pub mod http;
pub mod object_store;
pub mod rooms;
pub mod store;
pub mod ui;

pub use http::HubServer;
pub use rooms::{RoomHandle, RoomRegistry};
pub use store::{
    AccountQuotas, AccountUsage, AiAuditRecord, AiServerConfig, AuthorSummary, DocumentRecord,
    HubStore, MentionNotice, RoomChatMessage, Session, StoreError, UserAccount, VersionRecord,
    Workspace, WorkspaceMember,
};

#[cfg(test)]
mod tests;
