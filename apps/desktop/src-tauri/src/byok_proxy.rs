//! Host-side BYOK LLM relay.
//!
//! The webview builds a provider-shaped request body; the host attaches the stored API key and
//! posts it to the endpoint from `.keystave/config.toml`. The key never reaches the webview, and
//! the target URL is never taken from the webview, so the relay cannot be aimed elsewhere.

use std::time::Duration;

use anyhow::{bail, Result};
use keystave_core::{RouterSection, StructurerRouter};
use serde::Serialize;
use serde_json::Value;

/// The only cap on a BYOK request's duration; the webview adds no timeout of its own, and the
/// user's stop only releases the waiting turn (the host request then finishes and is discarded).
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;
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
}

#[derive(Debug, Serialize)]
pub struct ProxyResponse {
    pub status: u16,
    /// Parsed JSON when the provider answered with JSON, otherwise the raw text.
    pub body: Value,
}

pub fn relay(config: &RouterSection, api: LlmApi, body: &Value) -> Result<ProxyResponse> {
    if !config.enabled {
        bail!("BYOK provider is disabled");
    }
    let url = api.endpoint_url(&config.base_url);
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        bail!("BYOK base URL must be http(s): {url}");
    }
    let api_key = StructurerRouter::new(config.clone()).resolve_api_key();

    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(REQUEST_TIMEOUT))
        .http_status_as_error(false)
        .build()
        .into();
    let mut request = agent.post(&url).header("Content-Type", "application/json");
    request = match (api, api_key.as_deref()) {
        (LlmApi::OpenAiChat, Some(key)) => {
            request.header("Authorization", &format!("Bearer {key}"))
        }
        (LlmApi::OpenAiChat, None) => request,
        (LlmApi::AnthropicMessages, Some(key)) => request
            .header("x-api-key", key)
            .header("anthropic-version", ANTHROPIC_VERSION),
        (LlmApi::AnthropicMessages, None) => bail!("Anthropic requires an API key"),
    };

    let mut response = request.send(serde_json::to_vec(body)?)?;
    let status = response.status().as_u16();
    let text = response
        .body_mut()
        .with_config()
        .limit(MAX_RESPONSE_BYTES)
        .lossy_utf8(true)
        .read_to_string()?;
    let body = serde_json::from_str(&text).unwrap_or(Value::String(text));
    Ok(ProxyResponse { status, body })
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
    fn relay_refuses_disabled_provider() {
        let cfg = RouterSection::default();
        assert!(relay(&cfg, LlmApi::OpenAiChat, &json!({})).is_err());
    }
}
