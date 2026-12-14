//! Route-3 Semantic Recall Engine (`ext.semantic-recall` host core).
//!
//! Provides local Ollama (`/api/embed`) and OpenAI-compatible (`/v1/embeddings`) vector
//! embedding, incremental `.keystave/vectors.sqlite` storage (pre-normalized IEEE-754 `f16`
//! blobs), zero-duplication `what-if/*` branch delta overlays, and a [`RecallSeedProvider`]
//! implementation shared across the desktop host and headless MCP (`stdio` & HTTP).
//!
//! Design invariants:
//! - Disabled by default (`ext.semantic-recall` enabled = `false` in `~/.keystave/plugins.json`).
//! - Never reads or stores secrets in `plugins.json`, `plugin-state.json`, or `config.toml`;
//!   API keys come strictly from `~/.keystave/secrets.enc` (or `0600` fallback) or `api_key_env`.
//! - Never attaches stored API keys to `ollama` or plaintext non-loopback `http://` URLs.
//! - Fails open on network, timeout, or schema mismatch so lexical recall never stalls or errors.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{KeystaveError, Result};
use crate::graph::{ExternalRecallSeed, GraphDb, RecallRequest, RecallSeedProvider, MAIN_BRANCH};
use crate::vault::{validate_api_key_env_name, Vault};

pub const SEMANTIC_RECALL_PLUGIN_ID: &str = "ext.semantic-recall";
pub const VECTORS_DB_FILE: &str = "vectors.sqlite";
pub const DEFAULT_OLLAMA_BASE_URL: &str = "http://127.0.0.1:11434";
pub const DEFAULT_OLLAMA_EMBED_MODEL: &str = "bge-m3";
pub const DEFAULT_OPENAI_EMBED_BASE_URL: &str = "https://api.openai.com/v1";
pub const DEFAULT_OPENAI_EMBED_MODEL: &str = "text-embedding-3-small";
pub const DEFAULT_SEMANTIC_TOP_K: usize = 12;
pub const MAX_SEMANTIC_TOP_K: usize = 32;
pub const DEFAULT_SEMANTIC_MIN_SCORE: f64 = 0.48;
pub const MIN_SEMANTIC_MIN_SCORE: f64 = 0.20;
pub const MAX_SEMANTIC_MIN_SCORE: f64 = 0.90;

const VECTORS_DB_VERSION: i32 = 1;
const MAX_EMBED_TEXT_CHARS: usize = 2_000;
const MAX_QUERY_PHRASES: usize = 6;
const EMBED_BATCH_SIZE: usize = 32;
const INLINE_CATCHUP_MAX_DIRTY: usize = 8;
const MAX_HTTP_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;
const RECALL_CONNECT_TIMEOUT: Duration = Duration::from_millis(1_500);
const RECALL_GLOBAL_TIMEOUT: Duration = Duration::from_millis(2_500);
const SYNC_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const SYNC_GLOBAL_TIMEOUT: Duration = Duration::from_secs(30);
const TEST_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const TEST_GLOBAL_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SemanticProviderKind {
    Ollama,
    OpenaiCompat,
}

impl SemanticProviderKind {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ollama" => Some(Self::Ollama),
            "openai_compat" | "openai-compat" | "openai" => Some(Self::OpenaiCompat),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ollama => "ollama",
            Self::OpenaiCompat => "openai_compat",
        }
    }

    pub const fn default_base_url(self) -> &'static str {
        match self {
            Self::Ollama => DEFAULT_OLLAMA_BASE_URL,
            Self::OpenaiCompat => DEFAULT_OPENAI_EMBED_BASE_URL,
        }
    }

    pub const fn default_model(self) -> &'static str {
        match self {
            Self::Ollama => DEFAULT_OLLAMA_EMBED_MODEL,
            Self::OpenaiCompat => DEFAULT_OPENAI_EMBED_MODEL,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SemanticRecallConfig {
    pub enabled: bool,
    pub provider: SemanticProviderKind,
    pub base_url: String,
    pub model: String,
    pub reuse_byok_key: bool,
    pub api_key_env: String,
    pub top_k: usize,
    pub min_score: f64,
    pub auto_index: bool,
}

impl Default for SemanticRecallConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: SemanticProviderKind::Ollama,
            base_url: DEFAULT_OLLAMA_BASE_URL.to_string(),
            model: DEFAULT_OLLAMA_EMBED_MODEL.to_string(),
            reuse_byok_key: true,
            api_key_env: String::new(),
            top_k: DEFAULT_SEMANTIC_TOP_K,
            min_score: DEFAULT_SEMANTIC_MIN_SCORE,
            auto_index: true,
        }
    }
}

impl SemanticRecallConfig {
    pub fn model_key(&self) -> String {
        format!("{}::{}", self.provider.as_str(), self.model.trim())
    }

    pub fn normalized_base_url(&self) -> Result<String> {
        normalize_base_url(self.provider, &self.base_url)
    }

    pub fn apply_override(&mut self, ov: &SemanticConfigOverride) {
        if let Some(enabled) = ov.enabled {
            self.enabled = enabled;
        }
        if let Some(ref raw_provider) = ov.provider {
            if let Some(p) = SemanticProviderKind::parse(raw_provider) {
                let changed = p != self.provider;
                self.provider = p;
                if changed && ov.base_url.is_none() {
                    self.base_url = p.default_base_url().to_string();
                }
                if changed && ov.model.is_none() {
                    self.model = p.default_model().to_string();
                }
            }
        }
        if let Some(ref url) = ov.base_url {
            let trimmed = url.trim();
            self.base_url = if trimmed.is_empty() {
                self.provider.default_base_url().to_string()
            } else {
                trimmed.to_string()
            };
        }
        if let Some(ref model) = ov.model {
            let trimmed = model.trim();
            self.model = if trimmed.is_empty() {
                self.provider.default_model().to_string()
            } else {
                trimmed.to_string()
            };
        }
        if let Some(reuse) = ov.reuse_byok_key {
            self.reuse_byok_key = reuse;
        }
        if let Some(ref env) = ov.api_key_env {
            self.api_key_env = env.trim().to_string();
        }
        if let Some(top_k) = ov.top_k {
            self.top_k = top_k.clamp(1, MAX_SEMANTIC_TOP_K);
        }
        if let Some(min_score) = ov.min_score {
            if min_score.is_finite() {
                self.min_score = min_score.clamp(MIN_SEMANTIC_MIN_SCORE, MAX_SEMANTIC_MIN_SCORE);
            }
        }
        if let Some(auto_index) = ov.auto_index {
            self.auto_index = auto_index;
        }
    }
}

