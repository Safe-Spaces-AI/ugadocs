# 191 — UgaDocs Cloudflare Deployment and User Entry

## Purpose

UgaDocs has three distinct pieces:

1. **The browser editor** opens and edits supported files in WebAssembly.
2. **The UgaDocs Hub** provides accounts, workspaces, document metadata, sharing, AI proxy routes and the WebSocket collaboration relay.
3. **Cloudflare** provides the public edge, DNS, TLS, WAF and secure routing to the application origin.

A Cloudflare Pages deployment of the static `webapp/` directory is not, by itself, a deployment of the Hub. The Hub is the Rust `opendoc-hub` process. A static page can load while account, storage, sharing and collaboration endpoints are absent.

## Recommended production topology

For the current Hub storage implementation, use a persistent Linux VM or server with Docker and a named volume. Put the service behind a remotely-managed Cloudflare Tunnel.

```text
Browser
  |
  | HTTPS / WebSocket
  v
Cloudflare edge: ugadocs.dev
  |
  | Cloudflare Tunnel
  v
cloudflared container
  |
  | private Docker network
  v
opendoc-hub :8787
  |-- /                 UgaDocs workspace entry page
  |-- /editor.html      WebAssembly document editor + Hub client
  |-- /hub              account and team dashboard
  |-- /api/*            account, workspace, document and admin APIs
  |-- /ws/rooms/*       real-time collaboration
  |
  +-- persistent Docker volume: hub-data
```

Cloudflare Tunnel establishes an outbound connection from the origin. The Hub port can remain bound to loopback on the host; it does not need a public inbound port. See the [Cloudflare Tunnel documentation](https://developers.cloudflare.com/tunnel/).

## Deploy the Hub origin

1. Provision a Linux VM or server with Docker Engine and the Compose plugin. Keep its Docker volume on persistent disk and include it in the server's backup plan.
2. Clone the repository and create a private `.env` file:

   ```dotenv
   OPENDOC_ADMIN_EMAIL=your-admin@example.com
   OPENDOC_ADMIN_PASSWORD=use-a-unique-long-random-password
   OPENDOC_HUB_PORT=8787
   CLOUDFLARE_TUNNEL_TOKEN=paste-the-token-from-your-cloudflare-tunnel
   ```

   Do not commit this file or paste the tunnel token into source code, issues or chat.

3. In Cloudflare, create a remotely-managed Tunnel. Add a public hostname route:
   - Hostname: `ugadocs.dev`
   - Service: `http://hub:8787`

   The hostname route must target the `hub` service on the Compose network, not a random public IP or a Pages URL.

4. Build and start the application with both Compose files:

   ```bash
   docker compose -f docker-compose.hub.yml -f docker-compose.cloudflare.yml build
   docker compose -f docker-compose.hub.yml -f docker-compose.cloudflare.yml up -d
   docker compose -f docker-compose.hub.yml -f docker-compose.cloudflare.yml ps
   docker compose -f docker-compose.hub.yml -f docker-compose.cloudflare.yml logs --tail=100 hub cloudflared
   ```

5. Check the service from the server and through the public hostname:

   ```bash
   curl -fsS http://127.0.0.1:8787/healthz
   curl -fsS https://ugadocs.dev/healthz
   ```

   Both should return JSON with `"status":"ok"` and `"service":"ugadocs-hub"`. Then visit `https://ugadocs.dev/hub` to sign in or register and `https://ugadocs.dev/editor.html` to open the editor.

6. Protect and back up the persistent `hub-data` volume. Do not run `docker compose down -v` on production; that removes the named volume and its Hub data.

The Compose overlay keeps the Cloudflare token in an environment variable. Use a dedicated tunnel token, rotate it if exposed, and store `.env` in a secret manager where possible. For production, pin the `cloudflared` image to an approved version or digest with `CLOUDFLARED_IMAGE`.

## Cloudflare Pages-only deployments

Cloudflare Pages can serve the static editor assets and the entry page, but it does not start the Rust Hub process. With Pages alone:

- The local browser editor can work only when its WebAssembly build artifacts are present.
- `/healthz` will not report a healthy UgaDocs Hub.
- Registration, login, shared workspaces, server-side storage, Hub administration and the WebSocket collaboration relay are not available unless those routes are connected to a running Hub origin.

The `webapp/_redirects` file makes the domain root show the task-first UgaDocs entry page. Its connection check deliberately reports the missing Hub instead of displaying fake online status. The Pages build output directory should be `webapp`; the build must run `./webapp/build.sh` first so that the generated WASM packages and demo assets exist. That build requires the repository's pinned Rust toolchain, the `wasm32-unknown-unknown` target, Node 22, wasm-pack 0.15.0 and Binaryen. Do not upload the source directory as though it already contained compiled WASM.

## Why not put the existing Hub state on an ephemeral container disk?

The current Hub stores account/workspace metadata in its data directory and appends room journals to local files. Cloudflare Containers use ephemeral disk by default; sleeping and restarting a container gives it a fresh disk. Container snapshots are immutable point-in-time images, while R2 FUSE does not provide full POSIX filesystem semantics. Moving this Hub unchanged onto that filesystem would risk losing or corrupting application state.

Cloudflare Containers may be a future compute target after the Hub's JSON state and room journals are migrated to a storage layer designed for durable multi-instance operation. Until then, use persistent block storage on the origin server and expose it through Tunnel. See [Cloudflare Containers persistence](https://developers.cloudflare.com/containers/faq/) and [R2 FUSE limitations](https://developers.cloudflare.com/containers/examples/r2-fuse-mount/).

## User entry experience

The domain root is a simple starting point, not an admin dashboard or a product-engineering pitch:

- **Create a document** opens a blank editor.
- **Open a file** opens the editor so the user can choose a local file.
- **Work with your team** opens the Hub for sign-in and shared work.
- The health message checks the real Hub endpoint and distinguishes local editing from team services.

The public entry page does not invent documents, accounts, online collaborators or usage metrics. A failed Hub check is shown plainly while keeping the local-editor route available.
