//! Shared active project, MCP scope and tray preferences stored in tray-config.json.

use std::fs;
use std::path::Path;

use anyhow::Result;
use serde_json::{json, Value};

use super::{effective_ks_home_for_vault, is_initialized_vault_dir};

pub fn read_mcp_tray_config_in_home(ks_home: &Path) -> (String, Option<String>, String, bool) {
    let cfg_path = ks_home.join("tray-config.json");
    if let Ok(raw) = fs::read_to_string(&cfg_path) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            let scope = val
                .get("mcp_project_scope")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("all")
                .to_string();
            let active_project_id = val
                .get("active_project_id")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty() && *s != "all")
                .map(String::from);
            let icon_mode = val
                .get("tray_icon_status_mode")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| {
                    matches!(
                        *s,
                        "none" | "mode" | "mcp_calls" | "stale_nodes" | "project"
                    )
                })
                .unwrap_or("none")
                .to_string();
            let menu_status = val
                .get("tray_menu_show_status")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            return (scope, active_project_id, icon_mode, menu_status);
        }
    }
    ("all".to_string(), None, "none".to_string(), false)
}

pub fn write_mcp_tray_config_in_home(
    ks_home: &Path,
    mcp_project_scope: &str,
    active_project_id: Option<&str>,
    tray_icon_status_mode: &str,
    tray_menu_show_status: bool,
) -> Result<()> {
    crate::vault::ensure_private_dir(ks_home)?;
    let (_, prev_active, _, _) = read_mcp_tray_config_in_home(ks_home);
    let effective_active = match active_project_id {
        Some("") => String::new(),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed == "all" {
                prev_active.unwrap_or_default()
            } else {
                trimmed.to_string()
            }
        }
        None => prev_active.unwrap_or_default(),
    };
    let payload = json!({
        "mcp_project_scope": mcp_project_scope,
        "active_project_id": effective_active,
        "tray_icon_status_mode": tray_icon_status_mode,
        "tray_menu_show_status": tray_menu_show_status,
    });
    let serialized = serde_json::to_string_pretty(&payload)?;
    crate::vault::write_private_file_atomic(
        &ks_home.join("tray-config.json"),
        format!("{serialized}\n").as_bytes(),
    )?;
    Ok(())
}

pub fn update_active_project_id_in_home(ks_home: &Path, active_project_id: &str) -> Result<()> {
    let (scope, _, icon_mode, menu_status) = read_mcp_tray_config_in_home(ks_home);
    write_mcp_tray_config_in_home(
        ks_home,
        &scope,
        Some(active_project_id),
        &icon_mode,
        menu_status,
    )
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
