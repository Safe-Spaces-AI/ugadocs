// SPDX-License-Identifier: Apache-2.0

//! Rust-native 10-minute single-use email verification & password-reset token store
//! and branded UgaDocs HTML email templates (`amanya@ugadocs.dev`).

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::hub::crypto;

/// Default sender address for UgaDocs account activation and security emails.
pub const DEFAULT_AUTH_EMAIL_FROM: &str = "amanya@ugadocs.dev";
/// Default sender display name.
pub const DEFAULT_AUTH_EMAIL_FROM_NAME: &str = "UgaDocs";
/// Strict 10-minute expiry for activation and password-reset links (600 seconds).
pub const AUTH_ACTION_TOKEN_TTL_SECS: u64 = 10 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthTokenPurpose {
    EmailVerify,
    PasswordReset,
}

#[derive(Debug, Clone)]
pub struct AuthActionTokenRecord {
    pub user_id: String,
    pub purpose: AuthTokenPurpose,
    pub token_hash: String,
    pub expires_at_secs: u64,
    pub used: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenConsumeError {
    Invalid,
    AlreadyUsed,
    Expired,
}

/// In-memory / persistable manager for 10-minute, single-use auth action tokens.
#[derive(Debug, Default)]
pub struct AuthActionTokenStore {
    by_hash: HashMap<String, AuthActionTokenRecord>,
}

impl AuthActionTokenStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Issue a fresh 10-minute single-use token, invalidating any prior unused token
    /// for the same `(user_id, purpose)` pair.
    pub fn issue(&mut self, user_id: &str, purpose: AuthTokenPurpose, now_secs: u64) -> String {
        for rec in self.by_hash.values_mut() {
            if rec.user_id == user_id && rec.purpose == purpose && !rec.used {
                rec.used = true;
            }
        }
        let prefix = match purpose {
            AuthTokenPurpose::EmailVerify => "ugv",
            AuthTokenPurpose::PasswordReset => "ugr",
        };
        let raw = format!("{prefix}_{}", crypto::random_token_hex(24));
        let token_hash = crypto::sha256_hex(raw.as_bytes());
        self.by_hash.insert(
            token_hash.clone(),
            AuthActionTokenRecord {
                user_id: user_id.to_string(),
                purpose,
                token_hash,
                expires_at_secs: now_secs.saturating_add(AUTH_ACTION_TOKEN_TTL_SECS),
                used: false,
            },
        );
        raw
    }

    /// Atomically consume a single-use token. Returns `user_id` on success;
    /// any second tap returns `Err(TokenConsumeError::AlreadyUsed)`.
    pub fn consume(
        &mut self,
        raw_token: &str,
        expected_purpose: AuthTokenPurpose,
        now_secs: u64,
    ) -> Result<String, TokenConsumeError> {
        let token_hash = crypto::sha256_hex(raw_token.trim().as_bytes());
        let Some(rec) = self.by_hash.get_mut(&token_hash) else {
            return Err(TokenConsumeError::Invalid);
        };
        if rec.purpose != expected_purpose {
            return Err(TokenConsumeError::Invalid);
        }
        if rec.used {
            return Err(TokenConsumeError::AlreadyUsed);
        }
        if now_secs >= rec.expires_at_secs {
            return Err(TokenConsumeError::Expired);
        }
        rec.used = true;
        Ok(rec.user_id.clone())
    }

    pub fn now_unix_secs() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }
}

