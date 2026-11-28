use anyhow::Result;
use keystave_core::{
    read_project_summary, register_project_in_home, ModeChangePreview, ModeDraftValidation,
    ModeLibraryEntry, ModeSchema, NodeClass, Vault,
};

use super::helpers::write_project_meta_json;
use super::{WorkbenchController, WorkbenchHudSnapshot};

impl WorkbenchController {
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
}
