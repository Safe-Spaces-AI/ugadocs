// SPDX-License-Identifier: Apache-2.0
// Google Drive account selector, file browser, and multi-select batch importer.

import { t } from "./i18n.mjs";
import {
  buildExistingDocUrl,
  detectDuplicateImports,
  extractDocumentList,
} from "./ugadocs_import_dedup.mjs";

const GSI_SCRIPT_URL = "https://accounts.google.com/gsi/client";
const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const PER_FILE_IMPORT_TIMEOUT_MS = 60_000;
const BATCH_CONCURRENCY = 2;
const RETRY_BACKOFF_MS = 800;

function isTransientImportError(err) {
  if (!err) return false;
  const status = Number(err.status || 0);
  if (status >= 500 && status <= 599) return true;
  if (err.name === "AbortError" || err.name === "TimeoutError") return true;
  const msg = String(err.message || "").toLowerCase();
  return (
    msg.includes("took too long") ||
    msg.includes("timed out") ||
    msg.includes("timeout") ||
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    /\b50[0234]\b/.test(msg)
  );
}

function friendlyImportError(err, fallbackKey = "ug.gdriveDialog.failed") {
  if (isTransientImportError(err)) {
    return t("ug.gdriveDialog.serverProblem");
  }
  return err?.message || t(fallbackKey);
}

async function withTransientRetry(fn) {
  try {
    return await fn();
  } catch (err) {
    if (!isTransientImportError(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, RETRY_BACKOFF_MS));
    return await fn();
  }
}

let gsiLoadPromise = null;

function loadGoogleIdentityServices() {
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve(window.google.accounts.oauth2);
  }
  if (gsiLoadPromise) return gsiLoadPromise;
  gsiLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GSI_SCRIPT_URL}"]`);
    if (existing) {
      existing.addEventListener("load", () => {
        if (window.google?.accounts?.oauth2) resolve(window.google.accounts.oauth2);
        else reject(new Error(t("ug.gdriveDialog.authFailed")));
      });
      existing.addEventListener("error", () => reject(new Error(t("ug.gdriveDialog.authFailed"))));
      return;
    }
    const script = document.createElement("script");
    script.src = GSI_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.google?.accounts?.oauth2) resolve(window.google.accounts.oauth2);
      else reject(new Error(t("ug.gdriveDialog.authFailed")));
    };
    script.onerror = () => {
      gsiLoadPromise = null;
      reject(new Error(t("ug.gdriveDialog.authFailed")));
    };
    document.head.appendChild(script);
  });
  return gsiLoadPromise;
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function inferFormatFromFilename(filename) {
  const lower = String(filename || "").toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".odt")) return "odt";
  if (lower.endsWith(".rtf")) return "rtf";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "md";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (lower.endsWith(".txt")) return "txt";
  if (lower.endsWith(".json")) return "json";
  return "docx";
}

function stripExtension(filename) {
  return String(filename || "").replace(/\.(docx|odt|rtf|pdf|md|markdown|html|htm|txt|json)$/i, "") || filename;
}

const NEW_FOLDER_SENTINEL = "__new__";
const DEFAULT_FOLDER = "google-drive";

function collectWorkspaceFolders(docs) {
  const seen = new Set([DEFAULT_FOLDER]);
  const extras = [];
  if (Array.isArray(docs)) {
    for (const doc of docs) {
      if (!doc || typeof doc !== "object") continue;
      const rawTags = [];
      if (Array.isArray(doc.tags)) {
        rawTags.push(...doc.tags);
      } else if (typeof doc.tags === "string") {
        rawTags.push(...doc.tags.split(","));
      }
      if (typeof doc.folder === "string") {
        rawTags.push(doc.folder);
      }
      for (const item of rawTags) {
        const clean = String(item || "").trim().slice(0, 64);
        if (!clean || clean === NEW_FOLDER_SENTINEL || seen.has(clean)) continue;
        seen.add(clean);
        extras.push(clean);
      }
    }
  }
  extras.sort((a, b) => a.localeCompare(b));
  return [DEFAULT_FOLDER, ...extras];
}

