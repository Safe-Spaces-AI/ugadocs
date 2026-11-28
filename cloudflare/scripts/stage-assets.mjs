#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Stages `../webapp` + Ugadocs Studio UI & SDK into `cloudflare/dist/public`:
// - Excludes files > 24 MiB (Cloudflare Workers Static Assets 25 MiB per-file limit)
// - Rewrites all external domains (`opendoc.casualoffice.org`, `cdn.jsdelivr.net`, `googletagmanager.com`)
//   to same-origin `ugadocs.dev` paths and rebrands staged visible titles from OpenDoc to Ugadocs.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(cfRoot, "..");
const webappSrc = path.join(repoRoot, "webapp");
const distPublic = path.join(cfRoot, "dist", "public");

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
const REWRITE_EXTS = new Set([".html", ".xml", ".txt", ".json", ".webmanifest"]);

let copied = 0;
let rewritten = 0;
const skippedLarge = [];

function rewriteTextForUgadocs(content, filename) {
  let out = content
    .replaceAll("https://opendoc.casualoffice.org", "https://ugadocs.dev")
    .replaceAll("http://opendoc.casualoffice.org", "https://ugadocs.dev")
    .replaceAll("opendoc.casualoffice.org", "ugadocs.dev")
    .replaceAll("https://github.com/CasualOffice/opendoc/issues", "https://ugadocs.dev/docs")
    .replaceAll("https://github.com/CasualOffice/opendoc/blob/main/LICENSE", "https://ugadocs.dev/docs")
    .replaceAll("https://github.com/CasualOffice/opendoc", "https://ugadocs.dev")
    .replaceAll("https://github.com/CasualOffice", "https://ugadocs.dev");

  if (filename.endsWith(".html") || filename === "CNAME" || filename.endsWith(".webmanifest")) {
    out = out
      .replaceAll("OpenDoc Editor", "Ugadocs Editor")
      .replaceAll("OpenDoc:", "Ugadocs:")
      .replaceAll(">OpenDoc<", ">Ugadocs<")
      .replaceAll("CasualOffice", "Ugadocs");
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

      // Strip Google Analytics completely (zero external tracking domains)
      if (rel === "src/analytics.js") {
        fs.writeFileSync(destPath, "// Ugadocs sovereign build: external analytics disabled.\nexport {};\n", "utf8");
        copied += 1;
        rewritten += 1;
        continue;
      }

      // Remove external cdn.jsdelivr.net font fetches (keep same-origin /assets/fonts)
      if (rel === "src/web_fonts.mjs") {
        const raw = fs.readFileSync(srcPath, "utf8");
        const clean = raw
          .replace(/https:\/\/cdn\.jsdelivr\.net\/gh\/googlefonts\/noto-emoji@[^`"']+/g, "/assets/fonts")
          .replace(/https:\/\/cdn\.jsdelivr\.net\/gh\/notofonts\/noto-cjk@[^`"']+/g, "/assets/fonts");
        fs.writeFileSync(destPath, clean, "utf8");
        copied += 1;
        rewritten += 1;
        continue;
      }

      const ext = path.extname(entry.name).toLowerCase();
      if (REWRITE_EXTS.has(ext) || entry.name === "CNAME") {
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

// Copy Ugadocs Studio UI (served at /, /ecosystem, /hub) and Ugadocs SDK
fs.copyFileSync(path.join(cfRoot, "public", "ecosystem.html"), path.join(distPublic, "ecosystem.html"));
const sdkDir = path.join(distPublic, "sdk");
fs.mkdirSync(sdkDir, { recursive: true });
fs.copyFileSync(path.join(cfRoot, "sdk", "ugadocs.mjs"), path.join(sdkDir, "ugadocs.mjs"));
fs.copyFileSync(path.join(cfRoot, "sdk", "ugadocs.mjs"), path.join(sdkDir, "opendoc-ecosystem.mjs"));

console.log(`Staged ${copied + 3} Ugadocs static assets (${rewritten} rewritten for ugadocs.dev zero-external-domain)`);
if (skippedLarge.length > 0) {
  console.log("Skipped large files (>24 MiB, served via FileFran/R2 proxy):");
  for (const item of skippedLarge) {
    console.log(`  - ${item.rel} (${item.mb} MiB)`);
  }
}
