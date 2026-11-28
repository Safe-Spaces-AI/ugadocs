// SPDX-License-Identifier: Apache-2.0
// OpenDoc Cloudflare Agentic Ecosystem — Browser & Node Integration SDK
// Zero dependencies. Works in any web app (React, Vue, Svelte, Next.js, vanilla HTML) and Node 18+.

export class OpenDocEcosystem {
  /**
   * @param {{ baseUrl?: string, workspaceId?: string, apiKey?: string, fetchImpl?: typeof fetch }} [options]
   */
  constructor(options = {}) {
    const inferredOrigin =
      typeof window !== "undefined" && window.location?.origin ? window.location.origin : "";
    this.baseUrl = (options.baseUrl || inferredOrigin).replace(/\/+$/, "");
    this.workspaceId = options.workspaceId || "default";
    this.apiKey = options.apiKey || "";
    this.fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);

    this.documents = {
      list: (tag) => this._request(`/api/v1/documents${this._qs({ tag })}`),
      create: (payload) =>
        this._request(`/api/v1/documents${this._qs()}`, {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      get: (documentId) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}${this._qs()}`),
      update: (documentId, patch) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}${this._qs()}`, {
          method: "PATCH",
          body: JSON.stringify(patch),
        }),
      delete: (documentId) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}${this._qs()}`, {
          method: "DELETE",
        }),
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
      list: (documentId) =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}/fields${this._qs()}`),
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

    this.ai = {
      complete: (payload) =>
        this._request("/api/ai/completions", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
    };

    this.embed = {
      config: (documentId, role = "editor") =>
        this._request(`/api/v1/documents/${encodeURIComponent(documentId)}/embed${this._qs({ role })}`),

      /**
       * Mount an interactive OpenDoc editor iframe + optional live structured-fields sidebar
       * directly into any DOM container.
       */
      mount: async (container, { documentId, role = "editor", height = "720px", onFieldsChange } = {}) => {
        if (!container) throw new Error("OpenDocEcosystem.embed.mount requires a DOM container.");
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
              if (msg.type === "fields.filled" && msg.documentId === documentId) {
                onFieldsChange(msg.values, msg);
              }
            } catch {
              // ignore non-JSON frames
            }
          });
        }

        return {
          iframe,
          config: cfg,
          destroy: () => {
            ws?.close();
            iframe.remove();
          },
        };
      },
    };

    this.agent = {
      url: () =>
        `${this.baseUrl.replace(/^http/, "ws")}/agents/opendoc-agent/${encodeURIComponent(this.workspaceId)}`,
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
    const resp = await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers });
    const contentType = resp.headers.get("Content-Type") || "";
    const data = contentType.includes("application/json")
      ? await resp.json().catch(() => ({}))
      : await resp.text();
    if (!resp.ok && resp.status !== 422) {
      const msg =
        (typeof data === "object" && data?.error?.message) || `OpenDoc API error HTTP ${resp.status}`;
      const err = new Error(msg);
      err.status = resp.status;
      err.payload = data;
      throw err;
    }
    return data;
  }
}

export default OpenDocEcosystem;
