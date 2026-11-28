// SPDX-License-Identifier: Apache-2.0
// UgaDocs-owned, principal-scoped Cloudflare R2 object storage.

import { randomId } from "../security.ts";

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

function fileKey(ownerId: string, id: string): string {
  return `users/${safeSegment(ownerId)}/files/${safeSegment(id)}`;
}

export async function r2ListFiles(env: Env, ownerId: string): Promise<{ ok: boolean; status: number; data: unknown }> {
  const b = bucket(env);
  if (!b) return { ok: false, status: 503, data: { error: { code: "storage_not_configured", message: "UGADOCS_R2 is not configured." } } };
  const listed = await b.list({ prefix: `users/${safeSegment(ownerId)}/files/`, limit: 100 });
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
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const b = bucket(env);
  if (!b) return { ok: false, status: 503, data: { error: { code: "storage_not_configured", message: "UGADOCS_R2 is not configured." } } };
  const id = randomId("file");
  const safeName = filename.replace(/[\\/\r\n\0]/g, "_").slice(0, 255) || "upload.bin";
  const key = fileKey(ownerId, id);
  await b.put(key, bytes, {
    httpMetadata: { contentType: contentType.slice(0, 255), contentDisposition: `attachment; filename="${safeName.replace(/["\\]/g, "_")}"` },
    customMetadata: { ownerId, filename: safeName },
  });
  return { ok: true, status: 201, data: { id, name: safeName, size: bytes.byteLength, mimeType: contentType, storage: "cloudflare-r2" } };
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
  return { ok: true, status: 200, data: { deleted: true, id } };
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
