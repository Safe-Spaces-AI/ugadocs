// SPDX-License-Identifier: Apache-2.0
/**
 * Automated Responsive, Touch & Throttled 3G QA Auditor using Chrome DevTools Protocol (CDP).
 *
 * Viewports:
 * 1. mobile-375 (375x667, scale: 2, touch: true)
 * 2. mobile-414 (414x896, scale: 2, touch: true)
 * 3. tablet-768 (768x1024, scale: 2, touch: true)
 * 4. desktop-1280 (1280x800, scale: 1, touch: false)
 *
 * Network: Throttled 3G (150ms latency, 750 kbps download, 250 kbps upload).
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

const CHROME_PATH = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = Number(process.env.CDP_PORT || 9229);
const HUB_URL = process.env.HUB_URL || 'http://127.0.0.1:8787';
const MODE = process.argv[2] || 'before';
const OUTPUT_DIR = path.resolve('screenshots', MODE);

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.id = 0;
    this.callbacks = new Map();
  }

  async connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (err) => reject(err);
      this.ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.id && this.callbacks.has(msg.id)) {
          const { resolve, reject } = this.callbacks.get(msg.id);
          this.callbacks.delete(msg.id);
          if (msg.error) {
            reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            resolve(msg.result);
          }
        }
      };
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.callbacks.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    if (this.ws) {
      this.ws.close();
    }
  }
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {}
    await sleep(200);
  }
  return false;
}

async function seedSampleData(hubUrl) {
  const loginRes = await fetch(`${hubUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@ugadocs.ug', password: 'ugadocs-admin' }),
  });
  if (!loginRes.ok) {
    throw new Error(`Admin login failed during seeding: HTTP ${loginRes.status}`);
  }
  const loginData = await loginRes.json();
  const token = loginData.token;
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  // Seed document if none
  const docsRes = await fetch(`${hubUrl}/api/documents`, { headers: authHeaders });
  const docsData = await docsRes.json();
  if (!docsData.documents || docsData.documents.length === 0) {
    await fetch(`${hubUrl}/api/documents`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ title: 'Uganda Digital Sovereignty Brief' }),
    });
  }

  // Seed workspace if none
  const wsRes = await fetch(`${hubUrl}/api/workspaces`, { headers: authHeaders });
  const wsData = await wsRes.json();
  if (!wsData.workspaces || wsData.workspaces.length === 0) {
    await fetch(`${hubUrl}/api/workspaces`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Parliamentary Policy Unit' }),
    });
  }

  // Seed organization if none
  const orgRes = await fetch(`${hubUrl}/api/organizations`, { headers: authHeaders });
  const orgData = await orgRes.json();
  if (!orgData.organizations || orgData.organizations.length === 0) {
    await fetch(`${hubUrl}/api/organizations/onboard`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Ministry of ICT & National Guidance',
        domain: 'ict.go.ug',
        tier: 'government',
        support_tier: 'sovereign_24_7',
        contact_name: 'Permanent Secretary',
        contact_email: 'ps@ict.go.ug',
      }),
    });
  }

  // Seed email group if none
  const grpRes = await fetch(`${hubUrl}/api/email-groups`, { headers: authHeaders });
  const grpData = await grpRes.json();
  if (!grpData.groups || grpData.groups.length === 0) {
    await fetch(`${hubUrl}/api/email-groups`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Cabinet Reviewers',
        description: 'Cabinet policy review committee',
        emails: ['minister@ict.go.ug', 'legal@parliament.go.ug'],
      }),
    });
  }

  // Seed AI completion if none
  const aiAuditRes = await fetch(`${hubUrl}/api/admin/ai/audit?limit=5`, { headers: authHeaders });
  const aiAuditData = await aiAuditRes.json();
  if (!aiAuditData.audit || aiAuditData.audit.length === 0) {
    await fetch(`${hubUrl}/api/ai/completions`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Summarize national data sovereignty priorities.' }],
        action: 'summarise',
      }),
    });
  }

  // Seed backup if none
  const bakRes = await fetch(`${hubUrl}/api/admin/storage/backups`, { headers: authHeaders });
  const bakData = await bakRes.json();
  if (!bakData.backups || bakData.backups.length === 0) {
    await fetch(`${hubUrl}/api/admin/storage/backup`, {
      method: 'POST',
      headers: authHeaders,
      body: '{}',
    });
  }
}

async function main() {
  console.log(`Starting responsive, touch & 3G audit in mode: [${MODE}]`);
  console.log(`Target Hub: ${HUB_URL}`);
  console.log(`Output Directory: ${OUTPUT_DIR}`);

  await seedSampleData(HUB_URL);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-audit-'));
  const chromeProcess = spawn(CHROME_PATH, [
    `--remote-debugging-port=${PORT}`,
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ]);

  chromeProcess.on('error', (err) => {
    console.error('Failed to spawn Chrome:', err);
    process.exit(1);
  });

  const ready = await waitForHttp(`http://127.0.0.1:${PORT}/json/version`, 10000);
  if (!ready) {
    console.error(`Chrome failed to start on port ${PORT} within 10s`);
    chromeProcess.kill();
    process.exit(1);
  }

  const listRes = await fetch(`http://127.0.0.1:${PORT}/json`);
  const pages = await listRes.json();
  const page = pages.find((p) => p.type === 'page') || pages[0];
  if (!page || !page.webSocketDebuggerUrl) {
    throw new Error('No inspectable page found in Chrome');
  }

  const client = new CDPClient(page.webSocketDebuggerUrl);
  await client.connect();
  console.log('Connected to Chrome DevTools Protocol over WebSocket');

  await client.send('Page.enable');
  await client.send('Network.enable');
  await client.send('Runtime.enable');

  // Emulate Throttled 3G (150ms RTT, 750 kbps down, 250 kbps up)
  await client.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 150,
    downloadThroughput: Math.floor((750 * 1024) / 8),
    uploadThroughput: Math.floor((250 * 1024) / 8),
    connectionType: 'cellular3g',
  });
  console.log('Emulated Network: Throttled 3G (150ms RTT, 750kbps down, 250kbps up)');

  const viewports = [
    { name: 'mobile-375', width: 375, height: 667, scale: 2, mobile: true, touch: true },
    { name: 'mobile-414', width: 414, height: 896, scale: 2, mobile: true, touch: true },
    { name: 'tablet-768', width: 768, height: 1024, scale: 2, mobile: false, touch: true },
    { name: 'desktop-1280', width: 1280, height: 800, scale: 1, mobile: false, touch: false },
  ];

  async function setViewport(vp) {
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: vp.scale,
      mobile: vp.mobile,
    });
    await client.send('Emulation.setTouchEmulationEnabled', {
      enabled: vp.touch,
      maxTouchPoints: vp.touch ? 5 : 1,
    });
  }

  async function captureScreenshot(filename) {
    const shot = await client.send('Page.captureScreenshot', { format: 'png' });
    const buffer = Buffer.from(shot.data, 'base64');
    const filePath = path.join(OUTPUT_DIR, filename);
    fs.writeFileSync(filePath, buffer);
    return filePath;
  }

  async function evaluate(expression) {
    const res = await client.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    }
    return res.result.value;
  }

  async function waitForDom(extraSelector = null, timeoutMs = 20000, requireComplete = false) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const ready = await evaluate(`
          (() => {
            if (!document.body) return false;
            if (${requireComplete ? "document.readyState !== 'complete'" : "document.readyState === 'loading'"}) return false;
            if (${requireComplete ? "!Array.from(document.images).every((img) => img.complete)" : "false"}) return false;
            ${extraSelector ? `return Boolean(document.querySelector('${extraSelector}'));` : 'return true;'}
          })()
        `);
        if (ready) return true;
      } catch {}
      await sleep(200);
    }
    return false;
  }

  const overflowIssues = [];
  const modalChecks = [];
  const touchTargetIssues = [];
  const navOverflowChecks = [];
  const tabLatencies = [];
  const consoleErrors = [];

  await client.send('Log.enable').catch(() => {});

  async function auditSurface(label, vp) {
    const audit = await evaluate(`
      (() => {
        if (!document.body) {
          return {
            hasOverflow: true,
            maxScroll: 0,
            winWidth: window.innerWidth,
            overflows: [{ tag: 'NO_BODY', id: '', className: '', right: 0, winWidth: window.innerWidth }],
            navOverflow: null,
            smallTouchTargetsCount: 0,
            smallTouchTargets: [],
            duplicateIds: [],
          };
        }
        const docWidth = document.documentElement.scrollWidth;
        const bodyWidth = document.body.scrollWidth;
        const winWidth = window.innerWidth;
        const maxScroll = Math.max(docWidth, bodyWidth);
        const overflows = [];
        if (maxScroll > winWidth + 1) {
          for (const el of document.querySelectorAll('*')) {
            const rect = el.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && rect.right > winWidth + 1) {
              overflows.push({
                tag: el.tagName,
                id: el.id,
                className: String(el.className || '').slice(0, 60),
                right: Math.round(rect.right),
                winWidth,
              });
            }
          }
        }
        const nav = document.getElementById('hub-nav');
        const navOverflow = nav && !nav.classList.contains('hidden')
          ? { scrollWidth: nav.scrollWidth, clientWidth: nav.clientWidth, overflows: nav.scrollWidth > nav.clientWidth + 1 }
          : null;

        const smallTouchTargets = [];
        const controls = document.querySelectorAll('button:not(.link-btn), .nav-tab, input:not([type=checkbox]):not([type=hidden]), select');
        for (const el of controls) {
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (rect.height < 36) {
            smallTouchTargets.push({
              tag: el.tagName,
              id: el.id,
              text: (el.textContent || '').trim().slice(0, 32),
              height: Math.round(rect.height),
              width: Math.round(rect.width),
            });
          }
        }
        const dupIds = {};
        const seen = new Set();
        for (const el of document.querySelectorAll('[id]')) {
          if (seen.has(el.id)) dupIds[el.id] = (dupIds[el.id] || 1) + 1;
          seen.add(el.id);
        }
        return {
          hasOverflow: maxScroll > winWidth + 1,
          maxScroll,
          winWidth,
          overflows: overflows.slice(0, 5),
          navOverflow,
          smallTouchTargetsCount: smallTouchTargets.length,
          smallTouchTargets: smallTouchTargets.slice(0, 8),
          duplicateIds: Object.keys(dupIds),
        };
      })()
    `);
    if (audit.hasOverflow) {
      overflowIssues.push({ label, maxScroll: audit.maxScroll, winWidth: audit.winWidth, overflows: audit.overflows });
    }
    if (audit.navOverflow && audit.navOverflow.overflows && vp.width >= 1280) {
      navOverflowChecks.push({ label, ...audit.navOverflow });
    }
    if (vp.touch && audit.smallTouchTargetsCount > 0) {
      touchTargetIssues.push({ label, count: audit.smallTouchTargetsCount, sample: audit.smallTouchTargets });
    }
    return audit;
  }

  // 1. Audit Auth Screen across all 4 viewports
  for (const vp of viewports) {
    await setViewport(vp);
    const t0 = Date.now();
    await client.send('Page.navigate', { url: `${HUB_URL}/hub` });
    await waitForDom('#auth-form');
    await sleep(400);
    tabLatencies.push({ surface: `hub-auth-${vp.name}`, ms: Date.now() - t0 });
    await auditSurface(`hub-auth-${vp.name}`, vp);
    await captureScreenshot(`hub_auth_${vp.name}.png`);
  }

  // Authenticate as Admin on Desktop
  await setViewport(viewports[3]);
  const bootStart = Date.now();
  await evaluate(`
    (async () => {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@ugadocs.ug', password: 'ugadocs-admin' })
      });
      if (!res.ok) throw new Error('Login failed: ' + res.status);
      location.reload();
    })()
  `);
  await sleep(600);
  await waitForDom('#hub-nav:not(.hidden)');
  await sleep(700);
  tabLatencies.push({ surface: 'hub-authenticated-boot-3g', ms: Date.now() - bootStart });

  // 2. Audit All 10 Authenticated Hub Tabs across all 4 viewports
  const tabs = [
    { id: 'docs', name: 'documents' },
    { id: 'migrate', name: 'migration' },
    { id: 'accounts', name: 'accounts' },
    { id: 'organizations', name: 'organizations' },
    { id: 'audit', name: 'audit' },
    { id: 'storage', name: 'storage' },
    { id: 'email', name: 'email' },
    { id: 'groups', name: 'groups' },
    { id: 'notifications', name: 'notifications' },
    { id: 'ai', name: 'ai' },
  ];

  for (const vp of viewports) {
    await setViewport(vp);
    for (const tab of tabs) {
      const t0 = Date.now();
      await evaluate(`
        (() => {
          const tabBtn = document.querySelector('[data-tab="${tab.id}"]');
          if (tabBtn) tabBtn.click();
        })()
      `);
      await sleep(750);
      tabLatencies.push({ surface: `hub-${tab.name}-${vp.name}`, ms: Date.now() - t0 });
      await auditSurface(`hub-${tab.name}-${vp.name}`, vp);
      await captureScreenshot(`hub_${tab.name}_${vp.name}.png`);
    }
  }

  // 3. Audit Key Modals on mobile-375 and desktop-1280
  const modalTargets = [
    {
      name: 'share_modal',
      tab: 'docs',
      openExpr: `document.querySelector('.share-btn')?.click()`,
      modalId: 'share-modal',
      closeExpr: `document.getElementById('share-modal-close')?.click()`,
    },
    {
      name: 'doc_activity_modal',
      tab: 'docs',
      openExpr: `document.querySelector('.activity-btn')?.click()`,
      modalId: 'doc-activity-modal',
      closeExpr: `document.getElementById('doc-activity-close')?.click()`,
    },
    {
      name: 'user_edit_modal',
      tab: 'accounts',
      openExpr: `document.querySelector('.edit-user-btn')?.click()`,
      modalId: 'user-edit-modal',
      closeExpr: `document.getElementById('user-edit-cancel')?.click()`,
    },
    {
      name: 'org_onboard_modal',
      tab: 'organizations',
      openExpr: `document.getElementById('open-onboard-org-btn')?.click()`,
      modalId: 'org-onboard-modal',
      closeExpr: `document.getElementById('org-onboard-close')?.click()`,
    },
  ];

  for (const vp of [viewports[0], viewports[3]]) {
    await setViewport(vp);
    for (const m of modalTargets) {
      await evaluate(`document.querySelector('[data-tab="${m.tab}"]')?.click()`);
      await sleep(500);
      await evaluate(m.openExpr);
      await sleep(450);
      const vis = await evaluate(`
        (() => {
          const el = document.getElementById('${m.modalId}');
          if (!el) return { exists: false, visible: false };
          const st = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return {
            exists: true,
            display: st.display,
            visible: st.display !== 'none' && rect.width > 0 && rect.height > 0,
            hasHiddenClass: el.classList.contains('hidden'),
          };
        })()
      `);
      modalChecks.push({ modal: m.name, viewport: vp.name, ...vis });
      await auditSurface(`hub-${m.name}-${vp.name}`, vp);
      await captureScreenshot(`hub_${m.name}_${vp.name}.png`);
      await evaluate(m.closeExpr);
      await sleep(250);
    }
  }

  // 4. Audit Editor Page across all 4 viewports
  for (const vp of viewports) {
    await setViewport(vp);
    await client.send('Page.navigate', { url: `${HUB_URL}/editor.html` });
    await waitForDom('#documentChrome', 30000);
    await sleep(1200);
    await auditSurface(`editor-${vp.name}`, vp);
    await captureScreenshot(`editor_${vp.name}.png`);
  }

  // 5. Audit Invite Page across mobile-375 and desktop-1280
  for (const vp of [viewports[0], viewports[3]]) {
    await setViewport(vp);
    await client.send('Page.navigate', { url: `${HUB_URL}/invite.html?doc_id=sample&role=editor&token=mock-token` });
    await waitForDom('body', 20000, true);
    await sleep(500);
    await auditSurface(`invite-${vp.name}`, vp);
    await captureScreenshot(`invite_${vp.name}.png`);
  }

  client.close();
  chromeProcess.kill();
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {}

  const report = {
    mode: MODE,
    timestamp: new Date().toISOString(),
    overflowIssuesCount: overflowIssues.length,
    overflowIssues,
    navOverflowAtDesktop: navOverflowChecks,
    modalChecks,
    brokenModals: modalChecks.filter((m) => !m.visible),
    touchTargetIssuesCount: touchTargetIssues.length,
    touchTargetIssues,
    tabLatencies,
    consoleErrors,
  };

  console.log('\n--- AUDIT COMPLETE ---');
  console.log(`Overflow issues: ${overflowIssues.length}`);
  console.log(`Desktop nav overflow issues: ${navOverflowChecks.length}`);
  console.log(`Broken/invisible modals: ${report.brokenModals.length}`);
  console.log(`Touch surfaces with <36px controls: ${touchTargetIssues.length}`);
  fs.writeFileSync(path.join(OUTPUT_DIR, 'overflow_report.json'), JSON.stringify(overflowIssues, null, 2));
  fs.writeFileSync(path.join(OUTPUT_DIR, 'audit_report.json'), JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('Audit script failed:', err);
  process.exit(1);
});
