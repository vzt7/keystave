//! The folder picker can recover a pre-ID project only when its directory
//! still has project markers and the user explicitly submits that directory.
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use anyhow::{ensure, Context, Result};
use serde_json::Value;

use super::{
    is_initialized_vault_dir, project_identity_matches, register_locked, registry,
    require_initialized_project, sanitize_project_slug, write_project_meta_preserving_extra,
    RegisteredProjectEntry,
};
use crate::Vault;

enum Selection {
    Implicit,
    Inspect,
    Repair,
}

/// A moved directory needs an explicit relocation so the editor and assistant
/// can finish or veto pending work for the old binding first.
pub enum DirectoryRegistration {
    Open,
    Switch(String),
    Relocate(String),
}

impl DirectoryRegistration {
    fn without_relocation(self) -> Result<Option<String>> {
        match self {
            Self::Open => Ok(None),
            Self::Switch(id) => Ok(Some(id)),
            Self::Relocate(id) => anyhow::bail!(
                "Project `{id}` moved. Relocate it in Keystave before opening this directory."
            ),
        }
    }
}

/// A project inferred from the working directory cannot authorize repairs.
pub fn check_implicit(home: &Path, root: &Path) -> Result<()> {
    selected(&registry::read_strict(home)?, root, Selection::Implicit)?.without_relocation()?;
    Ok(())
}

pub fn inspect(home: &Path, root: &Path) -> Result<DirectoryRegistration> {
    selected(&registry::read_strict(home)?, root, Selection::Inspect)
}

/// Bind a pick to its canonical location and project identity. Ordinary edits
/// and index rebuilds between selection and confirmation are immaterial.
pub fn inspection_revision(root: &Path) -> Result<String> {
    let path = fs::canonicalize(root)?;
    let dir = path.metadata()?;
    ensure!(dir.is_dir(), "Select a project folder.");
    let initialized = is_initialized_vault_dir(&path);
    let id = if initialized {
        stored_id(&metadata(&path)?)?
    } else {
        None
    };
    let mut revision = blake3::Hasher::new();
    revision.update(&serde_json::to_vec(&(&path, initialized, &id))?);
    if id.is_none() {
        // Fresh and pre-ID directories have no durable project ID to compare.
        let dir = if initialized {
            path.join(".keystave").metadata()?
        } else {
            dir
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            revision.update(&dir.dev().to_le_bytes());
            revision.update(&dir.ino().to_le_bytes());
        }
        #[cfg(not(unix))]
        if let Ok(created) = dir.created() {
            revision.update(&serde_json::to_vec(&created)?);
        }
    }
    Ok(revision.finalize().to_hex().to_string())
}

/// Non-picker callers may still initialize a path that does not exist yet.
pub fn verify_inspection(root: &Path, expected: Option<&str>) -> Result<()> {
    if let Some(expected) = expected {
        ensure!(
            inspection_revision(root).is_ok_and(|current| current == expected),
            "Project folder changed. Select the folder again."
        );
    }
    Ok(())
}

/// Only an intact registration can be opened by ID. An old directory with
/// missing identity follows the existing-project path in the picker.
pub fn switchable_id(home: &Path, root: &Path) -> Result<Option<String>> {
    inspect(home, root)?.without_relocation()
}

/// Recheck the submitted directory under the registry lock, including when
/// a valid inspection preceded a relocation or replacement.
pub fn open_registered(home: &Path, root: &Path) -> Result<Option<String>> {
    let registry = registry::Registry::open(home)?;
    registerable_id(&registry.entries, root)
}

/// The desktop may register a new directory, but mounting an existing path
/// cannot reassign its ID. Share the same lock through first registration.
pub fn mount(home: &Path, root: &Path) -> Result<String> {
    let mut registry = registry::Registry::open(home)?;
    if let Some(id) = registerable_id(&registry.entries, root)? {
        return Ok(id);
    }
    Ok(register_locked(&mut registry, root)?.project_id)
}

pub(super) fn registerable_id(
    entries: &[RegisteredProjectEntry],
    root: &Path,
) -> Result<Option<String>> {
    selected(entries, root, Selection::Repair)?.without_relocation()
}

