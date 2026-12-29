// SPDX-License-Identifier: Apache-2.0
// Google Drive / Google Docs import helper with strict URL/ID validation (SSRF-safe)
// and direct binary streaming without Base64 buffering.

export const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";
export const DEFAULT_MAX_IMPORT_BYTES = 25 * 1024 * 1024; // 25 MiB

export const SUPPORTED_GDRIVE_MIME_TYPES = [
  GOOGLE_DOC_MIME,
  DOCX_MIME,
  "application/pdf",
  "application/vnd.oasis.opendocument.text",
  "application/rtf",
  "text/rtf",
  "text/markdown",
  "text/html",
  "text/plain",
] as const;

export interface GoogleDriveListedFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
}

export interface GoogleDriveListOptions {
  query?: string;
  pageToken?: string;
  pageSize?: number;
  fetchFn?: typeof fetch;
}

export type GoogleDriveListResult =
  | {
      ok: true;
      status: 200;
      files: GoogleDriveListedFile[];
      nextPageToken: string | null;
    }
  | {
      ok: false;
      status: 400 | 403 | 502;
      code: string;
      message: string;
    };

const DRIVE_ID_RE = /^[a-zA-Z0-9_-]{10,128}$/;
const DOCS_PATH_RE = /^\/document\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{10,128})(?:\/|$)/;
const DRIVE_FILE_PATH_RE = /^\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{10,128})(?:\/|$)/;

export type GoogleDriveSourceKind = "google-doc" | "drive-file";

export interface ParsedGoogleDriveTarget {
  kind: GoogleDriveSourceKind;
  fileId: string;
}

export interface GoogleDriveImportOptions {
  accessToken?: string;
  fetchFn?: typeof fetch;
  maxBytes?: number;
}

export type GoogleDriveImportResult =
  | {
      ok: true;
      status: 200;
      body: ReadableStream<Uint8Array> | null;
      contentType: string;
      filename: string;
      fileId: string;
      sourceKind: GoogleDriveSourceKind;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 413 | 502;
      code: string;
      message: string;
    };

/**
 * Strictly parses a Google Docs / Google Drive URL or bare Drive file ID.
 * Rejects arbitrary hosts, non-HTTPS schemes, credentials, custom ports, and
 * path traversal to prevent SSRF.
 */
export function parseGoogleDriveInput(raw: string): ParsedGoogleDriveTarget | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;

  // Bare Drive file ID
  if (DRIVE_ID_RE.test(trimmed)) {
    return { kind: "drive-file", fileId: trimmed };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password || parsed.port) return null;

  const host = parsed.hostname.toLowerCase();
  if (host === "docs.google.com") {
    const match = DOCS_PATH_RE.exec(parsed.pathname);
    if (!match?.[1]) return null;
    return { kind: "google-doc", fileId: match[1] };
  }

  if (host === "drive.google.com") {
    const fileMatch = DRIVE_FILE_PATH_RE.exec(parsed.pathname);
    if (fileMatch?.[1]) {
      return { kind: "drive-file", fileId: fileMatch[1] };
    }
    if (parsed.pathname === "/open" || parsed.pathname === "/open/") {
      const id = parsed.searchParams.get("id")?.trim() || "";
      if (DRIVE_ID_RE.test(id)) {
        return { kind: "drive-file", fileId: id };
      }
    }
  }

  return null;
}

function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const starMatch = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/i.exec(header);
  if (starMatch?.[1]) {
    try {
      return decodeURIComponent(starMatch[1].trim());
    } catch {
      return starMatch[1].trim();
    }
  }
  const quotedMatch = /filename\s*=\s*"([^"\r\n]+)"/i.exec(header);
  if (quotedMatch?.[1]) return quotedMatch[1].trim();
  const bareMatch = /filename\s*=\s*([^;\r\n]+)/i.exec(header);
  if (bareMatch?.[1]) return bareMatch[1].trim();
  return null;
}

function sanitizeFilename(name: string, fallback: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\r\n]+/g, "_").trim();
  return cleaned || fallback;
}

/**
 * Fetches a Google Doc (exported as DOCX) or Google Drive file as a direct
 * binary stream. Supports both public/shared links and private files via an
 * optional Google OAuth 2.0 access token.
 */
