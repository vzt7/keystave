use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{bail, Context, Result};
use keystave_core::agent_rules::{
    render_agent_rules, upsert_agent_rules, RulesFormat, RULES_BEGIN_MARKER,
};
pub use keystave_core::ProjectSummary;
use keystave_core::{
    delete_theme_in_ks_dir, delete_vault_theme, dispatch_tool_call_with_channel,
    effective_ks_home_for_vault, handle_rpc_value_with_options, is_initialized_vault_dir,
    list_projects_in_home, local_today, mcp_tool_definitions, read_mcp_tray_config_in_home,
    read_project_summary, read_registered_projects_in_home, register_project_in_home,
    relocate_project_in_home, remove_project_from_home, rename_theme_in_ks_dir, rename_vault_theme,
    resolve_project_root_in_home, resolve_vault_project_id_from_root,
    sanitize_project_slug as sanitize_slug, save_theme_in_ks_dir, scan_source_tree,
    themes_dir_signature, themes_ks_dir_signature, write_mcp_tray_config_in_home,
    BranchWhatIfRequest, CanvasThemeCatalog, CanvasThemeDraft, CanvasThemeName, InvalidateRequest,
    JsonRpcError, JsonRpcResponse, McpCallOptions, McpPermission, ModeChangePreview,
    ModeDraftValidation, ModeLibraryEntry, ModeSchema, NodeClass, OverviewResponse,
    RevalidateRequest, RouterSection, SceneLayout, StructurerRouter, UndoResponse,
    UpsertCaseRequest, UpsertCaseResponse, UpsertNodeInput, Vault, ViewportDimension,
    DEFAULT_CANVAS_THEME_ID, MCP_PROTOCOL_VERSION,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::scene_view::{FrameTelemetry, SceneView};
use crate::theme::VisualTheme;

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
fn provider_protocol(provider: &str) -> &'static str {
    match provider.trim().to_ascii_lowercase().as_str() {
        "anthropic" => "anthropic",
        "openai" => "openai",
        _ => "openai-compatible",
    }
}

