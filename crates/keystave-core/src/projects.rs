//! Project registration, relocation and selection shared by the workbench,
//! headless CLI and MCP. The host owns the registry and its active selection.
//! Project files remain in their registered local folders.

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{OverviewResponse, ProjectSummary, Vault};

mod home;
mod metadata;
mod registry;
pub mod reopen;
pub use registry::{read_registered_projects_in_home, write_registered_projects_in_home};
mod tray;
pub(crate) use tray::select_after_tool;

pub use home::{effective_ks_home_for_vault, is_ephemeral_temp_path, resolve_keystave_home_dir};
pub(crate) use home::{
    has_project_vault_markers, resolve_keystave_home_dir_from_env, valid_abs_env_path,
};
pub use metadata::{
    generate_unique_project_id, resolve_vault_project_id_from_root, sanitize_project_slug,
    write_project_meta_preserving_extra,
};
pub(crate) use metadata::{
    read_project_metadata, render_project_meta_preserving_extra, render_project_mode,
};
pub use tray::{
    read_mcp_tray_config_in_home, read_workspace_mcp_tray_config, try_read_mcp_tray_config_in_home,
    update_active_project_id_in_home, update_tray_settings_in_home,
    update_workspace_active_project_id, write_mcp_tray_config_in_home,
    write_workspace_mcp_tray_config,
};

/// A global mode library in the host's home is not a project marker.
pub fn is_initialized_vault_dir(dir: &Path) -> bool {
    has_project_vault_markers(&dir.join(".keystave"))
}

