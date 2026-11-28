import fs from "node:fs";
import crypto from "node:crypto";

const BASE = "http://127.0.0.1:8787";
const out = { tests: [], state: {} };

function hash(buf) {
  return crypto.createHash("sha256").update(Buffer.from(buf)).digest("hex");
}

async function req(method, path, body, token, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get("content-type") || "";
  let payload;
  if (ct.includes("application/json")) payload = await res.json();
  else payload = Buffer.from(await res.arrayBuffer());
  return { status: res.status, body: payload, headers: res.headers };
}

function record(name, pass, detail) {
  out.tests.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " :: " + detail : ""}`);
}

async function main() {
  // 0. Admin login
  const login = await req("POST", "/api/auth/login", {
    email: "admin@ugadocs.ug",
    password: "ugadocs-admin",
  });
  if (login.status !== 200) throw new Error("login failed: " + JSON.stringify(login.body));
  const token = login.body.token;
  record("admin login", true, login.body.user.email);

  // 1. Configure S3 driver pointed at a local sink that returns 500 on writes.
  const storage = await req(
    "PUT",
    "/api/admin/storage/config",
    {
      driver: "uganda_domestic",
      primary_datacenter: "QA Domestic DC",
      s3_endpoint: "http://127.0.0.1:9000",
      s3_bucket: "qa-vault",
      s3_region: "ug-central-1",
      s3_access_key: "QAKEY",
      s3_secret_key: "QASECRET",
      enforce_domestic_only: false,
      in_country_dr_enabled: true,
      dr_datacenter: "QA DR Site",
      dr_endpoint: "http://127.0.0.1:9001",
      dr_bucket: "qa-dr-vault",
      backup_retention_days: 30,
      auto_backup_enabled: false,
    },
    token
  );
  record("storage config accepted", storage.status === 200, `status=${storage.status} driver=${storage.body.driver}`);

  // 2. Import real DOCX bytes.
  const docx = fs.readFileSync("webapp/sample.docx");
  const docHash = hash(docx);
  const imp = await req(
    "POST",
    "/api/documents/import",
    { title: "QA Zero-Mock Document.docx", file_base64: docx.toString("base64") },
    token
  );
  if (imp.status !== 201) throw new Error("import failed: " + JSON.stringify(imp.body));
  const doc = imp.body.document;
  out.state.docId = doc.id;
  out.state.roomId = doc.room_id;
  out.state.docxHash = docHash;
  out.state.docxBytes = docx.length;
  record("real DOCX imported", true, `${docx.length} bytes room=${doc.room_id}`);

  // 3. Publish a second real snapshot revision.
  const snapPut = await req(
    "PUT",
    `/api/rooms/${doc.room_id}/snapshot?revision=1`,
    { snapshot_base64: docx.toString("base64") },
    token
  );
  record("snapshot published", snapPut.status === 200, JSON.stringify(snapPut.body));

  const snapGet = await req("GET", `/api/rooms/${doc.room_id}/snapshot?revision=1`, undefined, token);
  record(
    "snapshot round-trip",
    snapGet.status === 200 && hash(snapGet.body) === docHash,
    `status=${snapGet.status} bytes=${snapGet.body.length} hash=${hash(snapGet.body).slice(0, 12)}`
  );

  // 4. Create a backup and inspect its contents.
  const bak = await req("POST", "/api/admin/storage/backup", {}, token);
  if (bak.status !== 201) throw new Error("backup failed: " + JSON.stringify(bak.body));
  const backup = bak.body.backup || bak.body;
  out.state.backupId = backup.id;
  record("backup created", true, `${backup.filename} ${backup.size_bytes}B dr="${backup.dr_replication}"`);

  const dl = await req("GET", `/api/admin/storage/backups/${backup.id}`, undefined, token);
  const bundle = dl.body && typeof dl.body === "object" && !Buffer.isBuffer(dl.body)
    ? dl.body
    : JSON.parse(dl.body.toString("utf8"));
  const keys = Object.keys(bundle);
  const hasPayload = keys.some((k) => /room|snapshot|journal|file|blob/i.test(k) && k !== "room_count" && k !== "snapshot_count");
  out.state.backupKeys = keys;
  out.state.backupRoomCount = bundle.room_count;
  out.state.backupSnapshotCount = bundle.snapshot_count;
  record(
    "backup archive payload completeness",
    hasPayload,
    `keys=[${keys.join(",")}] room_count=${bundle.room_count} snapshot_count=${bundle.snapshot_count}`
  );

  // 5. SMTP with TLS + credentials against a sink that rejects DATA and never does TLS.
  const emailCfg = await req(
    "PUT",
    "/api/admin/email/config",
    {
      enabled: true,
      smtp_host: "127.0.0.1",
      smtp_port: 2525,
      smtp_user: "qa-user",
      smtp_pass: "qa-pass",
      smtp_tls: true,
      from_name: "QA Sender",
      from_email: "qa@ugadocs.ug",
    },
    token
  );
  record("smtp config accepted", emailCfg.status === 200, `status=${emailCfg.status}`);

  const mail = await req("POST", "/api/admin/emails/test", { to: "recipient@example.ug" }, token);
  const delivered = mail.status === 200 && mail.body.status === "delivered";
  out.state.smtpStatus = mail.body.status;
  record("smtp reports delivered after 550", !delivered, `reported="${mail.body.status}" (a correct client would report failure)`);

  // 6. Geofence: allowed_countries=["UG"], block_proxies=true.
  const geoDoc = await req(
    "POST",
    "/api/documents",
    { title: "QA Geofence Document", snapshot_base64: docx.toString("base64") },
    token
  );
  const gdoc = geoDoc.body.document;
  out.state.geoRoomId = gdoc.room_id;
  out.state.geoDocId = gdoc.id;
  const sec = await req(
    "PUT",
    `/api/documents/${gdoc.id}/security`,
    { allowed_domains: [], allowed_countries: ["UG"], block_proxies: true },
    token
  );
  record("geofence policy set", sec.status === 200, JSON.stringify(sec.body.security || sec.body));

  const cases = [
    ["declared foreign country US", { "X-Country-Code": "US" }, 403, "geofence_forbidden"],
    ["declared UG from same foreign-capable client", { "X-Country-Code": "UG" }, 200, null],
    ["IP path 8.8.8.8 (table says US)", { "X-Forwarded-For": "8.8.8.8" }, 403, "geofence_forbidden"],
    ["unknown IP 1.2.3.4 (defaults to UG)", { "X-Forwarded-For": "1.2.3.4" }, 200, null],
    ["proxy Via header", { "X-Country-Code": "UG", Via: "1.1 proxy.qa:8080" }, 403, "proxy_forbidden"],
    ["single-hop proxy XFF not flagged", { "X-Forwarded-For": "196.201.216.5" }, 200, null],
  ];
  for (const [name, headers, want, code] of cases) {
    const r = await req(
      "POST",
      `/api/rooms/${gdoc.room_id}/grant`,
      { client_id: "qa-client" },
      token,
      headers
    );
    const ok = r.status === want && (!code || r.body?.error?.code === code);
    record(`geofence case: ${name}`, ok, `status=${r.status} code=${r.body?.error?.code || "-"}`);
  }

  // 7. Restrict resharing: owner invites editor, editor tries to invite a third party.
  const editorEmail = `qa_editor_${Date.now()}@ugadocs.ug`;
  const inv = await req(
    "POST",
    `/api/documents/${gdoc.id}/invites`,
    { email: editorEmail, role: "editor" },
    token
  );
  record("owner invited editor", inv.status === 201 || inv.status === 200, `status=${inv.status}`);
  const reg = await req("POST", "/api/auth/register", {
    email: editorEmail,
    password: "qa-editor-pass-123",
    display_name: "QA Editor",
  });
  const editorToken = reg.body.token;
  await req("PUT", `/api/documents/${gdoc.id}/security`, {
    allowed_domains: [], allowed_countries: ["UG"], block_proxies: true, restrict_resharing: true,
  }, token);
  const reshare = await req(
    "POST",
    `/api/documents/${gdoc.id}/invites`,
    { email: "third.party@example.com", role: "viewer" },
    editorToken,
    { "X-Country-Code": "UG" }
  );
  record(
    "restrict_resharing blocks non-owner invite",
    reshare.status === 403,
    `status=${reshare.status} code=${reshare.body?.error?.code || "-"}`
  );

  // 8. Audit trail and CSV export.
  const audit = await req("GET", "/api/admin/audit", undefined, token);
  const actions = (audit.body.audit || []).map((a) => a.action);
  out.state.auditActions = [...new Set(actions)];
  record(
    "audit records security blocks",
    actions.includes("security_geofence_blocked") && actions.includes("security_proxy_blocked"),
    `${actions.length} events`
  );
  const csv = await req("GET", "/api/admin/audit/export", undefined, token);
  record(
    "audit CSV export",
    csv.status === 200 && csv.headers.get("content-type")?.includes("csv"),
    `status=${csv.status} bytes=${csv.body.length}`
  );

  fs.writeFileSync(".qa/stage1.json", JSON.stringify(out, null, 2));
  console.log("\nSUMMARY " + JSON.stringify({
    pass: out.tests.filter((t) => t.pass).length,
    fail: out.tests.filter((t) => !t.pass).length,
    state: out.state,
  }, null, 2));
}

main().catch((e) => {
  console.error("HARNESS ERROR", e);
  process.exit(1);
});