/// Optional partial override supplied by the desktop settings UI or plugin before debounced
/// persistence flushes to `plugins.json`. Accepts both `snake_case` and `camelCase` keys.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SemanticConfigOverride {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default, alias = "baseUrl")]
    pub base_url: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default, alias = "reuseByokKey")]
    pub reuse_byok_key: Option<bool>,
    #[serde(default, alias = "apiKeyEnv")]
    pub api_key_env: Option<String>,
    #[serde(default, alias = "topK")]
    pub top_k: Option<usize>,
    #[serde(default, alias = "minScore")]
    pub min_score: Option<f64>,
    #[serde(default, alias = "autoIndex")]
    pub auto_index: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SemanticRecallStatus {
    pub enabled: bool,
    pub configured: bool,
    pub provider: SemanticProviderKind,
    pub base_url: String,
    pub model: String,
    pub model_key: String,
    pub has_embedding_api_key: bool,
    pub effective_key_source: String,
    pub total_nodes: usize,
    pub indexed_nodes: usize,
    pub stale_or_missing_nodes: usize,
    pub dims: usize,
    pub indexing_in_progress: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SemanticTestResult {
    pub ok: bool,
    pub provider: SemanticProviderKind,
    pub model: String,
    pub dims: usize,
    pub latency_ms: u64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SemanticSyncStats {
    pub total_nodes: usize,
    pub indexed_nodes: usize,
    pub embedded_now: usize,
    pub deleted_stale: usize,
    pub dims: usize,
    pub cancelled: bool,
}

#[derive(Debug, Clone)]
struct IndexableNodeDoc {
    node_id: String,
    branch_id: String,
    tier: String,
    text: String,
    text_hash: String,
}

#[derive(Debug, Clone)]
struct StoredVectorMeta {
    model_key: String,
    text_hash: String,
    dims: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ResolvedKeySource {
    Local,
    DedicatedSecret,
    Env,
    ByokReused,
    None,
}

impl ResolvedKeySource {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::DedicatedSecret => "dedicated_secret",
            Self::Env => "env",
            Self::ByokReused => "byok_reused",
            Self::None => "none",
        }
    }
}

/// Loads the effective `ext.semantic-recall` configuration from `~/.keystave/plugins.json`
/// overlaid with optional `<project_root>/.keystave/plugin-state.json`.
pub fn load_semantic_config(ks_home: &Path, project_root: Option<&Path>) -> SemanticRecallConfig {
    let mut cfg = SemanticRecallConfig::default();

    let global_path = ks_home.join("plugins.json");
    if let Ok(raw) = fs::read_to_string(&global_path) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(en) = val
                .get("enabled_map")
                .or_else(|| val.get("enabledMap"))
                .and_then(|m| m.get(SEMANTIC_RECALL_PLUGIN_ID))
                .and_then(Value::as_bool)
            {
                cfg.enabled = en;
            }
            if let Some(settings) = val
                .get("settings")
                .and_then(|s| s.get(SEMANTIC_RECALL_PLUGIN_ID))
            {
                apply_settings_json(&mut cfg, settings);
            }
        }
    }

    if let Some(root) = project_root {
        let proj_path = root.join(".keystave").join("plugin-state.json");
        if let Ok(raw) = fs::read_to_string(&proj_path) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                if let Some(settings) = val
                    .get("settings")
                    .and_then(|s| s.get(SEMANTIC_RECALL_PLUGIN_ID))
                {
                    apply_settings_json(&mut cfg, settings);
                }
            }
        }
    }

    cfg
}

fn apply_settings_json(cfg: &mut SemanticRecallConfig, val: &Value) {
    if let Ok(ov) = serde_json::from_value::<SemanticConfigOverride>(val.clone()) {
        // `settings` map never carries `enabled`; guard against stale keys inside `settings`.
        let sanitized = SemanticConfigOverride {
            enabled: None,
            ..ov
        };
        cfg.apply_override(&sanitized);
    }
}

/// Validates and normalizes an embedding endpoint URL.
/// Rejects userinfo (`user:pass@host`), whitespace/control characters, and non-`http(s)` schemes.
pub fn normalize_base_url(provider: SemanticProviderKind, raw_url: &str) -> Result<String> {
    let trimmed = raw_url.trim();
    let candidate = if trimmed.is_empty() {
        provider.default_base_url()
    } else {
        trimmed
    };
    if candidate
        .chars()
        .any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(KeystaveError::InvalidInput(
            "Embedding base URL must not contain whitespace or control characters".to_string(),
        ));
    }
    let rest = candidate
        .strip_prefix("https://")
        .or_else(|| candidate.strip_prefix("http://"))
        .ok_or_else(|| {
            KeystaveError::InvalidInput(format!(
                "Embedding base URL must start with http:// or https://: {candidate}"
            ))
        })?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err(KeystaveError::InvalidInput(
            "Embedding base URL has an invalid host or disallowed userinfo".to_string(),
        ));
    }
    let clean = candidate.trim_end_matches('/');
    match provider {
        SemanticProviderKind::Ollama => {
            let stripped = clean
                .strip_suffix("/api/embed")
                .or_else(|| clean.strip_suffix("/api/embeddings"))
                .or_else(|| clean.strip_suffix("/v1/embeddings"))
                .or_else(|| clean.strip_suffix("/v1"))
                .unwrap_or(clean);
            Ok(stripped.trim_end_matches('/').to_string())
        }
        SemanticProviderKind::OpenaiCompat => Ok(clean.to_string()),
    }
}

pub fn is_loopback_http_url(url: &str) -> bool {
    let Some(rest) = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
    else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    if let Some(bracket_end) = authority.find(']') {
        let host = &authority[..=bracket_end];
        return host.eq_ignore_ascii_case("[::1]");
    }
    let host = authority.split(':').next().unwrap_or("");
    host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1"
}

fn check_transport_security(
    provider: SemanticProviderKind,
    normalized_url: &str,
    has_api_key: bool,
) -> Result<()> {
    if provider == SemanticProviderKind::OpenaiCompat
        && has_api_key
        && normalized_url.starts_with("http://")
        && !is_loopback_http_url(normalized_url)
    {
        return Err(KeystaveError::InvalidInput(
            "Refusing to send an embedding API key over plaintext http:// to a non-loopback host; use https:// (or localhost/127.0.0.1)."
                .to_string(),
        ));
    }
    Ok(())
}

fn resolve_embedding_api_key_passive(
    ks_home: &Path,
    project_root: Option<&Path>,
    cfg: &SemanticRecallConfig,
) -> (bool, ResolvedKeySource) {
    if cfg.provider == SemanticProviderKind::Ollama {
        return (false, ResolvedKeySource::Local);
    }
    let has_dedicated = Vault::has_embedding_api_key_passive_in_ks_dir(ks_home);
    if has_dedicated {
        return (true, ResolvedKeySource::DedicatedSecret);
    }
    if !cfg.api_key_env.trim().is_empty() {
        if let Ok(env_name) = validate_api_key_env_name(&cfg.api_key_env) {
            if !env_name.is_empty()
                && std::env::var(&env_name)
                    .ok()
                    .is_some_and(|v| !v.trim().is_empty())
            {
                return (false, ResolvedKeySource::Env);
            }
        }
    }
    if cfg.reuse_byok_key {
        let pid = project_root
            .map(crate::mcp::resolve_vault_project_id_from_root)
            .unwrap_or_default();
        let (global_router, proj_key) =
            Vault::read_router_and_project_key_passive_in_ks_dir(ks_home, &pid);
        let has_byok = proj_key.is_some()
            || !global_router.api_key.trim().is_empty()
            || (!global_router.api_key_env.trim().is_empty()
                && validate_api_key_env_name(&global_router.api_key_env)
                    .ok()
                    .and_then(|n| std::env::var(&n).ok())
                    .is_some_and(|v| !v.trim().is_empty()));
        if has_byok {
            return (false, ResolvedKeySource::ByokReused);
        }
    }
    (false, ResolvedKeySource::None)
}

fn resolve_embedding_api_key_interactive(
    ks_home: &Path,
    project_root: Option<&Path>,
    cfg: &SemanticRecallConfig,
) -> Result<(Option<String>, ResolvedKeySource)> {
    if cfg.provider == SemanticProviderKind::Ollama {
        return Ok((None, ResolvedKeySource::Local));
    }
    if let Some(key) = Vault::try_read_embedding_api_key_from_ks_dir(ks_home)? {
        return Ok((Some(key), ResolvedKeySource::DedicatedSecret));
    }
    if !cfg.api_key_env.trim().is_empty() {
        let env_name = validate_api_key_env_name(&cfg.api_key_env)?;
        if !env_name.is_empty() {
            if let Ok(val) = std::env::var(&env_name) {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    return Ok((Some(trimmed.to_string()), ResolvedKeySource::Env));
                }
            }
        }
    }
    if cfg.reuse_byok_key {
        let pid = project_root
            .map(crate::mcp::resolve_vault_project_id_from_root)
            .unwrap_or_default();
        if !pid.is_empty() {
            if let Some(proj_key) = Vault::try_read_project_api_key_from_ks_dir(ks_home, &pid)? {
                return Ok((Some(proj_key), ResolvedKeySource::ByokReused));
            }
        }
        let global_router = Vault::try_read_router_config_from_ks_dir(ks_home)?;
        if !global_router.api_key.trim().is_empty() {
            return Ok((
                Some(global_router.api_key.trim().to_string()),
                ResolvedKeySource::ByokReused,
            ));
        }
        if !global_router.api_key_env.trim().is_empty() {
            if let Ok(env_name) = validate_api_key_env_name(&global_router.api_key_env) {
                if let Ok(val) = std::env::var(&env_name) {
                    let trimmed = val.trim();
                    if !trimmed.is_empty() {
                        return Ok((Some(trimmed.to_string()), ResolvedKeySource::ByokReused));
                    }
                }
            }
        }
    }
    Ok((None, ResolvedKeySource::None))
}

