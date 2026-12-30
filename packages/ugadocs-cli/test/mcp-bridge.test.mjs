// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";
import { runMcpBridge } from "../src/mcp-bridge.mjs";

test("mcp-bridge: injects Bearer auth, propagates Mcp-Session-Id, and handles JSON + SSE", async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  const outLines = [];
  stdout.on("data", (chunk) => outLines.push(chunk.toString("utf8")));

  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({
      url,
      auth: init.headers.get("authorization"),
      sessionId: init.headers.get("mcp-session-id"),
      body: JSON.parse(init.body),
    });

    if (requests.length === 1) {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26" } }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Mcp-Session-Id": "mcp-sess-777",
          },
        },
      );
    }

    return new Response(
      'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"codemode_search"}]}}\n\n',
      {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
        },
      },
    );
  };

  stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
  stdin.end();

  await runMcpBridge({
    origin: "https://ugadocs.dev",
    token: "uga_mcp_secret_token",
    stdin,
    stdout,
    stderr,
    fetchImpl,
  });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "https://ugadocs.dev/mcp");
  assert.equal(requests[0].auth, "Bearer uga_mcp_secret_token");
  assert.equal(requests[0].sessionId, null);
  assert.equal(requests[1].auth, "Bearer uga_mcp_secret_token");
  assert.equal(requests[1].sessionId, "mcp-sess-777");

  const parsedLines = outLines
    .join("")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(parsedLines.length, 2);
  assert.equal(parsedLines[0].id, 1);
  assert.equal(parsedLines[0].result.protocolVersion, "2025-03-26");
  assert.equal(parsedLines[1].id, 2);
  assert.equal(parsedLines[1].result.tools[0].name, "codemode_search");
});

test("mcp-bridge: fails closed without token and emits JSON-RPC error on HTTP 401 without leaking token", async () => {
  await assert.rejects(
    () =>
      runMcpBridge({
        origin: "https://ugadocs.dev",
        token: "",
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      }),
    /Authentication required/i,
  );

  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const chunks = [];
  stdout.on("data", (c) => chunks.push(c.toString("utf8")));

  stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" }) + "\n");
  stdin.end();

  await runMcpBridge({
    origin: "https://ugadocs.dev",
    token: "uga_secret_never_leak",
    stdin,
    stdout,
    stderr,
    fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
  });

  const rawOut = chunks.join("");
  assert.equal(rawOut.includes("uga_secret_never_leak"), false);
  const parsed = JSON.parse(rawOut.trim());
  assert.equal(parsed.id, 9);
  assert.equal(parsed.error.code, -32001);
});
