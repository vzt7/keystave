//! Host-side BYOK LLM relay.
//!
//! The webview builds a provider-shaped request body; the host attaches the stored API key and
//! posts it to the endpoint from `.keystave/config.toml`. The key never reaches the webview, and
//! the target URL is never taken from the webview, so the relay cannot be aimed elsewhere.
//!
//! The settings form can also list a provider's models and probe it before saving. Those calls
//! take the unsaved endpoint from the form, so they only ever attach a key the user typed, or the
//! stored key while the form still points at the endpoint it was saved for (`draft_router_config`
//! on the workbench), and they hand back model ids or a status line, never a raw response body.

use std::time::{Duration, Instant};

use anyhow::{bail, Result};
use keystave_core::{RouterSection, StructurerRouter};
use serde::Serialize;
use serde_json::{json, Value};

/// The only cap on a BYOK request's duration; the webview adds no timeout of its own, and the
/// user's stop only releases the waiting turn (the host request then finishes and is discarded).
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
/// Listing models and the connection test are interactive, so they give up sooner.
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_ERROR_CHARS: usize = 240;
const ANTHROPIC_VERSION: &str = "2023-06-01";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LlmApi {
    OpenAiChat,
    AnthropicMessages,
}

impl LlmApi {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "openai_chat" => Some(Self::OpenAiChat),
            "anthropic_messages" => Some(Self::AnthropicMessages),
            _ => None,
        }
    }

    pub fn endpoint_url(self, base_url: &str) -> String {
        let base = base_url.trim().trim_end_matches('/');
        match self {
            Self::OpenAiChat => format!("{base}/chat/completions"),
            Self::AnthropicMessages if base.ends_with("/messages") => base.to_string(),
            Self::AnthropicMessages if base.ends_with("/v1") => format!("{base}/messages"),
            Self::AnthropicMessages => format!("{base}/v1/messages"),
        }
    }

    /// The provider's model listing: OpenAI-style `GET {base}/models`, Anthropic `GET /v1/models`.
    pub fn models_url(self, base_url: &str) -> String {
        let base = base_url.trim().trim_end_matches('/');
        match self {
            Self::OpenAiChat => format!("{base}/models"),
            Self::AnthropicMessages => {
                let base = base.strip_suffix("/messages").unwrap_or(base);
                let base = base.strip_suffix("/v1").unwrap_or(base);
                format!("{base}/v1/models?limit=1000")
            }
        }
    }

    /// The wire protocol a configured provider speaks (`anthropic`, else OpenAI chat).
    pub fn for_provider(provider: &str) -> Self {
        if provider.trim().eq_ignore_ascii_case("anthropic") {
            Self::AnthropicMessages
        } else {
            Self::OpenAiChat
        }
    }
}

#[derive(Debug, Serialize)]
pub struct ProxyResponse {
    pub status: u16,
    /// Parsed JSON when the provider answered with JSON, otherwise the raw text.
    pub body: Value,
}

#[derive(Debug, Serialize)]
pub struct ConnectionTest {
    pub ok: bool,
    pub status: u16,
    pub latency_ms: u64,
    /// The provider's error message on failure, empty on success.
    pub message: String,
}

pub fn relay(config: &RouterSection, api: LlmApi, body: &Value) -> Result<ProxyResponse> {
    if !config.enabled {
        bail!("BYOK provider is disabled");
    }
    let url = checked_url(api.endpoint_url(&config.base_url))?;
    let api_key = StructurerRouter::new(config.clone()).resolve_api_key();
    let request = authorized(agent(REQUEST_TIMEOUT).post(&url), api, api_key.as_deref())?
        .header("Content-Type", "application/json");
    let mut response = request.send(serde_json::to_vec(body)?)?;
    let status = response.status().as_u16();
    let text = read_body(&mut response)?;
    let body = serde_json::from_str(&text).unwrap_or(Value::String(text));
    Ok(ProxyResponse { status, body })
}

