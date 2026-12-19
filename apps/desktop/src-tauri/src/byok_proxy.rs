//! Host-side BYOK LLM relay.
//!
//! The webview builds a provider-shaped request body; the host attaches the stored API key from
//! the host secret store (`~/.keystave/secrets.enc` or `api_key_env`) and posts it to the endpoint
//! from `config.toml`. The key never reaches the webview, and the target URL is never taken from
//! the webview, so the relay cannot be aimed elsewhere.
//! Replies stream back one SSE `data:` payload at a time ([`relay_stream`]); an error response or
//! a provider that ignores `stream: true` comes back as one body instead.
//!
//! The settings form can also list a provider's models and probe it before saving. Those calls
//! take the unsaved endpoint from the form, so they only ever attach a key the user typed, or the
//! stored key while the form still points at the endpoint it was saved for (`draft_router_config`
//! on the workbench), and they hand back model ids or a status line, never a raw response body.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{bail, Result};
use keystave_core::RouterSection;
use serde::Serialize;
use serde_json::{json, Value};

/// How long a provider may take to send its response head. A provider that ignores
/// `stream: true` only answers once the whole reply is generated, hence the generous bound.
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(120);
/// Cap on one streamed reply; the webview adds no timeout of its own and stops a stream through
/// [`RelayStreams::cancel`].
const STREAM_TIMEOUT: Duration = Duration::from_secs(600);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_REQUEST_ID_CHARS: usize = 64;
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

#[derive(Debug, Clone, Serialize)]
pub struct StreamOutcome {
    pub status: u16,
    /// `None` when the reply streamed; otherwise the whole body (an error, or a provider that
    /// answered without SSE): parsed JSON when it is JSON, else the raw text.
    pub body: Option<Value>,
}

#[derive(Debug, Serialize)]
pub struct ConnectionTest {
    pub ok: bool,
    pub status: u16,
    pub latency_ms: u64,
    /// The provider's error message on failure, empty on success.
    pub message: String,
}

/// Posts `body` to the effective endpoint and calls `on_data` with each SSE event's `data:` payload
/// until the stream ends, `cancelled` is set, or `on_data` returns `false` (the webview is gone).
pub fn relay_stream(
    config: &RouterSection,
    api: LlmApi,
    body: &Value,
    cancelled: &AtomicBool,
    mut on_data: impl FnMut(String) -> bool,
) -> Result<StreamOutcome> {
    let api_key = config.api_key_for_request().map_err(anyhow::Error::msg)?;
    if cancelled.load(Ordering::Relaxed) {
        bail!("Aborted");
    }
    let url = checked_url(api.endpoint_url(&config.base_url))?;
    let request = authorized(stream_agent().post(&url), api, api_key.as_deref())?
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream");
    let mut response = request.send(serde_json::to_vec(body)?)?;
    let status = response.status().as_u16();
    let is_sse = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("text/event-stream"));
    if !(200..300).contains(&status) || !is_sse {
        let text = read_body(&mut response)?;
        let body = serde_json::from_str(&text).unwrap_or(Value::String(text));
        return Ok(StreamOutcome {
            status,
            body: Some(body),
        });
    }
    let reader = response
        .body_mut()
        .with_config()
        .limit(MAX_RESPONSE_BYTES)
        .reader();
    for_each_sse_data(BufReader::new(reader), |data| {
        !cancelled.load(Ordering::Relaxed) && on_data(data)
    })?;
    Ok(StreamOutcome { status, body: None })
}

/// Calls `on_data` with each event's joined `data:` lines until the input ends or it returns
/// `false`. Lines are read whole, so a multi-byte character is never split.
fn for_each_sse_data(
    mut reader: impl BufRead,
    mut on_data: impl FnMut(String) -> bool,
) -> std::io::Result<()> {
    let mut raw = Vec::new();
    let mut data: Vec<String> = Vec::new();
    loop {
        raw.clear();
        let n = reader.read_until(b'\n', &mut raw)?;
        let line = String::from_utf8_lossy(&raw);
        let line = line.trim_end_matches(['\n', '\r']);
        if n == 0 || line.is_empty() {
            if !data.is_empty() && !on_data(data.join("\n")) {
                return Ok(());
            }
            data.clear();
            if n == 0 {
                return Ok(());
            }
        } else if let Some(rest) = line.strip_prefix("data:") {
            data.push(rest.strip_prefix(' ').unwrap_or(rest).to_string());
        }
    }
}