export async function fetchGoogleDriveDocument(
  target: ParsedGoogleDriveTarget,
  options: GoogleDriveImportOptions = {},
): Promise<GoogleDriveImportResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_IMPORT_BYTES;
  const token = options.accessToken?.trim() || "";
  const encodedId = encodeURIComponent(target.fileId);

  let upstreamUrl: string;
  const headers: Record<string, string> = {
    Accept: `${DOCX_MIME}, application/octet-stream, */*`,
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
    if (target.kind === "google-doc") {
      upstreamUrl = `https://www.googleapis.com/drive/v3/files/${encodedId}/export?mimeType=${encodeURIComponent(DOCX_MIME)}`;
    } else {
      upstreamUrl = `https://www.googleapis.com/drive/v3/files/${encodedId}?alt=media`;
    }
  } else if (target.kind === "google-doc") {
    upstreamUrl = `https://docs.google.com/document/d/${encodedId}/export?format=docx`;
  } else {
    upstreamUrl = `https://drive.google.com/uc?export=download&confirm=t&id=${encodedId}`;
  }

  let upstream: Response;
  try {
    upstream = await fetchFn(upstreamUrl, {
      method: "GET",
      headers,
      redirect: "follow",
    });
  } catch {
    return {
      ok: false,
      status: 502,
      code: "gdrive_fetch_failed",
      message: "Could not reach Google Drive.",
    };
  }

  // If a private Google Doc was referenced via drive.google.com/file/d/<id>,
  // Drive API v3 returns 403 fileNotDownloadable for ?alt=media; retry via /export.
  if (token && target.kind === "drive-file" && upstream.status === 403) {
    const errText = await upstream.text().catch(() => "");
    if (errText.includes("fileNotDownloadable")) {
      const exportUrl = `https://www.googleapis.com/drive/v3/files/${encodedId}/export?mimeType=${encodeURIComponent(DOCX_MIME)}`;
      try {
        upstream = await fetchFn(exportUrl, {
          method: "GET",
          headers,
          redirect: "follow",
        });
      } catch {
        return {
          ok: false,
          status: 502,
          code: "gdrive_fetch_failed",
          message: "Could not export Google Doc from Google Drive.",
        };
      }
    } else {
      return {
        ok: false,
        status: 403,
        code: "gdrive_access_denied",
        message: "Google Drive denied access to this file.",
      };
    }
  }

  if (!upstream.ok) {
    if (upstream.status === 401 || upstream.status === 403) {
      return {
        ok: false,
        status: 403,
        code: "gdrive_access_denied",
        message: "Google Drive denied access. Share the file or provide a Google OAuth token.",
      };
    }
    if (upstream.status === 404) {
      return {
        ok: false,
        status: 404,
        code: "gdrive_not_found",
        message: "Google Drive file not found.",
      };
    }
    return {
      ok: false,
      status: 502,
      code: "gdrive_upstream_error",
      message: `Google Drive returned HTTP ${upstream.status}.`,
    };
  }

  const contentType = (upstream.headers.get("Content-Type") || "").split(";")[0]?.trim().toLowerCase() || "";
  if (contentType === "text/html") {
    return {
      ok: false,
      status: 403,
      code: "gdrive_auth_required",
      message: "This Google Drive file is not publicly accessible. Share it as 'Anyone with the link' or sign in with Google.",
    };
  }

  const contentLengthHeader = upstream.headers.get("Content-Length");
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      return {
        ok: false,
        status: 413,
        code: "file_too_large",
        message: `Imported file exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
      };
    }
  }

  const fallbackName =
    target.kind === "google-doc"
      ? `google-doc-${target.fileId.slice(0, 8)}.docx`
      : `drive-file-${target.fileId.slice(0, 8)}.docx`;
  const rawName = parseContentDispositionFilename(upstream.headers.get("Content-Disposition"));
  const filename = sanitizeFilename(rawName || fallbackName, fallbackName);

  return {
    ok: true,
    status: 200,
    body: upstream.body,
    contentType: contentType || DOCX_MIME,
    filename,
    fileId: target.fileId,
    sourceKind: target.kind,
  };
}

export interface GoogleDriveAuthorizeResult {
  ok: true;
  rateHeaders: Record<string, string>;
}

export interface GoogleDriveAuthorizeDenied {
  ok: false;
  response: Response;
}

export function handleGoogleDriveConfig(env: { GOOGLE_CLIENT_ID?: string }): Response {
  const clientId = (env.GOOGLE_CLIENT_ID || "").trim();
  return Response.json({
    configured: Boolean(clientId),
    clientId: clientId || null,
  });
}

export async function handleGoogleDriveImportRequest(
  request: Request,
  deps: {
    authorize: () => Promise<GoogleDriveAuthorizeResult | GoogleDriveAuthorizeDenied>;
    fetchFn?: typeof fetch;
    maxBytes?: number;
  },
): Promise<Response> {
  const gate = await deps.authorize();
  if (!gate.ok) return gate.response;

  const body = (await request.json().catch(() => ({}))) as {
    url?: string;
    fileId?: string;
    accessToken?: string;
  };
  const rawInput =
    typeof body.url === "string" && body.url.trim()
      ? body.url.trim()
      : typeof body.fileId === "string"
        ? body.fileId.trim()
        : "";

  const target = parseGoogleDriveInput(rawInput);
  if (!target) {
    return Response.json(
      {
        error: {
          code: "invalid_gdrive_url",
          message: "Provide a valid Google Docs or Google Drive URL or file ID.",
        },
      },
      { status: 400 },
    );
  }

  const accessToken =
    typeof body.accessToken === "string" && body.accessToken.trim()
      ? body.accessToken.trim()
      : undefined;

  const result = await fetchGoogleDriveDocument(target, {
    accessToken,
    fetchFn: deps.fetchFn,
    maxBytes: deps.maxBytes,
  });
  if (!result.ok) {
    return Response.json(
      { error: { code: result.code, message: result.message } },
      { status: result.status },
    );
  }

  const safeHeaderName = result.filename.replace(/["\\\r\n]/g, "_");
  const headers = new Headers({
    "Content-Type": result.contentType,
    "Content-Disposition": `attachment; filename="${safeHeaderName}"`,
    "X-Ugadocs-Import-Filename": safeHeaderName,
    "X-Ugadocs-Import-Source": "google-drive",
    "Cache-Control": "no-store",
  });
  for (const [k, v] of Object.entries(gate.rateHeaders)) headers.set(k, v);

  return new Response(result.body, {
    status: 200,
    headers,
  });
}

export type GoogleDriveDocumentFormat = "markdown" | "text" | "html" | "opendoc-json" | "docx";

export interface GoogleDriveSaveWorkspaceGateOk {
  ok: true;
  workspaceId: string;
}

export interface GoogleDriveSaveWorkspaceGateDenied {
  ok: false;
  response: Response;
}

export interface GoogleDriveSavedDocument {
  id: string;
  roomId: string;
  title: string;
  workspaceId: string;
  tags: string[];
  revision: number;
}

function inferDocumentFormat(filename: string, contentType: string): GoogleDriveDocumentFormat {
  const lowerName = filename.toLowerCase();
  const lowerType = contentType.toLowerCase();
  if (lowerName.endsWith(".md") || lowerName.endsWith(".markdown") || lowerType === "text/markdown") {
    return "markdown";
  }
  if (lowerName.endsWith(".html") || lowerName.endsWith(".htm") || lowerType === "text/html") {
    return "html";
  }
  if (lowerName.endsWith(".txt") || lowerType === "text/plain") {
    return "text";
  }
  if (lowerName.endsWith(".json") || lowerType === "application/json") {
    return "opendoc-json";
  }
  return "docx";
}

function stripFileExtension(filename: string): string {
  return (
    filename.replace(/\.(docx|odt|rtf|pdf|md|markdown|html|htm|txt|json)$/i, "").trim() || filename
  );
}

async function readStreamWithLimit(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; code: "file_too_large" }> {
  if (!body) return { ok: true, bytes: new Uint8Array(0) };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, code: "file_too_large" };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: merged };
}

export async function handleGoogleDriveSaveRequest<TPrincipal = unknown>(
  request: Request,
  deps: {
    authorize: () => Promise<
      | (GoogleDriveAuthorizeResult & { principal?: TPrincipal })
      | GoogleDriveAuthorizeDenied
    >;
    resolveWorkspace: (
      workspaceId: string,
      principal: TPrincipal,
    ) => Promise<GoogleDriveSaveWorkspaceGateOk | GoogleDriveSaveWorkspaceGateDenied>;
    createDocument: (input: {
      workspaceId: string;
      title: string;
      contentBytes: Uint8Array;
      format: GoogleDriveDocumentFormat;
      tags: string[];
      filename: string;
      fileId: string;
      principal: TPrincipal;
    }) => Promise<GoogleDriveSavedDocument>;
    fetchFn?: typeof fetch;
    maxBytes?: number;
  },
): Promise<Response> {
  const gate = await deps.authorize();
  if (!gate.ok) return gate.response;

  const body = (await request.json().catch(() => ({}))) as {
    url?: string;
    fileId?: string;
    accessToken?: string;
    workspaceId?: string;
    folder?: string;
    title?: string;
  };

  const requestedWorkspaceId =
    typeof body.workspaceId === "string" && body.workspaceId.trim()
      ? body.workspaceId.trim().slice(0, 100)
      : (request.headers.get("X-Workspace-Id") || "default").trim().slice(0, 100) || "default";

  const wsGate = await deps.resolveWorkspace(requestedWorkspaceId, gate.principal as TPrincipal);
  if (!wsGate.ok) return wsGate.response;

  const rawInput =
    typeof body.url === "string" && body.url.trim()
      ? body.url.trim()
      : typeof body.fileId === "string"
        ? body.fileId.trim()
        : "";

  const target = parseGoogleDriveInput(rawInput);
  if (!target) {
    return Response.json(
      {
        error: {
          code: "invalid_gdrive_url",
          message: "Provide a valid Google Docs or Google Drive URL or file ID.",
        },
      },
      { status: 400 },
    );
  }

  const accessToken =
    typeof body.accessToken === "string" && body.accessToken.trim()
      ? body.accessToken.trim()
      : undefined;
  const maxBytes = deps.maxBytes ?? DEFAULT_MAX_IMPORT_BYTES;

  const result = await fetchGoogleDriveDocument(target, {
    accessToken,
    fetchFn: deps.fetchFn,
    maxBytes,
  });
  if (!result.ok) {
    return Response.json(
      { error: { code: result.code, message: result.message } },
      { status: result.status },
    );
  }

  const read = await readStreamWithLimit(result.body, maxBytes);
  if (!read.ok) {
    return Response.json(
      {
        error: {
          code: "file_too_large",
          message: `Imported file exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
        },
      },
      { status: 413 },
    );
  }

  const format = inferDocumentFormat(result.filename, result.contentType);
  const title =
    typeof body.title === "string" && body.title.trim()
      ? body.title.trim().slice(0, 200)
      : stripFileExtension(result.filename).slice(0, 200);
  const folder = typeof body.folder === "string" ? body.folder.trim().slice(0, 64) : "";
  const tags = folder ? [folder] : [];

  const doc = await deps.createDocument({
    workspaceId: wsGate.workspaceId,
    title,
    contentBytes: read.bytes,
    format,
    tags,
    filename: result.filename,
    fileId: result.fileId,
    principal: gate.principal as TPrincipal,
  });

  const headers = new Headers({
    "Cache-Control": "no-store",
  });
  for (const [k, v] of Object.entries(gate.rateHeaders)) headers.set(k, v);

  return Response.json(
    {
      ok: true,
      document: {
        id: doc.id,
        roomId: doc.roomId,
        title: doc.title,
        workspaceId: doc.workspaceId,
        tags: doc.tags,
        revision: doc.revision,
      },
    },
    { status: 201, headers },
  );
}

