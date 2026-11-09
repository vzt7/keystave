use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{bail, Context, Result};
use keystave_core::agent_rules::{render_agent_rules, RulesFormat};
pub use keystave_core::ProjectSummary;
use keystave_core::{
    delete_vault_theme, dispatch_tool_call_with_channel, handle_rpc_value_with_options,
    list_workspace_projects, local_today, read_project_summary, read_workspace_mcp_tray_config,
    rename_vault_theme, resolve_project_vault_root, resolve_vault_project_id,
    resolve_workspace_primary_root, sanitize_project_slug as sanitize_slug, save_vault_theme,
    themes_dir_signature, write_workspace_mcp_tray_config, BranchWhatIfRequest, CanvasThemeCatalog,
    CanvasThemeDraft, CanvasThemeName, InvalidateRequest, McpCallOptions, McpPermission,
    ModeSchema, OverviewResponse, RevalidateRequest, RouterSection, SceneLayout, StructurerRouter,
    UndoResponse, UpsertCaseResponse, UpsertNodeInput, Vault, ViewportDimension,
    DEFAULT_CANVAS_THEME_ID,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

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
/// A document read by the assistant is cut here (the request budget is smaller still).
/// The case a GUI write lands in when its caller names none and the vault has no case yet. The
/// write creates it; nothing ever falls back to the starter sample `2025-w-partnership`.
const INBOX_CASE_ID: &str = "inbox-dump";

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
    pub overview: OverviewResponse,
    pub entity_names: Vec<String>,
    pub latest_frame: FrameTelemetry,
    pub scene: SceneLayout,
    pub byok: ByokConfigSnapshot,
    pub system_tray: SystemTrayStatusSnapshot,
    /// Built-in and vault canvas themes with their load diagnostics (`docs/modules/canvas-themes.md`).
    pub canvas_theme_catalog: CanvasThemeCatalog,
    /// The assistant's `[agent] permission` level (one of `AGENT_PERMISSION_LEVELS`).
    pub agent_permission: String,
    /// What external agents may change over MCP (`[mcp] permission`, `MCP_PERMISSION_LEVELS`).
    pub mcp_permission: String,
    /// Monotonic domain revisions (`snapshot_revisions` polls these before fetching the full snapshot).
    #[serde(default)]
    pub revisions: WorkbenchRevisions,
}

const SAFETY_SYNC_INTERVAL: std::time::Duration = std::time::Duration::from_secs(30);

/// High-level Workbench Controller bridging `keystave_core::Vault` and the host-side canvas state
/// ([`SceneView`]). Powers the Tauri v2 IPC commands (`apps/desktop/src-tauri`); the canvas itself
/// renders in the webview, so the controller holds no GPU resources.
pub struct WorkbenchController {
    pub primary_root: std::path::PathBuf,
    /// `[agent] permission` of the primary root, cached; `set_agent_permission` writes it.
    pub agent_permission: String,
    /// `[mcp] permission` of the primary root, cached; `set_mcp_permission` writes it.
    pub mcp_permission: String,
    pub active_project_id: String,
    pub vault: Vault,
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
    /// Canvas themes from the primary root's `.keystave/themes/`, shared by every project.
    pub canvas_themes: CanvasThemeCatalog,
    canvas_themes_signature: String,
    pub revisions: WorkbenchRevisions,
    last_safety_sync: Instant,
}

