import { resolveRoomAccess } from "../authorization.ts";
import type { Principal } from "../auth/service.ts";
import type { D1Store } from "../db/d1.ts";
import type { EmbedRole } from "../types.ts";

// Re-read account permissions inside the room. The Worker may have approved
// the upgrade before a revocation RPC overtook it.
export async function accountLease(store: D1Store, room: string, subject: string, role: EmbedRole) {
  const user = await store.getUserById(subject);
  if (!user || user.status !== "active") return false;
  const principal: Principal = {
    kind:"user", id:user.id, name:user.name, role:"viewer", scopes:[], workspaceId:null,
    platformRole: user.platform_role as Principal["platformRole"],
  };
  const access = await resolveRoomAccess(store, principal, room, role);
  if (!access.ok) return false;
  if (access.via !== "grant") return { deadline: null };
  const grant = await store.db.prepare(`SELECT expires_at FROM document_access_grants
    WHERE document_id=? AND workspace_id=? AND user_id=? AND accepted_at IS NOT NULL AND revoked_at IS NULL`)
    .bind(access.document.id, access.document.workspace_id, subject).first<{expires_at:string}>();
  if (!grant) return false;
  const deadline = Date.parse(grant.expires_at);
  return deadline > Date.now() ? { deadline } : false;
}
