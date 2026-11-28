// SPDX-License-Identifier: Apache-2.0

import type { FieldDefinition, FieldKind } from "./types.ts";

const VALID_KINDS = new Set<FieldKind>([
  "plainText",
  "richText",
  "number",
  "date",
  "checkbox",
  "dropDownList",
  "comboBox",
  "email",
  "url",
  "signature",
  "picture",
]);

/**
 * Matches template field tokens:
 *   {{customer_name}}
 *   {{effective_date:date}}
 *   {{amount:number|0}}
 *   {{country|Uganda}}
 */
const FIELD_TOKEN_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_.-]*)(?::([a-zA-Z]+))?(?:\|([^}]*))?\s*\}\}/g;

export interface ParsedPlaceholder {
  raw: string;
  key: string;
  kindHint?: FieldKind;
  defaultHint?: string;
}

/**
 * Extract all unique field placeholders from document content in O(n).
 */
export function extractPlaceholders(content: string): ParsedPlaceholder[] {
  const seen = new Map<string, ParsedPlaceholder>();
  for (const match of content.matchAll(FIELD_TOKEN_RE)) {
    const raw = match[0];
    const key = match[1];
    const rawKind = match[2];
    const defaultHint = match[3]?.trim();
    const kindHint = rawKind && VALID_KINDS.has(rawKind as FieldKind) ? (rawKind as FieldKind) : undefined;
    if (!seen.has(key)) {
      seen.set(key, { raw, key, kindHint, defaultHint });
    }
  }
  return Array.from(seen.values());
}

