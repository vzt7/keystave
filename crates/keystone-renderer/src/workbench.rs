use std::collections::HashSet;
use std::path::Path;
use std::time::Instant;

use anyhow::Result;
use keystone_core::{
    OverviewResponse, SceneLayout, UndoResponse, UpsertCaseResponse, Vault, ViewportDimension,
};
use serde::{Deserialize, Serialize};

use crate::renderer::{FrameRenderTelemetry, KeystoneWgpuRenderer};
use crate::theme::VisualTheme;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeSwitchTelemetry {
    pub theme_id: String,
    pub theme_name: String,
    pub uniform_apply_micros: u128,
    pub total_frame_micros: u128,
    pub frame: FrameRenderTelemetry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveGrowthTelemetry {
    pub synced_file: String,
    pub newly_grown_node_ids: Vec<String>,
    pub total_elapsed_micros: u128,
    pub frame: FrameRenderTelemetry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmdKDumpResult {
    pub upsert: UpsertCaseResponse,
    pub total_elapsed_micros: u128,
    pub frame: FrameRenderTelemetry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UndoRefreshResult {
    pub undo: UndoResponse,
    pub total_elapsed_micros: u128,
    pub frame: FrameRenderTelemetry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkbenchHudSnapshot {
    pub active_dimension: ViewportDimension,
    pub active_theme_id: String,
    pub active_branch_id: String,
    pub show_what_if_overlay: bool,
    pub scrubber_timestamp: Option<String>,
    pub highlighted_entity: Option<String>,
    pub overview: OverviewResponse,
    pub entity_names: Vec<String>,
    pub latest_frame: FrameRenderTelemetry,
    pub scene: SceneLayout,
}

/// High-level Workbench Controller bridging `keystone_core::Vault` and `KeystoneWgpuRenderer`.
/// Powers both the Tauri v2 IPC commands (`apps/desktop/src-tauri`) and headless GPU integration tests.
pub struct WorkbenchController {
    pub vault: Vault,
    pub renderer: KeystoneWgpuRenderer,
    pub current_scene: SceneLayout,
    pub active_branch_id: String,
    pub show_what_if_overlay: bool,
}

impl WorkbenchController {
    pub fn new(mut vault: Vault, width: u32, height: u32) -> Result<Self> {
        let mut renderer = KeystoneWgpuRenderer::new_offscreen(width, height)?;
        let default_theme =
            VisualTheme::load_from_vault(vault.root(), &vault.config().vault.default_theme)?;
        renderer.apply_theme(default_theme);

        let show_what_if_overlay = true;
        let current_scene = vault.compute_layout(show_what_if_overlay, true)?;
        renderer.render_frame(&current_scene, 0.0)?;

        Ok(Self {
            vault,
            renderer,
            current_scene,
            active_branch_id: "main".to_string(),
            show_what_if_overlay,
        })
    }

    /// IPC 1: `set_viewport_dimension({ dimension: '2d' | '2.5d' | '3d' })`
    pub fn set_viewport_dimension(
        &mut self,
        dimension: ViewportDimension,
    ) -> Result<FrameRenderTelemetry> {
        self.renderer.camera.set_dimension(dimension);
        self.renderer.render_frame(&self.current_scene, 1.0 / 120.0)
    }

    /// IPC 2: `set_scrubber_timestamp({ timestamp: string | null })`
    pub fn set_scrubber_timestamp(
        &mut self,
        timestamp: Option<String>,
    ) -> Result<FrameRenderTelemetry> {
        self.renderer.set_scrubber_timestamp(timestamp);
        self.renderer.render_frame(&self.current_scene, 0.0)
    }

    /// IPC 3: `highlight_entity_thread({ entity_name: string | null })`
    pub fn highlight_entity_thread(
        &mut self,
        entity_name: Option<String>,
    ) -> Result<FrameRenderTelemetry> {
        self.renderer.set_highlighted_entity(entity_name);
        self.renderer.render_frame(&self.current_scene, 0.0)
    }

    /// IPC 4: `set_visual_theme({ theme_id: string })`
    pub fn set_visual_theme(&mut self, theme_id: &str) -> Result<ThemeSwitchTelemetry> {
        let start = Instant::now();
        let theme = VisualTheme::load_from_vault(self.vault.root(), theme_id)?;
        let theme_name = theme.name.clone();
        let uniform_apply_micros = self.renderer.apply_theme(theme);
        let frame = self.renderer.render_frame(&self.current_scene, 0.0)?;
        Ok(ThemeSwitchTelemetry {
            theme_id: theme_id.to_string(),
            theme_name,
            uniform_apply_micros,
            total_frame_micros: start.elapsed().as_micros(),
            frame,
        })
    }

    /// IPC 5: `set_active_branch({ branch_id: string, show_what_if_overlay: boolean })`
    pub fn set_active_branch(
        &mut self,
        branch_id: String,
        show_what_if_overlay: bool,
    ) -> Result<FrameRenderTelemetry> {
        self.active_branch_id = branch_id;
        self.show_what_if_overlay = show_what_if_overlay;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
        self.renderer.render_frame(&self.current_scene, 0.0)
    }

    /// IPC 6: `submit_cmd_k_dump({ case_id?: string, raw_text: string })`
    pub fn submit_cmd_k_dump(
        &mut self,
        case_id: Option<String>,
        raw_text: &str,
    ) -> Result<CmdKDumpResult> {
        let start = Instant::now();
        let target_case = case_id.unwrap_or_else(|| {
            self.vault
                .overview()
                .ok()
                .and_then(|ov| ov.cases.first().map(|c| c.case_id.clone()))
                .unwrap_or_else(|| "inbox-dump".to_string())
        });

        let upsert = self.vault.submit_natural_language_dump(
            &target_case,
            Some("Cmd+K Captures".to_string()),
            raw_text,
            "2026-10-15",
            "gui-cmd-k",
        )?;

        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
        if let Some(last_id) = upsert.upserted_node_ids.last() {
            if let Some(node) = self
                .current_scene
                .nodes
                .iter()
                .find(|n| &n.node_id == last_id)
            {
                let pos = self.renderer.camera.interpolate_node(node);
                self.renderer.camera.fly_to_position(pos);
            }
        }

        let frame = self
            .renderer
            .render_frame(&self.current_scene, 1.0 / 120.0)?;
        Ok(CmdKDumpResult {
            upsert,
            total_elapsed_micros: start.elapsed().as_micros(),
            frame,
        })
    }

    /// IPC 7: `undo_last_mutation({ mutation_id?: string })`
    pub fn undo_last_mutation(
        &mut self,
        _mutation_id: Option<String>,
    ) -> Result<UndoRefreshResult> {
        let start = Instant::now();
        let undo = self.vault.undo()?;
        self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
        let frame = self
            .renderer
            .render_frame(&self.current_scene, 1.0 / 120.0)?;
        Ok(UndoRefreshResult {
            undo,
            total_elapsed_micros: start.elapsed().as_micros(),
            frame,
        })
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

        let mut newly_grown_node_ids = Vec::new();
        for node in &self.current_scene.nodes {
            if !before_ids.contains(&node.node_id) {
                newly_grown_node_ids.push(node.node_id.clone());
                let pos = self.renderer.camera.interpolate_node(node);
                self.renderer.camera.fly_to_position(pos);
            }
        }

        let frame = self
            .renderer
            .render_frame(&self.current_scene, 1.0 / 120.0)?;
        Ok(LiveGrowthTelemetry {
            synced_file: rel_path.to_string_lossy().to_string(),
            newly_grown_node_ids,
            total_elapsed_micros: start.elapsed().as_micros(),
            frame,
        })
    }

    pub fn step_frame(&mut self, dt_seconds: f32) -> Result<FrameRenderTelemetry> {
        self.renderer.render_frame(&self.current_scene, dt_seconds)
    }

    pub fn snapshot_state(&mut self) -> Result<WorkbenchHudSnapshot> {
        if let Ok((c_changed, p_changed)) = self.vault.sync_all() {
            if c_changed > 0 || p_changed > 0 {
                self.current_scene = self.vault.compute_layout(self.show_what_if_overlay, true)?;
            }
        }
        let overview = self.vault.overview()?;
        let entity_names = self.current_scene.entity_ribbons.keys().cloned().collect();
        let latest_frame = self.renderer.render_frame(&self.current_scene, 0.0)?;

        Ok(WorkbenchHudSnapshot {
            active_dimension: self.renderer.camera.active_dimension,
            active_theme_id: self.renderer.theme.id.clone(),
            active_branch_id: self.active_branch_id.clone(),
            show_what_if_overlay: self.show_what_if_overlay,
            scrubber_timestamp: self.renderer.scrubber_timestamp.clone(),
            highlighted_entity: self.renderer.highlighted_entity.clone(),
            overview,
            entity_names,
            latest_frame,
            scene: self.current_scene.clone(),
        })
    }
}
