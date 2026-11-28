// SPDX-License-Identifier: Apache-2.0
// UgaDocs-owned, principal-scoped Cloudflare R2 object storage.
//
// Keys are opaque and namespaced by the owning principal, so an object id alone
// never reveals or reaches another account's data:
//   users/<owner>/files/<fileId>
//   docs/<documentId>/content/r<revision>.<ext>   (written by the document service)
//   rooms/<roomDoId>/snapshots/<revision>.bin     (written by the room DO)
//   rooms/<roomDoId>/versions/<versionId>.bin     (written by the room DO)
//
// Uploads are bounded and type-checked here; the D1 `object_metadata` row is
// written by the caller so a failed metadata write can clean the object up.

import { randomId, sha256Hex } from "../security.ts";

/** 25 MiB keeps a single request well inside Worker memory and R2 practice. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const ALLOWED_TYPE_PREFIXES = [
  "text/",
  "image/",
  "audio/",
  "video/",
  "application/pdf",
  "application/json",
  "application/xml",
  "application/zip",
  "application/octet-stream",
  "application/msword",
  "application/vnd.openxmlformats-officedocument",
  "application/vnd.oasis.opendocument",
  "application/rtf",
];

export function isAllowedContentType(contentType: string): boolean {
  const normalized = (contentType || "").split(";")[0].trim().toLowerCase();
  if (!normalized) return true; // defaulted to octet-stream by the caller
  return ALLOWED_TYPE_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function bucket(env: Env): R2Bucket | null {
  return env.UGADOCS_R2 ?? null;
}

function unavailable(): Response {
  return Response.json(
    { error: { code: "storage_not_configured", message: "The UgaDocs R2 bucket binding UGADOCS_R2 is not configured." } },
    { status: 503 },
  );
}

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100) || "unknown";
}

export function fileKey(ownerId: string, id: string): string {
  return `users/${safeSegment(ownerId)}/files/${safeSegment(id)}`;
}

export interface R2UploadResult {
  ok: boolean;
  status: number;
  data: {
    id?: string;
    name?: string;
    size?: number;
    mimeType?: string;
    storage?: string;
    r2Key?: string;
    etag?: string | null;
    checksum?: string;
    error?: { code: string; message: string };
  };
}

export async function r2ListFiles(
  env: Env,
  ownerId: string,
  cursor?: string | null,
  limit = 100,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const b = bucket(env);
  if (!b) return { ok: false, status: 503, data: { error: { code: "storage_not_configured", message: "UGADOCS_R2 is not configured." } } };
  const options: { prefix: string; limit: number; cursor?: string } = {
    prefix: `users/${safeSegment(ownerId)}/files/`,
    limit: Math.max(1, Math.min(1000, limit)),
  };
  if (cursor) options.cursor = cursor;
  const listed = await b.list(options);
  return {
    ok: true,
    status: 200,
    data: {
      files: listed.objects.map((o) => ({
        id: o.key.split("/").pop() || "",
        name: o.customMetadata?.filename || o.key.split("/").pop() || "file",
        size: o.size,
        mimeType: o.httpMetadata?.contentType || "application/octet-stream",
        createdAt: o.uploaded.toISOString(),
        etag: o.httpEtag,
      })),
      truncated: listed.truncated,
      cursor: listed.truncated ? listed.cursor : null,
    },
  };
}

export async function r2UploadFile(
  env: Env,
  ownerId: string,
  bytes: ArrayBuffer,
  filename: string,
  contentType = "application/octet-stream",
): Promise<R2UploadResult> {
  const b = bucket(env);
  if (!b) {
    return { ok: false, status: 503, data: { error: { code: "storage_not_configured", message: "UGADOCS_R2 is not configured." } } };
  }
  if (bytes.byteLength === 0) {
    return { ok: false, status: 400, data: { error: { code: "empty_file", message: "Request body is empty." } } };
  }
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      status: 413,
      data: { error: { code: "file_too_large", message: `Uploads are limited to ${MAX_UPLOAD_BYTES} bytes.` } },
    };
  }
  if (!isAllowedContentType(contentType)) {
    return {
      ok: false,
      status: 415,
      data: { error: { code: "unsupported_media_type", message: `Content type "${contentType}" is not accepted.` } },
    };
  }
  const id = randomId("file");
  const safeName = filename.replace(/[\\/\r\n\0]/g, "_").slice(0, 255) || "upload.bin";
  const key = fileKey(ownerId, id);
  const checksum = await sha256HexBytes(bytes);
  const put = await b.put(key, bytes, {
    httpMetadata: {
      contentType: contentType.slice(0, 255),
      contentDisposition: `attachment; filename="${safeName.replace(/["\\]/g, "_")}"`,
    },
    customMetadata: { ownerId, filename: safeName, checksum },
  });
  return {
    ok: true,
    status: 201,
    data: {
      id,
      name: safeName,
      size: bytes.byteLength,
      mimeType: contentType,
      storage: "cloudflare-r2",
      r2Key: key,
      etag: put?.httpEtag ?? null,
      checksum,
    },
  };
}

export async function r2DownloadFile(env: Env, ownerId: string, id: string): Promise<Response> {
  const b = bucket(env);
  if (!b) return unavailable();
  const key = fileKey(ownerId, id);
  const object = await b.get(key);
  if (!object || object.customMetadata?.ownerId !== ownerId) {
    return Response.json({ error: { code: "not_found", message: "File not found." } }, { status: 404 });
  }
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Ugadocs-Storage", "cloudflare-r2");
  headers.set("Content-Disposition", headers.get("Content-Disposition") ?? "attachment");
  return new Response(object.body, { headers });
}

export async function r2DeleteFile(
  env: Env,
  ownerId: string,
  id: string,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const b = bucket(env);
  if (!b) return { ok: false, status: 503, data: { error: { code: "storage_not_configured", message: "UGADOCS_R2 is not configured." } } };
  const key = fileKey(ownerId, id);
  const object = await b.get(key);
  if (!object || object.customMetadata?.ownerId !== ownerId) {
    return { ok: false, status: 404, data: { error: { code: "not_found", message: "File not found." } } };
  }
  await b.delete(key);
  return { ok: true, status: 200, data: { deleted: true, id, r2Key: key } };
}

export async function serveWasmFromR2(request: Request, env: Env, key: string): Promise<Response> {
  const b = bucket(env);
  if (!b) return unavailable();
  const object = await b.get(key);
  if (!object) return new Response("WASM asset not found in UgaDocs R2.", { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Content-Type", "application/wasm");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("ETag", object.httpEtag);
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}

async function sha256HexBytes(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
