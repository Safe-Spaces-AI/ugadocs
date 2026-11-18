// SPDX-License-Identifier: Apache-2.0

//! Email dispatch engine and Ugadocs Google Docs-themed email notifications.

use std::time::Duration;

use lettre::message::{Mailbox, MultiPart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{Message, SmtpTransport, Transport};

use crate::hub::store::EmailServerConfig;

/// Builds the collaboration invitation email subject and responsive Google Docs-styled HTML body.
#[must_use]
pub fn render_invite_email(
    inviter_name: &str,
    doc_title: &str,
    role: &str,
    invite_url: &str,
) -> (String, String) {
    let subject = format!("[Ugadocs] {inviter_name} invited you to collaborate on \"{doc_title}\"");
    let role_badge = match role {
        "editor" => "Editor (Can edit & collaborate in real time)",
        "commenter" => "Commenter (Can read & add comments)",
        "suggester" => "Suggester (Can propose tracked changes)",
        _ => "Viewer (Read-only access)",
    };

    let html = format!(
        r#"<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{subject}</title>
  <style>
    body {{
      margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      background-color: #f8f9fa; color: #202124; line-height: 1.5;
    }}
    .container {{
      max-width: 560px; margin: 0 auto; background: #ffffff; border: 1px solid #dadce0; border-radius: 8px;
      overflow: hidden; box-shadow: 0 1px 3px rgba(60,64,67,0.1);
    }}
    .uganda-stripe {{
      height: 4px;
      background: linear-gradient(90deg, #000000 0%, #000000 33.3%, #fcdc04 33.3%, #fcdc04 66.6%, #d90000 66.6%, #d90000 100%);
    }}
    .header {{
      padding: 24px 28px 16px 28px; border-bottom: 1px solid #f1f3f4; display: flex; align-items: center;
    }}
    .logo-text {{
      font-size: 20px; font-weight: 700; color: #1a73e8; letter-spacing: -0.5px;
    }}
    .subtitle {{
      font-size: 11px; font-weight: 600; text-transform: uppercase; color: #5f6368; letter-spacing: 0.8px; margin-left: 8px;
    }}
    .content {{
      padding: 28px;
    }}
    .inviter {{
      font-size: 16px; margin-bottom: 12px; color: #3c4043;
    }}
    .doc-box {{
      background: #f8fafd; border: 1px solid #d2e3fc; border-radius: 8px; padding: 16px 18px; margin: 20px 0;
    }}
    .doc-title {{
      font-size: 18px; font-weight: 600; color: #1a73e8; margin: 0 0 6px 0; word-break: break-word;
    }}
    .role-badge {{
      display: inline-block; font-size: 12px; font-weight: 600; padding: 3px 10px; border-radius: 12px;
      background: #e8f0fe; color: #174ea6; border: 1px solid #c2e7ff;
    }}
    .btn-wrap {{
      text-align: center; margin: 28px 0;
    }}
    .cta-btn {{
      display: inline-block; background-color: #1a73e8; color: #ffffff !important; text-decoration: none;
      font-size: 14px; font-weight: 600; padding: 12px 28px; border-radius: 24px; box-shadow: 0 1px 2px rgba(60,64,67,0.3);
    }}
    .link-alt {{
      font-size: 12px; color: #5f6368; word-break: break-all; margin-top: 18px;
    }}
    .footer {{
      background: #f8f9fa; padding: 16px 28px; border-top: 1px solid #dadce0; font-size: 12px; color: #70757a; text-align: center;
    }}
  </style>
</head>
<body>
  <div class="container">
    <div class="uganda-stripe"></div>
    <div class="header">
      <span class="logo-text">Ugadocs</span>
      <span class="subtitle">Uganda's Enterprise Docs</span>
    </div>
    <div class="content">
      <div class="inviter">
        <strong>{inviter_name}</strong> invited you to collaborate on a document:
      </div>
      <div class="doc-box">
        <div class="doc-title">{doc_title}</div>
        <span class="role-badge">{role_badge}</span>
      </div>
      <div class="btn-wrap">
        <a href="{invite_url}" class="cta-btn">Open in Ugadocs</a>
      </div>
      <p style="font-size:13px;color:#5f6368;">
        Collaborate in real time with end-to-end security, instant version history, and enterprise sovereign AI copilot.
      </p>
      <div class="link-alt">
        If the button does not work, paste this link into your browser:<br>
        <a href="{invite_url}" style="color:#1a73e8;">{invite_url}</a>
      </div>
    </div>
    <div class="footer">
      Sent by Ugadocs - Uganda's Sovereign Enterprise Document Engine.<br>
      Independent, self-hosted, secure.
    </div>
  </div>
</body>
</html>"#
    );
    (subject, html)
}

/// Builds an owner security alert email notification.
#[must_use]
pub fn render_owner_security_alert_email(
    owner_name: &str,
    doc_title: &str,
    action: &str,
    actor_name: &str,
    actor_email: &str,
    ip_addr: Option<&str>,
    details: &str,
) -> (String, String) {
    let (action_verb, badge_color, badge_text) = match action {
        "downloaded" => ("downloaded", "#c5221f", "Document Downloaded"),
        "copied" => ("copied", "#b06000", "Document Copied"),
        "share_attempt_blocked" => (
            "attempted to be shared (blocked)",
            "#d93025",
            "Unauthorized Share Blocked",
        ),
        "login_accessed" => ("accessed", "#188038", "Document Accessed"),
        "vpn_blocked" => (
            "attempted to access over VPN (blocked)",
            "#d93025",
            "VPN Access Blocked",
        ),
        _ => ("shared", "#1a73e8", "Document Reshared"),
    };

    let subject =
        format!("[Ugadocs Alert] Document \"{doc_title}\" was {action_verb} by {actor_name}");
    let ip_display = ip_addr.unwrap_or("Unavailable / Internal");

    let html = format!(
        r#"<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{subject}</title>
  <style>
    body {{
      margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      background-color: #f8f9fa; color: #202124; line-height: 1.5;
    }}
    .container {{
      max-width: 560px; margin: 0 auto; background: #ffffff; border: 1px solid #dadce0; border-radius: 8px;
      overflow: hidden; box-shadow: 0 1px 3px rgba(60,64,67,0.1);
    }}
    .uganda-stripe {{
      height: 4px;
      background: linear-gradient(90deg, #000000 0%, #000000 33.3%, #fcdc04 33.3%, #fcdc04 66.6%, #d90000 66.6%, #d90000 100%);
    }}
    .header {{
      padding: 24px 28px 16px 28px; border-bottom: 1px solid #f1f3f4;
    }}
    .logo-text {{
      font-size: 20px; font-weight: 700; color: #1a73e8; letter-spacing: -0.5px;
    }}
    .subtitle {{
      font-size: 11px; font-weight: 600; text-transform: uppercase; color: #5f6368; letter-spacing: 0.8px; margin-left: 8px;
    }}
    .content {{
      padding: 28px;
    }}
    .alert-badge {{
      display: inline-block; font-size: 12px; font-weight: 700; padding: 4px 12px; border-radius: 12px;
      color: #ffffff; background: {badge_color}; margin-bottom: 16px;
    }}
    .greeting {{
      font-size: 15px; margin-bottom: 16px; color: #3c4043;
    }}
    .info-card {{
      background: #f8fafd; border: 1px solid #dadce0; border-radius: 8px; padding: 18px; margin: 16px 0;
    }}
    .info-row {{
      display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px solid #f1f3f4; font-size: 13px;
    }}
    .info-label {{
      color: #5f6368; font-weight: 600;
    }}
    .info-val {{
      color: #202124; font-weight: 500; text-align: right;
    }}
    .footer {{
      background: #f8f9fa; padding: 16px 28px; border-top: 1px solid #dadce0; font-size: 12px; color: #70757a; text-align: center;
    }}
  </style>
</head>
<body>
  <div class="container">
    <div class="uganda-stripe"></div>
    <div class="header">
      <span class="logo-text">Ugadocs</span>
      <span class="subtitle">Security Alert</span>
    </div>
    <div class="content">
      <div class="alert-badge">{badge_text}</div>
      <div class="greeting">
        Hello <strong>{owner_name}</strong>, a sensitive activity occurred on your document:
      </div>
      <div class="info-card">
        <div class="info-row">
          <span class="info-label">Document:</span>
          <span class="info-val"><strong>{doc_title}</strong></span>
        </div>
        <div class="info-row">
          <span class="info-label">Action:</span>
          <span class="info-val" style="text-transform: capitalize;">{action_verb}</span>
        </div>
        <div class="info-row">
          <span class="info-label">User:</span>
          <span class="info-val">{actor_name} ({actor_email})</span>
        </div>
        <div class="info-row">
          <span class="info-label">IP Address:</span>
          <span class="info-val">{ip_display}</span>
        </div>
        <div class="info-row" style="border-bottom:none;">
          <span class="info-label">Details:</span>
          <span class="info-val">{details}</span>
        </div>
      </div>
      <p style="font-size:13px;color:#5f6368;margin-top:16px;">
        This automated alert was dispatched according to your document security and Data Loss Prevention (DLP) configuration.
      </p>
    </div>
    <div class="footer">
      Sent by Ugadocs - Uganda's Sovereign Enterprise Document Engine.<br>
      Independent, self-hosted, secure.
    </div>
  </div>
</body>
</html>"#
    );

    (subject, html)
}

/// Builds a test dispatch email.
#[must_use]
pub fn render_test_email(recipient: &str) -> (String, String) {
    let subject = "[Ugadocs] Test Email Dispatch Verification".to_string();
    let html = format!(
        r#"<!DOCTYPE html>
<html>
<body style="font-family:sans-serif;padding:24px;background:#f8f9fa;color:#202124;">
  <div style="max-width:500px;margin:auto;background:#fff;border:1px solid #dadce0;border-radius:8px;padding:24px;">
    <h2 style="color:#1a73e8;margin-top:0;">Ugadocs Email Dispatch</h2>
    <p>This is a test notification confirming email delivery service configuration for <strong>{recipient}</strong>.</p>
    <p style="color:#188038;font-weight:600;">Delivery mechanism operational</p>
    <hr style="border:0;border-top:1px solid #dadce0;margin:16px 0;">
    <small style="color:#5f6368;">Ugadocs-uganda's Enterprise Docs</small>
  </div>
</body>
</html>"#
    );
    (subject, html)
}

/// Converts basic HTML email markup to clean plain text for multipart MIME delivery.
#[must_use]
pub fn html_to_plain_text(html: &str) -> String {
    let mut plain = String::new();
    let mut in_tag = false;
    for c in html.chars() {
        if c == '<' {
            in_tag = true;
        } else if c == '>' {
            in_tag = false;
            plain.push(' ');
        } else if !in_tag {
            plain.push(c);
        }
    }
    plain.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Dispatches an email through the configured SMTP server.
///
/// Returns `"logged"` when delivery is disabled, `"delivered"` only after the server accepted
/// the message, and an error string for every other outcome. The old implementation wrote the
/// message and returned `delivered` without reading a single reply, so a `550` looked identical to
/// success (audit finding ZM-04).
pub fn dispatch_email(
    config: &EmailServerConfig,
    to: &str,
    subject: &str,
    html_body: &str,
) -> Result<String, String> {
    if !config.enabled || config.smtp_host.trim().is_empty() {
        return Ok("logged".to_string());
    }

    let from: Mailbox = format!("{} <{}>", config.from_name, config.from_email)
        .parse()
        .map_err(|error| format!("invalid From address: {error}"))?;
    let recipient: Mailbox = to
        .parse()
        .map_err(|error| format!("invalid recipient address: {error}"))?;

    let message = Message::builder()
        .from(from)
        .to(recipient)
        .subject(subject)
        .multipart(MultiPart::alternative_plain_html(
            html_to_plain_text(html_body),
            html_body.to_string(),
        ))
        .map_err(|error| format!("build message: {error}"))?;

    let host = config.smtp_host.trim().to_string();
    let mut builder = SmtpTransport::builder_dangerous(&host).port(config.smtp_port);
    if config.smtp_tls {
        let tls = TlsParameters::new(host.clone())
            .map_err(|error| format!("TLS setup for {host}: {error}"))?;
        // 465 is implicit TLS; 587/25 upgrade with STARTTLS. Both require a verified
        // certificate: an unauthenticated upgrade is not encryption, it is decoration.
        builder = builder.tls(if config.smtp_port == 465 {
            Tls::Wrapper(tls)
        } else {
            Tls::Required(tls)
        });
    }
    if !config.smtp_user.trim().is_empty() {
        builder = builder.credentials(Credentials::new(
            config.smtp_user.trim().to_string(),
            config.smtp_pass.clone(),
        ));
    }
    let transport = builder.timeout(Some(Duration::from_secs(15))).build();

    match transport.send(&message) {
        Ok(_) => Ok("delivered".to_string()),
        Err(error) => Err(format!("SMTP delivery failed: {error}")),
    }
}
