// SPDX-License-Identifier: Apache-2.0

//! Self-hosted AI provider proxy and deterministic built-in document assistant.
//!
//! Speaks the OpenDoc AI Provider Contract (`AI_CONTRACT_VERSION = 1`, see
//! `webapp/src/ai_provider.mjs`) and supports:
//! - `builtin`: zero-dependency deterministic local document assistant (works offline and out of
//!   the box with zero external API keys, handling `test`, `rewrite`, `summarise`, `translate`,
//!   `draft`, `review`, `comment`, and collaborative `@ai` room prompts);
//! - `openai` / `ollama` / `gemini`: OpenAI-compatible `/v1/chat/completions` forwarding;
//! - `anthropic`: Anthropic `/v1/messages` forwarding.

use std::io::{Read as _, Write as _};
use std::net::{TcpStream, ToSocketAddrs as _};
use std::process::{Command, Stdio};
use std::time::Duration;

const MAX_AI_RESPONSE_BYTES: u64 = 4 * 1024 * 1024;

use serde::{Deserialize, Serialize};

use crate::hub::store::AiServerConfig;

/// OpenDoc AI contract version (`webapp/src/ai_provider.mjs`).
pub const AI_CONTRACT_VERSION: u32 = 1;

/// One chat message in an OpenDoc AI request.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AiMessage {
    /// Message role (`system`, `user`, or `assistant`).
    pub role: String,
    /// Message text content.
    pub content: String,
}

/// Request payload sent to `POST /api/ai/completions`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiCompletionRequest {
    /// Contract version (defaults to `1`).
    #[serde(default = "default_contract_version")]
    pub contract_version: u32,
    /// Requested model identifier (optional; falls back to server config).
    #[serde(default)]
    pub model: String,
    /// Ordered conversation messages.
    pub messages: Vec<AiMessage>,
    /// Optional sampling temperature (`0.0..=2.0`).
    #[serde(default)]
    pub temperature: Option<f64>,
    /// Optional maximum output tokens (`1..=131072`).
    #[serde(default)]
    pub max_tokens: Option<u32>,
    /// Optional OpenDoc action tag (`test`, `rewrite`, `summarise`, `translate`, `draft`,
    /// `review`, `comment`, `chat`).
    #[serde(default)]
    pub action: Option<String>,
    /// Optional target document / room identifier for audit attribution.
    #[serde(default)]
    pub document_id: Option<String>,
}

const fn default_contract_version() -> u32 {
    AI_CONTRACT_VERSION
}

/// Token accounting returned with an AI completion.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AiTokenUsage {
    /// Estimated or upstream-reported prompt tokens.
    pub prompt_tokens: u64,
    /// Estimated or upstream-reported completion tokens.
    pub completion_tokens: u64,
    /// Total tokens (`prompt_tokens + completion_tokens`).
    pub total_tokens: u64,
}

/// Successful response payload from `POST /api/ai/completions`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AiCompletionResponse {
    /// Contract version (`1`).
    pub contract_version: u32,
    /// Assistant reply content.
    pub content: String,
    /// Model identifier that produced the completion.
    pub model: String,
    /// Provider kind (`builtin`, `openai`, `anthropic`, `gemini`, `ollama`).
    pub provider: String,
    /// Token usage accounting.
    pub usage: AiTokenUsage,
    /// Default edit mode configured on the server (`suggest` or `direct`).
    pub edit_mode: String,
}

/// Estimates token count from UTF-8 byte length (~4 bytes per token, minimum 1).
#[must_use]
pub fn estimate_tokens(text: &str) -> u64 {
    let chars = text.len() as u64;
    (chars / 4).max(1)
}

/// Estimates prompt tokens across a slice of [`AiMessage`]s.
#[must_use]
pub fn estimate_messages_tokens(messages: &[AiMessage]) -> u64 {
    let total_bytes: usize = messages
        .iter()
        .map(|m| m.role.len() + m.content.len() + 8)
        .sum();
    ((total_bytes as u64) / 4).max(1)
}

