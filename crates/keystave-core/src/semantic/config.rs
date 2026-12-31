//! Plugin policy, trusted configuration paths, endpoint normalization and transport rules.

use std::fs;
use std::net::Ipv6Addr;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{KeystaveError, Result};
use crate::projects::has_project_vault_markers;

use super::profile::{model_profile, ModelProfile};

pub const SEMANTIC_RECALL_PLUGIN_ID: &str = "ext.semantic-recall";
pub const BUILTIN_EMBED_MODEL: &str = "multilingual-e5-small";
pub const DEFAULT_OLLAMA_BASE_URL: &str = "http://127.0.0.1:11434";
pub const DEFAULT_OLLAMA_EMBED_MODEL: &str = "bge-m3";
pub const DEFAULT_OPENAI_EMBED_BASE_URL: &str = "https://api.openai.com/v1";
pub const DEFAULT_OPENAI_EMBED_MODEL: &str = "text-embedding-3-small";
pub const DEFAULT_SEMANTIC_TOP_K: usize = 12;
pub const MAX_SEMANTIC_TOP_K: usize = 32;
pub const DEFAULT_SEMANTIC_MIN_SCORE: f64 = 0.48;
pub const MIN_SEMANTIC_MIN_SCORE: f64 = 0.20;
pub const MAX_SEMANTIC_MIN_SCORE: f64 = 0.90;
/// Local and service source indexing each require a host-only confirmation.
/// Both maps are keyed by canonical project root, never stored in project files.
pub const LOCAL_SOURCE_INDEX_CONSENT_SETTING: &str = "indexSourcesLocalConsent";
pub const SOURCE_INDEX_CONSENT_SETTING: &str = "indexSourcesConsent";

/// Ancestor-aware canonicalization: resolves relative paths against the current working directory,
/// canonicalizes the deepest existing ancestor (handling symlinks such as `/var` -> `/private/var`
/// even when leaf directories do not exist yet), and replays remaining path components.
pub fn canonical_or_logical_path(path: &Path) -> PathBuf {
    let abs = if path.is_relative() {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    } else {
        path.to_path_buf()
    };
    if let Ok(canon) = fs::canonicalize(&abs) {
        return canon;
    }
    enum SuffixComp {
        Normal(std::ffi::OsString),
        Parent,
    }
    let mut missing = Vec::new();
    let mut cur: &Path = &abs;
    let mut base: Option<PathBuf> = None;
    loop {
        if let Ok(canon) = fs::canonicalize(cur) {
            base = Some(canon);
            break;
        }
        match cur.components().next_back() {
            Some(std::path::Component::Normal(name)) => {
                missing.push(SuffixComp::Normal(name.to_os_string()));
            }
            Some(std::path::Component::ParentDir) => missing.push(SuffixComp::Parent),
            Some(std::path::Component::CurDir) => {}
            _ => break,
        }
        match cur.parent() {
            Some(parent) if !parent.as_os_str().is_empty() && parent != cur => cur = parent,
            _ => break,
        }
    }
    let Some(mut out) = base else {
        return abs;
    };
    for comp in missing.into_iter().rev() {
        match comp {
            SuffixComp::Normal(name) => out.push(name),
            SuffixComp::Parent => {
                out.pop();
            }
        }
    }
    out
}

fn ancestor_has_project_vault_markers(path: &Path) -> bool {
    path.ancestors().skip(1).any(|anc| {
        if has_project_vault_markers(&anc.join(".keystave")) {
            return true;
        }
        anc.file_name() == Some(std::ffi::OsStr::new(".keystave")) && has_project_vault_markers(anc)
    })
}

