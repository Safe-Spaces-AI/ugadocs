// SPDX-License-Identifier: Apache-2.0

//! A small, blocking S3-compatible object client used for snapshot and backup durability.
//!
//! The Hub advertises S3/MinIO storage and in-country disaster recovery (`docs/186`). A
//! configuration flag is not replication: this module performs the actual `PUT`/`GET`/`DELETE`
//! against the configured endpoint, signing every request with AWS Signature Version 4.
//!
//! It is deliberately narrow:
//!
//! * path-style addressing for MinIO/Ceph, virtual-host addressing for `*.amazonaws.com`;
//! * `PUT`, `GET`, `HEAD`, `DELETE` on a single object key;
//! * no listing, multipart upload, or presigning.
//!
//! Those are the operations snapshots (`rooms/<id>/snapshots/rev<n>.json`) and backup archives
//! (`backups/<file>`) need. Keeping the surface small keeps the signing code auditable.

use std::io::Read as _;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac as _};
use sha2::{Digest as _, Sha256};

type HmacSha256 = Hmac<Sha256>;

/// Where an object was written, and what the server said about it.
#[derive(Clone, Debug)]
pub struct ObjectReceipt {
    /// Fully-qualified object URL (scheme, host, bucket, key).
    pub uri: String,
    /// `ETag` returned by the object store, when present.
    pub etag: Option<String>,
    /// Number of bytes sent.
    pub bytes: u64,
}

/// One S3-compatible target (primary or DR).
#[derive(Clone, Debug)]
pub struct S3Target {
    /// Endpoint such as `http://minio:9000` or `https://s3.af-south-1.amazonaws.com`.
    pub endpoint: String,
    /// Bucket name.
    pub bucket: String,
    /// Signing region (`ug-central-1` for domestic MinIO is fine).
    pub region: String,
    /// Access key id.
    pub access_key: String,
    /// Secret access key.
    pub secret_key: String,
}

#[derive(Clone, Debug)]
struct Endpoint {
    scheme: String,
    host: String,
    base_path: String,
}

/// A configured S3 client. Construction validates the endpoint and credentials once.
#[derive(Clone, Debug)]
pub struct S3Client {
    target: S3Target,
    endpoint: Endpoint,
    agent: ureq::Agent,
    timeout: Duration,
}

