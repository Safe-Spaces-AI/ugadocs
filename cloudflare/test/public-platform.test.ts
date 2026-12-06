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
    expect(html).toContain("/demo");
    expect(html).toContain("/mcp-docs");
    expect(html).toContain("/self-hosting");
    expect(html).toContain("Building Ugadocs in Public");
    expect(html).not.toContain("\u2014");
  });
});
