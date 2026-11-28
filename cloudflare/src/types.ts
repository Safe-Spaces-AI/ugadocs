// SPDX-License-Identifier: Apache-2.0

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonPrimitive[] | { [key: string]: JsonPrimitive | JsonPrimitive[] };

export type EmbedRole = "viewer" | "commenter" | "suggester" | "editor" | "owner";

/**
 * Superset of Word Content Controls (`webapp/src/content_control_model.mjs`)
 * plus structured web-app form/merge field kinds.
 */
export type FieldKind =
  | "plainText"
  | "richText"
  | "number"
  | "date"
  | "checkbox"
  | "dropDownList"
  | "comboBox"
  | "email"
  | "url"
  | "signature"
  | "picture";

export interface FieldOption {
  display: string;
  value: string;
}

export interface FieldDefinition {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  defaultValue?: string | number | boolean;
  value?: string | number | boolean | null;
  placeholder?: string;
  description?: string;
  options?: FieldOption[];
  dateFormat?: string;
  pattern?: string;
  min?: number;
  max?: number;
  group?: string;
  readonly?: boolean;
}

export interface DocumentRecord {
  id: string;
  workspaceId: string;
  roomId: string;
  title: string;
  content: string;
  format: "markdown" | "text" | "html" | "opendoc-json";
  revision: number;
  publicRole: EmbedRole | null;
  tags: string[];
  fields: FieldDefinition[];
  metadata: Record<string, JsonValue>;
  createdAt: string;
  updatedAt: string;
}

export interface CommentRecord {
  id: string;
  documentId: string;
  author: string;
  body: string;
  anchor?: {
    node?: string;
    exact?: string;
    fieldKey?: string;
  };
  resolved: boolean;
  createdAt: string;
}

export interface AuditEvent {
  id: string;
  documentId?: string;
  actor: string;
  action: string;
  detail: Record<string, JsonValue>;
  timestamp: string;
}

export interface WebhookRecord {
  id: string;
  url: string;
  events: string[];
  secret?: string;
  active: boolean;
  createdAt: string;
}

export interface DocAgentState {
  workspaceId: string;
  documentCount: number;
  fieldCount: number;
  lastActivityAt: string | null;
  activeConnections: number;
}

export interface AiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiCompletionRequest {
  model?: string;
  messages: AiChatMessage[];
  temperature?: number;
  max_tokens?: number;
  purpose?: string;
}

export interface AiCompletionResponse {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  provider: string;
  choices: Array<{
    index: number;
    message: { role: "assistant"; content: string };
    finish_reason: "stop";
  }>;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}