impl S3Client {
    /// Builds a client, rejecting malformed endpoints and missing credentials.
    pub fn new(target: S3Target) -> Result<Self, String> {
        if target.bucket.trim().is_empty() {
            return Err("S3 bucket is empty".to_string());
        }
        if target.access_key.trim().is_empty() || target.secret_key.is_empty() {
            return Err("S3 access key and secret key are required".to_string());
        }
        let endpoint = parse_endpoint(&target.endpoint)?;
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(5))
            .timeout(Duration::from_secs(30))
            .build();
        Ok(Self {
            target,
            endpoint,
            agent,
            timeout: Duration::from_secs(30),
        })
    }

    /// Uploads `body` to `key`. Returns the object URL and ETag.
    pub fn put(&self, key: &str, body: &[u8], content_type: &str) -> Result<ObjectReceipt, String> {
        let (url, canonical_uri, host) = self.object_url(key)?;
        let payload_hash = hex_sha256(body);
        let (amz_date, date_stamp) = amz_timestamp(SystemTime::now());
        let authorization = self.authorization(
            "PUT",
            &canonical_uri,
            &host,
            &payload_hash,
            &amz_date,
            &date_stamp,
        );

        let response = self
            .agent
            .put(&url)
            .set("x-amz-date", &amz_date)
            .set("x-amz-content-sha256", &payload_hash)
            .set("Authorization", &authorization)
            .set("Content-Type", content_type)
            .timeout(self.timeout)
            .send_bytes(body);

        match response {
            Ok(response) => Ok(ObjectReceipt {
                uri: url,
                etag: response.header("etag").map(str::to_string),
                bytes: body.len() as u64,
            }),
            Err(ureq::Error::Status(code, response)) => Err(format!(
                "S3 PUT {key} failed with HTTP {code}: {}",
                response.into_string().unwrap_or_default()
            )),
            Err(error) => Err(format!("S3 PUT {key} failed: {error}")),
        }
    }

    /// Downloads `key`, returning `None` when the object does not exist.
    pub fn get(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        let (url, canonical_uri, host) = self.object_url(key)?;
        let empty_hash = hex_sha256(b"");
        let (amz_date, date_stamp) = amz_timestamp(SystemTime::now());
        let authorization = self.authorization(
            "GET",
            &canonical_uri,
            &host,
            &empty_hash,
            &amz_date,
            &date_stamp,
        );

        let response = self
            .agent
            .get(&url)
            .set("x-amz-date", &amz_date)
            .set("x-amz-content-sha256", &empty_hash)
            .set("Authorization", &authorization)
            .timeout(self.timeout)
            .call();

        match response {
            Ok(response) => {
                let mut bytes = Vec::new();
                response
                    .into_reader()
                    .read_to_end(&mut bytes)
                    .map_err(|error| format!("S3 GET {key} read failed: {error}"))?;
                Ok(Some(bytes))
            }
            Err(ureq::Error::Status(404, _)) => Ok(None),
            Err(ureq::Error::Status(code, response)) => Err(format!(
                "S3 GET {key} failed with HTTP {code}: {}",
                response.into_string().unwrap_or_default()
            )),
            Err(error) => Err(format!("S3 GET {key} failed: {error}")),
        }
    }

    /// Deletes `key`. A missing object is treated as success.
    pub fn delete(&self, key: &str) -> Result<(), String> {
        let (url, canonical_uri, host) = self.object_url(key)?;
        let empty_hash = hex_sha256(b"");
        let (amz_date, date_stamp) = amz_timestamp(SystemTime::now());
        let authorization = self.authorization(
            "DELETE",
            &canonical_uri,
            &host,
            &empty_hash,
            &amz_date,
            &date_stamp,
        );

        let response = self
            .agent
            .delete(&url)
            .set("x-amz-date", &amz_date)
            .set("x-amz-content-sha256", &empty_hash)
            .set("Authorization", &authorization)
            .timeout(self.timeout)
            .call();

        match response {
            Ok(_) | Err(ureq::Error::Status(404, _)) => Ok(()),
            Err(ureq::Error::Status(code, response)) => Err(format!(
                "S3 DELETE {key} failed with HTTP {code}: {}",
                response.into_string().unwrap_or_default()
            )),
            Err(error) => Err(format!("S3 DELETE {key} failed: {error}")),
        }
    }

    /// Proves write, read, and delete access with a short-lived probe object.
    ///
    /// A 403 on `HEAD bucket` is common for keys that can write objects but not list a
    /// bucket, so the probe exercises the operations a backup actually uses.
    pub fn probe(&self) -> Result<ObjectReceipt, String> {
        let key = format!("_opendoc_probe/{}.txt", unix_nanos());
        let body = b"opendoc storage probe";
        let receipt = self.put(&key, body, "text/plain")?;
        let read_back = self.get(&key)?;
        if read_back.as_deref() != Some(body) {
            let _ = self.delete(&key);
            return Err("S3 probe wrote an object but read back different bytes".to_string());
        }
        self.delete(&key)?;
        Ok(receipt)
    }

    fn object_url(&self, key: &str) -> Result<(String, String, String), String> {
        let key = key.trim_start_matches('/');
        if key.is_empty() {
            return Err("S3 object key is empty".to_string());
        }
        if key.split('/').any(|part| part == ".." || part == ".") {
            return Err("S3 object key contains a traversal segment".to_string());
        }

        let encoded_key = key
            .split('/')
            .map(|part| uri_encode(part, true))
            .collect::<Vec<_>>()
            .join("/");

        let (host, canonical_uri) = if self.endpoint.host.ends_with(".amazonaws.com")
            || self.endpoint.host == "s3.amazonaws.com"
        {
            (
                format!("{}.{}", self.target.bucket, self.endpoint.host),
                format!("/{encoded_key}"),
            )
        } else {
            let base = self.endpoint.base_path.trim_end_matches('/');
            (
                self.endpoint.host.clone(),
                format!(
                    "{base}/{}/{encoded_key}",
                    uri_encode(&self.target.bucket, true)
                ),
            )
        };

        let canonical_uri = if canonical_uri.starts_with('/') {
            canonical_uri
        } else {
            format!("/{canonical_uri}")
        };
        let url = format!("{}://{}{}", self.endpoint.scheme, host, canonical_uri);
        Ok((url, canonical_uri, host))
    }

    fn authorization(
        &self,
        method: &str,
        canonical_uri: &str,
        host: &str,
        payload_hash: &str,
        amz_date: &str,
        date_stamp: &str,
    ) -> String {
        let canonical_headers =
            format!("host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n");
        let signed_headers = "host;x-amz-content-sha256;x-amz-date";
        let canonical_request = format!(
            "{method}\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
        );

        let scope = format!("{date_stamp}/{}/s3/aws4_request", self.target.region);
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
            hex_sha256(canonical_request.as_bytes())
        );

        let date_key = hmac_sha256(
            format!("AWS4{}", self.target.secret_key).as_bytes(),
            date_stamp.as_bytes(),
        );
        let region_key = hmac_sha256(&date_key, self.target.region.as_bytes());
        let service_key = hmac_sha256(&region_key, b"s3");
        let signing_key = hmac_sha256(&service_key, b"aws4_request");
        let signature = hex(&hmac_sha256(&signing_key, string_to_sign.as_bytes()));

        format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.target.access_key
        )
    }
}