/// Keeps a stored key only while it would still be sent to the same endpoint (same base URL
/// and wire protocol), so re-pointing the provider without re-entering a key never leaks it.
fn retained_api_key(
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
const INBOX_CASE_ID: &str = "inbox-dump";

/// A document read by the assistant is cut here (the request budget is smaller still).
const AGENT_READ_LIMIT_BYTES: usize = 200 * 1024;
const AGENT_DIFF_PREVIEW_CHARS: usize = 400;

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

const SAFETY_SYNC_INTERVAL: std::time::Duration = std::time::Duration::from_secs(30);

/// High-level Workbench Controller bridging `keystave_core::Vault` and the host-side canvas state
/// ([`SceneView`]). Powers the Tauri v2 IPC commands (`apps/desktop/src-tauri`); the canvas itself
/// renders in the webview, so the controller holds no GPU resources.
pub struct WorkbenchController {
    /// Global Keystave configuration directory (`~/.keystave` or `$KEYSTAVE_HOME`, or `<temp_vault>/.keystave` in isolated single-vault tests).
    pub home_dir: PathBuf,
    /// `[agent] permission` of `home_dir`, cached; `set_agent_permission` writes it.
    pub agent_permission: String,
    /// `[mcp] permission` of `home_dir`, cached; `set_mcp_permission` writes it.
    pub mcp_permission: String,
    pub active_project_id: String,
    pub vault: Option<Vault>,
    pub view: SceneView,
    pub current_scene: SceneLayout,
    pub active_branch_id: String,
    pub show_what_if_overlay: bool,
    pub active_file_path: String,
    pub runtime_mode: AppRuntimeMode,
    pub close_to_tray_enabled: bool,
    pub mcp_project_scope: String,
    pub tray_icon_status_mode: String,
    pub tray_menu_show_status: bool,
    pub http_port: u16,
    pub mcp_call_count: usize,
    pub last_mcp_tool: Option<String>,
    pub last_mcp_agent: Option<String>,
    pub last_frame: FrameTelemetry,
    /// Canvas themes layered from `home_dir/themes/` and (when distinct) `<active_project>/.keystave/themes/`.
    pub canvas_themes: CanvasThemeCatalog,
    canvas_themes_signature: String,
    pub revisions: WorkbenchRevisions,
    last_safety_sync: Instant,
}

impl WorkbenchController {
    pub fn new(vault: Vault, width: u32, height: u32) -> Result<Self> {
        let home_dir = effective_ks_home_for_vault(vault.root());
        Self::new_with_home(home_dir, Some(vault), width, height)
    }

    pub fn new_with_home(
        home_dir: PathBuf,
        mut initial_vault: Option<Vault>,
        width: u32,
        height: u32,
    ) -> Result<Self> {
        let active_project_id = if let Some(ref vault) = initial_vault {
            match register_project_in_home(&home_dir, vault.root()) {
                Ok(summary) => summary.project_id,
                Err(_) => resolve_vault_project_id_from_root(vault.root()),
            }
        } else {
            String::new()
        };

        let mut view = SceneView::new(width, height);
        let active_root = initial_vault.as_ref().map(Vault::root);
        let canvas_themes_signature = combined_themes_signature(&home_dir, active_root);
        let canvas_themes = CanvasThemeCatalog::load_layered(&home_dir, active_root);
        let initial_theme_id = Vault::read_default_theme_from_ks_dir(&home_dir)
            .or_else(|| {
                initial_vault
                    .as_ref()
                    .map(|v| v.config().vault.default_theme.clone())
            })
            .unwrap_or_else(|| DEFAULT_CANVAS_THEME_ID.to_string());
        view.apply_theme(VisualTheme::from_canvas_theme(
            canvas_themes.resolve_or_default(&initial_theme_id),
        ));

        let show_what_if_overlay = true;
        let (current_scene, active_file_path) = if let Some(ref mut vault) = initial_vault {
            let scene = vault.compute_layout(show_what_if_overlay, true)?;
            let default_file = default_active_file(vault);
            (scene, default_file)
        } else {
            (empty_scene_layout(), String::new())
        };
        let last_frame = view.step(&current_scene, 0.0);

        let (persisted_scope, _, persisted_icon_mode, persisted_menu_status) =
            read_mcp_tray_config_in_home(&home_dir);
        if !active_project_id.is_empty() {
            let _ = write_mcp_tray_config_in_home(
                &home_dir,
                &persisted_scope,
                Some(&active_project_id),
                &persisted_icon_mode,
                persisted_menu_status,
            );
        }

        Ok(Self {
            agent_permission: Vault::read_agent_permission_from_ks_dir(&home_dir).to_string(),
            mcp_permission: Vault::read_mcp_permission_from_ks_dir(&home_dir).to_string(),
            home_dir,
            active_project_id,
            vault: initial_vault,
            view,
            current_scene,
            active_branch_id: "main".to_string(),
            show_what_if_overlay,
            active_file_path,
            runtime_mode: AppRuntimeMode::Workbench,
            close_to_tray_enabled: true,
            mcp_project_scope: persisted_scope,
            tray_icon_status_mode: persisted_icon_mode,
            tray_menu_show_status: persisted_menu_status,
            http_port: 4319,
            mcp_call_count: 0,
            last_mcp_tool: None,
            last_mcp_agent: None,
            last_frame,
            canvas_themes,
            canvas_themes_signature,
            revisions: WorkbenchRevisions::default(),
            last_safety_sync: Instant::now(),
        })
    }

    pub fn active_project_root(&self) -> Option<&Path> {
        self.vault.as_ref().map(Vault::root)
    }

    fn require_vault(&self) -> Result<&Vault> {
        self.vault.as_ref().ok_or_else(|| {
            anyhow::anyhow!(
                "No active project directory open. Choose or initialize a project folder first."
            )
        })
    }

    fn require_vault_mut(&mut self) -> Result<&mut Vault> {
        self.vault.as_mut().ok_or_else(|| {
            anyhow::anyhow!(
                "No active project directory open. Choose or initialize a project folder first."
            )
        })
    }

    fn ensure_project_writable(&self) -> Result<()> {
        if self
            .vault
            .as_ref()
            .is_some_and(Vault::is_read_only_newer_format)
        {
            bail!("Project was written by a newer version of Keystave and is opened read-only; upgrade Keystave to modify it.");
        }
        Ok(())
    }

    /// Reloads the canvas theme catalog when a file in `.keystave/themes/` changed, and re-applies
    /// the active theme (or the default, if its file is gone or now broken). Returns whether it reloaded.
    pub fn refresh_canvas_themes(&mut self) -> bool {
        let signature = combined_themes_signature(&self.home_dir, self.active_project_root());
        if signature == self.canvas_themes_signature {
            return false;
        }
        self.load_canvas_themes(signature);
        self.revisions.config += 1;
        self.revisions.scene += 1;
        true
    }

    /// Reloads the catalog even if the theme files' fingerprint looks unchanged (a file rewritten
    /// within the same second, or the last file deleted).
    fn reload_canvas_themes(&mut self) {
        let signature = combined_themes_signature(&self.home_dir, self.active_project_root());
        self.load_canvas_themes(signature);
        self.revisions.config += 1;
        self.revisions.scene += 1;
    }

    fn load_canvas_themes(&mut self, signature: String) {
        self.canvas_themes_signature = signature;
        self.canvas_themes =
            CanvasThemeCatalog::load_layered(&self.home_dir, self.active_project_root());
        let active = self.canvas_themes.resolve_or_default(&self.view.theme.id);
        let next = VisualTheme::from_canvas_theme(active);
        if next != self.view.theme {
            self.view.apply_theme(next);
        }
    }

    /// IPC 1: `set_viewport_dimension({ dimension: '2d' | '2.5d' | '3d' })`
    pub fn set_viewport_dimension(
        &mut self,
        dimension: ViewportDimension,
    ) -> Result<FrameTelemetry> {
        if self.view.camera.active_dimension != dimension {
            self.revisions.scene += 1;
        }
        self.view.camera.set_dimension(dimension);
        let frame = self.view.step(&self.current_scene, 1.0 / 120.0);
        self.last_frame = frame.clone();
        Ok(frame)
    }

    /// IPC 1B: `set_camera_orbit({ yaw: f32, pitch: f32 })`
    pub fn set_camera_orbit(&mut self, yaw: f32, pitch: f32) -> Result<FrameTelemetry> {
        self.view.camera.set_orbit(yaw, pitch);
        let frame = self.view.step(&self.current_scene, 1.0 / 120.0);
        self.last_frame = frame.clone();
        Ok(frame)
    }

    /// IPC 2: `set_scrubber_timestamp({ timestamp: string | null })`
    pub fn set_scrubber_timestamp(&mut self, timestamp: Option<String>) -> Result<FrameTelemetry> {
        if self.view.scrubber_timestamp != timestamp {
            self.revisions.scene += 1;
        }
        self.view.set_scrubber_timestamp(timestamp);
        let frame = self.view.step(&self.current_scene, 0.0);
        self.last_frame = frame.clone();
        Ok(frame)
    }

    /// IPC 3: `highlight_entity_thread({ entity_name: string | null })`
    pub fn highlight_entity_thread(
        &mut self,
        entity_name: Option<String>,
    ) -> Result<FrameTelemetry> {
        if self.view.highlighted_entity != entity_name {
            self.revisions.scene += 1;
        }
        self.view.set_highlighted_entity(entity_name);
        let frame = self.view.step(&self.current_scene, 0.0);
        self.last_frame = frame.clone();
        Ok(frame)
    }

    /// IPC 4: `set_visual_theme({ theme_id: string })`
    ///
    /// A former built-in id (`maquette`, ...) selects the renamed theme, and the reply carries the
    /// current id.
    /// A changed theme is also stored as `[vault] default_theme` in `home_dir/config.toml`, the file
    /// [`Self::new_with_home`] reads, so it survives restarts and project switches. The timings cover
    /// the switch and its frame, not that write.
    pub fn set_visual_theme(&mut self, theme_id: &str) -> Result<ThemeSwitchTelemetry> {
        let start = Instant::now();
        let previous_theme_id = self.view.theme.id.clone();
        let Some(canvas_theme) = self.canvas_themes.get(theme_id) else {
            bail!("unknown canvas theme `{theme_id}`");
        };
        let theme = VisualTheme::from_canvas_theme(canvas_theme);
        let theme_name = theme.name.clone();
        let uniform_apply_micros = self.view.apply_theme(theme);
        let frame = self.view.step(&self.current_scene, 0.0);
        self.last_frame = frame.clone();
        let total_frame_micros = start.elapsed().as_micros();
        if self.view.theme.id != previous_theme_id {
            Vault::write_default_theme_to_ks_dir(&self.home_dir, &self.view.theme.id)
                .context("store the theme choice as [vault] default_theme")?;
        }
        self.revisions.config += 1;
        self.revisions.scene += 1;
        Ok(ThemeSwitchTelemetry {
            theme_id: self.view.theme.id.clone(),
            theme_name,
            uniform_apply_micros,
            total_frame_micros,
            frame,
        })
    }

    /// IPC: `save_canvas_theme({ theme: CanvasThemeDraft })`
    ///
    /// Writes the theme to `themes/<id>.yml` in `home_dir`, reloads the catalog and
    /// switches to the saved theme. A rejected theme writes nothing and keeps the current one.
    pub fn save_canvas_theme(&mut self, draft: &CanvasThemeDraft) -> Result<ThemeSwitchTelemetry> {
        save_theme_in_ks_dir(&self.home_dir, draft)
            .map_err(|message| anyhow::anyhow!("theme `{}` was not saved: {message}", draft.id))?;
        self.reload_canvas_themes();
        self.set_visual_theme(&draft.id)
    }

    /// IPC: `delete_canvas_theme({ theme_id })`
    ///
    /// Deletes the custom theme file and reloads the catalog. When the deleted theme was active, the
    /// built-in it overrode (or else the default theme) becomes active.
    pub fn delete_canvas_theme(&mut self, theme_id: &str) -> Result<ThemeSwitchTelemetry> {
        if let Err(home_msg) = delete_theme_in_ks_dir(&self.home_dir, theme_id) {
            let deleted_in_project = self
                .active_project_root()
                .filter(|vr| !same_path(&self.home_dir, &vr.join(".keystave")))
                .and_then(|vr| delete_vault_theme(vr, theme_id).ok());
            if deleted_in_project.is_none() {
                bail!("theme `{theme_id}` was not deleted: {home_msg}");
            }
        }
        // Read before the reload, which falls back to the default theme for a vanished id.
        let active = self.view.theme.id.clone();
        self.reload_canvas_themes();
        let next = if self.canvas_themes.get(&active).is_some() {
            active
        } else {
            DEFAULT_CANVAS_THEME_ID.to_string()
        };
        self.set_visual_theme(&next)
    }

    /// IPC: `rename_canvas_theme({ theme_id, new_id, name? })`
    ///
    /// Renames a custom theme's id (and file) and optionally its display name, reloads the catalog and
    /// keeps the renamed theme active if it was.
    pub fn rename_canvas_theme(
        &mut self,
        theme_id: &str,
        new_id: &str,
        name: Option<CanvasThemeName>,
    ) -> Result<ThemeSwitchTelemetry> {
        if let Err(home_msg) =
            rename_theme_in_ks_dir(&self.home_dir, theme_id, new_id, name.clone())
        {
            let renamed_in_project = self
                .active_project_root()
                .filter(|vr| !same_path(&self.home_dir, &vr.join(".keystave")))
                .and_then(|vr| rename_vault_theme(vr, theme_id, new_id, name).ok());
            if renamed_in_project.is_none() {
                bail!("theme `{theme_id}` was not renamed: {home_msg}");
            }
        }
        // Read before the reload, which falls back to the default theme for a vanished id.
        let active = self.view.theme.id.clone();
        self.reload_canvas_themes();
        let next = if active == theme_id {
            new_id.trim().to_string()
        } else {
            active
        };
        self.set_visual_theme(&next)
    }

    /// IPC 5: `set_active_branch({ branch_id: string, show_what_if_overlay: boolean })`
    pub fn set_active_branch(
        &mut self,
        branch_id: String,
        show_what_if_overlay: bool,
    ) -> Result<FrameTelemetry> {
        self.active_branch_id = branch_id;
        self.show_what_if_overlay = show_what_if_overlay;
        if let Some(ref mut vault) = self.vault {
            self.current_scene = vault.compute_layout(self.show_what_if_overlay, true)?;
        }
        self.revisions.scene += 1;
        Ok(self.view.step(&self.current_scene, 0.0))
    }

    /// The case id of the document open in the editor, when it is a case.
    fn open_case_id(&self) -> Option<String> {
        self.active_file_path
            .strip_prefix("cases/")
            .and_then(|rel| Path::new(rel).file_stem())
            .and_then(|stem| stem.to_str())
            .filter(|stem| !stem.is_empty())
            .map(str::to_string)
    }

    /// The vault's first case, if it has any.
    fn first_case_id(&self) -> Option<String> {
        self.vault
            .as_ref()?
            .overview()
            .ok()
            .and_then(|ov| ov.cases.first().map(|c| c.case_id.clone()))
    }

    /// The case a write targets when its caller names none: the open case, else the vault's
    /// first case, else [`INBOX_CASE_ID`] (which the write creates).
    fn implicit_target_case(&self) -> String {
        self.open_case_id()
            .or_else(|| self.first_case_id())
            .unwrap_or_else(|| INBOX_CASE_ID.to_string())
    }

    /// IPC 6: `submit_cmd_k_dump({ case_id?: string, raw_text: string })`
    pub fn submit_cmd_k_dump(
        &mut self,
        case_id: Option<String>,
        raw_text: &str,
    ) -> Result<CmdKDumpResult> {
        let start = Instant::now();
        let target_case = case_id.unwrap_or_else(|| self.implicit_target_case());
        let show_overlay = self.show_what_if_overlay;

        let vault = self.require_vault_mut()?;
        let upsert = vault.submit_natural_language_dump(
            &target_case,
            Some("Cmd+K Captures".to_string()),
            raw_text,
            &local_today(),
            "gui-cmd-k",
        )?;
        let next_scene = vault.compute_layout(show_overlay, true)?;

        self.active_file_path = upsert.file_path.clone();
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        if let Some(last_id) = upsert.upserted_node_ids.last() {
            if let Some(node) = self
                .current_scene
                .nodes
                .iter()
                .find(|n| &n.node_id == last_id)
            {
                let pos = self.view.camera.interpolate_node(node);
                self.view.camera.fly_to_position(pos);
            }
        }

        let frame = self.view.step(&self.current_scene, 1.0 / 120.0);
        Ok(CmdKDumpResult {
            upsert,
            total_elapsed_micros: start.elapsed().as_micros(),
            frame,
        })
    }

    /// IPC 7: `undo_last_mutation({ mutation_id?: string })`
    pub fn undo_last_mutation(&mut self, mutation_id: Option<String>) -> Result<UndoRefreshResult> {
        let start = Instant::now();
        let vault = self.require_vault_mut()?;
        let undo = vault.undo_mutation(mutation_id.as_deref())?;
        let next_scene = vault.compute_layout(true, true)?;
        self.show_what_if_overlay = true;
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        let frame = self.view.step(&self.current_scene, 1.0 / 120.0);
        Ok(UndoRefreshResult {
            undo,
            total_elapsed_micros: start.elapsed().as_micros(),
            frame,
        })
    }

    /// Confirms that a `stale` node remains valid (`(revalidated @date)`), weaves the revalidation
    /// into `cases/<case_id>.md` with an Undo snapshot, and refreshes the 3D scene and HUD state.
    pub fn revalidate_stale_node(
        &mut self,
        case_id: &str,
        node_id: &str,
        branch_id: Option<String>,
        revalidated_at: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        let resolved_branch = branch_id
            .filter(|b| !b.trim().is_empty())
            .unwrap_or_else(|| self.active_branch_id.clone());
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        vault.revalidate(
            &RevalidateRequest {
                case_id: case_id.trim().to_string(),
                branch_id: resolved_branch,
                target_node_id: node_id.trim().to_string(),
                revalidated_at,
            },
            "hud-inspect",
        )?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// Non-destructively invalidates a node (`(falsified @date)`) from the HUD inspect card,
    /// cascading `(stale)` to downstream dependents, recording an Undo snapshot, and refreshing the scene.
    pub fn invalidate_node_from_hud(
        &mut self,
        case_id: &str,
        target_node_id: &str,
        falsified_by_node_id: Option<String>,
        invalidated_at: Option<String>,
        branch_id: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        let resolved_branch = branch_id
            .filter(|b| !b.trim().is_empty())
            .unwrap_or_else(|| self.active_branch_id.clone());
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        vault.invalidate(
            &InvalidateRequest {
                case_id: case_id.trim().to_string(),
                branch_id: resolved_branch,
                target_node_id: target_node_id.trim().to_string(),
                falsified_by_node_id,
                invalidated_at,
            },
            "hud-inspect",
        )?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 8: Opens a vault file (`sources/...`, `cases/*.md`, `principles/*.md`, or `what-if/*.md`) in the active CodeMirror 6 tab.
    pub fn open_markdown_file(&mut self, rel_path: &str) -> Result<WorkbenchHudSnapshot> {
        let root = self.require_vault()?.root();
        let _ = Vault::resolve_rel_path_in_root(root, rel_path)?;
        self.active_file_path = normalize_rel_path_slashes(rel_path);
        self.revisions.files += 1;
        self.snapshot_state()
    }

    /// IPC 9: Saves direct CodeMirror 6 edits to free-form `sources/...` notes.
    /// Structured documents (`cases/*`, `principles/*`, `what-if/*`) are read-only in the editor.
    pub fn save_markdown_file(
        &mut self,
        rel_path: &str,
        content: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        let clean_rel = normalize_rel_path_slashes(rel_path);
        if !clean_rel.starts_with("sources/") {
            bail!(
                "Structured document `{clean_rel}` is read-only in the editor; use the structured node inspector or assistant tools instead."
            );
        }
        self.write_and_sync_markdown_file(&clean_rel, content, "editor-cm6")
    }

    fn write_and_sync_markdown_file(
        &mut self,
        rel_path: &str,
        content: &str,
        channel: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        let clean_rel = normalize_rel_path_slashes(rel_path);
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        let abs_path = Vault::resolve_rel_path_in_root(vault.root(), &clean_rel)?;
        let previous_md = if abs_path.exists() {
            fs::read_to_string(&abs_path).ok()
        } else {
            None
        };
        if let Some(parent) = abs_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&abs_path, content.as_bytes())?;
        if let Some(prev) = previous_md.filter(|p| p != content) {
            let case_id = Path::new(&clean_rel)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("doc");
            let mut_id = format!("mut-edit-{}-{}", case_id, content.len());
            let summary = format!("Edited {clean_rel}");
            let _ = vault.db().record_mutation(
                &mut_id,
                case_id,
                &clean_rel,
                channel,
                &summary,
                &prev,
                &format!("len-{}", content.len()),
            );
        }
        vault.sync_file(&abs_path)?;
        let is_indexed = !clean_rel.starts_with("sources/");
        let next_scene = if is_indexed {
            Some(vault.compute_layout(show_overlay, true)?)
        } else {
            None
        };
        self.active_file_path = clean_rel;
        if let Some(scene) = next_scene {
            self.current_scene = scene;
            self.revisions.scene += 1;
        }
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 9B: Creates or updates a structured node via `Vault::upsert` (`allow_replace_edges: true`)
    /// or `Vault::upsert_what_if_node` from the HUD Structured Node Inspector.
    pub fn upsert_structured_node(
        &mut self,
        case_id: &str,
        branch_id: Option<String>,
        node: UpsertNodeInput,
        section_heading: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        let resolved_branch = branch_id
            .filter(|b| !b.trim().is_empty())
            .unwrap_or_else(|| self.active_branch_id.clone());
        let target_case = if case_id.trim().is_empty() {
            self.implicit_target_case()
        } else {
            case_id.trim().to_string()
        };
        let show_overlay = self.show_what_if_overlay;
        if resolved_branch != "main" {
            let vault = self.require_vault_mut()?;
            let _ = vault.upsert_what_if_node(&resolved_branch, Some(&target_case), node)?;
            self.current_scene = vault.compute_layout(true, true)?;
            self.active_branch_id = resolved_branch;
            self.show_what_if_overlay = true;
        } else {
            let vault = self.require_vault_mut()?;
            let res = vault.upsert(
                &UpsertCaseRequest {
                    case_id: target_case,
                    case_meta: None,
                    branch_id: "main".to_string(),
                    section_heading,
                    nodes: vec![node],
                    principles_file: None,
                    principles: Vec::new(),
                    promote_node_ids: Vec::new(),
                    allow_replace_edges: true,
                },
                "hud-inspector",
            )?;
            let next_scene = vault.compute_layout(show_overlay, true)?;
            self.active_file_path = res.file_path;
            self.current_scene = next_scene;
        }
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 9C: Deletes a structured node from `cases/<case_id>.md` (or from a `what-if/*` branch)
    /// with an undoable `mutation_log` snapshot.
    pub fn delete_structured_node(
        &mut self,
        case_id: &str,
        node_id: &str,
        branch_id: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        let resolved_branch = branch_id
            .filter(|b| !b.trim().is_empty())
            .unwrap_or_else(|| self.active_branch_id.clone());
        let show_overlay = self.show_what_if_overlay;
        if resolved_branch != "main" {
            let vault = self.require_vault_mut()?;
            let _ = vault.delete_what_if_node(&resolved_branch, node_id)?;
            self.current_scene = vault.compute_layout(show_overlay, true)?;
        } else {
            let vault = self.require_vault_mut()?;
            let _ = vault.delete_case_node(case_id, node_id, "hud-inspector")?;
            self.current_scene = vault.compute_layout(show_overlay, true)?;
        }
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 9D: Promotes a case-resident node into `principles/<principles_file>.md` (`core-principles`
    /// by default) and redirects intra-case edges in one atomic undoable multi-file mutation.
    pub fn promote_node_to_principle(
        &mut self,
        case_id: &str,
        node_id: &str,
        principles_file: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        let _ = vault.upsert(
            &UpsertCaseRequest {
                case_id: case_id.trim().to_string(),
                case_meta: None,
                branch_id: "main".to_string(),
                section_heading: None,
                nodes: Vec::new(),
                principles_file,
                principles: Vec::new(),
                promote_node_ids: vec![node_id.trim().to_string()],
                allow_replace_edges: false,
            },
            "hud-inspector",
        )?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// Sets how far the built-in assistant may act without asking (`[agent] permission` in
    /// `home_dir/config.toml`; one setting for every project).
    pub fn set_agent_permission(&mut self, level: &str) -> Result<WorkbenchHudSnapshot> {
        Vault::write_agent_permission_to_ks_dir(&self.home_dir, level)?;
        self.agent_permission =
            Vault::read_agent_permission_from_ks_dir(&self.home_dir).to_string();
        self.revisions.config += 1;
        self.snapshot_state()
    }

    /// Sets what external agents may change over MCP (`[mcp] permission` in
    /// `home_dir/config.toml`; `ks mcp` reads the same file on every write).
    pub fn set_mcp_permission(&mut self, level: &str) -> Result<WorkbenchHudSnapshot> {
        Vault::write_mcp_permission_to_ks_dir(&self.home_dir, level)?;
        self.mcp_permission = Vault::read_mcp_permission_from_ks_dir(&self.home_dir).to_string();
        self.revisions.config += 1;
        self.revisions.tray += 1;
        self.snapshot_state()
    }

    /// The built-in assistant's tools, always against the active project and attributed to
    /// [`AGENT_CHANNEL`]: the `keystave-core` tools external agents call over MCP
    /// (`keystave_recall`, `keystave_overview`, `keystave_upsert`, `keystave_invalidate`) plus
    /// `keystave_read_document` and `keystave_edit_document` (exact-text replacement).
    pub fn agent_tool_call(&mut self, tool: &str, args: Value) -> Result<AgentToolOutcome> {
        let on_what_if = self.active_branch_id != "main" && !self.active_branch_id.is_empty();
        let active_branch = self.active_branch_id.clone();
        let show_overlay = self.show_what_if_overlay;
        let is_write_tool = matches!(
            tool,
            "keystave_invalidate" | "keystave_upsert" | "keystave_edit_document"
        );
        let result = match tool {
            "keystave_recall" | "keystave_overview" | "keystave_list_sources" => {
                let vault = self.require_vault_mut()?;
                dispatch_tool_call_with_channel(vault, tool, args, AGENT_CHANNEL)?
            }
            "keystave_invalidate" => {
                let mut args = args;
                if let Some(obj) = args.as_object_mut() {
                    obj.insert("branch_id".to_string(), Value::String(active_branch));
                }
                let vault = self.require_vault_mut()?;
                dispatch_tool_call_with_channel(vault, tool, args, AGENT_CHANNEL)?
            }
            "keystave_upsert" => {
                let requested_branch = args
                    .get("branch_id")
                    .and_then(Value::as_str)
                    .unwrap_or("main");
                if on_what_if || (requested_branch != "main" && !requested_branch.is_empty()) {
                    bail!("keystave_upsert writes mainline Markdown; on a what-if branch use upsert_what_if_node");
                }
                let vault = self.require_vault_mut()?;
                dispatch_tool_call_with_channel(vault, tool, args, AGENT_CHANNEL)?
            }
            "keystave_read_document" => self.agent_read_document(&args)?,
            "keystave_edit_document" => {
                if on_what_if {
                    bail!(
                        "documents are read-only on what-if branch {}; switch to main to edit them",
                        self.active_branch_id
                    );
                }
                self.agent_edit_document(&args)?
            }
            other => bail!("unknown assistant tool: {other}"),
        };
        if is_write_tool {
            let next_scene = self
                .require_vault_mut()?
                .compute_layout(show_overlay, true)?;
            self.current_scene = next_scene;
            self.revisions.scene += 1;
            self.revisions.files += 1;
            self.revisions.mutations += 1;
        }
        Ok(AgentToolOutcome {
            result,
            snapshot: self.snapshot_state()?,
        })
    }

    /// Variant of [`Self::agent_tool_call`] that omits building the full `WorkbenchHudSnapshot`
    /// when a read-only tool is invoked and the caller's `known_revisions` already match `self.revisions`.
    pub fn agent_tool_call_with_known_revisions(
        &mut self,
        tool: &str,
        args: Value,
        known_revisions: Option<WorkbenchRevisions>,
    ) -> Result<Value> {
        let is_write_tool = matches!(
            tool,
            "keystave_invalidate" | "keystave_upsert" | "keystave_edit_document"
        );
        if !is_write_tool && known_revisions == Some(self.revisions) {
            let result = match tool {
                "keystave_recall" | "keystave_overview" | "keystave_list_sources" => {
                    let vault = self.require_vault_mut()?;
                    dispatch_tool_call_with_channel(vault, tool, args, AGENT_CHANNEL)?
                }
                "keystave_read_document" => self.agent_read_document(&args)?,
                other => bail!("unknown assistant tool: {other}"),
            };
            return Ok(json!({
                "snapshot_omitted": true,
                "revisions": self.revisions,
                "result": result,
            }));
        }
        let outcome = self.agent_tool_call(tool, args)?;
        Ok(serde_json::to_value(outcome)?)
    }

    /// O(1) slim delta payload for view/camera/theme/scrubber/highlight commands (`snapshot_omitted: true`).
    pub fn slim_view_snapshot(&self) -> Value {
        json!({
            "snapshot_omitted": true,
            "revisions": self.revisions,
            "latest_frame": self.last_frame,
            "active_dimension": self.view.camera.active_dimension,
            "active_theme_id": self.view.theme.id,
            "scrubber_timestamp": self.view.scrubber_timestamp,
            "highlighted_entity": self.view.highlighted_entity,
        })
    }

    pub fn revisions(&self) -> WorkbenchRevisions {
        self.revisions
    }

    fn agent_read_document(&self, args: &Value) -> Result<Value> {
        let rel_path = args
            .get("path")
            .and_then(Value::as_str)
            .context("Missing 'path' string")?;
        let clean_rel = normalize_rel_path_slashes(rel_path);
        let abs_path = Vault::resolve_rel_path_in_root(self.require_vault()?.root(), &clean_rel)?;
        let text =
            fs::read_to_string(&abs_path).with_context(|| format!("{clean_rel} does not exist"))?;
        let truncated = text.len() > AGENT_READ_LIMIT_BYTES;
        let mut end = text.len().min(AGENT_READ_LIMIT_BYTES);
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        Ok(json!({
            "path": clean_rel,
            "content": &text[..end],
            "truncated": truncated,
            "bytes": text.len(),
        }))
    }

    /// Replaces `old_text` (exactly once, or everywhere with `replace_all`) in an existing project
    /// document. The edit is undoable (`mutation_log`) and is rolled back if the result no longer
    /// syncs, so the assistant cannot leave a case file the index cannot read.
    fn agent_edit_document(&mut self, args: &Value) -> Result<Value> {
        let rel_path = args
            .get("path")
            .and_then(Value::as_str)
            .context("Missing 'path' string")?;
        let old_text = args
            .get("old_text")
            .and_then(Value::as_str)
            .context("Missing 'old_text' string")?;
        let new_text = args
            .get("new_text")
            .and_then(Value::as_str)
            .context("Missing 'new_text' string")?;
        let replace_all = args
            .get("replace_all")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let clean_rel = normalize_rel_path_slashes(rel_path);
        if !clean_rel.starts_with("sources/") {
            bail!(
                "keystave_edit_document can only edit free-form notes under sources/* (`{clean_rel}` is a structured document; use keystave_upsert or keystave_invalidate instead)"
            );
        }
        self.ensure_project_writable()?;
        if old_text.is_empty() {
            bail!("old_text is empty; quote the exact text to replace");
        }
        let vault = self.require_vault_mut()?;
        let abs_path = Vault::resolve_rel_path_in_root(vault.root(), &clean_rel)?;
        let previous =
            fs::read_to_string(&abs_path).with_context(|| format!("{clean_rel} does not exist"))?;
        let matches = previous.matches(old_text).count();
        if matches == 0 {
            bail!("old_text was not found in {clean_rel}; read the document and quote it exactly");
        }
        if matches > 1 && !replace_all {
            bail!("old_text matches {matches} places in {clean_rel}; include more surrounding text or set replace_all");
        }
        let updated = if replace_all {
            previous.replace(old_text, new_text)
        } else {
            previous.replacen(old_text, new_text, 1)
        };
        if updated == previous {
            bail!("the edit changes nothing");
        }

        fs::write(&abs_path, updated.as_bytes())?;
        if let Err(err) = vault.sync_file(&abs_path) {
            fs::write(&abs_path, previous.as_bytes())?;
            let _ = vault.sync_file(&abs_path);
            bail!("the edited document no longer parses, so it was restored: {err:#}");
        }
        let case_id = Path::new(&clean_rel)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("doc");
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let mutation_id = format!("mut-agent-{stamp:x}");
        let summary = format!("Assistant edited {clean_rel}");
        vault.db().record_mutation(
            &mutation_id,
            case_id,
            &clean_rel,
            AGENT_CHANNEL,
            &summary,
            &previous,
            &format!("len-{}", updated.len()),
        )?;
        let clip = |text: &str| -> String { text.chars().take(AGENT_DIFF_PREVIEW_CHARS).collect() };
        Ok(json!({
            "path": clean_rel,
            "mutation_id": mutation_id,
            "replacements": if replace_all { matches } else { 1 },
            "old_text": clip(old_text),
            "new_text": clip(new_text),
        }))
    }

    /// IPC 10: Creates a new Case `.md` file in `.keystave/cases/<case_id>.md` (`cases/<case_id>.md`).
    pub fn create_markdown_file(
        &mut self,
        case_id: &str,
        title: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        let clean_slug: String = case_id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c.to_ascii_lowercase()
                } else {
                    '-'
                }
            })
            .collect();
        let slug = clean_slug.trim_matches('-');
        let slug = if slug.is_empty() { "new-case" } else { slug };
        let rel_path = format!("cases/{slug}.md");
        let active_summary = read_project_summary(
            self.require_vault()?.root(),
            &self.active_project_id,
            &self.active_project_id,
        );
        let active_mode = match active_summary.mode.as_str() {
            "universal_core" | "venture_decision" | "research_inquiry" | "knowledge_inquiry"
            | "narrative_engine" | "adr_architect" => active_summary.mode.as_str(),
            _ => "decision_os",
        };
        let (track, first_tag, first_text) = match active_mode {
            "universal_core" => ("Universal-Life", "记录", "初始客观事件与见闻记录"),
            "adr_architect" => (
                "System-Architecture",
                "现象",
                "初始系统现象、压测指标与故障现场记录",
            ),
            "venture_decision" => ("Venture-Strategy", "局势", "初始市场局势与核心筹码记录"),
            "research_inquiry" => ("Deep-Probe", "线索", "初始一手调查线索与实证记录"),
            "knowledge_inquiry" => ("Inquiry-Stream", "摘录", "初始原典摘录或见闻记录"),
            "narrative_engine" => ("Main-Storyline", "设定", "初始时代背景与正史设定记录"),
            _ => ("Core-Track", "痛点", "初始关键痛点与经历记录"),
        };
        let today = local_today();
        let template = format!(
            "---\ncase_id: {slug}\ntitle: \"{title}\"\ntrack: {track}\ntags: [draft]\nstatus: active\n---\n\n# {title}\n\n## 核心脉络\n- [{first_tag}] #f-001 @{today} {first_text}\n"
        );
        self.write_and_sync_markdown_file(&rel_path, &template, "create-case")
    }

    /// Inspects a directory chosen in the native OS folder picker so the HUD can auto-adapt:
    /// 1. Already registered -> switch directly.
    /// 2. Existing `.keystave/` -> mount directly without overwriting.
    /// 3. Existing notes (no `.keystave/`) -> configure name/mode, init without starter case.
    /// 4. Empty directory -> configure name/mode, init with mode-matched starter case.
    pub fn inspect_project_directory(&self, raw_path: &Path) -> Result<ProjectDirectoryInspection> {
        let trimmed = raw_path.as_os_str().to_string_lossy();
        if trimmed.trim().is_empty() {
            bail!("Project directory path cannot be empty");
        }
        let resolved = fs::canonicalize(raw_path).unwrap_or_else(|_| raw_path.to_path_buf());
        if is_forbidden_ks_config_dir(&self.home_dir, &resolved) {
            bail!(
                "Cannot open `.keystave` internal configuration folder `{}` as a project directory",
                resolved.display()
            );
        }
        let exists = resolved.exists();
        let is_dir = resolved.is_dir();
        let resolved_str = resolved.to_string_lossy().into_owned();
        let entries = read_registered_projects_in_home(&self.home_dir);
        let already_registered_project_id = entries
            .iter()
            .find(|e| same_path(Path::new(&e.path), &resolved))
            .map(|e| e.project_id.clone());
        let has_keystave_dir = is_dir && is_initialized_vault_dir(&resolved);
        let existing_source_count = if is_dir {
            scan_source_tree(&resolved)
                .map(|scan| scan.files.len())
                .unwrap_or(0)
        } else {
            0
        };
        let folder_name = resolved
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("project");
        let fallback_slug = sanitize_slug(folder_name, "proj");
        let existing_meta =
            has_keystave_dir.then(|| read_project_summary(&resolved, &fallback_slug, folder_name));
        let suggested_name = existing_meta
            .as_ref()
            .map(|m| m.name.clone())
            .unwrap_or_else(|| folder_name.to_string());

        let existing_agent_rule_files = if is_dir {
            ["AGENTS.md", "CLAUDE.md", ".cursor/rules/keystave.mdc"]
                .into_iter()
                .filter(|rel| resolved.join(rel).is_file())
                .map(str::to_string)
                .collect()
        } else {
            Vec::new()
        };

        Ok(ProjectDirectoryInspection {
            path: resolved_str,
            exists,
            is_dir,
            already_registered_project_id,
            has_keystave_dir,
            existing_source_count,
            suggested_name,
            existing_meta,
            existing_agent_rule_files,
        })
    }

    /// Writes or refreshes the marked Keystave external-agent rules block (`<!-- keystave:rules:begin -->`)
    /// inside a whitelisted rules file of the active project (`AGENTS.md`, `CLAUDE.md`, or
    /// `.cursor/rules/keystave.mdc`). User-triggered via UI only; never exposed as an agent tool.
    pub fn write_project_agent_rules(&mut self, target: &str) -> Result<Value> {
        let (rel_path, format) = match target.trim() {
            "agents_md" => ("AGENTS.md", RulesFormat::Markdown),
            "claude_md" => ("CLAUDE.md", RulesFormat::Markdown),
            "cursor_rule" => (".cursor/rules/keystave.mdc", RulesFormat::Cursor),
            other => bail!("Unsupported agent rules target: {other}"),
        };
        let root = self.require_vault()?.root().to_path_buf();
        let project_id = if self.active_project_id.trim().is_empty() {
            resolve_vault_project_id_from_root(&root)
        } else {
            self.active_project_id.clone()
        };
        let abs_path = root.join(rel_path);
        let existed = abs_path.is_file();
        let existing = existed.then(|| fs::read_to_string(&abs_path)).transpose()?;
        let had_rules_before = existing
            .as_deref()
            .is_some_and(|s| s.contains(RULES_BEGIN_MARKER));
        let rendered = render_agent_rules(&project_id, format);
        let next_content = upsert_agent_rules(existing.as_deref(), &rendered)?;
        if let Some(parent) = abs_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let changed = existing.as_deref() != Some(next_content.as_str());
        if changed {
            fs::write(&abs_path, next_content.as_bytes())?;
            self.revisions.files += 1;
            self.revisions.tray += 1;
        }
        let snapshot = self.snapshot_state()?;
        Ok(json!({
            "snapshot": snapshot,
            "result": {
                "target": target.trim(),
                "rel_path": rel_path,
                "project_id": project_id,
                "created": !existed,
                "updated": changed,
                "already_installed": had_rules_before && !changed,
            }
        }))
    }

    /// Mounts an existing `.keystave/` directory or initializes `<raw_path>/.keystave/` in-place
    /// with 3-state auto-adaptation (existing `.keystave/`, existing notes folder without starter
    /// case, or empty folder with a mode-matched `01-kickoff.md` starter case), registers it in
    /// `projects.json`, and activates it.
    pub fn open_or_init_project_directory(
        &mut self,
        raw_path: &Path,
        name: Option<&str>,
        mode: Option<&str>,
        description: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        if raw_path.as_os_str().is_empty() {
            bail!("Project directory path cannot be empty");
        }
        if raw_path.exists() && !raw_path.is_dir() {
            bail!("Selected path is not a directory: {}", raw_path.display());
        }
        let candidate_check = fs::canonicalize(raw_path).unwrap_or_else(|_| raw_path.to_path_buf());
        if is_forbidden_ks_config_dir(&self.home_dir, &candidate_check) {
            bail!(
                "Cannot initialize `.keystave` internal configuration folder `{}` as a project directory",
                candidate_check.display()
            );
        }

        if is_initialized_vault_dir(&candidate_check) {
            if let Some(m) = mode.map(str::trim).filter(|s| !s.is_empty()) {
                ModeSchema::require_known_with_home(&candidate_check, Some(&self.home_dir), m)?;
            }
            let mut next_vault = Vault::open(&candidate_check)?;
            let target_root = next_vault.root().to_path_buf();
            let meta_path = target_root.join(".keystave").join("project.json");
            if !meta_path.is_file() {
                let folder_name = target_root
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("project");
                let pid = read_registered_projects_in_home(&self.home_dir)
                    .into_iter()
                    .find(|e| same_path(Path::new(&e.path), &target_root))
                    .map(|e| e.project_id)
                    .unwrap_or_else(|| keystave_core::generate_unique_project_id(folder_name));
                let display_name = name
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(folder_name);
                let resolved_mode = mode
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| next_vault.config().vault.default_mode.as_str());
                let desc = description.map(str::trim).unwrap_or("");
                write_project_meta_json(&target_root, &pid, display_name, resolved_mode, desc)?;
            }
            let _ = next_vault.sync_all();
            let summary = register_project_in_home(&self.home_dir, &target_root)?;
            return self.activate_opened_vault(summary.project_id, next_vault);
        }

        // Uninitialized folder: validate mode BEFORE creating any directory or `.keystave/` files.
        let valid_mode = mode
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("decision_os");
        ModeSchema::require_builtin_or_home(valid_mode, Some(&self.home_dir))?;

        fs::create_dir_all(raw_path)?;
        let target_root = fs::canonicalize(raw_path).unwrap_or_else(|_| raw_path.to_path_buf());
        if is_forbidden_ks_config_dir(&self.home_dir, &target_root) {
            bail!(
                "Cannot initialize `.keystave` internal configuration folder `{}` as a project directory",
                target_root.display()
            );
        }

        let existing_scan = scan_source_tree(&target_root)?;
        let has_existing_sources = !existing_scan.files.is_empty();

        let _ = Vault::init_bare(&target_root)?;
        let _ = Vault::snapshot_mode_if_missing_with_home(
            &target_root,
            valid_mode,
            Some(&self.home_dir),
        );
        // Persist chosen `default_mode` in `<target_root>/.keystave/config.toml` as well as `project.json`.
        let _ = Vault::write_default_mode_to_root(&target_root, valid_mode);

        let folder_name = target_root
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("project");
        let project_id = read_registered_projects_in_home(&self.home_dir)
            .into_iter()
            .find(|e| same_path(Path::new(&e.path), &target_root))
            .map(|e| e.project_id)
            .unwrap_or_else(|| keystave_core::generate_unique_project_id(folder_name));
        let display_name = name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(folder_name);
        let desc = description.map(str::trim).unwrap_or("");
        write_project_meta_json(&target_root, &project_id, display_name, valid_mode, desc)?;

        let mut next_vault = Vault::open(&target_root)?;
        if !has_existing_sources {
            let starter_case = target_root
                .join(".keystave")
                .join("cases")
                .join("01-kickoff.md");
            if !starter_case.exists() {
                let md = render_starter_kickoff_case_md(display_name, valid_mode, desc);
                fs::write(&starter_case, md.as_bytes())?;
                let _ = next_vault.sync_file(&starter_case);
            }
        }
        let _ = next_vault.sync_all();

        let summary = register_project_in_home(&self.home_dir, &target_root)?;
        self.activate_opened_vault(summary.project_id, next_vault)
    }

    fn activate_opened_vault(
        &mut self,
        project_id: String,
        mut next_vault: Vault,
    ) -> Result<WorkbenchHudSnapshot> {
        let next_scene = next_vault.compute_layout(self.show_what_if_overlay, true)?;
        let default_file = default_active_file(&next_vault);

        self.active_project_id = project_id;
        self.vault = Some(next_vault);
        self.current_scene = next_scene;
        self.active_branch_id = "main".to_string();
        self.active_file_path = default_file;
        self.view.set_scrubber_timestamp(None);
        self.view.set_highlighted_entity(None);
        self.last_safety_sync = Instant::now();
        let _ = write_mcp_tray_config_in_home(
            &self.home_dir,
            &self.mcp_project_scope,
            Some(&self.active_project_id),
            &self.tray_icon_status_mode,
            self.tray_menu_show_status,
        );
        self.reload_canvas_themes();
        self.bump_all_revisions();
        self.snapshot_state()
    }

    /// IPC 11: Switches the active Project in `projects.json` and reloads its Vault and SceneLayout.
    /// Never creates a ghost directory when a project's folder was moved or deleted (`path_missing`).
    pub fn switch_project(&mut self, project_id: &str) -> Result<WorkbenchHudSnapshot> {
        let trimmed = project_id.trim();
        if trimmed.is_empty() {
            bail!("project_id cannot be empty");
        }
        let entries = read_registered_projects_in_home(&self.home_dir);
        let resolved_target =
            resolve_project_root_in_home(&self.home_dir, trimmed, self.active_project_root())
                .or_else(|| {
                    (trimmed == "default")
                        .then(|| entries.first().map(|e| PathBuf::from(&e.path)))
                        .flatten()
                });
        let Some(target_root) = resolved_target else {
            bail!("Unknown project `{trimmed}`");
        };
        if !is_initialized_vault_dir(&target_root) {
            bail!(
                "Project directory `{}` is missing or moved. Relocate the directory or remove it from the project list.",
                target_root.display()
            );
        }

        let mut next_vault = Vault::open(&target_root)?;
        let _ = next_vault.sync_all();
        let summary_id = entries
            .iter()
            .find(|e| same_path(Path::new(&e.path), next_vault.root()))
            .map(|e| e.project_id.clone())
            .unwrap_or_else(|| resolve_vault_project_id_from_root(next_vault.root()));
        self.activate_opened_vault(summary_id, next_vault)
    }

    /// Updates a moved project's directory path in `projects.json` and activates it when selected.
    pub fn relocate_project_directory(
        &mut self,
        project_id: &str,
        new_path: &Path,
    ) -> Result<WorkbenchHudSnapshot> {
        let summary = relocate_project_in_home(&self.home_dir, project_id.trim(), new_path)
            .map_err(|e| anyhow::anyhow!("{e}"))?;
        if self.active_project_id == summary.project_id || self.vault.is_none() {
            return self.switch_project(&summary.project_id);
        }
        self.revisions.config += 1;
        self.revisions.files += 1;
        self.revisions.tray += 1;
        self.snapshot_state()
    }

    /// Removes `project_id` from `projects.json` without deleting any files on disk. When the
    /// active project is removed, switches to the next available project or enters the empty
    /// workspace onboarding state.
    pub fn remove_project_from_registry(
        &mut self,
        project_id: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        let trimmed = project_id.trim();
        remove_project_from_home(&self.home_dir, trimmed).map_err(|e| anyhow::anyhow!("{e}"))?;
        if self.mcp_project_scope == trimmed {
            self.mcp_project_scope = "all".to_string();
        }
        if self.active_project_id == trimmed {
            let remaining = read_registered_projects_in_home(&self.home_dir);
            if let Some(next_valid) = remaining
                .iter()
                .find(|e| is_initialized_vault_dir(Path::new(&e.path)))
            {
                let next_id = next_valid.project_id.clone();
                return self.switch_project(&next_id);
            }
            self.vault = None;
            self.active_project_id.clear();
            self.active_file_path.clear();
            self.active_branch_id = "main".to_string();
            self.current_scene = empty_scene_layout();
            self.view.set_scrubber_timestamp(None);
            self.view.set_highlighted_entity(None);
            let _ = write_mcp_tray_config_in_home(
                &self.home_dir,
                &self.mcp_project_scope,
                Some(""),
                &self.tray_icon_status_mode,
                self.tray_menu_show_status,
            );
            self.reload_canvas_themes();
            self.bump_all_revisions();
            return self.snapshot_state();
        }

        let _ = write_mcp_tray_config_in_home(
            &self.home_dir,
            &self.mcp_project_scope,
            Some(&self.active_project_id),
            &self.tray_icon_status_mode,
            self.tray_menu_show_status,
        );
        self.revisions.config += 1;
        self.revisions.files += 1;
        self.revisions.tray += 1;
        self.snapshot_state()
    }

    /// IPC 13: Distills a reusable Principle entry (`[principle] #prin-xxx`) into `principles/core-principles.md`,
    /// records a reversible mutation log snapshot, syncs SQLite, and refreshes the 2D/3D scene.
    pub fn distill_principle(
        &mut self,
        principle_id: Option<String>,
        title: &str,
        content: &str,
        tags: Vec<String>,
        derived_from: Vec<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        let rel_path = "principles/core-principles.md";
        let first_case = self.first_case_id();
        let existing_prin_count = self
            .current_scene
            .nodes
            .iter()
            .filter(|n| n.tier == "principle")
            .count();
        let show_overlay = self.show_what_if_overlay;

        let vault = self.require_vault_mut()?;
        let abs_path = Vault::resolve_rel_path_in_root(vault.root(), rel_path)?;
        let previous_md = fs::read_to_string(&abs_path).unwrap_or_else(|_| {
            "---\nprinciples_set: \"core-principles\"\n---\n\n# 核心经验与决策原则库\n".to_string()
        });

        let raw_id = principle_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("prin-{:03}", existing_prin_count + 1));
        let clean_id = raw_id.trim_start_matches('#').to_string();

        let tags_list = if tags.is_empty() {
            vec!["distilled".to_string(), "governance".to_string()]
        } else {
            tags
        };
        let derived_list = if derived_from.is_empty() {
            first_case.into_iter().collect()
        } else {
            derived_from
        };

        let tags_formatted = tags_list
            .iter()
            .map(|t| format!("\"{t}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let derived_formatted = derived_list
            .iter()
            .map(|d| format!("\"{d}\""))
            .collect::<Vec<_>>()
            .join(", ");

        let appended_block = format!(
            "\n## [principle] #{clean_id} {title}\n- tags: [{tags_formatted}]\n- derived_from: [{derived_formatted}]\n- content: {content}\n"
        );
        let updated_md = format!("{}{}", previous_md.trim_end(), appended_block);

        if let Some(parent) = abs_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&abs_path, updated_md.as_bytes())?;

        let after_hash = format!("prin-distill-{clean_id}");
        let mutation_id = format!("mut-prin-{clean_id}");
        let summary = format!("Distilled principle #{clean_id} ({title})");
        let _ = vault.db().record_mutation(
            &mutation_id,
            "principles",
            rel_path,
            "agent-assistant",
            &summary,
            &previous_md,
            &after_hash,
        );

        let _ = vault.sync_file(&abs_path);
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 14: Creates a counterfactual `what-if/<slug>` branch from the Agent Assistant and activates it on the canvas.
    pub fn create_what_if_branch(
        &mut self,
        branch_slug: &str,
        case_id: Option<String>,
        pivot_node_id: Option<String>,
        title: &str,
        hypothesis: &str,
        decision_content: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        let slug = sanitize_slug(branch_slug, "agent-counterfactual");
        let branch_id = if slug.starts_with("what-if/") {
            slug
        } else {
            format!("what-if/{slug}")
        };

        let target_case = case_id.unwrap_or_else(|| self.implicit_target_case());

        // The node the branch forks from: the caller's, else the case's first mainline node. A
        // case without nodes has no pivot, and the hypothesis then hangs off nothing.
        let pivot: Option<String> = pivot_node_id
            .map(|p| p.trim().trim_start_matches('#').to_string())
            .filter(|p| !p.is_empty())
            .or_else(|| {
                self.current_scene
                    .nodes
                    .iter()
                    .find(|n| n.case_id == target_case && n.branch_id == "main")
                    .map(|n| n.node_id.trim_start_matches('#').to_string())
            })
            .map(|p| format!("#{p}"));
        let today = local_today();

        let suffix = self
            .current_scene
            .nodes
            .iter()
            .filter(|n| n.branch_id == branch_id)
            .count()
            + 1;
        let note_id = format!("w-hyp-{:02}", suffix);
        let dec_id = format!("w-dec-{:02}", suffix);

        let vault = self.require_vault_mut()?;
        let _ = vault.branch_what_if(&BranchWhatIfRequest {
            branch_id: branch_id.clone(),
            parent_branch_id: "main".to_string(),
            pivot_node_id: pivot.clone().unwrap_or_default(),
            case_id: target_case,
            title: title.to_string(),
            hypothesis: hypothesis.to_string(),
            nodes: vec![
                UpsertNodeInput {
                    id: note_id.clone(),
                    kind: "note".to_string(),
                    maturity: None,
                    event_time: Some(today.clone()),
                    entities: vec![],
                    is_folded: Some(false),
                    recorded_at: None,
                    invalidated_at: None,
                    content: hypothesis.to_string(),
                    causes: pivot.into_iter().collect(),
                    supports: vec![],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
                UpsertNodeInput {
                    id: dec_id,
                    kind: "decision".to_string(),
                    maturity: None,
                    event_time: Some(today),
                    entities: vec![],
                    is_folded: Some(false),
                    recorded_at: None,
                    invalidated_at: None,
                    content: decision_content.to_string(),
                    causes: vec![format!("#{note_id}")],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
            ],
        })?;
        let next_scene = vault.compute_layout(true, true)?;

        self.active_branch_id = branch_id;
        self.show_what_if_overlay = true;
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 14B: Promotes a `what-if/<slug>` sandbox branch into the mainline `.md` file and returns to `main`.
    pub fn promote_what_if_branch(
        &mut self,
        branch_id: &str,
        case_id: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        let normalized_branch = if branch_id.starts_with("what-if/") || branch_id == "main" {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let target_case = case_id
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                self.current_scene
                    .nodes
                    .iter()
                    .find(|n| n.branch_id == normalized_branch)
                    .map(|n| n.case_id.clone())
            })
            .unwrap_or_else(|| self.implicit_target_case());

        let vault = self.require_vault_mut()?;
        let upsert =
            vault.promote_what_if_branch(&normalized_branch, &target_case, "what-if:promote")?;
        let next_scene = vault.compute_layout(true, true)?;
        self.active_file_path = upsert.file_path;
        self.active_branch_id = "main".to_string();
        self.show_what_if_overlay = true;
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 14C: Discards a `what-if/<slug>` sandbox branch from SQLite without modifying mainline `.md` files.
    pub fn discard_what_if_branch(&mut self, branch_id: &str) -> Result<WorkbenchHudSnapshot> {
        let normalized_branch = if branch_id.starts_with("what-if/") || branch_id == "main" {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        vault.discard_what_if_branch(&normalized_branch)?;
        let next_scene = vault.compute_layout(show_overlay, true)?;
        if self.active_branch_id == normalized_branch {
            self.active_branch_id = "main".to_string();
        }
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 14D: Appends or edits an individual counterfactual deduction node inside a `what-if/<slug>` sandbox branch
    /// without touching mainline `.md` files.
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_what_if_node(
        &mut self,
        branch_id: &str,
        case_id: Option<String>,
        node_id: Option<String>,
        kind: &str,
        content: &str,
        target_node_id: &str,
        relation: &str,
        event_time: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        let normalized_branch = if branch_id.starts_with("what-if/") {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let target_clean = target_node_id.trim().trim_start_matches('#');
        let target_ref = if target_clean.is_empty() {
            None
        } else {
            Some(format!("#{target_clean}"))
        };

        let mut causes = Vec::new();
        let mut supports = Vec::new();
        let mut depends_on = Vec::new();
        let mut links = Vec::new();
        let mut falsifies = Vec::new();
        let mut supersedes = Vec::new();

        if let Some(t_ref) = target_ref {
            match relation.trim().to_ascii_lowercase().as_str() {
                "supports" => supports.push(t_ref),
                "depends_on" => depends_on.push(t_ref),
                "links" => links.push(t_ref),
                "falsifies" => falsifies.push(t_ref),
                "supersedes" => supersedes.push(t_ref),
                _ => causes.push(t_ref),
            }
        }

        let resolved_id = node_id
            .map(|s| s.trim().trim_start_matches('#').to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                let existing_ids: HashSet<String> = self
                    .current_scene
                    .nodes
                    .iter()
                    .filter(|n| n.branch_id == normalized_branch || n.branch_id == "main")
                    .map(|n| n.node_id.trim_start_matches('#').to_string())
                    .collect();
                let prefix = match kind.trim() {
                    "decision" => "w-dec",
                    "outcome" => "w-out",
                    "fact" => "w-evt",
                    _ => "w-hyp",
                };
                let mut seq = 1usize;
                loop {
                    let candidate = format!("{prefix}-{seq:02}");
                    if !existing_ids.contains(&candidate) {
                        break candidate;
                    }
                    seq += 1;
                }
            });

        let ts = event_time
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(local_today);

        let input = UpsertNodeInput {
            id: resolved_id,
            kind: if kind.trim().is_empty() {
                "note".to_string()
            } else {
                kind.trim().to_string()
            },
            maturity: None,
            event_time: Some(ts),
            entities: vec![],
            is_folded: Some(false),
            recorded_at: None,
            invalidated_at: None,
            content: content.trim().to_string(),
            causes,
            supports,
            depends_on,
            links,
            falsifies,
            supersedes,
            sources: vec![],
        };

        let vault = self.require_vault_mut()?;
        let _ = vault.upsert_what_if_node(&normalized_branch, case_id.as_deref(), input)?;
        let next_scene = vault.compute_layout(true, true)?;
        self.active_branch_id = normalized_branch;
        self.show_what_if_overlay = true;
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 14E: Deletes an individual counterfactual node from a `what-if/<slug>` sandbox branch without touching `.md` files.
    pub fn delete_what_if_node(
        &mut self,
        branch_id: &str,
        node_id: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        let normalized_branch = if branch_id.starts_with("what-if/") {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        let _ = vault.delete_what_if_node(&normalized_branch, node_id)?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 16: Creates or updates a free-form Source / Raw Notes manuscript (`sources/<slug>.md`)
    /// at the project root (or nested folder when `source_id` contains `/` or via [`Self::create_source_file_in_dir`]).
    pub fn create_source_file(
        &mut self,
        source_id: &str,
        title: &str,
        content: Option<String>,
        linked_case_id: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.create_source_file_in_dir(source_id, title, content, linked_case_id, None)
    }

    /// Creates a free-form Source note inside an optional nested `parent_dir` (e.g. `"docs/arch"` or `"sources/docs/arch"`).
    /// Preserves Unicode filenames cleanly while rejecting path traversal or dot-prefixed segments.
    pub fn create_source_file_in_dir(
        &mut self,
        source_id: &str,
        title: &str,
        content: Option<String>,
        linked_case_id: Option<String>,
        parent_dir: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        let root = self.require_vault()?.root().to_path_buf();
        let rel_path = build_safe_source_rel_path(&root, source_id, parent_dir)?;
        // Link the note to a case only when one exists; a vault without cases links none.
        let linked_case = linked_case_id
            .filter(|c| !c.trim().is_empty())
            .or_else(|| self.open_case_id())
            .or_else(|| self.first_case_id());

        let effective_title = if title.trim().is_empty() {
            Path::new(&rel_path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("隨寫")
        } else {
            title.trim()
        };

        let body = content.filter(|c| !c.trim().is_empty()).unwrap_or_else(|| {
            let link_line = linked_case
                .map(|case| format!("> 关联卷宗：`cases/{case}.md`\n"))
                .unwrap_or_default();
            let today = local_today();
            format!(
                "# {effective_title}\n\n> 类型：自由随写 / 原始事实来源（未提炼手稿）\n{link_line}\n## 原始记录与随笔\n- {today} 在此自由记录会议原话、调研摘录、脑暴草稿或 Agent 讨论纪要。\n- 核心事实与结论可通过来源顶栏的「提炼为节点」萃取为结构化卷宗节点，并自动挂载 `@source` 溯源锚点。\n"
            )
        });

        self.write_and_sync_markdown_file(&rel_path, &body, "create-source")
    }

    /// Creates a new subdirectory inside `<project_dir>` for the nested `sources` Explorer tree.
    pub fn create_source_directory(&mut self, rel_dir: &str) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        let root = self.require_vault()?.root().to_path_buf();
        let (clean_sub, abs_dir) = Vault::resolve_source_dir_in_root(&root, rel_dir)?;
        if clean_sub.is_empty() {
            bail!("Folder name cannot be empty");
        }
        if abs_dir.is_file() {
            bail!("A file already exists at `sources/{clean_sub}`");
        }
        if abs_dir.is_dir() {
            bail!("Folder `sources/{clean_sub}` already exists");
        }
        fs::create_dir_all(&abs_dir)?;
        self.revisions.files += 1;
        self.snapshot_state()
    }

    /// Moves or renames a source file or source directory inside `<project_dir>`, atomically
    /// rewriting matching `@source: sources/<old>...` citations across `.keystave/cases/*.md`
    /// (with `mutation_log` Undo snapshots) and keeping `active_file_path` in sync.
    pub fn move_source_entry(
        &mut self,
        from_rel: &str,
        to_rel: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        let root = self.require_vault()?.root().to_path_buf();
        let clean_from_input = normalize_rel_path_slashes(from_rel);
        let clean_to_input = normalize_rel_path_slashes(to_rel);

        let as_file = clean_from_input
            .starts_with("sources/")
            .then(|| Vault::resolve_rel_path_in_root(&root, &clean_from_input).ok())
            .flatten()
            .filter(|p| p.is_file());

        let rewritten_cases = if let Some(abs_from) = as_file {
            if !clean_to_input.starts_with("sources/") {
                bail!("Target source file path must start with `sources/`: {to_rel}");
            }
            let abs_to = Vault::resolve_rel_path_in_root(&root, &clean_to_input)?;
            if clean_from_input == clean_to_input {
                return self.snapshot_state();
            }
            if abs_to.exists() {
                bail!("Destination `{clean_to_input}` already exists");
            }
            if let Some(parent) = abs_to.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::rename(&abs_from, &abs_to)?;
            let count = self.require_vault_mut()?.rewrite_source_citations_on_move(
                &clean_from_input,
                &clean_to_input,
                false,
                "explorer-move",
            )?;
            if self.active_file_path == clean_from_input {
                self.active_file_path = clean_to_input;
            }
            count
        } else {
            let (from_sub, abs_from) = Vault::resolve_source_dir_in_root(&root, &clean_from_input)?;
            if from_sub.is_empty() {
                bail!("Cannot move or rename the project root directory");
            }
            if !abs_from.is_dir() {
                bail!("Source entry `{from_rel}` does not exist");
            }
            let (to_sub, abs_to) = Vault::resolve_source_dir_in_root(&root, &clean_to_input)?;
            if to_sub.is_empty() {
                bail!("Target folder path cannot be the project root directory");
            }
            if from_sub == to_sub {
                return self.snapshot_state();
            }
            if to_sub.starts_with(&format!("{from_sub}/")) {
                bail!(
                    "Cannot move folder `sources/{from_sub}` into its own subfolder `sources/{to_sub}`"
                );
            }
            if abs_to.exists() {
                bail!("Destination `sources/{to_sub}` already exists");
            }
            if let Some(parent) = abs_to.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::rename(&abs_from, &abs_to)?;
            let old_source_rel = format!("sources/{from_sub}");
            let new_source_rel = format!("sources/{to_sub}");
            let count = self.require_vault_mut()?.rewrite_source_citations_on_move(
                &old_source_rel,
                &new_source_rel,
                true,
                "explorer-move",
            )?;
            let old_prefix = format!("{old_source_rel}/");
            if self.active_file_path.starts_with(&old_prefix) {
                let tail = &self.active_file_path[old_source_rel.len()..];
                self.active_file_path = format!("{new_source_rel}{tail}");
            }
            count
        };

        if rewritten_cases > 0 {
            let show_overlay = self.show_what_if_overlay;
            self.current_scene = self
                .require_vault_mut()?
                .compute_layout(show_overlay, true)?;
            self.revisions.scene += 1;
            self.revisions.mutations += 1;
        }
        self.revisions.files += 1;
        self.snapshot_state()
    }

    /// Moves a source file/folder, case `.md`, or principles `.md` to the OS Trash (or
    /// `$KEYSTAVE_TRASH_DIR` when overridden in automated tests) instead of `unlink`ing permanently.
    pub fn trash_vault_entry(&mut self, rel_path: &str) -> Result<WorkbenchHudSnapshot> {
        let root = self.require_vault()?.root().to_path_buf();
        let clean_rel = normalize_rel_path_slashes(rel_path);
        if clean_rel.is_empty() || clean_rel == "sources" {
            bail!("Cannot move the project root directory to Trash");
        }

        let (abs_target, canonical_rel, is_indexed_doc) =
            if let Ok(resolved_file) = Vault::resolve_rel_path_in_root(&root, &clean_rel) {
                if resolved_file.is_file() {
                    let is_indexed =
                        clean_rel.starts_with("cases/") || clean_rel.starts_with("principles/");
                    (resolved_file, clean_rel.clone(), is_indexed)
                } else if clean_rel.starts_with("sources/") {
                    let (sub, abs_dir) = Vault::resolve_source_dir_in_root(&root, &clean_rel)?;
                    if sub.is_empty() || !abs_dir.is_dir() {
                        bail!("Entry `{clean_rel}` does not exist");
                    }
                    (abs_dir, format!("sources/{sub}"), false)
                } else {
                    bail!("Document `{clean_rel}` does not exist");
                }
            } else {
                let (sub, abs_dir) = Vault::resolve_source_dir_in_root(&root, &clean_rel)?;
                if sub.is_empty() {
                    bail!("Cannot move the project root directory to Trash");
                }
                if !abs_dir.is_dir() {
                    bail!("Entry `{clean_rel}` does not exist");
                }
                (abs_dir, format!("sources/{sub}"), false)
            };

        move_path_to_trash(&abs_target)?;

        if is_indexed_doc {
            let show_overlay = self.show_what_if_overlay;
            let vault = self.require_vault_mut()?;
            vault.sync_all()?;
            self.current_scene = vault.compute_layout(show_overlay, true)?;
            self.revisions.scene += 1;
            self.revisions.mutations += 1;
        }

        let dir_prefix = format!("{canonical_rel}/");
        if self.active_file_path == canonical_rel || self.active_file_path.starts_with(&dir_prefix)
        {
            self.active_file_path = default_active_file(self.require_vault()?);
        }
        self.revisions.files += 1;
        self.snapshot_state()
    }

    /// Copies external OS files or folders dropped from Finder / Explorer into `target_dir` under
    /// `<project_dir>`, skipping hidden metadata (`.git`, `.DS_Store`, `.keystave`) and refusing
    /// silent overwrites.
    pub fn import_external_paths_to_source_dir(
        &mut self,
        external_paths: &[PathBuf],
        target_dir: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        if external_paths.is_empty() {
            bail!("No external files or folders provided");
        }
        let root = self.require_vault()?.root().to_path_buf();
        let (_clean_sub, dest_dir) = Vault::resolve_source_dir_in_root(&root, target_dir)?;
        fs::create_dir_all(&dest_dir)?;

        let canon_root = fs::canonicalize(&root).unwrap_or_else(|_| root.clone());
        let mut first_imported_source: Option<String> = None;

        for src in external_paths {
            if !src.exists() {
                bail!("Source path does not exist: {}", src.display());
            }
            let Some(file_name) = src.file_name() else {
                continue;
            };
            let name_str = file_name.to_string_lossy();
            if name_str.starts_with('.') {
                continue;
            }
            let canon_src = fs::canonicalize(src).unwrap_or_else(|_| src.clone());
            if canon_root.starts_with(&canon_src) {
                bail!(
                    "Cannot import `{}` into a directory inside itself",
                    src.display()
                );
            }
            let dst = dest_dir.join(file_name);
            if same_path(&canon_src, &dst) {
                continue;
            }
            if dst.exists() {
                bail!("`{name_str}` already exists in the target folder");
            }
            copy_external_entry_filtered(&canon_src, &dst, &root, &mut first_imported_source)?;
        }

        if let Some(first_rel) = first_imported_source {
            self.active_file_path = first_rel;
        }
        self.revisions.files += 1;
        self.snapshot_state()
    }

    /// IPC 17: Distills raw prose or excerpts from a `sources/...` manuscript into structured
    /// `[fact]` / `[note]` / `[decision]` nodes in `cases/<case_id>.md` with an automatic `- @source:` link.
    pub fn extract_from_source_to_case(
        &mut self,
        source_path: Option<String>,
        case_id: Option<String>,
        raw_excerpt: Option<String>,
        line_range: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        let root = self.require_vault()?.root().to_path_buf();
        // The named source, else the open one, else the vault's first; a vault without source
        // notes has nothing to cite, so the write is refused rather than citing a sample note.
        let resolved_source_path = match source_path.filter(|s| !s.trim().is_empty()) {
            Some(path) => normalize_rel_path_slashes(&path),
            None if self.active_file_path.starts_with("sources/") => self.active_file_path.clone(),
            None => list_markdown_files_and_dirs_in_vault(self.require_vault()?)
                .0
                .into_iter()
                .find(|f| f.kind == "source")
                .map(|f| f.rel_path)
                .context("no source note to extract from: name one with `source_path`")?,
        };

        let clean_source_path = if resolved_source_path.starts_with("sources/") {
            resolved_source_path
        } else if Vault::is_supported_source_extension(Path::new(&resolved_source_path)) {
            format!("sources/{resolved_source_path}")
        } else {
            format!(
                "sources/{}.md",
                resolved_source_path
                    .trim_start_matches("sources/")
                    .trim_end_matches(".md")
            )
        };

        let abs_source = Vault::resolve_rel_path_in_root(&root, &clean_source_path)?;
        let source_raw = fs::read_to_string(&abs_source).unwrap_or_default();
        let source_title =
            extract_title_from_md(&source_raw).unwrap_or_else(|| clean_source_path.clone());

        let inferred_case_from_source = source_raw.lines().find_map(|line| {
            let pos = line.find("cases/")?;
            let after = &line[pos + 6..];
            let end = after.find(".md")?;
            let cid = after[..end].trim();
            if cid.is_empty() {
                None
            } else {
                Some(cid.to_string())
            }
        });

        let target_case = case_id
            .filter(|s| !s.trim().is_empty())
            .or(inferred_case_from_source)
            .unwrap_or_else(|| self.implicit_target_case());

        let excerpt_text = raw_excerpt
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                let mut bullets: Vec<String> = source_raw
                    .lines()
                    .map(|l| l.trim())
                    .filter(|l| {
                        !l.is_empty()
                            && !l.starts_with('#')
                            && !l.starts_with('>')
                            && !l.starts_with("---")
                    })
                    .map(|l| {
                        l.trim_start_matches("- ")
                            .trim_start_matches("* ")
                            .to_string()
                    })
                    .take(2)
                    .collect();
                if bullets.is_empty() {
                    bullets.push(format!(
                        "从来源手稿《{source_title}》提炼的核心事实与决策结论"
                    ));
                }
                bullets.join("；")
            });

        let range_suffix = line_range
            .filter(|r| !r.trim().is_empty())
            .map(|r| {
                let clean = r.trim().trim_start_matches('#');
                format!("#{clean}")
            })
            .unwrap_or_else(|| "#L1-L15".to_string());

        let citation = format!("{clean_source_path}{range_suffix} \"{source_title}\"");
        let show_overlay = self.show_what_if_overlay;

        let vault = self.require_vault_mut()?;
        let upsert = vault.extract_source_into_case(
            &target_case,
            Some("从来源手稿提炼 (Distilled from Sources)".to_string()),
            &excerpt_text,
            &citation,
            &local_today(),
            "source-distiller",
        )?;
        let next_scene = vault.compute_layout(show_overlay, true)?;

        self.active_file_path = upsert.file_path;
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        if let Some(last_id) = upsert.upserted_node_ids.last() {
            if let Some(node) = self
                .current_scene
                .nodes
                .iter()
                .find(|n| &n.node_id == last_id)
            {
                let pos = self.view.camera.interpolate_node(node);
                self.view.camera.fly_to_position(pos);
            }
        }
        self.snapshot_state()
    }

    /// Brings edits made outside Keystave (another editor, `git pull`, a file manager) into the
    /// workbench. `paths` come from `keystave_core::VaultWatcher`; when one is an indexed case or
    /// principles document of the active project, re-indexes (`Vault::sync_all`), recomputes the
    /// scene, and moves off an open document that was deleted. External changes to source notes or
    /// source subdirectories bump `revisions.files` so the HUD refreshes the nested file tree.
    pub fn sync_external_changes(&mut self, paths: &[PathBuf]) -> Result<bool> {
        let Some(ref mut vault) = self.vault else {
            return Ok(false);
        };
        let root = vault.root().to_path_buf();
        let canon_root = fs::canonicalize(&root).unwrap_or_else(|_| root.clone());
        let mut touches_active_sources = false;
        let mut touches_active_index = false;

        for path in paths {
            let resolved = path
                .parent()
                .and_then(|dir| fs::canonicalize(dir).ok())
                .zip(path.file_name())
                .map(|(dir, name)| dir.join(name))
                .unwrap_or_else(|| path.clone());
            let rel = resolved
                .strip_prefix(&canon_root)
                .or_else(|_| resolved.strip_prefix(&root))
                .ok();
            let Some(rel) = rel else {
                continue;
            };
            let comps: Vec<String> = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect();
            if comps.is_empty() {
                continue;
            }
            if comps[0] == ".keystave" {
                if comps.len() == 3
                    && matches!(comps[1].as_str(), "cases" | "principles" | "what-if")
                    && comps[2].ends_with(".md")
                    && !comps[2].starts_with('.')
                {
                    touches_active_index = true;
                }
                continue;
            }
            if comps.iter().any(|c| c.starts_with('.')) {
                continue;
            }
            touches_active_sources = true;
        }

        if touches_active_sources {
            self.revisions.files += 1;
            let open_gone = Vault::resolve_rel_path_in_root(&root, &self.active_file_path)
                .map(|p| !p.exists())
                .unwrap_or(true);
            if open_gone && self.active_file_path.starts_with("sources/") {
                self.active_file_path = default_active_file(vault);
            }
        }
        if !touches_active_index {
            return Ok(false);
        }

        let (cases, principles) = vault.sync_all()?;
        if cases + principles == 0 {
            return Ok(false);
        }
        let next_scene = vault.compute_layout(self.show_what_if_overlay, true)?;
        let open_gone = Vault::resolve_rel_path_in_root(&root, &self.active_file_path)
            .map(|p| !p.exists())
            .unwrap_or(true);
        if open_gone {
            self.active_file_path = default_active_file(vault);
        }
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        Ok(true)
    }

    /// Dual-End Live Growth Linkage (`<100ms`):
    /// When an external MCP process (`cc` / Cursor) modifies a `.md` file on disk,
    /// incrementally syncs the file into SQLite, recomputes the 3D layout, flies the camera
    /// to the newly grown node, and renders the updated 3D scene.
    pub fn sync_external_file_and_grow(&mut self, rel_path: &Path) -> Result<LiveGrowthTelemetry> {
        let start = Instant::now();
        let before_ids: HashSet<String> = self
            .current_scene
            .nodes
            .iter()
            .map(|n| n.node_id.clone())
            .collect();
        let show_overlay = self.show_what_if_overlay;

        let vault = self.require_vault_mut()?;
        vault.sync_file(rel_path)?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;

        let mut newly_grown_node_ids = Vec::new();
        for node in &self.current_scene.nodes {
            if !before_ids.contains(&node.node_id) {
                newly_grown_node_ids.push(node.node_id.clone());
                let pos = self.view.camera.interpolate_node(node);
                self.view.camera.fly_to_position(pos);
            }
        }

        let frame = self.view.step(&self.current_scene, 1.0 / 120.0);
        Ok(LiveGrowthTelemetry {
            synced_file: rel_path.to_string_lossy().to_string(),
            newly_grown_node_ids,
            total_elapsed_micros: start.elapsed().as_micros(),
            frame,
        })
    }

    /// The effective `[router]` section including its secret API key, for host-side LLM calls only.
    pub fn effective_router_config(&self) -> RouterSection {
        self.resolve_router_sections().3
    }

    fn hydrated_project_router(&self, vault: &Vault) -> RouterSection {
        let mut cfg = vault.config().router.clone();
        if let Some(stored_key) =
            Vault::read_project_api_key_from_ks_dir(&self.home_dir, &self.active_project_id)
        {
            cfg.api_key = stored_key;
        }
        cfg
    }

    /// The `[router]` section the unsaved settings form describes, for listing models and testing
    /// the connection. A typed key wins; otherwise the stored key of `scope` (and its
    /// `api_key_env`) comes along only while the endpoint is unchanged (see `retained_api_key`).
    pub fn draft_router_config(
        &self,
        scope: &str,
        provider: &str,
        base_url: &str,
        api_key: Option<&str>,
    ) -> RouterSection {
        let distinct_project = self
            .vault
            .as_ref()
            .filter(|v| !same_path(&self.home_dir, &v.root().join(".keystave")));
        let existing = match (scope, distinct_project) {
            ("project", Some(vault)) => self.hydrated_project_router(vault),
            _ => Vault::read_router_config_from_ks_dir(&self.home_dir),
        };
        let api_key = api_key.filter(|key| !key.trim().is_empty());
        let same_endpoint = provider_protocol(&existing.provider) == provider_protocol(provider)
            && existing.base_url.trim() == base_url.trim();
        RouterSection {
            enabled: true,
            provider: provider.trim().to_string(),
            base_url: base_url.trim().to_string(),
            api_key: retained_api_key(&existing, provider, base_url, api_key),
            api_key_env: if api_key.is_none() && same_endpoint {
                existing.api_key_env.clone()
            } else {
                String::new()
            },
            ..RouterSection::default()
        }
    }

    /// Returns `(global, project, project_override_enabled, effective)` router sections.
    fn resolve_router_sections(&self) -> (RouterSection, RouterSection, bool, RouterSection) {
        let mut global_config = Vault::read_router_config_from_ks_dir(&self.home_dir);
        global_config.override_global = false;
        global_config.models = global_config.normalized_models();

        let distinct_project = self
            .vault
            .as_ref()
            .filter(|v| !same_path(&self.home_dir, &v.root().join(".keystave")));
        let mut project_config = match distinct_project {
            Some(vault) => self.hydrated_project_router(vault),
            None => {
                let mut cfg = global_config.clone();
                cfg.override_global = false;
                cfg
            }
        };
        project_config.models = project_config.normalized_models();

        let project_override_enabled = distinct_project.is_some() && project_config.override_global;
        let effective_config = if project_override_enabled {
            project_config.clone()
        } else {
            global_config.clone()
        };
        (
            global_config,
            project_config,
            project_override_enabled,
            effective_config,
        )
    }

    pub fn resolve_byok_snapshot(&self) -> ByokConfigSnapshot {
        let (global_config, project_config, project_override_enabled, effective_config) =
            self.resolve_router_sections();

        let byok_configured = effective_config.is_configured();
        let api_key_env_present = byok_configured
            || !effective_config.api_key.trim().is_empty()
            || (!effective_config.api_key_env.trim().is_empty()
                && std::env::var(effective_config.api_key_env.trim())
                    .ok()
                    .filter(|v| !v.trim().is_empty())
                    .is_some());

        ByokConfigSnapshot {
            global_config: ByokRouterView::from(&global_config),
            project_override_enabled,
            project_config: ByokRouterView::from(&project_config),
            effective_config: ByokRouterView::from(&effective_config),
            byok_configured,
            api_key_env_present,
        }
    }

    /// IPC 18: Updates Global App-Level BYOK `[router]` config in `home_dir/config.toml` or
    /// optional Per-Project Override in `<project_dir>/.keystave/config.toml`.
    #[allow(clippy::too_many_arguments)]
    pub fn configure_byok_provider(
        &mut self,
        scope: &str,
        override_global: bool,
        enabled: bool,
        provider: &str,
        model: &str,
        models: Vec<String>,
        base_url: &str,
        api_key: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        let clean_provider = if provider.trim().is_empty() {
            "ollama".to_string()
        } else {
            provider.trim().to_string()
        };
        let clean_model = if model.trim().is_empty() {
            models
                .first()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "qwen2.5:14b".to_string())
        } else {
            model.trim().to_string()
        };
        let mut clean_models = Vec::new();
        clean_models.push(clean_model.clone());
        for m in models {
            let trimmed = m.trim();
            if !trimmed.is_empty() && !clean_models.iter().any(|existing| existing == trimmed) {
                clean_models.push(trimmed.to_string());
            }
        }
        let clean_url = if base_url.trim().is_empty() {
            "http://127.0.0.1:11434/v1".to_string()
        } else {
            base_url.trim().to_string()
        };

        let is_distinct_project = self
            .vault
            .as_ref()
            .is_some_and(|v| !same_path(&self.home_dir, &v.root().join(".keystave")));

        if scope == "project" && is_distinct_project {
            let existing_proj = {
                let vault = self.require_vault()?;
                self.hydrated_project_router(vault)
            };
            let clean_key = retained_api_key(&existing_proj, &clean_provider, &clean_url, api_key);
            let same_endpoint = provider_protocol(&existing_proj.provider)
                == provider_protocol(&clean_provider)
                && existing_proj.base_url.trim() == clean_url.as_str();
            let retained_env = if api_key.is_none() && same_endpoint {
                existing_proj.api_key_env.clone()
            } else {
                String::new()
            };
            Vault::write_project_api_key_to_ks_dir(
                &self.home_dir,
                &self.active_project_id,
                &clean_key,
            )?;
            let proj_router = RouterSection {
                enabled,
                provider: clean_provider,
                model: clean_model,
                models: clean_models,
                base_url: clean_url,
                // Secrets live exclusively in `0600` `home_dir/config.toml` (`[project_api_keys]`),
                // never in `<project_dir>/.keystave/config.toml`.
                api_key: String::new(),
                api_key_env: retained_env,
                override_global,
            };
            let vault = self.require_vault_mut()?;
            vault.set_router_config(proj_router)?;
        } else {
            let existing_global = Vault::read_router_config_from_ks_dir(&self.home_dir);
            let clean_key =
                retained_api_key(&existing_global, &clean_provider, &clean_url, api_key);
            let same_endpoint = provider_protocol(&existing_global.provider)
                == provider_protocol(&clean_provider)
                && existing_global.base_url.trim() == clean_url.as_str();
            let retained_env = if api_key.is_none() && same_endpoint {
                existing_global.api_key_env.clone()
            } else {
                String::new()
            };
            let global_router = RouterSection {
                enabled,
                provider: clean_provider,
                model: clean_model,
                models: clean_models,
                base_url: clean_url,
                api_key: clean_key,
                api_key_env: retained_env,
                override_global: false,
            };
            let vault_section = self
                .vault
                .as_ref()
                .map(|v| v.config().vault.clone())
                .unwrap_or_default();
            Vault::write_router_config_to_ks_dir(&self.home_dir, &vault_section, &global_router)?;
            if !is_distinct_project {
                if let Some(ref mut vault) = self.vault {
                    let mut synced = global_router;
                    synced.override_global = false;
                    let _ = vault.set_router_config(synced);
                }
            }
        }

        self.revisions.config += 1;
        self.snapshot_state()
    }

    pub fn resolve_system_tray_snapshot(&self) -> SystemTrayStatusSnapshot {
        let vault_path_str = self
            .active_project_root()
            .map(|r| {
                fs::canonicalize(r)
                    .unwrap_or_else(|_| r.to_path_buf())
                    .to_string_lossy()
                    .into_owned()
            })
            .unwrap_or_default();
        let is_headless = self.runtime_mode == AppRuntimeMode::HeadlessMcp;
        let rules_project = if self.mcp_project_scope == "all" {
            if self.active_project_id.is_empty() {
                "default"
            } else {
                &self.active_project_id
            }
        } else {
            &self.mcp_project_scope
        };
        let stdio_cmd = if vault_path_str.is_empty() {
            "keystave-desktop-tauri --mcp".to_string()
        } else {
            format!("keystave-desktop-tauri --mcp --vault \"{vault_path_str}\"")
        };
        SystemTrayStatusSnapshot {
            tray_icon_visible: true,
            runtime_mode: self.runtime_mode,
            window_visible: !is_headless,
            desktop_shell_released: is_headless,
            close_to_tray_enabled: self.close_to_tray_enabled,
            mcp_project_scope: self.mcp_project_scope.clone(),
            tray_icon_status_mode: self.tray_icon_status_mode.clone(),
            tray_menu_show_status: self.tray_menu_show_status,
            gpu_rendering_suspended: is_headless,
            builtin_mcp_active: true,
            mcp_vault_path: vault_path_str,
            builtin_mcp_stdio_cmd: stdio_cmd,
            builtin_mcp_http_endpoint: format!("http://127.0.0.1:{}/api/mcp", self.http_port),
            mcp_call_count: self.mcp_call_count,
            last_mcp_tool: self.last_mcp_tool.clone(),
            last_mcp_agent: self.last_mcp_agent.clone(),
            mcp_agent_rules: render_agent_rules(rules_project, RulesFormat::Markdown),
        }
    }

    /// IPC 19: Switches the Desktop Application between Full Workbench (`"workbench"`) and
    /// Lightweight Background Mode (`"headless_mcp"`).
    pub fn set_app_runtime_mode(&mut self, mode: &str) -> Result<WorkbenchHudSnapshot> {
        let next_mode = AppRuntimeMode::from_input(mode);
        let was_headless = self.runtime_mode == AppRuntimeMode::HeadlessMcp;
        self.runtime_mode = next_mode;
        self.revisions.tray += 1;
        if was_headless && next_mode == AppRuntimeMode::Workbench {
            if let Some(ref mut vault) = self.vault {
                let _ = vault.sync_all();
                self.current_scene = vault.compute_layout(self.show_what_if_overlay, true)?;
                self.revisions.scene += 1;
                self.revisions.files += 1;
                self.revisions.mutations += 1;
            }
        }
        self.snapshot_state()
    }

    /// IPC 19B: Wakes the Full Workbench from the System Tray / Lightweight Background Mode.
    pub fn wake_workbench_from_tray(&mut self) -> Result<WorkbenchHudSnapshot> {
        self.set_app_runtime_mode("workbench")
    }

    /// IPC 19C: Switches the Desktop Application into Lightweight Background Mode (`headless_mcp`) from the System Tray.
    pub fn enter_lightweight_mcp_mode(&mut self) -> Result<WorkbenchHudSnapshot> {
        self.set_app_runtime_mode("headless_mcp")
    }

    /// IPC 19D: Configures whether closing the Desktop Window (`×`) releases it into the System Tray (`headless_mcp`) instead of quitting.
    pub fn set_close_to_tray_enabled(&mut self, enabled: bool) -> Result<WorkbenchHudSnapshot> {
        self.close_to_tray_enabled = enabled;
        self.revisions.tray += 1;
        self.snapshot_state()
    }

    /// Returns the resolved `ModeSchema` (`schema: 1`) for the open project, or `decision_os`.
    pub fn active_mode_schema(&self) -> ModeSchema {
        self.vault
            .as_ref()
            .and_then(|v| {
                let mode_id = v.active_mode_id();
                ModeSchema::load_from_vault_with_home(v.root(), &mode_id, Some(&self.home_dir)).ok()
            })
            .unwrap_or_else(|| {
                ModeSchema::builtin("decision_os").expect("builtin decision_os mode")
            })
    }

    /// IPC 19E: Switches the active project's epistemic domain mode to a built-in
    /// (`keystave_core::BUILTIN_MODE_IDS`) or a custom `.keystave/modes/<id>.yml`, reclassifying
    /// all indexed nodes in SQLite without rewriting Markdown.
    pub fn set_active_project_mode(&mut self, mode: &str) -> Result<WorkbenchHudSnapshot> {
        let valid_mode = mode.trim();
        let show_overlay = self.show_what_if_overlay;
        let root = self.require_vault()?.root().to_path_buf();
        ModeSchema::require_known_with_home(&root, Some(&self.home_dir), valid_mode)?;
        let _ = Vault::snapshot_mode_if_missing_with_home(&root, valid_mode, Some(&self.home_dir));
        let meta = read_project_summary(&root, &self.active_project_id, &self.active_project_id);
        let _ = write_project_meta_json(
            &root,
            &self.active_project_id,
            &meta.name,
            valid_mode,
            &meta.description,
        );
        let _ = register_project_in_home(&self.home_dir, &root);
        let vault = self.require_vault_mut()?;
        vault.invalidate_mode_cache();
        let schema = vault.active_mode_schema()?;
        vault.db_mut().reclassify_nodes_with_mode(&schema)?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.config += 1;
        self.revisions.files += 1;
        self.snapshot_state()
    }

    /// IPC: `list_mode_library({})` -> `{ modes, active_mode_id }` (read-only).
    pub fn list_mode_library(&self) -> (Vec<ModeLibraryEntry>, String) {
        let vault_root = self.vault.as_ref().map(|v| v.root());
        let active_id = self
            .vault
            .as_ref()
            .map(|v| v.active_mode_id())
            .unwrap_or_else(|| "decision_os".to_string());
        let modes = ModeSchema::list_library_in_home(Some(&self.home_dir), vault_root);
        (modes, active_id)
    }

    /// IPC: `validate_mode_draft({ yaml })` -> `ModeDraftValidation` (read-only).
    pub fn validate_mode_draft(&self, raw_yaml: &str) -> ModeDraftValidation {
        let vault_root = self.vault.as_ref().map(|v| v.root());
        ModeSchema::validate_draft_in_home(raw_yaml, vault_root, Some(&self.home_dir))
    }

    /// IPC: `save_mode_to_library({ yaml })` -> `(saved_entry, updated_modes)`.
    pub fn save_mode_to_library(
        &mut self,
        raw_yaml: &str,
    ) -> Result<(ModeLibraryEntry, Vec<ModeLibraryEntry>)> {
        let entry = ModeSchema::save_user_library_mode_in_home(&self.home_dir, raw_yaml)?;
        self.revisions.config += 1;
        let (modes, _) = self.list_mode_library();
        Ok((entry, modes))
    }

    /// IPC: `delete_mode_from_library({ mode_id })` -> `updated_modes`.
    pub fn delete_mode_from_library(&mut self, mode_id: &str) -> Result<Vec<ModeLibraryEntry>> {
        ModeSchema::delete_user_library_mode_in_home(&self.home_dir, mode_id)?;
        self.revisions.config += 1;
        let (modes, _) = self.list_mode_library();
        Ok(modes)
    }

    /// IPC: `preview_mode_change({ mode_id, yaml? })` -> `ModeChangePreview` (read-only).
    pub fn preview_mode_change(
        &self,
        mode_id: &str,
        custom_yaml: Option<&str>,
    ) -> Result<ModeChangePreview> {
        let vault = self.require_vault()?;
        Ok(vault.preview_mode_change(mode_id, custom_yaml, Some(&self.home_dir))?)
    }

    /// IPC: `apply_mode_to_project({ mode_id, yaml? })` -> `WorkbenchHudSnapshot`.
    pub fn apply_mode_to_project(
        &mut self,
        mode_id: &str,
        custom_yaml: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        let show_overlay = self.show_what_if_overlay;
        let home_dir = self.home_dir.clone();
        let root = {
            let vault = self.require_vault_mut()?;
            vault.apply_mode_schema(mode_id, custom_yaml, Some(&home_dir), "hud")?;
            vault.root().to_path_buf()
        };
        let _ = register_project_in_home(&self.home_dir, &root);
        let vault = self.require_vault_mut()?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.config += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC: `classify_unclassified_kind({ kind, target_class, alias_to_kind?, label_zh?, label_en? })` -> `WorkbenchHudSnapshot`.
    pub fn classify_unclassified_kind(
        &mut self,
        kind: &str,
        target_class: &str,
        alias_to_kind: Option<&str>,
        label_zh: Option<&str>,
        label_en: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        let cls = NodeClass::parse_authored(target_class).ok_or_else(|| {
            anyhow::anyhow!(
                "Invalid target_class \"{target_class}\"; expected one of evidence, claim, question, option, decision, outcome, goal, principle"
            )
        })?;
        let show_overlay = self.show_what_if_overlay;
        let home_dir = self.home_dir.clone();
        let vault = self.require_vault_mut()?;
        vault.classify_unclassified_kind(
            kind,
            cls,
            alias_to_kind,
            label_zh,
            label_en,
            Some(&home_dir),
            "hud",
        )?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.config += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 19F: Rebuilds the active project's SQLite index from `.md` files (`ks rebuild` equivalent) from the System Tray.
    pub fn rebuild_active_vault_index(&mut self) -> Result<WorkbenchHudSnapshot> {
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        let _ = vault.rebuild();
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 19G: Sets the MCP project hosting scope (`"all"` for Agent-chosen multi-project access, or `"<project_id>"` to pin to a single project).
    pub fn set_mcp_project_scope(&mut self, scope: &str) -> Result<WorkbenchHudSnapshot> {
        let trimmed = scope.trim();
        if trimmed.is_empty() || trimmed == "all" {
            self.mcp_project_scope = "all".to_string();
        } else {
            self.mcp_project_scope = trimmed.to_string();
            if self.active_project_id != trimmed {
                let _ = self.switch_project(trimmed);
            }
        }
        let _ = write_mcp_tray_config_in_home(
            &self.home_dir,
            &self.mcp_project_scope,
            Some(&self.active_project_id),
            &self.tray_icon_status_mode,
            self.tray_menu_show_status,
        );
        self.revisions.tray += 1;
        self.revisions.config += 1;
        self.snapshot_state()
    }

    /// IPC 19H: Configures System Tray icon badge mode (`"none" | "mode" | "mcp_calls" | "stale_nodes" | "project"`),
    /// optional dropdown menu status rows (`menu_show_status`), and optional `mcp_project_scope`.
    pub fn configure_system_tray_display(
        &mut self,
        icon_status_mode: Option<&str>,
        menu_show_status: Option<bool>,
        mcp_project_scope: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        if let Some(raw_mode) = icon_status_mode {
            let valid = match raw_mode.trim() {
                "none" | "mode" | "mcp_calls" | "stale_nodes" | "project" => raw_mode.trim(),
                _ => "none",
            };
            self.tray_icon_status_mode = valid.to_string();
        }
        if let Some(show_status) = menu_show_status {
            self.tray_menu_show_status = show_status;
        }
        if let Some(scope) = mcp_project_scope {
            let trimmed = scope.trim();
            if trimmed.is_empty() || trimmed == "all" {
                self.mcp_project_scope = "all".to_string();
            } else {
                self.mcp_project_scope = trimmed.to_string();
                if self.active_project_id != trimmed {
                    let _ = self.switch_project(trimmed);
                }
            }
        }
        let _ = write_mcp_tray_config_in_home(
            &self.home_dir,
            &self.mcp_project_scope,
            Some(&self.active_project_id),
            &self.tray_icon_status_mode,
            self.tray_menu_show_status,
        );
        self.revisions.tray += 1;
        self.revisions.config += 1;
        self.snapshot_state()
    }

    /// IPC 20: Dispatches a built-in Headless MCP JSON-RPC 2.0 request directly against the active
    /// or Agent-selected project's Vault while updating System Tray telemetry and scene layout.
    pub fn dispatch_builtin_mcp_rpc(
        &mut self,
        rpc_payload: Value,
        agent_name: Option<String>,
    ) -> Result<BuiltinMcpDispatchResult> {
        let channel = agent_name
            .clone()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "mcp:desktop-headless".to_string());
        let method = rpc_payload
            .get("method")
            .and_then(|v| v.as_str())
            .unwrap_or("tools/call")
            .to_string();
        let tool_label = if method == "tools/call" {
            rpc_payload
                .get("params")
                .and_then(|p| p.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("tools/call")
                .to_string()
        } else {
            method.clone()
        };

        let _ = write_mcp_tray_config_in_home(
            &self.home_dir,
            &self.mcp_project_scope,
            Some(&self.active_project_id),
            &self.tray_icon_status_mode,
            self.tray_menu_show_status,
        );

        // If no project was active yet, check if one was registered externally (e.g. via `ks init`).
        if self.vault.is_none() {
            let entries = read_registered_projects_in_home(&self.home_dir);
            if let Some(first_valid) = entries
                .into_iter()
                .find(|e| is_initialized_vault_dir(Path::new(&e.path)))
            {
                let _ = self.switch_project(&first_valid.project_id);
            }
        }

        let Some(ref mut vault) = self.vault else {
            let resp = handle_no_active_project_mcp_rpc(&rpc_payload);
            self.mcp_call_count += 1;
            self.last_mcp_tool = Some(tool_label);
            self.last_mcp_agent = Some(channel);
            self.revisions.tray += 1;
            let snapshot = self.snapshot_state()?;
            return Ok(BuiltinMcpDispatchResult {
                rpc_response: serde_json::to_value(resp)?,
                snapshot,
            });
        };

        let opts = McpCallOptions {
            channel: &channel,
            permission: McpPermission::parse(&self.mcp_permission)
                .unwrap_or(McpPermission::AllowWrites),
        };
        let resp = handle_rpc_value_with_options(vault, &rpc_payload, &opts);

        let current_root = vault.root().to_path_buf();
        let entries = read_registered_projects_in_home(&self.home_dir);
        let vault_pid = entries
            .iter()
            .find(|e| same_path(Path::new(&e.path), &current_root))
            .map(|e| e.project_id.clone())
            .unwrap_or_else(|| resolve_vault_project_id_from_root(&current_root));

        let is_write_mcp_tool = method == "tools/call"
            && !matches!(
                tool_label.as_str(),
                "keystave_recall"
                    | "keystave_overview"
                    | "keystave_list_sources"
                    | "keystave_read_document"
            );

        if vault_pid != self.active_project_id {
            let next_scene = vault.compute_layout(self.show_what_if_overlay, true)?;
            let next_default_file = default_active_file(vault);
            self.active_project_id = vault_pid;
            self.active_branch_id = "main".to_string();
            self.active_file_path = next_default_file;
            self.current_scene = next_scene;
            self.view.set_scrubber_timestamp(None);
            self.view.set_highlighted_entity(None);
            self.reload_canvas_themes();
            self.bump_all_revisions();
        } else if is_write_mcp_tool {
            self.current_scene = vault.compute_layout(self.show_what_if_overlay, true)?;
            self.revisions.scene += 1;
            self.revisions.files += 1;
            self.revisions.mutations += 1;
        }

        self.mcp_call_count += 1;
        self.last_mcp_tool = Some(tool_label);
        self.last_mcp_agent = Some(channel);
        self.revisions.tray += 1;
        let snapshot = self.snapshot_state()?;

        Ok(BuiltinMcpDispatchResult {
            rpc_response: serde_json::to_value(resp)?,
            snapshot,
        })
    }

    pub fn set_http_port(&mut self, port: u16) {
        if self.http_port != port {
            self.http_port = port;
            self.revisions.tray += 1;
        }
    }

    pub fn step_frame(&mut self, dt_seconds: f32) -> Result<FrameTelemetry> {
        if self.runtime_mode == AppRuntimeMode::HeadlessMcp {
            let mut suspended_frame = self.last_frame.clone();
            suspended_frame.frame_time_micros = 0;
            return Ok(suspended_frame);
        }
        let frame = self.view.step(&self.current_scene, dt_seconds);
        self.last_frame = frame.clone();
        Ok(frame)
    }

    fn bump_all_revisions(&mut self) {
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.revisions.config += 1;
        self.revisions.tray += 1;
    }

    fn sync_external_project_and_safety(&mut self) -> Result<()> {
        self.refresh_canvas_themes();
        let (_, persisted_active_pid, _, _) = read_mcp_tray_config_in_home(&self.home_dir);
        if let Some(ext_pid) = persisted_active_pid {
            if !ext_pid.is_empty() && ext_pid != self.active_project_id {
                if let Some(ext_root) = resolve_project_root_in_home(
                    &self.home_dir,
                    &ext_pid,
                    self.active_project_root(),
                ) {
                    if is_initialized_vault_dir(&ext_root) {
                        if let Ok(mut next_vault) = Vault::open(&ext_root) {
                            let _ = next_vault.sync_all();
                            if let Ok(next_scene) =
                                next_vault.compute_layout(self.show_what_if_overlay, true)
                            {
                                self.active_project_id = ext_pid;
                                self.active_file_path = default_active_file(&next_vault);
                                self.vault = Some(next_vault);
                                self.current_scene = next_scene;
                                self.active_branch_id = "main".to_string();
                                self.view.set_scrubber_timestamp(None);
                                self.view.set_highlighted_entity(None);
                                self.last_safety_sync = Instant::now();
                                self.reload_canvas_themes();
                                self.bump_all_revisions();
                            }
                        }
                    }
                }
            }
        }
        // Low-frequency 30s safety sync (external edits arrive via VaultWatcher; poll path never runs sync_all every 2s).
        if self.last_safety_sync.elapsed() >= SAFETY_SYNC_INTERVAL {
            self.last_safety_sync = Instant::now();
            if let Some(ref mut vault) = self.vault {
                if let Ok((c_changed, p_changed)) = vault.sync_all() {
                    if c_changed > 0 || p_changed > 0 {
                        self.current_scene =
                            vault.compute_layout(self.show_what_if_overlay, true)?;
                        self.revisions.scene += 1;
                        self.revisions.files += 1;
                        self.revisions.mutations += 1;
                    }
                }
            }
        }
        Ok(())
    }

    /// Lightweight O(1) poll endpoint returning monotonic domain revisions without serializing the scene.
    pub fn snapshot_revisions(&mut self) -> Result<WorkbenchRevisions> {
        self.sync_external_project_and_safety()?;
        Ok(self.revisions)
    }

    pub fn snapshot_state(&mut self) -> Result<WorkbenchHudSnapshot> {
        self.sync_external_project_and_safety()?;

        let (
            has_active_project,
            active_project_root,
            vault_files,
            source_dirs,
            active_file_content,
            overview,
        ) = if let Some(ref vault) = self.vault {
            let root = vault.root().to_path_buf();
            let root_str = fs::canonicalize(&root)
                .unwrap_or_else(|_| root.clone())
                .to_string_lossy()
                .into_owned();
            let (files, dirs) = list_markdown_files_and_dirs_in_vault(vault);
            if !files.iter().any(|f| f.rel_path == self.active_file_path) {
                if let Some(first) = files.first() {
                    self.active_file_path = first.rel_path.clone();
                } else if self.active_file_path.is_empty() {
                    self.active_file_path = format!("cases/{INBOX_CASE_ID}.md");
                }
            }
            let content = Vault::resolve_rel_path_in_root(&root, &self.active_file_path)
                .ok()
                .and_then(|abs| fs::read_to_string(&abs).ok())
                .unwrap_or_default();
            let ov = vault.overview()?;
            (true, root_str, files, dirs, content, ov)
        } else {
            self.active_file_path.clear();
            (
                false,
                String::new(),
                Vec::new(),
                Vec::new(),
                String::new(),
                empty_overview_response(),
            )
        };

        let entity_names = self.current_scene.entity_ribbons.keys().cloned().collect();
        let latest_frame = if self.runtime_mode == AppRuntimeMode::HeadlessMcp {
            let mut suspended = self.last_frame.clone();
            suspended.frame_time_micros = 0;
            suspended.node_count = self.current_scene.nodes.len();
            suspended.edge_count = self.current_scene.edges.len();
            suspended
        } else {
            let frame = self.view.step(&self.current_scene, 0.0);
            self.last_frame = frame.clone();
            frame
        };
        let projects = list_projects_in_home(&self.home_dir, self.active_project_root());
        let byok = self.resolve_byok_snapshot();
        let system_tray = self.resolve_system_tray_snapshot();
        let active_mode_schema = self.active_mode_schema();
        let read_only_newer_format = self
            .vault
            .as_ref()
            .is_some_and(Vault::is_read_only_newer_format);

        Ok(WorkbenchHudSnapshot {
            has_active_project,
            active_project_root,
            active_project_id: self.active_project_id.clone(),
            projects,
            active_dimension: self.view.camera.active_dimension,
            active_theme_id: self.view.theme.id.clone(),
            active_branch_id: self.active_branch_id.clone(),
            show_what_if_overlay: self.show_what_if_overlay,
            scrubber_timestamp: self.view.scrubber_timestamp.clone(),
            highlighted_entity: self.view.highlighted_entity.clone(),
            active_file_path: self.active_file_path.clone(),
            active_file_content,
            vault_files,
            source_dirs,
            overview,
            entity_names,
            latest_frame,
            scene: self.current_scene.clone(),
            byok,
            system_tray,
            canvas_theme_catalog: self.canvas_themes.clone(),
            active_mode_schema,
            read_only_newer_format,
            agent_permission: self.agent_permission.clone(),
            mcp_permission: self.mcp_permission.clone(),
            revisions: self.revisions,
        })
    }
}

pub fn write_project_meta_json(
    project_root: &Path,
    project_id: &str,
    name: &str,
    mode: &str,
    description: &str,
) -> Result<()> {
    keystave_core::mcp::write_project_meta_preserving_extra(
        project_root,
        project_id,
        name,
        mode,
        description,
    )
}

fn empty_scene_layout() -> SceneLayout {
    SceneLayout {
        nodes: Vec::new(),
        edges: Vec::new(),
        entity_ribbons: BTreeMap::new(),
        compute_elapsed_micros: 0,
    }
}

fn empty_overview_response() -> OverviewResponse {
    OverviewResponse {
        active_mode: Some("decision_os".to_string()),
        total_cases: 0,
        active_nodes: 0,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        tracks: Vec::new(),
        cases: Vec::new(),
        top_entities: Vec::new(),
        branches: vec!["main".to_string()],
        what_if_details: Vec::new(),
        recent_mutations: Vec::new(),
        mcp_project_scope: None,
        active_project_id: None,
        available_projects: Vec::new(),
        unclassified_kinds: Vec::new(),
        source_inventory: None,
        schema_findings: None,
    }
}

fn combined_themes_signature(home_dir: &Path, active_vault_root: Option<&Path>) -> String {
    let home_sig = themes_ks_dir_signature(home_dir);
    match active_vault_root {
        Some(vr) if !same_path(home_dir, &vr.join(".keystave")) => {
            format!("{home_sig}|{}", themes_dir_signature(vr))
        }
        _ => home_sig,
    }
}

fn same_path(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

fn is_forbidden_ks_config_dir(home_dir: &Path, candidate: &Path) -> bool {
    if same_path(home_dir, candidate) {
        return true;
    }
    candidate
        .components()
        .any(|c| c.as_os_str().to_string_lossy() == ".keystave")
}

fn normalize_rel_path_slashes(raw: &str) -> String {
    raw.trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_string()
}

fn sanitize_source_segment(seg: &str) -> Result<String> {
    let trimmed = seg.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." || trimmed.starts_with('.') {
        bail!("Invalid source filename or folder segment `{seg}`");
    }
    let cleaned: String = trimmed
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('-').trim().to_string();
    if cleaned.is_empty() || cleaned.starts_with('.') {
        bail!("Invalid source filename or folder segment `{seg}`");
    }
    Ok(cleaned)
}

fn build_safe_source_rel_path(
    root: &Path,
    source_id: &str,
    parent_dir: Option<&str>,
) -> Result<String> {
    let mut base_dir = if let Some(dir) = parent_dir.filter(|d| !d.trim().is_empty()) {
        let (sub, _) = Vault::resolve_source_dir_in_root(root, dir)?;
        sub
    } else {
        String::new()
    };

    let raw_norm = normalize_rel_path_slashes(source_id);
    let raw_sub = raw_norm.strip_prefix("sources/").unwrap_or(&raw_norm);
    let parts: Vec<&str> = raw_sub
        .split('/')
        .filter(|s| !s.trim().is_empty())
        .collect();
    let (extra_dirs, leaf_raw) = if parts.is_empty() {
        (&[][..], "source-note")
    } else {
        (&parts[..parts.len() - 1], parts[parts.len() - 1])
    };

    for seg in extra_dirs {
        let clean_seg = sanitize_source_segment(seg)?;
        if base_dir.is_empty() {
            base_dir = clean_seg;
        } else {
            base_dir = format!("{base_dir}/{clean_seg}");
        }
    }

    let clean_leaf =
        sanitize_source_segment(leaf_raw).unwrap_or_else(|_| "source-note".to_string());
    let file_name = if Vault::is_supported_source_extension(Path::new(&clean_leaf)) {
        clean_leaf
    } else {
        format!("{clean_leaf}.md")
    };

    let rel_path = if base_dir.is_empty() {
        format!("sources/{file_name}")
    } else {
        format!("sources/{base_dir}/{file_name}")
    };
    let _ = Vault::resolve_rel_path_in_root(root, &rel_path)?;
    Ok(rel_path)
}

fn move_path_to_trash(abs_target: &Path) -> Result<()> {
    if let Some(trash_override) = std::env::var_os("KEYSTAVE_TRASH_DIR") {
        let trash_dir = PathBuf::from(trash_override);
        if !trash_dir.as_os_str().is_empty() {
            fs::create_dir_all(&trash_dir)?;
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or_default();
            let name = abs_target
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "trashed".to_string());
            let dest = trash_dir.join(format!("{stamp}-{name}"));
            if fs::rename(abs_target, &dest).is_err() {
                copy_dir_or_file_raw(abs_target, &dest)?;
                if abs_target.is_dir() {
                    fs::remove_dir_all(abs_target)?;
                } else {
                    fs::remove_file(abs_target)?;
                }
            }
            return Ok(());
        }
    }
    trash::delete(abs_target).map_err(|err| {
        anyhow::anyhow!(
            "Failed to move `{}` to the system Trash: {err}",
            abs_target.display()
        )
    })
}

fn copy_dir_or_file_raw(src: &Path, dst: &Path) -> Result<()> {
    if src.is_dir() {
        fs::create_dir_all(dst)?;
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            copy_dir_or_file_raw(&entry.path(), &dst.join(entry.file_name()))?;
        }
    } else {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(src, dst)?;
    }
    Ok(())
}

fn copy_external_entry_filtered(
    src: &Path,
    dst: &Path,
    vault_root: &Path,
    first_imported_source: &mut Option<String>,
) -> Result<()> {
    if src.is_dir() {
        fs::create_dir_all(dst)?;
        let mut entries: Vec<_> = fs::read_dir(src)?.filter_map(|e| e.ok()).collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let name = entry.file_name();
            if name.to_string_lossy().starts_with('.') {
                continue;
            }
            copy_external_entry_filtered(
                &entry.path(),
                &dst.join(name),
                vault_root,
                first_imported_source,
            )?;
        }
    } else if src.is_file() {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(src, dst)?;
        if first_imported_source.is_none() {
            if let Some(rel) = Vault::rel_path_from_abs(vault_root, dst) {
                if rel.starts_with("sources/") {
                    *first_imported_source = Some(rel);
                }
            }
        }
    }
    Ok(())
}

fn handle_no_active_project_mcp_rpc(payload: &Value) -> JsonRpcResponse {
    let id = payload.get("id").cloned().unwrap_or_else(|| json!(1));
    let Some(method) = payload.get("method").and_then(Value::as_str) else {
        return JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code: -32600,
                message: "Invalid Request: missing `method` field".to_string(),
                data: None,
            }),
        };
    };
    let meta = payload
        .get("params")
        .and_then(|p| p.get("_meta"))
        .and_then(Value::as_object);
    let version = meta
        .and_then(|m| m.get("io.modelcontextprotocol/protocolVersion"))
        .and_then(Value::as_str);
    if version != Some(MCP_PROTOCOL_VERSION) {
        return JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code: -32000,
                message: format!(
                    "Unsupported protocol version: Keystave's MCP server speaks {MCP_PROTOCOL_VERSION} only"
                ),
                data: Some(json!({ "supported": [MCP_PROTOCOL_VERSION], "requested": version.unwrap_or("") })),
            }),
        };
    }
    let has_caps = meta
        .and_then(|m| m.get("io.modelcontextprotocol/clientCapabilities"))
        .is_some_and(Value::is_object);
    if !has_caps {
        return JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code: -32602,
                message:
                    "Invalid params: _meta is missing io.modelcontextprotocol/clientCapabilities"
                        .to_string(),
                data: None,
            }),
        };
    }
    let server_meta = json!({
        "io.modelcontextprotocol/serverInfo": {
            "name": "keystave",
            "version": env!("CARGO_PKG_VERSION"),
        }
    });
    let result = match method {
        "server/discover" => json!({
            "resultType": "complete",
            "_meta": server_meta,
            "supportedVersions": [MCP_PROTOCOL_VERSION],
            "capabilities": { "tools": {} },
            "instructions": keystave_core::agent_rules::mcp_server_instructions(),
        }),
        "ping" => json!({
            "resultType": "complete",
            "_meta": server_meta,
        }),
        "tools/list" => json!({
            "resultType": "complete",
            "_meta": server_meta,
            "tools": mcp_tool_definitions(),
        }),
        "tools/call" => json!({
            "resultType": "complete",
            "_meta": server_meta,
            "content": [{
                "type": "text",
                "text": "Error: No project directory is open in Keystave yet. Open or initialize a local project folder in the Keystave desktop app (or run `ks init <dir>`) first."
            }],
            "isError": true,
        }),
        _ => {
            return JsonRpcResponse {
                jsonrpc: "2.0",
                id,
                result: None,
                error: Some(JsonRpcError {
                    code: -32601,
                    message: format!("Method not found: {method}"),
                    data: None,
                }),
            };
        }
    };
    JsonRpcResponse {
        jsonrpc: "2.0",
        id,
        result: Some(result),
        error: None,
    }
}