/// Lists the model ids the configured endpoint serves, sorted and de-duplicated.
pub fn list_models(config: &RouterSection) -> Result<Vec<String>> {
    let api = LlmApi::for_provider(&config.provider);
    let url = checked_url(api.models_url(&config.base_url))?;
    let api_key = StructurerRouter::new(config.clone()).resolve_api_key();
    let mut response =
        authorized(agent(PROBE_TIMEOUT).get(&url), api, api_key.as_deref())?.call()?;
    let status = response.status().as_u16();
    let text = read_body(&mut response)?;
    let body: Value = serde_json::from_str(&text).unwrap_or(Value::String(text));
    if !(200..300).contains(&status) {
        bail!("HTTP {status}: {}", error_message(&body));
    }
    let ids = parse_model_ids(&body);
    if ids.is_empty() {
        bail!("the provider returned no models");
    }
    Ok(ids)
}

/// Sends a one-line chat turn to `model` and reports whether the provider answered.
pub fn test_connection(config: &RouterSection, model: &str) -> Result<ConnectionTest> {
    let model = model.trim();
    if model.is_empty() {
        bail!("pick a model to test");
    }
    let api = LlmApi::for_provider(&config.provider);
    let url = checked_url(api.endpoint_url(&config.base_url))?;
    let api_key = StructurerRouter::new(config.clone()).resolve_api_key();
    let body = probe_body(api, &config.provider, model);
    let request = authorized(agent(PROBE_TIMEOUT).post(&url), api, api_key.as_deref())?
        .header("Content-Type", "application/json");
    let started = Instant::now();
    let mut response = request.send(serde_json::to_vec(&body)?)?;
    let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let status = response.status().as_u16();
    let ok = (200..300).contains(&status);
    let message = if ok {
        String::new()
    } else {
        let text = read_body(&mut response)?;
        error_message(&serde_json::from_str(&text).unwrap_or(Value::String(text)))
    };
    Ok(ConnectionTest {
        ok,
        status,
        latency_ms,
        message,
    })
}

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .build()
        .into()
}

fn checked_url(url: String) -> Result<String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        bail!("BYOK base URL must be http(s): {url}");
    }
    Ok(url)
}

fn authorized<B>(
    request: ureq::RequestBuilder<B>,
    api: LlmApi,
    api_key: Option<&str>,
) -> Result<ureq::RequestBuilder<B>> {
    Ok(match (api, api_key) {
        (LlmApi::OpenAiChat, Some(key)) => {
            request.header("Authorization", &format!("Bearer {key}"))
        }
        (LlmApi::OpenAiChat, None) => request,
        (LlmApi::AnthropicMessages, Some(key)) => request
            .header("x-api-key", key)
            .header("anthropic-version", ANTHROPIC_VERSION),
        (LlmApi::AnthropicMessages, None) => bail!("Anthropic requires an API key"),
    })
}

fn read_body(response: &mut ureq::http::Response<ureq::Body>) -> Result<String> {
    Ok(response
        .body_mut()
        .with_config()
        .limit(MAX_RESPONSE_BYTES)
        .lossy_utf8(true)
        .read_to_string()?)
}

/// The smallest request that proves the key, endpoint and model id all work. OpenAI's own
/// reasoning models reject `max_tokens`, so the official endpoint gets `max_completion_tokens`.
fn probe_body(api: LlmApi, provider: &str, model: &str) -> Value {
    let messages = json!([{ "role": "user", "content": "ping" }]);
    match api {
        LlmApi::AnthropicMessages => {
            json!({ "model": model, "max_tokens": 8, "messages": messages })
        }
        LlmApi::OpenAiChat if provider.trim().eq_ignore_ascii_case("openai") => {
            json!({ "model": model, "max_completion_tokens": 16, "messages": messages })
        }
        LlmApi::OpenAiChat => json!({ "model": model, "max_tokens": 8, "messages": messages }),
    }
}