/// Converts a single IEEE-754 `f32` to IEEE-754 binary16 (`f16`) bits with round-to-nearest-even.
/// Clamps values exceeding `±65504.0` to max finite `f16` (unit vectors are always in `[-1.0, 1.0]`).
pub(crate) fn f32_to_f16(value: f32) -> u16 {
    let bits = value.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xff) as i32;
    let mant = bits & 0x007f_ffff;

    if exp == 0xff {
        if mant != 0 {
            return sign | 0x7e00; // NaN
        }
        return sign | 0x7bff; // clamp Inf to max finite f16
    }

    let new_exp = exp - 127 + 15;
    if new_exp >= 31 {
        return sign | 0x7bff; // clamp overflow to max finite f16 (65504.0)
    }
    if new_exp <= 0 {
        if new_exp < -10 {
            return sign; // underflow to signed zero
        }
        let m = mant | 0x0080_0000;
        let shift = (14 - new_exp) as u32;
        let half = 1u32 << (shift - 1);
        let round_up = (m & ((1u32 << shift) - 1)) > half
            || ((m & ((1u32 << shift) - 1)) == half && ((m >> shift) & 1) == 1);
        let sub = (m >> shift) + u32::from(round_up);
        return sign | (sub as u16);
    }

    let mut h_exp = new_exp as u32;
    let mut h_mant = mant >> 13;
    let rem = mant & 0x1fff;
    if rem > 0x1000 || (rem == 0x1000 && (h_mant & 1) == 1) {
        h_mant += 1;
        if h_mant == 0x0400 {
            h_mant = 0;
            h_exp += 1;
            if h_exp >= 31 {
                return sign | 0x7bff;
            }
        }
    }
    sign | ((h_exp as u16) << 10) | (h_mant as u16)
}

/// Converts IEEE-754 binary16 (`f16`) bits back into `f32`.
pub(crate) fn f16_to_f32(bits: u16) -> f32 {
    let sign = u32::from(bits & 0x8000) << 16;
    let exp = u32::from((bits >> 10) & 0x1f);
    let mant = u32::from(bits & 0x03ff);

    if exp == 0 {
        if mant == 0 {
            return f32::from_bits(sign);
        }
        // Subnormal f16
        let mut m = mant;
        let mut e = -14i32;
        while (m & 0x0400) == 0 {
            m <<= 1;
            e -= 1;
        }
        m &= 0x03ff;
        let f_exp = ((e + 127) as u32) << 23;
        return f32::from_bits(sign | f_exp | (m << 13));
    }
    if exp == 31 {
        let f_exp = 0xffu32 << 23;
        return f32::from_bits(sign | f_exp | (mant << 13));
    }
    let f_exp = (exp + 112) << 23;
    f32::from_bits(sign | f_exp | (mant << 13))
}

fn normalize_unit_f32(raw: &[f32]) -> Result<Vec<f32>> {
    if raw.is_empty() {
        return Err(KeystaveError::InvalidInput(
            "Embedding provider returned an empty vector".to_string(),
        ));
    }
    let mut sum_sq = 0.0f64;
    for &v in raw {
        if !v.is_finite() {
            return Err(KeystaveError::InvalidInput(
                "Embedding provider returned a non-finite vector component".to_string(),
            ));
        }
        let d = f64::from(v);
        sum_sq += d * d;
    }
    let norm = sum_sq.sqrt();
    if !norm.is_finite() || norm <= 1e-12 {
        return Err(KeystaveError::InvalidInput(
            "Embedding provider returned a zero-norm vector".to_string(),
        ));
    }
    Ok(raw.iter().map(|&v| (f64::from(v) / norm) as f32).collect())
}

fn encode_unit_f16_le(unit: &[f32]) -> Vec<u8> {
    let mut blob = Vec::with_capacity(unit.len() * 2);
    for &v in unit {
        blob.extend_from_slice(&f32_to_f16(v).to_le_bytes());
    }
    blob
}

fn dot_unit_f32_f16_le(q_unit: &[f32], blob: &[u8]) -> f32 {
    if blob.len() != q_unit.len() * 2 {
        return 0.0;
    }
    let (chunks, _) = blob.as_chunks::<2>();
    let mut acc = 0.0f32;
    for (&q, &chunk) in q_unit.iter().zip(chunks.iter()) {
        let bits = u16::from_le_bytes(chunk);
        acc += q * f16_to_f32(bits);
    }
    acc
}

fn build_http_agent(connect_timeout: Duration, global_timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(connect_timeout))
        .timeout_global(Some(global_timeout))
        .http_status_as_error(false)
        .build()
        .into()
}

fn read_http_body(response: &mut ureq::http::Response<ureq::Body>) -> Result<String> {
    response
        .body_mut()
        .with_config()
        .limit(MAX_HTTP_RESPONSE_BYTES)
        .lossy_utf8(true)
        .read_to_string()
        .map_err(|e| KeystaveError::InvalidInput(format!("Failed reading embedding response: {e}")))
}

fn clip_text(s: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for ch in s.chars().take(max_chars) {
        out.push(ch);
    }
    out
}

fn extract_error_snippet(body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = v
            .get("error")
            .and_then(|e| {
                e.as_str()
                    .or_else(|| e.get("message").and_then(Value::as_str))
            })
            .or_else(|| v.get("message").and_then(Value::as_str))
        {
            return clip_text(msg.trim(), 240);
        }
    }
    clip_text(body.trim(), 240)
}

fn format_ollama_hint(model: &str, err_text: &str) -> Option<String> {
    let lower = err_text.to_ascii_lowercase();
    if lower.contains("not found") || lower.contains("pull") || lower.contains("404") {
        return Some(format!(
            "Model `{model}` is not pulled locally yet. Run: ollama pull {model}"
        ));
    }
    if lower.contains("connection refused")
        || lower.contains("timed out")
        || lower.contains("connect")
    {
        return Some(
            "Make sure Ollama is running locally (default http://127.0.0.1:11434).".into(),
        );
    }
    None
}

/// Calls Ollama (`/api/embed` with `/api/embeddings` fallback) or OpenAI-compatible (`/v1/embeddings`)
/// to embed `texts` into unit-normalized `f32` vectors.
fn embed_texts(
    provider: SemanticProviderKind,
    normalized_base_url: &str,
    model: &str,
    api_key: Option<&str>,
    texts: &[String],
    connect_timeout: Duration,
    global_timeout: Duration,
) -> Result<Vec<Vec<f32>>> {
    if texts.is_empty() {
        return Ok(Vec::new());
    }
    let clean_model = model.trim();
    if clean_model.is_empty() {
        return Err(KeystaveError::InvalidInput(
            "Embedding model name cannot be empty".to_string(),
        ));
    }
    check_transport_security(provider, normalized_base_url, api_key.is_some())?;
    let agent = build_http_agent(connect_timeout, global_timeout);

    let raw_vectors = match provider {
        SemanticProviderKind::Ollama => {
            embed_via_ollama(&agent, normalized_base_url, clean_model, texts)?
        }
        SemanticProviderKind::OpenaiCompat => {
            embed_via_openai_compat(&agent, normalized_base_url, clean_model, api_key, texts)?
        }
    };

    if raw_vectors.len() != texts.len() {
        return Err(KeystaveError::InvalidInput(format!(
            "Embedding count mismatch: sent {}, received {}",
            texts.len(),
            raw_vectors.len()
        )));
    }
    let mut normalized = Vec::with_capacity(raw_vectors.len());
    let mut expected_dims: Option<usize> = None;
    for raw in raw_vectors {
        let unit = normalize_unit_f32(&raw)?;
        if let Some(d) = expected_dims {
            if unit.len() != d {
                return Err(KeystaveError::InvalidInput(format!(
                    "Inconsistent embedding dimensions in batch: expected {d}, got {}",
                    unit.len()
                )));
            }
        } else {
            expected_dims = Some(unit.len());
        }
        normalized.push(unit);
    }
    Ok(normalized)
}

