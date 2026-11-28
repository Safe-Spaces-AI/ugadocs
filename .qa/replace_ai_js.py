import io
p='server/src/hub/ui.rs'
text=io.open(p,encoding='utf-8',newline='').read()
start=text.index('    // AI Configuration')
end_marker='    // Universal Document Migration Suite'
end=text.index(end_marker,start)
new='''    // AI Configuration & Audit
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

'''.replace('\n','\r\n')
text=text[:start]+new+text[end:]
io.open(p,'w',encoding='utf-8',newline='').write(text)
print('replaced',start,end)