fn escape_html(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn wrap_ugadocs_email(title: &str, body_html: &str) -> String {
    format!(
        r#"<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>{title}</title></head>
<body style="margin:0;padding:0;background:#f4f6f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111915;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #dfe6e2;border-radius:14px;overflow:hidden;">
        <tr><td style="height:4px;background:linear-gradient(90deg,#111111 0 33.33%,#fcdc04 33.33% 66.66%,#d90000 66.66% 100%);">&nbsp;</td></tr>
        <tr><td style="padding:24px 28px 16px;border-bottom:1px solid #eef2f0;">
          <table role="presentation" cellpadding="0" cellspacing="0"><tr>
            <td style="vertical-align:middle;"><img src="https://ugadocs.dev/brand-icon.png" alt="UgaDocs" width="34" height="34" style="display:block;border-radius:8px;border:0;" /></td>
            <td style="padding-left:12px;vertical-align:middle;">
              <span style="display:block;font-weight:800;font-size:18px;color:#111915;">UgaDocs</span>
              <span style="display:block;font-size:11px;color:#5c6b63;">Sovereign Enterprise Docs</span>
            </td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:28px;">{body_html}</td></tr>
        <tr><td style="padding:18px 28px;background:#f8faf9;border-top:1px solid #eef2f0;font-size:12px;color:#5c6b63;">
          Sent from <strong>{from}</strong> via UgaDocs &middot; <a href="https://ugadocs.dev" style="color:#176b45;text-decoration:none;">ugadocs.dev</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>"#,
        title = escape_html(title),
        body_html = body_html,
        from = DEFAULT_AUTH_EMAIL_FROM,
    )
}

pub struct RenderedEmail {
    pub from: String,
    pub subject: String,
    pub html: String,
    pub text: String,
}

/// Build the sign-up email verification message (10-minute single-use activation link).
pub fn render_signup_verification_email(
    recipient_name: &str,
    recipient_email: &str,
    activation_url: &str,
) -> RenderedEmail {
    let subject = "Activate your UgaDocs account".to_string();
    let body_html = format!(
        r#"<p style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;color:#176b45;">Account Activation</p>
        <h1 style="margin:0 0 14px;font-size:22px;color:#111915;">Verify your email, {name}</h1>
        <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#2f3b35;">Tap the button below to verify <strong>{email}</strong> and activate your UgaDocs account.</p>
        <p style="margin:0 0 20px;"><a href="{url}" style="display:inline-block;padding:13px 26px;border-radius:9px;background:#176b45;color:#ffffff;font-weight:600;text-decoration:none;">Activate My Account</a></p>
        <p style="margin:0;padding:12px 14px;background:#fffbeb;border:1px solid #f5d08a;border-radius:10px;font-size:13px;color:#78350f;"><strong>Security notice:</strong> This link expires in <strong>10 minutes</strong> and becomes invalid immediately after you tap it.</p>"#,
        name = escape_html(recipient_name),
        email = escape_html(recipient_email),
        url = escape_html(activation_url),
    );
    let text = format!(
        "Hi {recipient_name},\n\nActivate your UgaDocs account ({recipient_email}):\n{activation_url}\n\nThis single-use link expires in 10 minutes.\nSent from {DEFAULT_AUTH_EMAIL_FROM}"
    );
    RenderedEmail {
        from: format!("{DEFAULT_AUTH_EMAIL_FROM_NAME} <{DEFAULT_AUTH_EMAIL_FROM}>"),
        html: wrap_ugadocs_email(&subject, &body_html),
        subject,
        text,
    }
}

/// Build the password-reset message (10-minute single-use reset link).
pub fn render_password_reset_email(
    recipient_name: &str,
    recipient_email: &str,
    reset_url: &str,
) -> RenderedEmail {
    let subject = "Reset your UgaDocs password".to_string();
    let body_html = format!(
        r#"<p style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;color:#176b45;">Password Reset</p>
        <h1 style="margin:0 0 14px;font-size:22px;color:#111915;">Reset your password</h1>
        <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#2f3b35;">Hi <strong>{name}</strong>, tap below to reset the password for <strong>{email}</strong>.</p>
        <p style="margin:0 0 20px;"><a href="{url}" style="display:inline-block;padding:13px 26px;border-radius:9px;background:#176b45;color:#ffffff;font-weight:600;text-decoration:none;">Reset Password</a></p>
        <p style="margin:0;padding:12px 14px;background:#fffbeb;border:1px solid #f5d08a;border-radius:10px;font-size:13px;color:#78350f;"><strong>Security notice:</strong> This link expires in <strong>10 minutes</strong> and works only once.</p>"#,
        name = escape_html(recipient_name),
        email = escape_html(recipient_email),
        url = escape_html(reset_url),
    );
    let text = format!(
        "Hi {recipient_name},\n\nReset your UgaDocs password ({recipient_email}):\n{reset_url}\n\nThis single-use link expires in 10 minutes.\nSent from {DEFAULT_AUTH_EMAIL_FROM}"
    );
    RenderedEmail {
        from: format!("{DEFAULT_AUTH_EMAIL_FROM_NAME} <{DEFAULT_AUTH_EMAIL_FROM}>"),
        html: wrap_ugadocs_email(&subject, &body_html),
        subject,
        text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn activation_token_is_single_use_and_expires_after_10_minutes() {
        let mut store = AuthActionTokenStore::new();
        let t0 = 1_700_000_000;
        let tok = store.issue("usr_1", AuthTokenPurpose::EmailVerify, t0);
        assert_eq!(
            store.consume(&tok, AuthTokenPurpose::EmailVerify, t0 + 120),
            Ok("usr_1".to_string())
        );
        // Second tap must fail immediately
        assert_eq!(
            store.consume(&tok, AuthTokenPurpose::EmailVerify, t0 + 121),
            Err(TokenConsumeError::AlreadyUsed)
        );
        // Token expired after 10 minutes (600s) must fail
        let tok2 = store.issue("usr_2", AuthTokenPurpose::PasswordReset, t0);
        assert_eq!(
            store.consume(&tok2, AuthTokenPurpose::PasswordReset, t0 + 601),
            Err(TokenConsumeError::Expired)
        );
    }

    #[test]
    fn rendered_emails_include_ugadocs_logo_and_sender() {
        let mail = render_signup_verification_email("Amanya", "u@example.ug", "https://ugadocs.dev/verify-email?token=abc");
        assert!(mail.from.contains("amanya@ugadocs.dev"));
        assert!(mail.html.contains("https://ugadocs.dev/brand-icon.png"));
        assert!(mail.html.contains("10 minutes"));
    }
}
