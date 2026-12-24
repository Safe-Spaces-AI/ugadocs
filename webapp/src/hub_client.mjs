// SPDX-License-Identifier: Apache-2.0
// Browser client adapter for `opendoc-hub` (`docs/184`).
//
// Wires the self-hosted OpenDoc Hub into the editor's four host contracts:
//   1. `globalThis.OPENDOC_COLLABORATION` (`createShare`, `credentialsFor`, `snapshotFor`,
//      `publishSnapshot`, `listVersions`, `saveVersion`, `versionBytes`);
//   2. `hostIdentity.identify(...)` (`docs/175` §3);
//   3. `window.opendoc.directory` (`search`, `notify` for `@mention` typeahead);
//   4. `window.opendoc.aiProvider` + `opendoc.ai.provider` settings (`docs/183`).

import { hostIdentity } from "./host_identity.mjs";

/**
 * Extracts the bare room identifier from either a plain room ID (`"room_abc"`) or a full
 * WebSocket URL (`"ws://localhost:8787/ws/rooms/room_abc"`).
 *
 * @param {unknown} roomOrUrl
 * @returns {string}
 */
export function extractRoomId(roomOrUrl) {
  if (typeof roomOrUrl !== "string" || !roomOrUrl.trim()) return "";
  const trimmed = roomOrUrl.trim();
  if (trimmed.startsWith("ws://") || trimmed.startsWith("wss://") || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      const u = new URL(trimmed);
      const parts = u.pathname.split("/").filter(Boolean);
      return parts[parts.length - 1] || "";
    } catch {
      return "";
    }
  }
  return trimmed;
}

/**
 * Builds the canonical WebSocket URL (`ws:` or `wss:`) for a `roomId` relative to `origin`.
 *
 * @param {string} origin
 * @param {string} roomId
 * @returns {string}
 */
export function buildRoomWsUrl(origin, roomId) {
  const u = new URL(origin);
  const wsProto = u.protocol === "https:" ? "wss:" : "ws:";
  return `${wsProto}//${u.host}/ws/rooms/${encodeURIComponent(roomId)}`;
}

/**
 * Encodes a `Uint8Array` into standard Base64.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (typeof Buffer !== "undefined") {
    return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < u8.length; i++) {
    binary += String.fromCharCode(u8[i]);
  }
  return globalThis.btoa(binary);
}

/**
 * Decodes a Base64 string into a `Uint8Array`.
 *
 * @param {string} base64
 * @returns {Uint8Array}
 */
export function base64ToBytes(base64) {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(base64, "base64"));
  }
  const binary = globalThis.atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Creates a self-hosted Hub client wired to `origin`.
 *
 * @param {{
 *   origin: string,
 *   fetchImpl?: typeof fetch,
 *   storage?: Storage|null,
 *   identityTarget?: { identify: (who: object) => boolean },
 * }} options
 *
 * By default this client relies on the same-origin HttpOnly Hub cookie. Pass an explicit
 * storage object only when the host intentionally uses bearer-token authentication (for
 * example, a cross-origin integration with its own token lifecycle).
 */
