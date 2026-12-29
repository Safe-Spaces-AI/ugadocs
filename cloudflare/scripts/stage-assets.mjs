#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Stages `../webapp` + Ugadocs Studio UI & SDK into `cloudflare/dist/public`:
// - Excludes files > 24 MiB (Cloudflare Workers Static Assets 25 MiB per-file limit)
// - Rewrites all external domains (`opendoc.casualoffice.org`, `cdn.jsdelivr.net`, `googletagmanager.com`)
//   to same-origin `ugadocs.dev` paths and rebrands staged visible titles from OpenDoc to Ugadocs.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(cfRoot, "..");
const webappSrc = path.join(repoRoot, "webapp");
const distPublic = process.env.UGADOCS_STAGE_DIR
  ? path.resolve(process.env.UGADOCS_STAGE_DIR)
  : path.join(cfRoot, "dist", "public");

const MAX_STATIC_ASSET_BYTES = 24 * 1024 * 1024;
const SKIP_DIRS = new Set(["tests", "node_modules", ".git", "tools"]);
const SKIP_FILES = new Set([
  "package.json",
  "package-lock.json",
  "playwright.config.mjs",
  "build.sh",
  "serve.py",
  "build-site.py",
  "stamp-assets.py",
  "README.md",
  ".gitignore",
]);
const REWRITE_EXTS = new Set([".html", ".xml", ".txt", ".json", ".webmanifest", ".js", ".mjs"]);

let copied = 0;
let rewritten = 0;
const skippedLarge = [];

function rewriteTextForUgadocs(content, filename) {
  let out = content
    .replaceAll("https://opendoc.casualoffice.org", "https://ugadocs.dev")
    .replaceAll("http://opendoc.casualoffice.org", "https://ugadocs.dev")
    .replaceAll("opendoc.casualoffice.org", "ugadocs.dev")
    .replaceAll("https://casualoffice.github.io/opendoc", "https://ugadocs.dev")
    .replaceAll("casualoffice.github.io", "ugadocs.dev")
    .replaceAll("https://github.com/CasualOffice/opendoc/issues", "https://github.com/Safe-Spaces-AI/ugadocs/issues")
    .replaceAll("https://github.com/CasualOffice/opendoc/blob/main/LICENSE", "https://github.com/Safe-Spaces-AI/ugadocs/blob/main/LICENSE")
    .replaceAll("https://github.com/CasualOffice/opendoc/security/advisories/new", "https://github.com/Safe-Spaces-AI/ugadocs/security/advisories/new")
    .replaceAll("https://github.com/CasualOffice/opendoc", "https://github.com/Safe-Spaces-AI/ugadocs")
    .replaceAll("https://github.com/CasualOffice", "https://github.com/Safe-Spaces-AI")
    .replaceAll("Casual AI", "Ugadocs AI")
    .replaceAll("Casual Office", "Ugadocs")
    .replaceAll("CasualOffice", "Ugadocs")
    .replaceAll('Open<span class="brand-d">D</span>oc', 'Uga<span class="brand-d">d</span>ocs')
    .replace(/(?<![A-Za-z0-9_-])OpenDoc(?![A-Za-z0-9_-])/g, "Ugadocs");

  if (filename.endsWith(".html") || filename === "CNAME" || filename.endsWith(".webmanifest")) {
    out = out
      .replaceAll("OpenDoc Editor", "Ugadocs Editor")
      .replaceAll("OpenDoc:", "Ugadocs:")
      .replaceAll(">OpenDoc<", ">Ugadocs<")
      .replace(/\s*\u2014\s*/g, ": ")
      .replace(/\u2014/g, "-");
  }
  return out;
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name.startsWith(".~lock.") || entry.name.endsWith("#")) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      copyDir(srcPath, destPath);
    } else if (entry.isFile()) {
      if (SKIP_FILES.has(entry.name)) continue;
      const stat = fs.statSync(srcPath);
      if (stat.size > MAX_STATIC_ASSET_BYTES) {
        skippedLarge.push({ rel: path.relative(webappSrc, srcPath), mb: (stat.size / (1024 * 1024)).toFixed(2) });
        continue;
      }

      const rel = path.relative(webappSrc, srcPath).replace(/\\/g, "/");

      // Strip Google Analytics completely (zero external tracking domains).
      // Loaded as a classic `<script src="./src/analytics.js">`, so it must not use ESM `export`.
      if (rel === "src/analytics.js") {
        fs.writeFileSync(destPath, "// Ugadocs sovereign build: external analytics disabled.\n", "utf8");
        copied += 1;
        rewritten += 1;
        continue;
      }

      const ext = path.extname(entry.name).toLowerCase();
      const isGeneratedWasmGlue = rel.startsWith("pkg/") || rel.startsWith("pkg-pdf/");
      if (!isGeneratedWasmGlue && (REWRITE_EXTS.has(ext) || entry.name === "CNAME")) {
        const raw = fs.readFileSync(srcPath, "utf8");
        const next = rewriteTextForUgadocs(raw, entry.name);
        fs.writeFileSync(destPath, next, "utf8");
        if (next !== raw) rewritten += 1;
      } else {
        fs.copyFileSync(srcPath, destPath);
      }
      copied += 1;
    }
  }
}