fn selected(
    entries: &[RegisteredProjectEntry],
    root: &Path,
    selection: Selection,
) -> Result<DirectoryRegistration> {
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
        // An actual copy has a healthy original. Only a stored ID (never
        // the folder name) can connect an unregistered path to a lost one.
        if is_initialized_vault_dir(root) {
            let fields = metadata(root)?;
            if let Some(id) = stored_id(&fields)? {
                if let Some(old) = entries.iter().find(|row| row.project_id == id) {
                    if !project_identity_matches(Path::new(&old.path), &id) {
                        return Ok(DirectoryRegistration::Relocate(id));
                    }
                }
            }
        }
        return Ok(DirectoryRegistration::Open);
    };
    ensure!(matches.next().is_none(), "Ambiguous project registration.");
    // A failed replay must leave the pick valid for a retry. In particular a
    // legacy directory at its original path must not gain an ID on failure.
    if matches!(selection, Selection::Repair) {
        if let Some(id) = registered(row, root, Selection::Inspect)? {
            return Ok(DirectoryRegistration::Switch(id));
        }
        let revision = inspection_revision(root)?;
        prepare_vault(root, Some(&row.mode), |vault| {
            vault.overview()?;
            Ok(())
        })?;
        verify_inspection(root, Some(&revision))?;
    }
    match registered(row, root, selection)? {
        Some(id) => Ok(DirectoryRegistration::Switch(id)),
        None => Ok(DirectoryRegistration::Open),
    }
}

/// Replay under the mode that the recovered project will use. The temporary
/// default applies only to metadata without a mode and is never saved to config.
pub fn prepare_vault<T>(
    root: &Path,
    fallback_mode: Option<&str>,
    prepare: impl FnOnce(&mut Vault) -> Result<T>,
) -> Result<(Vault, T)> {
    let mut vault = Vault::open(root)?;
    let previous_mode = vault.config.vault.default_mode.clone();
    if let Some(mode) = fallback_mode.map(str::trim).filter(|mode| !mode.is_empty()) {
        if !metadata(root)?.contains_key("mode") {
            vault.config.vault.default_mode = mode.to_owned();
        }
    }
    vault.sync_all()?;
    let prepared = prepare(&mut vault)?;
    vault.config.vault.default_mode = previous_mode;
    Ok((vault, prepared))
}

fn metadata(root: &Path) -> Result<serde_json::Map<String, Value>> {
    let meta = root.join(".keystave/project.json");
    match fs::symlink_metadata(&meta) {
        Ok(stat) => {
            ensure!(stat.is_file(), "Invalid project.json");
            serde_json::from_slice::<serde_json::Map<String, Value>>(&fs::read(meta)?)
                .context("Invalid project.json")
        }
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(Default::default()),
        Err(err) => Err(err.into()),
    }
}

fn stored_id(fields: &serde_json::Map<String, Value>) -> Result<Option<String>> {
    let Some(id) = fields.get("project_id") else {
        return Ok(None);
    };
    let id = id.as_str().context("Invalid project.json")?.trim();
    if id.is_empty() {
        return Ok(None);
    }
    let slug = sanitize_project_slug(id, "");
    ensure!(!slug.is_empty(), "Invalid project ID.");
    Ok(Some(slug))
}

pub(super) fn needs_relocation(row: &RegisteredProjectEntry, root: &Path) -> bool {
    registered(row, root, Selection::Inspect).is_err()
}

pub(super) fn check_relocation(
    row: &RegisteredProjectEntry,
    root: &Path,
    reopen: bool,
) -> Result<bool> {
    let previous = Path::new(&row.path);
    ensure!(
        !project_identity_matches(previous, &row.project_id) || fs::canonicalize(previous)? == root,
        "The registered project is available again. Select the folder again."
    );
    // A project picked by its matching ID cannot turn into an anonymous
    // legacy folder between inspection and the user's confirmation.
    let id = registered(
        row,
        root,
        if reopen {
            Selection::Implicit
        } else {
            Selection::Inspect
        },
    )?;
    Ok(id.is_some())
}

pub(super) fn finish_relocation(
    row: &RegisteredProjectEntry,
    root: &Path,
    identified: bool,
) -> Result<()> {
    if !check_relocation(row, root, identified)? {
        registered(row, root, Selection::Repair)?;
    }
    Ok(())
}

fn registered(
    row: &RegisteredProjectEntry,
    root: &Path,
    selection: Selection,
) -> Result<Option<String>> {
    ensure!(
        sanitize_project_slug(&row.project_id, "") == row.project_id,
        "Invalid project registration."
    );
    require_initialized_project(root)?;
    let fields = metadata(root)?;
    let field = |key: &str| {
        fields
            .get(key)
            .map(|value| value.as_str().context("Invalid project.json"))
            .transpose()
    };
    if let Some(id) = stored_id(&fields)? {
        ensure!(
            id == row.project_id,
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
