// SPDX-License-Identifier: Apache-2.0
// Dedicated Superadmin & CMS Worker (`ugadocs-admin.port-4.workers.dev`).
// Isolated on its own workers.dev URL, never exposed under ugadocs.dev/admin.
// Supports cryptographic Cloudflare Access (Zero Trust) JWT verification.

import { verifyCloudflareAccess, type AccessVerifyEnv } from "./access.ts";

interface AdminWorkerEnv extends AccessVerifyEnv {
  ASSETS: Fetcher;
  UGADOCS_API_ORIGIN: string;
}

const SECURITY_HEADERS: Record<string, string> = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

function withSecurityHeaders(resp: Response): Response {
  const headers = new Headers(resp.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: AdminWorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    // 1. Verify Cloudflare Access (Zero Trust) JWT assertion on every request.
    const zt = await verifyCloudflareAccess(request, env);
    if (zt.enforced && !zt.verified) {
      if (url.pathname.startsWith("/api/")) {
        return Response.json(
          {
            error: {
              code: "zero_trust_forbidden",
              category: "authorization",
              message: zt.reason || "Cloudflare Access Zero Trust verification failed.",
            },
          },
          { status: 403, headers: SECURITY_HEADERS },
        );
      }
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Access Denied</title></head><body style="font-family:system-ui,sans-serif;padding:48px;max-width:520px;margin:auto;color:#111915;"><h1>Zero Trust Access Required</h1><p>${zt.reason || "This Superadmin Console is protected by Cloudflare Access."}</p></body></html>`,
        { status: 403, headers: { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS } },
      );
    }

    // 2. Expose Zero Trust verification status to the Admin Console UI.
    if (url.pathname === "/api/zero-trust/status") {
      return Response.json(
        {
          zeroTrust: {
            enforced: zt.enforced,
            verified: zt.verified,
            email: zt.email,
            mode: zt.enforced ? "worker-rs256" : zt.verified ? "edge-access" : "unconfigured",
          },
        },
        { status: 200, headers: SECURITY_HEADERS },
      );
    }

    // 3. Proxy authenticated admin, auth, and CMS API calls server-side to ugadocs.dev.
    if (url.pathname.startsWith("/api/")) {
      const target = new URL(url.pathname + url.search, env.UGADOCS_API_ORIGIN || "https://ugadocs.dev");
      const headers = new Headers();
      const auth = request.headers.get("Authorization");
      const ct = request.headers.get("Content-Type");
      const apiKey = request.headers.get("X-API-Key");
      if (auth) headers.set("Authorization", auth);
      if (ct) headers.set("Content-Type", ct);
      if (apiKey) headers.set("X-API-Key", apiKey);

      const upstream = await fetch(target.toString(), {
        method: request.method,
        headers,
        body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      });

      return withSecurityHeaders(upstream);
    }

    const assetResp = await env.ASSETS.fetch(request);
    return withSecurityHeaders(assetResp);
  },
};
