// SPDX-License-Identifier: Apache-2.0

//! Cryptographic primitives for `opendoc-hub`: salted password hashing, constant-time
//! verification, opaque session tokens, and Ed25519 (RFC 8037 EdDSA) JWT grant minting
//! compatible with [`crate::access::JwtVerifier`].

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signer as _, SigningKey, VerifyingKey};

static NONCE_COUNTER: AtomicU64 = AtomicU64::new(1);

/// FIPS 180-4 SHA-256 Round Constants.
const K256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/// Computes the FIPS 180-4 SHA-256 digest of `input`.
#[must_use]
pub fn sha256(input: &[u8]) -> [u8; 32] {
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (input.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity((input.len() + 72) & !63);
    padded.extend_from_slice(input);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for (i, word) in chunk.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*word);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K256[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    let mut out = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        out[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

/// Encodes `bytes` as lowercase hexadecimal.
#[must_use]
pub fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(char::from(HEX[(b >> 4) as usize]));
        out.push(char::from(HEX[(b & 0x0f) as usize]));
    }
    out
}

/// Constant-time byte-slice equality.
#[must_use]
pub fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&a, &b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

/// Generates 32 pseudorandom / OS-seeded bytes suitable for salts, session tokens, and keys.
#[must_use]
pub fn random_bytes_32(domain: &str) -> [u8; 32] {
    let mut seed = Vec::with_capacity(128);
    seed.extend_from_slice(domain.as_bytes());
    let seq = NONCE_COUNTER.fetch_add(1, Ordering::SeqCst);
    seed.extend_from_slice(&seq.to_le_bytes());
    let now_nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    seed.extend_from_slice(&now_nanos.to_le_bytes());
    seed.extend_from_slice(&std::process::id().to_le_bytes());
    let stack_val = 42u8;
    seed.extend_from_slice(&((&raw const stack_val) as usize).to_le_bytes());
    #[cfg(unix)]
    {
        use std::io::Read as _;
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            let mut os_buf = [0u8; 32];
            if f.read_exact(&mut os_buf).is_ok() {
                seed.extend_from_slice(&os_buf);
            }
        }
    }
    sha256(&seed)
}

/// Generates an opaque URL-safe random token with a human-readable prefix.
#[must_use]
pub fn generate_token(prefix: &str) -> String {
    let raw = random_bytes_32(prefix);
    format!("{prefix}_{}", URL_SAFE_NO_PAD.encode(raw))
}

/// Generates a short unique ID with a prefix.
#[must_use]
pub fn generate_id(prefix: &str) -> String {
    let raw = random_bytes_32(prefix);
    format!("{prefix}_{}", &to_hex(&raw)[..16])
}

/// Hashes `password` with `salt` using 10,000 rounds of iterated SHA-256.
#[must_use]
pub fn hash_password(password: &str, salt: &str) -> String {
    let mut buf = Vec::with_capacity(password.len() + salt.len() + 36);
    buf.extend_from_slice(salt.as_bytes());
    buf.push(b':');
    buf.extend_from_slice(password.as_bytes());
    let mut digest = sha256(&buf);
    for round in 0..10_000u32 {
        let mut step = [0u8; 36];
        step[..32].copy_from_slice(&digest);
        step[32..].copy_from_slice(&round.to_be_bytes());
        digest = sha256(&step);
    }
    to_hex(&digest)
}

/// Verifies `password` against `salt` and `expected_hash` in constant time.
#[must_use]
pub fn verify_password(password: &str, salt: &str, expected_hash: &str) -> bool {
    let computed = hash_password(password, salt);
    constant_time_eq(computed.as_bytes(), expected_hash.as_bytes())
}

/// An Ed25519 signing keypair used by the Hub to sign room grants verified by [`crate::access::JwtVerifier`].
#[derive(Clone, Debug)]
pub struct HubSigningKey {
    signing: SigningKey,
}

/// Claims signed into a room join grant.
#[derive(Clone, Debug, serde::Serialize)]
pub struct RoomGrantClaims {
    /// Subject (`user_id` or guest identity).
    pub sub: String,
    /// Audience (`room_id`).
    pub aud: String,
    /// Expiration timestamp (seconds since Unix epoch).
    pub exp: u64,
    /// Role (`viewer` | `commenter` | `suggester` | `editor` | `owner`).
    pub role: String,
    /// Attested display name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Attested initials.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub initials: Option<String>,
    /// Attested hex colour (`#rrggbb`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

impl HubSigningKey {
    /// Creates a signing key from 32 raw secret bytes.
    #[must_use]
    pub fn from_bytes(secret: &[u8; 32]) -> Self {
        Self {
            signing: SigningKey::from_bytes(secret),
        }
    }

    /// Loads the 32-byte key from `path`, or generates and persists a new one if absent.
    ///
    /// # Errors
    ///
    /// Returns an `std::io::Error` if the key file cannot be read or written.
    pub fn load_or_create(path: &std::path::Path) -> std::io::Result<Self> {
        if let Ok(bytes) = std::fs::read(path)
            && let Ok(arr) = <[u8; 32]>::try_from(bytes.as_slice())
        {
            return Ok(Self::from_bytes(&arr));
        }
        let secret = random_bytes_32("opendoc-hub-ed25519-key");
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(path, secret)?;
        Ok(Self::from_bytes(&secret))
    }

    /// The raw 32-byte Ed25519 public key passed to [`crate::access::JwtVerifier::new`].
    #[must_use]
    pub fn public_key_bytes(&self) -> [u8; 32] {
        let vk: VerifyingKey = self.signing.verifying_key();
        vk.to_bytes()
    }

    /// Base64url-encoded public key.
    #[must_use]
    pub fn public_key_base64url(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.public_key_bytes())
    }

    /// Signs a compact EdDSA JWT (`{"alg":"EdDSA","typ":"JWT"}`) for [`crate::access::JwtVerifier`].
    ///
    /// # Errors
    ///
    /// Returns an error only if JSON serialization fails.
    pub fn mint_room_grant(&self, claims: &RoomGrantClaims) -> Result<String, serde_json::Error> {
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"EdDSA","typ":"JWT"}"#);
        let payload_json = serde_json::to_vec(claims)?;
        let payload = URL_SAFE_NO_PAD.encode(&payload_json);
        let signing_input = format!("{header}.{payload}");
        let sig = self.signing.sign(signing_input.as_bytes());
        let sig_encoded = URL_SAFE_NO_PAD.encode(sig.to_bytes());
        Ok(format!("{signing_input}.{sig_encoded}"))
    }
}
