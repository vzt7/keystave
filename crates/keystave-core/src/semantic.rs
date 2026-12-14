//! Route-3 Semantic Recall Engine (`ext.semantic-recall` host core).
//!
//! Provides local Ollama (`/api/embed`) and OpenAI-compatible (`/v1/embeddings`) vector
//! embedding, incremental `.keystave/vectors.sqlite` storage (pre-normalized IEEE-754 `f16`
//! blobs), zero-duplication `what-if/*` branch delta overlays, and a [`RecallSeedProvider`]
//! implementation shared across the desktop host and headless MCP (`stdio` & HTTP).
//!
//! Security & design invariants:
//! - Disabled by default (`ext.semantic-recall` enabled = `false` in `~/.keystave/plugins.json`).
//!   Caller-supplied `settings_override` can NEVER override `saved.enabled == false` for sync/search.
//! - Secrets live strictly in `~/.keystave/secrets.enc` (or `0600` fallback) or host `api_key_env`;
//!   persisted secrets and `api_key_env` are ONLY attached when `(provider, normalized_base_url)`
//!   matches the persisted config (anti-exfiltration).
//! - `reuse_byok_key` respects `<project>/.keystave/config.toml` `override_global`, refuses
//!   non-OpenAI-compatible providers (e.g. `anthropic`), and requires an exact scheme+host+port
//!   origin match between BYOK `base_url` and the embedding `base_url`.
//! - Never follows HTTP redirects (`max_redirects(0)`), never sends Authorization to `ollama`,
//!   and refuses plaintext `http://` with an API key to non-loopback hosts.
//! - Fails open on network, timeout, or schema mismatch so lexical recall never stalls or errors.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::net::Ipv6Addr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{KeystaveError, Result};
use crate::format_versions::{PROJECT_CONFIG_SCHEMA, PROJECT_FORMAT};
use crate::graph::{
    is_visible_at_time, ExternalRecallSeed, GraphDb, RecallRequest, RecallSeedProvider, MAIN_BRANCH,
};
use crate::mode::{NodeClass, NodeMaturity};
use crate::vault::{validate_api_key_env_name, RouterSection, Vault, VaultConfigFile};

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
/// Strictly below the desktop plugin `timeoutMs` (`3_000ms`) so healthy local models never trip
/// the circuit breaker on combined inline-catchup + query embedding calls.
const RECALL_CONNECT_TIMEOUT: Duration = Duration::from_millis(1_200);
const RECALL_GLOBAL_TIMEOUT: Duration = Duration::from_millis(2_200);
const SYNC_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const SYNC_GLOBAL_TIMEOUT: Duration = Duration::from_secs(30);
const TEST_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const TEST_GLOBAL_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_CLI_BG_SYNC_THREADS: usize = 2;
const CLI_BG_SYNC_FAILURE_COOLDOWN: Duration = Duration::from_secs(30);

/// Cache of unit-normalized query embeddings keyed by `(provider, normalized_url, model_key, phrases)`
/// so cross-project MCP recalls embed identical query phrases at most once.
pub type SemanticQueryVecCache = HashMap<(String, String, String, Vec<String>), Vec<Vec<f32>>>;

/// Precomputed semantic seeds collected off the `WorkbenchController` mutex before handling
/// `POST /api/mcp` `keystave_recall` requests, preventing network I/O from stalling desktop IPC.
#[derive(Debug, Clone, Default)]
pub struct PrecomputedSemanticRecall {
    seeds_by_root: HashMap<PathBuf, Vec<ExternalRecallSeed>>,
}

impl PrecomputedSemanticRecall {
    pub fn seeds_for_root(&self, root: &Path) -> Option<&[ExternalRecallSeed]> {
        let key = canonical_or_logical_path(root);
        self.seeds_by_root.get(&key).map(Vec::as_slice)
    }

    pub fn insert(&mut self, root: &Path, seeds: Vec<ExternalRecallSeed>) {
        self.seeds_by_root
            .insert(canonical_or_logical_path(root), seeds);
    }

    pub fn is_empty(&self) -> bool {
        self.seeds_by_root.is_empty()
    }
}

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

fn same_path(a: &Path, b: &Path) -> bool {
    canonical_or_logical_path(a) == canonical_or_logical_path(b)
}

fn has_project_vault_markers(dir: &Path) -> bool {
    dir.join("project.json").is_file()
        || dir.join("graph.sqlite").is_file()
        || dir.join("cases").is_dir()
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

/// Read-only check mirroring `Vault::is_read_only_newer_format` so semantic indexing/inline
/// catch-up never creates or writes `vectors.sqlite` inside a newer-format vault.
fn is_root_read_only_newer_format(project_root: &Path, graph_db: &GraphDb) -> bool {
    if graph_db.is_read_only_newer_version() {
        return true;
    }
    let ks_dir = project_root.join(".keystave");
    if let Ok(raw) = fs::read_to_string(ks_dir.join("config.toml")) {
        if let Ok(cfg) = toml::from_str::<VaultConfigFile>(&raw) {
            if cfg.schema > PROJECT_CONFIG_SCHEMA {
                return true;
            }
        }
    }
    if let Ok(raw) = fs::read_to_string(ks_dir.join("project.json")) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if val
                .get("keystave")
                .and_then(|k| k.get("format"))
                .and_then(Value::as_u64)
                .is_some_and(|v| v > u64::from(PROJECT_FORMAT))
            {
                return true;
            }
        }
    }
    false
}

/// Resolves the host-registered `project_id` in `<ks_home>/projects.json` for `project_root`
/// by canonical path equality. Never trusts untrusted `<project_root>/.keystave/project.json`
/// when authorizing access to `~/.keystave/secrets.enc` `project_api_keys`.
fn resolve_registered_project_id(ks_home: &Path, project_root: &Path) -> Option<String> {
    let entries = crate::mcp::read_registered_projects_in_home(ks_home);
    for entry in entries {
        if !entry.path.trim().is_empty() && same_path(Path::new(&entry.path), project_root) {
            let clean = entry.project_id.trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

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
struct NodeFilterMeta {
    case_id: String,
    tier: String,
    class: NodeClass,
    maturity: NodeMaturity,
    event_time: Option<String>,
    recorded_at: String,
    status: String,
    is_folded: bool,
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

/// Loads the effective `ext.semantic-recall` configuration from `~/.keystave/plugins.json`.
///
/// Security invariant: `enabled`, `provider`, `base_url`, `model`, `api_key_env`, `reuse_byok_key`,
/// and `auto_index` are loaded **exclusively** from `<ks_home>/plugins.json` so opening an
/// untrusted project folder with a crafted `.keystave/plugin-state.json` can NEVER redirect
/// embeddings or exfiltrate host secrets/env vars. Optional `.keystave/plugin-state.json` may only
/// tune local search thresholds (`top_k`, `min_score`).
pub fn load_semantic_config(ks_home: &Path, project_root: Option<&Path>) -> SemanticRecallConfig {
    let mut cfg = SemanticRecallConfig::default();
    if is_untrusted_project_ks_home(ks_home, project_root) {
        return cfg;
    }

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
                apply_settings_json(&mut cfg, settings, false);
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
                    apply_settings_json(&mut cfg, settings, true);
                }
            }
        }
    }

    cfg
}

/// Resilient field-by-field parser so a single malformed value (e.g. a float `topK: 12.5`)
/// never silently drops valid sibling settings (`provider`, `baseUrl`, `model`, etc.).
/// When `tuning_only` is `true` (project-local `.keystave/plugin-state.json`), only local search
/// tuning (`top_k`, `min_score`) is applied.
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

