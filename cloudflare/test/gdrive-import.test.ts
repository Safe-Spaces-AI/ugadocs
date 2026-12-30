// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from "vitest";
import {
  DOCX_MIME,
  GOOGLE_DOC_MIME,
  fetchGoogleDriveDocument,
  handleGoogleDriveConfig,
  handleGoogleDriveImportRequest,
  handleGoogleDriveListRequest,
  handleGoogleDriveSaveRequest,
  listGoogleDriveFiles,
  parseGoogleDriveInput,
} from "../src/gdrive.ts";

describe("Google Drive URL/ID parser and SSRF protection", () => {
  it("parses valid Google Docs, Google Drive URLs, and bare file IDs", () => {
    expect(
      parseGoogleDriveInput("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit"),
    ).toEqual({
      kind: "google-doc",
      fileId: "1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
    });

    expect(
      parseGoogleDriveInput("https://drive.google.com/file/d/1XyZ_9876543210-abcdEFGH/view?usp=sharing"),
    ).toEqual({
      kind: "drive-file",
      fileId: "1XyZ_9876543210-abcdEFGH",
    });

    expect(
      parseGoogleDriveInput("https://drive.google.com/open?id=1OpenIdExample_1234567890"),
    ).toEqual({
      kind: "drive-file",
      fileId: "1OpenIdExample_1234567890",
    });

    expect(parseGoogleDriveInput("1BareDriveFileId_1234567890")).toEqual({
      kind: "drive-file",
      fileId: "1BareDriveFileId_1234567890",
    });
  });

  it("rejects arbitrary hosts, non-HTTPS schemes, credentials, ports, and SSRF payloads", () => {
    const maliciousInputs = [
      "",
      "   ",
      "http://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit",
      "https://evil.example.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
      "https://docs.google.com.evil.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
      "https://docs.google.com@127.0.0.1/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
      "https://docs.google.com:8443/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
      "http://169.254.169.254/latest/meta-data/",
      "file:///etc/passwd",
      "../../../etc/passwd",
      "https://drive.google.com/open?id=../../secret",
      "short",
    ];
    for (const input of maliciousInputs) {
      expect(parseGoogleDriveInput(input), `should reject: ${input}`).toBeNull();
    }
  });
});

describe("Google Drive document fetcher", () => {
  it("exports public Google Docs as DOCX and streams bytes directly", async () => {
    const docxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(
        "https://docs.google.com/document/d/1PublicDocId_1234567890/export?format=docx",
      );
      return new Response(docxBytes, {
        status: 200,
        headers: {
          "Content-Type": DOCX_MIME,
          "Content-Disposition": 'attachment; filename="Board Report.docx"',
        },
      });
    });

    const target = parseGoogleDriveInput(
      "https://docs.google.com/document/d/1PublicDocId_1234567890/edit",
    )!;
    const result = await fetchGoogleDriveDocument(target, {
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.filename).toBe("Board Report.docx");
      expect(result.contentType).toBe(DOCX_MIME);
      const streamed = new Uint8Array(await new Response(result.body).arrayBuffer());
      expect(Array.from(streamed)).toEqual(Array.from(docxBytes));
    }
  });

  it("fetches private Google Drive files via Drive API v3 with OAuth Bearer token", async () => {
    const payload = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xaa, 0xbb]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(
        "https://www.googleapis.com/drive/v3/files/1PrivateFileId_9876543210?alt=media",
      );
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer ya29.test-oauth-token");
      return new Response(payload, {
        status: 200,
        headers: {
          "Content-Type": DOCX_MIME,
          "Content-Disposition": "attachment; filename*=UTF-8''Quarterly%20Plan.docx",
        },
      });
    });

    const target = parseGoogleDriveInput(
      "https://drive.google.com/file/d/1PrivateFileId_9876543210/view",
    )!;
    const result = await fetchGoogleDriveDocument(target, {
      accessToken: "ya29.test-oauth-token",
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.filename).toBe("Quarterly Plan.docx");
      const streamed = new Uint8Array(await new Response(result.body).arrayBuffer());
      expect(Array.from(streamed)).toEqual(Array.from(payload));
    }
  });

  it("returns 403 when Google returns an HTML login page for a private file", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response("<html><body>Sign in</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    });

    const target = parseGoogleDriveInput("1PrivateDocNoToken_123456")!;
    const result = await fetchGoogleDriveDocument(target, {
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.code).toBe("gdrive_auth_required");
    }
  });
});