fn render_starter_kickoff_case_md(name: &str, valid_mode: &str, description: &str) -> String {
    // Dated the day the project is created (PIT-35), not a fixed calendar day.
    let today = local_today();
    match valid_mode {
        "universal_core" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name} · 万象事件脉络\"\ntrack: Universal-Life\ntags: [universal, life]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 万象事件脉络\n\n## 核心事件与因果复盘\n- [记录] #f-101 @{today} @自己 记录真实发生的客观事件、见闻或关键节点\n- [剖析] #n-102 @{today} @自己 归因剖析：梳理事件背后的深层原因与脉络连接\n  - <- causes: #f-101\n- [定夺] #d-103 @{today} @自己 关键定夺：明确下一步行动方向并沉淀个人经验准则\n  - <- causes: #n-102\n"
        ),
        "adr_architect" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name} · 架构选型与排障复盘\"\ntrack: System-Architecture\ntags: [architecture, rca]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 架构选型与排障复盘\n\n## 现象指标与架构决议\n- [现象] #f-101 @{today} @核心服务 记录压测基线指标、线上异常现象或架构演进背景\n- [根因] #n-102 @{today} @核心服务 根因推演：定位系统瓶颈机制与关键技术约束\n  - <- causes: #f-101\n- [决议] #d-103 @{today} @核心服务 架构决议：敲定技术改造方案并明确架构红线\n  - <- causes: #n-102\n"
        ),
        "venture_decision" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name} · 筹划博弈与操盘推演\"\ntrack: Venture-Strategy\ntags: [venture, strategy]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 筹划博弈与操盘推演\n\n## 局势筹码与下注拍板\n- [局势] #f-101 @{today} @核心项目 盘点当前市场客观信号、对手方动态与自身筹码\n- [推演] #n-102 @{today} @核心项目 博弈推演：测算潜在赔率胜率与各方核心利益诉求\n  - <- causes: #f-101\n- [拍板] #d-103 @{today} @核心项目 关键拍板：敲定资源投入上限与明确止损红线\n  - <- causes: #n-102\n"
        ),
        "research_inquiry" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name} · 抽丝剥茧与深度求真\"\ntrack: Deep-Probe\ntags: [investigation, truth]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 抽丝剥茧与深度求真\n\n## 一手线索与交叉验证\n- [线索] #f-101 @{today} @核心主体 汇总一手访谈、实测数据与客观反常现象\n- [推论] #n-102 @{today} @核心主体 因果推论：顺着一手线索推导背后的真实运行机制\n  - <- causes: #f-101\n- [定论] #d-103 @{today} @核心主体 核实定论：排除伪命题干扰后得出经得起检验的结论\n  - <- causes: #n-102\n"
        ),
        "knowledge_inquiry" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name} · 阅读与思辨札记\"\ntrack: Inquiry-Stream\ntags: [reading, philosophy]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 阅读与思辨札记\n\n## 原典摘录与认知迭代\n- [摘录] #f-101 @{today} @核心命题 记录触动思考的原典段落或现实见闻\n- [思辨] #n-102 @{today} @核心命题 跨书联结：将书中洞见与过往经验对照印证\n  - <- causes: #f-101\n- [新解] #d-103 @{today} @核心命题 认知更新：修正旧有偏见并沉淀阶段性定论\n  - <- causes: #n-102\n"
        ),
        "narrative_engine" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name} · 序章与命运脉络\"\ntrack: Main-Storyline\ntags: [story, worldbuilding]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 序章与命运脉络\n\n## 时代背景与暗线铺陈\n- [设定] #f-101 @{today} @主角 确立故事开篇的时代背景与核心人物处境\n- [伏笔] #n-102 @{today} @主角 埋下影响后续命运走向的关键悬念与暗线\n  - <- causes: #f-101\n- [名场面] #d-103 @{today} @主角 第一幕高潮：主角做出无法回头的宿命抉择\n  - <- causes: #n-102\n"
        ),
        _ => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name} · 知行破局与心智重塑\"\ntrack: Self-Mastery\ntags: [mastery, growth]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 知行破局与心智重塑\n\n## 痛点盲区与破局验证\n- [痛点] #f-101 @{today} @核心习惯 捕捉反复出现的行为卡点或情绪失控触发场景\n- [盲区] #n-102 @{today} @核心习惯 认知盲区：剖析逃避行为背后的底层恐惧与惯性假设\n  - <- causes: #f-101\n- [验证] #d-103 @{today} @核心习惯 最小验证：执行微习惯破局实验并记录真实正反馈\n  - <- causes: #n-102\n"
        ),
    }
}

