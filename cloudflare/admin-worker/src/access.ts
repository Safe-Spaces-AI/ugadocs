// SPDX-License-Identifier: Apache-2.0
// Cryptographic Cloudflare Access (Zero Trust) JWT verifier for Workers.
// Verifies RS256 signatures against `https://<TEAM_DOMAIN>/cdn-cgi/access/certs`
// and validates `iss`, `aud`, `exp`, and `nbf` claims using Web Crypto.

export interface AccessVerifyEnv {
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  REQUIRE_CF_ACCESS?: string;
}

export interface AccessVerifyResult {
  enforced: boolean;
  verified: boolean;
  email: string | null;
  sub: string | null;
  reason?: string;
}

interface JwkWithKid extends JsonWebKey {
  kid?: string;
  alg?: string;
}

interface JwksResponse {
  keys?: JwkWithKid[];
}

const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;
let jwksCache: { teamDomain: string; fetchedAt: number; keys: JwkWithKid[] } | null = null;

export function clearJwksCache(): void {
  jwksCache = null;
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeJwtPart<T>(part: string): T {
  const bytes = base64UrlToBytes(part);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

function normalizeTeamDomain(raw: string): string {
  return raw.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

function extractAccessToken(request: Request): string | null {
  const header = request.headers.get("Cf-Access-Jwt-Assertion") || request.headers.get("cf-access-jwt-assertion");
  if (header && header.trim()) return header.trim();
  const cookie = request.headers.get("Cookie") || "";
  const match = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function fetchJwks(teamDomain: string, forceRefresh: boolean, fetchImpl: typeof fetch): Promise<JwkWithKid[]> {
  const now = Date.now();
  if (!forceRefresh && jwksCache && jwksCache.teamDomain === teamDomain && now - jwksCache.fetchedAt < JWKS_CACHE_TTL_MS) {
    return jwksCache.keys;
  }
  const resp = await fetchImpl(`https://${teamDomain}/cdn-cgi/access/certs`, {
    headers: { Accept: "application/json" },
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch Cloudflare Access JWKS (HTTP ${resp.status}).`);
  }
  const data = (await resp.json()) as JwksResponse;
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache = { teamDomain, fetchedAt: now, keys };
  return keys;
}

export async function verifyCloudflareAccess(
  request: Request,
  env: AccessVerifyEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<AccessVerifyResult> {
  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN ? normalizeTeamDomain(env.CF_ACCESS_TEAM_DOMAIN) : "";
  const aud = (env.CF_ACCESS_AUD || "").trim();
  const headerEmail = request.headers.get("Cf-Access-Authenticated-User-Email")?.trim() || null;
  const token = extractAccessToken(request);

  // If full cryptographic verification is not yet configured with TEAM_DOMAIN + AUD:
  if (!teamDomain || !aud) {
    const requireHeader = String(env.REQUIRE_CF_ACCESS || "").toLowerCase() === "true";
    if (requireHeader && !token) {
      return {
        enforced: true,
        verified: false,
        email: null,
        sub: null,
        reason: "Missing Cloudflare Access JWT assertion header.",
      };
    }
    return {
      enforced: false,
      verified: Boolean(token),
      email: headerEmail,
      sub: null,
      reason: token ? "Edge Access header present (set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD for Worker-side RS256 verification)." : "Zero Trust Worker verification not configured.",
    };
  }

  if (!token) {
    return {
      enforced: true,
      verified: false,
      email: null,
      sub: null,
      reason: "Missing Cf-Access-Jwt-Assertion header.",
    };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return { enforced: true, verified: false, email: null, sub: null, reason: "Malformed Access JWT." };
  }

  let header: { alg?: string; kid?: string };
  let payload: { iss?: string; aud?: string | string[]; exp?: number; nbf?: number; email?: string; sub?: string };
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
  } catch {
    return { enforced: true, verified: false, email: null, sub: null, reason: "Could not decode Access JWT." };
  }

  if (header.alg !== "RS256") {
    return { enforced: true, verified: false, email: null, sub: null, reason: `Unsupported Access JWT alg "${header.alg || "none"}".` };
  }

  const expectedIss = `https://${teamDomain}`;
  if (payload.iss !== expectedIss) {
    return { enforced: true, verified: false, email: null, sub: null, reason: "Access JWT issuer mismatch." };
  }

  const audList = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (!audList.includes(aud)) {
    return { enforced: true, verified: false, email: null, sub: null, reason: "Access JWT audience mismatch." };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || nowSec >= payload.exp) {
    return { enforced: true, verified: false, email: null, sub: null, reason: "Access JWT has expired." };
  }
  if (typeof payload.nbf === "number" && nowSec < payload.nbf) {
    return { enforced: true, verified: false, email: null, sub: null, reason: "Access JWT is not yet valid." };
  }

  let keys: JwkWithKid[];
  try {
    keys = await fetchJwks(teamDomain, false, fetchImpl);
  } catch (err) {
    return { enforced: true, verified: false, email: null, sub: null, reason: err instanceof Error ? err.message : String(err) };
  }

  let jwk = header.kid ? keys.find((k) => k.kid === header.kid) : keys[0];
  if (!jwk && header.kid) {
    try {
      keys = await fetchJwks(teamDomain, true, fetchImpl);
      jwk = keys.find((k) => k.kid === header.kid);
    } catch {
      jwk = undefined;
    }
  }
  if (!jwk) {
    return { enforced: true, verified: false, email: null, sub: null, reason: "Signing key not found in Cloudflare Access JWKS." };
  }

  try {
    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const signature = base64UrlToBytes(parts[2]);
    const validSig = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, signature, signingInput);
    if (!validSig) {
      return { enforced: true, verified: false, email: null, sub: null, reason: "Access JWT signature verification failed." };
    }
  } catch {
    return { enforced: true, verified: false, email: null, sub: null, reason: "Cryptographic verification error." };
  }

  return {
    enforced: true,
    verified: true,
    email: payload.email || headerEmail,
    sub: payload.sub || null,
  };
}