fn embed_via_ollama(
    agent: &ureq::Agent,
    base_url: &str,
    model: &str,
    texts: &[String],
) -> Result<Vec<Vec<f32>>> {
    let url = format!("{base_url}/api/embed");
    let body = serde_json::to_vec(&json!({
        "model": model,
        "input": texts,
        "truncate": true,
    }))?;
    let mut resp = agent
        .post(&url)
        .header("Content-Type", "application/json")
        .send(body)
        .map_err(|e| KeystaveError::InvalidInput(format!("Ollama embed request failed: {e}")))?;
    let status = resp.status().as_u16();
    let text = read_http_body(&mut resp)?;

    if (200..300).contains(&status) {
        let val: Value = serde_json::from_str(&text)?;
        if let Some(arr) = val.get("embeddings").and_then(Value::as_array) {
            return parse_nested_f32_arrays(arr);
        }
        if let Some(single) = val.get("embedding").and_then(Value::as_array) {
            return Ok(vec![parse_f32_array(single)?]);
        }
        return Err(KeystaveError::InvalidInput(
            "Ollama /api/embed response missing `embeddings` array".to_string(),
        ));
    }

    // Fallback to legacy `/api/embeddings` ONLY if `/api/embed` endpoint itself is missing (404
    // without a model-not-found body).
    let snippet = extract_error_snippet(&text);
    if status == 404 && !snippet.to_ascii_lowercase().contains("model") {
        let legacy_url = format!("{base_url}/api/embeddings");
        let mut out = Vec::with_capacity(texts.len());
        for prompt in texts {
            let legacy_body = serde_json::to_vec(&json!({
                "model": model,
                "prompt": prompt,
            }))?;
            let mut lresp = agent
                .post(&legacy_url)
                .header("Content-Type", "application/json")
                .send(legacy_body)
                .map_err(|e| {
                    KeystaveError::InvalidInput(format!(
                        "Ollama legacy /api/embeddings failed: {e}"
                    ))
                })?;
            let lstatus = lresp.status().as_u16();
            let ltext = read_http_body(&mut lresp)?;
            if !(200..300).contains(&lstatus) {
                let lsnip = extract_error_snippet(&ltext);
                return Err(KeystaveError::InvalidInput(format!(
                    "Ollama HTTP {lstatus}: {lsnip}"
                )));
            }
            let lval: Value = serde_json::from_str(&ltext)?;
            let arr = lval
                .get("embedding")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    KeystaveError::InvalidInput(
                        "Ollama /api/embeddings response missing `embedding`".to_string(),
                    )
                })?;
            out.push(parse_f32_array(arr)?);
        }
        return Ok(out);
    }

    Err(KeystaveError::InvalidInput(format!(
        "Ollama HTTP {status}: {snippet}"
    )))
}

fn openai_embeddings_url(base_url: &str) -> String {
    let base = base_url.trim_end_matches('/');
    if base.ends_with("/embeddings") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/embeddings")
    } else {
        format!("{base}/v1/embeddings")
    }
}

fn embed_via_openai_compat(
    agent: &ureq::Agent,
    base_url: &str,
    model: &str,
    api_key: Option<&str>,
    texts: &[String],
) -> Result<Vec<Vec<f32>>> {
    let url = openai_embeddings_url(base_url);
    let body = serde_json::to_vec(&json!({
        "model": model,
        "input": texts,
        "encoding_format": "float",
    }))?;
    let mut req = agent.post(&url).header("Content-Type", "application/json");
    if let Some(key) = api_key.map(str::trim).filter(|k| !k.is_empty()) {
        req = req.header("Authorization", &format!("Bearer {key}"));
    }
    let mut resp = req
        .send(body)
        .map_err(|e| KeystaveError::InvalidInput(format!("Embedding API request failed: {e}")))?;
    let status = resp.status().as_u16();
    let text = read_http_body(&mut resp)?;
    if !(200..300).contains(&status) {
        let snippet = extract_error_snippet(&text);
        return Err(KeystaveError::InvalidInput(format!(
            "Embedding API HTTP {status}: {snippet}"
        )));
    }
    let val: Value = serde_json::from_str(&text)?;
    let data = val.get("data").and_then(Value::as_array).ok_or_else(|| {
        KeystaveError::InvalidInput("Embedding API response missing `data` array".to_string())
    })?;
    let mut indexed: Vec<(usize, Vec<f32>)> = Vec::with_capacity(data.len());
    for (fallback_idx, item) in data.iter().enumerate() {
        let idx = item
            .get("index")
            .and_then(Value::as_u64)
            .map(|n| n as usize)
            .unwrap_or(fallback_idx);
        let emb_arr = item
            .get("embedding")
            .and_then(Value::as_array)
            .ok_or_else(|| {
                KeystaveError::InvalidInput(
                    "Embedding API item missing `embedding` array".to_string(),
                )
            })?;
        indexed.push((idx, parse_f32_array(emb_arr)?));
    }
    // Sort by `index` so gateways returning out-of-order batch entries stay aligned with `texts`.
    indexed.sort_by_key(|(idx, _)| *idx);
    Ok(indexed.into_iter().map(|(_, v)| v).collect())
}

fn parse_f32_array(arr: &[Value]) -> Result<Vec<f32>> {
    let mut out = Vec::with_capacity(arr.len());
    for v in arr {
        let n = v.as_f64().ok_or_else(|| {
            KeystaveError::InvalidInput("Embedding array contains a non-numeric value".to_string())
        })?;
        out.push(n as f32);
    }
    Ok(out)
}

fn parse_nested_f32_arrays(arr: &[Value]) -> Result<Vec<Vec<f32>>> {
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let inner = item.as_array().ok_or_else(|| {
            KeystaveError::InvalidInput("Embedding batch contains a non-array entry".to_string())
        })?;
        out.push(parse_f32_array(inner)?);
    }
    Ok(out)
}

pub fn vectors_db_path(project_root: &Path) -> PathBuf {
    project_root.join(".keystave").join(VECTORS_DB_FILE)
}

fn open_vectors_db_rw(project_root: &Path) -> Result<Connection> {
    let ks_dir = project_root.join(".keystave");
    fs::create_dir_all(&ks_dir)?;
    let path = ks_dir.join(VECTORS_DB_FILE);
    let conn = Connection::open(&path)?;
    conn.busy_timeout(Duration::from_millis(5_000))?;
    conn.execute_batch(
        r#"
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS node_vectors (
            node_id    TEXT NOT NULL,
            branch_id  TEXT NOT NULL DEFAULT 'main',
            tier       TEXT NOT NULL DEFAULT 'case',
            model_key  TEXT NOT NULL,
            text_hash  TEXT NOT NULL,
            dims       INTEGER NOT NULL,
            vector_f16 BLOB NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (node_id, branch_id)
        );
        CREATE INDEX IF NOT EXISTS idx_node_vectors_branch_model
            ON node_vectors(branch_id, model_key);
        PRAGMA user_version = 1;
        "#,
    )?;
    Ok(conn)
}

