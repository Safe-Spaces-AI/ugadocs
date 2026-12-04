// SPDX-License-Identifier: Apache-2.0

/**
 * Self-contained TypeScript definitions for Ugadocs Code Mode.
 * Agents inspect this once via `codemode_search` / `GET /api/v1/codemode/types`
 * instead of loading dozens of verbose JSON schemas.
 */
export const CODEMODE_TYPE_DEFS = `// Ugadocs Code Mode SDK (https://ugadocs.dev/mcp)
type Role = "viewer" | "commenter" | "suggester" | "editor" | "owner";
type FieldKind =
  | "plainText" | "richText" | "number" | "date" | "checkbox"
  | "dropDownList" | "comboBox" | "email" | "url" | "signature" | "picture";

interface FieldDefinition {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  defaultValue?: string | number | boolean | null;
  value?: string | number | boolean | null;
  options?: string[];
}

interface DocumentRecord {
  id: string;
  workspaceId: string;
  roomId: string;
  title: string;
  content: string;
  revision: number;
  fields: FieldDefinition[];
  tags: string[];
  publicRole: Role | null;
  updatedAt: string;
}

interface CommentRecord {
  id: string;
  documentId: string;
  author: string;
  body: string;
  resolved: boolean;
  createdAt: string;
}

interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string | null;
  kind: "personal" | "team";
  role: Role;
  orgAiConfigured: boolean;
}

interface VersionRecord {
  id: string;
  revision: number;
  name: string;
  sizeBytes: number;
  createdAt: string;
}

declare namespace ugadocs {
  function listWorkspaces(): Promise<{ workspaces: WorkspaceSummary[] }>;
  function listDocuments(args?: { workspaceId?: string; tag?: string }): Promise<{ documents: DocumentRecord[] }>;
  function createDocument(args: { workspaceId?: string; title: string; content?: string; tags?: string[]; publicRole?: Role }): Promise<{ document: DocumentRecord }>;
  function getDocument(args: { workspaceId?: string; documentId: string }): Promise<{ document: DocumentRecord }>;
  function updateDocument(args: { workspaceId?: string; documentId: string; title?: string; content?: string; appendContent?: string; baseRevision?: number }): Promise<{ document: DocumentRecord }>;
  function deleteDocument(args: { documentId: string }): Promise<{ deleted: boolean }>;
  function listVersions(args: { documentId: string }): Promise<{ versions: VersionRecord[] }>;
  function listFields(args: { workspaceId?: string; documentId: string }): Promise<{ fields: FieldDefinition[] }>;
  function extractFields(args: { documentId: string }): Promise<{ fields: FieldDefinition[] }>;
  function upsertFields(args: { workspaceId?: string; documentId: string; fields: FieldDefinition[] }): Promise<{ fields: FieldDefinition[]; revision: number }>;
  function fillFields(args: { workspaceId?: string; documentId: string; values: Record<string, unknown>; format?: "markdown" | "html" | "text" | "ugadocs-json" }): Promise<{ valid: boolean; rendered: string; revision: number }>;
  function addComment(args: { workspaceId?: string; documentId: string; body: string; fieldKey?: string; exact?: string }): Promise<{ comment: CommentRecord }>;
  function listFiles(args?: { query?: string }): Promise<{ files: unknown }>;
  function aiAssist(args: { purpose: string; instruction: string; documentText?: string; workspaceId?: string; provider?: "org" | "openai" | "anthropic" | "gemini" | "copilot" | "self-hosted"; model?: string; apiKey?: string; baseUrl?: string }): Promise<{ reply: string; provider: string; model: string }>;
}
`;
