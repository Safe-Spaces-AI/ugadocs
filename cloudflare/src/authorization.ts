// SPDX-License-Identifier: Apache-2.0
// Authorization: effective workspace/document roles and room access.
//
// Authority order (strongest wins):
//   1. master API key               -> owner
//   2. platform admin / superadmin  -> owner
//   3. workspace owner              -> owner
//   4. explicit workspace membership role
//   5. document `public_role`       -> the link-sharing ceiling
//
// Every `/api/rooms/:roomId/*` and `/api/v1/documents/:id/*` operation resolves the
// document first and then the caller's effective role on THAT document. A client
// can no longer reach a room by knowing its id.

import { D1Store, type DocumentRow } from "./db/d1.ts";
import { roleRank, type Principal } from "./auth/service.ts";
import type { EmbedRole } from "./types.ts";
import { grantRole } from "./documents/grants.ts";

export interface RoomAccess {
  ok: true;
  document: DocumentRow;
  role: EmbedRole;
  via: "owner" | "member" | "public" | "admin" | "api-key" | "agent" | "grant";
}

export interface AccessDenied {
  ok: false;
  status: 401 | 403 | 404;
  code: string;
  message: string;
}

export type AccessResult = RoomAccess | AccessDenied;

export function denied(status: 401 | 403 | 404, code: string, message: string): AccessDenied {
  return { ok: false, status, code, message };
}

export function isAdminPrincipal(principal: Principal): boolean {
  return principal.kind === "api-key" || principal.platformRole === "admin" || principal.platformRole === "superadmin";
}

/**
 * The role a principal holds in a workspace, or null when it holds none.
 * Agent tokens are workspace-scoped capabilities: the token's own role applies,
 * and only inside the workspace it was minted for.
 */
export async function effectiveWorkspaceRole(
  store: D1Store,
  principal: Principal,
  workspaceId: string,
): Promise<EmbedRole | null> {
  if (principal.kind === "anonymous") return null;
  if (principal.kind === "api-key") return "owner";
  if (principal.kind === "agent") {
    if (principal.workspaceId && principal.workspaceId !== workspaceId) return null;
    return principal.role;
  }
  if (isAdminPrincipal(principal)) return "owner";
  const workspace = await store.getWorkspaceById(workspaceId);
  if (!workspace) return null;
  if (workspace.owner_user_id === principal.id) return "owner";
  const membership = await store.getMembership(workspaceId, principal.id);
  if (membership) return (membership.role as EmbedRole) || "viewer";
  return null;
}

/** The role a principal holds on a document, including link sharing. */
export async function effectiveDocumentRole(
  store: D1Store,
  principal: Principal,
  document: DocumentRow,
): Promise<EmbedRole | null> {
  // Link sharing admits authenticated people only. With REQUIRE_AUTH on, an
  // anonymous caller has no scopes at all and must not inherit a public role.
  if (principal.kind === "anonymous") return null;
  const workspaceRole = await effectiveWorkspaceRole(store, principal, document.workspace_id);
  if (workspaceRole || principal.kind !== "user") return workspaceRole;
  const direct = await grantRole(store, document, principal.id);
  if (direct) return direct;
  const role = document.public_role;
  if (role !== "viewer" && role !== "commenter" && role !== "suggester" && role !== "editor") return null;
  const policy = await store.getWorkspacePolicy(document.workspace_id);
  return policy && !policy.allow_public_links ? null : role;
}

export async function resolveRoomAccess(
  store: D1Store,
  principal: Principal,
  roomId: string,
  requiredRole: EmbedRole,
): Promise<AccessResult> {
  if (principal.kind === "anonymous") {
    return denied(401, "unauthorized", "Authentication required for this room.");
  }
  const document = await store.getDocumentByRoom(roomId);
  if (!document) {
    return denied(404, "not_found", "Room not found.");
  }
  const role = await effectiveDocumentRole(store, principal, document);
  if (!role) {
    // Do not disclose that the room exists to a caller with no relationship to it.
    return denied(404, "not_found", "Room not found.");
  }
  if (roleRank(role) < roleRank(requiredRole)) {
    return denied(403, "forbidden", `Requires "${requiredRole}" on this document; you hold "${role}".`);
  }
  const via = (await effectiveWorkspaceRole(store, principal, document.workspace_id))
    ? principal.kind === "agent"
      ? "agent"
      : principal.kind === "api-key"
        ? "api-key"
        : isAdminPrincipal(principal)
          ? "admin"
          : (await store.getWorkspaceById(document.workspace_id))?.owner_user_id === principal.id
            ? "owner"
            : "member"
    : await grantRole(store, document, principal.id) ? "grant" : "public";
  return { ok: true, document, role, via };
}