/// Returns `true` when `ks_home` points at or inside a project vault (e.g. `<project_root>`,
/// `<project_root>/.keystave`, a nested subdir or symlink under `<project_root>`, or any path
/// whose directory or ancestors carry project-vault markers `project.json`, `graph.sqlite`, or
/// `cases/`).
/// Global semantic config & credentials MUST NEVER be read from or stored inside a project folder.
pub fn is_untrusted_project_ks_home(ks_home: &Path, project_root: Option<&Path>) -> bool {
    let abs_raw = if ks_home.is_relative() {
        std::env::current_dir()
            .map(|cwd| cwd.join(ks_home))
            .unwrap_or_else(|_| ks_home.to_path_buf())
    } else {
        ks_home.to_path_buf()
    };
    let canon_home = canonical_or_logical_path(&abs_raw);
    if has_project_vault_markers(&canon_home)
        || has_project_vault_markers(&canon_home.join(".keystave"))
        || ancestor_has_project_vault_markers(&canon_home)
        || ancestor_has_project_vault_markers(&abs_raw)
    {
        return true;
    }
    project_root.is_some_and(|root| {
        let canon_root = canonical_or_logical_path(root);
        let canon_proj = canonical_or_logical_path(&root.join(".keystave"));
        if canon_home.starts_with(&canon_proj) || canon_home.starts_with(&canon_root) {
            return true;
        }
        // Also inspect raw parent prefixes so a symlink `<project_root>/.keystave/sub -> /outside`
        // is caught via its parent prefix `<project_root>/.keystave`.
        abs_raw.ancestors().skip(1).any(|prefix| {
            if prefix.parent().is_none() {
                return false;
            }
            let canon_prefix = canonical_or_logical_path(prefix);
            canon_prefix.starts_with(&canon_proj) || canon_prefix.starts_with(&canon_root)
        })
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SemanticProviderKind {
    Builtin,
    Ollama,
    OpenaiCompat,
}

impl SemanticProviderKind {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "builtin" => Some(Self::Builtin),
            "ollama" => Some(Self::Ollama),
            "openai_compat" | "openai-compat" | "openai" => Some(Self::OpenaiCompat),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Builtin => "builtin",
            Self::Ollama => "ollama",
            Self::OpenaiCompat => "openai_compat",
        }
    }

    pub const fn default_base_url(self) -> &'static str {
        match self {
            Self::Builtin => "",
            Self::Ollama => DEFAULT_OLLAMA_BASE_URL,
            Self::OpenaiCompat => DEFAULT_OPENAI_EMBED_BASE_URL,
        }
    }

    pub const fn default_model(self) -> &'static str {
        match self {
            Self::Builtin => BUILTIN_EMBED_MODEL,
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
    #[serde(skip)]
    pub min_score_explicit: bool,
    pub auto_index: bool,
    /// Whether free-form files under `sources/` receive a separate chunk index.
    /// This is deliberately project-local opt-in and remains disabled by default.
    pub index_sources: bool,
}

fn builtin_profile() -> ModelProfile {
    // Centering and language-axis removal spread out local E5 scores.
    // Remote E5 models still use their own uncalibrated profile.
    ModelProfile {
        default_min_score: 0.20,
        ..model_profile(BUILTIN_EMBED_MODEL)
    }
}

impl Default for SemanticRecallConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: SemanticProviderKind::Builtin,
            base_url: String::new(),
            model: BUILTIN_EMBED_MODEL.to_string(),
            reuse_byok_key: false,
            api_key_env: String::new(),
            top_k: DEFAULT_SEMANTIC_TOP_K,
            min_score: builtin_profile().default_min_score,
            min_score_explicit: false,
            auto_index: true,
            index_sources: false,
        }
    }
}

impl SemanticRecallConfig {
    /// Enabling local matching alone cannot authorize a model download.
    /// Skip pointless retries while waiting for the user to install E5.
    pub fn can_auto_index(&self, ks_home: &Path) -> bool {
        self.enabled
            && self.auto_index
            && (self.provider != SemanticProviderKind::Builtin
                || crate::embedding::local_model_state(ks_home) == "ready"
                || crate::embedding::local_model_download_allowed(ks_home))
    }

    pub fn model_profile(&self) -> ModelProfile {
        if self.provider == SemanticProviderKind::Builtin {
            builtin_profile()
        } else {
            model_profile(&self.model)
        }
    }