fn open_vectors_db_ro(project_root: &Path) -> Result<Option<Connection>> {
    let path = vectors_db_path(project_root);
    if !path.is_file() {
        return Ok(None);
    }
    let conn = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.execute_batch(
        "PRAGMA query_only = ON;
PRAGMA busy_timeout = 5000;",
    )?;
    let uv: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if uv != VECTORS_DB_VERSION {
        return Ok(None);
    }
    Ok(Some(conn))
}

fn format_case_node_text(
    case_title: &str,
    tags: &[String],
    kind: &str,
    content: &str,
    entities: &[String],
) -> String {
    let mut parts = Vec::with_capacity(5);
    let t = case_title.trim();
    if !t.is_empty() {
        parts.push(format!("[case: {t}]"));
    }
    let clean_tags: Vec<&str> = tags
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if !clean_tags.is_empty() {
        parts.push(format!("[tags: {}]", clean_tags.join(", ")));
    }
    let k = kind.trim();
    if !k.is_empty() {
        parts.push(format!("[{k}]"));
    }
    let body = content.trim();
    if !body.is_empty() {
        parts.push(body.to_string());
    }
    if !entities.is_empty() {
        parts.push(format!("[entities: {}]", entities.join(", ")));
    }
    clip_text(&parts.join(" "), MAX_EMBED_TEXT_CHARS)
}

fn format_principle_text(title: &str, tags: &[String], content: &str) -> String {
    let mut parts = Vec::with_capacity(3);
    let t = title.trim();
    if !t.is_empty() {
        parts.push(format!("[principle: {t}]"));
    }
    let clean_tags: Vec<&str> = tags
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if !clean_tags.is_empty() {
        parts.push(format!("[tags: {}]", clean_tags.join(", ")));
    }
    let body = content.trim();
    if !body.is_empty() {
        parts.push(body.to_string());
    }
    clip_text(&parts.join(" "), MAX_EMBED_TEXT_CHARS)
}

fn hash_embed_text(text: &str) -> String {
    blake3::hash(text.as_bytes()).to_hex().to_string()
}

/// Reads indexable nodes (Tier-2 `case` and Tier-3 `principle`) from `graph.sqlite` (read-only).
/// For `what-if/*` branches, emits only nodes whose `(node_id, text_hash)` differs from `main`
/// so sandbox branches never pay to re-embed unchanged mainline baseline nodes.
fn collect_indexable_docs_from_graph(
    graph_conn: &Connection,
    only_branch: Option<&str>,
) -> Result<(Vec<IndexableNodeDoc>, HashMap<String, String>)> {
    // Load case titles & tags
    let mut case_meta: HashMap<String, (String, Vec<String>)> = HashMap::new();
    {
        let mut stmt = graph_conn.prepare_cached("SELECT case_id, title, tags_json FROM cases")?;
        let rows = stmt.query_map([], |r| {
            let tags_str: String = r.get(2)?;
            let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, tags))
        })?;
        for row in rows {
            let (cid, title, tags) = row?;
            case_meta.insert(cid, (title, tags));
        }
    }

    // Load principle titles & tags
    let mut prin_meta: HashMap<String, (String, Vec<String>, String)> = HashMap::new();
    {
        let mut stmt =
            graph_conn.prepare_cached("SELECT id, title, tags_json, content FROM principles")?;
        let rows = stmt.query_map([], |r| {
            let tags_str: String = r.get(2)?;
            let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                tags,
                r.get::<_, String>(3)?,
            ))
        })?;
        for row in rows {
            let (pid, title, tags, content) = row?;
            prin_meta.insert(pid, (title, tags, content));
        }
    }

    // Load entities per (branch_id, node_id)
    let mut entities_by_node: HashMap<(String, String), Vec<String>> = HashMap::new();
    {
        let mut stmt = graph_conn.prepare_cached(
            "SELECT branch_id, node_id, entity_name FROM node_entities ORDER BY branch_id, node_id, entity_name",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        for row in rows {
            let (b, nid, ent) = row?;
            if let Some(target_b) = only_branch {
                if b != target_b && b != MAIN_BRANCH {
                    continue;
                }
            }
            entities_by_node.entry((b, nid)).or_default().push(ent);
        }
    }

    // Load nodes from `nodes` table
    let mut main_docs: Vec<IndexableNodeDoc> = Vec::new();
    let mut main_hashes: HashMap<String, String> = HashMap::new();
    let mut branch_raw_docs: Vec<IndexableNodeDoc> = Vec::new();
    let mut active_branch_hashes: HashMap<String, String> = HashMap::new();

    {
        let mut stmt = graph_conn.prepare_cached(
            "SELECT id, branch_id, case_id, tier, kind, content FROM nodes WHERE tier IN ('case', 'principle') ORDER BY branch_id, id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
            ))
        })?;
        for row in rows {
            let (node_id, branch_id, case_id, tier, kind, content) = row?;
            if let Some(target_b) = only_branch {
                if branch_id != target_b && branch_id != MAIN_BRANCH {
                    continue;
                }
            }
            let text = if tier == "principle" {
                if let Some((ptitle, ptags, pcontent)) = prin_meta.get(&node_id) {
                    format_principle_text(ptitle, ptags, pcontent)
                } else {
                    format_principle_text("", &[], &content)
                }
            } else {
                let (ctitle, ctags) = case_meta
                    .get(&case_id)
                    .map(|(t, tags)| (t.as_str(), tags.as_slice()))
                    .unwrap_or(("", &[]));
                let ents = entities_by_node
                    .get(&(branch_id.clone(), node_id.clone()))
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                format_case_node_text(ctitle, ctags, &kind, &content, ents)
            };
            if text.trim().is_empty() {
                continue;
            }
            let text_hash = hash_embed_text(&text);
            if only_branch == Some(branch_id.as_str()) {
                active_branch_hashes.insert(node_id.clone(), text_hash.clone());
            }
            let doc = IndexableNodeDoc {
                node_id: node_id.clone(),
                branch_id: branch_id.clone(),
                tier,
                text,
                text_hash: text_hash.clone(),
            };
            if branch_id == MAIN_BRANCH {
                main_hashes.insert(node_id, text_hash);
                main_docs.push(doc);
            } else {
                branch_raw_docs.push(doc);
            }
        }
    }

    let mut desired = Vec::with_capacity(main_docs.len() + branch_raw_docs.len());
    if only_branch.is_none() || only_branch == Some(MAIN_BRANCH) {
        desired.extend(main_docs);
    } else {
        // When inspecting a specific what-if branch, keep main docs so `main` stays indexed too
        // alongside the delta overrides for the branch.
        desired.extend(main_docs);
    }
    for doc in branch_raw_docs {
        if main_hashes.get(&doc.node_id) != Some(&doc.text_hash) {
            desired.push(doc);
        }
    }

    let branch_hashes = if only_branch == Some(MAIN_BRANCH) || only_branch.is_none() {
        main_hashes
    } else {
        active_branch_hashes
    };
    Ok((desired, branch_hashes))
}

fn load_stored_vector_meta(
    vec_conn: &Connection,
) -> Result<HashMap<(String, String), StoredVectorMeta>> {
    let mut map = HashMap::new();
    let mut stmt = vec_conn.prepare_cached(
        "SELECT node_id, branch_id, model_key, text_hash, dims FROM node_vectors",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, usize>(4)?,
        ))
    })?;
    for row in rows {
        let (nid, bid, mkey, thash, dims) = row?;
        map.insert(
            (nid, bid),
            StoredVectorMeta {
                model_key: mkey,
                text_hash: thash,
                dims,
            },
        );
    }
    Ok(map)
}

