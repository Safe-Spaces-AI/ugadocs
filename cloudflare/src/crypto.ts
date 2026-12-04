// SPDX-License-Identifier: Apache-2.0
// Envelope encryption (AES-256-GCM) for workspace secrets stored in D1
// (Organisational AI keys, transactional mail API keys, external storage credentials).
//
// Keys are derived via SHA-256 from `GRANT_SIGNING_SECRET` with a domain separator.
// Ciphertexts are version-prefixed (`enc:v1:<iv_b64>:<ct_b64>`).

const PREFIX = "enc:v1:";

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveAesKey(masterSecret: string, purpose: string): Promise<CryptoKey> {
  const material = new TextEncoder().encode(`ugadocs:aes-256-gcm:${purpose}:${masterSecret}`);
  const digest = await crypto.subtle.digest("SHA-256", material);
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(plaintext: string, masterSecret: string | undefined, purpose = "workspace-secret"): Promise<string> {
  if (!masterSecret || masterSecret.length < 16) {
    throw new Error("Encryption secret (GRANT_SIGNING_SECRET) is not configured.");
  }
  const key = await deriveAesKey(masterSecret, purpose);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encoded = new TextEncoder().encode(plaintext);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
  return `${PREFIX}${toBase64(iv)}:${toBase64(new Uint8Array(ct))}`;
}

export async function decryptSecret(stored: string | null | undefined, masterSecret: string | undefined, purpose = "workspace-secret"): Promise<string | null> {
  if (!stored) return null;
  // Backwards compatibility for any pre-encryption legacy plaintext values.
  if (!stored.startsWith(PREFIX)) return stored;
  if (!masterSecret || masterSecret.length < 16) {
    throw new Error("Encryption secret (GRANT_SIGNING_SECRET) is required to decrypt stored credentials.");
  }
  const rest = stored.slice(PREFIX.length);
  const [ivB64, ctB64] = rest.split(":");
  if (!ivB64 || !ctB64) throw new Error("Malformed encrypted secret payload.");
  const key = await deriveAesKey(masterSecret, purpose);
  const iv = fromBase64(ivB64);
  const ct = fromBase64(ctB64);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv.buffer as ArrayBuffer },
    key,
    ct.buffer as ArrayBuffer,
  );
  return new TextDecoder().decode(plain);
}

export function isEncryptedSecret(value: string | null | undefined): boolean {
  return Boolean(value && value.startsWith(PREFIX));
}