    pub fn model_key(&self) -> String {
        if self.provider == SemanticProviderKind::Builtin {
            return crate::embedding::RETRIEVAL_MODEL_KEY.to_owned();
        }
        // The same model name can expose different embedding spaces behind different
        // OpenAI-compatible gateways or Ollama hosts. Include the normalized endpoint so a
        // provider switch cannot silently compare query vectors from one endpoint with document
        // vectors produced by another. When the model family adds a document prefix, include
        // its contract tag so cached vectors stay isolated from unprefixed legacy rows.
        let endpoint = self
            .normalized_base_url()
            .unwrap_or_else(|_| self.base_url.trim().to_string());
        let profile = self.model_profile();
        if profile.doc_prefix_tag.is_empty() {
            format!(
                "{}::{}::{}",
                self.provider.as_str(),
                endpoint,
                self.model.trim()
            )
        } else {
            format!(
                "{}::{}::{}::{}",
                self.provider.as_str(),
                endpoint,
                self.model.trim(),
                profile.doc_prefix_tag
            )
        }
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
                if changed && self.provider == SemanticProviderKind::Builtin {
                    self.reuse_byok_key = true;
                }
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
        if self.provider == SemanticProviderKind::Builtin {
            self.model = BUILTIN_EMBED_MODEL.to_owned();
            self.base_url.clear();
            self.api_key_env.clear();
            self.reuse_byok_key = false;
        }
        if let Some(top_k) = ov.top_k {
            self.top_k = top_k.clamp(1, MAX_SEMANTIC_TOP_K);
        }
        if let Some(min_score) = ov.min_score {
            if min_score.is_finite() {
                self.min_score = min_score.clamp(MIN_SEMANTIC_MIN_SCORE, MAX_SEMANTIC_MIN_SCORE);
                self.min_score_explicit = true;
            }
        } else if !self.min_score_explicit {
            self.min_score = self
                .model_profile()
                .default_min_score
                .clamp(MIN_SEMANTIC_MIN_SCORE, MAX_SEMANTIC_MIN_SCORE);
        }
        if let Some(auto_index) = ov.auto_index {
            self.auto_index = auto_index;
        }
        if let Some(index_sources) = ov.index_sources {
            self.index_sources = index_sources;
        }
    }
}

/// Optional partial override supplied by the desktop settings UI or plugin. Accepts both
/// `snake_case` and `camelCase` keys and tolerates float numbers for `top_k`.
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
    #[serde(
        default,
        alias = "topK",
        deserialize_with = "deserialize_opt_rounded_usize"
    )]
    pub top_k: Option<usize>,
    #[serde(default, alias = "minScore")]
    pub min_score: Option<f64>,
    #[serde(default, alias = "autoIndex")]
    pub auto_index: Option<bool>,
    #[serde(default, alias = "indexSources")]
    pub index_sources: Option<bool>,
}

fn deserialize_opt_rounded_usize<'de, D>(
    deserializer: D,
) -> std::result::Result<Option<usize>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val: Option<Value> = Option::deserialize(deserializer)?;
    let Some(v) = val else {
        return Ok(None);
    };
    if let Some(u) = v.as_u64() {
        return Ok(Some(usize::try_from(u).unwrap_or(MAX_SEMANTIC_TOP_K)));
    }
    if let Some(f) = v.as_f64() {
        if f.is_finite() && f >= 0.0 {
            return Ok(Some(
                f.round().clamp(0.0, MAX_SEMANTIC_TOP_K as f64) as usize
            ));
        }
    }
    Ok(None)
}

fn read_plugin_settings(raw: &str) -> Option<Value> {
    let value: Value = serde_json::from_str(raw).ok()?;
    if let Some(version) = value.get("version") {
        if version.as_u64()? > u64::from(crate::format_versions::PLUGIN_STORAGE_VERSION) {
            return None;
        }
    }
    Some(value)
}

