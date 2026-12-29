// Shared recovery keys live only in this tab. Reopening a copy always requires
// a new authorization decision. The server never sees the local draft bytes.
const encoder = new TextEncoder();
const leases = new Map();

function context(slot, documentId, path) {
  return encoder.encode(JSON.stringify(["shared-draft-v1", documentId, slot, path]));
}

async function requestKey(documentId, request) {
  if (!/^doc_[\w-]+$/.test(documentId)) throw new Error("A saved document is required for encrypted recovery");
  const response = await fetch("/api/v1/documents/" + encodeURIComponent(documentId) + "/draft-key", {
    method:"POST", credentials:"same-origin", cache:"no-store", redirect:"error",
    headers:{"Content-Type":"application/json"}, body:JSON.stringify(request),
  });
  if (!response.ok) throw new Error("Sign in with editor access and check institutional key availability");
  const {key, wrapped, path} = await response.json();
  const raw = Uint8Array.from(atob(key), char => char.charCodeAt(0));
  if (raw.length !== 32) throw new Error("Invalid recovery key");
  try {
    const cryptoKey = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt","decrypt"]);
    return {cryptoKey, wrapped, path};
  } finally {
    raw.fill(0);
  }
}

export async function prepareSharedDraft(documentId) {
  const existing = leases.get(documentId);
  if (existing && existing.until > Date.now()) return existing;
  const lease = {...await requestKey(documentId, {operation:"issue"}), until:Date.now()+86400000};
  if (!lease.path || !lease.wrapped) throw new Error("Missing wrapped recovery key");
  leases.clear();
  leases.set(documentId, lease);
  return lease;
}

export function lockSharedDrafts() {
  leases.clear();
}

export async function protectDraft(documentId, slot, bytes) {
  const {cryptoKey, path, wrapped} = await prepareSharedDraft(documentId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name:"AES-GCM", iv, additionalData:context(slot, documentId, path),
  }, cryptoKey, bytes);
  return {version:1, documentId, iv, path, wrapped, ciphertext};
}

export async function recoverDraft(slot, record) {
  if (record?.version !== 1) throw new Error("Unknown encrypted draft format");
  const {documentId, path, wrapped, iv, ciphertext} = record;
  const {cryptoKey} = await requestKey(documentId, {operation:"recover", path, wrapped});
  return new Uint8Array(await crypto.subtle.decrypt({
    name:"AES-GCM", iv, additionalData:context(slot, documentId, path),
  }, cryptoKey, ciphertext));
}
