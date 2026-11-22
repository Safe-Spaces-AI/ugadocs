// SPDX-License-Identifier: Apache-2.0

//! Self-hosted OpenDoc Hub binary (`opendoc-hub`).
//!
//! ```text
//! opendoc-hub serve <data-dir> <listen-addr> [webapp-dir]
//! ```
//!
//! Runs the complete self-hosted OpenDoc Hub on a single port:
//! - Account registration, authentication, workspaces, role-based sharing (`viewer`, `commenter`,
//!   `suggester`, `editor`, `owner`), and storage/AI usage quotas;
//! - Multi-room real-time WebSocket relay (`/ws/rooms/<room_id>`) backed by durable append-only
//!   room journals and Ed25519 JWT room grants;
//! - Server-side AI provider proxy (`/api/ai/completions`) supporting built-in offline assistant,
//!   OpenAI-compatible, Ollama, Gemini, and Anthropic endpoints;
//! - Self-hosted Hub dashboard (`/` and `/hub`) and static editor assets (`[webapp-dir]`).

#![allow(clippy::print_stdout, clippy::print_stderr)]

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use opendoc_relay::HubServer;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let usage = "usage: opendoc-hub serve <data-dir> <listen-addr> [webapp-dir]";

    let (data_dir, listen_addr, webapp_dir) = match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        [] | ["serve"] => {
            let data_dir = std::env::var("UGADOCS_DATA_DIR")
                .or_else(|_| std::env::var("OPENDOC_DATA_DIR"))
                .map(PathBuf::from)
                .unwrap_or_else(|_| PathBuf::from("hub-data"));
            let port = std::env::var("UGADOCS_PORT")
                .or_else(|_| std::env::var("PORT"))
                .unwrap_or_else(|_| "8787".to_string());
            let listen_addr = std::env::var("UGADOCS_LISTEN_ADDR")
                .unwrap_or_else(|_| format!("0.0.0.0:{port}"));
            let webapp_dir = std::env::var("UGADOCS_WEBAPP_DIR")
                .ok()
                .map(PathBuf::from)
                .or_else(default_webapp_dir);
            (data_dir, listen_addr, webapp_dir)
        }
        ["serve", data_dir, addr] => (
            PathBuf::from(data_dir),
            (*addr).to_owned(),
            default_webapp_dir(),
        ),
        ["serve", data_dir, addr, webapp] => (
            PathBuf::from(data_dir),
            (*addr).to_owned(),
            Some(PathBuf::from(webapp)),
        ),
        _ => {
            eprintln!("{usage}");
            return ExitCode::from(2);
        }
    };

    let server = match HubServer::open(&data_dir, webapp_dir) {
        Ok(s) => s,
        Err(err) => {
            eprintln!("opendoc-hub: {err}");
            return ExitCode::FAILURE;
        }
    };

    let listener = match TcpListener::bind(&listen_addr) {
        Ok(l) => l,
        Err(err) => {
            eprintln!("opendoc-hub: failed to bind {listen_addr}: {err}");
            return ExitCode::FAILURE;
        }
    };

    if let Ok(bound) = listener.local_addr() {
        println!(
            "opendoc-hub serving on http://{bound} (rooms: ws://{bound}/ws/rooms/<room_id>, data: {})",
            data_dir.display()
        );
    }

    if let Err(err) = server.accept_loop(&listener) {
        eprintln!("opendoc-hub: listener error: {err}");
        return ExitCode::FAILURE;
    }

    ExitCode::SUCCESS
}

fn default_webapp_dir() -> Option<PathBuf> {
    let candidate = Path::new("webapp");
    if candidate.is_dir() {
        Some(candidate.to_path_buf())
    } else {
        None
    }
}