impl WorkbenchController {
    pub fn new(mut vault: Vault, width: u32, height: u32) -> Result<Self> {
        let primary_root = resolve_workspace_primary_root(vault.root());
        let mut view = SceneView::new(width, height);
        let canvas_themes_signature = themes_dir_signature(&primary_root);
        let canvas_themes = CanvasThemeCatalog::load(&primary_root);
        view.apply_theme(VisualTheme::from_canvas_theme(
            canvas_themes.resolve_or_default(&vault.config().vault.default_theme),
        ));

        let show_what_if_overlay = true;
        let current_scene = vault.compute_layout(show_what_if_overlay, true)?;
        let last_frame = view.step(&current_scene, 0.0);

        let default_file = list_markdown_files_in_vault(&vault)
            .first()
            .map(|f| f.rel_path.clone())
            .unwrap_or_else(|| format!("cases/{INBOX_CASE_ID}.md"));

        let (persisted_scope, _, persisted_icon_mode, persisted_menu_status) =
            read_workspace_mcp_tray_config(&primary_root);

        Ok(Self {
            agent_permission: Vault::read_agent_permission_from_root(&primary_root).to_string(),
            mcp_permission: Vault::read_mcp_permission_from_root(&primary_root).to_string(),
            primary_root,
            active_project_id: "proj-2025-venture".to_string(),
            vault,
            view,
            current_scene,
            active_branch_id: "main".to_string(),
            show_what_if_overlay,
            active_file_path: default_file,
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

    /// Reloads the canvas theme catalog when a file in `.keystave/themes/` changed, and re-applies
    /// the active theme (or the default, if its file is gone or now broken). Returns whether it reloaded.
    pub fn refresh_canvas_themes(&mut self) -> bool {
        let signature = themes_dir_signature(&self.primary_root);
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
        self.load_canvas_themes(themes_dir_signature(&self.primary_root));
        self.revisions.config += 1;
        self.revisions.scene += 1;
    }

    fn load_canvas_themes(&mut self, signature: String) {
        self.canvas_themes_signature = signature;
        self.canvas_themes = CanvasThemeCatalog::load(&self.primary_root);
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
    /// A changed theme is also stored as `[vault] default_theme` in the primary root, the file
    /// [`Self::new`] reads, so it survives restarts and project switches. The timings cover the
    /// switch and its frame, not that write.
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
            Vault::write_default_theme_to_root(&self.primary_root, &self.view.theme.id)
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
    /// Writes the theme to `.keystave/themes/<id>.yml` in the primary root, reloads the catalog and
    /// switches to the saved theme. A rejected theme writes nothing and keeps the current one.
    pub fn save_canvas_theme(&mut self, draft: &CanvasThemeDraft) -> Result<ThemeSwitchTelemetry> {
        save_vault_theme(&self.primary_root, draft)
            .map_err(|message| anyhow::anyhow!("theme `{}` was not saved: {message}", draft.id))?;
        self.reload_canvas_themes();
        self.set_visual_theme(&draft.id)
    }

    /// IPC: `delete_canvas_theme({ theme_id })`
    ///
    /// Deletes the vault theme file and reloads the catalog. When the deleted theme was active, the
    /// built-in it overrode (or else the default theme) becomes active.
    pub fn delete_canvas_theme(&mut self, theme_id: &str) -> Result<ThemeSwitchTelemetry> {
        delete_vault_theme(&self.primary_root, theme_id)
            .map_err(|message| anyhow::anyhow!("theme `{theme_id}` was not deleted: {message}"))?;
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
    /// Renames a vault theme's id (and file) and optionally its display name, reloads the catalog and
    /// keeps the renamed theme active if it was.
    pub fn rename_canvas_theme(
        &mut self,
        theme_id: &str,
        new_id: &str,
        name: Option<CanvasThemeName>,
    ) -> Result<ThemeSwitchTelemetry> {
        rename_vault_theme(&self.primary_root, theme_id, new_id, name)
            .map_err(|message| anyhow::anyhow!("theme `{theme_id}` was not renamed: {message}"))?;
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
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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

        let upsert = self.vault.submit_natural_language_dump(
            &target_case,
            Some("Cmd+K Captures".to_string()),
            raw_text,
            &local_today(),
            "gui-cmd-k",
        )?;

        self.active_file_path = upsert.file_path.clone();
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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
        let undo = self.vault.undo_mutation(mutation_id.as_deref())?;
        self.show_what_if_overlay = true;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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
        self.vault.revalidate(
            &RevalidateRequest {
                case_id: case_id.trim().to_string(),
                branch_id: resolved_branch,
                target_node_id: node_id.trim().to_string(),
                revalidated_at,
            },
            "hud-inspect",
        )?;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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
        self.vault.invalidate(
            &InvalidateRequest {
                case_id: case_id.trim().to_string(),
                branch_id: resolved_branch,
                target_node_id: target_node_id.trim().to_string(),
                falsified_by_node_id,
                invalidated_at,
            },
            "hud-inspect",
        )?;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 8 (Obsidian Split IDE): Opens a Markdown file (`cases/*.md` or `principles/*.md`) in the active CodeMirror 6 tab.
    pub fn open_markdown_file(&mut self, rel_path: &str) -> Result<WorkbenchHudSnapshot> {
        validate_safe_rel_path(rel_path)?;
        self.active_file_path = rel_path.to_string();
        self.revisions.files += 1;
        self.snapshot_state()
    }

    /// IPC 9 (Obsidian Split IDE): Saves direct CodeMirror 6 edits to disk, syncs SQLite in `<5ms`, and refreshes the 3D scene.
    pub fn save_markdown_file(
        &mut self,
        rel_path: &str,
        content: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        validate_safe_rel_path(rel_path)?;
        let abs_path = self.vault.root().join(rel_path);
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
            let case_id = Path::new(rel_path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("doc");
            let mut_id = format!("mut-edit-{}-{}", case_id, content.len());
            let summary = format!("Edited {rel_path}");
            let _ = self.vault.db().record_mutation(
                &mut_id,
                case_id,
                rel_path,
                "editor-cm6",
                &summary,
                &prev,
                &format!("len-{}", content.len()),
            );
        }
        self.active_file_path = rel_path.to_string();
        self.vault.sync_file(&abs_path)?;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// Sets how far the built-in assistant may act without asking (`[agent] permission` in the
    /// primary root's `config.toml`; one setting for every project).
    pub fn set_agent_permission(&mut self, level: &str) -> Result<WorkbenchHudSnapshot> {
        Vault::write_agent_permission_to_root(&self.primary_root, level)?;
        self.agent_permission =
            Vault::read_agent_permission_from_root(&self.primary_root).to_string();
        self.revisions.config += 1;
        self.snapshot_state()
    }

    /// Sets what external agents may change over MCP (`[mcp] permission` in the primary root's
    /// `config.toml`; `ks mcp` reads the same file on every write).
    pub fn set_mcp_permission(&mut self, level: &str) -> Result<WorkbenchHudSnapshot> {
        Vault::write_mcp_permission_to_root(&self.primary_root, level)?;
        self.mcp_permission = Vault::read_mcp_permission_from_root(&self.primary_root).to_string();
        self.revisions.config += 1;
        self.revisions.tray += 1;
        self.snapshot_state()
    }

    /// The built-in assistant's tools, always against the active project and attributed to
    /// [`AGENT_CHANNEL`]: the `keystave-core` tools external agents call over MCP
    /// (`keystave_recall`, `keystave_overview`, `keystave_upsert`, `keystave_invalidate`) plus
    /// `keystave_read_document` and `keystave_edit_document` (exact-text replacement).
    ///
    /// Mainline Markdown is written only on `main`: on a what-if branch, upserts and document edits
    /// are refused (counterfactual steps go through `upsert_what_if_node`, SQLite only), and an
    /// invalidation stays inside the branch.
    pub fn agent_tool_call(&mut self, tool: &str, args: Value) -> Result<AgentToolOutcome> {
        let on_what_if = self.active_branch_id != "main" && !self.active_branch_id.is_empty();
        let is_write_tool = matches!(
            tool,
            "keystave_invalidate" | "keystave_upsert" | "keystave_edit_document"
        );
        let result = match tool {
            "keystave_recall" | "keystave_overview" => {
                dispatch_tool_call_with_channel(&mut self.vault, tool, args, AGENT_CHANNEL)?
            }
            "keystave_invalidate" => {
                let mut args = args;
                if let Some(obj) = args.as_object_mut() {
                    obj.insert(
                        "branch_id".to_string(),
                        Value::String(self.active_branch_id.clone()),
                    );
                }
                dispatch_tool_call_with_channel(&mut self.vault, tool, args, AGENT_CHANNEL)?
            }
            "keystave_upsert" => {
                let requested_branch = args
                    .get("branch_id")
                    .and_then(Value::as_str)
                    .unwrap_or("main");
                if on_what_if || (requested_branch != "main" && !requested_branch.is_empty()) {
                    bail!("keystave_upsert writes mainline Markdown; on a what-if branch use upsert_what_if_node");
                }
                dispatch_tool_call_with_channel(&mut self.vault, tool, args, AGENT_CHANNEL)?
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
            self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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
                "keystave_recall" | "keystave_overview" => {
                    dispatch_tool_call_with_channel(&mut self.vault, tool, args, AGENT_CHANNEL)?
                }
                "keystave_read_document" => self.agent_read_document(&args)?,
                other => bail!("unknown assistant tool: {other}"),
            };
            return Ok(serde_json::json!({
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
        serde_json::json!({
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
        validate_safe_rel_path(rel_path)?;
        let text = fs::read_to_string(self.vault.root().join(rel_path))
            .with_context(|| format!("{rel_path} does not exist"))?;
        let truncated = text.len() > AGENT_READ_LIMIT_BYTES;
        let mut end = text.len().min(AGENT_READ_LIMIT_BYTES);
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        Ok(serde_json::json!({
            "path": rel_path,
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
        validate_safe_rel_path(rel_path)?;
        if old_text.is_empty() {
            bail!("old_text is empty; quote the exact text to replace");
        }
        let abs_path = self.vault.root().join(rel_path);
        let previous =
            fs::read_to_string(&abs_path).with_context(|| format!("{rel_path} does not exist"))?;
        let matches = previous.matches(old_text).count();
        if matches == 0 {
            bail!("old_text was not found in {rel_path}; read the document and quote it exactly");
        }
        if matches > 1 && !replace_all {
            bail!("old_text matches {matches} places in {rel_path}; include more surrounding text or set replace_all");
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
        if let Err(err) = self.vault.sync_file(&abs_path) {
            fs::write(&abs_path, previous.as_bytes())?;
            let _ = self.vault.sync_file(&abs_path);
            bail!("the edited document no longer parses, so it was restored: {err:#}");
        }
        let case_id = Path::new(rel_path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("doc");
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let mutation_id = format!("mut-agent-{stamp:x}");
        let summary = format!("Assistant edited {rel_path}");
        self.vault.db().record_mutation(
            &mutation_id,
            case_id,
            rel_path,
            AGENT_CHANNEL,
            &summary,
            &previous,
            &format!("len-{}", updated.len()),
        )?;
        let clip = |text: &str| -> String { text.chars().take(AGENT_DIFF_PREVIEW_CHARS).collect() };
        Ok(serde_json::json!({
            "path": rel_path,
            "mutation_id": mutation_id,
            "replacements": if replace_all { matches } else { 1 },
            "old_text": clip(old_text),
            "new_text": clip(new_text),
        }))
    }

    /// IPC 10 (Obsidian Split IDE): Creates a new Case `.md` file in `cases/<case_id>.md`.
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
            self.vault.root(),
            &self.active_project_id,
            &self.active_project_id,
        );
        let active_mode = match active_summary.mode.as_str() {
            "universal_core" | "self_mastery" | "relationship_bond" | "kinship_chronicle"
            | "venture_decision" | "research_inquiry" | "knowledge_inquiry"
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
            "self_mastery" => ("Self-Mastery", "痛点", "初始行为痛点与触发场景记录"),
            "relationship_bond" => ("Trust-Network", "言行", "初始关键言行细节与相处记录"),
            "kinship_chronicle" => ("Kinship-Lineage", "口述", "初始长辈口述往事与史料记录"),
            "venture_decision" => ("Venture-Strategy", "局势", "初始市场局势与核心筹码记录"),
            "research_inquiry" => ("Deep-Probe", "线索", "初始一手调查线索与实证记录"),
            "knowledge_inquiry" => ("Inquiry-Stream", "摘录", "初始原典摘录或见闻记录"),
            "narrative_engine" => ("Main-Storyline", "设定", "初始时代背景与正史设定记录"),
            _ => ("Core-Track", "痛点", "初始关键痛点与经历记录"),
        };
        let today = local_today();
        let template = format!(
            "---\ncase_id: {slug}\ntitle: \"{title}\"\nmode: {active_mode}\ntrack: {track}\ntags: [draft]\nstatus: active\n---\n\n# {title}\n\n## 核心脉络\n- [{first_tag}] #f-001 @{today} {first_text}\n"
        );
        self.save_markdown_file(&rel_path, &template)
    }

    /// IPC 11: Switches the active Project in the workspace and reloads its multi-document Vault and SceneLayout.
    pub fn switch_project(&mut self, project_id: &str) -> Result<WorkbenchHudSnapshot> {
        let clean_id = sanitize_slug(project_id, "proj-2025-venture");
        let target_root = resolve_project_vault_root(&self.primary_root, &clean_id);

        let mut next_vault = if target_root.join(".keystave").exists() {
            Vault::open(&target_root)?
        } else {
            Vault::init(&target_root)?
        };
        let _ = next_vault.sync_all();
        let next_scene = next_vault.compute_layout(self.show_what_if_overlay, true)?;
        let default_file = list_markdown_files_in_vault(&next_vault)
            .first()
            .map(|f| f.rel_path.clone())
            .unwrap_or_else(|| "cases/initial-case.md".to_string());

        self.active_project_id = clean_id;
        self.vault = next_vault;
        self.current_scene = next_scene;
        self.active_branch_id = "main".to_string();
        self.active_file_path = default_file;
        self.view.set_scrubber_timestamp(None);
        self.view.set_highlighted_entity(None);
        let _ = write_workspace_mcp_tray_config(
            &self.primary_root,
            &self.mcp_project_scope,
            Some(&self.active_project_id),
            &self.tray_icon_status_mode,
            self.tray_menu_show_status,
        );
        self.bump_all_revisions();
        self.snapshot_state()
    }

    /// IPC 12: Creates a new multi-document Project with custom name, mode, and description, then activates it.
    pub fn create_project(
        &mut self,
        project_id: &str,
        name: &str,
        mode: &str,
        description: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        let slug = sanitize_slug(project_id, "new-project");
        // A new project has only the built-in modes until the user adds a file.
        let valid_mode = mode.trim();
        ModeSchema::require_builtin(valid_mode)?;
        let target_root = self
            .primary_root
            .join(".keystave")
            .join("projects")
            .join(&slug);

        // A new project gets its own mode-matched starter below, not the workspace tutorial.
        let mut vault = if target_root.join(".keystave").exists() {
            Vault::open(&target_root)?
        } else {
            Vault::init_bare(&target_root)?
        };

        write_project_meta_json(&target_root, &slug, name, valid_mode, description)?;

        // Seed a mode-matched initial Case if no custom case exists
        let starter_case = target_root.join("cases").join("01-kickoff.md");
        if !starter_case.exists() {
            // Dated the day the project is created (PIT-35), not a fixed calendar day.
            let today = local_today();
            let md = match valid_mode {
                "universal_core" => format!(
                    "---\ncase_id: 01-kickoff\ntitle: \"{name} · 万象事件脉络\"\nmode: {valid_mode}\ntrack: Universal-Life\ntags: [universal, life]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 万象事件脉络\n\n## 核心事件与因果复盘\n- [记录] #f-101 @{today} @自己 记录真实发生的客观事件、见闻或关键节点\n- [剖析] #n-102 @{today} @自己 归因剖析：梳理事件背后的深层原因与脉络连接\n  <- causes: #f-101\n- [定夺] #d-103 @{today} @自己 关键定夺：明确下一步行动方向并沉淀个人经验准则\n  <- causes: #n-102\n"
                ),
                "adr_architect" => format!(
                    "---\ncase_id: 01-kickoff\ntitle: \"{name} · 架构选型与排障复盘\"\nmode: {valid_mode}\ntrack: System-Architecture\ntags: [architecture, rca]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 架构选型与排障复盘\n\n## 现象指标与架构决议\n- [现象] #f-101 @{today} @核心服务 记录压测基线指标、线上异常现象或架构演进背景\n- [根因] #n-102 @{today} @核心服务 根因推演：定位系统瓶颈机制与关键技术约束\n  <- causes: #f-101\n- [决议] #d-103 @{today} @核心服务 架构决议：敲定技术改造方案并明确架构红线\n  <- causes: #n-102\n"
                ),
                "relationship_bond" => format!(
                    "---\ncase_id: 01-kickoff\ntitle: \"{name} · 观人于微与关系经营\"\nmode: {valid_mode}\ntrack: Trust-Network\ntags: [relationship, trust]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 观人于微与关系经营\n\n## 言行细节与交往分寸\n- [言行] #f-101 @{today} @关键人物 记录对方在具体事项中的言行表现与履约细节\n- [底色] #n-102 @{today} @关键人物 品性底色：从言行细节洞察其真实诉求与性格边界\n  <- causes: #f-101\n- [分寸] #d-103 @{today} @关键人物 交往分寸：明确双方后续合作的信任边界与默契准则\n  <- causes: #n-102\n"
                ),
                "kinship_chronicle" => format!(
                    "---\ncase_id: 01-kickoff\ntitle: \"{name} · 家族口述与岁月立传\"\nmode: {valid_mode}\ntrack: Kinship-Lineage\ntags: [family, heritage]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 家族口述与岁月立传\n\n## 长辈口述与世系考证\n- [口述] #f-101 @{today} @长辈 记录长辈亲口讲述的家族旧事与老物件史料\n- [渊源] #n-102 @{today} @长辈 世系渊源：梳理家族迁徙脉络与人物关系来龙去脉\n  <- causes: #f-101\n- [考证] #d-103 @{today} @长辈 史实考证：交叉印证后确认家族关键历史转折点\n  <- causes: #n-102\n"
                ),
                "venture_decision" => format!(
                    "---\ncase_id: 01-kickoff\ntitle: \"{name} · 筹划博弈与操盘推演\"\nmode: {valid_mode}\ntrack: Venture-Strategy\ntags: [venture, strategy]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 筹划博弈与操盘推演\n\n## 局势筹码与下注拍板\n- [局势] #f-101 @{today} @核心项目 盘点当前市场客观信号、对手方动态与自身筹码\n- [推演] #n-102 @{today} @核心项目 博弈推演：测算潜在赔率胜率与各方核心利益诉求\n  <- causes: #f-101\n- [拍板] #d-103 @{today} @核心项目 关键拍板：敲定资源投入上限与明确止损红线\n  <- causes: #n-102\n"
                ),
                "research_inquiry" => format!(
                    "---\ncase_id: 01-kickoff\ntitle: \"{name} · 抽丝剥茧与深度求真\"\nmode: {valid_mode}\ntrack: Deep-Probe\ntags: [investigation, truth]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 抽丝剥茧与深度求真\n\n## 一手线索与交叉验证\n- [线索] #f-101 @{today} @核心主体 汇总一手访谈、实测数据与客观反常现象\n- [推论] #n-102 @{today} @核心主体 因果推论：顺着一手线索推导背后的真实运行机制\n  <- causes: #f-101\n- [定论] #d-103 @{today} @核心主体 核实定论：排除伪命题干扰后得出经得起检验的结论\n  <- causes: #n-102\n"
                ),
                "knowledge_inquiry" => format!(
                    "---\ncase_id: 01-kickoff\ntitle: \"{name} · 阅读与思辨札记\"\nmode: {valid_mode}\ntrack: Inquiry-Stream\ntags: [reading, philosophy]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 阅读与思辨札记\n\n## 原典摘录与认知迭代\n- [摘录] #f-101 @{today} @核心命题 记录触动思考的原典段落或现实见闻\n- [思辨] #n-102 @{today} @核心命题 跨书联结：将书中洞见与过往经验对照印证\n  <- causes: #f-101\n- [新解] #d-103 @{today} @核心命题 认知更新：修正旧有偏见并沉淀阶段性定论\n  <- causes: #n-102\n"
                ),
                "narrative_engine" => format!(
                    "---\ncase_id: 01-kickoff\ntitle: \"{name} · 序章与命运脉络\"\nmode: {valid_mode}\ntrack: Main-Storyline\ntags: [story, worldbuilding]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 序章与命运脉络\n\n## 时代背景与暗线铺陈\n- [设定] #f-101 @{today} @主角 确立故事开篇的时代背景与核心人物处境\n- [伏笔] #n-102 @{today} @主角 埋下影响后续命运走向的关键悬念与暗线\n  <- causes: #f-101\n- [名场面] #d-103 @{today} @主角 第一幕高潮：主角做出无法回头的宿命抉择\n  <- causes: #n-102\n"
                ),
                _ => format!(
                    "---\ncase_id: 01-kickoff\ntitle: \"{name} · 知行破局与心智重塑\"\nmode: {valid_mode}\ntrack: Self-Mastery\ntags: [mastery, growth]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name} · 知行破局与心智重塑\n\n## 痛点盲区与破局验证\n- [痛点] #f-101 @{today} @核心习惯 捕捉反复出现的行为卡点或情绪失控触发场景\n- [盲区] #n-102 @{today} @核心习惯 认知盲区：剖析逃避行为背后的底层恐惧与惯性假设\n  <- causes: #f-101\n- [验证] #d-103 @{today} @核心习惯 最小验证：执行微习惯破局实验并记录真实正反馈\n  <- causes: #n-102\n"
                ),
            };
            fs::write(&starter_case, md.as_bytes())?;
            let _ = vault.sync_file(&starter_case);
        }

        self.switch_project(&slug)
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
        let abs_path = self.vault.root().join(rel_path);
        let previous_md = fs::read_to_string(&abs_path).unwrap_or_else(|_| {
            "---\nprinciples_set: \"core-principles\"\nmode: \"decision_os\"\n---\n\n# 核心经验与决策原则库\n".to_string()
        });

        let existing_prin_count = self
            .current_scene
            .nodes
            .iter()
            .filter(|n| n.node_type == "principle" || n.layer >= 5)
            .count();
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
            self.first_case_id().into_iter().collect()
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
        let _ = self.vault.db().record_mutation(
            &mutation_id,
            "principles",
            rel_path,
            "agent-assistant",
            &summary,
            &previous_md,
            &after_hash,
        );

        let _ = self.vault.sync_file(&abs_path);
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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

        let _ = self.vault.branch_what_if(&BranchWhatIfRequest {
            branch_id: branch_id.clone(),
            parent_branch_id: "main".to_string(),
            pivot_node_id: pivot.clone().unwrap_or_default(),
            case_id: target_case,
            title: title.to_string(),
            hypothesis: hypothesis.to_string(),
            nodes: vec![
                UpsertNodeInput {
                    id: note_id.clone(),
                    node_type: "note".to_string(),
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
                    node_type: "decision".to_string(),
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

        self.active_branch_id = branch_id;
        self.show_what_if_overlay = true;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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

        let upsert = self.vault.promote_what_if_branch(
            &normalized_branch,
            &target_case,
            "what-if:promote",
        )?;
        self.active_file_path = upsert.file_path;
        self.active_branch_id = "main".to_string();
        self.show_what_if_overlay = true;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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
        self.vault.discard_what_if_branch(&normalized_branch)?;
        if self.active_branch_id == normalized_branch {
            self.active_branch_id = "main".to_string();
        }
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 14D: Appends or edits an individual counterfactual deduction node inside a `what-if/<slug>` sandbox branch
    /// without touching mainline `.md` files, supporting positive (`causes`, `supports`, `depends_on`) and negative
    /// (`falsifies`, `supersedes`) causal relations.
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_what_if_node(
        &mut self,
        branch_id: &str,
        case_id: Option<String>,
        node_id: Option<String>,
        node_type: &str,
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
                let existing_ids: std::collections::HashSet<String> = self
                    .current_scene
                    .nodes
                    .iter()
                    .filter(|n| n.branch_id == normalized_branch || n.branch_id == "main")
                    .map(|n| n.node_id.trim_start_matches('#').to_string())
                    .collect();
                let prefix = match node_type.trim() {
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
            node_type: if node_type.trim().is_empty() {
                "note".to_string()
            } else {
                node_type.trim().to_string()
            },
            event_time: Some(ts),
            entities: vec![],
            is_folded: Some(false),
            // keystave-core records a new step today and keeps a rewritten step's first date.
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

        let _ = self
            .vault
            .upsert_what_if_node(&normalized_branch, case_id.as_deref(), input)?;
        self.active_branch_id = normalized_branch;
        self.show_what_if_overlay = true;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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
        let _ = self
            .vault
            .delete_what_if_node(&normalized_branch, node_id)?;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 16: Creates or updates a free-form Source / Raw Notes manuscript (`sources/<slug>.md`)
    /// for long-term user free-writing or Agent discussion archiving.
    pub fn create_source_file(
        &mut self,
        source_id: &str,
        title: &str,
        content: Option<String>,
        linked_case_id: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        let slug = sanitize_slug(source_id, "source-note");
        let rel_path = format!("sources/{slug}.md");
        // Link the note to a case only when one exists; a vault without cases links none.
        let linked_case = linked_case_id
            .filter(|c| !c.trim().is_empty())
            .or_else(|| self.open_case_id())
            .or_else(|| self.first_case_id());

        let body = content.filter(|c| !c.trim().is_empty()).unwrap_or_else(|| {
            let link_line = linked_case
                .map(|case| format!("> 关联卷宗：`cases/{case}.md`\n"))
                .unwrap_or_default();
            let today = local_today();
            format!(
                "# {title}\n\n> 类型：自由随写 / 原始事实来源（未提炼手稿）\n{link_line}\n## 原始记录与随笔\n- {today} 在此自由记录会议原话、调研摘录、脑暴草稿或 Agent 讨论纪要。\n- 核心事实与结论可通过来源顶栏的「提炼为节点」萃取为结构化卷宗节点，并自动挂载 `@source` 溯源锚点。\n"
            )
        });

        self.save_markdown_file(&rel_path, &body)
    }

    /// IPC 17: Distills raw prose or excerpts from a `sources/*.md` manuscript into structured
    /// `[fact]` / `[note]` / `[decision]` nodes in `cases/<case_id>.md` with an automatic `- @source:` link.
    pub fn extract_from_source_to_case(
        &mut self,
        source_path: Option<String>,
        case_id: Option<String>,
        raw_excerpt: Option<String>,
        line_range: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        let resolved_source_path =
            source_path
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| {
                    if self.active_file_path.starts_with("sources/") {
                        self.active_file_path.clone()
                    } else {
                        list_markdown_files_in_vault(&self.vault)
                            .into_iter()
                            .find(|f| f.kind == "source")
                            .map(|f| f.rel_path)
                            .unwrap_or_else(|| "sources/2026-06-17-w-meeting.md".to_string())
                    }
                });

        let clean_source_path = if resolved_source_path.starts_with("sources/") {
            resolved_source_path
        } else {
            format!(
                "sources/{}.md",
                resolved_source_path
                    .trim_start_matches("sources/")
                    .trim_end_matches(".md")
            )
        };

        let abs_source = self.vault.root().join(&clean_source_path);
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

        let upsert = self.vault.extract_source_into_case(
            &target_case,
            Some("从来源手稿提炼 (Distilled from Sources)".to_string()),
            &excerpt_text,
            &citation,
            &local_today(),
            "source-distiller",
        )?;

        self.active_file_path = upsert.file_path;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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
    /// workbench. `paths` come from `keystave_core::VaultWatcher`; when one is a document of the
    /// active project, re-indexes the project (`Vault::sync_all`, which also forgets deleted
    /// documents), recomputes the scene, and moves off an open document that was deleted. Other
    /// projects sync when they are switched to, and `sources/` notes are read from disk by every
    /// snapshot. Returns whether the index changed; the HUD's 2 s snapshot poll shows it.
    pub fn sync_external_changes(&mut self, paths: &[PathBuf]) -> Result<bool> {
        let root = self.vault.root().to_path_buf();
        let indexed_dirs = ["cases", "principles"];
        let mut touches_active_sources = false;
        let touches_active_index = paths.iter().any(|path| {
            // The file may be gone; resolve its folder, which still exists for a deletion.
            let resolved = path
                .parent()
                .and_then(|dir| fs::canonicalize(dir).ok())
                .zip(path.file_name())
                .map(|(dir, name)| dir.join(name))
                .unwrap_or_else(|| path.clone());
            let first = resolved
                .strip_prefix(&root)
                .ok()
                .and_then(|rel| rel.components().next())
                .and_then(|first| first.as_os_str().to_str());
            if first == Some("sources") {
                touches_active_sources = true;
            }
            first.is_some_and(|f| indexed_dirs.contains(&f))
        });
        if touches_active_sources {
            self.revisions.files += 1;
        }
        if !touches_active_index {
            return Ok(false);
        }

        let (cases, principles) = self.vault.sync_all()?;
        if cases + principles == 0 {
            return Ok(false);
        }
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
        if !root.join(&self.active_file_path).exists() {
            self.active_file_path = list_markdown_files_in_vault(&self.vault)
                .first()
                .map(|f| f.rel_path.clone())
                .unwrap_or_else(|| format!("cases/{INBOX_CASE_ID}.md"));
        }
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

        self.vault.sync_file(rel_path)?;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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
        let is_primary = self.vault.root() == self.primary_root;
        let existing = if scope == "project" && !is_primary {
            self.vault.config().router.clone()
        } else {
            Vault::read_router_config_from_root(&self.primary_root)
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
        let mut global_config = Vault::read_router_config_from_root(&self.primary_root);
        global_config.override_global = false;
        global_config.models = global_config.normalized_models();

        let is_primary = self.vault.root() == self.primary_root;
        let mut project_config = if is_primary {
            let mut cfg = global_config.clone();
            cfg.override_global = false;
            cfg
        } else {
            self.vault.config().router.clone()
        };
        project_config.models = project_config.normalized_models();

        let project_override_enabled = !is_primary && project_config.override_global;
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

    /// IPC 18: Updates Global App-Level BYOK `[router]` config or optional Per-Project Override in `.keystave/config.toml`.
    /// `api_key: None` keeps the stored key when provider and base URL are unchanged (see `retained_api_key`).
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
        let is_primary = self.vault.root() == self.primary_root;

        if scope == "project" && !is_primary {
            let clean_key = retained_api_key(
                &self.vault.config().router,
                &clean_provider,
                &clean_url,
                api_key,
            );
            let proj_router = RouterSection {
                enabled,
                provider: clean_provider,
                model: clean_model,
                models: clean_models,
                base_url: clean_url,
                api_key: clean_key,
                api_key_env: String::new(),
                override_global,
            };
            self.vault.set_router_config(proj_router)?;
        } else {
            let clean_key = retained_api_key(
                &Vault::read_router_config_from_root(&self.primary_root),
                &clean_provider,
                &clean_url,
                api_key,
            );
            let global_router = RouterSection {
                enabled,
                provider: clean_provider,
                model: clean_model,
                models: clean_models,
                base_url: clean_url,
                api_key: clean_key,
                api_key_env: String::new(),
                override_global: false,
            };
            Vault::write_router_config_to_root(
                &self.primary_root,
                &self.vault.config().vault,
                &global_router,
            )?;
            if is_primary || !self.vault.config().router.override_global {
                let mut synced = global_router;
                synced.override_global = false;
                let _ = self.vault.set_router_config(synced);
            }
        }

        self.revisions.config += 1;
        self.snapshot_state()
    }

    pub fn resolve_system_tray_snapshot(&self) -> SystemTrayStatusSnapshot {
        let canon_primary =
            fs::canonicalize(&self.primary_root).unwrap_or_else(|_| self.primary_root.clone());
        let vault_path_str = canon_primary.to_string_lossy().to_string();
        let is_headless = self.runtime_mode == AppRuntimeMode::HeadlessMcp;
        let rules_project = if self.mcp_project_scope == "all" {
            &self.active_project_id
        } else {
            &self.mcp_project_scope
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
            mcp_vault_path: vault_path_str.clone(),
            builtin_mcp_stdio_cmd: format!(
                "keystave-desktop-tauri --mcp --vault \"{vault_path_str}\""
            ),
            builtin_mcp_http_endpoint: format!("http://127.0.0.1:{}/api/mcp", self.http_port),
            mcp_call_count: self.mcp_call_count,
            last_mcp_tool: self.last_mcp_tool.clone(),
            last_mcp_agent: self.last_mcp_agent.clone(),
            mcp_agent_rules: render_agent_rules(rules_project, RulesFormat::Markdown),
        }
    }

    /// IPC 19: Switches the Desktop Application between Full Workbench (`"workbench"`) and
    /// Lightweight Background Mode (`"headless_mcp"`, releasing Desktop Window & WebView while keeping System Tray & MCP active).
    pub fn set_app_runtime_mode(&mut self, mode: &str) -> Result<WorkbenchHudSnapshot> {
        let next_mode = AppRuntimeMode::from_input(mode);
        let was_headless = self.runtime_mode == AppRuntimeMode::HeadlessMcp;
        self.runtime_mode = next_mode;
        self.revisions.tray += 1;
        if was_headless && next_mode == AppRuntimeMode::Workbench {
            let _ = self.vault.sync_all();
            self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
            self.revisions.scene += 1;
            self.revisions.files += 1;
            self.revisions.mutations += 1;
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

    /// IPC 19E: Switches the active project's epistemic domain mode to a built-in
    /// (`keystave_core::BUILTIN_MODE_IDS`) or a custom `.keystave/modes/<id>.yml`; any other id is
    /// refused rather than stored as a different mode.
    pub fn set_active_project_mode(&mut self, mode: &str) -> Result<WorkbenchHudSnapshot> {
        let valid_mode = mode.trim();
        ModeSchema::require_known(self.vault.root(), valid_mode)?;
        let meta = read_project_summary(
            self.vault.root(),
            &self.active_project_id,
            &self.active_project_id,
        );
        let _ = write_project_meta_json(
            self.vault.root(),
            &self.active_project_id,
            &meta.name,
            valid_mode,
            &meta.description,
        );
        self.revisions.config += 1;
        self.revisions.files += 1;
        self.snapshot_state()
    }

    /// IPC 19F: Rebuilds the active project's SQLite index from `.md` files (`ks rebuild` equivalent) from the System Tray.
    pub fn rebuild_active_vault_index(&mut self) -> Result<WorkbenchHudSnapshot> {
        let _ = self.vault.rebuild();
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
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
        let _ = write_workspace_mcp_tray_config(
            &self.primary_root,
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
        let _ = write_workspace_mcp_tray_config(
            &self.primary_root,
            &self.mcp_project_scope,
            Some(&self.active_project_id),
            &self.tray_icon_status_mode,
            self.tray_menu_show_status,
        );
        self.revisions.tray += 1;
        self.revisions.config += 1;
        self.snapshot_state()
    }

    /// IPC 20: Dispatches a built-in Headless MCP JSON-RPC 2.0 request (`initialize`, `ping`, `tools/list`, `tools/call`)
    /// directly against the active or Agent-selected project's Vault while updating System Tray telemetry and scene layout.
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

        let _ = write_workspace_mcp_tray_config(
            &self.primary_root,
            &self.mcp_project_scope,
            Some(&self.active_project_id),
            &self.tray_icon_status_mode,
            self.tray_menu_show_status,
        );

        // One permission for every project (primary root).
        let opts = McpCallOptions {
            channel: &channel,
            permission: McpPermission::parse(&self.mcp_permission)
                .unwrap_or(McpPermission::AllowWrites),
        };
        let resp = handle_rpc_value_with_options(&mut self.vault, &rpc_payload, &opts);

        let vault_pid = resolve_vault_project_id(&self.primary_root, self.vault.root());
        if vault_pid != self.active_project_id {
            self.active_project_id = vault_pid;
            self.active_branch_id = "main".to_string();
            self.active_file_path = list_markdown_files_in_vault(&self.vault)
                .first()
                .map(|f| f.rel_path.clone())
                .unwrap_or_else(|| "cases/initial-case.md".to_string());
            self.view.set_scrubber_timestamp(None);
            self.view.set_highlighted_entity(None);
            self.bump_all_revisions();
        }

        let is_write_mcp_tool = method == "tools/call"
            && !matches!(tool_label.as_str(), "keystave_recall" | "keystave_overview");

        self.mcp_call_count += 1;
        self.last_mcp_tool = Some(tool_label);
        self.last_mcp_agent = Some(channel);
        self.revisions.tray += 1;
        if is_write_mcp_tool {
            self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
            self.revisions.scene += 1;
            self.revisions.files += 1;
            self.revisions.mutations += 1;
        }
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
        let (_, persisted_active_pid, _, _) = read_workspace_mcp_tray_config(&self.primary_root);
        if let Some(ext_pid) = persisted_active_pid {
            if ext_pid != self.active_project_id {
                let ext_root = resolve_project_vault_root(&self.primary_root, &ext_pid);
                if ext_root.join(".keystave").exists() {
                    if let Ok(mut next_vault) = Vault::open(&ext_root) {
                        let _ = next_vault.sync_all();
                        if let Ok(next_scene) =
                            next_vault.compute_layout(self.show_what_if_overlay, true)
                        {
                            self.active_project_id = ext_pid;
                            self.active_file_path = list_markdown_files_in_vault(&next_vault)
                                .first()
                                .map(|f| f.rel_path.clone())
                                .unwrap_or_else(|| "cases/initial-case.md".to_string());
                            self.vault = next_vault;
                            self.current_scene = next_scene;
                            self.active_branch_id = "main".to_string();
                            self.view.set_scrubber_timestamp(None);
                            self.view.set_highlighted_entity(None);
                            self.last_safety_sync = Instant::now();
                            self.bump_all_revisions();
                        }
                    }
                }
            }
        }
        // Low-frequency 30s safety sync (external edits arrive via VaultWatcher; poll path never runs sync_all every 2s).
        if self.last_safety_sync.elapsed() >= SAFETY_SYNC_INTERVAL {
            self.last_safety_sync = Instant::now();
            if let Ok((c_changed, p_changed)) = self.vault.sync_all() {
                if c_changed > 0 || p_changed > 0 {
                    self.current_scene =
                        self.vault.compute_layout(self.show_what_if_overlay, true)?;
                    self.revisions.scene += 1;
                    self.revisions.files += 1;
                    self.revisions.mutations += 1;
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
        let vault_files = list_markdown_files_in_vault(&self.vault);
        if !vault_files
            .iter()
            .any(|f| f.rel_path == self.active_file_path)
        {
            if let Some(first) = vault_files.first() {
                self.active_file_path = first.rel_path.clone();
            }
        }
        let active_abs = self.vault.root().join(&self.active_file_path);
        let active_file_content = fs::read_to_string(&active_abs).unwrap_or_default();

        let overview = self.vault.overview()?;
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
        let projects = list_workspace_projects(&self.primary_root);
        let byok = self.resolve_byok_snapshot();
        let system_tray = self.resolve_system_tray_snapshot();

        Ok(WorkbenchHudSnapshot {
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
            overview,
            entity_names,
            latest_frame,
            scene: self.current_scene.clone(),
            byok,
            system_tray,
            canvas_theme_catalog: self.canvas_themes.clone(),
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
    let ks_dir = project_root.join(".keystave");
    fs::create_dir_all(&ks_dir)?;
    let meta = serde_json::json!({
        "project_id": project_id,
        "name": name,
        "mode": mode,
        "description": description,
    });
    fs::write(
        ks_dir.join("project.json"),
        serde_json::to_string_pretty(&meta)?,
    )?;
    Ok(())
}

fn validate_safe_rel_path(rel_path: &str) -> Result<()> {
    if rel_path.contains("..")
        || (!rel_path.starts_with("cases/")
            && !rel_path.starts_with("principles/")
            && !rel_path.starts_with("sources/"))
        || !rel_path.ends_with(".md")
    {
        bail!("Invalid vault markdown path: {rel_path}");
    }
    Ok(())
}

fn list_markdown_files_in_vault(vault: &Vault) -> Vec<VaultFileEntry> {
    let mut entries = Vec::new();
    let root = vault.root();

    for (folder, kind) in [
        ("cases", "case"),
        ("sources", "source"),
        ("principles", "principle"),
    ] {
        let dir = root.join(folder);
        if let Ok(read_dir) = fs::read_dir(&dir) {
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
                let rel_path = format!("{folder}/{stem}.md");
                let raw = fs::read_to_string(&p).unwrap_or_default();
                let title = extract_title_from_md(&raw).unwrap_or_else(|| stem.clone());
                entries.push(VaultFileEntry {
                    rel_path,
                    id: stem,
                    title,
                    kind: kind.to_string(),
                });
            }
        }
    }
    entries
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
}