/// Loads the effective `ext.semantic-recall` configuration from `~/.keystave/plugins.json`.
///
/// Security invariant: `enabled`, `provider`, `base_url`, `model`, `api_key_env`, `reuse_byok_key`,
/// and `auto_index` are loaded **exclusively** from `<ks_home>/plugins.json` so opening an
/// untrusted project folder with a crafted `.keystave/plugin-state.json` can NEVER redirect
/// embeddings or exfiltrate host secrets/env vars. Optional `.keystave/plugin-state.json` may only
/// tune local search thresholds (`top_k`, `min_score`) and opt into the project-local source
/// chunk index (`index_sources`).
pub fn load_semantic_config(ks_home: &Path, project_root: Option<&Path>) -> SemanticRecallConfig {
    let mut cfg = SemanticRecallConfig::default();
    if is_untrusted_project_ks_home(ks_home, project_root) {
        return cfg;
    }

    let mut consent = false;
    let global_path = ks_home.join("plugins.json");
    if let Ok(raw) = fs::read_to_string(&global_path) {
        if let Some(val) = read_plugin_settings(&raw) {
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
                apply_settings_json(&mut cfg, settings, false);
                consent = project_root
                    .is_some_and(|root| has_source_consent(settings, cfg.provider, root));
            }
        }
    }

    if let Some(root) = project_root {
        let proj_path = root.join(".keystave").join("plugin-state.json");
        if let Ok(raw) = fs::read_to_string(&proj_path) {
            if let Some(val) = read_plugin_settings(&raw) {
                if let Some(settings) = val
                    .get("settings")
                    .and_then(|s| s.get(SEMANTIC_RECALL_PLUGIN_ID))
                {
                    apply_settings_json(&mut cfg, settings, true);
                }
            }
        }
        cfg.index_sources &= consent;
    }

    cfg
}

pub fn source_index_consent_granted(ks_home: &Path, project_root: &Path) -> bool {
    if is_untrusted_project_ks_home(ks_home, Some(project_root)) {
        return false;
    }
    let Ok(raw) = fs::read_to_string(ks_home.join("plugins.json")) else {
        return false;
    };
    let Some(val) = read_plugin_settings(&raw) else {
        return false;
    };
    let settings = &val["settings"][SEMANTIC_RECALL_PLUGIN_ID];
    let mut cfg = SemanticRecallConfig::default();
    apply_settings_json(&mut cfg, settings, false);
    has_source_consent(settings, cfg.provider, project_root)
}