describe("Google Drive HTTP route handlers", () => {
  it("reports GOOGLE_CLIENT_ID configuration on GET /api/v1/import/google-drive/config", async () => {
    const unconfiguredRes = handleGoogleDriveConfig({});
    expect(unconfiguredRes.status).toBe(200);
    expect(await unconfiguredRes.json()).toEqual({ configured: false, clientId: null });

    const configuredRes = handleGoogleDriveConfig({
      GOOGLE_CLIENT_ID: "12345.apps.googleusercontent.com",
    });
    expect(configuredRes.status).toBe(200);
    expect(await configuredRes.json()).toEqual({
      configured: true,
      clientId: "12345.apps.googleusercontent.com",
    });
  });

  it("rejects unauthenticated POST /api/v1/import/google-drive with 401", async () => {
    const res = await handleGoogleDriveImportRequest(
      new Request("https://ugadocs.dev/api/v1/import/google-drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://docs.google.com/document/d/1PublicDocId_1234567890/edit",
        }),
      }),
      {
        authorize: async () => ({
          ok: false,
          response: Response.json(
            { error: { code: "unauthorized", message: "Authentication required." } },
            { status: 401 },
          ),
        }),
      },
    );
    expect(res.status).toBe(401);
  });

  it("streams imported DOCX bytes with filename header for authenticated requests", async () => {
    const docxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02]);
    const fetchMock = vi.fn(async () =>
      new Response(docxBytes, {
        status: 200,
        headers: {
          "Content-Type": DOCX_MIME,
          "Content-Disposition": 'attachment; filename="Imported.docx"',
        },
      }),
    );

    const res = await handleGoogleDriveImportRequest(
      new Request("https://ugadocs.dev/api/v1/import/google-drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://docs.google.com/document/d/1PublicDocId_1234567890/edit",
        }),
      }),
      {
        authorize: async () => ({ ok: true, rateHeaders: { "X-RateLimit-Remaining": "99" } }),
        fetchFn: fetchMock as unknown as typeof fetch,
      },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("X-Ugadocs-Import-Filename")).toBe("Imported.docx");
    expect(res.headers.get("X-Ugadocs-Import-Source")).toBe("google-drive");
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("99");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual(Array.from(docxBytes));
  });
});

describe("Google Drive file listing", () => {
  it("lists non-trashed supported document files with query and pagination", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      expect(url.origin + url.pathname).toBe("https://www.googleapis.com/drive/v3/files");
      const q = url.searchParams.get("q") || "";
      expect(q).toContain("trashed = false");
      expect(q).toContain(GOOGLE_DOC_MIME);
      expect(q).toContain(DOCX_MIME);
      expect(q).toContain("application/pdf");
      expect(q).toContain("name contains 'Q4\\'s Plan'");
      expect(url.searchParams.get("fields")).toBe(
        "nextPageToken,files(id,name,mimeType,modifiedTime,size)",
      );
      expect(url.searchParams.get("pageSize")).toBe("50");
      expect(url.searchParams.get("pageToken")).toBe("tok_page_2");
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer ya29.list-token");
      return Response.json({
        files: [
          {
            id: "1DocA_1234567890",
            name: "Q4's Plan",
            mimeType: GOOGLE_DOC_MIME,
            modifiedTime: "2026-12-28T10:00:00Z",
          },
          {
            id: "1DocB_1234567890",
            name: "Budget.docx",
            mimeType: DOCX_MIME,
            modifiedTime: "2026-12-27T09:00:00Z",
            size: "42000",
          },
        ],
        nextPageToken: "tok_page_3",
      });
    });

    const result = await listGoogleDriveFiles("ya29.list-token", {
      query: "Q4's Plan",
      pageToken: "tok_page_2",
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.files).toHaveLength(2);
      expect(result.files[0].id).toBe("1DocA_1234567890");
      expect(result.files[1].size).toBe("42000");
      expect(result.nextPageToken).toBe("tok_page_3");
    }
  });

  it("rejects missing accessToken with 400", async () => {
    const result = await listGoogleDriveFiles("   ");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.code).toBe("missing_access_token");
    }
  });

  it("handles POST /api/v1/import/google-drive/list auth and response", async () => {
    const unauthRes = await handleGoogleDriveListRequest(
      new Request("https://ugadocs.dev/api/v1/import/google-drive/list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken: "ya29.test" }),
      }),
      {
        authorize: async () => ({
          ok: false,
          response: Response.json(
            { error: { code: "unauthorized", message: "Authentication required." } },
            { status: 401 },
          ),
        }),
      },
    );
    expect(unauthRes.status).toBe(401);

    const fetchMock = vi.fn(async () =>
      Response.json({
        files: [
          {
            id: "1ListDoc_1234567890",
            name: "Report.pdf",
            mimeType: "application/pdf",
          },
        ],
      }),
    );

    const okRes = await handleGoogleDriveListRequest(
      new Request("https://ugadocs.dev/api/v1/import/google-drive/list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken: "ya29.valid" }),
      }),
      {
        authorize: async () => ({ ok: true, rateHeaders: { "X-RateLimit-Remaining": "98" } }),
        fetchFn: fetchMock as unknown as typeof fetch,
      },
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("X-RateLimit-Remaining")).toBe("98");
    expect(await okRes.json()).toEqual({
      files: [
        {
          id: "1ListDoc_1234567890",
          name: "Report.pdf",
          mimeType: "application/pdf",
        },
      ],
      nextPageToken: null,
    });
  });
});

