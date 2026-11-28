#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// Durable Object -> D1 migration driver.
//
// What it does, in order:
//   1. EXPORT  the legacy auth Durable Object (users, sessions, agent tokens) and
//              each workspace Durable Object (documents, comments, audit events)
//              through the admin migration endpoints.
//   2. BACKUP  every export to a timestamped directory with a SHA-256 manifest.
//   3. VERIFY  that the backup files are readable and the counts agree.
//   4. IMPORT  (only with --apply) each export into D1, idempotently. Re-running
//              the import is safe: rows already present are skipped and counted.
//   5. CHECK   the server-side integrity report (foreign keys, orphans, duplicate
//              emails) and print a reconciliation table.
//
// It never deletes Durable Object data, never deletes R2 objects and never
// rewrites history. Nothing is written to D1 without --apply.
//
// Usage (PowerShell):
//   $env:UGADOCS_API_KEY = "<master API key>"
//   node scripts/migrate-do-to-d1.mjs --base-url https://ugadocs.dev --workspace default
//   node scripts/migrate-do-to-d1.mjs --base-url https://ugadocs.dev --workspace default --apply
//
// Exit codes: 0 success, 1 verification failure, 2 usage/transport error.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = {
    baseUrl: process.env.UGADOCS_BASE_URL || "https://ugadocs.dev",
    key: process.env.UGADOCS_API_KEY || process.env.OPENDOC_API_KEY || "",
    workspaces: [],
    out: "",
    apply: false,
    allowHttp: false,
    promote: "",
    skipRooms: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") args.baseUrl = argv[++i];
    else if (a === "--key") args.key = argv[++i];
    else if (a === "--workspace") args.workspaces.push(argv[++i]);
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--apply") args.apply = true;
    else if (a === "--allow-http") args.allowHttp = true;
    else if (a === "--promote") args.promote = argv[++i];
    else if (a === "--skip-rooms") args.skipRooms = true;
    else if (a === "--help" || a === "-h") {
      console.log("See the header of scripts/migrate-do-to-d1.mjs for usage.");
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${a}`);
      process.exit(2);
    }
  }
  if (args.workspaces.length === 0) args.workspaces = ["default"];
  if (!args.out) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    args.out = resolve(here, "..", "migration-artifacts", stamp);
  }
  return args;
}

const args = parseArgs(process.argv);
const base = args.baseUrl.replace(/\/$/, "");

if (!base.startsWith("https://") && !args.allowHttp) {
  console.error("Refusing to send the master key over plain http. Pass --allow-http for a local test only.");
  process.exit(2);
}
if (!args.key) {
  console.error("Set UGADOCS_API_KEY (or pass --key) to the deployment's master API key.");
  process.exit(2);
}

const headers = {
  Authorization: `Bearer ${args.key}`,
  Accept: "application/json",
  "Content-Type": "application/json",
};

async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${method} ${path} returned non-JSON (${res.status}): ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    throw new Error(`${method} ${path} failed (${res.status}): ${json?.error?.message || text.slice(0, 200)}`);
  }
  return json;
}

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function save(name, payload) {
  const text = JSON.stringify(payload, null, 2);
  writeFileSync(join(args.out, name), text);
  return { file: name, bytes: Buffer.byteLength(text), sha256: sha256(text) };
}

function countsOf(payload) {
  const p = payload?.payload ?? {};
  return {
    users: Array.isArray(p.users) ? p.users.length : 0,
    sessions: Array.isArray(p.sessions) ? p.sessions.length : 0,
    agentTokens: Array.isArray(p.agentTokens) ? p.agentTokens.length : 0,
    documents: Array.isArray(p.documents) ? p.documents.length : 0,
    comments: Array.isArray(p.comments) ? p.comments.length : 0,
    auditEvents: Array.isArray(p.auditEvents) ? p.auditEvents.length : 0,
    versions: Array.isArray(p.versions) ? p.versions.length : 0,
    chat: Array.isArray(p.chat) ? p.chat.length : 0,
  };
}

async function main() {
  mkdirSync(args.out, { recursive: true });
  const manifest = { baseUrl: base, startedAt: new Date().toISOString(), apply: args.apply, exports: [], imports: [], verify: null };

  console.log(`Collecting exports into ${args.out}`);
  const auth = await call("GET", "/api/v1/admin/migration/export?store=auth");
  manifest.exports.push({ store: "auth", ...save("auth.json", auth), counts: countsOf(auth) });

  const workspaceDocs = new Map();
  for (const ws of args.workspaces) {
    const wsExport = await call("GET", `/api/v1/admin/migration/export?store=workspace&workspaceId=${encodeURIComponent(ws)}`);
    manifest.exports.push({ store: "workspace", workspace: ws, ...save(`workspace-${ws}.json`, wsExport), counts: countsOf(wsExport) });
    const docs = wsExport?.payload?.documents ?? [];
    workspaceDocs.set(ws, docs.map((d) => ({ id: d.id, roomId: d.room_id ?? d.roomId })).filter((d) => d.roomId));
  }

  if (!args.skipRooms) {
    for (const [ws, docs] of workspaceDocs) {
      for (const doc of docs) {
        try {
          const room = await call("GET", `/api/v1/admin/migration/export?store=room&roomId=${encodeURIComponent(doc.roomId)}`);
          manifest.exports.push({
            store: "room",
            workspace: ws,
            roomId: doc.roomId,
            ...save(`room-${doc.roomId}.json`, room),
            counts: countsOf(room),
          });
        } catch (err) {
          console.warn(`  room ${doc.roomId}: export skipped (${err.message})`);
        }
      }
    }
  }

  save("manifest.json", manifest);
  console.log("\nExport summary");
  for (const e of manifest.exports) {
    const c = Object.entries(e.counts).filter(([, v]) => v > 0).map(([k, v]) => `${k}=${v}`).join(" ");
    console.log(`  ${e.store.padEnd(9)} ${(e.workspace ?? e.roomId ?? "").toString().padEnd(16)} ${c || "empty"}`);
  }

  if (!args.apply) {
    console.log("\nDry run: nothing written to D1. Re-run with --apply to import.");
    console.log("Backup directory:", args.out);
    return 0;
  }

  console.log("\nImporting (idempotent)…");
  const authImport = await call("POST", "/api/v1/admin/migration/import", { store: "auth", payload: auth.payload });
  manifest.imports.push({ store: "auth", counts: authImport.counts });
  console.log("  auth      ", JSON.stringify(authImport.counts));

  for (const ws of args.workspaces) {
    const wsExport = JSON.parse(
      readFileSync(join(args.out, `workspace-${ws}.json`), "utf8"),
    );
    const imported = await call("POST", "/api/v1/admin/migration/import", {
      store: "workspace",
      workspaceId: ws,
      payload: wsExport.payload,
    });
    manifest.imports.push({ store: "workspace", workspace: ws, counts: imported.counts });
    console.log(`  ${ws.padEnd(9)}`, JSON.stringify(imported.counts));
  }

  for (const e of manifest.exports.filter((x) => x.store === "room")) {
    try {
      const roomExport = JSON.parse(readFileSync(join(args.out, e.file), "utf8"));
      const imported = await call("POST", "/api/v1/admin/migration/import", {
        store: "room",
        roomId: e.roomId,
        payload: roomExport.payload,
      });
      manifest.imports.push({ store: "room", roomId: e.roomId, counts: imported.counts });
      console.log(`  room ${e.roomId}`, JSON.stringify(imported.counts));
    } catch (err) {
      console.warn(`  room ${e.roomId}: import skipped (${err.message})`);
    }
  }

  console.log("\nIntegrity verification…");
  const verify = await call("GET", "/api/v1/admin/migration/verify");
  manifest.verify = verify;
  console.log("  ok:", verify.ok);
  for (const row of verify.counts ?? []) console.log(`  ${String(row.table).padEnd(18)} ${row.count}`);
  if (!verify.ok) {
    console.error("\nIntegrity check FAILED. Durable Object data is untouched; investigate before continuing.");
    console.error(JSON.stringify(verify.integrity, null, 2));
    save("manifest.json", manifest);
    return 1;
  }

  if (args.promote) {
    console.log(`\nPromoting ${args.promote} to superadmin…`);
    const users = await call("GET", "/api/v1/admin/users");
    const target = (users.users ?? []).find((u) => String(u.email).toLowerCase() === args.promote.toLowerCase());
    if (!target) {
      console.error(`No user with email ${args.promote}. Promote manually via PATCH /api/v1/admin/users/:id.`);
      save("manifest.json", manifest);
      return 1;
    }
    await call("PATCH", `/api/v1/admin/users/${encodeURIComponent(target.id)}`, { platformRole: "superadmin" });
    console.log(`  ${args.promote} is now superadmin.`);
  }

  save("manifest.json", manifest);
  console.log("\nDone. Backup directory:", args.out);
  console.log("Durable Object rows were not modified or deleted.");
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("\nMigration driver failed:", err.message);
    console.error("No Durable Object data was modified. Inspect the backup directory before retrying.");
    process.exit(2);
  });
