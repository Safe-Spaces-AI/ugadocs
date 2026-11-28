#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Live end-to-end smoke verification against https://ugadocs.dev.

const base = (process.env.UGADOCS_BASE_URL || process.env.OPENDOC_BASE_URL || "https://ugadocs.dev").replace(/\/+$/, "");

async function check(label, fn) {
  const res = await fn();
  console.log("PASS:", label, "->", typeof res === "string" ? res : JSON.stringify(res));
}

try {
  await check("GET / (Ugadocs landing page)", async () => {
    const r = await fetch(`${base}/`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const t = await r.text();
    if (!t.includes("Ugadocs")) throw new Error("Missing Ugadocs branding on /");
    return `HTTP ${r.status} (${t.length} bytes)`;
  });

  await check("GET /health", async () => {
    const r = await fetch(`${base}/health`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    if (!String(j.name).includes("Ugadocs")) throw new Error(`Unexpected name: ${j.name}`);
    return { name: j.name, version: j.version, storage: j.storage, security: j.security };
  });

  await check("GET /.well-known/mcp.json", async () => {
    const r = await fetch(`${base}/.well-known/mcp.json`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    if (j.name !== "ugadocs-agentic-ecosystem") throw new Error(`Unexpected MCP name: ${j.name}`);
    return { name: j.name, endpoint: j.endpoint, codeMode: j.codeMode };
  });

  await check("GET /sdk/ugadocs.mjs", async () => {
    const r = await fetch(`${base}/sdk/ugadocs.mjs`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const t = await r.text();
    if (!t.includes("export class UgadocsEcosystem")) throw new Error("Missing UgadocsEcosystem export");
    return `HTTP ${r.status} (${t.length} bytes)`;
  });

  await check("GET /api/v1/ai/providers (BYOK catalog)", async () => {
    const r = await fetch(`${base}/api/v1/ai/providers`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    return { count: j.providers.length, ids: j.providers.map((p) => p.id) };
  });

  await check("GET /api/v1/codemode/types", async () => {
    const r = await fetch(`${base}/api/v1/codemode/types`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const t = await r.text();
    if (!t.includes("declare namespace ugadocs")) throw new Error("Missing Code Mode namespace");
    return `HTTP ${r.status} (${t.length} bytes)`;
  });

  let cmDocId = "";
  await check("POST /api/v1/codemode/execute (2-step chained pipeline)", async () => {
    const r = await fetch(`${base}/api/v1/codemode/execute?workspaceId=smoke-test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        steps: [
          {
            id: "create",
            tool: "createDocument",
            args: { title: "Code Mode Smoke Doc", content: "Client: {{client_name}}, Total: {{amount:number|100}}" },
          },
          {
            id: "fill",
            tool: "fillFields",
            args: { documentId: "$create.document.id", values: { client_name: "Ugadocs Cloud", amount: 4200 } },
          },
        ],
      }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${await r.text()}`);
    const j = await r.json();
    if (!j.ok || j.stepsExecuted !== 2) throw new Error(`Code Mode failed: ${JSON.stringify(j)}`);
    cmDocId = j.outputs.create.document.id;
    return { ok: j.ok, stepsExecuted: j.stepsExecuted, docId: cmDocId };
  });

  let agtId = "";
  await check("POST /api/v1/agent-tokens (RBAC scoped token)", async () => {
    const r = await fetch(`${base}/api/v1/agent-tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Smoke Bot", role: "suggester", scopes: ["documents:read", "mcp:call"], rateLimitPerMin: 30 }),
    });
    if (r.status !== 201) throw new Error(`HTTP ${r.status}: ${await r.text()}`);
    const j = await r.json();
    agtId = j.meta.id;
    return { id: agtId, prefix: j.token.slice(0, 10), role: j.meta.role };
  });

  await check("POST /mcp (tools/list includes Code Mode)", async () => {
    const r = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${text}`);
    if (!text.includes("codemode_search") || !text.includes("codemode_execute")) {
      throw new Error(`Missing Code Mode tools in MCP: ${text.slice(0, 300)}`);
    }
    return `HTTP ${r.status} (Code Mode + Ugadocs MCP tools verified)`;
  });

  await check("Cleanup smoke document & agent token", async () => {
    if (cmDocId) await fetch(`${base}/api/v1/documents/${cmDocId}?workspaceId=smoke-test`, { method: "DELETE" });
    if (agtId) await fetch(`${base}/api/v1/agent-tokens/${agtId}`, { method: "DELETE" });
    return { cleaned: true };
  });

  console.log("\nALL LIVE UGADOCS.DEV CHECKS PASSED.");
} catch (err) {
  console.error("FAIL:", err);
  process.exit(1);
}
