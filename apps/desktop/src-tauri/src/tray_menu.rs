use keystave_core::{list_projects_in_home, ProjectSummary};
use keystave_desktop_tauri::TauriHostBridge;
use keystave_renderer::SystemTrayStatusSnapshot;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime};

use crate::brand_icon_bitmaps;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayWindow {
    Desktop,
    BackgroundExtraction,
    Lightweight,
}

/// Plain-data view of the tray menu derived from the live workbench, so the labels, scope
/// checkmarks, title badge and tooltip can be unit-tested without a running Tauri app.
#[derive(Debug, Clone, PartialEq)]
pub struct TrayMenuModel {
    pub window: TrayWindow,
    pub status_header: Option<(String, String)>,
    pub primary_toggle_label: &'static str,
    pub scope_submenu_label: String,
    pub scope_all_checked: bool,
    /// `(menu_id, label, checked)` for each pinnable project scope.
    pub scope_items: Vec<(String, String, bool)>,
    pub title: Option<String>,
    pub tooltip: String,
}

impl TrayMenuModel {
    pub fn from_bridge(bridge: &TauriHostBridge, window: TrayWindow) -> Self {
        // Use the regular revision poll for external edits, project changes and watcher
        // rearming. Read all menu inputs together from the resulting live controller.
        let inputs = bridge.snapshot_revisions().and_then(|_| {
            bridge.with_controller(|wb| {
                let tray = wb.resolve_system_tray_snapshot();
                let mut active = 0;
                let mut stale = 0;
                if tray.tray_menu_show_status || tray.tray_icon_status_mode == "stale_nodes" {
                    for node in &wb.current_scene.nodes {
                        if node.branch_id != "main" {
                            continue;
                        }
                        match node.status.as_str() {
                            "stale" => stale += 1,
                            "falsified" => {}
                            _ => active += 1,
                        }
                    }
                }
                let projects = list_projects_in_home(&wb.home_dir, wb.active_project_root());
                Ok((
                    wb.active_project_id.clone(),
                    projects,
                    tray,
                    (active, stale),
                ))
            })
        });
        match inputs {
            Ok((id, projects, tray, counts)) => {
                Self::from_parts(&id, &projects, Some(&tray), counts, window)
            }
            Err(_) => Self::from_parts("", &[], None, (0, 0), window),
        }
    }

