use std::fs;
use std::path::Path;
use std::time::Instant;

use anyhow::{bail, Result};
use keystave_core::{
    is_initialized_vault_dir,
    projects::{
        open_relocated_project, remove_project_with_fallback, reopen, resolve_registered_project,
    },
    read_project_summary, relocate_project_in_home, sanitize_project_slug as sanitize_slug,
    scan_source_tree, update_active_project_id_in_home, ModeSchema, SceneLayout, Vault,
};

use super::helpers::{
    default_active_file, empty_scene_layout, is_forbidden_ks_config_dir,
    render_starter_kickoff_case_md, write_project_meta_json,
};
use super::types::{ProjectDirectoryInspection, WorkbenchHudSnapshot};
use super::WorkbenchController;

impl WorkbenchController {
    /// Inspects a directory chosen in the native OS folder picker so the HUD can auto-adapt:
    /// 1. Matching registered ID -> switch directly or offer to relocate a moved project.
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
        let inspection_revision = is_dir
            .then(|| reopen::inspection_revision(&resolved))
            .transpose()?;
        let resolved_str = resolved.to_string_lossy().into_owned();
        let (already_registered_project_id, relocate_project_id) =
            match reopen::inspect(&self.home_dir, &resolved)? {
                reopen::DirectoryRegistration::Switch(id) => (Some(id), None),
                reopen::DirectoryRegistration::Relocate(id) => (None, Some(id)),
                reopen::DirectoryRegistration::Open => (None, None),
            };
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

        Ok(ProjectDirectoryInspection {
            path: resolved_str,
            inspection_revision,
            exists,
            is_dir,
            already_registered_project_id,
            relocate_project_id,
            has_keystave_dir,
            existing_source_count,
            suggested_name,
            existing_meta,
        })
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

        let existing = is_initialized_vault_dir(&candidate_check);
        if existing {
            if let Some(m) = mode.map(str::trim).filter(|s| !s.is_empty()) {
                ModeSchema::require_known_with_home(&candidate_check, Some(&self.home_dir), m)?;
            }
        }
        if let Some(id) = reopen::open_registered(&self.home_dir, &candidate_check)? {
            return self.switch_project(&id);
        }
        if existing {
            let revision = reopen::inspection_revision(&candidate_check)?;
            let missing_meta = !candidate_check
                .join(".keystave/project.json")
                .try_exists()?;
            let fallback = if missing_meta { mode } else { None };
            let (next_vault, scene) = self.prepare_mount(&candidate_check, fallback)?;
            let target_root = next_vault.root().to_path_buf();
            reopen::verify_inspection(&target_root, Some(&revision))?;
            if missing_meta && !target_root.join(".keystave/project.json").try_exists()? {
                let folder_name = target_root
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("project");
                let pid = keystave_core::generate_unique_project_id(folder_name);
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
            let id = reopen::mount(&self.home_dir, &target_root)?;
            return self.activate_prepared_vault(id, next_vault, scene);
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
        let project_id = keystave_core::generate_unique_project_id(folder_name);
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
            }
        }
        next_vault.sync_all()?;

