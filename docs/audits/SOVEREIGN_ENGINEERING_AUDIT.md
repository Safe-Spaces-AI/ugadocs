# Partial audit at 0a31a5c5
See sovereign-inventory.tsv for candidate network, route, persistence and logging lines. Static matches include tests and cannot prove runtime coverage.

|Status|Evidence and verification|Impact|Repair and test|
|---|---|---|---|
|P0 confirmed|webapp/editor.html ugShareEmails sends enableLink. Trace cloudflare/src/index.ts POST /api/v1/documents/:id/share through publicRole and createWorkspaceInvite.|Unrelated authenticated access and team admission possible.|Separate links and recipient grants. Test legacy payload, unchanged membership and sibling denial.|
|P0 confirmed|Same handler passes cc to dispatchWorkspaceEmail and returns inviteUrl. Capture mock mail and JSON.|Sender gets bearer material.|Isolate delivery. Assert no copied recipients or returned tokens.|
|P0 confirmed|cloudflare/src/authorization.ts effectiveDocumentRole reads public_role without allow_public_links. Disable links after publishing.|Old links still authorize.|Recheck policy on room and document reads.|
|P0 risk|cloudflare/src/documents/service.ts bucket.put lines 219,321,344,736. Compare object bytes with input under require_encryption.|No demonstrated application envelope.|Test missing key denial and authenticated version restore.|
|P0 risk|cloudflare/src/ai.ts resolveWorkspaceAiAccess and cloudflare/src/sync.ts processSyncJob. Trace destination against classification.|Document-specific restrictions unproven.|Require policy on dispatch and retry. Test zero calls after denial.|
|P1 unverified|webapp/src/editor_selection.mjs createSelection and webapp/src/collab_recovery.mjs createRecovery. Trace anchor across remote replay.|Reported drift needs reproduction.|Test mid-word IME and undo before changing restoration.|
|P1 unverified|webapp/workspace.html and cloudflare/src/authorization.ts resolveWorkspaceByName. Delay listing during switch.|Stale UI possible.|Bind requests to workspace generation and test delayed completion.|
