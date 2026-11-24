use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::ast::{
    normalize_node_id, parse_case_markdown, parse_principles_markdown,
    weave_invalidation_into_case_markdown, weave_revalidation_into_case_markdown,
    weave_upsert_into_case_markdown, AstNode, CaseMetaPatch, UpsertNodeInput,
};
use crate::clock::resolve_recorded_at;
use crate::error::{KeystaveError, Result};
use crate::graph::{
    BranchWhatIfRequest, BranchWhatIfResponse, GraphDb, InvalidateRequest, InvalidateResponse,
    OverviewResponse, RecallRequest, RecallResponse, RevalidateRequest, RevalidateResponse,
    SourceFileSummary, SourceInventorySummary, UnknownModeUse, MAIN_BRANCH,
};
use crate::mode::ModeSchema;
use crate::templates;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultConfigFile {
    #[serde(default)]
    pub vault: VaultSection,
    #[serde(default)]
    pub router: RouterSection,
    /// Per-project BYOK API keys stored in `~/.keystave/config.toml` (`0600`) so `<project_dir>/.keystave/config.toml`
    /// never persists plaintext secrets into cloud-synced or externally shared project directories.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub project_api_keys: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "McpSection::is_empty")]
    pub mcp: McpSection,
    #[serde(default, skip_serializing_if = "AgentSection::is_default")]
    pub agent: AgentSection,
}

/// How far the built-in assistant may act without asking, weakest first: `read_only` (reads and
/// navigates only), `confirm_writes` (asks before every write), `confirm_risky` (asks before
/// irreversible or wide-reaching operations; the default) and `autonomous` (never asks).
pub const AGENT_PERMISSION_LEVELS: [&str; 4] =
    ["read_only", "confirm_writes", "confirm_risky", "autonomous"];
pub const DEFAULT_AGENT_PERMISSION: &str = "confirm_risky";

/// `[agent]` in `.keystave/config.toml` of the primary root (one setting for every project).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentSection {
    /// One of [`AGENT_PERMISSION_LEVELS`]; anything else reads as the default, so a typo in a
    /// hand-edited file never breaks the rest of the config.
    #[serde(default = "default_agent_permission")]
    pub permission: String,
}

impl Default for AgentSection {
    fn default() -> Self {
        Self {
            permission: default_agent_permission(),
        }
    }
}

impl AgentSection {
    pub fn is_default(&self) -> bool {
        self.level() == DEFAULT_AGENT_PERMISSION
    }

    /// The effective level: the stored one when it is known, else the default.
    pub fn level(&self) -> &'static str {
        let raw = self.permission.trim();
        AGENT_PERMISSION_LEVELS
            .into_iter()
            .find(|level| *level == raw)
            .unwrap_or(DEFAULT_AGENT_PERMISSION)
    }
}

/// An upsert rewrites an existing node's block whole, so a node sent without edges would lose the
/// ones it has. Refuse that instead of dropping them silently.
fn refuse_dropping_edges(existing_markdown: &str, nodes: &[UpsertNodeInput]) -> Result<()> {
    let Ok(doc) = parse_case_markdown(existing_markdown) else {
        return Ok(());
    };
    for node in nodes {
        let lists_edges = [
            &node.causes,
            &node.supports,
            &node.depends_on,
            &node.links,
            &node.falsifies,
            &node.supersedes,
        ]
        .iter()
        .any(|ids| !ids.is_empty());
        if lists_edges {
            continue;
        }
        let id = normalize_node_id(&node.id);
        let existing_edges: usize = doc
            .nodes
            .iter()
            .filter(|n| normalize_node_id(&n.id) == id)
            .flat_map(|n| n.edge_groups.iter())
            .map(|g| g.target_ids.len())
            .sum();
        if existing_edges > 0 {
            return Err(KeystaveError::InvalidInput(format!(
                "#{id} already exists with {existing_edges} edge(s); rewriting it without listing them would drop them. Repeat its edges, or edit its text in place."
            )));
        }
    }
    Ok(())
}

fn default_agent_permission() -> String {
    DEFAULT_AGENT_PERMISSION.to_string()
}

/// `[mcp]` in the gitignored `.keystave/config.toml`, alongside the BYOK `[router]` secrets.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpSection {
    /// Bearer token for the desktop host's loopback MCP-over-HTTP endpoint.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub http_token: String,
    /// What external agents may change (`crate::MCP_PERMISSION_LEVELS`); empty or unknown reads
    /// as `allow_writes`, so a typo never breaks the rest of the config.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub permission: String,
}

impl McpSection {
    pub fn is_empty(&self) -> bool {
        self.http_token.trim().is_empty() && self.permission.trim().is_empty()
    }

    /// The effective `[mcp] permission` level.
    pub fn permission_level(&self) -> &'static str {
        crate::McpPermission::parse(&self.permission)
            .map(crate::McpPermission::as_str)
            .unwrap_or(crate::DEFAULT_MCP_PERMISSION)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultSection {
    #[serde(default = "default_mode_id")]
    pub default_mode: String,
    #[serde(default = "default_theme_id")]
    pub default_theme: String,
    #[serde(default = "default_camera_mode")]
    pub default_camera: String,
}

impl Default for VaultSection {
    fn default() -> Self {
        Self {
            default_mode: default_mode_id(),
            default_theme: default_theme_id(),
            default_camera: default_camera_mode(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterSection {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_provider")]
    pub provider: String,
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default = "default_models")]
    pub models: Vec<String>,
    #[serde(default = "default_base_url")]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub api_key_env: String,
    #[serde(default)]
    pub override_global: bool,
}

impl Default for RouterSection {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: default_provider(),
            model: default_model(),
            models: default_models(),
            base_url: default_base_url(),
            api_key: String::new(),
            api_key_env: String::new(),
            override_global: false,
        }
    }
}

impl RouterSection {
    pub fn normalized_models(&self) -> Vec<String> {
        let mut out = Vec::new();
        let primary = self.model.trim();
        if !primary.is_empty() {
            out.push(primary.to_string());
        }
        for m in &self.models {
            let trimmed = m.trim();
            if !trimmed.is_empty() && !out.iter().any(|existing| existing == trimmed) {
                out.push(trimmed.to_string());
            }
        }
        if out.is_empty() {
            out.push(default_model());
        }
        out
    }