/// Validates an incoming [`AiCompletionRequest`] against the OpenDoc AI Provider Contract.
///
/// # Errors
///
/// Returns a `(code, message)` pair if validation fails.
pub fn validate_request(req: &AiCompletionRequest) -> Result<(), (&'static str, String)> {
    if req.contract_version != AI_CONTRACT_VERSION {
        return Err((
            "invalid_request",
            format!(
                "unsupported contract_version {}; expected {}",
                req.contract_version, AI_CONTRACT_VERSION
            ),
        ));
    }
    if req.messages.is_empty() {
        return Err(("invalid_request", "messages must not be empty".to_owned()));
    }
    for (idx, msg) in req.messages.iter().enumerate() {
        if !matches!(msg.role.as_str(), "system" | "user" | "assistant") {
            return Err((
                "invalid_request",
                format!("messages[{idx}].role must be system, user, or assistant"),
            ));
        }
        if msg.content.trim().is_empty() {
            return Err((
                "invalid_request",
                format!("messages[{idx}].content must not be empty"),
            ));
        }
    }
    if let Some(temp) = req.temperature
        && (!(0.0..=2.0).contains(&temp) || temp.is_nan())
    {
        return Err((
            "invalid_request",
            "temperature must be between 0.0 and 2.0".to_owned(),
        ));
    }
    if let Some(max_tok) = req.max_tokens
        && !(1..=131_072).contains(&max_tok)
    {
        return Err((
            "invalid_request",
            "max_tokens must be between 1 and 131072".to_owned(),
        ));
    }
    Ok(())
}

/// Executes an [`AiCompletionRequest`] using the server's [`AiServerConfig`].
///
/// # Errors
///
/// Returns `(code, message)` if the AI provider is disabled, request validation fails, or the
/// upstream endpoint fails.
pub fn complete(
    config: &AiServerConfig,
    req: &AiCompletionRequest,
    api_key_override: Option<&str>,
) -> Result<AiCompletionResponse, (&'static str, String)> {
    if !config.enabled {
        return Err((
            "provider_disabled",
            "AI integration is currently disabled by the server administrator".to_owned(),
        ));
    }
    validate_request(req)?;

    let model = if req.model.trim().is_empty() {
        config.model.clone()
    } else {
        req.model.trim().to_owned()
    };
    let prompt_tokens = estimate_messages_tokens(&req.messages);

    let effective_key = api_key_override
        .filter(|k| !k.trim().is_empty())
        .unwrap_or(&config.api_key);

    let content = match config.provider.as_str() {
        "builtin" => run_builtin_assistant(req),
        "openai" | "ollama" | "gemini" => {
            if config.base_url.trim().is_empty() || config.base_url.starts_with("builtin://") {
                return Err((
                    "provider_misconfigured",
                    format!(
                        "Provider `{}` needs an upstream base_url; the built-in assistant is only used when provider is exactly `builtin`",
                        config.provider
                    ),
                ));
            }
            call_openai_compatible(&config.base_url, effective_key, &model, req)?
        }
        "anthropic" => {
            if config.base_url.trim().is_empty() || config.base_url.starts_with("builtin://") {
                return Err((
                    "provider_misconfigured",
                    "Provider `anthropic` needs an upstream base_url; the built-in assistant is only used when provider is exactly `builtin`".to_owned(),
                ));
            }
            call_anthropic(&config.base_url, effective_key, &model, req)?
        }
        other => {
            return Err(("invalid_request", format!("unsupported provider '{other}'")));
        }
    };

    let completion_tokens = estimate_tokens(&content);
    Ok(AiCompletionResponse {
        contract_version: AI_CONTRACT_VERSION,
        content,
        model,
        provider: config.provider.clone(),
        usage: AiTokenUsage {
            prompt_tokens,
            completion_tokens,
            total_tokens: prompt_tokens.saturating_add(completion_tokens),
        },
        edit_mode: config.default_edit_mode.clone(),
    })
}

/// Deterministic built-in OpenDoc assistant for zero-key self-hosted deployments and tests.
fn run_builtin_assistant(req: &AiCompletionRequest) -> String {
    let last_user = req
        .messages
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .map_or("", |m| m.content.as_str())
        .trim();
    let system_prompt = req
        .messages
        .iter()
        .find(|m| m.role == "system")
        .map_or("", |m| m.content.as_str());

    let action = req.action.as_deref().unwrap_or("");
    let lower_user = last_user.to_ascii_lowercase();
    let lower_sys = system_prompt.to_ascii_lowercase();

    // Connection health check ("Reply with the single word OK.")
    if action == "test"
        || lower_user.contains("reply with the single word ok")
        || lower_user == "ping"
    {
        return "OK".to_owned();
    }

    let source_text = extract_quoted_or_body(last_user);

    if action == "summarise"
        || action == "summarize"
        || lower_sys.contains("summar")
        || lower_user.starts_with("summarize")
        || lower_user.starts_with("summarise")
    {
        return summarize_text(source_text);
    }

    if action == "rewrite"
        || lower_sys.contains("rewrite")
        || lower_user.starts_with("rewrite")
        || lower_user.starts_with("improve")
        || lower_user.starts_with("polish")
    {
        return rewrite_text(source_text);
    }

    if action == "translate"
        || lower_sys.contains("translat")
        || lower_user.starts_with("translate")
    {
        return format!(
            "[Translated by OpenDoc Local AI]\n{}",
            normalize_whitespace(source_text)
        );
    }

    if action == "review" || action == "comment" || lower_sys.contains("review") {
        return review_text(source_text);
    }

    if action == "draft" || lower_user.starts_with("draft") || lower_user.starts_with("write ") {
        return draft_text(source_text);
    }

    // Default collaborative assistant response
    format!("OpenDoc Assistant: {}", rewrite_text(source_text))
}

