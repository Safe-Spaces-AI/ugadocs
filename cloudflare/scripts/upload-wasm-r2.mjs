#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Uploads large UgaDocs WebAssembly binaries (>25 MiB) to its dedicated Cloudflare R2 bucket.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(cfRoot, "..");
const bucket = process.env.UGADOCS_R2_BUCKET || "ugadocs-documents";

const artifacts = [
  { local: path.join(repoRoot, "webapp", "pkg", "casual_doc_wasm_bg.wasm"), key: "pkg/casual_doc_wasm_bg.wasm" },
  { local: path.join(repoRoot, "webapp", "pkg-pdf", "casual_doc_wasm_pdf_bg.wasm"), key: "pkg-pdf/casual_doc_wasm_pdf_bg.wasm" },
];

for (const art of artifacts) {
  if (!fs.existsSync(art.local)) {
    console.log(`Skipping missing artifact: ${art.local}`);
    continue;
  }
  const sizeMb = (fs.statSync(art.local).size / (1024 * 1024)).toFixed(2);
  console.log(`Uploading ${art.key} (${sizeMb} MiB) to r2://${bucket}/${art.key}...`);
  const wranglerBin = path.join(cfRoot, "node_modules", "wrangler", "bin", "wrangler.js");
  execFileSync(
    process.execPath,
    [wranglerBin, "r2", "object", "put", `${bucket}/${art.key}`, "--file", art.local, "--content-type", "application/wasm", "--remote"],
    { cwd: cfRoot, stdio: "inherit" },
  );
}
console.log("R2 WASM upload complete.");