/// Computes read-only status of the semantic vector index for `project_root` (passive secret read:
/// never triggers OS keyring prompts during Settings renders or background polling).
pub fn inspect_semantic_status(
    project_root: Option<&Path>,
    ks_home: &Path,
    override_cfg: Option<&SemanticConfigOverride>,
    indexing_in_progress: bool,
    last_error: Option<String>,
) -> SemanticRecallStatus {
    let mut cfg = load_semantic_config(ks_home, project_root);
    if let Some(ov) = override_cfg {
        cfg.apply_override(ov);
    }
    let model_key = cfg.model_key();
    let (has_embedding_api_key, key_source) =
        resolve_embedding_api_key_passive(ks_home, project_root, &cfg);
    let url_ok = cfg.normalized_base_url().is_ok();
    let env_ok =
        cfg.api_key_env.trim().is_empty() || validate_api_key_env_name(&cfg.api_key_env).is_ok();
    let auth_ok = match cfg.provider {
        SemanticProviderKind::Ollama => true,
        SemanticProviderKind::OpenaiCompat => {
            key_source != ResolvedKeySource::None
                || cfg
                    .normalized_base_url()
                    .is_ok_and(|u| is_loopback_http_url(&u))
        }
    };
    let configured = url_ok && env_ok && !cfg.model.trim().is_empty() && auth_ok;

    let mut total_nodes = 0usize;
    let mut indexed_nodes = 0usize;
    let mut dims = 0usize;

    if let Some(root) = project_root {
        let graph_path = root.join(".keystave").join("graph.sqlite");
        if let Ok(graph_db) = GraphDb::open_read_only(&graph_path) {
            if let Ok((docs, _)) = collect_indexable_docs_from_graph(graph_db.connection(), None) {
                total_nodes = docs.len();
                if let Ok(Some(vec_conn)) = open_vectors_db_ro(root) {
                    if let Ok(existing) = load_stored_vector_meta(&vec_conn) {
                        for doc in &docs {
                            if let Some(meta) =
                                existing.get(&(doc.node_id.clone(), doc.branch_id.clone()))
                            {
                                if meta.model_key == model_key && meta.text_hash == doc.text_hash {
                                    indexed_nodes += 1;
                                    if dims == 0 {
                                        dims = meta.dims;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let stale_or_missing_nodes = total_nodes.saturating_sub(indexed_nodes);
    SemanticRecallStatus {
        enabled: cfg.enabled,
        configured,
        provider: cfg.provider,
        base_url: cfg.base_url,
        model: cfg.model,
        model_key,
        has_embedding_api_key,
        effective_key_source: key_source.as_str().to_string(),
        total_nodes,
        indexed_nodes,
        stale_or_missing_nodes,
        dims,
        indexing_in_progress,
        last_error,
    }
}

/// Probes connectivity and model availability using one tiny embedding request.
/// Anti-exfiltration rule: stored secrets are attached ONLY when the draft `(provider, base_url)`
/// matches the persisted config (unless `draft_api_key` is explicitly supplied by the user).
pub fn test_semantic_connection(
    ks_home: &Path,
    project_root: Option<&Path>,
    override_cfg: Option<&SemanticConfigOverride>,
    draft_api_key: Option<&str>,
) -> SemanticTestResult {
    let saved = load_semantic_config(ks_home, project_root);
    let mut effective = saved.clone();
    if let Some(ov) = override_cfg {
        effective.apply_override(ov);
    }
    let started = Instant::now();

    let norm_url = match effective.normalized_base_url() {
        Ok(u) => u,
        Err(err) => {
            return SemanticTestResult {
                ok: false,
                provider: effective.provider,
                model: effective.model,
                dims: 0,
                latency_ms: started.elapsed().as_millis() as u64,
                message: err.to_string(),
                hint: None,
            };
        }
    };

    let api_key_res: Result<Option<String>> = match effective.provider {
        SemanticProviderKind::Ollama => Ok(None),
        SemanticProviderKind::OpenaiCompat => {
            if let Some(draft) = draft_api_key.map(str::trim).filter(|s| !s.is_empty()) {
                Ok(Some(draft.to_string()))
            } else {
                let saved_url = saved.normalized_base_url().ok();
                let endpoint_matches_saved =
                    saved.provider == effective.provider && saved_url.as_deref() == Some(&norm_url);
                if endpoint_matches_saved {
                    resolve_embedding_api_key_interactive(ks_home, project_root, &effective)
                        .map(|(k, _)| k)
                } else {
                    // Unsaved endpoint URL: never forward persisted secrets to a different host;
                    // allow explicit `api_key_env` only if the endpoint matches saved or loopback.
                    Ok(None)
                }
            }
        }
    };

    let api_key = match api_key_res {
        Ok(k) => k,
        Err(err) => {
            return SemanticTestResult {
                ok: false,
                provider: effective.provider,
                model: effective.model,
                dims: 0,
                latency_ms: started.elapsed().as_millis() as u64,
                message: err.to_string(),
                hint: None,
            };
        }
    };

    let probe = vec!["keystave semantic recall probe".to_string()];
    match embed_texts(
        effective.provider,
        &norm_url,
        &effective.model,
        api_key.as_deref(),
        &probe,
        TEST_CONNECT_TIMEOUT,
        TEST_GLOBAL_TIMEOUT,
    ) {
        Ok(vecs) => {
            let dims = vecs.first().map_or(0, Vec::len);
            SemanticTestResult {
                ok: true,
                provider: effective.provider,
                model: effective.model,
                dims,
                latency_ms: started.elapsed().as_millis() as u64,
                message: format!("Connected ({dims}-dim vectors)"),
                hint: None,
            }
        }
        Err(err) => {
            let msg = err.to_string();
            let hint = match effective.provider {
                SemanticProviderKind::Ollama => format_ollama_hint(&effective.model, &msg),
                SemanticProviderKind::OpenaiCompat => {
                    if api_key.is_none() && !is_loopback_http_url(&norm_url) {
                        Some(
                            "Save the endpoint first or provide an Embedding API Key / enable BYOK key reuse."
                                .to_string(),
                        )
                    } else {
                        None
                    }
                }
            };
            SemanticTestResult {
                ok: false,
                provider: effective.provider,
                model: effective.model,
                dims: 0,
                latency_ms: started.elapsed().as_millis() as u64,
                message: msg,
                hint,
            }
        }
    }
}

/// Incrementally (or fully, when `force_rebuild = true`) embeds dirty nodes for `project_root`
/// into `<project_root>/.keystave/vectors.sqlite`. Safe to run on a background worker thread:
/// reads `graph.sqlite` read-only and never locks `WorkbenchController`.
pub fn sync_project_vectors(
    project_root: &Path,
    ks_home: &Path,
    override_cfg: Option<&SemanticConfigOverride>,
    force_rebuild: bool,
    cancel_flag: Option<&AtomicBool>,
) -> Result<SemanticSyncStats> {
    let mut cfg = load_semantic_config(ks_home, Some(project_root));
    if let Some(ov) = override_cfg {
        cfg.apply_override(ov);
    }
    let norm_url = cfg.normalized_base_url()?;
    let (api_key, _) = resolve_embedding_api_key_interactive(ks_home, Some(project_root), &cfg)?;
    check_transport_security(cfg.provider, &norm_url, api_key.is_some())?;

    let graph_path = project_root.join(".keystave").join("graph.sqlite");
    let graph_db = GraphDb::open_read_only(&graph_path)?;
    let (docs, _) = collect_indexable_docs_from_graph(graph_db.connection(), None)?;
    drop(graph_db);

    let vec_conn = open_vectors_db_rw(project_root)?;
    let model_key = cfg.model_key();

    if force_rebuild {
        vec_conn.execute_batch("BEGIN IMMEDIATE; DELETE FROM node_vectors; COMMIT;")?;
    }

    let existing = load_stored_vector_meta(&vec_conn)?;
    let desired_keys: HashSet<(String, String)> = docs
        .iter()
        .map(|d| (d.node_id.clone(), d.branch_id.clone()))
        .collect();

    let to_delete: Vec<(String, String)> = existing
        .keys()
        .filter(|k| !desired_keys.contains(*k))
        .cloned()
        .collect();

    let mut deleted_stale = 0usize;
    if !to_delete.is_empty() {
        vec_conn.execute_batch("BEGIN IMMEDIATE;")?;
        let del_res = (|| -> Result<()> {
            let mut stmt = vec_conn
                .prepare_cached("DELETE FROM node_vectors WHERE node_id = ?1 AND branch_id = ?2")?;
            for (nid, bid) in &to_delete {
                deleted_stale += stmt.execute(params![nid, bid])?;
            }
            Ok(())
        })();
        match del_res {
            Ok(()) => vec_conn.execute_batch("COMMIT;")?,
            Err(err) => {
                let _ = vec_conn.execute_batch("ROLLBACK;");
                return Err(err);
            }
        }
    }

    let mut dims = 0usize;
    let mut already_valid = 0usize;
    let mut dirty: Vec<IndexableNodeDoc> = Vec::new();
    for doc in docs {
        if let Some(meta) = existing.get(&(doc.node_id.clone(), doc.branch_id.clone())) {
            if meta.model_key == model_key && meta.text_hash == doc.text_hash {
                already_valid += 1;
                if dims == 0 {
                    dims = meta.dims;
                }
                continue;
            }
        }
        dirty.push(doc);
    }

    let mut embedded_now = 0usize;
    let mut cancelled = false;
    let now_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    for chunk in dirty.chunks(EMBED_BATCH_SIZE) {
        if cancel_flag.is_some_and(|f| f.load(Ordering::Relaxed)) {
            cancelled = true;
            break;
        }
        let texts: Vec<String> = chunk.iter().map(|d| d.text.clone()).collect();
        let vectors = embed_texts(
            cfg.provider,
            &norm_url,
            &cfg.model,
            api_key.as_deref(),
            &texts,
            SYNC_CONNECT_TIMEOUT,
            SYNC_GLOBAL_TIMEOUT,
        )?;
        vec_conn.execute_batch("BEGIN IMMEDIATE;")?;
        let write_res = (|| -> Result<()> {
            let mut stmt = vec_conn.prepare_cached(
                r#"
                INSERT OR REPLACE INTO node_vectors (
                    node_id, branch_id, tier, model_key, text_hash, dims, vector_f16, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                "#,
            )?;
            for (doc, unit_vec) in chunk.iter().zip(vectors.iter()) {
                let blob = encode_unit_f16_le(unit_vec);
                dims = unit_vec.len();
                stmt.execute(params![
                    doc.node_id,
                    doc.branch_id,
                    doc.tier,
                    model_key,
                    doc.text_hash,
                    unit_vec.len() as i64,
                    blob,
                    now_ts,
                ])?;
                embedded_now += 1;
            }
            Ok(())
        })();
        match write_res {
            Ok(()) => vec_conn.execute_batch("COMMIT;")?,
            Err(err) => {
                let _ = vec_conn.execute_batch("ROLLBACK;");
                return Err(err);
            }
        }
    }

    Ok(SemanticSyncStats {
        total_nodes: already_valid + dirty.len(),
        indexed_nodes: already_valid + embedded_now,
        embedded_now,
        deleted_stale,
        dims,
        cancelled,
    })
}

fn collect_query_phrases(req: &RecallRequest) -> Vec<String> {
    let mut phrases = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |raw: &str| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        let key = trimmed.to_lowercase();
        if seen.insert(key) && phrases.len() < MAX_QUERY_PHRASES {
            phrases.push(clip_text(trimmed, MAX_EMBED_TEXT_CHARS));
        }
    };
    if let Some(ref q) = req.query {
        push(q);
    }
    for q in &req.queries {
        push(q);
    }
    phrases
}

/// Performs semantic seed retrieval against `<project_root>/.keystave/vectors.sqlite`.
/// - Returns empty immediately when no query phrases are present or no vectors match the active model.
/// - When `auto_index = true` and `1..=8` nodes are dirty/unindexed, catches them up inline so
///   newly written nodes are immediately searchable across both Desktop and headless MCP.
/// - Applies `cfg.min_score` threshold so unrelated queries never pollute results or suppress `vault_hints`.
pub fn search_semantic_seeds(
    project_root: &Path,
    ks_home: &Path,
    req: &RecallRequest,
    branch_id: &str,
    limit_override: Option<usize>,
    override_cfg: Option<&SemanticConfigOverride>,
) -> Result<(Vec<ExternalRecallSeed>, bool)> {
    let phrases = collect_query_phrases(req);
    if phrases.is_empty() {
        return Ok((Vec::new(), false));
    }

    let mut cfg = load_semantic_config(ks_home, Some(project_root));
    if let Some(ov) = override_cfg {
        cfg.apply_override(ov);
    }
    if !cfg.enabled && override_cfg.and_then(|o| o.enabled) != Some(true) {
        return Ok((Vec::new(), false));
    }

    let effective_branch = if branch_id.trim().is_empty() {
        MAIN_BRANCH
    } else {
        branch_id.trim()
    };
    let model_key = cfg.model_key();
    let norm_url = cfg.normalized_base_url()?;
    let (api_key, _) = resolve_embedding_api_key_interactive(ks_home, Some(project_root), &cfg)?;
    check_transport_security(cfg.provider, &norm_url, api_key.is_some())?;

    // Inspect graph docs for the target branch (+ main baseline) to support zero-duplication
    // `what-if/*` lookup and detect small inline catch-up vs bulk background sync.
    let graph_path = project_root.join(".keystave").join("graph.sqlite");
    let graph_db = GraphDb::open_read_only(&graph_path)?;
    let (desired_docs, active_branch_hashes) =
        collect_indexable_docs_from_graph(graph_db.connection(), Some(effective_branch))?;
    drop(graph_db);

    if active_branch_hashes.is_empty() {
        return Ok((Vec::new(), false));
    }

    let existing_meta = open_vectors_db_ro(project_root)?
        .map(|c| load_stored_vector_meta(&c))
        .transpose()?
        .unwrap_or_default();

    let dirty_docs: Vec<IndexableNodeDoc> = desired_docs
        .into_iter()
        .filter(|doc| {
            !existing_meta
                .get(&(doc.node_id.clone(), doc.branch_id.clone()))
                .is_some_and(|m| m.model_key == model_key && m.text_hash == doc.text_hash)
        })
        .collect();

    let mut needs_background_sync = false;
    if !dirty_docs.is_empty() && cfg.auto_index {
        if dirty_docs.len() <= INLINE_CATCHUP_MAX_DIRTY {
            // Fast inline catch-up for a handful of newly written nodes.
            let texts: Vec<String> = dirty_docs.iter().map(|d| d.text.clone()).collect();
            if let Ok(vecs) = embed_texts(
                cfg.provider,
                &norm_url,
                &cfg.model,
                api_key.as_deref(),
                &texts,
                RECALL_CONNECT_TIMEOUT,
                RECALL_GLOBAL_TIMEOUT,
            ) {
                if let Ok(rw_conn) = open_vectors_db_rw(project_root) {
                    let now_ts = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_secs() as i64)
                        .unwrap_or(0);
                    let _ = rw_conn.execute_batch("BEGIN IMMEDIATE;");
                    let ok = (|| -> Result<()> {
                        let mut stmt = rw_conn.prepare_cached(
                            r#"
                            INSERT OR REPLACE INTO node_vectors (
                                node_id, branch_id, tier, model_key, text_hash, dims, vector_f16, updated_at
                            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                            "#,
                        )?;
                        for (doc, unit_vec) in dirty_docs.iter().zip(vecs.iter()) {
                            stmt.execute(params![
                                doc.node_id,
                                doc.branch_id,
                                doc.tier,
                                model_key,
                                doc.text_hash,
                                unit_vec.len() as i64,
                                encode_unit_f16_le(unit_vec),
                                now_ts,
                            ])?;
                        }
                        Ok(())
                    })();
                    if ok.is_ok() {
                        let _ = rw_conn.execute_batch("COMMIT;");
                    } else {
                        let _ = rw_conn.execute_batch("ROLLBACK;");
                    }
                }
            }
        } else {
            needs_background_sync = true;
        }
    }

    let Some(vec_conn) = open_vectors_db_ro(project_root)? else {
        return Ok((Vec::new(), needs_background_sync));
    };

    // Check if there is at least one vector for `model_key` before spending an HTTP query embed.
    let available_count: i64 = vec_conn.query_row(
        "SELECT COUNT(*) FROM node_vectors WHERE model_key = ?1 AND (branch_id = ?2 OR branch_id = 'main')",
        params![model_key, effective_branch],
        |r| r.get(0),
    )?;
    if available_count == 0 {
        return Ok((Vec::new(), needs_background_sync));
    }

    let query_vecs = embed_texts(
        cfg.provider,
        &norm_url,
        &cfg.model,
        api_key.as_deref(),
        &phrases,
        RECALL_CONNECT_TIMEOUT,
        RECALL_GLOBAL_TIMEOUT,
    )?;
    let Some(q_dims) = query_vecs.first().map(Vec::len) else {
        return Ok((Vec::new(), needs_background_sync));
    };

    // Load candidate vectors for `effective_branch` (falling back to `main` for unchanged what-if nodes).
    let mut candidate_blobs: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    if effective_branch == MAIN_BRANCH {
        let mut stmt = vec_conn.prepare_cached(
            "SELECT node_id, text_hash, vector_f16 FROM node_vectors WHERE branch_id = 'main' AND model_key = ?1 AND dims = ?2",
        )?;
        let rows = stmt.query_map(params![model_key, q_dims as i64], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Vec<u8>>(2)?,
            ))
        })?;
        for row in rows {
            let (nid, thash, blob) = row?;
            if active_branch_hashes.get(&nid) == Some(&thash) {
                candidate_blobs.insert(nid, blob);
            }
        }
    } else {
        // First load `main` vectors that still match the branch's unchanged nodes, then overlay branch deltas.
        let mut stmt = vec_conn.prepare_cached(
            "SELECT node_id, branch_id, text_hash, vector_f16 FROM node_vectors WHERE branch_id IN ('main', ?1) AND model_key = ?2 AND dims = ?3",
        )?;
        let rows = stmt.query_map(params![effective_branch, model_key, q_dims as i64], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Vec<u8>>(3)?,
            ))
        })?;
        let mut main_fallbacks = Vec::new();
        let mut branch_overrides = Vec::new();
        for row in rows {
            let (nid, bid, thash, blob) = row?;
            if active_branch_hashes.get(&nid) != Some(&thash) {
                continue;
            }
            if bid == effective_branch {
                branch_overrides.push((nid, blob));
            } else {
                main_fallbacks.push((nid, blob));
            }
        }
        for (nid, blob) in main_fallbacks {
            candidate_blobs.insert(nid, blob);
        }
        for (nid, blob) in branch_overrides {
            candidate_blobs.insert(nid, blob);
        }
    }

    let mut scored: Vec<(String, f64)> = Vec::new();
    for (node_id, blob) in candidate_blobs {
        let mut best = f32::NEG_INFINITY;
        for qv in &query_vecs {
            let s = dot_unit_f32_f16_le(qv, &blob);
            if s > best {
                best = s;
            }
        }
        let best_f64 = f64::from(best);
        if best_f64.is_finite() && best_f64 >= cfg.min_score {
            scored.push((node_id, best_f64));
        }
    }

    scored.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });

    let effective_limit = limit_override
        .unwrap_or(cfg.top_k)
        .clamp(1, cfg.top_k.clamp(1, MAX_SEMANTIC_TOP_K));
    scored.truncate(effective_limit);

    let seeds = scored
        .into_iter()
        .map(|(node_id, score)| ExternalRecallSeed {
            node_id,
            score,
            provider: SEMANTIC_RECALL_PLUGIN_ID.to_string(),
            max_hops: Some(1),
        })
        .collect();

    Ok((seeds, needs_background_sync))
}

/// [`RecallSeedProvider`] implementation used by headless MCP (`stdio` & `POST /api/mcp`)
/// when `ext.semantic-recall` is enabled in `~/.keystave/plugins.json`.
pub struct SemanticSeedProvider {
    project_root: PathBuf,
    ks_home: PathBuf,
}

impl SemanticSeedProvider {
    pub fn for_project_if_enabled(project_root: &Path, ks_home: &Path) -> Option<Self> {
        let cfg = load_semantic_config(ks_home, Some(project_root));
        if !cfg.enabled {
            return None;
        }
        Some(Self {
            project_root: project_root.to_path_buf(),
            ks_home: ks_home.to_path_buf(),
        })
    }

    pub fn new(project_root: PathBuf, ks_home: PathBuf) -> Self {
        Self {
            project_root,
            ks_home,
        }
    }
}

impl RecallSeedProvider for SemanticSeedProvider {
    fn provider_id(&self) -> &str {
        SEMANTIC_RECALL_PLUGIN_ID
    }

    fn find_seeds(&self, req: &RecallRequest, branch_id: &str) -> Result<Vec<ExternalRecallSeed>> {
        let (seeds, _) = search_semantic_seeds(
            &self.project_root,
            &self.ks_home,
            req,
            branch_id,
            None,
            None,
        )?;
        Ok(seeds)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f16_round_trip_preserves_unit_vector_precision() {
        let samples = [
            -1.0f32, -0.75, -0.3333, -0.001, -0.0, 0.0, 0.001, 0.1234, 0.5, 0.8765, 1.0,
        ];
        for &x in &samples {
            let h = f32_to_f16(x);
            let back = f16_to_f32(h);
            assert!(
                (x - back).abs() < 1e-3,
                "f16 round-trip drifted for {x}: got {back}"
            );
        }
        assert!(f16_to_f32(f32_to_f16(100_000.0)).is_finite());
        assert!(f16_to_f32(f32_to_f16(f32::INFINITY)).is_finite());
    }

    #[test]
    fn url_normalization_and_loopback_security_checks() {
        assert_eq!(
            normalize_base_url(SemanticProviderKind::Ollama, "http://127.0.0.1:11434/v1").unwrap(),
            "http://127.0.0.1:11434"
        );
        assert_eq!(
            normalize_base_url(
                SemanticProviderKind::Ollama,
                "http://localhost:11434/api/embed/"
            )
            .unwrap(),
            "http://localhost:11434"
        );
        assert_eq!(
            openai_embeddings_url("https://api.openai.com/v1"),
            "https://api.openai.com/v1/embeddings"
        );
        assert_eq!(
            openai_embeddings_url("https://api.siliconflow.cn"),
            "https://api.siliconflow.cn/v1/embeddings"
        );
        assert!(normalize_base_url(
            SemanticProviderKind::OpenaiCompat,
            "http://127.0.0.1@evil.example/v1"
        )
        .is_err());
        assert!(is_loopback_http_url("http://127.0.0.1:11434"));
        assert!(is_loopback_http_url("http://localhost:8080/v1"));
        assert!(is_loopback_http_url("http://[::1]:11434"));
        assert!(!is_loopback_http_url("http://127.0.0.1.evil.com/v1"));
        assert!(check_transport_security(
            SemanticProviderKind::OpenaiCompat,
            "http://api.example.com/v1",
            true
        )
        .is_err());
        assert!(check_transport_security(
            SemanticProviderKind::OpenaiCompat,
            "http://127.0.0.1:11434/v1",
            true
        )
        .is_ok());
        assert!(check_transport_security(
            SemanticProviderKind::OpenaiCompat,
            "https://api.openai.com/v1",
            true
        )
        .is_ok());
    }
}