describe("Direct edge-to-edge Google Drive save (POST /api/v1/import/google-drive/save)", () => {
  it("rejects unauthenticated requests with 401", async () => {
    const res = await handleGoogleDriveSaveRequest(
      new Request("https://ugadocs.dev/api/v1/import/google-drive/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://docs.google.com/document/d/1PublicDocId_1234567890/edit",
          workspaceId: "ws_team",
        }),
      }),
      {
        authorize: async () => ({
          ok: false,
          response: Response.json(
            { error: { code: "unauthorized", message: "Authentication required." } },
            { status: 401 },
          ),
        }),
        resolveWorkspace: async () => ({ ok: true, workspaceId: "ws_team" }),
        createDocument: vi.fn(),
      },
    );
    expect(res.status).toBe(401);
  });

  it("rejects unauthorized workspace access with 403", async () => {
    const createDocument = vi.fn();
    const res = await handleGoogleDriveSaveRequest(
      new Request("https://ugadocs.dev/api/v1/import/google-drive/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://docs.google.com/document/d/1PublicDocId_1234567890/edit",
          workspaceId: "ws_restricted",
        }),
      }),
      {
        authorize: async () => ({
          ok: true,
          rateHeaders: { "X-RateLimit-Remaining": "99" },
          principal: { id: "user_1", name: "Viewer" },
        }),
        resolveWorkspace: async () => ({
          ok: false,
          response: Response.json(
            { error: { code: "workspace_forbidden", message: "Editor role required." } },
            { status: 403 },
          ),
        }),
        createDocument,
      },
    );
    expect(res.status).toBe(403);
    expect(createDocument).not.toHaveBeenCalled();
  });

  it("rejects invalid Google Drive URL with 400", async () => {
    const createDocument = vi.fn();
    const res = await handleGoogleDriveSaveRequest(
      new Request("https://ugadocs.dev/api/v1/import/google-drive/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://evil.example.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
          workspaceId: "ws_team",
        }),
      }),
      {
        authorize: async () => ({
          ok: true,
          rateHeaders: { "X-RateLimit-Remaining": "99" },
          principal: { id: "user_1", name: "Editor" },
        }),
        resolveWorkspace: async (wsId) => ({ ok: true, workspaceId: wsId }),
        createDocument,
      },
    );
    expect(res.status).toBe(400);
    expect(createDocument).not.toHaveBeenCalled();
  });

  it("fetches bytes at the edge and persists directly with folder tag, returning 201", async () => {
    const docxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x10, 0x20]);
    const fetchMock = vi.fn(async () =>
      new Response(docxBytes, {
        status: 200,
        headers: {
          "Content-Type": DOCX_MIME,
          "Content-Disposition": 'attachment; filename="Q4 Strategy.docx"',
        },
      }),
    );

    const createDocument = vi.fn(async (input) => {
      expect(input.workspaceId).toBe("ws_team_resolved");
      expect(input.title).toBe("Q4 Strategy");
      expect(input.format).toBe("docx");
      expect(input.tags).toEqual(["google-drive"]);
      expect(Array.from(input.contentBytes)).toEqual(Array.from(docxBytes));
      return {
        id: "doc_edge_123",
        roomId: "room_edge_456",
        title: input.title,
        workspaceId: input.workspaceId,
        tags: input.tags,
        revision: 1,
      };
    });

    const res = await handleGoogleDriveSaveRequest(
      new Request("https://ugadocs.dev/api/v1/import/google-drive/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileId: "1PrivateFileId_9876543210",
          accessToken: "ya29.edge-save-token",
          workspaceId: "ws_team",
          folder: "google-drive",
        }),
      }),
      {
        authorize: async () => ({
          ok: true,
          rateHeaders: { "X-RateLimit-Remaining": "95" },
          principal: { id: "user_1", name: "Editor" },
        }),
        resolveWorkspace: async () => ({ ok: true, workspaceId: "ws_team_resolved" }),
        createDocument,
        fetchFn: fetchMock as unknown as typeof fetch,
      },
    );

    expect(res.status).toBe(201);
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("95");
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual({
      ok: true,
      document: {
        id: "doc_edge_123",
        roomId: "room_edge_456",
        title: "Q4 Strategy",
        workspaceId: "ws_team_resolved",
        tags: ["google-drive"],
        revision: 1,
      },
    });
  });
});
