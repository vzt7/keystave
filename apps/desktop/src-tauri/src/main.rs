#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Keystave desktop host.
//!
//! Run modes, chosen before Tauri is initialised:
//! * `--mcp`: stdio MCP server for agents that spawn this binary;
//! * `--once`: open the vault, print a status line and exit;
//! * `--headless-http`: loopback MCP-over-HTTP endpoint only, no window or tray;
//! * default: Tauri v2 workbench window + menu-bar tray + MCP HTTP endpoint;
//!   `--lightweight` starts tray-only with the webview released.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Result;
use keystave_desktop_tauri::TauriHostBridge;
use serde_json::json;

mod agent_sessions;
mod brand_icon_bitmaps;
mod byok_proxy;
mod desktop_shell;
#[cfg(target_os = "macos")]
mod macos_dock_icon;
mod mcp_http;
mod model_catalog;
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

/// Resolves the vault root for the desktop host: honors `--vault`, `$KEYSTAVE_VAULT`, an
/// initialized vault in `.`, `~/.keystave/workspace_path`, or an initialized `./demo-vault`, and
/// falls back to `~/.keystave/vault` so packaged apps never pollute `~/` or write into `/`.
fn resolve_desktop_vault_path(explicit_vault: Option<&Path>) -> PathBuf {
    let resolved = keystave_core::resolve_default_workspace_vault_path(explicit_vault);
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .filter(|h| !h.is_empty())
        .map(PathBuf::from);
    resolve_desktop_vault_path_from(
        explicit_vault,
        resolved,
        keystave_core::is_initialized_vault_dir(Path::new(".")),
        home.as_deref(),
    )
}

fn resolve_desktop_vault_path_from(
    explicit_vault: Option<&Path>,
    resolved_workspace: PathBuf,
    cwd_is_vault: bool,
    home: Option<&Path>,
) -> PathBuf {
    if explicit_vault.is_some() || resolved_workspace != Path::new(".") || cwd_is_vault {
        return resolved_workspace;
    }
    if let Some(home_dir) = home {
        return home_dir.join(".keystave").join("vault");
    }
    PathBuf::from("./demo-vault")
}

fn main() -> Result<()> {
    let cli = parse_args(std::env::args().skip(1));

    if cli.run_stdio_mcp {
        let vault_path =
            keystave_core::resolve_default_workspace_vault_path(cli.vault_path.as_deref());
        return keystave_core::run_mcp_stdio(&vault_path);
    }

    let vault_path = resolve_desktop_vault_path(cli.vault_path.as_deref());
    let bridge = Arc::new(TauriHostBridge::open_or_init(&vault_path, 1440, 900)?);
    if cli.start_lightweight {
        let _ = bridge.dispatch_ipc_command("enter_lightweight_mcp_mode", json!({}));
    }
    let vault_display = std::fs::canonicalize(&vault_path).unwrap_or_else(|_| vault_path.clone());
    keystave_core::record_default_workspace_vault_path(&vault_display);

    if cli.run_once {
        let summary = bridge.status_summary()?;
        println!("[keystave] ready ({}) {summary}", vault_display.display());
        return Ok(());
    }

    let (listener, port) = mcp_http::bind_loopback_listener(cli.port)?;
    bridge.set_http_port(port)?;
    let token = mcp_http::load_or_create_access_token(&vault_path)?;
    let mcp_server = mcp_http::McpHttpServer::new(Arc::clone(&bridge), token, port);

    if !cli.quiet_banner {
        let mode_label = if cli.headless_http {
            "headless-http"
        } else if cli.start_lightweight {
            "lightweight"
        } else {
            "workbench"
        };
        println!(
            "[keystave] {mode_label} mcp: {} (bearer token: [mcp] http_token in {}, vault: {})",
            mcp_server.endpoint(),
            mcp_http::config_file_path(&vault_display).display(),
            vault_display.display()
        );
    }

    if cli.headless_http {
        mcp_server.serve(listener);
        return Ok(());
    }

    desktop_shell::run(
        bridge,
        desktop_shell::ShellOptions {
            vault_root: vault_display,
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
        assert_eq!(
            resolve_desktop_vault_path(cli.vault_path.as_deref()),
            PathBuf::from("/tmp/v")
        );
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
    fn desktop_vault_falls_back_to_hidden_home_keystave_vault() {
        assert_eq!(
            resolve_desktop_vault_path_from(
                None,
                PathBuf::from("."),
                false,
                Some(Path::new("/Users/alice")),
            ),
            PathBuf::from("/Users/alice/.keystave/vault")
        );
        assert_eq!(
            resolve_desktop_vault_path_from(
                None,
                PathBuf::from("."),
                true,
                Some(Path::new("/Users/alice")),
            ),
            PathBuf::from(".")
        );
        assert_eq!(
            resolve_desktop_vault_path_from(
                None,
                PathBuf::from("/Users/alice/notes"),
                false,
                Some(Path::new("/Users/alice")),
            ),
            PathBuf::from("/Users/alice/notes")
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
