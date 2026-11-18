// SPDX-License-Identifier: Apache-2.0

//! Backup archive creation and verified extraction.
//!
//! A backup is only a backup if it carries the bytes a restore needs. The previous Hub archive
//! stored `hub-state.json` and two counters, which is why a "successful" restore produced an
//! empty document (`docs/182`, audit finding ZM-01). This module builds a tar archive with:
//!
//! ```text
//! manifest.json            schema, counts, and a SHA-256 for every entry
//! state/hub-state.json     accounts, ACLs, document records
//! snapshots/<room>/*.json  document bodies
//! rooms/<room>.journal     collaboration history
//! versions/ver_*.json      named and automatic versions
//! ```
//!
//! Extraction is a two-phase operation: every entry is unpacked into a staging directory and
//! checked against the manifest before the store swaps any live directory. A truncated or
//! tampered archive therefore fails without touching the running Hub.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufReader, Read as _, Write as _};
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

/// Current archive schema. Version 2 is the first that carries document bytes.
pub const SCHEMA_VERSION: u32 = 2;

/// The archive root entries a restore accepts. Anything else is rejected.
const ALLOWED_PREFIXES: [&str; 4] = ["state/", "snapshots/", "rooms/", "versions/"];

/// One file recorded in the manifest.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ManifestEntry {
    /// Archive-relative path using `/` separators.
    pub path: String,
    /// Uncompressed size in bytes.
    pub bytes: u64,
    /// Lower-case hex SHA-256 of the file.
    pub sha256: String,
}

/// The archive manifest, written first so a restore can fail before unpacking content.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Manifest {
    /// Archive schema (`2`).
    pub schema_version: u32,
    /// Creation time, Unix seconds.
    pub created_at: u64,
    /// Actor that requested the backup.
    pub created_by: String,
    /// Every file, sorted by path.
    pub entries: Vec<ManifestEntry>,
    /// Number of snapshot files.
    pub snapshot_count: u64,
    /// Number of room journals.
    pub journal_count: u64,
    /// Number of version files.
    pub version_count: u64,
    /// Total uncompressed content bytes (excluding the manifest).
    pub content_bytes: u64,
}

/// Result of writing an archive.
#[derive(Clone, Debug)]
pub struct CreatedArchive {
    /// The manifest that was embedded.
    pub manifest: Manifest,
    /// Archive size on disk.
    pub archive_bytes: u64,
    /// SHA-256 of the manifest JSON, handy for a receipt independent of the archive.
    pub manifest_sha256: String,
}

/// Builds `<root>/backups/<filename>` from the live store.
///
/// The archive is written to a temporary sibling and renamed only after a successful finish, so
/// a crash cannot leave a half-written file that looks like a backup.
pub fn create_archive(
    root: &Path,
    dest: &Path,
    created_by: &str,
    created_at: u64,
) -> Result<CreatedArchive, String> {
    let mut files = Vec::new();
    let state_path = root.join("hub-state.json");
    if !state_path.is_file() {
        return Err("hub-state.json is missing; refusing to create an empty backup".to_string());
    }
    files.push(("state/hub-state.json".to_string(), state_path));
    for (prefix, dir) in [
        ("snapshots", root.join("snapshots")),
        ("rooms", root.join("rooms")),
        ("versions", root.join("versions")),
    ] {
        collect_files(&dir, &dir, prefix, &mut files)?;
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));

    let mut entries = Vec::with_capacity(files.len());
    let mut snapshot_count = 0;
    let mut journal_count = 0;
    let mut version_count = 0;
    let mut content_bytes = 0;
    for (path, absolute) in &files {
        let (bytes, sha256) = hash_file(absolute)?;
        content_bytes += bytes;
        if path.starts_with("snapshots/") {
            snapshot_count += 1;
        } else if path.starts_with("rooms/") {
            journal_count += 1;
        } else if path.starts_with("versions/") {
            version_count += 1;
        }
        entries.push(ManifestEntry {
            path: path.clone(),
            bytes,
            sha256,
        });
    }

    let manifest = Manifest {
        schema_version: SCHEMA_VERSION,
        created_at,
        created_by: created_by.to_string(),
        entries,
        snapshot_count,
        journal_count,
        version_count,
        content_bytes,
    };
    let manifest_bytes =
        serde_json::to_vec_pretty(&manifest).map_err(|error| format!("manifest JSON: {error}"))?;
    let manifest_sha256 = hex_sha256(&manifest_bytes);

    let temp = dest.with_extension("tar.partial");
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("create backup directory: {error}"))?;
    }
    let file = File::create(&temp).map_err(|error| format!("create backup: {error}"))?;
    let mut builder = tar::Builder::new(file);
    builder.mode(tar::HeaderMode::Deterministic);

    let mut header = tar::Header::new_gnu();
    header.set_size(manifest_bytes.len() as u64);
    header.set_mode(0o640);
    header.set_mtime(created_at);
    header.set_cksum();
    builder
        .append_data(&mut header, "manifest.json", manifest_bytes.as_slice())
        .map_err(|error| format!("write manifest: {error}"))?;

    for (path, absolute) in &files {
        builder
            .append_path_with_name(absolute, path)
            .map_err(|error| format!("append {path}: {error}"))?;
    }
    let mut file = builder
        .into_inner()
        .map_err(|error| format!("finish archive: {error}"))?;
    file.flush()
        .map_err(|error| format!("flush archive: {error}"))?;
    file.sync_all()
        .map_err(|error| format!("sync archive: {error}"))?;
    drop(file);

    std::fs::rename(&temp, dest).map_err(|error| format!("publish archive: {error}"))?;
    let archive_bytes = std::fs::metadata(dest)
        .map_err(|error| format!("stat archive: {error}"))?
        .len();

    Ok(CreatedArchive {
        manifest,
        archive_bytes,
        manifest_sha256,
    })
}

