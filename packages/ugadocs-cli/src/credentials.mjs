// SPDX-License-Identifier: Apache-2.0

import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DEFAULT_ORIGIN = "https://ugadocs.dev";

const SENSITIVE_KEYS = new Set([
  "token",
  "password",
  "authorization",
  "secret",
  "apikey",
  "api_key",
  "access_token",
  "refresh_token",
]);

export function getCredentialsPath(env = process.env) {
  if (env.UGADOCS_CREDENTIALS_PATH && env.UGADOCS_CREDENTIALS_PATH.trim()) {
    return path.resolve(env.UGADOCS_CREDENTIALS_PATH.trim());
  }
  return path.join(os.homedir(), ".ugadocs", "credentials.json");
}

export function normalizeOrigin(rawOrigin) {
  const input = (rawOrigin || DEFAULT_ORIGIN).trim();
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(`Invalid origin URL: "${input}"`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported origin protocol "${parsed.protocol}". Use http:// or https://.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("Origin URL must not contain embedded credentials.");
  }
  return parsed.origin;
}

export function redactSecret(value) {
  if (typeof value !== "string" || value.length === 0) {
    return "[REDACTED]";
  }
  return "[REDACTED]";
}

export function redactObject(value) {
  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactObject(v);
      }
    }
    return out;
  }
  return value;
}

export async function saveCredentials(creds, filePath = getCredentialsPath()) {
  if (!creds || typeof creds !== "object") {
    throw new Error("Credentials payload must be an object.");
  }
  const origin = normalizeOrigin(creds.origin);
  if (typeof creds.token !== "string" || !creds.token.trim()) {
    throw new Error("Credentials token must be a non-empty string.");
  }

  const record = {
    version: 1,
    origin,
    token: creds.token.trim(),
    tokenType: creds.tokenType === "agent" ? "agent" : "session",
    email: typeof creds.email === "string" ? creds.email : null,
    userId: typeof creds.userId === "string" ? creds.userId : null,
    workspaceId: typeof creds.workspaceId === "string" ? creds.workspaceId : null,
    savedAt: creds.savedAt || new Date().toISOString(),
  };

  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await chmod(dir, 0o700);
  } catch {
    // Best-effort on filesystems without POSIX chmod (e.g. Windows).
  }

  const payload = JSON.stringify(record, null, 2) + "\n";
  await writeFile(filePath, payload, { encoding: "utf8", mode: 0o600 });
  try {
    await chmod(filePath, 0o600);
  } catch {
    // Best-effort on filesystems without POSIX chmod (e.g. Windows).
  }
  return record;
}

export async function loadCredentials(filePath = getCredentialsPath()) {
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return null;
    }
    throw new Error(`Failed to read credentials file: ${err instanceof Error ? err.message : String(err)}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Credentials file is corrupted. Run `ugadocs login` to re-authenticate.");
  }

  if (!parsed || typeof parsed !== "object" || typeof parsed.token !== "string" || !parsed.token.trim()) {
    throw new Error("Credentials file is invalid or missing a token. Run `ugadocs login`.");
  }

  const origin = normalizeOrigin(parsed.origin);
  return {
    version: parsed.version || 1,
    origin,
    token: parsed.token.trim(),
    tokenType: parsed.tokenType === "agent" ? "agent" : "session",
    email: typeof parsed.email === "string" ? parsed.email : null,
    userId: typeof parsed.userId === "string" ? parsed.userId : null,
    workspaceId: typeof parsed.workspaceId === "string" ? parsed.workspaceId : null,
    savedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : null,
  };
}

export async function clearCredentials(filePath = getCredentialsPath()) {
  try {
    await rm(filePath, { force: true });
    return true;
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return false;
    }
    throw err;
  }
}