        let id = reopen::mount(&self.home_dir, &target_root)?;
        self.activate_opened_vault(id, next_vault)
    }

    pub(super) fn activate_opened_vault(
        &mut self,
        project_id: String,
        mut next_vault: Vault,
    ) -> Result<WorkbenchHudSnapshot> {
        let next_scene = next_vault.compute_layout(self.show_what_if_overlay, true)?;
        self.activate_prepared_vault(project_id, next_vault, next_scene)
    }

    fn activate_prepared_vault(
        &mut self,
        project_id: String,
        next_vault: Vault,
        next_scene: SceneLayout,
    ) -> Result<WorkbenchHudSnapshot> {
        let _ = update_active_project_id_in_home(&self.home_dir, &project_id);
        self.install_project(project_id, next_vault, next_scene);
        self.snapshot_state()
    }

    pub(super) fn install_project(
        &mut self,
        project_id: String,
        next_vault: Vault,
        next_scene: SceneLayout,
    ) {
        let default_file = default_active_file(&next_vault);

        self.active_project_id = project_id;
        self.vault = Some(next_vault);
        self.current_scene = next_scene;
        self.active_branch_id = "main".to_string();
        self.active_file_path = default_file;
        self.view.set_scrubber_timestamp(None);
        self.view.set_highlighted_entity(None);
        self.last_safety_sync = Instant::now();
        self.reload_canvas_themes();
        self.bump_all_revisions();
    }

    /// IPC 11: Switches the active Project in `projects.json` and reloads its Vault and SceneLayout.
    /// Never creates a ghost directory when a project's folder was moved or deleted (`path_missing`).
    pub fn switch_project(&mut self, project_id: &str) -> Result<WorkbenchHudSnapshot> {
        self.switch_selected_project(project_id, None)
    }

    pub fn switch_selected_project(
        &mut self,
        project_id: &str,
        inspection_revision: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        let trimmed = project_id.trim();
        let (next_vault, scene) = self.prepare_switch(trimmed, inspection_revision)?;
        self.activate_prepared_vault(trimmed.to_string(), next_vault, scene)
    }

    pub(super) fn prepare_switch(
        &self,
        trimmed: &str,
        inspection_revision: Option<&str>,
    ) -> Result<(Vault, SceneLayout)> {
        if trimmed.is_empty() {
            bail!("project_id cannot be empty");
        }
        let Some(target_root) = resolve_registered_project(&self.home_dir, trimmed) else {
            bail!("Project `{trimmed}` is missing, moved or no longer matches its registration. Reopen or relocate the project.");
        };
        reopen::verify_inspection(&target_root, inspection_revision)?;
        self.prepare_mount(&target_root, None)
    }

    fn prepare_mount(
        &self,
        root: &Path,
        fallback_mode: Option<&str>,
    ) -> Result<(Vault, SceneLayout)> {
        reopen::prepare_vault(root, fallback_mode, |vault| {
            Ok(vault.compute_layout(self.show_what_if_overlay, true)?)
        })
    }

    /// Updates a moved project's directory path in `projects.json` and activates it when selected.
    pub fn relocate_project_directory(
        &mut self,
        project_id: &str,
        new_path: &Path,
    ) -> Result<WorkbenchHudSnapshot> {
        self.relocate_selected_project(project_id, new_path, false)
    }

    /// Reopening from directory inspection also activates a previously inactive project.
    pub fn relocate_selected_project(
        &mut self,
        project_id: &str,
        new_path: &Path,
        reopen: bool,
    ) -> Result<WorkbenchHudSnapshot> {
        let resolved = fs::canonicalize(new_path)?;
        if is_forbidden_ks_config_dir(&self.home_dir, &resolved) {
            bail!("Cannot relocate a project to a Keystave configuration folder");
        }
        let id = project_id.trim();
        if reopen || self.active_project_id == id || self.vault.is_none() {
            let (vault, scene) = open_relocated_project(
                &self.home_dir,
                id,
                &resolved,
                reopen,
                self.show_what_if_overlay,
            )?;
            return self.activate_prepared_vault(id.to_owned(), vault, scene);
        }
        relocate_project_in_home(&self.home_dir, id, &resolved)?;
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
        let removing_active = self.active_project_id == trimmed;
        let mut fallback = None;
        remove_project_with_fallback(&self.home_dir, trimmed, |entry| {
            if !removing_active {
                return true;
            }
            // A matching ID alone does not guarantee a usable configuration,
            // Markdown replay and layout. Keep the first successful mount.
            fallback = self
                .prepare_mount(Path::new(&entry.path), None)
                .ok()
                .map(|(vault, scene)| (entry.project_id.clone(), vault, scene));
            fallback.is_some()
        })?;
        if self.mcp_project_scope == trimmed {
            self.mcp_project_scope = "all".to_string();
        }
        if removing_active {
            // Never publish a second selection here. The snapshot follows any
            // newer choice made by another window while preparing the fallback.
            if let Some((id, vault, scene)) = fallback {
                self.install_project(id, vault, scene);
                return self.snapshot_state();
            }
            self.vault = None;
            self.active_project_id.clear();
            self.active_file_path.clear();
            self.active_branch_id = "main".to_string();
            self.current_scene = empty_scene_layout();
            self.view.set_scrubber_timestamp(None);
            self.view.set_highlighted_entity(None);
            self.reload_canvas_themes();
            self.bump_all_revisions();
            return self.snapshot_state();
        }

        self.revisions.config += 1;
        self.revisions.files += 1;
        self.revisions.tray += 1;
        self.snapshot_state()
    }
}