/// The document a workbench opens on a vault: its first file, else the inbox case a write would
/// create. Never a starter-sample path ([PIT-37]).
fn default_active_file(vault: &Vault) -> String {
    list_markdown_files_and_dirs_in_vault(vault)
        .0
        .first()
        .map(|f| f.rel_path.clone())
        .unwrap_or_else(|| format!("cases/{INBOX_CASE_ID}.md"))
}

fn list_markdown_files_and_dirs_in_vault(vault: &Vault) -> (Vec<VaultFileEntry>, Vec<String>) {
    let mut entries = Vec::new();
    let root = vault.root();

    // 1. `.keystave/cases/*.md`
    let cases_dir = root.join(".keystave").join("cases");
    if let Ok(read_dir) = fs::read_dir(&cases_dir) {
        let mut paths: Vec<_> = read_dir
            .filter_map(|e| e.ok().map(|d| d.path()))
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
            .collect();
        paths.sort();
        for p in paths {
            let stem = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("doc")
                .to_string();
            let rel_path = format!("cases/{stem}.md");
            let raw = fs::read_to_string(&p).unwrap_or_default();
            let title = extract_title_from_md(&raw).unwrap_or_else(|| stem.clone());
            entries.push(VaultFileEntry {
                rel_path,
                id: stem,
                title,
                kind: "case".to_string(),
            });
        }
    }

    // 2. Recursive `<project_dir>/**/*.{md,markdown,txt}` (`sources/<subpath>`) + subdirectories
    let scan = scan_source_tree(root).unwrap_or_default();
    for rel_path in scan.files {
        let sub = rel_path.strip_prefix("sources/").unwrap_or(&rel_path);
        let abs_p = root.join(sub);
        let stem = Path::new(sub)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("doc")
            .to_string();
        let id = Path::new(sub)
            .with_extension("")
            .to_string_lossy()
            .replace('\\', "/");
        let raw = fs::read_to_string(&abs_p).unwrap_or_default();
        let title = extract_title_from_md(&raw).unwrap_or(stem);
        entries.push(VaultFileEntry {
            rel_path,
            id,
            title,
            kind: "source".to_string(),
        });
    }

    // 3. `.keystave/principles/*.md`
    let principles_dir = root.join(".keystave").join("principles");
    if let Ok(read_dir) = fs::read_dir(&principles_dir) {
        let mut paths: Vec<_> = read_dir
            .filter_map(|e| e.ok().map(|d| d.path()))
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
            .collect();
        paths.sort();
        for p in paths {
            let stem = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("doc")
                .to_string();
            let rel_path = format!("principles/{stem}.md");
            let raw = fs::read_to_string(&p).unwrap_or_default();
            let title = extract_title_from_md(&raw).unwrap_or_else(|| stem.clone());
            entries.push(VaultFileEntry {
                rel_path,
                id: stem,
                title,
                kind: "principle".to_string(),
            });
        }
    }

    (entries, scan.dirs)
}

