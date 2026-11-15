// SPDX-License-Identifier: Apache-2.0

//! Ugadocs-uganda's Enterprise Docs Hub dashboard HTML (`GET /` and `GET /hub`).

/// Complete HTML document for Ugadocs account management, collaboration, workspace,
/// security audit, email dispatch, and sovereign AI administration.
pub const DASHBOARD_HTML: &str = r##"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Ugadocs-uganda's Enterprise Docs</title>
  <link rel="icon" type="image/png" href="/favicon-32.png" />
  <link rel="icon" type="image/png" sizes="64x64" href="/favicon-64.png" />
  <link rel="apple-touch-icon" href="/brand-icon.png" />
  <style>
    :root {
      --bg: #f8f9fa;
      --surface: #ffffff;
      --surface-variant: #f1f3f4;
      --border: #dadce0;
      --border-focus: #1a73e8;
      --text: #202124;
      --text-secondary: #5f6368;
      --primary: #1a73e8;
      --primary-hover: #174ea6;
      --primary-active: #1557d0;
      --primary-light: #e8f0fe;
      --success: #188038;
      --success-light: #e6f4ea;
      --warning: #f9ab00;
      --danger: #d93025;
      --danger-light: #fce8e6;
      --radius-sm: 4px;
      --radius: 8px;
      --radius-pill: 24px;
      --shadow-sm: 0 1px 2px 0 rgba(60,64,67,0.3), 0 1px 3px 1px rgba(60,64,67,0.15);
      --shadow-md: 0 1px 3px 0 rgba(60,64,67,0.3), 0 4px 8px 3px rgba(60,64,67,0.15);
      --font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--font);
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
      display: flex;
      flex-direction: column;
      min-height: 100vh;
    }
    .uganda-stripe {
      height: 4px;
      background: linear-gradient(90deg, #000000 0%, #000000 33.3%, #fcdc04 33.3%, #fcdc04 66.6%, #d90000 66.6%, #d90000 100%);
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 24px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
    }
    .brand-wrap {
      display: flex;
      align-items: center;
      gap: 12px;
      text-decoration: none;
      color: inherit;
    }
    .brand-icon {
      width: 36px;
      height: 36px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--primary);
      color: white;
      border-radius: 6px;
    }
    .brand-name {
      font-size: 1.3rem;
      font-weight: 700;
      color: var(--text);
      letter-spacing: -0.5px;
    }
    .brand-tagline {
      font-size: 0.72rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      color: var(--primary);
      background: var(--primary-light);
      padding: 2px 8px;
      border-radius: var(--radius-pill);
      border: 1px solid #c2e7ff;
    }
    .nav-tabs {
      display: flex;
      gap: 8px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 0 24px;
      overflow-x: auto;
      white-space: nowrap;
      -webkit-overflow-scrolling: touch;
      scrollbar-width: none;
    }
    .nav-tabs::-webkit-scrollbar {
      display: none;
    }
    .nav-tab {
      flex-shrink: 0;
      white-space: nowrap;
      padding: 12px 16px;
      cursor: pointer;
      font-weight: 600;
      font-size: 0.9rem;
      color: var(--text-secondary);
      border-bottom: 3px solid transparent;
      display: flex;
      align-items: center;
      gap: 8px;
      transition: color 0.15s, border-color 0.15s;
      touch-action: manipulation;
    }
    .nav-tab:hover {
      color: var(--primary);
      background: var(--primary-light);
    }
    .nav-tab.active {
      color: var(--primary);
      border-bottom-color: var(--primary);
    }
    .container {
      max-width: 1240px;
      margin: 24px auto;
      padding: 0 20px;
      flex: 1;
      width: 100%;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px;
      margin-bottom: 20px;
      box-shadow: 0 1px 2px rgba(60,64,67,0.06);
    }
    .card h2, .card h3 {
      margin: 0 0 12px 0;
      font-size: 1.1rem;
      color: var(--text);
    }
    .metrics-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 16px;
      margin-bottom: 20px;
    }
    .metric-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px;
      text-align: center;
    }
    .metric-value {
      font-size: 1.8rem;
      font-weight: 700;
      color: var(--primary);
    }
    .metric-label {
      font-size: 0.8rem;
      color: var(--text-secondary);
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    label {
      display: block;
      font-size: 0.82rem;
      font-weight: 600;
      color: var(--text-secondary);
      margin-bottom: 4px;
    }
    input, select, textarea {
      width: 100%;
      padding: 9px 12px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      background: #ffffff;
      color: var(--text);
      font-size: 0.9rem;
      margin-bottom: 12px;
      outline: none;
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    input:focus, select:focus, textarea:focus {
      border-color: var(--border-focus);
      box-shadow: 0 0 0 2px var(--primary-light);
    }
    button {
      cursor: pointer;
      padding: 8px 18px;
      border-radius: var(--radius-pill);
      border: 1px solid transparent;
      font-weight: 600;
      font-size: 0.88rem;
      background: var(--primary);
      color: #ffffff;
      box-shadow: var(--shadow-sm);
      transition: background 0.15s, box-shadow 0.15s;
    }
    button:hover {
      background: var(--primary-hover);
      box-shadow: var(--shadow-md);
    }
    button.secondary {
      background: #ffffff;
      color: #3c4043;
      border: 1px solid var(--border);
      box-shadow: none;
    }
    button.secondary:hover {
      background: var(--surface-variant);
      color: #202124;
    }
    button.danger {
      background: var(--danger);
      color: #ffffff;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .space-between {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .status-msg {
      padding: 12px 16px;
      border-radius: var(--radius-sm);
      font-size: 0.9rem;
      margin-bottom: 16px;
      display: none;
    }
    .status-msg.error {
      display: block;
      background: var(--danger-light);
      border: 1px solid #f5c2c7;
      color: #b02a37;
    }
    .status-msg.ok {
      display: block;
      background: var(--success-light);
      border: 1px solid #badbcc;
      color: #0f5132;
    }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: var(--radius-pill);
      font-size: 0.74rem;
      font-weight: 600;
    }
    .badge-primary { background: var(--primary-light); color: var(--primary); border: 1px solid #c2e7ff; }
    .badge-success { background: var(--success-light); color: var(--success); border: 1px solid #a3e635; }
    .badge-danger { background: var(--danger-light); color: var(--danger); border: 1px solid #f87171; }
    .quota-item { margin-bottom: 12px; }
    .quota-bar { height: 7px; background: #e8eaed; border-radius: 999px; overflow: hidden; margin-top: 4px; }
    .quota-fill { height: 100%; background: var(--primary); width: 0%; }
    .table-responsive { width: 100%; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
    th { text-align: left; padding: 10px 14px; background: var(--surface-variant); color: var(--text-secondary); font-weight: 600; border-bottom: 1px solid var(--border); }
    td { padding: 10px 14px; border-bottom: 1px solid var(--border); }
    tr:hover { background: #fafafa; }
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(32,33,36,0.6); display: none; align-items: center; justify-content: center; z-index: 100; padding: 16px;
    }
    .modal {
      width: 100%; max-width: 620px; background: #ffffff; border-radius: var(--radius); padding: 24px; box-shadow: var(--shadow-md); max-height: 90vh; overflow-y: auto;
    }
    .hidden { display: none !important; }
    .doc-item {
      display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; background: #ffffff; border: 1px solid var(--border); border-radius: var(--radius); margin-bottom: 10px; transition: border-color 0.15s, box-shadow 0.15s;
    }
    .doc-item:hover { border-color: var(--primary); box-shadow: 0 1px 4px rgba(26,115,232,0.15); }
    button, input, select, textarea { touch-action: manipulation; }
    @media (max-width: 768px) {
      header { padding: 10px 16px; }
      .container { margin: 16px auto; padding: 0 14px; }
      .nav-tabs { padding: 0 14px; }
    }
    @media (max-width: 600px) {
      header { padding: 8px 12px; flex-wrap: wrap; gap: 8px; }
      .brand-wrap { gap: 8px; }
      .brand-name { font-size: 1.15rem; }
      .brand-tagline { display: none; }
      #header-user { font-size: 0.8rem; gap: 6px; }
      #header-user button, #header-user a { font-size: 0.8rem; padding: 6px 10px; }
      .doc-item { flex-direction: column; align-items: flex-start; gap: 10px; }
      .doc-item > div:last-child { width: 100%; display: flex; justify-content: flex-end; gap: 8px; }
      .modal { padding: 16px; max-height: 94vh; width: 95%; }
      input, select, textarea { font-size: 16px; padding: 10px 12px; }
      button { padding: 10px 16px; min-height: 42px; }
      .metrics-grid { grid-template-columns: 1fr; }
      #auth-view { margin: 20px auto !important; padding: 20px !important; }
    }
  </style>
</head>
<body>
  <div class="uganda-stripe"></div>
  <header>
    <div class="brand-wrap">
      <img src="/brand-icon.png" alt="Ugadocs" style="width:32px;height:32px;object-fit:contain;border-radius:4px;" />
      <div>
        <span class="brand-name">Ugadocs</span>
        <span class="brand-tagline">Uganda's Enterprise Docs</span>
      </div>
    </div>
    <div class="row" id="header-user" class="hidden">
      <span id="user-pill" style="font-size:0.88rem;color:var(--text-secondary);font-weight:500;"></span>
      <a href="/editor.html" target="_blank" style="color:var(--primary);text-decoration:none;font-size:0.88rem;font-weight:600;display:flex;align-items:center;gap:4px;">
        <span>Document Editor</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M19 19H5V5h7V3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z"/></svg>
      </a>
      <button class="secondary" id="logout-btn" type="button">Sign Out</button>
    </div>
  </header>

  <!-- Navigation Tabs (Authenticated Only) -->
  <nav class="nav-tabs hidden" id="hub-nav">
    <div class="nav-tab active" data-tab="docs">
      <span>Documents &amp; Collaboration</span>
    </div>
    <div class="nav-tab" data-tab="migrate" id="nav-tab-migrate">
      <span>Document Migration Suite</span>
    </div>
    <div class="nav-tab" data-tab="accounts" id="nav-tab-accounts">
      <span>Account Management Suite</span>
    </div>
    <div class="nav-tab" data-tab="audit">
      <span>Security &amp; Audit Trail</span>
    </div>
    <div class="nav-tab" data-tab="storage" id="nav-tab-storage">
      <span>Storage &amp; Cloud Backups</span>
    </div>
    <div class="nav-tab" data-tab="email">
      <span>Email Dispatch</span>
    </div>
    <div class="nav-tab" data-tab="groups" id="nav-tab-groups">
      <span>Email Groups</span>
    </div>
    <div class="nav-tab" data-tab="notifications" id="nav-tab-notifications">
      <span>In-App Alerts &amp; Logs <span id="notif-badge" class="badge" style="display:none;background:#d93025;color:#fff;padding:2px 7px;border-radius:10px;font-size:11px;margin-left:4px;">0</span></span>
    </div>
    <div class="nav-tab" data-tab="ai">
      <span>Sovereign AI Copilot</span>
    </div>
  </nav>

  <main class="container">
    <div id="status-banner" class="status-msg"></div>

    <!-- Auth View -->
    <section id="auth-view" class="card" style="max-width:440px;margin:60px auto;padding:32px;">
      <div style="text-align:center;margin-bottom:20px;">
        <img src="/brand-icon.png" alt="Ugadocs" style="width:68px;height:68px;object-fit:contain;margin-bottom:12px;" />
        <h2 id="auth-title" style="margin:0 0 6px 0;">Sign in to Ugadocs</h2>
        <p style="color:var(--text-secondary);font-size:0.88rem;margin:0;">
          Uganda's Sovereign Enterprise Document Engine
        </p>
      </div>
      <div id="auth-error-banner" class="status-msg error" style="margin-bottom:16px;padding:10px 14px;font-size:0.86rem;display:none;"></div>
      <form id="auth-form">
        <div id="register-name-wrap" class="hidden">
          <label for="auth-name">Full Name</label>
          <input id="auth-name" type="text" placeholder="Dr. Joshua Mukisa" />
        </div>
        <label for="auth-email">Official Email Address</label>
        <input id="auth-email" type="email" required placeholder="user@company.ug" />
        <label for="auth-password">Password (min 6 characters)</label>
        <input id="auth-password" type="password" required minlength="6" placeholder="••••••••" />
        <div class="row" style="margin-top:8px;">
          <button type="submit" id="auth-submit" style="flex:1;">Sign In</button>
          <button type="button" class="secondary" id="auth-toggle">Create Account</button>
        </div>
      </form>
    </section>

    <!-- Tab 1: Documents & Collaboration -->
    <section id="tab-docs" class="tab-pane hidden">
      <div class="space-between" style="margin-bottom:16px;">
        <h2 style="margin:0;">Enterprise Documents</h2>
        <div class="row">
          <input id="new-doc-title" type="text" placeholder="New document title..." style="width:220px;margin-bottom:0;" />
          <button id="create-doc-btn" type="button">+ New Document</button>
          <button id="import-doc-btn" type="button" class="secondary" title="Import external Word DOCX, ODT, RTF, TXT, PDF">
            Import External Document
          </button>
          <input type="file" id="import-doc-input" accept=".docx,.odt,.rtf,.txt,.json,.pdf" style="display:none;" />
        </div>
      </div>
      <div id="doc-list"></div>

      <div id="collab-config-card" class="card hidden" style="margin-top:24px;">
        <h3 style="margin:0 0 6px 0;">Organization Documents &amp; Collaboration Policies</h3>
        <p style="color:var(--text-secondary);font-size:0.84rem;margin:0 0 14px 0;">
          Administrative governance for sharing ceilings, maximum file import quotas, and default access.
        </p>
        <form id="collab-config-form">
          <div class="row">
            <div style="flex:1;min-width:200px;">
              <label for="collab-default-role">Default General Link Access</label>
              <select id="collab-default-role">
                <option value="restricted">Restricted (No link access)</option>
                <option value="viewer">Viewer</option>
                <option value="commenter">Commenter</option>
                <option value="suggester">Suggester</option>
                <option value="editor">Editor</option>
              </select>
            </div>
            <div style="flex:1;min-width:200px;">
              <label for="collab-max-import">Max Import Size (MB)</label>
              <input id="collab-max-import" type="number" min="1" max="500" placeholder="50" />
            </div>
            <div style="flex:1;min-width:200px;">
              <label for="collab-retention">Snapshot Retention Days (0 = unlimited)</label>
              <input id="collab-retention" type="number" min="0" placeholder="0" />
            </div>
          </div>
          <div class="row" style="margin-top:8px;">
            <div style="flex:1;min-width:260px;">
              <label for="collab-watermark">Default Document Watermark</label>
              <input id="collab-watermark" type="text" placeholder="Ugadocs Sovereign Document" />
            </div>
            <div style="display:flex;align-items:center;padding-top:14px;">
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.86rem;">
                <input id="collab-allow-public" type="checkbox" style="margin-bottom:0;" />
                <span>Allow Public Link Sharing</span>
              </label>
            </div>
          </div>
          <div class="row" style="margin-top:12px;">
            <button type="submit">Save Collaboration Policies</button>
            <span id="collab-status-msg" style="font-size:0.84rem;color:var(--text-secondary);"></span>
          </div>
        </form>
      </div>
    </section>

    <!-- Tab 2: Account Management Suite -->
    <section id="tab-accounts" class="tab-pane hidden">
      <div class="metrics-grid" id="metrics-bar">
        <div class="metric-card">
          <div class="metric-value" id="metric-users">-</div>
          <div class="metric-label">Registered Accounts</div>
        </div>
        <div class="metric-card">
          <div class="metric-value" id="metric-docs">-</div>
          <div class="metric-label">Active Documents</div>
        </div>
        <div class="metric-card">
          <div class="metric-value" id="metric-storage">-</div>
          <div class="metric-label">Storage Consumed</div>
        </div>
        <div class="metric-card">
          <div class="metric-value" id="metric-ai">-</div>
          <div class="metric-label">AI Tokens Processed</div>
        </div>
        <div class="metric-card">
          <div class="metric-value" id="metric-emails">-</div>
          <div class="metric-label">Emails Dispatched</div>
        </div>
      </div>

      <div class="card">
        <div class="space-between" style="margin-bottom:14px;">
          <h3 style="margin:0;">Organization Accounts &amp; Resource Quotas</h3>
          <span style="font-size:0.84rem;color:var(--text-secondary);">Enterprise Policy &amp; Security Controls</span>
        </div>
        <div class="table-responsive">
          <table id="users-table">
            <thead>
              <tr>
                <th>User / Email</th>
                <th>Role</th>
                <th>Status</th>
                <th>Storage Usage</th>
                <th>AI Requests</th>
                <th>Joined</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody id="users-tbody"></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- Tab 3: Security & Activity Audit Trail -->
    <section id="tab-audit" class="tab-pane hidden">
      <div id="security-config-card" class="card hidden" style="margin-bottom:20px;">
        <h3 style="margin:0 0 6px 0;">Organization Perimeter Security, Geofencing &amp; Anti-Proxy Policy</h3>
        <p style="color:var(--text-secondary);font-size:0.84rem;margin:0 0 14px 0;">
          Enforce national geofencing, reject anonymous VPN/proxy tunnels, and restrict organizational access to trusted domains.
        </p>
        <form id="security-config-form">
          <div class="row">
            <div style="flex:1;min-width:220px;">
              <label for="sec-allowed-countries">Allowed Geofenced Countries (ISO-3166, e.g. UG, KE)</label>
              <input id="sec-allowed-countries" type="text" placeholder="UG" />
            </div>
            <div style="flex:1;min-width:220px;">
              <label for="sec-allowed-domains">Permitted Organization Email Domains</label>
              <input id="sec-allowed-domains" type="text" placeholder="ugadocs.ug, go.ug, finance.go.ug" />
            </div>
          </div>
          <div class="row" style="margin-top:8px;">
            <div style="flex:1;min-width:300px;">
              <label for="sec-trusted-cidrs">Trusted Network CIDR Ranges</label>
              <input id="sec-trusted-cidrs" type="text" placeholder="127.0.0.1/32, 10.0.0.0/8, 192.168.0.0/16" />
            </div>
          </div>
          <div class="row" style="margin-top:12px;">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.86rem;margin-right:16px;">
              <input id="sec-geofence-enabled" type="checkbox" style="margin-bottom:0;" />
              <span><strong>Enforce Global Geofencing</strong> (Deny foreign requests)</span>
            </label>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.86rem;margin-right:16px;">
              <input id="sec-block-proxies" type="checkbox" style="margin-bottom:0;" />
              <span><strong>Strict Anti-Proxy</strong> (Block all VPN, Tor, and Proxy tunnels)</span>
            </label>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.86rem;">
              <input id="sec-enforce-domain" type="checkbox" style="margin-bottom:0;" />
              <span><strong>Strict Domain Enforcement</strong> (Mandatory org email match)</span>
            </label>
          </div>
          <div class="row" style="margin-top:16px;">
            <button type="submit">Save Security Policies</button>
            <span id="sec-status-msg" style="font-size:0.84rem;color:var(--text-secondary);"></span>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="space-between" style="margin-bottom:14px;">
          <div>
            <h3 style="margin:0;">Enterprise Activity &amp; Security Audit Trail</h3>
            <p style="color:var(--text-secondary);font-size:0.84rem;margin:4px 0 0 0;">
              Immutable log of authentication, document creation, sharing changes, geofence blocks, and security events.
            </p>
          </div>
          <div class="row">
            <button class="secondary" id="refresh-audit-btn" type="button">↻ Refresh Trail</button>
            <button id="audit-export-csv-btn" type="button" style="background:var(--success);">Export CSV</button>
          </div>
        </div>

        <div style="background:var(--surface-variant);border:1px solid var(--border);border-radius:var(--radius-sm);padding:12px;margin-bottom:14px;">
          <div class="row" style="gap:10px;align-items:flex-end;">
            <div style="flex:1;min-width:140px;">
              <label for="audit-filter-action" style="margin-bottom:2px;font-size:0.78rem;">Filter Action</label>
              <input id="audit-filter-action" type="text" placeholder="e.g. security, login, create" style="margin-bottom:0;padding:6px 10px;" />
            </div>
            <div style="width:110px;">
              <label for="audit-filter-country" style="margin-bottom:2px;font-size:0.78rem;">Country</label>
              <input id="audit-filter-country" type="text" placeholder="e.g. UG, US" style="margin-bottom:0;padding:6px 10px;" />
            </div>
            <div style="flex:1;min-width:160px;">
              <label for="audit-filter-search" style="margin-bottom:2px;font-size:0.78rem;">Search Text</label>
              <input id="audit-filter-search" type="text" placeholder="Search actor, target, IP..." style="margin-bottom:0;padding:6px 10px;" />
            </div>
            <button class="secondary" id="audit-apply-filters-btn" type="button" style="margin-bottom:0;padding:6px 14px;">Filter</button>
            <button class="secondary" id="audit-reset-filters-btn" type="button" style="margin-bottom:0;padding:6px 14px;">Reset</button>
          </div>
        </div>
        <div class="table-responsive">
          <table>
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Target</th>
                <th>Details</th>
                <th>IP / Origin</th>
              </tr>
            </thead>
            <tbody id="audit-tbody"></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- Tab 4: Email Dispatch -->
    <section id="tab-email" class="tab-pane hidden">
      <div class="card">
        <h3>SMTP Email Dispatch Configuration</h3>
        <p style="color:var(--text-secondary);font-size:0.84rem;margin-top:0;">
          Configure outbound mail delivery for collaboration invitations, access grants, and security notices.
        </p>
        <form id="email-config-form">
          <div class="row">
            <div style="flex:1;min-width:200px;">
              <label for="smtp-host">SMTP Host</label>
              <input id="smtp-host" type="text" placeholder="mail.ugadocs.ug or smtp.gmail.com" />
            </div>
            <div style="width:120px;">
              <label for="smtp-port">Port</label>
              <input id="smtp-port" type="number" placeholder="587" />
            </div>
            <div style="flex:1;min-width:200px;">
              <label for="smtp-user">SMTP Username</label>
              <input id="smtp-user" type="text" placeholder="notifications@ugadocs.ug" />
            </div>
            <div style="flex:1;min-width:200px;">
              <label for="smtp-pass">SMTP Password</label>
              <input id="smtp-pass" type="password" placeholder="Leave empty to keep existing" />
            </div>
          </div>
          <div class="row">
            <div style="flex:1;min-width:200px;">
              <label for="from-name">Sender Display Name</label>
              <input id="from-name" type="text" placeholder="Ugadocs Notifications" />
            </div>
            <div style="flex:1;min-width:200px;">
              <label for="from-email">From Address</label>
              <input id="from-email" type="email" placeholder="notifications@ugadocs.ug" />
            </div>
            <div style="display:flex;align-items:center;gap:8px;margin-top:14px;">
              <input id="smtp-enabled" type="checkbox" style="width:auto;margin-bottom:0;" />
              <label for="smtp-enabled" style="margin-bottom:0;cursor:pointer;">Enable Outbound Delivery (If disabled, emails are safely logged to Outbox)</label>
            </div>
          </div>
          <div class="row" style="margin-top:12px;">
            <button type="submit">Save Dispatch Settings</button>
            <button type="button" class="secondary" id="test-email-btn">Send Test Dispatch</button>
            <span id="test-email-output" style="font-size:0.85rem;color:var(--text-secondary);"></span>
          </div>
        </form>
      </div>

      <div class="card">
        <h3>Dispatched Email Outbox History</h3>
        <div class="table-responsive">
          <table>
            <thead>
              <tr>
                <th>Dispatched At</th>
                <th>Recipient</th>
                <th>Subject</th>
                <th>Delivery Status</th>
              </tr>
            </thead>
            <tbody id="emails-tbody"></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- Tab: Email Groups & Distribution Lists -->
    <section id="tab-groups" class="tab-pane hidden">
      <div class="card">
        <div class="space-between" style="margin-bottom:14px;">
          <div>
            <h3 style="margin:0;">Email Distribution Groups</h3>
            <p style="color:var(--text-secondary);font-size:0.84rem;margin:4px 0 0 0;">
              Create custom distribution lists of colleagues and teams to quickly share documents and restrict access.
            </p>
          </div>
          <button class="secondary" id="refresh-groups-btn" type="button">↻ Refresh Groups</button>
        </div>

        <form id="create-group-form" style="margin-bottom:20px;padding:16px;background:var(--surface-variant);border-radius:var(--radius-sm);">
          <h4 style="margin:0 0 10px 0;font-size:0.95rem;">Create New Email Group</h4>
          <div class="row">
            <div style="flex:1;min-width:200px;">
              <label for="group-name-input">Group Name</label>
              <input id="group-name-input" type="text" placeholder="e.g. Finance Ministry Reviewers" required />
            </div>
            <div style="flex:1;min-width:240px;">
              <label for="group-desc-input">Description</label>
              <input id="group-desc-input" type="text" placeholder="e.g. Budget oversight committee members" />
            </div>
          </div>
          <div style="margin-bottom:10px;">
            <label for="group-emails-input">Member Email Addresses (comma, semicolon, or newline separated)</label>
            <textarea id="group-emails-input" rows="3" placeholder="officer1@finance.go.ug, officer2@finance.go.ug, auditor@gov.ug" style="width:100%;font-family:monospace;font-size:0.85rem;padding:8px;border:1px solid var(--border);border-radius:var(--radius-sm);"></textarea>
          </div>
          <div class="row">
            <button type="submit">Create Email Group</button>
            <span id="create-group-status" style="font-size:0.84rem;color:var(--text-secondary);"></span>
          </div>
        </form>

        <div class="table-responsive">
          <table>
            <thead>
              <tr>
                <th>Group Name</th>
                <th>Description</th>
                <th>Members</th>
                <th>Created At</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody id="groups-tbody"></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- Tab: In-App Activity & Security Alerts -->
    <section id="tab-notifications" class="tab-pane hidden">
      <div class="card">
        <div class="space-between" style="margin-bottom:14px;flex-wrap:wrap;gap:10px;">
          <div>
            <h3 style="margin:0;">In-App Activity &amp; Security Alerts</h3>
            <p style="color:var(--text-secondary);font-size:0.84rem;margin:4px 0 0 0;">
              Real-time audit log of file shares, collaborator logins, download alerts, and blocked attempts for your documents.
            </p>
          </div>
          <div style="display:flex;gap:8px;">
            <button class="secondary" id="mark-all-read-btn" type="button">Mark All Read</button>
            <button class="secondary" id="refresh-notifs-btn" type="button">↻ Refresh</button>
          </div>
        </div>

        <div class="table-responsive">
          <table>
            <thead>
              <tr>
                <th>Status / Event</th>
                <th>Document</th>
                <th>Actor</th>
                <th>IP / Origin</th>
                <th>Time</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody id="notifications-tbody"></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- Tab 5: Sovereign AI Copilot -->
    <section id="tab-ai" class="tab-pane hidden">
      <div class="card">
        <h2>Sovereign AI Provider &amp; Co-Editor</h2>
        <p style="color:var(--text-secondary);font-size:0.86rem;margin-top:0;">
          Configure local or cloud AI models for document synthesis, translations, and co-authoring.
        </p>
        <form id="ai-config-form">
          <div class="row">
            <div style="flex:1;min-width:200px;">
              <label for="ai-provider">Engine / Provider</label>
              <select id="ai-provider">
                <option value="builtin">Built-in Deterministic Assistant (Zero-Key / Offline Sovereign)</option>
                <option value="ollama">Ollama Local Server (http://127.0.0.1:11434/v1)</option>
                <option value="openai">OpenAI / Enterprise vLLM (/v1/chat/completions)</option>
                <option value="gemini">Google Gemini OpenAI-Compatible</option>
                <option value="anthropic">Anthropic Claude (/v1/messages)</option>
              </select>
            </div>
            <div style="flex:1;min-width:200px;">
              <label for="ai-model">Model Name</label>
              <input id="ai-model" type="text" placeholder="ugadocs-sovereign-v1" />
            </div>
            <div style="width:160px;">
              <label for="ai-edit-mode">Edit Mode</label>
              <select id="ai-edit-mode">
                <option value="suggest">Tracked Suggestions</option>
                <option value="direct">Direct Edit</option>
              </select>
            </div>
          </div>
          <div class="row">
            <div style="flex:1;min-width:240px;">
              <label for="ai-base-url">Upstream Endpoint URL</label>
              <input id="ai-base-url" type="text" placeholder="http://127.0.0.1:11434/v1 or https://api.openai.com/v1" />
            </div>
            <div style="flex:1;min-width:240px;">
              <label for="ai-api-key">API Key (stored securely on server)</label>
              <input id="ai-api-key" type="password" placeholder="Leave blank to preserve existing key" />
            </div>
          </div>
          <div class="row">
            <button type="submit">Save AI Settings</button>
            <button type="button" class="secondary" id="ai-test-btn">Verify AI Execution</button>
            <span id="ai-test-output" style="font-size:0.84rem;color:var(--text-secondary);"></span>
          </div>
        </form>
      </div>
    </section>

    <!-- Tab 5: Document Migration Suite -->
    <section id="tab-migrate" class="tab-pane hidden">
      <div class="card">
        <div class="space-between" style="margin-bottom:12px;">
          <div>
            <h3 style="margin:0;">Universal Document Migration Suite</h3>
            <p style="color:var(--text-secondary);font-size:0.84rem;margin:4px 0 0 0;">
              Migrate existing documents from Google Docs, Google Drive, Microsoft Office 365, or bulk document archives directly into Ugadocs.
            </p>
          </div>
          <span class="badge badge-primary">Enterprise Importer</span>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(320px, 1fr));gap:20px;margin-top:16px;">
          <!-- Card 1: Google Docs / Drive -->
          <div style="border:1px solid var(--border);border-radius:var(--radius);padding:18px;background:var(--surface);">
            <h4 style="margin:0 0 8px 0;">Google Docs &amp; Drive Importer</h4>
            <p style="font-size:0.82rem;color:var(--text-secondary);margin:0 0 12px 0;">
              Paste any Google Docs shareable URL or document ID. Ugadocs downloads the complete DOCX stream with headings, formatting, and tables intact.
            </p>
            <form id="migrate-gdocs-form">
              <label for="gdocs-url">Google Docs URL or Document ID</label>
              <input id="gdocs-url" type="text" required placeholder="https://docs.google.com/document/d/1BxiMVs0X.../edit" />
              <label for="gdocs-title">Document Title (optional)</label>
              <input id="gdocs-title" type="text" placeholder="Leave empty to use document name" />
              <label for="gdocs-auth">Google OAuth / Bearer Token (optional for private docs)</label>
              <input id="gdocs-auth" type="password" placeholder="Bearer ya29.a0AfH6SM..." />
              <button type="submit" style="width:100%;margin-top:4px;">Migrate Google Doc</button>
            </form>
          </div>

          <!-- Card 2: External Web URL -->
          <div style="border:1px solid var(--border);border-radius:var(--radius);padding:18px;background:var(--surface);">
            <h4 style="margin:0 0 8px 0;">External Document URL Importer</h4>
            <p style="font-size:0.82rem;color:var(--text-secondary);margin:0 0 12px 0;">
              Import documents hosted on web servers, SharePoint, OneDrive, or internal intranet URLs (DOCX, ODT, RTF, PDF, TXT).
            </p>
            <form id="migrate-url-form">
              <label for="ext-url">Public or Protected File URL</label>
              <input id="ext-url" type="url" required placeholder="https://example.com/reports/budget_2026.docx" />
              <label for="ext-title">Target Title (optional)</label>
              <input id="ext-title" type="text" placeholder="Budget 2026 Report" />
              <label for="ext-auth">Authorization Header / Bearer (optional)</label>
              <input id="ext-auth" type="password" placeholder="Bearer secret-token" />
              <button type="submit" style="width:100%;margin-top:4px;">Ingest Remote Document</button>
            </form>
          </div>

          <!-- Card 3: Batch Local Files Archive -->
          <div style="border:1px solid var(--border);border-radius:var(--radius);padding:18px;background:var(--surface);">
            <h4 style="margin:0 0 8px 0;">Batch Enterprise Documents Migration</h4>
            <p style="font-size:0.82rem;color:var(--text-secondary);margin:0 0 12px 0;">
              Select multiple documents simultaneously to migrate legacy folder archives into Ugadocs in one operation.
            </p>
            <form id="migrate-batch-form">
              <label for="batch-files-input">Select Multiple Documents (.docx, .odt, .pdf, .txt)</label>
              <input id="batch-files-input" type="file" multiple accept=".docx,.odt,.rtf,.txt,.json,.pdf" style="margin-bottom:8px;" />
              <div id="batch-progress" style="margin-bottom:8px;font-size:0.82rem;color:var(--primary);font-weight:600;"></div>
              <button type="submit" style="width:100%;">Batch Migrate Selected Files</button>
            </form>
          </div>
        </div>
      </div>
    </section>

    <!-- Tab 6: Storage & Cloud Backups -->
    <section id="tab-storage" class="tab-pane hidden">
      <div class="card">
        <div class="space-between" style="margin-bottom:12px;">
          <div>
            <h3 style="margin:0;">Sovereign Ugandan Storage &amp; In-Country Disaster Recovery (DR)</h3>
            <p style="color:var(--text-secondary);font-size:0.84rem;margin:4px 0 0 0;">
              Persist document journals and snapshot states to sovereign local storage or sync to S3-compatible cloud providers (AWS, MinIO, Cloudflare R2, GCS).
              Persist document journals and snapshot states strictly within Ugandan national borders (e.g. NITA-U National Data Centre Kampala, Raxio Tier III Namanve) with dual-site in-country Disaster Recovery (DR) replication to Jinja. Rejects foreign cloud storage (AWS/GCP/Azure) to preserve complete national data sovereignty.
            </p>
          </div>
          <button id="create-backup-btn" type="button" style="background:var(--success);">Create Backup Vault Now</button>
        </div>

        <form id="storage-config-form" style="margin-top:16px;">
          <div class="row">
            <div style="flex:1;min-width:200px;">
              <label for="storage-driver">Storage Backend Driver</label>
              <select id="storage-driver">
                <option value="local">Sovereign Local Disk (Root Directory)</option>
                <option value="s3">S3-Compatible Object Store (AWS / MinIO / R2)</option>
                <option value="uganda_domestic">Ugandan In-Country Object Vault (MinIO/Ceph in Uganda)</option>
                <option value="s3">Custom S3-Compatible Local Storage</option>
              </select>
            </div>
            <div style="flex:1;min-width:220px;">
              <label for="storage-primary-dc">Primary Domestic Datacenter</label>
              <input id="storage-primary-dc" type="text" placeholder="NITA-U National Data Centre (Kampala)" />
            </div>
            <div style="flex:1;min-width:200px;">
              <label for="storage-s3-endpoint">S3 Endpoint URL (leave blank for AWS)</label>
              <input id="storage-s3-endpoint" type="text" placeholder="https://s3.eu-west-1.amazonaws.com or http://minio:9000" />
              <label for="storage-s3-endpoint">Primary Endpoint URL (Domestic MinIO / Ceph)</label>
              <input id="storage-s3-endpoint" type="text" placeholder="http://minio-kla.ugadocs.ug:9000 or http://10.0.10.50:9000" />
            </div>
          </div>
          <div class="row" style="margin-top:8px;">
            <div style="flex:1;min-width:180px;">
              <label for="storage-s3-bucket">S3 Bucket Name</label>
              <input id="storage-s3-bucket" type="text" placeholder="ugadocs-sovereign-vault" />
            </div>
            <div style="width:140px;">
              <label for="storage-s3-region">Region</label>
              <input id="storage-s3-region" type="text" placeholder="eu-west-1" />
              <input id="storage-s3-region" type="text" placeholder="ug-central-1" />
            </div>
          </div>
          <div class="row">
            <div style="flex:1;min-width:220px;">
              <label for="storage-s3-access-key">S3 Access Key ID</label>
              <input id="storage-s3-access-key" type="text" placeholder="AKIA..." />
            <div style="flex:1;min-width:180px;">
              <label for="storage-s3-access-key">Access Key ID</label>
              <input id="storage-s3-access-key" type="text" placeholder="Domestic Access Key" />
            </div>
            <div style="flex:1;min-width:220px;">
              <label for="storage-s3-secret-key">S3 Secret Access Key</label>
            <div style="flex:1;min-width:180px;">
              <label for="storage-s3-secret-key">Secret Access Key</label>
              <input id="storage-s3-secret-key" type="password" placeholder="Leave blank to keep current secret" />
            </div>
          </div>

          <!-- In-Country Data Sovereignty & Secondary DR Replication Section -->
          <div style="background:#f8fafd;border:1px solid #d2e3fc;border-radius:var(--radius);padding:14px;margin-top:14px;">
            <h4 style="margin:0 0 8px 0;font-size:0.9rem;color:var(--primary);display:flex;align-items:center;gap:6px;">
              <span>In-Country Dual-Site Disaster Recovery (DR) &amp; Sovereignty Enforcement</span>
            </h4>
            <div class="row">
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.86rem;font-weight:600;">
                <input id="storage-enforce-domestic" type="checkbox" style="margin-bottom:0;" checked />
                <span>Enforce Domestic-Only Sovereignty (Strictly reject foreign AWS/GCP/Azure buckets)</span>
              </label>
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.86rem;font-weight:600;margin-left:24px;">
                <input id="storage-dr-enabled" type="checkbox" style="margin-bottom:0;" />
                <span>Enable Secondary In-Country Offsite DR Replication (Jinja DR Site)</span>
              </label>
            </div>
            <div class="row" style="margin-top:10px;">
              <div style="flex:1;min-width:200px;">
                <label for="storage-dr-dc">Secondary DR Datacenter</label>
                <input id="storage-dr-dc" type="text" placeholder="NITA-U Jinja Disaster Recovery Site" />
              </div>
              <div style="flex:1;min-width:220px;">
                <label for="storage-dr-endpoint">Secondary DR Endpoint URL</label>
                <input id="storage-dr-endpoint" type="text" placeholder="http://minio-jja.ugadocs.ug:9000 or http://10.0.20.50:9000" />
              </div>
              <div style="flex:1;min-width:180px;">
                <label for="storage-dr-bucket">Secondary DR Bucket</label>
                <input id="storage-dr-bucket" type="text" placeholder="ugadocs-jinja-dr-vault" />
              </div>
            </div>
          </div>

          <div class="row" style="margin-top:12px;">
            <div style="width:140px;">
              <label for="storage-retention-days">Retention Days</label>
              <input id="storage-retention-days" type="number" min="0" placeholder="30" />
            </div>
            <div style="display:flex;align-items:center;padding-top:12px;">
            <div style="display:flex;align-items:center;padding-top:14px;">
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.86rem;">
                <input id="storage-auto-backup" type="checkbox" style="margin-bottom:0;" />
                <span>Automated Daily Backups</span>
              </label>
            </div>
            <div style="padding-top:16px;margin-left:auto;">
              <button type="submit">Save Storage Configuration</button>
            </div>
          </div>
          <div class="row" style="margin-top:12px;">
            <button type="submit">Save Storage Configuration</button>
          <div style="margin-top:8px;">
            <span id="storage-status-msg" style="font-size:0.84rem;color:var(--text-secondary);"></span>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="space-between" style="margin-bottom:14px;">
          <div>
            <h3 style="margin:0;">Sovereign Vault Backups &amp; Snapshots</h3>
            <p style="color:var(--text-secondary);font-size:0.84rem;margin:4px 0 0 0;">
              Immutable state snapshots containing documents, permissions, and security policies ready for instant restoration.
              Immutable state snapshots containing documents, permissions, and security policies replicated in-country.
            </p>
          </div>
          <button class="secondary" id="refresh-backups-btn" type="button">↻ Refresh Backups</button>
        </div>
        <div class="table-responsive">
          <table>
            <thead>
              <tr>
                <th>Backup ID</th>
                <th>Archive Filename</th>
                <th>Size</th>
                <th>Created At</th>
                <th>Destination</th>
                <th>In-Country DR Status</th>
                <th>Created By</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody id="backups-tbody"></tbody>
          </table>
        </div>
      </div>
    </section>
  </main>

  <footer style="margin-top:auto;border-top:1px solid var(--border);background:#ffffff;">
    <div style="padding:16px 24px;text-align:center;color:var(--text-secondary);font-size:0.82rem;">
      Ugadocs Uganda's Enterprise Docs &middot; Sovereign In-Country Infrastructure
    </div>
    <div class="uganda-stripe"></div>
  </footer>

  <!-- Share / Invite Modal -->
  <div id="share-modal" class="modal-backdrop">
    <div class="modal">
      <div class="space-between" style="margin-bottom:14px;">
        <h3 id="share-modal-title" style="margin:0;">Share with People &amp; Groups</h3>
        <button type="button" class="secondary" id="share-modal-close">Close</button>
      </div>

      <label for="share-target-email">Invite People by Email</label>
      <div class="row" style="margin-bottom:10px;">
        <input id="share-target-email" type="email" placeholder="colleague@ministry.go.ug" style="margin-bottom:0;flex:1;" />
        <select id="share-target-role" style="margin-bottom:0;width:130px;">
          <option value="editor">Editor</option>
          <option value="commenter">Commenter</option>
          <option value="viewer">Viewer</option>
          <option value="suggester">Suggester</option>
        </select>
        <button type="button" id="share-invite-btn" style="margin-bottom:0;">Send Invite</button>
      </div>

      <div style="margin-bottom:12px;">
        <label for="share-group-select" style="font-size:0.82rem;color:var(--text-secondary);">Or select from an Email Group / Distribution List:</label>
        <select id="share-group-select" style="margin-bottom:6px;">
          <option value="">-- Choose Email Group (Optional) --</option>
        </select>
        <div id="share-group-members-container" class="hidden" style="margin-top:6px;padding:8px 12px;background:var(--surface-variant);border-radius:var(--radius-sm);">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
            <span style="font-size:0.8rem;font-weight:600;">Select Members to Invite:</span>
            <button type="button" class="secondary" id="share-group-select-all" style="padding:2px 8px;font-size:0.75rem;">Toggle All</button>
          </div>
          <div id="share-group-checkboxes" style="display:flex;flex-wrap:wrap;gap:8px;max-height:120px;overflow-y:auto;"></div>
        </div>
      </div>
      <div id="share-invite-feedback" class="hidden" style="margin-bottom:14px;padding:8px 12px;background:var(--primary-light);border:1px solid #c2e7ff;border-radius:var(--radius-sm);font-size:0.86rem;color:#174ea6;"></div>

      <hr style="border:0;border-top:1px solid var(--border);margin:16px 0;" />

      <label for="share-link-access">General Access</label>
      <div class="row" style="margin-bottom:12px;">
        <select id="share-link-access" style="margin-bottom:0;flex:1;">
          <option value="restricted">Restricted (Only people with access can open with link)</option>
          <option value="viewer">Anyone with the link can View</option>
          <option value="commenter">Anyone with the link can Comment</option>
          <option value="suggester">Anyone with the link can Suggest</option>
          <option value="editor">Anyone with the link can Edit</option>
        </select>
        <button type="button" class="secondary" id="share-save-access-btn" style="margin-bottom:0;">Update Access</button>
      </div>

      <div class="row" style="margin-bottom:14px;">
        <input id="share-link-url" type="text" readonly style="margin-bottom:0;flex:1;background:var(--surface-variant);" />
        <button type="button" class="secondary" id="share-copy-link-btn" style="margin-bottom:0;">Copy Link</button>
      </div>

      <hr style="border:0;border-top:1px solid var(--border);margin:16px 0;" />
      <h4 style="margin:0 0 8px 0;font-size:0.86rem;color:var(--text-secondary);text-transform:uppercase;letter-spacing:0.5px;">Perimeter Security, Domain Restriction &amp; Geofencing</h4>
      
      <div style="margin-bottom:12px;">
        <label for="share-sec-domains">Restricted Email Domains (comma-separated, e.g. finance.go.ug, statehouse.go.ug)</label>
        <input id="share-sec-domains" type="text" placeholder="e.g. finance.go.ug, ugadocs.ug" style="margin-bottom:4px;" />
        <span style="font-size:0.75rem;color:var(--text-secondary);">Only accounts matching these email domains can access this document.</span>
      </div>

      <div class="row" style="margin-bottom:12px;">
        <div style="flex:1;min-width:180px;">
          <label for="share-sec-country">Geofence Country (ISO code, e.g. UG)</label>
          <input id="share-sec-country" type="text" placeholder="UG" style="margin-bottom:4px;" />
          <span style="font-size:0.75rem;color:var(--text-secondary);">Restricts document requests to this country only.</span>
        </div>
        <div style="flex:1;min-width:180px;display:flex;align-items:center;padding-top:12px;">
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.86rem;">
            <input id="share-sec-block-proxies" type="checkbox" style="margin-bottom:0;" />
            <span>Strict Anti-Proxy (Block VPN &amp; Proxy tunnels)</span>
          </label>
        </div>
      </div>

      <div style="margin-bottom:12px;padding:10px;background:var(--surface-variant);border-radius:var(--radius-sm);">
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.86rem;margin-bottom:6px;">
          <input id="share-sec-restrict-resharing" type="checkbox" style="margin-bottom:0;" />
          <strong>Restrict Resharing</strong> (Only document owner can invite collaborators or share)
        </label>
        <div style="margin-left:22px;display:flex;flex-direction:column;gap:4px;font-size:0.8rem;color:var(--text-secondary);">
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input id="share-sec-notify-download" type="checkbox" style="margin-bottom:0;" checked />
            <span>Notify owner when a collaborator downloads/exports this document</span>
          </label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input id="share-sec-notify-copy" type="checkbox" style="margin-bottom:0;" checked />
            <span>Notify owner when a collaborator creates a copy</span>
          </label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input id="share-sec-notify-share" type="checkbox" style="margin-bottom:0;" checked />
            <span>Notify owner when this document is shared or reshared</span>
          </label>
        </div>
      </div>

      <div class="row" style="margin-bottom:14px;">
        <div style="flex:1;">
          <label for="share-sec-watermark">Enforced View Watermark</label>
          <input id="share-sec-watermark" type="text" placeholder="e.g. Confidential - Government of Uganda" style="margin-bottom:0;" />
        </div>
        <button type="button" class="secondary" id="share-save-security-btn" style="margin-top:22px;">Save Security Policy</button>
      </div>

      <div style="margin-top:16px;">
        <h4 style="margin:0 0 8px 0;font-size:0.86rem;color:var(--text-secondary);text-transform:uppercase;letter-spacing:0.5px;">People with Access</h4>
        <div id="share-members-list" style="display:flex;flex-direction:column;gap:8px;max-height:160px;overflow-y:auto;"></div>
      </div>
    </div>
  </div>

  <!-- Document Activity Modal -->
  <div id="doc-activity-modal" class="modal-backdrop hidden">
    <div class="modal" style="max-width:760px;">
      <div class="space-between" style="margin-bottom:14px;">
        <h3 id="doc-activity-title" style="margin:0;">Document Activity &amp; Security Log</h3>
        <button type="button" class="secondary" id="doc-activity-close">Close</button>
      </div>
      <p id="doc-activity-subtitle" style="color:var(--text-secondary);font-size:0.86rem;margin:0 0 14px 0;"></p>
      <div class="table-responsive" style="max-height:360px;overflow-y:auto;">
        <table>
          <thead>
            <tr>
              <th>Event</th>
              <th>Actor</th>
              <th>IP / Origin</th>
              <th>Time</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody id="doc-activity-tbody"></tbody>
        </table>
      </div>
    </div>
  </div>

  <script type="module">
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
        if (tab.dataset.tab === "audit") loadAudit();
        if (tab.dataset.tab === "storage") loadStorage();
        if (tab.dataset.tab === "email") loadEmail();
        if (tab.dataset.tab === "groups") loadGroups();
        if (tab.dataset.tab === "notifications") loadNotifications();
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
        const editUrl = `/editor.html?room=${encodeURIComponent(doc.room_id)}&document=${encodeURIComponent(snapshotUrl)}${isPdf ? "&mode=view" : ""}`;
        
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
    async function loadAccounts() {
      try {
        const metrics = await api("/api/admin/metrics");
        document.getElementById("metric-users").textContent = metrics.total_users;
        document.getElementById("metric-docs").textContent = metrics.total_documents;
        document.getElementById("metric-storage").textContent = formatBytes(metrics.total_storage_bytes);
        document.getElementById("metric-ai").textContent = (metrics.total_ai_tokens || 0).toLocaleString();
        document.getElementById("metric-emails").textContent = metrics.total_emails_dispatched;

        const usersRes = await api("/api/admin/users");
        const tbody = document.getElementById("users-tbody");
        tbody.innerHTML = (usersRes.users || []).map(u => {
          const isSuspended = u.status === "suspended";
          return `<tr>
            <td>
              <div style="font-weight:600;">${u.name}</div>
              <div style="font-size:0.78rem;color:var(--text-secondary);">${u.email}</div>
            </td>
            <td>${u.is_admin ? '<span class="badge badge-primary">Admin</span>' : 'Member'}</td>
            <td>${isSuspended ? '<span class="badge badge-danger">Suspended</span>' : '<span class="badge badge-success">Active</span>'}</td>
            <td>${formatBytes(u.usage?.storage_bytes)} / ${formatBytes(u.quotas?.max_storage_bytes)}</td>
            <td>${(u.usage?.ai_requests || 0)} req (${(u.usage?.ai_tokens || 0).toLocaleString()} tokens)</td>
            <td>${formatDate(u.created_at)}</td>
            <td>
              <button type="button" class="secondary toggle-status-btn" data-id="${u.id}" data-status="${isSuspended ? 'active' : 'suspended'}" style="padding:4px 10px;font-size:0.78rem;">
                ${isSuspended ? 'Activate' : 'Suspend'}
              </button>
            </td>
          </tr>`;
        }).join("");

        document.querySelectorAll(".toggle-status-btn").forEach(btn => {
          btn.addEventListener("click", async () => {
            try {
              await api(`/api/admin/users/${btn.dataset.id}`, {
                method: "PUT",
                body: JSON.stringify({ status: btn.dataset.status }),
              });
              showStatus("Account updated successfully.");
              loadAccounts();
            } catch (err) {
              showStatus("Failed to update user: " + err.message, true);
            }
          });
        });
      } catch (err) {
        showStatus("Could not load organization accounts: " + err.message, true);
      }
    }

    // Audit Trail
    async function loadAudit() {
      try {
        const action = document.getElementById("audit-filter-action")?.value.trim() || "";
        const country = document.getElementById("audit-filter-country")?.value.trim() || "";
        const search = document.getElementById("audit-filter-search")?.value.trim() || "";

        let qs = "?limit=100";
        if (action) qs += "&action=" + encodeURIComponent(action);
        if (country) qs += "&country=" + encodeURIComponent(country);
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
            <td><strong>${a.actor_email}</strong></td>
            <td><span class="badge ${badgeClass}">${a.action}</span></td>
            <td><code>${a.target_type}:${a.target_id}</code></td>
            <td>${a.details}</td>
            <td style="white-space:nowrap;font-size:0.82rem;"><code>${ipStr}</code></td>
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
      const url = `${window.location.origin}/editor.html?room=${encodeURIComponent(doc.room_id)}&document=${encodeURIComponent(snapshotUrl)}`;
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
      const singleEmail = document.getElementById("share-target-email").value.trim();
      const groupSelect = document.getElementById("share-group-select").value;
      const checkedEmails = Array.from(document.querySelectorAll(".share-group-email-cb:checked")).map(cb => cb.value);

      let payload = { role };
      if (groupSelect && checkedEmails.length > 0) {
        payload.selected_emails = checkedEmails;
      } else if (singleEmail) {
        payload.email = singleEmail;
      } else {
        showStatus("Please enter an email or select members from an email group.", true);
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
        fb.textContent = `Dispatched ${count} invitation(s) as ${role}! Latest link: ${window.location.origin}${res.invite_url}`;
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
        window.open(`/editor.html?room=${res.document.room_id}&document=${encodeURIComponent(snapUrl)}`, "_blank");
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

    // AI Configuration
    async function loadAiConfig() {
      try {
        const cfg = await api("/api/ai/config");
        document.getElementById("ai-provider").value = cfg.provider || "builtin";
        document.getElementById("ai-model").value = cfg.model || "";
        document.getElementById("ai-edit-mode").value = cfg.default_edit_mode || "suggest";
        document.getElementById("ai-base-url").value = cfg.base_url || "";
      } catch {}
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
            purpose: "test",
          }),
        });
        const reply = res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content;
        out.textContent = `Response (${res.model}): ${reply || "Success"}`;
      } catch (err) {
        out.textContent = "AI test error: " + err.message;
      }
    });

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
        document.getElementById("storage-enforce-domestic").checked = cfg.enforce_domestic_only !== false;
        document.getElementById("storage-dr-enabled").checked = Boolean(cfg.in_country_dr_enabled);
        document.getElementById("storage-dr-dc").value = cfg.dr_datacenter || "NITA-U Jinja Disaster Recovery Site";
        document.getElementById("storage-dr-endpoint").value = cfg.dr_endpoint || "";
        document.getElementById("storage-dr-bucket").value = cfg.dr_bucket || "ugadocs-jinja-dr-vault";
        document.getElementById("storage-retention-days").value = cfg.backup_retention_days || 30;
        document.getElementById("storage-auto-backup").checked = !!cfg.auto_backup_enabled;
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
            ? `<span class="badge badge-success">${b.dr_replication}</span>`
            : `<span class="badge" style="background:#e8eaed;color:#3c4043;">${b.dr_replication || "domestic local"}</span>`;
          return `<tr>
            <td><code>${b.id}</code></td>
            <td><strong>${b.filename}</strong></td>
            <td>${formatBytes(b.size_bytes)}</td>
            <td style="white-space:nowrap;font-size:0.82rem;color:var(--text-secondary);">${formatDate(b.created_at)}</td>
            <td><span class="badge badge-primary">${b.destination}</span></td>
            <td>${drBadge}</td>
            <td>${b.created_by}</td>
            <td>
              <div style="display:flex;gap:6px;align-items:center;">
                <a href="/api/admin/storage/backups/${b.id}/download" download="${b.filename}" style="text-decoration:none;">
                  <button type="button" class="secondary" style="padding:4px 8px;font-size:0.78rem;">Download</button>
                </a>
                <button type="button" class="secondary restore-backup-btn" data-id="${b.id}" data-filename="${b.filename}" style="padding:4px 8px;font-size:0.78rem;color:#b06000;border-color:#f9ab00;">Restore</button>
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
            s3_endpoint: document.getElementById("storage-s3-endpoint").value.trim() || null,
            s3_bucket: document.getElementById("storage-s3-bucket").value.trim() || null,
            s3_region: document.getElementById("storage-s3-region").value.trim() || null,
            s3_region: document.getElementById("storage-s3-region").value.trim() || "ug-central-1",
            s3_access_key: document.getElementById("storage-s3-access-key").value.trim() || null,
            s3_secret_key: document.getElementById("storage-s3-secret-key").value || null,
            enforce_domestic_only: document.getElementById("storage-enforce-domestic").checked,
            in_country_dr_enabled: document.getElementById("storage-dr-enabled").checked,
            dr_datacenter: document.getElementById("storage-dr-dc").value.trim() || "NITA-U Jinja Disaster Recovery Site",
            dr_endpoint: document.getElementById("storage-dr-endpoint").value.trim() || null,
            dr_bucket: document.getElementById("storage-dr-bucket").value.trim() || "ugadocs-jinja-dr-vault",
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

    document.getElementById("create-backup-btn")?.addEventListener("click", async () => {
      showStatus("Creating sovereign vault backup archive...");
      try {
        const res = await api("/api/admin/storage/backup", { method: "POST" });
        showStatus(`Backup archive created: ${res.backup.filename} (${formatBytes(res.backup.size_bytes)})`);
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
        loadStats();
        loadDocuments();
        loadAuditLogs();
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

    checkAuth();
  </script>
</body>
</html>
"##;
