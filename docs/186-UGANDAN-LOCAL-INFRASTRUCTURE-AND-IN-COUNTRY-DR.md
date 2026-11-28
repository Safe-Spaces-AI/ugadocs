# 186 - Ugandan Local Infrastructure, Domestic Hosting & In-Country Disaster Recovery

> **Ugadocs-uganda's Enterprise Docs: National Data Sovereignty Specification**
> Complete reliance on domestic Ugandan data centre infrastructure, eliminating foreign cloud exposure (AWS, Azure, GCP) and enforcing dual-site in-country disaster recovery replication.

---

## 1. Executive Summary & Regulatory Mandate

Foreign cloud object stores (such as AWS S3, Google Cloud Storage, or Microsoft Azure Blob) are hosted outside the territorial borders of Uganda (e.g. South Africa, Ireland, or the United States). Storing classified government correspondence, ministry records, legal drafts, or citizen data on foreign cloud platforms introduces severe risks:

1. **Regulatory Non-Compliance:** Breaches the **Uganda Data Protection and Privacy Act, 2019 (DPPA)** and Government of Uganda National Information Security Framework (NISF) cross-border data transfer mandates.
2. **Extraterritorial Jurisdiction:** Exposes sovereign documents to foreign legal instruments (such as the US CLOUD Act) and international court subpoenas.
3. **Subsea Cable & Transit Vulnerabilities:** International subsea fiber cuts (e.g. Red Sea or East African submarine cables) sever access to foreign cloud buckets, disrupting government and enterprise operations.
4. **Foreign Exchange Outflows:** Perpetual foreign currency egress and storage billing in USD rather than domestic Uganda Shilling (UGX) billing.

**This document describes a target deployment topology, not proof of commissioned infrastructure.** Ugadocs can be configured to use domestic primary and DR facilities, but the repository does not establish that NITA-U, Raxio, a Jinja DR facility, UIXP peering or private inter-site links have been contracted, commissioned or tested. A sovereign deployment is complete only when facility access, data location, network paths, operational responsibility, recovery objectives and successful DR drills have been evidenced.

---

## 2. In-Country Targeted Hosting Topology

```
                  +-------------------------------------------------------+
                  |         Uganda Internet eXchange Point (UIXP)         |
                  |          Direct Peering: NBI, GOU-Net, Local ISPs     |
                  +-------------------------------------------------------+
                                     |                         |
                                     | (Optical Fiber Backbone) |
                                     v                         v
       +---------------------------------------------+   +---------------------------------------------+
       |           PRIMARY DOMESTIC SITE             |   |        DISASTER RECOVERY (DR) SITE          |
       |  NITA-U National Data Centre (Kampala)     |   |  NITA-U Jinja Disaster Recovery Data Centre |
       |     or Raxio Tier III (Namanve)            |   |           (80 km East of Kampala)           |
       +---------------------------------------------+   +---------------------------------------------+
       |  - Ugadocs Hub Engine (`opendoc-hub`)       |   |  - Passive Standby Ugadocs Node             |
       |  - Append-only Room Journals (Local NVMe)   |   |  - Secondary MinIO/Ceph Replicated Bucket   |
       |  - Primary MinIO / Ceph Cluster             |   |  - Offline Cold Vault Snapshot Archive      |
       |    (`http://minio-kla.ugadocs.ug:9000`)     |   |    (`http://minio-jja.ugadocs.ug:9000`)     |
       +---------------------------------------------+   +---------------------------------------------+
                                     \                         /
                                      \                       /
                                       v                     v
                        +-----------------------------------------------+
                        |   Synchronous / Periodic Vault Replication    |
                        |   - Local Vault Encrypted with AES-256-GCM    |
                        |   - Real-time DR Push to Jinja Facility       |
                        +-----------------------------------------------+
```

### 2.1 Primary Hosting Facilities in Uganda
- **NITA-U National Data Centre (Tier III, Kampala):** Government of Uganda's primary sovereign facility housing National Backbone Infrastructure (NBI) core nodes and government cloud infrastructure.
- **Raxio Data Centre (Tier III, Namanve Industrial Park):** Uganda's primary carrier-neutral enterprise facility offering 99.982% uptime, diverse power feeds, and high-density colocation.
- **Cassava Technologies / Liquid Intelligent Technologies (Kampala):** Metro fiber ring interconnection.

### 2.2 Secondary Disaster Recovery (DR) Facility in Uganda
- **NITA-U Jinja Disaster Recovery Data Centre:** Located 80 km east of Kampala, connected directly via redundant buried optical fiber lines along the Kampala-Jinja highway. Provides geographical separation against civil, electrical, or environmental hazards in the capital without crossing international borders.

---

## 3. Domestic Object Storage Architecture (Replacing AWS S3)

Instead of foreign AWS S3 buckets (`s3.amazonaws.com`), Ugadocs integrates with **in-country S3-compatible domestic object storage**:

1. **Distributed MinIO on Bare-Metal:** High-performance, open-source object storage running on NVMe-equipped Dell/HPE servers located in Kampala and Jinja.
2. **Ceph Object Gateway (RADOS RGW):** Scale-out distributed storage with automated multi-zone replication across Kampala and Jinja clusters.
3. **Garage:** Lightweight distributed geo-replicated object storage built specifically for multi-datacenter deployments over domestic metro links.

### 3.1 Strict Domestic Sovereignty Gate
Ugadocs enforces a software sovereignty filter:
- When `enforce_domestic_only` is active in the Storage & Cloud Backups configuration, any storage endpoint targeting foreign public clouds (`amazonaws.com`, `blob.core.windows.net`, `storage.googleapis.com`, `digitaloceanspaces.com`, `backblazeb2.com`, `r2.cloudflarestorage.com`) is **hard-rejected with HTTP 400 Bad Request**.
- Only domestic endpoints (e.g. `*.ugadocs.ug`, `*.go.ug`, internal private IPs `10.0.0.0/8`, `192.168.0.0/16`, `172.16.0.0/12`, or local hostnames) are accepted.

---

## 4. In-Country Disaster Recovery (DR) Replication Workflow

When automated or on-demand backups are triggered (`POST /api/admin/storage/backup`):

1. **Atomic State Capture:** The hub engine writes an immutable, timestamped state snapshot (`ugadocs_vault_<timestamp>_<id>.json`) containing accounts, workspaces, room journals, document ACLs, and security policies.
2. **Primary Storage Commit:** The snapshot is written to local server disk and committed to the primary Kampala domestic object store (`s3_endpoint`).
3. **In-Country DR Push:** If `in_country_dr_enabled` is set to `true`, the vault archive is replicated over the domestic private network to the secondary Jinja DR facility (`dr_endpoint`, `dr_bucket`).
4. **Audit & Verification:** The backup record is tagged with its replication state (e.g. `replicated (NITA-U Jinja Disaster Recovery Site)`), logged to the immutable audit trail, and made available for verified one-click download.

---

## 5. Deployment Example: Domestic Primary + Jinja DR Stack

### 5.1 Single-host development simulation (`docker-compose.uganda-sovereign.yml`)

**Important:** this Compose file runs both MinIO services on one Docker host and binds their host ports to loopback. It is useful for testing the storage API and backup workflow, but it is not a Kampala/Jinja two-site deployment, does not provide geographic resilience and must not be used as evidence of in-country DR commissioning. A real deployment needs separately administered infrastructure, secure inter-site transport, independent failure domains and a tested restore/failover runbook.

```yaml
version: "3.8"