/// Cancel flags of the streams in flight, keyed by the webview's request id.
#[derive(Default)]
pub struct RelayStreams {
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl RelayStreams {
    /// Registers a stream; `request_id` must be a short `[A-Za-z0-9_-]` token not already in flight.
    pub fn begin(&self, request_id: &str) -> Result<Arc<AtomicBool>> {
        let valid = !request_id.is_empty()
            && request_id.len() <= MAX_REQUEST_ID_CHARS
            && request_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        if !valid {
            bail!("invalid relay request id");
        }
        let mut cancels = self.cancels.lock().unwrap_or_else(|e| e.into_inner());
        if cancels.contains_key(request_id) {
            bail!("relay request '{request_id}' is already streaming");
        }
        let flag = Arc::new(AtomicBool::new(false));
        cancels.insert(request_id.to_string(), Arc::clone(&flag));
        Ok(flag)
    }

    /// Asks a stream to stop at its next event; `false` when no such stream is in flight.
    pub fn cancel(&self, request_id: &str) -> bool {
        let cancels = self.cancels.lock().unwrap_or_else(|e| e.into_inner());
        cancels
            .get(request_id)
            .map(|flag| flag.store(true, Ordering::Relaxed))
            .is_some()
    }

    pub fn finish(&self, request_id: &str) {
        let mut cancels = self.cancels.lock().unwrap_or_else(|e| e.into_inner());
        cancels.remove(request_id);
    }
}

/// Lists the model ids the configured endpoint serves, sorted and de-duplicated.
pub fn list_models(config: &RouterSection) -> Result<Vec<String>> {
    let api_key = config.api_key_for_request().map_err(anyhow::Error::msg)?;
    let api = LlmApi::for_provider(&config.provider);
    let url = checked_url(api.models_url(&config.base_url))?;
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
    let api_key = config.api_key_for_request().map_err(anyhow::Error::msg)?;
    let model = model.trim();
    if model.is_empty() {
        bail!("pick a model to test");
    }
    let api = LlmApi::for_provider(&config.provider);
    let url = checked_url(api.endpoint_url(&config.base_url))?;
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

fn stream_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(CONNECT_TIMEOUT))
        .timeout_recv_response(Some(RESPONSE_TIMEOUT))
        .timeout_recv_body(Some(STREAM_TIMEOUT))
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

/// Fast loopback-only probe timeout for auto-detecting local runtimes (Ollama / LM Studio).
const LOCAL_PROBE_TIMEOUT: Duration = Duration::from_millis(600);

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct LocalModelRuntimeProbe {
    pub id: String,
    pub label: String,
    pub base_url: String,
    pub reachable: bool,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct EnvKeyProbe {
    pub provider: String,
    pub env_var: String,
    pub present: bool,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct ExternalAgentCliProbe {
    pub id: String,
    pub label: String,
    pub installed: bool,
    #[serde(default)]
    pub configured: bool,
}

/// Host-side environment readiness snapshot for the Agent Setup Launchpad.
/// Never returns any secret values—only booleans and model IDs.
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct AgentEnvironmentProbe {
    pub local_runtimes: Vec<LocalModelRuntimeProbe>,
    pub env_keys: Vec<EnvKeyProbe>,
    pub keystave_cli_installed: bool,
    pub external_clients: Vec<ExternalAgentCliProbe>,
}

fn probe_local_openai_runtime(id: &str, label: &str, base_url: &str) -> LocalModelRuntimeProbe {
    let url = LlmApi::OpenAiChat.models_url(base_url);
    let models = match agent(LOCAL_PROBE_TIMEOUT).get(&url).call() {
        Ok(mut resp) if (200..300).contains(&resp.status().as_u16()) => read_body(&mut resp)
            .ok()
            .and_then(|txt| serde_json::from_str::<Value>(&txt).ok())
            .map(|v| parse_model_ids(&v))
            .unwrap_or_default(),
        _ => {
            return LocalModelRuntimeProbe {
                id: id.to_string(),
                label: label.to_string(),
                base_url: base_url.to_string(),
                reachable: false,
                models: Vec::new(),
            };
        }
    };
    LocalModelRuntimeProbe {
        id: id.to_string(),
        label: label.to_string(),
        base_url: base_url.to_string(),
        reachable: true,
        models,
    }
}

fn augmented_bin_dirs() -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let mut dirs = Vec::new();
    let mut push_dir = |dir: PathBuf| {
        if !dir.as_os_str().is_empty() && seen.insert(dir.clone()) {
            dirs.push(dir);
        }
    };

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            push_dir(dir);
        }
    }

    #[cfg(not(windows))]
    {
        for fixed in ["/opt/homebrew/bin", "/usr/local/bin"] {
            push_dir(PathBuf::from(fixed));
        }
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            for rel in [
                ".local/bin",
                ".npm-global/bin",
                ".bun/bin",
                ".cargo/bin",
                ".volta/bin",
                ".asdf/shims",
                ".mise/shims",
                "Library/pnpm",
            ] {
                push_dir(home.join(rel));
            }
        }
    }

    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
            push_dir(appdata.join("npm"));
        }
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            push_dir(local_app_data.join("pnpm"));
        }
        if let Some(profile) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
            for rel in [".cargo\\bin", ".local\\bin", ".bun\\bin"] {
                push_dir(profile.join(rel));
            }
        }
    }

    dirs
}

fn desktop_app_dirs() -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let mut dirs = Vec::new();
    let mut push_dir = |dir: PathBuf| {
        if !dir.as_os_str().is_empty() && seen.insert(dir.clone()) {
            dirs.push(dir);
        }
    };

    #[cfg(target_os = "macos")]
    {
        push_dir(PathBuf::from("/Applications"));
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            push_dir(home.join("Applications"));
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            push_dir(local_app_data.join("Programs"));
        }
        if let Some(program_files) = std::env::var_os("ProgramFiles").map(PathBuf::from) {
            push_dir(program_files);
        }
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        push_dir(PathBuf::from("/usr/share/applications"));
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            push_dir(home.join(".local/share/applications"));
        }
    }

    dirs
}

fn executable_in_dirs(bin: &str, dirs: &[PathBuf]) -> bool {
    for dir in dirs {
        if dir.join(bin).is_file() {
            return true;
        }
        #[cfg(windows)]
        {
            for ext in ["exe", "cmd", "bat"] {
                if dir.join(format!("{bin}.{ext}")).is_file() {
                    return true;
                }
            }
        }
    }
    false
}

