// SPDX-License-Identifier: Apache-2.0

import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";

const PORT = 8799;
const DATA_DIR = path.resolve("target", "temp_test_hub_data");

async function waitForServer(retries = 30, delayMs = 300) {
  for (let i = 0; i < retries; i++) {
    try {
      await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${PORT}/healthz`, (res) => {
          if (res.statusCode === 200) resolve();
          else reject(new Error(`Status ${res.statusCode}`));
        });
        req.on("error", reject);
      });
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw new Error(`Server failed to start on 127.0.0.1:${PORT} within timeout`);
}

function runScript(scriptPath) {
  return new Promise((resolve, reject) => {
    console.log(`\n======================================================`);
    console.log(`RUNNING: ${scriptPath}`);
    console.log(`======================================================\n`);
    const proc = spawn("node", [scriptPath], {
      env: { ...process.env, UGADOCS_PORT: String(PORT) },
      stdio: "inherit",
    });
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${scriptPath} failed with code ${code}`));
    });
  });
}

async function main() {
  if (fs.existsSync(DATA_DIR)) {
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const candidates = [
    path.resolve("target", "x86_64-pc-windows-gnu", "debug", "opendoc-hub.exe"),
    path.resolve("target", "debug", "opendoc-hub.exe"),
    path.resolve("target", "debug", "opendoc-hub"),
  ];
  const exePath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!exePath) {
    throw new Error(`opendoc-hub binary not found; tried ${candidates.join(", ")}`);
  }
  console.log(`Starting binary: ${exePath}`);

  const hubProc = spawn(exePath, ["serve", DATA_DIR, `127.0.0.1:${PORT}`, "webapp"], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  hubProc.stdout.on("data", (d) => console.log(`[hub stdout] ${d.toString().trim()}`));
  hubProc.stderr.on("data", (d) => console.error(`[hub stderr] ${d.toString().trim()}`));

  try {
    await waitForServer();
    console.log(`Hub successfully listening on 127.0.0.1:${PORT}`);

    // Run all test suites
    await runScript(path.resolve("webapp", "tests", "e2e_ugadocs_suite.mjs"));
    await runScript(path.resolve("webapp", "tests", "e2e_security_geofence_suite.mjs"));
    await runScript(path.resolve("webapp", "tests", "e2e_migration_and_storage_suite.mjs"));
    await runScript(path.resolve("webapp", "tests", "e2e_email_groups_and_alerts_suite.mjs"));
    await runScript(path.resolve("webapp", "tests", "e2e_org_support_and_misuse_suite.mjs"));

    console.log("\n>>> ALL LOCAL HUB E2E TEST SUITES PASSED! <<<\n");
  } finally {
    console.log("Shutting down hub process...");
    hubProc.kill();
  }
}

main().catch((err) => {
  console.error("Test runner failed:", err);
  process.exit(1);
});

