// SPDX-License-Identifier: Apache-2.0
// Ugadocs Agentic Ecosystem — Browser & Node Integration SDK (https://ugadocs.dev/sdk/ugadocs.mjs)
// Zero external dependencies. Works in React, Vue, Svelte, Next.js, vanilla HTML, and Node 18+.

export class UgadocsEcosystem {
  /**
   * @param {{ baseUrl?: string, workspaceId?: string, apiKey?: string, fetchImpl?: typeof fetch }} [options]
   */
  constructor(options = {}) {
    const inferredOrigin =
      typeof window !== "undefined" && window.location?.origin ? window.location.origin : "https://ugadocs.dev";
    this.baseUrl = (options.baseUrl || inferredOrigin).replace(/\/+$/, "");
    this.workspaceId = options.workspaceId || "default";
    this.apiKey = options.apiKey || "";
    this.fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);

    this.auth = {
      register: (payload) => this._request("/api/auth/register", { method: "POST", body: JSON.stringify(payload) }),
      login: (payload) => this._request("/api/auth/login", { method: "POST", body: JSON.stringify(payload) }),
      logout: () => this._request("/api/auth/logout", { method: "POST" }),
      me: () => this._request("/api/auth/me"),
      listAgentTokens: () => this._request("/api/v1/agent-tokens"),
      createAgentToken: (payload) =>
        this._request("/api/v1/agent-tokens", { method: "POST", body: JSON.stringify(payload) }),
      revokeAgentToken: (id) =>
        this._request(`/api/v1/agent-tokens/${encodeURIComponent(id)}`, { method: "DELETE" }),
    };

