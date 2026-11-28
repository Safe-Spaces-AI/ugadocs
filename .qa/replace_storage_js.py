import io
p='server/src/hub/ui.rs'
text=io.open(p,encoding='utf-8',newline='').read()
start=text.index('    // Storage & Cloud Backups')
end_marker='    document.getElementById("refresh-backups-btn")'
end=text.index(end_marker,start)
new='''    // Storage & Cloud Backups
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

'''.replace('\n','\r\n')
text=text[:start]+new+text[end:]
io.open(p,'w',encoding='utf-8',newline='').write(text)
print('replaced',start,end)
