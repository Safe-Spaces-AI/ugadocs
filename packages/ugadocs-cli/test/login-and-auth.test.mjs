// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PassThrough } from "node:stream";
import { runCli } from "../src/cli.mjs";
import { loadCredentials } from "../src/credentials.mjs";

function makeCaptureStream() {
  const chunks = [];
  const stream = new PassThrough();
  stream.on("data", (c) => chunks.push(c.toString("utf8")));
  return {
    stream,
    text: () => chunks.join(""),
  };
}

test("login flow: mints agent token, saves credentials, and never prints secrets", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "ugadocs-cli-login-"));
  const credPath = path.join(tmpDir, "credentials.json");
  const stdout = makeCaptureStream();
  const stderr = makeCaptureStream();
  const calls = [];

  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, headers: Object.fromEntries(init.headers.entries()), body: init.body });
    if (url.endsWith("/api/auth/login")) {
      return new Response(
        JSON.stringify({
          token: "sess_super_secret_token",
          user: { id: "u_1", email: "alice@example.org", name: "Alice" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent-tokens")) {
      assert.equal(init.headers.get("authorization"), "Bearer sess_super_secret_token");
      return new Response(
        JSON.stringify({
          token: "uga_agent_secret_token_999",
          meta: { id: "tok_1", scopes: ["documents:read", "mcp:call", "codemode:exec"] },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const code = await runCli(
      ["login", "--origin", "https://docs.example.org", "--email", "alice@example.org", "--workspace", "ws-42"],
      {
        credentialsPath: credPath,
        stdout: stdout.stream,
        stderr: stderr.stream,
        promptSecret: async () => "correct-horse-battery-staple",
        fetchImpl,
      },
    );

    assert.equal(code, 0);
    assert.equal(calls.length, 2);
    assert.equal(stdout.text().includes("sess_super_secret_token"), false);
    assert.equal(stdout.text().includes("uga_agent_secret_token_999"), false);
    assert.equal(stdout.text().includes("correct-horse-battery-staple"), false);
    assert.equal(stderr.text().includes("uga_agent_secret_token_999"), false);

    const saved = await loadCredentials(credPath);
    assert.equal(saved.origin, "https://docs.example.org");
    assert.equal(saved.token, "uga_agent_secret_token_999");
    assert.equal(saved.tokenType, "agent");
    assert.equal(saved.workspaceId, "ws-42");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("whoami and logout: uses stored Bearer token and clears credentials on logout", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "ugadocs-cli-auth-"));
  const credPath = path.join(tmpDir, "credentials.json");
  const seenAuth = [];

  const fetchImpl = async (url, init) => {
    seenAuth.push({ url, auth: init.headers.get("authorization") });
    if (url.endsWith("/api/auth/login")) {
      return new Response(
        JSON.stringify({ token: "sess_tok_abc", user: { id: "u_2", email: "bob@example.org", name: "Bob" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/auth/me")) {
      return new Response(
        JSON.stringify({
          principal: { id: "u_2", name: "Bob", kind: "user", scopes: ["documents:read", "mcp:call"] },
          user: { id: "u_2", email: "bob@example.org", name: "Bob" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/auth/logout")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const out1 = makeCaptureStream();
    assert.equal(
      await runCli(["login", "--origin", "https://ugadocs.dev", "--email", "bob@example.org"], {
        credentialsPath: credPath,
        stdout: out1.stream,
        stderr: makeCaptureStream().stream,
        promptSecret: async () => "pw123",
        fetchImpl,
      }),
      0,
    );

    const outWho = makeCaptureStream();
    assert.equal(
      await runCli(["whoami"], {
        credentialsPath: credPath,
        stdout: outWho.stream,
        stderr: makeCaptureStream().stream,
        fetchImpl,
      }),
      0,
    );
    assert.match(outWho.text(), /bob@example\.org/);
    assert.equal(outWho.text().includes("sess_tok_abc"), false);

    const outLogout = makeCaptureStream();
    assert.equal(
      await runCli(["logout"], {
        credentialsPath: credPath,
        stdout: outLogout.stream,
        stderr: makeCaptureStream().stream,
        fetchImpl,
      }),
      0,
    );
    assert.equal(await loadCredentials(credPath), null);
    assert.equal(seenAuth.some((c) => c.url.endsWith("/api/auth/me") && c.auth === "Bearer sess_tok_abc"), true);
    assert.equal(seenAuth.some((c) => c.url.endsWith("/api/auth/logout") && c.auth === "Bearer sess_tok_abc"), true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
