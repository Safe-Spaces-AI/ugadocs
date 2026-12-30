// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  clearCredentials,
  loadCredentials,
  normalizeOrigin,
  redactObject,
  redactSecret,
  saveCredentials,
} from "../src/credentials.mjs";

test("credentials: save, load, permissions (POSIX 0600), and clear", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "ugadocs-cli-cred-"));
  const credPath = path.join(tmpDir, ".ugadocs", "credentials.json");

  try {
    const saved = await saveCredentials(
      {
        origin: "https://ugadocs.dev/",
        token: "uga_secret_token_123456",
        tokenType: "agent",
        email: "alice@example.org",
        workspaceId: "ws-1",
      },
      credPath,
    );

    assert.equal(saved.origin, "https://ugadocs.dev");
    assert.equal(saved.tokenType, "agent");

    if (process.platform !== "win32") {
      const st = await stat(credPath);
      assert.equal(st.mode & 0o777, 0o600);
    }

    const loaded = await loadCredentials(credPath);
    assert.ok(loaded);
    assert.equal(loaded.origin, "https://ugadocs.dev");
    assert.equal(loaded.token, "uga_secret_token_123456");
    assert.equal(loaded.email, "alice@example.org");
    assert.equal(loaded.workspaceId, "ws-1");

    await clearCredentials(credPath);
    const afterClear = await loadCredentials(credPath);
    assert.equal(afterClear, null);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("credentials: fail closed on corrupt JSON and invalid origin", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "ugadocs-cli-corrupt-"));
  const credPath = path.join(tmpDir, "credentials.json");

  try {
    await writeFile(credPath, "{not valid json", "utf8");
    await assert.rejects(() => loadCredentials(credPath), /corrupted/i);

    assert.throws(() => normalizeOrigin("file:///etc/passwd"), /Unsupported origin protocol/i);
    assert.throws(() => normalizeOrigin("https://user:pass@ugadocs.dev"), /embedded credentials/i);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("credentials: redaction removes secrets from objects and strings", () => {
  assert.equal(redactSecret("uga_live_supersecret"), "[REDACTED]");
  const redacted = redactObject({
    email: "alice@example.org",
    token: "uga_live_supersecret",
    nested: {
      password: "my-password",
      authorization: "Bearer uga_live_supersecret",
      safe: "visible",
    },
  });
  assert.equal(redacted.email, "alice@example.org");
  assert.equal(redacted.token, "[REDACTED]");
  assert.equal(redacted.nested.password, "[REDACTED]");
  assert.equal(redacted.nested.authorization, "[REDACTED]");
  assert.equal(redacted.nested.safe, "visible");
});
