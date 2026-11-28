import io
p='docs/109-BACKLOG.md'
t=io.open(p,encoding='utf-8',newline='').read()
anchor='| HF-279 | Default sample text checkboxes did not toggle;'
row='| 261 | RM-70 | Roadmap | Production usage, accounts, workspaces and telemetry dashboard driven by real store and WebSocket state | P1 | L | In progress - KPI grid, SVG charts, provisioning/quota modals, workspace directory, AI audit | New 2026-11-18 (owner) | RM-59, RM-60, `docs/186` | Metrics add `active_ws_rooms`/`active_collaborators` from `RoomRegistry`, `users_by_status`, storage/backup/quota bytes, AI prompt/completion totals and provider/purpose maps, security block counts and email outcomes. Accounts gain search/role/status/quota filters, four quota bars, provision/edit modals, session revocation on suspension, and a workspace member directory. AI tab reads `config || value` and lists `/api/admin/ai/audit`. Guards: `suspending_a_user_revokes_sessions_and_blocks_login`, `audit_filter_reports_only_matching_entries`, and the extended `e2e_ugadocs_suite.mjs`. |\n\n'
assert anchor in t
t=t.replace(anchor,row+anchor,1)
io.open(p,'w',encoding='utf-8',newline='').write(t)
print('109 row added')

p2='docs/15-CI-AND-RELEASE-GATES.md'
t2=io.open(p2,encoding='utf-8',newline='').read()
anchor2='| Hub perimeter (zero-mock) | Implemented |'
row2='| Hub dashboard telemetry (zero-mock) | Implemented | `GET /api/admin/metrics` merges persisted store state with `RoomRegistry::live_telemetry`; account rows derive from `list_all_users`; AI audit from persisted `AiAuditRecord`s; audit filters share the export semantics. Guards: `suspending_a_user_revokes_sessions_and_blocks_login`, `audit_filter_reports_only_matching_entries`, and the HTML duplicate-id/reference checks in `e2e_ugadocs_suite.mjs`. |\n'
assert anchor2 in t2
t2=t2.replace(anchor2,row2+anchor2,1)
io.open(p2,'w',encoding='utf-8',newline='').write(t2)
print('15 row added')