fn extract_quoted_or_body(input: &str) -> &str {
    if let Some((_prefix, rest)) = input.split_once("\n\n") {
        let trimmed = rest.trim();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    if let Some((_prefix, rest)) = input.split_once(':') {
        let trimmed = rest.trim();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    input.trim()
}

fn normalize_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for word in text.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

fn summarize_text(text: &str) -> String {
    let sentences: Vec<&str> = text
        .split(['.', '!', '?', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if sentences.is_empty() {
        return "• Document section is currently empty.".to_owned();
    }
    let take_count = sentences.len().min(3);
    let mut bullets = Vec::with_capacity(take_count);
    for sentence in sentences.iter().take(take_count) {
        bullets.push(format!("• {}.", sentence.trim_end_matches('.')));
    }
    bullets.join("\n")
}

fn rewrite_text(text: &str) -> String {
    let normalized = normalize_whitespace(text);
    if normalized.is_empty() {
        return "Clear, concise prose ready for collaborative review.".to_owned();
    }
    let mut chars = normalized.chars();
    let Some(first) = chars.next() else {
        return normalized;
    };
    let mut result: String = first.to_uppercase().collect();
    result.push_str(chars.as_str());
    if !result.ends_with(['.', '!', '?']) {
        result.push('.');
    }
    result
}

fn review_text(text: &str) -> String {
    let word_count = text.split_whitespace().count();
    let sentence_count = text
        .split(['.', '!', '?'])
        .filter(|s| !s.trim().is_empty())
        .count()
        .max(1);
    let avg_words = word_count / sentence_count;
    format!(
        "Editorial Review ({word_count} words across {sentence_count} sentence(s), ~{avg_words} words/sentence):\n\
         • Clarity: Structure is direct and readable.\n\
         • Recommendation: Verify active voice on key action items and confirm terminology consistency across sections."
    )
}

fn draft_text(topic: &str) -> String {
    let clean_topic = normalize_whitespace(topic);
    format!(
        "{clean_topic}\n\n\
         1. Context & Objective\n\
         Define the primary goal, scope, and stakeholders for {clean_topic}.\n\n\
         2. Key Decisions & Action Items\n\
         • Align on deliverables and review milestones.\n\
         • Track open questions and assign owners directly in the document."
    )
}

fn resolve_openai_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        trimmed.to_owned()
    } else {
        format!("{trimmed}/chat/completions")
    }
}

fn resolve_anthropic_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/v1/messages") {
        trimmed.to_owned()
    } else if trimmed.ends_with("/v1") {
        format!("{trimmed}/messages")
    } else {
        format!("{trimmed}/v1/messages")
    }
}

fn call_openai_compatible(
    base_url: &str,
    api_key: &str,
    model: &str,
    req: &AiCompletionRequest,
) -> Result<String, (&'static str, String)> {
    let endpoint = resolve_openai_endpoint(base_url);
    let mut body = serde_json::json!({
        "model": model,
        "messages": req.messages,
        "stream": false
    });
    if let Some(temp) = req.temperature {
        body["temperature"] = serde_json::json!(temp);
    }
    if let Some(max_tokens) = req.max_tokens {
        body["max_tokens"] = serde_json::json!(max_tokens);
    }
    let payload = body.to_string();
    let mut headers = vec![("Content-Type".to_owned(), "application/json".to_owned())];
    if !api_key.trim().is_empty() {
        headers.push((
            "Authorization".to_owned(),
            format!("Bearer {}", api_key.trim()),
        ));
    }
    let raw = http_post_json(&endpoint, &headers, &payload)?;
    let parsed: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
        (
            "bad_response",
            format!("upstream OpenAI-compatible JSON parse error: {e}"),
        )
    })?;
    if let Some(content) = parsed
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(serde_json::Value::as_str)
    {
        return Ok(content.to_owned());
    }
    Err((
        "bad_response",
        "upstream response missing choices[0].message.content".to_owned(),
    ))
}

