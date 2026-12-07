# ugadocs

# Ugadocs: Sovereign Enterprise Docs

> **Sovereign Enterprise Document Engine**
> Independent, self-hosted and Cloudflare-deployable collaborative document platform engineered for data sovereignty, controlled transfer of classified and sensitive information, and daily institutional productivity.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Status](https://img.shields.io/badge/status-pre--release--hardening-yellow.svg)](docs/184-SELF-HOSTED-COLLABORATION-ACCOUNTS-AND-AI-HUB.md)
[![Rust](https://img.shields.io/badge/rust-1.88%2B-black.svg?logo=rust)](rust-toolchain.toml)
[![UI Theme](https://img.shields.io/badge/theme-Google%20Docs-4285F4.svg)](webapp/editor.html)

---

## Overview

**Ugadocs: Sovereign Enterprise Docs** is a high-performance, self-hosted document platform providing real-time collaborative editing, granular organizational access control, national perimeter security, and sovereign document management.

Unlike cloud-dependent office suites, Ugadocs is **100% independently hostable** within national borders, private clouds, or air-gapped on-premises data centers without external SaaS dependencies — and also ships a Cloudflare Workers/D1/R2/Durable Objects deployment for teams running in their own Cloudflare account.

---

## Data Sovereignty & Classified Information Governance

Ugadocs is built so that **governments, ministries, universities, and regulated enterprises** retain complete legal, technical, and operational control over every document, revision, AI prompt, and audit record.

### Core Data Sovereignty Guarantees
- **Infrastructure Independence:** Deploy the Rust Hub (`opendoc-hub`) on domestic data centres, campus clusters, or air-gapped networks with local NVMe, MinIO, or Ceph storage — or run the full Workers/D1/R2 stack inside your own Cloudflare account with automatic external S3 mirroring.
- **Sovereign AI Control (Zero Silent Fallback):** Organisations pin approved private AI endpoints (local Ollama, vLLM, or private enterprise gateways) and can disable personal external API keys via workspace policy. Ugadocs never silently routes confidential drafts to unapproved third-party models.
- **Zero Third-Party Trackers:** No analytics beacons, ad pixels, or external font/CDN trackers. All browser assets and fonts are self-hosted.
- **Cryptographic Integrity & Multi-Tenancy:** First-class organisation isolation, AES-256-GCM envelope encryption for workspace credentials, distributed rate limiting, CSRF/Origin enforcement on cookie-authenticated mutations, and SHA-256 hash-chained workspace audit trails (`GET /api/v1/workspaces/:id/audit/verify`).

### Transferring Classified & Sensitive Information (Governments & Public Institutions)
Governments and public agencies can use Ugadocs as a controlled alternative to emailing unencrypted Word attachments or uploading state drafts to foreign SaaS clouds:
- **Controlled Distribution & Resharing Locks:** Share restricted Cabinet memos, legislative bills, and inter-agency briefs strictly with verified organisational email domains or named recipient groups (`Cabinet Ministers`, `Audit Committee`), with `restrict_resharing` enabled so recipients cannot forward access outside approved boundaries.
- **Real-Time Owner Security Alerts:** Document owners receive immediate notifications on sensitive actions (`notify_on_download`, `notify_on_copy`, `notify_on_share`) alongside exportable JSON/CSV activity trails.
- **Role-Enforced Least Privilege:** Assign `viewer`, `commenter`, `suggester`, `editor`, or `owner` roles per document so sensitive briefings can be reviewed without granting uncontrolled editing or resharing rights.
- **Structured Ministerial Templates:** Standardise official correspondence, Cabinet memos, and budget proposals with typed structured fields (`{{memo_ref}}`, `{{classification}}`, `{{budget_ugx:number}}`, `{{officer_email:email}}`) validated before merge.

> **Operational Note:** Ugadocs is in `pre-release-hardening`. True national data residency and classified-information assurance also depend on the operator's physical hosting facilities, TLS/network perimeter, SIEM/WORM audit replication, and tested disaster-recovery drills. See [`docs/190-PRODUCTION-HARDENING-AND-RELEASE-GATES.md`](docs/190-PRODUCTION-HARDENING-AND-RELEASE-GATES.md) and [`docs/186-UGANDAN-LOCAL-INFRASTRUCTURE-AND-IN-COUNTRY-DR.md`](docs/186-UGANDAN-LOCAL-INFRASTRUCTURE-AND-IN-COUNTRY-DR.md).

### Daily Use for Organisations & Teams
- **Familiar Real-Time Collaboration:** Draft, review, comment, and track changes daily in a Google Docs-familiar Rust/WASM editor with high-fidelity DOCX, ODT, RTF, and PDF support — plus a lightweight mobile reader (`/read/:id`) for executives on the move.
- **Instant Starter Templates & Guest Tryability:** Start daily work immediately from structured templates (Formal Letter, Book Cover, Budget Template, Meeting Minutes, Contract Review, Research Notes).
- **Native Agent Automation (18-Tool Remote MCP + Code Mode):** Connect Claude, Cursor, or internal institutional agents to `/mcp` with least-privilege Bearer tokens to search documents, validate and fill structured fields, and post anchored review comments under strict RBAC.

---

### Core Capabilities

1. **📄 Documents & Real-Time Collaboration**
   - High-fidelity Microsoft Word (DOCX), OpenDocument (ODT), Rich Text (RTF), JSON, and Plain Text editing.
   - Real-time multi-user co-authoring backed by deterministic append-only operational transform journals.
   - Google Docs-inspired visual design: signature Google blue action buttons (`#1a73e8`), clean card surfaces (`#ffffff`), canvas neutrals (`#f8f9fa`), and Ugandan national ribbon accents.
   - Granular role-based permissions: `viewer`, `commenter`, `suggester`, `editor`, and `owner`.
   - Read-first preview mode for PDFs and imported files with seamless one-click transition to full collaborative editing.

2. **👥 Account Management Suite**
   - Organization-wide user directory with self-registration and administrator onboarding.
   - Resource quota monitoring: active documents, total storage consumed, AI tokens processed, and email dispatches.
   - Administrative role management (`admin` / `member`) and instant account activation or suspension controls.

3. **🛡️ Access Controls & Security Audit**
   - **Document permissions:** Owner, editor, suggester, commenter and viewer roles with per-document access lists.
   - **Organization domain restrictions:** Administrators can restrict registration and invitations to approved email domains.
   - **Network-origin policy:** The Hub can evaluate configured country and origin signals, but its bundled IP ranges are not a complete GeoIP database. Use a trusted network edge or maintained GeoIP service for high-assurance location policy.
   - **Proxy heuristics:** Suspicious proxy headers can be detected. This is not a guaranteed VPN, Tor-exit or hosting-provider detection service.
   - **Activity audit:** Security and document activity events can be inspected and exported. The local audit store is not a WORM or independently tamper-proof archive; protect and replicate it accordingly.
   - **Watermark settings:** Watermark policy can be configured. Verify every relevant screen, download and export path before relying on it as a confidentiality control.

4. **✉️ Email Dispatch & Alert Notifications**
   - **Email Groups:** Create and manage custom recipient groups (e.g., `Cabinet Ministers`, `Audit Committee`) for one-click multi-recipient document sharing.
   - **Resharing Controls:** Restrict collaborators from resharing documents to unauthorized third parties (`restrict_resharing`).
   - **Owner Security Alerts:** Automated security notification emails dispatched to the document owner whenever a sensitive event occurs:
     - Document downloaded (`notify_on_download`);
     - Document duplicated/copied (`notify_on_copy`);
     - Document shared or reshared (`notify_on_share`).
   - Built-in SMTP engine supporting STARTTLS, custom display names, and safe outbox journaling.

5. **🚀 Document Migration**
   - **Google Docs:** Import supported Google Docs document URLs or document IDs. Remote fetching is restricted to approved Google HTTPS hosts and redirects; arbitrary URLs and local/intranet targets are rejected.
   - **Direct and batch uploads:** Import document bytes directly or submit a bounded batch of files. Other cloud providers should be integrated through dedicated, authenticated connectors rather than unrestricted URL fetching.

6. **💾 Storage & Cloud Backups**
   - Pluggable storage engine supporting local disk and AWS S3-compatible object stores (MinIO, Ceph, Wasabi, Cloudflare R2).
   - Automated scheduled snapshots and on-demand backup vaults (`ugadocs_vault_<timestamp>_<id>.json`).
   - One-click immutable backup download and restoration.

7. **🧠 Sovereign AI Copilot**
   - Multi-provider AI assistant architecture supporting local LLMs (Ollama, local vLLM), OpenAI-compatible endpoints, Google Gemini, and Anthropic.
   - A deterministic built-in offline helper (`builtin`) for limited document assistance. It is not a general-purpose locally hosted LLM; deployments can connect an independently operated Ollama or compatible model endpoint for model-based drafting and summarization.
   - Token-capped quotas and audit logging per user.

---

## Independent Hosting Guide

UgaDocs supports self-hosted deployment on Linux, macOS and Windows. Domestic data isolation depends on the operator's selected facilities, network routes, object-storage endpoints and tested disaster-recovery arrangements.

### Option 1: Target domestic Ugandan hosting topology (operator provisioned)

For a deployment intended to keep document storage and disaster-recovery copies inside Uganda, subject to confirmed hosting contracts, domestic connectivity and tested secondary-site operations. The Compose profile is a single-host development simulation only; both MinIO services run on the same machine and it does not provide off-site disaster recovery.

First copy the environment template and replace every placeholder with unique credentials in a protected, uncommitted `.env` file:

```bash
cp deploy/.env.example .env
# Edit UGADOCS_ADMIN_EMAIL, UGADOCS_ADMIN_PASSWORD,
# MINIO_KLA_USER, MINIO_KLA_PASSWORD,
# MINIO_JJA_USER and MINIO_JJA_PASSWORD.
```

Then start the local simulation:

```bash
docker compose -f docker-compose.uganda-sovereign.yml up --build -d
```

The Hub and MinIO host ports bind to `127.0.0.1` by default. Put a TLS reverse proxy in front of the Hub for remote access; do not expose MinIO administration ports publicly.
- **Primary hosting options to evaluate:** NITA-U or a contracted commercial data centre such as Raxio.
- **Secondary DR option to verify:** A separately powered and networked Ugandan facility. Do not treat a proposed Jinja site as commissioned without written confirmation.
- **Object storage:** MinIO or Ceph can be deployed at the selected facilities. UIXP peering and private-site connectivity require separate operator arrangements.
- **Architecture Details:** See [`docs/186-UGANDAN-LOCAL-INFRASTRUCTURE-AND-IN-COUNTRY-DR.md`](docs/186-UGANDAN-LOCAL-INFRASTRUCTURE-AND-IN-COUNTRY-DR.md).

---

### Option 2: Standard Standalone Docker Deployment

1. Clone this repository:
   ```bash
   git clone https://github.com/Safe-Spaces-AI/ugadocs.git
   cd ugadocs
   ```

2. Configure the initial administrator in a protected, uncommitted `.env` file:
   ```dotenv
   UGADOCS_ADMIN_EMAIL=admin@your-organisation.example
   UGADOCS_ADMIN_PASSWORD=replace-with-a-unique-long-random-secret
   ```

3. Start the stack:
   ```bash
   docker compose -f docker-compose.ugadocs.yml up --build -d
   ```

4. Open your browser:
   - **Ugadocs Hub:** [http://localhost:8787/hub](http://localhost:8787/hub)
   - **Document Editor:** [http://localhost:8787/editor.html](http://localhost:8787/editor.html)
   - **Administrator provisioning:** Set `UGADOCS_ADMIN_EMAIL` and a strong `UGADOCS_ADMIN_PASSWORD` in the deployment environment before first startup. Release builds refuse to create a new Hub data directory without an explicit password. Do not expose debug-build demo credentials to a network.

---

### Option 3: Native Binary Execution

1. Build the release binary using Cargo:
   ```bash
   cargo build --release -p opendoc-relay --bin opendoc-hub
   ```

2. Run the hub service:
   ```bash
   ./target/release/opendoc-hub serve ./ugadocs-data 0.0.0.0:8787 webapp
   ```

---

### Option 4: Production Reverse Proxy (Caddy / Nginx)

#### Caddyfile Example (with Automatic HTTPS & WebSocket Upgrade)
```caddy
docs.yourdomain.ug {
    encode gzip zstd

    # Real-Time WebSocket Collaboration
    @websockets {
        header Connection *Upgrade*
        header Upgrade websocket
    }
    reverse_proxy @websockets localhost:8787

    # Ugadocs Hub & Webapp Static Assets
    reverse_proxy localhost:8787 {
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-For {remote_host}
        header_up X-Forwarded-Proto {scheme}
    }
}
```

#### Nginx Configuration Example
```nginx
server {
    listen 80;
    server_name docs.yourdomain.ug;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name docs.yourdomain.ug;

    ssl_certificate /etc/ssl/certs/ugadocs.crt;
    ssl_certificate_key /etc/ssl/private/ugadocs.key;

    client_max_body_size 100M;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

---

### Option 5: Linux Systemd Service

Create `/etc/systemd/system/ugadocs.service`:
```ini
[Unit]
Description=Ugadocs: Sovereign Enterprise Docs Service
After=network.target

[Service]
Type=simple
User=ugadocs
Group=ugadocs
WorkingDirectory=/opt/ugadocs
ExecStart=/opt/ugadocs/bin/opendoc-hub serve /var/lib/ugadocs 0.0.0.0:8787 /opt/ugadocs/webapp
Restart=always
RestartSec=5
LimitNOFILE=65536
Environment=UGADOCS_PORT=8787

[Install]
WantedBy=multi-user.target
```

Reload and enable:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now ugadocs
```

---

### Option 6: Cloudflare public access with a persistent Hub origin

Cloudflare Pages can serve the browser assets, but it does not run the Rust Hub. Accounts, shared workspaces, server-side document storage and live collaboration require the Hub process. For the current file-backed Hub, run the Hub on a persistent Linux server and expose it using Cloudflare Tunnel:

1. Copy `deploy/.env.example` to an uncommitted `.env` file and set a unique administrator password and your Cloudflare Tunnel token.
2. In Cloudflare Zero Trust, create a remotely-managed Tunnel and route the public hostname `ugadocs.dev` to `http://hub:8787`.
3. Start the complete application:

   ```bash
   docker compose -f docker-compose.hub.yml -f docker-compose.cloudflare.yml up --build -d
   ```

4. Verify `https://ugadocs.dev/healthz` returns the UgaDocs Hub health response. The public entry page is `/`, the team dashboard is `/hub`, and the editor is `/editor.html`.

The Hub image builds and packages the WebAssembly editor. Its persistent `hub-data` volume must be backed up. Do not replace it with an ephemeral container filesystem. See [docs/191 — Cloudflare Deployment and User Entry](docs/191-CLOUDFLARE-DEPLOYMENT-AND-USER-ENTRY.md) for the topology, Pages-only limitations, and operational checks.

---

## Configuration & Environment Variables

All settings can be configured either through environment variables on startup or via the live verified Admin Panel (`/hub`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `UGADOCS_PORT` | `8787` | HTTP & WebSocket listen port |
| `UGADOCS_DATA_DIR` | `./hub-data` | Directory for SQLite/JSON state, journals, and local vaults |
| `UGADOCS_AI_PROVIDER` | `builtin` | AI Provider: `builtin`, `openai`, `ollama`, `gemini`, `anthropic` |
| `UGADOCS_AI_BASE_URL` | `builtin://local-assistant` | AI endpoint base URL |
| `UGADOCS_AI_MODEL` | `ugadocs-sovereign-v1` | AI model name |
| `UGADOCS_AI_API_KEY` | *(empty)* | Optional API token for third-party AI services |

---

## Verification & Automated Test Suites

Ugadocs includes end-to-end integration test suites verifying all enterprise features:

1. **Comprehensive Ugadocs Core Suite:**
   ```bash
   node webapp/tests/e2e_ugadocs_suite.mjs
   ```
2. **Perimeter Security, Geofencing & Anti-Proxy Suite:**
   ```bash
   node webapp/tests/e2e_security_geofence_suite.mjs
   ```
3. **Migration Suite, S3 Storage & Backups Suite:**
   ```bash
   node webapp/tests/e2e_migration_and_storage_suite.mjs
   ```
4. **Email Groups, Resharing Restrictions & Owner Security Alerts Suite:**
   ```bash
   node webapp/tests/e2e_email_groups_and_alerts_suite.mjs
   ```
5. **Run All Suites Together:**
   ```bash
   node webapp/tests/run_local_hub_tests.mjs
   ```

---

## License

Ugadocs is distributed under the [Apache-2.0 License](LICENSE).
Sovereign enterprise document runtime engineered for Uganda.
