use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::ast::{
    is_valid_node_id, normalize_kind, normalize_node_id, parse_case_markdown,
    parse_principles_markdown, parse_what_if_markdown, remove_or_redirect_node_in_case_markdown,
    render_what_if_markdown, weave_invalidation_into_case_markdown,
    weave_revalidation_into_case_markdown, weave_upsert_into_case_markdown,
    weave_upsert_into_principles_markdown, AstNode, CaseMetaPatch, ParsedWhatIfDoc, PrincipleItem,
    UpsertNodeInput, WhatIfFrontmatter,
};
use crate::clock::{local_today, resolve_recorded_at};
use crate::error::{KeystaveError, Result};
use crate::format_versions::{PROJECT_CONFIG_SCHEMA, PROJECT_FORMAT};
use crate::graph::{
    BranchWhatIfRequest, BranchWhatIfResponse, GraphDb, InvalidateRequest, InvalidateResponse,
    MutationFileSnapshot, OverviewResponse, RecallRequest, RecallResponse, RevalidateRequest,
    RevalidateResponse, SchemaFinding, SourceFileSummary, SourceInventorySummary, MAIN_BRANCH,
};
use crate::mode::{
    is_valid_mode_id, normalize_kind_key, KindSpec, LocalizedText, ModeSchema, NodeClass,
    BUILTIN_MODE_IDS,
};
use crate::templates;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultConfigFile {
    #[serde(default = "default_config_schema")]
    pub schema: u32,
    #[serde(default)]
    pub vault: VaultSection,
    #[serde(default)]
    pub router: RouterSection,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub project_api_keys: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "McpSection::is_empty")]
    pub mcp: McpSection,
    #[serde(default, skip_serializing_if = "AgentSection::is_default")]
    pub agent: AgentSection,
}

fn default_config_schema() -> u32 {
    PROJECT_CONFIG_SCHEMA
}

pub const AGENT_PERMISSION_LEVELS: [&str; 4] =
    ["read_only", "confirm_writes", "confirm_risky", "autonomous"];
pub const DEFAULT_AGENT_PERMISSION: &str = "confirm_risky";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentSection {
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

    pub fn level(&self) -> &'static str {
        let raw = self.permission.trim();
        AGENT_PERMISSION_LEVELS
            .into_iter()
            .find(|level| *level == raw)
            .unwrap_or(DEFAULT_AGENT_PERMISSION)
    }
}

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

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpSection {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub http_token: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub permission: String,
}

