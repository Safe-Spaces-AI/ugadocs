// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import http from "node:http";

const PORT = process.env.UGADOCS_PORT ? Number(process.env.UGADOCS_PORT) : 8787;

function post(path, body, token, customHeaders = {}) {
  return request("POST", path, body, token, customHeaders);
}

function put(path, body, token, customHeaders = {}) {
  return request("PUT", path, body, token, customHeaders);
}

function get(path, token, customHeaders = {}) {
  return request("GET", path, null, token, customHeaders);
}

function request(method, path, body, token, customHeaders = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: PORT,
        path,
        method,
        headers: {
          ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...customHeaders,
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
              `HTTP ${res.statusCode} for ${method} ${path}: ${typeof parsed === "string" ? parsed : JSON.stringify(parsed)}`
            );
            err.statusCode = res.statusCode;
            err.response = parsed;
            return reject(err);
          }
          resolve({ status: res.statusCode, headers: res.headers, body: parsed });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function obtainToken(email, password, displayName) {
  try {
    const res = await post("/api/auth/login", { email, password });
    return res.body.token;
  } catch {
    const res = await post("/api/auth/register", {
      email,
      password,
      display_name: displayName || email.split("@")[0],
    });
    return res.body.token;
  }
}

async function main() {
  console.log("===============================================================================");
  console.log("  UGADOCS - ORGANIZATIONS ONBOARDING, SUPPORT DESK & MISUSE MONITORING SUITE   ");
  console.log(`  Target: http://127.0.0.1:${PORT}                                              `);
  console.log("===============================================================================\n");

  // 1. Health check
  const health = await get("/healthz");
  assert.equal(health.body.status, "ok");
  console.log("✓ Server is healthy:", health.body.service);

  // 2. Setup user accounts
  const adminToken = await obtainToken("admin@ugadocs.ug", "ugadocs-admin", "Enterprise Administrator");
  const uraAdminToken = await obtainToken("director@ura.go.ug", "securePassword123", "Director Kyomugisha");
  const uraOfficerToken = await obtainToken("officer@ura.go.ug", "securePassword123", "Officer Mugerwa");
  console.log("✓ Authenticated users: Admin, URA Director, URA Officer");

  // 3. Test Onboarding Organization
  console.log("\n[Test 1] Multi-Tenant Organization Onboarding");
  const uniqueDomain = `ura-test-${Date.now()}.go.ug`;
  const onboardRes = await post("/api/organizations/onboard", {
    name: "Uganda Revenue Authority (URA)",
    domain: uniqueDomain,
    tier: "government",
    support_tier: "sovereign_24_7",
    contact_name: "Director Kyomugisha",
    contact_email: "director@ura.go.ug",
    contact_phone: "+256 417 444 000",
    quotas: {
      max_documents: 15000,
      max_storage_bytes: 214748364800, // 200 GB
      max_ai_tokens: 50000000,          // 50M
      max_members: 300,
      max_daily_exports: 1000,
    }
  }, uraAdminToken);

  assert.equal(onboardRes.status, 201);
  const org = onboardRes.body.organization;
  assert.ok(org.id.startsWith("org_"));
  assert.equal(org.name, "Uganda Revenue Authority (URA)");
  assert.equal(org.domain, uniqueDomain);
  assert.equal(org.quotas.max_documents, 15000);
  console.log(`✓ Onboarded organization: ${org.name} [${org.id}]`);

  // 4. Test List Organizations & Telemetry
  console.log("\n[Test 2] Organization Listing & Telemetry Calculation");
  const listRes = await get("/api/organizations", adminToken);
  assert.equal(listRes.status, 200);
  assert.ok(Array.isArray(listRes.body.organizations));
  const found = listRes.body.organizations.find(o => (o.organization ? o.organization.id : o.id) === org.id);
  assert.ok(found, "Newly created organization must appear in admin list");
  const telemetry = found.telemetry || {};
  assert.equal(typeof telemetry.document_count, "number");
  assert.equal(typeof telemetry.storage_bytes, "number");
  assert.equal(typeof telemetry.member_count, "number");
  console.log(`✓ Telemetry computed: docs=${telemetry.document_count}, storage=${telemetry.storage_bytes} bytes, members=${telemetry.member_count}`);

  // 5. Test Quota Adjustment
  console.log("\n[Test 3] Administrative Clean Quota Adjustment");
  const updateQuotasRes = await put(`/api/organizations/${org.id}/quotas`, {
    quotas: {
      max_documents: 25000,
      max_storage_bytes: 322122547200, // 300 GB
      max_ai_tokens: 75000000,
      max_members: 450,
      max_daily_exports: 1500,
    }
  }, adminToken);
  assert.equal(updateQuotasRes.status, 200);
  assert.equal(updateQuotasRes.body.organization.quotas.max_documents, 25000);
  console.log("✓ Updated quota ceilings successfully:", updateQuotasRes.body.organization.quotas.max_documents);

  // 6. Test Support Desk - Ticket Creation & Lifecycle
  console.log("\n[Test 4] Support Desk - Ticket Dispatch & Lifecycle");
  const ticketRes = await post(`/api/organizations/${org.id}/support`, {
    category: "migration",
    priority: "high",
    subject: "Bulk migration of tax audit archive from Google Docs",
    description: "Requesting dedicated sovereign pipeline bandwidth for 500 archive documents."
  }, uraAdminToken);
  assert.equal(ticketRes.status, 201);
  const ticket = ticketRes.body.ticket;
  assert.ok(ticket.id.startsWith("tkt_"));
  assert.equal(ticket.status, "open");
  assert.equal(ticket.priority, "high");
  console.log(`✓ Support ticket dispatched: ${ticket.subject} [${ticket.id}]`);

  // List tickets
  const ticketsListRes = await get(`/api/organizations/${org.id}/support`, uraAdminToken);
  assert.equal(ticketsListRes.status, 200);
  assert.ok(ticketsListRes.body.tickets.some(t => t.id === ticket.id));
  console.log("✓ Ticket verified in organization support queue");

  // Resolve ticket by sovereign engineer / admin
  const resolveRes = await put(`/api/organizations/support/${ticket.id}/resolve`, {
    status: "resolved",
    resolution_notes: "Allocated dedicated migration worker and verified hash checksums on sovereign storage."
  }, adminToken);
  assert.equal(resolveRes.status, 200);
  assert.equal(resolveRes.body.ticket.status, "resolved");
  assert.ok(resolveRes.body.ticket.resolution_notes.includes("Allocated dedicated"));
  console.log("✓ Ticket resolved with sovereign resolution notes");

  // 7. Test Automated Misuse Monitoring & Threat Quarantine
  console.log("\n[Test 5] Automated Misuse Detection & Quarantine Remediation");

  // Create a document for downloading
  const docRes = await post("/api/documents", {
    name: "URA Tax Strategy Confidential.docx",
    content: "Confidential Tax Policy 2026",
  }, uraAdminToken);
  const docId = docRes.body.document.id;

  // Perform rapid consecutive downloads to trigger rapid_bulk_export anomaly detector
  console.log("  Executing rapid consecutive document downloads...");
  for (let i = 0; i < 6; i++) {
    try {
      await get(`/api/documents/${docId}/download`, uraAdminToken);
    } catch {}
  }

  // Fetch misuse incidents via admin API
  const misuseRes = await get("/api/admin/misuse/incidents", adminToken);
  assert.equal(misuseRes.status, 200);
  assert.ok(Array.isArray(misuseRes.body.incidents));
  const bulkExportIncident = misuseRes.body.incidents.find(
    i => i.incident_type === "rapid_bulk_export" && i.actor_email === "director@ura.go.ug"
  );
  assert.ok(bulkExportIncident, "Rapid bulk export must be automatically flagged as a MisuseIncident");
  console.log(`✓ Detected automated misuse incident: ${bulkExportIncident.incident_type} [${bulkExportIncident.id}] (${bulkExportIncident.severity})`);

  // Admin takes action to quarantine the offending actor
  const actionRes = await post(`/api/admin/misuse/incidents/${bulkExportIncident.id}/action`, {
    action: "quarantine",
    notes: "Automated exfiltration protection triggered; quarantined pending manual security clearance."
  }, adminToken);
  assert.equal(actionRes.status, 200);
  assert.equal(actionRes.body.incident.status, "quarantined");
  console.log("✓ Offending actor successfully placed under administrative quarantine");

  // Verify quarantined user is prevented from downloading documents
  let downloadBlockStatus = null;
  try {
    await get(`/api/documents/${docId}/download`, uraAdminToken);
  } catch (err) {
    downloadBlockStatus = err.statusCode;
  }
  assert.ok([401, 403].includes(downloadBlockStatus), "Quarantined user MUST be blocked from downloading documents");
  console.log(`✓ Quarantined actor download attempt blocked with HTTP ${downloadBlockStatus} (session revoked)`);

  // 8. Test Platform Aggregate Telemetry
  console.log("\n[Test 6] Platform-Wide Aggregate Telemetry");
  const aggRes = await get("/api/admin/usage/telemetry", adminToken);
  assert.equal(aggRes.status, 200);
  assert.ok(aggRes.body.totals.organizations >= 1);
  assert.equal(typeof aggRes.body.totals.flagged_incidents, "number");
  assert.equal(typeof aggRes.body.totals.documents, "number");
  console.log(`✓ Platform telemetry verified: ${aggRes.body.totals.organizations} organizations, ${aggRes.body.totals.documents} documents, ${aggRes.body.totals.flagged_incidents} active flagged incidents`);

  console.log("\n===============================================================================");
  console.log("  ALL TESTS PASSED: ORGANIZATIONS, SUPPORT DESK & MISUSE MONITORING VERIFIED   ");
  console.log("===============================================================================\n");
}

main().catch((err) => {
  console.error("FATAL ERROR in test suite:", err);
  process.exit(1);
});