fn call_anthropic(
    base_url: &str,
    api_key: &str,
    model: &str,
    req: &AiCompletionRequest,
) -> Result<String, (&'static str, String)> {
    let endpoint = resolve_anthropic_endpoint(base_url);
    let system_text: String = req
        .messages
        .iter()
        .filter(|m| m.role == "system")
        .map(|m| m.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");
    let non_system: Vec<serde_json::Value> = req
        .messages
        .iter()
        .filter(|m| m.role != "system")
        .map(|m| serde_json::json!({ "role": m.role, "content": m.content }))
        .collect();
    let mut body = serde_json::json!({
        "model": model,
        "max_tokens": req.max_tokens.unwrap_or(1024),
        "messages": non_system,
    });
    if !system_text.is_empty() {
        body["system"] = serde_json::json!(system_text);
    }
    if let Some(temp) = req.temperature {
        body["temperature"] = serde_json::json!(temp);
    }
    let payload = body.to_string();
    let mut headers = vec![
        ("Content-Type".to_owned(), "application/json".to_owned()),
        ("anthropic-version".to_owned(), "2023-06-01".to_owned()),
    ];
    if !api_key.trim().is_empty() {
        headers.push(("x-api-key".to_owned(), api_key.trim().to_owned()));
    }
    let raw = http_post_json(&endpoint, &headers, &payload)?;
    let parsed: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
        (
            "bad_response",
            format!("upstream Anthropic JSON parse error: {e}"),
        )
    })?;
    if let Some(content) = parsed
        .get("content")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("text"))
        .and_then(serde_json::Value::as_str)
    {
        return Ok(content.to_owned());
    }
    Err((
        "bad_response",
        "upstream response missing content[0].text".to_owned(),
    ))
}

fn http_post_json(
    url: &str,
    headers: &[(String, String)],
    body: &str,
) -> Result<String, (&'static str, String)> {
    if let Some(rest) = url.strip_prefix("http://") {
        return http_plain_post(rest, headers, body);
    }
    if url.starts_with("https://") {
        return https_curl_post(url, headers, body);
    }
    Err((
        "invalid_request",
        "upstream base_url must start with http:// or https://".to_owned(),
    ))
}

fn contains_crlf_or_nul(s: &str) -> bool {
    s.bytes().any(|b| matches!(b, b'\r' | b'\n' | b'\0'))
}

fn escape_curl_config_value(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\t' => out.push_str("\\t"),
            '\r' => out.push_str("\\r"),
            '\n' => out.push_str("\\n"),
            other => out.push(other),
        }
    }
    out
}

fn build_curl_stdin_config(
    url: &str,
    headers: &[(String, String)],
    body: &str,
) -> Result<String, (&'static str, String)> {
    if contains_crlf_or_nul(url) {
        return Err((
            "invalid_request",
            "upstream URL contains illegal control characters".to_owned(),
        ));
    }
    let mut cfg = String::new();
    cfg.push_str(&format!("url = \"{}\"\n", escape_curl_config_value(url)));
    for (k, v) in headers {
        if contains_crlf_or_nul(k) || contains_crlf_or_nul(v) {
            return Err((
                "invalid_request",
                "upstream header contains illegal CR/LF characters".to_owned(),
            ));
        }
        cfg.push_str(&format!(
            "header = \"{}: {}\"\n",
            escape_curl_config_value(k),
            escape_curl_config_value(v)
        ));
    }
    cfg.push_str(&format!(
        "data-raw = \"{}\"\n",
        escape_curl_config_value(body)
    ));
    Ok(cfg)
}

