    let allUsers = [];
    let allWorkspaces = [];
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

      document.getElementById("kpi-users").textContent = metrics.total_users || 0;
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
        .map(user => ({ label: user.email, value: user.usage?.storage_bytes || 0 }));
      document.getElementById("chart-storage").innerHTML = svgBars(topUsers, formatBytes, "#1a73e8");

      const palette = ["#1a73e8", "#188038", "#b06000", "#7c3aed", "#d93025", "#0891b2"];
      const providerEntries = Object.entries(ai.by_provider || {})
        .sort((a, b) => b[1] - a[1])
        .map(([name, value], index) => ({ name, value, color: palette[index % palette.length] }));
      const providerTotal = providerEntries.reduce((sum, entry) => sum + entry.value, 0);
      document.getElementById("chart-ai").innerHTML = svgStacked(providerEntries, providerTotal);
      document.getElementById("ai-provider-legend").innerHTML = providerEntries.length
        ? providerEntries.map(entry => `<span><span class="legend-dot" style="background:${entry.color}"></span>${escapeHtml(entry.name)}: ${entry.value.toLocaleString()}</span>`).join("")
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
        const metrics = await api("/api/admin/metrics");
        renderTelemetry(metrics);
      } catch (err) {
        showStatus("Could not load telemetry: " + err.message, true);
      }
    }

    async function loadAccounts() {
      if (!currentUser || !currentUser.is_admin) return;
      try {
        const [metrics, usersRes, workspacesRes] = await Promise.all([
          api("/api/admin/metrics"),
          api("/api/admin/users"),
          api("/api/workspaces"),
        ]);
        allUsers = usersRes.users || [];
        allWorkspaces = workspacesRes.workspaces || [];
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
      document.getElementById("user-edit-modal").classList.remove("hidden");
    }

    document.getElementById("user-edit-cancel")?.addEventListener("click", () => {
      document.getElementById("user-edit-modal").classList.add("hidden");
    });
    document.getElementById("provision-cancel")?.addEventListener("click", () => {
      document.getElementById("user-provision-modal").classList.add("hidden");
    });
    document.getElementById("provision-user-btn")?.addEventListener("click", () => {
      document.getElementById("provision-user-form").reset();
      document.getElementById("provision-max-docs").value = 100;
      document.getElementById("provision-max-storage").value = 256;
      document.getElementById("provision-max-ai-requests").value = 1000;
      document.getElementById("provision-max-ai-tokens").value = 2000000;
      document.getElementById("provision-status-msg").textContent = "";
      document.getElementById("user-provision-modal").classList.remove("hidden");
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