/** Clamps a requested link/grant role to what the caller may delegate. */
export function clampRole(requested: unknown, ceiling: EmbedRole): EmbedRole {
  const candidate = typeof requested === "string" ? (requested as EmbedRole) : ceiling;
  const known: EmbedRole[] = ["viewer", "commenter", "suggester", "editor", "owner"];
  if (!known.includes(candidate)) return "viewer";
  return roleRank(candidate) > roleRank(ceiling) ? ceiling : candidate;
}

/** Roles a caller may hand out when minting a link grant. `owner` is never delegable. */
export function delegableRole(requested: unknown, ceiling: EmbedRole): EmbedRole {
  const clamped = clampRole(requested, ceiling);
  return clamped === "owner" ? "editor" : clamped;
}

export interface WorkspaceContext {
  workspaceId: string;
  slug: string | null;
  role: EmbedRole;
}

/**
 * Resolves a workspace by slug (or id) and the principal's role in it.
 *
 * Security / multi-tenant isolation:
 * - When a regular user omits a workspace name (or passes `"default"`), resolve
 *   their own private personal workspace — NEVER auto-join them into another
 *   user's shared `"default"` workspace.
 * - Every team workspace requires explicit ownership or membership.
 */
export async function resolveWorkspaceByName(
  store: D1Store,
  principal: Principal,
  name: string,
  requiredRole: EmbedRole,
): Promise<{ ok: true; context: WorkspaceContext } | { ok: false; status: number; message: string }> {
  const requested = (name || "default").trim();

  // For authenticated users requesting "default", prefer their own personal workspace
  // (or an existing explicit membership in "default" if they predate personal workspaces).
  if (requested === "default" && principal.kind === "user") {
    const personal = await store.getPersonalWorkspaceForUser(principal.id);
    if (personal) {
      const role = await effectiveWorkspaceRole(store, principal, personal.id);
      if (role && roleRank(role) >= roleRank(requiredRole)) {
        return { ok: true, context: { workspaceId: personal.id, slug: personal.slug, role } };
      }
    }
    const explicitDefault = await store.getWorkspaceBySlug("default");
    if (explicitDefault) {
      const role = await effectiveWorkspaceRole(store, principal, explicitDefault.id);
      if (role) {
        if (roleRank(role) < roleRank(requiredRole)) {
          return { ok: false, status: 403, message: `Requires "${requiredRole}" in this workspace; you hold "${role}".` };
        }
        return { ok: true, context: { workspaceId: explicitDefault.id, slug: explicitDefault.slug, role } };
      }
    }
    // Legacy user without a personal workspace yet: provision their own private space.
    const userRow = await store.getUserById(principal.id);
    if (userRow) {
      const created = await store.createWorkspace({
        name: `${userRow.name}'s Workspace`,
        slug: `personal-${userRow.id}`,
        kind: "personal",
        ownerUserId: userRow.id,
      });
      await store.upsertMember(created.id, userRow.id, "owner");
      return { ok: true, context: { workspaceId: created.id, slug: created.slug, role: "owner" } };
    }
    return { ok: false, status: 404, message: "Workspace not found." };
  }

  let workspace = (await store.getWorkspaceBySlug(requested)) ?? (await store.getWorkspaceById(requested));
  if (!workspace && requested === "default" && (principal.kind === "api-key" || isAdminPrincipal(principal))) {
    workspace = await store.createWorkspace({ name: "Default Workspace", slug: "default", kind: "team", ownerUserId: principal.id });
  }
  if (!workspace) return { ok: false, status: 404, message: "Workspace not found." };
  const role = await effectiveWorkspaceRole(store, principal, workspace.id);
  if (!role) return { ok: false, status: 403, message: "No access to this workspace." };
  if (roleRank(role) < roleRank(requiredRole)) {
    return { ok: false, status: 403, message: `Requires "${requiredRole}" in this workspace; you hold "${role}".` };
  }
  return { ok: true, context: { workspaceId: workspace.id, slug: workspace.slug, role } };
}