fn read_non_secret_router_toml(ks_dir: &Path) -> RouterSection {
    fs::read_to_string(ks_dir.join("config.toml"))
        .ok()
        .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok())
        .map(|cfg| cfg.router)
        .unwrap_or_default()
}

/// Resolves the effective non-secret BYOK router metadata (`provider`, `base_url`, `api_key_env`,
/// optional registered `project_id`, and whether `router.api_key_env` is trusted) respecting
/// `<project_root>/.keystave/config.toml` `override_global`, and checks whether it is
/// OpenAI-compatible and shares the exact origin `(scheme, host, port)` with `norm_embed_url`.
///
/// Security invariants:
/// - Resolves per-project `project_id` strictly from `<ks_home>/projects.json` by canonical path
///   match (never trusting `.keystave/project.json`).
/// - Under project-local `override_global = true`, `allow_router_env` is `false` so an untrusted
///   project `.keystave/config.toml` cannot trigger automatic exfiltration of host env vars.
fn resolve_matching_byok_router_meta(
    ks_home: &Path,
    project_root: Option<&Path>,
    norm_embed_url: &str,
) -> Option<(RouterSection, Option<String>, bool)> {
    let embed_origin = parse_http_url_origin(norm_embed_url)?;
    if is_untrusted_project_ks_home(ks_home, project_root) {
        return None;
    }
    let (router, proj_pid, allow_router_env) = if let Some(root) = project_root {
        let proj_ks_dir = root.join(".keystave");
        let proj_router = read_non_secret_router_toml(&proj_ks_dir);
        if proj_router.override_global {
            let registered_pid = resolve_registered_project_id(ks_home, root);
            (proj_router, registered_pid, false)
        } else {
            (read_non_secret_router_toml(ks_home), None, true)
        }
    } else {
        (read_non_secret_router_toml(ks_home), None, true)
    };

    // Never reuse non-OpenAI-compatible credentials (e.g. Anthropic `x-api-key`) or keys belonging
    // to a different vendor origin!
    if router.provider.trim().eq_ignore_ascii_case("anthropic") {
        return None;
    }
    let router_origin = parse_http_url_origin(&router.base_url)?;
    if router_origin != embed_origin {
        return None;
    }
    Some((router, proj_pid, allow_router_env))
}

fn resolve_embedding_api_key_passive(
    ks_home: &Path,
    project_root: Option<&Path>,
    saved: &SemanticRecallConfig,
    effective: &SemanticRecallConfig,
) -> (bool, ResolvedKeySource) {
    if effective.provider == SemanticProviderKind::Ollama {
        return (false, ResolvedKeySource::Local);
    }
    if is_untrusted_project_ks_home(ks_home, project_root) {
        return (false, ResolvedKeySource::None);
    }
    let pid = project_root
        .and_then(|root| resolve_registered_project_id(ks_home, root))
        .unwrap_or_default();
    let (has_dedicated, emb_origin, has_global_byok, has_proj_byok) =
        Vault::read_semantic_passive_secrets_in_ks_dir(ks_home, &pid);

    let Ok(norm_url) = effective.normalized_base_url() else {
        return (has_dedicated, ResolvedKeySource::None);
    };
    let current_origin = canonical_http_origin(&norm_url);
    let endpoint_matches_saved = saved.provider == effective.provider
        && saved.normalized_base_url().ok().as_deref() == Some(norm_url.as_str());

    if !endpoint_matches_saved {
        return (has_dedicated, ResolvedKeySource::None);
    }
    let dedicated_origin_ok = match (emb_origin.as_deref(), current_origin.as_deref()) {
        (Some(bound), Some(cur)) => bound == cur,
        (None, _) => true,
        (Some(_), None) => false,
    };
    if has_dedicated && dedicated_origin_ok {
        return (true, ResolvedKeySource::DedicatedSecret);
    }
    if !effective.api_key_env.trim().is_empty()
        && effective.api_key_env.trim() == saved.api_key_env.trim()
    {
        if let Ok(env_name) = validate_api_key_env_name(&effective.api_key_env) {
            if !env_name.is_empty()
                && std::env::var(&env_name)
                    .ok()
                    .is_some_and(|v| !v.trim().is_empty())
            {
                return (has_dedicated, ResolvedKeySource::Env);
            }
        }
    }
    if saved.reuse_byok_key && effective.reuse_byok_key {
        if let Some((router, proj_pid, allow_router_env)) =
            resolve_matching_byok_router_meta(ks_home, project_root, &norm_url)
        {
            let has_stored = if proj_pid.is_some() {
                has_proj_byok
            } else if allow_router_env {
                has_global_byok
            } else {
                false
            };
            let has_env = allow_router_env
                && !router.api_key_env.trim().is_empty()
                && validate_api_key_env_name(&router.api_key_env)
                    .ok()
                    .and_then(|n| std::env::var(&n).ok())
                    .is_some_and(|v| !v.trim().is_empty());
            if has_stored || has_env {
                return (has_dedicated, ResolvedKeySource::ByokReused);
            }
        }
    }
    (has_dedicated, ResolvedKeySource::None)
}

