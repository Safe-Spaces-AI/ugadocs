// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it } from "vitest";
import { clearJwksCache, verifyCloudflareAccess } from "../admin-worker/src/access.ts";

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function encodeJson(obj: unknown): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
}

async function signRs256(privateKey: CryptoKey, header: Record<string, unknown>, payload: Record<string, unknown>): Promise<string> {
  const input = `${encodeJson(header)}.${encodeJson(payload)}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(input)),
  );
  return `${input}.${toBase64Url(sig)}`;
}

describe("Cloudflare Access (Zero Trust) RS256 JWT verification", () => {
  beforeEach(() => {
    clearJwksCache();
  });

  it("accepts a valid RS256 Cloudflare Access JWT and rejects tampered, expired, or wrong-aud tokens", async () => {
    const keyPair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;

    const publicJwk = { ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)), kid: "test-kid-1", alg: "RS256" };
    const mockFetch = (async () =>
      new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    const env = {
      CF_ACCESS_TEAM_DOMAIN: "ugadocs.cloudflareaccess.com",
      CF_ACCESS_AUD: "aud-tag-1234567890",
    };

    const now = Math.floor(Date.now() / 1000);
    const validJwt = await signRs256(
      keyPair.privateKey,
      { alg: "RS256", kid: "test-kid-1" },
      {
        iss: "https://ugadocs.cloudflareaccess.com",
        aud: ["aud-tag-1234567890"],
        exp: now + 300,
        nbf: now - 10,
        email: "superadmin@ugadocs.dev",
        sub: "user-sub-1",
      },
    );

    const okRes = await verifyCloudflareAccess(
      new Request("https://ugadocs-admin.port-4.workers.dev/", {
        headers: { "Cf-Access-Jwt-Assertion": validJwt },
      }),
      env,
      mockFetch,
    );
    expect(okRes).toEqual({
      enforced: true,
      verified: true,
      email: "superadmin@ugadocs.dev",
      sub: "user-sub-1",
    });

    // Tampered payload fails signature check
    const parts = validJwt.split(".");
    const tampered = `${parts[0]}.${encodeJson({
      iss: "https://ugadocs.cloudflareaccess.com",
      aud: ["aud-tag-1234567890"],
      exp: now + 300,
      email: "attacker@evil.example",
    })}.${parts[2]}`;
    const tamperedRes = await verifyCloudflareAccess(
      new Request("https://ugadocs-admin.port-4.workers.dev/", {
        headers: { "Cf-Access-Jwt-Assertion": tampered },
      }),
      env,
      mockFetch,
    );
    expect(tamperedRes.verified).toBe(false);
    expect(tamperedRes.reason).toContain("signature");

    // Wrong audience fails
    const wrongAudJwt = await signRs256(
      keyPair.privateKey,
      { alg: "RS256", kid: "test-kid-1" },
      {
        iss: "https://ugadocs.cloudflareaccess.com",
        aud: ["other-app-aud"],
        exp: now + 300,
        email: "superadmin@ugadocs.dev",
      },
    );
    const wrongAudRes = await verifyCloudflareAccess(
      new Request("https://ugadocs-admin.port-4.workers.dev/", {
        headers: { "Cf-Access-Jwt-Assertion": wrongAudJwt },
      }),
      env,
      mockFetch,
    );
    expect(wrongAudRes.verified).toBe(false);
    expect(wrongAudRes.reason).toContain("audience");

    // Expired JWT fails
    const expiredJwt = await signRs256(
      keyPair.privateKey,
      { alg: "RS256", kid: "test-kid-1" },
      {
        iss: "https://ugadocs.cloudflareaccess.com",
        aud: ["aud-tag-1234567890"],
        exp: now - 60,
        email: "superadmin@ugadocs.dev",
      },
    );
    const expiredRes = await verifyCloudflareAccess(
      new Request("https://ugadocs-admin.port-4.workers.dev/", {
        headers: { "Cf-Access-Jwt-Assertion": expiredJwt },
      }),
      env,
      mockFetch,
    );
    expect(expiredRes.verified).toBe(false);
    expect(expiredRes.reason).toContain("expired");

    // Missing header fails when enforced
    const missingRes = await verifyCloudflareAccess(
      new Request("https://ugadocs-admin.port-4.workers.dev/"),
      env,
      mockFetch,
    );
    expect(missingRes.enforced).toBe(true);
    expect(missingRes.verified).toBe(false);
  });
});
