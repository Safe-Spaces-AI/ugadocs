// SPDX-License-Identifier: Apache-2.0
// In-memory R2 bucket used by the unit tests. Mirrors the subset of the R2 API
// the storage and document services use, including custom metadata and httpEtag.

export interface StoredObject {
  bytes: Uint8Array;
  contentType?: string;
  contentDisposition?: string;
  customMetadata?: Record<string, string>;
  uploaded: Date;
  etag: string;
}

export class FakeR2 {
  readonly objects = new Map<string, StoredObject>();
  readonly calls: { put: string[]; get: string[]; delete: string[] } = { put: [], get: [], delete: [] };

  async put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: { httpMetadata?: { contentType?: string; contentDisposition?: string }; customMetadata?: Record<string, string> },
  ): Promise<{ key: string; httpEtag: string }> {
    const bytes =
      typeof value === "string"
        ? new TextEncoder().encode(value)
        : value instanceof Uint8Array
          ? value
          : new Uint8Array(value);
    this.calls.put.push(key);
    this.objects.set(key, {
      bytes,
      contentType: options?.httpMetadata?.contentType,
      contentDisposition: options?.httpMetadata?.contentDisposition,
      customMetadata: options?.customMetadata,
      uploaded: new Date(),
      etag: `"${key.length}-etag"`,
    });
    return { key, httpEtag: `"${key.length}-etag"` };
  }

  async get(key: string): Promise<unknown> {
    this.calls.get.push(key);
    const object = this.objects.get(key);
    if (!object) return null;
    return {
      body: new Response(object.bytes).body,
      customMetadata: object.customMetadata,
      httpEtag: object.etag,
      size: object.bytes.byteLength,
      uploaded: object.uploaded,
      httpMetadata: { contentType: object.contentType },
      writeHttpMetadata(headers: Headers) {
        if (object.contentType) headers.set("Content-Type", object.contentType);
        if (object.contentDisposition) headers.set("Content-Disposition", object.contentDisposition);
      },
      arrayBuffer: async () => object.bytes.slice().buffer,
      text: async () => new TextDecoder().decode(object.bytes),
    };
  }

  async delete(key: string): Promise<void> {
    this.calls.delete.push(key);
    this.objects.delete(key);
  }

  async list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<unknown> {
    const prefix = options?.prefix ?? "";
    const limit = options?.limit ?? 1000;
    const matching = [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(0, limit);
    return {
      objects: matching.map(([key, object]) => ({
        key,
        size: object.bytes.byteLength,
        uploaded: object.uploaded,
        httpEtag: object.etag,
        httpMetadata: { contentType: object.contentType },
        customMetadata: object.customMetadata,
      })),
      truncated: false,
      cursor: undefined,
    };
  }
}
