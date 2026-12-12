#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Keystave desktop host.
//!
//! Run modes, chosen before Tauri is initialised:
//! * `--mcp`: stdio MCP server for agents that spawn this binary;
//! * `--once`: open the vault, print a status line and exit;
//! * `--headless-http`: loopback MCP-over-HTTP endpoint only, no window or tray;
//! * default: Tauri v2 workbench window + menu-bar tray + MCP HTTP endpoint;
//!   `--lightweight` starts tray-only with the webview released.

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, Result};
use keystave_desktop_tauri::TauriHostBridge;
use serde_json::json;

mod agent_sessions;
mod app_updater;
mod brand_icon_bitmaps;
mod byok_proxy;
mod desktop_shell;
#[cfg(target_os = "macos")]
mod macos_dock_icon;
mod mcp_http;
mod model_catalog;
mod open_targets;
mod plugin_storage;
mod tray_menu;

#[derive(Debug, Clone, PartialEq)]
struct CliArgs {
    vault_path: Option<PathBuf>,
    port: u16,
    run_once: bool,
    run_stdio_mcp: bool,
    start_lightweight: bool,
    headless_http: bool,
    quiet_banner: bool,
    dev_url: Option<String>,
}

impl Default for CliArgs {
    fn default() -> Self {
        Self {
            vault_path: None,
            port: mcp_http::DEFAULT_MCP_HTTP_PORT,
            run_once: false,
            run_stdio_mcp: false,
            start_lightweight: false,
            headless_http: false,
            quiet_banner: false,
            dev_url: None,
        }
    }
}

fn parse_args(args: impl IntoIterator<Item = String>) -> CliArgs {
    let mut cli = CliArgs::default();
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--vault" => {
                if let Some(v) = args.next() {
                    if !v.is_empty() {
                        cli.vault_path = Some(PathBuf::from(v));
                    }
                }
            }
            "--port" => {
                if let Some(v) = args.next() {
                    cli.port = v.parse().unwrap_or(mcp_http::DEFAULT_MCP_HTTP_PORT);
                }
            }
            "--dev-url" => cli.dev_url = args.next(),
            "--quiet-banner" => cli.quiet_banner = true,
            "--once" => cli.run_once = true,
            "--mcp" => cli.run_stdio_mcp = true,
            "--lightweight" | "--headless-mcp" => cli.start_lightweight = true,
            "--headless-http" | "--no-window" => cli.headless_http = true,
            _ => {}
        }
    }
    cli
}

fn resolve_desktop_home_dir() -> PathBuf {
    keystave_core::resolve_keystave_home_dir().unwrap_or_else(|| PathBuf::from(".keystave"))
}

