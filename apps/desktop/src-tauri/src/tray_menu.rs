use serde_json::Value;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime};

use crate::brand_icon_bitmaps;

/// Plain-data view of the tray menu derived from a workbench snapshot, so the labels, scope
/// checkmarks, title badge and tooltip can be unit-tested without a running Tauri app.
#[derive(Debug, Clone, PartialEq)]
pub struct TrayMenuModel {
    pub desktop_mounted: bool,
    pub status_header: Option<(String, String)>,
    pub primary_toggle_label: &'static str,
    pub scope_submenu_label: String,
    pub scope_all_checked: bool,
    /// `(menu_id, label, checked)` for each pinnable project scope.
    pub scope_items: Vec<(String, String, bool)>,
    pub title: Option<String>,
    pub tooltip: String,
}

fn str_at<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

impl TrayMenuModel {
    pub fn from_snapshot(snap: &Value, desktop_mounted: bool) -> Self {
        let active_project_id = str_at(snap, "active_project_id").unwrap_or("");
        let projects = snap
            .get("projects")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let project_name = |pid: &str| -> String {
            projects
                .iter()
                .find(|p| str_at(p, "project_id") == Some(pid))
                .and_then(|p| str_at(p, "name"))
                .unwrap_or(pid)
                .to_string()
        };
        let active_project_name = project_name(active_project_id);

        let mut active_cnt = 0usize;
        let mut stale_cnt = 0usize;
        let nodes = snap
            .get("scene")
            .and_then(|s| s.get("nodes"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for n in &nodes {
            if str_at(n, "branch_id").unwrap_or("main") != "main" {
                continue;
            }
            match str_at(n, "status").unwrap_or("active") {
                "stale" => stale_cnt += 1,
                "falsified" => {}
                _ => active_cnt += 1,
            }
        }

        let tray_snap = snap.get("system_tray").cloned().unwrap_or(Value::Null);
        let mcp_calls = tray_snap
            .get("mcp_call_count")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let http_endpoint = str_at(&tray_snap, "builtin_mcp_http_endpoint")
            .unwrap_or("http://127.0.0.1:4319/api/mcp");
        let mcp_project_scope = str_at(&tray_snap, "mcp_project_scope").unwrap_or("all");
        let tray_icon_status_mode = str_at(&tray_snap, "tray_icon_status_mode").unwrap_or("none");
        let tray_menu_show_status = tray_snap
            .get("tray_menu_show_status")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let scope_display_label = if mcp_project_scope == "all" {
            "全部项目 (Agent 自选)".to_string()
        } else {
            format!("{} (固定)", project_name(mcp_project_scope))
        };

        let status_header = tray_menu_show_status.then(|| {
            let mode_line = if desktop_mounted {
                format!("Keystave · 桌面模式 (MCP 调用 {mcp_calls} 次)")
            } else {
                format!("Keystave · 轻量模式 (桌面已释放 · MCP 调用 {mcp_calls} 次)")
            };
            let metrics_line =
                format!("托管: {scope_display_label} · {active_cnt} 有效 / {stale_cnt} 待重验");
            (mode_line, metrics_line)
        });

        let scope_items = projects
            .iter()
            .filter_map(|proj| {
                let pid = str_at(proj, "project_id")?;
                let pname = str_at(proj, "name").unwrap_or(pid);
                Some((
                    format!("tray_scope:{pid}"),
                    format!("{pname} ({pid})"),
                    mcp_project_scope == pid,
                ))
            })
            .collect();

        let title = match tray_icon_status_mode {
            "mode" => Some(if desktop_mounted { "桌面" } else { "MCP" }.to_string()),
            "mcp_calls" => Some(format!("MCP·{mcp_calls}")),
            "stale_nodes" => Some(if stale_cnt > 0 {
                format!("!{stale_cnt}")
            } else {
                "OK".to_string()
            }),
            "project" => Some(if mcp_project_scope == "all" {
                "全部".to_string()
            } else {
                active_project_name.chars().take(6).collect()
            }),
            _ => None,
        };

        let tooltip = format!(
            "Keystave | {} | 托管: {} | {}",
            if desktop_mounted {
                "完整桌面模式"
            } else {
                "轻量模式 (桌面已释放)"
            },
            scope_display_label,
            http_endpoint
        );

        Self {
            desktop_mounted,
            status_header,
            primary_toggle_label: if desktop_mounted {
                "切换为轻量模式 (释放桌面)"
            } else {
                "唤起桌面工作台"
            },
            scope_submenu_label: format!("托管项目: {scope_display_label}"),
            scope_all_checked: mcp_project_scope == "all",
            scope_items,
            title,
            tooltip,
        }
    }

    pub fn build_menu<R: Runtime>(&self, app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
        let menu = Menu::new(app)?;

        if let Some((mode_line, metrics_line)) = &self.status_header {
            menu.append(&MenuItem::with_id(
                app,
                "tray_hdr_mode",
                mode_line,
                false,
                None::<&str>,
            )?)?;
            menu.append(&MenuItem::with_id(
                app,
                "tray_hdr_metrics",
                metrics_line,
                false,
                None::<&str>,
            )?)?;
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }

        menu.append(&MenuItem::with_id(
            app,
            "tray_wake_or_release_toggle",
            self.primary_toggle_label,
            true,
            None::<&str>,
        )?)?;

        let project_submenu = Submenu::new(app, &self.scope_submenu_label, true)?;
        project_submenu.append(&CheckMenuItem::with_id(
            app,
            "tray_scope:all",
            "全部项目 (默认 · 允许 Agent 自主选择)",
            true,
            self.scope_all_checked,
            None::<&str>,
        )?)?;
        project_submenu.append(&PredefinedMenuItem::separator(app)?)?;
        for (id, label, checked) in &self.scope_items {
            project_submenu.append(&CheckMenuItem::with_id(
                app,
                id.as_str(),
                label,
                true,
                *checked,
                None::<&str>,
            )?)?;
        }
        menu.append(&project_submenu)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;

        menu.append(&MenuItem::with_id(
            app,
            "tray_copy_mcp_config",
            "复制 MCP 接入配置",
            true,
            None::<&str>,
        )?)?;
        menu.append(&MenuItem::with_id(
            app,
            "tray_open_mcp_settings",
            "打开设置...",
            true,
            None::<&str>,
        )?)?;
        menu.append(&MenuItem::with_id(
            app,
            "tray_check_updates",
            "检查更新...",
            true,
            None::<&str>,
        )?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        menu.append(&MenuItem::with_id(
            app,
            "tray_quit_app",
            "退出 Keystave",
            true,
            None::<&str>,
        )?)?;
        Ok(menu)
    }
}

/// Renders the two-line KEY / STAVE tray wordmark; lightweight mode adds a small badge dot.
pub fn build_keystave_tray_icon(is_lightweight: bool) -> Image<'static> {
    let width: u32 = brand_icon_bitmaps::KEYSTAVE_TRAY_WIDTH;
    let height: u32 = brand_icon_bitmaps::KEYSTAVE_TRAY_HEIGHT;
    let mut rgba = vec![0u8; (width * height * 4) as usize];

    for y in 0..height {
        for x in 0..width {
            let px = x as f32 + 0.5;
            let py = y as f32 + 0.5;
            let idx_px = (y * width + x) as usize;

            let a_stacked =
                brand_icon_bitmaps::KEYSTAVE_TRAY_STACKED_ALPHA_64X36[idx_px] as f32 / 255.0;
            // Lightweight pure-MCP indicator dot in top-right pocket (clear of centered `KEY`)
            let a_badge = if is_lightweight {
                let d_badge = ((px - 57.8).powi(2) + (py - 6.2).powi(2)).sqrt() - 2.65;
                (0.75 - d_badge).clamp(0.0, 1.0)
            } else {
                0.0
            };

            let a_u8 = (a_stacked.max(a_badge) * 255.0).round() as u8;
            let idx = idx_px * 4;
            // macOS template icons use black RGB + alpha so the menu bar tints them automatically.
            let [r, g, b] = if cfg!(target_os = "macos") {
                [0, 0, 0]
            } else {
                [250, 249, 245]
            };
            rgba[idx..idx + 4].copy_from_slice(&[r, g, b, a_u8]);
        }
    }

    Image::new_owned(rgba, width, height)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_snapshot() -> Value {
        json!({
            "active_project_id": "proj-a",
            "projects": [
                { "project_id": "proj-a", "name": "Alpha Project" },
                { "project_id": "proj-b", "name": "Beta" }
            ],
            "scene": { "nodes": [
                { "status": "active" },
                { "status": "stale" },
                { "status": "stale", "branch_id": "what-if/x" },
                { "status": "falsified" }
            ]},
            "system_tray": {
                "mcp_call_count": 7,
                "builtin_mcp_http_endpoint": "http://127.0.0.1:4320/api/mcp",
                "mcp_project_scope": "proj-b",
                "tray_icon_status_mode": "stale_nodes",
                "tray_menu_show_status": true
            }
        })
    }

    #[test]
    fn tray_model_reflects_scope_counts_and_mode() {
        let model = TrayMenuModel::from_snapshot(&sample_snapshot(), false);
        assert_eq!(model.primary_toggle_label, "唤起桌面工作台");
        assert_eq!(model.scope_submenu_label, "托管项目: Beta (固定)");
        assert!(!model.scope_all_checked);
        assert_eq!(
            model.scope_items,
            vec![
                (
                    "tray_scope:proj-a".into(),
                    "Alpha Project (proj-a)".into(),
                    false
                ),
                ("tray_scope:proj-b".into(), "Beta (proj-b)".into(), true),
            ]
        );
        // Only mainline nodes count: one active, one stale.
        assert_eq!(model.title.as_deref(), Some("!1"));
        let (mode_line, metrics_line) = model.status_header.expect("status header enabled");
        assert!(mode_line.contains("轻量模式") && mode_line.contains("7 次"));
        assert!(metrics_line.contains("1 有效 / 1 待重验"));
        assert!(model.tooltip.ends_with("http://127.0.0.1:4320/api/mcp"));
    }

    #[test]
    fn tray_model_defaults_without_status_header() {
        let model = TrayMenuModel::from_snapshot(&json!({}), true);
        assert_eq!(model.primary_toggle_label, "切换为轻量模式 (释放桌面)");
        assert!(model.scope_all_checked);
        assert!(model.status_header.is_none());
        assert!(model.title.is_none());
    }

    #[test]
    fn tray_icon_is_rgba_wordmark() {
        let icon = build_keystave_tray_icon(true);
        assert_eq!(icon.width(), brand_icon_bitmaps::KEYSTAVE_TRAY_WIDTH);
        assert_eq!(icon.height(), brand_icon_bitmaps::KEYSTAVE_TRAY_HEIGHT);
        assert_eq!(
            icon.rgba().len(),
            (icon.width() * icon.height() * 4) as usize
        );
    }
}
