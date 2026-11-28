pub use keystave_core::ProjectSummary;
use keystave_core::{
    CanvasThemeCatalog, ModeSchema, OverviewResponse, RouterSection, SceneLayout, StructurerRouter,
    UndoResponse, UpsertCaseResponse, ViewportDimension,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::scene_view::FrameTelemetry;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeSwitchTelemetry {
    pub theme_id: String,
    pub theme_name: String,
    pub uniform_apply_micros: u128,
    pub total_frame_micros: u128,
    pub frame: FrameTelemetry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveGrowthTelemetry {
    pub synced_file: String,
    pub newly_grown_node_ids: Vec<String>,
    pub total_elapsed_micros: u128,
    pub frame: FrameTelemetry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmdKDumpResult {
    pub upsert: UpsertCaseResponse,
    pub total_elapsed_micros: u128,
    pub frame: FrameTelemetry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UndoRefreshResult {
    pub undo: UndoResponse,
    pub total_elapsed_micros: u128,
    pub frame: FrameTelemetry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultFileEntry {
    pub rel_path: String,
    pub id: String,
    pub title: String,
    pub kind: String,
}

/// Result of inspecting a user-selected directory before mounting or initializing it as a project.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectDirectoryInspection {
    pub path: String,
    pub exists: bool,
    pub is_dir: bool,
    pub already_registered_project_id: Option<String>,
    pub has_keystave_dir: bool,
    pub existing_source_count: usize,
    pub suggested_name: String,
    pub existing_meta: Option<ProjectSummary>,
    #[serde(default)]
    pub existing_agent_rule_files: Vec<String>,
}

/// Redacted view of a `[router]` section for the HUD snapshot: the API key itself never leaves
/// the host; the UI only learns whether one is stored and a short hint to recognise it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ByokRouterView {
    pub enabled: bool,
    pub provider: String,
    pub model: String,
    pub models: Vec<String>,
    pub base_url: String,
    pub api_key_env: String,
    pub override_global: bool,
    pub api_key_set: bool,
    pub api_key_hint: String,
    /// The host can attach a key: a stored `api_key`, or an `api_key_env` variable that is set.
    pub api_key_available: bool,
}

impl From<&RouterSection> for ByokRouterView {
    fn from(cfg: &RouterSection) -> Self {
        let key = cfg.api_key.trim();
        let api_key_hint = if key.is_empty() {
            String::new()
        } else {
            // Only plain key characters are echoed, so the hint is safe to drop into HTML.
            let tail: String = key
                .chars()
                .rev()
                .take(4)
                .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            format!("••••{tail}")
        };
        Self {
            enabled: cfg.enabled,
            provider: cfg.provider.clone(),
            model: cfg.model.clone(),
            models: cfg.models.clone(),
            base_url: cfg.base_url.clone(),
            api_key_env: cfg.api_key_env.clone(),
            override_global: cfg.override_global,
            api_key_set: !key.is_empty(),
            api_key_hint,
            api_key_available: StructurerRouter::new(cfg.clone())
                .resolve_api_key()
                .is_some(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ByokConfigSnapshot {
    pub global_config: ByokRouterView,
    pub project_override_enabled: bool,
    pub project_config: ByokRouterView,
    pub effective_config: ByokRouterView,
    pub byok_configured: bool,
    pub api_key_env_present: bool,
}

/// Wire protocol a provider id speaks. The settings UI sends `openai-compatible` for every
/// gateway (ollama, magpie, lmstudio, ...), so ids are compared by protocol, not spelling.
pub(super) fn provider_protocol(provider: &str) -> &'static str {
    match provider.trim().to_ascii_lowercase().as_str() {
        "anthropic" => "anthropic",
        "openai" => "openai",
        _ => "openai-compatible",
    }
}

/// Keeps a stored key only while it would still be sent to the same endpoint (same base URL
/// and wire protocol), so re-pointing the provider without re-entering a key never leaks it.
pub(super) fn retained_api_key(
    existing: &RouterSection,
    provider: &str,
    base_url: &str,
    api_key: Option<&str>,
) -> String {
    match api_key {
        Some(key) => key.trim().to_string(),
        None if provider_protocol(&existing.provider) == provider_protocol(provider)
            && existing.base_url.trim() == base_url.trim() =>
        {
            existing.api_key.trim().to_string()
        }
        None => String::new(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AppRuntimeMode {
    Workbench,
    HeadlessMcp,
}

impl AppRuntimeMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            AppRuntimeMode::Workbench => "workbench",
            AppRuntimeMode::HeadlessMcp => "headless_mcp",
        }
    }

    pub fn from_input(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "headless_mcp" | "headless" | "lightweight" | "lightweight_mcp" | "mcp_only" => {
                AppRuntimeMode::HeadlessMcp
            }
            _ => AppRuntimeMode::Workbench,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemTrayStatusSnapshot {
    pub tray_icon_visible: bool,
    pub runtime_mode: AppRuntimeMode,
    pub window_visible: bool,
    pub desktop_shell_released: bool,
    pub close_to_tray_enabled: bool,
    pub mcp_project_scope: String,
    pub tray_icon_status_mode: String,
    pub tray_menu_show_status: bool,
    pub gpu_rendering_suspended: bool,
    pub builtin_mcp_active: bool,
    #[serde(default)]
    pub mcp_vault_path: String,
    pub builtin_mcp_stdio_cmd: String,
    pub builtin_mcp_http_endpoint: String,
    pub mcp_call_count: usize,
    pub last_mcp_tool: Option<String>,
    pub last_mcp_agent: Option<String>,
    /// The rules block external agents follow (`keystave rules`), for the project MCP reaches by
    /// default: the pinned scope, else the active project.
    #[serde(default)]
    pub mcp_agent_rules: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BuiltinMcpDispatchResult {
    pub rpc_response: Value,
    pub snapshot: WorkbenchHudSnapshot,
}

/// Source channel of writes made by the built-in assistant; external agents write as `mcp:*`.
pub const AGENT_CHANNEL: &str = "agent";
/// The case a GUI write lands in when its caller names none and the vault has no case yet. The
/// write creates it; nothing ever falls back to the starter sample `2025-w-partnership`.
pub(super) const INBOX_CASE_ID: &str = "inbox-dump";

/// A document read by the assistant is cut here (the request budget is smaller still).
pub(super) const AGENT_READ_LIMIT_BYTES: usize = 200 * 1024;
pub(super) const AGENT_DIFF_PREVIEW_CHARS: usize = 400;

#[derive(Debug, Clone, Serialize)]
pub struct AgentToolOutcome {
    pub result: Value,
    pub snapshot: WorkbenchHudSnapshot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkbenchRevisions {
    pub scene: u64,
    pub files: u64,
    pub mutations: u64,
    pub config: u64,
    pub tray: u64,
}

impl Default for WorkbenchRevisions {
    fn default() -> Self {
        Self {
            scene: 1,
            files: 1,
            mutations: 1,
            config: 1,
            tray: 1,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkbenchHudSnapshot {
    #[serde(default = "default_true")]
    pub has_active_project: bool,
    #[serde(default)]
    pub active_project_root: String,
    pub active_project_id: String,
    pub projects: Vec<ProjectSummary>,
    pub active_dimension: ViewportDimension,
    pub active_theme_id: String,
    pub active_branch_id: String,
    pub show_what_if_overlay: bool,
    pub scrubber_timestamp: Option<String>,
    pub highlighted_entity: Option<String>,
    pub active_file_path: String,
    pub active_file_content: String,
    pub vault_files: Vec<VaultFileEntry>,
    /// All relative subdirectories under `<project_dir>` (including empty ones) for the `sources` Explorer tree.
    #[serde(default)]
    pub source_dirs: Vec<String>,
    pub overview: OverviewResponse,
    pub entity_names: Vec<String>,
    pub latest_frame: FrameTelemetry,
    pub scene: SceneLayout,
    pub byok: ByokConfigSnapshot,
    pub system_tray: SystemTrayStatusSnapshot,
    /// Built-in and vault canvas themes with their load diagnostics (`docs/standards/schemas-and-modes.md`).
    pub canvas_theme_catalog: CanvasThemeCatalog,
    /// Resolved active domain mode schema (`schema: 1`) for the open project (or `decision_os` when empty).
    pub active_mode_schema: ModeSchema,
    /// `true` when the project was written by a newer Keystave format/schema and is opened read-only.
    #[serde(default)]
    pub read_only_newer_format: bool,
    /// The assistant's `[agent] permission` level (one of `AGENT_PERMISSION_LEVELS`).
    pub agent_permission: String,
    /// What external agents may change over MCP (`[mcp] permission`, `MCP_PERMISSION_LEVELS`).
    pub mcp_permission: String,
    /// Monotonic domain revisions (`snapshot_revisions` polls these before fetching the full snapshot).
    #[serde(default)]
    pub revisions: WorkbenchRevisions,
}

fn default_true() -> bool {
    true
}
