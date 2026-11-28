// SPDX-License-Identifier: Apache-2.0

//! Multi-room registry and WebSocket upgrade bridge for `opendoc-hub`.
//!
//! Each collaborative room (`room_id`) is backed by an append-only durable journal at
//! `<data_dir>/rooms/<room_id>.journal` and a live [`Relay`] instance configured with
//! [`Access::Granted`] using the Hub's Ed25519 [`JwtVerifier`].

use std::collections::BTreeMap;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use crate::access::{Access, JwtVerifier};
use crate::journal::JournalError;
use crate::relay::Relay;
use crate::room::{Room, RoomError};
use crate::serve::{Notice, Shared, participant_after_handshake};
use crate::websocket;

/// One active room managed by [`RoomRegistry`].
#[derive(Debug)]
pub struct RoomHandle {
    /// The room's shared [`Relay`] instance.
    pub relay: Arc<Shared>,
    /// Number of currently connected WebSocket sockets in this room.
    pub active_connections: AtomicUsize,
}

/// Thread-safe registry of on-demand collaborative rooms.
#[derive(Debug)]
pub struct RoomRegistry {
    rooms_dir: PathBuf,
    public_key: [u8; 32],
    rooms: Mutex<BTreeMap<String, Arc<RoomHandle>>>,
}

impl RoomRegistry {
    /// Creates a new [`RoomRegistry`] storing journals in `rooms_dir` and verifying room grants
    /// with `public_key`.
    ///
    /// # Errors
    ///
    /// Returns an error if `rooms_dir` cannot be created.
    pub fn new(rooms_dir: &Path, public_key: [u8; 32]) -> Result<Self, String> {
        std::fs::create_dir_all(rooms_dir)
            .map_err(|e| format!("failed to create rooms directory: {e}"))?;
        Ok(Self {
            rooms_dir: rooms_dir.to_path_buf(),
            public_key,
            rooms: Mutex::new(BTreeMap::new()),
        })
    }

    /// Validates that `room_id` is safe for use as a journal filename stem.
    fn validate_room_id(room_id: &str) -> Result<(), String> {
        if room_id.is_empty() || room_id.len() > 128 {
            return Err("invalid room_id length".to_owned());
        }
        if !room_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err("room_id must contain only ASCII alphanumeric, '-', or '_'".to_owned());
        }
        Ok(())
    }

    /// Opens or creates the [`RoomHandle`] for `room_id`.
    ///
    /// # Errors
    ///
    /// Returns an error if `room_id` is invalid or its journal cannot be opened.
    pub fn get_or_open(&self, room_id: &str) -> Result<Arc<RoomHandle>, String> {
        Self::validate_room_id(room_id)?;
        let mut guard = self
            .rooms
            .lock()
            .map_err(|_| "room registry lock poisoned".to_owned())?;
        if let Some(existing) = guard.get(room_id) {
            return Ok(Arc::clone(existing));
        }
        let journal_path = self.rooms_dir.join(format!("{room_id}.journal"));
        let room = match Room::open(&journal_path) {
            Ok((room, _recovered)) => room,
            Err(RoomError::Journal(JournalError::Io(ref io_err)))
                if io_err.kind() == std::io::ErrorKind::NotFound =>
            {
                Room::create(&journal_path)
                    .map_err(|e| format!("failed to create room journal: {e}"))?
            }
            Err(err) => return Err(format!("failed to open room journal: {err}")),
        };
        let verifier = JwtVerifier::new(&self.public_key, room_id)
            .map_err(|e| format!("invalid hub Ed25519 verifying key: {e:?}"))?;
        let relay = Relay::new(room, Access::Granted(Box::new(verifier)));
        let handle = Arc::new(RoomHandle {
            relay: Arc::new(Mutex::new(relay)),
            active_connections: AtomicUsize::new(0),
        });
        guard.insert(room_id.to_owned(), Arc::clone(&handle));
        Ok(handle)
    }

    /// Drops every cached room, closing its journal handle.
    ///
    /// A restore replaces the journal directory, and Windows refuses to rename a directory while
    /// a journal file is open. Rooms reopen lazily on the next request, so closing them here is
    /// safe and is the difference between a restore that works and one that returns `os error 5`.
    pub fn close_all(&self) {
        if let Ok(mut rooms) = self.rooms.lock() {
            rooms.clear();
        }
    }

    /// Returns `(rooms_with_participants, connected_participants)` from the live registry.
    ///
    /// This is the only truthful source for "active collaboration": a persisted document is not
    /// an open room, and a room with zero sockets is not an active collaborator.
    pub fn live_telemetry(&self) -> (usize, usize) {
        let Ok(guard) = self.rooms.lock() else {
            return (0, 0);
        };
        let mut active_rooms = 0usize;
        let mut collaborators = 0usize;
        for handle in guard.values() {
            let count = handle.active_connections.load(Ordering::Relaxed);
            if count > 0 {
                active_rooms += 1;
                collaborators = collaborators.saturating_add(count);
            }
        }
        (active_rooms, collaborators)
    }

    /// Returns the number of active WebSocket connections in `room_id`.
    #[must_use]
    pub fn active_count(&self, room_id: &str) -> usize {
        let Ok(guard) = self.rooms.lock() else {
            return 0;
        };
        guard
            .get(room_id)
            .map_or(0, |h| h.active_connections.load(Ordering::Relaxed))
    }

    /// Completes the RFC 6455 WebSocket upgrade using `header_text` and runs the room relay loop
    /// for `room_id` until the client disconnects.
    ///
    /// # Errors
    ///
    /// Returns an error if the room cannot be opened, the WebSocket handshake fails, or the
    /// participant session ends with an error.
    pub fn serve_websocket(
        &self,
        room_id: &str,
        mut stream: TcpStream,
        header_text: &str,
        leftover: Vec<u8>,
    ) -> Result<(), String> {
        let handle = self.get_or_open(room_id)?;
        websocket::accept_from_header(&mut stream, header_text)
            .map_err(|e| format!("websocket handshake refused: {e}"))?;
        let _ = stream.set_read_timeout(None);

        handle.active_connections.fetch_add(1, Ordering::Relaxed);
        let noop_notice = |_notice: Notice| {};
        let result = participant_after_handshake(stream, leftover, &handle.relay, &noop_notice)
            .map_err(|e| e.to_string());
        handle.active_connections.fetch_sub(1, Ordering::Relaxed);
        result
    }
}
