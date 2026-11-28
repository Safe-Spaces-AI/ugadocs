
    let registerMode = false;
    let currentUser = null;
    let documents = [];
    let activeShareDocId = null;

    const statusBanner = document.getElementById("status-banner");
    function showStatus(msg, isError = false) {
      statusBanner.textContent = msg;
      statusBanner.className = "status-msg " + (isError ? "error" : "ok");
    }

    async function api(path, options = {}) {
      const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
      const resp = await fetch(path, Object.assign({}, options, { headers, credentials: "same-origin" }));
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const err = (data && data.error && data.error.message) || data.message || ("HTTP " + resp.status);
        throw new Error(err);
      }
      return data;
    }

    function formatBytes(bytes) {
      if (!bytes || bytes < 1024) return (bytes || 0) + " B";
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
      return (bytes / (1024 * 1024)).toFixed(2) + " MB";
    }

    function formatDate(ts) {
      if (!ts) return "-";
      const d = new Date(ts * 1000);
      return d.toLocaleDateString() + " " + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }

    function escapeHtml(s) {
      return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    // Navigation Tabs
    document.querySelectorAll(".nav-tab").forEach(tab => {
      tab.addEventListener("click", () => {
        document.querySelectorAll(".nav-tab").forEach(t => t.classList.remove("active"));
        document.querySelectorAll(".tab-pane").forEach(p => p.classList.add("hidden"));
        tab.classList.add("active");
        const targetId = "tab-" + tab.dataset.tab;
        const target = document.getElementById(targetId);
        if (target) target.classList.remove("hidden");

        if (tab.dataset.tab === "accounts") loadAccounts();
        if (tab.dataset.tab === "ai") loadAiAudit();
        if (tab.dataset.tab === "audit") loadAudit();
        if (tab.dataset.tab === "storage") loadStorage();
        if (tab.dataset.tab === "email") loadEmail();
        if (tab.dataset.tab === "groups") loadGroups();
        if (tab.dataset.tab === "notifications") loadNotifications();
        if (tab.dataset.tab === "organizations") loadOrganizations();
      });
    });

    async function checkAuth() {
      try {
        const res = await api("/api/auth/me");
        currentUser = res.user;
        renderApp();
      } catch {
        currentUser = null;
        renderAuth();
      }
    }

    function renderAuth() {
      document.getElementById("auth-view").classList.remove("hidden");
      document.getElementById("hub-nav").classList.add("hidden");
      document.querySelectorAll(".tab-pane").forEach(p => p.classList.add("hidden"));
      document.getElementById("header-user").classList.add("hidden");
    }

    function renderApp() {
      document.getElementById("auth-view").classList.add("hidden");
      document.getElementById("hub-nav").classList.remove("hidden");
      document.getElementById("tab-docs").classList.remove("hidden");
      document.getElementById("header-user").classList.remove("hidden");

      document.getElementById("user-pill").textContent = `${currentUser.display_name} (${currentUser.email})${currentUser.is_admin ? " [Administrator]" : ""}`;

      // Show/hide Admin-only elements
      if (!currentUser.is_admin) {
        document.getElementById("nav-tab-accounts").classList.add("hidden");
        document.getElementById("nav-tab-storage").classList.add("hidden");
        document.getElementById("collab-config-card").classList.add("hidden");
        document.getElementById("security-config-card").classList.add("hidden");
      } else {
        document.getElementById("nav-tab-accounts").classList.remove("hidden");
        document.getElementById("nav-tab-storage").classList.remove("hidden");
        document.getElementById("collab-config-card").classList.remove("hidden");
        document.getElementById("security-config-card").classList.remove("hidden");
        loadCollabConfig();
        loadSecurityConfig();
      }

      loadDocuments();
      loadAiConfig();
      loadNotifications();
    }

    // Documents
    async function loadDocuments() {
      try {
        const res = await api("/api/documents");
        documents = res.documents || [];
        renderDocuments();
      } catch (err) {
        showStatus("Could not load documents: " + err.message, true);
      }
    }

    function renderDocuments() {
      const host = document.getElementById("doc-list");
      if (!documents.length) {
        host.innerHTML = `<div class="card" style="text-align:center;padding:40px;color:var(--text-secondary);">
          <p style="font-size:1.1rem;margin:0 0 8px 0;">No collaborative documents yet</p>
          <small>Create a new document or import an existing Word / ODT / PDF file above to begin.</small>
        </div>`;
        return;
      }
      host.innerHTML = documents.map(d => {
        const doc = d.document;
        const role = d.role;
        const isPdf = (doc.name || "").toLowerCase().endsWith(".pdf");
        const snapshotUrl = `/api/rooms/${doc.room_id}/snapshot`;
        const editUrl = `/editor.html?room=${encodeURIComponent(doc.room_id)}&document=${encodeURIComponent(snapshotUrl)}&name=${encodeURIComponent(doc.name || "Document")}${isPdf ? "&mode=view" : ""}`;
        
        let badges = [];
        badges.push(`<span class="badge badge-primary">${role}</span>`);
        if (isPdf) {
          badges.push(`<span class="badge" style="background:#fce8e6;color:#c5221f;border:1px solid #fad2cf;">PDF Read-First</span>`);
        }
        if (doc.security) {
          if (doc.security.geofenced_countries && doc.security.geofenced_countries.length > 0) {
            badges.push(`<span class="badge" style="background:#e8f0fe;color:#1967d2;border:1px solid #c2e7ff;">${doc.security.geofenced_countries.join(", ")} Geofenced</span>`);
          }
          if (doc.security.block_proxies) {
            badges.push(`<span class="badge" style="background:#fef7e0;color:#b06000;border:1px solid #fce8b2;">Strict Anti-Proxy</span>`);
          }
          if (doc.security.allowed_domains && doc.security.allowed_domains.length > 0) {
            badges.push(`<span class="badge" style="background:#e6f4ea;color:#137333;border:1px solid #ceead6;">${doc.security.allowed_domains.join(", ")} Only</span>`);
          }
          if (doc.security.watermark) {
            badges.push(`<span class="badge" style="background:#f1f3f4;color:#3c4043;border:1px solid #dadce0;">Watermarked</span>`);
          }
        }

        return `<div class="doc-item">
          <div>
            <div style="font-size:1.05rem;font-weight:600;color:var(--text);">
              <a href="${editUrl}" target="_blank" style="text-decoration:none;color:inherit;">${doc.name || "Untitled Document"}</a>
            </div>
            <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:4px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${badges.join(" ")}
              <span>· Room: <code>${doc.room_id}</code></span>
              <span>· Updated: ${formatDate(doc.updated_at || doc.created_at)}</span>
            </div>
          </div>
          <div class="row">
            <a href="${editUrl}" target="_blank" style="text-decoration:none;">
              <button type="button">${isPdf ? "Read Document" : "Open in Editor"}</button>
            </a>
            <button type="button" class="secondary share-btn" data-id="${doc.id}">Share</button>
            <button type="button" class="secondary copy-btn" data-id="${doc.id}" title="Make a duplicate copy">Copy</button>
            <button type="button" class="secondary download-btn" data-id="${doc.id}" title="Download document snapshot">Download</button>
            <button type="button" class="secondary activity-btn" data-id="${doc.id}" data-name="${escapeHtml(doc.name || '')}" title="View document activity & logs">Activity</button>
          </div>
        </div>`;
      }).join("");

      document.querySelectorAll(".share-btn").forEach(b => {
        b.addEventListener("click", () => openShareModal(b.dataset.id));
      });

      document.querySelectorAll(".activity-btn").forEach(b => {
        b.addEventListener("click", () => openDocActivityModal(b.dataset.id, b.dataset.name));
      });

      document.querySelectorAll(".copy-btn").forEach(b => {
        b.addEventListener("click", async () => {
          try {
            const res = await api(`/api/documents/${encodeURIComponent(b.dataset.id)}/copy`, {
              method: "POST",
              body: JSON.stringify({}),
            });
            showStatus(`Duplicate created: "${res.document.name}"`);
            loadDocuments();
          } catch (err) {
            showStatus("Failed to copy document: " + err.message, true);
          }
        });
      });

      document.querySelectorAll(".download-btn").forEach(b => {
        b.addEventListener("click", () => {
          window.location.href = `/api/documents/${encodeURIComponent(b.dataset.id)}/download`;
        });
      });
    }

    // Account Management Suite
    let allUsers = [];
    let allWorkspaces = [];
    let orgTelemetry = null;
    let telemetryTimer = null;

    function quotaPct(used, max) {
      if (!max) return used > 0 ? 100 : 0;
      return Math.max(0, Math.min(100, Math.round((used / max) * 100)));
    }

    function quotaClass(pct) {
      if (pct >= 90) return "danger";
      if (pct >= 70) return "warn";
      return "";
    }

    function maxQuotaPct(user) {
      const u = user.usage || {};
      const q = user.quotas || {};
      return Math.max(
        quotaPct(u.documents_count || 0, q.max_documents || 0),
        quotaPct(u.storage_bytes || 0, q.max_storage_bytes || 0),
        quotaPct(u.ai_requests || 0, q.max_ai_requests || 0),
        quotaPct(u.ai_tokens || 0, q.max_ai_tokens || 0)
      );
    }

    function quotaMini(label, used, max, formatter) {
      const pct = quotaPct(used, max);
      return `<div class="quota-mini">
        <div class="quota-label"><span>${escapeHtml(label)}</span><span>${formatter(used)} / ${formatter(max)}</span></div>
        <div class="quota-bar"><div class="quota-fill ${quotaClass(pct)}" style="width:${pct}%"></div></div>
      </div>`;
    }

    function svgBars(rows, formatter, defaultColor) {
      if (!rows.length) return `<div class="empty-state">No data yet.</div>`;
      const width = 320, rowH = 25, labelW = 100, barW = 150, height = rows.length * rowH + 6;
      const max = Math.max(...rows.map(r => r.value), 1);
      const body = rows.map((row, index) => {
        const y = 4 + index * rowH;
        const w = Math.max(2, Math.round((row.value / max) * barW));
        return `<text x="0" y="${y + 13}" font-size="10" fill="#5f6368">${escapeHtml(String(row.label).slice(0, 15))}</text>
          <rect x="${labelW}" y="${y + 4}" width="${barW}" height="10" rx="5" fill="#e8eaed"></rect>
          <rect x="${labelW}" y="${y + 4}" width="${w}" height="10" rx="5" fill="${row.color || defaultColor}"></rect>
          <text x="${width}" y="${y + 13}" font-size="10" text-anchor="end" fill="#5f6368">${escapeHtml(formatter(row.value))}</text>`;
      }).join("");
      return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="bar chart">${body}</svg>`;
    }

    function svgStacked(entries, total) {
      if (!entries.length || total <= 0) return `<div class="empty-state">No AI usage recorded yet.</div>`;
      const width = 320, height = 42;
      let x = 0;
      const segments = entries.map(entry => {
        const w = Math.max(1, Math.round((entry.value / total) * width));
        const rect = `<rect x="${x}" y="6" width="${w}" height="18" fill="${entry.color}"></rect>`;
        x += w;
        return rect;
      }).join("");
      return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="stacked token chart">
        <rect x="0" y="6" width="${width}" height="18" rx="4" fill="#e8eaed"></rect>${segments}</svg>`;
    }

    function renderTelemetry(metrics) {
      const users = metrics.users_by_status || {};
      const storage = metrics.storage_breakdown || {};
      const ai = metrics.ai_breakdown || {};
      const security = metrics.security_summary || {};
      const email = metrics.email_summary || {};

      document.getElementById("kpi-users").textContent = `${users.active || 0} / ${metrics.total_users || 0}`;
      document.getElementById("kpi-users-sub").textContent =
        `${users.active || 0} active · ${users.admins || 0} admin · ${users.suspended || 0} suspended · ${users.quarantined || 0} quarantined`;
      document.getElementById("kpi-live").textContent = `${metrics.active_ws_rooms || 0} / ${metrics.active_collaborators || 0}`;
      document.getElementById("kpi-live-sub").textContent = "active WS rooms / connected collaborators";
      document.getElementById("kpi-docs").textContent = metrics.total_documents || 0;
      document.getElementById("kpi-docs-sub").textContent = `${metrics.total_versions || 0} versions saved · ${metrics.total_invitations || 0} invitations`;

      const used = metrics.total_storage_bytes || 0;
      const quota = storage.total_quota_allocated_bytes || 0;
      const pct = quotaPct(used, quota);
      document.getElementById("kpi-storage").textContent = formatBytes(used);
      document.getElementById("kpi-storage-sub").textContent =
        `${pct}% of ${formatBytes(quota)} · snapshots ${formatBytes(storage.snapshots_bytes || 0)} · backups ${formatBytes(storage.backups_bytes || 0)}`;
      const bar = document.getElementById("kpi-storage-bar");
      bar.style.width = `${pct}%`;
      bar.className = `quota-fill ${quotaClass(pct)}`;

      document.getElementById("kpi-ai").textContent = (metrics.total_ai_tokens || 0).toLocaleString();
      document.getElementById("kpi-ai-sub").textContent =
        `${metrics.total_ai_requests || 0} requests · prompt ${(ai.total_prompt_tokens || 0).toLocaleString()} · completion ${(ai.total_completion_tokens || 0).toLocaleString()}`;

      const blocked = (security.blocked_geofence_count || 0) + (security.blocked_proxy_count || 0) +
        (security.blocked_domain_count || 0) + (security.blocked_reshare_count || 0);
      document.getElementById("kpi-security").textContent = blocked;
      document.getElementById("kpi-security-sub").textContent =
        `geofence ${security.blocked_geofence_count || 0} · proxy ${security.blocked_proxy_count || 0} · domain ${security.blocked_domain_count || 0} · reshare ${security.blocked_reshare_count || 0}`;

      document.getElementById("kpi-email").textContent = email.total || 0;
      document.getElementById("kpi-email-sub").textContent =
        `${email.delivered || 0} delivered · ${email.logged || 0} logged · ${email.failed || 0} failed`;

      document.getElementById("kpi-orgs").textContent = metrics.organizations || 0;
      document.getElementById("kpi-orgs-sub").textContent =
        `${metrics.active_misuse_incidents || 0} active misuse · ${metrics.open_support_tickets || 0} open tickets`;

      const topUsers = [...allUsers]
        .sort((a, b) => (b.usage?.storage_bytes || 0) - (a.usage?.storage_bytes || 0))
        .slice(0, 5)
        .map(user => ({
          label: `User: ${user.email} (${user.usage?.documents_count || 0} docs)`,
          value: user.usage?.storage_bytes || 0,
        }));
      const topOrgs = (orgTelemetry?.organizations || [])
        .slice()
        .sort((a, b) => (b.telemetry?.storage_bytes || 0) - (a.telemetry?.storage_bytes || 0))
        .slice(0, 5)
        .map(org => ({
          label: `Org: ${org.organization_name} (${org.telemetry?.document_count || 0} docs)`,
          value: org.telemetry?.storage_bytes || 0,
        }));
      const topConsumers = [...topUsers, ...topOrgs]
        .sort((a, b) => b.value - a.value)
        .slice(0, 7);
      document.getElementById("chart-storage").innerHTML = svgBars(topConsumers, formatBytes, "#1a73e8");

      const palette = ["#1a73e8", "#188038", "#b06000", "#7c3aed", "#d93025", "#0891b2"];
      const providerEntries = Object.entries(ai.by_provider || {})
        .sort((a, b) => b[1] - a[1])
        .map(([name, value], index) => ({ name, value, color: palette[index % palette.length] }));
      const providerTotal = providerEntries.reduce((sum, entry) => sum + entry.value, 0);
      document.getElementById("chart-ai").innerHTML = svgStacked(providerEntries, providerTotal);
      document.getElementById("ai-provider-legend").innerHTML = providerEntries.length
        ? providerEntries.map(entry => `<span><span class="legend-dot" style="background:${entry.color}"></span>${escapeHtml(entry.name)}: ${entry.value.toLocaleString()}</span>`).join("")
        : "";
      const purposeEntries = Object.entries(ai.by_purpose || {})
        .sort((a, b) => b[1] - a[1])
        .map(([name, value], index) => ({ name, value, color: palette[(index + 2) % palette.length] }));
      const purposeTotal = purposeEntries.reduce((sum, entry) => sum + entry.value, 0);
      document.getElementById("chart-ai-purpose").innerHTML = svgStacked(purposeEntries, purposeTotal);
      document.getElementById("ai-purpose-legend").innerHTML = purposeEntries.length
        ? purposeEntries.map(entry => `<span><span class="legend-dot" style="background:${entry.color}"></span>${escapeHtml(entry.name)}: ${entry.value.toLocaleString()}</span>`).join("")
        : "";

      const actionEntries = Object.entries(security.by_action || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([name, value]) => ({ label: name, value }));
      document.getElementById("chart-security").innerHTML = svgBars(actionEntries, value => String(value), "#188038");

      document.getElementById("telemetry-last-updated").textContent = `Last updated: ${new Date().toLocaleTimeString()}`;
    }

    function renderUsers() {
      const search = (document.getElementById("user-search").value || "").trim().toLowerCase();
      const role = document.getElementById("user-filter-role").value;
      const status = document.getElementById("user-filter-status").value;
      const health = document.getElementById("user-filter-quota").value;

      const filtered = allUsers.filter(user => {
        const haystack = `${user.name} ${user.email} ${user.id}`.toLowerCase();
        if (search && !haystack.includes(search)) return false;
        if (role === "admin" && !user.is_admin) return false;
        if (role === "member" && user.is_admin) return false;
        if (status !== "all" && (user.status || "active") !== status) return false;
        const pct = maxQuotaPct(user);
        if (health === "near" && pct <= 80) return false;
        if (health === "exceeded" && pct < 100) return false;
        return true;
      });

      document.getElementById("user-count").textContent =
        `${filtered.length} of ${allUsers.length} accounts`;
      const tbody = document.getElementById("users-tbody");
      if (!filtered.length) {
        tbody.innerHTML = `<tr><td colspan="7" class="empty-state">No accounts match these filters.</td></tr>`;
        return;
      }
      tbody.innerHTML = filtered.map(user => {
        const usage = user.usage || {};
        const quotas = user.quotas || {};
        const pct = maxQuotaPct(user);
        const statusValue = user.status || "active";
        const statusBadge = statusValue === "active"
          ? '<span class="badge badge-success">Active</span>'
          : statusValue === "suspended"
            ? '<span class="badge badge-danger">Suspended</span>'
            : '<span class="badge" style="background:#fff3cd;color:#8a5300;border:1px solid #ffe08a;">Quarantined</span>';
        return `<tr>
          <td><div style="font-weight:600;">${escapeHtml(user.name)}</div><div style="font-size:0.76rem;color:var(--text-secondary);">${escapeHtml(user.email)}</div><div style="font-size:0.7rem;color:var(--text-secondary);">${escapeHtml(user.id)}</div></td>
          <td>${user.is_admin ? '<span class="badge badge-primary">Admin</span>' : "Member"}</td>
          <td>${statusBadge}</td>
          <td><span class="badge ${pct >= 100 ? "badge-danger" : pct >= 80 ? "badge" : "badge-success"}" style="${pct >= 80 && pct < 100 ? "background:#fff3cd;color:#8a5300;border:1px solid #ffe08a;" : ""}">${pct}%</span>
            <div class="quota-bar" style="margin-top:6px;"><div class="quota-fill ${quotaClass(pct)}" style="width:${pct}%"></div></div></td>
          <td>${quotaMini("Docs", usage.documents_count || 0, quotas.max_documents || 0, value => String(value))}
            ${quotaMini("Storage", usage.storage_bytes || 0, quotas.max_storage_bytes || 0, formatBytes)}
            ${quotaMini("AI req", usage.ai_requests || 0, quotas.max_ai_requests || 0, value => String(value))}
            ${quotaMini("AI tokens", usage.ai_tokens || 0, quotas.max_ai_tokens || 0, value => Number(value).toLocaleString())}</td>
          <td style="white-space:nowrap;font-size:0.8rem;color:var(--text-secondary);">${formatDate(user.created_at)}</td>
          <td><div class="table-actions">
            <button type="button" class="secondary edit-user-btn" data-id="${escapeHtml(user.id)}" style="padding:4px 8px;font-size:0.76rem;">Edit Quotas &amp; Role</button>
            <button type="button" class="secondary toggle-status-btn" data-id="${escapeHtml(user.id)}" data-status="${statusValue === "active" ? "suspended" : "active"}" style="padding:4px 8px;font-size:0.76rem;">${statusValue === "active" ? "Suspend" : "Activate"}</button>
            <button type="button" class="link-btn audit-user-btn" data-email="${escapeHtml(user.email)}">View Audit</button>
          </div></td>
        </tr>`;
      }).join("");
    }

    async function loadTelemetry() {
      if (!currentUser || !currentUser.is_admin) return;
      try {
        const [metrics, usage] = await Promise.all([
          api("/api/admin/metrics"),
          api("/api/admin/usage/telemetry"),
        ]);
        orgTelemetry = usage;
        renderTelemetry(metrics);
      } catch (err) {
        showStatus("Could not load telemetry: " + err.message, true);
      }
    }

    async function loadAccounts() {
      if (!currentUser || !currentUser.is_admin) return;
      try {
        const [metrics, usersRes, workspacesRes, usage] = await Promise.all([
          api("/api/admin/metrics"),
          api("/api/admin/users"),
          api("/api/workspaces"),
          api("/api/admin/usage/telemetry"),
        ]);
        allUsers = usersRes.users || [];
        allWorkspaces = workspacesRes.workspaces || [];
        orgTelemetry = usage;
        renderTelemetry(metrics);
        renderUsers();
        renderWorkspaces();
      } catch (err) {
        showStatus("Could not load organization accounts: " + err.message, true);
      }
    }

    function renderWorkspaces() {
      const tbody = document.getElementById("workspaces-tbody");
      const select = document.getElementById("workspace-member-workspace");
      if (!allWorkspaces.length) {
        tbody.innerHTML = `<tr><td colspan="6" class="empty-state">No workspaces yet.</td></tr>`;
      } else {
        const ownerName = id => allUsers.find(user => user.id === id)?.email || id;
        tbody.innerHTML = allWorkspaces.map(workspace => `<tr>
          <td><strong>${escapeHtml(workspace.name)}</strong><div style="font-size:0.72rem;color:var(--text-secondary);">${escapeHtml(workspace.id)}</div></td>
          <td style="font-size:0.8rem;">${escapeHtml(ownerName(workspace.owner_id))}</td>
          <td>${workspace.member_count ?? (workspace.members || []).length}</td>
          <td>${workspace.document_count || 0}</td>
          <td style="font-size:0.8rem;color:var(--text-secondary);">${formatDate(workspace.created_at)}</td>
          <td><button type="button" class="link-btn use-workspace-btn" data-id="${escapeHtml(workspace.id)}">Select for member form</button></td>
        </tr>`).join("");
      }
      select.innerHTML = allWorkspaces.map(workspace =>
        `<option value="${escapeHtml(workspace.id)}">${escapeHtml(workspace.name)}</option>`
      ).join("");
    }

    function openUserEdit(user) {
      document.getElementById("user-edit-id").value = user.id;
      document.getElementById("user-edit-email").value = user.email;
      document.getElementById("user-edit-name").value = user.name;
      document.getElementById("user-edit-status").value = user.status || "active";
      document.getElementById("user-edit-is-admin").checked = Boolean(user.is_admin);
      const quotas = user.quotas || {};
      document.getElementById("user-edit-max-docs").value = quotas.max_documents || 0;
      document.getElementById("user-edit-max-storage").value = Math.round((quotas.max_storage_bytes || 0) / 1048576);
      document.getElementById("user-edit-max-ai-requests").value = quotas.max_ai_requests || 0;
      document.getElementById("user-edit-max-ai-tokens").value = quotas.max_ai_tokens || 0;
      document.getElementById("user-edit-status-msg").textContent = "";
      const editModal = document.getElementById("user-edit-modal");
      editModal.classList.remove("hidden");
      editModal.style.display = "flex";
    }

    document.getElementById("user-edit-cancel")?.addEventListener("click", () => {
      const editModal = document.getElementById("user-edit-modal");
      editModal.style.display = "none";
      editModal.classList.add("hidden");
    });
    document.getElementById("provision-cancel")?.addEventListener("click", () => {
      const provisionModal = document.getElementById("user-provision-modal");
      provisionModal.style.display = "none";
      provisionModal.classList.add("hidden");
    });
    document.getElementById("provision-user-btn")?.addEventListener("click", () => {
      document.getElementById("provision-user-form").reset();
      document.getElementById("provision-max-docs").value = 100;
      document.getElementById("provision-max-storage").value = 256;
      document.getElementById("provision-max-ai-requests").value = 1000;
      document.getElementById("provision-max-ai-tokens").value = 2000000;
      document.getElementById("provision-status-msg").textContent = "";
      const provisionModal = document.getElementById("user-provision-modal");
      provisionModal.classList.remove("hidden");
      provisionModal.style.display = "flex";
    });

    document.getElementById("users-tbody")?.addEventListener("click", async (event) => {
      const editButton = event.target.closest(".edit-user-btn");
      if (editButton) {
        const user = allUsers.find(item => item.id === editButton.dataset.id);
        if (user) openUserEdit(user);
        return;
      }
      const auditButton = event.target.closest(".audit-user-btn");
      if (auditButton) {
        document.querySelectorAll(".nav-tab").forEach(tab => {
          tab.classList.toggle("active", tab.dataset.tab === "audit");
        });
        document.querySelectorAll(".tab-pane").forEach(pane => pane.classList.add("hidden"));
        document.getElementById("tab-audit")?.classList.remove("hidden");
        const search = document.getElementById("audit-filter-search");
        if (search) search.value = auditButton.dataset.email || "";
        loadAudit();
        return;
      }
      const toggleButton = event.target.closest(".toggle-status-btn");
      if (!toggleButton) return;
      const nextStatus = toggleButton.dataset.status;
      try {
        await api(`/api/admin/users/${encodeURIComponent(toggleButton.dataset.id)}`, {
          method: "PUT",
          body: JSON.stringify({ status: nextStatus }),
        });
        showStatus(`Account ${nextStatus === "active" ? "activated" : "suspended"}; live sessions were revoked.`);
        loadAccounts();
      } catch (err) {
        showStatus("Failed to update account: " + err.message, true);
      }
    });

    document.getElementById("user-edit-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const id = document.getElementById("user-edit-id").value;
      const msg = document.getElementById("user-edit-status-msg");
      msg.textContent = "Saving...";
      try {
        await api(`/api/admin/users/${encodeURIComponent(id)}`, {
          method: "PUT",
          body: JSON.stringify({
            name: document.getElementById("user-edit-name").value.trim(),
            status: document.getElementById("user-edit-status").value,
            is_admin: document.getElementById("user-edit-is-admin").checked,
            quotas: {
              max_documents: parseInt(document.getElementById("user-edit-max-docs").value, 10) || 0,
              max_storage_bytes: (parseInt(document.getElementById("user-edit-max-storage").value, 10) || 0) * 1048576,
              max_ai_requests: parseInt(document.getElementById("user-edit-max-ai-requests").value, 10) || 0,
              max_ai_tokens: parseInt(document.getElementById("user-edit-max-ai-tokens").value, 10) || 0,
            },
          }),
        });
        document.getElementById("user-edit-modal").classList.add("hidden");
        showStatus("Account and quotas updated.");
        loadAccounts();
      } catch (err) {
        msg.textContent = "Save failed: " + err.message;
      }
    });

    document.getElementById("provision-user-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const msg = document.getElementById("provision-status-msg");
      msg.textContent = "Provisioning...";
      try {
        const res = await api("/api/admin/users", {
          method: "POST",
          body: JSON.stringify({
            email: document.getElementById("provision-email").value.trim(),
            name: document.getElementById("provision-name").value.trim(),
            password: document.getElementById("provision-password").value,
            status: document.getElementById("provision-status").value,
            is_admin: document.getElementById("provision-is-admin").checked,
            quotas: {
              max_documents: parseInt(document.getElementById("provision-max-docs").value, 10) || 0,
              max_storage_bytes: (parseInt(document.getElementById("provision-max-storage").value, 10) || 0) * 1048576,
              max_ai_requests: parseInt(document.getElementById("provision-max-ai-requests").value, 10) || 0,
              max_ai_tokens: parseInt(document.getElementById("provision-max-ai-tokens").value, 10) || 0,
            },
          }),
        });
        document.getElementById("user-provision-modal").classList.add("hidden");
        showStatus(`Account provisioned: ${res.user.email}`);
        loadAccounts();
      } catch (err) {
        msg.textContent = "Provisioning failed: " + err.message;
      }
    });

    document.getElementById("workspace-create-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const input = document.getElementById("workspace-name");
      const msg = document.getElementById("workspace-status-msg");
      const name = input.value.trim();
      if (!name) return;
      msg.textContent = "Creating workspace...";
      try {
        await api("/api/workspaces", { method: "POST", body: JSON.stringify({ name }) });
        input.value = "";
        msg.textContent = "Workspace created.";
        loadAccounts();
      } catch (err) {
        msg.textContent = "Create failed: " + err.message;
      }
    });

    document.getElementById("workspace-member-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const workspaceId = document.getElementById("workspace-member-workspace").value;
      const email = document.getElementById("workspace-member-email").value.trim();
      const role = document.getElementById("workspace-member-role").value;
      const msg = document.getElementById("workspace-status-msg");
      if (!workspaceId || !email) return;
      msg.textContent = "Adding member...";
      try {
        await api(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`, {
          method: "POST",
          body: JSON.stringify({ email, role }),
        });
        document.getElementById("workspace-member-email").value = "";
        msg.textContent = `${email} added or updated as ${role}.`;
        loadAccounts();
      } catch (err) {
        msg.textContent = "Member update failed: " + err.message;
      }
    });

    document.getElementById("workspaces-tbody")?.addEventListener("click", (event) => {
      const button = event.target.closest(".use-workspace-btn");
      if (!button) return;
      document.getElementById("workspace-member-workspace").value = button.dataset.id;
      document.getElementById("workspace-member-email").focus();
    });

    ["user-search", "user-filter-role", "user-filter-status", "user-filter-quota"].forEach(id => {
      document.getElementById(id)?.addEventListener("input", renderUsers);
      document.getElementById(id)?.addEventListener("change", renderUsers);
    });

    document.getElementById("telemetry-refresh-btn")?.addEventListener("click", loadTelemetry);
    document.getElementById("telemetry-auto-refresh")?.addEventListener("change", (event) => {
      if (telemetryTimer) {
        clearInterval(telemetryTimer);
        telemetryTimer = null;
      }
      if (event.target.checked) {
        telemetryTimer = setInterval(loadTelemetry, 15000);
      }
    });

    // Audit Trail

    async function loadAudit() {
      try {
        const action = document.getElementById("audit-filter-action")?.value.trim() || "";
        const country = document.getElementById("audit-filter-country")?.value.trim() || "";
        const actor = document.getElementById("audit-filter-actor")?.value.trim() || "";
        const search = document.getElementById("audit-filter-search")?.value.trim() || "";

        let qs = "?limit=100";
        if (action) qs += "&action=" + encodeURIComponent(action);
        if (country) qs += "&country=" + encodeURIComponent(country);
        if (actor) qs += "&actor=" + encodeURIComponent(actor);
        if (search) qs += "&search=" + encodeURIComponent(search);

        const res = await api("/api/admin/audit" + qs);
        const tbody = document.getElementById("audit-tbody");
        if (!res.audit || !res.audit.length) {
          tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-secondary);padding:24px;">No matching audit events found.</td></tr>`;
          return;
        }
        tbody.innerHTML = (res.audit || []).map(a => {
          let badgeClass = "badge-primary";
          if (a.action.includes("blocked") || a.action.includes("denied")) badgeClass = "badge-danger";
          else if (a.action.includes("login") || a.action.includes("create")) badgeClass = "badge-success";
          const ipStr = a.ip_address || "127.0.0.1";
          return `<tr>
            <td style="white-space:nowrap;font-size:0.8rem;color:var(--text-secondary);">${formatDate(a.timestamp)}</td>
            <td><strong>${escapeHtml(a.actor_email)}</strong></td>
            <td><span class="badge ${badgeClass}">${escapeHtml(a.action)}</span></td>
            <td><code>${escapeHtml(a.target_type)}:${escapeHtml(a.target_id)}</code></td>
            <td>${escapeHtml(a.details)}</td>
            <td style="white-space:nowrap;font-size:0.82rem;"><code>${escapeHtml(ipStr)}</code></td>
          </tr>`;
        }).join("");
      } catch (err) {
        showStatus("Could not load audit trail: " + err.message, true);
      }
    }

    document.getElementById("refresh-audit-btn")?.addEventListener("click", () => {
      loadAudit();
      loadSecurityConfig();
    });

    document.getElementById("audit-apply-filters-btn")?.addEventListener("click", () => {
      loadAudit();
    });

    document.getElementById("audit-reset-filters-btn")?.addEventListener("click", () => {
      if (document.getElementById("audit-filter-action")) document.getElementById("audit-filter-action").value = "";
      if (document.getElementById("audit-filter-actor")) document.getElementById("audit-filter-actor").value = "";
      if (document.getElementById("audit-filter-country")) document.getElementById("audit-filter-country").value = "";
      if (document.getElementById("audit-filter-search")) document.getElementById("audit-filter-search").value = "";
      loadAudit();
    });

    document.getElementById("audit-export-csv-btn")?.addEventListener("click", () => {
      const action = document.getElementById("audit-filter-action")?.value.trim() || "";
      const country = document.getElementById("audit-filter-country")?.value.trim() || "";
      const search = document.getElementById("audit-filter-search")?.value.trim() || "";
      let qs = "";
      if (action) qs += (qs ? "&" : "?") + "action=" + encodeURIComponent(action);
      if (country) qs += (qs ? "&" : "?") + "country=" + encodeURIComponent(country);
      if (search) qs += (qs ? "&" : "?") + "search=" + encodeURIComponent(search);
      window.location.href = "/api/admin/audit/export" + qs;
    });

    // Organization Security Configuration
    async function loadSecurityConfig() {
      if (!currentUser || !currentUser.is_admin) return;
      try {
        const cfg = await api("/api/admin/security/config");
        document.getElementById("sec-geofence-enabled").checked = Boolean(cfg.geofence_enabled);
        document.getElementById("sec-allowed-countries").value = (cfg.default_allowed_countries || []).join(", ");
        document.getElementById("sec-block-proxies").checked = Boolean(cfg.block_all_proxies);
        document.getElementById("sec-allowed-domains").value = (cfg.allowed_domains || []).join(", ");
        document.getElementById("sec-enforce-domain").checked = Boolean(cfg.enforce_strict_domain);
        document.getElementById("sec-trusted-cidrs").value = (cfg.trusted_cidrs || []).join(", ");
      } catch (err) {
        console.error("Could not load security config", err);
      }
    }

    document.getElementById("security-config-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = document.getElementById("sec-status-msg");
      msg.textContent = "Saving...";
      try {
        const allowed_countries = document.getElementById("sec-allowed-countries").value
          .split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
        const allowed_domains = document.getElementById("sec-allowed-domains").value
          .split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
        const trusted_cidrs = document.getElementById("sec-trusted-cidrs").value
          .split(",").map(s => s.trim()).filter(Boolean);

        await api("/api/admin/security/config", {
          method: "PUT",
          body: JSON.stringify({
            geofence_enabled: document.getElementById("sec-geofence-enabled").checked,
            default_allowed_countries: allowed_countries,
            block_all_proxies: document.getElementById("sec-block-proxies").checked,
            allowed_domains: allowed_domains,
            enforce_strict_domain: document.getElementById("sec-enforce-domain").checked,
            trusted_cidrs: trusted_cidrs,
          }),
        });
        msg.textContent = "Security policies updated!";
        loadAudit();
      } catch (err) {
        msg.textContent = "Failed: " + err.message;
      }
    });

    // Organization Collaboration Configuration
    async function loadCollabConfig() {
      if (!currentUser || !currentUser.is_admin) return;
      try {
        const cfg = await api("/api/admin/collab/config");
        document.getElementById("collab-default-role").value = cfg.default_public_role || "restricted";
        document.getElementById("collab-max-import").value = cfg.max_import_size_mb || 50;
        document.getElementById("collab-retention").value = cfg.retention_days || 0;
        document.getElementById("collab-watermark").value = cfg.default_watermark || "";
        document.getElementById("collab-allow-public").checked = cfg.allow_public_links !== false;
      } catch (err) {
        console.error("Could not load collab config", err);
      }
    }

    document.getElementById("collab-config-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = document.getElementById("collab-status-msg");
      msg.textContent = "Saving...";
      try {
        await api("/api/admin/collab/config", {
          method: "PUT",
          body: JSON.stringify({
            default_public_role: document.getElementById("collab-default-role").value,
            max_import_size_mb: parseInt(document.getElementById("collab-max-import").value, 10) || 50,
            retention_days: parseInt(document.getElementById("collab-retention").value, 10) || 0,
            default_watermark: document.getElementById("collab-watermark").value.trim(),
            allow_public_links: document.getElementById("collab-allow-public").checked,
          }),
        });
        msg.textContent = "Collaboration policies updated!";
      } catch (err) {
        msg.textContent = "Failed: " + err.message;
      }
    });

    // Email Dispatch
    async function loadEmail() {
      try {
        const cfg = await api("/api/admin/email/config");
        document.getElementById("smtp-host").value = cfg.smtp_host || "";
        document.getElementById("smtp-port").value = cfg.smtp_port || 587;
        document.getElementById("smtp-user").value = cfg.smtp_user || "";
        document.getElementById("from-name").value = cfg.from_name || "Ugadocs Notifications";
        document.getElementById("from-email").value = cfg.from_email || "notifications@ugadocs.ug";
        document.getElementById("smtp-enabled").checked = Boolean(cfg.enabled);

        const logs = await api("/api/admin/emails?limit=50");
        const tbody = document.getElementById("emails-tbody");
        tbody.innerHTML = (logs.emails || []).map(e => {
          return `<tr>
            <td style="white-space:nowrap;">${formatDate(e.dispatched_at)}</td>
            <td><strong>${e.recipient}</strong></td>
            <td>${e.subject}</td>
            <td><span class="badge ${e.status === 'delivered' ? 'badge-success' : 'badge-primary'}">${e.status}</span></td>
          </tr>`;
        }).join("");
      } catch (err) {
        showStatus("Could not load email configuration: " + err.message, true);
      }
    }

    document.getElementById("email-config-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/admin/email/config", {
          method: "PUT",
          body: JSON.stringify({
            smtp_host: document.getElementById("smtp-host").value.trim(),
            smtp_port: parseInt(document.getElementById("smtp-port").value, 10),
            smtp_user: document.getElementById("smtp-user").value.trim(),
            smtp_pass: document.getElementById("smtp-pass").value,
            from_name: document.getElementById("from-name").value.trim(),
            from_email: document.getElementById("from-email").value.trim(),
            enabled: document.getElementById("smtp-enabled").checked,
          }),
        });
        showStatus("Email configuration saved.");
        loadEmail();
      } catch (err) {
        showStatus("Failed to save email settings: " + err.message, true);
      }
    });

    document.getElementById("test-email-btn").addEventListener("click", async () => {
      const out = document.getElementById("test-email-output");
      out.textContent = "Dispatching test notification...";
      try {
        const res = await api("/api/admin/emails/test", { method: "POST", body: "{}" });
        out.textContent = `Dispatched successfully (status: ${res.status})`;
        loadEmail();
      } catch (err) {
        out.textContent = "Dispatch failed: " + err.message;
      }
    });

    // Email Groups & Share Modal
    let userEmailGroups = [];

    async function fetchUserEmailGroups() {
      try {
        const res = await api("/api/email-groups");
        userEmailGroups = res.groups || [];
        populateShareModalGroups();
      } catch {
        userEmailGroups = [];
      }
    }

    function populateShareModalGroups() {
      const select = document.getElementById("share-group-select");
      if (!select) return;
      select.innerHTML = '<option value="">-- Choose Email Group (Optional) --</option>' +
        userEmailGroups.map(g => `<option value="${g.id}">${g.name} (${g.emails.length} emails)</option>`).join("");
      document.getElementById("share-group-members-container").classList.add("hidden");
      document.getElementById("share-group-checkboxes").innerHTML = "";
    }

    document.getElementById("share-group-select").addEventListener("change", (e) => {
      const grpId = e.target.value;
      const grp = userEmailGroups.find(g => g.id === grpId);
      const container = document.getElementById("share-group-members-container");
      const host = document.getElementById("share-group-checkboxes");
      if (!grp || !grp.emails.length) {
        container.classList.add("hidden");
        host.innerHTML = "";
        return;
      }
      container.classList.remove("hidden");
      host.innerHTML = grp.emails.map(em => `
        <label style="display:flex;align-items:center;gap:4px;font-size:0.8rem;background:var(--surface);padding:3px 8px;border-radius:12px;border:1px solid var(--border);cursor:pointer;">
          <input type="checkbox" class="share-group-email-cb" value="${em}" checked style="margin:0;" />
          <span>${em}</span>
        </label>
      `).join("");
    });

    document.getElementById("share-group-select-all").addEventListener("click", () => {
      const cbs = document.querySelectorAll(".share-group-email-cb");
      const anyUnchecked = Array.from(cbs).some(cb => !cb.checked);
      cbs.forEach(cb => cb.checked = anyUnchecked);
    });

    async function openShareModal(docId) {
      activeShareDocId = docId;
      const docWrap = documents.find(d => d.document.id === docId);
      if (!docWrap) return;
      const doc = docWrap.document;

      document.getElementById("share-modal-title").textContent = `Share "${doc.name}"`;
      const snapshotUrl = `/api/rooms/${doc.room_id}/snapshot`;
      const url = `${window.location.origin}/editor.html?room=${encodeURIComponent(doc.room_id)}&document=${encodeURIComponent(snapshotUrl)}&name=${encodeURIComponent(doc.name || "Document")}`;
      document.getElementById("share-link-url").value = url;
      document.getElementById("share-link-access").value = doc.public_role || "restricted";
      document.getElementById("share-invite-feedback").classList.add("hidden");

      const sec = doc.security || {};
      document.getElementById("share-sec-domains").value = (sec.allowed_domains || []).join(", ");
      document.getElementById("share-sec-country").value = (sec.allowed_countries || []).join(", ");
      document.getElementById("share-sec-block-proxies").checked = Boolean(sec.block_proxies);
      document.getElementById("share-sec-watermark").value = sec.watermark || "";
      document.getElementById("share-sec-restrict-resharing").checked = Boolean(sec.restrict_resharing);
      document.getElementById("share-sec-notify-download").checked = sec.notify_on_download !== false;
      document.getElementById("share-sec-notify-copy").checked = sec.notify_on_copy !== false;
      document.getElementById("share-sec-notify-share").checked = sec.notify_on_share !== false;

      document.getElementById("share-modal").style.display = "flex";

      fetchUserEmailGroups();
      loadInvitesList(docId);
    }

    async function loadInvitesList(docId) {
      const host = document.getElementById("share-members-list");
      try {
        const res = await api(`/api/documents/${encodeURIComponent(docId)}/invites`);
        const invites = res.invites || [];
        if (!invites.length) {
          host.innerHTML = `<span style="color:var(--text-secondary);font-size:0.82rem;">No pending or accepted email invites yet.</span>`;
          return;
        }
        host.innerHTML = invites.map(inv => {
          const invUrl = `${window.location.origin}/invite.html?token=${encodeURIComponent(inv.token)}`;
          return `<div style="display:flex;align-items:center;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border);">
            <div>
              <span style="font-weight:600;">${inv.email}</span>
              <span class="badge badge-primary" style="margin-left:6px;">${inv.role}</span>
              <span style="font-size:0.75rem;color:var(--text-secondary);margin-left:6px;">(${inv.status})</span>
            </div>
            <div class="row">
              <button type="button" class="secondary" style="padding:3px 8px;font-size:0.75rem;" onclick="navigator.clipboard.writeText('${invUrl}')">Copy Invite Link</button>
            </div>
          </div>`;
        }).join("");
      } catch {
        host.innerHTML = `<span style="color:var(--text-secondary);font-size:0.82rem;">Only document owners can inspect invite history.</span>`;
      }
    }

    document.getElementById("share-modal-close").addEventListener("click", () => {
      document.getElementById("share-modal").style.display = "none";
    });

    document.getElementById("share-copy-link-btn").addEventListener("click", () => {
      const inp = document.getElementById("share-link-url");
      inp.select();
      navigator.clipboard.writeText(inp.value);
      showStatus("Collaboration link copied to clipboard!");
    });

    document.getElementById("share-save-access-btn").addEventListener("click", async () => {
      if (!activeShareDocId) return;
      try {
        const access = document.getElementById("share-link-access").value;
        await api(`/api/documents/${encodeURIComponent(activeShareDocId)}/acl`, {
          method: "POST",
          body: JSON.stringify({ link_access: access }),
        });
        showStatus("Document link access updated.");
        loadDocuments();
      } catch (err) {
        showStatus("Failed to update access: " + err.message, true);
      }
    });

    document.getElementById("share-save-security-btn").addEventListener("click", async () => {
      if (!activeShareDocId) return;
      try {
        const allowed_domains = document.getElementById("share-sec-domains").value
          .split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
        const allowed_countries = document.getElementById("share-sec-country").value
          .split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
        const block_proxies = document.getElementById("share-sec-block-proxies").checked;
        const watermark = document.getElementById("share-sec-watermark").value.trim() || null;
        const restrict_resharing = document.getElementById("share-sec-restrict-resharing").checked;
        const notify_on_download = document.getElementById("share-sec-notify-download").checked;
        const notify_on_copy = document.getElementById("share-sec-notify-copy").checked;
        const notify_on_share = document.getElementById("share-sec-notify-share").checked;

        await api(`/api/documents/${encodeURIComponent(activeShareDocId)}/security`, {
          method: "PUT",
          body: JSON.stringify({
            allowed_domains,
            allowed_countries,
            block_proxies,
            watermark,
            restrict_resharing,
            notify_on_download,
            notify_on_copy,
            notify_on_share,
          }),
        });
        showStatus("Document perimeter security policy updated!");
        loadDocuments();
      } catch (err) {
        showStatus("Failed to update security: " + err.message, true);
      }
    });

    document.getElementById("share-invite-btn").addEventListener("click", async () => {
      if (!activeShareDocId) return;
      const role = document.getElementById("share-target-role").value;
      const singleTarget = document.getElementById("share-target-email").value.trim();
      const groupSelect = document.getElementById("share-group-select").value;
      const checkedEmails = Array.from(document.querySelectorAll(".share-group-email-cb:checked")).map(cb => cb.value);

      let payload = { role };
      if (groupSelect && checkedEmails.length > 0) {
        payload.selected_emails = checkedEmails;
      } else if (singleTarget) {
        payload.email = singleTarget;
      } else {
        showStatus("Please enter an email, local network IP, or select members from an email group.", true);
        return;
      }

      payload.restrict_resharing = document.getElementById("share-sec-restrict-resharing").checked;
      payload.notify_on_download = document.getElementById("share-sec-notify-download").checked;
      payload.notify_on_copy = document.getElementById("share-sec-notify-copy").checked;
      payload.notify_on_share = document.getElementById("share-sec-notify-share").checked;

      try {
        const res = await api(`/api/documents/${encodeURIComponent(activeShareDocId)}/invites`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        const count = res.count || 1;
        const fb = document.getElementById("share-invite-feedback");
        if (res.is_local_lan) {
          fb.textContent = `Generated local LAN invitation for ${res.target || singleTarget} as ${role}! Link: ${window.location.origin}${res.invite_url}`;
        } else {
          fb.textContent = `Dispatched ${count} invitation(s) as ${role}! Latest link: ${window.location.origin}${res.invite_url}`;
        }
        fb.classList.remove("hidden");
        document.getElementById("share-target-email").value = "";
        loadInvitesList(activeShareDocId);
      } catch (err) {
        showStatus("Failed to send invite: " + err.message, true);
      }
    });

    // Email Groups Management
    async function loadGroups() {
      try {
        const res = await api("/api/email-groups");
        userEmailGroups = res.groups || [];
        const tbody = document.getElementById("groups-tbody");
        if (!userEmailGroups.length) {
          tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-secondary);padding:24px;">No email groups created yet. Use the form above to create your first distribution list.</td></tr>`;
          return;
        }
        tbody.innerHTML = userEmailGroups.map(g => {
          const pills = g.emails.map(e => `<span class="badge" style="background:#e8eaed;color:#202124;font-family:monospace;font-size:0.75rem;">${e}</span>`).join(" ");
          return `<tr>
            <td style="font-weight:600;">${g.name}</td>
            <td style="color:var(--text-secondary);font-size:0.85rem;">${g.description || "-"}</td>
            <td><div style="display:flex;flex-wrap:wrap;gap:4px;max-width:350px;">${pills || "<em>No members</em>"}</div></td>
            <td style="font-size:0.8rem;color:var(--text-secondary);">${formatDate(g.created_at)}</td>
            <td>
              <button type="button" class="secondary delete-group-btn" data-id="${g.id}" style="padding:4px 8px;font-size:0.78rem;color:var(--danger);border-color:var(--danger);">Delete</button>
            </td>
          </tr>`;
        }).join("");

        document.querySelectorAll(".delete-group-btn").forEach(b => {
          b.addEventListener("click", async () => {
            if (!confirm("Are you sure you want to delete this email group?")) return;
            try {
              await api(`/api/email-groups/${encodeURIComponent(b.dataset.id)}`, { method: "DELETE" });
              showStatus("Email group deleted.");
              loadGroups();
            } catch (err) {
              showStatus("Failed to delete group: " + err.message, true);
            }
          });
        });
      } catch (err) {
        showStatus("Failed to load email groups: " + err.message, true);
      }
    }

    document.getElementById("create-group-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("group-name-input").value.trim();
      const description = document.getElementById("group-desc-input").value.trim();
      const rawEmails = document.getElementById("group-emails-input").value;
      const emails = rawEmails.split(/[\r\n,;]+/).map(s => s.trim().toLowerCase()).filter(s => s && s.includes("@"));

      if (!name) return;
      try {
        await api("/api/email-groups", {
          method: "POST",
          body: JSON.stringify({ name, description, emails }),
        });
        document.getElementById("group-name-input").value = "";
        document.getElementById("group-desc-input").value = "";
        document.getElementById("group-emails-input").value = "";
        showStatus(`Email group "${name}" created with ${emails.length} member(s)!`);
        loadGroups();
      } catch (err) {
        showStatus("Failed to create email group: " + err.message, true);
      }
    });

    document.getElementById("refresh-groups-btn").addEventListener("click", () => loadGroups());

    // Create & Import Documents
    document.getElementById("create-doc-btn").addEventListener("click", async () => {
      const title = document.getElementById("new-doc-title").value.trim() || "Untitled Document";
      try {
        const res = await api("/api/documents", {
          method: "POST",
          body: JSON.stringify({ title }),
        });
        document.getElementById("new-doc-title").value = "";
        showStatus("Document created successfully.");
        loadDocuments();
        const snapUrl = `/api/rooms/${res.document.room_id}/snapshot`;
        window.open(`/editor.html?room=${res.document.room_id}&document=${encodeURIComponent(snapUrl)}&name=${encodeURIComponent(res.document.name || "Document")}`, "_blank");
      } catch (err) {
        showStatus("Failed to create document: " + err.message, true);
      }
    });

    const importBtn = document.getElementById("import-doc-btn");
    const importInput = document.getElementById("import-doc-input");
    importBtn.addEventListener("click", () => importInput.click());

    importInput.addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;

      showStatus(`Importing ${file.name}...`);
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const b64 = btoa(new Uint8Array(reader.result).reduce((acc, byte) => acc + String.fromCharCode(byte), ""));
          const res = await api("/api/documents/import", {
            method: "POST",
            body: JSON.stringify({ title: file.name, file_base64: b64 }),
          });
          showStatus(`Imported ${file.name} successfully! Opening...`);
          loadDocuments();
          window.open(res.editor_url, "_blank");
        } catch (err) {
          showStatus("Failed to import document: " + err.message, true);
        }
      };
      reader.readAsArrayBuffer(file);
    });

    // AI Configuration & Audit
    async function loadAiConfig() {
      try {
        const res = await api("/api/ai/config");
        const cfg = res.config || res;
        document.getElementById("ai-provider").value = cfg.provider || "builtin";
        document.getElementById("ai-model").value = cfg.model || "";
        document.getElementById("ai-edit-mode").value = cfg.default_edit_mode || "suggest";
        document.getElementById("ai-base-url").value = cfg.base_url || "";
      } catch (err) {
        showStatus("Could not load AI configuration: " + err.message, true);
      }
    }

    async function loadAiAudit() {
      if (!currentUser || !currentUser.is_admin) return;
      const tbody = document.getElementById("ai-audit-tbody");
      try {
        const res = await api("/api/admin/ai/audit?limit=100");
        const rows = res.audit || [];
        if (!rows.length) {
          tbody.innerHTML = `<tr><td colspan="8" class="empty-state">No AI requests recorded yet.</td></tr>`;
          return;
        }
        tbody.innerHTML = rows.map(row => {
          const ok = row.status === "ok";
          return `<tr>
            <td style="white-space:nowrap;font-size:0.8rem;color:var(--text-secondary);">${formatDate(row.timestamp)}</td>
            <td><div style="font-weight:600;">${escapeHtml(row.user_name || row.user_email || row.user_id)}</div><div style="font-size:0.72rem;color:var(--text-secondary);">${escapeHtml(row.user_email || "")}</div></td>
            <td>${escapeHtml(row.purpose || "completion")}</td>
            <td>${escapeHtml(row.provider || "")} / ${escapeHtml(row.model || "")}</td>
            <td>${Number(row.prompt_tokens || 0).toLocaleString()}</td>
            <td>${Number(row.completion_tokens || 0).toLocaleString()}</td>
            <td><strong>${Number(row.total_tokens || 0).toLocaleString()}</strong></td>
            <td><span class="badge ${ok ? "badge-success" : "badge-danger"}">${escapeHtml(row.status || "unknown")}</span></td>
          </tr>`;
        }).join("");
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="8" class="empty-state">Could not load AI audit: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    document.getElementById("ai-config-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/ai/config", {
          method: "PUT",
          body: JSON.stringify({
            enabled: true,
            provider: document.getElementById("ai-provider").value,
            model: document.getElementById("ai-model").value.trim(),
            default_edit_mode: document.getElementById("ai-edit-mode").value,
            base_url: document.getElementById("ai-base-url").value.trim(),
            api_key: document.getElementById("ai-api-key").value,
          }),
        });
        showStatus("AI configuration updated successfully.");
      } catch (err) {
        showStatus("Failed to save AI configuration: " + err.message, true);
      }
    });

    document.getElementById("ai-test-btn").addEventListener("click", async () => {
      const out = document.getElementById("ai-test-output");
      out.textContent = "Contacting AI provider...";
      try {
        const res = await api("/api/ai/completions", {
          method: "POST",
          body: JSON.stringify({
            messages: [{ role: "user", content: "Briefly explain enterprise document security in Uganda." }],
            action: "test",
          }),
        });
        const reply = res.content || (res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content);
        const usage = res.usage || {};
        out.textContent = `Response (${res.model || "unknown"}): ${reply || "Success"} · tokens ${usage.total_tokens || 0} (prompt ${usage.prompt_tokens || 0}, completion ${usage.completion_tokens || 0})`;
        loadAiAudit();
      } catch (err) {
        out.textContent = "AI test error: " + err.message;
      }
    });

    document.getElementById("refresh-ai-audit-btn")?.addEventListener("click", loadAiAudit);

    // Universal Document Migration Suite
    document.getElementById("migrate-gdocs-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const url = document.getElementById("gdocs-url").value.trim();
      const title = document.getElementById("gdocs-title").value.trim();
      const auth = document.getElementById("gdocs-auth").value.trim();
      showStatus("Migrating Google Doc into Ugadocs sovereign cloud...");
      try {
        const res = await api("/api/documents/migrate", {
          method: "POST",
          body: JSON.stringify({
            provider: "google_docs",
            source_url: url,
            auth_token: auth || null,
            target_title: title || null,
          }),
        });
        showStatus("Google Doc migrated successfully!");
        loadDocuments();
        if (res.results && res.results[0] && res.results[0].editor_url) {
          window.open(res.results[0].editor_url, "_blank");
        }
      } catch (err) {
        showStatus("Migration failed: " + err.message, true);
      }
    });

    document.getElementById("migrate-url-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const url = document.getElementById("ext-url").value.trim();
      const title = document.getElementById("ext-title").value.trim();
      const auth = document.getElementById("ext-auth").value.trim();
      showStatus("Importing remote document...");
      try {
        const res = await api("/api/documents/migrate", {
          method: "POST",
          body: JSON.stringify({
            provider: "url",
            source_url: url,
            auth_token: auth || null,
            target_title: title || null,
          }),
        });
        showStatus("Remote document imported successfully!");
        loadDocuments();
        if (res.results && res.results[0] && res.results[0].editor_url) {
          window.open(res.results[0].editor_url, "_blank");
        }
      } catch (err) {
        showStatus("Import failed: " + err.message, true);
      }
    });

    document.getElementById("migrate-batch-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fileInput = document.getElementById("batch-files-input");
      const files = Array.from(fileInput.files || []);
      if (!files.length) {
        showStatus("Please select one or more documents to migrate.", true);
        return;
      }
      const prog = document.getElementById("batch-progress");
      prog.textContent = `Reading ${files.length} document(s)...`;

      const filePayloads = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        prog.textContent = `Reading ${i + 1}/${files.length}: ${f.name}...`;
        const buffer = await f.arrayBuffer();
        const b64 = btoa(new Uint8Array(buffer).reduce((acc, byte) => acc + String.fromCharCode(byte), ""));
        filePayloads.push({ filename: f.name, data_base64: b64 });
      }

      prog.textContent = `Uploading and migrating ${filePayloads.length} documents...`;
      try {
        const res = await api("/api/documents/migrate", {
          method: "POST",
          body: JSON.stringify({
            provider: "batch",
            batch_files: filePayloads,
          }),
        });
        prog.textContent = `Successfully migrated ${res.migrated_count} of ${filePayloads.length} documents!`;
        showStatus(`Batch migration complete: ${res.migrated_count} documents added.`);
        loadDocuments();
      } catch (err) {
        prog.textContent = "";
        showStatus("Batch migration failed: " + err.message, true);
      }
    });

    // Storage & Cloud Backups
    async function loadStorage() {
      if (!currentUser || !currentUser.is_admin) return;
      try {
        const cfg = await api("/api/admin/storage/config");
        document.getElementById("storage-driver").value = cfg.driver || "local";
        document.getElementById("storage-primary-dc").value = cfg.primary_datacenter || "NITA-U National Data Centre (Kampala)";
        document.getElementById("storage-s3-endpoint").value = cfg.s3_endpoint || "";
        document.getElementById("storage-s3-bucket").value = cfg.s3_bucket || "";
        document.getElementById("storage-s3-region").value = cfg.s3_region || "";
        document.getElementById("storage-s3-access-key").value = cfg.s3_access_key || "";
        document.getElementById("storage-s3-secret-key").value = "";
        document.getElementById("storage-enforce-domestic").checked = cfg.enforce_domestic_only !== false;
        document.getElementById("storage-dr-enabled").checked = Boolean(cfg.in_country_dr_enabled);
        document.getElementById("storage-dr-dc").value = cfg.dr_datacenter || "NITA-U Jinja Disaster Recovery Site";
        document.getElementById("storage-dr-endpoint").value = cfg.dr_endpoint || "";
        document.getElementById("storage-dr-bucket").value = cfg.dr_bucket || "ugadocs-jinja-dr-vault";
        document.getElementById("storage-dr-access-key").value = cfg.dr_access_key || "";
        document.getElementById("storage-dr-secret-key").value = "";
        document.getElementById("storage-retention-days").value = cfg.backup_retention_days || 30;
        document.getElementById("storage-auto-backup").checked = Boolean(cfg.auto_backup_enabled);
        loadBackups();
      } catch (err) {
        showStatus("Could not load storage config: " + err.message, true);
      }
    }

    async function loadBackups() {
      try {
        const res = await api("/api/admin/storage/backups");
        const tbody = document.getElementById("backups-tbody");
        if (!res.backups || !res.backups.length) {
          tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--text-secondary);padding:24px;">No backups created yet. Click "Create Backup Vault Now" above to generate a snapshot.</td></tr>`;
          return;
        }
        tbody.innerHTML = res.backups.map(b => {
          const drBadge = b.dr_replication && b.dr_replication.startsWith("replicated")
            ? `<span class="badge badge-success">${escapeHtml(b.dr_replication)}</span>`
            : `<span class="badge" style="background:#e8eaed;color:#3c4043;">${escapeHtml(b.dr_replication || "not configured")}</span>`;
          return `<tr>
            <td><code>${escapeHtml(b.id)}</code></td>
            <td><strong>${escapeHtml(b.filename)}</strong><div style="font-size:0.72rem;color:var(--text-secondary);">${b.snapshot_count || 0} snapshots · ${b.journal_count || 0} journals · ${b.version_count || 0} versions</div></td>
            <td>${formatBytes(b.size_bytes)}</td>
            <td style="white-space:nowrap;font-size:0.82rem;color:var(--text-secondary);">${formatDate(b.created_at)}</td>
            <td><span class="badge badge-primary">${escapeHtml(b.destination || "local disk")}</span></td>
            <td>${drBadge}</td>
            <td>${escapeHtml(b.created_by || "")}</td>
            <td>
              <div style="display:flex;gap:6px;align-items:center;">
                <a href="/api/admin/storage/backups/${encodeURIComponent(b.id)}/download" download="${escapeHtml(b.filename)}" style="text-decoration:none;">
                  <button type="button" class="secondary" style="padding:4px 8px;font-size:0.78rem;">Download</button>
                </a>
                <button type="button" class="secondary restore-backup-btn" data-id="${escapeHtml(b.id)}" data-filename="${escapeHtml(b.filename)}" style="padding:4px 8px;font-size:0.78rem;color:#b06000;border-color:#f9ab00;">Restore</button>
              </div>
            </td>
          </tr>`;
        }).join("");
      } catch (err) {
        showStatus("Could not load backups: " + err.message, true);
      }
    }

    document.getElementById("storage-config-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = document.getElementById("storage-status-msg");
      msg.textContent = "Saving storage configuration...";
      try {
        await api("/api/admin/storage/config", {
          method: "PUT",
          body: JSON.stringify({
            driver: document.getElementById("storage-driver").value,
            primary_datacenter: document.getElementById("storage-primary-dc").value.trim() || "NITA-U National Data Centre (Kampala)",
            s3_endpoint: document.getElementById("storage-s3-endpoint").value.trim(),
            s3_bucket: document.getElementById("storage-s3-bucket").value.trim() || "ugadocs-sovereign-vault",
            s3_region: document.getElementById("storage-s3-region").value.trim() || "ug-central-1",
            s3_access_key: document.getElementById("storage-s3-access-key").value.trim(),
            s3_secret_key: document.getElementById("storage-s3-secret-key").value,
            enforce_domestic_only: document.getElementById("storage-enforce-domestic").checked,
            in_country_dr_enabled: document.getElementById("storage-dr-enabled").checked,
            dr_datacenter: document.getElementById("storage-dr-dc").value.trim() || "NITA-U Jinja Disaster Recovery Site",
            dr_endpoint: document.getElementById("storage-dr-endpoint").value.trim(),
            dr_bucket: document.getElementById("storage-dr-bucket").value.trim() || "ugadocs-jinja-dr-vault",
            dr_access_key: document.getElementById("storage-dr-access-key").value.trim(),
            dr_secret_key: document.getElementById("storage-dr-secret-key").value,
            backup_retention_days: parseInt(document.getElementById("storage-retention-days").value, 10) || 30,
            auto_backup_enabled: document.getElementById("storage-auto-backup").checked,
          }),
        });
        msg.textContent = "Storage configuration saved.";
        showStatus("Storage settings saved successfully.");
      } catch (err) {
        msg.textContent = "Save failed: " + err.message;
        showStatus("Failed to save storage settings: " + err.message, true);
      }
    });

    document.getElementById("storage-probe-btn")?.addEventListener("click", async () => {
      const msg = document.getElementById("storage-status-msg");
      msg.textContent = "Probing primary and DR object stores...";
      try {
        const res = await api("/api/admin/storage/probe", { method: "POST" });
        const primary = res.primary?.uri || "not configured";
        const dr = res.dr?.uri || "not configured";
        msg.textContent = `Probe OK. Primary: ${primary}. DR: ${dr}.`;
        showStatus("Storage probe succeeded.");
      } catch (err) {
        msg.textContent = "Probe failed: " + err.message;
        showStatus("Storage probe failed: " + err.message, true);
      }
    });

    document.getElementById("create-backup-btn")?.addEventListener("click", async () => {
      showStatus("Creating sovereign vault backup archive...");
      try {
        const res = await api("/api/admin/storage/backup", { method: "POST" });
        const backup = res.backup || res;
        showStatus(`Backup archive created: ${backup.filename} (${formatBytes(backup.size_bytes)})`);
        loadBackups();
      } catch (err) {
        showStatus("Backup creation failed: " + err.message, true);
      }
    });

    document.getElementById("refresh-backups-btn")?.addEventListener("click", () => {
      loadBackups();
    });

    document.getElementById("backups-tbody")?.addEventListener("click", async (e) => {
      const btn = e.target.closest(".restore-backup-btn");
      if (!btn) return;
      const backupId = btn.dataset.id;
      const filename = btn.dataset.filename || backupId;
      const confirmed = window.confirm(
        "Are you sure you want to restore the vault from " + filename + " (" + backupId + ")?\n\n" +
        "This will restore documents, security policies, and access controls from this backup archive into the current vault."
      );
      if (!confirmed) return;
      showStatus("Restoring system state from backup archive " + backupId + "...");
      try {
        const res = await api("/api/admin/storage/restore", {
          method: "POST",
          body: JSON.stringify({ backup_id: backupId }),
        });
        showStatus("Restore successful! " + (res.message || "State restored from archive."));
        loadAccounts();
        loadDocuments();
        loadAudit();
        loadBackups();
      } catch (err) {
        showStatus("Restore failed: " + err.message, true);
      }
    });

    // In-App Activity & Security Alerts
    async function loadNotifications() {
      try {
        const res = await api("/api/notifications?limit=100");
        const tbody = document.getElementById("notifications-tbody");
        const badge = document.getElementById("notif-badge");
        if (badge) {
          if (res.unread_count > 0) {
            badge.textContent = res.unread_count;
            badge.style.display = "inline-block";
          } else {
            badge.style.display = "none";
          }
        }
        if (!tbody) return;
        const notifs = res.notifications || [];
        if (!notifs.length) {
          tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-secondary);padding:30px;">No alerts or activity logs yet.</td></tr>`;
          return;
        }
        tbody.innerHTML = notifs.map(n => {
          let badgeColor = "#1a73e8";
          if (n.event_type === "share_attempt_blocked" || n.event_type === "vpn_blocked") {
            badgeColor = "#d93025";
          } else if (n.event_type === "shared") {
            badgeColor = "#1a73e8";
          } else if (n.event_type === "login_accessed") {
            badgeColor = "#188038";
          } else if (n.event_type === "downloaded") {
            badgeColor = "#c5221f";
          } else if (n.event_type === "copied") {
            badgeColor = "#b06000";
          }
          const unreadBg = n.read ? "" : "background:rgba(26,115,232,0.06);font-weight:600;";
          return `<tr style="${unreadBg}">
            <td><span class="badge" style="background:${badgeColor};color:#fff;">${escapeHtml(n.title)}</span></td>
            <td><strong>${escapeHtml(n.document_title || "-")}</strong></td>
            <td>${escapeHtml(n.actor_name)} &lt;${escapeHtml(n.actor_email)}&gt;</td>
            <td><code>${escapeHtml(n.ip_address || "Internal")}</code></td>
            <td style="font-size:0.82rem;color:var(--text-secondary);">${formatDate(n.created_at)}</td>
            <td style="font-size:0.86rem;">${escapeHtml(n.message)}</td>
          </tr>`;
        }).join("");
      } catch (err) {
        console.warn("Failed to load notifications:", err);
      }
    }

    document.getElementById("mark-all-read-btn")?.addEventListener("click", async () => {
      try {
        await api("/api/notifications/read-all", { method: "POST" });
        showStatus("All notifications marked as read.");
        loadNotifications();
      } catch (err) {
        showStatus("Failed to mark notifications read: " + err.message, true);
      }
    });

    document.getElementById("refresh-notifs-btn")?.addEventListener("click", loadNotifications);

    async function openDocActivityModal(docId, docName) {
      const modal = document.getElementById("doc-activity-modal");
      const title = document.getElementById("doc-activity-title");
      const sub = document.getElementById("doc-activity-subtitle");
      const tbody = document.getElementById("doc-activity-tbody");
      if (!modal) return;
      title.textContent = "Activity Log: " + docName;
      sub.textContent = "Detailed security & access trail for document " + docId;
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:20px;">Loading activity...</td></tr>`;
      modal.classList.remove("hidden");
      try {
        const res = await api(`/api/documents/${encodeURIComponent(docId)}/activity`);
        const act = res.activity || [];
        if (!act.length) {
          tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-secondary);padding:24px;">No recorded activity yet for this document.</td></tr>`;
          return;
        }
        tbody.innerHTML = act.map(n => {
          let badgeColor = "#1a73e8";
          if (n.event_type === "share_attempt_blocked" || n.event_type === "vpn_blocked") {
            badgeColor = "#d93025";
          } else if (n.event_type === "shared") {
            badgeColor = "#1a73e8";
          } else if (n.event_type === "login_accessed") {
            badgeColor = "#188038";
          } else if (n.event_type === "downloaded") {
            badgeColor = "#c5221f";
          } else if (n.event_type === "copied") {
            badgeColor = "#b06000";
          }
          return `<tr>
            <td><span class="badge" style="background:${badgeColor};color:#fff;">${escapeHtml(n.title)}</span></td>
            <td>${escapeHtml(n.actor_name)} &lt;${escapeHtml(n.actor_email)}&gt;</td>
            <td><code>${escapeHtml(n.ip_address || "Internal")}</code></td>
            <td style="font-size:0.82rem;color:var(--text-secondary);">${formatDate(n.created_at)}</td>
            <td style="font-size:0.86rem;">${escapeHtml(n.message)}</td>
          </tr>`;
        }).join("");
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="5" style="color:var(--danger);padding:20px;">Failed to load activity: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    document.getElementById("doc-activity-close")?.addEventListener("click", () => {
      document.getElementById("doc-activity-modal")?.classList.add("hidden");
    });

    const authErrorBanner = document.getElementById("auth-error-banner");
    function setAuthError(msg, isAlreadyExists = false) {
      if (!authErrorBanner) return;
      if (!msg) {
        authErrorBanner.textContent = "";
        authErrorBanner.style.display = "none";
        return;
      }
      authErrorBanner.style.display = "block";
      if (isAlreadyExists) {
        authErrorBanner.innerHTML = `${escapeHtml(msg)} <a href="javascript:void(0)" id="auth-switch-to-login" style="color:inherit;font-weight:700;text-decoration:underline;margin-left:6px;">Sign in now</a>`;
        document.getElementById("auth-switch-to-login")?.addEventListener("click", () => {
          if (registerMode) document.getElementById("auth-toggle").click();
          setAuthError("");
          document.getElementById("auth-password").focus();
        });
      } else {
        authErrorBanner.textContent = msg;
      }
    }

    // Auth Form
    document.getElementById("auth-toggle").addEventListener("click", () => {
      registerMode = !registerMode;
      document.getElementById("auth-title").textContent = registerMode ? "Create a Ugadocs Account" : "Sign in to Ugadocs";
      document.getElementById("auth-submit").textContent = registerMode ? "Register & Enter" : "Sign In";
      document.getElementById("auth-toggle").textContent = registerMode ? "Existing Account? Sign In" : "Create Account";
      document.getElementById("register-name-wrap").classList.toggle("hidden", !registerMode);
      setAuthError("");
    });

    document.getElementById("auth-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("auth-email").value.trim();
      const password = document.getElementById("auth-password").value;
      const rawName = document.getElementById("auth-name").value.trim();
      const display_name = rawName || email.split("@")[0] || "User";

      setAuthError("");
      try {
        const path = registerMode ? "/api/auth/register" : "/api/auth/login";
        const res = await api(path, {
          method: "POST",
          body: JSON.stringify({ email, password, display_name }),
        });
        currentUser = res.user;
        showStatus("Signed in as " + currentUser.email);
        renderApp();
      } catch (err) {
        const isExists = err.message.toLowerCase().includes("already exists");
        setAuthError(err.message, isExists);
        showStatus(err.message, true);
      }
    });

    document.getElementById("logout-btn").addEventListener("click", async () => {
      try {
        await api("/api/auth/logout", { method: "POST" });
        currentUser = null;
        renderAuth();
      } catch {}
    });

    // Organizations, Quotas, Misuse & Support Desk
    let organizationsList = [];
    let currentEditingOrgId = null;
    let currentResolvingTicketId = null;
    let currentMisuseIncidentId = null;

    async function loadOrganizations() {
      try {
        const orgsRes = await api("/api/organizations");
        organizationsList = orgsRes.organizations || [];
        renderOrganizations(organizationsList);

        const orgSelect = document.getElementById("support-ticket-org-select");
        if (orgSelect) {
          orgSelect.innerHTML = organizationsList.map(item => {
            const org = item.organization || item;
            return `<option value="${escapeHtml(org.id)}">${escapeHtml(org.name)} (${escapeHtml(org.domain)})</option>`;
          }).join("");
        }

        if (currentUser && currentUser.is_admin) {
          const misuseCard = document.getElementById("misuse-incidents-card");
          if (misuseCard) misuseCard.classList.remove("hidden");
          const misuseRes = await api("/api/admin/misuse/incidents");
          renderMisuseIncidents(misuseRes.incidents || []);
          loadOrganizationsTelemetrySummary();
        } else {
          const misuseCard = document.getElementById("misuse-incidents-card");
          if (misuseCard) misuseCard.classList.add("hidden");
        }

        const ticketsRes = await api("/api/organizations/support/all");
        renderSupportTickets(ticketsRes.tickets || []);
      } catch (err) {
        showStatus("Could not load organization data: " + err.message, true);
      }
    }

    async function loadOrganizationsTelemetrySummary() {
      try {
        const summary = await api("/api/admin/usage/telemetry");
        const totals = summary.totals || {};
        const host = document.getElementById("orgs-telemetry-summary");
        if (!host) return;
        const formatBytes = (bytes) => {
          if (!bytes) return "0 MB";
          const gb = bytes / (1024 * 1024 * 1024);
          if (gb >= 1) return gb.toFixed(2) + " GB";
          return (bytes / (1024 * 1024)).toFixed(1) + " MB";
        };
        host.innerHTML = `
          <div class="card" style="margin:0;padding:12px 14px;">
            <div style="font-size:0.75rem;color:var(--text-secondary);text-transform:uppercase;font-weight:700;">Active Orgs</div>
            <div style="font-size:1.35rem;font-weight:700;color:var(--primary);margin-top:2px;">${totals.organizations || 0}</div>
          </div>
          <div class="card" style="margin:0;padding:12px 14px;">
            <div style="font-size:0.75rem;color:var(--text-secondary);text-transform:uppercase;font-weight:700;">Total Documents</div>
            <div style="font-size:1.35rem;font-weight:700;color:var(--text);margin-top:2px;">${totals.documents || 0}</div>
          </div>
          <div class="card" style="margin:0;padding:12px 14px;">
            <div style="font-size:0.75rem;color:var(--text-secondary);text-transform:uppercase;font-weight:700;">Total Storage Used</div>
            <div style="font-size:1.35rem;font-weight:700;color:var(--text);margin-top:2px;">${formatBytes(totals.storage_bytes || 0)}</div>
          </div>
          <div class="card" style="margin:0;padding:12px 14px;">
            <div style="font-size:0.75rem;color:var(--text-secondary);text-transform:uppercase;font-weight:700;">AI Tokens Consumed</div>
            <div style="font-size:1.35rem;font-weight:700;color:var(--text);margin-top:2px;">${(totals.ai_tokens || 0).toLocaleString()}</div>
          </div>
          <div class="card" style="margin:0;padding:12px 14px;">
            <div style="font-size:0.75rem;color:var(--text-secondary);text-transform:uppercase;font-weight:700;">Flagged Misuse Incidents</div>
            <div style="font-size:1.35rem;font-weight:700;color:${(totals.flagged_incidents || 0) > 0 ? '#d93025' : '#1e8e3e'};margin-top:2px;">${totals.flagged_incidents || 0}</div>
          </div>
        `;
      } catch {}
    }

    function renderOrganizations(items) {
      const tbody = document.getElementById("organizations-tbody");
      if (!tbody) return;
      if (!items || !items.length) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-secondary);padding:24px;">No organizations onboarded yet.</td></tr>`;
        return;
      }
      const formatBytes = (b) => {
        if (!b) return "0 MB";
        const gb = b / (1024 * 1024 * 1024);
        if (gb >= 1) return gb.toFixed(2) + " GB";
        return (b / (1024 * 1024)).toFixed(1) + " MB";
      };

      tbody.innerHTML = items.map(item => {
        const org = item.organization || item;
        const telem = item.telemetry || {};
        const q = org.quotas || {};

        const docPct = Math.min(100, Math.round(((telem.document_count || 0) / (q.max_documents || 10000)) * 100));
        const storagePct = Math.min(100, Math.round(((telem.storage_bytes || 0) / (q.max_storage_bytes || 107374182400)) * 100));
        const aiPct = Math.min(100, Math.round(((telem.ai_tokens || 0) / (q.max_ai_tokens || 20000000)) * 100));

        const tierBadge = `<span class="badge" style="background:#1a73e8;color:#fff;font-size:0.72rem;">${escapeHtml(org.tier.replace(/_/g, " "))}</span>`;
        const slaBadge = `<span class="badge" style="background:#5f6368;color:#fff;font-size:0.72rem;margin-left:4px;">${escapeHtml(org.support_tier.replace(/_/g, " "))}</span>`;

        const incidentsBadge = (telem.flagged_incidents || 0) > 0
          ? `<span class="badge" style="background:#d93025;color:#fff;font-weight:700;">${telem.flagged_incidents} Flagged Misuse</span>`
          : `<span class="badge" style="background:#e6f4ea;color:#137333;">Clean (0 incidents)</span>`;

        const ticketsBadge = (telem.open_support_tickets || 0) > 0
          ? `<span class="badge" style="background:#fef7e0;color:#b06000;margin-top:4px;">${telem.open_support_tickets} Open Tickets</span>`
          : `<span class="badge" style="background:#f1f3f4;color:#5f6368;margin-top:4px;">0 Open Tickets</span>`;

        return `
          <tr>
            <td>
              <div style="font-weight:600;color:var(--text);">${escapeHtml(org.name)}</div>
              <div style="font-size:0.82rem;color:var(--primary);font-family:monospace;">@${escapeHtml(org.domain)}</div>
              <div style="font-size:0.76rem;color:var(--text-secondary);margin-top:2px;">ID: <code>${escapeHtml(org.id)}</code></div>
            </td>
            <td>
              <div>${tierBadge}</div>
              <div style="margin-top:4px;">${slaBadge}</div>
            </td>
            <td>
              <div style="font-size:0.86rem;font-weight:500;">${escapeHtml(org.contact_name)}</div>
              <div style="font-size:0.82rem;color:var(--text-secondary);">&lt;${escapeHtml(org.contact_email)}&gt;</div>
              ${org.contact_phone ? `<div style="font-size:0.78rem;color:var(--text-secondary);">${escapeHtml(org.contact_phone)}</div>` : ""}
            </td>
            <td style="min-width:240px;">
              <div style="font-size:0.8rem;margin-bottom:2px;display:flex;justify-content:space-between;">
                <span>Docs: <b>${telem.document_count || 0}</b> / ${q.max_documents || 10000}</span>
                <span style="color:var(--text-secondary);">${docPct}%</span>
              </div>
              <div style="background:#e8eaed;border-radius:3px;height:5px;width:100%;overflow:hidden;margin-bottom:6px;">
                <div style="background:${docPct > 80 ? '#d93025' : 'var(--primary)'};width:${docPct}%;height:100%;"></div>
              </div>

              <div style="font-size:0.8rem;margin-bottom:2px;display:flex;justify-content:space-between;">
                <span>Storage: <b>${formatBytes(telem.storage_bytes || 0)}</b> / ${formatBytes(q.max_storage_bytes || 107374182400)}</span>
                <span style="color:var(--text-secondary);">${storagePct}%</span>
              </div>
              <div style="background:#e8eaed;border-radius:3px;height:5px;width:100%;overflow:hidden;margin-bottom:6px;">
                <div style="background:${storagePct > 80 ? '#d93025' : '#1e8e3e'};width:${storagePct}%;height:100%;"></div>
              </div>

              <div style="font-size:0.78rem;color:var(--text-secondary);">
                AI Tokens: <b>${(telem.ai_tokens || 0).toLocaleString()}</b> / ${(q.max_ai_tokens || 20000000).toLocaleString()} (${aiPct}%) &middot; Members: <b>${telem.member_count || 0}</b>/${q.max_members || 200} &middot; Exports Today: <b>${telem.exports_today || 0}</b>/${q.max_daily_exports || 500}
              </div>
            </td>
            <td>
              <div>${incidentsBadge}</div>
              <div>${ticketsBadge}</div>
            </td>
            <td>
              <div style="display:flex;gap:4px;flex-direction:column;">
                ${currentUser && currentUser.is_admin ? `<button class="secondary" onclick="openQuotasModal('${escapeHtml(org.id)}')" style="padding:3px 8px;font-size:0.75rem;">Edit Quotas</button>` : ""}
                <button class="secondary" onclick="openSupportModalForOrg('${escapeHtml(org.id)}')" style="padding:3px 8px;font-size:0.75rem;">New Ticket</button>
              </div>
            </td>
          </tr>
        `;
      }).join("");
    }

    function renderMisuseIncidents(incidents) {
      const tbody = document.getElementById("misuse-tbody");
      if (!tbody) return;
      if (!incidents || !incidents.length) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-secondary);padding:24px;">No security misuse or anomalies detected. System operating normally.</td></tr>`;
        return;
      }

      tbody.innerHTML = incidents.map(inc => {
        const sevColor = inc.severity === "critical" ? "#d93025" : (inc.severity === "high" ? "#ea8600" : "#f9ab00");
        const statusBadge = inc.status === "flagged"
          ? `<span class="badge" style="background:#fce8e6;color:#c5221f;font-weight:700;">Flagged Active</span>`
          : (inc.status === "quarantined"
            ? `<span class="badge" style="background:#5f6368;color:#fff;font-weight:700;">Account Quarantined</span>`
            : `<span class="badge" style="background:#e6f4ea;color:#137333;">${escapeHtml(inc.status)}</span>`);

        return `
          <tr>
            <td>
              <span class="badge" style="background:${sevColor};color:#fff;font-size:0.72rem;text-transform:uppercase;">${escapeHtml(inc.severity)}</span>
              <div style="font-size:0.78rem;font-family:monospace;margin-top:4px;">${escapeHtml(inc.id)}</div>
            </td>
            <td>
              <div style="font-weight:600;font-size:0.86rem;">${escapeHtml(inc.incident_type.replace(/_/g, " "))}</div>
              ${inc.document_title ? `<div style="font-size:0.78rem;color:var(--text-secondary);">Doc: ${escapeHtml(inc.document_title)}</div>` : ""}
            </td>
            <td>
              <div style="font-weight:500;font-size:0.86rem;">${escapeHtml(inc.actor_email)}</div>
              ${inc.actor_id ? `<div style="font-size:0.76rem;color:var(--text-secondary);">ID: <code>${escapeHtml(inc.actor_id)}</code></div>` : ""}
            </td>
            <td style="max-width:280px;font-size:0.82rem;">
              <div>${escapeHtml(inc.details)}</div>
              ${inc.action_taken ? `<div style="margin-top:4px;padding:3px 6px;background:#f1f3f4;border-radius:3px;color:var(--text-secondary);font-size:0.78rem;">Action: ${escapeHtml(inc.action_taken)}</div>` : ""}
            </td>
            <td>
              <div style="font-family:monospace;font-size:0.8rem;">${escapeHtml(inc.ip_address || "Internal")}</div>
              <div style="font-size:0.76rem;color:var(--text-secondary);">${formatDate(inc.created_at)}</div>
            </td>
            <td>${statusBadge}</td>
            <td>
              ${inc.status === "flagged" ? `
                <div style="display:flex;gap:4px;flex-direction:column;">
                  <button class="secondary" onclick="openMisuseActionModal('${escapeHtml(inc.id)}', 'quarantine')" style="padding:3px 8px;font-size:0.75rem;background:#fce8e6;color:#c5221f;">Quarantine</button>
                  <button class="secondary" onclick="openMisuseActionModal('${escapeHtml(inc.id)}', 'mitigate')" style="padding:3px 8px;font-size:0.75rem;">Mitigate</button>
                  <button class="secondary" onclick="openMisuseActionModal('${escapeHtml(inc.id)}', 'dismiss')" style="padding:3px 8px;font-size:0.75rem;">Dismiss</button>
                </div>
              ` : `<span style="font-size:0.78rem;color:var(--text-secondary);">Remediated</span>`}
            </td>
          </tr>
        `;
      }).join("");
    }

    function renderSupportTickets(tickets) {
      const tbody = document.getElementById("support-tickets-tbody");
      if (!tbody) return;
      if (!tickets || !tickets.length) {
        tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;color:var(--text-secondary);padding:24px;">No support tickets recorded.</td></tr>`;
        return;
      }

      tbody.innerHTML = tickets.map(t => {
        const prioColor = t.priority === "critical" ? "#d93025" : (t.priority === "high" ? "#ea8600" : (t.priority === "standard" ? "#1a73e8" : "#5f6368"));
        const statusBadge = t.status === "open"
          ? `<span class="badge" style="background:#e6f4ea;color:#137333;font-weight:700;">Open</span>`
          : (t.status === "in_investigation"
            ? `<span class="badge" style="background:#fef7e0;color:#b06000;font-weight:700;">Under Investigation</span>`
            : `<span class="badge" style="background:#f1f3f4;color:#5f6368;">Resolved</span>`);

        return `
          <tr>
            <td><code>${escapeHtml(t.id)}</code></td>
            <td>
              <div style="font-weight:600;font-size:0.86rem;">${escapeHtml(t.org_name)}</div>
              <div style="font-size:0.76rem;color:var(--text-secondary);"><code>${escapeHtml(t.org_id)}</code></div>
            </td>
            <td>
              <div style="font-size:0.86rem;">${escapeHtml(t.user_name)}</div>
              <div style="font-size:0.78rem;color:var(--text-secondary);">&lt;${escapeHtml(t.user_email)}&gt;</div>
            </td>
            <td><span class="badge" style="background:#e8f0fe;color:#174ea6;">${escapeHtml(t.category.replace(/_/g, " "))}</span></td>
            <td><span class="badge" style="background:${prioColor};color:#fff;font-size:0.72rem;text-transform:uppercase;">${escapeHtml(t.priority)}</span></td>
            <td style="max-width:260px;">
              <div style="font-weight:600;font-size:0.86rem;">${escapeHtml(t.subject)}</div>
              <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:2px;">${escapeHtml(t.description)}</div>
              <div style="font-size:0.74rem;color:var(--text-secondary);margin-top:2px;">${formatDate(t.created_at)}</div>
            </td>
            <td>${statusBadge}</td>
            <td style="max-width:200px;font-size:0.8rem;">
              ${t.resolution_notes ? escapeHtml(t.resolution_notes) : `<span style="color:var(--text-secondary);font-style:italic;">Pending response</span>`}
            </td>
            <td>
              <button class="secondary" onclick="openTicketResolveModal('${escapeHtml(t.id)}', '${escapeHtml(t.status)}', '${escapeHtml(t.subject)}')" style="padding:3px 8px;font-size:0.75rem;">
                ${t.status === "resolved" ? "Update Notes" : "Resolve / Respond"}
              </button>
            </td>
          </tr>
        `;
      }).join("");
    }

    // Modal controls & handlers
    window.openQuotasModal = function(orgId) {
      currentEditingOrgId = orgId;
      const found = organizationsList.find(i => (i.organization ? i.organization.id : i.id) === orgId);
      const org = found ? (found.organization || found) : null;
      if (!org) return;
      document.getElementById("quotas-org-info").textContent = `${org.name} (${org.domain}) [${org.id}]`;
      const q = org.quotas || {};
      document.getElementById("quotas-max-docs").value = q.max_documents || 10000;
      document.getElementById("quotas-max-storage-gb").value = Math.round((q.max_storage_bytes || 107374182400) / (1024 * 1024 * 1024));
      document.getElementById("quotas-max-ai-tokens-m").value = Math.round((q.max_ai_tokens || 20000000) / 1000000);
      document.getElementById("quotas-max-members").value = q.max_members || 200;
      document.getElementById("quotas-max-exports").value = q.max_daily_exports || 500;
      document.getElementById("org-quotas-modal").classList.remove("hidden");
    };

    window.openSupportModalForOrg = function(orgId) {
      const orgSelect = document.getElementById("support-ticket-org-select");
      if (orgSelect && orgId) orgSelect.value = orgId;
      document.getElementById("org-support-modal").classList.remove("hidden");
    };

    window.openTicketResolveModal = function(ticketId, currentStatus, subject) {
      currentResolvingTicketId = ticketId;
      document.getElementById("resolve-ticket-info").textContent = `Ticket: ${ticketId} - ${subject}`;
      document.getElementById("resolve-ticket-status").value = currentStatus || "resolved";
      document.getElementById("resolve-ticket-notes").value = "";
      document.getElementById("ticket-resolve-modal").classList.remove("hidden");
    };

    window.openMisuseActionModal = function(incidentId, action) {
      currentMisuseIncidentId = incidentId;
      document.getElementById("misuse-action-info").textContent = `Incident: ${incidentId}`;
      document.getElementById("misuse-action-select").value = action || "quarantine";
      document.getElementById("misuse-action-notes").value = "";
      document.getElementById("misuse-action-modal").classList.remove("hidden");
    };

    // Close buttons
    document.getElementById("org-onboard-close")?.addEventListener("click", () => document.getElementById("org-onboard-modal")?.classList.add("hidden"));
    document.getElementById("org-onboard-cancel")?.addEventListener("click", () => document.getElementById("org-onboard-modal")?.classList.add("hidden"));
    document.getElementById("open-onboard-org-btn")?.addEventListener("click", () => document.getElementById("org-onboard-modal")?.classList.remove("hidden"));

    document.getElementById("org-support-close")?.addEventListener("click", () => document.getElementById("org-support-modal")?.classList.add("hidden"));
    document.getElementById("org-support-cancel")?.addEventListener("click", () => document.getElementById("org-support-modal")?.classList.add("hidden"));
    document.getElementById("open-support-ticket-btn")?.addEventListener("click", () => document.getElementById("org-support-modal")?.classList.remove("hidden"));

    document.getElementById("ticket-resolve-close")?.addEventListener("click", () => document.getElementById("ticket-resolve-modal")?.classList.add("hidden"));
    document.getElementById("ticket-resolve-cancel")?.addEventListener("click", () => document.getElementById("ticket-resolve-modal")?.classList.add("hidden"));

    document.getElementById("org-quotas-close")?.addEventListener("click", () => document.getElementById("org-quotas-modal")?.classList.add("hidden"));
    document.getElementById("org-quotas-cancel")?.addEventListener("click", () => document.getElementById("org-quotas-modal")?.classList.add("hidden"));

    document.getElementById("misuse-action-close")?.addEventListener("click", () => document.getElementById("misuse-action-modal")?.classList.add("hidden"));
    document.getElementById("misuse-action-cancel")?.addEventListener("click", () => document.getElementById("misuse-action-modal")?.classList.add("hidden"));

    document.getElementById("refresh-orgs-btn")?.addEventListener("click", loadOrganizations);
    document.getElementById("refresh-misuse-btn")?.addEventListener("click", loadOrganizations);
    document.getElementById("refresh-tickets-btn")?.addEventListener("click", loadOrganizations);

    // Form Submissions
    document.getElementById("org-onboard-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const name = document.getElementById("onboard-org-name").value.trim();
        const domain = document.getElementById("onboard-org-domain").value.trim();
        const tier = document.getElementById("onboard-org-tier").value;
        const support_tier = document.getElementById("onboard-org-sla").value;
        const contact_name = document.getElementById("onboard-org-contact-name").value.trim();
        const contact_email = document.getElementById("onboard-org-contact-email").value.trim();
        const contact_phone = document.getElementById("onboard-org-contact-phone").value.trim() || null;

        const max_documents = parseInt(document.getElementById("onboard-org-max-docs").value, 10) || 10000;
        const max_storage_bytes = (parseInt(document.getElementById("onboard-org-max-storage-gb").value, 10) || 100) * 1024 * 1024 * 1024;
        const max_ai_tokens = (parseInt(document.getElementById("onboard-org-max-ai-tokens-m").value, 10) || 20) * 1000000;
        const max_members = parseInt(document.getElementById("onboard-org-max-members").value, 10) || 200;
        const max_daily_exports = parseInt(document.getElementById("onboard-org-max-exports").value, 10) || 500;

        await api("/api/organizations/onboard", {
          method: "POST",
          body: JSON.stringify({
            name,
            domain,
            tier,
            support_tier,
            contact_name,
            contact_email,
            contact_phone,
            quotas: {
              max_documents,
              max_storage_bytes,
              max_ai_tokens,
              max_members,
              max_daily_exports,
            }
          })
        });

        document.getElementById("org-onboard-modal").classList.add("hidden");
        showStatus("Organization " + name + " onboarded and activated successfully");
        loadOrganizations();
      } catch (err) {
        showStatus("Failed to onboard organization: " + err.message, true);
      }
    });

    document.getElementById("org-support-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const org_id = document.getElementById("support-ticket-org-select").value;
        const category = document.getElementById("support-ticket-category").value;
        const priority = document.getElementById("support-ticket-priority").value;
        const subject = document.getElementById("support-ticket-subject").value.trim();
        const description = document.getElementById("support-ticket-description").value.trim();

        await api(`/api/organizations/${encodeURIComponent(org_id)}/support`, {
          method: "POST",
          body: JSON.stringify({ category, priority, subject, description })
        });

        document.getElementById("org-support-modal").classList.add("hidden");
        document.getElementById("support-ticket-subject").value = "";
        document.getElementById("support-ticket-description").value = "";
        showStatus("Enterprise support ticket dispatched successfully");
        loadOrganizations();
      } catch (err) {
        showStatus("Failed to submit support ticket: " + err.message, true);
      }
    });

    document.getElementById("ticket-resolve-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!currentResolvingTicketId) return;
      try {
        const status = document.getElementById("resolve-ticket-status").value;
        const resolution_notes = document.getElementById("resolve-ticket-notes").value.trim();

        await api(`/api/organizations/support/${encodeURIComponent(currentResolvingTicketId)}/resolve`, {
          method: "PUT",
          body: JSON.stringify({ status, resolution_notes })
        });

        document.getElementById("ticket-resolve-modal").classList.add("hidden");
        showStatus("Support ticket updated successfully");
        loadOrganizations();
      } catch (err) {
        showStatus("Failed to update support ticket: " + err.message, true);
      }
    });

    document.getElementById("org-quotas-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!currentEditingOrgId) return;
      try {
        const max_documents = parseInt(document.getElementById("quotas-max-docs").value, 10);
        const max_storage_bytes = parseInt(document.getElementById("quotas-max-storage-gb").value, 10) * 1024 * 1024 * 1024;
        const max_ai_tokens = parseInt(document.getElementById("quotas-max-ai-tokens-m").value, 10) * 1000000;
        const max_members = parseInt(document.getElementById("quotas-max-members").value, 10);
        const max_daily_exports = parseInt(document.getElementById("quotas-max-exports").value, 10);

        await api(`/api/organizations/${encodeURIComponent(currentEditingOrgId)}/quotas`, {
          method: "PUT",
          body: JSON.stringify({
            quotas: {
              max_documents,
              max_storage_bytes,
              max_ai_tokens,
              max_members,
              max_daily_exports,
            }
          })
        });

        document.getElementById("org-quotas-modal").classList.add("hidden");
        showStatus("Organization quotas updated successfully");
        loadOrganizations();
      } catch (err) {
        showStatus("Failed to update quotas: " + err.message, true);
      }
    });

    document.getElementById("misuse-action-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!currentMisuseIncidentId) return;
      try {
        const action = document.getElementById("misuse-action-select").value;
        const notes = document.getElementById("misuse-action-notes").value.trim();

        await api(`/api/admin/misuse/incidents/${encodeURIComponent(currentMisuseIncidentId)}/action`, {
          method: "POST",
          body: JSON.stringify({ action, notes })
        });

        document.getElementById("misuse-action-modal").classList.add("hidden");
        showStatus("Misuse incident mitigation applied: " + action);
        loadOrganizations();
      } catch (err) {
        showStatus("Failed to apply misuse action: " + err.message, true);
      }
    });

    checkAuth();
  