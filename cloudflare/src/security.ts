// SPDX-License-Identifier: Apache-2.0
// Ugadocs Security, RBAC, JWT Verification, CORS Allowlist, and Sliding-Window Rate Limiting.

import type { EmbedRole } from "./types.ts";

export type AgentScope =
  | "documents:read"
  | "documents:write"
  | "fields:fill"
  | "files:read"
  | "files:write"
  | "ai:invoke"
  | "mcp:call"
  | "codemode:exec"
  | "admin:tokens";

export const ROLE_RANK: Record<EmbedRole, number> = {
  viewer: 1,
  commenter: 2,
  suggester: 3,
  editor: 4,
  owner: 5,
};

export function hasRole(actual: EmbedRole, required: EmbedRole): boolean {
  return (ROLE_RANK[actual] ?? 0) >= (ROLE_RANK[required] ?? 99);
}

export function hasScope(granted: readonly string[], required: AgentScope): boolean {
  return granted.includes("*") || granted.includes(required);
}

/**
 * Constant-time string comparison using Web Crypto SHA-256 + timingSafeEqual.
 */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBufferView | ArrayBuffer, b: ArrayBufferView | ArrayBuffer) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(hashA, hashB);
  }
  const viewA = new Uint8Array(hashA);
  const viewB = new Uint8Array(hashB);
  let diff = viewA.length ^ viewB.length;
  for (let i = 0; i < viewA.length; i++) {
    diff |= viewA[i] ^ viewB[i];
  }
  return diff === 0;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return bytesToHex(new Uint8Array(digest));
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return bytesToHex(new Uint8Array(digest));
}

export function randomId(prefix: string, byteLen = 12): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return `${prefix}_${bytesToHex(bytes)}`;
}

export async function hashPassword(
  password: string,
  existingSaltHex?: string,
): Promise<{ hash: string; salt: string }> {
  const saltBytes = existingSaltHex
    ? hexToBytes(existingSaltHex)
    : crypto.getRandomValues(new Uint8Array(16));

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: saltBytes, iterations: 100_000, hash: "SHA-256" },
    keyMaterial,
    256,
  );
  return {
    hash: bytesToHex(new Uint8Array(derived)),
    salt: bytesToHex(saltBytes),
  };
}

export async function signJwtGrant(
  claims: Record<string, unknown>,
  secret: string,
): Promise<string> {
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(JSON.stringify(claims));
  const data = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return `${data}.${base64UrlEncodeBytes(new Uint8Array(sig))}`;
}

export async function verifyJwtGrant(
  token: string,
  secret: string,
  expectedAud?: string,
): Promise<{ valid: true; claims: Record<string, unknown> } | { valid: false; reason: string }> {
  const parts = token.split(".");
  if (parts.length !== 3) return { valid: false, reason: "malformed_jwt" };
  const [header, payload, sig] = parts;
  const data = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expectedSigBytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  const expectedSig = base64UrlEncodeBytes(new Uint8Array(expectedSigBytes));
  if (!(await constantTimeEqual(sig, expectedSig))) {
    return { valid: false, reason: "invalid_signature" };
  }
  try {
    const claims = JSON.parse(base64UrlDecode(payload)) as Record<string, unknown>;
    if (typeof claims.exp === "number" && claims.exp < Math.floor(Date.now() / 1000)) {
      return { valid: false, reason: "token_expired" };
    }
    if (expectedAud && claims.aud !== expectedAud) {
      return { valid: false, reason: "audience_mismatch" };
    }
    return { valid: true, claims };
  } catch {
    return { valid: false, reason: "invalid_payload" };
  }
}

export function extractBearerToken(request: Request): string {
  const auth = request.headers.get("Authorization") ?? "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  const xKey = request.headers.get("X-API-Key") ?? request.headers.get("X-Ugadocs-Key") ?? "";
  if (xKey.trim()) return xKey.trim();
  const cookie = request.headers.get("Cookie") ?? "";
  const match = /(?:^|;\s*)ugadocs_session=([^;]+)/.exec(cookie);
  return match ? decodeURIComponent(match[1]) : "";
}

export async function verifyApiKey(
  request: Request,
  expectedApiKey?: string,
): Promise<{ ok: true } | { ok: false; response: Response }> {
  if (!expectedApiKey) return { ok: true };
  const presented = extractBearerToken(request);
  if (!presented) {
    return {
      ok: false,
      response: Response.json(
        { error: { code: "unauthorized", message: "Missing credentials. Pass Authorization: Bearer <token> or X-API-Key." } },
        { status: 401 },
      ),
    };
  }
  if (!(await constantTimeEqual(presented, expectedApiKey))) {
    return {
      ok: false,
      response: Response.json(
        { error: { code: "forbidden", message: "Invalid credentials." } },
        { status: 403 },
      ),
    };
  }
  return { ok: true };
}

/**
 * Strict CORS origin resolution: defaults to `https://ugadocs.dev` + explicit ALLOWED_ORIGINS.
 */
export function resolveCorsOrigin(requestOrigin: string | null, allowedOriginsEnv?: string): string {
  const defaults = ["https://ugadocs.dev", "https://www.ugadocs.dev"];
  const extra = (allowedOriginsEnv || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const allowed = new Set([...defaults, ...extra]);
  if (allowed.has("*")) return requestOrigin || "*";
  if (requestOrigin && allowed.has(requestOrigin)) return requestOrigin;
  return "https://ugadocs.dev";
}

// ---------------------------------------------------------------------------
// Per-Actor / Per-IP Sliding-Window Edge Rate Limiter
// ---------------------------------------------------------------------------

interface RateBucket {
  count: number;
  resetAt: number;
}

const rateBuckets = new Map<string, RateBucket>();

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSec: number;
}

export function checkRateLimit(
  actorKey: string,
  tier: "api" | "ai" | "mcp" | "codemode" | "auth",
  customLimit?: number,
): RateLimitResult {
  const defaults: Record<typeof tier, { limit: number; windowMs: number }> = {
    api: { limit: 120, windowMs: 60_000 },
    ai: { limit: 30, windowMs: 60_000 },
    mcp: { limit: 90, windowMs: 60_000 },
    codemode: { limit: 30, windowMs: 60_000 },
    auth: { limit: 20, windowMs: 60_000 },
  };
  const cfg = defaults[tier];
  const limit = customLimit && customLimit > 0 ? customLimit : cfg.limit;
  const now = Date.now();
  const key = `${tier}:${actorKey}`;

  // Bound map size to prevent memory growth under DDoS
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) {
      if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }

  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + cfg.windowMs };
    rateBuckets.set(key, bucket);
  }

  bucket.count += 1;
  const allowed = bucket.count <= limit;
  const remaining = Math.max(0, limit - bucket.count);
  const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
  return { allowed, limit, remaining, resetAt: bucket.resetAt, retryAfterSec };
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64UrlEncode(str: string): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(str));
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
