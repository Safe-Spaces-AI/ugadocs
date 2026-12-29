// SPDX-License-Identifier: Apache-2.0
// Peak usage, concurrency, and resilience stress tests for Google Drive batch
// imports, concurrent organize batches, and burst request handling.

import { describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));
import worker from "../src/index.ts";
import { D1Store } from "../src/db/d1.ts";
import { DocumentsService } from "../src/documents/service.ts";
import { handleGoogleDriveImportRequest } from "../src/gdrive.ts";
import { SqliteD1 } from "./helpers/d1-sqlite.ts";
import { FakeR2 } from "./helpers/fake-r2.ts";

async function seedPeakEnv() {
  const db = new SqliteD1();
  const store = new D1Store(db as unknown as D1Database);
  const r2 = new FakeR2();

  const alice = await store.createUser({
    email: "alice@ugadocs.dev",
    name: "Alice",
    initials: "AL",
    color: "#1a73e8",
    role: "owner",
    platformRole: "user",
    passwordHash: "h",
    passwordSalt: "s",
  });
  const wsPersonal = await store.createWorkspace({
    id: "ws_personal",
    name: "Personal",
    kind: "personal",
    ownerUserId: alice.id,
  });
  await store.addWorkspaceMember({ workspaceId: wsPersonal.id, userId: alice.id, role: "owner" });

  const wsArchive = await store.createWorkspace({
    id: "ws_archive",
    name: "Archive",
    kind: "team",
    ownerUserId: alice.id,
  });
  await store.addWorkspaceMember({ workspaceId: wsArchive.id, userId: alice.id, role: "owner" });

  const session = await store.createSession(alice.id, "stress-test", "127.0.0.1", 3600);
  const docs = new DocumentsService(store, r2 as unknown as R2Bucket, null);
  const env = {
    UGADOCS_DB: db as unknown as D1Database,
    UGADOCS_R2: r2 as unknown as R2Bucket,
  } as unknown as Env;

  return { store, docs, env, alice, wsPersonal, wsArchive, token: session.token };
}

