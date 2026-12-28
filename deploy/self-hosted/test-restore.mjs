// Disposable, offline, single-Hub restore rehearsal. No host mounts or host ports.
import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import assert from "node:assert/strict";

const image = process.argv[2] || "ugadocs-hub:offline";
const env = {
  ...process.env,
  UGADOCS_ADMIN_EMAIL: "restore@example.invalid",
  UGADOCS_ADMIN_PASSWORD: randomBytes(32).toString("hex"),
  PROBE: randomBytes(32).toString("hex"),
};
const launch = `
  opendoc-hub serve /var/lib/opendoc-hub 127.0.0.1:8787 /opt/opendoc/webapp >&2 &
  pid=$!
  curl -fsS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:8787/healthz >/dev/null
  curl -fsS http://127.0.0.1:8787/hub >/dev/null
  kill -TERM "$pid"
  wait "$pid" || [ "$?" = 143 ]
`;
function isolated(script, input) {
  return execFileSync("docker", [
    "run", "--rm", "--pull=never", "--network=none", "-i",
    "--tmpfs", "/var/lib/opendoc-hub:rw,mode=0700,uid=10001,gid=10001",
    "--env", "UGADOCS_ADMIN_EMAIL", "--env", "UGADOCS_ADMIN_PASSWORD", "--env", "PROBE",
    "--entrypoint", "/bin/sh", image, "-ec", "cd /var/lib/opendoc-hub\n" + script,
  ], { env, input, timeout: 60000, maxBuffer: 64 * 1024 * 1024, stdio: ["pipe","pipe","ignore"] });
}
const archive = isolated(launch + `
  test -n "$(find . -type f -print -quit)"
  printf %s "$PROBE" > restore-check
  find . -type f -exec sha256sum {} + > /tmp/checksums
  cp /tmp/checksums .manifest
  tar cf - .
`);
const key = randomBytes(32);
const iv = randomBytes(12);
const cipher = createCipheriv("aes-256-gcm", key, iv);
const encrypted = Buffer.concat([cipher.update(archive), cipher.final()]);
const tag = cipher.getAuthTag();
function restore(bytes) {
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(bytes), decipher.final()]);
}
const corrupt = Buffer.from(encrypted);
corrupt[0] ^= 1;
assert.throws(() => restore(corrupt));
const verified = restore(encrypted);
assert.deepEqual(verified, archive);
isolated(`
  tar xf -
  sha256sum -c .manifest >/dev/null
  test "$(cat restore-check)" = "$PROBE"
` + launch, verified);
console.log("Hub startup, encrypted archive integrity, tamper rejection and restored startup passed.");