fn parse_endpoint(raw: &str) -> Result<Endpoint, String> {
    let raw = raw.trim();
    let (scheme, rest) = raw
        .split_once("://")
        .ok_or_else(|| "S3 endpoint must start with http:// or https://".to_string())?;
    if scheme != "http" && scheme != "https" {
        return Err(format!("unsupported S3 endpoint scheme `{scheme}`"));
    }
    if rest.contains('?') || rest.contains('#') {
        return Err("S3 endpoint must not contain a query or fragment".to_string());
    }
    let (host, base_path) = match rest.split_once('/') {
        Some((host, path)) => (host, format!("/{}", path.trim_matches('/'))),
        None => (rest, String::new()),
    };
    if host.is_empty() || host.contains('@') {
        return Err("S3 endpoint host is invalid".to_string());
    }

    // `ureq` omits the default port from the Host header, so canonicalise it here or the
    // signature would cover `host:80` while the wire carries `host`.
    let host = if scheme == "http" {
        host.strip_suffix(":80").unwrap_or(host).to_string()
    } else {
        host.strip_suffix(":443").unwrap_or(host).to_string()
    };
    let host = host.to_ascii_lowercase();
    let base_path = base_path.trim_end_matches('/').to_string();

    Ok(Endpoint {
        scheme: scheme.to_string(),
        host,
        base_path,
    })
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

fn hex_sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    hex(&digest)
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn uri_encode(input: &str, encode_slash: bool) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        let unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if unreserved || (!encode_slash && byte == b'/') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn unix_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_nanos())
}

/// Returns `(YYYYMMDDTHHMMSSZ, YYYYMMDD)` in UTC.
fn amz_timestamp(now: SystemTime) -> (String, String) {
    let seconds = now
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs());
    let days = (seconds / 86_400) as i64;
    let seconds_of_day = seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    let hour = seconds_of_day / 3_600;
    let minute = (seconds_of_day % 3_600) / 60;
    let second = seconds_of_day % 60;
    let date = format!("{year:04}{month:02}{day:02}");
    (format!("{date}T{hour:02}{minute:02}{second:02}Z"), date)
}

/// Howard Hinnant's `civil_from_days`, valid for the whole range we need.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    let year = year + i64::from(month <= 2);
    (year, month as u32, day as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamp_is_rfc3339_utc() {
        // 2026-11-18T00:00:00Z
        let (date_time, date) = amz_timestamp(UNIX_EPOCH + Duration::from_secs(1_794_960_000));
        assert_eq!(date, "20261118");
        assert_eq!(date_time, "20261118T000000Z");
    }

    #[test]
    fn uri_encoding_matches_sigv4_rules() {
        assert_eq!(uri_encode("a b", true), "a%20b");
        assert_eq!(uri_encode("a/b", false), "a/b");
        assert_eq!(uri_encode("a/b", true), "a%2Fb");
        assert_eq!(uri_encode("ü", true), "%C3%BC");
    }

    #[test]
    fn default_ports_are_normalised() {
        let endpoint = parse_endpoint("http://minio.local:80/base/").unwrap();
        assert_eq!(endpoint.host, "minio.local");
        assert_eq!(endpoint.base_path, "/base");
    }

    #[test]
    fn client_requires_credentials() {
        let error = S3Client::new(S3Target {
            endpoint: "http://127.0.0.1:9000".to_string(),
            bucket: "vault".to_string(),
            region: "ug-central-1".to_string(),
            access_key: String::new(),
            secret_key: "secret".to_string(),
        })
        .unwrap_err();
        assert!(error.contains("access key"));
    }

    #[test]
    fn path_style_url_contains_bucket_and_key() {
        let client = S3Client::new(S3Target {
            endpoint: "http://127.0.0.1:9000".to_string(),
            bucket: "vault".to_string(),
            region: "ug-central-1".to_string(),
            access_key: "key".to_string(),
            secret_key: "secret".to_string(),
        })
        .unwrap();
        let (url, uri, host) = client.object_url("rooms/room_1/rev 0.json").unwrap();
        assert_eq!(url, "http://127.0.0.1:9000/vault/rooms/room_1/rev%200.json");
        assert_eq!(uri, "/vault/rooms/room_1/rev%200.json");
        assert_eq!(host, "127.0.0.1:9000");
    }
}