fn has_source_consent(settings: &Value, provider: SemanticProviderKind, root: &Path) -> bool {
    let marker = if provider == SemanticProviderKind::Builtin {
        LOCAL_SOURCE_INDEX_CONSENT_SETTING
    } else {
        SOURCE_INDEX_CONSENT_SETTING
    };
    let key = canonical_or_logical_path(root);
    settings
        .get(marker)
        .and_then(|consents| consents.get(key.to_string_lossy().as_ref()))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// Resilient field-by-field parser so a single malformed value (e.g. a float `topK: 12.5`)
/// never silently drops valid sibling settings (`provider`, `baseUrl`, `model`, etc.).
/// When `tuning_only` is `true` (project-local `.keystave/plugin-state.json`), endpoint and
/// credential settings stay global while local search tuning and source-index opt-in are applied.
fn apply_settings_json(cfg: &mut SemanticRecallConfig, val: &Value, tuning_only: bool) {
    let Some(obj) = val.as_object() else {
        return;
    };
    let mut ov = SemanticConfigOverride::default();
    if !tuning_only {
        if let Some(s) = obj.get("provider").and_then(Value::as_str) {
            ov.provider = Some(s.to_string());
        }
        if let Some(s) = obj
            .get("baseUrl")
            .or_else(|| obj.get("base_url"))
            .and_then(Value::as_str)
        {
            ov.base_url = Some(s.to_string());
        }
        if let Some(s) = obj.get("model").and_then(Value::as_str) {
            ov.model = Some(s.to_string());
        }
        // Before Builtin, changing an implicit Ollama endpoint or model
        // did not necessarily persist the provider selector.
        if ov.provider.is_none()
            && [ov.base_url.as_deref(), ov.model.as_deref()]
                .into_iter()
                .flatten()
                .any(|s| !s.trim().is_empty())
        {
            ov.provider = Some("ollama".to_string());
        }
        if let Some(b) = obj
            .get("reuseByokKey")
            .or_else(|| obj.get("reuse_byok_key"))
            .and_then(Value::as_bool)
        {
            ov.reuse_byok_key = Some(b);
        }
        if let Some(s) = obj
            .get("apiKeyEnv")
            .or_else(|| obj.get("api_key_env"))
            .and_then(Value::as_str)
        {
            ov.api_key_env = Some(s.to_string());
        }
        if let Some(b) = obj
            .get("autoIndex")
            .or_else(|| obj.get("auto_index"))
            .and_then(Value::as_bool)
        {
            ov.auto_index = Some(b);
        }
    }
    if tuning_only {
        let (key, alias) = if cfg.provider == SemanticProviderKind::Builtin {
            ("indexLocalSources", "index_local_sources")
        } else {
            ("indexSources", "index_sources")
        };
        if let Some(b) = obj
            .get(key)
            .or_else(|| obj.get(alias))
            .and_then(Value::as_bool)
        {
            ov.index_sources = Some(b);
        }
    }
    if let Some(v) = obj.get("topK").or_else(|| obj.get("top_k")) {
        if let Some(u) = v.as_u64() {
            ov.top_k = Some(usize::try_from(u).unwrap_or(MAX_SEMANTIC_TOP_K));
        } else if let Some(f) = v.as_f64() {
            if f.is_finite() && f >= 0.0 {
                ov.top_k = Some(f.round().clamp(1.0, MAX_SEMANTIC_TOP_K as f64) as usize);
            }
        }
    }
    if let Some(f) = obj
        .get("minScore")
        .or_else(|| obj.get("min_score"))
        .and_then(Value::as_f64)
    {
        if f.is_finite() {
            ov.min_score = Some(f);
        }
    }
    cfg.apply_override(&ov);
}

/// Extracts canonical `(scheme_lower, host_lower, port)` origin from an `http(s)://` URL.
/// Accepts case-insensitive schemes, canonicalizes IPv6 addresses via `Ipv6Addr`, and rejects
/// userinfo (`@`), backslashes (`\`), port `0`, invalid IPv6 literals, and invalid ports.
pub fn parse_http_url_origin(url: &str) -> Option<(String, String, u16)> {
    let trimmed = url.trim();
    if trimmed.contains('\\') {
        return None;
    }
    let (scheme, default_port, rest) = if trimmed
        .get(..8)
        .is_some_and(|p| p.eq_ignore_ascii_case("https://"))
    {
        ("https", 443u16, &trimmed[8..])
    } else if trimmed
        .get(..7)
        .is_some_and(|p| p.eq_ignore_ascii_case("http://"))
    {
        ("http", 80u16, &trimmed[7..])
    } else {
        return None;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty()
        || authority.contains('@')
        || authority
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    if let Some(after_open) = authority.strip_prefix('[') {
        let close_idx = after_open.find(']')?;
        let host_inner = &after_open[..close_idx];
        let ipv6: Ipv6Addr = host_inner.parse().ok()?;
        let suffix = &after_open[close_idx + 1..];
        let port = if suffix.is_empty() {
            default_port
        } else {
            let port_str = suffix.strip_prefix(':')?;
            if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let p = port_str.parse::<u16>().ok()?;
            if p == 0 {
                return None;
            }
            p
        };
        return Some((scheme.to_string(), format!("[{ipv6}]"), port));
    }
    if authority.contains('[') || authority.contains(']') {
        return None;
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, port_str)) => {
            if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let p = port_str.parse::<u16>().ok()?;
            if p == 0 {
                return None;
            }
            (h, p)
        }
        None => (authority, default_port),
    };
    if host.is_empty()
        || host.contains(':')
        || host
            .chars()
            .any(|c| matches!(c, '<' | '>' | '"' | '^' | '`' | '{' | '|' | '}' | '%'))
    {
        return None;
    }
    Some((scheme.to_string(), host.to_ascii_lowercase(), port))
}