/// Model ids from `{ data: [...] }` (OpenAI, Anthropic, most gateways), `{ models: [...] }` or a
/// bare array, where each entry is an id string or an object with `id` (or Ollama's `name`).
fn parse_model_ids(body: &Value) -> Vec<String> {
    let entries = body
        .get("data")
        .or_else(|| body.get("models"))
        .unwrap_or(body)
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut ids: Vec<String> = entries
        .iter()
        .filter_map(|entry| match entry {
            Value::String(id) => Some(id.as_str()),
            _ => entry
                .get("id")
                .or_else(|| entry.get("name"))
                .and_then(Value::as_str),
        })
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .collect();
    ids.sort();
    ids.dedup();
    ids
}

/// A short, single-line error from a provider body: `error.message`, `error`, `message`, or text.
fn error_message(body: &Value) -> String {
    let text = body
        .pointer("/error/message")
        .or_else(|| body.get("error"))
        .or_else(|| body.get("message"))
        .unwrap_or(body);
    let text = match text {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() > MAX_ERROR_CHARS {
        let cut: String = line.chars().take(MAX_ERROR_CHARS).collect();
        format!("{cut}…")
    } else {
        line
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn endpoint_urls_match_frontend_conventions() {
        assert_eq!(
            LlmApi::OpenAiChat.endpoint_url("http://127.0.0.1:11434/v1/"),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert_eq!(
            LlmApi::AnthropicMessages.endpoint_url("https://api.anthropic.com"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            LlmApi::AnthropicMessages.endpoint_url("https://api.anthropic.com/v1"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(LlmApi::parse("openai_chat"), Some(LlmApi::OpenAiChat));
        assert_eq!(LlmApi::parse("https://evil.example"), None);
    }

    #[test]
    fn relay_attaches_stored_key_and_returns_provider_json() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = stream.read(&mut chunk).expect("read");
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf);
                if let Some(idx) = text.find("\r\n\r\n") {
                    if text[idx + 4..].contains("\"model\"") {
                        break;
                    }
                }
            }
            let body = r#"{"choices":[{"message":{"content":"ok"}}]}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .expect("write");
            String::from_utf8_lossy(&buf).to_string()
        });

        let cfg = RouterSection {
            enabled: true,
            provider: "openai".into(),
            model: "gpt-test".into(),
            models: vec!["gpt-test".into()],
            base_url: format!("http://127.0.0.1:{port}/v1"),
            api_key: "sk-secret-1234".into(),
            api_key_env: String::new(),
            override_global: false,
        };
        let resp = relay(&cfg, LlmApi::OpenAiChat, &json!({ "model": "gpt-test" })).expect("relay");
        assert_eq!(resp.status, 200);
        assert_eq!(resp.body["choices"][0]["message"]["content"], "ok");

        let raw_request = server.join().expect("server").to_ascii_lowercase();
        assert!(raw_request.starts_with("post /v1/chat/completions "));
        assert!(raw_request.contains("authorization: bearer sk-secret-1234"));
    }

    #[test]
    fn model_urls_follow_each_protocol() {
        assert_eq!(
            LlmApi::OpenAiChat.models_url("https://api.deepseek.com/v1/"),
            "https://api.deepseek.com/v1/models"
        );
        for base in [
            "https://api.anthropic.com",
            "https://api.anthropic.com/v1",
            "https://api.anthropic.com/v1/messages",
        ] {
            assert_eq!(
                LlmApi::AnthropicMessages.models_url(base),
                "https://api.anthropic.com/v1/models?limit=1000"
            );
        }
        assert_eq!(LlmApi::for_provider("Anthropic"), LlmApi::AnthropicMessages);
        assert_eq!(
            LlmApi::for_provider("openai-compatible"),
            LlmApi::OpenAiChat
        );
    }

    #[test]
    fn model_ids_parse_from_common_list_shapes() {
        let openai = json!({ "object": "list", "data": [{ "id": "gpt-b" }, { "id": "gpt-a" }, { "id": "gpt-a" }] });
        assert_eq!(parse_model_ids(&openai), vec!["gpt-a", "gpt-b"]);
        let ollama = json!({ "models": [{ "name": "qwen2.5:14b" }] });
        assert_eq!(parse_model_ids(&ollama), vec!["qwen2.5:14b"]);
        assert_eq!(parse_model_ids(&json!(["m1", " "])), vec!["m1"]);
        assert!(parse_model_ids(&json!({ "error": "nope" })).is_empty());
    }

    #[test]
    fn provider_errors_shrink_to_one_line() {
        let body = json!({ "error": { "message": "Invalid\n  API key", "type": "auth" } });
        assert_eq!(error_message(&body), "Invalid API key");
        assert_eq!(
            error_message(&json!("x".repeat(400))).chars().count(),
            MAX_ERROR_CHARS + 1
        );
    }

    /// Answers one HTTP request with `status` / `body` and returns the raw request text.
    fn serve_once(
        status: &'static str,
        body: &'static str,
    ) -> (u16, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = stream.read(&mut chunk).expect("read");
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf).to_string();
                if let Some(idx) = text.find("\r\n\r\n") {
                    let lower = text.to_ascii_lowercase();
                    let len = lower
                        .split("content-length:")
                        .nth(1)
                        .and_then(|rest| rest.split("\r\n").next())
                        .and_then(|v| v.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if buf.len() >= idx + 4 + len {
                        break;
                    }
                }
            }
            write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .expect("write");
            String::from_utf8_lossy(&buf).to_string()
        });
        (port, server)
    }

    fn draft(provider: &str, port: u16, api_key: &str) -> RouterSection {
        RouterSection {
            enabled: true,
            provider: provider.into(),
            base_url: format!("http://127.0.0.1:{port}/v1"),
            api_key: api_key.into(),
            ..RouterSection::default()
        }
    }

    #[test]
    fn list_models_reads_the_provider_listing() {
        let (port, server) = serve_once(
            "200 OK",
            r#"{"data":[{"id":"deepseek-reasoner"},{"id":"deepseek-chat"}]}"#,
        );
        let ids = list_models(&draft("openai-compatible", port, "sk-list")).expect("list");
        assert_eq!(ids, vec!["deepseek-chat", "deepseek-reasoner"]);
        let raw = server.join().expect("server").to_ascii_lowercase();
        assert!(raw.starts_with("get /v1/models "), "{raw}");
        assert!(raw.contains("authorization: bearer sk-list"));

        let (port, server) = serve_once("401 Unauthorized", r#"{"error":{"message":"bad key"}}"#);
        let err = list_models(&draft("openai", port, "sk-bad")).expect_err("401");
        assert_eq!(err.to_string(), "HTTP 401: bad key");
        server.join().expect("server");
    }

    #[test]
    fn test_connection_sends_a_tiny_turn_and_reports_the_status() {
        let (port, server) =
            serve_once("200 OK", r#"{"choices":[{"message":{"content":"pong"}}]}"#);
        let result = test_connection(&draft("openai", port, "sk-ok"), "o4-mini").expect("probe");
        assert!(result.ok && result.status == 200 && result.message.is_empty());
        let raw = server.join().expect("server");
        assert!(raw
            .to_ascii_lowercase()
            .starts_with("post /v1/chat/completions "));
        assert!(raw.contains(r#""max_completion_tokens":16"#), "{raw}");
        assert!(raw.contains(r#""model":"o4-mini""#));

        let (port, server) = serve_once(
            "404 Not Found",
            r#"{"error":{"message":"model not found"}}"#,
        );
        let result = test_connection(&draft("openai-compatible", port, ""), "nope").expect("probe");
        assert!(!result.ok);
        assert_eq!(
            (result.status, result.message.as_str()),
            (404, "model not found")
        );
        assert!(server.join().expect("server").contains(r#""max_tokens":8"#));

        assert!(test_connection(&draft("openai", port, ""), "  ").is_err());
    }

    #[test]
    fn relay_refuses_disabled_provider() {
        let cfg = RouterSection::default();
        assert!(relay(&cfg, LlmApi::OpenAiChat, &json!({})).is_err());
    }
}
