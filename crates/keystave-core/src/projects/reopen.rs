//! The folder picker can recover a pre-ID project only when its directory
//! still has project markers and the user explicitly submits that directory.
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use anyhow::{ensure, Context, Result};
use serde_json::Value;

use super::{
    register_locked, registry, require_initialized_project, sanitize_project_slug,
    write_project_meta_preserving_extra, RegisteredProjectEntry,
};
use crate::Vault;

enum Selection {
    Implicit,
    Inspect,
    Repair,
}

/// A project inferred from the working directory cannot authorize repairs.
pub fn check_implicit(home: &Path, root: &Path) -> Result<()> {
    selected(&registry::read_strict(home)?, root, Selection::Implicit)?;
    Ok(())
}

/// Only an intact registration can be opened by ID. An old directory with
/// missing identity follows the existing-project path in the picker.
pub fn switchable_id(home: &Path, root: &Path) -> Result<Option<String>> {
    selected(&registry::read_strict(home)?, root, Selection::Inspect)
}

/// Recheck the submitted directory under the registry lock, including when
/// a valid inspection preceded a relocation or replacement.
pub fn open_registered(home: &Path, root: &Path) -> Result<Option<String>> {
    let registry = registry::Registry::open(home)?;
    selected(&registry.entries, root, Selection::Repair)
}

/// The desktop may register a new directory, but mounting an existing path
/// cannot reassign its ID. Share the same lock through first registration.
pub fn mount(home: &Path, root: &Path) -> Result<String> {
    let mut registry = registry::Registry::open(home)?;
    if let Some(id) = selected(&registry.entries, root, Selection::Repair)? {
        return Ok(id);
    }
    Ok(register_locked(&mut registry, root)?.project_id)
}

fn selected(
    entries: &[RegisteredProjectEntry],
    root: &Path,
    selection: Selection,
) -> Result<Option<String>> {
    // Canonicalize the parent when the selected directory itself has moved.
    // On macOS a missing /var/... directory may be registered as /private/var/...
    let absolute = std::path::absolute(root)?;
    let candidate = absolute.ancestors().find_map(|ancestor| {
        let mut resolved = fs::canonicalize(ancestor).ok()?;
        if ancestor != absolute {
            resolved.push(absolute.strip_prefix(ancestor).ok()?);
        }
        Some(resolved)
    });
    let path = candidate.as_deref().unwrap_or(&absolute);
    let mut matches = entries.iter().filter(|row| {
        let registered = Path::new(&row.path);
        registered == absolute
            || registered == path
            || fs::canonicalize(registered).is_ok_and(|p| p == path)
    });
    let Some(row) = matches.next() else {
        return Ok(None);
    };
    ensure!(
        matches.next().is_none() && sanitize_project_slug(&row.project_id, "") == row.project_id,
        "Invalid or ambiguous project registration."
    );
    require_initialized_project(root)?;
    let meta = root.join(".keystave/project.json");
    let fields = match fs::symlink_metadata(&meta) {
        Ok(stat) => {
            ensure!(stat.is_file(), "Invalid project.json");
            serde_json::from_slice::<serde_json::Map<String, Value>>(&fs::read(meta)?)
                .context("Invalid project.json")?
        }
        Err(err) if err.kind() == ErrorKind::NotFound => Default::default(),
        Err(err) => return Err(err.into()),
    };
    let field = |key: &str| {
        fields
            .get(key)
            .map(|value| value.as_str().context("Invalid project.json"))
            .transpose()
    };
    if let Some(id) = field("project_id")?.filter(|id| !id.trim().is_empty()) {
        ensure!(
            sanitize_project_slug(id, "") == row.project_id,
            "Selected directory no longer matches the registered project."
        );
        return Ok(Some(row.project_id.clone()));
    }

    ensure!(
        !matches!(selection, Selection::Implicit),
        "Select this project directory to recover its missing ID."
    );
    let name = field("name")?.unwrap_or(&row.name);
    let stored_mode = field("mode")?;
    let mode = stored_mode.unwrap_or(&row.mode);
    let description = field("description")?.unwrap_or(&row.description);
    // The config's default may differ from the last mode in the registry.
    if stored_mode.is_none() && !mode.trim().is_empty() {
        ensure!(
            !Vault::mode_uses_newer_schema(root, mode.trim()),
            "The registered mode uses a newer schema."
        );
    }
    if matches!(selection, Selection::Inspect) {
        Vault::ensure_project_format_writable(root)?;
        return Ok(None);
    }
    write_project_meta_preserving_extra(root, &row.project_id, name, mode, description)?;
    Ok(Some(row.project_id.clone()))
}