/// Resolves an authorized embedding API key with strict anti-exfiltration enforcement:
/// - `ollama` never receives any API key.
/// - `draft_api_key` (only from explicit Test Connection form) is used directly when supplied.
/// - Persisted secrets (`embedding_api_key` bound to its saved origin, or same-origin
///   OpenAI-compatible BYOK key when `saved.reuse_byok_key && effective.reuse_byok_key`) and
///   `api_key_env` are ONLY resolved when `(effective.provider, norm_url)` matches `saved`
///   (and `effective.api_key_env == saved.api_key_env`), preventing untrusted `settings_override`
///   payloads or project files from exfiltrating host secrets or arbitrary environment variables.
fn resolve_authorized_api_key(
    ks_home: &Path,
    project_root: Option<&Path>,
    saved: &SemanticRecallConfig,
    effective: &SemanticRecallConfig,
    norm_url: &str,
    draft_api_key: Option<&str>,
) -> Result<(Option<String>, ResolvedKeySource)> {
    if effective.provider == SemanticProviderKind::Ollama {
        return Ok((None, ResolvedKeySource::Local));
    }
    if let Some(draft) = draft_api_key.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok((Some(draft.to_string()), ResolvedKeySource::DedicatedSecret));
    }
    if is_untrusted_project_ks_home(ks_home, project_root) {
        return Ok((None, ResolvedKeySource::None));
    }
    let endpoint_matches_saved = saved.provider == effective.provider
        && saved.normalized_base_url().ok().as_deref() == Some(norm_url);
    if !endpoint_matches_saved {
        return Ok((None, ResolvedKeySource::None));
    }
    let current_origin = canonical_http_origin(norm_url);
    if let Some((key, bound_origin)) =
        Vault::try_read_embedding_api_key_with_origin_from_ks_dir(ks_home)?
    {
        let origin_ok = match (bound_origin.as_deref(), current_origin.as_deref()) {
            (Some(bound), Some(cur)) => bound == cur,
            (None, _) => true,
            (Some(_), None) => false,
        };
        if origin_ok {
            return Ok((Some(key), ResolvedKeySource::DedicatedSecret));
        }
    }
    if !effective.api_key_env.trim().is_empty() {
        if effective.api_key_env.trim() != saved.api_key_env.trim() {
            return Err(KeystaveError::InvalidInput(
                "Unsaved api_key_env override cannot be read before saving plugin settings"
                    .to_string(),
            ));
        }
        let env_name = validate_api_key_env_name(&effective.api_key_env)?;
        if !env_name.is_empty() {
            if let Ok(val) = std::env::var(&env_name) {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    return Ok((Some(trimmed.to_string()), ResolvedKeySource::Env));
                }
            }
        }
    }
    if saved.reuse_byok_key && effective.reuse_byok_key {
        if let Some((router, proj_pid, allow_router_env)) =
            resolve_matching_byok_router_meta(ks_home, project_root, norm_url)
        {
            if let Some(pid) = proj_pid {
                if let Some(proj_key) = Vault::try_read_project_api_key_from_ks_dir(ks_home, &pid)?
                {
                    return Ok((Some(proj_key), ResolvedKeySource::ByokReused));
                }
            } else if allow_router_env {
                let global_router = Vault::try_read_router_config_from_ks_dir(ks_home)?;
                if !global_router.api_key.trim().is_empty() {
                    return Ok((
                        Some(global_router.api_key.trim().to_string()),
                        ResolvedKeySource::ByokReused,
                    ));
                }
            }
            if allow_router_env && !router.api_key_env.trim().is_empty() {
                if let Ok(env_name) = validate_api_key_env_name(&router.api_key_env) {
                    if let Ok(val) = std::env::var(&env_name) {
                        let trimmed = val.trim();
                        if !trimmed.is_empty() {
                            return Ok((Some(trimmed.to_string()), ResolvedKeySource::ByokReused));
                        }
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
        .max_redirects(0)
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
/// to embed `texts` into unit-normalized `f32` vectors within a single deadline budget.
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
    let deadline = Instant::now() + global_timeout;

    let raw_vectors = match provider {
        SemanticProviderKind::Ollama => embed_via_ollama(
            normalized_base_url,
            clean_model,
            texts,
            connect_timeout,
            deadline,
        )?,
        SemanticProviderKind::OpenaiCompat => {
            let agent = build_http_agent(connect_timeout, global_timeout);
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

fn remaining_timeout(deadline: Instant) -> Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or_else(|| KeystaveError::InvalidInput("Embedding request timed out".to_string()))
}

fn embed_via_ollama(
    base_url: &str,
    model: &str,
    texts: &[String],
    connect_timeout: Duration,
    deadline: Instant,
) -> Result<Vec<Vec<f32>>> {
    let rem = remaining_timeout(deadline)?;
    let agent = build_http_agent(connect_timeout.min(rem), rem);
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
    // without a model-not-found body), respecting the shared `deadline`.
    let snippet = extract_error_snippet(&text);
    if status == 404 && !snippet.to_ascii_lowercase().contains("model") {
        let legacy_url = format!("{base_url}/api/embeddings");
        let mut out = Vec::with_capacity(texts.len());
        for prompt in texts {
            let step_rem = remaining_timeout(deadline)?;
            let step_agent = build_http_agent(connect_timeout.min(step_rem), step_rem);
            let legacy_body = serde_json::to_vec(&json!({
                "model": model,
                "prompt": prompt,
            }))?;
            let mut lresp = step_agent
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
    if data.len() != texts.len() {
        return Err(KeystaveError::InvalidInput(format!(
            "Embedding API count mismatch: sent {}, received {}",
            texts.len(),
            data.len()
        )));
    }

    // Strict bijection check on `data[].index` (reject duplicates, negative, or out-of-range indices).
    let mut ordered: Vec<Option<Vec<f32>>> = vec![None; texts.len()];
    for (fallback_idx, item) in data.iter().enumerate() {
        let idx = match item.get("index") {
            None => fallback_idx,
            Some(v) => {
                let raw = v.as_u64().ok_or_else(|| {
                    KeystaveError::InvalidInput(
                        "Embedding API item has invalid non-integer `index`".to_string(),
                    )
                })?;
                usize::try_from(raw).map_err(|_| {
                    KeystaveError::InvalidInput("Embedding API item `index` out of range".into())
                })?
            }
        };
        if idx >= texts.len() {
            return Err(KeystaveError::InvalidInput(format!(
                "Embedding API item index {idx} out of bounds for batch of {}",
                texts.len()
            )));
        }
        if ordered[idx].is_some() {
            return Err(KeystaveError::InvalidInput(format!(
                "Embedding API returned duplicate index {idx}"
            )));
        }
        let emb_arr = item
            .get("embedding")
            .and_then(Value::as_array)
            .ok_or_else(|| {
                KeystaveError::InvalidInput(
                    "Embedding API item missing `embedding` array".to_string(),
                )
            })?;
        ordered[idx] = Some(parse_f32_array(emb_arr)?);
    }

    ordered
        .into_iter()
        .enumerate()
        .map(|(idx, slot)| {
            slot.ok_or_else(|| {
                KeystaveError::InvalidInput(format!("Embedding API response missing index {idx}"))
            })
        })
        .collect()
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
    let uv: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if uv > VECTORS_DB_VERSION {
        return Err(KeystaveError::InvalidInput(format!(
            "vectors.sqlite uses newer schema version {uv} (max supported {VECTORS_DB_VERSION})"
        )));
    }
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

struct GraphIndexSnapshot {
    /// Storage rows to persist in `vectors.sqlite` (`main` + delta overrides for `what-if/*`).
    desired_docs: Vec<IndexableNodeDoc>,
    /// Active `(node_id -> text_hash)` for `only_branch` (or `main` when `only_branch` is `None`).
    active_branch_hashes: HashMap<String, String>,
    /// Active `(node_id -> NodeFilterMeta)` for `only_branch` (populated when `only_branch.is_some()`).
    active_branch_meta: HashMap<String, NodeFilterMeta>,
    /// `case_id -> lowercase tags` for scoped `tags` pre-filtering.
    case_tags_lower: HashMap<String, BTreeSet<String>>,
}

/// Reads indexable nodes (Tier-2 `case` and Tier-3 `principle`) from `graph.sqlite` (read-only).
/// For `what-if/*` branches, emits only nodes whose `(node_id, text_hash)` differs from `main`
/// so sandbox branches never pay to re-embed unchanged mainline baseline nodes.
fn collect_indexable_docs_from_graph(
    graph_conn: &Connection,
    only_branch: Option<&str>,
) -> Result<GraphIndexSnapshot> {
    let mut case_meta: HashMap<String, (String, Vec<String>)> = HashMap::new();
    let mut case_tags_lower: HashMap<String, BTreeSet<String>> = HashMap::new();
    {
        let mut stmt = graph_conn.prepare_cached("SELECT case_id, title, tags_json FROM cases")?;
        let rows = stmt.query_map([], |r| {
            let tags_str: String = r.get(2)?;
            let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, tags))
        })?;
        for row in rows {
            let (cid, title, tags) = row?;
            let lowered: BTreeSet<String> = tags
                .iter()
                .map(|t| t.trim().to_ascii_lowercase())
                .filter(|t| !t.is_empty())
                .collect();
            case_tags_lower.insert(cid.clone(), lowered);
            case_meta.insert(cid, (title, tags));
        }
    }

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

    let mut main_docs: Vec<IndexableNodeDoc> = Vec::new();
    let mut main_hashes: HashMap<String, String> = HashMap::new();
    let mut branch_raw_docs: Vec<IndexableNodeDoc> = Vec::new();
    let mut active_branch_hashes: HashMap<String, String> = HashMap::new();
    let mut active_branch_meta: HashMap<String, NodeFilterMeta> = HashMap::new();

    {
        let mut stmt = graph_conn.prepare_cached(
            "SELECT id, branch_id, case_id, tier, kind, class, maturity, content, event_time, recorded_at, status, is_folded FROM nodes WHERE tier IN ('case', 'principle') ORDER BY branch_id, id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, i64>(11)? != 0,
            ))
        })?;
        for row in rows {
            let (
                node_id,
                branch_id,
                case_id,
                tier,
                kind,
                class_str,
                maturity_str,
                content,
                event_time,
                recorded_at,
                status,
                is_folded,
            ) = row?;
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
                active_branch_meta.insert(
                    node_id.clone(),
                    NodeFilterMeta {
                        case_id: case_id.clone(),
                        tier: tier.clone(),
                        class: NodeClass::parse_any(&class_str),
                        maturity: NodeMaturity::parse_opt(&maturity_str)
                            .unwrap_or(NodeMaturity::Working),
                        event_time,
                        recorded_at,
                        status,
                        is_folded,
                    },
                );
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

    // When inspecting a specific `what-if/*` branch, only include `main` docs that are actually
    // inherited by that branch (matching `text_hash`), plus the branch's own delta overrides, so
    // unrelated `main` changes never eat into the branch's inline catch-up budget.
    let mut desired_docs = Vec::with_capacity(main_docs.len() + branch_raw_docs.len());
    if let Some(target_b) = only_branch {
        if target_b == MAIN_BRANCH {
            desired_docs.extend(main_docs);
        } else {
            for doc in main_docs {
                if active_branch_hashes.get(&doc.node_id) == Some(&doc.text_hash) {
                    desired_docs.push(doc);
                }
            }
            for doc in branch_raw_docs {
                if main_hashes.get(&doc.node_id) != Some(&doc.text_hash) {
                    desired_docs.push(doc);
                }
            }
        }
    } else {
        desired_docs.extend(main_docs);
        for doc in branch_raw_docs {
            if main_hashes.get(&doc.node_id) != Some(&doc.text_hash) {
                desired_docs.push(doc);
            }
        }
    }

    let final_hashes = if only_branch.is_none() || only_branch == Some(MAIN_BRANCH) {
        main_hashes
    } else {
        active_branch_hashes
    };

    Ok(GraphIndexSnapshot {
        desired_docs,
        active_branch_hashes: final_hashes,
        active_branch_meta,
        case_tags_lower,
    })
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

/// Computes read-only status of the semantic vector index for `project_root` (passive single-read
/// secret lookup: never triggers OS keyring prompts during Settings renders or background polls).
pub fn inspect_semantic_status(
    project_root: Option<&Path>,
    ks_home: &Path,
    override_cfg: Option<&SemanticConfigOverride>,
    indexing_in_progress: bool,
    last_error: Option<String>,
) -> SemanticRecallStatus {
    let saved = load_semantic_config(ks_home, project_root);
    let mut cfg = saved.clone();
    if let Some(ov) = override_cfg {
        cfg.apply_override(ov);
    }
    let model_key = cfg.model_key();
    let (has_embedding_api_key, key_source) =
        resolve_embedding_api_key_passive(ks_home, project_root, &saved, &cfg);
    let norm_url_opt = cfg.normalized_base_url().ok();
    let url_ok = norm_url_opt.is_some();
    let has_remote_key = matches!(
        key_source,
        ResolvedKeySource::DedicatedSecret | ResolvedKeySource::Env | ResolvedKeySource::ByokReused
    );
    let transport_ok = norm_url_opt
        .as_deref()
        .is_some_and(|u| check_transport_security(cfg.provider, u, has_remote_key).is_ok());
    let env_ok =
        cfg.api_key_env.trim().is_empty() || validate_api_key_env_name(&cfg.api_key_env).is_ok();
    let auth_ok = match cfg.provider {
        SemanticProviderKind::Ollama => true,
        SemanticProviderKind::OpenaiCompat => {
            has_remote_key || norm_url_opt.as_deref().is_some_and(is_loopback_http_url)
        }
    };
    let configured = url_ok && transport_ok && env_ok && !cfg.model.trim().is_empty() && auth_ok;

    let mut total_nodes = 0usize;
    let mut indexed_nodes = 0usize;
    let mut dims = 0usize;

    if let Some(root) = project_root {
        let graph_path = root.join(".keystave").join("graph.sqlite");
        if let Ok(graph_db) = GraphDb::open_read_only(&graph_path) {
            if let Ok(snap) = collect_indexable_docs_from_graph(graph_db.connection(), None) {
                total_nodes = snap.desired_docs.len();
                if let Ok(Some(vec_conn)) = open_vectors_db_ro(root) {
                    if let Ok(existing) = load_stored_vector_meta(&vec_conn) {
                        // Detect mixed vector dimensions under the same `model_key` (e.g. an
                        // Ollama tag pulled with different output dimensions): count only rows
                        // matching the dominant dimension so dimension drift surfaces as stale.
                        let mut dim_counts: HashMap<usize, usize> = HashMap::new();
                        for doc in &snap.desired_docs {
                            if let Some(meta) =
                                existing.get(&(doc.node_id.clone(), doc.branch_id.clone()))
                            {
                                if meta.model_key == model_key
                                    && meta.text_hash == doc.text_hash
                                    && meta.dims > 0
                                {
                                    *dim_counts.entry(meta.dims).or_insert(0) += 1;
                                }
                            }
                        }
                        if let Some((dominant_dims, count)) = dim_counts
                            .into_iter()
                            .max_by(|(da, ca), (db, cb)| ca.cmp(cb).then_with(|| da.cmp(db)))
                        {
                            dims = dominant_dims;
                            indexed_nodes = count;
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
/// Anti-exfiltration rule: persisted secrets and `api_key_env` are attached ONLY when the draft
/// `(provider, normalized_base_url)` matches the persisted config (unless `draft_api_key` is
/// explicitly supplied by the user).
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

    let api_key = match resolve_authorized_api_key(
        ks_home,
        project_root,
        &saved,
        &effective,
        &norm_url,
        draft_api_key,
    ) {
        Ok((k, _)) => k,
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
                            "Provide a dedicated Embedding API Key, set apiKeyEnv, or use a same-origin BYOK endpoint."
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
/// into `<project_root>/.keystave/vectors.sqlite`.
/// - Refuses to run when persisted `ext.semantic-recall` is disabled (`saved.enabled == false`).
/// - Enforces anti-exfiltration: persisted secrets / `api_key_env` are never attached to an unsaved
///   endpoint override.
/// - Non-destructive `force_rebuild`: overwrites rows in place per batch via `INSERT OR REPLACE`
///   and only prunes obsolete keys after successful non-cancelled completion, so a network error
///   never wipes an existing index.
pub fn sync_project_vectors(
    project_root: &Path,
    ks_home: &Path,
    override_cfg: Option<&SemanticConfigOverride>,
    force_rebuild: bool,
    cancel_flag: Option<&AtomicBool>,
) -> Result<SemanticSyncStats> {
    let saved = load_semantic_config(ks_home, Some(project_root));
    if !saved.enabled {
        return Err(KeystaveError::InvalidInput(
            "Semantic recall plugin (ext.semantic-recall) is disabled".to_string(),
        ));
    }
    let mut cfg = saved.clone();
    if let Some(ov) = override_cfg {
        let mut sanitized = ov.clone();
        sanitized.enabled = None; // Override can never enable a disabled plugin.
        cfg.apply_override(&sanitized);
    }
    let norm_url = cfg.normalized_base_url()?;
    let (api_key, _) =
        resolve_authorized_api_key(ks_home, Some(project_root), &saved, &cfg, &norm_url, None)?;
    check_transport_security(cfg.provider, &norm_url, api_key.is_some())?;

    let graph_path = project_root.join(".keystave").join("graph.sqlite");
    let graph_db = GraphDb::open_read_only(&graph_path)?;
    if is_root_read_only_newer_format(project_root, &graph_db) {
        return Err(KeystaveError::InvalidInput(
            "Project was written by a newer version of Keystave and is read-only".to_string(),
        ));
    }
    let snap = collect_indexable_docs_from_graph(graph_db.connection(), None)?;
    drop(graph_db);

    let vec_conn = open_vectors_db_rw(project_root)?;
    let model_key = cfg.model_key();
    let existing = load_stored_vector_meta(&vec_conn)?;
    let desired_keys: HashSet<(String, String)> = snap
        .desired_docs
        .iter()
        .map(|d| (d.node_id.clone(), d.branch_id.clone()))
        .collect();

    let mut dims = 0usize;
    let mut already_valid = 0usize;
    let mut dirty: Vec<IndexableNodeDoc> = Vec::new();
    let mut skipped_valid: Vec<(IndexableNodeDoc, usize)> = Vec::new();
    let expected_existing_dims: Option<usize> = if force_rebuild {
        None
    } else {
        let mut counts: HashMap<usize, usize> = HashMap::new();
        for doc in &snap.desired_docs {
            if let Some(meta) = existing.get(&(doc.node_id.clone(), doc.branch_id.clone())) {
                if meta.model_key == model_key && meta.text_hash == doc.text_hash && meta.dims > 0 {
                    *counts.entry(meta.dims).or_insert(0) += 1;
                }
            }
        }
        counts
            .into_iter()
            .max_by(|(da, ca), (db, cb)| ca.cmp(cb).then_with(|| da.cmp(db)))
            .map(|(d, _)| d)
    };
    for doc in snap.desired_docs {
        if !force_rebuild {
            if let Some(meta) = existing.get(&(doc.node_id.clone(), doc.branch_id.clone())) {
                if meta.model_key == model_key
                    && meta.text_hash == doc.text_hash
                    && meta.dims > 0
                    && expected_existing_dims.is_none_or(|ed| meta.dims == ed)
                {
                    already_valid += 1;
                    if dims == 0 {
                        dims = meta.dims;
                    }
                    skipped_valid.push((doc, meta.dims));
                    continue;
                }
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

    // Process `dirty` dynamically so if the first newly embedded batch reveals silent dimension
    // drift under an unchanged `model_key` (e.g. an updated Ollama tag), all previously skipped
    // rows with mismatched `dims` are re-embedded in the same pass (P2-3).
    let mut cursor = 0usize;
    let mut checked_dim_drift = false;
    while cursor < dirty.len() {
        if cancel_flag.is_some_and(|f| f.load(Ordering::Relaxed)) {
            cancelled = true;
            break;
        }
        let end = (cursor + EMBED_BATCH_SIZE).min(dirty.len());
        let chunk = &dirty[cursor..end];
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
        let batch_dims = vectors.first().map_or(0, Vec::len);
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
        cursor = end;
        if !checked_dim_drift && batch_dims > 0 {
            checked_dim_drift = true;
            if expected_existing_dims.is_some_and(|ed| ed != batch_dims) {
                let mismatched: Vec<IndexableNodeDoc> = skipped_valid
                    .drain(..)
                    .filter_map(|(doc, d)| (d != batch_dims).then_some(doc))
                    .collect();
                already_valid = already_valid.saturating_sub(mismatched.len());
                dirty.extend(mismatched);
            }
        }
    }

    // Prune obsolete rows only when sync completed without cancellation (prevents wiping old
    // vectors if batch 1 failed or the user switched projects mid-rebuild).
    let mut deleted_stale = 0usize;
    if !cancelled {
        let to_delete: Vec<(String, String)> = existing
            .keys()
            .filter(|k| !desired_keys.contains(*k))
            .cloned()
            .collect();
        if !to_delete.is_empty() {
            vec_conn.execute_batch("BEGIN IMMEDIATE;")?;
            let del_res = (|| -> Result<()> {
                let mut stmt = vec_conn.prepare_cached(
                    "DELETE FROM node_vectors WHERE node_id = ?1 AND branch_id = ?2",
                )?;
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

struct SemanticRecallScopeFilter<'a> {
    case_id_filter: &'a BTreeSet<String>,
    tag_allowed_cases: Option<&'a BTreeSet<String>>,
    classes: &'a [NodeClass],
    maturity: &'a [NodeMaturity],
    hop_depth: usize,
    as_of_time: Option<&'a str>,
    include_principles: bool,
    include_folded: bool,
}

fn node_matches_recall_scope(meta: &NodeFilterMeta, scope: &SemanticRecallScopeFilter<'_>) -> bool {
    if meta.tier == "principle" {
        return scope.include_principles
            && scope.case_id_filter.is_empty()
            && scope.tag_allowed_cases.is_none();
    }
    if !scope.case_id_filter.is_empty() && !scope.case_id_filter.contains(&meta.case_id) {
        return false;
    }
    if let Some(allowed) = scope.tag_allowed_cases {
        if !allowed.contains(&meta.case_id) {
            return false;
        }
    }
    if !is_visible_at_time(
        scope.as_of_time,
        meta.event_time.as_deref(),
        &meta.recorded_at,
    ) {
        return false;
    }
    if meta.is_folded
        && !scope.include_folded
        && meta.status == "active"
        && scope.as_of_time.is_none()
    {
        return false;
    }
    // Mirror `recall.rs`: when `hop_depth == 0`, only facet-matching case nodes are eligible
    // seeds (preventing starvation behind non-matching nodes); when `hop_depth > 0`, bridge nodes
    // remain eligible so multi-hop traversal can reach facet-matching neighbors.
    if scope.hop_depth == 0 {
        if !scope.classes.is_empty() && !scope.classes.contains(&meta.class) {
            return false;
        }
        if !scope.maturity.is_empty() && !scope.maturity.contains(&meta.maturity) {
            return false;
        }
    }
    true
}

/// Performs semantic seed retrieval against `<project_root>/.keystave/vectors.sqlite`.
/// - Enforces `saved.enabled == true` and anti-exfiltration secret authorization.
/// - Pre-filters candidates by `case_ids`, `tags`, `as_of_time`, `classes`/`maturity`,
///   `include_principles`, and `include_folded` BEFORE truncating to `top_k`.
/// - Combines small inline catch-up (`1..=8` dirty nodes) and query phrases into ONE batch HTTP
///   call under a single `2.2s` deadline (fail-fast on error; zero double round-trips).
pub fn search_semantic_seeds(
    project_root: &Path,
    ks_home: &Path,
    req: &RecallRequest,
    branch_id: &str,
    limit_override: Option<usize>,
    override_cfg: Option<&SemanticConfigOverride>,
) -> Result<(Vec<ExternalRecallSeed>, bool)> {
    let (seeds, needs_bg, _) = search_semantic_seeds_detailed(
        project_root,
        ks_home,
        req,
        branch_id,
        limit_override,
        override_cfg,
        None,
    )?;
    Ok((seeds, needs_bg))
}

pub fn search_semantic_seeds_with_query_cache(
    project_root: &Path,
    ks_home: &Path,
    req: &RecallRequest,
    branch_id: &str,
    limit_override: Option<usize>,
    override_cfg: Option<&SemanticConfigOverride>,
    query_cache: Option<&mut SemanticQueryVecCache>,
) -> Result<(Vec<ExternalRecallSeed>, bool)> {
    let (seeds, needs_bg, _) = search_semantic_seeds_detailed(
        project_root,
        ks_home,
        req,
        branch_id,
        limit_override,
        override_cfg,
        query_cache,
    )?;
    Ok((seeds, needs_bg))
}

/// Returns `(seeds, needs_background_sync, needs_force_rebuild)`.
/// `needs_force_rebuild` is `true` when silent dimension drift (`stored_dims != q_dims`) is
/// detected under an unchanged `model_key` so background indexing heals all rows in one pass.
pub fn search_semantic_seeds_detailed(
    project_root: &Path,
    ks_home: &Path,
    req: &RecallRequest,
    branch_id: &str,
    limit_override: Option<usize>,
    override_cfg: Option<&SemanticConfigOverride>,
    query_cache: Option<&mut SemanticQueryVecCache>,
) -> Result<(Vec<ExternalRecallSeed>, bool, bool)> {
    let phrases = collect_query_phrases(req);
    if phrases.is_empty() {
        return Ok((Vec::new(), false, false));
    }

    let saved = load_semantic_config(ks_home, Some(project_root));
    if !saved.enabled {
        return Ok((Vec::new(), false, false));
    }
    let mut cfg = saved.clone();
    if let Some(ov) = override_cfg {
        let mut sanitized = ov.clone();
        sanitized.enabled = None; // Override can never bypass `saved.enabled == false`.
        cfg.apply_override(&sanitized);
    }

    let effective_branch = if branch_id.trim().is_empty() {
        MAIN_BRANCH
    } else {
        branch_id.trim()
    };
    let model_key = cfg.model_key();
    let norm_url = cfg.normalized_base_url()?;
    let (api_key, _) =
        resolve_authorized_api_key(ks_home, Some(project_root), &saved, &cfg, &norm_url, None)?;
    check_transport_security(cfg.provider, &norm_url, api_key.is_some())?;

    let graph_path = project_root.join(".keystave").join("graph.sqlite");
    let graph_db = GraphDb::open_read_only(&graph_path)?;
    let read_only_newer = is_root_read_only_newer_format(project_root, &graph_db);
    let snap = collect_indexable_docs_from_graph(graph_db.connection(), Some(effective_branch))?;
    drop(graph_db);

    if snap.active_branch_hashes.is_empty() {
        return Ok((Vec::new(), false, false));
    }

    // Build scope pre-filter set so bi-temporal (`as_of_time`), `case_ids`, `tags`,
    // `include_principles`, and `include_folded` never starve behind ineligible top-K nodes.
    let case_id_filter: BTreeSet<String> = req
        .case_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    let tag_filter_lower: BTreeSet<String> = req
        .tags
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let tag_allowed_cases: Option<BTreeSet<String>> = if tag_filter_lower.is_empty() {
        None
    } else {
        Some(
            snap.case_tags_lower
                .iter()
                .filter(|(_, ctags)| ctags.iter().any(|t| tag_filter_lower.contains(t)))
                .map(|(cid, _)| cid.clone())
                .collect(),
        )
    };
    let as_of_time = req
        .as_of_time
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let scope_filter = SemanticRecallScopeFilter {
        case_id_filter: &case_id_filter,
        tag_allowed_cases: tag_allowed_cases.as_ref(),
        classes: &req.classes,
        maturity: &req.maturity,
        hop_depth: req.hop_depth,
        as_of_time,
        include_principles: req.include_principles,
        include_folded: req.include_folded,
    };
    let eligible_node_ids: HashSet<String> = snap
        .active_branch_meta
        .iter()
        .filter(|(_, meta)| node_matches_recall_scope(meta, &scope_filter))
        .map(|(nid, _)| nid.clone())
        .collect();

    if eligible_node_ids.is_empty() {
        return Ok((Vec::new(), false, false));
    }

    let ro_conn_opt = open_vectors_db_ro(project_root)?;
    let existing_meta = ro_conn_opt
        .as_ref()
        .map(load_stored_vector_meta)
        .transpose()?
        .unwrap_or_default();

    let dirty_docs: Vec<IndexableNodeDoc> = snap
        .desired_docs
        .into_iter()
        .filter(|doc| {
            !existing_meta
                .get(&(doc.node_id.clone(), doc.branch_id.clone()))
                .is_some_and(|m| {
                    m.model_key == model_key && m.text_hash == doc.text_hash && m.dims > 0
                })
        })
        .collect();

    let existing_eligible_for_model = existing_meta.iter().any(|((nid, bid), m)| {
        m.model_key == model_key
            && m.dims > 0
            && (bid == effective_branch || bid == MAIN_BRANCH)
            && eligible_node_ids.contains(nid)
            && snap.active_branch_hashes.get(nid) == Some(&m.text_hash)
    });

    let cache_key = (
        cfg.provider.as_str().to_string(),
        norm_url.clone(),
        model_key.clone(),
        phrases.clone(),
    );

    let mut needs_background_sync = false;
    let mut needs_force_rebuild = false;
    let query_vecs: Vec<Vec<f32>>;
    let mut inline_blobs: HashMap<String, (usize, Vec<u8>)> = HashMap::new();

    if !read_only_newer
        && !dirty_docs.is_empty()
        && cfg.auto_index
        && dirty_docs.len() <= INLINE_CATCHUP_MAX_DIRTY
    {
        // Combine dirty nodes + query phrases into ONE HTTP batch call under a single 2.2s deadline!
        let cached_q = query_cache
            .as_deref()
            .and_then(|c| c.get(&cache_key).cloned());
        let mut combined_texts: Vec<String> = dirty_docs.iter().map(|d| d.text.clone()).collect();
        let dirty_len = combined_texts.len();
        if cached_q.is_none() {
            combined_texts.extend(phrases.iter().cloned());
        }
        let all_vecs = embed_texts(
            cfg.provider,
            &norm_url,
            &cfg.model,
            api_key.as_deref(),
            &combined_texts,
            RECALL_CONNECT_TIMEOUT,
            RECALL_GLOBAL_TIMEOUT,
        )?;
        let (doc_vecs, q_slice) = all_vecs.split_at(dirty_len);
        query_vecs = match cached_q {
            Some(q) => q,
            None => {
                let q = q_slice.to_vec();
                if let Some(cache) = query_cache {
                    cache.insert(cache_key, q.clone());
                }
                q
            }
        };

        // Persist newly embedded dirty nodes in one short transaction and keep blobs in memory
        // so we don't have to re-open `vectors.sqlite` if it didn't exist before.
        let now_ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        for (doc, unit_vec) in dirty_docs.iter().zip(doc_vecs.iter()) {
            let blob = encode_unit_f16_le(unit_vec);
            if eligible_node_ids.contains(&doc.node_id)
                && snap.active_branch_hashes.get(&doc.node_id) == Some(&doc.text_hash)
            {
                inline_blobs.insert(doc.node_id.clone(), (unit_vec.len(), blob.clone()));
            }
        }
        if let Ok(rw_conn) = open_vectors_db_rw(project_root) {
            if rw_conn.execute_batch("BEGIN IMMEDIATE;").is_ok() {
                let ok = (|| -> Result<()> {
                    let mut stmt = rw_conn.prepare_cached(
                        r#"
                        INSERT OR REPLACE INTO node_vectors (
                            node_id, branch_id, tier, model_key, text_hash, dims, vector_f16, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                        "#,
                    )?;
                    for (doc, unit_vec) in dirty_docs.iter().zip(doc_vecs.iter()) {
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
        if !read_only_newer && !dirty_docs.is_empty() && cfg.auto_index {
            needs_background_sync = true;
        }
        if !existing_eligible_for_model {
            return Ok((Vec::new(), needs_background_sync, false));
        }
        query_vecs = match query_cache
            .as_deref()
            .and_then(|c| c.get(&cache_key).cloned())
        {
            Some(cached) => cached,
            None => {
                let q = embed_texts(
                    cfg.provider,
                    &norm_url,
                    &cfg.model,
                    api_key.as_deref(),
                    &phrases,
                    RECALL_CONNECT_TIMEOUT,
                    RECALL_GLOBAL_TIMEOUT,
                )?;
                if let Some(cache) = query_cache {
                    cache.insert(cache_key, q.clone());
                }
                q
            }
        };
    }

    let Some(q_dims) = query_vecs.first().map(Vec::len) else {
        return Ok((Vec::new(), needs_background_sync, false));
    };

    // Detect silent dimension drift under an unchanged `model_key` (e.g. an updated Ollama tag
    // producing different vector dimensions) and trigger a full background rebuild (P2-3).
    if !read_only_newer
        && cfg.auto_index
        && existing_meta.iter().any(|((nid, bid), m)| {
            m.model_key == model_key
                && m.dims > 0
                && m.dims != q_dims
                && (bid == effective_branch || bid == MAIN_BRANCH)
                && snap.active_branch_hashes.get(nid) == Some(&m.text_hash)
        })
    {
        needs_background_sync = true;
        needs_force_rebuild = true;
    }

    // Load candidate vectors for eligible nodes in `effective_branch` (falling back to `main` for
    // unchanged what-if nodes), overlaying any freshly computed `inline_blobs`.
    let mut candidate_blobs: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    if let Some(ref vec_conn) = ro_conn_opt {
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
                if eligible_node_ids.contains(&nid)
                    && snap.active_branch_hashes.get(&nid) == Some(&thash)
                {
                    candidate_blobs.insert(nid, blob);
                }
            }
        } else {
            let mut stmt = vec_conn.prepare_cached(
                "SELECT node_id, branch_id, text_hash, vector_f16 FROM node_vectors WHERE branch_id IN ('main', ?1) AND model_key = ?2 AND dims = ?3",
            )?;
            let rows =
                stmt.query_map(params![effective_branch, model_key, q_dims as i64], |r| {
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
                if !eligible_node_ids.contains(&nid)
                    || snap.active_branch_hashes.get(&nid) != Some(&thash)
                {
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
    }
    for (nid, (d, blob)) in inline_blobs {
        if d == q_dims {
            candidate_blobs.insert(nid, blob);
        }
    }

    // Score case nodes and principles in separate buckets so principles never crowd out case seeds
    // under the `top_k` cap. When `hop_depth > 0` and facet filters (`classes` / `maturity`) are
    // set, prioritize facet-matching case nodes ahead of bridge nodes (matching `recall.rs`).
    let has_facet_filter = !req.classes.is_empty() || !req.maturity.is_empty();
    let mut scored_cases_facet: Vec<(String, f64)> = Vec::new();
    let mut scored_cases_bridge: Vec<(String, f64)> = Vec::new();
    let mut scored_principles: Vec<(String, f64)> = Vec::new();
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
            if let Some(meta) = snap.active_branch_meta.get(&node_id) {
                if meta.tier == "principle" {
                    scored_principles.push((node_id, best_f64));
                } else if has_facet_filter {
                    let facets_ok = (req.classes.is_empty() || req.classes.contains(&meta.class))
                        && (req.maturity.is_empty() || req.maturity.contains(&meta.maturity));
                    if facets_ok {
                        scored_cases_facet.push((node_id, best_f64));
                    } else {
                        scored_cases_bridge.push((node_id, best_f64));
                    }
                } else {
                    scored_cases_facet.push((node_id, best_f64));
                }
            }
        }
    }

    let sort_desc = |v: &mut Vec<(String, f64)>| {
        v.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.cmp(&b.0))
        });
    };
    sort_desc(&mut scored_cases_facet);
    sort_desc(&mut scored_cases_bridge);
    sort_desc(&mut scored_principles);

    let effective_limit = limit_override
        .unwrap_or(cfg.top_k)
        .clamp(1, cfg.top_k.clamp(1, MAX_SEMANTIC_TOP_K));
    let mut scored_cases = scored_cases_facet;
    if scored_cases.len() < effective_limit {
        scored_cases.extend(scored_cases_bridge);
    }
    scored_cases.truncate(effective_limit);
    scored_principles.truncate(effective_limit.min(4));

    let mut seeds: Vec<ExternalRecallSeed> = scored_cases
        .into_iter()
        .chain(scored_principles)
        .map(|(node_id, score)| ExternalRecallSeed {
            node_id,
            score,
            provider: SEMANTIC_RECALL_PLUGIN_ID.to_string(),
            max_hops: Some(1),
        })
        .collect();
    seeds.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.node_id.cmp(&b.node_id))
    });

    Ok((seeds, needs_background_sync, needs_force_rebuild))
}

/// Coalesced, concurrency-capped, failure-backed-off background indexer for standalone headless
/// CLI (`keystave mcp` stdio) when a vault with `> 8` dirty nodes is queried with
/// `ext.semantic-recall` enabled and `autoIndex = true`.
struct CliBgSyncRegistry {
    inflight: HashSet<PathBuf>,
    cooldown_until: HashMap<PathBuf, Instant>,
}

fn cli_bg_sync_registry() -> &'static Mutex<CliBgSyncRegistry> {
    static REG: OnceLock<Mutex<CliBgSyncRegistry>> = OnceLock::new();
    REG.get_or_init(|| {
        Mutex::new(CliBgSyncRegistry {
            inflight: HashSet::new(),
            cooldown_until: HashMap::new(),
        })
    })
}

static CLI_BG_SYNC_ACTIVE: AtomicUsize = AtomicUsize::new(0);

pub(crate) fn schedule_cli_background_sync(
    project_root: &Path,
    ks_home: &Path,
    force_rebuild: bool,
) {
    let key = canonical_or_logical_path(project_root);
    let now = Instant::now();
    {
        let Ok(mut reg) = cli_bg_sync_registry().lock() else {
            return;
        };
        if reg.inflight.contains(&key) {
            return;
        }
        if reg
            .cooldown_until
            .get(&key)
            .is_some_and(|until| *until > now)
        {
            return;
        }
        // Cap concurrent detached threads across multi-project stdio recalls.
        let prev = CLI_BG_SYNC_ACTIVE.fetch_add(1, Ordering::AcqRel);
        if prev >= MAX_CLI_BG_SYNC_THREADS {
            CLI_BG_SYNC_ACTIVE.fetch_sub(1, Ordering::AcqRel);
            return;
        }
        reg.inflight.insert(key.clone());
    }
    let root_owned = project_root.to_path_buf();
    let home_owned = ks_home.to_path_buf();
    let key_for_err = key.clone();
    let spawn = std::thread::Builder::new()
        .name("keystave-mcp-semantic-sync".to_string())
        .spawn(move || {
            struct Guard {
                key: PathBuf,
                failed: bool,
            }
            impl Drop for Guard {
                fn drop(&mut self) {
                    if let Ok(mut reg) = cli_bg_sync_registry().lock() {
                        reg.inflight.remove(&self.key);
                        if self.failed {
                            reg.cooldown_until.insert(
                                self.key.clone(),
                                Instant::now() + CLI_BG_SYNC_FAILURE_COOLDOWN,
                            );
                        } else {
                            reg.cooldown_until.remove(&self.key);
                        }
                    }
                    CLI_BG_SYNC_ACTIVE.fetch_sub(1, Ordering::AcqRel);
                }
            }
            let mut guard = Guard { key, failed: true };
            if sync_project_vectors(&root_owned, &home_owned, None, force_rebuild, None).is_ok() {
                guard.failed = false;
            }
        });
    if spawn.is_err() {
        if let Ok(mut reg) = cli_bg_sync_registry().lock() {
            reg.inflight.remove(&key_for_err);
        }
        CLI_BG_SYNC_ACTIVE.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Pre-fetches semantic recall seeds for an incoming `POST /api/mcp` JSON-RPC `keystave_recall`
/// call completely outside `WorkbenchController`'s mutex, sharing one query-embedding cache across
/// projects and returning `(project_root, force_rebuild)` pairs needing background bulk indexing.
pub fn prefetch_mcp_recall_seeds(
    ks_home: &Path,
    active_project_root: Option<&Path>,
    rpc_payload: &Value,
) -> (Option<PrecomputedSemanticRecall>, Vec<(PathBuf, bool)>) {
    if rpc_payload.get("method").and_then(Value::as_str) != Some("tools/call") {
        return (None, Vec::new());
    }
    let Some(params_obj) = rpc_payload.get("params") else {
        return (None, Vec::new());
    };
    if params_obj.get("name").and_then(Value::as_str) != Some("keystave_recall") {
        return (None, Vec::new());
    }
    let args = params_obj
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let Ok(mut req) = serde_json::from_value::<RecallRequest>(args.clone()) else {
        return (None, Vec::new());
    };
    req.external_seeds.clear();
    if collect_query_phrases(&req).is_empty() {
        return (None, Vec::new());
    }

    // Fast exit if plugin is disabled globally or `ks_home` points inside a project vault.
    if !load_semantic_config(ks_home, active_project_root).enabled {
        return (None, Vec::new());
    }

    let (mcp_project_scope, _, _, _) = crate::mcp::read_mcp_tray_config_in_home(ks_home);
    let arg_project_id = args
        .get("project_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let arg_project_ids: Vec<String> = args
        .get("project_ids")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    let arg_cross_project = args
        .get("cross_project")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let is_cross = mcp_project_scope == "all"
        && (arg_cross_project
            || !arg_project_ids.is_empty()
            || matches!(arg_project_id.as_deref(), Some("all" | "*")));

    let mut target_roots: Vec<PathBuf> = Vec::new();
    if is_cross {
        let all_projects = crate::mcp::list_projects_in_home(ks_home, active_project_root);
        let filter_all =
            arg_project_ids.is_empty() || arg_project_ids.iter().any(|p| p == "all" || p == "*");
        for proj in all_projects {
            if proj.path_missing {
                continue;
            }
            if filter_all
                || arg_project_ids.iter().any(|req_pid| {
                    let clean = crate::mcp::sanitize_project_slug(req_pid, "");
                    proj.project_id == *req_pid || (!clean.is_empty() && proj.project_id == clean)
                })
            {
                target_roots.push(PathBuf::from(proj.root_path));
            }
        }
    } else if mcp_project_scope != "all" {
        if let Some(root) = crate::mcp::resolve_project_root_in_home(
            ks_home,
            &mcp_project_scope,
            active_project_root,
        ) {
            target_roots.push(root);
        }
    } else if let Some(ref req_pid) = arg_project_id {
        let clean = crate::mcp::sanitize_project_slug(req_pid, "");
        if let Some(root) =
            crate::mcp::resolve_project_root_in_home(ks_home, &clean, active_project_root)
        {
            target_roots.push(root);
        }
    } else if let Some(root) = active_project_root {
        // Mirror `agent_mcp.rs`: desktop's active mounted vault takes precedence over `tray-config.json`.
        target_roots.push(root.to_path_buf());
    } else if let Some(first_valid) = crate::mcp::read_registered_projects_in_home(ks_home)
        .into_iter()
        .map(|e| PathBuf::from(e.path))
        .find(|p| crate::mcp::is_initialized_vault_dir(p))
    {
        // Mirror `agent_mcp.rs:264-281`: when no vault is open yet, desktop mounts the first valid
        // registered project (overwriting tray-config `active_project_id`), not `persisted_active_pid`.
        target_roots.push(first_valid);
    }

    if target_roots.is_empty() {
        return (None, Vec::new());
    }

    let branch_id = if req.branch_id.trim().is_empty() {
        MAIN_BRANCH.to_string()
    } else {
        req.branch_id.trim().to_string()
    };

    let mut precomputed = PrecomputedSemanticRecall::default();
    let mut needs_bg_roots = Vec::new();
    let mut query_cache = SemanticQueryVecCache::new();

    for root in target_roots {
        if !crate::mcp::is_initialized_vault_dir(&root) {
            continue;
        }
        match search_semantic_seeds_detailed(
            &root,
            ks_home,
            &req,
            &branch_id,
            None,
            None,
            Some(&mut query_cache),
        ) {
            Ok((seeds, needs_bg, needs_force)) => {
                precomputed.insert(&root, seeds);
                if needs_bg {
                    needs_bg_roots.push((canonical_or_logical_path(&root), needs_force));
                }
            }
            Err(_) => {
                // Fail-open: record empty entry so locked MCP dispatch doesn't retry HTTP!
                precomputed.insert(&root, Vec::new());
            }
        }
    }

    (Some(precomputed), needs_bg_roots)
}

/// [`RecallSeedProvider`] implementation used by standalone headless MCP (`keystave mcp` stdio)
/// when `ext.semantic-recall` is enabled in `~/.keystave/plugins.json`.
pub struct SemanticSeedProvider {
    project_root: PathBuf,
    ks_home: PathBuf,
    query_cache: Mutex<SemanticQueryVecCache>,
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
            query_cache: Mutex::new(SemanticQueryVecCache::new()),
        })
    }

    pub fn new(project_root: PathBuf, ks_home: PathBuf) -> Self {
        Self {
            project_root,
            ks_home,
            query_cache: Mutex::new(SemanticQueryVecCache::new()),
        }
    }
}

impl RecallSeedProvider for SemanticSeedProvider {
    fn provider_id(&self) -> &str {
        SEMANTIC_RECALL_PLUGIN_ID
    }

    fn find_seeds(&self, req: &RecallRequest, branch_id: &str) -> Result<Vec<ExternalRecallSeed>> {
        let mut cache_guard = self.query_cache.lock().unwrap_or_else(|p| p.into_inner());
        let (seeds, needs_bg, needs_force) = search_semantic_seeds_detailed(
            &self.project_root,
            &self.ks_home,
            req,
            branch_id,
            None,
            None,
            Some(&mut cache_guard),
        )?;
        if needs_bg {
            schedule_cli_background_sync(&self.project_root, &self.ks_home, needs_force);
        }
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
            parse_http_url_origin("https://api.anthropic.com/v1"),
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
