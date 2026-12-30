import {
  fetchWithTimeout,
  importDocumentAsDocx,
  saveDocumentToCloud,
} from "./ugadocs_cloud.mjs";
import { downloadBytes } from "./save_formats.mjs";
import { t } from "./i18n.mjs";
import { wireGoogleDrivePicker } from "./ugadocs_gdrive_picker.mjs";
import {
  buildExistingDocUrl,
  extractDocumentList,
  findDuplicateDoc,
} from "./ugadocs_import_dedup.mjs";

let activeCloudAuth = null;

async function persistUgadocsDocument({ authHeaders, meData, force = false, workspaceId = "", tags = undefined } = {}) {
  const api = window.__ugadocsEditorApi;
  if (!api || !api.isLoaded()) throw new Error("Document is still loading.");
  const titleEl = document.getElementById("docTitle");
  const title = (titleEl && titleEl.value && titleEl.value.trim()) || "Untitled Document";
  const params = new URLSearchParams(window.location.search);
  const docId = params.get("document") || "";
  const wsId = workspaceId || meData?.workspaces?.[0]?.id || "default";

  const result = await saveDocumentToCloud({
    api,
    title,
    docId,
    baseRevision: window.__ugadocsCloudRevision,
    authHeaders,
    workspaceId: wsId,
    tags,
  });

  if (!result.ok) return result;

  if (result.revision) window.__ugadocsCloudRevision = Number(result.revision);

  if (result.created) {
    const nextUrl =
      "/editor.html?room=" + encodeURIComponent(result.roomId) + "&document=" + encodeURIComponent(result.docId);
    window.history.replaceState({}, "", nextUrl);
    window.dispatchEvent(new Event("ugadocs:room-created"));
    api.connectCloudRoom?.({
      origin: window.location.origin,
      authHeaders,
      user: meData?.user || meData?.principal,
      roomId: result.roomId,
      revision: 0,
    });
  } else if (force && result.roomId && !api.isCollabActive?.()) {
    api.connectCloudRoom?.({
      origin: window.location.origin,
      authHeaders,
      user: meData?.user || meData?.principal,
      roomId: result.roomId,
    });
  }

  if ((titleEl?.value?.trim() || "Untitled Document") === title) {
    result.acknowledge?.();
  }
  return result;
}

