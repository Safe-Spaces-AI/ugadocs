// SPDX-License-Identifier: Apache-2.0
// External Storage / Database Sync Worker for Ugadocs Teams.
//
// Consumes `SyncJobMessage` events from Cloudflare Queues (`UGADOCS_SYNC_QUEUE`)
// or runs via `ctx.waitUntil` / manual admin trigger when no Queue binding is attached.
// Supports `s3-compatible`, `r2-external`, `postgres-http`, and `webhook-sync` targets.

import { isSafeHttpsEndpoint } from "./ai.ts";
import { decryptSecret } from "./crypto.ts";
import { D1Store } from "./db/d1.ts";
import { DocumentsService } from "./documents/service.ts";

export interface SyncJobMessage {
  workspaceId: string;
  documentId: string;
  revision: number;
  action: "upsert" | "delete";
  enqueuedAt: string;
}

export interface SyncExecutionResult {
  synced: boolean;
  skipped?: boolean;
  reason?: string;
  status?: number;
  targetKind?: string;
}

/**
 * Enqueue a document sync job to Cloudflare Queues if `UGADOCS_SYNC_QUEUE` is bound,
 * otherwise execute inline in the background (safe for free/standard Workers plans).
 */
export async function dispatchDocumentSync(
  env: Env,
  job: SyncJobMessage,
  ctx?: { waitUntil?: (promise: Promise<unknown>) => void },
): Promise<void> {
  const queue = (env as unknown as { UGADOCS_SYNC_QUEUE?: { send(msg: SyncJobMessage): Promise<void> } }).UGADOCS_SYNC_QUEUE;
  if (queue && typeof queue.send === "function") {
    await queue.send(job);
    return;
  }
  // Fallback when no Queue binding is attached: only run if the workspace actually has an enabled target.
  const run = async () => {
    const db = new D1Store(env.UGADOCS_DB);
    const target = await db.getWorkspaceStorageTarget(job.workspaceId);
    if (!target || !target.enabled) return;
    await processSyncJob(env, job);
  };
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(run().catch(() => undefined));
  } else {
    await run().catch(() => undefined);
  }
}

/**
 * Execute one sync job against the workspace's configured external storage / DB target.
 * Updates `last_sync_at` / `last_sync_status` in D1 and writes an audit event.
 */
export async function processSyncJob(
  env: Env,
  job: SyncJobMessage,
  fetchImpl: typeof fetch = fetch,
): Promise<SyncExecutionResult> {
  const db = new D1Store(env.UGADOCS_DB);
  const target = await db.getWorkspaceStorageTarget(job.workspaceId);
  if (!target || !target.enabled) {
    return { synced: false, skipped: true, reason: "no_enabled_storage_target" };
  }
  if (!isSafeHttpsEndpoint(target.endpoint_url)) {
    const reason = "blocked_unsafe_endpoint";
    await db.updateWorkspaceStorageSyncStatus(job.workspaceId, `error: ${reason}`).catch(() => undefined);
    return { synced: false, reason, targetKind: target.kind };
  }

  const credentials = await decryptSecret(
    target.credentials_enc,
    env.GRANT_SIGNING_SECRET,
    "storage-target",
  ).catch(() => null);

  const service = new DocumentsService(db, env.UGADOCS_R2 ?? null, () => null);
  const doc = job.action === "upsert" ? await service.getDocument(job.documentId) : null;
  const row = await db.getDocumentById(job.documentId, true);

  let resp: Response;
  try {
    if (target.kind === "s3-compatible" || target.kind === "r2-external") {
      const base = target.endpoint_url.replace(/\/+$/, "");
      const bucket = encodeURIComponent(target.bucket_or_schema);
      const objectUrl = `${base}/${bucket}/docs/${encodeURIComponent(job.documentId)}/r${job.revision}.json`;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Ugadocs-Workspace": job.workspaceId,
        "X-Ugadocs-Document": job.documentId,
        "X-Ugadocs-Revision": String(job.revision),
        ...(row?.checksum_sha256 ? { "X-Ugadocs-Checksum": row.checksum_sha256 } : {}),
        ...(credentials ? { Authorization: credentials.startsWith("AWS") || credentials.startsWith("Bearer ") ? credentials : `Bearer ${credentials}` } : {}),
      };
      resp = await fetchImpl(objectUrl, {
        method: job.action === "delete" ? "DELETE" : "PUT",
        headers,
        body:
          job.action === "delete"
            ? undefined
            : JSON.stringify({
                workspaceId: job.workspaceId,
                documentId: job.documentId,
                revision: job.revision,
                checksum: row?.checksum_sha256 ?? null,
                document: doc,
                syncedAt: new Date().toISOString(),
              }),
      });
    } else {
      // `postgres-http` or `webhook-sync`
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Ugadocs-Event": job.action === "delete" ? "document.deleted" : "document.synced",
        "X-Ugadocs-Workspace": job.workspaceId,
        "X-Ugadocs-Document": job.documentId,
        "X-Ugadocs-Revision": String(job.revision),
        ...(credentials ? { Authorization: credentials.startsWith("Bearer ") ? credentials : `Bearer ${credentials}` } : {}),
      };
      resp = await fetchImpl(target.endpoint_url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          event: job.action === "delete" ? "document.deleted" : "document.upserted",
          schema: target.bucket_or_schema,
          syncMode: target.sync_mode,
          workspaceId: job.workspaceId,
          documentId: job.documentId,
          revision: job.revision,
          checksum: row?.checksum_sha256 ?? null,
          document: doc,
          enqueuedAt: job.enqueuedAt,
          syncedAt: new Date().toISOString(),
        }),
      });
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    await db.updateWorkspaceStorageSyncStatus(job.workspaceId, `error: ${reason.slice(0, 180)}`).catch(() => undefined);
    await db
      .recordAudit({
        workspaceId: job.workspaceId,
        documentId: job.documentId,
        actorLabel: "sync-worker",
        action: "storage.sync_failed",
        detail: { kind: target.kind, revision: job.revision, error: reason.slice(0, 200) },
      })
      .catch(() => undefined);
    return { synced: false, reason, targetKind: target.kind };
  }

  const ok = resp.ok;
  const statusText = ok ? `ok: r${job.revision} (HTTP ${resp.status})` : `error: HTTP ${resp.status}`;
  await db.updateWorkspaceStorageSyncStatus(job.workspaceId, statusText).catch(() => undefined);
  await db
    .recordAudit({
      workspaceId: job.workspaceId,
      documentId: job.documentId,
      actorLabel: "sync-worker",
      action: ok ? "storage.synced" : "storage.sync_failed",
      detail: { kind: target.kind, revision: job.revision, status: resp.status, action: job.action },
    })
    .catch(() => undefined);

  return { synced: ok, status: resp.status, targetKind: target.kind, ...(ok ? {} : { reason: `HTTP ${resp.status}` }) };
}