    this.workspaces = {
      list: () => this._request("/api/v1/workspaces"),
      create: (payload) =>
        this._request("/api/v1/workspaces", { method: "POST", body: JSON.stringify(payload) }),
      members: (workspaceId) =>
        this._request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members`),
      activity: (workspaceId, limit = 100) =>
        this._request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/activity?limit=${encodeURIComponent(limit)}`),
      rejectInvite: (token) =>
        this._request("/api/v1/workspaces/invites/reject", {
          method: "POST",
          body: JSON.stringify({ token }),
        }),
      invite: (workspaceId, payload) =>
        this._request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invites`, {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      resendInvite: (workspaceId, inviteId) =>
        this._request(
          `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invites/${encodeURIComponent(inviteId)}/resend`,
          { method: "POST" },
        ),
      previewInvite: (token) =>
        this._request(`/api/v1/workspaces/invites/preview?token=${encodeURIComponent(token)}`),
      revokeInvite: (workspaceId, inviteId) =>
        this._request(
          `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invites/${encodeURIComponent(inviteId)}`,
          { method: "DELETE" },
        ),
      acceptInvite: (token) =>
        this._request("/api/v1/workspaces/invites/accept", {
          method: "POST",
          body: JSON.stringify({ token }),
        }),
      removeMember: (workspaceId, userId) =>
        this._request(
          `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
          { method: "DELETE" },
        ),
      setOrgAi: (workspaceId, payload) =>
        this._request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/ai`, {
          method: "PUT",
          body: JSON.stringify(payload),
        }),
      getMail: (workspaceId) =>
        this._request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/mail`),
      setMail: (workspaceId, payload) =>
        this._request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/mail`, {
          method: "PUT",
          body: JSON.stringify(payload),
        }),
      testMail: (workspaceId, to) =>
        this._request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/mail/test`, {
          method: "POST",
          body: JSON.stringify({ to }),
        }),
      getPolicies: (workspaceId) =>
        this._request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/policies`),
      setPolicies: (workspaceId, payload) =>
        this._request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/policies`, {
          method: "PUT",
          body: JSON.stringify(payload),
        }),
      getStorageTarget: (workspaceId) =>
        this._request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/storage-target`),
      setStorageTarget: (workspaceId, payload) =>
        this._request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/storage-target`, {
          method: "PUT",
          body: JSON.stringify(payload),
        }),
    };

    this.documents = {
      list: (tag) => this._request(`/api/v1/documents${this._qs({ tag })}`),
      create: (payload) =>
        this._request(`/api/v1/documents${this._qs()}`, { method: "POST", body: JSON.stringify(payload) }),
      get: (documentId) => this._request(`/api/v1/documents/${encodeURIComponent(documentId)}${this._qs()}`),
      update: (documentId, patch) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}${this._qs()}`, {
          method: "PATCH",
          body: JSON.stringify(patch),
        }),
      delete: (documentId) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}${this._qs()}`, { method: "DELETE" }),
      comments: (documentId) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}/comments${this._qs()}`),
      addComment: (documentId, payload) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}/comments${this._qs()}`, {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      audit: (documentId, limit = 50) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}/audit${this._qs({ limit })}`),
    };

    this.fields = {
      list: (documentId) => this._request(`/api/v1/documents/${encodeURIComponent(documentId)}/fields${this._qs()}`),
      define: (documentId, fields) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}/fields${this._qs()}`, {
          method: "PUT",
          body: JSON.stringify({ fields }),
        }),
      fill: (documentId, values, options = {}) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}/fields/fill${this._qs()}`, {
          method: "POST",
          body: JSON.stringify({ values, ...options }),
        }),
      extract: (documentId, sourceText) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}/fields/extract${this._qs()}`, {
          method: "POST",
          body: JSON.stringify({ sourceText }),
        }),
      render: (documentId, values, format = "markdown") =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}/render${this._qs()}`, {
          method: "POST",
          body: JSON.stringify({ values, format }),
        }),
    };

    this.files = {
      list: () => this._request("/api/v1/files"),
      upload: async (file) => {
        const form = new FormData();
        form.append("file", file);
        const headers = this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {};
        const resp = await this.fetchImpl(`${this.baseUrl}/api/v1/files`, { method: "POST", headers, body: form });
        return resp.json();
      },
      downloadUrl: (fileId) => `${this.baseUrl}/api/v1/files/${encodeURIComponent(fileId)}/download`,
      delete: (fileId) => this._request(`/api/v1/files/${encodeURIComponent(fileId)}`, { method: "DELETE" }),
    };

    this.ai = {
      providers: () => this._request("/api/v1/ai/providers"),
      complete: (payload, { providerApiKey } = {}) =>
        this._request("/api/ai/completions", {
          method: "POST",
          headers: providerApiKey ? { "X-Provider-Api-Key": providerApiKey } : {},
          body: JSON.stringify(payload),
        }),
    };

    this.codemode = {
      types: () => this._request("/api/v1/codemode/types"),
      execute: (steps) =>
        this._request(`/api/v1/codemode/execute${this._qs()}`, {
          method: "POST",
          body: JSON.stringify({ workspaceId: this.workspaceId, steps }),
        }),
    };

    this.embed = {
      config: (documentId, role = "editor") =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}/embed${this._qs({ role })}`),
      mount: async (container, { documentId, role = "editor", height = "720px", onFieldsChange } = {}) => {
        if (!container) throw new Error("UgadocsEcosystem.embed.mount requires a DOM container.");
        const cfg = await this.embed.config(documentId, role);
        const iframe = document.createElement("iframe");
        iframe.src = cfg.editorUrl;
        iframe.style.width = "100%";
        iframe.style.height = height;
        iframe.style.border = "1px solid #dadce0";
        iframe.style.borderRadius = "12px";
        iframe.style.background = "#ffffff";
        iframe.setAttribute("allow", "clipboard-read; clipboard-write");
        container.innerHTML = "";
        container.appendChild(iframe);

        let ws = null;
        if (typeof WebSocket !== "undefined" && typeof onFieldsChange === "function") {
          ws = this.agent.connect();
          ws.addEventListener("message", (ev) => {
            try {
              const msg = JSON.parse(String(ev.data));
              if (msg.type === "fields.filled" && msg.documentId === documentId) onFieldsChange(msg.values, msg);
            } catch {
              // ignore
            }
          });
        }
        return { iframe, config: cfg, destroy: () => { ws?.close(); iframe.remove(); } };
      },
    };

    this.agent = {
      url: () => `${this.baseUrl.replace(/^http/, "ws")}/agents/opendoc-agent/${encodeURIComponent(this.workspaceId)}`,
      connect: () => new WebSocket(this.agent.url()),
    };

    this.mcp = {
      url: `${this.baseUrl}/mcp`,
      manifestUrl: `${this.baseUrl}/.well-known/mcp.json`,
      openApiUrl: `${this.baseUrl}/api/v1/openapi.json`,
    };
  }

  _qs(extra = {}) {
    const params = new URLSearchParams({ workspaceId: this.workspaceId });
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
    }
    return `?${params.toString()}`;
  }

  async _request(path, init = {}) {
    const headers = {
      "Content-Type": "application/json",
      ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      ...(init.headers || {}),
    };
    const resp = await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers, credentials: "same-origin" });
    const contentType = resp.headers.get("Content-Type") || "";
    const data = contentType.includes("application/json") ? await resp.json().catch(() => ({})) : await resp.text();
    if (!resp.ok && resp.status !== 422) {
      const msg = (typeof data === "object" && data?.error?.message) || `Ugadocs API error HTTP ${resp.status}`;
      const err = new Error(msg);
      err.status = resp.status;
      err.payload = data;
      throw err;
    }
    return data;
  }
}

export default UgadocsEcosystem;
