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
  console.log("  UGADOCS - PERIMETER SECURITY, GEOFENCING & ANTI-PROXY VERIFICATION SUITE     ");
  console.log(`  Target: http://127.0.0.1:${PORT}                                              `);
  console.log("===============================================================================\n");

  // 1. Health check
  const health = await get("/healthz");
  console.log("1. /healthz verification passed. Service:", health.service, "| Brand:", health.brand);
  assert.equal(health.status, "ok");
  assert.equal(health.brand, "Ugadocs");

  // 2. Admin Authentication
  let adminToken;
  try {
    const loginRes = await post("/api/auth/login", {
      email: "admin@ugadocs.ug",
      password: "ugadocs-admin",
    });
    console.log("2. Admin login passed for:", loginRes.user.email);
    adminToken = loginRes.token;
  } catch {
    const reg = await post("/api/auth/register", {
      email: `admin_sec_${Date.now()}@ugadocs.ug`,
      password: "securepassword123",
      display_name: "Chief Information Security Officer",
    });
    console.log("2. Registered CISO admin:", reg.user.email);
    adminToken = reg.token;
  }

  // 3. Organization Collaboration Policy Configuration
  console.log("\n3. Testing Organization Collaboration Policy...");
  const rawInitialCollab = await get("/api/admin/collab/config", adminToken);
  const initialCollab = rawInitialCollab.config || rawInitialCollab;
  console.log("   - Initial Collab Config:", initialCollab);
  assert.ok(initialCollab.default_public_role);

  const rawUpdatedCollab = await put(
    "/api/admin/collab/config",
    {
      default_public_role: "none",
      allow_public_links: false,
      max_import_size_mb: 50,
      retention_days: 365,
      default_watermark: "OFFICIAL UGANDA GOVERNMENT RECORD",
    },
    adminToken
  );
  const updatedCollab = rawUpdatedCollab.config || rawUpdatedCollab;
  console.log("   - Updated Collab Config:", updatedCollab);
  assert.equal(updatedCollab.allow_public_links, false);
  assert.equal(updatedCollab.max_import_size_mb, 50);
  assert.equal(updatedCollab.default_watermark, "OFFICIAL UGANDA GOVERNMENT RECORD");

  // 4. Organization Security & Geofence Policy Configuration
  console.log("\n4. Testing Organization Security & Geofence Policy...");
  const rawInitialSec = await get("/api/admin/security/config", adminToken);
  const initialSecurity = rawInitialSec.config || rawInitialSec;
  console.log("   - Initial Security Config:", initialSecurity);
  assert.ok(initialSecurity.default_allowed_countries);

  const rawUpdatedSec = await put(
    "/api/admin/security/config",
    {
      geofence_enabled: false, // Keep global disabled for now, test document-level first
      default_allowed_countries: ["UG"],
      block_all_proxies: true,
      allowed_domains: ["finance.go.ug", "ugadocs.ug"],
      enforce_strict_domain: false,
      trusted_cidrs: ["127.0.0.1/32"],
    },
    adminToken
  );
  const updatedSecurity = rawUpdatedSec.config || rawUpdatedSec;
  console.log("   - Updated Security Config:", updatedSecurity);
  assert.equal(updatedSecurity.block_all_proxies, true);
  assert.deepEqual(updatedSecurity.default_allowed_countries, ["UG"]);
  assert.deepEqual(updatedSecurity.allowed_domains, ["finance.go.ug", "ugadocs.ug"]);

  // 5. Create Classified Document & Configure Perimeter Security
  console.log("\n5. Creating Classified Document with Perimeter Security Policy...");
  const docRes = await post(
    "/api/documents",
    {
      title: "Classified National Budget Strategy FY2026/27",
    },
    adminToken
  );
  const docId = docRes.document.id;
  const roomId = docRes.document.room_id;
  console.log(`   - Document created: ID=${docId}, Room=${roomId}`);

  // Inspect initial document security
  const docSecInitial = await get(`/api/documents/${encodeURIComponent(docId)}/security`, adminToken);
  console.log("   - Default Document Security:", docSecInitial.security);

  // Set strict security policy: domain must be finance.go.ug, country UG, block proxies
  const docSecUpdated = await put(
    `/api/documents/${encodeURIComponent(docId)}/security`,
    {
      allowed_domains: ["finance.go.ug"],
      allowed_countries: ["UG"],
      block_proxies: true,
      watermark: "MINISTRY OF FINANCE CONFIDENTIAL",
    },
    adminToken
  );
  console.log("   - Configured Document Security:", docSecUpdated.security);
  assert.deepEqual(docSecUpdated.security.allowed_domains, ["finance.go.ug"]);
  assert.deepEqual(docSecUpdated.security.allowed_countries, ["UG"]);
  assert.equal(docSecUpdated.security.block_proxies, true);
  assert.equal(docSecUpdated.security.watermark, "MINISTRY OF FINANCE CONFIDENTIAL");

  // 5a. A partial update must not silently disable the rest of the policy.
  const partialUpdate = await put(
    `/api/documents/${encodeURIComponent(docId)}/security`,
    { watermark: "REVISED WATERMARK" },
    adminToken
  );
  assert.deepEqual(partialUpdate.security.allowed_countries, ["UG"], "partial update kept geofence");
  assert.deepEqual(partialUpdate.security.allowed_domains, ["finance.go.ug"], "partial update kept domains");
  assert.equal(partialUpdate.security.block_proxies, true, "partial update kept proxy blocking");
  console.log("   ✓ Partial security update preserved the existing policy");

  // 6. Test Email Domain Restriction during Invitation
  console.log("\n6. Testing Email Domain Enforcement on Invitations...");
  try {
    await post(
      `/api/documents/${encodeURIComponent(docId)}/invites`,
      {
        email: "spy@external-shadow-corp.com",
        role: "viewer",
      },
      adminToken
    );
    assert.fail("Should have rejected external domain invitation!");
  } catch (err) {
    console.log("   ✓ Rejected external domain invitation as expected:", err.statusCode, err.response?.error?.message || err.message);
    assert.equal(err.statusCode, 400);
    assert.ok(err.response?.error?.message.includes("domain") || err.message.includes("domain"));
  }

  // Invite valid officer
  const officerEmail = `cfo_${Date.now()}@finance.go.ug`;
  const inviteRes = await post(
    `/api/documents/${encodeURIComponent(docId)}/invites`,
    {
      email: officerEmail,
      role: "editor",
    },
    adminToken
  );
  console.log("   ✓ Dispatched invitation to allowed domain officer:", inviteRes.invite.email);
  assert.equal(inviteRes.invite.email, officerEmail);

  // Register the officer
  const officerReg = await post("/api/auth/register", {
    email: officerEmail,
    password: "cfoPassword123!",
    display_name: "Chief Financial Officer",
  });
  const officerToken = officerReg.token;
  console.log("   ✓ Officer registered account:", officerEmail);

  // Also register an intruder account to test room access gating
  const intruderEmail = `intruder_${Date.now()}@external-shadow-corp.com`;
  const intruderReg = await post("/api/auth/register", {
    email: intruderEmail,
    password: "intruderPass123!",
    display_name: "External Hacker",
  });
  const intruderToken = intruderReg.token;

  // 7. Test Domain Restriction Enforcement on Room Entry
  console.log("\n7. Testing Domain Restriction Enforcement on Room Entry...");
  try {
    await post(
      `/api/rooms/${encodeURIComponent(roomId)}/grant`,
      { client_id: "hacker-laptop" },
      intruderToken,
      { "X-Client-Country": "UG" } // even with Uganda IP header
    );
    assert.fail("Should have rejected intruder with unauthorized domain!");
  } catch (err) {
    console.log("   ✓ Intruder blocked at room perimeter:", err.statusCode, err.response?.error?.code);
    assert.equal(err.statusCode, 403);
    assert.equal(err.response?.error?.code, "domain_forbidden");
  }

  // 8. Trusted-Edge Forwarding vs Explicit Proxy Signals
  console.log("\n8. Testing Trusted-Edge Forwarding vs Explicit Proxy Signals...");
  // The Hub trusts loopback (configured in trusted_cidrs). A reverse proxy on that
  // address legitimately adds Via/X-Forwarded-For, so those must NOT be treated as
  // the client hiding behind a proxy.
  try {
    const viaGrant = await post(
      `/api/rooms/${encodeURIComponent(roomId)}/grant`,
      { client_id: "cfo-laptop" },
      officerToken,
      {
        "X-Client-Country": "UG",
        "Via": "1.1 edge.ugadocs.ug:8080",
      }
    );
    assert.ok(viaGrant.token, "trusted-edge Via must not block a legitimate request");
    console.log("   ✓ Trusted-edge Via accepted");
  } catch (err) {
    assert.fail(`trusted-edge Via was blocked: ${err.message}`);
  }

  try {
    const chainedGrant = await post(
      `/api/rooms/${encodeURIComponent(roomId)}/grant`,
      { client_id: "cfo-laptop" },
      officerToken,
      {
        "X-Client-Country": "UG",
        "X-Forwarded-For": "196.201.216.5, 10.0.0.2",
      }
    );
    assert.ok(chainedGrant.token, "trusted-edge X-Forwarded-For must be honoured");
    console.log("   ✓ Trusted-edge X-Forwarded-For accepted");
  } catch (err) {
    assert.fail(`trusted-edge X-Forwarded-For was blocked: ${err.message}`);
  }

  // An explicit proxy flag is a signal regardless of where it came from.
  try {
    await post(
      `/api/rooms/${encodeURIComponent(roomId)}/grant`,
      { client_id: "cfo-laptop" },
      officerToken,
      {
        "X-Client-Country": "UG",
        "X-Is-Proxy": "1",
      }
    );
    assert.fail("Should have rejected X-Is-Proxy request!");
  } catch (err) {
    console.log("   ✓ X-Is-Proxy request blocked:", err.statusCode, err.response?.error?.code);
    assert.equal(err.statusCode, 403);
    assert.equal(err.response?.error?.code, "proxy_forbidden");
  }

  // 9. Test Geofencing Enforcement (Foreign Country Rejection)
  console.log("\n9. Testing Geofencing Enforcement...");
  try {
    await post(
      `/api/rooms/${encodeURIComponent(roomId)}/grant`,
      { client_id: "cfo-laptop" },
      officerToken,
      {
        "X-Client-Country": "US", // Foreign origin
      }
    );
    assert.fail("Should have rejected foreign origin request!");
  } catch (err) {
    console.log("   ✓ Foreign country (US) blocked by geofence:", err.statusCode, err.response?.error?.code);
    assert.equal(err.statusCode, 403);
    assert.equal(err.response?.error?.code, "geofence_forbidden");
    assert.equal(err.response?.error?.origin?.country, "US");
  }

  // 10. Test Legitimate Sovereign Uganda Access
  console.log("\n10. Testing Legitimate Sovereign Uganda Access...");
  const legitimateGrant = await post(
    `/api/rooms/${encodeURIComponent(roomId)}/grant`,
    { client_id: "cfo-laptop" },
    officerToken,
    {
      "X-Client-Country": "UG", // Valid Uganda origin
    }
  );
  console.log("   ✓ Legitimate room grant issued for Uganda officer! Role:", legitimateGrant.role);
  assert.equal(legitimateGrant.role, "editor");
  assert.ok(legitimateGrant.token);

  // 11. Security Audit Trail Inspection
  console.log("\n11. Inspecting Enterprise Security Audit Trail...");
  const audit = await get("/api/admin/audit", adminToken);
  console.log("   - Total audit events recorded:", audit.audit.length);
  assert.ok(audit.audit.length >= 4);

  const actions = audit.audit.map((a) => a.action);
  console.log("   - Recorded security actions:", actions.slice(0, 10));

  assert.ok(
    actions.includes("security_domain_blocked"),
    "Audit trail must record security_domain_blocked"
  );
  assert.ok(
    actions.includes("security_proxy_blocked"),
    "Audit trail must record security_proxy_blocked"
  );
  assert.ok(
    actions.includes("security_geofence_blocked"),
    "Audit trail must record security_geofence_blocked"
  );

  const proxyBlockEvent = audit.audit.find((a) => a.action === "security_proxy_blocked");
  console.log("   - Sample proxy block audit entry:", {
    action: proxyBlockEvent.action,
    actor_email: proxyBlockEvent.actor_email,
    ip_address: proxyBlockEvent.ip_address,
    details: proxyBlockEvent.details,
  });

  console.log("\n===============================================================================");
  console.log("  ALL 11 PERIMETER SECURITY & GEOFENCING TESTS PASSED FLAWLESSLY!              ");
  console.log("===============================================================================\n");
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
