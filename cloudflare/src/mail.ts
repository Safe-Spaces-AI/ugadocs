// SPDX-License-Identifier: Apache-2.0
// Transactional mail & document delivery dispatcher for Ugadocs teams.
// Native first-class support for Cloudflare Email Service (`send_email` binding),
// plus optional workspace-configured Resend, Postmark, Mailgun, or HTTPS webhook relays.

import { isSafeHttpsEndpoint } from "./ai.ts";

export type MailProviderKind = "cloudflare" | "resend" | "postmark" | "mailgun" | "webhook";

export type CloudflareEmailBinding = Pick<SendEmail, "send">;

export interface MailConfig {
  provider: MailProviderKind;
  fromEmail: string;
  fromName?: string | null;
  endpointUrl?: string | null;
  apiKey?: string | null;
}

export interface MailMessage {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

export interface MailDeliveryResult {
  delivered: boolean;
  provider: MailProviderKind;
  status: number;
  messageId?: string;
  error?: string;
  attempts?: number;
  retryable?: boolean;
}

export function validateMailConfig(cfg: Partial<MailConfig>): string | null {
  const allowed: MailProviderKind[] = ["cloudflare", "resend", "postmark", "mailgun", "webhook"];
  if (!cfg.provider || !allowed.includes(cfg.provider)) {
    return `Mail provider must be one of: ${allowed.join(", ")}.`;
  }
  const email = (cfg.fromEmail || "").trim();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return "A valid `fromEmail` address is required.";
  }
  if (cfg.provider === "cloudflare") {
    return null;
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
  emailBinding?: CloudflareEmailBinding | null,
): Promise<MailDeliveryResult> {
  const addresses = [...msg.to, ...(msg.cc ?? []), ...(msg.bcc ?? [])];
  if (!msg.to.length || addresses.some(value => !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(value)) ||
      new Set(addresses.map(value => value.toLowerCase())).size !== addresses.length) {
    return { delivered: false, provider: cfg.provider, status: 400, error: "Invalid or overlapping recipients" };
  }
  // Retry explicit throttling only. A transport error can mean the first send succeeded.
  let attempts = 0;
  const transport: typeof fetch = async (input, init) => {
    for (let attempt = 0; ; attempt++) {
      attempts = attempt + 1;
      const response = await fetchImpl(input, { ...init, redirect: "error" });
      if (response.status !== 429 || attempt >= 2) return response;
      const retry = response.headers.get("Retry-After");
      if (retry !== null && !/^[0-2]$/.test(retry)) return response;
      await response.body?.cancel();
      await new Promise(resolve => setTimeout(resolve, retry ? Number(retry) * 1000 : 250 * 2 ** attempt));
    }
  };
  const from = cfg.fromName ? `${cfg.fromName} <${cfg.fromEmail}>` : cfg.fromEmail;

  // Native Cloudflare Email Service (`send_email` Workers binding, zero API keys needed)
  if (cfg.provider === "cloudflare") {
    if (!emailBinding || typeof emailBinding.send !== "function") {
      return {
        delivered: false,
        provider: "cloudflare",
        status: 503,
        error: "Cloudflare Email Service binding (`EMAIL`) is not configured in this Worker.",
        attempts: 0,
        retryable: false,
      };
    }
    try {
      const fromObj = cfg.fromName
        ? { email: cfg.fromEmail, name: cfg.fromName }
        : cfg.fromEmail;
      const result = await emailBinding.send({
        from: fromObj,
        to: msg.to.length === 1 ? msg.to[0] : msg.to,
        ...(msg.cc && msg.cc.length > 0 ? { cc: msg.cc.length === 1 ? msg.cc[0] : msg.cc } : {}),
        ...(msg.bcc?.length ? { bcc: msg.bcc } : {}),
        subject: msg.subject,
        text: msg.text,
        ...(msg.html ? { html: msg.html } : {}),
        ...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
        ...(msg.headers ? { headers: msg.headers } : {}),
      });
      return {
        delivered: true,
        provider: "cloudflare",
        status: 200,
        messageId: result && typeof result === "object" && "messageId" in result ? result.messageId : undefined,
        attempts: 1,
      };
    } catch (err) {
      return {
        delivered: false,
        provider: "cloudflare",
        status: 502,
        error: err instanceof Error ? err.message : String(err),
        attempts: 1,
        retryable: true,
      };
    }
  }

  try {
    if (cfg.provider === "resend") {
      const url = cfg.endpointUrl || "https://api.resend.com/emails";
      const resp = await transport(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey || ""}`,
        },
        body: JSON.stringify({
          from,
          to: msg.to,
          cc: msg.cc,
          bcc: msg.bcc,
          subject: msg.subject,
          text: msg.text,
          ...(msg.html ? { html: msg.html } : {}),
          ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as { id?: string; message?: string };
      return resp.ok
        ? { delivered: true, provider: "resend", status: resp.status, messageId: data.id, attempts }
        : {
            delivered: false,
            provider: "resend",
            status: resp.status,
            error: data.message || `Resend HTTP ${resp.status}`,
            attempts,
            retryable: resp.status === 429 || resp.status >= 500,
          };
    }

    if (cfg.provider === "postmark") {
      const url = cfg.endpointUrl || "https://api.postmarkapp.com/email";
      const resp = await transport(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Postmark-Server-Token": cfg.apiKey || "",
        },
        body: JSON.stringify({
          From: from,
          To: msg.to.join(","),
          Cc: msg.cc?.join(","),
          Bcc: msg.bcc?.join(","),
          Subject: msg.subject,
          TextBody: msg.text,
          ...(msg.html ? { HtmlBody: msg.html } : {}),
          ...(msg.replyTo ? { ReplyTo: msg.replyTo } : {}),
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as { MessageID?: string; Message?: string; ErrorCode?: number };
      return resp.ok && data.ErrorCode === 0 && Boolean(data.MessageID)
        ? { delivered: true, provider: "postmark", status: resp.status, messageId: data.MessageID, attempts }
        : {
            delivered: false,
            provider: "postmark",
            status: resp.status,
            error: data.Message || `Postmark HTTP ${resp.status}`,
            attempts,
            retryable: resp.status === 429 || resp.status >= 500,
          };
    }

    if (cfg.provider === "mailgun") {
      const url = cfg.endpointUrl || "";
      const form = new URLSearchParams();
      form.set("from", from);
      for (const recipient of msg.to) form.append("to", recipient);
      for (const recipient of msg.cc ?? []) form.append("cc", recipient);
      for (const recipient of msg.bcc ?? []) form.append("bcc", recipient);
      form.set("subject", msg.subject);
      form.set("text", msg.text);
      if (msg.html) form.set("html", msg.html);
      if (msg.replyTo) form.set("h:Reply-To", msg.replyTo);
      const resp = await transport(url, {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(`api:${cfg.apiKey || ""}`)}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      });
      const data = (await resp.json().catch(() => ({}))) as { id?: string; message?: string };
      return resp.ok
        ? { delivered: true, provider: "mailgun", status: resp.status, messageId: data.id, attempts }
        : {
            delivered: false,
            provider: "mailgun",
            status: resp.status,
            error: data.message || `Mailgun HTTP ${resp.status}`,
            attempts,
            retryable: resp.status === 429 || resp.status >= 500,
          };
    }

    // Custom HTTPS webhook relay
    const resp = await transport(cfg.endpointUrl || "", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({ from, to: msg.to, cc: msg.cc, bcc: msg.bcc, subject: msg.subject, text: msg.text, html: msg.html, replyTo: msg.replyTo }),
    });
    return resp.ok
      ? { delivered: true, provider: "webhook", status: resp.status, attempts }
      : {
          delivered: false,
          provider: "webhook",
          status: resp.status,
          error: `Webhook HTTP ${resp.status}`,
          attempts,
          retryable: resp.status === 429 || resp.status >= 500,
        };
  } catch (err) {
    return {
      delivered: false,
      provider: cfg.provider,
      status: 502,
      error: err instanceof Error ? err.message : String(err),
      attempts: Math.max(1, attempts),
      retryable: true,
    };
  }
}

// ---------------------------------------------------------------------------
// Branded Transactional Email Templates (HTML + Plain Text, XSS-safe)
// ---------------------------------------------------------------------------

function escapeHtml(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function wrapEmailLayout(title: string, preheader: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f6f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111915;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f6f5;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border:1px solid #dfe6e2;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:4px;background:linear-gradient(90deg,#111111 0 33.33%,#fcdc04 33.33% 66.66%,#d90000 66.66% 100%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:24px 28px 16px;border-bottom:1px solid #eef2f0;">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <img src="https://ugadocs.dev/brand-icon.png" alt="UgaDocs" width="34" height="34" style="display:block;border-radius:8px;border:0;" />
                  </td>
                  <td style="padding-left:12px;vertical-align:middle;">
                    <span style="display:block;font-weight:800;font-size:18px;color:#111915;letter-spacing:-0.02em;line-height:1.1;">UgaDocs</span>
                    <span style="display:block;font-size:11px;color:#5c6b63;margin-top:2px;">Sovereign Enterprise Docs</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;background-color:#f8faf9;border-top:1px solid #eef2f0;font-size:12px;color:#5c6b63;line-height:1.5;">
              Sent from <strong>amanya@ugadocs.dev</strong> via UgaDocs &middot; <a href="https://ugadocs.dev" style="color:#176b45;text-decoration:none;">ugadocs.dev</a><br />
              If you did not request this message, you can safely ignore it.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderTeamInviteEmail(params: {
  workspaceName: string;
  inviterName: string;
  recipientEmail: string;
  role: string;
  inviteUrl: string;
  expiresAt: string;
}): { subject: string; html: string; text: string } {
  const expiresReadable = params.expiresAt.slice(0, 10);
  const subject = `${params.inviterName} invited you to join ${params.workspaceName} on Ugadocs`;
  const preheader = `Accept your ${params.role} invitation to collaborate in ${params.workspaceName}.`;

  const bodyHtml = `
    <p style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#176b45;">Team Workspace Invitation</p>
    <h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;letter-spacing:-0.02em;color:#111915;">Join ${escapeHtml(params.workspaceName)}</h1>
    <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#2f3b35;">
      <strong>${escapeHtml(params.inviterName)}</strong> invited you to collaborate in the <strong>${escapeHtml(params.workspaceName)}</strong> workspace on Ugadocs.
    </p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f8faf9;border:1px solid #dfe6e2;border-radius:10px;margin:0 0 22px;">
      <tr>
        <td style="padding:14px 16px;font-size:13px;color:#2f3b35;line-height:1.6;">
          <strong>Invited account:</strong> ${escapeHtml(params.recipientEmail)}<br />
          <strong>Assigned role:</strong> <span style="display:inline-block;padding:2px 8px;border-radius:999px;background:#e7f4ee;color:#176b45;font-weight:700;font-size:12px;">${escapeHtml(params.role)}</span><br />
          <strong>Expires:</strong> ${escapeHtml(expiresReadable)}
        </td>
      </tr>
    </table>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
      <tr>
        <td style="border-radius:9px;background-color:#176b45;">
          <a href="${escapeHtml(params.inviteUrl)}" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">Accept Invitation</a>
        </td>
      </tr>
    </table>
    <p style="margin:0 0 8px;font-size:12px;color:#5c6b63;line-height:1.5;">
      This invitation is single-use and locked to <strong>${escapeHtml(params.recipientEmail)}</strong>. If the button above does not work, copy and paste this link into your browser:
    </p>
    <p style="margin:0;font-size:12px;word-break:break-all;font-family:monospace;background:#f4f6f5;padding:10px 12px;border-radius:8px;color:#2f3b35;">
      ${escapeHtml(params.inviteUrl)}
    </p>
  `;

  const text = [
    `You have been invited to join ${params.workspaceName} on Ugadocs`,
    "",
    `${params.inviterName} invited ${params.recipientEmail} to join "${params.workspaceName}" as ${params.role}.`,
    "",
    `Accept your invitation here:`,
    params.inviteUrl,
    "",
    `This invitation is single-use, locked to ${params.recipientEmail}, and expires on ${expiresReadable}.`,
    "If you did not expect this invitation, you can safely ignore this email.",
  ].join("\n");

  return { subject, html: wrapEmailLayout(subject, preheader, bodyHtml), text };
}

export function renderTeamJoinedEmail(params: {
  workspaceName: string;
  memberName: string;
  role: string;
  workspaceUrl: string;
}): { subject: string; html: string; text: string } {
  const subject = `Welcome to ${params.workspaceName} on Ugadocs`;
  const preheader = `You are now a ${params.role} in ${params.workspaceName}.`;
  const bodyHtml = `
    <p style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#176b45;">Workspace Access Confirmed</p>
    <h1 style="margin:0 0 14px;font-size:21px;line-height:1.25;color:#111915;">Welcome to ${escapeHtml(params.workspaceName)}, ${escapeHtml(params.memberName)}</h1>
    <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#2f3b35;">
      Your invitation has been accepted. You now have <strong>${escapeHtml(params.role)}</strong> access to shared documents, templates, and team workflows in <strong>${escapeHtml(params.workspaceName)}</strong>.
    </p>
    <table role="presentation" cellpadding="0" cellspacing="0">
      <tr>
        <td style="border-radius:9px;background-color:#176b45;">
          <a href="${escapeHtml(params.workspaceUrl)}" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">Open Workspace</a>
        </td>
      </tr>
    </table>
  `;
  const text = `Welcome to ${params.workspaceName}, ${params.memberName}.\n\nYou now have ${params.role} access. Open your workspace at:\n${params.workspaceUrl}`;
  return { subject, html: wrapEmailLayout(subject, preheader, bodyHtml), text };
}

export function renderDocumentDeliveryEmail(params: {
  workspaceName: string;
  senderName: string;
  documentTitle: string;
  documentUrl: string;
  message?: string;
}): { subject: string; html: string; text: string } {
  const subject = `${params.senderName} shared "${params.documentTitle}" via Ugadocs`;
  const preheader = `View or collaborate on "${params.documentTitle}" in ${params.workspaceName}.`;
  const bodyHtml = `
    <p style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#176b45;">Document Delivery</p>
    <h1 style="margin:0 0 14px;font-size:21px;line-height:1.25;color:#111915;">${escapeHtml(params.documentTitle)}</h1>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#2f3b35;">
      <strong>${escapeHtml(params.senderName)}</strong> delivered a document from <strong>${escapeHtml(params.workspaceName)}</strong>.
    </p>
    ${params.message ? `<div style="margin:0 0 20px;padding:12px 14px;background:#f8faf9;border-left:3px solid #176b45;border-radius:6px;font-size:14px;color:#2f3b35;">${escapeHtml(params.message)}</div>` : ""}
    <table role="presentation" cellpadding="0" cellspacing="0">
      <tr>
        <td style="border-radius:9px;background-color:#176b45;">
          <a href="${escapeHtml(params.documentUrl)}" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">Open Document</a>
        </td>
      </tr>
    </table>
  `;
  const text = `${params.senderName} delivered "${params.documentTitle}" from ${params.workspaceName}.\n${params.message ? `\nNote: ${params.message}\n` : ""}\nOpen document: ${params.documentUrl}`;
  return { subject, html: wrapEmailLayout(subject, preheader, bodyHtml), text };
}

export function renderTestMailEmail(workspaceName: string, provider: string): { subject: string; html: string; text: string } {
  const subject = `Ugadocs Mail Verification (${workspaceName})`;
  const preheader = `Transactional email delivery via ${provider} is active.`;
  const bodyHtml = `
    <p style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#176b45;">Mail Configuration Verified</p>
    <h1 style="margin:0 0 14px;font-size:20px;color:#111915;">Outbound mail is ready</h1>
    <p style="margin:0;font-size:15px;line-height:1.6;color:#2f3b35;">
      This test message confirms that <strong>${escapeHtml(workspaceName)}</strong> can deliver team invitations and document notifications using <code>${escapeHtml(provider)}</code>.
    </p>
  `;
  const text = `Ugadocs Mail Verification\n\nThis test message confirms that "${workspaceName}" can deliver team invitations and document notifications using ${provider}.`;
  return { subject, html: wrapEmailLayout(subject, preheader, bodyHtml), text };
}

export function renderEmailVerificationEmail(params: {
  recipientName: string;
  recipientEmail: string;
  activationUrl: string;
  expiresMinutes?: number;
}): { subject: string; html: string; text: string } {
  const mins = params.expiresMinutes ?? 10;
  const subject = "Activate your UgaDocs account";
  const preheader = `Tap to verify ${params.recipientEmail}. This single-use link expires in ${mins} minutes.`;

  const bodyHtml = `
    <p style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#176b45;">Account Activation</p>
    <h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;letter-spacing:-0.02em;color:#111915;">Verify your email, ${escapeHtml(params.recipientName)}</h1>
    <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#2f3b35;">
      Welcome to <strong>UgaDocs</strong>. Tap the button below to verify <strong>${escapeHtml(params.recipientEmail)}</strong> and activate your account.
    </p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
      <tr>
        <td style="border-radius:9px;background-color:#176b45;">
          <a href="${escapeHtml(params.activationUrl)}" style="display:inline-block;padding:13px 26px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">Activate My Account</a>
        </td>
      </tr>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#fffbeb;border:1px solid #f5d08a;border-radius:10px;margin:0 0 18px;">
      <tr>
        <td style="padding:12px 14px;font-size:13px;color:#78350f;line-height:1.5;">
          <strong>Security notice:</strong> This activation link expires in <strong>${mins} minutes</strong> and becomes invalid immediately after you tap it.
        </td>
      </tr>
    </table>
    <p style="margin:0 0 6px;font-size:12px;color:#5c6b63;">If the button does not work, copy and paste this link:</p>
    <p style="margin:0;font-size:12px;word-break:break-all;font-family:monospace;background:#f4f6f5;padding:10px 12px;border-radius:8px;color:#2f3b35;">
      ${escapeHtml(params.activationUrl)}
    </p>
  `;

  const text = [
    `Verify your UgaDocs account (${params.recipientEmail})`,
    "",
    `Hi ${params.recipientName},`,
    "",
    "Tap or open this link to activate your UgaDocs account:",
    params.activationUrl,
    "",
    `This link is single-use and expires in ${mins} minutes.`,
    "Sent from amanya@ugadocs.dev",
  ].join("\n");

  return { subject, html: wrapEmailLayout(subject, preheader, bodyHtml), text };
}

export function renderPasswordResetEmail(params: {
  recipientName: string;
  recipientEmail: string;
  resetUrl: string;
  expiresMinutes?: number;
}): { subject: string; html: string; text: string } {
  const mins = params.expiresMinutes ?? 10;
  const subject = "Reset your UgaDocs password";
  const preheader = `Use this single-use link to reset your UgaDocs password. Expires in ${mins} minutes.`;

  const bodyHtml = `
    <p style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#176b45;">Password Reset</p>
    <h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;letter-spacing:-0.02em;color:#111915;">Reset your password</h1>
    <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#2f3b35;">
      Hi <strong>${escapeHtml(params.recipientName)}</strong>, we received a request to reset the password for <strong>${escapeHtml(params.recipientEmail)}</strong>.
    </p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
      <tr>
        <td style="border-radius:9px;background-color:#176b45;">
          <a href="${escapeHtml(params.resetUrl)}" style="display:inline-block;padding:13px 26px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">Reset Password</a>
        </td>
      </tr>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#fffbeb;border:1px solid #f5d08a;border-radius:10px;margin:0 0 18px;">
      <tr>
        <td style="padding:12px 14px;font-size:13px;color:#78350f;line-height:1.5;">
          <strong>Security notice:</strong> This reset link expires in <strong>${mins} minutes</strong>, works only once, and signs out all existing sessions once completed.
        </td>
      </tr>
    </table>
    <p style="margin:0 0 6px;font-size:12px;color:#5c6b63;">If the button does not work, copy and paste this link:</p>
    <p style="margin:0;font-size:12px;word-break:break-all;font-family:monospace;background:#f4f6f5;padding:10px 12px;border-radius:8px;color:#2f3b35;">
      ${escapeHtml(params.resetUrl)}
    </p>
  `;

  const text = [
    `Reset your UgaDocs password (${params.recipientEmail})`,
    "",
    `Hi ${params.recipientName},`,
    "",
    "Open this link to choose a new password:",
    params.resetUrl,
    "",
    `This link is single-use and expires in ${mins} minutes.`,
    "If you did not request a password reset, you can safely ignore this email.",
    "Sent from amanya@ugadocs.dev",
  ].join("\n");

  return { subject, html: wrapEmailLayout(subject, preheader, bodyHtml), text };
}

export function renderContactFormEmail(params: {
  senderName: string;
  senderEmail: string;
  message: string;
}): { subject: string; html: string; text: string } {
  const subject = `UgaDocs Contact: ${params.senderName}`;
  const preheader = `New contact message from ${params.senderName} (${params.senderEmail}).`;
  const bodyHtml = `
    <p style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#176b45;">Contact Us Inquiry</p>
    <h1 style="margin:0 0 14px;font-size:20px;color:#111915;">New message from ${escapeHtml(params.senderName)}</h1>
    <p style="margin:0 0 14px;font-size:14px;color:#5c6b63;">
      <strong>From:</strong> ${escapeHtml(params.senderName)} (&lt;${escapeHtml(params.senderEmail)}&gt;)
    </p>
    <div style="margin:0 0 18px;padding:14px 16px;background:#f8faf9;border:1px solid #dfe6e2;border-radius:10px;font-size:15px;line-height:1.6;color:#2f3b35;white-space:pre-wrap;">${escapeHtml(params.message)}</div>
    <p style="margin:0;font-size:12px;color:#5c6b63;">Reply directly to this email to respond to ${escapeHtml(params.senderEmail)}.</p>
  `;
  const text = [
    `New UgaDocs Contact Message`,
    `From: ${params.senderName} <${params.senderEmail}>`,
    "",
    params.message,
  ].join("\n");
  return { subject, html: wrapEmailLayout(subject, preheader, bodyHtml), text };
}

export function renderNewsletterNotificationEmail(params: {
  kind: "blog" | "changelog" | "welcome";
  title: string;
  summary: string;
  url: string;
  unsubscribeUrl: string;
}): { subject: string; html: string; text: string } {
  const badge =
    params.kind === "blog"
      ? "New on UgaDocs Blog"
      : params.kind === "changelog"
        ? "UgaDocs Release Update"
        : "Welcome to UgaDocs";
  const ctaLabel =
    params.kind === "blog"
      ? "Read the Post"
      : params.kind === "changelog"
        ? "View Changelog"
        : "Open UgaDocs";
  const subject = `${badge}: ${params.title}`;
  const preheader = params.summary || params.title;
  const bodyHtml = `
    <p style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#176b45;">${escapeHtml(badge)}</p>
    <h1 style="margin:0 0 14px;font-size:21px;line-height:1.25;color:#111915;">${escapeHtml(params.title)}</h1>
    <p style="margin:0 0 22px;font-size:15px;line-height:1.6;color:#2f3b35;">${escapeHtml(params.summary)}</p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
      <tr>
        <td style="border-radius:9px;background-color:#176b45;">
          <a href="${escapeHtml(params.url)}" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">${escapeHtml(ctaLabel)}</a>
        </td>
      </tr>
    </table>
    <p style="margin:0;font-size:12px;color:#5c6b63;">
      You are receiving this update from <strong>newsletter@ugadocs.dev</strong>.
      <a href="${escapeHtml(params.unsubscribeUrl)}" style="color:#176b45;">Unsubscribe</a>
    </p>
  `;
  const text = [
    `${badge}: ${params.title}`,
    "",
    params.summary,
    "",
    `${ctaLabel}: ${params.url}`,
    "",
    `Unsubscribe: ${params.unsubscribeUrl}`,
  ].join("\n");
  return { subject, html: wrapEmailLayout(subject, preheader, bodyHtml), text };
}
