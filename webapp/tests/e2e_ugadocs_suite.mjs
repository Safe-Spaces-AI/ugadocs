// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import http from "node:http";

function post(path, body, token) {
  return request("POST", path, body, token);
}

function put(path, body, token) {
  return request("PUT", path, body, token);
}

function get(path, token) {
  return request("GET", path, null, token);
}

function request(method, path, body, token) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: process.env.UGADOCS_PORT ? Number(process.env.UGADOCS_PORT) : 8788,
        path,
        method,
        headers: {
          ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          let parsed;
          try {
            parsed = JSON.parse(data);
          } catch {
            parsed = data;
          }
          if (res.statusCode >= 400) {
            const err = new Error(
              `HTTP ${res.statusCode} for ${method} ${path}: ${JSON.stringify(parsed)}`
            );
            err.statusCode = res.statusCode;
            err.response = parsed;
            return reject(err);
          }
          resolve(parsed);
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  console.log("===============================================================================");
  console.log("       UGADOCS - UGANDA'S ENTERPRISE DOCS COMPREHENSIVE E2E SUITE              ");
  console.log("===============================================================================\n");

  // 1. Healthz & Rebranding Verification
  const health = await get("/healthz");
  console.log("1. /healthz verification passed:");
  console.log("   - Service:", health.service);
  console.log("   - Brand:", health.brand);
  console.log("   - Tagline:", health.tagline);
  assert.equal(health.status, "ok");
  assert.equal(health.brand, "Ugadocs");
  assert.equal(health.tagline, "Uganda's Enterprise Docs");

  // 2. Authentication: Sign in as Admin
  let adminToken;
  try {
    const loginRes = await post("/api/auth/login", {
      email: "admin@ugadocs.ug",
      password: "ugadocs-admin",
    });
    console.log("2. Admin login passed for:", loginRes.user.email);
    adminToken = loginRes.token;
  } catch {
    // If store already has ada or needs registration
    try {
      const loginAda = await post("/api/auth/login", {
        email: "ada@opendoc.local",
        password: "password123",
      });
      console.log("2. Fallback login passed for:", loginAda.user.email);
      adminToken = loginAda.token;
    } catch {
      const reg = await post("/api/auth/register", {
        email: `admin_${Date.now()}@ugadocs.ug`,
        password: "securepassword123",
        display_name: "Permanent Secretary",
      });
      console.log("2. Registered primary administrator:", reg.user.email);
      adminToken = reg.token;
    }
  }

  // 3. Document Import into UgaDocs
  const sampleDocBase64 = Buffer.from(
    "THE REPUBLIC OF UGANDA\nNational Vision 2040 Implementation Framework\nClassified Enterprise Strategy"
  ).toString("base64");
  const importRes = await post(
    "/api/documents/import",
    {
      title: "Uganda Vision 2040 Master Plan.docx",
      format: "docx",
      file_base64: sampleDocBase64,
    },
    adminToken
  );
  console.log("3. Document import passed. Document ID:", importRes.document.id);
  assert.ok(importRes.document.id);
  assert.ok(importRes.editor_url.includes(importRes.document.room_id));
  const docId = importRes.document.id;
  const roomId = importRes.document.room_id;

  // 4. Send Email Invitation (triggers Email Dispatch & Audit Trail)
  const officerEmail = `officer_${Date.now()}@finance.go.ug`;
  const inviteRes = await post(
    `/api/documents/${encodeURIComponent(docId)}/invites`,
    {
      email: officerEmail,
      role: "editor",
    },
    adminToken
  );
  console.log("4. Invitation created & email dispatched. Token:", inviteRes.invite.token);
  assert.equal(inviteRes.invite.role, "editor");
  assert.equal(inviteRes.invite.email, officerEmail);
  const inviteToken = inviteRes.invite.token;

  // 5. Inspect Unauthenticated Invite Preview (UgaDocs Landing Page)
  const preview = await get(`/api/invites/${encodeURIComponent(inviteToken)}`);
  console.log("5. Public invite inspection passed. Document Title:", preview.document_title);
  assert.equal(preview.document_title, "Uganda Vision 2040 Master Plan.docx");
  assert.equal(preview.invite.role, "editor");

  // 6. Officer Registers and Claims Invite
  const officerReg = await post("/api/auth/register", {
    email: officerEmail,
    password: "officerpassword123",
    display_name: "Commissioner Sarah Namukasa",
  });
  console.log("6. Officer registered:", officerReg.user.email);
  const officerToken = officerReg.token;

  // 7. Officer Enters Real-Time Collaborative Room
  const grantRes = await post(
    `/api/rooms/${encodeURIComponent(roomId)}/grant`,
    { client_id: "sarah-workstation-1" },
    officerToken
  );
  console.log("7. Real-time room grant verified. Role:", grantRes.role);
  assert.equal(grantRes.role, "editor");
  assert.ok(grantRes.token);

  // 8. Admin Metrics & Organization Monitoring
  const metrics = await get("/api/admin/metrics", adminToken);
  console.log("8. Admin metrics verified:", metrics);
  assert.equal(metrics.brand, "Ugadocs");
  assert.ok(metrics.total_users >= 1);
  assert.ok(metrics.total_documents >= 1);

  // 9. Email Dispatch Verification (inspect outbox log)
  const emails = await get("/api/admin/emails", adminToken);
  console.log("9. Email outbox log verified. Count:", emails.emails.length);
  assert.ok(emails.emails.length >= 1);
  const lastEmail = emails.emails[0];
  console.log("   - Last Email Recipient:", lastEmail.recipient);
  console.log("   - Subject:", lastEmail.subject);
  console.log("   - Status:", lastEmail.status);
  assert.ok(lastEmail.subject.includes("Ugadocs"));

  // 10. Test Outbound Email Dispatch
  const testEmailRes = await post(
    "/api/admin/emails/test",
    { to: "permanent_secretary@finance.go.ug" },
    adminToken
  );
  console.log("10. Test email dispatch executed. Status:", testEmailRes.status);
  assert.equal(testEmailRes.ok, true);

  // 11. Enterprise Activity & Security Audit Trail
  const audit = await get("/api/admin/audit", adminToken);
  console.log("11. Security audit trail verified. Total entries:", audit.audit.length);
  assert.ok(audit.audit.length >= 1);
  const recentAction = audit.audit[0];
  console.log("   - Most Recent Action:", recentAction.action, "by", recentAction.actor_email);

  // 12. Account Management: Update User Quotas & Roles
  const userList = await get("/api/admin/users", adminToken);
  console.log("12. Admin users list retrieved. Total accounts:", userList.users.length);
  const targetUser = userList.users.find(u => u.email === officerEmail);
  assert.ok(targetUser);

  const updateRes = await put(
    `/api/admin/users/${encodeURIComponent(targetUser.id)}`,
    {
      status: "active",
      quotas: {
        max_documents: 500,
        max_storage_bytes: 1024 * 1024 * 1024, // 1 GB
        max_ai_requests: 5000,
        max_ai_tokens: 10000000,
      },
    },
    adminToken
  );
  console.log("    - Updated quotas for:", updateRes.user.email);
  assert.equal(updateRes.user.quotas.max_documents, 500);

  // 13. Sovereign AI Co-Editor Test
  const aiRes = await post(
    "/api/ai/completions",
    {
      messages: [{ role: "user", content: "Summarize the key document security priorities." }],
      action: "summarise",
    },
    adminToken
  );
  console.log("13. Sovereign AI co-editor test passed. Model:", aiRes.model);
  console.log("    - Content Preview:", aiRes.content.slice(0, 80));
  assert.ok(aiRes.content && aiRes.content.length > 0);

  console.log("\n===============================================================================");
  console.log("   ALL 13 UGADOCS ENTERPRISE VERIFICATIONS PASSED WITH ZERO ERRORS!            ");
  console.log("===============================================================================\n");
}

main().catch((err) => {
  console.error("FAILED:", err);
  process.exit(1);
});