/// Extracts `archive` into `staging`, verifies every hash, and returns the manifest.
///
/// On any error the staging directory is removed. The caller owns `staging` and must remove it
/// after a successful swap.
pub fn verify_and_extract(archive: &Path, staging: &Path) -> Result<Manifest, String> {
    if staging.exists() {
        std::fs::remove_dir_all(staging)
            .map_err(|error| format!("clear staging directory: {error}"))?;
    }
    std::fs::create_dir_all(staging).map_err(|error| format!("create staging: {error}"))?;

    let result = extract_and_check(archive, staging);
    if result.is_err() {
        let _ = std::fs::remove_dir_all(staging);
    }
    result
}

fn extract_and_check(archive: &Path, staging: &Path) -> Result<Manifest, String> {
    let file = File::open(archive).map_err(|error| format!("open archive: {error}"))?;
    let mut tar = tar::Archive::new(BufReader::new(file));
    let mut extracted = BTreeMap::new();

    let entries = tar
        .entries()
        .map_err(|error| format!("read archive entries: {error}"))?;
    for entry in entries {
        let mut entry = entry.map_err(|error| format!("read archive entry: {error}"))?;
        let path = entry
            .path()
            .map_err(|error| format!("entry path: {error}"))?;
        let Some(relative) = safe_relative(&path) else {
            return Err(format!(
                "archive contains an unsafe path: {}",
                path.display()
            ));
        };
        if relative == "manifest.json" {
            let mut bytes = Vec::new();
            entry
                .read_to_end(&mut bytes)
                .map_err(|error| format!("read manifest: {error}"))?;
            std::fs::write(staging.join("manifest.json"), &bytes)
                .map_err(|error| format!("write manifest: {error}"))?;
            continue;
        }
        if !ALLOWED_PREFIXES
            .iter()
            .any(|prefix| relative.starts_with(prefix))
        {
            return Err(format!("archive contains an unexpected entry: {relative}"));
        }
        let target = staging.join(&relative);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("create {}: {error}", parent.display()))?;
        }
        entry
            .unpack(&target)
            .map_err(|error| format!("unpack {relative}: {error}"))?;
        extracted.insert(relative, target);
    }

    let manifest_path = staging.join("manifest.json");
    let manifest_bytes = std::fs::read(&manifest_path)
        .map_err(|_| "archive has no manifest.json; it is not a Hub backup".to_string())?;
    let manifest: Manifest = serde_json::from_slice(&manifest_bytes)
        .map_err(|error| format!("archive manifest is invalid: {error}"))?;
    if manifest.schema_version != SCHEMA_VERSION {
        return Err(format!(
            "archive schema {} is not supported (expected {SCHEMA_VERSION})",
            manifest.schema_version
        ));
    }

    let recorded: BTreeMap<&str, &ManifestEntry> = manifest
        .entries
        .iter()
        .map(|entry| (entry.path.as_str(), entry))
        .collect();
    if recorded.len() != manifest.entries.len() {
        return Err("archive manifest contains duplicate paths".to_string());
    }

    for (path, entry) in &recorded {
        let absolute = extracted
            .get(*path)
            .ok_or_else(|| format!("manifest lists {path} but the archive does not contain it"))?;
        let (bytes, sha256) = hash_file(absolute)?;
        if bytes != entry.bytes {
            return Err(format!(
                "{path} is {bytes} bytes but the manifest records {}",
                entry.bytes
            ));
        }
        if sha256 != entry.sha256 {
            return Err(format!("{path} failed its SHA-256 check"));
        }
    }
    if extracted.len() != recorded.len() {
        return Err("archive contains files the manifest does not list".to_string());
    }
    if !extracted.contains_key("state/hub-state.json") {
        return Err("archive is missing state/hub-state.json".to_string());
    }

    Ok(manifest)
}