    pub fn is_configured(&self) -> bool {
        if !self.enabled {
            return false;
        }
        let prov = self.provider.trim().to_ascii_lowercase();
        let is_local_or_gateway = matches!(
            prov.as_str(),
            "ollama" | "magpie" | "embedded-pi" | "lmstudio"
        ) || self.base_url.contains("127.0.0.1")
            || self.base_url.contains("localhost");
        let has_key = !self.api_key.trim().is_empty()
            || (!self.api_key_env.trim().is_empty()
                && std::env::var(self.api_key_env.trim())
                    .ok()
                    .filter(|v| !v.trim().is_empty())
                    .is_some());
        (!self.model.trim().is_empty() || !self.models.is_empty())
            && (is_local_or_gateway || has_key)
    }
}

fn default_mode_id() -> String {
    "decision_os".to_string()
}
fn default_theme_id() -> String {
    crate::canvas_theme::DEFAULT_CANVAS_THEME_ID.to_string()
}
fn default_camera_mode() -> String {
    "2.5d".to_string()
}
fn default_provider() -> String {
    "ollama".to_string()
}
fn default_model() -> String {
    "qwen2.5:14b".to_string()
}
fn default_models() -> Vec<String> {
    vec!["qwen2.5:14b".to_string(), "qwen2.5:7b".to_string()]
}
fn default_base_url() -> String {
    "http://127.0.0.1:11434/v1".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertCaseRequest {
    pub case_id: String,
    #[serde(default)]
    pub case_meta: Option<CaseMetaPatch>,
    #[serde(default = "default_branch")]
    pub branch_id: String,
    #[serde(default)]
    pub section_heading: Option<String>,
    pub nodes: Vec<UpsertNodeInput>,
}

fn default_branch() -> String {
    MAIN_BRANCH.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertCaseResponse {
    pub case_id: String,
    pub file_path: String,
    pub upserted_node_ids: Vec<String>,
    pub mutation_id: String,
    pub sync_elapsed_micros: u128,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebuildStats {
    pub cases_synced: usize,
    pub principles_synced: usize,
    pub snapshot_hash: String,
    pub elapsed_micros: u128,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceTreeScan {
    /// Logical `rel_path` entries (`sources/<subpath>`) for all discovered `.md`, `.markdown` and `.txt` files.
    pub files: Vec<String>,
    /// Relative directory paths under `<project_dir>` (e.g. `"docs"`, `"docs/arch"`), including empty folders.
    pub dirs: Vec<String>,
}

/// Recursively scans `<root>` as the authoritative `sources` tree, respecting `<root>/.gitignore`
/// (and `.git/info/exclude` if present) and skipping dot-prefixed files and folders (`.keystave`,
/// `.git`, `.obsidian`, swap files). Returns both discovered files (`sources/<rel>`) and all
/// subdirectories (including empty ones) in deterministic sorted order.
pub fn scan_source_tree(root: &Path) -> Result<SourceTreeScan> {
    if !root.exists() {
        return Ok(SourceTreeScan::default());
    }
    let mut builder = ignore::WalkBuilder::new(root);
    builder
        .hidden(true)
        .parents(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|entry| {
            entry.depth() == 0 || !entry.file_name().to_string_lossy().starts_with('.')
        });

    let mut files = Vec::new();
    let mut dirs = Vec::new();

    for item in builder.build() {
        let Ok(entry) = item else {
            continue;
        };
        if entry.depth() == 0 {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        if rel
            .components()
            .any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
        {
            continue;
        }
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() {
            continue;
        }
        let Some(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            dirs.push(rel_str);
        } else if ft.is_file() && Vault::is_supported_source_extension(entry.path()) {
            files.push(format!("sources/{rel_str}"));
        }
    }

    files.sort();
    files.dedup();
    dirs.sort();
    dirs.dedup();
    Ok(SourceTreeScan { files, dirs })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UndoResponse {
    pub mutation_id: String,
    pub case_id: String,
    pub file_path: String,
}

pub struct Vault {
    root: PathBuf,
    config: VaultConfigFile,
    db: GraphDb,
    mode_cache: std::collections::BTreeMap<String, ModeSchema>,
}

impl Vault {
    pub fn is_supported_source_extension(path: &Path) -> bool {
        path.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| {
                matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown" | "txt")
            })
    }

    fn verify_within_root(root: &Path, candidate: &Path, forbid_keystave_dir: bool) -> Result<()> {
        let canon_root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
        let canon_ks = canon_root.join(".keystave");

        let mut probe = Some(candidate);
        while let Some(p) = probe {
            if p.exists() {
                let canon_p = fs::canonicalize(p)?;
                if !canon_p.starts_with(&canon_root) {
                    return Err(KeystaveError::InvalidInput(format!(
                        "path escapes project root: {}",
                        candidate.display()
                    )));
                }
                if forbid_keystave_dir && canon_p.starts_with(&canon_ks) {
                    return Err(KeystaveError::InvalidInput(format!(
                        "source path cannot enter .keystave/: {}",
                        candidate.display()
                    )));
                }
                break;
            }
            probe = p.parent();
        }
        Ok(())
    }

    /// Maps a logical `rel_path` (`sources/<nested>.{md,markdown,txt}`, `cases/<slug>.md`,
    /// `principles/<slug>.md`) to its physical path inside `<root>`, rejecting path traversal,
    /// dot-prefixed segments, unsupported extensions, and symlink escapes.
    pub fn resolve_rel_path_in_root(root: &Path, rel_path: &str) -> Result<PathBuf> {
        if rel_path.contains('\0') {
            return Err(KeystaveError::InvalidInput(
                "invalid path containing NUL byte".to_string(),
            ));
        }
        let norm = rel_path
            .trim()
            .replace('\\', "/")
            .trim_start_matches("./")
            .trim_start_matches('/')
            .to_string();
        if norm.is_empty() {
            return Err(KeystaveError::InvalidInput(
                "empty document path".to_string(),
            ));
        }

        if let Some(rest) = norm.strip_prefix("cases/") {
            if rest.is_empty()
                || rest.contains('/')
                || rest.starts_with('.')
                || rest == ".."
                || !rest.ends_with(".md")
            {
                return Err(KeystaveError::InvalidInput(format!(
                    "invalid case path '{rel_path}'"
                )));
            }
            let candidate = root.join(".keystave").join("cases").join(rest);
            Self::verify_within_root(root, &candidate, false)?;
            return Ok(candidate);
        }

        if let Some(rest) = norm.strip_prefix("principles/") {
            if rest.is_empty()
                || rest.contains('/')
                || rest.starts_with('.')
                || rest == ".."
                || !rest.ends_with(".md")
            {
                return Err(KeystaveError::InvalidInput(format!(
                    "invalid principles path '{rel_path}'"
                )));
            }
            let candidate = root.join(".keystave").join("principles").join(rest);
            Self::verify_within_root(root, &candidate, false)?;
            return Ok(candidate);
        }

        if let Some(rest) = norm.strip_prefix("sources/") {
            if rest.is_empty() {
                return Err(KeystaveError::InvalidInput(format!(
                    "invalid source file path '{rel_path}'"
                )));
            }
            for seg in rest.split('/') {
                if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
                    return Err(KeystaveError::InvalidInput(format!(
                        "invalid source path segment in '{rel_path}'"
                    )));
                }
            }
            let candidate = root.join(rest);
            if !Self::is_supported_source_extension(&candidate) {
                return Err(KeystaveError::InvalidInput(format!(
                    "unsupported source file extension in '{rel_path}' (expected .md, .markdown, or .txt)"
                )));
            }
            Self::verify_within_root(root, &candidate, true)?;
            return Ok(candidate);
        }

        Err(KeystaveError::InvalidInput(format!(
            "invalid document path '{rel_path}'; expected sources/..., cases/*.md, or principles/*.md"
        )))
    }

    /// Resolves a source directory relative path (`""`, `"sources"`, `"docs/arch"`, or `"sources/docs/arch"`)
    /// to `(clean_subpath, physical_dir_path)` under `<root>`. `clean_subpath` is `""` for `<root>` itself.
    pub fn resolve_source_dir_in_root(root: &Path, dir_rel: &str) -> Result<(String, PathBuf)> {
        if dir_rel.contains('\0') {
            return Err(KeystaveError::InvalidInput(
                "invalid directory path containing NUL byte".to_string(),
            ));
        }
        let mut norm = dir_rel.trim().replace('\\', "/");
        while let Some(stripped) = norm.strip_prefix("./") {
            norm = stripped.to_string();
        }
        let norm = norm.trim_matches('/');
        let sub = if norm.is_empty() || norm == "." || norm == "sources" {
            ""
        } else if let Some(rest) = norm.strip_prefix("sources/") {
            rest.trim_matches('/')
        } else {
            norm
        };
        if sub.is_empty() {
            return Ok((String::new(), root.to_path_buf()));
        }
        for seg in sub.split('/') {
            if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
                return Err(KeystaveError::InvalidInput(format!(
                    "invalid source directory path '{dir_rel}'"
                )));
            }
        }
        let candidate = root.join(sub);
        Self::verify_within_root(root, &candidate, true)?;
        Ok((sub.to_string(), candidate))
    }

    /// Maps an absolute (or root-joined) physical path inside `<root>` back to its logical `rel_path`
    /// (`cases/<slug>.md`, `principles/<slug>.md`, or `sources/<subpath>`), or `None` if it is not a
    /// vault document (e.g. SQLite WAL/SHM, `.git/*`, hidden swap files, unsupported extensions).
    pub fn rel_path_from_abs(root: &Path, abs_path: &Path) -> Option<String> {
        let rel = abs_path
            .strip_prefix(root)
            .ok()
            .map(Path::to_path_buf)
            .or_else(|| {
                let canon_root = fs::canonicalize(root).ok()?;
                if let Ok(stripped) = abs_path.strip_prefix(&canon_root) {
                    return Some(stripped.to_path_buf());
                }
                let canon_abs = fs::canonicalize(abs_path).ok()?;
                canon_abs
                    .strip_prefix(&canon_root)
                    .ok()
                    .map(Path::to_path_buf)
            })?;
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() {
            return None;
        }
        if let Some(rest) = rel_str.strip_prefix(".keystave/cases/") {
            return (!rest.is_empty()
                && !rest.contains('/')
                && !rest.starts_with('.')
                && rest.ends_with(".md"))
            .then(|| format!("cases/{rest}"));
        }
        if let Some(rest) = rel_str.strip_prefix(".keystave/principles/") {
            return (!rest.is_empty()
                && !rest.contains('/')
                && !rest.starts_with('.')
                && rest.ends_with(".md"))
            .then(|| format!("principles/{rest}"));
        }
        if rel
            .components()
            .any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
        {
            return None;
        }
        Self::is_supported_source_extension(abs_path).then(|| format!("sources/{rel_str}"))
    }

    /// Initializes a project vault at `root`: `.keystave/{modes,themes,cases,principles}`,
    /// `.keystave/.gitignore`, `.keystave/config.toml`, `.keystave/project.json`, an empty principles
    /// file, and — only when `root` has neither existing cases nor existing source documents — one
    /// tutorial case (`.keystave/cases/getting-started.md`, dated today).
    pub fn init(root: impl AsRef<Path>) -> Result<Self> {
        let mut vault = Self::init_bare(root)?;
        let cases_dir = vault.root.join(".keystave").join("cases");
        let has_case = fs::read_dir(&cases_dir)?
            .filter_map(|e| e.ok())
            .any(|e| e.path().extension().is_some_and(|x| x == "md"));
        let has_existing_sources = scan_source_tree(&vault.root)
            .map(|scan| !scan.files.is_empty())
            .unwrap_or(false);
        if !has_case && !has_existing_sources {
            let tutorial = templates::TUTORIAL_CASE_MD
                .replace("{{TODAY}}", &crate::clock::local_today())
                .replace("{{MODE}}", &vault.config.vault.default_mode);
            let path = cases_dir.join(format!("{}.md", templates::TUTORIAL_CASE_ID));
            atomic_write_string(&path, &tutorial)?;
            vault.sync_file(&path)?;
        }
        Ok(vault)
    }

    /// [`Self::init`] without the tutorial case: `.keystave/` subdirectories, `.keystave/.gitignore`,
    /// `config.toml`, `project.json`, built-in modes and an empty principles file. Never creates
    /// top-level `cases/`, `principles/`, `sources/` or `<root>/.gitignore`.
    pub fn init_bare(root: impl AsRef<Path>) -> Result<Self> {
        let raw_root = root.as_ref().to_path_buf();
        fs::create_dir_all(&raw_root)?;
        let root = fs::canonicalize(&raw_root).unwrap_or(raw_root);
        let ks_dir = root.join(".keystave");
        let modes_dir = ks_dir.join("modes");
        let themes_dir = ks_dir.join("themes");
        let principles_dir = ks_dir.join("principles");
        let cases_dir = ks_dir.join("cases");

        fs::create_dir_all(&modes_dir)?;
        fs::create_dir_all(&themes_dir)?;
        fs::create_dir_all(&principles_dir)?;
        fs::create_dir_all(&cases_dir)?;

        write_if_missing(
            &ks_dir.join(".gitignore"),
            templates::KEYSTAVE_DIR_GITIGNORE,
        )?;
        write_private_if_missing(&ks_dir.join("config.toml"), templates::DEFAULT_CONFIG_TOML)?;

        let folder_name = root
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("project");
        let default_pid = crate::mcp::generate_unique_project_id(folder_name);
        let default_project_meta = serde_json::to_string_pretty(&serde_json::json!({
            "project_id": default_pid,
            "name": folder_name,
            "mode": "decision_os",
            "description": ""
        }))
        .unwrap_or_default();
        write_if_missing(
            &ks_dir.join("project.json"),
            &format!("{default_project_meta}\n"),
        )?;

        write_if_missing(
            &modes_dir.join("universal_core.yml"),
            templates::MODE_UNIVERSAL_CORE_YML,
        )?;
        write_if_missing(
            &modes_dir.join("decision_os.yml"),
            templates::MODE_DECISION_OS_YML,
        )?;
        write_if_missing(
            &modes_dir.join("venture_decision.yml"),
            templates::MODE_VENTURE_DECISION_YML,
        )?;
        write_if_missing(
            &modes_dir.join("research_inquiry.yml"),
            templates::MODE_RESEARCH_INQUIRY_YML,
        )?;
        write_if_missing(
            &modes_dir.join("knowledge_inquiry.yml"),
            templates::MODE_KNOWLEDGE_INQUIRY_YML,
        )?;
        write_if_missing(
            &modes_dir.join("narrative_engine.yml"),
            templates::MODE_NARRATIVE_ENGINE_YML,
        )?;
        write_if_missing(
            &modes_dir.join("adr_architect.yml"),
            templates::MODE_ADR_ARCHITECT_YML,
        )?;

        write_if_missing(
            &principles_dir.join("core-principles.md"),
            templates::EMPTY_PRINCIPLES_MD,
        )?;

        let mut vault = Self::open(&root)?;
        vault.sync_all()?;
        Ok(vault)
    }

    /// Opens an existing Keystave Vault at `root`. If `graph.sqlite` was deleted, automatically rebuilds it.
    pub fn open(root: impl AsRef<Path>) -> Result<Self> {
        let raw_root = root.as_ref().to_path_buf();
        let root = fs::canonicalize(&raw_root).unwrap_or(raw_root);
        let ks_dir = root.join(".keystave");
        if !ks_dir.exists() {
            return Err(KeystaveError::VaultNotInitialized(root));
        }

        let config_path = ks_dir.join("config.toml");
        let config: VaultConfigFile = if config_path.exists() {
            let raw = fs::read_to_string(&config_path)?;
            toml::from_str(&raw)?
        } else {
            toml::from_str(templates::DEFAULT_CONFIG_TOML)?
        };
        // Any id is kept: the canvas theme catalog resolves an unknown one to the default theme.

        let sqlite_path = ks_dir.join("graph.sqlite");
        let db_existed = sqlite_path.exists();
        let db = GraphDb::open(&sqlite_path)?;

        let mut vault = Self {
            root,
            config,
            db,
            mode_cache: std::collections::BTreeMap::new(),
        };
        if !db_existed {
            vault.sync_all()?;
        }
        Ok(vault)
    }

    fn get_mode_schema(&mut self, mode_id: &str) -> Result<ModeSchema> {
        if let Some(s) = self.mode_cache.get(mode_id) {
            return Ok(s.clone());
        }
        let s = ModeSchema::load_from_vault(&self.root, mode_id)?;
        self.mode_cache.insert(mode_id.to_string(), s.clone());
        Ok(s)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn config(&self) -> &VaultConfigFile {
        &self.config
    }

    pub fn set_router_config(&mut self, router: RouterSection) -> Result<()> {
        self.config.router = router.clone();
        Self::write_router_config_to_root(&self.root, &self.config.vault, &router)
    }

    pub fn read_router_config_from_root(root: &Path) -> RouterSection {
        Self::read_router_config_from_ks_dir(&root.join(".keystave"))
    }

    pub fn read_router_config_from_ks_dir(ks_dir: &Path) -> RouterSection {
        let config_path = ks_dir.join("config.toml");
        if let Ok(raw) = fs::read_to_string(&config_path) {
            if let Ok(parsed) = toml::from_str::<VaultConfigFile>(&raw) {
                return parsed.router;
            }
        }
        RouterSection::default()
    }

    pub fn write_router_config_to_root(
        root: &Path,
        vault_section: &VaultSection,
        router: &RouterSection,
    ) -> Result<()> {
        Self::write_router_config_to_ks_dir(&root.join(".keystave"), vault_section, router)
    }

    pub fn write_router_config_to_ks_dir(
        ks_dir: &Path,
        vault_section: &VaultSection,
        router: &RouterSection,
    ) -> Result<()> {
        let config_path = ks_dir.join("config.toml");
        let existing = fs::read_to_string(&config_path)
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok());
        let (vault, project_api_keys, mcp, agent) = match existing {
            Some(cfg) => (cfg.vault, cfg.project_api_keys, cfg.mcp, cfg.agent),
            None => (
                vault_section.clone(),
                std::collections::BTreeMap::new(),
                McpSection::default(),
                AgentSection::default(),
            ),
        };
        Self::write_config_file_in_ks_dir(
            ks_dir,
            &VaultConfigFile {
                vault,
                router: router.clone(),
                project_api_keys,
                mcp,
                agent,
            },
        )
    }

    /// Reads a per-project BYOK `api_key` stored in `<ks_dir>/config.toml` under `[project_api_keys]`.
    pub fn read_project_api_key_from_ks_dir(ks_dir: &Path, project_id: &str) -> Option<String> {
        let pid = project_id.trim();
        if pid.is_empty() {
            return None;
        }
        let raw = fs::read_to_string(ks_dir.join("config.toml")).ok()?;
        let cfg = toml::from_str::<VaultConfigFile>(&raw).ok()?;
        let key = cfg.project_api_keys.get(pid)?.trim();
        (!key.is_empty()).then(|| key.to_string())
    }

    /// Stores (or clears when empty) a per-project BYOK `api_key` inside `<ks_dir>/config.toml` (`0600`).
    pub fn write_project_api_key_to_ks_dir(
        ks_dir: &Path,
        project_id: &str,
        api_key: &str,
    ) -> Result<()> {
        let pid = project_id.trim();
        if pid.is_empty() {
            return Ok(());
        }
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        let trimmed_key = api_key.trim();
        if trimmed_key.is_empty() {
            cfg.project_api_keys.remove(pid);
        } else {
            cfg.project_api_keys
                .insert(pid.to_string(), trimmed_key.to_string());
        }
        Self::write_config_file_in_ks_dir(ks_dir, &cfg)
    }

    /// The `[mcp] http_token` stored in `<root>/.keystave/config.toml`, if any.
    pub fn read_mcp_http_token_from_root(root: &Path) -> Option<String> {
        Self::read_mcp_http_token_from_ks_dir(&root.join(".keystave"))
    }

    /// The `[mcp] http_token` stored in `<ks_dir>/config.toml`, if any.
    pub fn read_mcp_http_token_from_ks_dir(ks_dir: &Path) -> Option<String> {
        let raw = fs::read_to_string(ks_dir.join("config.toml")).ok()?;
        let token = toml::from_str::<VaultConfigFile>(&raw).ok()?.mcp.http_token;
        let token = token.trim();
        (!token.is_empty()).then(|| token.to_string())
    }

    /// Stores `[mcp] http_token`, keeping every other section. Refuses to overwrite a
    /// `config.toml` that exists but does not parse, so a hand-edited file is never clobbered.
    pub fn write_mcp_http_token_to_root(root: &Path, token: &str) -> Result<()> {
        Self::write_mcp_http_token_to_ks_dir(&root.join(".keystave"), token)
    }

    pub fn write_mcp_http_token_to_ks_dir(ks_dir: &Path, token: &str) -> Result<()> {
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        cfg.mcp.http_token = token.trim().to_string();
        Self::write_config_file_in_ks_dir(ks_dir, &cfg)
    }

    /// What external agents may change over MCP: `[mcp] permission` in
    /// `<root>/.keystave/config.toml` (the default when unset, unknown, or unparsable).
    pub fn read_mcp_permission_from_root(root: &Path) -> &'static str {
        Self::read_mcp_permission_from_ks_dir(&root.join(".keystave"))
    }

    pub fn read_mcp_permission_from_ks_dir(ks_dir: &Path) -> &'static str {
        fs::read_to_string(ks_dir.join("config.toml"))
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok())
            .map(|cfg| cfg.mcp.permission_level())
            .unwrap_or(crate::DEFAULT_MCP_PERMISSION)
    }

    /// Returns `Some(level)` only when `<ks_dir>/config.toml` explicitly specifies a valid `[mcp] permission`.
    pub fn read_explicit_mcp_permission_from_ks_dir(ks_dir: &Path) -> Option<&'static str> {
        let raw = fs::read_to_string(ks_dir.join("config.toml")).ok()?;
        let cfg = toml::from_str::<VaultConfigFile>(&raw).ok()?;
        crate::McpPermission::parse(&cfg.mcp.permission).map(crate::McpPermission::as_str)
    }

