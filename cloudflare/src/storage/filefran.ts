// SPDX-License-Identifier: Apache-2.0
// Server-side FileFran storage adapter (https://filefran.safespaceshub.com).
// All browser traffic stays on ugadocs.dev; FILEFRAN_API_KEY never leaves the Worker.

export interface FileFranConfig {
  baseUrl: string;
  apiKey?: string;
}

export interface FileFranFile {
  id: string;
  name?: string;
  filename?: string;
  mimeType?: string;
  size?: number;
  url?: string;
  createdAt?: string;
}

export function getFileFranConfig(env: Env): FileFranConfig {
  return {
    baseUrl: (env.FILEFRAN_BASE_URL || "https://filefran.safespaceshub.com").replace(/\/+$/, ""),
    apiKey: env.FILEFRAN_API_KEY,
  };
}

function authHeaders(apiKey: string, extra: Record<string, string> = {}): Headers {
  const h = new Headers(extra);
  h.set("Authorization", `Bearer ${apiKey}`);
  h.set("X-API-KEY", apiKey);
  return h;
}

export function isFileFranConfigured(env: Env): boolean {
  return Boolean(env.FILEFRAN_API_KEY && env.FILEFRAN_API_KEY.trim().length > 0);
}

export async function fileFranListFiles(
  env: Env,
  query = "",
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const cfg = getFileFranConfig(env);
  if (!cfg.apiKey) {
    return {
      ok: false,
      status: 503,
      data: {
        error: {
          code: "storage_not_configured",
          message: "FILEFRAN_API_KEY secret is not configured. Run `npx wrangler secret put FILEFRAN_API_KEY`.",
        },
      },
    };
  }
  const qs = query ? `?${query}` : "";
  const resp = await fetch(`${cfg.baseUrl}/api/v1/files${qs}`, {
    headers: authHeaders(cfg.apiKey, { Accept: "application/json" }),
  });
  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, data };
}

export async function fileFranUploadFile(
  env: Env,
  fileBytes: ArrayBuffer | Uint8Array,
  filename: string,
  contentType = "application/octet-stream",
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const cfg = getFileFranConfig(env);
  if (!cfg.apiKey) {
    return {
      ok: false,
      status: 503,
      data: {
        error: {
          code: "storage_not_configured",
          message: "FILEFRAN_API_KEY secret is not configured. Run `npx wrangler secret put FILEFRAN_API_KEY`.",
        },
      },
    };
  }
  const form = new FormData();
  const blobPart = fileBytes instanceof Uint8Array ? new Uint8Array(fileBytes) : fileBytes;
  form.append("file", new Blob([blobPart], { type: contentType }), filename);

  const resp = await fetch(`${cfg.baseUrl}/api/v1/files/upload`, {
    method: "POST",
    headers: authHeaders(cfg.apiKey),
    body: form,
  });
  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, data };
}

export async function fileFranDownloadFile(
  env: Env,
  fileId: string,
  options: { contentTypeOverride?: string; immutableCache?: boolean } = {},
): Promise<Response> {
  const cfg = getFileFranConfig(env);
  if (!cfg.apiKey) {
    return Response.json(
      {
        error: {
          code: "storage_not_configured",
          message: "FILEFRAN_API_KEY secret is not configured.",
        },
      },
      { status: 503 },
    );
  }

  const resp = await fetch(`${cfg.baseUrl}/api/v1/files/${encodeURIComponent(fileId)}/download`, {
    headers: authHeaders(cfg.apiKey),
  });
  if (!resp.ok) {
    return new Response(resp.body, { status: resp.status, statusText: resp.statusText });
  }

  const headers = new Headers();
  headers.set(
    "Content-Type",
    options.contentTypeOverride || resp.headers.get("Content-Type") || "application/octet-stream",
  );
  const disp = resp.headers.get("Content-Disposition");
  if (disp) headers.set("Content-Disposition", disp);
  headers.set(
    "Cache-Control",
    options.immutableCache ? "public, max-age=31536000, immutable" : "private, max-age=60",
  );
  headers.set("X-Ugadocs-Storage", "filefran");
  return new Response(resp.body, { status: 200, headers });
}

export async function fileFranDeleteFile(
  env: Env,
  fileId: string,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const cfg = getFileFranConfig(env);
  if (!cfg.apiKey) {
    return {
      ok: false,
      status: 503,
      data: { error: { code: "storage_not_configured", message: "FILEFRAN_API_KEY secret is not configured." } },
    };
  }
  const resp = await fetch(`${cfg.baseUrl}/api/v1/files/${encodeURIComponent(fileId)}`, {
    method: "DELETE",
    headers: authHeaders(cfg.apiKey),
  });
  const data = await resp.json().catch(() => ({ deleted: resp.ok }));
  return { ok: resp.ok, status: resp.status, data };
}

/**
 * Stream an immutable WASM artifact from FileFran through Cloudflare's edge cache
 * so repeat loads serve directly from ugadocs.dev edge without burning FileFran bandwidth.
 */
export async function serveWasmViaFileFranCached(
  request: Request,
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  fileId: string,
): Promise<Response> {
  const cache = (caches as unknown as { default?: Cache }).default;
  const cacheKey = new Request(request.url, { method: "GET" });
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const live = await fileFranDownloadFile(env, fileId, {
    contentTypeOverride: "application/wasm",
    immutableCache: true,
  });

  if (live.ok && cache) {
    ctx.waitUntil(cache.put(cacheKey, live.clone()));
  }
  return live;
}
