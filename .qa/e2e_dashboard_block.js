  // 14. Admin provisioning, quota ceiling and suspension revocation
  const provisionEmail = `quota_${Date.now()}@ugadocs.ug`;
  const provisioned = await post(
    "/api/admin/users",
    {
      email: provisionEmail,
      name: "Quota Test Officer",
      password: "quota-pass-123",
      status: "active",
      is_admin: false,
      quotas: {
        max_documents: 1,
        max_storage_bytes: 1048576,
        max_ai_requests: 5,
        max_ai_tokens: 5000,
      },
    },
    adminToken
  );
  assert.equal(provisioned.user.quotas.max_documents, 1);
  assert.equal(provisioned.user.status, "active");
  const quotaLogin = await post("/api/auth/login", {
    email: provisionEmail,
    password: "quota-pass-123",
  });
  const quotaToken = quotaLogin.token;
  const firstQuotaDoc = await post("/api/documents", { title: "Quota One.docx" }, quotaToken);
  assert.ok(firstQuotaDoc.document.id);
  await assert.rejects(
    async () => await post("/api/documents", { title: "Quota Two.docx" }, quotaToken),
    (err) => err.statusCode === 429 && err.response?.error?.code === "max_documents",
    "max_documents=1 must block the second document with 429"
  );
  const suspended = await put(
    `/api/admin/users/${encodeURIComponent(provisioned.user.id)}`,
    { status: "suspended" },
    adminToken
  );
  assert.equal(suspended.user.status, "suspended");
  await assert.rejects(
    async () => await get("/api/documents", quotaToken),
    (err) => err.statusCode === 401,
    "suspension must revoke the live session"
  );
  await assert.rejects(
    async () =>
      await post("/api/auth/login", {
        email: provisionEmail,
        password: "quota-pass-123",
      }),
    (err) => err.statusCode === 401,
    "a suspended account must not be able to sign in again"
  );
  console.log("14. Admin provisioning, quota ceiling and suspension revocation verified.");

  // 15. Real-time telemetry shape and values
  const dashboard = await get("/api/admin/metrics", adminToken);
  assert.ok(Number.isInteger(dashboard.active_ws_rooms), "active_ws_rooms is an integer");
  assert.ok(Number.isInteger(dashboard.active_collaborators), "active_collaborators is an integer");
  assert.ok(dashboard.users_by_status.active >= 1);
  assert.ok(dashboard.users_by_status.suspended >= 1);
  assert.ok(dashboard.users_by_status.admins >= 1);
  assert.ok(dashboard.storage_breakdown.snapshots_bytes > 0);
  assert.ok(dashboard.storage_breakdown.total_quota_allocated_bytes >= dashboard.storage_breakdown.snapshots_bytes);
  assert.ok(dashboard.ai_breakdown.total_prompt_tokens >= 1);
  assert.ok(dashboard.ai_breakdown.by_provider.builtin >= 1);
  assert.ok(dashboard.security_summary.total_audit_events >= 1);
  assert.ok(dashboard.email_summary.total >= 1);
  console.log("15. Live telemetry verified:", JSON.stringify({
    rooms: dashboard.active_ws_rooms,
    collaborators: dashboard.active_collaborators,
    users: dashboard.users_by_status,
    aiTokens: dashboard.ai_breakdown.total_tokens,
  }));

  // 16. Admin AI audit
  const adminAiAudit = await get("/api/admin/ai/audit?provider=builtin", adminToken);
  assert.ok(adminAiAudit.count >= 1);
  assert.ok(adminAiAudit.audit.every((entry) => entry.provider === "builtin"));
  assert.ok(adminAiAudit.audit[0].total_tokens >= 1);
  console.log("16. Admin AI audit verified. Records:", adminAiAudit.count);

  // 17. Audit filtering and dashboard HTML integrity
  const filteredAudit = await get("/api/admin/audit?action=user_created", adminToken);
  assert.ok(filteredAudit.audit.length >= 1);
  assert.ok(filteredAudit.audit.every((entry) => entry.action.includes("user_created")));
  const hubHtml = await get("/hub");
  assert.equal(typeof hubHtml, "string");
  const idMatches = [...hubHtml.matchAll(/<[a-zA-Z][^>]*\bid="([^"]+)"/g)].map((match) => match[1]);
  const duplicateIds = [...new Set(idMatches.filter((id, index) => idMatches.indexOf(id) !== index))];
  assert.deepEqual(duplicateIds, [], `duplicate id attributes: ${duplicateIds.join(", ")}`);
  const referencedIds = [...hubHtml.matchAll(/getElementById\("([^"]+)"\)/g)].map((match) => match[1]);
  const missingIds = [...new Set(referencedIds.filter((id) => !idMatches.includes(id)))];
  assert.deepEqual(missingIds, [], `missing element ids: ${missingIds.join(", ")}`);
  assert.ok(hubHtml.includes("kpi-grid") && hubHtml.includes("chart-storage") && hubHtml.includes("provision-user-btn"));
  assert.ok(!hubHtml.includes("loadStats(") && !hubHtml.includes("loadAuditLogs("));
  console.log("17. Audit filtering and dashboard HTML integrity verified.");
