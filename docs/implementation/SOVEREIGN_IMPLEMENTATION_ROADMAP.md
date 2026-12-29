# Release gates

## Local verification increment

Revocation asks the room to close sockets for the affected account. Room admission rechecks account permissions and expiry. Live tests must exercise concurrent upgrade, active broadcast, expiry, agent revocation, membership removal and RPC failure. New Worker secrets and rollback constraints are described in [key operations](../security/SOVEREIGN_KEY_OPERATIONS.md).

Workspace switches refresh membership and discard delayed responses from prior generations. The caret pipeline preserves a valid transaction offset while geometry is unavailable. Verify real browser IME, undo, selection ranges, account changes and two-client synchronization before release.

HTTP mail adapters retry explicit throttling at most twice. Unknown submission outcomes, background delivery, provider receipts and live BCC header inspection remain open. Do not send private invitation links in a common body. Test storage jobs against cross-tenant IDs and disabled destinations before deployment.

## Local invitation rollout

Apply cloudflare/migrations/0014_document_access_grants.sql to an isolated D1 copy before starting the new Worker. Deploy the staged editor and invitation page with the matching Worker only after acceptance tests. The migration adds a table and indexes. It does not reinterpret old links or revoke existing memberships. Review those separately with owners. Only owners can share through the new handler. Domain requests are rejected because the old domain path enabled general access. An email batch leaves any prior link unchanged.

Invitations use the existing workspace mail dispatcher. Submitted means provider acceptance only. A failed submission can be retried by resubmitting the address. Pending or accepted invitations require revocation before replacement. Access expires at the original deadline. Direct grants take precedence over links and follow workspace roles. Revocation removes only that grant. Confirm all other sources of access separately. The management view covers the latest 100 rows.

Block rollout until active socket invalidation, full agent and MCP coverage, end-to-end mail and recovery from interrupted dispatch are verified. Never drop the table during application rollback. Keep legacy email sharing disabled to avoid restoring implicit link publication.

## Independent rehearsal

See deploy/self-hosted/README.md. Preserve existing hosted resources and volumes. Validate image provenance, browser assets, identity, external network isolation and encrypted restore before use.

## Programme sequence
Complete runtime traces, stage additive grants before Worker and editor, test sockets and agent delegation, reproduce selection and workspace races, validate delivery retries, review key custody and AI egress, restore private Hub without internet, prove offline replay, measure latency and disaster recovery. Hold production. For rollback block sharing at ingress, revert application pair and retain grant rows.