fn app_installed_in_dirs(mac_apps: &[&str], win_exes: &[&str], app_dirs: &[PathBuf]) -> bool {
    #[cfg(target_os = "macos")]
    {
        let _ = win_exes;
        mac_apps
            .iter()
            .any(|app| app_dirs.iter().any(|dir| dir.join(app).exists()))
    }
    #[cfg(target_os = "windows")]
    {
        let _ = mac_apps;
        win_exes
            .iter()
            .any(|exe| app_dirs.iter().any(|dir| dir.join(exe).exists()))
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let _ = (mac_apps, win_exes, app_dirs);
        false
    }
}

struct ExternalClientSpec {
    id: &'static str,
    label: &'static str,
    bins: &'static [&'static str],
    mac_apps: &'static [&'static str],
    win_exes: &'static [&'static str],
}

const EXTERNAL_CLIENT_SPECS: &[ExternalClientSpec] = &[
    ExternalClientSpec {
        id: "claude_code",
        label: "Claude Code",
        bins: &["claude"],
        mac_apps: &[],
        win_exes: &[],
    },
    ExternalClientSpec {
        id: "claude_desktop",
        label: "Claude Desktop",
        bins: &[],
        mac_apps: &["Claude.app"],
        win_exes: &["Claude\\Claude.exe"],
    },
    ExternalClientSpec {
        id: "cursor",
        label: "Cursor",
        bins: &["cursor"],
        mac_apps: &["Cursor.app"],
        win_exes: &["cursor\\Cursor.exe"],
    },
    ExternalClientSpec {
        id: "codex",
        label: "Codex",
        bins: &["codex"],
        mac_apps: &["Codex.app"],
        win_exes: &[],
    },
    ExternalClientSpec {
        id: "windsurf",
        label: "Windsurf",
        bins: &["windsurf"],
        mac_apps: &["Windsurf.app"],
        win_exes: &["Windsurf\\Windsurf.exe"],
    },
    ExternalClientSpec {
        id: "vscode",
        label: "VS Code",
        bins: &["code"],
        mac_apps: &["Visual Studio Code.app"],
        win_exes: &["Microsoft VS Code\\Code.exe"],
    },
    ExternalClientSpec {
        id: "antigravity",
        label: "Antigravity",
        bins: &["agy", "antigravity"],
        mac_apps: &["Antigravity.app"],
        win_exes: &["Antigravity\\Antigravity.exe"],
    },
    ExternalClientSpec {
        id: "gemini_cli",
        label: "Gemini CLI",
        bins: &["gemini"],
        mac_apps: &[],
        win_exes: &[],
    },
    ExternalClientSpec {
        id: "zed",
        label: "Zed",
        bins: &["zed"],
        mac_apps: &["Zed.app"],
        win_exes: &[],
    },
    ExternalClientSpec {
        id: "trae",
        label: "Trae",
        bins: &["trae"],
        mac_apps: &["Trae.app"],
        win_exes: &["Trae\\Trae.exe"],
    },
    ExternalClientSpec {
        id: "opencode",
        label: "OpenCode",
        bins: &["opencode"],
        mac_apps: &["OpenCode.app"],
        win_exes: &[],
    },
    ExternalClientSpec {
        id: "kiro",
        label: "Kiro",
        bins: &["kiro"],
        mac_apps: &["Kiro.app"],
        win_exes: &["Kiro\\Kiro.exe"],
    },
    ExternalClientSpec {
        id: "dsh",
        label: "DSH",
        bins: &["dsh"],
        mac_apps: &[],
        win_exes: &[],
    },
    ExternalClientSpec {
        id: "pi",
        label: "Pi",
        bins: &["pi"],
        mac_apps: &[],
        win_exes: &[],
    },
];

const MAX_MCP_CONFIG_BYTES: u64 = 2 * 1024 * 1024;

fn host_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
}