impl McpSection {
    pub fn is_empty(&self) -> bool {
        self.http_token.trim().is_empty() && self.permission.trim().is_empty()
    }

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

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpsertPrincipleInput {
    pub id: String,
    #[serde(default = "default_principle_kind", alias = "node_type")]
    pub kind: String,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub derived_from: Vec<String>,
}

fn default_principle_kind() -> String {
    "principle".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpsertCaseRequest {
    #[serde(default)]
    pub case_id: String,
    #[serde(default)]
    pub case_meta: Option<CaseMetaPatch>,
    #[serde(default = "default_branch")]
    pub branch_id: String,
    #[serde(default)]
    pub section_heading: Option<String>,
    #[serde(default)]
    pub nodes: Vec<UpsertNodeInput>,
    #[serde(default)]
    pub principles_file: Option<String>,
    #[serde(default)]
    pub principles: Vec<UpsertPrincipleInput>,
    #[serde(default)]
    pub promote_node_ids: Vec<String>,
    /// Set by structured UI node edits when the caller intentionally replaces all edges of a node
    /// (including clearing its last edge). Defaults to `false` for MCP/agent tool calls.
    #[serde(default)]
    pub allow_replace_edges: bool,
}

fn default_branch() -> String {
    MAIN_BRANCH.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertCaseResponse {
    pub case_id: String,
    pub file_path: String,
    pub upserted_node_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub upserted_principle_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unclassified_kinds: Vec<String>,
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

/// Non-destructive impact preview of switching or customizing a project's domain mode.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModeChangePreview {
    pub target_mode_id: String,
    pub valid: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    pub total_nodes: usize,
    pub newly_classified: usize,
    pub class_changed: usize,
    pub becoming_unclassified: usize,
    pub remaining_unclassified: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceTreeScan {
    pub files: Vec<String>,
    pub dirs: Vec<String>,
}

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

        if let Some(rest) = norm.strip_prefix("what-if/") {
            if rest.is_empty()
                || rest.contains('/')
                || rest.starts_with('.')
                || rest == ".."
                || !rest.ends_with(".md")
            {
                return Err(KeystaveError::InvalidInput(format!(
                    "invalid what-if path '{rel_path}'"
                )));
            }
            let candidate = root.join(".keystave").join("what-if").join(rest);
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
        if let Some(rest) = rel_str.strip_prefix(".keystave/what-if/") {
            return (!rest.is_empty()
                && !rest.contains('/')
                && !rest.starts_with('.')
                && rest.ends_with(".md"))
            .then(|| format!("what-if/{rest}"));
        }
        if rel
            .components()
            .any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
        {
            return None;
        }
        Self::is_supported_source_extension(abs_path).then(|| format!("sources/{rel_str}"))
    }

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
            let tutorial =
                templates::TUTORIAL_CASE_MD.replace("{{TODAY}}", &crate::clock::local_today());
            let path = cases_dir.join(format!("{}.md", templates::TUTORIAL_CASE_ID));
            atomic_write_string(&path, &tutorial)?;
            vault.sync_file(&path)?;
        }
        Ok(vault)
    }

    pub fn init_bare(root: impl AsRef<Path>) -> Result<Self> {
        let raw_root = root.as_ref().to_path_buf();
        fs::create_dir_all(&raw_root)?;
        let root = fs::canonicalize(&raw_root).unwrap_or(raw_root);
        let ks_dir = root.join(".keystave");
        let modes_dir = ks_dir.join("modes");
        let themes_dir = ks_dir.join("themes");
        let principles_dir = ks_dir.join("principles");
        let cases_dir = ks_dir.join("cases");
        let what_if_dir = ks_dir.join("what-if");

        fs::create_dir_all(&modes_dir)?;
        fs::create_dir_all(&themes_dir)?;
        fs::create_dir_all(&principles_dir)?;
        fs::create_dir_all(&cases_dir)?;
        fs::create_dir_all(&what_if_dir)?;

        ensure_managed_keystave_gitignore(&ks_dir.join(".gitignore"))?;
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
            "description": "",
            "keystave": {
                "format": PROJECT_FORMAT,
                "written_by": env!("CARGO_PKG_VERSION"),
            }
        }))
        .unwrap_or_default();
        write_if_missing(
            &ks_dir.join("project.json"),
            &format!("{default_project_meta}\n"),
        )?;

        for id in BUILTIN_MODE_IDS {
            Self::snapshot_mode_if_missing(&root, id)?;
        }

        write_if_missing(
            &principles_dir.join("core-principles.md"),
            templates::EMPTY_PRINCIPLES_MD,
        )?;

        let mut vault = Self::open(&root)?;
        vault.sync_all()?;
        Ok(vault)
    }

    /// Writes a flattened mode snapshot into `<root>/.keystave/modes/<mode_id>.yml` if missing
    /// (from built-in catalog or `~/.keystave/modes/<mode_id>.yml` library).
    pub fn snapshot_mode_if_missing(root: &Path, mode_id: &str) -> Result<()> {
        let home = crate::mcp::resolve_keystave_home_dir();
        Self::snapshot_mode_if_missing_with_home(root, mode_id, home.as_deref())
    }

    pub fn snapshot_mode_if_missing_with_home(
        root: &Path,
        mode_id: &str,
        home_dir: Option<&Path>,
    ) -> Result<()> {
        let target = root
            .join(".keystave")
            .join("modes")
            .join(format!("{mode_id}.yml"));
        if target.exists() {
            return Ok(());
        }
        if BUILTIN_MODE_IDS.contains(&mode_id) {
            let snap = ModeSchema::builtin_snapshot_yaml(mode_id)?;
            atomic_write_string(&target, &snap)?;
            return Ok(());
        }
        if let Some(home) = home_dir {
            let lib_file = home.join("modes").join(format!("{mode_id}.yml"));
            if lib_file.is_file() {
                let raw = fs::read_to_string(&lib_file)?;
                let hash = &blake3::hash(raw.as_bytes()).to_hex().to_string()[..12];
                let resolved =
                    ModeSchema::parse_and_resolve_yaml_with_home(&raw, Some(root), Some(home))?;
                let snap = resolved
                    .to_flattened_snapshot_yaml(Some(format!("library:{mode_id}@{hash}")))?;
                atomic_write_string(&target, &snap)?;
            }
        }
        Ok(())
    }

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

        let sqlite_path = ks_dir.join("graph.sqlite");
        let db = GraphDb::open(&sqlite_path)?;
        let needs_sync = db.needs_initial_sync;

        let mut vault = Self {
            root,
            config,
            db,
            mode_cache: std::collections::BTreeMap::new(),
        };
        if !vault.is_read_only_newer_format() {
            let _ =
                ensure_managed_keystave_gitignore(&vault.root.join(".keystave").join(".gitignore"));
        }
        if needs_sync {
            vault.sync_all()?;
        }
        Ok(vault)
    }

    /// Reads the single project-level domain mode ID from `.keystave/project.json` (falling back to
    /// `config.vault.default_mode`).
    pub fn active_mode_id(&self) -> String {
        let meta_path = self.root.join(".keystave").join("project.json");
        if let Ok(raw) = fs::read_to_string(&meta_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(m) = val
                    .get("mode")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return m.to_string();
                }
            }
        }
        self.config.vault.default_mode.clone()
    }

    /// Whether any project persistence artifact (`graph.sqlite`, `project.json`, `config.toml`, or
    /// the active `.keystave/modes/<id>.yml`) declares a format/schema version higher than this build.
    pub fn is_read_only_newer_format(&self) -> bool {
        if self.db.is_read_only_newer_version() || self.config.schema > PROJECT_CONFIG_SCHEMA {
            return true;
        }
        let meta_path = self.root.join(".keystave").join("project.json");
        if let Ok(raw) = fs::read_to_string(&meta_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(fmt_ver) = val
                    .get("keystave")
                    .and_then(|k| k.get("format"))
                    .and_then(|f| f.as_u64())
                {
                    if fmt_ver > PROJECT_FORMAT as u64 {
                        return true;
                    }
                }
            }
        }
        let mode_id = self.active_mode_id();
        if ModeSchema::load_from_vault(&self.root, &mode_id)
            .is_ok_and(|schema| schema.read_only_newer_schema)
        {
            return true;
        }
        false
    }

    fn check_writable(&self) -> Result<()> {
        if self.is_read_only_newer_format() {
            return Err(KeystaveError::InvalidInput(
                "Project was written by a newer version of Keystave and is opened read-only; upgrade Keystave to modify it.".to_string(),
            ));
        }
        Ok(())
    }

    pub fn active_mode_schema(&mut self) -> Result<ModeSchema> {
        let mode_id = self.active_mode_id();
        self.get_mode_schema(&mode_id)
    }

    pub fn invalidate_mode_cache(&mut self) {
        self.mode_cache.clear();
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
        let (schema, vault, project_api_keys, mcp, agent) = match existing {
            Some(cfg) => (
                cfg.schema,
                cfg.vault,
                cfg.project_api_keys,
                cfg.mcp,
                cfg.agent,
            ),
            None => (
                PROJECT_CONFIG_SCHEMA,
                vault_section.clone(),
                std::collections::BTreeMap::new(),
                McpSection::default(),
                AgentSection::default(),
            ),
        };
        Self::write_config_file_in_ks_dir(
            ks_dir,
            &VaultConfigFile {
                schema,
                vault,
                router: router.clone(),
                project_api_keys,
                mcp,
                agent,
            },
        )
    }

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

    pub fn read_mcp_http_token_from_root(root: &Path) -> Option<String> {
        Self::read_mcp_http_token_from_ks_dir(&root.join(".keystave"))
    }

    pub fn read_mcp_http_token_from_ks_dir(ks_dir: &Path) -> Option<String> {
        let raw = fs::read_to_string(ks_dir.join("config.toml")).ok()?;
        let token = toml::from_str::<VaultConfigFile>(&raw).ok()?.mcp.http_token;
        let token = token.trim();
        (!token.is_empty()).then(|| token.to_string())
    }

    pub fn write_mcp_http_token_to_root(root: &Path, token: &str) -> Result<()> {
        Self::write_mcp_http_token_to_ks_dir(&root.join(".keystave"), token)
    }

    pub fn write_mcp_http_token_to_ks_dir(ks_dir: &Path, token: &str) -> Result<()> {
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        cfg.mcp.http_token = token.trim().to_string();
        Self::write_config_file_in_ks_dir(ks_dir, &cfg)
    }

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

    pub fn read_explicit_mcp_permission_from_ks_dir(ks_dir: &Path) -> Option<&'static str> {
        let raw = fs::read_to_string(ks_dir.join("config.toml")).ok()?;
        let cfg = toml::from_str::<VaultConfigFile>(&raw).ok()?;
        crate::McpPermission::parse(&cfg.mcp.permission).map(crate::McpPermission::as_str)
    }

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

    pub fn read_default_theme_from_ks_dir(ks_dir: &Path) -> Option<String> {
        let raw = fs::read_to_string(ks_dir.join("config.toml")).ok()?;
        let theme = toml::from_str::<VaultConfigFile>(&raw)
            .ok()?
            .vault
            .default_theme;
        let trimmed = theme.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    }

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
                if self.sync_file_inner(&path, false)? {
                    cases_synced += 1;
                }
            }
        }

        let _ = self.sync_what_if_branches()?;

        Ok((cases_synced, principles_synced))
    }

    /// Replays all `.keystave/what-if/*.md` files over the current `main` baseline in SQLite and
    /// drops any SQLite `what-if/*` branch whose file was deleted on disk.
    pub fn sync_what_if_branches(&mut self) -> Result<usize> {
        let what_if_dir = self.root.join(".keystave").join("what-if");
        let mut disk_files: Vec<PathBuf> = if what_if_dir.is_dir() {
            let mut list: Vec<PathBuf> = fs::read_dir(&what_if_dir)?
                .filter_map(|e| e.ok().map(|d| d.path()))
                .filter(|p| {
                    p.extension().and_then(|s| s.to_str()) == Some("md")
                        && p.file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| !n.starts_with('.'))
                })
                .collect();
            list.sort();
            list
        } else {
            Vec::new()
        };

        let mut on_disk_branches: BTreeSet<String> = BTreeSet::new();
        let mut parsed_docs: Vec<ParsedWhatIfDoc> = Vec::with_capacity(disk_files.len());
        for path in disk_files.drain(..) {
            let Ok(raw) = fs::read_to_string(&path) else {
                continue;
            };
            let Ok(mut doc) = parse_what_if_markdown(&raw) else {
                continue;
            };
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                if doc.frontmatter.branch.trim().is_empty() || doc.frontmatter.branch == "what-if/"
                {
                    doc.frontmatter.branch = format!("what-if/{stem}");
                }
            }
            on_disk_branches.insert(doc.frontmatter.branch.clone());
            parsed_docs.push(doc);
        }

        for existing_branch in self.db.what_if_branch_ids()? {
            if !on_disk_branches.contains(&existing_branch) {
                let _ = self.db.forget_what_if_branch(&existing_branch)?;
            }
        }

        if parsed_docs.is_empty() {
            return Ok(0);
        }
        let mode_schema = self.active_mode_schema()?;
        let count = parsed_docs.len();
        for doc in &parsed_docs {
            self.db.sync_what_if_doc(doc, &mode_schema)?;
        }
        Ok(count)
    }

    pub fn sync_file(&mut self, file_path: &Path) -> Result<bool> {
        self.sync_file_inner(file_path, true)
    }

    fn sync_file_inner(&mut self, file_path: &Path, replay_what_if: bool) -> Result<bool> {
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
        } else if rel_path.starts_with("what-if/") {
            let doc = parse_what_if_markdown(&raw)?;
            let mode_schema = self.active_mode_schema()?;
            self.db.sync_what_if_doc(&doc, &mode_schema)?;
            Ok(true)
        } else if rel_path.starts_with(".keystave/project.json")
            || rel_path.starts_with(".keystave/modes/")
            || rel_path.starts_with(".keystave/config.toml")
        {
            Ok(false)
        } else {
            let doc = parse_case_markdown(&raw)?;
            let mode_schema = self.active_mode_schema()?;
            let changed = self
                .db
                .sync_case_doc(&rel_path, &content_hash, &doc, &mode_schema)?;
            if changed && replay_what_if {
                let _ = self.sync_what_if_branches();
            }
            Ok(changed)
        }
    }

    pub fn rebuild(&mut self) -> Result<RebuildStats> {
        let start = Instant::now();
        let ks_dir = self.root.join(".keystave");
        let sqlite_path = ks_dir.join("graph.sqlite");
        let wal_path = ks_dir.join("graph.sqlite-wal");
        let shm_path = ks_dir.join("graph.sqlite-shm");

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
        self.invalidate_mode_cache();
        let (cases_synced, principles_synced) = self.sync_all()?;
        let snapshot_hash = self.db.snapshot_hash()?;

        Ok(RebuildStats {
            cases_synced,
            principles_synced,
            snapshot_hash,
            elapsed_micros: start.elapsed().as_micros(),
        })
    }

    pub fn upsert(
        &mut self,
        req: &UpsertCaseRequest,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        self.check_writable()?;
        let start = Instant::now();
        let branch = req.branch_id.trim();
        if !branch.is_empty() && branch != MAIN_BRANCH {
            return self.upsert_into_what_if(req, branch, start);
        }

        if req.case_id.trim().is_empty() && req.principles.is_empty() {
            return Err(KeystaveError::InvalidInput(
                "UpsertCaseRequest requires `case_id` (or `principles`)".to_string(),
            ));
        }

        let mode_schema = self.active_mode_schema()?;
        if mode_schema.read_only_newer_schema {
            return Err(KeystaveError::InvalidInput(format!(
                "Mode `{}` uses a newer schema version and is read-only",
                mode_schema.id
            )));
        }

        let mut snapshots: Vec<MutationFileSnapshot> = Vec::new();
        let mut upserted_node_ids = Vec::new();
        let mut upserted_principle_ids = Vec::new();
        let mut unclassified_set: BTreeSet<String> = BTreeSet::new();
        let mut primary_rel_path = String::new();
        let mut after_hash = String::new();

        // 1. Optional case upsert + optional candidate promotion from this case
        if !req.case_id.trim().is_empty()
            && (!req.nodes.is_empty()
                || req.case_meta.is_some()
                || !req.promote_node_ids.is_empty())
        {
            let case_file = self
                .root
                .join(".keystave")
                .join("cases")
                .join(format!("{}.md", req.case_id));
            let rel_path = format!("cases/{}.md", req.case_id);
            primary_rel_path = rel_path.clone();

            let previous_markdown = if case_file.exists() {
                Some(fs::read_to_string(&case_file)?)
            } else {
                None
            };
            if !req.allow_replace_edges {
                if let Some(raw) = previous_markdown.as_deref() {
                    refuse_dropping_edges(raw, &req.nodes)?;
                }
            }
            let previous_doc = previous_markdown
                .as_deref()
                .and_then(|raw| parse_case_markdown(raw).ok());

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
                    let resolved = mode_schema.resolve_kind(&input.kind);
                    if resolved.class == NodeClass::Unclassified {
                        unclassified_set.insert(resolved.kind.clone());
                    }
                    input.into_ast_node(resolved.maturity_default, req.section_heading.clone())
                })
                .collect();

            upserted_node_ids = ast_nodes.iter().map(|n| n.id.clone()).collect();

            let mut updated_markdown = weave_upsert_into_case_markdown(
                previous_markdown.as_deref(),
                &req.case_id,
                req.case_meta.as_ref(),
                req.section_heading.as_deref(),
                &ast_nodes,
            )?;

            // Handle inline promotion of candidate nodes from this case into `principles/core-principles.md`
            let mut promoted_items: Vec<PrincipleItem> = Vec::new();
            if !req.promote_node_ids.is_empty() {
                let parsed_for_promote = parse_case_markdown(&updated_markdown)?;
                for raw_pid in &req.promote_node_ids {
                    let clean_pid = normalize_node_id(raw_pid);
                    if let Some(cand) = parsed_for_promote.nodes.iter().find(|n| n.id == clean_pid)
                    {
                        let new_prin_id = if clean_pid.starts_with("prin-") {
                            clean_pid.clone()
                        } else {
                            format!("prin-{clean_pid}")
                        };
                        let mut derived: Vec<String> = cand
                            .edge_groups
                            .iter()
                            .filter(|eg| {
                                eg.relation.polarity() == crate::ast::EdgePolarity::Positive
                            })
                            .flat_map(|eg| eg.target_ids.iter().cloned())
                            .collect();
                        if derived.is_empty() {
                            derived.push(req.case_id.clone());
                        }
                        let title: String = cand.content.chars().take(32).collect();
                        promoted_items.push(PrincipleItem {
                            id: new_prin_id.clone(),
                            kind: cand.kind.clone(),
                            title,
                            tags: parsed_for_promote.frontmatter.tags.clone(),
                            derived_from: derived,
                            content: cand.content.clone(),
                            line_number: 0,
                        });
                        updated_markdown = remove_or_redirect_node_in_case_markdown(
                            &updated_markdown,
                            &clean_pid,
                            Some(&new_prin_id),
                        )?;
                    }
                }
            }

            snapshots.push(MutationFileSnapshot {
                rel_path: rel_path.clone(),
                previous_markdown: previous_markdown.clone(),
            });

            atomic_write_string(&case_file, &updated_markdown)?;
            after_hash = blake3::hash(updated_markdown.as_bytes())
                .to_hex()
                .to_string();
            let parsed_doc = parse_case_markdown(&updated_markdown)?;
            self.db
                .sync_case_doc(&rel_path, &after_hash, &parsed_doc, &mode_schema)?;
            let _ = self.sync_what_if_branches();

            if !promoted_items.is_empty() {
                let target_pset = req
                    .principles_file
                    .as_deref()
                    .map(|s| s.trim().trim_end_matches(".md"))
                    .filter(|s| !s.is_empty() && !s.contains('/') && !s.starts_with('.'))
                    .unwrap_or("core-principles");
                let prin_ids = self.write_principle_items_with_snapshot(
                    target_pset,
                    &promoted_items,
                    &mut snapshots,
                )?;
                upserted_principle_ids.extend(prin_ids);
            }
        }

        // 2. Optional direct `principles` upsert into `principles/<principles_file>.md`
        if !req.principles.is_empty() {
            let target_pset = req
                .principles_file
                .as_deref()
                .map(|s| s.trim().trim_end_matches(".md"))
                .filter(|s| !s.is_empty() && !s.contains('/') && !s.starts_with('.'))
                .unwrap_or("core-principles");
            let items: Vec<PrincipleItem> = req
                .principles
                .iter()
                .map(|p| PrincipleItem {
                    id: normalize_node_id(&p.id),
                    kind: normalize_kind(&p.kind),
                    title: p.title.clone(),
                    tags: p.tags.clone(),
                    derived_from: p.derived_from.clone(),
                    content: p.content.clone(),
                    line_number: 0,
                })
                .collect();
            let prin_ids =
                self.write_principle_items_with_snapshot(target_pset, &items, &mut snapshots)?;
            if primary_rel_path.is_empty() {
                primary_rel_path = format!("principles/{target_pset}.md");
                after_hash = blake3::hash(prin_ids.join(",").as_bytes())
                    .to_hex()
                    .to_string();
            }
            upserted_principle_ids.extend(prin_ids);
        }

        let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
        let first_prev = snapshots
            .first()
            .and_then(|s| s.previous_markdown.as_deref())
            .unwrap_or("");
        let summary = if !upserted_node_ids.is_empty() && !upserted_principle_ids.is_empty() {
            format!(
                "Upserted {} node(s) into {} and {} principle(s)",
                upserted_node_ids.len(),
                req.case_id,
                upserted_principle_ids.len()
            )
        } else if !upserted_principle_ids.is_empty() {
            format!("Upserted {} principle(s)", upserted_principle_ids.len())
        } else {
            format!(
                "Upserted {} node(s) into {}",
                upserted_node_ids.len(),
                req.case_id
            )
        };
        let mut_case_id = if req.case_id.trim().is_empty() {
            "principles"
        } else {
            req.case_id.as_str()
        };

        self.db.record_mutation_with_snapshots(
            &mutation_id,
            mut_case_id,
            &primary_rel_path,
            source_channel,
            &summary,
            first_prev,
            &snapshots,
            &after_hash,
            "",
        )?;

        Ok(UpsertCaseResponse {
            case_id: req.case_id.clone(),
            file_path: primary_rel_path,
            upserted_node_ids,
            upserted_principle_ids,
            unclassified_kinds: unclassified_set.into_iter().collect(),
            mutation_id,
            sync_elapsed_micros: start.elapsed().as_micros(),
        })
    }

    fn write_principle_items_with_snapshot(
        &mut self,
        principles_set: &str,
        items: &[PrincipleItem],
        snapshots: &mut Vec<MutationFileSnapshot>,
    ) -> Result<Vec<String>> {
        let rel_path = format!("principles/{principles_set}.md");
        let abs_path = Self::resolve_rel_path_in_root(&self.root, &rel_path)?;
        let prev = abs_path
            .exists()
            .then(|| fs::read_to_string(&abs_path))
            .transpose()?;
        if !snapshots.iter().any(|s| s.rel_path == rel_path) {
            snapshots.push(MutationFileSnapshot {
                rel_path: rel_path.clone(),
                previous_markdown: prev.clone(),
            });
        }
        let updated =
            weave_upsert_into_principles_markdown(prev.as_deref(), principles_set, items)?;
        atomic_write_string(&abs_path, &updated)?;
        let hash = blake3::hash(updated.as_bytes()).to_hex().to_string();
        let parsed = parse_principles_markdown(&updated)?;
        self.db.sync_principles_doc(&rel_path, &hash, &parsed)?;
        Ok(items.iter().map(|i| normalize_node_id(&i.id)).collect())
    }

    pub fn invalidate(
        &mut self,
        req: &InvalidateRequest,
        source_channel: &str,
    ) -> Result<InvalidateResponse> {
        self.check_writable()?;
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
            let mode_schema = self.active_mode_schema()?;
            self.db
                .sync_case_doc(&rel_path, &after_hash, &parsed_doc, &mode_schema)?;
            let _ = self.sync_what_if_branches();
        }

        Ok(res)
    }

    pub fn revalidate(
        &mut self,
        req: &RevalidateRequest,
        source_channel: &str,
    ) -> Result<RevalidateResponse> {
        self.check_writable()?;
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
            let mode_schema = self.active_mode_schema()?;
            self.db
                .sync_case_doc(&rel_path, &after_hash, &parsed_doc, &mode_schema)?;
            let _ = self.sync_what_if_branches();
        }

        Ok(res)
    }

    /// Removes a mainline node (and cleans up intra-case edge references to it) from `cases/<case_id>.md`
    /// with an undoable `mutation_log` snapshot.
    pub fn delete_case_node(
        &mut self,
        case_id: &str,
        node_id: &str,
        source_channel: &str,
    ) -> Result<UndoResponse> {
        self.check_writable()?;
        let clean_case = case_id.trim();
        let clean_id = normalize_node_id(node_id);
        if clean_case.is_empty() || clean_id.is_empty() {
            return Err(KeystaveError::InvalidInput(
                "delete_case_node requires non-empty case_id and node_id".to_string(),
            ));
        }
        let rel_path = format!("cases/{clean_case}.md");
        let case_file = Self::resolve_rel_path_in_root(&self.root, &rel_path)?;
        if !case_file.exists() {
            return Err(KeystaveError::CaseNotFound(clean_case.to_string()));
        }
        let previous_markdown = fs::read_to_string(&case_file)?;
        let parsed_before = parse_case_markdown(&previous_markdown)?;
        if !parsed_before
            .nodes
            .iter()
            .any(|n| normalize_node_id(&n.id) == clean_id)
        {
            return Err(KeystaveError::NodeNotFound(clean_id));
        }
        let updated_markdown =
            remove_or_redirect_node_in_case_markdown(&previous_markdown, &clean_id, None)?;
        atomic_write_string(&case_file, &updated_markdown)?;
        let after_hash = blake3::hash(updated_markdown.as_bytes())
            .to_hex()
            .to_string();
        let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
        let summary = format!("Deleted #{clean_id} from {clean_case}");
        let snapshots = vec![MutationFileSnapshot {
            rel_path: rel_path.clone(),
            previous_markdown: Some(previous_markdown.clone()),
        }];
        self.db.record_mutation_with_snapshots(
            &mutation_id,
            clean_case,
            &rel_path,
            source_channel,
            &summary,
            &previous_markdown,
            &snapshots,
            &after_hash,
            "",
        )?;
        let parsed_after = parse_case_markdown(&updated_markdown)?;
        let mode_schema = self.active_mode_schema()?;
        self.db
            .sync_case_doc(&rel_path, &after_hash, &parsed_after, &mode_schema)?;
        let _ = self.sync_what_if_branches();

        Ok(UndoResponse {
            mutation_id,
            case_id: clean_case.to_string(),
            file_path: rel_path,
        })
    }

    pub fn undo(&mut self) -> Result<UndoResponse> {
        self.undo_mutation(None)
    }

    pub fn undo_mutation(&mut self, mutation_id: Option<&str>) -> Result<UndoResponse> {
        self.check_writable()?;
        let Some((
            mutation_id,
            case_id,
            rel_file_path,
            previous_markdown,
            source_channel,
            what_if_snapshot_json,
            file_snapshots,
        )) = self.db.pop_undoable_mutation_full(mutation_id)?
        else {
            return Err(KeystaveError::NothingToUndo);
        };

        let is_legacy_what_if_discard = file_snapshots.is_empty()
            && (source_channel == "what-if:discard" || source_channel == "what-if-discard");

        if !is_legacy_what_if_discard {
            let mut mode_files_restored = false;
            if !file_snapshots.is_empty() {
                for snap in &file_snapshots {
                    if snap.rel_path == ".keystave/project.json"
                        || snap.rel_path.starts_with(".keystave/modes/")
                    {
                        mode_files_restored = true;
                    }
                    let target_path = Self::resolve_rel_path_in_root(&self.root, &snap.rel_path)
                        .unwrap_or_else(|_| self.root.join(&snap.rel_path));
                    match &snap.previous_markdown {
                        None => {
                            if target_path.exists() {
                                fs::remove_file(&target_path)?;
                            }
                            let _ = self.db.forget_document(&snap.rel_path);
                        }
                        Some(prev_content) => {
                            atomic_write_string(&target_path, prev_content)?;
                            self.sync_file(&target_path)?;
                        }
                    }
                }
            } else {
                let target_path = Self::resolve_rel_path_in_root(&self.root, &rel_file_path)
                    .unwrap_or_else(|_| self.root.join(&rel_file_path));
                if previous_markdown.is_empty() {
                    if target_path.exists() {
                        fs::remove_file(&target_path)?;
                    }
                    let _ = self.db.forget_document(&rel_file_path);
                } else {
                    atomic_write_string(&target_path, &previous_markdown)?;
                    self.sync_file(&target_path)?;
                }
            }
            if mode_files_restored {
                self.invalidate_mode_cache();
                if let Ok(schema) = self.active_mode_schema() {
                    self.db.reclassify_nodes_with_mode(&schema)?;
                }
                let _ = self.sync_what_if_branches();
            }
        }

        if !what_if_snapshot_json.trim().is_empty() && file_snapshots.is_empty() {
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

    pub fn grounds_of(
        &self,
        branch_id: &str,
        target_node_id: &str,
    ) -> Result<Vec<crate::graph::RecalledNode>> {
        self.db.grounds_of(branch_id, target_node_id)
    }

    fn normalize_what_if_branch_and_path(
        &self,
        raw_branch: &str,
    ) -> Result<(String, String, PathBuf)> {
        let trimmed = raw_branch.trim().trim_end_matches(".md");
        let slug = trimmed
            .strip_prefix("what-if/")
            .unwrap_or(trimmed)
            .trim_matches('/');
        if slug.is_empty()
            || slug == MAIN_BRANCH
            || slug.contains('/')
            || slug.starts_with('.')
            || !is_valid_node_id(slug)
        {
            return Err(KeystaveError::InvalidInput(format!(
                "invalid what-if branch id '{raw_branch}'"
            )));
        }
        let branch_id = format!("what-if/{slug}");
        let rel_path = format!("what-if/{slug}.md");
        let abs_path = Self::resolve_rel_path_in_root(&self.root, &rel_path)?;
        Ok((branch_id, rel_path, abs_path))
    }

    pub fn branch_what_if(&mut self, req: &BranchWhatIfRequest) -> Result<BranchWhatIfResponse> {
        self.check_writable()?;
        let parent_branch = if req.parent_branch_id.trim().is_empty() {
            MAIN_BRANCH
        } else {
            req.parent_branch_id.trim()
        };
        if parent_branch != MAIN_BRANCH {
            return Err(KeystaveError::InvalidInput(format!(
                "nested what-if branches are not supported (parent must be 'main', got '{parent_branch}')"
            )));
        }
        let (branch_id, _rel_path, abs_path) =
            self.normalize_what_if_branch_and_path(&req.branch_id)?;
        let pivot_id = normalize_node_id(&req.pivot_node_id);
        let mode_schema = self.active_mode_schema()?;

        let mut inserted_ids = Vec::with_capacity(req.nodes.len());
        let mut ast_nodes = Vec::with_capacity(req.nodes.len());
        for mut input in req.nodes.iter().cloned() {
            input.recorded_at = resolve_recorded_at(input.recorded_at.take(), None);
            let resolved = mode_schema.resolve_kind(&input.kind);
            let ast_node = input.into_ast_node(resolved.maturity_default, None);
            inserted_ids.push(ast_node.id.clone());
            ast_nodes.push(ast_node);
        }

        let frontmatter = WhatIfFrontmatter {
            branch: branch_id.clone(),
            parent: MAIN_BRANCH.to_string(),
            case_id: req.case_id.trim().to_string(),
            pivot: pivot_id.clone(),
            title: if req.title.trim().is_empty() {
                branch_id.trim_start_matches("what-if/").to_string()
            } else {
                req.title.trim().to_string()
            },
            hypothesis: req.hypothesis.trim().to_string(),
            created_at: local_today(),
            extra: std::collections::BTreeMap::new(),
        };
        let rendered = render_what_if_markdown(&frontmatter, &ast_nodes);
        atomic_write_string(&abs_path, &rendered)?;
        let parsed = parse_what_if_markdown(&rendered)?;
        self.db.sync_what_if_doc(&parsed, &mode_schema)?;

        Ok(BranchWhatIfResponse {
            branch_id,
            parent_branch_id: MAIN_BRANCH.to_string(),
            pivot_node_id: pivot_id,
            inserted_node_ids: inserted_ids,
        })
    }

    fn upsert_into_what_if(
        &mut self,
        req: &UpsertCaseRequest,
        branch: &str,
        start: Instant,
    ) -> Result<UpsertCaseResponse> {
        let mode_schema = self.active_mode_schema()?;
        let mut upserted_node_ids = Vec::with_capacity(req.nodes.len());
        let mut unclassified_set = BTreeSet::new();
        for node in &req.nodes {
            let res = mode_schema.resolve_kind(&node.kind);
            if res.class == NodeClass::Unclassified {
                unclassified_set.insert(res.kind);
            }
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
            upserted_principle_ids: Vec::new(),
            unclassified_kinds: unclassified_set.into_iter().collect(),
            mutation_id: String::new(),
            sync_elapsed_micros: start.elapsed().as_micros(),
        })
    }

    pub fn upsert_what_if_node(
        &mut self,
        branch_id: &str,
        case_id_filter: Option<&str>,
        mut input: UpsertNodeInput,
    ) -> Result<String> {
        self.check_writable()?;
        let (normalized_branch, _rel_path, abs_path) =
            self.normalize_what_if_branch_and_path(branch_id)?;
        let existing_doc = if abs_path.is_file() {
            parse_what_if_markdown(&fs::read_to_string(&abs_path)?).ok()
        } else {
            None
        };

        let resolved_case_id = existing_doc
            .as_ref()
            .map(|d| d.frontmatter.case_id.clone())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                case_id_filter
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            })
            .or_else(|| {
                self.db
                    .connection()
                    .query_row(
                        "SELECT COALESCE(case_id, '') FROM branches WHERE branch_id = ?1",
                        rusqlite::params![&normalized_branch],
                        |r| r.get::<_, String>(0),
                    )
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or_default();
        if resolved_case_id.is_empty() {
            return Err(KeystaveError::InvalidInput(format!(
                "{normalized_branch} has no case to attach the step to; name a case_id"
            )));
        }

        let (mut doc, mut nodes) = if let Some(parsed) = existing_doc {
            (parsed.frontmatter, parsed.nodes)
        } else {
            (
                WhatIfFrontmatter {
                    branch: normalized_branch.clone(),
                    parent: MAIN_BRANCH.to_string(),
                    case_id: resolved_case_id.clone(),
                    pivot: String::new(),
                    title: normalized_branch.trim_start_matches("what-if/").to_string(),
                    hypothesis: String::new(),
                    created_at: local_today(),
                    extra: std::collections::BTreeMap::new(),
                },
                Vec::new(),
            )
        };
        if doc.case_id.trim().is_empty() {
            doc.case_id = resolved_case_id;
        }

        let mut clean_id = normalize_node_id(&input.id);
        if clean_id.is_empty() {
            let mut seq = nodes.len() + 1;
            loop {
                let candidate = format!("w-step-{seq:02}");
                if !nodes.iter().any(|n| normalize_node_id(&n.id) == candidate) {
                    clean_id = candidate;
                    break;
                }
                seq += 1;
            }
        }
        let already_in_branch_doc = nodes.iter().any(|n| normalize_node_id(&n.id) == clean_id);
        if !already_in_branch_doc {
            let collides_with_main: bool = self.db.connection().query_row(
                "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id = 'main' AND id = ?1)",
                rusqlite::params![clean_id],
                |r| r.get(0),
            )?;
            if collides_with_main {
                clean_id = format!("w-{clean_id}");
            }
        }
        input.id = clean_id.clone();

        let prev_recorded = nodes
            .iter()
            .find(|n| normalize_node_id(&n.id) == clean_id)
            .map(|n| n.recorded_at.clone());
        input.recorded_at = resolve_recorded_at(input.recorded_at.take(), prev_recorded);

        let mode_schema = self.active_mode_schema()?;
        let resolved = mode_schema.resolve_kind(&input.kind);
        let ast_node = input.into_ast_node(resolved.maturity_default, None);

        if let Some(pos) = nodes
            .iter()
            .position(|n| normalize_node_id(&n.id) == clean_id)
        {
            nodes[pos] = ast_node;
        } else {
            nodes.push(ast_node);
        }

        let rendered = render_what_if_markdown(&doc, &nodes);
        atomic_write_string(&abs_path, &rendered)?;
        let parsed = parse_what_if_markdown(&rendered)?;
        self.db.sync_what_if_doc(&parsed, &mode_schema)?;
        Ok(clean_id)
    }

    pub fn delete_what_if_node(&mut self, branch_id: &str, node_id: &str) -> Result<bool> {
        self.check_writable()?;
        let (normalized_branch, _rel_path, abs_path) =
            self.normalize_what_if_branch_and_path(branch_id)?;
        let clean_id = normalize_node_id(node_id);
        if clean_id.is_empty() {
            return Ok(false);
        }
        let exists_on_main: bool = self.db.connection().query_row(
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id = 'main' AND id = ?1)",
            rusqlite::params![clean_id],
            |r| r.get(0),
        )?;

        if abs_path.is_file() {
            let raw = fs::read_to_string(&abs_path)?;
            let mut parsed = parse_what_if_markdown(&raw)?;
            let before_len = parsed.nodes.len();
            parsed
                .nodes
                .retain(|n| normalize_node_id(&n.id) != clean_id);
            if parsed.nodes.len() == before_len {
                if exists_on_main {
                    return Err(KeystaveError::InvalidInput(format!(
                        "Cannot delete baseline mainline node #{clean_id} from sandbox branch"
                    )));
                }
                return Ok(false);
            }
            for peer in &mut parsed.nodes {
                for eg in &mut peer.edge_groups {
                    eg.target_ids
                        .retain(|tid| normalize_node_id(tid) != clean_id);
                }
                peer.edge_groups.retain(|eg| !eg.target_ids.is_empty());
            }
            let rendered = render_what_if_markdown(&parsed.frontmatter, &parsed.nodes);
            atomic_write_string(&abs_path, &rendered)?;
            let reparsed = parse_what_if_markdown(&rendered)?;
            let mode_schema = self.active_mode_schema()?;
            self.db.sync_what_if_doc(&reparsed, &mode_schema)?;
            return Ok(true);
        }

        self.db.delete_what_if_node(&normalized_branch, &clean_id)
    }

    pub fn promote_what_if_branch(
        &mut self,
        branch_id: &str,
        case_id: &str,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        self.check_writable()?;
        let (normalized_branch, wi_rel_path, wi_abs_path) =
            self.normalize_what_if_branch_and_path(branch_id)?;
        let prev_wi_markdown = wi_abs_path
            .is_file()
            .then(|| fs::read_to_string(&wi_abs_path))
            .transpose()?;
        let parsed_wi = prev_wi_markdown
            .as_deref()
            .and_then(|raw| parse_what_if_markdown(raw).ok());

        // Enforce `baseline_changed` guard: if the branch's pivot disappeared from `main`, refuse promote!
        let pivot_to_check = parsed_wi
            .as_ref()
            .map(|d| normalize_node_id(&d.frontmatter.pivot))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                self.db
                    .connection()
                    .query_row(
                        "SELECT COALESCE(pivot_node_id, '') FROM branches WHERE branch_id = ?1",
                        rusqlite::params![&normalized_branch],
                        |r| r.get::<_, String>(0),
                    )
                    .ok()
                    .map(|s| normalize_node_id(&s))
                    .filter(|s| !s.is_empty())
            });
        if let Some(ref piv) = pivot_to_check {
            let pivot_on_main: bool = self.db.connection().query_row(
                "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id = 'main' AND id = ?1)",
                rusqlite::params![piv],
                |r| r.get(0),
            )?;
            if !pivot_on_main {
                return Err(KeystaveError::InvalidInput(format!(
                    "Cannot promote {normalized_branch}: pivot node #{piv} no longer exists on main (baseline_changed)"
                )));
            }
        }

        let target_case_id = if !case_id.trim().is_empty() {
            case_id.trim().to_string()
        } else if let Some(ref p) = parsed_wi {
            p.frontmatter.case_id.clone()
        } else {
            let db_case_id: String = self
                .db
                .connection()
                .query_row(
                    "SELECT COALESCE(case_id, '') FROM branches WHERE branch_id = ?1",
                    rusqlite::params![&normalized_branch],
                    |r| r.get(0),
                )
                .unwrap_or_default();
            if db_case_id.trim().is_empty() {
                return Err(KeystaveError::InvalidInput(format!(
                    "{normalized_branch} has no case_id to promote into"
                )));
            }
            db_case_id
        };
        let branch_title = parsed_wi
            .as_ref()
            .map(|d| d.frontmatter.title.clone())
            .unwrap_or_else(|| normalized_branch.trim_start_matches("what-if/").to_string());

        let nodes_to_promote: Vec<UpsertNodeInput> = if let Some(ref p) = parsed_wi {
            p.nodes.iter().map(AstNode::to_upsert_node_input).collect()
        } else {
            Vec::new()
        };

        let case_rel_path = format!("cases/{target_case_id}.md");
        let case_abs_path = Self::resolve_rel_path_in_root(&self.root, &case_rel_path)?;
        let prev_case_markdown = case_abs_path
            .is_file()
            .then(|| fs::read_to_string(&case_abs_path))
            .transpose()?;

        let upsert_res = self.upsert(
            &UpsertCaseRequest {
                case_id: target_case_id.clone(),
                case_meta: None,
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some(format!("Promoted from {normalized_branch}")),
                nodes: nodes_to_promote,
                principles_file: None,
                principles: Vec::new(),
                promote_node_ids: Vec::new(),
                allow_replace_edges: true,
            },
            source_channel,
        )?;

        if wi_abs_path.exists() {
            fs::remove_file(&wi_abs_path)?;
        }
        let _ = self.db.forget_what_if_branch(&normalized_branch)?;

        let mut combined_snapshots = vec![MutationFileSnapshot {
            rel_path: case_rel_path,
            previous_markdown: prev_case_markdown,
        }];
        if let Some(wi_md) = prev_wi_markdown {
            combined_snapshots.push(MutationFileSnapshot {
                rel_path: wi_rel_path,
                previous_markdown: Some(wi_md),
            });
        }
        let files_json = serde_json::to_string(&combined_snapshots)?;
        let summary =
            format!("promote {normalized_branch} ({branch_title}) -> {target_case_id}.md");
        let _ = self.db.connection().execute(
            "UPDATE mutation_log SET files_snapshot_json = ?1, summary = ?2 WHERE mutation_id = ?3",
            rusqlite::params![files_json, summary, upsert_res.mutation_id],
        );

        Ok(upsert_res)
    }

    pub fn discard_what_if_branch(&mut self, branch_id: &str) -> Result<()> {
        self.check_writable()?;
        if branch_id == MAIN_BRANCH || branch_id.trim().is_empty() {
            return Ok(());
        }
        let (normalized_branch, wi_rel_path, wi_abs_path) =
            self.normalize_what_if_branch_and_path(branch_id)?;
        let prev_wi_markdown = wi_abs_path
            .is_file()
            .then(|| fs::read_to_string(&wi_abs_path))
            .transpose()?;

        if let Some(wi_md) = prev_wi_markdown {
            let parsed = parse_what_if_markdown(&wi_md).ok();
            let case_id = parsed
                .as_ref()
                .map(|d| d.frontmatter.case_id.clone())
                .unwrap_or_else(|| "what-if".to_string());
            let title = parsed
                .as_ref()
                .map(|d| d.frontmatter.title.clone())
                .unwrap_or_else(|| normalized_branch.clone());
            let mutation_id = format!("mut-{}", &Uuid::new_v4().simple().to_string()[..12]);
            let summary = format!("discard {normalized_branch} ({title})");
            let after_hash = blake3::hash(normalized_branch.as_bytes())
                .to_hex()
                .to_string();
            let snapshots = vec![MutationFileSnapshot {
                rel_path: wi_rel_path.clone(),
                previous_markdown: Some(wi_md.clone()),
            }];
            self.db.record_mutation_with_snapshots(
                &mutation_id,
                &case_id,
                &wi_rel_path,
                "what-if:discard",
                &summary,
                &wi_md,
                &snapshots,
                &after_hash,
                "",
            )?;
        }

        if wi_abs_path.exists() {
            fs::remove_file(&wi_abs_path)?;
        }
        let _ = self.db.forget_what_if_branch(&normalized_branch)?;
        Ok(())
    }

    pub fn compute_layout(
        &mut self,
        include_what_if_branches: bool,
        persist_to_sqlite: bool,
    ) -> Result<crate::layout::SceneLayout> {
        let mode_schema = self.active_mode_schema()?;
        self.db
            .compute_scene_layout(&mode_schema, include_what_if_branches, persist_to_sqlite)
    }

    pub fn submit_natural_language_dump(
        &mut self,
        case_id: &str,
        section_heading: Option<String>,
        raw_text: &str,
        default_date: &str,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        let mode_schema = self.active_mode_schema()?;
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

    pub fn extract_source_into_case(
        &mut self,
        case_id: &str,
        section_heading: Option<String>,
        raw_text: &str,
        source_citation: &str,
        default_date: &str,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        let mode_schema = self.active_mode_schema()?;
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
            let prefix: String = node
                .kind
                .chars()
                .find(|c| c.is_ascii_alphanumeric())
                .map(|c| c.to_ascii_lowercase().to_string())
                .unwrap_or_else(|| "n".to_string());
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
        self.overview_with_findings(false)
    }

    pub fn overview_with_findings(&self, include_findings: bool) -> Result<OverviewResponse> {
        let mut overview = self.db.overview()?;
        overview.active_mode = Some(self.active_mode_id());
        overview.source_inventory = Some(self.source_inventory_summary(12)?);
        if include_findings {
            overview.schema_findings = Some(self.lint_findings(MAIN_BRANCH)?);
        }
        Ok(overview)
    }

    /// Evaluates streamlined high-confidence schema & structural lint findings for `branch_id`.
    pub fn lint_findings(&self, branch_id: &str) -> Result<Vec<SchemaFinding>> {
        let mode_id = self.active_mode_id();
        let mode_schema = ModeSchema::load_from_vault(&self.root, &mode_id)?;
        self.db.lint_findings(branch_id, &mode_schema)
    }

    /// Previews how switching to `mode_id` (or applying `custom_yaml`) will reclassify mainline case nodes.
    pub fn preview_mode_change(
        &self,
        mode_id: &str,
        custom_yaml: Option<&str>,
        home_dir: Option<&Path>,
    ) -> Result<ModeChangePreview> {
        let home_fallback;
        let effective_home = match home_dir {
            Some(h) => Some(h),
            None => {
                home_fallback = crate::mcp::resolve_keystave_home_dir();
                home_fallback.as_deref()
            }
        };
        let clean_mode = mode_id.trim();
        let (candidate, errors, warnings, target_id) = if let Some(raw) = custom_yaml {
            let v = ModeSchema::validate_draft_in_home(raw, Some(&self.root), effective_home);
            let tid = if clean_mode.is_empty() {
                v.id.clone()
            } else {
                clean_mode.to_string()
            };
            if let Some(resolved) = v.resolved {
                (Some(resolved), v.errors, v.warnings, tid)
            } else {
                (None, v.errors, v.warnings, tid)
            }
        } else {
            ModeSchema::require_known_with_home(&self.root, effective_home, clean_mode)?;
            let schema =
                ModeSchema::load_from_vault_with_home(&self.root, clean_mode, effective_home)?;
            let warnings = schema.diagnostics.clone();
            (Some(schema), Vec::new(), warnings, clean_mode.to_string())
        };

        let Some(candidate_schema) = candidate else {
            return Ok(ModeChangePreview {
                target_mode_id: target_id,
                valid: false,
                errors,
                warnings,
                total_nodes: 0,
                newly_classified: 0,
                class_changed: 0,
                becoming_unclassified: 0,
                remaining_unclassified: 0,
            });
        };

        let mut stmt = self
            .db
            .connection()
            .prepare("SELECT kind, class FROM nodes WHERE branch_id = 'main' AND tier = 'case'")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut total_nodes = 0usize;
        let mut newly_classified = 0usize;
        let mut class_changed = 0usize;
        let mut becoming_unclassified = 0usize;
        let mut remaining_unclassified = 0usize;

        for row in rows {
            let (kind, prev_class) = row?;
            total_nodes += 1;
            let next_class = candidate_schema.resolve_kind(&kind).class;
            if next_class == NodeClass::Unclassified {
                remaining_unclassified += 1;
                if prev_class != "unclassified" {
                    becoming_unclassified += 1;
                }
            } else if prev_class == "unclassified" {
                newly_classified += 1;
            } else if next_class.as_str() != prev_class {
                class_changed += 1;
            }
        }

        Ok(ModeChangePreview {
            target_mode_id: target_id,
            valid: true,
            errors,
            warnings,
            total_nodes,
            newly_classified,
            class_changed,
            becoming_unclassified,
            remaining_unclassified,
        })
    }

    /// Applies `mode_id` (and optional custom YAML) to this project: snapshots previous
    /// `.keystave/project.json` + `.keystave/modes/<id>.yml` into `mutation_log`, writes the
    /// flattened snapshot YAML, updates `project.json`, and reclassifies all indexed SQLite nodes.
    pub fn apply_mode_schema(
        &mut self,
        mode_id: &str,
        custom_yaml: Option<&str>,
        home_dir: Option<&Path>,
        source_channel: &str,
    ) -> Result<UndoResponse> {
        self.check_writable()?;
        let home_fallback;
        let effective_home = match home_dir {
            Some(h) => Some(h),
            None => {
                home_fallback = crate::mcp::resolve_keystave_home_dir();
                home_fallback.as_deref()
            }
        };
        let clean_id = mode_id.trim();
        if !is_valid_mode_id(clean_id) {
            return Err(KeystaveError::InvalidInput(format!(
                "invalid mode id \"{clean_id}\""
            )));
        }

        let flattened_yaml = if let Some(raw) = custom_yaml {
            let v = ModeSchema::validate_draft_in_home(raw, Some(&self.root), effective_home);
            if !v.valid {
                return Err(KeystaveError::InvalidInput(v.errors.join("; ")));
            }
            let resolved = v.resolved.ok_or_else(|| {
                KeystaveError::InvalidInput("mode draft failed to resolve".to_string())
            })?;
            if resolved.id != clean_id {
                return Err(KeystaveError::InvalidInput(format!(
                    "mode draft id \"{}\" does not match target mode_id \"{clean_id}\"",
                    resolved.id
                )));
            }
            let hash = &blake3::hash(raw.as_bytes()).to_hex().to_string()[..12];
            resolved.to_flattened_snapshot_yaml(Some(format!("custom:{clean_id}@{hash}")))?
        } else {
            ModeSchema::require_known_with_home(&self.root, effective_home, clean_id)?;
            if BUILTIN_MODE_IDS.contains(&clean_id) {
                ModeSchema::builtin_snapshot_yaml(clean_id)?
            } else if let Some(lib_file) = effective_home
                .map(|h| h.join("modes").join(format!("{clean_id}.yml")))
                .filter(|p| p.is_file())
            {
                let raw = fs::read_to_string(&lib_file)?;
                let hash = &blake3::hash(raw.as_bytes()).to_hex().to_string()[..12];
                let resolved = ModeSchema::parse_and_resolve_yaml_with_home(
                    &raw,
                    Some(&self.root),
                    effective_home,
                )?;
                resolved.to_flattened_snapshot_yaml(Some(format!("library:{clean_id}@{hash}")))?
            } else {
                let proj_file = self
                    .root
                    .join(".keystave")
                    .join("modes")
                    .join(format!("{clean_id}.yml"));
                let raw = fs::read_to_string(&proj_file)?;
                let resolved = ModeSchema::parse_and_resolve_yaml_with_home(
                    &raw,
                    Some(&self.root),
                    effective_home,
                )?;
                resolved.to_flattened_snapshot_yaml(resolved.origin.clone())?
            }
        };

        let pj_rel = ".keystave/project.json".to_string();
        let pj_abs = self.root.join(&pj_rel);
        let prev_pj = fs::read_to_string(&pj_abs).ok();

        let mode_rel = format!(".keystave/modes/{clean_id}.yml");
        let mode_abs = self.root.join(&mode_rel);
        let prev_mode = fs::read_to_string(&mode_abs).ok();

        let snapshots = vec![
            MutationFileSnapshot {
                rel_path: pj_rel.clone(),
                previous_markdown: prev_pj.clone(),
            },
            MutationFileSnapshot {
                rel_path: mode_rel,
                previous_markdown: prev_mode,
            },
        ];

        atomic_write_string(&mode_abs, &flattened_yaml)?;
        let summary_meta = crate::mcp::read_project_summary(&self.root, "project", "project");
        crate::mcp::write_project_meta_preserving_extra(
            &self.root,
            &summary_meta.project_id,
            &summary_meta.name,
            clean_id,
            &summary_meta.description,
        )
        .map_err(|e| KeystaveError::InvalidInput(e.to_string()))?;

        let after_pj = fs::read_to_string(&pj_abs)?;
        let after_hash = blake3::hash(after_pj.as_bytes()).to_hex().to_string();
        let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
        let summary = format!("Applied domain mode \"{clean_id}\" to project");
        self.db.record_mutation_with_snapshots(
            &mutation_id,
            "__mode__",
            &pj_rel,
            source_channel,
            &summary,
            prev_pj.as_deref().unwrap_or(""),
            &snapshots,
            &after_hash,
            "",
        )?;

        self.invalidate_mode_cache();
        let active_schema = self.active_mode_schema()?;
        self.db.reclassify_nodes_with_mode(&active_schema)?;
        let _ = self.sync_what_if_branches();

        Ok(UndoResponse {
            mutation_id,
            case_id: "__mode__".to_string(),
            file_path: pj_rel,
        })
    }

    /// Maps an `unclassified` `raw_kind` into the active project mode (`.keystave/modes/<active>.yml`)
    /// either as an alias on `alias_to_kind` or as a new canonical `KindSpec` for `target_class`,
    /// reclassifies SQLite nodes, and records an undoable snapshot in `mutation_log`.
    #[allow(clippy::too_many_arguments)]
    pub fn classify_unclassified_kind(
        &mut self,
        raw_kind: &str,
        target_class: NodeClass,
        alias_to_kind: Option<&str>,
        label_zh: Option<&str>,
        label_en: Option<&str>,
        home_dir: Option<&Path>,
        source_channel: &str,
    ) -> Result<UndoResponse> {
        self.check_writable()?;
        if target_class == NodeClass::Unclassified {
            return Err(KeystaveError::InvalidInput(
                "target_class must be one of the 8 authored classes, not unclassified".to_string(),
            ));
        }
        let clean_kind = normalize_kind_key(raw_kind);
        if clean_kind.is_empty() {
            return Err(KeystaveError::InvalidInput(
                "kind must not be empty".to_string(),
            ));
        }
        let home_fallback;
        let effective_home = match home_dir {
            Some(h) => Some(h),
            None => {
                home_fallback = crate::mcp::resolve_keystave_home_dir();
                home_fallback.as_deref()
            }
        };

        let active_id = self.active_mode_id();
        let mode_rel = format!(".keystave/modes/{active_id}.yml");
        let mode_abs = self.root.join(&mode_rel);
        let prev_yaml = fs::read_to_string(&mode_abs).ok();

        Self::snapshot_mode_if_missing_with_home(&self.root, &active_id, effective_home)?;
        let mut schema =
            ModeSchema::load_from_vault_with_home(&self.root, &active_id, effective_home)?;
        if schema.read_only_newer_schema {
            return Err(KeystaveError::InvalidInput(format!(
                "active mode \"{active_id}\" uses a newer schema version and is read-only"
            )));
        }

        // Remove any conflicting alias copy before updating
        for spec in schema.kinds.values_mut() {
            spec.aliases.retain(|a| normalize_kind_key(a) != clean_kind);
        }

        if let Some(target_canon) = alias_to_kind
            .map(normalize_kind_key)
            .filter(|s| !s.is_empty())
        {
            let matched_key = schema
                .kinds
                .keys()
                .find(|k| normalize_kind_key(k) == target_canon)
                .cloned()
                .ok_or_else(|| {
                    KeystaveError::InvalidInput(format!(
                        "cannot alias \"{clean_kind}\" to unknown kind \"{target_canon}\" in mode \"{active_id}\""
                    ))
                })?;
            if normalize_kind_key(&matched_key) != clean_kind {
                let spec = schema.kinds.get_mut(&matched_key).expect("matched key");
                if !spec
                    .aliases
                    .iter()
                    .any(|a| normalize_kind_key(a) == clean_kind)
                {
                    spec.aliases.push(clean_kind.clone());
                }
            }
        } else {
            let existing_key = schema
                .kinds
                .keys()
                .find(|k| normalize_kind_key(k) == clean_kind)
                .cloned()
                .unwrap_or_else(|| raw_kind.trim().to_string());
            let zh = label_zh
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&existing_key)
                .to_string();
            let en = label_en
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(zh.as_str())
                .to_string();
            schema.kinds.insert(
                existing_key,
                KindSpec {
                    class: target_class,
                    aliases: Vec::new(),
                    label: Some(LocalizedText::new(zh, en)),
                    maturity: None,
                    shape: None,
                    rank: None,
                    emphasis: None,
                },
            );
        }

        let updated_yaml = schema.to_flattened_snapshot_yaml(schema.origin.clone())?;
        let validated = ModeSchema::parse_and_resolve_yaml_with_home(
            &updated_yaml,
            Some(&self.root),
            effective_home,
        )?;

        atomic_write_string(&mode_abs, &updated_yaml)?;
        let after_hash = blake3::hash(updated_yaml.as_bytes()).to_hex().to_string();
        let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
        let summary = format!(
            "Classified kind [{clean_kind}] as {} in mode \"{active_id}\"",
            target_class.as_str()
        );
        let snapshots = vec![MutationFileSnapshot {
            rel_path: mode_rel.clone(),
            previous_markdown: prev_yaml.clone(),
        }];
        self.db.record_mutation_with_snapshots(
            &mutation_id,
            "__mode__",
            &mode_rel,
            source_channel,
            &summary,
            prev_yaml.as_deref().unwrap_or(""),
            &snapshots,
            &after_hash,
            "",
        )?;

        self.invalidate_mode_cache();
        self.mode_cache.insert(active_id, validated.clone());
        self.db.reclassify_nodes_with_mode(&validated)?;
        let _ = self.sync_what_if_branches();

        Ok(UndoResponse {
            mutation_id,
            case_id: "__mode__".to_string(),
            file_path: mode_rel,
        })
    }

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

    pub fn rewrite_source_citations_on_move(
        &mut self,
        old_source_rel: &str,
        new_source_rel: &str,
        is_dir: bool,
        source_channel: &str,
    ) -> Result<usize> {
        self.check_writable()?;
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

        let mut snapshots = Vec::new();
        let mut last_case_id = String::new();
        let mut last_rel_path = String::new();
        let mut last_hash = String::new();
        let mut first_prev = String::new();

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
            if first_prev.is_empty() {
                first_prev = previous_markdown.clone();
            }
            snapshots.push(MutationFileSnapshot {
                rel_path: rel_path.clone(),
                previous_markdown: Some(previous_markdown),
            });
            atomic_write_string(&case_path, &updated_markdown)?;
            last_hash = blake3::hash(updated_markdown.as_bytes())
                .to_hex()
                .to_string();
            last_case_id = case_id;
            last_rel_path = rel_path;
            self.sync_file(&case_path)?;
        }

        if !snapshots.is_empty() {
            let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
            let summary = format!("Updated @source citations: {old_norm} -> {new_norm}");
            self.db.record_mutation_with_snapshots(
                &mutation_id,
                &last_case_id,
                &last_rel_path,
                source_channel,
                &summary,
                &first_prev,
                &snapshots,
                &last_hash,
                "",
            )?;
        }

        Ok(snapshots.len())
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