function humanizeKey(key: string): string {
  return key
    .replace(/[._-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function guessKindFromKey(key: string): FieldKind {
  const lower = key.toLowerCase();
  if (lower.includes("email")) return "email";
  if (lower.includes("url") || lower.includes("website") || lower.includes("link")) return "url";
  if (lower.includes("date") || lower.endsWith("_at") || lower.includes("dob")) return "date";
  if (lower.includes("sign") || lower.includes("signature")) return "signature";
  if (lower.includes("amount") || lower.includes("price") || lower.includes("total") || lower.includes("count") || lower.includes("qty")) {
    return "number";
  }
  if (lower.startsWith("is_") || lower.startsWith("has_") || lower.includes("agree") || lower.includes("approved")) {
    return "checkbox";
  }
  if (lower.includes("body") || lower.includes("summary") || lower.includes("notes") || lower.includes("clause")) {
    return "richText";
  }
  return "plainText";
}

/**
 * Auto-discover field definitions from `content` and merge with any existing definitions.
 */
export function inferFieldDefinitions(
  content: string,
  existing: FieldDefinition[] = [],
): FieldDefinition[] {
  const byKey = new Map<string, FieldDefinition>();
  for (const def of existing) {
    byKey.set(def.key, { ...def });
  }

  for (const token of extractPlaceholders(content)) {
    if (!byKey.has(token.key)) {
      const kind = token.kindHint ?? guessKindFromKey(token.key);
      byKey.set(token.key, {
        key: token.key,
        label: humanizeKey(token.key),
        kind,
        required: true,
        defaultValue: token.defaultHint,
        placeholder: `Enter ${humanizeKey(token.key).toLowerCase()}`,
      });
    }
  }

  return Array.from(byKey.values());
}

export interface FieldValidationError {
  key: string;
  code: string;
  message: string;
}

export interface FieldValidationResult {
  valid: boolean;
  errors: FieldValidationError[];
  resolved: Record<string, string | number | boolean>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T.*)?$/;

/**
 * Validate and normalize field values against a document's field definitions.
 */
export function validateFieldValues(
  definitions: FieldDefinition[],
  values: Record<string, unknown>,
): FieldValidationResult {
  const errors: FieldValidationError[] = [];
  const resolved: Record<string, string | number | boolean> = {};

  for (const def of definitions) {
    const incoming = Object.prototype.hasOwnProperty.call(values, def.key)
      ? values[def.key]
      : def.value ?? def.defaultValue;

    const isEmpty = incoming === undefined || incoming === null || incoming === "";
    if (isEmpty) {
      if (def.required) {
        errors.push({
          key: def.key,
          code: "required",
          message: `Field "${def.label}" (${def.key}) is required.`,
        });
      }
      continue;
    }

    switch (def.kind) {
      case "number": {
        const num = typeof incoming === "number" ? incoming : Number(incoming);
        if (!Number.isFinite(num)) {
          errors.push({ key: def.key, code: "invalid_number", message: `Field "${def.key}" must be a valid number.` });
          continue;
        }
        if (def.min !== undefined && num < def.min) {
          errors.push({ key: def.key, code: "below_min", message: `Field "${def.key}" must be >= ${def.min}.` });
        }
        if (def.max !== undefined && num > def.max) {
          errors.push({ key: def.key, code: "above_max", message: `Field "${def.key}" must be <= ${def.max}.` });
        }
        resolved[def.key] = num;
        break;
      }
      case "checkbox": {
        if (typeof incoming === "boolean") {
          resolved[def.key] = incoming;
        } else if (incoming === "true" || incoming === "1" || incoming === 1) {
          resolved[def.key] = true;
        } else if (incoming === "false" || incoming === "0" || incoming === 0) {
          resolved[def.key] = false;
        } else {
          errors.push({ key: def.key, code: "invalid_boolean", message: `Field "${def.key}" must be a boolean.` });
        }
        break;
      }
      case "email": {
        const s = String(incoming).trim();
        if (!EMAIL_RE.test(s)) {
          errors.push({ key: def.key, code: "invalid_email", message: `Field "${def.key}" must be a valid email address.` });
          continue;
        }
        resolved[def.key] = s;
        break;
      }
      case "url": {
        const s = String(incoming).trim();
        try {
          const parsed = new URL(s);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            throw new Error("Unsupported protocol");
          }
          resolved[def.key] = s;
        } catch {
          errors.push({ key: def.key, code: "invalid_url", message: `Field "${def.key}" must be a valid http(s) URL.` });
        }
        break;
      }
      case "date": {
        const s = String(incoming).trim();
        if (!ISO_DATE_RE.test(s) && Number.isNaN(Date.parse(s))) {
          errors.push({ key: def.key, code: "invalid_date", message: `Field "${def.key}" must be a valid date.` });
          continue;
        }
        resolved[def.key] = s;
        break;
      }
      case "dropDownList": {
        const s = String(incoming);
        if (def.options && def.options.length > 0) {
          const allowed = new Set(def.options.map((o) => o.value));
          if (!allowed.has(s)) {
            errors.push({
              key: def.key,
              code: "invalid_option",
              message: `Field "${def.key}" must be one of: ${Array.from(allowed).join(", ")}.`,
            });
            continue;
          }
        }
        resolved[def.key] = s;
        break;
      }
      default: {
        const s = String(incoming);
        if (def.pattern) {
          try {
            const re = new RegExp(def.pattern);
            if (!re.test(s)) {
              errors.push({
                key: def.key,
                code: "pattern_mismatch",
                message: `Field "${def.key}" does not match required pattern.`,
              });
              continue;
            }
          } catch {
            // Ignore malformed user regexes rather than crashing
          }
        }
        resolved[def.key] = s;
        break;
      }
    }
  }

  // Also pass through any ad-hoc values not explicitly in definitions
  for (const [key, val] of Object.entries(values)) {
    if (!Object.prototype.hasOwnProperty.call(resolved, key) && val !== undefined && val !== null) {
      if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
        resolved[key] = val;
      } else {
        resolved[key] = JSON.stringify(val);
      }
    }
  }

  return { valid: errors.length === 0, errors, resolved };
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatFieldDisplay(value: string | number | boolean, def?: FieldDefinition): string {
  if (typeof value === "boolean") {
    return value ? "☑ Yes" : "☐ No";
  }
  if (def?.kind === "dropDownList" && def.options) {
    const match = def.options.find((o) => o.value === String(value));
    if (match) return match.display;
  }
  return String(value);
}

/**
 * Render document content by merging field values into placeholders.
 */
export function renderWithFields(
  title: string,
  content: string,
  definitions: FieldDefinition[],
  values: Record<string, string | number | boolean>,
  format: "markdown" | "html" | "text" | "opendoc-json" = "markdown",
): { rendered: string; unresolvedFields: string[] } {
  const defByKey = new Map(definitions.map((d) => [d.key, d]));
  const unresolved = new Set<string>();

  const merged = content.replace(FIELD_TOKEN_RE, (_full, key: string, _kind?: string, defaultHint?: string) => {
    const def = defByKey.get(key);
    const val = Object.prototype.hasOwnProperty.call(values, key)
      ? values[key]
      : def?.value ?? def?.defaultValue ?? defaultHint;

    if (val === undefined || val === null || val === "") {
      unresolved.add(key);
      return `{{${key}}}`;
    }
    return formatFieldDisplay(val, def);
  });

  if (format === "html") {
    const paragraphs = merged
      .split(/\r?\n\r?\n+/)
      .map((block) => {
        const trimmed = block.trim();
        if (!trimmed) return "";
        if (trimmed.startsWith("### ")) return `<h3>${escapeHtml(trimmed.slice(4))}</h3>`;
        if (trimmed.startsWith("## ")) return `<h2>${escapeHtml(trimmed.slice(3))}</h2>`;
        if (trimmed.startsWith("# ")) return `<h1>${escapeHtml(trimmed.slice(2))}</h1>`;
        return `<p>${escapeHtml(trimmed).replace(/\r?\n/g, "<br/>")}</p>`;
      })
      .filter(Boolean)
      .join("\n");
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>${escapeHtml(title)}</title></head><body><article data-opendoc-rendered="true">${paragraphs}</article></body></html>`;
    return { rendered: html, unresolvedFields: Array.from(unresolved) };
  }

  if (format === "text") {
    const plain = merged
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/\*\*(.*?)\*\*/g, "$1")
      .replace(/\*(.*?)\*/g, "$1");
    return { rendered: plain, unresolvedFields: Array.from(unresolved) };
  }

  if (format === "opendoc-json") {
    const snapshot = buildOpenDocSnapshot(title, merged, definitions);
    return { rendered: JSON.stringify(snapshot, null, 2), unresolvedFields: Array.from(unresolved) };
  }

  return { rendered: merged, unresolvedFields: Array.from(unresolved) };
}

/**
 * Build a deterministic OpenDoc-compatible JSON document structure
 * with paragraph anchors and content-control field metadata.
 */
export function buildOpenDocSnapshot(
  title: string,
  content: string,
  fields: FieldDefinition[],
): Record<string, unknown> {
  const lines = content.split(/\r?\n/);
  const blocks = lines
    .map((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed) return null;
      const headingMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
      if (headingMatch) {
        return {
          id: `p_${String(idx + 1).padStart(4, "0")}`,
          type: "heading",
          level: headingMatch[1].length,
          text: headingMatch[2],
        };
      }
      return {
        id: `p_${String(idx + 1).padStart(4, "0")}`,
        type: "paragraph",
        text: trimmed,
      };
    })
    .filter(Boolean);

  return {
    schema: "opendoc.snapshot.v1",
    title,
    generatedAt: new Date().toISOString(),
    fields: fields.map((f) => ({
      key: f.key,
      label: f.label,
      kind: f.kind,
      required: Boolean(f.required),
      value: f.value ?? f.defaultValue ?? null,
    })),
    body: { blocks },
  };
}
