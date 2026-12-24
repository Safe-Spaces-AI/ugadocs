# 185 — UgaDocs Enterprise Hosting & Production Deployment Guide

**Target Platform:** UgaDocs — Uganda's Enterprise Docs (`opendoc-hub`)  
**Scope:** Production hosting, self-hosting topologies, sovereign cloud data centers, reverse proxying, WebSockets, TLS/SSL, storage persistence, and disaster recovery.

---

## 1. Architectural Model & Host Invariants

UgaDocs is designed from first principles for **complete organizational sovereignty**, high reliability, and zero external database dependencies:

1. **Single-Binary Simplicity (`opendoc-hub`):** Everything — HTTP API, user accounts, authentication, multi-room real-time WebSocket collaboration relay, sovereign perimeter security, and AI provider proxy — is compiled into one single static binary. No external Redis, Postgres, or Node.js server is required.
2. **Durable, Append-Only Storage:** 
   - State and permissions are persisted in `<data_dir>/hub-state.json` with atomic rename writes (`.tmp` → swap).
   - Real-time collaborative edit operations are appended to crash-safe room journals (`<data_dir>/rooms/<room_id>.journal`).
   - Immutable vault snapshot backups are written to `<data_dir>/backups/`.
3. **Local-First WebAssembly Engine:** Document layout, typography, formatting, and file exports run client-side in the user's browser via WebAssembly (`webapp/`). The server never parses or exposes document contents unless explicitly configured for server-side search or AI.

---

## 2. Deployment Topology Options

### Option A: Docker & Docker Compose (Recommended for Cloud & VPS)

For standard VPS deployments (e.g. Ubuntu 22.04 / 24.04 LTS on DigitalOcean, AWS, Linode, or local cloud providers):

1. **Clone the repository and set environment configuration:**
   ```bash
   git clone https://github.com/your-org/ugadocs.git /opt/ugadocs
   cd /opt/ugadocs
   cp deploy/.env.example .env
   ```

2. **Launch with Docker Compose:**
   ```bash
   docker compose -f docker-compose.hub.yml up --build -d
   ```

3. **Verify running status:**
   ```bash
   docker compose -f docker-compose.hub.yml ps
   curl -I http://127.0.0.1:8787/healthz
   # HTTP/1.1 200 OK
   # {"status":"ok","service":"ugadocs-hub","brand":"UgaDocs","tagline":"Uganda's Enterprise Docs"}
   ```

4. **View live logs:**
   ```bash
   docker compose -f docker-compose.hub.yml logs -f --tail=100
   ```

---

### Option B: Native Linux Systemd Service (Bare-Metal / High-Performance VM)

Ideal for sovereign government data centres (e.g. NITA-U National Data Centre, Raxio Tier III Data Centre) running dedicated Ubuntu/Debian servers without Docker overhead:

1. **Build or place the native binary:**
   ```bash
   # Build release binary (or download pre-compiled binary)
   cargo build --release --package opendoc-relay --bin opendoc-hub
   sudo cp target/release/opendoc-hub /usr/local/bin/
   sudo chmod 755 /usr/local/bin/opendoc-hub
   ```

2. **Stage static web assets:**
   ```bash
   sudo mkdir -p /opt/ugadocs/webapp
   sudo cp -r webapp/* /opt/ugadocs/webapp/
   ```

3. **Create the dedicated unprivileged system user:**
   ```bash
   sudo useradd --system --shell /usr/sbin/nologin --home-dir /var/lib/ugadocs ugadocs
   sudo mkdir -p /var/lib/ugadocs
   sudo chown -R ugadocs:ugadocs /var/lib/ugadocs
   ```

4. **Install and activate the systemd service:**
   ```bash
   sudo cp deploy/systemd/ugadocs.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now ugadocs
   sudo systemctl status ugadocs
   ```

---

## 3. Reverse Proxy & TLS/SSL Termination

UgaDocs listens on `127.0.0.1:8787`. In production, a hardened reverse proxy (Nginx or Caddy) must terminate TLS, manage SSL certificates, and handle WebSocket upgrade connections.

### Why Client IP Forwarding is Mandatory
UgaDocs features an **autonomous sovereign geofencing and strict anti-proxy engine** (`server/src/hub/geo.rs`). If the reverse proxy does not forward the original visitor IP, every connection will appear to originate from `127.0.0.1` (loopback).

The reverse proxy MUST set:
```nginx
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

### Nginx Configuration Template
A ready-to-use production Nginx config is provided at [`deploy/ugadocs-nginx.conf`](file:///d:/opendoc/deploy/ugadocs-nginx.conf).

Key configuration blocks:
```nginx
# WebSocket Upgrade Mapping
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

# WebSocket collaboration relay with extended timeouts (prevent disconnects)
location /ws/ {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 86400s;
    proxy_send_timeout 86400s;
}