fn main() -> Result<()> {
    let cli = parse_args(std::env::args().skip(1));

    if cli.run_stdio_mcp {
        let vault_path =
            keystave_core::resolve_default_workspace_vault_path(cli.vault_path.as_deref())
                .context(
                    "No active Keystave project directory configured. Pass `--vault <dir>` or open a project folder in Keystave first.",
                )?;
        return keystave_core::run_mcp_stdio(&vault_path);
    }

    let home_dir = resolve_desktop_home_dir();
    let bridge = Arc::new(TauriHostBridge::open_workspace(
        home_dir.clone(),
        cli.vault_path.as_deref(),
        1440,
        900,
    )?);
    if cli.start_lightweight {
        let _ = bridge.dispatch_ipc_command("enter_lightweight_mcp_mode", json!({}));
    }
    let active_vault_display = bridge
        .with_controller(|wb| {
            Ok(wb
                .active_project_root()
                .map(|p| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())))
        })?
        .map(|p| {
            keystave_core::record_default_workspace_vault_path(&p);
            p.display().to_string()
        })
        .unwrap_or_else(|| "<no-project>".to_string());

    if cli.run_once {
        let summary = bridge.status_summary()?;
        println!("[keystave] ready ({active_vault_display}) {summary}");
        return Ok(());
    }

    let (listener, port) = mcp_http::bind_loopback_listener(cli.port)?;
    bridge.set_http_port(port)?;
    let (token, ephemeral_token) = match mcp_http::load_or_create_access_token_in_ks_dir(&home_dir)
    {
        Ok(token) => (token, false),
        Err(err) if cli.headless_http => return Err(err),
        Err(err) => {
            // Never prevent the desktop workbench from opening when the OS keyring is locked or
            // denied; keep `secrets.enc` untouched and use an in-memory session bearer token.
            eprintln!(
                "[keystave] warning: secret store unavailable for MCP HTTP token ({err:#}); using ephemeral in-memory bearer token for this session"
            );
            (mcp_http::generate_ephemeral_access_token(), true)
        }
    };
    let mcp_server = mcp_http::McpHttpServer::new(Arc::clone(&bridge), token, port);

    if !cli.quiet_banner {
        let mode_label = if cli.headless_http {
            "headless-http"
        } else if cli.start_lightweight {
            "lightweight"
        } else {
            "workbench"
        };
        if ephemeral_token {
            println!(
                "[keystave] {mode_label} mcp: {} (bearer token: ephemeral in-memory; secret store locked/unreadable, project: {})",
                mcp_server.endpoint(),
                active_vault_display
            );
        } else {
            let secret_status = keystave_core::Vault::secret_storage_status_in_ks_dir(&home_dir);
            println!(
                "[keystave] {mode_label} mcp: {} (bearer token: {} [{}], project: {})",
                mcp_server.endpoint(),
                mcp_http::secret_store_path_in_ks_dir(&home_dir).display(),
                secret_status.backend.as_str(),
                active_vault_display
            );
        }
    }

    if cli.headless_http {
        mcp_server.serve(listener);
        return Ok(());
    }

    desktop_shell::run(
        bridge,
        desktop_shell::ShellOptions {
            start_lightweight: cli.start_lightweight,
            dev_url: cli.dev_url,
            mcp_server,
            mcp_listener: listener,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> CliArgs {
        parse_args(list.iter().map(|s| s.to_string()))
    }

    #[test]
    fn parses_run_modes_and_dev_url() {
        assert_eq!(args(&[]), CliArgs::default());
        let cli = args(&[
            "--vault",
            "/tmp/v",
            "--port",
            "4400",
            "--lightweight",
            "--dev-url",
            "http://127.0.0.1:1430/",
            "--unknown",
        ]);
        assert_eq!(cli.vault_path, Some(PathBuf::from("/tmp/v")));
        assert_eq!(cli.port, 4400);
        assert!(cli.start_lightweight && !cli.headless_http && !cli.run_stdio_mcp);
        assert_eq!(cli.dev_url.as_deref(), Some("http://127.0.0.1:1430/"));
        assert!(args(&["--headless-mcp"]).start_lightweight);
        assert!(args(&["--no-window"]).headless_http);
        assert_eq!(
            args(&["--port", "nope"]).port,
            mcp_http::DEFAULT_MCP_HTTP_PORT
        );
    }

    #[test]
    fn first_launch_without_registered_projects_never_creates_global_vault_dir() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let ks_home = tmp.path().join(".keystave");
        let bridge =
            TauriHostBridge::open_workspace(ks_home.clone(), None, 1440, 900).expect("workspace");
        let summary = bridge.status_summary().expect("status_summary");
        assert_eq!(summary["has_active_project"], false);
        assert_eq!(summary["active_project_id"], "");
        assert!(
            !ks_home.join("vault").exists() && !ks_home.join("projects").exists(),
            "~/.keystave must never store project data"
        );
    }

    #[test]
    fn brand_assets_and_frontend_entry() {
        assert_eq!(
            brand_icon_bitmaps::KEYSTAVE_WINDOW_ICON_RGBA_64.len(),
            64 * 64 * 4
        );
        let top_line_ink = brand_icon_bitmaps::KEYSTAVE_TRAY_STACKED_ALPHA_64X36[0..(64 * 18)]
            .iter()
            .filter(|&&a| a >= 180)
            .count();
        let bottom_line_ink = brand_icon_bitmaps::KEYSTAVE_TRAY_STACKED_ALPHA_64X36
            [(64 * 18)..(64 * 36)]
            .iter()
            .filter(|&&a| a >= 180)
            .count();
        assert!(
            top_line_ink > 60 && bottom_line_ink > top_line_ink,
            "Expected two-line KEY / STAVE tray bitmap ink (top={top_line_ink}, bottom={bottom_line_ink})"
        );
        #[cfg(target_os = "macos")]
        {
            let icns = include_bytes!("../icons/icon.icns");
            assert_eq!(&icns[0..4], b"icns");
            assert!(macos_dock_icon::can_decode_icns(icns));
        }

        let index_html = include_str!("../../dist/index.html");
        assert!(index_html.contains(r#"id="brand-logo""#));
        assert!(index_html.contains(r#"data-brand-wordmark="optima-flared-humanist""#));
        assert!(index_html.contains(r#"href="/icon.png""#));
        assert!(index_html.contains(r#"<link rel="stylesheet" href="/workbench-bundle.css" />"#));
        assert!(index_html.contains(r#"<script src="/workbench-bundle.js"></script>"#));
        assert!(
            !index_html.contains(" onclick="),
            "inline handlers are blocked by the CSP"
        );
    }
}