fn extract_title_from_md(raw: &str) -> Option<String> {
    for line in raw.lines().take(20) {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("title:") {
            return Some(rest.trim().trim_matches('"').trim_matches('\'').to_string());
        }
        if let Some(rest) = trimmed.strip_prefix("# ") {
            return Some(rest.trim().to_string());
        }
    }
    None
}

#[cfg(test)]
mod byok_redaction_tests {
    use super::*;

    fn router(provider: &str, base_url: &str, api_key: &str) -> RouterSection {
        RouterSection {
            enabled: true,
            provider: provider.into(),
            base_url: base_url.into(),
            api_key: api_key.into(),
            ..RouterSection::default()
        }
    }

    #[test]
    fn router_view_masks_the_key() {
        let view = ByokRouterView::from(&router(
            "openai",
            "https://api.openai.com/v1",
            "sk-live-AbCd\"<>9z",
        ));
        assert!(view.api_key_set);
        // Last four characters, minus anything that is not a plain key character.
        assert_eq!(view.api_key_hint, "••••9z");
        let json = serde_json::to_string(&view).expect("json");
        assert!(!json.contains("sk-live"));
        assert!(!json.contains("\"api_key\""));

        assert!(view.api_key_available);

        let empty = ByokRouterView::from(&router("ollama", "http://127.0.0.1:11434/v1", ""));
        assert!(!empty.api_key_set);
        assert!(!empty.api_key_available);

        // An `api_key_env` variable that is set makes a key available without storing it.
        let env_only = RouterSection {
            api_key_env: "PATH".into(),
            ..router("anthropic", "https://api.anthropic.com", "")
        };
        let env_view = ByokRouterView::from(&env_only);
        assert!(!env_view.api_key_set && env_view.api_key_available);
        assert_eq!(empty.api_key_hint, "");
    }

