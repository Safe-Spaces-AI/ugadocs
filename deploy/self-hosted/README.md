# Isolated Hub rehearsal

Run `node deploy/self-hosted/test-restore.mjs ugadocs-hub:offline` from the repository root to exercise an available local Hub image without network or host data mounts. The test starts two disposable instances, checks health and the Hub page, archives a stopped instance, rejects a modified AES-GCM archive, verifies SHA-256 checksums and boots restored state. The synthetic key exists only during the test. This checks single-Hub filesystem recovery. It does not back up a real installation or validate external S3 volumes.

Run from the repository root on a dedicated test host. This uses the existing Rust Hub and two local MinIO volumes. Both vaults share the same failure domain. It has no Worker grant API, PostgreSQL migration or external mail relay. Keep sensitive data out until restore and policy parity are verified.

On a connected build host with matching architecture, prepare the editor assets using the existing Hub build process and run

```sh
docker build -f Dockerfile.hub -t ugadocs-hub:offline .
docker pull minio/minio:RELEASE.2024-05-10T01-41-38Z
docker save -o ugadocs-images.tar ugadocs-hub:offline minio/minio:RELEASE.2024-05-10T01-41-38Z
sha256sum ugadocs-images.tar > ugadocs-images.sha256
```

Review and scan both images before transfer. Transfer the matching checkout including built webapp assets and image archive. Authenticate the checksum through a separate trusted channel. On the disconnected host create a protected .env beside this compose file using .env.example and unique random credentials. Do not reuse production values.

```sh
sha256sum -c ugadocs-images.sha256
docker load -i ugadocs-images.tar
cd deploy/self-hosted
docker compose config --quiet
docker compose up --pull never --no-build --wait
curl -fsS http://127.0.0.1:18787/healthz
```

Check /hub, create and reopen a disposable document after restart, and check both buckets. An internal network can restrict host access depending on Docker networking. Check the in-container health probe if loopback fails. Do not expose storage ports.

Before upgrades stop all three services with docker compose stop. Take a consistent encrypted snapshot of all three project volumes, matching images, web assets and separately protected configuration. Verify signed checksums before restoring into new empty volumes on an isolated host. Compare document and version counts and exported content hashes before admitting users. Roll back with the original image set and intact volumes. Never remove volumes during rollback. No D1 or Durable Object import is performed.
