// SPDX-License-Identifier: Apache-2.0
// Dedicated Superadmin & CMS Worker (`ugadocs-admin.port-4.workers.dev`).
// Isolated on its own workers.dev URL, never exposed under ugadocs.dev/admin.

interface AdminWorkerEnv {
  ASSETS: Fetcher;
  UGADOCS_API_ORIGIN: string;
}

export default {
  async fetch(request: Request, env: AdminWorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    // Proxy authenticated admin, auth, and CMS API calls server-side to ugadocs.dev.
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

      const respHeaders = new Headers(upstream.headers);
      respHeaders.set("Cache-Control", "no-store");
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: respHeaders,
      });
    }

    return env.ASSETS.fetch(request);
  },
};