(function wireUgadocsShare() {
  const shareBtn = document.getElementById("ugEditorShareBtn");
  const dlg = document.getElementById("ugShareDialog");
  const closeBtn = document.getElementById("ugShareClose");
  const submitBtn = document.getElementById("ugShareSubmit");
  const copyBtn = document.getElementById("ugShareCopyBtn");
  const statusEl = document.getElementById("ugShareStatus");
  if (!shareBtn || !dlg) return;
  let lastShareUrl = "";
  let cachedAuth = null;
  let cachedAuthAt = 0;
  const getToken = () => { try { return localStorage.getItem("opendoc.hub.token") || localStorage.getItem("ugadocs_token") || ""; } catch { return ""; } };
  const requireSignedIn = async () => {
    const token = getToken();
    if (cachedAuth && Date.now() - cachedAuthAt < 30000 && cachedAuth.token === token) {
      return cachedAuth;
    }
    const authHeaders = token ? { Authorization: "Bearer " + token } : {};
    const meCheck = await fetchWithTimeout("/api/auth/me", { headers: authHeaders, credentials: "include" }, 12000)
      .then((r) => r.json()).catch(() => null);
    if (!meCheck?.principal || meCheck.principal.kind === "anonymous") {
      statusEl.style.color = "#c73532";
      statusEl.innerHTML = 'Please <a href="/signin?next=' + encodeURIComponent(window.location.pathname + window.location.search) + '" style="color:#176b45;font-weight:600;">sign in</a> to share documents.';
      return null;
    }
    cachedAuth = { token, authHeaders, meCheck };
    cachedAuthAt = Date.now();
    return cachedAuth;
  };
  const resolveShareDocId = async (auth) => {
    const existingDocId = new URLSearchParams(window.location.search).get("document") || "";
    const api = window.__ugadocsEditorApi;
    if (/^doc_[a-zA-Z0-9_-]+$/.test(existingDocId) && typeof api?.isDirty === "function" && !api.isDirty()) {
      return { ok: true, docId: existingDocId };
    }
    return persistUgadocsDocument({ authHeaders: auth.authHeaders, meData: auth.meCheck, force: true });
  };
  shareBtn.addEventListener("click", () => { statusEl.textContent = ""; statusEl.style.color = "#176b45"; dlg.showModal(); });
  closeBtn.addEventListener("click", () => dlg.close());
  const historyPanel = document.getElementById("ugShareHistory");
  const grantList = historyPanel.querySelector("div");
  dlg.addEventListener("close", () => {
    historyPanel.open = false;
    grantList.replaceChildren();
  });
  historyPanel.addEventListener("toggle", async () => {
    if (!historyPanel.open) return;
    const doc = new URLSearchParams(location.search).get("document");
    if (!doc) {
      grantList.textContent = "Reopen the saved document to manage invitations.";
      return;
    }
    grantList.textContent = "Loading invitations…";
    const endpoint = "/api/v1/documents/" + encodeURIComponent(doc) + "/grants";
    try {
      const auth = await requireSignedIn();
      if (!auth) return;
      const headers = auth.authHeaders;
      const response = await fetchWithTimeout(endpoint, { headers, credentials: "include", cache: "no-store" }, 12000);
      if (response.status === 403) {
        grantList.textContent = "Only the document owner can view or manage invitations.";
        return;
      }
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!historyPanel.open || new URLSearchParams(location.search).get("document") !== doc) return;
      grantList.textContent = data.more ? "Showing the latest 100 invitations." : data.grants.length ? "" : "No invitations.";
      for (const grant of data.grants) {
        const row = document.createElement("p");
        row.textContent = grant.invited_email + " · " + grant.role + " · " + grant.status +
          " · " + new Date(grant.expires_at).toLocaleDateString() + " ";
        if (!["revoked", "expired"].includes(grant.status)) {
          const revoke = document.createElement("button");
          revoke.type = "button";
          revoke.textContent = "Revoke";
          revoke.onclick = async () => {
            revoke.disabled = true;
            try {
              const result = await fetchWithTimeout(endpoint + "/" + encodeURIComponent(grant.id), { method: "DELETE", headers, credentials: "include" }, 12000);
              if (!result.ok) throw new Error();
              row.textContent = grant.invited_email + " · revoked";
            } catch {
              revoke.disabled = false;
              statusEl.textContent = "Revocation could not be confirmed.";
            }
          };
          row.append(revoke);
        }
        grantList.append(row);
      }
    } catch (err) {
      grantList.textContent = err?.message || "Could not load invitations. Owner access is required.";
    }
  });
  copyBtn.addEventListener("click", async () => {
    if (!window.confirm("Allow anyone signed in with the link to access this document at the selected permission without expiry?")) return;
    lastShareUrl = "";
    copyBtn.disabled = true;
    try {
      if (!lastShareUrl) {
        const auth = await requireSignedIn();
        if (!auth) return;
        statusEl.style.color = "#5c6b63";
        statusEl.textContent = "Preparing share link...";
        const saved = await resolveShareDocId(auth);
        if (!saved.ok) throw new Error("You do not have permission to save changes before sharing.");
        const role = document.getElementById("ugShareRole").value;
        const res = await fetchWithTimeout("/api/v1/documents/" + encodeURIComponent(saved.docId) + "/share", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...auth.authHeaders },
          credentials: "include",
          body: JSON.stringify({ role, enableLink: true }),
        }, 20000);
        const data = await res.json().catch(() => null);
        if (res.status === 403) throw new Error(t("ug.share.ownerOnly"));
        if (!res.ok) throw new Error(data?.error?.message || "Could not create share link.");
        lastShareUrl = data.documentUrl || window.location.href;
      }
      try { await navigator.clipboard.writeText(lastShareUrl); statusEl.style.color = "#176b45"; statusEl.textContent = "Share link copied to clipboard."; }
      catch { statusEl.style.color = "#176b45"; statusEl.textContent = lastShareUrl; }
    } catch (err) {
      statusEl.style.color = "#c73532";
      statusEl.textContent = err.message;
    } finally {
      copyBtn.disabled = false;
    }
  });
  submitBtn.addEventListener("click", async () => {
    const auth = await requireSignedIn();
    if (!auth) return;
    const { authHeaders } = auth;
    const emails = document.getElementById("ugShareEmails").value.split(/[,\s]+/).map((e) => e.trim()).filter(Boolean);
    const days = Number(document.getElementById("ugShareDays").value);
    if (!emails.length || emails.length > 20 || !Number.isInteger(days) || days < 1 || days > 90) {
      statusEl.textContent = "Enter 1 to 20 addresses and a duration of 1 to 90 days.";
      return;
    }
    const role = document.getElementById("ugShareRole").value;
    const message = document.getElementById("ugShareNote").value.trim();
    submitBtn.disabled = true;
    statusEl.style.color = "#5c6b63";
    statusEl.textContent = "Sharing document...";
    try {
      const headers = { "Content-Type": "application/json", ...authHeaders };
      const saved = await resolveShareDocId(auth);
      const docId = saved.docId;
      if (!saved.ok || !docId) throw new Error("Could not save document before sharing. Check your access and the latest version.");
      const res = await fetchWithTimeout("/api/v1/documents/" + encodeURIComponent(docId) + "/share", {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({ emails, days, role, message: message || undefined }),
      }, 20000);
      const data = await res.json().catch(() => null);
      if (res.status === 403) throw new Error(t("ug.share.ownerOnly"));
      if (!res.ok) throw new Error(data?.error?.message || "Could not share document.");
      const failed = data.emailed.filter((item) => !item.delivered);
      statusEl.style.color = failed.length ? "#a33725" : "#176b45";
      statusEl.textContent = "Submitted " + (data.emailed.length - failed.length) + "/" + data.emailed.length +
        ". " + failed.map((item) => item.email + " (" + item.error + ")").join(", ");
      document.getElementById("ugShareEmails").value = failed.map((item) => item.email).join(", ");
    } catch (err) {
      statusEl.style.color = "#c73532";
      statusEl.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
    }
  });
})();