    fn from_parts(
        active_project_id: &str,
        projects: &[ProjectSummary],
        tray: Option<&SystemTrayStatusSnapshot>,
        (active_cnt, stale_cnt): (usize, usize),
        window: TrayWindow,
    ) -> Self {
        let project_name = |pid: &str| {
            projects
                .iter()
                .find(|p| p.project_id == pid)
                .map_or_else(|| pid.to_owned(), |p| p.name.clone())
        };
        let active_project_name = project_name(active_project_id);
        let mcp_calls = tray.map_or(0, |t| t.mcp_call_count);
        let http_endpoint = tray.map_or("http://127.0.0.1:4319/api/mcp", |t| {
            t.builtin_mcp_http_endpoint.as_str()
        });
        let mcp_project_scope = tray.map_or("all", |t| t.mcp_project_scope.as_str());
        let tray_icon_status_mode = tray.map_or("none", |t| t.tray_icon_status_mode.as_str());
        let tray_menu_show_status = tray.is_some_and(|t| t.tray_menu_show_status);

        let scope_display_label = if mcp_project_scope == "all" {
            "全部项目 (Agent 自选)".to_string()
        } else {
            format!("{} (固定)", project_name(mcp_project_scope))
        };

        let status_header = tray_menu_show_status.then(|| {
            let mode_line = match window {
                TrayWindow::Desktop => format!("Keystave 桌面模式（MCP 调用 {mcp_calls} 次）"),
                TrayWindow::BackgroundExtraction => {
                    format!("Keystave 后台自动提炼（MCP 调用 {mcp_calls} 次）")
                }
                TrayWindow::Lightweight => {
                    format!("Keystave 轻量模式（桌面已释放，MCP 调用 {mcp_calls} 次）")
                }
            };
            let metrics_line =
                format!("托管：{scope_display_label}，{active_cnt} 有效 / {stale_cnt} 待复核");
            (mode_line, metrics_line)
        });

        let scope_items = projects
            .iter()
            .map(|project| {
                let pid = project.project_id.as_str();
                (
                    format!("tray_scope:{pid}"),
                    format!("{} ({pid})", project.name),
                    mcp_project_scope == pid,
                )
            })
            .collect();

        let title = match tray_icon_status_mode {
            "mode" => Some(
                match window {
                    TrayWindow::Desktop => "桌面",
                    TrayWindow::BackgroundExtraction => "提炼",
                    TrayWindow::Lightweight => "MCP",
                }
                .to_string(),
            ),
            "mcp_calls" => Some(format!("MCP {mcp_calls}")),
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
            match window {
                TrayWindow::Desktop => "完整桌面模式",
                TrayWindow::BackgroundExtraction => "后台自动提炼",
                TrayWindow::Lightweight => "轻量模式 (桌面已释放)",
            },
            scope_display_label,
            http_endpoint
        );

        Self {
            window,
            status_header,
            primary_toggle_label: match window {
                TrayWindow::Desktop => "切换为轻量模式 (释放桌面)",
                TrayWindow::BackgroundExtraction => "返回桌面窗口（自动提炼已开）",
                TrayWindow::Lightweight => "唤起桌面窗口",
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
            "全部项目（默认，允许 Agent 自主选择）",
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
    use keystave_core::{register_project_in_home, Vault};
    use keystave_renderer::write_project_meta_json;
    use tempfile::TempDir;

    #[test]
    fn tray_model_reflects_scope_counts_and_mode() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("home");
        let first = tmp.path().join("a");
        let second = tmp.path().join("b");
        Vault::init(&first).unwrap();
        Vault::init_bare(&second).unwrap();
        write_project_meta_json(&first, "proj-a", "Alpha Project", "decision_os", "").unwrap();
        write_project_meta_json(&second, "proj-b", "Beta", "decision_os", "").unwrap();
        let bridge = TauriHostBridge::open_workspace(home.clone(), Some(&first), 640, 360).unwrap();
        register_project_in_home(&home, &second).unwrap();
        bridge
            .with_controller(|wb| {
                wb.mcp_call_count = 7;
                wb.http_port = 4320;
                wb.mcp_project_scope = "proj-b".into();
                wb.tray_icon_status_mode = "stale_nodes".into();
                wb.tray_menu_show_status = true;
                let sample = wb.current_scene.nodes[0].clone();
                wb.current_scene.nodes.clear();
                for (branch, status) in [
                    ("main", "active"),
                    ("main", "stale"),
                    ("what-if/x", "stale"),
                    ("main", "falsified"),
                ] {
                    let mut node = sample.clone();
                    node.branch_id = branch.into();
                    node.status = status.into();
                    wb.current_scene.nodes.push(node);
                }
                Ok(())
            })
            .unwrap();
        let model = TrayMenuModel::from_bridge(&bridge, TrayWindow::Lightweight);
        assert_eq!(model.primary_toggle_label, "唤起桌面窗口");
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
        assert!(metrics_line.contains("1 有效 / 1 待复核"));
        assert!(model.tooltip.ends_with("http://127.0.0.1:4320/api/mcp"));
        bridge
            .with_controller(|wb| {
                wb.tray_menu_show_status = false;
                Ok(())
            })
            .unwrap();
        let badge = TrayMenuModel::from_bridge(&bridge, TrayWindow::Desktop);
        assert!(badge.status_header.is_none());
        assert_eq!(badge.title.as_deref(), Some("!1"));
    }

    #[test]
    fn tray_syncs_external_changes_without_building_a_hud_frame() {
        let tmp = TempDir::new().unwrap();
        let mut writer = Vault::init_bare(tmp.path()).unwrap();
        let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
        bridge
            .with_controller(|wb| {
                wb.tray_menu_show_status = true;
                assert_eq!(wb.last_frame.node_count, 0);
                Ok(())
            })
            .unwrap();
        writer
            .write_case_template("cases/external.md", |id| {
                format!("---\ncase_id: external\ntitle: External\n---\n\n- [fact] #{id} External edit\n")
            })
            .unwrap();
        let model = TrayMenuModel::from_bridge(&bridge, TrayWindow::Desktop);
        assert!(model.status_header.unwrap().1.contains("1 有效 / 0 待复核"));
        bridge
            .with_controller(|wb| {
                assert_eq!(wb.current_scene.nodes.len(), 1);
                assert_eq!(wb.last_frame.node_count, 0);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn tray_model_defaults_without_status_header() {
        let model = TrayMenuModel::from_parts("", &[], None, (0, 0), TrayWindow::Desktop);
        assert_eq!(model.primary_toggle_label, "切换为轻量模式 (释放桌面)");
        assert!(model.scope_all_checked);
        assert!(model.status_header.is_none());
        assert!(model.title.is_none());
        let hidden =
            TrayMenuModel::from_parts("", &[], None, (0, 0), TrayWindow::BackgroundExtraction);
        assert!(hidden.primary_toggle_label.contains("返回桌面窗口"));
        assert!(hidden.tooltip.contains("后台自动提炼"));
        assert!(!hidden.tooltip.contains("释放"));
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