    #[test]
    fn stored_key_only_survives_an_unchanged_endpoint() {
        let existing = router("openai", "https://api.openai.com/v1", "sk-keep");
        assert_eq!(
            retained_api_key(&existing, "openai", "https://api.openai.com/v1", None),
            "sk-keep"
        );
        assert_eq!(
            retained_api_key(&existing, "openai", "https://proxy.example/v1", None),
            ""
        );
        assert_eq!(
            retained_api_key(&existing, "anthropic", "https://api.openai.com/v1", None),
            ""
        );
        // The settings UI normalizes gateway ids (ollama, magpie, ...) to `openai-compatible`.
        let gateway = router("magpie", "http://127.0.0.1:3425/v1", "sk-gateway");
        assert_eq!(
            retained_api_key(
                &gateway,
                "openai-compatible",
                "http://127.0.0.1:3425/v1",
                None
            ),
            "sk-gateway"
        );
        assert_eq!(
            retained_api_key(
                &existing,
                "openai",
                "https://api.openai.com/v1",
                Some(" sk-new ")
            ),
            "sk-new"
        );
        assert_eq!(
            retained_api_key(&existing, "openai", "https://api.openai.com/v1", Some("")),
            ""
        );
    }

    #[test]
    fn draft_config_only_reuses_the_stored_key_for_its_endpoint() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let vault = Vault::init(tmp.path()).expect("vault");
        let mut wb = WorkbenchController::new(vault, 320, 240).expect("controller");
        wb.configure_byok_provider(
            "global",
            false,
            true,
            "openai",
            "gpt-4.1",
            vec!["gpt-4.1".into()],
            "https://api.openai.com/v1",
            Some("sk-stored"),
        )
        .expect("configure");

