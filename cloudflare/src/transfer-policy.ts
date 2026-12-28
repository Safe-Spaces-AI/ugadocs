import type { D1Store } from "./db/d1.ts";

export async function permitsTransfer(
  db: D1Store, workspace: string, document: string | undefined, operation: "org" | "byok" | "storage",
): Promise<boolean> {
  // Unscoped prompts cannot establish provenance. Apply the strictest rule in
  // the workspace rather than accepting omission as a policy override.
  const rows = await db.db.prepare(`SELECT ai_mode,storage_allowed FROM transfer_policy
    WHERE workspace_id=? AND (document_id='' OR document_id=? OR ?='')`)
    .bind(workspace,document ?? "",document ?? "")
    .all<{ai_mode:string;storage_allowed:number}>();
  if (!rows.success) throw new Error("Transfer policy unavailable");
  if (!rows.results.length) return operation !== "byok";
  return rows.results.every(row => operation === "storage" ? row.storage_allowed === 1 :
    row.ai_mode === "byok" || (operation === "org" && row.ai_mode === "org"));
}