fn client_mcp_config_paths(
    id: &str,
    home: Option<&Path>,
    app_support: Option<&Path>,
    appdata: Option<&Path>,
) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    match id {
        "claude_code" => {
            if let Some(h) = home {
                paths.push(h.join(".claude.json"));
                paths.push(h.join(".claude").join("settings.json"));
                paths.push(h.join(".claude").join("mcp.json"));
            }
        }
        "claude_desktop" => {
            if let Some(s) = app_support {
                paths.push(s.join("Claude").join("claude_desktop_config.json"));
            }
            if let Some(a) = appdata {
                paths.push(a.join("Claude").join("claude_desktop_config.json"));
            }
            if let Some(h) = home {
                paths.push(
                    h.join(".config")
                        .join("Claude")
                        .join("claude_desktop_config.json"),
                );
            }
        }
        "cursor" => {
            if let Some(h) = home {
                paths.push(h.join(".cursor").join("mcp.json"));
            }
        }
        "codex" => {
            if let Some(h) = home {
                paths.push(h.join(".codex").join("config.toml"));
            }
        }
        "windsurf" => {
            if let Some(h) = home {
                paths.push(h.join(".codeium").join("windsurf").join("mcp_config.json"));
            }
        }
        "vscode" => {
            if let Some(s) = app_support {
                paths.push(s.join("Code").join("User").join("mcp.json"));
                paths.push(s.join("Code").join("User").join("settings.json"));
            }
            if let Some(a) = appdata {
                paths.push(a.join("Code").join("User").join("mcp.json"));
                paths.push(a.join("Code").join("User").join("settings.json"));
            }
            if let Some(h) = home {
                paths.push(h.join(".config").join("Code").join("User").join("mcp.json"));
                paths.push(
                    h.join(".config")
                        .join("Code")
                        .join("User")
                        .join("settings.json"),
                );
            }
        }
        "antigravity" => {
            if let Some(h) = home {
                paths.push(
                    h.join(".gemini")
                        .join("antigravity")
                        .join("mcp_config.json"),
                );
            }
        }
        "gemini_cli" => {
            if let Some(h) = home {
                paths.push(h.join(".gemini").join("settings.json"));
            }
        }
        "zed" => {
            if let Some(h) = home {
                paths.push(h.join(".config").join("zed").join("settings.json"));
            }
            if let Some(a) = appdata {
                paths.push(a.join("Zed").join("settings.json"));
            }
        }
        "trae" => {
            if let Some(s) = app_support {
                paths.push(s.join("Trae").join("User").join("mcp.json"));
            }
            if let Some(a) = appdata {
                paths.push(a.join("Trae").join("User").join("mcp.json"));
            }
            if let Some(h) = home {
                paths.push(h.join(".config").join("Trae").join("User").join("mcp.json"));
                paths.push(h.join(".trae").join("mcp.json"));
            }
        }
        "opencode" => {
            if let Some(h) = home {
                paths.push(h.join(".config").join("opencode").join("opencode.json"));
                paths.push(h.join(".config").join("opencode").join("opencode.jsonc"));
            }
        }
        "kiro" => {
            if let Some(h) = home {
                paths.push(h.join(".kiro").join("settings").join("mcp.json"));
            }
        }
        "dsh" => {
            if let Some(h) = home {
                paths.push(h.join(".dsh").join("mcp.json"));
                paths.push(h.join(".config").join("dsh").join("mcp.json"));
            }
        }
        "pi" => {
            if let Some(h) = home {
                paths.push(h.join(".pi").join("agent").join("mcp.json"));
                paths.push(h.join(".pi").join("mcp.json"));
            }
        }
        _ => {}
    }
    paths
}

fn strip_jsonc(raw: &str) -> String {
    // Pass 1: strip `//` line comments and `/* ... */` block comments outside JSON string literals.
    let mut no_comments = String::with_capacity(raw.len());
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0;
    let mut in_string = false;
    let mut escaped = false;
    while i < chars.len() {
        let ch = chars[i];
        if in_string {
            no_comments.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            no_comments.push(ch);
            i += 1;
            continue;
        }
        if ch == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            i += 2;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if ch == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(chars.len());
            continue;
        }
        no_comments.push(ch);
        i += 1;
    }

    // Pass 2: strip trailing commas right before `}` or `]` outside strings.
    let mut clean = String::with_capacity(no_comments.len());
    let c2: Vec<char> = no_comments.chars().collect();
    let mut j = 0;
    in_string = false;
    escaped = false;
    while j < c2.len() {
        let ch = c2[j];
        if in_string {
            clean.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            j += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            clean.push(ch);
            j += 1;
            continue;
        }
        if ch == ',' {
            let mut k = j + 1;
            while k < c2.len() && c2[k].is_whitespace() {
                k += 1;
            }
            if k < c2.len() && (c2[k] == '}' || c2[k] == ']') {
                j += 1;
                continue;
            }
        }
        clean.push(ch);
        j += 1;
    }
    clean
}

fn value_mentions_keystave_endpoint(val: &Value) -> bool {
    let mentions = |s: &str| {
        let lower = s.to_ascii_lowercase();
        lower.contains("keystave") || lower.contains(":4319/api/mcp")
    };
    match val {
        Value::String(s) => mentions(s),
        Value::Array(arr) => arr.iter().filter_map(Value::as_str).any(mentions),
        Value::Object(map) => {
            map.get("path")
                .and_then(Value::as_str)
                .is_some_and(mentions)
                || map
                    .get("args")
                    .is_some_and(value_mentions_keystave_endpoint)
        }
        _ => false,
    }
}

fn server_entry_is_keystave(name: &str, cfg: &Value) -> bool {
    let Some(obj) = cfg.as_object() else {
        return false;
    };
    if obj.get("disabled") == Some(&Value::Bool(true))
        || obj.get("enabled") == Some(&Value::Bool(false))
    {
        return false;
    }
    if name.to_ascii_lowercase().contains("keystave") {
        return true;
    }
    ["command", "args", "url", "serverUrl", "httpUrl"]
        .into_iter()
        .any(|key| obj.get(key).is_some_and(value_mentions_keystave_endpoint))
}

fn server_map_has_keystave(val: Option<&Value>, skip_container_keys: bool) -> bool {
    let Some(map) = val.and_then(Value::as_object) else {
        return false;
    };
    map.iter().any(|(name, cfg)| {
        if skip_container_keys && (name == "servers" || name == "mcpServers") {
            return false;
        }
        server_entry_is_keystave(name, cfg)
    })
}