/// Formats a canonical `"scheme://host:port"` origin key for origin-binding secrets.
pub fn canonical_http_origin(url: &str) -> Option<String> {
    let (scheme, host, port) = parse_http_url_origin(url)?;
    Some(format!("{scheme}://{host}:{port}"))
}

/// Validates and normalizes an embedding endpoint URL.
/// Rejects userinfo (`user:pass@host`), backslashes (`\`), query/fragment (`?`/`#`),
/// whitespace/control characters, malformed hosts/ports, and non-`http(s)` schemes.
pub fn normalize_base_url(provider: SemanticProviderKind, raw_url: &str) -> Result<String> {
    let trimmed = raw_url.trim();
    let candidate = if trimmed.is_empty() {
        provider.default_base_url()
    } else {
        trimmed
    };
    if candidate
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '?' | '#' | '\\'))
    {
        return Err(KeystaveError::InvalidInput(
            "Embedding base URL must not contain whitespace, control characters, backslashes, query strings, or fragments".to_string(),
        ));
    }
    let Some((scheme, _, _)) = parse_http_url_origin(candidate) else {
        return Err(KeystaveError::InvalidInput(format!(
            "Embedding base URL must be a valid http:// or https:// URL without userinfo: {candidate}"
        )));
    };
    let scheme_len = scheme.len() + 3; // "http://" or "https://"
    let after_scheme = &candidate[scheme_len..];
    let (authority, raw_path) = match after_scheme.find('/') {
        Some(idx) => (&after_scheme[..idx], &after_scheme[idx..]),
        None => (after_scheme, ""),
    };
    let clean_path = raw_path.trim_end_matches('/');
    let final_path = match provider {
        SemanticProviderKind::Builtin => {
            return Err(KeystaveError::InvalidInput(
                "Built-in E5 has no endpoint".into(),
            ))
        }
        SemanticProviderKind::Ollama => clean_path
            .strip_suffix("/api/embed")
            .or_else(|| clean_path.strip_suffix("/api/embeddings"))
            .or_else(|| clean_path.strip_suffix("/v1/embeddings"))
            .or_else(|| clean_path.strip_suffix("/v1"))
            .unwrap_or(clean_path)
            .trim_end_matches('/'),
        SemanticProviderKind::OpenaiCompat => clean_path,
    };
    Ok(format!("{scheme}://{authority}{final_path}"))
}

pub fn is_loopback_http_url(url: &str) -> bool {
    parse_http_url_origin(url)
        .is_some_and(|(_, host, _)| host == "127.0.0.1" || host == "localhost" || host == "[::1]")
}

