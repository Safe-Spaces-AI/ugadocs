// SPDX-License-Identifier: Apache-2.0
// Transactional mail & document delivery dispatcher for Ugadocs teams.
// Supports Resend, Postmark, Mailgun, or a custom HTTPS webhook relay (SSRF-checked).

import { isSafeHttpsEndpoint } from "./ai.ts";

export type MailProviderKind = "resend" | "postmark" | "mailgun" | "webhook";

export interface MailConfig {
  provider: MailProviderKind;
  fromEmail: string;
  fromName?: string | null;
  endpointUrl?: string | null;
  apiKey?: string | null;
}

export interface MailMessage {
  to: string[];
  subject: string;
  text: string;
  html?: string;
}

export interface MailDeliveryResult {
  delivered: boolean;
  provider: MailProviderKind;
  status: number;
  messageId?: string;
  error?: string;
}

export function validateMailConfig(cfg: Partial<MailConfig>): string | null {
  const allowed: MailProviderKind[] = ["resend", "postmark", "mailgun", "webhook"];
  if (!cfg.provider || !allowed.includes(cfg.provider)) {
    return `Mail provider must be one of: ${allowed.join(", ")}.`;
  }
  const email = (cfg.fromEmail || "").trim();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return "A valid `fromEmail` address is required.";
  }
  if (cfg.provider === "webhook" || cfg.provider === "mailgun") {
    if (!cfg.endpointUrl || !isSafeHttpsEndpoint(cfg.endpointUrl)) {
      return `Provider "${cfg.provider}" requires a public HTTPS \`endpointUrl\`.`;
    }
  } else if (cfg.endpointUrl && !isSafeHttpsEndpoint(cfg.endpointUrl)) {
    return "Custom `endpointUrl` must be a public HTTPS URL.";
  }
  if (cfg.provider !== "webhook" && !cfg.apiKey) {
    return `Provider "${cfg.provider}" requires an API key.`;
  }
  return null;
}

export async function sendMail(
  cfg: MailConfig,
  msg: MailMessage,
  fetchImpl: typeof fetch = fetch,
): Promise<MailDeliveryResult> {
  const from = cfg.fromName ? `${cfg.fromName} <${cfg.fromEmail}>` : cfg.fromEmail;

  if (cfg.provider === "resend") {
    const url = cfg.endpointUrl || "https://api.resend.com/emails";
    const resp = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey || ""}`,
      },
      body: JSON.stringify({ from, to: msg.to, subject: msg.subject, text: msg.text, ...(msg.html ? { html: msg.html } : {}) }),
    });
    const data = (await resp.json().catch(() => ({}))) as { id?: string; message?: string };
    return resp.ok
      ? { delivered: true, provider: "resend", status: resp.status, messageId: data.id }
      : { delivered: false, provider: "resend", status: resp.status, error: data.message || `Resend HTTP ${resp.status}` };
  }

  if (cfg.provider === "postmark") {
    const url = cfg.endpointUrl || "https://api.postmarkapp.com/email";
    const resp = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Postmark-Server-Token": cfg.apiKey || "",
      },
      body: JSON.stringify({
        From: from,
        To: msg.to.join(","),
        Subject: msg.subject,
        TextBody: msg.text,
        ...(msg.html ? { HtmlBody: msg.html } : {}),
      }),
    });
    const data = (await resp.json().catch(() => ({}))) as { MessageID?: string; Message?: string };
    return resp.ok
      ? { delivered: true, provider: "postmark", status: resp.status, messageId: data.MessageID }
      : { delivered: false, provider: "postmark", status: resp.status, error: data.Message || `Postmark HTTP ${resp.status}` };
  }

  if (cfg.provider === "mailgun") {
    const url = cfg.endpointUrl || "";
    const form = new URLSearchParams();
    form.set("from", from);
    for (const recipient of msg.to) form.append("to", recipient);
    form.set("subject", msg.subject);
    form.set("text", msg.text);
    if (msg.html) form.set("html", msg.html);
    const resp = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`api:${cfg.apiKey || ""}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
    const data = (await resp.json().catch(() => ({}))) as { id?: string; message?: string };
    return resp.ok
      ? { delivered: true, provider: "mailgun", status: resp.status, messageId: data.id }
      : { delivered: false, provider: "mailgun", status: resp.status, error: data.message || `Mailgun HTTP ${resp.status}` };
  }

  // Custom HTTPS webhook relay
  const resp = await fetchImpl(cfg.endpointUrl || "", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
    },
    body: JSON.stringify({ from, to: msg.to, subject: msg.subject, text: msg.text, html: msg.html }),
  });
  return resp.ok
    ? { delivered: true, provider: "webhook", status: resp.status }
    : { delivered: false, provider: "webhook", status: resp.status, error: `Webhook HTTP ${resp.status}` };
}
