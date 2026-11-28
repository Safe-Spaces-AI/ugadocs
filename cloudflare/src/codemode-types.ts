// SPDX-License-Identifier: Apache-2.0

/**
 * Compact TypeScript definitions for Ugadocs Code Mode.
 * Agents inspect this once instead of loading dozens of verbose JSON schemas.
 */
export const CODEMODE_TYPE_DEFS = `// Ugadocs Code Mode SDK (https://ugadocs.dev/mcp)
declare namespace ugadocs {
  function listDocuments(args?: { workspaceId?: string; tag?: string }): Promise<{ documents: DocumentRecord[] }>;
  function createDocument(args: { workspaceId?: string; title: string; content?: string; tags?: string[]; publicRole?: Role }): Promise<{ document: DocumentRecord }>;
  function getDocument(args: { workspaceId?: string; documentId: string }): Promise<{ document: DocumentRecord }>;
  function updateDocument(args: { workspaceId?: string; documentId: string; title?: string; content?: string; appendContent?: string; baseRevision?: number }): Promise<{ document: DocumentRecord }>;
  function listFields(args: { workspaceId?: string; documentId: string }): Promise<{ fields: FieldDefinition[] }>;
  function upsertFields(args: { workspaceId?: string; documentId: string; fields: FieldDefinition[] }): Promise<{ fields: FieldDefinition[]; revision: number }>;
  function fillFields(args: { workspaceId?: string; documentId: string; values: Record<string, unknown>; format?: "markdown" | "html" | "text" | "ugadocs-json" }): Promise<{ valid: boolean; rendered: string; revision: number }>;
  function addComment(args: { workspaceId?: string; documentId: string; body: string; fieldKey?: string; exact?: string }): Promise<{ comment: CommentRecord }>;
  function listFiles(args?: { query?: string }): Promise<{ files: unknown }>;
  function aiAssist(args: { purpose: string; instruction: string; documentText?: string; provider?: string; model?: string }): Promise<{ reply: string; provider: string; model: string }>;
}
`;
