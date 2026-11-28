import fs from "node:fs";
import crypto from "node:crypto";

const BASE = "http://127.0.0.1:8787";
const st = JSON.parse(fs.readFileSync(".qa/stage1.json", "utf8")).state;
const hash = (b) => crypto.createHash("sha256").update(Buffer.from(b)).digest("hex");

async function req(method, path, body, token) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get("content-type") || "";
  const payload = ct.includes("application/json") ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, body: payload, headers: res.headers };
}

const login = await req("POST", "/api/auth/login", {
  email: "admin@ugadocs.ug",
  password: "ugadocs-admin",
});
const token = login.body.token;
console.log("login", login.status);

const docs = await req("GET", "/api/documents", undefined, token);
console.log("documents listed after wipe:", docs.status, Array.isArray(docs.body.documents) ? docs.body.documents.length : JSON.stringify(docs.body).slice(0, 200));

async function snap(label) {
  const r = await req("GET", `/api/rooms/${st.roomId}/snapshot`, undefined, token);
  const info = {
    label,
    status: r.status,
    bytes: Buffer.isBuffer(r.body) ? r.body.length : null,
    hash: Buffer.isBuffer(r.body) ? hash(r.body).slice(0, 16) : null,
    json: Buffer.isBuffer(r.body) ? null : r.body,
    matchesOriginal: Buffer.isBuffer(r.body) && hash(r.body) === st.docxHash,
  };
  console.log(JSON.stringify(info));
  return info;
}

const before = await snap("after-wipe-before-restore");

const restore = await req("POST", "/api/admin/storage/restore", { backup_id: st.backupId }, token);
console.log("restore:", restore.status, JSON.stringify(restore.body).slice(0, 300));

const after = await snap("after-restore");
const docs2 = await req("GET", "/api/documents", undefined, token);
console.log("documents listed after restore:", docs2.status, docs2.body.documents?.length);

fs.writeFileSync(".qa/stage2.json", JSON.stringify({ originalHash: st.docxHash, before, restore: restore.body, after }, null, 2));
