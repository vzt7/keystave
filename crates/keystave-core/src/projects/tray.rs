//! Shared active project, MCP scope and tray preferences stored in tray-config.json.

use std::fs;
use std::path::Path;

use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};

use super::{effective_ks_home_for_vault, is_initialized_vault_dir};

fn fields(doc: &Value) -> (String, Option<String>, String, bool) {
    let text = |key: &str| {
        doc.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    let scope = text("mcp_project_scope").unwrap_or("all");
    let active = text("active_project_id").filter(|s| *s != "all");
    let icon = text("tray_icon_status_mode")
        .filter(|s| {
            matches!(
                *s,
                "none" | "mode" | "mcp_calls" | "stale_nodes" | "project"
            )
        })
        .unwrap_or("none");
    let status = doc
        .get("tray_menu_show_status")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    (
        scope.to_owned(),
        active.map(str::to_owned),
        icon.to_owned(),
        status,
    )
}

/// Best-effort display values only. Routing must distinguish a missing file
/// (legacy defaults) from an unreadable selection.
pub fn read_mcp_tray_config_in_home(ks_home: &Path) -> (String, Option<String>, String, bool) {
    try_read_mcp_tray_config_in_home(ks_home).unwrap_or_else(|_| fields(&Value::Null))
}

/// Selection, polling and MCP must agree on the entire document.
pub fn try_read_mcp_tray_config_in_home(
    home: &Path,
) -> Result<(String, Option<String>, String, bool)> {
    Ok(fields(&document(&home.join("tray-config.json"))?))
}

fn document(path: &Path) -> Result<Value> {
    let doc: Value = match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).context("Invalid tray-config.json")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({
            "active_project_id": "", "mcp_project_scope": "all",
            "tray_icon_status_mode": "none", "tray_menu_show_status": false,
        }),
        Err(e) => return Err(e).context("Cannot read tray-config.json"),
    };
    ensure!(
        doc.is_object()
            && [
                "active_project_id",
                "mcp_project_scope",
                "tray_icon_status_mode"
            ]
            .iter()
            .all(|key| doc.get(*key).is_none_or(Value::is_string))
            && doc
                .get("tray_menu_show_status")
                .is_none_or(Value::is_boolean),
        "Unsupported tray-config.json"
    );
    Ok(doc)
}

// Every writer shares this stable sibling lock. Replacing the JSON file
// atomically alone cannot protect two independent read-modify-write cycles.
fn edit(home: &Path, change: impl FnOnce(&mut Value) -> Result<()>) -> Result<()> {
    crate::vault::ensure_private_dir(home)?;
    let lock = fs::File::options()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(home.join("tray-config.json.lock"))?;
    lock.lock()?;
    let path = home.join("tray-config.json");
    let mut doc = document(&path)?;
    let before = doc.clone();
    change(&mut doc)?;
    if doc != before || !path.try_exists()? {
        let serialized = serde_json::to_string_pretty(&doc)?;
        crate::vault::write_private_file_atomic(&path, format!("{serialized}\n").as_bytes())?;
    }
    Ok(())
}

/// Update only fields selected by the current action. Unknown fields and
/// settings changed in another window survive project switches.
pub fn update_tray_settings_in_home(
    home: &Path,
    scope: Option<&str>,
    active: Option<&str>,
    icon: Option<&str>,
    status: Option<bool>,
) -> Result<()> {
    edit(home, |doc| {
        if let Some(scope) = scope {
            doc["mcp_project_scope"] = json!(scope);
        }
        if let Some(raw) = active {
            let id = raw.trim();
            if raw.is_empty() || (!id.is_empty() && id != "all") {
                doc["active_project_id"] = json!(id);
            }
        }
        if let Some(icon) = icon {
            doc["tray_icon_status_mode"] = json!(icon);
        }
        if let Some(status) = status {
            doc["tray_menu_show_status"] = json!(status);
        }
        Ok(())
    })
}

pub fn write_mcp_tray_config_in_home(
    ks_home: &Path,
    mcp_project_scope: &str,
    active_project_id: Option<&str>,
    tray_icon_status_mode: &str,
    tray_menu_show_status: bool,
) -> Result<()> {
    update_tray_settings_in_home(
        ks_home,
        Some(mcp_project_scope),
        active_project_id,
        Some(tray_icon_status_mode),
        Some(tray_menu_show_status),
    )
}

pub fn update_active_project_id_in_home(ks_home: &Path, active_project_id: &str) -> Result<()> {
    update_tray_settings_in_home(ks_home, None, Some(active_project_id), None, None)
}

pub(crate) fn select_after_tool(
    home: &Path,
    previous: Option<&str>,
    target: &str,
    root: &Path,
) -> Result<()> {
    edit(home, |doc| {
        let (scope, active, ..) = fields(doc);
        ensure!(
            scope == "all"
                && active.as_deref() == previous
                && super::resolve_registered_project(home, target)
                    .and_then(|path| fs::canonicalize(path).ok())
                    .as_deref()
                    == Some(root),
            "The project selection changed while the tool was running."
        );
        doc["active_project_id"] = json!(target);
        Ok(())
    })
}

pub(super) fn forget_project(
    home: &Path,
    removed: &str,
    next: Option<&str>,
    save: impl FnOnce() -> Result<()>,
) -> Result<()> {
    edit(home, |doc| {
        let (scope, active, ..) = fields(doc);
        if active.as_deref() == Some(removed) {
            doc["active_project_id"] = json!(next.unwrap_or_default());
        }
        if scope == removed {
            doc["mcp_project_scope"] = json!("all");
        }
        save()
    })
}

pub fn read_workspace_mcp_tray_config(
    vault_or_home: &Path,
) -> (String, Option<String>, String, bool) {
    let ks_home = if is_initialized_vault_dir(vault_or_home) {
        effective_ks_home_for_vault(vault_or_home)
    } else {
        vault_or_home.to_path_buf()
    };
    read_mcp_tray_config_in_home(&ks_home)
}

pub fn write_workspace_mcp_tray_config(
    vault_or_home: &Path,
    mcp_project_scope: &str,
    active_project_id: Option<&str>,
    tray_icon_status_mode: &str,
    tray_menu_show_status: bool,
) -> Result<()> {
    let ks_home = if is_initialized_vault_dir(vault_or_home) {
        effective_ks_home_for_vault(vault_or_home)
    } else {
        vault_or_home.to_path_buf()
    };
    write_mcp_tray_config_in_home(
        &ks_home,
        mcp_project_scope,
        active_project_id,
        tray_icon_status_mode,
        tray_menu_show_status,
    )
}

pub fn update_workspace_active_project_id(
    vault_or_home: &Path,
    active_project_id: &str,
) -> Result<()> {
    let ks_home = if is_initialized_vault_dir(vault_or_home) {
        effective_ks_home_for_vault(vault_or_home)
    } else {
        vault_or_home.to_path_buf()
    };
    update_active_project_id_in_home(&ks_home, active_project_id)
}