fs.rmSync(distPublic, { recursive: true, force: true });
fs.mkdirSync(distPublic, { recursive: true });

if (fs.existsSync(webappSrc)) {
  copyDir(webappSrc, distPublic);
}

// Copy Ugadocs public UI (served at /, /signin, /features, /mcp-docs, /self-hosting, /demo, /ecosystem, /hub, /studio.html, /404.html) and Ugadocs SDK.
// The Superadmin console is deployed on its own separate Worker (`cloudflare/admin-worker/`), never on ugadocs.dev.
for (const publicFile of [
  "landing.html",
  "features.html",
  "solutions.html",
  "mcp-docs.html",
  "self-hosting.html",
  "demo.html",
  "contact.html",
  "reader.html",
  "site.css",
  "site.js",
  "ecosystem.html",
  "document-invite.html",
  "studio.html",
  "404.html",
  "llms.txt",
]) {
  fs.copyFileSync(path.join(cfRoot, "public", publicFile), path.join(distPublic, publicFile));
}
// Serve the same AI/MCP guide at both /llms.txt and /llm.txt
fs.copyFileSync(path.join(cfRoot, "public", "llms.txt"), path.join(distPublic, "llm.txt"));

// Cloudflare Workers Static Assets `_headers`:
// Sandboxed plugin iframes (`sandbox="allow-scripts"`, opaque `null` origin) fetch
// Material Symbols and Inter in CORS mode; without ACAO `*`, icons render as raw ligature text.
fs.writeFileSync(
  path.join(distPublic, "_headers"),
  [
    "/assets/fonts/*",
    "  Access-Control-Allow-Origin: *",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
  ].join("\n"),
  "utf8",
);
const siteEditorShot = path.join(repoRoot, "docs", "assets", "site-editor.webp");
if (fs.existsSync(siteEditorShot)) {
  fs.mkdirSync(path.join(distPublic, "assets"), { recursive: true });
  fs.copyFileSync(siteEditorShot, path.join(distPublic, "assets", "site-editor.webp"));
}
const sdkDir = path.join(distPublic, "sdk");
fs.mkdirSync(sdkDir, { recursive: true });
fs.copyFileSync(path.join(cfRoot, "sdk", "ugadocs.mjs"), path.join(sdkDir, "ugadocs.mjs"));
fs.copyFileSync(path.join(cfRoot, "sdk", "ugadocs.mjs"), path.join(sdkDir, "opendoc-ecosystem.mjs"));

// Emit SHA-256 asset manifest for reproducible deployment verification
function sha256File(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const h = crypto.createHash("sha256");
  h.update(fs.readFileSync(filePath));
  return h.digest("hex");
}
const manifest = {
  generatedAt: new Date().toISOString(),
  assets: {
    "landing.html": sha256File(path.join(distPublic, "landing.html")),
    "editor.html": sha256File(path.join(distPublic, "editor.html")),
    "studio.html": sha256File(path.join(distPublic, "studio.html")),
    "sdk/ugadocs.mjs": sha256File(path.join(distPublic, "sdk", "ugadocs.mjs")),
    "pkg/casual_doc_wasm_bg.wasm": sha256File(path.join(webappSrc, "pkg", "casual_doc_wasm_bg.wasm")),
    "pkg-pdf/casual_doc_wasm_pdf_bg.wasm": sha256File(path.join(webappSrc, "pkg-pdf", "casual_doc_wasm_pdf_bg.wasm")),
  },
};
fs.writeFileSync(path.join(distPublic, "asset-manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

console.log(`Staged ${copied + 4} Ugadocs static assets (${rewritten} rewritten for ugadocs.dev)`);
if (skippedLarge.length > 0) {
  console.log("Skipped large files (>24 MiB, served via FileFran/R2 proxy):");
  for (const item of skippedLarge) {
    console.log(`  - ${item.rel} (${item.mb} MiB)`);
  }
}
