// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { runAiCompletion, type AiProviderId } from "../src/ai.ts";
import { serveWasmFromR2 } from "../src/storage/r2.ts";
import { FakeR2 } from "./helpers/fake-r2.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfRoot = path.resolve(__dirname, "..");

describe("Worker WASM routing and static asset staging", () => {
  it("routes /pkg/*.wasm and /pkg-pdf/*.wasm to R2 using the patterns in src/index.ts", async () => {
    const indexSrc = fs.readFileSync(path.join(cfRoot, "src", "index.ts"), "utf8");
    const pkgMatch = indexSrc.match(/app\.get\("(\/pkg\/[^"]+)"/);
    const pkgPdfMatch = indexSrc.match(/app\.get\("(\/pkg-pdf\/[^"]+)"/);
    expect(pkgMatch).not.toBeNull();
    expect(pkgPdfMatch).not.toBeNull();

    // Unescape the JS string literal the same way TypeScript/JavaScript does.
    const pkgPattern = JSON.parse(`"${pkgMatch![1]}"`) as string;
    const pkgPdfPattern = JSON.parse(`"${pkgPdfMatch![1]}"`) as string;

    const r2 = new FakeR2();
    const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    await r2.put("pkg/casual_doc_wasm_bg.wasm", wasmBytes);
    await r2.put("pkg-pdf/casual_doc_wasm_pdf_bg.wasm", wasmBytes);
    const env = { UGADOCS_R2: r2 } as unknown as Env;

    const app = new Hono<{ Bindings: Env }>();
    app.get(pkgPattern, (c) => serveWasmFromR2(c.req.raw, c.env, `pkg/${c.req.param("file")}`));
    app.get(pkgPdfPattern, (c) => serveWasmFromR2(c.req.raw, c.env, `pkg-pdf/${c.req.param("file")}`));
    app.all("*", () => new Response("fallback", { status: 404 }));

    const resMain = await app.request("https://ugadocs.dev/pkg/casual_doc_wasm_bg.wasm", {}, env);
    expect(resMain.status).toBe(200);
    expect(resMain.headers.get("Content-Type")).toBe("application/wasm");
    expect(new Uint8Array(await resMain.arrayBuffer())).toEqual(wasmBytes);

    const resPdf = await app.request("https://ugadocs.dev/pkg-pdf/casual_doc_wasm_pdf_bg.wasm", {}, env);
    expect(resPdf.status).toBe(200);
    expect(resPdf.headers.get("Content-Type")).toBe("application/wasm");

    const resHead = await app.request("https://ugadocs.dev/pkg/casual_doc_wasm_bg.wasm", { method: "HEAD" }, env);
    expect(resHead.status).toBe(200);
    expect(resHead.headers.get("Content-Type")).toBe("application/wasm");

    const resJs = await app.request("https://ugadocs.dev/pkg/casual_doc_wasm.js", {}, env);
    expect(resJs.status).toBe(404);
    expect(await resJs.text()).toBe("fallback");
  });

  it("stages src/analytics.js as valid classic script, copies studio.html, and rebrands Casual AI / CasualOffice to Ugadocs AI", () => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "ugadocs-stage-"));
    try {
      execFileSync(process.execPath, [path.join(cfRoot, "scripts", "stage-assets.mjs")], {
        cwd: cfRoot,
        env: { ...process.env, UGADOCS_STAGE_DIR: tmpOut },
        stdio: "pipe",
      });
      const stagedAnalytics = fs.readFileSync(path.join(tmpOut, "src", "analytics.js"), "utf8");
      // Throws SyntaxError if ESM syntax like `export {};` is present.
      expect(() => new vm.Script(stagedAnalytics, { filename: "analytics.js" })).not.toThrow();

      // studio.html and _headers must be staged; admin.html must NOT be exposed on the public ugadocs.dev site.
      expect(fs.existsSync(path.join(tmpOut, "studio.html"))).toBe(true);
      expect(fs.existsSync(path.join(tmpOut, "document-invite.html"))).toBe(true);
      expect(fs.existsSync(path.join(tmpOut, "admin.html"))).toBe(false);
      // Product descriptions & HTML pages must contain zero em-dashes.
      for (const htmlFile of ["index.html", "ecosystem.html", "studio.html", "workspace.html", "404.html"]) {
        expect(fs.readFileSync(path.join(tmpOut, htmlFile), "utf8")).not.toContain("\u2014");
      }
      expect(fs.readFileSync(path.join(tmpOut, "404.html"), "utf8")).toContain("Lost in docs?");
      expect(fs.readFileSync(path.join(tmpOut, "404.html"), "utf8")).toMatch(/Return to Uga[Dd]ocs/);
      const headersFile = fs.readFileSync(path.join(tmpOut, "_headers"), "utf8");
      expect(headersFile).toContain("/assets/fonts/*");
      expect(headersFile).toContain("Access-Control-Allow-Origin: *");

      // Rebranding: Ugadocs / Ugadocs AI everywhere, zero Casual AI / Casual Office / CasualOffice / standalone OpenDoc.
      for (const rel of [
        "plugins/assistant/manifest.json",
        "plugins/assistant/assistant_core.js",
        "plugins/assistant/index.html",
        "locales/en.json",
        "src/en_strings.mjs",
      ]) {
        const content = fs.readFileSync(path.join(tmpOut, rel), "utf8");
        expect(content).toContain("Ugadocs AI");
        expect(content).not.toMatch(/Casual AI|Casual Office|CasualOffice/);
        expect(content).not.toMatch(/(?<![A-Za-z0-9_-])OpenDoc(?![A-Za-z0-9_-])/);
      }

      // Product brand & HTML titles rebranded to Ugadocs while preserving internal OpenDocPlugin SDK symbol.
      expect(fs.readFileSync(path.join(tmpOut, "src", "brand.mjs"), "utf8")).toContain('"name": "Ugadocs"');
      expect(fs.readFileSync(path.join(tmpOut, "editor.html"), "utf8")).not.toMatch(/(?<![A-Za-z0-9_-])OpenDoc(?![A-Za-z0-9_-])/);
      expect(fs.readFileSync(path.join(tmpOut, "plugins", "sdk", "opendoc-plugin.js"), "utf8")).toContain("window.OpenDocPlugin");

      // Both /llms.txt and /llm.txt must be staged identically from cloudflare/public/llms.txt
      const llmsTxt = fs.readFileSync(path.join(tmpOut, "llms.txt"), "utf8");
      const llmTxt = fs.readFileSync(path.join(tmpOut, "llm.txt"), "utf8");
      expect(llmTxt).toBe(llmsTxt);
      expect(llmsTxt).not.toContain("\u2014");
      expect(llmsTxt).toContain("Layered Architecture");
      expect(llmsTxt).toContain("/api/auth/register");
      expect(llmsTxt).toContain("/api/auth/login");
      expect(llmsTxt).toContain("/api/v1/agent-tokens");
      expect(llmsTxt).toContain("https://ugadocs.dev/mcp");
      expect(llmsTxt).toContain("codemode_execute");
      expect(llmsTxt).toContain("/api/v1/codemode/types");
      expect(llmsTxt).toContain("/api/v1/codemode/execute");
      expect(llmsTxt).toContain("dryRun");
      expect(llmsTxt).toContain("transfer_policy");
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it("wires /llms.txt and /llm.txt in src/index.ts to return text/plain; charset=utf-8", () => {
    const indexSrc = fs.readFileSync(path.join(cfRoot, "src", "index.ts"), "utf8");
    expect(indexSrc).toContain('app.get("/llms.txt"');
    expect(indexSrc).toContain('app.get("/llm.txt"');
    expect(indexSrc).toContain('"Content-Type": "text/plain; charset=utf-8"');
  });

  it("restricts Ugadocs AI to organisational or personal BYOK providers only", async () => {
    const msgs = [{ role: "user" as const, content: "Hello" }];
    await expect(runAiCompletion({}, { messages: msgs })).rejects.toThrow(/No AI provider configured/i);
    await expect(
      runAiCompletion({}, { provider: "workers-ai" as unknown as AiProviderId, messages: msgs }),
    ).rejects.toThrow(/Unsupported AI provider/i);
    await expect(
      runAiCompletion({}, { provider: "sovereign-builtin" as unknown as AiProviderId, messages: msgs }),
    ).rejects.toThrow(/Unsupported AI provider/i);
    await expect(runAiCompletion({}, { provider: "org", messages: msgs })).rejects.toThrow(
      /Organisational AI is not configured/i,
    );
    await expect(runAiCompletion({}, { provider: "openai", messages: msgs })).rejects.toThrow(
      /personal BYOK API key/i,
    );
  });
});