fn json_value_registers_keystave_mcp(root: &Value) -> bool {
    if server_map_has_keystave(root.get("mcpServers"), false)
        || server_map_has_keystave(root.get("servers"), false)
        || server_map_has_keystave(root.get("context_servers"), false)
    {
        return true;
    }
    if let Some(mcp_obj) = root.get("mcp").and_then(Value::as_object) {
        if server_map_has_keystave(Some(root.get("mcp").unwrap_or(&Value::Null)), true)
            || server_map_has_keystave(mcp_obj.get("servers"), false)
            || server_map_has_keystave(mcp_obj.get("mcpServers"), false)
        {
            return true;
        }
    }
    if let Some(projects) = root.get("projects").and_then(Value::as_object) {
        for proj in projects.values() {
            if server_map_has_keystave(proj.get("mcpServers"), false) {
                return true;
            }
        }
    }
    false
}

fn strip_toml_line_comment(line: &str) -> &str {
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;
    for (idx, ch) in line.char_indices() {
        if in_double {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_double = false;
            }
            continue;
        }
        if in_single {
            if ch == '\'' {
                in_single = false;
            }
            continue;
        }
        if ch == '"' {
            in_double = true;
        } else if ch == '\'' {
            in_single = true;
        } else if ch == '#' {
            return &line[..idx];
        }
    }
    line
}

fn toml_registers_keystave_mcp(raw: &str) -> bool {
    let mut in_mcp_section = false;
    let mut header_mentions_keystave = false;
    let mut body_mentions_keystave = false;
    let mut section_disabled = false;

    let flush_section = |in_mcp: bool, header_hit: bool, body_hit: bool, disabled: bool| -> bool {
        in_mcp && !disabled && (header_hit || body_hit)
    };

    for raw_line in raw.lines() {
        let line = strip_toml_line_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            if flush_section(
                in_mcp_section,
                header_mentions_keystave,
                body_mentions_keystave,
                section_disabled,
            ) {
                return true;
            }
            let header = line
                .trim_start_matches('[')
                .trim_end_matches(']')
                .trim()
                .to_ascii_lowercase();
            in_mcp_section = header == "mcp_servers" || header.starts_with("mcp_servers.");
            header_mentions_keystave = in_mcp_section && header.contains("keystave");
            body_mentions_keystave = false;
            section_disabled = false;
            continue;
        }
        if !in_mcp_section {
            continue;
        }
        let Some((raw_key, raw_val)) = line.split_once('=') else {
            continue;
        };
        let key = raw_key.trim().trim_matches('"').trim_matches('\'');
        let val = raw_val.trim();
        if (key == "enabled" && val == "false") || (key == "disabled" && val == "true") {
            section_disabled = true;
        } else {
            let val_lower = val.to_ascii_lowercase();
            let key_lower = key.to_ascii_lowercase();
            if key_lower.contains("keystave")
                || val_lower.contains("keystave")
                || val_lower.contains(":4319/api/mcp")
            {
                body_mentions_keystave = true;
            }
        }
    }

    flush_section(
        in_mcp_section,
        header_mentions_keystave,
        body_mentions_keystave,
        section_disabled,
    )
}

fn client_config_has_keystave(
    id: &str,
    home: Option<&Path>,
    app_support: Option<&Path>,
    appdata: Option<&Path>,
) -> bool {
    for path in client_mcp_config_paths(id, home, app_support, appdata) {
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        if !meta.is_file() || meta.len() > MAX_MCP_CONFIG_BYTES {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let is_toml = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("toml"));
        if is_toml {
            if toml_registers_keystave_mcp(&raw) {
                return true;
            }
            continue;
        }
        let parsed = serde_json::from_str::<Value>(&raw)
            .or_else(|_| serde_json::from_str::<Value>(&strip_jsonc(&raw)));
        if let Ok(value) = parsed {
            if json_value_registers_keystave_mcp(&value) {
                return true;
            }
        }
    }
    false
}

fn probe_external_clients_with_home(
    bin_dirs: &[PathBuf],
    app_dirs: &[PathBuf],
    home: Option<&Path>,
    app_support: Option<&Path>,
    appdata: Option<&Path>,
) -> Vec<ExternalAgentCliProbe> {
    EXTERNAL_CLIENT_SPECS
        .iter()
        .map(|spec| {
            let cli_found = spec
                .bins
                .iter()
                .any(|bin| executable_in_dirs(bin, bin_dirs));
            let app_found = app_installed_in_dirs(spec.mac_apps, spec.win_exes, app_dirs);
            let configured = client_config_has_keystave(spec.id, home, app_support, appdata);
            ExternalAgentCliProbe {
                id: spec.id.to_string(),
                label: spec.label.to_string(),
                installed: cli_found || app_found,
                configured,
            }
        })
        .collect()
}

#[cfg(test)]
fn probe_external_clients_in_dirs(
    bin_dirs: &[PathBuf],
    app_dirs: &[PathBuf],
) -> Vec<ExternalAgentCliProbe> {
    probe_external_clients_with_home(bin_dirs, app_dirs, None, None, None)
}