const GITIGNORE_BEGIN_MARKER: &str = "# >>> keystave managed";
const GITIGNORE_END_MARKER: &str = "# <<< keystave managed";

fn ensure_managed_keystave_gitignore(path: &Path) -> Result<()> {
    let managed = templates::KEYSTAVE_DIR_GITIGNORE.trim_end();
    if !path.exists() {
        return atomic_write_string(path, &format!("{managed}\n"));
    }
    let existing = fs::read_to_string(path)?;
    let next = if let (Some(start), Some(end_rel)) = (
        existing.find(GITIGNORE_BEGIN_MARKER),
        existing.find(GITIGNORE_END_MARKER),
    ) {
        if start < end_rel {
            let after_end = end_rel + GITIGNORE_END_MARKER.len();
            let prefix = &existing[..start];
            let suffix = existing[after_end..]
                .strip_prefix('\n')
                .unwrap_or(&existing[after_end..]);
            if suffix.is_empty() {
                format!("{prefix}{managed}\n")
            } else {
                format!("{prefix}{managed}\n{suffix}")
            }
        } else {
            format!("{}\n\n{managed}\n", existing.trim_end())
        }
    } else if existing.trim().is_empty() {
        format!("{managed}\n")
    } else {
        format!("{}\n\n{managed}\n", existing.trim_end())
    };
    if next != existing {
        atomic_write_string(path, &next)?;
    }
    Ok(())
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
            DEFAULT_AGENT_PERMISSION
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
        assert!(!existing
            .path()
            .join(".keystave/cases/getting-started.md")
            .exists());
        assert_eq!(v_existing.overview().expect("overview").total_cases, 0);

        let scan = scan_source_tree(existing.path()).expect("scan");
        assert_eq!(scan.files, vec!["sources/docs/arch/rfc.md"]);
        assert_eq!(scan.dirs, vec!["docs", "docs/arch", "empty-drafts"]);
    }

    #[test]
    fn multi_file_principle_promotion_and_citation_rewrite_undo_cleanly() {
        let tmp = tempfile::TempDir::new().expect("tempdir");
        let mut vault = Vault::init_bare(tmp.path()).expect("init");
        vault
            .upsert(
                &UpsertCaseRequest {
                    case_id: "arch-review".to_string(),
                    case_meta: None,
                    branch_id: MAIN_BRANCH.to_string(),
                    section_heading: Some("Notes".to_string()),
                    nodes: vec![
                        UpsertNodeInput {
                            id: "f-01".to_string(),
                            kind: "fact".to_string(),
                            event_time: Some("2026-06-01".to_string()),
                            content: "RFC cited".to_string(),
                            sources: vec![
                                "sources/drafts/rfc.md#L10-L24 \"Storage section\"".to_string()
                            ],
                            ..Default::default()
                        },
                        UpsertNodeInput {
                            id: "g-cand".to_string(),
                            kind: "principle".to_string(),
                            content: "Never block the WAL checkpoint thread".to_string(),
                            causes: vec!["#f-01".to_string()],
                            ..Default::default()
                        },
                    ],
                    principles_file: None,
                    principles: vec![],
                    promote_node_ids: vec![],
                    allow_replace_edges: false,
                },
                "test",
            )
            .expect("upsert");

        // Promote #g-cand to principles/core-principles.md
        let prom = vault
            .upsert(
                &UpsertCaseRequest {
                    case_id: "arch-review".to_string(),
                    case_meta: None,
                    branch_id: MAIN_BRANCH.to_string(),
                    section_heading: None,
                    nodes: vec![],
                    principles_file: None,
                    principles: vec![],
                    promote_node_ids: vec!["#g-cand".to_string()],
                    allow_replace_edges: false,
                },
                "test",
            )
            .expect("promote");
        assert_eq!(prom.upserted_principle_ids, vec!["prin-g-cand".to_string()]);
        assert_eq!(vault.overview().unwrap().total_principles, 1);

        // Undo restores BOTH `cases/arch-review.md` and `principles/core-principles.md`
        vault.undo().expect("undo promotion");
        assert_eq!(vault.overview().unwrap().total_principles, 0);
        let recalled = vault
            .recall(&RecallRequest {
                case_ids: vec!["arch-review".to_string()],
                ..Default::default()
            })
            .unwrap();
        assert!(recalled
            .nodes
            .iter()
            .any(|n| n.id == "g-cand" && n.is_principle_candidate));
    }

    #[test]
    fn what_if_incremental_files_survive_rebuild_and_enforce_baseline_changed_and_version_guards() {
        let tmp = tempfile::TempDir::new().expect("tempdir");
        let gitignore_path = tmp.path().join(".keystave/.gitignore");
        fs::create_dir_all(gitignore_path.parent().unwrap()).expect("mkdir .keystave");
        fs::write(&gitignore_path, "custom-user-rule.tmp\n").expect("write custom gitignore");

        let mut vault = Vault::init_bare(tmp.path()).expect("init bare");
        let gi_after_init = fs::read_to_string(&gitignore_path).expect("read gitignore");
        assert!(gi_after_init.contains("custom-user-rule.tmp"));
        assert!(gi_after_init.contains("# >>> keystave managed"));
        assert!(gi_after_init.contains("# <<< keystave managed"));

        vault
            .upsert(
                &UpsertCaseRequest {
                    case_id: "wi-case".to_string(),
                    case_meta: None,
                    branch_id: MAIN_BRANCH.to_string(),
                    section_heading: Some("Flow".to_string()),
                    nodes: vec![
                        UpsertNodeInput {
                            id: "f-01".to_string(),
                            kind: "fact".to_string(),
                            event_time: Some("2026-06-01".to_string()),
                            content: "Primary baseline fact".to_string(),
                            ..Default::default()
                        },
                        UpsertNodeInput {
                            id: "d-02".to_string(),
                            kind: "decision".to_string(),
                            event_time: Some("2026-06-02".to_string()),
                            content: "Initial plan".to_string(),
                            causes: vec!["#f-01".to_string()],
                            ..Default::default()
                        },
                    ],
                    principles_file: None,
                    principles: vec![],
                    promote_node_ids: vec![],
                    allow_replace_edges: false,
                },
                "test",
            )
            .expect("seed mainline");

        // Nested what-if branches are refused
        assert!(vault
            .branch_what_if(&BranchWhatIfRequest {
                branch_id: "what-if/nested".to_string(),
                parent_branch_id: "what-if/alt".to_string(),
                pivot_node_id: "#f-01".to_string(),
                case_id: "wi-case".to_string(),
                title: "Nested".to_string(),
                hypothesis: "Unsupported".to_string(),
                nodes: vec![],
            })
            .is_err());

        vault
            .branch_what_if(&BranchWhatIfRequest {
                branch_id: "what-if/alt".to_string(),
                parent_branch_id: MAIN_BRANCH.to_string(),
                pivot_node_id: "#f-01".to_string(),
                case_id: "wi-case".to_string(),
                title: "Alt Branch".to_string(),
                hypothesis: "Test incremental replay".to_string(),
                nodes: vec![UpsertNodeInput {
                    id: "d-alt".to_string(),
                    kind: "decision".to_string(),
                    event_time: Some("2026-06-03".to_string()),
                    content: "Take alternative option".to_string(),
                    supports: vec!["#f-01".to_string()],
                    falsifies: vec!["#d-02".to_string()],
                    ..Default::default()
                }],
            })
            .expect("create what-if branch");

        let wi_file = tmp.path().join(".keystave/what-if/alt.md");
        assert!(wi_file.is_file(), "what-if file must exist on disk");

        // Cold rebuild replays `.keystave/what-if/alt.md` cleanly
        let _ = vault.rebuild().expect("rebuild");
        let ov_rebuilt = vault.overview().expect("overview");
        let detail = ov_rebuilt
            .what_if_details
            .iter()
            .find(|d| d.branch_id == "what-if/alt")
            .expect("rebuilt branch detail");
        assert!(!detail.baseline_changed);
        assert_eq!(detail.node_count, 1);

        // Removing the pivot from main sets `baseline_changed = true` and blocks promote
        vault
            .delete_case_node("wi-case", "#f-01", "test")
            .expect("delete pivot");
        let ov_changed = vault.overview().expect("overview after pivot delete");
        assert!(
            ov_changed
                .what_if_details
                .iter()
                .find(|d| d.branch_id == "what-if/alt")
                .expect("detail")
                .baseline_changed
        );
        assert!(vault
            .promote_what_if_branch("what-if/alt", "wi-case", "test")
            .expect_err("promote must fail when pivot disappeared")
            .to_string()
            .contains("baseline_changed"));

        // Undo restores `#f-01`, clears `baseline_changed`, and allows promote + multi-file undo
        vault.undo().expect("undo pivot delete");
        let ov_restored = vault.overview().expect("overview restored");
        assert!(
            !ov_restored
                .what_if_details
                .iter()
                .find(|d| d.branch_id == "what-if/alt")
                .expect("detail")
                .baseline_changed
        );

        vault
            .promote_what_if_branch("what-if/alt", "wi-case", "test")
            .expect("promote succeeds");
        assert!(!wi_file.exists(), "promote removes what-if file");
        let case_md = fs::read_to_string(tmp.path().join(".keystave/cases/wi-case.md")).unwrap();
        assert!(case_md.contains("#d-alt"));

        vault.undo().expect("undo promote");
        assert!(wi_file.is_file(), "undo promote restores what-if file");
        let case_md_after_undo =
            fs::read_to_string(tmp.path().join(".keystave/cases/wi-case.md")).unwrap();
        assert!(!case_md_after_undo.contains("#d-alt"));

        // Forward-version read-only guard on `.keystave/project.json` (`keystave.format = 99`)
        let pj_path = tmp.path().join(".keystave/project.json");
        let mut pj_val: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&pj_path).unwrap()).unwrap();
        pj_val["keystave"] = serde_json::json!({ "format": 99, "written_by": "future-keystave" });
        let pj_future_raw = serde_json::to_string_pretty(&pj_val).unwrap();
        fs::write(&pj_path, &pj_future_raw).unwrap();

        let mut ro_vault = Vault::open(tmp.path()).expect("open future-format vault");
        assert!(ro_vault.is_read_only_newer_format());
        assert!(ro_vault
            .delete_case_node("wi-case", "#f-01", "test")
            .is_err());
        assert!(ro_vault
            .branch_what_if(&BranchWhatIfRequest {
                branch_id: "what-if/blocked".to_string(),
                parent_branch_id: MAIN_BRANCH.to_string(),
                pivot_node_id: "#f-01".to_string(),
                case_id: "wi-case".to_string(),
                title: "Blocked".to_string(),
                hypothesis: "Blocked".to_string(),
                nodes: vec![],
            })
            .is_err());
        assert_eq!(fs::read_to_string(&pj_path).unwrap(), pj_future_raw);
    }

    #[test]
    fn mode_preview_apply_classify_undo_and_streamlined_lint() {
        let tmp = tempfile::TempDir::new().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();

        let case_md = r#"---
case_id: lint-case
title: Lint Case
track: eng
---

## 2026-06-01
- [fact] #f-1 Observed latency spike
  - <- causes: #c-rev
- [claim] #c-rev Latency caused by claim reversing grounding
  - <- causes: #f-1
- [question] #q-1 Open question on cache miss
- [decision] #d-orphan Unbacked active decision
- [outcome] #o-orphan Disconnected outcome
- [goal] #g-orphan Isolated active goal
- [claim] #c-stale (settled) Settled claim invalidated later
- [fact] #f-falsifies Bad falsify on question
  - ! falsifies: #q-1, #c-stale
- [claim] #c-self Self loop claim
  - -> links: #c-self
"#;
        let case_path = tmp.path().join(".keystave/cases/lint-case.md");
        fs::write(&case_path, case_md).unwrap();
        vault.sync_file(&case_path).unwrap();

        let findings = vault.lint_findings(MAIN_BRANCH).unwrap();
        let codes: BTreeSet<String> = findings.iter().map(|f| f.code.clone()).collect();
        assert!(codes.contains("decision_without_grounds"), "{codes:?}");
        assert!(codes.contains("settled_but_stale"), "{codes:?}");
        assert!(codes.contains("outcome_orphan"), "{codes:?}");
        assert!(codes.contains("goal_without_path"), "{codes:?}");
        assert!(codes.contains("reversed_evidence_grounding"), "{codes:?}");
        assert!(codes.contains("falsifies_question"), "{codes:?}");
        assert!(codes.contains("self_loop_edge"), "{codes:?}");

        // `decision -> evidence` must NEVER trigger `reversed_evidence_grounding`:
        let md_dec_ev = r#"---
case_id: dec-ev
title: Decision to Evidence
track: eng
---

## 2026-06-02
- [fact] #e-src Ground truth metric
- [decision] #d-good Run canary rollout
  - <- supports: #e-src
- [evidence] #e-new Post-canary measurement
  - <- causes: #d-good
"#;
        let dec_path = tmp.path().join(".keystave/cases/dec-ev.md");
        fs::write(&dec_path, md_dec_ev).unwrap();
        vault.sync_file(&dec_path).unwrap();
        let findings_after_dec = vault.lint_findings(MAIN_BRANCH).unwrap();
        assert!(!findings_after_dec
            .iter()
            .any(|f| f.code == "reversed_evidence_grounding"
                && f.case_id.as_deref() == Some("dec-ev")));

        // Write clean test with custom unclassified kind & preview/apply/undo
        let home_tmp = tempfile::TempDir::new().unwrap();
        let home_dir = home_tmp.path();
        let custom_yaml = r#"
schema: 1
id: med_triage
extends: _core
name: { zh: 医学分诊, en: Medical Triage }
kinds:
  病征: { class: evidence }
  鉴别: { class: claim }
"#;
        ModeSchema::save_user_library_mode_in_home(home_dir, custom_yaml).unwrap();

        let unc_case = r#"---
case_id: unc-case
title: Custom Kind Case
track: ops
---

## 2026-06-03
- [病征] #m-1 Elevated fever
"#;
        let unc_path = tmp.path().join(".keystave/cases/unc-case.md");
        fs::write(&unc_path, unc_case).unwrap();
        vault.sync_file(&unc_path).unwrap();

        let ov_before = vault.overview_with_findings(true).unwrap();
        assert!(ov_before
            .unclassified_kinds
            .iter()
            .any(|u| u.kind == "病征"));
        assert!(ov_before.schema_findings.is_some());

        let preview = vault
            .preview_mode_change("med_triage", None, Some(home_dir))
            .unwrap();
        assert!(preview.valid);
        assert_eq!(preview.newly_classified, 1);

        vault
            .apply_mode_schema("med_triage", None, Some(home_dir), "test")
            .unwrap();
        assert_eq!(vault.active_mode_id(), "med_triage");
        assert!(vault.overview().unwrap().unclassified_kinds.is_empty());

        // Undo reverts project.json, removes `.keystave/modes/med_triage.yml`, and reclassifies back to unclassified
        vault.undo().unwrap();
        assert_eq!(vault.active_mode_id(), "decision_os");
        assert!(!tmp.path().join(".keystave/modes/med_triage.yml").exists());
        assert!(vault
            .overview()
            .unwrap()
            .unclassified_kinds
            .iter()
            .any(|u| u.kind == "病征"));

        // Quick-classify adds [病征] to active decision_os mode and is undoable
        vault
            .classify_unclassified_kind(
                "病征",
                NodeClass::Evidence,
                None,
                Some("病征"),
                Some("Symptom"),
                Some(home_dir),
                "test",
            )
            .unwrap();
        assert!(vault.overview().unwrap().unclassified_kinds.is_empty());
        vault.undo().unwrap();
        assert!(vault
            .overview()
            .unwrap()
            .unclassified_kinds
            .iter()
            .any(|u| u.kind == "病征"));
    }

    #[test]
    fn user_version_1_sqlite_missing_branches_case_id_and_snapshot_json_upgrades_in_place() {
        let tmp = tempfile::TempDir::new().unwrap();
        let vault = Vault::init(tmp.path()).unwrap();
        let sqlite_path = tmp.path().join(".keystave/graph.sqlite");
        drop(vault);

        // Simulate an earlier `user_version = 1` SQLite cache where `branches` lacked `case_id`
        // and `mutation_log` lacked `files_snapshot_json`, while keeping an existing log entry.
        {
            let conn = rusqlite::Connection::open(&sqlite_path).unwrap();
            conn.execute_batch(
                r#"
                PRAGMA user_version = 1;
                DROP TABLE branches;
                CREATE TABLE branches (
                    branch_id TEXT PRIMARY KEY,
                    parent_branch_id TEXT NOT NULL DEFAULT 'main',
                    pivot_node_id TEXT,
                    title TEXT NOT NULL,
                    hypothesis TEXT DEFAULT '',
                    created_at DATETIME NOT NULL DEFAULT '1970-01-01T00:00:00Z'
                );
                INSERT INTO branches (branch_id, parent_branch_id, pivot_node_id, title, hypothesis, created_at)
                VALUES ('main', 'main', NULL, 'Sacred Timeline (Main)', 'Ground truth main timeline', '1970-01-01T00:00:00Z');

                DROP TABLE mutation_log;
                CREATE TABLE mutation_log (
                    mutation_id TEXT PRIMARY KEY,
                    case_id TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    source_channel TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    previous_markdown TEXT NOT NULL,
                    after_hash TEXT NOT NULL,
                    what_if_snapshot_json TEXT NOT NULL DEFAULT '',
                    undone INTEGER NOT NULL DEFAULT 0,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO mutation_log (mutation_id, case_id, file_path, source_channel, summary, previous_markdown, after_hash)
                VALUES ('mut-legacy-preserve', 'getting-started', 'cases/getting-started.md', 'mcp', 'Legacy entry', '', 'deadbeef');
                "#,
            )
            .unwrap();
        }

        let reopened = Vault::open(tmp.path()).expect("Vault::open must upgrade columns in place");
        let ov = reopened.overview().unwrap();
        assert!(ov.branches.contains(&MAIN_BRANCH.to_string()));
        let preserved_summary: String = reopened
            .db()
            .connection()
            .query_row(
                "SELECT summary FROM mutation_log WHERE mutation_id = 'mut-legacy-preserve'",
                [],
                |r| r.get(0),
            )
            .expect("in-place column upgrade must preserve existing mutation_log entries");
        assert_eq!(preserved_summary, "Legacy entry");
        reopened
            .db()
            .record_mutation_with_snapshots(
                "mut-after-upgrade",
                "getting-started",
                "cases/getting-started.md",
                "test",
                "After upgrade",
                "",
                &[MutationFileSnapshot {
                    rel_path: "cases/getting-started.md".to_string(),
                    previous_markdown: Some("# ok\n".to_string()),
                }],
                "cafebabe",
                "",
            )
            .expect("recording snapshot mutation succeeds after upgrade");
    }

    #[test]
    fn user_version_1_sqlite_with_incompatible_pre_v2_nodes_rebuilds_from_markdown() {
        let tmp = tempfile::TempDir::new().unwrap();
        let vault = Vault::init(tmp.path()).unwrap();
        let sqlite_path = tmp.path().join(".keystave/graph.sqlite");
        drop(vault);

        // Simulate a pre-Schema-v2 `user_version = 1` DB (`nodes` had `layer`, no `class`/`maturity`/`rank`).
        {
            let conn = rusqlite::Connection::open(&sqlite_path).unwrap();
            conn.execute_batch(
                r#"
                PRAGMA user_version = 1;
                DROP TABLE nodes;
                CREATE TABLE nodes (
                    id TEXT NOT NULL,
                    branch_id TEXT NOT NULL DEFAULT 'main',
                    case_id TEXT NOT NULL,
                    layer INTEGER NOT NULL DEFAULT 1,
                    node_type TEXT NOT NULL DEFAULT 'fact',
                    content TEXT NOT NULL,
                    PRIMARY KEY (id, branch_id)
                );
                DROP TABLE nodes_fts;
                CREATE VIRTUAL TABLE nodes_fts USING fts5(node_id UNINDEXED, branch_id UNINDEXED, case_id, content);
                "#,
            )
            .unwrap();
        }

        let rebuilt = Vault::open(tmp.path()).expect("incompatible user_version=1 cache rebuilds");
        assert!(!rebuilt.is_read_only_newer_format());
        let ov = rebuilt.overview().unwrap();
        assert!(ov.total_cases >= 1);
        assert!(ov.active_nodes >= 1);
    }

    #[test]
    fn sqlite_user_version_higher_than_current_opens_read_only_without_modifying_disk() {
        let tmp = tempfile::TempDir::new().unwrap();
        let vault = Vault::init(tmp.path()).unwrap();
        let sqlite_path = tmp.path().join(".keystave/graph.sqlite");
        drop(vault);

        {
            let conn = rusqlite::Connection::open(&sqlite_path).unwrap();
            conn.execute_batch("PRAGMA user_version = 99;").unwrap();
        }

        let mut ro_vault = Vault::open(tmp.path()).expect("future SQLite opens read-only");
        assert!(ro_vault.is_read_only_newer_format());
        assert!(ro_vault
            .upsert(
                &UpsertCaseRequest {
                    case_id: "getting-started".to_string(),
                    case_meta: None,
                    branch_id: MAIN_BRANCH.to_string(),
                    section_heading: None,
                    nodes: vec![UpsertNodeInput {
                        id: "blocked-01".to_string(),
                        kind: "fact".to_string(),
                        maturity: None,
                        event_time: None,
                        entities: vec![],
                        is_folded: Some(false),
                        recorded_at: None,
                        invalidated_at: None,
                        content: "Should not write".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    }],
                    principles_file: None,
                    principles: vec![],
                    promote_node_ids: vec![],
                    allow_replace_edges: false,
                },
                "test",
            )
            .is_err());

        let disk_ver: i32 = rusqlite::Connection::open(&sqlite_path)
            .unwrap()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(disk_ver, 99);
    }
}
