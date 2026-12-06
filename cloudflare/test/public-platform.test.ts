// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderBlogIndexPage } from "../src/cms.ts";
import { extractPlaceholders } from "../src/fields.ts";
import { DOCUMENT_TEMPLATES } from "../src/templates.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, "..", "public");

describe("Ugadocs public platform, templates, and zero-tracker guarantees", () => {
  it("ships 4 institutional structured document templates with extractable placeholders", () => {
    expect(DOCUMENT_TEMPLATES.length).toBe(4);
    const ids = DOCUMENT_TEMPLATES.map((t) => t.id);
    expect(ids).toEqual([
      "gov-cabinet-memo",
      "university-research-note",
      "meeting-minutes-actions",
      "contract-review-sheet",
    ]);

    for (const tpl of DOCUMENT_TEMPLATES) {
      const tokens = extractPlaceholders(tpl.content);
      expect(tokens.length).toBeGreaterThanOrEqual(5);
      expect(tpl.fields.length).toBeGreaterThanOrEqual(5);
    }
  });

  it("keeps all public marketing & docs assets free of em-dashes and third-party trackers", () => {
    const files = [
      "landing.html",
      "features.html",
      "solutions.html",
      "mcp-docs.html",
      "self-hosting.html",
      "demo.html",
      "reader.html",
      "site.css",
      "site.js",
    ];
    for (const file of files) {
      const content = fs.readFileSync(path.join(publicDir, file), "utf8");
      expect(content.length).toBeGreaterThan(200);
      expect(content, `${file} must not contain em-dashes`).not.toContain("\u2014");
      expect(content, `${file} must not load Google Tag Manager`).not.toMatch(/googletagmanager\.com/i);
      expect(content, `${file} must not load Google Analytics`).not.toMatch(/google-analytics\.com/i);
      expect(content, `${file} must not load Segment`).not.toMatch(/cdn\.segment\.com/i);
    }
  });

  it("renders Blog index with unified nav, dark mode hooks, and Building Ugadocs series", () => {
    const html = renderBlogIndexPage([]);
    expect(html).toContain("/features");
    expect(html).toContain("/solutions");
    expect(html).toContain("/demo");
    expect(html).toContain("/mcp-docs");
    expect(html).toContain("/self-hosting");
    expect(html).toContain("Building Ugadocs in Public");
    expect(html).not.toContain("\u2014");
  });

  it("keeps auth/invite redirects pointing to /signin and keeps OpenAPI free of legacy FileFran/Workers AI copy", () => {
    const cfRoot = path.resolve(__dirname, "..");
    const repoRoot = path.resolve(cfRoot, "..");
    const indexSrc = fs.readFileSync(path.join(cfRoot, "src", "index.ts"), "utf8");
    const openApiSrc = fs.readFileSync(path.join(cfRoot, "src", "openapi.ts"), "utf8");
    const workspaceHtml = fs.readFileSync(path.join(repoRoot, "webapp", "workspace.html"), "utf8");
    const editorHtml = fs.readFileSync(path.join(repoRoot, "webapp", "editor.html"), "utf8");

    expect(indexSrc).not.toContain("/?invite=");
    expect(workspaceHtml).not.toContain('href="/?next=');
    expect(editorHtml).not.toContain('href="/?next=');
    expect(openApiSrc).not.toMatch(/FileFran|Workers AI/i);
    expect(openApiSrc).toContain("/api/v1/templates");
    expect(openApiSrc).toContain("/api/v1/workspaces/{id}/activity");
    expect(indexSrc).toContain('/api/v1/documents/:id/raw');
    expect(editorHtml).not.toMatch(/uganda'?s\s+enterprise\s+docs/i);

    const collabShell = fs.readFileSync(path.join(repoRoot, "webapp", "src", "collab_shell.mjs"), "utf8");
    const shareChrome = fs.readFileSync(path.join(repoRoot, "webapp", "src", "share_chrome.mjs"), "utf8");
    expect(collabShell).toContain("/api/v1/documents/");
    expect(shareChrome).toContain("ugEditorShareBtn");

    for (const page of ["landing.html", "features.html", "solutions.html", "demo.html", "mcp-docs.html", "self-hosting.html"]) {
      const html = fs.readFileSync(path.join(publicDir, page), "utf8");
      for (const route of ["/features", "/solutions", "/demo", "/mcp-docs", "/self-hosting", "/blog"]) {
        expect(html, `${page} should include nav link ${route}`).toContain(`href="${route}"`);
      }
    }
  });
});