/// Probes local model servers (Ollama / LM Studio), env API key presence (booleans only),
/// and installed + MCP-configured mainstream external AI CLIs & desktop apps.
pub fn probe_agent_environment() -> AgentEnvironmentProbe {
    let local_runtimes = vec![
        probe_local_openai_runtime("ollama", "Ollama", "http://127.0.0.1:11434/v1"),
        probe_local_openai_runtime("lmstudio", "LM Studio", "http://127.0.0.1:1234/v1"),
    ];
    let env_keys = [
        ("openai", "OPENAI_API_KEY"),
        ("anthropic", "ANTHROPIC_API_KEY"),
        ("openai-compatible", "DEEPSEEK_API_KEY"),
        ("openai-compatible", "OPENROUTER_API_KEY"),
    ]
    .into_iter()
    .map(|(provider, env_var)| EnvKeyProbe {
        provider: provider.to_string(),
        env_var: env_var.to_string(),
        present: std::env::var(env_var)
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false),
    })
    .collect();
    let bin_dirs = augmented_bin_dirs();
    let app_dirs = desktop_app_dirs();
    let home = host_home_dir();
    #[cfg(target_os = "macos")]
    let app_support = home.as_ref().map(|h| h.join("Library/Application Support"));
    #[cfg(not(target_os = "macos"))]
    let app_support: Option<PathBuf> = None;
    let appdata = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty());

    let keystave_cli_installed = executable_in_dirs("keystave", &bin_dirs);
    let external_clients = probe_external_clients_with_home(
        &bin_dirs,
        &app_dirs,
        home.as_deref(),
        app_support.as_deref(),
        appdata.as_deref(),
    );
    AgentEnvironmentProbe {
        local_runtimes,
        env_keys,
        keystave_cli_installed,
        external_clients,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use keystave_core::Vault;
    use keystave_renderer::WorkbenchController;
    use serde_json::json;
    use std::io::{ErrorKind, Read, Write};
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
    fn relay_stream_forwards_each_sse_event_with_the_stored_key() {
        let sse = "data: {\"a\":1}\n\n: keep-alive\nevent: delta\ndata: two\ndata: lines\r\n\r\ndata: [DONE]\n\n";
        let (port, server) = serve_once_with("200 OK", "text/event-stream", sse);
        let cfg = RouterSection {
            model: "gpt-test".into(),
            ..draft("openai", port, "sk-secret-1234")
        };
        let mut events = Vec::new();
        let outcome = relay_stream(
            &cfg,
            LlmApi::OpenAiChat,
            &json!({ "model": "gpt-test", "stream": true }),
            &AtomicBool::new(false),
            |data| {
                events.push(data);
                true
            },
        )
        .expect("relay");
        assert_eq!(outcome.status, 200);
        assert!(outcome.body.is_none());
        assert_eq!(events, ["{\"a\":1}", "two\nlines", "[DONE]"]);

        let raw_request = server.join().expect("server").to_ascii_lowercase();
        assert!(raw_request.starts_with("post /v1/chat/completions "));
        assert!(raw_request.contains("authorization: bearer sk-secret-1234"));
        assert!(raw_request.contains("accept: text/event-stream"));
    }

    #[test]
    fn relay_stream_returns_errors_and_unstreamed_answers_whole() {
        let (port, server) = serve_once("401 Unauthorized", r#"{"error":{"message":"bad key"}}"#);
        let outcome = relay_stream(
            &draft("openai", port, "sk-x"),
            LlmApi::OpenAiChat,
            &json!({ "model": "m" }),
            &AtomicBool::new(false),
            |_| panic!("an error response is not streamed"),
        )
        .expect("relay");
        server.join().expect("server");
        assert_eq!(outcome.status, 401);
        assert_eq!(outcome.body.expect("body")["error"]["message"], "bad key");

        let (port, server) = serve_once("200 OK", r#"{"content":[{"type":"text","text":"ok"}]}"#);
        let outcome = relay_stream(
            &draft("anthropic", port, "sk-ant"),
            LlmApi::AnthropicMessages,
            &json!({ "model": "m" }),
            &AtomicBool::new(false),
            |_| panic!("a JSON answer is not streamed"),
        )
        .expect("relay");
        let raw_request = server.join().expect("server").to_ascii_lowercase();
        assert!(raw_request.starts_with("post /v1/messages "));
        assert!(raw_request.contains("x-api-key: sk-ant"));
        assert_eq!(outcome.body.expect("body")["content"][0]["text"], "ok");
    }

    #[test]
    fn sse_reading_stops_when_the_receiver_declines() {
        let input = "data: one\n\ndata: two\n\ndata: three\n\n";
        let mut seen = Vec::new();
        for_each_sse_data(std::io::Cursor::new(input), |data| {
            seen.push(data);
            seen.len() < 2
        })
        .expect("read");
        assert_eq!(seen, ["one", "two"]);

        let mut tail = Vec::new();
        for_each_sse_data(std::io::Cursor::new("data: 未完"), |data| {
            tail.push(data);
            true
        })
        .expect("read");
        assert_eq!(tail, ["未完"], "an event cut off at EOF still dispatches");
    }

    #[test]
    fn relay_streams_track_cancellation_by_request_id() {
        let streams = RelayStreams::default();
        let flag = streams.begin("req-1").expect("begin");
        assert!(
            streams.begin("req-1").is_err(),
            "an id in flight is refused"
        );
        assert!(streams.begin("../etc").is_err());
        assert!(streams.begin("").is_err());
        assert!(!streams.cancel("req-2"));
        assert!(streams.cancel("req-1"));
        assert!(flag.load(Ordering::Relaxed));
        streams.finish("req-1");
        assert!(!streams.cancel("req-1"));
        assert!(
            streams.begin("req-1").is_ok(),
            "a finished id can be reused"
        );
    }

    #[test]
    fn relay_stream_aborts_before_connecting_when_already_cancelled() {
        let cfg = RouterSection {
            enabled: true,
            provider: "openai".into(),
            base_url: "http://127.0.0.1:1/v1".into(),
            api_key: "sk-test".into(),
            ..RouterSection::default()
        };
        let err = relay_stream(
            &cfg,
            LlmApi::OpenAiChat,
            &json!({ "model": "gpt-test", "stream": true }),
            &AtomicBool::new(true),
            |_| panic!("cancelled stream must not emit data"),
        )
        .expect_err("pre-cancelled stream must abort");
        assert_eq!(err.to_string(), "Aborted");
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
        serve_once_with(status, "application/json", body)
    }

    fn serve_once_with(
        status: &'static str,
        content_type: &'static str,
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
                "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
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
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let cfg = RouterSection {
            enabled: false,
            ..draft("openai", listener.local_addr().unwrap().port(), "sk-dummy")
        };
        let err = relay_stream(
            &cfg,
            LlmApi::OpenAiChat,
            &json!({}),
            &AtomicBool::new(false),
            |_| panic!("disabled streams cannot emit data"),
        )
        .unwrap_err();
        assert_eq!(err.to_string(), "BYOK provider is disabled");
        assert!(list_models(&cfg).is_err());
        assert!(test_connection(&cfg, "test-model").is_err());
        assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    }

    #[test]
    fn disabled_effective_provider_blocks_both_capture_paths_even_if_other_scope_is_enabled() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("vault");
        let vault = Vault::init_bare(&root).unwrap();
        std::fs::write(root.join("note.md"), "# Note\nPrivate fact").unwrap();
        let mut wb =
            WorkbenchController::new_with_home(tmp.path().join("home"), Some(vault), 640, 360)
                .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        for project_override in [false, true] {
            for (scope, enabled) in [("global", project_override), ("project", !project_override)] {
                wb.configure_byok_provider(
                    scope,
                    project_override,
                    enabled,
                    "openai-compatible",
                    "test-model",
                    vec![],
                    &url,
                    None,
                    Some("PATH"),
                )
                .unwrap();
            }
            assert!(!wb.try_effective_router_config().unwrap().enabled);
            let case = if project_override {
                "override"
            } else {
                "inherit"
            };
            wb.submit_cmd_k_dump(Some(case.into()), "Offline capture")
                .unwrap();
            let snap = wb
                .extract_from_source_to_case(
                    Some("sources/note.md".into()),
                    Some(case.into()),
                    None,
                    None,
                )
                .unwrap();
            assert!(snap.active_file_content.contains("Offline capture"));
            assert!(snap.active_file_content.contains("Private fact"));
            assert!(snap
                .active_file_content
                .contains("@source: sources/note.md"));
            assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
        }
    }

    #[test]
    fn enabled_captures_use_the_matching_host_key_without_persisting_it_in_the_project() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("vault");
        let vault = Vault::init_bare(&root).unwrap();
        std::fs::write(root.join("note.md"), "Private fact").unwrap();
        let mut wb =
            WorkbenchController::new_with_home(tmp.path().join("home"), Some(vault), 640, 360)
                .unwrap();
        for (scope, key) in [("global", "sk-global-fake"), ("project", "sk-project-fake")] {
            let (port, server) = serve_once(
                "200 OK",
                r#"{"choices":[{"message":{"content":"{\"nodes\":[{\"id\":\"f\",\"kind\":\"fact\",\"content\":\"Mock structured fact\"}]}"}}]}"#,
            );
            wb.configure_byok_provider(
                scope,
                scope == "project",
                true,
                "openai-compatible",
                "test-model",
                vec![],
                &format!("http://127.0.0.1:{port}/v1"),
                Some(key),
                None,
            )
            .unwrap();
            if scope == "global" {
                wb.submit_cmd_k_dump(Some(scope.into()), "Private capture")
                    .unwrap();
            } else {
                // A rejected extraction must not consume the one-shot provider.
                for (file, range) in [("deleted.md", None), ("note.md", Some("L2-L3"))] {
                    assert!(wb
                        .extract_from_source_to_case(
                            Some(format!("sources/{file}")),
                            Some(scope.into()),
                            None,
                            range.map(str::to_owned),
                        )
                        .is_err());
                }
                wb.extract_from_source_to_case(
                    Some("sources/note.md".into()),
                    Some(scope.into()),
                    None,
                    None,
                )
                .unwrap();
            }
            let snap = wb.snapshot_state().unwrap();
            assert!(snap.active_file_content.contains("Mock structured fact"));
            let request = server.join().unwrap();
            if scope == "project" {
                assert!(request.contains("Private fact"));
            }
            assert!(request.contains(&format!("Authorization: Bearer {key}\r\n")));
            assert!(request.contains(r#""model":"test-model""#));
            assert!(wb
                .vault
                .as_ref()
                .unwrap()
                .config()
                .router
                .api_key
                .is_empty());
            assert!(!serde_json::to_string(&snap).unwrap().contains(key));
            assert!(!std::fs::read_to_string(root.join(".keystave/config.toml"))
                .unwrap()
                .contains(key));
        }
    }

    #[test]
    fn probes_mainstream_external_clis_and_desktop_apps() {
        let unique = format!(
            "keystave-probe-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        let root = std::env::temp_dir().join(unique);
        let bin_dir = root.join("bin");
        let app_dir = root.join("Applications");
        std::fs::create_dir_all(&bin_dir).expect("bin dir");
        std::fs::create_dir_all(&app_dir).expect("app dir");

        for bin in ["claude", "agy", "gemini"] {
            std::fs::write(bin_dir.join(bin), b"#!/bin/sh\n").expect("write bin");
        }
        #[cfg(target_os = "macos")]
        {
            std::fs::create_dir_all(app_dir.join("Cursor.app")).expect("Cursor.app");
            std::fs::create_dir_all(app_dir.join("Claude.app")).expect("Claude.app");
        }
        #[cfg(target_os = "windows")]
        {
            std::fs::create_dir_all(app_dir.join("cursor")).expect("cursor dir");
            std::fs::write(app_dir.join("cursor\\Cursor.exe"), b"").expect("Cursor.exe");
            std::fs::create_dir_all(app_dir.join("Claude")).expect("Claude dir");
            std::fs::write(app_dir.join("Claude\\Claude.exe"), b"").expect("Claude.exe");
        }

        let probed = probe_external_clients_in_dirs(&[bin_dir], &[app_dir]);
        let _ = std::fs::remove_dir_all(&root);

        assert_eq!(probed.len(), 14);
        let by_id: HashMap<&str, bool> = probed
            .iter()
            .map(|c| (c.id.as_str(), c.installed))
            .collect();
        assert_eq!(by_id.get("cherry_studio"), None);
        assert_eq!(by_id.get("goose"), None);
        assert_eq!(by_id.get("claude_code"), Some(&true));
        assert_eq!(by_id.get("antigravity"), Some(&true));
        assert_eq!(by_id.get("gemini_cli"), Some(&true));
        assert_eq!(by_id.get("windsurf"), Some(&false));
        assert_eq!(by_id.get("vscode"), Some(&false));
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            assert_eq!(by_id.get("cursor"), Some(&true));
            assert_eq!(by_id.get("claude_desktop"), Some(&true));
        }
    }

    #[test]
    fn probes_configured_mcp_clients_across_json_jsonc_and_toml_without_false_positives() {
        let unique = format!(
            "keystave-mcp-probe-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        let root = std::env::temp_dir().join(unique);
        let home = root.join("home");
        let app_support = root.join("app_support");

        // Cursor JSON: connected
        std::fs::create_dir_all(home.join(".cursor")).expect("cursor dir");
        std::fs::write(
            home.join(".cursor/mcp.json"),
            r#"{ "mcpServers": { "keystave": { "command": "keystave", "args": ["mcp"] } } }"#,
        )
        .expect("cursor mcp.json");

        // Claude Code: folder path in `projects` contains "keystave", but NO mcpServers -> must stay false!
        std::fs::write(
            home.join(".claude.json"),
            r#"{ "projects": { "/Users/dev/Workspace/keystave": { "mcpServers": {} } } }"#,
        )
        .expect(".claude.json");

        // Codex TOML: connected
        std::fs::create_dir_all(home.join(".codex")).expect("codex dir");
        std::fs::write(
            home.join(".codex/config.toml"),
            "[mcp_servers.keystave]\ncommand = \"keystave\"\nargs = [\"mcp\"]\n",
        )
        .expect("codex config.toml");

        // Zed JSONC (with line comment and trailing comma): connected
        std::fs::create_dir_all(home.join(".config/zed")).expect("zed dir");
        std::fs::write(
            home.join(".config/zed/settings.json"),
            "{\n  // Zed context server\n  \"context_servers\": {\n    \"keystave\": { \"command\": { \"path\": \"keystave\", \"args\": [\"mcp\"] }, },\n  },\n}\n",
        )
        .expect("zed settings.json");

        // Antigravity explicitly disabled -> must stay false!
        std::fs::create_dir_all(home.join(".gemini/antigravity")).expect("ag dir");
        std::fs::write(
            home.join(".gemini/antigravity/mcp_config.json"),
            r#"{ "mcpServers": { "keystave": { "command": "keystave", "args": ["mcp"], "disabled": true } } }"#,
        )
        .expect("ag mcp_config.json");

        // OpenCode `mcp.keystave`: connected
        std::fs::create_dir_all(home.join(".config/opencode")).expect("opencode dir");
        std::fs::write(
            home.join(".config/opencode/opencode.json"),
            r#"{ "mcp": { "keystave": { "type": "local", "command": ["keystave", "mcp"] } } }"#,
        )
        .expect("opencode.json");

        // VS Code `servers.keystave` in App Support: connected
        std::fs::create_dir_all(app_support.join("Code/User")).expect("vscode dir");
        std::fs::write(
            app_support.join("Code/User/mcp.json"),
            r#"{ "servers": { "keystave": { "type": "stdio", "command": "keystave", "args": ["mcp"] } } }"#,
        )
        .expect("vscode mcp.json");

        let probed =
            probe_external_clients_with_home(&[], &[], Some(&home), Some(&app_support), None);
        let _ = std::fs::remove_dir_all(&root);

        let configured_by_id: HashMap<&str, bool> = probed
            .iter()
            .map(|c| (c.id.as_str(), c.configured))
            .collect();
        assert_eq!(configured_by_id.get("cursor"), Some(&true));
        assert_eq!(configured_by_id.get("claude_code"), Some(&false));
        assert_eq!(configured_by_id.get("codex"), Some(&true));
        assert_eq!(configured_by_id.get("zed"), Some(&true));
        assert_eq!(configured_by_id.get("antigravity"), Some(&false));
        assert_eq!(configured_by_id.get("opencode"), Some(&true));
        assert_eq!(configured_by_id.get("vscode"), Some(&true));
        assert_eq!(configured_by_id.get("windsurf"), Some(&false));
    }
}
