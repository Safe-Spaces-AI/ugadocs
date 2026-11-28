import io

p = 'server/src/hub/ui.rs'
t = io.open(p, encoding='utf-8', newline='').read().replace('\r\n', '\n')

t = t.replace(
    '    let allWorkspaces = [];\n    let telemetryTimer = null;',
    '    let allWorkspaces = [];\n    let orgTelemetry = null;\n    let telemetryTimer = null;',
    1,
)

old_load_telemetry = '''    async function loadTelemetry() {
      if (!currentUser || !currentUser.is_admin) return;
      try {
        const metrics = await api("/api/admin/metrics");
        renderTelemetry(metrics);
      } catch (err) {
        showStatus("Could not load telemetry: " + err.message, true);
      }
    }'''
new_load_telemetry = '''    async function loadTelemetry() {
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
    }'''
assert old_load_telemetry in t
t = t.replace(old_load_telemetry, new_load_telemetry, 1)

old_load_accounts = '''        const [metrics, usersRes, workspacesRes] = await Promise.all([
          api("/api/admin/metrics"),
          api("/api/admin/users"),
          api("/api/workspaces"),
        ]);
        allUsers = usersRes.users || [];
        allWorkspaces = workspacesRes.workspaces || [];'''
new_load_accounts = '''        const [metrics, usersRes, workspacesRes, usage] = await Promise.all([
          api("/api/admin/metrics"),
          api("/api/admin/users"),
          api("/api/workspaces"),
          api("/api/admin/usage/telemetry"),
        ]);
        allUsers = usersRes.users || [];
        allWorkspaces = workspacesRes.workspaces || [];
        orgTelemetry = usage;'''
assert old_load_accounts in t
t = t.replace(old_load_accounts, new_load_accounts, 1)

old_top = '''      const topUsers = [...allUsers]
        .sort((a, b) => (b.usage?.storage_bytes || 0) - (a.usage?.storage_bytes || 0))
        .slice(0, 5)
        .map(user => ({ label: user.email, value: user.usage?.storage_bytes || 0 }));
      document.getElementById("chart-storage").innerHTML = svgBars(topUsers, formatBytes, "#1a73e8");'''
new_top = '''      const topUsers = [...allUsers]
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
      document.getElementById("chart-storage").innerHTML = svgBars(topConsumers, formatBytes, "#1a73e8");'''
assert old_top in t
t = t.replace(old_top, new_top, 1)

old_ai = '''      const providerTotal = providerEntries.reduce((sum, entry) => sum + entry.value, 0);
      document.getElementById("chart-ai").innerHTML = svgStacked(providerEntries, providerTotal);
      document.getElementById("ai-provider-legend").innerHTML = providerEntries.length
        ? providerEntries.map(entry => `<span><span class="legend-dot" style="background:${entry.color}"></span>${escapeHtml(entry.name)}: ${entry.value.toLocaleString()}</span>`).join("")
        : "";'''
new_ai = '''      const providerTotal = providerEntries.reduce((sum, entry) => sum + entry.value, 0);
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
        : "";'''
assert old_ai in t
t = t.replace(old_ai, new_ai, 1)

io.open(p, 'w', encoding='utf-8', newline='').write(t.replace('\n', '\r\n'))
print('charts patched')
