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

function del(path, body, token, customHeaders = {}) {
  return request("DELETE", path, body, token, customHeaders);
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
  console.log("  UGADOCS - EMAIL GROUPS, RESHARING RESTRICTIONS & OWNER NOTIFICATIONS SUITE   ");
  console.log(`  Target: http://127.0.0.1:${PORT}                                              `);
  console.log("===============================================================================\n");

  // 1. Health check
  const health = await get("/healthz");
  assert.equal(health.body.status, "ok");
  console.log("✓ Server is healthy:", health.body.service);

  // 2. Setup user accounts
  const adminToken = await obtainToken("admin@ugadocs.ug", "ugadocs-admin", "Enterprise Admin");
  const ownerToken = await obtainToken("director@ministry.go.ug", "password123", "Director Okello");
  const collabToken = await obtainToken("officer@ministry.go.ug", "password123", "Officer Akello");
  const outsiderToken = await obtainToken("outsider@external.com", "password123", "Outsider Guest");
  console.log("✓ Authenticated test users (Admin, Owner, Collaborator, Outsider)");

  // 3. Email Distribution Groups CRUD
  console.log("\n[Test 1] Email Distribution Groups Management");
  const groupRes = await post(
    "/api/email-groups",
    {
      name: "Finance Oversight Committee",
      description: "Treasury and Auditor General Reviewers",
      emails: ["auditor@finance.go.ug", "officer@ministry.go.ug", "treasury@gov.ug"],
    },
    ownerToken
  );
  assert.equal(groupRes.status, 201);
  const groupId = groupRes.body.group.id;
  assert.equal(groupRes.body.group.name, "Finance Oversight Committee");
  assert.equal(groupRes.body.group.emails.length, 3);
  console.log(`✓ Created email group: ${groupId} with 3 members`);

  // List groups
  const listGroupsRes = await get("/api/email-groups", ownerToken);
  assert.ok(listGroupsRes.body.groups.some((g) => g.id === groupId));
  console.log("✓ Listed email groups successfully");

  // Update group
  const updateGroupRes = await put(
    `/api/email-groups/${groupId}`,
    {
      description: "Updated Oversight Committee",
      emails: ["auditor@finance.go.ug", "officer@ministry.go.ug"],
    },
    ownerToken
  );
  assert.equal(updateGroupRes.body.group.description, "Updated Oversight Committee");
  assert.equal(updateGroupRes.body.group.emails.length, 2);
  console.log("✓ Updated email group description and trimmed member list");

  // 4. Document Creation and Multi-Select Group Sharing
  console.log("\n[Test 2] Multi-Select Email Group Sharing");
  const docRes = await post(
    "/api/documents",
    {
      title: "Fiscal Budget Strategy 2026/2027",
    },
    ownerToken
  );
  const docId = docRes.body.document.id;
  console.log(`✓ Created test document: ${docId} ("${docRes.body.document.name}")`);

  // Invite selected members from the email group
  const inviteRes = await post(
    `/api/documents/${docId}/invites`,
    {
      selected_emails: ["officer@ministry.go.ug", "auditor@finance.go.ug"],
      role: "editor",
      restrict_resharing: true,
      notify_on_download: true,
      notify_on_copy: true,
      notify_on_share: true,
    },
    ownerToken
  );
  assert.equal(inviteRes.status, 201);
  assert.equal(inviteRes.body.count, 2);
  console.log(`✓ Dispatched multi-recipient invitation to 2 group members`);

  // Collaborator accepts invite
  const invitesList = await get(`/api/documents/${docId}/invites`, ownerToken);
  const officerInvite = invitesList.body.invites.find((i) => i.email === "officer@ministry.go.ug");
  assert.ok(officerInvite, "Officer invite should exist");
  await post(`/api/invites/${officerInvite.token}/accept`, {}, collabToken);
  console.log("✓ Collaborator (Officer) accepted invite and bound ACL to document");

  // 5. Granular Resharing Restriction Enforcement
  console.log("\n[Test 3] Granular Resharing Restriction Enforcement");
  // Collaborator attempts to invite a third party while restrict_resharing is true
  let resharingBlocked = false;
  try {
    await post(
      `/api/documents/${docId}/invites`,
      {
        email: "outsider@external.com",
        role: "viewer",
      },
      collabToken
    );
  } catch (err) {
    if (err.statusCode === 403 && err.message.includes("Resharing is restricted")) {
      resharingBlocked = true;
    } else {
      throw err;
    }
  }
  assert.ok(resharingBlocked, "Non-owner collaborator must be blocked from inviting when restrict_resharing is enabled");
  console.log("✓ Blocked collaborator resharing attempt with 403 Forbidden (policy enforced)");

  // Owner CAN still invite when restrict_resharing is true
  const ownerInviteRes = await post(
    `/api/documents/${docId}/invites`,
    {
      email: "deputy@ministry.go.ug",
      role: "commenter",
    },
    ownerToken
  );
  assert.equal(ownerInviteRes.status, 201);
  console.log("✓ Owner successfully invited new collaborator while resharing remains restricted to others");

  // Test 3B: Sharing to a Local Network IP Address (LAN peer)
  console.log("\n[Test 3B] Sharing to a Local Network IP Address (LAN)");
  const lanInviteRes = await post(
    `/api/documents/${docId}/invites`,
    {
      email: "192.168.1.50",
      role: "editor",
    },
    ownerToken
  );
  assert.equal(lanInviteRes.status, 201);
  assert.equal(lanInviteRes.body.target, "192.168.1.50");
  assert.equal(lanInviteRes.body.is_local_lan, true);
  assert.ok(lanInviteRes.body.invite_url.includes("token="));
  console.log(`✓ Owner successfully shared document with local network peer at 192.168.1.50: ${lanInviteRes.body.invite_url}`);

  // LAN peer accepts the invitation token
  const lanPeerToken = await obtainToken("lan_officer@district.go.ug", "password123", "LAN District Officer");
  const lanInviteToken = lanInviteRes.body.invite.token;
  const lanAcceptRes = await post(`/api/invites/${lanInviteToken}/accept`, {}, lanPeerToken);
  assert.equal(lanAcceptRes.status, 200);
  console.log("✓ Local network peer successfully accepted token and gained document access");

  // 6. Owner Security Alert Notifications
  console.log("\n[Test 4] Owner Notifications on Download, Copy and Reshare");

  // Test 4A: Collaborator downloads document
  const downloadRes = await get(`/api/documents/${docId}/download`, collabToken, {
    "X-Forwarded-For": "102.218.45.10",
  });
  assert.equal(downloadRes.status, 200);
  console.log("✓ Collaborator downloaded document");

  // Verify owner received security notification email
  const adminEmailList = await get("/api/admin/emails", adminToken);
  const downloadAlert = adminEmailList.body.emails.find(
    (e) =>
      e.recipient === "director@ministry.go.ug" &&
      e.subject.toLowerCase().includes("alert") &&
      e.subject.toLowerCase().includes("downloaded")
  );
  assert.ok(downloadAlert, "Owner should receive an alert email for collaborator download");
  assert.ok(downloadAlert.body_html.includes("Downloaded") || downloadAlert.body_html.includes("downloaded"), "Email body must describe downloaded action");
  console.log(`✓ Owner notified via email: "${downloadAlert.subject}"`);

  // Test 4B: Collaborator copies/duplicates document
  const copyRes = await post(
    `/api/documents/${docId}/copy`,
    {
      name: "Duplicate - Budget Strategy for Regional Office",
    },
    collabToken,
    { "X-Forwarded-For": "102.218.45.10" }
  );
  assert.equal(copyRes.status, 201);
  const duplicateDocId = copyRes.body.document.id;
  assert.equal(copyRes.body.document.name, "Duplicate - Budget Strategy for Regional Office");
  console.log(`✓ Collaborator duplicated document into: ${duplicateDocId}`);

  // Verify owner received security notification email for copy
  const updatedEmailList = await get("/api/admin/emails", adminToken);
  const copyAlert = updatedEmailList.body.emails.find(
    (e) =>
      e.recipient === "director@ministry.go.ug" &&
      e.subject.toLowerCase().includes("alert") &&
      e.subject.toLowerCase().includes("copied")
  );
  assert.ok(copyAlert, "Owner should receive an alert email for collaborator copy");
  assert.ok(copyAlert.body_html.includes("Copied") || copyAlert.body_html.includes("copied"), "Email body must describe copy action");
  console.log(`✓ Owner notified via email: "${copyAlert.subject}"`);

  // Test 4C: Owner permits resharing; collaborator shares; owner is notified
  await put(
    `/api/documents/${docId}/security`,
    {
      restrict_resharing: false,
      notify_on_share: true,
      notify_on_download: true,
      notify_on_copy: true,
      allowed_domains: [],
      allowed_countries: [],
      block_proxies: false,
    },
    ownerToken
  );
  console.log("✓ Disabled restrict_resharing with notify_on_share active");

  // Now collaborator shares with outsider
  const collabInviteRes = await post(
    `/api/documents/${docId}/invites`,
    {
      email: "consultant@external.com",
      role: "viewer",
    },
    collabToken
  );
  assert.equal(collabInviteRes.status, 201);
  console.log("✓ Collaborator shared document with consultant@external.com");

  // Verify owner received security notification email for resharing
  const finalEmailList = await get("/api/admin/emails", adminToken);
  const shareAlert = finalEmailList.body.emails.find(
    (e) =>
      e.recipient === "director@ministry.go.ug" &&
      e.subject.toLowerCase().includes("alert") &&
      e.subject.toLowerCase().includes("shared")
  );
  assert.ok(shareAlert, "Owner should receive an alert email when collaborator shares document");
  console.log(`✓ Owner notified via email: "${shareAlert.subject}"`);

  // 7. Clean up email group
  console.log("\n[Test 5] Delete Email Group");
  const delRes = await del(`/api/email-groups/${groupId}`, {}, ownerToken);
  assert.equal(delRes.status, 200);
  assert.equal(delRes.body.deleted, true);
  console.log(`✓ Deleted email group: ${groupId}`);

  // 8. In-App Notification Feed & Activity Verification
  console.log("\n[Test 6] In-App Notifications Feed & Activity Verification");
  const notifRes = await get("/api/notifications", ownerToken);
  assert.equal(notifRes.status, 200);
  assert.ok(Array.isArray(notifRes.body.notifications));
  assert.ok(notifRes.body.unread_count > 0, "Owner should have unread notifications");
  console.log(`✓ Retrieved ${notifRes.body.notifications.length} in-app notification(s), unread: ${notifRes.body.unread_count}`);

  const notifEventTypes = notifRes.body.notifications.map((n) => n.event_type);
  assert.ok(notifEventTypes.includes("downloaded"), "In-app notifications must record downloaded event");
  assert.ok(notifEventTypes.includes("copied"), "In-app notifications must record copied event");
  assert.ok(notifEventTypes.includes("shared"), "In-app notifications must record shared event");
  console.log("✓ In-app feed contains downloaded, copied, and shared events with document details");

  // 9. Role Hierarchy Enforcement & Blocked Share Attempts
  console.log("\n[Test 7] Role Hierarchy Enforcement & Unauthorized Share Logging");
  const viewerToken = await obtainToken("consultant@external.com", "password123", "Consultant External");

  // Attempt 7A: Viewer tries to invite/share
  try {
    await post(
      `/api/documents/${docId}/invites`,
      { email: "spy@competitor.com", role: "viewer" },
      viewerToken
    );
    assert.fail("Viewer should NOT be able to invite collaborators!");
  } catch (err) {
    assert.equal(err.statusCode, 403);
    assert.ok(
      err.response?.error?.message?.includes("Hierarchy violation") ||
      err.response?.error?.message?.includes("hierarchy") ||
      err.response?.error?.message?.includes("permission"),
      "Error must indicate hierarchy violation"
    );
    console.log("✓ Viewer invite rejected with 403 Hierarchy violation");
  }

  // Attempt 7B: Editor tries to grant owner role
  try {
    await post(
      `/api/documents/${docId}/invites`,
      { email: "friend@ministry.go.ug", role: "owner" },
      collabToken
    );
    assert.fail("Editor should NOT be able to grant owner role!");
  } catch (err) {
    assert.equal(err.statusCode, 403);
    assert.ok(
      err.response?.error?.message?.includes("Hierarchy violation") ||
      err.response?.error?.message?.includes("owner permissions"),
      "Error must indicate editor cannot grant owner"
    );
    console.log("✓ Privilege escalation attempt rejected with 403 Hierarchy violation");
  }

  // Verify owner in-app notification logs captured the blocked share attempts
  const updatedNotifs = await get("/api/notifications", ownerToken);
  const blockedNotifs = updatedNotifs.body.notifications.filter((n) => n.event_type === "share_attempt_blocked");
  assert.ok(blockedNotifs.length > 0, "Owner must receive in-app notifications of blocked share attempts");
  console.log(`✓ Owner received ${blockedNotifs.length} in-app alert(s) for blocked share attempts:`, blockedNotifs[0].title);

  // 10. Document-Specific Activity Log Endpoint
  console.log("\n[Test 8] Document-Specific Activity Log Endpoint (/api/documents/:id/activity)");
  const activityRes = await get(`/api/documents/${docId}/activity`, ownerToken);
  assert.equal(activityRes.status, 200);
  assert.equal(activityRes.body.document_id, docId);
  assert.ok(Array.isArray(activityRes.body.activity));
  assert.ok(activityRes.body.activity.length >= 3, "Activity log must contain at least 3 events");
  console.log(`✓ Document activity log retrieved with ${activityRes.body.activity.length} event(s)`);

  // Non-owner collaborator cannot access document activity
  try {
    await get(`/api/documents/${docId}/activity`, collabToken);
    assert.fail("Non-owner should not be permitted to read document activity logs");
  } catch (err) {
    assert.equal(err.statusCode, 403);
    console.log("✓ Non-owner document activity inspection rejected with 403 Forbidden");
  }

  // 11. Platform-Wide VPN & Proxy Blocking
  console.log("\n[Test 9] Platform-Wide VPN & Proxy Perimeter Gate");
  const curSec = await get("/api/admin/security/config", adminToken);
  const secCfg = {
    ...(curSec.body?.config || curSec.body || {}),
    block_all_proxies: true,
  };
  await put("/api/admin/security/config", secCfg, adminToken);
  try {
    await get("/api/documents", ownerToken, { "X-Vpn": "true" });
    assert.fail("Request with X-Vpn should be blocked platform-wide!");
  } catch (err) {
    assert.equal(err.statusCode, 403);
    assert.equal(err.response?.error?.code, "proxy_forbidden");
    console.log("✓ Platform API access on VPN blocked with 403 proxy_forbidden");
  }

  try {
    await get("/api/workspaces", ownerToken, { "Via": "1.1 anonymizer.vpn.net" });
    assert.fail("Request with Via header should be blocked platform-wide!");
  } catch (err) {
    assert.equal(err.statusCode, 403);
    assert.equal(err.response?.error?.code, "proxy_forbidden");
    console.log("✓ Platform API access via anonymizer proxy blocked with 403 proxy_forbidden");
  }

  // 12. Mark All Notifications Read
  console.log("\n[Test 10] Mark All Notifications Read");
  const markReadRes = await post("/api/notifications/read-all", {}, ownerToken);
  assert.equal(markReadRes.status, 200);
  assert.equal(markReadRes.body.unread_count, 0);

  const afterRead = await get("/api/notifications", ownerToken);
  assert.equal(afterRead.body.unread_count, 0);
  console.log("✓ All owner notifications successfully marked as read (unread_count: 0)");

  console.log("\n===============================================================================");
  console.log("  ALL TESTS PASSED: EMAIL GROUPS, PRIVACY, VPN & IN-APP ALERTS VERIFIED        ");
  console.log("===============================================================================\n");
}

main().catch((err) => {
  console.error("\n❌ TEST SUITE FAILED:\n", err);
  process.exit(1);
});
