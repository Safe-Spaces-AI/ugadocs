// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PassThrough } from "node:stream";
import { runCli } from "../src/cli.mjs";
import { saveCredentials } from "../src/credentials.mjs";

function makeCaptureStream() {
  const chunks = [];
  const stream = new PassThrough();
  stream.on("data", (c) => chunks.push(c));
  return {
    stream,
    text: () => Buffer.concat(chunks).toString("utf8"),
    buffer: () => Buffer.concat(chunks),
  };
}

test("codemode --types and --plan --dry-run", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "ugadocs-cli-cm-"));
  const credPath = path.join(tmpDir, "credentials.json");
  const planPath = path.join(tmpDir, "plan.json");

  try {
    await saveCredentials({ origin: "https://ugadocs.dev", token: "uga_cm_token", tokenType: "agent" }, credPath);
    await writeFile(
      planPath,
      JSON.stringify({
        steps: [{ id: "list", tool: "list_documents", args: {} }],
      }),
      "utf8",
    );

    let lastExecBody = null;
    const fetchImpl = async (url, init) => {
      if (url.endsWith("/api/v1/codemode/types")) {
        return new Response("declare function list_documents(): Promise<unknown>;", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        });
      }
      if (url.endsWith("/api/v1/codemode/execute")) {
        assert.equal(init.headers.get("authorization"), "Bearer uga_cm_token");
        lastExecBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ ok: true, dryRun: lastExecBody.dryRun, steps: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const outTypes = makeCaptureStream();
    assert.equal(
      await runCli(["codemode", "--types"], {
        credentialsPath: credPath,
        stdout: outTypes.stream,
        stderr: makeCaptureStream().stream,
        fetchImpl,
      }),
      0,
    );
    assert.match(outTypes.text(), /declare function list_documents/);

    const outPlan = makeCaptureStream();
    assert.equal(
      await runCli(["codemode", "--plan", planPath, "--dry-run"], {
        credentialsPath: credPath,
        stdout: outPlan.stream,
        stderr: makeCaptureStream().stream,
        fetchImpl,
      }),
      0,
    );
    assert.equal(lastExecBody.dryRun, true);
    assert.equal(lastExecBody.steps.length, 1);
    const parsedOut = JSON.parse(outPlan.text());
    assert.equal(parsedOut.ok, true);
    assert.equal(parsedOut.dryRun, true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("docs list, export, share, and config mcp", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "ugadocs-cli-docs-"));
  const credPath = path.join(tmpDir, "credentials.json");
  const exportPath = path.join(tmpDir, "exported.docx");

  try {
    await saveCredentials({ origin: "https://ugadocs.dev", token: "uga_docs_token", tokenType: "agent" }, credPath);

    const fetchImpl = async (url, init) => {
      assert.equal(init.headers.get("authorization"), "Bearer uga_docs_token");
      if (url.endsWith("/api/v1/documents")) {
        return new Response(
          JSON.stringify({ documents: [{ id: "doc_1", format: "docx", title: "Board Charter" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/v1/documents/doc_1/raw")) {
        return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          status: 200,
          headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
        });
      }
      if (url.endsWith("/api/v1/documents/doc_1/share")) {
        const body = JSON.parse(init.body);
        assert.deepEqual(body.emails, ["reviewer@example.org"]);
        assert.equal(body.role, "commenter");
        return new Response(JSON.stringify({ ok: true, emailed: [{ email: "reviewer@example.org", delivered: true }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const outList = makeCaptureStream();
    assert.equal(
      await runCli(["docs", "list"], {
        credentialsPath: credPath,
        stdout: outList.stream,
        stderr: makeCaptureStream().stream,
        fetchImpl,
      }),
      0,
    );
    assert.match(outList.text(), /doc_1\tdocx\tBoard Charter/);

    const outExport = makeCaptureStream();
    assert.equal(
      await runCli(["docs", "export", "doc_1", "--out", exportPath], {
        credentialsPath: credPath,
        stdout: outExport.stream,
        stderr: makeCaptureStream().stream,
        fetchImpl,
      }),
      0,
    );
    const bytes = await readFile(exportPath);
    assert.deepEqual([...bytes], [0x50, 0x4b, 0x03, 0x04]);

    const outShare = makeCaptureStream();
    assert.equal(
      await runCli(["docs", "share", "doc_1", "--emails", "reviewer@example.org", "--role", "commenter"], {
        credentialsPath: credPath,
        stdout: outShare.stream,
        stderr: makeCaptureStream().stream,
        fetchImpl,
      }),
      0,
    );
    assert.match(outShare.text(), /reviewer@example\.org/);

    const outCfg = makeCaptureStream();
    assert.equal(
      await runCli(["config", "mcp"], {
        credentialsPath: credPath,
        stdout: outCfg.stream,
        stderr: makeCaptureStream().stream,
      }),
      0,
    );
    const cfg = JSON.parse(outCfg.text());
    assert.equal(cfg.mcpServers.ugadocs.command, "ugadocs");
    assert.deepEqual(cfg.mcpServers.ugadocs.args, ["mcp", "--origin", "https://ugadocs.dev"]);
    assert.equal(outCfg.text().includes("uga_docs_token"), false);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