describe("Peak usage, concurrency, and resilience stress tests", () => {
  it("handles 20-file Google Drive batch with bounded concurrency, transient 502 retry, and isolated failures", async () => {
    const fileIds = Array.from({ length: 20 }, (_, i) => `1PeakFileId_${String(i).padStart(2, "0")}_abcdef`);
    const attempts = new Map<string, number>();
    let inFlight = 0;
    let maxInFlight = 0;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((r) => setTimeout(r, 5));
        const idMatch = fileIds.find((id) => url.includes(id)) || "unknown";
        const count = (attempts.get(idMatch) || 0) + 1;
        attempts.set(idMatch, count);

        // File 03 fails once with transient 502 then succeeds on retry
        if (idMatch.includes("_03_") && count === 1) {
          return new Response("Bad Gateway", { status: 502 });
        }
        // File 07 permanently fails with 503 (must be isolated, not abort the rest)
        if (idMatch.includes("_07_")) {
          return new Response("Service Unavailable", { status: 503 });
        }
        if (url.includes("fields=id,name,mimeType")) {
          return Response.json({
            id: idMatch,
            name: `${idMatch}.docx`,
            mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          });
        }
        return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), {
          status: 200,
          headers: {
            "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          },
        });
      } finally {
        inFlight -= 1;
      }
    };

    const concurrency = 2;
    let cursor = 0;
    let succeeded = 0;
    let failed = 0;

    const runOne = async (fileId: string) => {
      const req = new Request("https://ugadocs.dev/api/v1/import/google-drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileId, accessToken: "ya29.test-token" }),
      });
      const res = await handleGoogleDriveImportRequest(req, mockFetch);
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`) as Error & { status?: number };
        err.status = res.status;
        throw err;
      }
      return res;
    };

    const workerTask = async () => {
      while (cursor < fileIds.length) {
        const fileId = fileIds[cursor++];
        try {
          try {
            await runOne(fileId);
          } catch (err) {
            const status = (err as { status?: number })?.status || 0;
            if (status >= 500) {
              await runOne(fileId);
            } else {
              throw err;
            }
          }
          succeeded += 1;
        } catch {
          failed += 1;
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => workerTask()));

    expect(maxInFlight).toBeLessThanOrEqual(concurrency);
    expect(succeeded).toBe(19);
    expect(failed).toBe(1);
    expect(attempts.get(fileIds[3])).toBeGreaterThanOrEqual(2);
    expect(attempts.get(fileIds[7])).toBeGreaterThanOrEqual(2);
  });

  it("handles concurrent POST /api/v1/documents/organize batches without data loss", async () => {
    const { store, docs, env, alice, wsPersonal, wsArchive, token } = await seedPeakEnv();
    const createdIds: string[] = [];
    for (let i = 0; i < 16; i += 1) {
      const doc = await docs.createDocument({
        workspaceId: wsPersonal.id,
        title: `Batch Doc ${i}`,
        content: `Body ${i}`,
        createdBy: alice.id,
        actor: alice.name,
      });
      createdIds.push(doc.id);
    }

    // Split into 4 concurrent batches of 4 documents each
    const batches = [0, 4, 8, 12].map((start, batchIdx) => {
      const slice = createdIds.slice(start, start + 4);
      const req = new Request("https://ugadocs.dev/api/v1/documents/organize", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          documentIds: slice,
          targetWorkspaceId: wsArchive.id,
          folder: `batch-${batchIdx}`,
        }),
      });
      return worker.fetch(req, env, {
        waitUntil: () => {},
        passThroughOnException: () => {},
      } as unknown as ExecutionContext);
    });

    const responses = await Promise.all(batches);
    for (const res of responses) {
      expect(res.status).toBe(200);
      const body = (await res.json()) as { updated: unknown[]; failed: unknown[] };
      expect(body.updated.length).toBe(4);
      expect(body.failed.length).toBe(0);
    }

    for (let i = 0; i < createdIds.length; i += 1) {
      const row = await store.getDocumentById(createdIds[i]);
      expect(row?.workspace_id).toBe(wsArchive.id);
      const expectedTag = `batch-${Math.floor(i / 4)}`;
      expect(JSON.parse(row?.tags_json || "[]")).toContain(expectedTag);
    }
  });

  it("handles burst peak-usage requests cleanly with zero 500 errors and enforces batch size limit", async () => {
    const { docs, env, alice, wsPersonal, token } = await seedPeakEnv();
    const doc = await docs.createDocument({
      workspaceId: wsPersonal.id,
      title: "Burst Target",
      content: "Peak test",
      createdBy: alice.id,
      actor: alice.name,
    });

    // 1. Oversized batch (> 50 docs) must be rejected cleanly with 400
    const oversizedReq = new Request("https://ugadocs.dev/api/v1/documents/organize", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        documentIds: Array.from({ length: 51 }, (_, i) => `doc_overflow_${i}`),
        folder: "overflow",
      }),
    });
    const oversizedRes = await worker.fetch(oversizedReq, env, {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext);
    expect(oversizedRes.status).toBe(400);

    // 2. Burst of 25 concurrent valid requests must return 200 or 429 (never 500)
    const burst = Array.from({ length: 25 }, (_, i) => {
      const req = new Request("https://ugadocs.dev/api/v1/documents/organize", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          documentIds: [doc.id],
          folder: `burst-${i % 3}`,
        }),
      });
      return worker.fetch(req, env, {
        waitUntil: () => {},
        passThroughOnException: () => {},
      } as unknown as ExecutionContext);
    });

    const results = await Promise.all(burst);
    for (const res of results) {
      expect([200, 409, 429]).toContain(res.status);
    }
    expect(results.some((r) => r.status === 200)).toBe(true);
  });
});
