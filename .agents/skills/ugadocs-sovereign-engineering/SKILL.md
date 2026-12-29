---
name: ugadocs-sovereign-engineering
description: Apply when changing UgaDocs clients, document services, tenancy, mail, AI, collaboration, storage or deployment.
---
Read AGENTS.md and the sovereign audit. Trace client through persistence. Update backlog and append changes, tests, limitations and rollback to Desktop/ugadocs.txt each session.

- Prefer local institutional resources. Minimize payloads. Reject undocumented dependencies. Lock versions and verify signatures.
- Validate every supplied identity, workspace and document. Membership alone is insufficient for restricted documents. Enforce checks on REST, WebSockets, MCP, AI, downloads, history and replay. Clear stale workspace state.
- Bind invitations to verified accounts and single-use hashed tokens. Separate public links, membership and grants. Keep private links out of CC, logs and responses. Test revocation.
- Require explicit destination approval and consent for AI, sync and external transfer. Never silently transmit sensitive content. Audit decisions without content or credentials in append-only storage.
- Authenticate encrypted bodies, snapshots, versions, backups and journals. Separate tenant keys, rotate via operator-controlled key management and fail closed.
- Persist offline operations before reporting saved. Bound leases and caches. Test restart, duplicate replay, quota exhaustion and conflicts. Never silently discard changes.
- Preserve Cloudflare and independent deployment portability. Rehearse migration, encrypted restore and rollback on isolated data. Measure latency and memory. Require automated negative security tests.
