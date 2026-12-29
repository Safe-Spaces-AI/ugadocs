// SPDX-License-Identifier: Apache-2.0
// Bulk document organization handler: folder/tag updates and cross-workspace
// moves with authorization checks and sealed R2 body re-sealing.

import type { Principal } from "../auth/service.ts";
import {
  effectiveDocumentRole,
  effectiveWorkspaceRole,
  resolveWorkspaceByName,
} from "../authorization.ts";
import type { D1Store } from "../db/d1.ts";
import type { EmbedRole } from "../types.ts";
import { openBody, sealBody } from "./envelope.ts";

const ROLE_ORDER: Record<EmbedRole, number> = {
  viewer: 1,
  commenter: 2,
  suggester: 3,
  editor: 4,
  owner: 5,
};

function hasAtLeastRole(actual: EmbedRole | null, required: EmbedRole): boolean {
  if (!actual) return false;
  return (ROLE_ORDER[actual] ?? 0) >= (ROLE_ORDER[required] ?? 0);
}

export interface OrganizeContext {
  db: D1Store;
  r2: R2Bucket | null;
  keyring?: string;
  principal: Principal;
  ip: string | null;
}

export interface OrganizeRequestBody {
  documentIds?: unknown;
  targetWorkspaceId?: unknown;
  folder?: unknown;
}

export interface OrganizeResult {
  status: 200 | 400 | 403 | 404 | 409;
  body: Record<string, unknown>;
}

export async function handleOrganizeDocuments(
  ctx: OrganizeContext,
  body: OrganizeRequestBody,
): Promise<OrganizeResult> {
  if (!Array.isArray(body.documentIds) || body.documentIds.length === 0) {
    return {
      status: 400,
      body: { error: { code: "invalid_payload", message: "documentIds must be a non-empty array." } },
    };
  }
  const uniqueIds = Array.from(
    new Set(
      body.documentIds
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim()),
    ),
  );
  if (uniqueIds.length === 0) {
    return {
      status: 400,
      body: { error: { code: "invalid_payload", message: "documentIds must contain at least one valid ID." } },
    };
  }
  if (uniqueIds.length > 50) {
    return {
      status: 400,
      body: { error: { code: "batch_limit_exceeded", message: "Maximum 50 documents per organize batch." } },
    };
  }

  const rawTargetWs =
    typeof body.targetWorkspaceId === "string" && body.targetWorkspaceId.trim()
      ? body.targetWorkspaceId.trim()
      : null;
  const cleanFolder = typeof body.folder === "string" ? body.folder.trim().slice(0, 64) : null;

  if (!rawTargetWs && !cleanFolder) {
    return {
      status: 400,
      body: { error: { code: "invalid_payload", message: "Specify targetWorkspaceId or folder." } },
    };
  }

  let resolvedTargetWsId: string | null = null;
  if (rawTargetWs) {
    const ws = await resolveWorkspaceByName(ctx.db, ctx.principal, rawTargetWs);
    if (!ws) {
      return {
        status: 404,
        body: { error: { code: "not_found", message: "Target workspace not found." } },
      };
    }
    const wsRole = await effectiveWorkspaceRole(ctx.db, ctx.principal, ws.id);
    if (!hasAtLeastRole(wsRole, "editor")) {
      return {
        status: 403,
        body: { error: { code: "forbidden", message: 'Requires "editor" on target workspace.' } },
      };
    }
    resolvedTargetWsId = ws.id;
  }

  const updated: Array<{ id: string; workspaceId: string; tags: string[] }> = [];
  const failed: Array<{ id: string; status: number; error: string }> = [];

  for (const docId of uniqueIds) {
    const existing = await ctx.db.getDocumentById(docId);
    if (!existing) {
      failed.push({ id: docId, status: 404, error: "Document not found" });
      continue;
    }
    const role = await effectiveDocumentRole(ctx.db, ctx.principal, existing);
    if (!role) {
      failed.push({ id: docId, status: 404, error: "Document not found" });
      continue;
    }
    if (!hasAtLeastRole(role, "editor")) {
      failed.push({ id: docId, status: 403, error: "Forbidden" });
      continue;
    }

    let existingTags: string[] = [];
    try {
      const parsed = JSON.parse(existing.tags_json);
      if (Array.isArray(parsed)) {
        existingTags = parsed.filter((t): t is string => typeof t === "string" && t.trim().length > 0);
      }
    } catch {
      existingTags = [];
    }
    const nextTags = cleanFolder
      ? [...existingTags.filter((t) => t !== cleanFolder), cleanFolder]
      : existingTags;

    const movingWorkspace = Boolean(resolvedTargetWsId && resolvedTargetWsId !== existing.workspace_id);
    let nextR2Key = existing.r2_key;

    if (movingWorkspace && existing.r2_key && existing.r2_key.startsWith("sealed/v1/")) {
      if (!ctx.keyring || !ctx.r2) {
        failed.push({
          id: docId,
          status: 409,
          error: "Cannot move sealed document without active document keyring and storage.",
        });
        continue;
      }
      try {
        const obj = await ctx.r2.get(existing.r2_key);
        if (!obj) {
          failed.push({
            id: docId,
            status: 409,
            error: "Sealed document body not found in storage.",
          });
          continue;
        }
        const plaintext = await openBody(
          ctx.keyring,
          existing.workspace_id,
          existing.r2_key,
          new Uint8Array(await obj.arrayBuffer()),
        );
        const logicalPath = `${resolvedTargetWsId}/${docId}/r${existing.revision}`;
        const resealed = await sealBody(ctx.keyring, resolvedTargetWsId!, logicalPath, plaintext);
        await ctx.r2.put(resealed.objectKey, resealed.bytes, {
          httpMetadata: { contentType: "application/octet-stream" },
        });
        nextR2Key = resealed.objectKey;
      } catch {
        failed.push({
          id: docId,
          status: 409,
          error: "Failed to re-seal document for target workspace.",
        });
        continue;
      }
    }

    const row = await ctx.db.updateDocument(docId, {
      workspaceId: movingWorkspace ? resolvedTargetWsId! : undefined,
      r2Key: nextR2Key,
      tags: nextTags,
    });
    if (!row) {
      failed.push({ id: docId, status: 409, error: "Document update conflict." });
      continue;
    }

    await ctx.db
      .recordAudit({
        workspaceId: row.workspace_id,
        documentId: row.id,
        actorUserId: ctx.principal.kind === "user" ? ctx.principal.id : null,
        actorLabel: ctx.principal.name,
        action: "document.organized",
        detail: {
          movedFromWorkspaceId: movingWorkspace ? existing.workspace_id : null,
          targetWorkspaceId: row.workspace_id,
          folder: cleanFolder,
        },
        ip: ctx.ip,
      })
      .catch(() => undefined);

    updated.push({ id: row.id, workspaceId: row.workspace_id, tags: nextTags });
  }

  const allConflict = updated.length === 0 && failed.length > 0 && failed.every((f) => f.status === 409);
  return { status: allConflict ? 409 : 200, body: { updated, failed } };
}
