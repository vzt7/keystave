//! Canonical project IDs and project.json I/O shared with vault initialization and undo.

use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};

use crate::{KeystaveError, Result};

pub fn sanitize_project_slug(raw: &str, fallback: &str) -> String {
    let mut clean = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for c in raw.chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            clean.push(c.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !clean.is_empty() {
            clean.push('-');
            prev_dash = true;
        }
    }
    let trimmed = clean.trim_matches('-');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Generates an internal unique `project_id` (`<ascii-slug-prefix>-<6-char-hex>`, or
/// `proj-<6-char-hex>` when `folder_name` contains no ASCII alphanumeric characters).
pub fn generate_unique_project_id(folder_name: &str) -> String {
    let raw_prefix = sanitize_project_slug(folder_name, "proj");
    let prefix: String = raw_prefix.chars().take(24).collect();
    let prefix = prefix.trim_end_matches('-');
    let prefix = if prefix.is_empty() { "proj" } else { prefix };
    let rand_hex = &uuid::Uuid::new_v4().simple().to_string()[..6];
    format!("{prefix}-{rand_hex}")
}

/// A missing or malformed document is tolerated for discovery. Writes always
/// parse the previous bytes strictly so they cannot silently erase fields.
pub(crate) fn read_project_metadata(root: &Path) -> Value {
    fs::read_to_string(root.join(".keystave/project.json"))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn resolve_vault_project_id_from_root(vault_root: &Path) -> String {
    let meta = read_project_metadata(vault_root);
    let id = meta
        .get("project_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| vault_root.file_name().and_then(|s| s.to_str()))
        .unwrap_or("project");
    sanitize_project_slug(id, "project")
}

/// Writes `<project_root>/.keystave/project.json`, preserving unknown top-level keys from any
/// existing JSON object and stamping `"keystave": { "format": PROJECT_FORMAT, "written_by": ... }`.
/// Refuses to overwrite a file written by a newer `keystave.format` version.
pub fn write_project_meta_preserving_extra(
    project_root: &Path,
    project_id: &str,
    name: &str,
    mode: &str,
    description: &str,
) -> anyhow::Result<()> {
    crate::Vault::ensure_project_format_writable(project_root)?;
    let ks_dir = project_root.join(".keystave");
    fs::create_dir_all(&ks_dir)?;
    let meta_path = ks_dir.join("project.json");
    let previous = match fs::read_to_string(&meta_path) {
        Ok(raw) => Some(raw),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let text = render_project_meta_preserving_extra(
        previous.as_deref(),
        project_id,
        name,
        mode,
        description,
    )?;
    crate::vault::atomic_write_string(&meta_path, &text)?;
    Ok(())
}

/// Render from the exact bytes captured for undo, without reading or writing the file again.
pub(crate) fn render_project_meta_preserving_extra(
    previous: Option<&str>,
    project_id: &str,
    name: &str,
    mode: &str,
    description: &str,
) -> Result<String> {
    let mut obj = stamped_project_metadata(previous)?;
    obj.insert("project_id".to_string(), json!(project_id));
    obj.insert("name".to_string(), json!(name));
    obj.insert("mode".to_string(), json!(mode));
    obj.insert("description".to_string(), json!(description));
    Ok(format!("{}\n", serde_json::to_string_pretty(&obj)?))
}

/// Use the same before-image as undo. Opening a second vault to discover
/// these fields would also read the index during an active write batch.
pub(crate) fn render_project_mode(previous: Option<&str>, mode: &str) -> Result<String> {
    let mut obj = stamped_project_metadata(previous)?;
    for field in ["project_id", "name"] {
        if obj
            .get(field)
            .and_then(Value::as_str)
            .is_none_or(|s| s.trim().is_empty())
        {
            obj.insert(field.to_string(), json!("project"));
        }
    }
    if !obj.get("description").is_some_and(Value::is_string) {
        obj.insert("description".to_string(), json!(""));
    }
    obj.insert("mode".to_string(), json!(mode));
    Ok(format!("{}\n", serde_json::to_string_pretty(&obj)?))
}

fn stamped_project_metadata(previous: Option<&str>) -> Result<Map<String, Value>> {
    let mut obj = previous
        .map(serde_json::from_str::<Map<String, Value>>)
        .transpose()?
        .unwrap_or_default();
    let existing_format = obj
        .get("keystave")
        .and_then(|v| v.get("format"))
        .and_then(Value::as_u64)
        .unwrap_or(1);
    if existing_format > u64::from(crate::PROJECT_FORMAT) {
        return Err(KeystaveError::InvalidInput(format!(
            "Refusing to overwrite project.json written by newer format {} (supported <= {})",
            existing_format,
            crate::PROJECT_FORMAT
        )));
    }
    let mut ks_meta = obj
        .remove("keystave")
        .and_then(|v| match v {
            Value::Object(m) => Some(m),
            _ => None,
        })
        .unwrap_or_default();
    ks_meta.insert("format".to_string(), json!(crate::PROJECT_FORMAT));
    ks_meta.insert("written_by".to_string(), json!(env!("CARGO_PKG_VERSION")));
    obj.insert("keystave".to_string(), Value::Object(ks_meta));
    Ok(obj)
}