(function wireUgadocsStarterAndGuestMode() {
  const SAMPLES = {
    letter: {
      filename: "Formal-Letter.html",
      html: "<!doctype html><html><body>" +
        "<p><strong>Your Organisation Name</strong><br/>Plot 12, Kampala Road, Kampala, Uganda<br/>info@organisation.ug &middot; +256 414 000 000</p>" +
        "<p>December 6, 2026</p>" +
        "<p><strong>The Permanent Secretary</strong><br/>Ministry of ICT &amp; National Guidance<br/>P.O. Box 7817, Kampala, Uganda</p>" +
        "<p><strong>RE: PROPOSAL FOR SOVEREIGN DOCUMENT COLLABORATION PILOT</strong></p>" +
        "<p>Dear Sir / Madam,</p>" +
        "<p>We are pleased to submit this letter outlining a 30-day pilot programme for secure, collaborative document authoring hosted on domestic infrastructure.</p>" +
        "<p>Key objectives of the pilot include standardising ministerial templates with typed structured fields, maintaining complete audit trails for all document revisions, and enabling optional local AI assistance without external data egress.</p>" +
        "<p>We would welcome the opportunity to meet with your technical directorate at your earliest convenience to finalise the pilot scope and timeline.</p>" +
        "<p>Yours faithfully,</p>" +
        "<p><strong>Full Name</strong><br/>Director of Digital Operations<br/>Your Organisation Name</p>" +
        "</body></html>",
    },
    "book-cover": {
      filename: "Book-Cover.html",
      html: "<!doctype html><html><body>" +
        "<p style=\"text-align:center;letter-spacing:0.16em;text-transform:uppercase;color:#176b45;\"><strong>FIRST EDITION &middot; 2026</strong></p>" +
        "<p><br/></p>" +
        "<h1 style=\"text-align:center;font-size:32pt;color:#111915;\">THE SOVEREIGN DOCUMENT</h1>" +
        "<h2 style=\"text-align:center;font-size:15pt;color:#55645d;font-weight:normal;\">Architecture, Governance, and Practical Systems for Digital Independence</h2>" +
        "<p><br/><br/><br/></p>" +
        "<p style=\"text-align:center;font-size:12pt;color:#2d3a34;\"><em>A comprehensive guide for engineers, policy leaders, and institutional teams building resilient document platforms.</em></p>" +
        "<p><br/><br/><br/><br/></p>" +
        "<p style=\"text-align:center;font-size:14pt;\"><strong>Author Full Name</strong></p>" +
        "<p style=\"text-align:center;font-size:10.5pt;color:#55645d;\">Published by Kampala Technical Press &middot; ISBN 978-0-000000-00-0</p>" +
        "</body></html>",
    },
    budget: {
      filename: "Budget-Template.html",
      html: "<!doctype html><html><body>" +
        "<h1>FY 2026/27 Project Budget Template</h1>" +
        "<p><strong>Department / Project:</strong> Digital Infrastructure Rollout &nbsp;|&nbsp; <strong>Prepared By:</strong> Finance &amp; Operations &nbsp;|&nbsp; <strong>Currency:</strong> UGX</p>" +
        "<h2>1. Budget Summary</h2>" +
        "<table border=\"1\" cellpadding=\"6\" cellspacing=\"0\" style=\"width:100%;border-collapse:collapse;\">" +
        "<thead><tr><th>Category</th><th>Description</th><th>Estimated (UGX)</th><th>Actual (UGX)</th><th>Variance (UGX)</th></tr></thead>" +
        "<tbody>" +
        "<tr><td>Infrastructure</td><td>Domestic servers, TLS proxy, and MinIO storage nodes</td><td>45,000,000</td><td>42,500,000</td><td>+2,500,000</td></tr>" +
        "<tr><td>Backup &amp; DR</td><td>Secondary site object replication and quarterly DR drills</td><td>18,000,000</td><td>18,000,000</td><td>0</td></tr>" +
        "<tr><td>Local AI Node</td><td>GPU server provisioning for private Ollama / vLLM inference</td><td>32,000,000</td><td>30,200,000</td><td>+1,800,000</td></tr>" +
        "<tr><td>Training</td><td>Staff onboarding workshops for 120 editors and admins</td><td>12,000,000</td><td>11,400,000</td><td>+600,000</td></tr>" +
        "<tr><td>Contingency</td><td>10% operational reserve</td><td>10,700,000</td><td>0</td><td>+10,700,000</td></tr>" +
        "<tr><td><strong>Total</strong></td><td><strong>All Programme Line Items</strong></td><td><strong>117,700,000</strong></td><td><strong>102,100,000</strong></td><td><strong>+15,600,000</strong></td></tr>" +
        "</tbody></table>" +
        "<h2>2. Approval Sign-Off</h2>" +
        "<p><strong>Prepared by:</strong> ________________________ &nbsp;&nbsp; <strong>Approved by:</strong> ________________________ &nbsp;&nbsp; <strong>Date:</strong> 2026-12-06</p>" +
        "</body></html>",
    },
  };

  async function runWhenReady(fn) {
    if (window.__ugadocsEditorApi) return fn(window.__ugadocsEditorApi);
    return new Promise((resolve) => {
      window.addEventListener("ugadocs:editor-ready", () => resolve(fn(window.__ugadocsEditorApi)), { once: true });
    });
  }

  document.querySelectorAll("[data-ug-starter]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const kind = btn.getAttribute("data-ug-starter");
      btn.disabled = true;
      try {
        await runWhenReady(async (api) => {
          if (kind === "blank") {
            await api.newBlankDocument();
          } else if (SAMPLES[kind]) {
            const sample = SAMPLES[kind];
            const bytes = new TextEncoder().encode(sample.html);
            await api.openBytes(bytes, sample.filename);
          }
        });
      } finally {
        btn.disabled = false;
      }
    });
  });

  document.getElementById("ugStarterOpenFileBtn")?.addEventListener("click", () => {
    document.getElementById("file")?.click();
  });

  const banner = document.getElementById("ugGuestBanner");
  const signinLink = document.getElementById("ugGuestSigninLink");
  if (signinLink) {
    signinLink.href = "/signin?next=" + encodeURIComponent(window.location.pathname + window.location.search);
  }
  document.getElementById("ugGuestDismiss")?.addEventListener("click", () => {
    if (banner) banner.hidden = true;
  });

  (async () => {
    if (!banner) return;
    const urlParams = new URLSearchParams(window.location.search);
    const isSharedDocView = urlParams.has("document") || urlParams.has("room");
    const headers = {};
    try {
      const tok = localStorage.getItem("opendoc.hub.token") || localStorage.getItem("ugadocs_token") || "";
      if (tok) headers.Authorization = "Bearer " + tok;
    } catch {}
    try {
      const res = await fetch("/api/auth/me", { headers, credentials: "include" });
      const data = res.ok ? await res.json() : null;
      if (!data?.principal || data.principal.kind === "anonymous") {
        if (!isSharedDocView) banner.hidden = false;
      } else {
        activeCloudAuth = { authHeaders: headers, meData: data };
        initCloudAutoSave(headers, data);
        const orgWs = Array.isArray(data.workspaces) ? data.workspaces.find((w) => w && w.orgAiConfigured) : null;
        void runWhenReady((api) => {
          if (orgWs || data.deploymentOrgAiConfigured) {
            api.connectOrgAi?.({ workspaceId: orgWs?.id || "", authHeaders: headers });
          }
          api.connectCloudRoom?.({
            origin: window.location.origin,
            authHeaders: headers,
            roleHint: urlParams.get("role") || "",
            user: data.user || data.principal,
            roomId: urlParams.get("room") || "",
          });
        });
      }
    } catch {
      if (!isSharedDocView) banner.hidden = false;
    }
  })();

  function initCloudAutoSave(authHeaders, meData) {
    const saveBtn = document.getElementById("ugCloudSaveBtn");
    const saveLbl = document.getElementById("ugCloudSaveLabel");
    if (!saveBtn || !saveLbl) return;
    saveBtn.hidden = false;
    let lastSavedSnapshot = null;
    let conflict = false;
    let saving = false;
    let pendingSave = false;
    let readOnly = false;

    async function saveNow(force) {
      const api = window.__ugadocsEditorApi;
      if (readOnly || !api || !api.isLoaded()) return;
      if (saving) {
        if (force) pendingSave = true;
        return;
      }
      const params = new URLSearchParams(window.location.search);
      const docId = params.get("document") || "";
      const isExistingCloudDoc = Boolean(docId && /^doc_[a-zA-Z0-9_-]+$/.test(docId));
      if (conflict) {
        if (force) window.alert("The cloud version changed. Download your edits, then reopen the latest version to compare before merging.");
        return;
      }
      if (navigator.onLine === false) {
        saveLbl.textContent = "Offline";
        return;
      }
      const docState = document.getElementById("documentState")?.dataset?.state || "";
      if (!force && isExistingCloudDoc && docState !== "edited") return;
      const titleEl = document.getElementById("docTitle");
      const title = (titleEl && titleEl.value && titleEl.value.trim()) || "Untitled Document";
      const content = api.getTextContent() || "";
      const snapshot = title + "\n---\n" + content;
      if (!force && snapshot === lastSavedSnapshot && !api.isDirty?.()) return;
      saving = true;
      saveLbl.textContent = "Saving...";
      try {
        const saved = await persistUgadocsDocument({ authHeaders, meData, force });
        if (saved.conflict) {
          conflict = true;
          saveLbl.textContent = "Review conflict";
          saveBtn.title = "Download a copy before reopening the latest version.";
          return;
        }
        if (saved.readOnly) {
          readOnly = true;
          saveBtn.hidden = true;
          return;
        }
        lastSavedSnapshot = snapshot;
        saveLbl.textContent = api.isDirty?.() ? "Unsaved edits" : "Saved";
      } catch {
        saveLbl.textContent = "Retry Save";
      } finally {
        saving = false;
        if (pendingSave) {
          pendingSave = false;
          void saveNow(true);
        }
      }
    }

    saveBtn.addEventListener("click", () => saveNow(true));
    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        saveNow(true);
      }
    });
    window.addEventListener("offline", () => {
      if (!conflict) saveLbl.textContent = "Offline";
    });
    window.addEventListener("online", () => {
      if (conflict || readOnly) return;
      saveLbl.textContent = "Online";
      if (apiReadyForSync()) void saveNow(false);
    });
    function apiReadyForSync() {
      return window.__ugadocsEditorApi?.isDirty?.() && new URLSearchParams(location.search).has("document");
    }
    setInterval(() => { saveNow(false); }, 15000);
  }

  (function wireUgadocsExport() {
    const exportBtn = document.getElementById("ugExportBtn");
    const dlg = document.getElementById("ugExportDialog");
    const closeBtn = document.getElementById("ugExportClose");
    const statusEl = document.getElementById("ugExportStatus");
    if (!exportBtn || !dlg) return;

    exportBtn.addEventListener("click", () => {
      if (statusEl) statusEl.textContent = "";
      dlg.showModal();
    });
    closeBtn?.addEventListener("click", () => dlg.close());

    dlg.querySelectorAll("[data-ug-export]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const formatKey = btn.getAttribute("data-ug-export");
        const api = window.__ugadocsEditorApi;
        if (!api || !api.isLoaded?.()) {
          if (statusEl) {
            statusEl.style.color = "#c73532";
            statusEl.textContent = t("ug.exportDialog.notReady");
          }
          return;
        }
        btn.disabled = true;
        if (statusEl) {
          statusEl.style.color = "#5c6b63";
          statusEl.textContent = t("ug.exportDialog.exporting");
        }
        try {
          const titleEl = document.getElementById("docTitle");
          const title = (titleEl && titleEl.value && titleEl.value.trim()) || "Untitled Document";
          const result = api.exportFormat(formatKey, { title });
          downloadBytes(result.bytes, result.mimeType, result.filename, document);
          if (statusEl) {
            statusEl.style.color = "#176b45";
            statusEl.textContent = result.filename;
          }
        } catch (err) {
          if (statusEl) {
            statusEl.style.color = "#c73532";
            statusEl.textContent = err?.message || t("ug.exportDialog.failed");
          }
        } finally {
          btn.disabled = false;
        }
      });
    });
  })();

  (function wireUgadocsImport() {
    const importBtn = document.getElementById("ugImportBtn");
    const fileInput = document.getElementById("ugImportFileInput");
    if (!importBtn || !fileInput) return;

    const showDuplicateNotice = (existingDoc) => {
      if (!existingDoc) return;
      let notice = document.getElementById("ugImportDuplicateNotice");
      if (!notice) {
        notice = document.createElement("div");
        notice.id = "ugImportDuplicateNotice";
        notice.setAttribute("role", "status");
        notice.setAttribute("aria-live", "polite");
        notice.style.cssText =
          "position:fixed;bottom:18px;right:18px;z-index:10000;display:flex;align-items:center;gap:10px;max-width:420px;padding:10px 14px;border-radius:10px;border:1px solid #c9ded2;background:#f4faf6;color:#111915;font:13px/1.4 Inter,system-ui,sans-serif;box-shadow:0 8px 24px rgba(17,25,21,0.14);";
        document.body.appendChild(notice);
      }
      notice.textContent = "";
      const text = document.createElement("span");
      text.textContent = t("ug.import.duplicateNotice");
      const link = document.createElement("a");
      link.href = buildExistingDocUrl(existingDoc);
      link.textContent = t("ug.import.openExisting");
      link.style.cssText = "color:#176b45;font-weight:600;text-decoration:underline;white-space:nowrap;";
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.textContent = "×";
      dismiss.setAttribute("aria-label", t("ug.gdriveDialog.close"));
      dismiss.style.cssText =
        "border:0;background:transparent;color:#5c6b63;font-size:16px;line-height:1;cursor:pointer;padding:0 2px;";
      dismiss.addEventListener("click", () => notice.remove());
      notice.appendChild(text);
      notice.appendChild(link);
      notice.appendChild(dismiss);
    };

    const checkLocalImportDuplicate = async (filename) => {
      if (!activeCloudAuth) return null;
      const wsId = activeCloudAuth?.meData?.workspaces?.[0]?.id || "default";
      try {
        const res = await fetchWithTimeout(
          `/api/v1/documents?workspaceId=${encodeURIComponent(wsId)}`,
          {
            method: "GET",
            headers: activeCloudAuth.authHeaders || {},
            credentials: "include",
          },
          8000,
        );
        if (!res.ok) return null;
        const payload = await res.json().catch(() => null);
        return findDuplicateDoc(filename, extractDocumentList(payload));
      } catch {
        return null;
      }
    };

    importBtn.addEventListener("click", () => {
      fileInput.value = "";
      fileInput.click();
    });

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      importBtn.disabled = true;
      const saveLbl = document.getElementById("ugCloudSaveLabel");
      try {
        const [bytes, duplicateDoc] = await Promise.all([
          file.arrayBuffer().then((buf) => new Uint8Array(buf)),
          checkLocalImportDuplicate(file.name),
        ]);
        const importedName = String(file.name || "").trim() || "Untitled Document";
        const titleEl = document.getElementById("docTitle");
        if (titleEl) {
          titleEl.value = importedName;
          titleEl.dispatchEvent(new Event("input", { bubbles: true }));
        }
        await runWhenReady(async (api) => {
          await importDocumentAsDocx({
            api,
            bytes,
            filename: importedName,
            persistToCloud: activeCloudAuth
              ? async () => {
                  const currentTitleEl = document.getElementById("docTitle");
                  if (currentTitleEl && !currentTitleEl.value.trim()) {
                    currentTitleEl.value = importedName;
                  }
                  if (saveLbl) saveLbl.textContent = t("ug.cloudSave.saving");
                  const saved = await persistUgadocsDocument({
                    authHeaders: activeCloudAuth.authHeaders,
                    meData: activeCloudAuth.meData,
                    force: true,
                  });
                  if (saveLbl && saved?.ok) saveLbl.textContent = t("ug.cloudSave.saved");
                  return saved;
                }
              : null,
          });
        });
        if (duplicateDoc) {
          showDuplicateNotice(duplicateDoc);
        }
      } finally {
        importBtn.disabled = false;
      }
    });
  })();

  wireGoogleDrivePicker({
    fetchWithTimeout,
    getAuthHeaders: () => {
      if (activeCloudAuth?.authHeaders?.Authorization) {
        return { Authorization: activeCloudAuth.authHeaders.Authorization };
      }
      try {
        const tok = localStorage.getItem("opendoc.hub.token") || localStorage.getItem("ugadocs_token") || "";
        if (tok) return { Authorization: "Bearer " + tok };
      } catch {}
      return {};
    },
    getWorkspaceId: () => activeCloudAuth?.meData?.workspaces?.[0]?.id || "default",
    getWorkspaces: () => activeCloudAuth?.meData?.workspaces || [],
    onOpenFirstFile: async ({ bytes, filename, workspaceId, tags }) => {
      const saveLbl = document.getElementById("ugCloudSaveLabel");
      const importedName = String(filename || "").trim() || "Untitled Document";
      const titleEl = document.getElementById("docTitle");
      if (titleEl) {
        titleEl.value = importedName;
        titleEl.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await runWhenReady(async (api) => {
        await importDocumentAsDocx({
          api,
          bytes,
          filename: importedName,
          persistToCloud: activeCloudAuth
            ? async () => {
                const currentTitleEl = document.getElementById("docTitle");
                if (currentTitleEl && !currentTitleEl.value.trim()) {
                  currentTitleEl.value = importedName;
                }
                if (saveLbl) saveLbl.textContent = t("ug.cloudSave.saving");
                const saved = await persistUgadocsDocument({
                  authHeaders: activeCloudAuth.authHeaders,
                  meData: activeCloudAuth.meData,
                  force: true,
                  workspaceId,
                  tags,
                });
                if (saveLbl && saved?.ok) saveLbl.textContent = t("ug.cloudSave.saved");
                return saved;
              }
            : null,
        });
      });
    },
  });
})();
    