export function wireGoogleDrivePicker({
  fetchWithTimeout,
  getAuthHeaders,
  getWorkspaceId,
  getWorkspaces,
  onOpenFirstFile,
}) {
  const openBtn = document.getElementById("ugGdriveImportBtn");
  const dlg = document.getElementById("ugGdriveDialog");
  const closeBtn = document.getElementById("ugGdriveClose");
  const urlInput = document.getElementById("ugGdriveUrl");
  const submitBtn = document.getElementById("ugGdriveSubmit");
  const statusEl = document.getElementById("ugGdriveStatus");
  const workspaceSelect = document.getElementById("ugGdriveWorkspace");
  const folderSelect = document.getElementById("ugGdriveFolderSelect");
  const folderInput = document.getElementById("ugGdriveFolder");

  const accountBtn = document.getElementById("ugGdriveAccountBtn");
  const accountHint = document.getElementById("ugGdriveAccountHint");
  const browserSection = document.getElementById("ugGdriveBrowser");
  const searchInput = document.getElementById("ugGdriveSearch");
  const skipDuplicatesInput = document.getElementById("ugGdriveSkipDuplicates");
  const selectAllInput = document.getElementById("ugGdriveSelectAll");
  const fileListEl = document.getElementById("ugGdriveFileList");
  const loadMoreBtn = document.getElementById("ugGdriveLoadMore");
  const importSelectedBtn = document.getElementById("ugGdriveImportSelected");

  if (!openBtn || !dlg || !urlInput || !submitBtn) return;

  let gdriveConfig = null;
  let googleAccessToken = "";
  let listedFiles = [];
  let existingDocs = [];
  let duplicateById = new Map();
  let nextPageToken = null;
  let selectedIds = new Set();
  let searchTimer = null;

  const shouldSkipDuplicates = () => Boolean(skipDuplicatesInput && skipDuplicatesInput.checked);

  const setStatus = (text, color = "#176b45") => {
    if (!statusEl) return;
    statusEl.style.color = color;
    statusEl.textContent = text;
  };

  const setStatusWithWorkspaceLink = (text, workspaceId) => {
    if (!statusEl) return;
    statusEl.style.color = "#176b45";
    statusEl.textContent = "";
    const msg = document.createElement("span");
    msg.textContent = text + " ";
    const link = document.createElement("a");
    link.href = `/workspace.html?workspace=${encodeURIComponent(workspaceId || "default")}`;
    link.textContent = t("ug.gdriveDialog.openInWorkspace");
    link.style.color = "#176b45";
    link.style.fontWeight = "600";
    link.style.textDecoration = "underline";
    statusEl.appendChild(msg);
    statusEl.appendChild(link);
  };

  const syncFolderInputVisibility = ({ focusNew = false } = {}) => {
    if (!folderInput || !folderSelect) return;
    const isNew = folderSelect.value === NEW_FOLDER_SENTINEL;
    folderInput.style.display = isNew ? "block" : "none";
    if (isNew) {
      if (folderInput.value === DEFAULT_FOLDER) folderInput.value = "";
      if (focusNew) folderInput.focus();
    } else {
      folderInput.value = folderSelect.value;
    }
  };

  const populateFolders = () => {
    if (!folderSelect) return;
    const prev = folderSelect.value;
    const folders = collectWorkspaceFolders(existingDocs);
    folderSelect.replaceChildren();
    for (const name of folders) {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = name;
      folderSelect.appendChild(opt);
    }
    const newOpt = document.createElement("option");
    newOpt.value = NEW_FOLDER_SENTINEL;
    newOpt.textContent = t("ug.gdriveDialog.createNewFolder");
    folderSelect.appendChild(newOpt);

    if (prev === NEW_FOLDER_SENTINEL || folders.includes(prev)) {
      folderSelect.value = prev;
    } else {
      folderSelect.value = DEFAULT_FOLDER;
    }
    syncFolderInputVisibility();
    updateSelectionUi();
  };

  const getSelectedDestination = () => {
    const wsId =
      (workspaceSelect && workspaceSelect.value) ||
      (typeof getWorkspaceId === "function" ? getWorkspaceId() : "default") ||
      "default";
    let folder = "";
    if (folderSelect && folderSelect.value !== NEW_FOLDER_SENTINEL) {
      folder = folderSelect.value.trim().slice(0, 64);
    } else if (folderInput) {
      folder = folderInput.value.trim().slice(0, 64);
    }
    const tags = folder ? [folder] : [];
    return { workspaceId: wsId, folder, tags };
  };

  const populateWorkspaces = async () => {
    if (!workspaceSelect) return;
    let list = typeof getWorkspaces === "function" ? getWorkspaces() : [];
    if (!Array.isArray(list) || !list.length) {
      try {
        const res = await fetchWithTimeout(
          "/api/auth/me",
          { method: "GET", headers: buildHeaders(), credentials: "include" },
          8000,
        );
        if (res.ok) {
          const me = await res.json().catch(() => null);
          if (Array.isArray(me?.workspaces)) list = me.workspaces;
        }
      } catch {
        // Keep default fallback option.
      }
    }
    if (!Array.isArray(list) || !list.length) return;
    const prev = workspaceSelect.value;
    workspaceSelect.replaceChildren();
    for (const ws of list) {
      const opt = document.createElement("option");
      opt.value = ws.id;
      opt.textContent = ws.name || ws.id;
      workspaceSelect.appendChild(opt);
    }
    if (prev && list.some((w) => w.id === prev)) {
      workspaceSelect.value = prev;
    }
  };

  const buildHeaders = () => {
    const headers = { "Content-Type": "application/json" };
    const auth = typeof getAuthHeaders === "function" ? getAuthHeaders() : {};
    if (auth?.Authorization) headers.Authorization = auth.Authorization;
    return headers;
  };

  const fetchExistingWorkspaceDocs = async (workspaceId) => {
    const wsId = workspaceId || getSelectedDestination().workspaceId || "default";
    try {
      const res = await fetchWithTimeout(
        `/api/v1/documents?workspaceId=${encodeURIComponent(wsId)}`,
        { method: "GET", headers: buildHeaders(), credentials: "include" },
        10000,
      );
      if (!res.ok) {
        existingDocs = [];
      } else {
        const payload = await res.json().catch(() => null);
        existingDocs = extractDocumentList(payload);
      }
    } catch {
      existingDocs = [];
    }
    duplicateById = detectDuplicateImports(listedFiles, existingDocs).byId;
    populateFolders();
    return existingDocs;
  };

  const updateSelectionUi = () => {
    const count = selectedIds.size;
    if (importSelectedBtn) {
      importSelectedBtn.disabled = count === 0;
      const { folder } = getSelectedDestination();
      importSelectedBtn.textContent = folder
        ? t("ug.gdriveDialog.importSelectedToFolder", { count, folder })
        : t("ug.gdriveDialog.importSelected", { count });
    }
    if (selectAllInput) {
      const selectable = shouldSkipDuplicates()
        ? listedFiles.filter((f) => !duplicateById.has(String(f.id)))
        : listedFiles;
      const selectedSelectable = selectable.filter((f) => selectedIds.has(f.id)).length;
      selectAllInput.checked = selectable.length > 0 && selectedSelectable === selectable.length;
      selectAllInput.indeterminate = selectedSelectable > 0 && selectedSelectable < selectable.length;
    }
  };

  const renderFileList = () => {
    if (!fileListEl) return;
    duplicateById = detectDuplicateImports(listedFiles, existingDocs).byId;
    fileListEl.textContent = "";
    if (!listedFiles.length) {
      const empty = document.createElement("div");
      empty.style.padding = "12px";
      empty.style.fontSize = "12.5px";
      empty.style.color = "#5c6b63";
      empty.textContent = t("ug.gdriveDialog.noFiles");
      fileListEl.appendChild(empty);
      updateSelectionUi();
      return;
    }

    for (const file of listedFiles) {
      const existingDoc = duplicateById.get(String(file.id)) || null;
      const row = document.createElement("label");
      row.style.display = "flex";
      row.style.alignItems = "center";
      row.style.gap = "8px";
      row.style.padding = "7px 10px";
      row.style.borderBottom = "1px solid #eef2f0";
      row.style.cursor = "pointer";
      row.style.fontSize = "13px";

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = selectedIds.has(file.id);
      cb.addEventListener("change", () => {
        if (cb.checked) selectedIds.add(file.id);
        else selectedIds.delete(file.id);
        updateSelectionUi();
      });

      const nameSpan = document.createElement("span");
      nameSpan.style.flex = "1";
      nameSpan.style.overflow = "hidden";
      nameSpan.style.textOverflow = "ellipsis";
      nameSpan.style.whiteSpace = "nowrap";
      nameSpan.textContent = file.name;

      row.appendChild(cb);
      row.appendChild(nameSpan);

      if (existingDoc) {
        const badge = document.createElement("span");
        badge.style.fontSize = "11px";
        badge.style.fontWeight = "600";
        badge.style.padding = "2px 6px";
        badge.style.borderRadius = "999px";
        badge.style.background = "#eef6f1";
        badge.style.color = "#176b45";
        badge.style.whiteSpace = "nowrap";
        badge.textContent = t("ug.gdriveDialog.alreadyImported");

        const openLink = document.createElement("a");
        openLink.href = buildExistingDocUrl(existingDoc);
        openLink.target = "_blank";
        openLink.rel = "noopener noreferrer";
        openLink.textContent = t("ug.gdriveDialog.openExisting");
        openLink.style.fontSize = "11.5px";
        openLink.style.fontWeight = "600";
        openLink.style.color = "#176b45";
        openLink.style.textDecoration = "underline";
        openLink.style.whiteSpace = "nowrap";
        openLink.addEventListener("click", (e) => e.stopPropagation());

        row.appendChild(badge);
        row.appendChild(openLink);
      }

      fileListEl.appendChild(row);
    }

    if (loadMoreBtn) {
      loadMoreBtn.style.display = nextPageToken ? "inline-block" : "none";
    }
    updateSelectionUi();
  };

  const fetchDriveFiles = async ({ append = false } = {}) => {
    if (!googleAccessToken) return;
    setStatus(t("ug.gdriveDialog.loadingFiles"), "#5c6b63");
    try {
      const { workspaceId } = getSelectedDestination();
      const [res] = await Promise.all([
        fetchWithTimeout(
          "/api/v1/import/google-drive/list",
          {
            method: "POST",
            headers: buildHeaders(),
            credentials: "include",
            body: JSON.stringify({
              accessToken: googleAccessToken,
              query: searchInput?.value?.trim() || undefined,
              pageToken: append ? nextPageToken || undefined : undefined,
            }),
          },
          20000,
        ),
        fetchExistingWorkspaceDocs(workspaceId),
      ]);
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const err = new Error(data?.error?.message || t("ug.gdriveDialog.listFailed"));
        err.status = res.status;
        throw err;
      }
      const incoming = Array.isArray(data?.files) ? data.files : [];
      listedFiles = append ? [...listedFiles, ...incoming] : incoming;
      nextPageToken = data?.nextPageToken || null;
      if (!append) selectedIds = new Set();
      if (browserSection) browserSection.style.display = "block";
      renderFileList();
      setStatus("", "#176b45");
    } catch (err) {
      setStatus(friendlyImportError(err, "ug.gdriveDialog.listFailed"), "#c73532");
    }
  };

  const ensureConfig = async () => {
    if (gdriveConfig) return gdriveConfig;
    try {
      const res = await fetchWithTimeout(
        "/api/v1/import/google-drive/config",
        { method: "GET", credentials: "include" },
        10000,
      );
      const data = await res.json().catch(() => null);
      gdriveConfig = {
        configured: Boolean(data?.configured && data?.clientId),
        clientId: data?.clientId || null,
      };
    } catch {
      gdriveConfig = { configured: false, clientId: null };
    }
    if (accountBtn) {
      accountBtn.style.display = gdriveConfig.configured ? "inline-flex" : "none";
    }
    if (accountHint) {
      accountHint.textContent = gdriveConfig.configured
        ? t("ug.gdriveDialog.accountHint")
        : t("ug.gdriveDialog.notConfigured");
    }
    if (gdriveConfig.configured) {
      void loadGoogleIdentityServices().catch(() => {});
    }
    return gdriveConfig;
  };

  const chooseGoogleAccount = async () => {
    const cfg = await ensureConfig();
    if (!cfg.configured || !cfg.clientId) {
      setStatus(t("ug.gdriveDialog.notConfigured"), "#c73532");
      return;
    }
    if (accountBtn) accountBtn.disabled = true;
    try {
      const oauth2 = await loadGoogleIdentityServices();
      const token = await new Promise((resolve, reject) => {
        const client = oauth2.initTokenClient({
          client_id: cfg.clientId,
          scope: DRIVE_READONLY_SCOPE,
          callback: (resp) => {
            if (resp?.error || !resp?.access_token) {
              reject(new Error(resp?.error_description || t("ug.gdriveDialog.authFailed")));
              return;
            }
            resolve(resp.access_token);
          },
          error_callback: () => reject(new Error(t("ug.gdriveDialog.authFailed"))),
        });
        client.requestAccessToken({ prompt: "select_account" });
      });
      googleAccessToken = token;
      if (accountBtn) accountBtn.textContent = t("ug.gdriveDialog.switchAccount");
      if (accountHint) {
        accountHint.textContent = t("ug.gdriveDialog.accountConnected");
        accountHint.style.color = "#176b45";
        accountHint.style.fontWeight = "600";
      }
      await fetchDriveFiles({ append: false });
    } catch (err) {
      setStatus(err?.message || t("ug.gdriveDialog.authFailed"), "#c73532");
    } finally {
      if (accountBtn) accountBtn.disabled = false;
    }
  };

  const downloadFromDrive = async ({ url, fileId, accessToken }) => {
    const res = await fetchWithTimeout(
      "/api/v1/import/google-drive",
      {
        method: "POST",
        headers: buildHeaders(),
        credentials: "include",
        body: JSON.stringify({
          ...(url ? { url } : {}),
          ...(fileId ? { fileId } : {}),
          ...(accessToken ? { accessToken } : {}),
        }),
      },
      PER_FILE_IMPORT_TIMEOUT_MS,
    );
    if (!res.ok) {
      const errData = await res.json().catch(() => null);
      const err = new Error(errData?.error?.message || t("ug.gdriveDialog.failed"));
      err.status = res.status;
      throw err;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    const filename = res.headers.get("X-Ugadocs-Import-Filename") || "google-drive-import.docx";
    return { bytes, filename };
  };

  const persistAdditionalFile = async ({ bytes, filename, workspaceId, tags }) => {
    const wsId = workspaceId || (typeof getWorkspaceId === "function" ? getWorkspaceId() : "default") || "default";
    const res = await fetchWithTimeout(
      `/api/v1/documents?workspaceId=${encodeURIComponent(wsId)}`,
      {
        method: "POST",
        headers: buildHeaders(),
        credentials: "include",
        body: JSON.stringify({
          title: stripExtension(filename),
          format: inferFormatFromFilename(filename),
          contentBase64: bytesToBase64(bytes),
          ...(Array.isArray(tags) && tags.length ? { tags } : {}),
        }),
      },
      PER_FILE_IMPORT_TIMEOUT_MS,
    );
    if (!res.ok) {
      const errData = await res.json().catch(() => null);
      const err = new Error(errData?.error?.message || t("ug.gdriveDialog.failed"));
      err.status = res.status;
      throw err;
    }
  };

  const runBatchImport = async () => {
    const selectedTargets = listedFiles.filter((f) => selectedIds.has(f.id));
    if (!selectedTargets.length || !googleAccessToken) return;
    const { workspaceId, tags } = getSelectedDestination();
    const skipDups = shouldSkipDuplicates();
    const skippedCount = skipDups
      ? selectedTargets.filter((f) => duplicateById.has(String(f.id))).length
      : 0;
    const targets = skipDups
      ? selectedTargets.filter((f) => !duplicateById.has(String(f.id)))
      : selectedTargets;

    if (!targets.length) {
      setStatus(t("ug.gdriveDialog.skippedCount", { count: skippedCount }), "#5c6b63");
      selectedIds = new Set();
      renderFileList();
      return;
    }

    if (importSelectedBtn) importSelectedBtn.disabled = true;
    submitBtn.disabled = true;
    let nextIndex = 0;
    let completed = 0;
    let succeeded = 0;
    let failed = 0;
    let openedFirst = false;
    let lastError = null;

    const worker = async () => {
      while (nextIndex < targets.length) {
        const idx = nextIndex++;
        const item = targets[idx];
        setStatus(
          t("ug.gdriveDialog.importingOne", {
            current: Math.min(completed + 1, targets.length),
            total: targets.length,
            name: item.name,
          }),
          "#5c6b63",
        );
        try {
          const { bytes, filename } = await withTransientRetry(() =>
            downloadFromDrive({
              fileId: item.id,
              accessToken: googleAccessToken,
            }),
          );
          const resolvedName = filename || item.name;
          if (!openedFirst) {
            openedFirst = true;
            await withTransientRetry(() =>
              onOpenFirstFile({ bytes, filename: resolvedName, workspaceId, tags }),
            );
          } else {
            await withTransientRetry(() =>
              persistAdditionalFile({ bytes, filename: resolvedName, workspaceId, tags }),
            );
          }
          succeeded += 1;
        } catch (err) {
          failed += 1;
          lastError = err;
        } finally {
          completed += 1;
        }
      }
    };

    try {
      const workers = Array.from(
        { length: Math.min(BATCH_CONCURRENCY, targets.length) },
        () => worker(),
      );
      await Promise.all(workers);

      const skippedSuffix =
        skippedCount > 0 ? " " + t("ug.gdriveDialog.skippedCount", { count: skippedCount }) : "";

      if (succeeded === 0) {
        setStatus(
          friendlyImportError(lastError, "ug.gdriveDialog.failed") + skippedSuffix,
          "#c73532",
        );
      } else if (failed > 0) {
        setStatusWithWorkspaceLink(
          t("ug.gdriveDialog.importedPartial", {
            succeeded,
            total: targets.length,
            failed,
          }) + skippedSuffix,
          workspaceId,
        );
      } else {
        const doneMsg =
          succeeded > 1
            ? t("ug.gdriveDialog.importedMany", { count: succeeded })
            : t("ug.gdriveDialog.importedOne");
        setStatusWithWorkspaceLink(doneMsg + skippedSuffix, workspaceId);
      }
      selectedIds = new Set();
      if (succeeded > 0) {
        await fetchExistingWorkspaceDocs(workspaceId);
      }
      renderFileList();
    } finally {
      submitBtn.disabled = false;
      updateSelectionUi();
    }
  };

  const runUrlImport = async () => {
    const rawUrl = urlInput.value.trim();
    if (!rawUrl) {
      setStatus(t("ug.gdriveDialog.empty"), "#c73532");
      return;
    }
    const { workspaceId, tags } = getSelectedDestination();
    submitBtn.disabled = true;
    setStatus(t("ug.gdriveDialog.importing"), "#5c6b63");
    try {
      const { bytes, filename } = await withTransientRetry(() =>
        downloadFromDrive({
          url: rawUrl,
          accessToken: googleAccessToken || undefined,
        }),
      );
      await onOpenFirstFile({ bytes, filename, workspaceId, tags });
      urlInput.value = "";
      setStatusWithWorkspaceLink(t("ug.gdriveDialog.importedOne"), workspaceId);
    } catch (err) {
      setStatus(friendlyImportError(err, "ug.gdriveDialog.failed"), "#c73532");
    } finally {
      submitBtn.disabled = false;
    }
  };

  openBtn.addEventListener("click", () => {
    setStatus("", "#176b45");
    dlg.showModal();
    void ensureConfig();
    void (async () => {
      await populateWorkspaces();
      await fetchExistingWorkspaceDocs(workspaceSelect?.value);
    })();
  });
  closeBtn?.addEventListener("click", () => dlg.close());
  accountBtn?.addEventListener("click", () => void chooseGoogleAccount());
  importSelectedBtn?.addEventListener("click", () => void runBatchImport());
  loadMoreBtn?.addEventListener("click", () => void fetchDriveFiles({ append: true }));
  workspaceSelect?.addEventListener("change", () => {
    void (async () => {
      await fetchExistingWorkspaceDocs(workspaceSelect.value);
      if (listedFiles.length) renderFileList();
    })();
  });
  folderSelect?.addEventListener("change", () => {
    syncFolderInputVisibility({ focusNew: true });
    updateSelectionUi();
  });
  folderInput?.addEventListener("input", () => {
    updateSelectionUi();
  });
  skipDuplicatesInput?.addEventListener("change", () => {
    updateSelectionUi();
  });
  selectAllInput?.addEventListener("change", () => {
    if (selectAllInput.checked) {
      const skipDups = shouldSkipDuplicates();
      selectedIds = new Set(
        listedFiles
          .filter((f) => !skipDups || !duplicateById.has(String(f.id)))
          .map((f) => f.id),
      );
    } else {
      selectedIds = new Set();
    }
    renderFileList();
  });
  searchInput?.addEventListener("input", () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      void fetchDriveFiles({ append: false });
    }, 300);
  });
  submitBtn.addEventListener("click", () => void runUrlImport());
  urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void runUrlImport();
    }
  });
}