        let same = wb.draft_router_config("global", "openai", "https://api.openai.com/v1", None);
        assert_eq!(same.api_key, "sk-stored");
        let blank =
            wb.draft_router_config("global", "openai", "https://api.openai.com/v1", Some(" "));
        assert_eq!(blank.api_key, "sk-stored");
        let moved = wb.draft_router_config("global", "openai", "https://evil.example/v1", None);
        assert_eq!(moved.api_key, "");
        let typed = wb.draft_router_config(
            "global",
            "anthropic",
            "https://api.anthropic.com",
            Some("sk-typed"),
        );
        assert_eq!(typed.api_key, "sk-typed");
        assert_eq!(typed.provider, "anthropic");
    }

    #[test]
    fn snapshot_never_serializes_the_secret() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let vault = Vault::init(tmp.path()).expect("vault");
        let mut wb = WorkbenchController::new(vault, 320, 240).expect("controller");
        wb.configure_byok_provider(
            "global",
            false,
            true,
            "openai",
            "gpt-test",
            vec![],
            "https://api.openai.com/v1",
            Some("sk-top-secret-1234"),
        )
        .expect("configure");
        let snap = serde_json::to_string(&wb.snapshot_state().expect("snapshot")).expect("json");
        assert!(!snap.contains("sk-top-secret"));
        assert_eq!(wb.effective_router_config().api_key, "sk-top-secret-1234");

        // Saving again without a key keeps it for the same endpoint.
        wb.configure_byok_provider(
            "global",
            false,
            true,
            "openai",
            "gpt-other",
            vec![],
            "https://api.openai.com/v1",
            None,
        )
        .expect("reconfigure");
        assert_eq!(wb.effective_router_config().api_key, "sk-top-secret-1234");
        assert!(wb.resolve_byok_snapshot().effective_config.api_key_set);
    }

    #[test]
    fn empty_workspace_and_three_state_mount_and_explorer_ops() {
        let ws = tempfile::tempdir().expect("tempdir");
        let ks_home = ws.path().join("ks-home");
        let mut wb = WorkbenchController::new_with_home(ks_home.clone(), None, 640, 360)
            .expect("empty workbench");
        let empty_snap = wb.snapshot_state().expect("empty snapshot");
        assert!(!empty_snap.has_active_project);
        assert_eq!(empty_snap.active_project_id, "");
        assert!(empty_snap.projects.is_empty());

        // State 2: Directory with existing nested notes -> no starter `01-kickoff.md` generated!
        let existing_notes_dir = ws.path().join("research-notes");
        fs::create_dir_all(existing_notes_dir.join("literature/2026")).expect("mkdir");
        fs::create_dir_all(existing_notes_dir.join("empty-drafts")).expect("mkdir empty");
        fs::write(
            existing_notes_dir.join("literature/2026/paper-a.md"),
            "# Paper A\n\nKey findings on distributed WAL.",
        )
        .expect("write note");

        let insp = wb
            .inspect_project_directory(&existing_notes_dir)
            .expect("inspect");
        assert!(!insp.has_keystave_dir);
        assert_eq!(insp.existing_source_count, 1);

        let mounted = wb
            .open_or_init_project_directory(
                &existing_notes_dir,
                Some("Research Notes"),
                Some("knowledge_inquiry"),
                Some("Existing Obsidian notes"),
            )
            .expect("mount existing notes");
        assert!(mounted.has_active_project);
        let research_pid = mounted.active_project_id.clone();
        assert!(
            research_pid.starts_with("research-notes-")
                && research_pid.len() == "research-notes-".len() + 6,
            "expected research-notes-<6hex>, got {research_pid}"
        );
        assert!(
            !existing_notes_dir
                .join(".keystave/cases/01-kickoff.md")
                .exists(),
            "existing notes folder must NOT generate a starter case"
        );
        assert!(mounted.source_dirs.contains(&"empty-drafts".to_string()));
        assert!(mounted.source_dirs.contains(&"literature/2026".to_string()));
        assert_eq!(
            mounted.active_file_path,
            "sources/literature/2026/paper-a.md"
        );

        // Extract a node citing the nested source, then move the folder and verify citation rewrite!
        let extracted = wb
            .extract_from_source_to_case(
                Some("sources/literature/2026/paper-a.md".to_string()),
                Some("wal-review".to_string()),
                Some("Distributed WAL batching cuts fsync tail latency".to_string()),
                Some("L1-L3".to_string()),
            )
            .expect("extract");
        assert_eq!(extracted.active_file_path, "cases/wal-review.md");

        wb.create_source_directory("archive")
            .expect("mkdir archive");
        let moved = wb
            .move_source_entry("sources/literature", "sources/archive/literature")
            .expect("move dir");
        assert!(moved
            .vault_files
            .iter()
            .any(|f| f.rel_path == "sources/archive/literature/2026/paper-a.md"));
        let case_md = fs::read_to_string(existing_notes_dir.join(".keystave/cases/wal-review.md"))
            .expect("read case");
        assert!(
            case_md.contains("@source: sources/archive/literature/2026/paper-a.md#L1-L3"),
            "folder move must rewrite @source citations:\n{case_md}"
        );

        // State 3: Empty directory -> generates mode-matched `01-kickoff.md`!
        let blank_dir = ws.path().join("fresh-project");
        fs::create_dir_all(&blank_dir).expect("mkdir blank");
        let fresh_snap = wb
            .open_or_init_project_directory(
                &blank_dir,
                Some("Fresh Project"),
                Some("adr_architect"),
                None,
            )
            .expect("init empty dir");
        let fresh_pid = fresh_snap.active_project_id.clone();
        assert!(
            fresh_pid.starts_with("fresh-project-")
                && fresh_pid.len() == "fresh-project-".len() + 6,
            "expected fresh-project-<6hex>, got {fresh_pid}"
        );
        assert!(blank_dir.join(".keystave/cases/01-kickoff.md").is_file());

        // Remove from registry keeps disk files intact!
        let after_remove = wb
            .remove_project_from_registry(&fresh_pid)
            .expect("remove from registry");
        assert_eq!(after_remove.active_project_id, research_pid);
        assert!(blank_dir.join(".keystave/cases/01-kickoff.md").is_file());
    }

    #[test]
    fn byok_keys_stay_in_private_home_config_and_never_touch_project_config() {
        let ws = tempfile::tempdir().expect("tempdir");
        let ks_home = ws.path().join("ks-home");
        let proj_dir = ws.path().join("cloud-synced-notes");
        fs::create_dir_all(&proj_dir).expect("mkdir proj");

        let mut wb = WorkbenchController::new_with_home(ks_home.clone(), None, 640, 360)
            .expect("empty workbench");
        wb.open_or_init_project_directory(
            &proj_dir,
            Some("Cloud Notes"),
            Some("universal_core"),
            None,
        )
        .expect("init project");

        // Pre-create a world-readable `0644` config.toml in `ks_home` to prove atomic `0600` tightening.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let cfg_path = ks_home.join("config.toml");
            fs::write(&cfg_path, "").expect("seed loose config");
            fs::set_permissions(&cfg_path, fs::Permissions::from_mode(0o644))
                .expect("set loose perms");
        }

        wb.configure_byok_provider(
            "global",
            false,
            true,
            "openai",
            "gpt-4.1",
            vec!["gpt-4.1".into()],
            "https://api.openai.com/v1",
            Some("sk-global-secret-9999"),
        )
        .expect("configure global");

        let proj_cfg_after_global =
            fs::read_to_string(proj_dir.join(".keystave/config.toml")).expect("read proj config");
        assert!(
            !proj_cfg_after_global.contains("sk-global-secret-9999"),
            "global BYOK key must never be copied into <project_dir>/.keystave/config.toml"
        );
        assert_eq!(
            wb.effective_router_config().api_key,
            "sk-global-secret-9999"
        );

        wb.configure_byok_provider(
            "project",
            true,
            true,
            "anthropic",
            "claude-sonnet-4-20250514",
            vec!["claude-sonnet-4-20250514".into()],
            "https://api.anthropic.com",
            Some("sk-proj-secret-7777"),
        )
        .expect("configure project override");

        let proj_cfg_after_override =
            fs::read_to_string(proj_dir.join(".keystave/config.toml")).expect("read proj config");
        assert!(
            !proj_cfg_after_override.contains("sk-proj-secret-7777"),
            "per-project BYOK key must never be written into <project_dir>/.keystave/config.toml"
        );
        assert!(proj_cfg_after_override.contains("claude-sonnet-4-20250514"));
        assert_eq!(wb.effective_router_config().api_key, "sk-proj-secret-7777");
        assert_eq!(
            wb.draft_router_config("project", "anthropic", "https://api.anthropic.com", None)
                .api_key,
            "sk-proj-secret-7777"
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let home_mode = fs::metadata(&ks_home)
                .expect("home meta")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(home_mode, 0o700, "ks_home must be owner-only 0700");
            for name in ["config.toml", "projects.json"] {
                let fmode = fs::metadata(ks_home.join(name))
                    .expect("file meta")
                    .permissions()
                    .mode()
                    & 0o777;
                assert_eq!(fmode, 0o600, "{name} must be owner-only 0600");
            }
            let proj_cfg_mode = fs::metadata(proj_dir.join(".keystave/config.toml"))
                .expect("proj cfg meta")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(
                proj_cfg_mode, 0o600,
                "project config.toml must also be 0600"
            );
        }
    }
}