fn require_initialized_project(root: &Path) -> Result<()> {
    if !root.is_dir() {
        anyhow::bail!("Target directory does not exist: {}", root.display());
    }
    if !is_initialized_vault_dir(root) {
        anyhow::bail!(
            "Selected folder has no Keystave project metadata: {}",
            root.display()
        );
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RegisteredProjectEntry {
    pub project_id: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub mode: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
}

fn canonical_path_string(path: &Path) -> String {
    fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

fn paths_match(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

/// Registers (or refreshes) `project_root` inside `<ks_home>/projects.json` and returns its
/// [`ProjectSummary`]. Only a copy with a healthy original receives a different ID.
pub fn register_project_in_home(ks_home: &Path, project_root: &Path) -> Result<ProjectSummary> {
    let mut registry = registry::Registry::open(ks_home)?;
    register_locked(&mut registry, project_root)
}

fn register_locked(
    registry: &mut registry::Registry<'_>,
    project_root: &Path,
) -> Result<ProjectSummary> {
    require_initialized_project(project_root)?;
    let canon_str = canonical_path_string(project_root);
    let canon_path = PathBuf::from(&canon_str);
    let registered_id = reopen::registerable_id(&registry.entries, &canon_path)?;
    let folder_name = canon_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("project");
    let default_id = generate_unique_project_id(folder_name);
    let mut summary = read_project_summary(&canon_path, &default_id, folder_name);

    let meta_path = canon_path.join(".keystave").join("project.json");
    let has_explicit_meta_id = meta_path.is_file() && summary.project_id != default_id;

    let entries = &mut registry.entries;
    if let Some(desired_id) = registered_id {
        let entry = entries
            .iter_mut()
            .find(|row| row.project_id == desired_id)
            .expect("registration verified under the same lock");
        entry.path = canon_str.clone();
        entry.name = summary.name.clone();
        entry.mode = summary.mode.clone();
        entry.description = summary.description.clone();
        summary.project_id = desired_id;
        summary.root_path = canon_str;
        registry.save()?;
        return Ok(summary);
    }

    let base_id = sanitize_project_slug(&summary.project_id, &default_id);
    let mut unique_id = base_id.clone();
    let mut suffix = 2usize;
    while entries.iter().any(|e| e.project_id == unique_id) {
        unique_id = format!("{base_id}-{suffix}");
        suffix += 1;
    }
    if (unique_id != summary.project_id || !has_explicit_meta_id)
        && canon_path.join(".keystave").is_dir()
    {
        write_project_meta_preserving_extra(
            &canon_path,
            &unique_id,
            &summary.name,
            &summary.mode,
            &summary.description,
        )?;
    }
    summary.project_id = unique_id.clone();
    summary.root_path = canon_str.clone();

    entries.push(RegisteredProjectEntry {
        project_id: unique_id,
        path: canon_str,
        name: summary.name.clone(),
        mode: summary.mode.clone(),
        description: summary.description.clone(),
    });
    registry.save()?;
    Ok(summary)
}

/// Updates a registered project's path after its directory was moved on disk.
pub fn relocate_project_in_home(
    ks_home: &Path,
    project_id: &str,
    new_root: &Path,
) -> Result<ProjectSummary> {
    relocate_registered_project(ks_home, project_id, new_root, false)
}

/// Reopening from the folder picker requires the same identity seen during
/// inspection. The manual Relocate dialog may also recover pre-ID projects.
pub fn relocate_registered_project(
    ks_home: &Path,
    project_id: &str,
    new_root: &Path,
    reopen: bool,
) -> Result<ProjectSummary> {
    relocate_with(ks_home, project_id, new_root, reopen, |_| Ok(())).map(|(summary, _, _)| summary)
}

/// Prepare the exact vault and scene the desktop will install. A failed
/// open, sync or layout must leave the old registration available for retry.
pub fn open_relocated_project(
    ks_home: &Path,
    project_id: &str,
    new_root: &Path,
    reopen: bool,
    show_what_if_overlay: bool,
) -> Result<(Vault, crate::SceneLayout)> {
    relocate_with(ks_home, project_id, new_root, reopen, |vault| {
        Ok(vault.compute_layout(show_what_if_overlay, true)?)
    })
    .map(|(_, vault, scene)| (vault, scene))
}

fn relocate_with<T>(
    ks_home: &Path,
    project_id: &str,
    new_root: &Path,
    reopen: bool,
    prepare: impl FnOnce(&mut Vault) -> Result<T>,
) -> Result<(ProjectSummary, Vault, T)> {
    require_initialized_project(new_root)?;
    let canon_str = canonical_path_string(new_root);
    let canon_path = PathBuf::from(&canon_str);
    let mut registry = registry::Registry::open(ks_home)?;
    let entries = &mut registry.entries;
    let Some(idx) = entries.iter().position(|e| e.project_id == project_id) else {
        anyhow::bail!("Unknown project_id `{project_id}`");
    };
    if entries
        .iter()
        .enumerate()
        .any(|(i, e)| i != idx && paths_match(&e.path, &canon_str))
    {
        anyhow::bail!(
            "Directory {} is already registered under another project",
            canon_path.display()
        );
    }
    let identified = reopen::check_relocation(&entries[idx], &canon_path, reopen)?;
    let revision = reopen::inspection_revision(&canon_path)?;
    let fallback_name = if entries[idx].name.is_empty() {
        project_id.to_string()
    } else {
        entries[idx].name.clone()
    };
    // Display summaries tolerate unreadable projects. Relocation must fail
    // before publication, even when another project will remain active.
    let fallback = (!identified).then_some(entries[idx].mode.as_str());
    let (vault, (overview, prepared)) = reopen::prepare_vault(&canon_path, fallback, |vault| {
        Ok((vault.overview()?, prepare(vault)?))
    })?;
    // The filesystem can change during replay despite the registry lock.
    reopen::verify_inspection(&canon_path, Some(&revision))?;
    reopen::finish_relocation(&entries[idx], &canon_path, identified)?;
    let mut summary = project_summary(
        &canon_path,
        project_id,
        &fallback_name,
        Some((&canon_str, &overview)),
        Listing::Display,
    );
    summary.project_id = project_id.to_string();
    summary.root_path = canon_str.clone();
    summary.path_missing = false;

    entries[idx].path = canon_str;
    entries[idx].name = summary.name.clone();
    entries[idx].mode = summary.mode.clone();
    entries[idx].description = summary.description.clone();
    registry.save()?;
    Ok((summary, vault, prepared))
}

/// Removes `project_id` from `<ks_home>/projects.json` without deleting any files on disk.
pub fn remove_project_from_home(ks_home: &Path, project_id: &str) -> Result<bool> {
    remove_project_with_fallback(ks_home, project_id, |_| true)
}

/// Prepare a usable replacement before publishing the removal. The tray edit
/// only selects it if the removed project is still active in the shared file.
/// The callback runs under the registry lock and must not write the registry.
pub fn remove_project_with_fallback(
    ks_home: &Path,
    project_id: &str,
    mut usable: impl FnMut(&RegisteredProjectEntry) -> bool,
) -> Result<bool> {
    let mut registry = registry::Registry::open(ks_home)?;
    let entries = &mut registry.entries;
    let before = entries.len();
    entries.retain(|e| e.project_id != project_id);
    let removed = entries.len() != before;
    if removed {
        let next = entries
            .iter()
            .find(|e| project_identity_matches(Path::new(&e.path), &e.project_id) && usable(e))
            .map(|e| e.project_id.clone());
        tray::forget_project(ks_home, project_id, next.as_deref(), || registry.save())?;
    }
    Ok(removed)
}

/// Records `vault_root` in `~/.keystave/projects.json` (and sets it as `active_project_id` in
/// `~/.keystave/tray-config.json`) so `keystave mcp` and the desktop workbench reconnect to it.
/// Ephemeral temp directories are ignored unless `$KEYSTAVE_HOME` is explicitly set.
pub fn record_default_workspace_vault_path(vault_root: &Path) {
    let _ = try_record_default_workspace_vault_path(vault_root);
}

/// CLI initialization must report an unsuccessful registration to its caller.
pub fn try_record_default_workspace_vault_path(vault_root: &Path) -> Result<()> {
    if std::env::var_os("KEYSTAVE_HOME").is_none() && is_ephemeral_temp_path(vault_root) {
        return Ok(());
    }
    let Some(ks_home) = resolve_keystave_home_dir() else {
        return Ok(());
    };
    let mut registry = registry::Registry::open(&ks_home)?;
    let summary = register_locked(&mut registry, vault_root)?;
    update_active_project_id_in_home(&ks_home, &summary.project_id)
}

/// Prefer an explicit path or the nearest enclosing project. Outside a project,
/// only a matching, available active registration is an implicit write target.
pub fn try_resolve_default_workspace_vault_path(explicit_vault: Option<&Path>) -> Option<PathBuf> {
    match workspace_target(explicit_vault)? {
        WorkspaceTarget::Local(root) | WorkspaceTarget::Registered { root, .. } => Some(root),
    }
}

/// Local paths can establish a selection. A workspace selection must never be
/// re-registered merely because an older process still has its directory open.
pub(crate) enum WorkspaceTarget {
    Local(PathBuf),
    Registered { home: PathBuf, root: PathBuf },
}

pub(crate) fn workspace_target(explicit_vault: Option<&Path>) -> Option<WorkspaceTarget> {
    if let Some(path) = explicit_vault
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("KEYSTAVE_VAULT").map(PathBuf::from))
    {
        return (!path.as_os_str().is_empty()).then_some(WorkspaceTarget::Local(path));
    }
    let cwd = std::env::current_dir().ok()?;
    let home = resolve_keystave_home_dir();
    let registered = std::cell::LazyCell::new(|| {
        let mut roots = std::collections::HashSet::new();
        if let Some(home) = home.as_deref() {
            for entry in read_registered_projects_in_home(home) {
                let path = PathBuf::from(entry.path);
                if let Ok(resolved) = fs::canonicalize(&path) {
                    roots.insert(resolved);
                }
                roots.insert(path);
            }
        }
        roots
    });
    for root in cwd.ancestors() {
        let dir = root.join(".keystave");
        // An unreadable directory or dangling mount must not make us skip a
        // local project and undo an unrelated active project's last write.
        if entry_present(&dir).ok()? {
            if !dir.is_dir() {
                return None;
            }
            for marker in ["project.json", "graph.sqlite", "cases"] {
                let path = dir.join(marker);
                if entry_present(&path).ok()? {
                    return is_initialized_vault_dir(root)
                        .then(|| WorkspaceTarget::Local(root.to_path_buf()));
                }
            }
        }
        // Windows may report C:\... for the cwd and \\?\C:\... in the registry.
        // Check both spellings before walking past an offline project.
        if registered.contains(root)
            || (!registered.is_empty() && registered.contains(&fs::canonicalize(root).ok()?))
        {
            return None;
        }
    }
    let home = home?;
    let root = resolve_registered_active_project(&home)?;
    Some(WorkspaceTarget::Registered { home, root })
}

fn entry_present(path: &Path) -> std::io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    }
}

/// A missing, replaced or ambiguous registration cannot supply a default target.
pub fn resolve_registered_active_project(home: &Path) -> Option<PathBuf> {
    let (_, active, _, _) = try_read_mcp_tray_config_in_home(home).ok()?;
    let id = active?;
    resolve_registered_project(home, &id)
}

/// Resolves only an exact, healthy registration, without display fallbacks.
pub fn resolve_registered_project(home: &Path, id: &str) -> Option<PathBuf> {
    verified_target(home, id, None)
}

/// A folder name is not evidence that the originally mounted project is still there.
pub fn project_identity_matches(root: &Path, id: &str) -> bool {
    !id.is_empty()
        && is_initialized_vault_dir(root)
        && read_project_metadata(root)["project_id"]
            .as_str()
            .is_some_and(|stored| sanitize_project_slug(stored, "") == id)
}

/// Explicitly mounted single-vault clients can operate without a registry.
/// A registered or pinned ID must correspond to the current on-disk project.
pub(crate) fn verified_target(home: &Path, id: &str, standalone: Option<&Path>) -> Option<PathBuf> {
    let entries = registry::read_strict(home).ok()?;
    let root = if entries.is_empty() {
        // An empty registry is a real workspace with no projects left.
        if entry_present(&home.join("projects.json")).ok()? {
            return None;
        }
        standalone?.to_path_buf()
    } else {
        PathBuf::from(entries.into_iter().find(|e| e.project_id == id)?.path)
    };
    project_identity_matches(&root, id).then_some(root)
}

/// Convenience wrapper around [`try_resolve_default_workspace_vault_path`].
pub fn resolve_default_workspace_vault_path(explicit_vault: Option<&Path>) -> Option<PathBuf> {
    try_resolve_default_workspace_vault_path(explicit_vault)
}

pub fn read_project_summary(
    project_root: &Path,
    default_id: &str,
    default_name: &str,
) -> ProjectSummary {
    project_summary(
        project_root,
        default_id,
        default_name,
        None,
        Listing::Display,
    )
}

fn project_summary(
    project_root: &Path,
    default_id: &str,
    default_name: &str,
    current: Option<(&str, &OverviewResponse)>,
    listing: Listing<'_>,
) -> ProjectSummary {
    let root_path = canonical_path_string(project_root);
    let path_missing = !is_initialized_vault_dir(project_root);
    let metadata = read_project_metadata(project_root);
    let field = |key: &str, fallback: &str| {
        metadata
            .get(key)
            .and_then(Value::as_str)
            .filter(|v| !v.trim().is_empty())
            .unwrap_or(fallback)
            .to_owned()
    };
    let active = current
        .and_then(|(root, overview)| (!path_missing && root_path == root).then_some(overview));
    // Browsing projects and cancelling a picker must not initialize or migrate
    // an index. Reuse the active projection or read existing compatible counts.
    let identified = metadata["project_id"]
        .as_str()
        .is_some_and(|id| !id.trim().is_empty());
    let loaded = if identified && !path_missing && active.is_none() {
        match listing {
            // Recall and prefetch only need identities, not project counts.
            Listing::Verified => None,
            Listing::Display | Listing::Overview { .. } => {
                Vault::open_compatible_graph_read_only(project_root)
                    .and_then(|db| db.overview())
                    .ok()
            }
        }
    } else {
        None
    };
    let overview = active.or(loaded.as_ref());
    ProjectSummary {
        project_id: field("project_id", default_id),
        name: field("name", default_name),
        mode: field("mode", "decision_os"),
        description: metadata
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        case_count: overview.map_or(0, |v| v.total_cases),
        node_count: overview.map_or(0, |v| v.active_nodes + v.falsified_nodes + v.stale_nodes),
        edge_count: overview.map_or(0, |v| v.total_edges),
        root_path,
        path_missing,
    }
}

/// Lists all projects registered in `<ks_home>/projects.json` (plus `current_vault_root` when not
/// yet registered, e.g. in single-vault unit tests). Missing directories stay in the list with
/// `path_missing = true`.
pub fn list_projects_in_home(
    ks_home: &Path,
    current_vault_root: Option<&Path>,
) -> Vec<ProjectSummary> {
    project_list(ks_home, current_vault_root, None, Listing::Display)
}

#[derive(Clone, Copy)]
enum Listing<'a> {
    Display,
    Verified,
    Overview { scope: &'a str, standalone: bool },
}

/// The picker can show a directory that needs repair. MCP discovery,
/// cross-project recall and semantic prefetch must skip those directories.
pub(crate) fn verified_projects_in_home(
    ks_home: &Path,
    standalone: Option<&Path>,
) -> Vec<ProjectSummary> {
    project_list(ks_home, standalone, None, Listing::Verified)
}

impl Vault {
    /// Reuse the just-synced target's counts even for a read-only projection.
    pub(crate) fn mcp_overview_projects(
        &self,
        home: &Path,
        scope: &str,
        standalone: bool,
        overview: &OverviewResponse,
    ) -> Vec<ProjectSummary> {
        project_list(
            home,
            Some(self.root()),
            Some(overview),
            Listing::Overview { scope, standalone },
        )
        .into_iter()
        .filter(|p| !p.path_missing)
        .collect()
    }

    /// Read this vault's overview once for both the workspace and its project row.
    /// The result never survives the request as a cache of disk state.
    pub fn overview_with_projects(
        &self,
        ks_home: &Path,
    ) -> crate::error::Result<(OverviewResponse, Vec<ProjectSummary>)> {
        let overview = self.overview()?;
        let projects = project_list(
            ks_home,
            Some(self.root()),
            Some(&overview),
            Listing::Display,
        );
        Ok((overview, projects))
    }
}

fn project_list(
    ks_home: &Path,
    current_vault_root: Option<&Path>,
    overview: Option<&OverviewResponse>,
    listing: Listing<'_>,
) -> Vec<ProjectSummary> {
    // IDs can collide across copies and survive relocation. Only reuse counts for
    // the same directory. Read metadata and membership afresh for every row.
    let current = current_vault_root.map(canonical_path_string);
    let active = current.as_deref().zip(overview);
    let entries = match listing {
        Listing::Display => read_registered_projects_in_home(ks_home),
        Listing::Verified | Listing::Overview { .. } => match registry::read_strict(ks_home) {
            Ok(entries) => entries,
            Err(_) => return Vec::new(),
        },
    };
    let mut list: Vec<ProjectSummary> = entries
        .into_iter()
        .filter(|entry| match listing {
            // Filter before reading even the other projects' metadata.
            Listing::Overview { scope, .. } => scope == "all" || entry.project_id == scope,
            _ => true,
        })
        .map(|entry| {
            let p = PathBuf::from(&entry.path);
            // Listing must not open a different project at an old path.
            if project_identity_matches(&p, &entry.project_id) {
                let fallback_name = if entry.name.is_empty() {
                    &entry.project_id
                } else {
                    &entry.name
                };
                let mut summary =
                    project_summary(&p, &entry.project_id, fallback_name, active, listing);
                summary.project_id = entry.project_id;
                summary.root_path = entry.path;
                summary.path_missing = false;
                summary
            } else {
                let path_missing =
                    !matches!(listing, Listing::Display) || reopen::needs_relocation(&entry, &p);
                ProjectSummary {
                    project_id: entry.project_id.clone(),
                    name: if entry.name.is_empty() {
                        entry.project_id
                    } else {
                        entry.name
                    },
                    mode: if entry.mode.is_empty() {
                        "decision_os".to_string()
                    } else {
                        entry.mode
                    },
                    description: entry.description,
                    case_count: 0,
                    node_count: 0,
                    edge_count: 0,
                    root_path: entry.path,
                    path_missing,
                }
            }
        })
        .collect();

    if matches!(
        listing,
        Listing::Overview {
            standalone: false,
            ..
        }
    ) {
        return list;
    }
    if let (Some(vr), Some(canon_vr)) = (current_vault_root, current.as_deref()) {
        let already = list.iter().any(|p| paths_match(&p.root_path, canon_vr));
        if !already && is_initialized_vault_dir(vr) {
            let folder_name = vr.file_name().and_then(|s| s.to_str()).unwrap_or("project");
            let pid = resolve_vault_project_id_from_root(vr);
            list.push(project_summary(vr, &pid, folder_name, active, listing));
        }
    }
    list
}

pub fn list_workspace_projects(vault_or_home: &Path) -> Vec<ProjectSummary> {
    if is_initialized_vault_dir(vault_or_home) {
        let ks_home = effective_ks_home_for_vault(vault_or_home);
        list_projects_in_home(&ks_home, Some(vault_or_home))
    } else {
        list_projects_in_home(vault_or_home, None)
    }
}

pub fn resolve_project_root_in_home(
    ks_home: &Path,
    project_id: &str,
    current_vault_root: Option<&Path>,
) -> Option<PathBuf> {
    let clean_id = sanitize_project_slug(project_id, "");
    if clean_id.is_empty() {
        return None;
    }
    let entries = read_registered_projects_in_home(ks_home);
    if let Some(found) = entries
        .into_iter()
        .find(|e| e.project_id == project_id || e.project_id == clean_id)
    {
        return Some(PathBuf::from(found.path));
    }
    if let Some(vr) = current_vault_root {
        let vr_pid = resolve_vault_project_id_from_root(vr);
        if vr_pid == project_id || vr_pid == clean_id || clean_id == "default" {
            return Some(vr.to_path_buf());
        }
    }
    None
}

pub fn resolve_project_vault_root(vault_or_home: &Path, project_id: &str) -> Option<PathBuf> {
    if is_initialized_vault_dir(vault_or_home) {
        let ks_home = effective_ks_home_for_vault(vault_or_home);
        resolve_project_root_in_home(&ks_home, project_id, Some(vault_or_home))
    } else {
        resolve_project_root_in_home(vault_or_home, project_id, None)
    }
}

#[cfg(test)]
mod workspace_resolution_tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn bare_home_keystave_dir_is_not_mistaken_for_a_vault() {
        let tmp = TempDir::new().expect("tempdir");
        let home_ks = tmp.path().join(".keystave");
        fs::create_dir_all(home_ks.join("themes")).expect("mkdir .keystave/themes");
        fs::write(
            home_ks.join("config.toml"),
            "[vault]\ndefault_theme = \"studio\"\n",
        )
        .expect("config");
        fs::write(home_ks.join("projects.json"), "[]\n").expect("projects.json");
        fs::write(home_ks.join("tray-config.json"), "{}\n").expect("tray-config");
        assert!(
            !is_initialized_vault_dir(tmp.path()),
            "a home directory holding only global ~/.keystave/{{config.toml,projects.json,tray-config.json,themes/}} is not a project vault"
        );

        let proj_dir = tmp.path().join("my-notes");
        Vault::init(&proj_dir).expect("init project");
        assert!(is_initialized_vault_dir(&proj_dir));
        assert!(
            !is_initialized_vault_dir(tmp.path()),
            "initializing ~/my-notes still leaves ~ itself not a vault"
        );
    }

    #[test]
    fn only_the_current_root_reuses_counts_for_one_snapshot() {
        let temp = TempDir::new().unwrap();
        let home = temp.path().join("home");
        let a = temp.path().join("a");
        let b = temp.path().join("b");
        let vault = Vault::init(&a).unwrap();
        Vault::init(&b).unwrap();
        let other = register_project_in_home(&home, &b).unwrap();
        let mut observed = vault.overview().unwrap();
        // Distinct counts prove the list did not reopen A, even before registration.
        observed.total_cases = 12;
        observed.active_nodes = 3;
        observed.falsified_nodes = 2;
        observed.stale_nodes = 1;
        observed.total_principles = 20;
        observed.total_edges = 42;
        for registered in [false, true] {
            if registered {
                register_project_in_home(&home, &a).unwrap();
            }
            let rows = project_list(&home, Some(&a.join(".")), Some(&observed), Listing::Display);
            assert_eq!(rows.len(), 2);
            assert!(rows.contains(&other));
            let row = rows
                .iter()
                .find(|r| r.root_path == canonical_path_string(&a))
                .unwrap();
            assert_eq!(
                (row.case_count, row.node_count, row.edge_count),
                (12, 6, 42)
            );
            let (_, fresh) = vault.overview_with_projects(&home).unwrap();
            assert_eq!(fresh, list_projects_in_home(&home, Some(&a)));
        }
    }

    #[test]
    fn projects_registry_tracks_relocation_and_missing_paths_without_deleting_files() {
        let tmp = TempDir::new().expect("tempdir");
        let ks_home = tmp.path().join("ks-home");
        let proj_a = tmp.path().join("notes-a");
        Vault::init(&proj_a).expect("init proj_a");

        let summary = register_project_in_home(&ks_home, &proj_a).expect("register");
        let pid = summary.project_id.clone();
        assert!(
            pid.starts_with("notes-a-") && pid.len() == "notes-a-".len() + 6,
            "expected notes-a-<6hex>, got {pid}"
        );
        assert!(!summary.path_missing);

        let moved_a = tmp.path().join("notes-a-moved");
        fs::rename(&proj_a, &moved_a).expect("move dir");

        let listed_missing = list_projects_in_home(&ks_home, None);
        assert_eq!(listed_missing.len(), 1);
        assert!(listed_missing[0].path_missing);
        assert_eq!(listed_missing[0].name, "notes-a");

        let relocated = relocate_project_in_home(&ks_home, &pid, &moved_a).expect("relocate");
        assert!(!relocated.path_missing);

        assert!(remove_project_from_home(&ks_home, &pid).expect("remove from list"));
        assert!(list_projects_in_home(&ks_home, None).is_empty());
        assert!(
            moved_a.join(".keystave/project.json").is_file(),
            "removing from registry never deletes project files on disk"
        );

        let cjk_dir = tmp.path().join("读书笔记");
        Vault::init(&cjk_dir).expect("init cjk_dir");
        let cjk_summary = register_project_in_home(&ks_home, &cjk_dir).expect("register cjk");
        assert!(
            cjk_summary.project_id.starts_with("proj-")
                && cjk_summary.project_id.len() == "proj-".len() + 6,
            "pure CJK directory name should generate proj-<6hex>, got {}",
            cjk_summary.project_id
        );
    }
}
