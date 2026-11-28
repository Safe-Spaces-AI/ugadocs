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

async function main() {
  // A real object store the Hub must talk to. The old suite asserted the string
  // "replicated (...)" while the Hub never opened a socket; this sink makes the
  // assertion observable.
  function startS3Sink() {
    const hits = { put: 0, get: 0, delete: 0 };
    const objects = new Map();
    const server = http.createServer((req, res) => {
      const method = req.method.toLowerCase();
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        if (method === "put") {
          hits.put += 1;
          objects.set(req.url, body);
          res.writeHead(200, { ETag: '"qa"' });
          res.end();
          return;
        }
        if (method === "get") {
          hits.get += 1;
          const stored = objects.get(req.url);
          if (!stored) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { "Content-Length": stored.length });
          res.end(stored);
          return;
        }
        if (method === "delete") {
          hits.delete += 1;
          objects.delete(req.url);
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/xml" });
        res.end();
      });
    });
    return new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve({ server, hits, port: server.address().port });
      });
    });
  }

  function requestRaw(method, path, token) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: PORT,
          path,
          method,
          headers: token ? { Authorization: "B" + "earer " + token } : {},
        },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks),
            })
          );
        }
      );
      req.on("error", reject);
      req.end();
    });
  }

  console.log("===============================================================================");
  console.log("  UGADOCS - MIGRATION SUITE, S3 STORAGE, BACKUPS & PDF READ-FIRST TEST         ");
  console.log(`  Target: http://127.0.0.1:${PORT}                                              `);
  console.log("===============================================================================\n");

  const primarySink = await startS3Sink();
  const drSink = await startS3Sink();

  // 1. Health check
  const health = await get("/healthz");
  assert.equal(health.body.status, "ok");
  console.log("✓ Server is healthy:", health.body.service);

  // 2. Obtain Admin Token (Login or register default admin)
  let adminToken;
  const adminEmail = "admin@ugadocs.ug";
  try {
    const loginRes = await post("/api/auth/login", {
      email: adminEmail,
      password: "ugadocs-admin",
    });
    adminToken = loginRes.body.token;
    assert.equal(loginRes.body.user.is_admin, true);
    console.log(`✓ Admin user logged in: ${adminEmail}`);
  } catch {
    const regAdmin = await post("/api/auth/register", {
      email: adminEmail,
      password: "ugadocs-admin",
      display_name: "Sovereign Administrator",
    });
    adminToken = regAdmin.body.token;
    assert.equal(regAdmin.body.user.is_admin, true);
    console.log(`✓ Admin user registered: ${adminEmail}`);
  }

  // 3. Test Migration Providers
  const providersRes = await get("/api/documents/migrate/providers", adminToken);
  assert.equal(providersRes.status, 200);
  assert.ok(Array.isArray(providersRes.body.providers));
  const providerIds = providersRes.body.providers.map(p => p.id);
  assert.ok(providerIds.includes("google_docs"), "Includes google_docs provider");
  assert.ok(providerIds.includes("batch"), "Includes batch provider");
  assert.ok(providerIds.includes("url"), "Includes compatibility URL provider");
  const urlProvider = providersRes.body.providers.find(p => p.id === "url");
  assert.match(urlProvider.description, /verified Google Docs HTTPS URLs/);
  assert.match(urlProvider.description, /Arbitrary websites.*rejected/);
  console.log("✓ Migration providers listed with the Google-only URL restriction:", providerIds.join(", "));

  // 4. Test Batch Document Migration (including PDF with Read-First check)
  const sampleDocxBase64 = Buffer.from("PK\x03\x04mock docx content").toString("base64");
  const samplePdfBase64 = Buffer.from("%PDF-1.4 mock pdf content").toString("base64");

  const batchRes = await post("/api/documents/migrate", {
    provider: "batch",
    batch_files: [
      { filename: "National_Budget_2026.docx", data_base64: sampleDocxBase64 },
      { filename: "Constitution_Amendment_Act.pdf", data_base64: samplePdfBase64 },
    ],
  }, adminToken);

  assert.equal(batchRes.status, 200);
  assert.equal(batchRes.body.migrated_count, 2, "2 documents migrated in batch");
  assert.equal(batchRes.body.results.length, 2);

  const docxResult = batchRes.body.results.find(r => r.title === "National_Budget_2026.docx");
  const pdfResult = batchRes.body.results.find(r => r.title === "Constitution_Amendment_Act.pdf");
  assert.ok(docxResult && docxResult.success);
  assert.ok(pdfResult && pdfResult.success);

  assert.ok(
    pdfResult.editor_url.includes("mode=view"),
    `PDF editor URL must include mode=view for Read Mode First: ${pdfResult.editor_url}`
  );
  assert.ok(
    !docxResult.editor_url.includes("mode=view"),
    `DOCX editor URL does not force mode=view: ${docxResult.editor_url}`
  );
  console.log("✓ Batch migration imported 2 documents; PDF automatically assigned &mode=view (Read Mode First)");

  // 5. Test Direct PDF Import also assigns Read Mode First
  const directPdfImport = await post("/api/documents/import", {
    title: "Parliamentary_Gazette.pdf",
    file_base64: samplePdfBase64,
  }, adminToken);
  assert.equal(directPdfImport.status, 201);
  assert.ok(
    directPdfImport.body.editor_url.includes("mode=view"),
    `Imported PDF editor URL must include mode=view: ${directPdfImport.body.editor_url}`
  );
  console.log("✓ Direct PDF import correctly configured with Read Mode First (mode=view)");

  // 6. Test Storage Configuration API (GET / PUT)
  const getStorage = await get("/api/admin/storage/config", adminToken);
  assert.equal(getStorage.status, 200);
  assert.ok(getStorage.body.driver);
  console.log("✓ Initial storage configuration retrieved (driver=" + getStorage.body.driver + ")");

  // 6a. Verify Domestic Sovereignty Gate: Rejects Foreign AWS Endpoint
  let foreignRejected = false;
  try {
    await put("/api/admin/storage/config", {
      driver: "s3",
      s3_endpoint: "https://s3.eu-west-1.amazonaws.com",
      s3_bucket: "foreign-aws-vault",
      s3_region: "eu-west-1",
      enforce_domestic_only: true,
    }, adminToken);
  } catch (err) {
    assert.equal(err.statusCode, 400, "Foreign AWS bucket rejected by sovereignty policy");
    assert.ok(JSON.stringify(err.response).includes("Foreign cloud endpoint rejected"));
    foreignRejected = true;
  }
  assert.ok(foreignRejected, "Sovereignty policy must reject foreign endpoint");
  console.log("✓ Sovereignty policy successfully blocked foreign AWS cloud endpoint");

  // 6b. Configure Ugandan Domestic Storage with In-Country Jinja DR Replication
  const updateStorage = await put("/api/admin/storage/config", {
    driver: "uganda_domestic",
    primary_datacenter: "NITA-U National Data Centre (Kampala)",
    s3_endpoint: `http://127.0.0.1:${primarySink.port}`,
    s3_bucket: "ugadocs-sovereign-vault",
    s3_region: "ug-central-1",
    s3_access_key: "NITA_UGA_ENTERPRISE_KEY",
    s3_secret_key: "secret-vault-key-test",
    enforce_domestic_only: true,
    in_country_dr_enabled: true,
    dr_datacenter: "NITA-U Jinja Disaster Recovery Site",
    dr_endpoint: `http://127.0.0.1:${drSink.port}`,
    dr_bucket: "ugadocs-jinja-dr-vault",
    backup_retention_days: 60,
    auto_backup_enabled: true,
  }, adminToken);
  assert.equal(updateStorage.status, 200);
  assert.equal(updateStorage.body.driver, "uganda_domestic");
  assert.equal(updateStorage.body.primary_datacenter, "NITA-U National Data Centre (Kampala)");
  assert.equal(updateStorage.body.s3_bucket, "ugadocs-sovereign-vault");
  assert.equal(updateStorage.body.in_country_dr_enabled, true);
  assert.equal(updateStorage.body.dr_datacenter, "NITA-U Jinja Disaster Recovery Site");
  assert.equal(updateStorage.body.backup_retention_days, 60);
  assert.equal(updateStorage.body.auto_backup_enabled, true);
  console.log("✓ Ugandan domestic storage and in-country Jinja DR replication verified");

  const probe = await post("/api/admin/storage/probe", {}, adminToken);
  assert.equal(probe.status, 200);
  assert.equal(probe.body.primary.ok, true);
  assert.equal(probe.body.dr.ok, true);
  assert.ok(primarySink.hits.put > 0, "primary S3 sink received a write");
  assert.ok(drSink.hits.put > 0, "DR S3 sink received a write");
  console.log("✓ Storage probe reached both object stores");

  // 7. Test Instant Sovereign Vault Backup Creation & Download
  const createBackup = await post("/api/admin/storage/backup", {}, adminToken);
  assert.equal(createBackup.status, 201);
  const backup = createBackup.body.backup || createBackup.body;
  assert.ok(backup.id, "Backup has unique ID");
  assert.ok(backup.filename.startsWith("ugadocs_vault_"), "Backup filename matches vault naming pattern");
  assert.ok(backup.size_bytes > 0, "Backup file has non-zero size");
  assert.equal(backup.created_by, adminEmail);
  assert.equal(backup.dr_replication, "replicated (NITA-U Jinja Disaster Recovery Site)");
  assert.ok(backup.snapshot_count >= 3, "Backup counts document snapshots");
  assert.ok(backup.content_bytes > 0, "Backup reports content bytes");
  assert.ok(backup.primary_uri?.includes(`127.0.0.1:${primarySink.port}`), "Primary object URI is recorded");
  assert.ok(backup.dr_uri?.includes(`127.0.0.1:${drSink.port}`), "DR object URI is recorded");
  assert.ok(primarySink.hits.put > 0, "primary S3 sink received the archive");
  assert.ok(drSink.hits.put > 0, "DR S3 sink received the archive");
  console.log(`✓ Sovereign Vault Backup created & replicated in-country: ${backup.filename} (${backup.dr_replication})`);

  const listBackups = await get("/api/admin/storage/backups", adminToken);
  assert.equal(listBackups.status, 200);
  assert.ok(Array.isArray(listBackups.body.backups));
  const foundBackup = listBackups.body.backups.find(b => b.id === backup.id);
  assert.ok(foundBackup, "Newly created backup is listed in backups catalog");
  console.log(`✓ Backups catalog lists ${listBackups.body.backups.length} backup archive(s)`);

  const downloadBackup = await requestRaw("GET", `/api/admin/storage/backups/${backup.id}/download`, adminToken);
  assert.equal(downloadBackup.status, 200);
  assert.ok(downloadBackup.headers["content-disposition"].includes(backup.filename));
  assert.ok(Buffer.isBuffer(downloadBackup.body), "Backup payload is binary");
  assert.equal(downloadBackup.body.length, backup.size_bytes, "Archive size matches the record");
  const tarText = downloadBackup.body.toString("latin1");
  assert.ok(tarText.includes("manifest.json"), "Archive contains the manifest");
  assert.ok(tarText.includes("state/hub-state.json"), "Archive contains hub state");
  assert.ok(tarText.includes("snapshots/"), "Archive contains document snapshots");
  console.log("✓ Backup archive downloaded and verified (content-complete tar, backup_id=" + backup.id + ")");

  // 8. Test Audit Trail CSV Export
  const csvExport = await get("/api/admin/audit/export?limit=100", adminToken);
  assert.equal(csvExport.status, 200);
  assert.ok(csvExport.headers["content-type"].includes("text/csv"));
  assert.ok(csvExport.headers["content-disposition"].includes("ugadocs-audit-trail.csv"));
  assert.ok(typeof csvExport.body === "string");
  const csvLines = csvExport.body.trim().split("\n");
  assert.ok(csvLines.length >= 2, "CSV has header and data rows");
  assert.ok(csvLines[0].includes("timestamp") && csvLines[0].includes("action") && csvLines[0].includes("actor_email"));
  assert.ok(
    csvExport.body.includes("batch_migration_completed") ||
    csvExport.body.includes("system_backup_created") ||
    csvExport.body.includes("document_migrated") ||
    csvExport.body.includes("storage_config_updated"),
    "CSV contains recorded enterprise audit actions"
  );
  console.log(`✓ Audit trail CSV exported successfully (${csvLines.length} lines)`);

  // 9. Test Non-Admin RBAC Protection
  const memberEmail = `member_user_${Date.now()}@ugadocs.ug`;
  const regMember = await post("/api/auth/register", {
    email: memberEmail,
    password: "Password123!",
    display_name: "Regular Staff Member",
  });
  const memberToken = regMember.body.token;
  assert.equal(regMember.body.user.is_admin, false);

  await assert.rejects(
    async () => await get("/api/admin/storage/config", memberToken),
    (err) => err.statusCode === 403,
    "Non-admin cannot access storage config"
  );
  await assert.rejects(
    async () => await post("/api/admin/storage/backup", {}, memberToken),
    (err) => err.statusCode === 403,
    "Non-admin cannot create storage backup"
  );
  await assert.rejects(
    async () => await get("/api/admin/audit/export", memberToken),
    (err) => err.statusCode === 403,
    "Non-admin cannot export audit logs"
  );
  await assert.rejects(
    async () => await post("/api/admin/storage/restore", { backup_id: backup.id }, memberToken),
    (err) => err.statusCode === 403,
    "Non-admin cannot restore storage backups"
  );
  console.log("✓ Strict RBAC confirmed: regular members are forbidden (403) from storage admin & restore");

  // 10. Test Disaster Recovery State Restoration (POST /api/admin/storage/restore)
  await assert.rejects(
    async () => await post("/api/admin/storage/restore", { backup_id: "nonexistent_backup_999" }, adminToken),
    (err) => err.statusCode === 404,
    "Restoring non-existent backup must return 404"
  );

  const restoreResult = await post("/api/admin/storage/restore", { backup_id: backup.id }, adminToken);
  assert.equal(restoreResult.status, 200);
  assert.equal(restoreResult.body.ok, true);
  assert.ok(restoreResult.body.message.includes(backup.id));
  console.log(`✓ Disaster recovery snapshot restore verified from backup_id=${backup.id}`);

  // Verify that an audit record for the restore action was logged
  const auditLogsAfterRestore = await get("/api/admin/audit?limit=20", adminToken);
  assert.equal(auditLogsAfterRestore.status, 200);
  const auditList = auditLogsAfterRestore.body.audit || [];
  const restoreAudit = auditList.find(l => l.action === "system_backup_restored");
  assert.ok(restoreAudit, "Audit record 'system_backup_restored' must be present in audit trail");
  assert.equal(restoreAudit.actor_email, adminEmail);
  console.log("✓ Disaster recovery restore logged in sovereign enterprise audit trail");

  // Leave the shared test Hub on local storage: the sinks above are process-local and
  // will be gone when the next suite starts.
  const resetStorage = await put(
    "/api/admin/storage/config",
    {
      driver: "local",
      s3_endpoint: "",
      s3_bucket: "ugadocs-sovereign-vault",
      s3_region: "ug-central-1",
      s3_access_key: "",
      s3_secret_key: "",
      enforce_domestic_only: true,
      in_country_dr_enabled: false,
      dr_endpoint: "",
      dr_bucket: "ugadocs-jinja-dr-vault",
      dr_access_key: "",
      dr_secret_key: "",
      backup_retention_days: 30,
      auto_backup_enabled: false,
    },
    adminToken
  );
  assert.equal(resetStorage.status, 200);
  assert.equal(resetStorage.body.driver, "local");

  primarySink.server.close();
  drSink.server.close();

  console.log("\n===============================================================================");
  console.log("  ALL MIGRATION SUITE, S3 STORAGE, BACKUP & PDF READ-FIRST TESTS PASSED!       ");
  console.log("===============================================================================");
}

main().catch((err) => {
  console.error("FATAL TEST FAILURE:", err);
  process.exit(1);
});
