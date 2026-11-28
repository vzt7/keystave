use std::time::Instant;

use anyhow::{bail, Context, Result};
use keystave_core::{
    delete_theme_in_ks_dir, delete_vault_theme, rename_theme_in_ks_dir, rename_vault_theme,
    save_theme_in_ks_dir, CanvasThemeCatalog, CanvasThemeDraft, CanvasThemeName, Vault,
    ViewportDimension, DEFAULT_CANVAS_THEME_ID,
};

use super::helpers::{combined_themes_signature, same_path};
use super::{ThemeSwitchTelemetry, WorkbenchController};
use crate::scene_view::FrameTelemetry;
use crate::theme::VisualTheme;

impl WorkbenchController {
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
    pub(super) fn reload_canvas_themes(&mut self) {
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
}