export function createHubClient({
  origin,
  fetchImpl = globalThis.fetch,
  storage = null,
  identityTarget = hostIdentity,
}) {
  const baseOrigin = origin.replace(/\/+$/, "");
  let sessionToken = "";
  try {
    sessionToken = storage?.getItem("opendoc.hub.token") || "";
  } catch {
    sessionToken = "";
  }

  function authHeaders(extra = {}) {
    const h = { ...extra };
    if (sessionToken) h.Authorization = `Bearer ${sessionToken}`;
    return h;
  }

  async function requestJson(path, options = {}) {
    const headers = authHeaders({
      "Content-Type": "application/json",
      ...(options.headers || {}),
    });
    const resp = await fetchImpl(`${baseOrigin}${path}`, {
      ...options,
      headers,
      credentials: "same-origin",
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const msg = data?.error?.message || data?.message || `HTTP ${resp.status}`;
      const err = new Error(msg);
      err.code = data?.error?.code || "hub_error";
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  function applyIdentity(user) {
    if (!user || typeof user.id !== "string" || !user.id.trim()) return;
    try {
      identityTarget?.identify?.({
        id: user.id.trim(),
        name: user.name || user.display_name || "Collaborator",
        initials: user.initials || "U",
        color: user.color || "#2563eb",
      });
    } catch {
      // If a room already locked identity on this page load, ignore.
    }
  }

  const collaborationProvider = Object.freeze({
    async createShare({ bytes, name }) {
      const data = await requestJson("/api/rooms/share", {
        method: "POST",
        body: JSON.stringify({
          title: name || "Shared Document",
          snapshot_base64: bytesToBase64(bytes),
          link_access: "editor",
        }),
      });
      const roomId = data.room_id;
      return {
        room: buildRoomWsUrl(baseOrigin, roomId),
        documentUrl: `${baseOrigin}/api/rooms/${encodeURIComponent(roomId)}/snapshot?seed=1`,
        revision: 0,
      };
    },

    async credentialsFor({ room }) {
      const roomId = extractRoomId(room);
      if (!roomId) return undefined;
      const data = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}/grant`, {
        method: "POST",
        body: "{}",
      });
      if (data.user) applyIdentity(data.user);
      return { grant: data.token };
    },

    async snapshotFor({ room, minimumRevision = 0 }) {
      const roomId = extractRoomId(room);
      const resp = await fetchImpl(
        `${baseOrigin}/api/rooms/${encodeURIComponent(roomId)}/snapshot?min_revision=${Number(minimumRevision) || 0}`,
        { headers: authHeaders(), credentials: "same-origin" },
      );
      if (!resp.ok || resp.status === 204) {
        return { bytes: new Uint8Array(0), revision: Number(minimumRevision) || 0 };
      }
      const revHeader = resp.headers?.get?.("X-OpenDoc-Revision");
      const revision = revHeader !== null && revHeader !== undefined ? Number(revHeader) : Number(minimumRevision) || 0;
      const buf = await resp.arrayBuffer();
      return { bytes: new Uint8Array(buf), revision };
    },

    async publishSnapshot({ room, revision, bytes }) {
      const roomId = extractRoomId(room);
      if (!roomId) return;
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
      await fetchImpl(
        `${baseOrigin}/api/rooms/${encodeURIComponent(roomId)}/snapshot?revision=${Number(revision) || 0}`,
        {
          method: "PUT",
          headers: authHeaders({ "Content-Type": "application/octet-stream" }),
          body: u8,
          credentials: "same-origin",
        },
      );
    },

    async listVersions({ room, before = "", limit = 25, signal } = {}) {
      const roomId = extractRoomId(room);
      const qs = new URLSearchParams();
      if (before) qs.set("before", before);
      qs.set("limit", String(limit));
      const data = await requestJson(
        `/api/rooms/${encodeURIComponent(roomId)}/versions?${qs.toString()}`,
        { method: "GET", signal },
      );
      return {
        versions: Array.isArray(data.versions) ? data.versions : [],
        more: Boolean(data.more),
      };
    },

    async saveVersion({ room, revision, name, bytes }) {
      const roomId = extractRoomId(room);
      const data = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}/versions`, {
        method: "POST",
        body: JSON.stringify({
          revision: Number(revision) || 0,
          name: name || "",
          snapshot_base64: bytesToBase64(bytes),
        }),
      });
      return { id: data.version.id };
    },

    async versionBytes({ room, id, signal }) {
      const roomId = extractRoomId(room);
      const resp = await fetchImpl(
        `${baseOrigin}/api/rooms/${encodeURIComponent(roomId)}/versions/${encodeURIComponent(id)}`,
        { headers: authHeaders(), credentials: "same-origin", signal },
      );
      if (!resp.ok) throw new Error(`Failed to fetch version ${id}: HTTP ${resp.status}`);
      const revHeader = resp.headers?.get?.("X-OpenDoc-Revision");
      const buf = await resp.arrayBuffer();
      return {
        bytes: new Uint8Array(buf),
        revision: revHeader !== null && revHeader !== undefined ? Number(revHeader) : 0,
      };
    },
  });

  const directoryProvider = Object.freeze({
    async search({ query, limit = 10, signal } = {}) {
      const data = await requestJson(
        `/api/directory/search?q=${encodeURIComponent(query || "")}&limit=${Number(limit) || 10}`,
        { method: "GET", signal },
      );
      return {
        matches: Array.isArray(data.matches) ? data.matches : [],
        more: Boolean(data.more),
      };
    },

    async notify({ recipient, room, commentText } = {}) {
      const recipientId = typeof recipient === "string" ? recipient : recipient?.id || "";
      const roomId = extractRoomId(room);
      const data = await requestJson("/api/directory/notify", {
        method: "POST",
        body: JSON.stringify({
          recipient_id: recipientId,
          room_id: roomId || null,
          excerpt: commentText || "",
        }),
      });
      return { status: data.status || "notified" };
    },
  });

  const aiProvider = Object.freeze({
    async complete(payload) {
      return requestJson("/api/ai/completions", {
        method: "POST",
        body: JSON.stringify({
          contract_version: 1,
          ...payload,
        }),
      });
    },
  });

  const auth = Object.freeze({
    async register({ email, password, displayName }) {
      const data = await requestJson("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({ email, password, display_name: displayName }),
      });
      if (data.token && storage) {
        sessionToken = data.token;
        try { storage.setItem("opendoc.hub.token", sessionToken); } catch {}
      } else if (data.token) {
        // Same-origin browser sessions are carried by the Secure, HttpOnly cookie. Do not
        // persist or expose a second JavaScript-readable credential by default.
        sessionToken = "";
        delete data.token;
      }
      if (data.user) applyIdentity(data.user);
      return data;
    },
    async login({ email, password }) {
      const data = await requestJson("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      if (data.token && storage) {
        sessionToken = data.token;
        try { storage.setItem("opendoc.hub.token", sessionToken); } catch {}
      } else if (data.token) {
        // Same-origin browser sessions are carried by the Secure, HttpOnly cookie. Do not
        // persist or expose a second JavaScript-readable credential by default.
        sessionToken = "";
        delete data.token;
      }
      if (data.user) applyIdentity(data.user);
      return data;
    },
    async me() {
      const data = await requestJson("/api/auth/me", { method: "GET" });
      if (data.user) applyIdentity(data.user);
      return data.user;
    },
  });

  const chat = Object.freeze({
    async list(room) {
      const roomId = extractRoomId(room);
      const data = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}/chat`, {
        method: "GET",
      });
      return Array.isArray(data.messages) ? data.messages : [];
    },
    async send(room, { body, invokeAi = false, documentExcerpt = "" }) {
      const roomId = extractRoomId(room);
      return requestJson(`/api/rooms/${encodeURIComponent(roomId)}/chat`, {
        method: "POST",
        body: JSON.stringify({
          body,
          invoke_ai: Boolean(invokeAi),
          document_excerpt: documentExcerpt,
        }),
      });
    },
  });

  const documents = Object.freeze({
    async list() {
      const data = await requestJson("/api/documents", { method: "GET" });
      return Array.isArray(data.documents) ? data.documents : [];
    },
    async create({ title, workspaceId, publicRole, bytes } = {}) {
      return requestJson("/api/documents", {
        method: "POST",
        body: JSON.stringify({
          title,
          workspace_id: workspaceId || null,
          public_role: publicRole || null,
          snapshot_base64: bytes ? bytesToBase64(bytes) : undefined,
        }),
      });
    },
    async importDocument({ name, workspaceId, publicRole, bytes } = {}) {
      return requestJson("/api/documents/import", {
        method: "POST",
        body: JSON.stringify({
          name,
          workspace_id: workspaceId || null,
          public_role: publicRole || null,
          file_base64: bytes ? bytesToBase64(bytes) : undefined,
        }),
      });
    },
    async updateAcl({ documentId, email, role, linkAccess } = {}) {
      return requestJson(`/api/documents/${encodeURIComponent(documentId)}/acl`, {
        method: "POST",
        body: JSON.stringify({
          email: email || null,
          role: role || null,
          link_access: linkAccess || null,
        }),
      });
    },
    async invite({ documentId, email, role = "editor" } = {}) {
      return requestJson(`/api/documents/${encodeURIComponent(documentId)}/invites`, {
        method: "POST",
        body: JSON.stringify({ email, role }),
      });
    },
    async listInvites(documentId) {
      const data = await requestJson(`/api/documents/${encodeURIComponent(documentId)}/invites`, {
        method: "GET",
      });
      return Array.isArray(data.invites) ? data.invites : [];
    },
    async revokeInvite(documentId, inviteId) {
      return requestJson(
        `/api/documents/${encodeURIComponent(documentId)}/invites/${encodeURIComponent(inviteId)}`,
        { method: "DELETE" },
      );
    },
  });

  const invites = Object.freeze({
    async get(token) {
      return requestJson(`/api/invites/${encodeURIComponent(token)}`, { method: "GET" });
    },
    async accept(token) {
      return requestJson(`/api/invites/${encodeURIComponent(token)}/accept`, { method: "POST" });
    },
  });

  return Object.freeze({
    collaborationProvider,
    directoryProvider,
    aiProvider,
    auth,
    chat,
    documents,
    invites,
  });
}

function bootBrowserHubIntegration() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const origin = window.location.origin;
  const client = createHubClient({ origin });

  // 1. Normalize short `?room=room_abc` links from the Hub dashboard into full
  //    `?room=ws://...&document=http://...&revision=0` URLs before `main.js` boots.
  try {
    const url = new URL(window.location.href);
    const rawRoom = url.searchParams.get("room");
    if (rawRoom && !rawRoom.startsWith("ws://") && !rawRoom.startsWith("wss://")) {
      const roomId = extractRoomId(rawRoom);
      url.searchParams.set("room", buildRoomWsUrl(origin, roomId));
      if (!url.searchParams.has("document")) {
        url.searchParams.set(
          "document",
          `${origin}/api/rooms/${encodeURIComponent(roomId)}/snapshot?seed=1`,
        );
      }
      if (!url.searchParams.has("revision")) {
        url.searchParams.set("revision", "0");
      }
      window.history.replaceState(null, "", url.href);
    }
  } catch {
    // Ignore malformed URLs.
  }

  // 2. Install `globalThis.OPENDOC_COLLABORATION`
  globalThis.OPENDOC_COLLABORATION = client.collaborationProvider;

  // 3. Do NOT auto-inject a synthetic localStorage AI provider: Ugadocs AI accepts
  //    only an organisationally configured host provider or a user's own personal AI
  //    configured in Settings.

  // 4. Install `window.opendoc` directory and hub hooks once `window.opendoc` is ready.
  const attachOpendocHooks = () => {
    window.opendoc = window.opendoc || {};
    window.opendoc.directory = client.directoryProvider;
    window.opendoc.hub = client;
  };
  attachOpendocHooks();
  window.addEventListener("DOMContentLoaded", attachOpendocHooks, { once: true });

  // 5. Fetch current authenticated account and mount the Hub floating co-pilot bar.
  void client.auth
    .me()
    .then((user) => mountHubBar(client, user))
    .catch(() => mountHubBar(client, null));
}

function mountHubBar(client, user) {
  if (typeof document === "undefined" || document.getElementById("opendoc-hub-bar")) return;
  const bar = document.createElement("div");
  bar.id = "opendoc-hub-bar";
  bar.style.cssText =
    "position:fixed;bottom:14px;right:14px;z-index:9999;display:flex;gap:8px;align-items:center;" +
    "background:#0f172a;color:#f8fafc;padding:7px 12px;border-radius:999px;border:1px solid #334155;" +
    "font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:12px;box-shadow:0 6px 20px rgba(0,0,0,0.3);";

  const hubLink = document.createElement("a");
  hubLink.href = "/hub";
  hubLink.textContent = "Hub Dashboard";
  hubLink.style.cssText = "color:#38bdf8;text-decoration:none;font-weight:600;";

  const userSpan = document.createElement("span");
  userSpan.style.color = "#cbd5e1";
  userSpan.textContent = user
    ? user.usage && user.quotas
      ? `${user.name} (${user.usage.ai_requests}/${user.quotas.max_ai_requests} AI)`
      : user.name || "Signed in"
    : "Guest";

  const chatBtn = document.createElement("button");
  chatBtn.type = "button";
  chatBtn.textContent = "Room Chat & @AI";
  chatBtn.style.cssText =
    "background:#38bdf8;color:#082f49;border:none;border-radius:999px;padding:4px 10px;font-weight:600;cursor:pointer;font-size:12px;";

  bar.append(hubLink, userSpan, chatBtn);
  document.body.appendChild(bar);

  const drawer = document.createElement("div");
  drawer.id = "opendoc-hub-chat-drawer";
  drawer.style.cssText =
    "position:fixed;bottom:56px;right:14px;width:340px;max-height:440px;background:#1e293b;color:#f8fafc;" +
    "border:1px solid #334155;border-radius:10px;padding:12px;z-index:9999;display:none;flex-direction:column;gap:8px;" +
    "font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:12.5px;box-shadow:0 10px 28px rgba(0,0,0,0.45);";

  const list = document.createElement("div");
  list.style.cssText = "flex:1;overflow-y:auto;max-height:290px;display:flex;flex-direction:column;gap:6px;";

  const form = document.createElement("form");
  form.style.cssText = "display:flex;gap:6px;";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "Message room or ask @AI...";
  input.style.cssText =
    "flex:1;padding:6px 8px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#f8fafc;font-size:12px;";
  const send = document.createElement("button");
  send.type = "submit";
  send.textContent = "Send";
  send.style.cssText =
    "background:#38bdf8;color:#082f49;border:none;border-radius:6px;padding:6px 10px;font-weight:600;cursor:pointer;";
  form.append(input, send);
  drawer.append(list, form);
  document.body.appendChild(drawer);

  const getRoom = () => new URL(window.location.href).searchParams.get("room") || "";

  async function refreshChat() {
    const r = getRoom();
    if (!r) {
      list.textContent = "Click Share in the toolbar to open a live room for chat & @AI.";
      return;
    }
    try {
      const msgs = await client.chat.list(r);
      list.textContent = "";
      for (const m of msgs) {
        const row = document.createElement("div");
        row.style.cssText = "background:#0f172a;padding:6px 8px;border-radius:6px;";
        const author = document.createElement("strong");
        const safeColor =
          typeof m?.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(m.color)
            ? m.color
            : "#38bdf8";
        author.style.color = safeColor;
        const authorName =
          typeof m?.author === "string" ? m.author : m?.author?.name || "Peer";
        author.textContent = `${authorName}: `;
        const bodyText = document.createTextNode(String(m?.text ?? m?.body ?? ""));
        row.append(author, bodyText);
        list.append(row);
      }
      list.scrollTop = list.scrollHeight;
    } catch (e) {
      list.textContent = String(e.message || e);
    }
  }

  chatBtn.addEventListener("click", () => {
    const open = drawer.style.display === "flex";
    drawer.style.display = open ? "none" : "flex";
    if (!open) void refreshChat();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const r = getRoom();
    const text = input.value.trim();
    if (!r || !text) return;
    input.value = "";
    try {
      await client.chat.send(r, { body: text, invokeAi: text.toLowerCase().includes("@ai") });
      await refreshChat();
    } catch (err) {
      list.textContent = String(err.message || err);
    }
  });
}

bootBrowserHubIntegration();

