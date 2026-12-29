// SPDX-License-Identifier: Apache-2.0
// Immutable objects carry the wrapping key version in their authenticated R2 path.
const encoder = new TextEncoder();
const prefix = "sealed/v1/";

export function documentKeyring(env: Env): string | undefined {
  return (env as Env & { DOCUMENT_KEYRING?: string }).DOCUMENT_KEYRING;
}

async function wrappingKey(config: string | undefined, version?: string) {
  if (!config) throw new Error("Document keyring unavailable");
  let ring: {active: string; keys: Record<string,string>};
  try {
    ring = JSON.parse(config);
  } catch {
    throw new Error("Invalid document keyring");
  }
  const id = version ?? ring?.active;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id) ||
      !ring.keys || !Object.hasOwn(ring.keys, id) || typeof ring.keys[id] !== "string") {
    throw new Error("Document wrapping key unavailable");
  }
  const bytes = Uint8Array.from(atob(ring.keys[id]), c => c.charCodeAt(0));
  if (bytes.length !== 32) throw new Error("Expected a 256-bit document wrapping key");
  try {
    return { id, key: await crypto.subtle.importKey("raw", bytes, "AES-KW", false, ["wrapKey", "unwrapKey"]) };
  } finally {
    bytes.fill(0);
  }
}

export async function sealBody(config: string | undefined, workspace: string, path: string, body: Uint8Array) {
  const { id, key } = await wrappingKey(config);
  const objectKey = prefix + id + "/" + crypto.randomUUID() + "/" + path;
  const dataKey = await crypto.subtle.generateKey({name:"AES-GCM", length:256}, true, ["encrypt","decrypt"]);
  if (!("type" in dataKey)) throw new Error("Expected symmetric data key");
  const wrapped = await crypto.subtle.wrapKey("raw", dataKey, key, "AES-KW");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name:"AES-GCM", iv, additionalData:encoder.encode(JSON.stringify([workspace,objectKey])),
  }, dataKey, new Uint8Array(body));
  const bytes = new Uint8Array(52 + ciphertext.byteLength);
  bytes.set(new Uint8Array(wrapped));
  bytes.set(iv, 40);
  bytes.set(new Uint8Array(ciphertext), 52);
  return {objectKey, bytes};
}

export async function openBody(config: string | undefined, workspace: string, path: string, bytes: Uint8Array) {
  if (!path.startsWith(prefix) || bytes.length < 68) throw new Error("Invalid encrypted document");
  const {key} = await wrappingKey(config, path.split("/")[2]);
  const dataKey = await crypto.subtle.unwrapKey("raw", bytes.slice(0,40), key, "AES-KW",
    {name:"AES-GCM", length:256}, false, ["decrypt"]);
  return new Uint8Array(await crypto.subtle.decrypt({
    name:"AES-GCM", iv:bytes.slice(40,52), additionalData:encoder.encode(JSON.stringify([workspace,path])),
  }, dataKey, bytes.slice(52)));
}
