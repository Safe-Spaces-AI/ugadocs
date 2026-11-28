import io
p = 'server/src/hub/ui.rs'
t = io.open(p, encoding='utf-8', newline='').read().replace('\r\n', '\n')

old = '''      // Show/hide Admin-only elements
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
      }'''
new = '''      // Show/hide Admin-only surfaces. The same endpoints enforce `is_admin`
      // server-side; this loop only keeps a member from seeing a tab that would
      // answer 403.
      const adminOnlyTabs = ["accounts", "organizations", "audit", "storage", "email", "groups", "ai"];
      adminOnlyTabs.forEach((tab) => {
        const nav = document.querySelector(`.nav-tab[data-tab="${tab}"]`);
        if (nav) nav.classList.toggle("hidden", !currentUser.is_admin);
      });
      if (!currentUser.is_admin) {
        document.getElementById("collab-config-card").classList.add("hidden");
        document.getElementById("security-config-card").classList.add("hidden");
      } else {
        document.getElementById("collab-config-card").classList.remove("hidden");
        document.getElementById("security-config-card").classList.remove("hidden");
        loadCollabConfig();
        loadSecurityConfig();
      }'''
assert old in t
t = t.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(t.replace('\n', '\r\n'))
print('admin tab visibility patched')