services:
  # Primary Ugadocs Hub Engine
  ugadocs-hub:
    image: ugadocs-hub:latest
    container_name: ugadocs-primary-kla
    restart: always
    ports:
      - "127.0.0.1:8787:8787"
    environment:
      UGADOCS_ADMIN_EMAIL: "${UGADOCS_ADMIN_EMAIL:?set UGADOCS_ADMIN_EMAIL}"
      UGADOCS_ADMIN_PASSWORD: "${UGADOCS_ADMIN_PASSWORD:?set UGADOCS_ADMIN_PASSWORD}"
      UGADOCS_PORT: "8787"
      UGADOCS_PRIMARY_DC: "local-development-primary"
      UGADOCS_ENFORCE_DOMESTIC: "true"
      UGADOCS_S3_ENDPOINT: "http://minio-kampala:9000"
      UGADOCS_S3_BUCKET: "ugadocs-kampala-vault"
      UGADOCS_DR_ENABLED: "true"
      UGADOCS_DR_DC: "local-development-secondary"
      UGADOCS_DR_ENDPOINT: "http://minio-jinja.internal:9000"
      UGADOCS_DR_BUCKET: "ugadocs-jinja-dr-vault"
    volumes:
      - /var/lib/ugadocs/data:/var/lib/opendoc-hub
      - /opt/ugadocs/webapp:/opt/opendoc/webapp:ro
    networks:
      - uganda-govnet

  # Local Primary Object Storage (Kampala)
  minio-kampala:
    image: minio/minio:latest
    container_name: ugadocs-minio-kla
    restart: always
    command: server /data --console-address ":9001"
    environment:
      MINIO_ROOT_USER: "${MINIO_KLA_USER:?set MINIO_KLA_USER}"
      MINIO_ROOT_PASSWORD: "${MINIO_KLA_PASSWORD:?set MINIO_KLA_PASSWORD}"
    volumes:
      - /var/lib/ugadocs/minio-data:/data
    networks:
      - uganda-govnet

networks:
  uganda-govnet:
    driver: bridge
```

---

## 6. Verification and Compliance Checklist

**Code implementation status, 2026-11-18.** The storage and DR capabilities below have real side
effects. `server/src/hub/object_store.rs` signs S3 requests with SigV4 and performs
`PUT`/`GET`/`DELETE` against the configured MinIO/Ceph endpoint; snapshots are mirrored on
publish (and recovered from the object store when the local file is missing), and a backup
is not recorded until the archive has been accepted by the primary **and** the DR site.
`POST /api/admin/storage/probe` writes, reads back and deletes a probe object on both sites.
Backups are schema-2 tar archives carrying `hub-state.json`, snapshots, room journals and
versions; a restore verifies every SHA-256 in the manifest and moves the live directories
aside with rollback. The `UGADOCS_S3_*` / `UGADOCS_DR_*` environment variables are the
deployment surface (see `docker-compose.uganda-sovereign.yml`). Geofencing now honours
country/forwarding headers only from peers in `trusted_cidrs`, and an unknown address
resolves to `ZZ` and fails closed rather than defaulting to Uganda.

- [x] Storage configuration rejects foreign cloud domains (`amazonaws.com`, `googleapis.com`, `azure.com`).
- [x] Primary domestic datacenter configurable via verified Admin Panel (`/hub`).
- [x] Dual-site in-country DR performs signed object uploads to Kampala and Jinja; the backup record says `replicated` only after both sites return 2xx.
- [x] Backup content round-trip is verified by a wipe-and-restore test comparing SHA-256 (`backup_archive_restores_document_bytes_after_disk_loss`).
- [x] Audit records capture domestic backup, failed upload, and DR replication events. The local Hub state file is not itself a tamper-proof/WORM audit archive.
- [x] Storage traffic stays within the configured domestic endpoints; external AI providers remain an explicit host choice, not a default.