    /// Stores `[mcp] permission`, keeping every other section; refuses unknown levels.
    pub fn write_mcp_permission_to_root(root: &Path, level: &str) -> Result<()> {
        Self::write_mcp_permission_to_ks_dir(&root.join(".keystave"), level)
    }

    pub fn write_mcp_permission_to_ks_dir(ks_dir: &Path, level: &str) -> Result<()> {
        let level = level.trim();
        if crate::McpPermission::parse(level).is_none() {
            return Err(KeystaveError::InvalidInput(format!(
                "unknown MCP permission level '{level}'"
            )));
        }
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        cfg.mcp.permission = level.to_string();
        Self::write_config_file_in_ks_dir(ks_dir, &cfg)
    }

    /// The assistant's `[agent] permission` level in `<root>/.keystave/config.toml` (the default
    /// when unset, unknown, or the file does not parse).
    pub fn read_agent_permission_from_root(root: &Path) -> &'static str {
        Self::read_agent_permission_from_ks_dir(&root.join(".keystave"))
    }

    pub fn read_agent_permission_from_ks_dir(ks_dir: &Path) -> &'static str {
        fs::read_to_string(ks_dir.join("config.toml"))
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok())
            .map(|cfg| cfg.agent.level())
            .unwrap_or(DEFAULT_AGENT_PERMISSION)
    }

    /// Stores `[agent] permission`, keeping every other section; refuses unknown levels and, like
    /// [`Self::write_mcp_http_token_to_root`], a `config.toml` that does not parse.
    pub fn write_agent_permission_to_root(root: &Path, level: &str) -> Result<()> {
        Self::write_agent_permission_to_ks_dir(&root.join(".keystave"), level)
    }

    pub fn write_agent_permission_to_ks_dir(ks_dir: &Path, level: &str) -> Result<()> {
        let level = level.trim();
        if !AGENT_PERMISSION_LEVELS.contains(&level) {
            return Err(KeystaveError::InvalidInput(format!(
                "unknown assistant permission level '{level}'"
            )));
        }
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        cfg.agent.permission = level.to_string();
        Self::write_config_file_in_ks_dir(ks_dir, &cfg)
    }

    /// Reads `[vault] default_theme` from `<ks_dir>/config.toml`, if present.
    pub fn read_default_theme_from_ks_dir(ks_dir: &Path) -> Option<String> {
        let raw = fs::read_to_string(ks_dir.join("config.toml")).ok()?;
        let theme = toml::from_str::<VaultConfigFile>(&raw)
            .ok()?
            .vault
            .default_theme;
        let trimmed = theme.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    }

    /// Stores `[vault] default_theme`, keeping every other section. Like
    /// [`Self::write_mcp_http_token_to_root`], it never clobbers a `config.toml` that does not parse.
    pub fn write_default_theme_to_root(root: &Path, theme_id: &str) -> Result<()> {
        Self::write_default_theme_to_ks_dir(&root.join(".keystave"), theme_id)
    }

    pub fn write_default_theme_to_ks_dir(ks_dir: &Path, theme_id: &str) -> Result<()> {
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        cfg.vault.default_theme = theme_id.trim().to_string();
        Self::write_config_file_in_ks_dir(ks_dir, &cfg)
    }

    pub fn write_default_mode_to_root(root: &Path, mode_id: &str) -> Result<()> {
        let mut cfg = Self::read_config_for_update_in_ks_dir(&root.join(".keystave"))?;
        cfg.vault.default_mode = mode_id.trim().to_string();
        Self::write_config_file_in_ks_dir(&root.join(".keystave"), &cfg)
    }

    /// The current `config.toml` (or the template when there is none) for a read-modify-write.
    /// A file that exists but does not parse is an error, so a hand-edited file is never overwritten.
    fn read_config_for_update_in_ks_dir(ks_dir: &Path) -> Result<VaultConfigFile> {
        let config_path = ks_dir.join("config.toml");
        match fs::read_to_string(&config_path) {
            Ok(raw) => Ok(toml::from_str::<VaultConfigFile>(&raw)?),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                Ok(toml::from_str::<VaultConfigFile>(
                    templates::DEFAULT_CONFIG_TOML,
                )?)
            }
            Err(err) => Err(err.into()),
        }
    }

    fn write_config_file_in_ks_dir(ks_dir: &Path, cfg: &VaultConfigFile) -> Result<()> {
        if crate::mcp::resolve_keystave_home_dir().is_some_and(|home| home == ks_dir) {
            ensure_private_dir(ks_dir)?;
        } else {
            fs::create_dir_all(ks_dir)?;
        }
        let serialized = toml::to_string_pretty(cfg)?;
        write_private_file_atomic(&ks_dir.join("config.toml"), serialized.as_bytes())?;
        Ok(())
    }

    pub fn db(&self) -> &GraphDb {
        &self.db
    }

    pub fn db_mut(&mut self) -> &mut GraphDb {
        &mut self.db
    }

    /// Synchronizes all `.keystave/principles/*.md` and `.keystave/cases/*.md` files in deterministic
    /// alphabetical order. Re-indexes every changed file (BLAKE3 hash against the index) and forgets
    /// documents whose file is gone, e.g. deleted in another app. Returns how many case and principles
    /// documents changed, deletions included.
    pub fn sync_all(&mut self) -> Result<(usize, usize)> {
        let (mut cases_forgotten, mut principles_forgotten) = (0usize, 0usize);
        for rel_path in self.db.indexed_document_paths()? {
            let physical = Self::resolve_rel_path_in_root(&self.root, &rel_path)
                .unwrap_or_else(|_| self.root.join(&rel_path));
            if !physical.exists() && self.db.forget_document(&rel_path)? {
                if rel_path.starts_with("principles/") {
                    principles_forgotten += 1;
                } else {
                    cases_forgotten += 1;
                }
            }
        }

        let mut principles_synced = principles_forgotten;
        let principles_dir = self.root.join(".keystave").join("principles");
        if principles_dir.exists() {
            let mut entries: Vec<PathBuf> = fs::read_dir(&principles_dir)?
                .filter_map(|e| e.ok().map(|d| d.path()))
                .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
                .collect();
            entries.sort();
            for path in entries {
                if self.sync_file(&path)? {
                    principles_synced += 1;
                }
            }
        }

        let mut cases_synced = cases_forgotten;
        let cases_dir = self.root.join(".keystave").join("cases");
        if cases_dir.exists() {
            let mut entries: Vec<PathBuf> = fs::read_dir(&cases_dir)?
                .filter_map(|e| e.ok().map(|d| d.path()))
                .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
                .collect();
            entries.sort();
            for path in entries {
                if self.sync_file(&path)? {
                    cases_synced += 1;
                }
            }
        }

        Ok((cases_synced, principles_synced))
    }

    /// Incrementally syncs a single `.md` file (`cases/*.md` or `principles/*.md`) into SQLite in `<5ms`.
    pub fn sync_file(&mut self, file_path: &Path) -> Result<bool> {
        let abs_path = if file_path.is_absolute() {
            file_path.to_path_buf()
        } else if self.root.join(file_path).exists() {
            self.root.join(file_path)
        } else if let Ok(resolved) =
            Self::resolve_rel_path_in_root(&self.root, &file_path.to_string_lossy())
        {
            resolved
        } else if file_path.exists() {
            file_path.to_path_buf()
        } else {
            self.root.join(file_path)
        };
        let canon_abs = fs::canonicalize(&abs_path).unwrap_or_else(|_| abs_path.clone());
        let raw = fs::read_to_string(&canon_abs)?;
        let content_hash = blake3::hash(raw.as_bytes()).to_hex().to_string();
        let rel_path = Self::rel_path_from_abs(&self.root, &canon_abs).unwrap_or_else(|| {
            canon_abs
                .strip_prefix(&self.root)
                .unwrap_or(file_path)
                .to_string_lossy()
                .replace('\\', "/")
        });

        if rel_path.starts_with("sources/") {
            Ok(false)
        } else if rel_path.starts_with("principles/") {
            let doc = parse_principles_markdown(&raw)?;
            self.db.sync_principles_doc(&rel_path, &content_hash, &doc)
        } else {
            let doc = parse_case_markdown(&raw)?;
            let mode_schema = self.get_mode_schema(&doc.frontmatter.mode)?;
            self.db
                .sync_case_doc(&rel_path, &content_hash, &doc, &mode_schema)
        }
    }

    /// Cold-rebuilds `.keystave/graph.sqlite` from scratch using only `.md` files on disk.
    pub fn rebuild(&mut self) -> Result<RebuildStats> {
        let start = Instant::now();
        let ks_dir = self.root.join(".keystave");
        let sqlite_path = ks_dir.join("graph.sqlite");
        let wal_path = ks_dir.join("graph.sqlite-wal");
        let shm_path = ks_dir.join("graph.sqlite-shm");

        // Replace current connection with an in-memory one so file handles are closed before removing sqlite files
        self.db = GraphDb::open_in_memory()?;
        if sqlite_path.exists() {
            let _ = fs::remove_file(&sqlite_path);
        }
        if wal_path.exists() {
            let _ = fs::remove_file(&wal_path);
        }
        if shm_path.exists() {
            let _ = fs::remove_file(&shm_path);
        }

        self.db = GraphDb::open(&sqlite_path)?;
        let (cases_synced, principles_synced) = self.sync_all()?;
        let snapshot_hash = self.db.snapshot_hash()?;

        Ok(RebuildStats {
            cases_synced,
            principles_synced,
            snapshot_hash,
            elapsed_micros: start.elapsed().as_micros(),
        })
    }

    /// Directly weaves structured nodes into `cases/<case_id>.md`, records an Undo snapshot in `mutation_log`,
    /// and syncs SQLite in `<5ms`.
    pub fn upsert(
        &mut self,
        req: &UpsertCaseRequest,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        let start = Instant::now();
        let branch = req.branch_id.trim();
        if !branch.is_empty() && branch != MAIN_BRANCH {
            // A what-if branch lives only in SQLite: never weave its steps into mainline Markdown.
            return self.upsert_into_what_if(req, branch, start);
        }
        let case_file = self
            .root
            .join(".keystave")
            .join("cases")
            .join(format!("{}.md", req.case_id));
        let rel_path = format!("cases/{}.md", req.case_id);

        let previous_markdown = if case_file.exists() {
            Some(fs::read_to_string(&case_file)?)
        } else {
            None
        };
        if let Some(raw) = previous_markdown.as_deref() {
            refuse_dropping_edges(raw, &req.nodes)?;
        }
        let previous_doc = previous_markdown
            .as_deref()
            .and_then(|raw| parse_case_markdown(raw).ok());

        let mode_id = req
            .case_meta
            .as_ref()
            .and_then(|m| m.mode.clone())
            .or_else(|| previous_doc.as_ref().map(|d| d.frontmatter.mode.clone()))
            .unwrap_or_else(|| self.config.vault.default_mode.clone());

        if let Some(requested) = req.case_meta.as_ref().and_then(|m| m.mode.as_deref()) {
            ModeSchema::require_known(&self.root, requested)?;
        }
        let mode_schema = self.get_mode_schema(&mode_id)?;

        // Transaction time: a new node is recorded today, a rewritten one keeps its first date.
        let previous_recorded: std::collections::HashMap<String, Option<String>> = previous_doc
            .as_ref()
            .map(|d| {
                d.nodes
                    .iter()
                    .map(|n| (normalize_node_id(&n.id), n.recorded_at.clone()))
                    .collect()
            })
            .unwrap_or_default();

        let ast_nodes: Vec<AstNode> = req
            .nodes
            .iter()
            .cloned()
            .map(|mut input| {
                let existing = previous_recorded
                    .get(&normalize_node_id(&input.id))
                    .cloned();
                input.recorded_at = resolve_recorded_at(input.recorded_at.take(), existing);
                let (_, default_folded) = mode_schema.resolve_node_type(&input.node_type);
                input.into_ast_node(default_folded, req.section_heading.clone())
            })
            .collect();

        let upserted_node_ids: Vec<String> = ast_nodes.iter().map(|n| n.id.clone()).collect();

        let updated_markdown = weave_upsert_into_case_markdown(
            previous_markdown.as_deref(),
            &req.case_id,
            req.case_meta.as_ref(),
            req.section_heading.as_deref(),
            &ast_nodes,
            &self.config.vault.default_mode,
        )?;

        atomic_write_string(&case_file, &updated_markdown)?;

        let after_hash = blake3::hash(updated_markdown.as_bytes())
            .to_hex()
            .to_string();
        let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
        let summary = format!(
            "Upserted {} node(s) into {}",
            upserted_node_ids.len(),
            req.case_id
        );

        self.db.record_mutation(
            &mutation_id,
            &req.case_id,
            &rel_path,
            source_channel,
            &summary,
            previous_markdown.as_deref().unwrap_or(""),
            &after_hash,
        )?;

        let parsed_doc = parse_case_markdown(&updated_markdown)?;
        self.db
            .sync_case_doc(&rel_path, &after_hash, &parsed_doc, &mode_schema)?;

        Ok(UpsertCaseResponse {
            case_id: req.case_id.clone(),
            file_path: rel_path,
            upserted_node_ids,
            mutation_id,
            sync_elapsed_micros: start.elapsed().as_micros(),
        })
    }

    /// Executes non-destructive invalidation (`keystave_invalidate`): marks target node as `(falsified @date)`,
    /// cascades `(stale)` to downstream dependents, weaves changes into `cases/<case_id>.md`, and records an Undo snapshot.
    pub fn invalidate(
        &mut self,
        req: &InvalidateRequest,
        source_channel: &str,
    ) -> Result<InvalidateResponse> {
        let res = self.db.invalidate_node(req)?;

        if req.branch_id == MAIN_BRANCH || req.branch_id.is_empty() {
            let case_file = self
                .root
                .join(".keystave")
                .join("cases")
                .join(format!("{}.md", req.case_id));
            let rel_path = format!("cases/{}.md", req.case_id);
            if !case_file.exists() {
                return Err(KeystaveError::CaseNotFound(req.case_id.clone()));
            }
            let previous_markdown = fs::read_to_string(&case_file)?;
            let updated_markdown = weave_invalidation_into_case_markdown(
                &previous_markdown,
                &res.target_node_id,
                &res.invalidated_at,
                req.falsified_by_node_id.as_deref(),
                &res.stale_downstream_nodes,
            )?;

            atomic_write_string(&case_file, &updated_markdown)?;
            let after_hash = blake3::hash(updated_markdown.as_bytes())
                .to_hex()
                .to_string();
            let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
            let summary = format!(
                "Invalidated #{} (@{}) with {} stale downstream node(s)",
                res.target_node_id,
                res.invalidated_at,
                res.stale_downstream_nodes.len()
            );

            self.db.record_mutation(
                &mutation_id,
                &req.case_id,
                &rel_path,
                source_channel,
                &summary,
                &previous_markdown,
                &after_hash,
            )?;

            let parsed_doc = parse_case_markdown(&updated_markdown)?;
            let mode_schema = self.get_mode_schema(&parsed_doc.frontmatter.mode)?;
            self.db
                .sync_case_doc(&rel_path, &after_hash, &parsed_doc, &mode_schema)?;
        }

        Ok(res)
    }

    /// Confirms that a `stale` node remains valid (`(revalidated @date)`), weaves the revalidation
    /// (and cleared downstream `(stale)` modifiers) into `cases/<case_id>.md`, and records an Undo snapshot.
    pub fn revalidate(
        &mut self,
        req: &RevalidateRequest,
        source_channel: &str,
    ) -> Result<RevalidateResponse> {
        let res = self.db.revalidate_node(req)?;

        if req.branch_id == MAIN_BRANCH || req.branch_id.trim().is_empty() {
            let case_file = self
                .root
                .join(".keystave")
                .join("cases")
                .join(format!("{}.md", req.case_id));
            let rel_path = format!("cases/{}.md", req.case_id);
            if !case_file.exists() {
                return Err(KeystaveError::CaseNotFound(req.case_id.clone()));
            }
            let previous_markdown = fs::read_to_string(&case_file)?;
            let updated_markdown = weave_revalidation_into_case_markdown(
                &previous_markdown,
                &res.target_node_id,
                &res.revalidated_at,
                &res.cleared_downstream_nodes,
            )?;

            atomic_write_string(&case_file, &updated_markdown)?;
            let after_hash = blake3::hash(updated_markdown.as_bytes())
                .to_hex()
                .to_string();
            let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
            let summary = format!(
                "Re-validated #{} (@{}) as still active",
                res.target_node_id, res.revalidated_at
            );

            self.db.record_mutation(
                &mutation_id,
                &req.case_id,
                &rel_path,
                source_channel,
                &summary,
                &previous_markdown,
                &after_hash,
            )?;

            let parsed_doc = parse_case_markdown(&updated_markdown)?;
            let mode_schema = self.get_mode_schema(&parsed_doc.frontmatter.mode)?;
            self.db
                .sync_case_doc(&rel_path, &after_hash, &parsed_doc, &mode_schema)?;
        }

        Ok(res)
    }

    /// Reverts the most recent `mutation_log` entry byte-for-byte on disk and re-synchronizes SQLite.
    pub fn undo(&mut self) -> Result<UndoResponse> {
        self.undo_mutation(None)
    }

    /// Reverts a specific `mutation_id` (or the latest undoable mutation when `None`) byte-for-byte on disk,
    /// and restores any associated `what-if/*` counterfactual branch snapshot in SQLite (`what-if:promote` / `what-if:discard`).
    pub fn undo_mutation(&mut self, mutation_id: Option<&str>) -> Result<UndoResponse> {
        let Some((
            mutation_id,
            case_id,
            rel_file_path,
            previous_markdown,
            source_channel,
            what_if_snapshot_json,
        )) = self.db.pop_undoable_mutation_full(mutation_id)?
        else {
            return Err(KeystaveError::NothingToUndo);
        };

        let is_what_if_discard =
            source_channel == "what-if:discard" || source_channel == "what-if-discard";

        if !is_what_if_discard {
            let target_path = Self::resolve_rel_path_in_root(&self.root, &rel_file_path)
                .unwrap_or_else(|_| self.root.join(&rel_file_path));
            if previous_markdown.is_empty() {
                if target_path.exists() {
                    fs::remove_file(&target_path)?;
                }
                self.db.connection().execute(
                    "DELETE FROM cases WHERE case_id = ?1",
                    rusqlite::params![case_id],
                )?;
                self.db.connection().execute(
                    "DELETE FROM nodes WHERE case_id = ?1 AND branch_id = 'main'",
                    rusqlite::params![case_id],
                )?;
                self.db.connection().execute(
                    "DELETE FROM edges WHERE case_id = ?1 AND branch_id = 'main'",
                    rusqlite::params![case_id],
                )?;
                self.db.connection().execute(
                    "DELETE FROM node_entities WHERE case_id = ?1 AND branch_id = 'main'",
                    rusqlite::params![case_id],
                )?;
                self.db.connection().execute(
                    "DELETE FROM nodes_fts WHERE case_id = ?1 AND branch_id = 'main'",
                    rusqlite::params![case_id],
                )?;
            } else {
                atomic_write_string(&target_path, &previous_markdown)?;
                self.sync_file(&target_path)?;
            }
        }

        if !what_if_snapshot_json.trim().is_empty() {
            if let Ok(snap_req) =
                serde_json::from_str::<BranchWhatIfRequest>(&what_if_snapshot_json)
            {
                let _ = self.branch_what_if(&snap_req)?;
            }
        }

        self.db.mark_mutation_undone(&mutation_id)?;

        Ok(UndoResponse {
            mutation_id,
            case_id,
            file_path: rel_file_path,
        })
    }

    pub fn recall(&self, req: &RecallRequest) -> Result<RecallResponse> {
        self.db.recall(req)
    }

    pub fn branch_what_if(&mut self, req: &BranchWhatIfRequest) -> Result<BranchWhatIfResponse> {
        let default_mode = self.config.vault.default_mode.clone();
        let mode_schema = self.get_mode_schema(&default_mode)?;
        self.db.branch_what_if(req, &mode_schema)
    }

    /// [`Self::upsert`] on a `what-if/*` branch: every node becomes a sandbox step (with all of
    /// its edges). No Markdown is written, so there is no `mutation_log` entry either; the branch
    /// is discarded or promoted as a whole.
    fn upsert_into_what_if(
        &mut self,
        req: &UpsertCaseRequest,
        branch: &str,
        start: Instant,
    ) -> Result<UpsertCaseResponse> {
        let mut upserted_node_ids = Vec::with_capacity(req.nodes.len());
        for node in &req.nodes {
            upserted_node_ids.push(self.upsert_what_if_node(
                branch,
                Some(&req.case_id),
                node.clone(),
            )?);
        }
        Ok(UpsertCaseResponse {
            case_id: req.case_id.clone(),
            file_path: branch.to_string(),
            upserted_node_ids,
            mutation_id: String::new(),
            sync_elapsed_micros: start.elapsed().as_micros(),
        })
    }

    pub fn upsert_what_if_node(
        &mut self,
        branch_id: &str,
        case_id_filter: Option<&str>,
        input: UpsertNodeInput,
    ) -> Result<String> {
        let normalized_branch = if branch_id.starts_with("what-if/") {
            branch_id.to_string()
        } else {
            format!("what-if/{}", branch_id.trim_start_matches('/'))
        };
        let (resolved_case_id, _) =
            self.extract_what_if_counterfactual_nodes(&normalized_branch, case_id_filter)?;
        if resolved_case_id.is_empty() {
            return Err(KeystaveError::InvalidInput(format!(
                "{normalized_branch} has no case to attach the step to; name a case_id"
            )));
        }
        let default_mode = self.config.vault.default_mode.clone();
        let mode_schema = self.get_mode_schema(&default_mode)?;
        self.db
            .upsert_what_if_node(&normalized_branch, &resolved_case_id, input, &mode_schema)
    }

    pub fn delete_what_if_node(&mut self, branch_id: &str, node_id: &str) -> Result<bool> {
        self.db.delete_what_if_node(branch_id, node_id)
    }

    fn extract_what_if_counterfactual_nodes(
        &self,
        branch_id: &str,
        case_id_filter: Option<&str>,
    ) -> Result<(String, Vec<UpsertNodeInput>)> {
        let resolved_case_id = if let Some(cid) = case_id_filter.filter(|s| !s.trim().is_empty()) {
            cid.to_string()
        } else {
            self.db
                .connection()
                .query_row(
                    r#"
                    SELECT n.case_id
                    FROM nodes n
                    WHERE n.branch_id = ?1
                      AND NOT EXISTS (
                          SELECT 1 FROM nodes m
                          WHERE m.branch_id = 'main' AND m.id = n.id
                      )
                    LIMIT 1
                    "#,
                    rusqlite::params![branch_id],
                    |r| r.get::<_, String>(0),
                )
                .or_else(|_| {
                    self.db.connection().query_row(
                        "SELECT case_id FROM nodes WHERE branch_id = ?1 LIMIT 1",
                        rusqlite::params![branch_id],
                        |r| r.get::<_, String>(0),
                    )
                })
                .or_else(|_| {
                    self.db.connection().query_row(
                        "SELECT case_id FROM cases ORDER BY case_id LIMIT 1",
                        [],
                        |r| r.get::<_, String>(0),
                    )
                })
                // No case anywhere: callers that need one refuse an empty id.
                .unwrap_or_default()
        };

        let mut stmt = self.db.connection().prepare(
            r#"
            SELECT n.id, n.node_type, n.event_time, n.is_folded, n.recorded_at, n.invalidated_at, n.content, COALESCE(n.sources_json, '[]')
            FROM nodes n
            WHERE n.branch_id = ?1
              AND n.case_id = ?2
              AND NOT EXISTS (
                  SELECT 1 FROM nodes m
                  WHERE m.branch_id = 'main' AND m.id = n.id
              )
            ORDER BY COALESCE(n.event_time, ''), n.line_number, n.id
            "#,
        )?;

        let rows = stmt
            .query_map(rusqlite::params![branch_id, &resolved_case_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, i64>(3)? != 0,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);

        let mut extracted_nodes = Vec::new();
        for (
            id,
            node_type,
            event_time,
            is_folded,
            recorded_at,
            invalidated_at,
            content,
            sources_json,
        ) in rows
        {
            let mut ent_stmt = self.db.connection().prepare(
                "SELECT entity_name FROM node_entities WHERE branch_id = ?1 AND node_id = ?2 ORDER BY entity_name",
            )?;
            let entities: Vec<String> = ent_stmt
                .query_map(rusqlite::params![branch_id, id], |r| r.get(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            drop(ent_stmt);
            let sources: Vec<String> = serde_json::from_str(&sources_json).unwrap_or_default();

            let mut causes = Vec::new();
            let mut supports = Vec::new();
            let mut depends_on = Vec::new();
            let mut links = Vec::new();
            let mut falsifies = Vec::new();
            let mut supersedes = Vec::new();

            // Incoming CAUSES / SUPPORTS edges where target_id == id
            let mut in_stmt = self.db.connection().prepare(
                "SELECT source_id, relation FROM edges WHERE branch_id = ?1 AND target_id = ?2",
            )?;
            let in_edges = in_stmt
                .query_map(rusqlite::params![branch_id, id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            drop(in_stmt);
            for (src, rel) in in_edges {
                match rel.as_str() {
                    "CAUSES" => causes.push(format!("#{src}")),
                    "SUPPORTS" => supports.push(format!("#{src}")),
                    _ => {}
                }
            }

            // Outgoing DEPENDS_ON / LINKS / FALSIFIES / SUPERSEDES edges where source_id == id
            let mut out_stmt = self.db.connection().prepare(
                "SELECT target_id, relation FROM edges WHERE branch_id = ?1 AND source_id = ?2",
            )?;
            let out_edges = out_stmt
                .query_map(rusqlite::params![branch_id, id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            drop(out_stmt);
            for (dst, rel) in out_edges {
                match rel.as_str() {
                    "DEPENDS_ON" => depends_on.push(format!("#{dst}")),
                    "LINKS" => links.push(format!("#{dst}")),
                    "FALSIFIES" => falsifies.push(format!("#{dst}")),
                    "SUPERSEDES" => supersedes.push(format!("#{dst}")),
                    _ => {}
                }
            }

            extracted_nodes.push(UpsertNodeInput {
                id,
                node_type,
                event_time,
                entities,
                is_folded: Some(is_folded),
                recorded_at: if recorded_at == "1970-01-01T00:00:00Z" {
                    None
                } else {
                    Some(recorded_at)
                },
                invalidated_at,
                content,
                causes,
                supports,
                depends_on,
                links,
                falsifies,
                supersedes,
                sources,
            });
        }

        Ok((resolved_case_id, extracted_nodes))
    }

    fn snapshot_what_if_branch(
        &self,
        branch_id: &str,
        fallback_case_id: Option<&str>,
    ) -> Result<Option<BranchWhatIfRequest>> {
        if branch_id == MAIN_BRANCH || branch_id.trim().is_empty() {
            return Ok(None);
        }
        let branch_meta = self.db.connection().query_row(
            "SELECT parent_branch_id, COALESCE(pivot_node_id, ''), title, COALESCE(hypothesis, '') FROM branches WHERE branch_id = ?1",
            rusqlite::params![branch_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        );
        let (case_id, nodes) =
            self.extract_what_if_counterfactual_nodes(branch_id, fallback_case_id)?;

        match branch_meta {
            Ok((parent_branch_id, pivot_node_id, title, hypothesis)) => {
                Ok(Some(BranchWhatIfRequest {
                    branch_id: branch_id.to_string(),
                    parent_branch_id,
                    pivot_node_id,
                    case_id,
                    title,
                    hypothesis,
                    nodes,
                }))
            }
            Err(_) if !nodes.is_empty() => Ok(Some(BranchWhatIfRequest {
                branch_id: branch_id.to_string(),
                parent_branch_id: MAIN_BRANCH.to_string(),
                pivot_node_id: nodes[0]
                    .causes
                    .first()
                    .map(|c| c.trim_start_matches('#').to_string())
                    .unwrap_or_default(),
                case_id,
                title: branch_id.trim_start_matches("what-if/").to_string(),
                hypothesis: nodes[0].content.clone(),
                nodes,
            })),
            Err(_) => Ok(None),
        }
    }

    /// Promotes a `what-if/<slug>` sandbox branch into the `main` timeline `.md` file for `case_id`.
    /// Extracts counterfactual nodes that were added on `branch_id` and weaves them into `cases/<case_id>.md`,
    /// while snapshotting the `what-if/<slug>` branch into `mutation_log` so `undo_mutation` restores both.
    pub fn promote_what_if_branch(
        &mut self,
        branch_id: &str,
        case_id: &str,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        let snapshot = self.snapshot_what_if_branch(branch_id, Some(case_id))?;
        let (_, nodes_to_promote) =
            self.extract_what_if_counterfactual_nodes(branch_id, Some(case_id))?;

        let upsert_res = self.upsert(
            &UpsertCaseRequest {
                case_id: case_id.to_string(),
                case_meta: None,
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some(format!("Promoted from {branch_id}")),
                nodes: nodes_to_promote,
            },
            source_channel,
        )?;

        if let Some(snap) = snapshot {
            if let Ok(snap_json) = serde_json::to_string(&snap) {
                let summary = format!(
                    "promote {} ({}) -> {}.md",
                    snap.branch_id, snap.title, case_id
                );
                let _ = self.db.connection().execute(
                    "UPDATE mutation_log SET what_if_snapshot_json = ?1, summary = ?2 WHERE mutation_id = ?3",
                    rusqlite::params![snap_json, summary, upsert_res.mutation_id],
                );
            }
        }

        self.db.connection().execute(
            "DELETE FROM nodes WHERE branch_id = ?1",
            rusqlite::params![branch_id],
        )?;
        self.db.connection().execute(
            "DELETE FROM edges WHERE branch_id = ?1",
            rusqlite::params![branch_id],
        )?;
        self.db.connection().execute(
            "DELETE FROM node_entities WHERE branch_id = ?1",
            rusqlite::params![branch_id],
        )?;
        self.db.connection().execute(
            "DELETE FROM nodes_fts WHERE branch_id = ?1",
            rusqlite::params![branch_id],
        )?;
        self.db.connection().execute(
            "DELETE FROM branches WHERE branch_id = ?1",
            rusqlite::params![branch_id],
        )?;

        Ok(upsert_res)
    }

    /// Discards a `what-if/<slug>` sandbox branch from SQLite without modifying mainline `.md` files,
    /// while recording an undoable `what-if:discard` entry in `mutation_log` so `undo_mutation` can restore it.
    pub fn discard_what_if_branch(&mut self, branch_id: &str) -> Result<()> {
        if branch_id == MAIN_BRANCH || branch_id.trim().is_empty() {
            return Ok(());
        }
        if let Some(snap) = self.snapshot_what_if_branch(branch_id, None)? {
            let mut preview_lines = vec![
                format!("## {} ({})", snap.branch_id, snap.title),
                format!(
                    "> pivot: #{} | hypothesis: {}",
                    snap.pivot_node_id, snap.hypothesis
                ),
                String::new(),
            ];
            for input in &snap.nodes {
                let ast_node = input.clone().into_ast_node(false, None);
                preview_lines.extend(ast_node.to_markdown_lines());
            }
            let preview_md = format!("{}\n", preview_lines.join("\n"));
            let snap_json = serde_json::to_string(&snap)?;
            let mutation_id = format!("mut-{}", &Uuid::new_v4().simple().to_string()[..12]);
            let rel_path = format!("cases/{}.md", snap.case_id);
            let summary = format!("discard {} ({})", snap.branch_id, snap.title);
            let after_hash = blake3::hash(snap.branch_id.as_bytes()).to_hex().to_string();
            self.db.record_mutation_with_what_if(
                &mutation_id,
                &snap.case_id,
                &rel_path,
                "what-if:discard",
                &summary,
                &preview_md,
                &after_hash,
                &snap_json,
            )?;
        }

        self.db.connection().execute(
            "DELETE FROM nodes WHERE branch_id = ?1",
            rusqlite::params![branch_id],
        )?;
        self.db.connection().execute(
            "DELETE FROM edges WHERE branch_id = ?1",
            rusqlite::params![branch_id],
        )?;
        self.db.connection().execute(
            "DELETE FROM node_entities WHERE branch_id = ?1",
            rusqlite::params![branch_id],
        )?;
        self.db.connection().execute(
            "DELETE FROM nodes_fts WHERE branch_id = ?1",
            rusqlite::params![branch_id],
        )?;
        self.db.connection().execute(
            "DELETE FROM branches WHERE branch_id = ?1",
            rusqlite::params![branch_id],
        )?;
        Ok(())
    }

    /// Computes deterministic 2D / 2.5D / 3D coordinates, Cubic Bézier curves, and `@Entity` thread ribbons
    /// in `<2ms` and caches the 3D coordinates in SQLite.
    pub fn compute_layout(
        &mut self,
        include_what_if_branches: bool,
        persist_to_sqlite: bool,
    ) -> Result<crate::layout::SceneLayout> {
        if !self
            .mode_cache
            .contains_key(&self.config.vault.default_mode)
        {
            let mode_id = self.config.vault.default_mode.clone();
            let loaded = ModeSchema::load_from_vault(&self.root, &mode_id)?;
            self.mode_cache.insert(mode_id, loaded);
        }
        let mode_schema = self
            .mode_cache
            .get(&self.config.vault.default_mode)
            .expect("default mode schema cached above");
        self.db
            .compute_scene_layout(mode_schema, include_what_if_branches, persist_to_sqlite)
    }

    /// Accepts unstructured natural language (from `Cmd+K` or CLI), recalls relevant `principles` and context,
    /// invokes the built-in BYOK / local Ollama / offline structurer (`StructurerRouter`), and weaves the resulting
    /// structured nodes directly into `cases/<case_id>.md`.
    pub fn submit_natural_language_dump(
        &mut self,
        case_id: &str,
        section_heading: Option<String>,
        raw_text: &str,
        default_date: &str,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        let default_mode = self.config.vault.default_mode.clone();
        let mode_schema = self.get_mode_schema(&default_mode)?;
        let recall_ctx = self
            .recall(&RecallRequest {
                query: Some(raw_text.to_string()),
                include_principles: true,
                ..Default::default()
            })
            .ok();

        let router = crate::router::StructurerRouter::new(self.config.router.clone());
        let ctx = crate::router::StructuringContext {
            case_id: case_id.to_string(),
            section_heading,
            raw_text: raw_text.to_string(),
        };
        let upsert_req = router.structure_natural_language(
            &ctx,
            &mode_schema,
            recall_ctx.as_ref(),
            default_date,
        )?;
        self.upsert(&upsert_req, source_channel)
    }

    /// Distills raw prose or excerpts from a `sources/*.md` manuscript into structured nodes
    /// in `cases/<case_id>.md`, automatically attaching an indented `- @source: ...` provenance link.
    pub fn extract_source_into_case(
        &mut self,
        case_id: &str,
        section_heading: Option<String>,
        raw_text: &str,
        source_citation: &str,
        default_date: &str,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        let default_mode = self.config.vault.default_mode.clone();
        let mode_schema = self.get_mode_schema(&default_mode)?;
        let recall_ctx = self
            .recall(&RecallRequest {
                query: Some(raw_text.to_string()),
                include_principles: true,
                ..Default::default()
            })
            .ok();

        let router = crate::router::StructurerRouter::new(self.config.router.clone());
        let ctx = crate::router::StructuringContext {
            case_id: case_id.to_string(),
            section_heading,
            raw_text: raw_text.to_string(),
        };
        let mut upsert_req = router.structure_natural_language(
            &ctx,
            &mode_schema,
            recall_ctx.as_ref(),
            default_date,
        )?;
        let citation = source_citation.trim().to_string();
        let existing_count = self
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM nodes WHERE case_id = ?1 AND branch_id = 'main'",
                rusqlite::params![case_id],
                |r| r.get::<_, usize>(0),
            )
            .unwrap_or(0);
        let mut prev_id: Option<String> = None;
        for (i, node) in upsert_req.nodes.iter_mut().enumerate() {
            let prefix = &node.node_type[..1.min(node.node_type.len())];
            let new_id = format!("{prefix}-src-{:02}", existing_count + i + 1);
            if let Some(ref pid) = prev_id {
                node.causes = vec![format!("#{pid}")];
            } else {
                node.causes.clear();
            }
            node.id = new_id.clone();
            prev_id = Some(new_id);
            if !citation.is_empty() && !node.sources.contains(&citation) {
                node.sources.push(citation.clone());
            }
        }
        self.upsert(&upsert_req, source_channel)
    }

    pub fn overview(&self) -> Result<OverviewResponse> {
        let overview = self.db.overview()?;
        let mut stmt = self
            .db
            .connection()
            .prepare_cached("SELECT case_id, mode FROM cases ORDER BY case_id")?;
        let unknown_modes = stmt
            .query_map([], |r| {
                Ok(UnknownModeUse {
                    case_id: r.get(0)?,
                    mode: r.get(1)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?
            .into_iter()
            .filter(|u| !ModeSchema::is_known(&self.root, &u.mode))
            .collect();
        let source_inventory = self.source_inventory_summary(12)?;
        Ok(OverviewResponse {
            unknown_modes,
            source_inventory: Some(source_inventory),
            ..overview
        })
    }

    /// Lists free-form notes in the project's `sources/` tier along with size, mtime, and whether
    /// any mainline causal node already cites them via `@source:`.
    pub fn list_sources(
        &self,
        dir: Option<&str>,
        unextracted_only: bool,
        query: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SourceFileSummary>> {
        let scan = scan_source_tree(&self.root)?;
        let citations = self.db.source_citation_counts()?;
        let dir_prefix = dir
            .map(|d| d.trim().replace('\\', "/"))
            .map(|d| {
                d.trim_start_matches("sources/")
                    .trim_matches('/')
                    .to_string()
            })
            .filter(|d| !d.is_empty());
        let query_lower = query
            .map(|q| q.trim().to_lowercase())
            .filter(|q| !q.is_empty());

        let mut items: Vec<SourceFileSummary> = Vec::with_capacity(scan.files.len());
        for rel_path in scan.files {
            if let Some(ref prefix) = dir_prefix {
                let sub = rel_path.strip_prefix("sources/").unwrap_or(&rel_path);
                let prefix_slash = format!("{prefix}/");
                if sub != prefix && !sub.starts_with(&prefix_slash) {
                    continue;
                }
            }
            let citation_count = citations.get(&rel_path).copied().unwrap_or(0);
            let extracted = citation_count > 0;
            if unextracted_only && extracted {
                continue;
            }
            let title = Path::new(&rel_path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&rel_path)
                .to_string();
            if let Some(ref q) = query_lower {
                if !rel_path.to_lowercase().contains(q) && !title.to_lowercase().contains(q) {
                    continue;
                }
            }
            let (size_bytes, modified_at_ms) =
                Self::resolve_rel_path_in_root(&self.root, &rel_path)
                    .ok()
                    .and_then(|abs| fs::metadata(abs).ok())
                    .map(|meta| {
                        let mtime = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        (meta.len(), mtime)
                    })
                    .unwrap_or((0, 0));
            items.push(SourceFileSummary {
                rel_path,
                title,
                size_bytes,
                modified_at_ms,
                extracted,
                citation_count,
            });
        }

        items.sort_by(|a, b| {
            b.modified_at_ms
                .cmp(&a.modified_at_ms)
                .then_with(|| a.rel_path.cmp(&b.rel_path))
        });
        if limit > 0 && items.len() > limit {
            items.truncate(limit);
        }
        Ok(items)
    }

    pub fn source_inventory_summary(&self, recent_limit: usize) -> Result<SourceInventorySummary> {
        let all = self.list_sources(None, false, None, 0)?;
        let total_sources = all.len();
        let extracted_sources = all.iter().filter(|s| s.extracted).count();
        let unextracted_sources = total_sources.saturating_sub(extracted_sources);
        let recent_unextracted = all
            .into_iter()
            .filter(|s| !s.extracted)
            .take(recent_limit)
            .collect();
        Ok(SourceInventorySummary {
            total_sources,
            extracted_sources,
            unextracted_sources,
            recent_unextracted,
        })
    }

    /// Reads any logical vault document (`sources/...`, `cases/<slug>.md`, `principles/<slug>.md`),
    /// returning `(normalized_rel_path, content, truncated)` capped at `max_bytes`.
    pub fn read_document(
        &self,
        rel_path: &str,
        max_bytes: usize,
    ) -> Result<(String, String, bool)> {
        let clean_rel = rel_path.trim().replace('\\', "/");
        let abs_path = Self::resolve_rel_path_in_root(&self.root, &clean_rel)?;
        let text = fs::read_to_string(&abs_path).map_err(|_| {
            KeystaveError::InvalidInput(format!("Document `{clean_rel}` does not exist"))
        })?;
        let truncated = max_bytes > 0 && text.len() > max_bytes;
        let content = if truncated {
            let mut end = max_bytes.min(text.len());
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            text[..end].to_string()
        } else {
            text
        };
        Ok((clean_rel, content, truncated))
    }

    pub fn snapshot_hash(&self) -> Result<String> {
        self.db.snapshot_hash()
    }

    /// Rewrites matching `@source:` citations across `.keystave/cases/*.md` when a source file or
    /// directory is renamed or moved (`old_source_rel` -> `new_source_rel`, e.g. `"sources/old.md"` ->
    /// `"sources/sub/new.md"` or `"sources/old_dir"` -> `"sources/new_dir"` with `is_dir = true`).
    /// Preserves `#Lstart-Lend` line ranges, `"label"` suffixes and surrounding prose byte-for-byte,
    /// records `mutation_log` snapshots for Undo, and re-syncs modified cases into SQLite.
    pub fn rewrite_source_citations_on_move(
        &mut self,
        old_source_rel: &str,
        new_source_rel: &str,
        is_dir: bool,
        source_channel: &str,
    ) -> Result<usize> {
        let old_norm = old_source_rel.trim().trim_end_matches('/');
        let new_norm = new_source_rel.trim().trim_end_matches('/');
        if old_norm.is_empty() || new_norm.is_empty() || old_norm == new_norm {
            return Ok(0);
        }
        let cases_dir = self.root.join(".keystave").join("cases");
        if !cases_dir.is_dir() {
            return Ok(0);
        }
        let mut entries: Vec<PathBuf> = fs::read_dir(&cases_dir)?
            .filter_map(|e| e.ok().map(|d| d.path()))
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
            .collect();
        entries.sort();

        let mut updated_cases = 0usize;
        for case_path in entries {
            let previous_markdown = fs::read_to_string(&case_path)?;
            let Some(updated_markdown) =
                rewrite_case_source_citations(&previous_markdown, old_norm, new_norm, is_dir)
            else {
                continue;
            };
            let case_id = parse_case_markdown(&updated_markdown)
                .map(|doc| doc.frontmatter.case_id)
                .unwrap_or_else(|_| {
                    case_path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("case")
                        .to_string()
                });
            let rel_path = format!("cases/{case_id}.md");
            atomic_write_string(&case_path, &updated_markdown)?;
            let after_hash = blake3::hash(updated_markdown.as_bytes())
                .to_hex()
                .to_string();
            let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
            let summary = format!("Updated @source citations: {old_norm} -> {new_norm}");
            self.db.record_mutation(
                &mutation_id,
                &case_id,
                &rel_path,
                source_channel,
                &summary,
                &previous_markdown,
                &after_hash,
            )?;
            self.sync_file(&case_path)?;
            updated_cases += 1;
        }
        Ok(updated_cases)
    }
}

fn rewrite_case_source_citations(
    raw: &str,
    old_norm: &str,
    new_norm: &str,
    is_dir: bool,
) -> Option<String> {
    let dir_prefix = is_dir.then(|| format!("{old_norm}/"));
    let new_dir_prefix = is_dir.then(|| format!("{new_norm}/"));
    let mut changed = false;
    let mut out = String::with_capacity(raw.len() + 64);

    for chunk in raw.split_inclusive('\n') {
        let (line, ending) = if let Some(stripped) = chunk.strip_suffix("\r\n") {
            (stripped, "\r\n")
        } else if let Some(stripped) = chunk.strip_suffix('\n') {
            (stripped, "\n")
        } else {
            (chunk, "")
        };

        if let Some(rewritten) = rewrite_single_source_line(
            line,
            old_norm,
            new_norm,
            dir_prefix.as_deref(),
            new_dir_prefix.as_deref(),
        ) {
            changed = true;
            out.push_str(&rewritten);
            out.push_str(ending);
        } else {
            out.push_str(chunk);
        }
    }

    changed.then_some(out)
}

fn rewrite_single_source_line(
    line: &str,
    old_norm: &str,
    new_norm: &str,
    dir_prefix: Option<&str>,
    new_dir_prefix: Option<&str>,
) -> Option<String> {
    if !(line.starts_with("  - ") || line.starts_with("\t- ")) {
        return None;
    }
    let indent_len = line.find("- ")? + 2;
    let after_dash = &line[indent_len..];
    let ws_before_tag = after_dash.len() - after_dash.trim_start().len();
    let tag_slice = &after_dash[ws_before_tag..];
    let tag_len = if tag_slice.starts_with("@source:") {
        "@source:".len()
    } else if tag_slice.starts_with("source:") {
        "source:".len()
    } else {
        return None;
    };
    let after_tag_idx = indent_len + ws_before_tag + tag_len;
    let after_tag = &line[after_tag_idx..];
    let ws_after_tag = after_tag.len() - after_tag.trim_start().len();
    let val_idx = after_tag_idx + ws_after_tag;
    let val = &line[val_idx..];

    if let (Some(old_p), Some(new_p)) = (dir_prefix, new_dir_prefix) {
        if let Some(rest) = val.strip_prefix(old_p) {
            let mut next = String::with_capacity(line.len() + new_p.len());
            next.push_str(&line[..val_idx]);
            next.push_str(new_p);
            next.push_str(rest);
            return Some(next);
        }
        return None;
    }

    if let Some(rest) = val.strip_prefix(old_norm) {
        let boundary_ok = rest.is_empty()
            || rest.starts_with('#')
            || rest.chars().next().is_some_and(char::is_whitespace);
        if boundary_ok {
            let mut next = String::with_capacity(line.len() + new_norm.len());
            next.push_str(&line[..val_idx]);
            next.push_str(new_norm);
            next.push_str(rest);
            return Some(next);
        }
    }
    None
}

fn write_if_missing(path: &Path, content: &str) -> Result<()> {
    if !path.exists() {
        atomic_write_string(path, content)?;
    }
    Ok(())
}

fn write_private_if_missing(path: &Path, content: &str) -> Result<()> {
    if !path.exists() {
        write_private_file_atomic(path, content.as_bytes())?;
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
    }
    Ok(())
}

pub(crate) fn ensure_private_dir(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

pub(crate) fn write_private_file_atomic(target: &Path, bytes: &[u8]) -> Result<()> {
    static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("private");
    let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp_path = target.with_file_name(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));

    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp_path)?;
        if let Err(err) = f
            .write_all(bytes)
            .and_then(|()| f.sync_all())
            .and_then(|()| fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600)))
            .and_then(|()| fs::rename(&tmp_path, target))
        {
            let _ = fs::remove_file(&tmp_path);
            return Err(err.into());
        }
    }
    #[cfg(not(unix))]
    {
        if let Err(err) = fs::write(&tmp_path, bytes).and_then(|()| fs::rename(&tmp_path, target)) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err.into());
        }
    }
    Ok(())
}

fn atomic_write_string(path: &Path, content: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp_path = path.with_extension("md.tmp");
    fs::write(&tmp_path, content.as_bytes())?;
    fs::rename(&tmp_path, path)?;
    Ok(())
}

#[cfg(test)]
mod config_write_tests {
    use super::*;

    #[test]
    fn agent_permission_round_trips_and_tolerates_typos() {
        let tmp = tempfile::tempdir().expect("tempdir");
        Vault::init(tmp.path()).expect("init");
        assert_eq!(
            Vault::read_agent_permission_from_root(tmp.path()),
            DEFAULT_AGENT_PERMISSION
        );

        Vault::write_mcp_http_token_to_root(tmp.path(), "tok-agent").expect("token");
        Vault::write_agent_permission_to_root(tmp.path(), "confirm_writes").expect("write");
        assert_eq!(
            Vault::read_agent_permission_from_root(tmp.path()),
            "confirm_writes"
        );
        assert_eq!(
            Vault::read_mcp_http_token_from_root(tmp.path()).as_deref(),
            Some("tok-agent"),
            "other sections survive"
        );
        assert!(Vault::write_agent_permission_to_root(tmp.path(), "root").is_err());

        let config = tmp.path().join(".keystave/config.toml");
        let raw = fs::read_to_string(&config).unwrap();
        fs::write(&config, raw.replace("confirm_writes", "confirm_writez")).unwrap();
        assert_eq!(
            Vault::read_agent_permission_from_root(tmp.path()),
            DEFAULT_AGENT_PERMISSION,
            "an unknown level reads as the default"
        );
        assert_eq!(
            Vault::read_mcp_http_token_from_root(tmp.path()).as_deref(),
            Some("tok-agent"),
            "and does not break the rest of the file"
        );
    }

    #[test]
    fn default_theme_write_keeps_the_other_sections() {
        let tmp = tempfile::TempDir::new().expect("tempdir");
        Vault::write_mcp_http_token_to_root(tmp.path(), "tok-123").expect("write token");

        Vault::write_default_theme_to_root(tmp.path(), "oasis").expect("write theme");

        let raw = fs::read_to_string(tmp.path().join(".keystave").join("config.toml"))
            .expect("read config");
        let cfg: VaultConfigFile = toml::from_str(&raw).expect("parse config");
        assert_eq!(cfg.vault.default_theme, "oasis");
        assert_eq!(cfg.vault.default_mode, default_mode_id());
        assert_eq!(cfg.mcp.http_token, "tok-123");
    }

    #[test]
    fn default_theme_write_refuses_an_unparseable_config() {
        let tmp = tempfile::TempDir::new().expect("tempdir");
        let ks_dir = tmp.path().join(".keystave");
        fs::create_dir_all(&ks_dir).expect("mkdir");
        fs::write(ks_dir.join("config.toml"), "[vault\nbroken").expect("write broken config");

        assert!(Vault::write_default_theme_to_root(tmp.path(), "sky").is_err());
        let raw = fs::read_to_string(ks_dir.join("config.toml")).expect("read config");
        assert_eq!(raw, "[vault\nbroken");
    }

    #[test]
    fn colocated_init_keeps_root_clean_and_skips_tutorial_when_sources_exist() {
        let empty = tempfile::TempDir::new().expect("tempdir");
        let v_empty = Vault::init(empty.path()).expect("init empty");
        assert!(!empty.path().join("cases").exists());
        assert!(!empty.path().join("principles").exists());
        assert!(!empty.path().join("sources").exists());
        assert!(!empty.path().join(".gitignore").exists());
        assert!(empty.path().join(".keystave/.gitignore").is_file());
        assert!(empty
            .path()
            .join(".keystave/cases/getting-started.md")
            .is_file());
        assert_eq!(v_empty.overview().expect("overview").total_cases, 1);

        let existing = tempfile::TempDir::new().expect("tempdir");
        fs::create_dir_all(existing.path().join("docs/arch")).expect("mkdir");
        fs::write(existing.path().join("docs/arch/rfc.md"), "# RFC\n").expect("write note");
        fs::create_dir_all(existing.path().join("empty-drafts")).expect("mkdir empty");
        fs::write(existing.path().join(".gitignore"), "ignored_dir/\n").expect("write gitignore");
        fs::create_dir_all(existing.path().join("ignored_dir")).expect("mkdir ignored");
        fs::write(existing.path().join("ignored_dir/skip.md"), "# Skip\n").expect("write ignored");

        let v_existing = Vault::init(existing.path()).expect("init existing");
        assert!(
            !existing
                .path()
                .join(".keystave/cases/getting-started.md")
                .exists(),
            "existing source folder must not receive tutorial noise"
        );
        assert_eq!(v_existing.overview().expect("overview").total_cases, 0);

        let scan = scan_source_tree(existing.path()).expect("scan");
        assert_eq!(scan.files, vec!["sources/docs/arch/rfc.md"]);
        assert_eq!(scan.dirs, vec!["docs", "docs/arch", "empty-drafts"]);
    }

    #[test]
    fn source_citation_rewriter_handles_file_and_folder_moves_with_undo() {
        let tmp = tempfile::TempDir::new().expect("tempdir");
        let mut vault = Vault::init_bare(tmp.path()).expect("init");
        vault
            .upsert(
                &UpsertCaseRequest {
                    case_id: "arch-review".to_string(),
                    case_meta: None,
                    branch_id: MAIN_BRANCH.to_string(),
                    section_heading: Some("Notes".to_string()),
                    nodes: vec![UpsertNodeInput {
                        id: "f-01".to_string(),
                        node_type: "fact".to_string(),
                        event_time: Some("2026-06-01".to_string()),
                        entities: vec![],
                        is_folded: Some(false),
                        recorded_at: None,
                        invalidated_at: None,
                        content: "RFC cited".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![
                            "sources/drafts/rfc.md#L10-L24 \"Storage section\"".to_string(),
                            "sources/drafts/rfc.md.bak#L1-L2".to_string(),
                        ],
                    }],
                },
                "test",
            )
            .expect("upsert");

        let changed = vault
            .rewrite_source_citations_on_move(
                "sources/drafts/rfc.md",
                "sources/specs/v2/rfc-final.md",
                false,
                "hud:move",
            )
            .expect("rewrite file");
        assert_eq!(changed, 1);
        let recalled = vault
            .recall(&RecallRequest {
                case_ids: vec!["arch-review".to_string()],
                ..Default::default()
            })
            .expect("recall");
        assert_eq!(
            recalled.nodes[0].sources,
            vec![
                "sources/specs/v2/rfc-final.md#L10-L24 \"Storage section\"".to_string(),
                "sources/drafts/rfc.md.bak#L1-L2".to_string(),
            ]
        );

        let dir_changed = vault
            .rewrite_source_citations_on_move(
                "sources/specs",
                "sources/published/specs",
                true,
                "hud:move",
            )
            .expect("rewrite dir");
        assert_eq!(dir_changed, 1);
        let recalled2 = vault
            .recall(&RecallRequest {
                case_ids: vec!["arch-review".to_string()],
                ..Default::default()
            })
            .expect("recall after dir move");
        assert_eq!(
            recalled2.nodes[0].sources[0],
            "sources/published/specs/v2/rfc-final.md#L10-L24 \"Storage section\""
        );

        vault.undo().expect("undo dir rewrite");
        let recalled3 = vault
            .recall(&RecallRequest {
                case_ids: vec!["arch-review".to_string()],
                ..Default::default()
            })
            .expect("recall after undo");
        assert_eq!(
            recalled3.nodes[0].sources[0],
            "sources/specs/v2/rfc-final.md#L10-L24 \"Storage section\""
        );
    }
}