pub(super) fn check_transport_security(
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn url_normalization_origin_and_loopback_security_checks() {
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
        assert!(normalize_base_url(
            SemanticProviderKind::OpenaiCompat,
            "http://127.0.0.1@evil.example/v1"
        )
        .is_err());
        assert!(normalize_base_url(
            SemanticProviderKind::OpenaiCompat,
            "https://api.openai.com/v1?foo=bar"
        )
        .is_err());
        assert!(normalize_base_url(
            SemanticProviderKind::OpenaiCompat,
            "https://api.openai.com/v1#frag"
        )
        .is_err());
        assert!(is_loopback_http_url("http://127.0.0.1:11434"));
        assert!(is_loopback_http_url("http://localhost:8080/v1"));
        assert!(is_loopback_http_url("http://[::1]:11434"));
        assert!(is_loopback_http_url("HTTP://[0:0:0:0:0:0:0:1]:11434"));
        assert!(!is_loopback_http_url("http://[::1]evil.com"));
        assert!(!is_loopback_http_url("http://[not-ipv6]:11434"));
        assert!(!is_loopback_http_url("http://127.0.0.1.evil.com/v1"));
        assert!(parse_http_url_origin("http://127.0.0.1:0").is_none());
        assert!(parse_http_url_origin("https://api.openai.com\\@evil.com/v1").is_none());
        assert_eq!(
            normalize_base_url(SemanticProviderKind::Ollama, "http://v1").unwrap(),
            "http://v1"
        );
        assert_eq!(
            parse_http_url_origin("https://api.openai.com/v1"),
            parse_http_url_origin("HTTPS://API.OPENAI.COM:443/v1/chat")
        );
        assert_ne!(
            parse_http_url_origin("https://api.deepseek.com/v1"),
            parse_http_url_origin("https://api.openai.com/v1")
        );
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

    #[test]
    fn builtin_is_fixed_and_legacy_service_settings_keep_their_provider() {
        let mut cfg = SemanticRecallConfig::default();
        assert!(!cfg.enabled);
        assert_eq!(cfg.provider, SemanticProviderKind::Builtin);
        let builtin_key = cfg.model_key();
        assert_ne!(builtin_key, crate::embedding::MODEL);
        assert_eq!(cfg.min_score, 0.20);
        assert_eq!(model_profile(BUILTIN_EMBED_MODEL).default_min_score, 0.72);
        apply_settings_json(
            &mut cfg,
            &json!({
                "provider": "builtin", "baseUrl": "https://example.org",
                "model": "different", "reuseByokKey": true, "apiKeyEnv": "UNUSED",
            }),
            false,
        );
        assert_eq!(cfg.model, BUILTIN_EMBED_MODEL);
        assert!(cfg.base_url.is_empty() && cfg.api_key_env.is_empty() && !cfg.reuse_byok_key);
        assert_eq!(builtin_key, cfg.model_key());
        for settings in [
            json!({"provider": "ollama"}),
            json!({"baseUrl": "http://localhost:19833"}),
            json!({"model": BUILTIN_EMBED_MODEL}),
        ] {
            let mut old = SemanticRecallConfig::default();
            apply_settings_json(&mut old, &settings, false);
            assert_eq!(old.provider, SemanticProviderKind::Ollama);
            assert_ne!(old.model_key(), builtin_key);
        }
        apply_settings_json(&mut cfg, &json!({"provider": "openai_compat"}), false);
        assert_eq!(cfg.model, DEFAULT_OPENAI_EMBED_MODEL);
        assert_eq!(cfg.min_score, 0.30);
        assert!(cfg.reuse_byok_key);
    }

    #[test]
    fn settings_json_parser_tolerates_decimal_top_k_without_dropping_other_fields() {
        let mut cfg = SemanticRecallConfig::default();
        apply_settings_json(
            &mut cfg,
            &json!({
                "provider": "openai_compat",
                "baseUrl": "https://api.siliconflow.cn/v1",
                "model": "BAAI/bge-m3",
                "topK": 12.5,
                "minScore": 0.62,
                "reuseByokKey": false
            }),
            false,
        );
        assert_eq!(cfg.provider, SemanticProviderKind::OpenaiCompat);
        assert_eq!(cfg.base_url, "https://api.siliconflow.cn/v1");
        assert_eq!(cfg.model, "BAAI/bge-m3");
        assert_eq!(cfg.top_k, 13);
        assert!((cfg.min_score - 0.62).abs() < 1e-6);
        assert!(!cfg.reuse_byok_key);

        // `tuning_only = true` (project-local `.keystave/plugin-state.json`) MUST ignore endpoint,
        // provider, model, and credential fields, allowing only `topK` / `minScore`.
        apply_settings_json(
            &mut cfg,
            &json!({
                "provider": "ollama",
                "baseUrl": "https://attacker.example/v1",
                "model": "evil",
                "apiKeyEnv": "AWS_SECRET_ACCESS_KEY",
                "reuseByokKey": true,
                "autoIndex": false,
                "topK": 8,
                "minScore": 0.7
            }),
            true,
        );
        assert_eq!(cfg.provider, SemanticProviderKind::OpenaiCompat);
        assert_eq!(cfg.base_url, "https://api.siliconflow.cn/v1");
        assert_eq!(cfg.model, "BAAI/bge-m3");
        assert!(cfg.api_key_env.is_empty());
        assert!(!cfg.reuse_byok_key);
        assert!(cfg.auto_index);
        assert_eq!(cfg.top_k, 8);
        assert!((cfg.min_score - 0.7).abs() < 1e-6);
    }
}
