use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{bail, Result};
use keystave_core::{
    effective_ks_home_for_vault, list_projects_in_home, projects::resolve_registered_project,
    read_mcp_tray_config_in_home, write_mcp_tray_config_in_home, CanvasThemeCatalog, SceneLayout,
    Vault, DEFAULT_CANVAS_THEME_ID,
};
use serde_json::{json, Value};

use crate::scene_view::{FrameTelemetry, SceneView};
use crate::theme::VisualTheme;

mod agent_mcp;
mod documents;
mod helpers;
mod modes;
mod projects;
mod settings_tray;
mod source_passage;
mod types;
mod viewport;
mod what_if;

#[cfg(test)]
mod tests;

pub use helpers::write_project_meta_json;
pub use types::*;
pub use what_if::WhatIfStepExtras;

use helpers::{
    combined_themes_signature, default_active_file, empty_overview_response, empty_scene_layout,
    list_markdown_files_and_dirs_in_vault,
};

const SAFETY_SYNC_INTERVAL: std::time::Duration = std::time::Duration::from_secs(30);

#[derive(Clone, Copy, PartialEq, Eq)]
enum ProjectPause {
    ConfigUnreadable,
    DirectoryUnavailable,
}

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
    project_pause: Option<ProjectPause>,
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
        let _ = Vault::migrate_legacy_secrets_in_ks_dir(&home_dir);
        let active_project_id = if let Some(ref vault) = initial_vault {
            keystave_core::projects::reopen::mount(&home_dir, vault.root())?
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
            project_pause: None,
        })
    }

    pub fn active_project_root(&self) -> Option<&Path> {
        self.vault.as_ref().map(Vault::root)
    }

    pub fn project_sync_paused(&self) -> bool {
        self.project_pause.is_some()
    }

    fn set_project_pause(&mut self, pause: Option<ProjectPause>) {
        if self.project_pause == pause {
            return;
        }
        self.project_pause = pause;
        self.revisions.config += 1;
        if pause.is_none() {
            // Skipped watcher batches can include ordinary notes without a
            // graph revision. Re-read both the inventory and the graph.
            self.revisions.files += 1;
            self.last_safety_sync = Instant::now() - SAFETY_SYNC_INTERVAL;
        }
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
        if self.project_pause == Some(ProjectPause::DirectoryUnavailable) {
            bail!("The project directory changed. Reopen the project.");
        }
        if self.project_pause == Some(ProjectPause::ConfigUnreadable) {
            bail!("Unable to read the project configuration. Check config.toml before editing.");
        }
        if self
            .vault
            .as_ref()
            .is_some_and(Vault::is_read_only_newer_format)
        {
            bail!("Project was written by a newer version of Keystave and is opened read-only; upgrade Keystave to modify it.");
        }
        Ok(())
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

    /// A newer on-disk index may no longer expose the revision table we know.
    /// Build the replacement before publishing it, even when the new in-memory
    /// generation happens to equal the old disk generation.
    pub fn refresh_project_format(&mut self) -> Result<()> {
        let Some(vault) = &self.vault else {
            self.project_pause = None;
            return Ok(());
        };
        // A moved project may leave an open graph handle while the same
        // path points to someone else's files. Keep the picker available.
        if !keystave_core::projects::project_identity_matches(vault.root(), &self.active_project_id)
        {
            self.set_project_pause(Some(ProjectPause::DirectoryUnavailable));
            return Ok(());
        }
        let status = vault.live_project_format()?;
        let Some(mut projection) = status.projection else {
            self.set_project_pause(
                status
                    .config_unreadable
                    .then_some(ProjectPause::ConfigUnreadable),
            );
            return Ok(());
        };
        if !keystave_core::projects::project_identity_matches(
            projection.root(),
            &self.active_project_id,
        ) {
            bail!("The project directory changed. Reopen the project.");
        }
        let scene = projection.compute_layout(self.show_what_if_overlay, false)?;
        if self.active_branch_id != "main"
            && !projection
                .db()
                .what_if_branch_ids()?
                .contains(&self.active_branch_id)
        {
            self.active_branch_id = "main".into();
        }
        self.current_scene = scene;
        self.vault = Some(projection);
        self.project_pause = None;
        self.last_safety_sync = Instant::now();
        self.bump_all_revisions();
        Ok(())
    }

    /// The other writer may already have synced Markdown to the shared database.
    /// Compare the committed generation with the version actually used for this scene.
    fn refresh_project_projection(&mut self) -> Result<bool> {
        if self.project_sync_paused() {
            return Ok(false);
        }
        let Some(vault) = self.vault.as_mut() else {
            return Ok(false);
        };
        let seen = self.current_scene.project_revision;
        let current = vault.db().project_revision()?;
        if current == seen {
            return Ok(false);
        }
        let graph_changed = current.graph != seen.graph || current.mode_hash != seen.mode_hash;
        if graph_changed {
            let next = vault.compute_layout(self.show_what_if_overlay, true)?;
            if self.active_branch_id != "main"
                && !vault
                    .db()
                    .what_if_branch_ids()?
                    .contains(&self.active_branch_id)
            {
                self.active_branch_id = "main".to_string();
            }
            self.current_scene = next;
            self.revisions.scene += 1;
        } else {
            // A source edit can relocate citations without changing layout.
            let mut moved = vault.db().moved_citations(seen.generation)?;
            if !moved.is_empty() {
                for n in &mut self.current_scene.nodes {
                    if n.branch_id == "main" {
                        if let Some(refs) = moved.remove(&n.node_id) {
                            n.sources = refs;
                            if moved.is_empty() {
                                break;
                            }
                        }
                    }
                }
                self.revisions.scene += 1;
            }
            self.current_scene.project_revision = current;
        }
        if self.current_scene.project_revision.mode_hash != seen.mode_hash {
            self.revisions.config += 1;
        }
        if self.current_scene.project_revision.files != seen.files {
            if Vault::resolve_rel_path_in_root(vault.root(), &self.active_file_path)
                .map(|path| !path.exists())
                .unwrap_or(true)
            {
                self.active_file_path = default_active_file(vault);
            }
            self.revisions.files += 1;
        }
        self.revisions.mutations += 1;
        Ok(graph_changed)
    }

    fn sync_external_project_and_safety(&mut self) -> Result<()> {
        self.refresh_canvas_themes();
        let (_, persisted_active_pid, _, _) = read_mcp_tray_config_in_home(&self.home_dir);
        if let Some(ext_pid) = persisted_active_pid {
            if !ext_pid.is_empty() && ext_pid != self.active_project_id {
                if let Some(ext_root) = resolve_registered_project(&self.home_dir, &ext_pid) {
                    if let Ok(mut next_vault) = Vault::open(&ext_root) {
                        next_vault.sync_all()?;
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
        self.refresh_project_format()?;
        if self.project_sync_paused() {
            return Ok(());
        }
        // Polling normally reads one revision row. The infrequent filesystem scan
        // catches edits by non-Keystave tools when notification delivery was lost.
        if self.last_safety_sync.elapsed() >= SAFETY_SYNC_INTERVAL {
            self.last_safety_sync = Instant::now();
            if let Some(vault) = self.vault.as_mut() {
                vault.sync_all()?;
            }
        }
        self.refresh_project_projection()?;
        Ok(())
    }

    /// Lightweight O(1) poll endpoint returning monotonic domain revisions without serializing the scene.
    pub fn snapshot_revisions(&mut self) -> Result<WorkbenchRevisions> {
        self.sync_external_project_and_safety()?;
        Ok(self.revisions)
    }

    pub fn snapshot_state(&mut self) -> Result<WorkbenchHudSnapshot> {
        self.sync_external_project_and_safety()?;
        self.build_hud_snapshot(false, false)
    }

    /// Returns a JSON snapshot that omits unchanged `scene` (`scene_omitted: true`) and/or
    /// unchanged `vault_files` / `source_dirs` / `active_file_content` (`files_omitted: true`)
    /// when `known_revisions` already matches those domains.
    pub fn snapshot_state_delta(
        &mut self,
        known_revisions: Option<WorkbenchRevisions>,
    ) -> Result<Value> {
        self.sync_external_project_and_safety()?;
        let omit_scene = self.vault.is_some()
            && known_revisions.is_some_and(|k| k.scene == self.revisions.scene);
        let omit_files = self.vault.is_some()
            && known_revisions.is_some_and(|k| k.files == self.revisions.files);
        let snap = self.build_hud_snapshot(omit_scene, omit_files)?;
        let mut val = serde_json::to_value(&snap)?;
        if (omit_scene || omit_files) && val.is_object() {
            if let Some(obj) = val.as_object_mut() {
                if omit_scene {
                    obj.remove("scene");
                    obj.insert("scene_omitted".to_string(), Value::Bool(true));
                }
                if omit_files {
                    obj.remove("vault_files");
                    obj.remove("source_dirs");
                    obj.remove("active_file_content");
                    obj.insert("files_omitted".to_string(), Value::Bool(true));
                }
            }
        }
        Ok(val)
    }

    fn build_hud_snapshot(
        &mut self,
        omit_scene: bool,
        omit_files: bool,
    ) -> Result<WorkbenchHudSnapshot> {
        let (
            has_active_project,
            active_project_root,
            vault_files,
            source_dirs,
            active_file_content,
            overview,
            projects,
        ) = if self.project_pause == Some(ProjectPause::DirectoryUnavailable) {
            // Keep the original binding and open path for editor drafts, but
            // never load a replacement directory's contents into this view.
            (
                true,
                self.require_vault()?.root().to_string_lossy().into_owned(),
                Vec::new(),
                Vec::new(),
                String::new(),
                empty_overview_response(),
                list_projects_in_home(&self.home_dir, None),
            )
        } else if let Some(ref vault) = self.vault {
            let root = vault.root().to_path_buf();
            let root_str = fs::canonicalize(&root)
                .unwrap_or_else(|_| root.clone())
                .to_string_lossy()
                .into_owned();
            let (files, dirs, content) = if omit_files {
                (Vec::new(), Vec::new(), String::new())
            } else {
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
                (files, dirs, content)
            };
            let (ov, projects) = vault.overview_with_projects(&self.home_dir)?;
            (true, root_str, files, dirs, content, ov, projects)
        } else {
            self.active_file_path.clear();
            (
                false,
                String::new(),
                Vec::new(),
                Vec::new(),
                String::new(),
                empty_overview_response(),
                list_projects_in_home(&self.home_dir, None),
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
            scene: if omit_scene {
                empty_scene_layout()
            } else {
                self.current_scene.clone()
            },
            byok,
            system_tray,
            canvas_theme_catalog: self.canvas_themes.clone(),
            active_mode_schema,
            read_only_newer_format: read_only_newer_format || self.project_sync_paused(),
            project_config_unreadable: self.project_pause == Some(ProjectPause::ConfigUnreadable),
            agent_permission: self.agent_permission.clone(),
            mcp_permission: self.mcp_permission.clone(),
            revisions: self.revisions,
        })
    }
}