/**
 * Lists non-trashed supported document files from Google Drive API v3 using a
 * user's OAuth 2.0 access token.
 */
export async function listGoogleDriveFiles(
  accessToken: string,
  options: GoogleDriveListOptions = {},
): Promise<GoogleDriveListResult> {
  const token = typeof accessToken === "string" ? accessToken.trim() : "";
  if (!token) {
    return {
      ok: false,
      status: 400,
      code: "missing_access_token",
      message: "Provide a Google OAuth access token.",
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const rawPageSize = Number(options.pageSize);
  const pageSize = Number.isInteger(rawPageSize)
    ? Math.max(1, Math.min(100, rawPageSize))
    : 50;

  const mimeClause = SUPPORTED_GDRIVE_MIME_TYPES.map((m) => `mimeType = '${m}'`).join(" or ");
  let q = `trashed = false and (${mimeClause})`;

  const search = typeof options.query === "string" ? options.query.trim() : "";
  if (search) {
    const escaped = search.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    q += ` and name contains '${escaped}'`;
  }

  const url = new URL("https://www.googleapis.com/drive/v3/files");
  url.searchParams.set("q", q);
  url.searchParams.set("fields", "nextPageToken,files(id,name,mimeType,modifiedTime,size)");
  url.searchParams.set("pageSize", String(pageSize));
  url.searchParams.set("orderBy", "modifiedTime desc");
  if (typeof options.pageToken === "string" && options.pageToken.trim()) {
    url.searchParams.set("pageToken", options.pageToken.trim());
  }

  let upstream: Response;
  try {
    upstream = await fetchFn(url.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    });
  } catch {
    return {
      ok: false,
      status: 502,
      code: "gdrive_list_failed",
      message: "Could not reach Google Drive.",
    };
  }

  if (!upstream.ok) {
    if (upstream.status === 401 || upstream.status === 403) {
      return {
        ok: false,
        status: 403,
        code: "gdrive_access_denied",
        message: "Google Drive denied access. Re-authorize your Google account.",
      };
    }
    return {
      ok: false,
      status: 502,
      code: "gdrive_upstream_error",
      message: `Google Drive returned HTTP ${upstream.status}.`,
    };
  }

  const data = (await upstream.json().catch(() => null)) as {
    files?: Array<{
      id?: string;
      name?: string;
      mimeType?: string;
      modifiedTime?: string;
      size?: string;
    }>;
    nextPageToken?: string;
  } | null;

  if (!data || !Array.isArray(data.files)) {
    return {
      ok: false,
      status: 502,
      code: "gdrive_invalid_response",
      message: "Google Drive returned an unexpected file list.",
    };
  }

  const files: GoogleDriveListedFile[] = data.files
    .filter((f) => typeof f?.id === "string" && typeof f?.name === "string")
    .map((f) => ({
      id: f.id!,
      name: f.name!,
      mimeType: typeof f.mimeType === "string" ? f.mimeType : "",
      ...(typeof f.modifiedTime === "string" ? { modifiedTime: f.modifiedTime } : {}),
      ...(typeof f.size === "string" ? { size: f.size } : {}),
    }));

  return {
    ok: true,
    status: 200,
    files,
    nextPageToken: typeof data.nextPageToken === "string" && data.nextPageToken ? data.nextPageToken : null,
  };
}

export async function handleGoogleDriveListRequest(
  request: Request,
  deps: {
    authorize: () => Promise<GoogleDriveAuthorizeResult | GoogleDriveAuthorizeDenied>;
    fetchFn?: typeof fetch;
  },
): Promise<Response> {
  const gate = await deps.authorize();
  if (!gate.ok) return gate.response;

  const body = (await request.json().catch(() => ({}))) as {
    accessToken?: string;
    query?: string;
    pageToken?: string;
    pageSize?: number;
  };

  const accessToken = typeof body.accessToken === "string" ? body.accessToken : "";
  const result = await listGoogleDriveFiles(accessToken, {
    query: body.query,
    pageToken: body.pageToken,
    pageSize: body.pageSize,
    fetchFn: deps.fetchFn,
  });

  if (!result.ok) {
    return Response.json(
      { error: { code: result.code, message: result.message } },
      { status: result.status },
    );
  }

  const headers = new Headers({
    "Cache-Control": "no-store",
  });
  for (const [k, v] of Object.entries(gate.rateHeaders)) headers.set(k, v);

  return Response.json(
    {
      files: result.files,
      nextPageToken: result.nextPageToken,
    },
    { status: 200, headers },
  );
}