# Document imports upload size limit (up to 100MB)
client_max_body_size 100M;
```

### Caddy Configuration Template (Automated HTTPS)
A zero-config automatic TLS setup is provided at [`deploy/Caddyfile`](file:///d:/opendoc/deploy/Caddyfile):
```caddy
docs.yourdomain.ug {
    request_body {
        max_size 100MB
    }
    reverse_proxy 127.0.0.1:8787 {
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-For {remote_host}
    }
}
```

---

## 4. Sovereign & Air-Gapped Hosting in Uganda

For high-security institutions (Ministry of Finance, Bank of Uganda, Defense, State House) requiring complete air-gapped isolation from the public internet:

1. **Zero External Internet Dependencies:**
   - **Autonomous Geolocation:** UgaDocs does not call external GeoIP APIs; it includes sovereign embedded CIDR lookup tables for Uganda.
   - **Built-in Offline AI Copilot:** Set `OPENDOC_AI_PROVIDER=builtin` to use the embedded deterministic assistant, requiring zero external API keys or cloud connections. Alternatively, point to an on-premise local Ollama server (`http://10.0.0.5:11434/v1`).
   - **Internal CA / Intranet Domains:** Set TLS certificates issued by your enterprise Root CA or government intranet authority (`.go.ug`).

2. **Network Perimeter Hardening:**
   - Configure Organization Geofence in `/hub` (set Allowed Countries to `UG`).
   - Enable **Strict Anti-Proxy** to automatically drop VPN, Tor, and anonymized tunnels.
   - Restrict organizational sharing to official government domains (e.g. `finance.go.ug, nita.go.ug, statehouse.go.ug`).

---

## 5. Storage Persistence & Cloud S3 Backups

### Directory Layout on Disk
All persistent data lives under the configured data directory (`/var/lib/opendoc-hub` in Docker, or `/var/lib/ugadocs` in systemd):
```text
/var/lib/opendoc-hub/
├── hub-state.json          # Main state: users, sessions, documents, ACLs, quotas, audit log
├── hub.ed25519.key         # 32-byte Ed25519 private key used to sign JWT room grants
├── rooms/                  # Durable room journals for real-time collaboration
│   ├── room_abc.journal
│   └── room_xyz.journal
├── snapshots/              # Checkpoint snapshot packages
└── backups/                # Immutable vault archives (.json)
    ├── ugadocs_vault_1794217811_bak_880a88a509f4cc1c.json
    └── ...
```

### S3-Compatible Cloud Storage Integration
UgaDocs can persist backups directly to:
- **Local sovereign disk** (default)
- **AWS S3** (`s3.<region>.amazonaws.com`)
- **MinIO** on-premise object storage (`http://minio.internal:9000`)
- **Cloudflare R2**
- **Google Cloud Storage (GCS)** S3-compatible interoperability API

Configuration can be applied dynamically in the **💾 Storage & Cloud Backups** tab in the Hub admin panel or automated via API (`PUT /api/admin/storage/config`).

### Automated Daily Backup Cron Job
To ensure off-site disaster recovery, configure a daily midnight cron job on the host:
```bash
# /etc/cron.d/ugadocs-backup
0 0 * * * root curl -s -X POST -H "Authorization: Bearer <ADMIN_TOKEN>" http://127.0.0.1:8787/api/admin/storage/backup > /var/log/ugadocs_backup.log 2>&1
```

---

## 6. Sizing & Resource Guidelines

UgaDocs is written in native Rust with low memory footprint:

| Organization Tier | Concurrent Active Users | Minimum vCPU | Minimum RAM | Recommended Storage |
|---|---|---|---|---|
| **Department / Small Team** | 10 – 100 | 1 vCPU | 1 GB | 20 GB SSD |
| **Enterprise / Ministry** | 100 – 1,000 | 2 – 4 vCPU | 2 – 4 GB | 100 GB SSD |
| **National / Multi-Tenant** | 1,000 – 10,000+ | 8 vCPU | 8 – 16 GB | 500 GB NVMe |

- **Idle memory footprint:** Typically under **35 MB** RAM.
- **WebSocket room overhead:** ~2 KB per connected collaborator session.

---

## 7. Disaster Recovery & Restoration

To restore a UgaDocs instance on a fresh server from an immutable vault backup (`ugadocs_vault_*.json`):

1. Stop the running service:
   ```bash
   sudo systemctl stop ugadocs # or docker compose down
   ```

2. Extract the `state_json` content from the backup archive:
   ```bash
   jq -r .state_json /var/lib/ugadocs/backups/ugadocs_vault_xxx.json > /var/lib/ugadocs/hub-state.json
   ```

3. Restart the service:
   ```bash
   sudo systemctl start ugadocs # or docker compose up -d
   ```
All documents, users, permissions, and security configurations will be fully restored.


## Automated Linux VPS bootstrap

Use a clean checkout with Python 3.10+, Docker Engine and Docker Compose v2 with support for --wait. Run this from the repository root with your own administrator email.

    python3 deploy/setup_hub.py --admin-email you@example.org --check
    python3 deploy/setup_hub.py --admin-email you@example.org

The first command creates private credentials in .env.ugadocs and validates the Compose configuration. The second builds the bundled editor and Hub, starts the service and waits for container health. Reruns preserve credentials. Secure the file and back up the ugadocs-data volume. Existing installations must keep their original project name, volume and credentials. Bootstrap credentials only initialize a new data directory.

The Hub listens on loopback port 8787. Configure HTTPS and WebSocket forwarding through your domain's reverse proxy before inviting users. Check the process with docker compose --env-file .env.ugadocs -f docker-compose.ugadocs.yml ps and test /healthz and /editor.html through the proxy.