/// Swaps a staged directory into place, returning the path the previous directory was moved to.
///
/// The caller is responsible for removing the returned path after the whole restore succeeds.
pub fn swap_directory(staged: &Path, live: &Path, tag: &str) -> Result<PathBuf, String> {
    let old = live.with_file_name(format!(
        "{}.restore-old-{tag}",
        live.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("data")
    ));
    if old.exists() {
        std::fs::remove_dir_all(&old)
            .map_err(|error| format!("clear {}: {error}", old.display()))?;
    }
    if live.exists() {
        std::fs::rename(live, &old)
            .map_err(|error| format!("move {} aside: {error}", live.display()))?;
    }
    if let Err(error) = std::fs::rename(staged, live) {
        let _ = std::fs::rename(&old, live);
        return Err(format!("activate {}: {error}", live.display()));
    }
    Ok(old)
}

fn collect_files(
    base: &Path,
    dir: &Path,
    prefix: &str,
    out: &mut Vec<(String, PathBuf)>,
) -> Result<(), String> {
    if !dir.is_dir() {
        return Ok(());
    }
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .map_err(|error| format!("read {}: {error}", dir.display()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("read {}: {error}", dir.display()))?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|error| format!("stat {}: {error}", path.display()))?;
        if file_type.is_dir() {
            collect_files(base, &path, prefix, out)?;
        } else if file_type.is_file() {
            let relative = path
                .strip_prefix(base)
                .map_err(|error| format!("relative path: {error}"))?;
            let relative = relative
                .components()
                .map(|component| component.as_os_str().to_string_lossy().to_string())
                .collect::<Vec<_>>()
                .join("/");
            out.push((format!("{prefix}/{relative}"), path));
        }
    }
    Ok(())
}

fn safe_relative(path: &Path) -> Option<String> {
    let mut parts = Vec::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => {
                let part = part.to_str()?;
                if part.is_empty() {
                    return None;
                }
                parts.push(part.to_string());
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn hash_file(path: &Path) -> Result<(u64, String), String> {
    let mut file = File::open(path).map_err(|error| format!("open {}: {error}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; 64 * 1024];
    let mut bytes = 0_u64;
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("read {}: {error}", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        bytes += read as u64;
    }
    Ok((bytes, hex(&hasher.finalize())))
}

fn hex_sha256(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, bytes: &[u8]) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(path, bytes).unwrap();
    }

    #[test]
    fn archive_round_trip_carries_document_bytes() {
        let root = std::env::temp_dir().join(format!("opendoc-backup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        write(&root.join("hub-state.json"), br#"{"users":{}}"#);
        write(&root.join("snapshots/room_a_rev0.json"), b"DOCX-BYTES");
        write(&root.join("snapshots/room_a_rev1.json"), b"REVISION-ONE");
        write(&root.join("rooms/room_a.journal"), b"JOURNAL");

        let dest = root.join("backups/test.tar");
        let created = create_archive(&root, &dest, "qa", 1_700_000_000).unwrap();
        assert_eq!(created.manifest.snapshot_count, 2);
        assert_eq!(created.manifest.journal_count, 1);
        assert!(created.archive_bytes > 0);

        let staging = root.join(".staging");
        let manifest = verify_and_extract(&dest, &staging).unwrap();
        assert_eq!(manifest.entries.len(), 4);
        assert_eq!(
            std::fs::read(staging.join("snapshots/room_a_rev1.json")).unwrap(),
            b"REVISION-ONE"
        );

        // A zeroed byte must be detected before the store swaps anything.
        let mut corrupted = std::fs::read(&dest).unwrap();
        let position = corrupted
            .windows(b"REVISION-ONE".len())
            .position(|window| window == b"REVISION-ONE")
            .expect("archive contains the payload");
        corrupted[position] = b'X';
        let corrupt_path = root.join("backups/corrupt.tar");
        std::fs::write(&corrupt_path, corrupted).unwrap();
        let error = verify_and_extract(&corrupt_path, &staging).unwrap_err();
        assert!(error.contains("SHA-256"), "{error}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn traversal_entries_are_rejected() {
        assert!(safe_relative(Path::new("../../etc/passwd")).is_none());
        assert!(safe_relative(Path::new("/absolute")).is_none());
        assert_eq!(
            safe_relative(Path::new("snapshots/room_a/rev0.json")).as_deref(),
            Some("snapshots/room_a/rev0.json")
        );
    }
}