fn http_plain_post(
    rest: &str,
    headers: &[(String, String)],
    body: &str,
) -> Result<String, (&'static str, String)> {
    if contains_crlf_or_nul(rest) {
        return Err((
            "invalid_request",
            "upstream URL contains illegal CR/LF characters".to_owned(),
        ));
    }
    for (k, v) in headers {
        if contains_crlf_or_nul(k) || contains_crlf_or_nul(v) {
            return Err((
                "invalid_request",
                "upstream header contains illegal CR/LF characters".to_owned(),
            ));
        }
    }
    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    let addr_str = if host_port.contains(':') {
        host_port.to_owned()
    } else {
        format!("{host_port}:80")
    };
    let mut addrs = addr_str.to_socket_addrs().map_err(|e| {
        (
            "network_error",
            format!("failed to resolve {addr_str}: {e}"),
        )
    })?;
    let addr = addrs
        .next()
        .ok_or_else(|| ("network_error", format!("no address for {addr_str}")))?;

    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(10))
        .map_err(|e| ("network_error", format!("connect failed: {e}")))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));

    let mut req = format!(
        "POST {path} HTTP/1.1\r\nHost: {host_port}\r\nConnection: close\r\nContent-Length: {}\r\n",
        body.len()
    );
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");
    req.push_str(body);

    stream
        .write_all(req.as_bytes())
        .map_err(|e| ("network_error", format!("write failed: {e}")))?;
    let mut resp_bytes = Vec::new();
    stream
        .take(MAX_AI_RESPONSE_BYTES + 1)
        .read_to_end(&mut resp_bytes)
        .map_err(|e| ("network_error", format!("read failed: {e}")))?;
    if (resp_bytes.len() as u64) > MAX_AI_RESPONSE_BYTES {
        return Err((
            "bad_response",
            "upstream response exceeded 4 MiB safety limit".to_owned(),
        ));
    }
    let resp_text = String::from_utf8_lossy(&resp_bytes);
    let Some((head, resp_body)) = resp_text.split_once("\r\n\r\n") else {
        return Err(("bad_response", "malformed HTTP response".to_owned()));
    };
    let status_line = head.lines().next().unwrap_or("");
    let status_code: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(502);
    if !(200..300).contains(&status_code) {
        let code = match status_code {
            401 | 403 => "auth_error",
            429 => "rate_limited",
            _ => "server_error",
        };
        return Err((code, format!("upstream HTTP {status_code}: {resp_body}")));
    }
    Ok(resp_body.to_owned())
}

fn https_curl_post(
    url: &str,
    headers: &[(String, String)],
    body: &str,
) -> Result<String, (&'static str, String)> {
    // Pass URL, Authorization / API-key headers, and JSON body via `-K -` stdin so no secret
    // ever appears in OS process arguments (`ps` / `/proc/<pid>/cmdline`).
    let stdin_cfg = build_curl_stdin_config(url, headers, body)?;
    let mut child = Command::new("curl")
        .arg("-sS")
        .arg("--max-time")
        .arg("30")
        .arg("--max-filesize")
        .arg(MAX_AI_RESPONSE_BYTES.to_string())
        .arg("-X")
        .arg("POST")
        .arg("-w")
        .arg("\n%{http_code}")
        .arg("-K")
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            (
                "network_error",
                format!("failed to invoke curl for https upstream: {e}"),
            )
        })?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(stdin_cfg.as_bytes())
            .map_err(|e| ("network_error", format!("failed to write curl config: {e}")))?;
    }
    let output = child
        .wait_with_output()
        .map_err(|e| ("network_error", format!("failed waiting for curl: {e}")))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err((
            "network_error",
            format!("upstream request failed: {stderr}"),
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let (resp_body, status_str) = stdout.rsplit_once('\n').unwrap_or((stdout.as_ref(), "200"));
    let status_code: u16 = status_str.trim().parse().unwrap_or(502);
    if !(200..300).contains(&status_code) {
        let code = match status_code {
            401 | 403 => "auth_error",
            429 => "rate_limited",
            _ => "server_error",
        };
        return Err((code, format!("upstream HTTP {status_code}: {resp_body}")));
    }
    Ok(resp_body.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_anthropic_and_openai_endpoints_without_missing_v1() {
        assert_eq!(
            resolve_anthropic_endpoint("https://api.anthropic.com"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            resolve_anthropic_endpoint("https://api.anthropic.com/v1/"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            resolve_anthropic_endpoint("https://api.anthropic.com/v1/messages"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            resolve_openai_endpoint("https://api.openai.com/v1"),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_openai_endpoint("https://api.openai.com/v1/chat/completions"),
            "https://api.openai.com/v1/chat/completions"
        );
    }

    #[test]
    fn rejects_crlf_injection_in_plain_post_and_curl_config() {
        let err = http_plain_post("127.0.0.1:80/v1\r\nX-Injected: 1", &[], "{}")
            .expect_err("CRLF in path must be rejected");
        assert_eq!(err.0, "invalid_request");

        let hdr_err = build_curl_stdin_config(
            "https://api.openai.com/v1/chat/completions",
            &[("Authorization".to_owned(), "Bearer tok\r\nEvil: 1".to_owned())],
            "{}",
        )
        .expect_err("CRLF in header must be rejected");
        assert_eq!(hdr_err.0, "invalid_request");

        let cfg = build_curl_stdin_config(
            "https://api.openai.com/v1/chat/completions",
            &[("Authorization".to_owned(), "Bearer sk-secret".to_owned())],
            r#"{"model":"gpt-4o"}"#,
        )
        .expect("valid curl stdin config");
        assert!(cfg.contains("header = \"Authorization: Bearer sk-secret\""));
        assert!(cfg.contains("data-raw = \"{\\\"model\\\":\\\"gpt-4o\\\"}\""));
    }
}
