// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from "vitest";
import { r2DeleteFile, r2DownloadFile, r2ListFiles, r2UploadFile } from "../src/storage/r2.ts";

function mockBucket() {
  return {
    put: vi.fn(async (..._args: unknown[]) => ({ key: "ignored" })),
    list: vi.fn(async (..._args: unknown[]) => ({
      objects: [{
        key: "users/user_a/files/file_a",
        size: 4,
        uploaded: new Date("2026-01-01T00:00:00.000Z"),
        httpEtag: '"etag"',
        httpMetadata: { contentType: "text/plain" },
        customMetadata: { ownerId: "user_a", filename: "note.txt" },
      }],
      truncated: false,
      cursor: undefined,
    })),
    get: vi.fn(async (..._args: unknown[]) => ({
      body: new Response("data").body,
      customMetadata: { ownerId: "user_a", filename: "note.txt" },
      httpEtag: '"etag"',
      writeHttpMetadata(headers: Headers) { headers.set("Content-Type", "text/plain"); },
    })),
    delete: vi.fn(async () => undefined),
  };
}

describe("UgaDocs R2 file storage", () => {
  it("writes uploads under a principal-specific prefix", async () => {
    const bucket = mockBucket();
    const env = { UGADOCS_R2: bucket } as unknown as Env;
    const result = await r2UploadFile(env, "user/a", new TextEncoder().encode("test").buffer as ArrayBuffer, "note.txt", "text/plain");
    expect(result.ok).toBe(true);
    const key = String(bucket.put.mock.calls[0]?.[0]);
    expect(key).toMatch(/^users\/user_a\/files\/file_/);
    expect(bucket.put.mock.calls[0]?.[2]).toMatchObject({ customMetadata: { ownerId: "user/a", filename: "note.txt" } });
  });

  it("lists only the authenticated principal's prefix", async () => {
    const bucket = mockBucket();
    const env = { UGADOCS_R2: bucket } as unknown as Env;
    const result = await r2ListFiles(env, "user_a");
    expect(bucket.list).toHaveBeenCalledWith({ prefix: "users/user_a/files/", limit: 100 });
    expect(result).toMatchObject({ ok: true, status: 200, data: { files: [{ id: "file_a", name: "note.txt", size: 4 }] } });
  });

  it("does not allow one principal to download another principal's object", async () => {
    const bucket = mockBucket();
    const env = { UGADOCS_R2: bucket } as unknown as Env;
    const response = await r2DownloadFile(env, "user_b", "file_a");
    expect(response.status).toBe(404);
  });

  it("does not delete an object owned by another principal", async () => {
    const bucket = mockBucket();
    const env = { UGADOCS_R2: bucket } as unknown as Env;
    const result = await r2DeleteFile(env, "user_b", "file_a");
    expect(result.status).toBe(404);
    expect(bucket.delete).not.toHaveBeenCalled();
  });
});
