// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import http from "node:http";

function post(path, body, token) {
  return request("POST", path, body, token);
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
        port: 8787,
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
  console.log("=== Testing OpenDoc Self-Hosted Hub Collaboration & Import Suite ===");

  // 1. Healthz
  const health = await get("/healthz");
  console.log("1. /healthz check passed:", health);
  assert.equal(health.status, "ok");

  // 2. Login or Register Ada (Owner)
  let adaToken;
  try {
    const loginRes = await post("/api/auth/login", {
      email: "ada@opendoc.local",
      password: "password123",
    });
    console.log("2. Login passed for:", loginRes.user.email);
    adaToken = loginRes.token;
  } catch {
    console.log("2. Registering Ada...");
    const regRes = await post("/api/auth/register", {
      email: "ada@opendoc.local",
      password: "password123",
      display_name: "Ada Lovelace",
    });
    console.log("2. Register passed for:", regRes.user.email);
    adaToken = regRes.token;
  }

  // 3. Document Import (.docx / .odt / .rtf / .txt)
  const sampleDocBase64 = Buffer.from("Self-Hosted OpenDoc Real-Time Multi-User Collaboration Test Content").toString("base64");
  const importRes = await post(
    "/api/documents/import",
    {
      title: "Strategic Roadmap 2027.docx",
      format: "docx",
      file_base64: sampleDocBase64,
    },
    adaToken
  );
  console.log("3. Document import passed. Document ID:", importRes.document.id);
  assert.ok(importRes.document.id);
  assert.ok(importRes.editor_url.includes(importRes.document.room_id));
  const docId = importRes.document.id;
  const roomId = importRes.document.room_id;

  // 4. Send Email Invitation to a new colleague (not yet registered) as 'editor'
  const newColleagueEmail = `colleague_${Date.now()}@example.com`;
  const inviteRes = await post(
    `/api/documents/${encodeURIComponent(docId)}/invites`,
    {
      email: newColleagueEmail,
      role: "editor",
    },
    adaToken
  );
  console.log("4. Created invite for new colleague. Token:", inviteRes.invite.token);
  assert.equal(inviteRes.invite.role, "editor");
  assert.equal(inviteRes.invite.status, "pending");
  assert.equal(inviteRes.invite.email, newColleagueEmail);
  const inviteToken = inviteRes.invite.token;

  // 5. Inspect Invitation anonymously (landing page preview)
  const preview = await get(`/api/invites/${encodeURIComponent(inviteToken)}`);
  console.log("5. Anonymous invite preview passed:", preview.document_title, "role:", preview.invite.role);
  assert.equal(preview.document_title, "Strategic Roadmap 2027.docx");
  assert.equal(preview.invite.role, "editor");
  assert.equal(preview.invite.status, "pending");

  // 6. Colleague registers using that email address
  const colleagueReg = await post("/api/auth/register", {
    email: newColleagueEmail,
    password: "securepassword123",
    display_name: "Colleague Smith",
  });
  console.log("6. Colleague registered and auto-claimed invite:", colleagueReg.user.email);
  const colleagueToken = colleagueReg.token;

  // 7. Colleague enters room with 'editor' permissions
  const grantRes = await post(
    `/api/rooms/${encodeURIComponent(roomId)}/grant`,
    { client_id: "colleague-tab-1" },
    colleagueToken
  );
  console.log("7. Colleague room grant verified. Role:", grantRes.role);
  assert.equal(grantRes.role, "editor");
  assert.ok(grantRes.token);

  // 8. Register an existing user (Bob) first
  const bobEmail = `bob_${Date.now()}@example.com`;
  const bobReg = await post("/api/auth/register", {
    email: bobEmail,
    password: "bobpassword123",
    display_name: "Bob Reviewer",
  });
  console.log("8. Registered existing user Bob:", bobReg.user.email);
  const bobToken = bobReg.token;

  // 9. Send invite to existing user Bob as 'commenter' (instant direct ACL grant)
  const bobInviteRes = await post(
    `/api/documents/${encodeURIComponent(docId)}/invites`,
    {
      email: bobEmail,
      role: "commenter",
    },
    adaToken
  );
  console.log("9. Created invite for existing user Bob (instant ACL):", bobInviteRes.invite.status);
  assert.equal(bobInviteRes.invite.role, "commenter");
  assert.equal(bobInviteRes.invite.status, "accepted");

  // 10. Bob immediately requests room grant (verify 'commenter' permission)
  const bobGrant = await post(
    `/api/rooms/${encodeURIComponent(roomId)}/grant`,
    { client_id: "bob-tab-1" },
    bobToken
  );
  console.log("10. Bob room grant verified. Role:", bobGrant.role);
  assert.equal(bobGrant.role, "commenter");
  assert.ok(bobGrant.token);

  // 11. Verify Invites List on Owner Dashboard
  const invitesList = await get(`/api/documents/${encodeURIComponent(docId)}/invites`, adaToken);
  console.log("11. Invites list verified. Total invites:", invitesList.invites.length);
  assert.equal(invitesList.invites.length, 2);

  // 12. Verify Document List for Colleague shows the shared document
  const colleagueDocs = await get("/api/documents", colleagueToken);
  const sharedDocFound = colleagueDocs.documents.some((d) => (d.document?.id || d.id) === docId);
  console.log("12. Shared document listed in Colleague workspace:", sharedDocFound);
  assert.ok(sharedDocFound);

  console.log("\n=======================================================");
  console.log(" ALL 12 INTEGRATION VERIFICATIONS PASSED SUCCESSFULLY!");
  console.log("=======================================================\n");
}

main().catch((err) => {
  console.error("FAILED:", err);
  process.exit(1);
});
