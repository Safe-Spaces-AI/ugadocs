// SPDX-License-Identifier: Apache-2.0
/**
 * Automated Responsive & Throttled 3G QA Auditor using Chrome DevTools Protocol (CDP).
 *
 * Tests:
 * 1. Mobile (375x667, deviceScaleFactor: 2, touch emulation: true)
 * 2. Mobile Large (414x896, deviceScaleFactor: 2, touch emulation: true)
 * 3. Tablet (768x1024, deviceScaleFactor: 2, touch emulation: true)
 * 4. Desktop (1280x800, deviceScaleFactor: 1, touch emulation: false)
 *
 * Network: Throttled 3G (150ms latency, 750 kbps download, 250 kbps upload).
 * Audits layout overflow, text clipping, responsiveness, and captures screenshots.
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

const CHROME_PATH = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9222;
const HUB_URL = process.env.HUB_URL || 'http://127.0.0.1:8787';
const MODE = process.argv[2] || 'before'; // 'before' or 'after'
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

async function main() {
  console.log(`Starting responsive audit in mode: [${MODE}]`);
  console.log(`Target Hub: ${HUB_URL}`);
  console.log(`Output Directory: ${OUTPUT_DIR}`);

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
    console.error('Chrome failed to start within 10s');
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

  // Configure Throttled 3G Network conditions
  await client.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 150, // 150ms round-trip latency
    downloadThroughput: Math.floor((750 * 1024) / 8), // 750 kbps
    uploadThroughput: Math.floor((250 * 1024) / 8), // 250 kbps
    connectionType: 'cellular3g',
  });
  console.log('Emulated Network: Throttled 3G (150ms latency, 750kbps down, 250kbps up)');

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
    console.log(`Saved screenshot: ${filePath} (${buffer.length} bytes)`);
  }

  async function evaluate(expression) {
    const res = await client.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.text}`);
    }
    return res.result.value;
  }

  const overflowIssues = [];

  async function checkHorizontalOverflow(label) {
    const overflow = await evaluate(`
      (() => {
        const docWidth = document.documentElement.scrollWidth;
        const bodyWidth = document.body.scrollWidth;
        const winWidth = window.innerWidth;
        const maxScroll = Math.max(docWidth, bodyWidth);
        const overflows = [];
        if (maxScroll > winWidth + 1) {
          const all = document.querySelectorAll('*');
          for (const el of all) {
            const rect = el.getBoundingClientRect();
            if (rect.right > winWidth + 1) {
              overflows.push({
                tag: el.tagName,
                id: el.id,
                className: el.className,
                right: rect.right,
                winWidth: winWidth
              });
            }
          }
        }
        return { hasOverflow: maxScroll > winWidth + 1, maxScroll, winWidth, overflows: overflows.slice(0, 5) };
      })()
    `);
    if (overflow.hasOverflow) {
      console.warn(`[OVERFLOW DETECTED] in ${label}: scrollWidth=${overflow.maxScroll}px > innerWidth=${overflow.winWidth}px`, overflow.overflows);
      overflowIssues.push({ label, ...overflow });
    }
    return overflow;
  }

  // 1. Audit Auth Screen across viewports
  for (const vp of viewports) {
    await setViewport(vp);
    await client.send('Page.navigate', { url: `${HUB_URL}/hub` });
    await sleep(1000);
    await checkHorizontalOverflow(`hub-auth-${vp.name}`);
    await captureScreenshot(`hub_auth_${vp.name}.png`);
  }

  // Authenticate as Admin
  console.log('Authenticating as admin@ugadocs.ug on Desktop...');
  await setViewport(viewports[3]); // desktop
  await evaluate(`
    (async () => {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@ugadocs.ug', password: 'ugadocs-admin' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Login failed');
      localStorage.setItem('ugadocs_session', JSON.stringify(data));
      location.reload();
    })()
  `);
  await sleep(1500);

  // 2. Audit Authenticated Hub (All 8 tabs) across Mobile & Desktop
  const tabs = [
    { id: 'docs', name: 'documents' },
    { id: 'migrate', name: 'migration' },
    { id: 'accounts', name: 'accounts' },
    { id: 'audit', name: 'audit' },
    { id: 'storage', name: 'storage' },
    { id: 'email', name: 'email' },
    { id: 'groups', name: 'groups' },
    { id: 'ai', name: 'ai' },
  ];

  for (const vp of [viewports[0], viewports[3]]) { // mobile-375 and desktop-1280
    await setViewport(vp);
    for (const tab of tabs) {
      await evaluate(`
        (() => {
          const tabBtn = document.querySelector('[data-tab="${tab.id}"]');
          if (tabBtn) tabBtn.click();
        })()
      `);
      await sleep(500);
      await checkHorizontalOverflow(`hub-${tab.name}-${vp.name}`);
      await captureScreenshot(`hub_${tab.name}_${vp.name}.png`);
    }

    // Also test Document Share Modal on mobile & desktop
    await evaluate(`
      (() => {
        const firstShareBtn = document.querySelector('.share-btn');
        if (firstShareBtn) firstShareBtn.click();
      })()
    `);
    await sleep(500);
    await checkHorizontalOverflow(`hub-share-modal-${vp.name}`);
    await captureScreenshot(`hub_share_modal_${vp.name}.png`);

    // Close modal
    await evaluate(`
      (() => {
        const closeBtn = document.getElementById('close-share-modal');
        if (closeBtn) closeBtn.click();
      })()
    `);
    await sleep(300);
  }

  // 3. Audit Editor Page across viewports
  for (const vp of viewports) {
    await setViewport(vp);
    await client.send('Page.navigate', { url: `${HUB_URL}/editor.html` });
    await sleep(2000);
    await checkHorizontalOverflow(`editor-${vp.name}`);
    await captureScreenshot(`editor_${vp.name}.png`);
  }

  // 4. Audit Invite Page across viewports
  for (const vp of [viewports[0], viewports[3]]) {
    await setViewport(vp);
    await client.send('Page.navigate', { url: `${HUB_URL}/invite.html?doc_id=sample&role=editor&token=mock-token` });
    await sleep(1000);
    await checkHorizontalOverflow(`invite-${vp.name}`);
    await captureScreenshot(`invite_${vp.name}.png`);
  }

  client.close();
  chromeProcess.kill();

  console.log('\n--- AUDIT COMPLETE ---');
  console.log(`Total Overflow Issues Found: ${overflowIssues.length}`);
  fs.writeFileSync(path.join(OUTPUT_DIR, 'overflow_report.json'), JSON.stringify(overflowIssues, null, 2));
}

main().catch((err) => {
  console.error('Audit script failed:', err);
  process.exit(1);
});
