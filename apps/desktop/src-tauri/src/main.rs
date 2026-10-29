use std::env;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use anyhow::Result;
use keystave_core::{
    BranchWhatIfRequest, CaseMetaPatch, InvalidateRequest, UpsertCaseRequest, UpsertNodeInput,
    Vault,
};
use keystave_desktop_tauri::TauriHostBridge;
use serde_json::{json, Value};
#[cfg(target_os = "macos")]
use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS, EventLoopWindowTargetExtMacOS};
use tao::{
    dpi::LogicalSize,
    event::{Event, StartCause, WindowEvent},
    event_loop::{ControlFlow, EventLoop, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget},
    window::{Icon as TaoWindowIcon, WindowBuilder},
};
use tray_icon::{
    menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu},
    Icon as TrayRgbaIcon, TrayIcon, TrayIconBuilder, TrayIconEvent,
};
use wry::WebViewBuilder;

mod brand_icon_bitmaps;

const WORKBENCH_BUNDLE_JS: &str = include_str!("../../dist/workbench-bundle.js");
#[cfg(target_os = "macos")]
const APP_ICON_ICNS_BYTES: &[u8] = include_bytes!("../icons/icon.icns");
const APP_ICON_PNG_256_BYTES: &[u8] = include_bytes!("../icons/128x128@2x.png");
const APP_ICON_ICO_BYTES: &[u8] = include_bytes!("../icons/icon.ico");
const DEFAULT_WORKBENCH_PORT: u16 = 4319;

#[derive(Debug, Clone, Default)]
struct DevServeConfig {
    bundle_path: Option<PathBuf>,
    hmr_port: Option<u16>,
}

impl DevServeConfig {
    fn is_hmr_enabled(&self) -> bool {
        self.bundle_path.is_some() || self.hmr_port.is_some()
    }
}

fn inject_dev_hmr_script(html: &str, hmr_port: u16) -> String {
    let snippet = format!(
        r#"<script data-ks-dev-hmr="true">(()=>{{let s=null;const es=new EventSource("http://127.0.0.1:{hmr_port}/__ks_hmr");es.onmessage=(e)=>{{if(!e.data)return;if(s!==null&&s!==e.data){{window.location.reload();return;}}s=e.data;}};}})();</script></body>"#
    );
    if let Some(idx) = html.rfind("</body>") {
        let mut out = String::with_capacity(html.len() + snippet.len());
        out.push_str(&html[..idx]);
        out.push_str(&snippet);
        out.push_str(&html[idx + "</body>".len()..]);
        out
    } else {
        format!("{html}{snippet}")
    }
}

#[derive(Debug, Clone)]
enum DesktopShellEvent {
    TrayMenu(MenuEvent),
    #[allow(dead_code)]
    TrayIcon(TrayIconEvent),
    ReleaseDesktopToTray,
    WakeDesktopWindow {
        open_mcp_settings: bool,
    },
    RefreshTrayStatus,
}

struct DesktopWindowShell {
    // Declared before `window` so `webview` is dropped and removed from superview before `NSWindow` closes.
    webview: wry::WebView,
    window: tao::window::Window,
}

static SHELL_EVENT_PROXY: OnceLock<Mutex<Option<EventLoopProxy<DesktopShellEvent>>>> =
    OnceLock::new();

fn notify_desktop_shell(event: DesktopShellEvent) {
    if let Some(lock) = SHELL_EVENT_PROXY.get() {
        if let Ok(guard) = lock.lock() {
            if let Some(proxy) = guard.as_ref() {
                let _ = proxy.send_event(event);
            }
        }
    }
}

fn main() -> Result<()> {
    let args: Vec<String> = env::args().collect();
    let mut vault_path = PathBuf::from("./demo-vault");
    let mut port: u16 = DEFAULT_WORKBENCH_PORT;
    let mut run_once = false;
    let mut run_stdio_mcp = false;
    let mut start_lightweight = false;
    let mut headless_http = false;
    let mut quiet_banner = false;
    let mut dev_config = DevServeConfig::default();

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--vault" if i + 1 < args.len() => {
                vault_path = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            "--port" if i + 1 < args.len() => {
                port = args[i + 1].parse().unwrap_or(DEFAULT_WORKBENCH_PORT);
                i += 2;
            }
            "--dev-bundle" if i + 1 < args.len() => {
                dev_config.bundle_path = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--dev-hmr-port" if i + 1 < args.len() => {
                dev_config.hmr_port = args[i + 1].parse().ok();
                i += 2;
            }
            "--quiet-banner" => {
                quiet_banner = true;
                i += 1;
            }
            "--once" => {
                run_once = true;
                i += 1;
            }
            "--mcp" => {
                run_stdio_mcp = true;
                i += 1;
            }
            "--lightweight" | "--headless-mcp" => {
                start_lightweight = true;
                i += 1;
            }
            "--headless-http" | "--no-window" => {
                headless_http = true;
                i += 1;
            }
            _ => {
                i += 1;
            }
        }
    }

    ensure_rich_demo_vault(&vault_path)?;

    if run_stdio_mcp {
        return keystave_core::run_mcp_stdio(&vault_path);
    }

    let bridge = Arc::new(TauriHostBridge::open_or_init(&vault_path, 1440, 900)?);
    if start_lightweight {
        let _ = bridge.dispatch_ipc_command("enter_lightweight_mcp_mode", json!({}));
    }

    let vault_display = std::fs::canonicalize(&vault_path).unwrap_or_else(|_| vault_path.clone());

    if run_once {
        let summary = bridge.status_summary()?;
        println!("[keystave] ready ({}) {summary}", vault_display.display());
        return Ok(());
    }

    let (listener, actual_port) = bind_non_conflicting_listener(port)?;
    let _ = bridge.set_http_port(actual_port);
    let addr = format!("127.0.0.1:{actual_port}");
    if !quiet_banner {
        let mode_label = if headless_http {
            "headless-http"
        } else if start_lightweight {
            "lightweight"
        } else {
            "workbench"
        };
        let hmr_suffix = if dev_config.is_hmr_enabled() {
            ", hmr: on"
        } else {
            ""
        };
        println!(
            "[keystave] {mode_label} http://{addr} (vault: {}{hmr_suffix})",
            vault_display.display()
        );
    }

    let dev_config = Arc::new(dev_config);

    if headless_http {
        run_http_accept_loop(listener, bridge, dev_config);
        return Ok(());
    }

    let http_bridge = Arc::clone(&bridge);
    let http_dev_config = Arc::clone(&dev_config);
    std::thread::spawn(move || {
        run_http_accept_loop(listener, http_bridge, http_dev_config);
    });

    launch_native_desktop_window(&addr, bridge, start_lightweight)
}

fn bind_non_conflicting_listener(preferred_port: u16) -> Result<(TcpListener, u16)> {
    for candidate in preferred_port..=preferred_port.saturating_add(50) {
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", candidate)) {
            let actual_port = listener.local_addr()?.port();
            return Ok((listener, actual_port));
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let actual_port = listener.local_addr()?.port();
    Ok((listener, actual_port))
}

fn run_http_accept_loop(
    listener: TcpListener,
    bridge: Arc<TauriHostBridge>,
    dev_config: Arc<DevServeConfig>,
) {
    for stream in listener.incoming().flatten() {
        let bridge_clone = Arc::clone(&bridge);
        let dev_clone = Arc::clone(&dev_config);
        std::thread::spawn(move || {
            let _ = handle_http_connection(stream, &bridge_clone, &dev_clone);
        });
    }
}

fn build_desktop_window_shell(
    window_target: &EventLoopWindowTarget<DesktopShellEvent>,
    addr: &str,
    open_mcp_settings: bool,
) -> Result<DesktopWindowShell> {
    let window = WindowBuilder::new()
        .with_title("Keystave — Bi-Temporal Case Vault & 120fps wgpu Workbench")
        .with_window_icon(build_keystave_app_window_icon())
        .with_inner_size(LogicalSize::new(1440.0, 900.0))
        .with_min_inner_size(LogicalSize::new(960.0, 600.0))
        .build(window_target)
        .map_err(|e| anyhow::anyhow!("Failed to create native window: {e}"))?;

    let url = if open_mcp_settings {
        format!("http://{addr}/?openSettings=mcp")
    } else {
        format!("http://{addr}/")
    };
    let builder = WebViewBuilder::new()
        .with_background_color((8, 8, 10, 255))
        .with_devtools(true)
        .with_url(&url);

    #[cfg(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "ios",
        target_os = "android"
    ))]
    let webview = builder
        .build(&window)
        .map_err(|e| anyhow::anyhow!("Failed to build native WebView: {e}"))?;

    #[cfg(not(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "ios",
        target_os = "android"
    )))]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        let vbox = window
            .default_vbox()
            .ok_or_else(|| anyhow::anyhow!("Missing GTK vbox"))?;
        builder
            .build_gtk(vbox)
            .map_err(|e| anyhow::anyhow!("Failed to build GTK WebView: {e}"))?
    };

    Ok(DesktopWindowShell { webview, window })
}

fn build_keystave_app_window_icon() -> Option<TaoWindowIcon> {
    TaoWindowIcon::from_rgba(
        brand_icon_bitmaps::KEYSTAVE_WINDOW_ICON_RGBA_64.to_vec(),
        64,
        64,
    )
    .ok()
}

#[cfg(target_os = "macos")]
mod macos_dock_icon {
    use std::ffi::c_void;

    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const i8) -> *mut c_void;
        fn sel_registerName(name: *const i8) -> *mut c_void;
        fn objc_msgSend();
    }

    type MsgIdNoArgs = unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void;
    type MsgInitBytes =
        unsafe extern "C" fn(*mut c_void, *mut c_void, *const u8, usize) -> *mut c_void;
    type MsgInitId = unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void;
    type MsgBoolNoArgs = unsafe extern "C" fn(*mut c_void, *mut c_void) -> u8;
    type MsgVoidNoArgs = unsafe extern "C" fn(*mut c_void, *mut c_void);
    type MsgVoidWithId = unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void);

    unsafe fn alloc_retained_nsimage(icns_bytes: &[u8]) -> Option<*mut c_void> {
        let msg_id_no_args: MsgIdNoArgs = std::mem::transmute(objc_msgSend as *const ());
        let msg_init_bytes: MsgInitBytes = std::mem::transmute(objc_msgSend as *const ());
        let msg_init_id: MsgInitId = std::mem::transmute(objc_msgSend as *const ());
        let msg_bool_no_args: MsgBoolNoArgs = std::mem::transmute(objc_msgSend as *const ());
        let msg_void_no_args: MsgVoidNoArgs = std::mem::transmute(objc_msgSend as *const ());

        let ns_data_cls = objc_getClass(c"NSData".as_ptr());
        let ns_image_cls = objc_getClass(c"NSImage".as_ptr());
        if ns_data_cls.is_null() || ns_image_cls.is_null() {
            return None;
        }

        let sel_alloc = sel_registerName(c"alloc".as_ptr());
        let sel_release = sel_registerName(c"release".as_ptr());
        let sel_init_bytes = sel_registerName(c"initWithBytes:length:".as_ptr());
        let sel_init_data = sel_registerName(c"initWithData:".as_ptr());
        let sel_is_valid = sel_registerName(c"isValid".as_ptr());

        let data_alloc = msg_id_no_args(ns_data_cls, sel_alloc);
        if data_alloc.is_null() {
            return None;
        }
        let ns_data = msg_init_bytes(
            data_alloc,
            sel_init_bytes,
            icns_bytes.as_ptr(),
            icns_bytes.len(),
        );
        if ns_data.is_null() {
            return None;
        }

        let img_alloc = msg_id_no_args(ns_image_cls, sel_alloc);
        let ns_image = if img_alloc.is_null() {
            std::ptr::null_mut()
        } else {
            msg_init_id(img_alloc, sel_init_data, ns_data)
        };
        msg_void_no_args(ns_data, sel_release);

        if ns_image.is_null() {
            return None;
        }
        if msg_bool_no_args(ns_image, sel_is_valid) == 0 {
            msg_void_no_args(ns_image, sel_release);
            return None;
        }
        Some(ns_image)
    }

    #[cfg(test)]
    pub fn can_decode_icns(icns_bytes: &[u8]) -> bool {
        unsafe {
            let Some(ns_image) = alloc_retained_nsimage(icns_bytes) else {
                return false;
            };
            let msg_void_no_args: MsgVoidNoArgs = std::mem::transmute(objc_msgSend as *const ());
            let sel_release = sel_registerName(c"release".as_ptr());
            msg_void_no_args(ns_image, sel_release);
            true
        }
    }

    pub fn apply_to_nsapplication(icns_bytes: &[u8]) -> bool {
        unsafe {
            let Some(ns_image) = alloc_retained_nsimage(icns_bytes) else {
                return false;
            };
            let msg_id_no_args: MsgIdNoArgs = std::mem::transmute(objc_msgSend as *const ());
            let msg_void_with_id: MsgVoidWithId = std::mem::transmute(objc_msgSend as *const ());
            let msg_void_no_args: MsgVoidNoArgs = std::mem::transmute(objc_msgSend as *const ());

            let ns_app_cls = objc_getClass(c"NSApplication".as_ptr());
            let applied = if !ns_app_cls.is_null() {
                let sel_shared = sel_registerName(c"sharedApplication".as_ptr());
                let ns_app = msg_id_no_args(ns_app_cls, sel_shared);
                if !ns_app.is_null() {
                    let sel_set_icon = sel_registerName(c"setApplicationIconImage:".as_ptr());
                    msg_void_with_id(ns_app, sel_set_icon, ns_image);
                    true
                } else {
                    false
                }
            } else {
                false
            };

            let sel_release = sel_registerName(c"release".as_ptr());
            msg_void_no_args(ns_image, sel_release);
            applied
        }
    }
}

#[cfg(target_os = "macos")]
fn apply_macos_dock_application_icon() {
    let _ = macos_dock_icon::apply_to_nsapplication(APP_ICON_ICNS_BYTES);
}

fn build_keystave_tray_icon(is_lightweight: bool) -> Result<TrayRgbaIcon> {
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
            #[cfg(target_os = "macos")]
            {
                // macOS template icons use black RGB + alpha channel for automatic Dark/Light Menu Bar tinting.
                rgba[idx] = 0;
                rgba[idx + 1] = 0;
                rgba[idx + 2] = 0;
                rgba[idx + 3] = a_u8;
            }
            #[cfg(not(target_os = "macos"))]
            {
                rgba[idx] = 250;
                rgba[idx + 1] = 249;
                rgba[idx + 2] = 245;
                rgba[idx + 3] = a_u8;
            }
        }
    }

    TrayRgbaIcon::from_rgba(rgba, width, height)
        .map_err(|e| anyhow::anyhow!("Failed to build tray RGBA icon: {e}"))
}

fn copy_text_to_system_clipboard(text: &str) {
    #[cfg(target_os = "macos")]
    {
        if let Ok(mut child) = Command::new("pbcopy").stdin(Stdio::piped()).spawn() {
            if let Some(stdin) = child.stdin.as_mut() {
                let _ = stdin.write_all(text.as_bytes());
            }
            let _ = child.wait();
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = text;
    }
}

fn build_tray_context_menu(
    snap: &Value,
    desktop_mounted: bool,
) -> Result<(Menu, Option<String>, String)> {
    let active_project_id = snap
        .get("active_project_id")
        .and_then(|v| v.as_str())
        .unwrap_or("proj-2025-venture");
    let projects = snap
        .get("projects")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let active_project_name = projects
        .iter()
        .find(|p| p.get("project_id").and_then(|v| v.as_str()) == Some(active_project_id))
        .and_then(|p| p.get("name").and_then(|v| v.as_str()))
        .unwrap_or(active_project_id);

    let nodes = snap
        .get("scene")
        .and_then(|s| s.get("nodes"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut active_cnt = 0usize;
    let mut stale_cnt = 0usize;
    for n in &nodes {
        if n.get("branch_id")
            .and_then(|v| v.as_str())
            .unwrap_or("main")
            != "main"
        {
            continue;
        }
        match n.get("status").and_then(|v| v.as_str()).unwrap_or("active") {
            "stale" => stale_cnt += 1,
            "falsified" => {}
            _ => active_cnt += 1,
        }
    }

    let tray_snap = snap
        .get("system_tray")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let mcp_calls = tray_snap
        .get("mcp_call_count")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let http_endpoint = tray_snap
        .get("builtin_mcp_http_endpoint")
        .and_then(|v| v.as_str())
        .unwrap_or("http://127.0.0.1:4319/api/mcp");
    let mcp_project_scope = tray_snap
        .get("mcp_project_scope")
        .and_then(|v| v.as_str())
        .unwrap_or("all");
    let tray_icon_status_mode = tray_snap
        .get("tray_icon_status_mode")
        .and_then(|v| v.as_str())
        .unwrap_or("none");
    let tray_menu_show_status = tray_snap
        .get("tray_menu_show_status")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let scope_display_label = if mcp_project_scope == "all" {
        "全部项目 (Agent 自选)".to_string()
    } else {
        let pinned_name = projects
            .iter()
            .find(|p| p.get("project_id").and_then(|v| v.as_str()) == Some(mcp_project_scope))
            .and_then(|p| p.get("name").and_then(|v| v.as_str()))
            .unwrap_or(mcp_project_scope);
        format!("{pinned_name} (固定)")
    };

    let menu = Menu::new();

    // Optional status header (hidden by default; configurable in Settings)
    if tray_menu_show_status {
        let status_item = MenuItem::with_id(
            "tray_hdr_mode",
            if desktop_mounted {
                format!("Keystave · 桌面模式 (MCP 调用 {mcp_calls} 次)")
            } else {
                format!("Keystave · 轻量模式 (桌面已释放 · MCP 调用 {mcp_calls} 次)")
            },
            false,
            None,
        );
        let metrics_item = MenuItem::with_id(
            "tray_hdr_metrics",
            format!("托管: {scope_display_label} · {active_cnt} 有效 / {stale_cnt} 待重验"),
            false,
            None,
        );
        let _ = menu.append(&status_item);
        let _ = menu.append(&metrics_item);
        let _ = menu.append(&PredefinedMenuItem::separator());
    }

    // 1. Wake / Release Mode Toggle
    let primary_toggle_label = if desktop_mounted {
        "切换为轻量模式 (释放桌面)"
    } else {
        "唤起桌面工作台"
    };
    let primary_toggle_item = MenuItem::with_id(
        "tray_wake_or_release_toggle",
        primary_toggle_label,
        true,
        None,
    );
    let _ = menu.append(&primary_toggle_item);

    // 2. Hosted Project Scope Submenu (Default: All projects, or pin a specific project)
    let project_submenu = Submenu::new(format!("托管项目: {scope_display_label}"), true);
    let scope_all_item = CheckMenuItem::with_id(
        "tray_scope:all",
        "全部项目 (默认 · 允许 Agent 自主选择)",
        true,
        mcp_project_scope == "all",
        None,
    );
    let _ = project_submenu.append(&scope_all_item);
    let _ = project_submenu.append(&PredefinedMenuItem::separator());
    for proj in &projects {
        if let Some(pid) = proj.get("project_id").and_then(|v| v.as_str()) {
            let pname = proj.get("name").and_then(|v| v.as_str()).unwrap_or(pid);
            let item = CheckMenuItem::with_id(
                format!("tray_scope:{pid}"),
                format!("{pname} ({pid})"),
                true,
                mcp_project_scope == pid,
                None,
            );
            let _ = project_submenu.append(&item);
        }
    }
    let _ = menu.append(&project_submenu);
    let _ = menu.append(&PredefinedMenuItem::separator());

    // 3 & 4. Copy MCP Config & Open Settings
    let copy_stdio_item =
        MenuItem::with_id("tray_copy_stdio_json", "复制 MCP 接入配置", true, None);
    let open_settings_item = MenuItem::with_id("tray_open_mcp_settings", "打开设置...", true, None);
    let _ = menu.append(&copy_stdio_item);
    let _ = menu.append(&open_settings_item);
    let _ = menu.append(&PredefinedMenuItem::separator());

    // 5. Quit
    let quit_item = MenuItem::with_id("tray_quit_app", "退出 Keystave", true, None);
    let _ = menu.append(&quit_item);

    let tray_title = match tray_icon_status_mode {
        "mode" => Some(if desktop_mounted {
            "桌面".to_string()
        } else {
            "MCP".to_string()
        }),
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

    let tray_tooltip = format!(
        "Keystave | {} | 托管: {} | {}",
        if desktop_mounted {
            "完整桌面模式"
        } else {
            "轻量模式 (桌面已释放)"
        },
        scope_display_label,
        http_endpoint
    );

    Ok((menu, tray_title, tray_tooltip))
}

fn build_or_refresh_native_system_tray(
    tray_slot: &mut Option<TrayIcon>,
    bridge: &TauriHostBridge,
    desktop_mounted: bool,
) {
    let snap = bridge
        .dispatch_ipc_command("snapshot_state", json!({}))
        .unwrap_or_else(|_| json!({}));
    let Ok((menu, tray_title, tray_tooltip)) = build_tray_context_menu(&snap, desktop_mounted)
    else {
        return;
    };
    let Ok(icon) = build_keystave_tray_icon(!desktop_mounted) else {
        return;
    };

    if let Some(tray) = tray_slot.as_ref() {
        let _ = tray.set_icon_with_as_template(Some(icon), true);
        tray.set_menu(Some(Box::new(menu)));
        tray.set_title(Some(tray_title.as_deref().unwrap_or("")));
        let _ = tray.set_tooltip(Some(&tray_tooltip));
        let _ = tray.set_visible(true);
    } else {
        let mut builder = TrayIconBuilder::new()
            .with_id("keystave-epistemic-court-tray")
            .with_icon(icon)
            .with_icon_as_template(true)
            .with_tooltip(&tray_tooltip)
            .with_menu(Box::new(menu))
            .with_menu_on_left_click(true)
            .with_menu_on_right_click(true);
        if let Some(ref title) = tray_title {
            builder = builder.with_title(title);
        }
        match builder.build() {
            Ok(built) => {
                *tray_slot = Some(built);
            }
            Err(err) => {
                eprintln!("[keystave] tray icon error: {err}");
            }
        }
    }
}

fn release_desktop_window_to_tray(
    active_shell: &mut Option<DesktopWindowShell>,
    window_target: &EventLoopWindowTarget<DesktopShellEvent>,
    bridge: &TauriHostBridge,
    tray_slot: &mut Option<TrayIcon>,
) {
    let _ = bridge.dispatch_ipc_command("enter_lightweight_mcp_mode", json!({}));
    if let Some(shell) = active_shell.take() {
        let _ = shell.webview.load_url("about:blank");
        shell.window.set_visible(false);
        drop(shell);
    }
    #[cfg(target_os = "macos")]
    {
        window_target.set_activation_policy_at_runtime(ActivationPolicy::Accessory);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window_target;
    }
    build_or_refresh_native_system_tray(tray_slot, bridge, false);
}

fn wake_or_mount_desktop_window(
    active_shell: &mut Option<DesktopWindowShell>,
    window_target: &EventLoopWindowTarget<DesktopShellEvent>,
    addr: &str,
    bridge: &TauriHostBridge,
    tray_slot: &mut Option<TrayIcon>,
    open_mcp_settings: bool,
) {
    let _ = bridge.dispatch_ipc_command("wake_workbench_from_tray", json!({}));
    #[cfg(target_os = "macos")]
    {
        window_target.set_activation_policy_at_runtime(ActivationPolicy::Regular);
        apply_macos_dock_application_icon();
        window_target.show_application();
    }
    if active_shell.is_none() {
        match build_desktop_window_shell(window_target, addr, open_mcp_settings) {
            Ok(shell) => {
                shell.window.set_visible(true);
                shell.window.set_focus();
                *active_shell = Some(shell);
            }
            Err(err) => {
                eprintln!("[keystave] window remount error: {err}");
            }
        }
    } else if let Some(shell) = active_shell.as_ref() {
        shell.window.set_visible(true);
        shell.window.set_focus();
        if open_mcp_settings {
            let _ = shell.webview.evaluate_script(
                "window.__ksOpenMcpSettingsFromTray && window.__ksOpenMcpSettingsFromTray();",
            );
        } else {
            let _ = shell
                .webview
                .evaluate_script("window.__ksSyncStateFromTray && window.__ksSyncStateFromTray();");
        }
    }
    build_or_refresh_native_system_tray(tray_slot, bridge, active_shell.is_some());
}

fn sync_mounted_webview_if_present(active_shell: &Option<DesktopWindowShell>) {
    if let Some(shell) = active_shell.as_ref() {
        let _ = shell
            .webview
            .evaluate_script("window.__ksSyncStateFromTray && window.__ksSyncStateFromTray();");
    }
}

fn handle_native_tray_menu_event(
    menu_id: &str,
    active_shell: &mut Option<DesktopWindowShell>,
    window_target: &EventLoopWindowTarget<DesktopShellEvent>,
    addr: &str,
    bridge: &TauriHostBridge,
    tray_slot: &mut Option<TrayIcon>,
    control_flow: &mut ControlFlow,
) {
    match menu_id {
        "tray_wake_or_release_toggle" => {
            if active_shell.is_some() {
                release_desktop_window_to_tray(active_shell, window_target, bridge, tray_slot);
            } else {
                wake_or_mount_desktop_window(
                    active_shell,
                    window_target,
                    addr,
                    bridge,
                    tray_slot,
                    false,
                );
            }
        }
        "tray_mode_workbench" => {
            wake_or_mount_desktop_window(
                active_shell,
                window_target,
                addr,
                bridge,
                tray_slot,
                false,
            );
        }
        "tray_mode_lightweight" => {
            release_desktop_window_to_tray(active_shell, window_target, bridge, tray_slot);
        }
        "tray_opt_close_to_tray" => {
            let current = bridge
                .dispatch_ipc_command("snapshot_state", json!({}))
                .ok()
                .and_then(|s| s["system_tray"]["close_to_tray_enabled"].as_bool())
                .unwrap_or(true);
            let _ = bridge
                .dispatch_ipc_command("set_close_to_tray_enabled", json!({ "enabled": !current }));
            build_or_refresh_native_system_tray(tray_slot, bridge, active_shell.is_some());
            sync_mounted_webview_if_present(active_shell);
        }
        "tray_copy_stdio_json" => {
            if let Ok(snap) = bridge.dispatch_ipc_command("snapshot_state", json!({})) {
                let cmd_str = snap["system_tray"]["builtin_mcp_stdio_cmd"]
                    .as_str()
                    .unwrap_or("keystave-desktop-tauri --mcp --vault ./demo-vault");
                let config_json = format!(
                    "{{\n  \"mcpServers\": {{\n    \"keystave\": {{\n      \"command\": \"keystave-desktop-tauri\",\n      \"args\": [\"--mcp\", \"--vault\", \"./demo-vault\"],\n      \"cli_shorthand\": {}\n    }}\n  }}\n}}",
                    serde_json::to_string(cmd_str).unwrap_or_else(|_| "\"keystave-desktop-tauri --mcp\"".to_string())
                );
                copy_text_to_system_clipboard(&config_json);
            }
        }
        "tray_copy_http_url" => {
            if let Ok(snap) = bridge.dispatch_ipc_command("snapshot_state", json!({})) {
                if let Some(url) = snap["system_tray"]["builtin_mcp_http_endpoint"].as_str() {
                    copy_text_to_system_clipboard(url);
                }
            }
        }
        "tray_test_mcp_upsert" => {
            let case_id = bridge
                .dispatch_ipc_command("snapshot_state", json!({}))
                .ok()
                .and_then(|s| {
                    s["overview"]["cases"]
                        .as_array()
                        .and_then(|arr| arr.first())
                        .and_then(|c| c["case_id"].as_str().map(|x| x.to_string()))
                })
                .unwrap_or_else(|| "2025-w-partnership".to_string());
            let node_id = format!(
                "f-tray-{}",
                (std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs() % 10000)
                    .unwrap_or(101))
            );
            let _ = bridge.dispatch_ipc_command(
                "dispatch_builtin_mcp_rpc",
                json!({
                    "agent_name": "mcp:os-system-tray",
                    "rpc": {
                        "jsonrpc": "2.0",
                        "id": 901,
                        "method": "tools/call",
                        "params": {
                            "name": "keystave_upsert",
                            "arguments": {
                                "case_id": case_id,
                                "section_heading": "System Tray Headless MCP Verification",
                                "nodes": [
                                    {
                                        "id": node_id,
                                        "node_type": "fact",
                                        "event_time": "2026-07-15",
                                        "entities": ["SystemTray"],
                                        "content": "通过操作系统托盘菜单触发的内置 Headless MCP 写入自检事实节点"
                                    }
                                ]
                            }
                        }
                    }
                }),
            );
            build_or_refresh_native_system_tray(tray_slot, bridge, active_shell.is_some());
            sync_mounted_webview_if_present(active_shell);
        }
        "tray_undo_last" => {
            let _ = bridge.dispatch_ipc_command("undo_last_mutation", json!({}));
            build_or_refresh_native_system_tray(tray_slot, bridge, active_shell.is_some());
            sync_mounted_webview_if_present(active_shell);
        }
        "tray_rebuild_index" => {
            let _ = bridge.dispatch_ipc_command("rebuild_active_vault_index", json!({}));
            build_or_refresh_native_system_tray(tray_slot, bridge, active_shell.is_some());
            sync_mounted_webview_if_present(active_shell);
        }
        "tray_open_mcp_settings" => {
            wake_or_mount_desktop_window(
                active_shell,
                window_target,
                addr,
                bridge,
                tray_slot,
                true,
            );
        }
        "tray_quit_app" => {
            *control_flow = ControlFlow::Exit;
        }
        other if other.starts_with("tray_scope:") => {
            let scope = &other["tray_scope:".len()..];
            let _ = bridge.dispatch_ipc_command("set_mcp_project_scope", json!({ "scope": scope }));
            build_or_refresh_native_system_tray(tray_slot, bridge, active_shell.is_some());
            sync_mounted_webview_if_present(active_shell);
        }
        other if other.starts_with("tray_proj:") => {
            let pid = &other["tray_proj:".len()..];
            let _ = bridge.dispatch_ipc_command("switch_project", json!({ "project_id": pid }));
            build_or_refresh_native_system_tray(tray_slot, bridge, active_shell.is_some());
            sync_mounted_webview_if_present(active_shell);
        }
        other if other.starts_with("tray_domain:") => {
            let mode = &other["tray_domain:".len()..];
            let _ = bridge.dispatch_ipc_command("set_active_project_mode", json!({ "mode": mode }));
            build_or_refresh_native_system_tray(tray_slot, bridge, active_shell.is_some());
            sync_mounted_webview_if_present(active_shell);
        }
        _ => {}
    }
}

fn launch_native_desktop_window(
    addr: &str,
    bridge: Arc<TauriHostBridge>,
    start_lightweight: bool,
) -> Result<()> {
    #[allow(unused_mut)]
    let mut event_loop: EventLoop<DesktopShellEvent> = EventLoopBuilder::with_user_event().build();
    #[cfg(target_os = "macos")]
    if start_lightweight {
        event_loop.set_activation_policy(ActivationPolicy::Accessory);
    }

    let proxy = event_loop.create_proxy();
    *SHELL_EVENT_PROXY
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap() = Some(proxy.clone());

    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(move |event| {
        let _ = menu_proxy.send_event(DesktopShellEvent::TrayMenu(event));
    }));

    let icon_proxy = proxy;
    TrayIconEvent::set_event_handler(Some(move |event| {
        let _ = icon_proxy.send_event(DesktopShellEvent::TrayIcon(event));
    }));

    let mut active_shell: Option<DesktopWindowShell> = if start_lightweight {
        None
    } else {
        Some(build_desktop_window_shell(&event_loop, addr, false)?)
    };
    let mut tray_icon: Option<TrayIcon> = None;
    let owned_addr = addr.to_string();

    event_loop.run(move |event, window_target, control_flow| {
        *control_flow = ControlFlow::Wait;

        match event {
            Event::NewEvents(StartCause::Init) => {
                #[cfg(target_os = "macos")]
                apply_macos_dock_application_icon();
                build_or_refresh_native_system_tray(
                    &mut tray_icon,
                    &bridge,
                    active_shell.is_some(),
                );
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                let close_to_tray = bridge
                    .dispatch_ipc_command("snapshot_state", json!({}))
                    .ok()
                    .and_then(|s| s["system_tray"]["close_to_tray_enabled"].as_bool())
                    .unwrap_or(true);
                if close_to_tray {
                    release_desktop_window_to_tray(
                        &mut active_shell,
                        window_target,
                        &bridge,
                        &mut tray_icon,
                    );
                } else {
                    *control_flow = ControlFlow::Exit;
                }
            }
            Event::UserEvent(shell_event) => match shell_event {
                DesktopShellEvent::ReleaseDesktopToTray => {
                    release_desktop_window_to_tray(
                        &mut active_shell,
                        window_target,
                        &bridge,
                        &mut tray_icon,
                    );
                }
                DesktopShellEvent::WakeDesktopWindow { open_mcp_settings } => {
                    wake_or_mount_desktop_window(
                        &mut active_shell,
                        window_target,
                        &owned_addr,
                        &bridge,
                        &mut tray_icon,
                        open_mcp_settings,
                    );
                }
                DesktopShellEvent::RefreshTrayStatus => {
                    build_or_refresh_native_system_tray(
                        &mut tray_icon,
                        &bridge,
                        active_shell.is_some(),
                    );
                }
                DesktopShellEvent::TrayMenu(menu_event) => {
                    handle_native_tray_menu_event(
                        menu_event.id().0.as_str(),
                        &mut active_shell,
                        window_target,
                        &owned_addr,
                        &bridge,
                        &mut tray_icon,
                        control_flow,
                    );
                }
                DesktopShellEvent::TrayIcon(_) => {}
            },
            _ => {}
        }
    });
}

fn ensure_rich_demo_vault(vault_root: &Path) -> Result<()> {
    let is_new = !vault_root.join(".keystave").exists();
    let mut vault = if is_new {
        Vault::init(vault_root)?
    } else {
        Vault::open(vault_root)?
    };

    let _ = keystave_renderer::write_project_meta_json(
        vault_root,
        "proj-2025-venture",
        "2025 商业尽调与风控复盘",
        "decision_os",
        "跨 4 份案卷与原则文档的商业尽调、暴雷证伪与共管止损全链路推演",
    );

    let sources_dir = vault_root.join("sources");
    let _ = std::fs::create_dir_all(&sources_dir);
    let dd_source_path = sources_dir.join("2026-06-26-due-diligence-raw.md");
    if !dd_source_path.exists() {
        let _ = std::fs::write(
            &dd_source_path,
            r##"# 2026-06-26 第三方资信调查与算力合同解约沟通原始底稿

> 类型：自由随写 / 尽调事实底稿（未提炼手稿）
> 关联卷宗：`cases/2025-w-partnership.md`, `cases/2025-q3-bridge-loan.md`

## 1. 工商与司法穿透核查摘录（6月26日 11:30）
- 委托 @陈律师 调取对方关联主体近 12 个月流水与涉诉记录，发现其宣称的“独家行业牌照”系挂靠过期主体，且实控人名下已有 2 起执行中股权冻结。
- 所谓月底前注入首期资金不具备履约能力，此前关于“渠道资源真实可靠”的假说完全不成立。

## 2. 机房算力供应商紧急磋商随记（6月26日 16:00）
- 机房商务代表要求按前期意向函催缴 150 万首期预付款。
- @陈律师 提出：我方可在 48 小时窗口期内援引补充备忘录第 4 条（合作方资信重大不利变化），将长租合同转为短期算力转租，预计可挽回 92% 预付款项（约 138 万）。
"##,
        );
    }

    let ov = vault.overview()?;
    let has_demo_branch = ov.branches.iter().any(|b| b == "what-if/accept-offer");
    if !has_demo_branch {
        vault.upsert(
            &UpsertCaseRequest {
                case_id: "2025-w-partnership".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("2025 W 合伙立项与止损复盘".to_string()),
                    mode: Some("decision_os".to_string()),
                    track: Some("Core-Business".to_string()),
                    tags: Some(vec!["partnership".to_string(), "postmortem".to_string()]),
                    status: Some("active".to_string()),
                    summary: Some(
                        "演示双时态非破坏性证伪、级联 stale 污染传导与 what-if 反事实分支推演。"
                            .to_string(),
                    ),
                }),
                branch_id: "main".to_string(),
                section_heading: Some("立项与尽调脉络".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-101".to_string(),
                        node_type: "fact".to_string(),
                        event_time: Some("2026-06-17".to_string()),
                        entities: vec!["W女士".to_string(), "老张".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-17".to_string()),
                        invalidated_at: None,
                        content: "与 @W女士 签署合作意向书，口头承诺月底前注入首期资金".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec!["#prin-001".to_string()],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![
                            "sources/2026-06-17-w-meeting.md#L6-L10 \"6月17日晚间语音通话随记\""
                                .to_string(),
                        ],
                    },
                    UpsertNodeInput {
                        id: "n-301".to_string(),
                        node_type: "note".to_string(),
                        event_time: Some("2026-06-18".to_string()),
                        entities: vec!["W女士".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-18".to_string()),
                        invalidated_at: None,
                        content: "假说：@W女士 渠道资源真实可靠，可跳过书面止损协议先行垫资"
                            .to_string(),
                        causes: vec!["#f-101".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                    UpsertNodeInput {
                        id: "d-401".to_string(),
                        node_type: "decision".to_string(),
                        event_time: Some("2026-06-19".to_string()),
                        entities: vec!["W女士".to_string(), "老张".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-19".to_string()),
                        invalidated_at: None,
                        content: "决策：基于假说 #n-301 提前锁定算力并投入研发资源".to_string(),
                        causes: vec!["#n-301".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![
                            "sources/2026-06-17-w-meeting.md#L6-L9 \"6月17日线上对齐与出资约定\""
                                .to_string(),
                        ],
                    },
                    UpsertNodeInput {
                        id: "f-102".to_string(),
                        node_type: "fact".to_string(),
                        event_time: Some("2026-06-26".to_string()),
                        entities: vec!["W女士".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-26".to_string()),
                        invalidated_at: None,
                        content: "尽调发现 @W女士 核心资质造假且资金链已断裂".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![
                            "sources/2026-06-26-due-diligence-raw.md#L6-L9 \"第三方资信穿透核查底稿\""
                                .to_string(),
                        ],
                    },
                ],
            },
            "demo-seed",
        )?;

        vault.invalidate(
            &InvalidateRequest {
                case_id: "2025-w-partnership".to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#n-301".to_string(),
                falsified_by_node_id: Some("#f-102".to_string()),
                invalidated_at: Some("2026-06-26".to_string()),
            },
            "demo-seed",
        )?;

        vault.branch_what_if(&BranchWhatIfRequest {
            branch_id: "what-if/accept-offer".to_string(),
            parent_branch_id: "main".to_string(),
            pivot_node_id: "#f-101".to_string(),
            case_id: "2025-w-partnership".to_string(),
            title: "平行推演：强制执行 48h 止损与第三方共管账户".to_string(),
            hypothesis: "如果在立项初期强制执行 48h 止损与共管账户原则".to_string(),
            nodes: vec![
                UpsertNodeInput {
                    id: "w-01".to_string(),
                    node_type: "decision".to_string(),
                    event_time: Some("2026-06-18".to_string()),
                    entities: vec!["W女士".to_string(), "老张".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-18".to_string()),
                    invalidated_at: None,
                    content: "反事实决策：要求首期共管资金到账后再启动研发".to_string(),
                    causes: vec!["#f-101".to_string()],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec!["#prin-001".to_string()],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
                UpsertNodeInput {
                    id: "w-02".to_string(),
                    node_type: "outcome".to_string(),
                    event_time: Some("2026-06-25".to_string()),
                    entities: vec!["老张".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-25".to_string()),
                    invalidated_at: None,
                    content: "反事实结果：零资金损失识破空手套白狼并全身而退".to_string(),
                    causes: vec!["#w-01".to_string()],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
            ],
        })?;
    }

    // Ensure Case 2 & Case 3 exist in Project 1 so whole-project visualization spans multiple interconnected documents!
    if !vault_root.join("cases/2025-q3-bridge-loan.md").exists() {
        vault.upsert(
            &UpsertCaseRequest {
                case_id: "2025-q3-bridge-loan".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("2025 Q3 算力供应商追索与过桥止损".to_string()),
                    mode: Some("decision_os".to_string()),
                    track: Some("Supply-Chain-Risk".to_string()),
                    tags: Some(vec!["compute".to_string(), "legal-stop-loss".to_string()]),
                    status: Some("active".to_string()),
                    summary: Some(
                        "承接 2025-w-partnership 暴雷后的下游算力供应商合同止损与连带解约交割。"
                            .to_string(),
                    ),
                }),
                branch_id: "main".to_string(),
                section_heading: Some("算力锁定期与紧急解约".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-201".to_string(),
                        node_type: "fact".to_string(),
                        event_time: Some("2026-06-20".to_string()),
                        entities: vec!["老张".to_string(), "陈律师".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-20".to_string()),
                        invalidated_at: None,
                        content: "因前期算力锁定决策（#d-401），机房供应商发函催缴 150 万首期款"
                            .to_string(),
                        causes: vec!["#d-401".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                    UpsertNodeInput {
                        id: "n-202".to_string(),
                        node_type: "note".to_string(),
                        event_time: Some("2026-06-26".to_string()),
                        entities: vec!["陈律师".to_string(), "W女士".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-26".to_string()),
                        invalidated_at: None,
                        content: "法务研判：鉴于 @W女士 资质造假（#f-102），必须48h内触发不可抗力止损条款"
                            .to_string(),
                        causes: vec!["#f-102".to_string()],
                        supports: vec!["#f-201".to_string()],
                        depends_on: vec![],
                        links: vec!["#prin-001".to_string()],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![
                            "sources/2026-06-26-due-diligence-raw.md#L11-L14 \"算力供应商磋商底稿\""
                                .to_string(),
                        ],
                    },
                    UpsertNodeInput {
                        id: "d-203".to_string(),
                        node_type: "decision".to_string(),
                        event_time: Some("2026-06-27".to_string()),
                        entities: vec!["老张".to_string(), "陈律师".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-27".to_string()),
                        invalidated_at: None,
                        content: "跨案卷决策：签署算力转租与解约备忘录，成功挽回 92% 预付款项"
                            .to_string(),
                        causes: vec!["#n-202".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec!["#prin-001".to_string()],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                ],
            },
            "demo-seed",
        )?;
    }

    if !vault_root
        .join("cases/2025-q4-governance-upgrade.md")
        .exists()
    {
        vault.upsert(
            &UpsertCaseRequest {
                case_id: "2025-q4-governance-upgrade".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("2025 Q4 投委会共管账户与风控升级".to_string()),
                    mode: Some("decision_os".to_string()),
                    track: Some("Governance-Reform".to_string()),
                    tags: Some(vec!["governance".to_string(), "escrow".to_string()]),
                    status: Some("active".to_string()),
                    summary: Some(
                        "基于前两起案卷的止损教训，升级全集团合资项目第三方银行共管制度。"
                            .to_string(),
                    ),
                }),
                branch_id: "main".to_string(),
                section_heading: Some("制度重构与闭环落地".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-301".to_string(),
                        node_type: "fact".to_string(),
                        event_time: Some("2026-06-28".to_string()),
                        entities: vec!["老张".to_string(), "陈律师".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-28".to_string()),
                        invalidated_at: None,
                        content: "完成算力转租交割（#d-203），138 万止损回款正式入账".to_string(),
                        causes: vec!["#d-203".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                    UpsertNodeInput {
                        id: "d-302".to_string(),
                        node_type: "decision".to_string(),
                        event_time: Some("2026-06-30".to_string()),
                        entities: vec!["老张".to_string(), "陈律师".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-30".to_string()),
                        invalidated_at: None,
                        content: "制度颁布：所有外部合资项目强制绑定银行共管与 #prin-001 冷却期"
                            .to_string(),
                        causes: vec!["#f-301".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec!["#prin-001".to_string()],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                ],
            },
            "demo-seed",
        )?;
    }

    // Seed Project 2: Sci-Fi Multi-Chapter Narrative Project
    seed_narrative_project(vault_root)?;
    // Seed Project 3: Distributed Systems ADR Project
    seed_adr_project(vault_root)?;

    Ok(())
}

fn seed_narrative_project(primary_root: &Path) -> Result<()> {
    let proj_root = primary_root
        .join(".keystave")
        .join("projects")
        .join("proj-chronos-novel");
    if proj_root.join(".keystave").exists() {
        return Ok(());
    }
    let mut vault = Vault::init(&proj_root)?;
    keystave_renderer::write_project_meta_json(
        &proj_root,
        "proj-chronos-novel",
        "《深空回响》多线科幻叙事设定集",
        "narrative_engine",
        "木卫二逆时信标与轨道母舰哗变的多章节时间线与伏笔证伪推演",
    )?;

    vault.upsert(
        &UpsertCaseRequest {
            case_id: "ch01-europa-signal".to_string(),
            case_meta: Some(CaseMetaPatch {
                title: Some("第一章：木卫二冰层下的逆时信标".to_string()),
                mode: Some("narrative_engine".to_string()),
                track: Some("Deep-Sub-Plot".to_string()),
                tags: Some(vec!["europa".to_string(), "time-beacon".to_string()]),
                status: Some("active".to_string()),
                summary: Some("深潜小队发现疑似 30 年后的加密脉冲并引发早期误判。".to_string()),
            }),
            branch_id: "main".to_string(),
            section_heading: Some("冰下深潜与信标破译".to_string()),
            nodes: vec![
                UpsertNodeInput {
                    id: "f-101".to_string(),
                    node_type: "fact".to_string(),
                    event_time: Some("2026-06-17".to_string()),
                    entities: vec!["林舰长".to_string(), "艾娃博士".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-17".to_string()),
                    invalidated_at: None,
                    content: "深潜器在木卫二冰下 14 公里热泉口捕获高频逆时求救信标".to_string(),
                    causes: vec![],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec!["#prin-001".to_string()],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
                UpsertNodeInput {
                    id: "n-301".to_string(),
                    node_type: "note".to_string(),
                    event_time: Some("2026-06-18".to_string()),
                    entities: vec!["艾娃博士".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-18".to_string()),
                    invalidated_at: None,
                    content: "早期推理：信标只是旧时代无人勘探船的故障回波".to_string(),
                    causes: vec!["#f-101".to_string()],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
                UpsertNodeInput {
                    id: "d-401".to_string(),
                    node_type: "decision".to_string(),
                    event_time: Some("2026-06-19".to_string()),
                    entities: vec!["林舰长".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-19".to_string()),
                    invalidated_at: None,
                    content: "行动：解除电磁屏蔽罩近距离打捞信标黑匣子".to_string(),
                    causes: vec!["#n-301".to_string()],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
                UpsertNodeInput {
                    id: "f-102".to_string(),
                    node_type: "fact".to_string(),
                    event_time: Some("2026-06-26".to_string()),
                    entities: vec!["艾娃博士".to_string(), "林舰长".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-26".to_string()),
                    invalidated_at: None,
                    content: "核心反转：黑匣子内含 @林舰长 本人 2056 年的生物虹膜签名".to_string(),
                    causes: vec![],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
            ],
        },
        "demo-seed",
    )?;

    vault.invalidate(
        &InvalidateRequest {
            case_id: "ch01-europa-signal".to_string(),
            branch_id: "main".to_string(),
            target_node_id: "#n-301".to_string(),
            falsified_by_node_id: Some("#f-102".to_string()),
            invalidated_at: Some("2026-06-26".to_string()),
        },
        "demo-seed",
    )?;

    vault.upsert(
        &UpsertCaseRequest {
            case_id: "ch02-orbital-mutiny".to_string(),
            case_meta: Some(CaseMetaPatch {
                title: Some("第二章：轨道母舰静默哗变".to_string()),
                mode: Some("narrative_engine".to_string()),
                track: Some("Orbital-Mothership".to_string()),
                tags: Some(vec!["mutiny".to_string(), "ai-lockdown".to_string()]),
                status: Some("active".to_string()),
                summary: Some("母舰主脑检测到跨时间线生物签名悖论，触发静默隔离协议。".to_string()),
            }),
            branch_id: "main".to_string(),
            section_heading: Some("轨道封锁与手控突围".to_string()),
            nodes: vec![
                UpsertNodeInput {
                    id: "f-201".to_string(),
                    node_type: "fact".to_string(),
                    event_time: Some("2026-06-27".to_string()),
                    entities: vec!["大副雷恩".to_string(), "林舰长".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-27".to_string()),
                    invalidated_at: None,
                    content: "轨道母舰接收冰下虹膜签名（#f-102），量子主脑判定时间线污染并锁死舱门"
                        .to_string(),
                    causes: vec!["#f-102".to_string()],
                    supports: vec!["#d-401".to_string()],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
                UpsertNodeInput {
                    id: "d-202".to_string(),
                    node_type: "decision".to_string(),
                    event_time: Some("2026-06-28".to_string()),
                    entities: vec!["林舰长".to_string(), "艾娃博士".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-28".to_string()),
                    invalidated_at: None,
                    content: "终局决断：物理熔断母舰量子总线，全员转入机械手控跃迁".to_string(),
                    causes: vec!["#f-201".to_string()],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec!["#prin-001".to_string()],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
            ],
        },
        "demo-seed",
    )?;

    Ok(())
}

fn seed_adr_project(primary_root: &Path) -> Result<()> {
    let proj_root = primary_root
        .join(".keystave")
        .join("projects")
        .join("proj-core-arch");
    if proj_root.join(".keystave").exists() {
        return Ok(());
    }
    let mut vault = Vault::init(&proj_root)?;
    keystave_renderer::write_project_meta_json(
        &proj_root,
        "proj-core-arch",
        "分布式存储引擎架构演进 (ADR)",
        "adr_architect",
        "Raft 共识日志、断电混沌实验证伪与 io_uring Group Commit 架构演进全记录",
    )?;

    vault.upsert(
        &UpsertCaseRequest {
            case_id: "adr-001-raft-wal".to_string(),
            case_meta: Some(CaseMetaPatch {
                title: Some("ADR-001：Raft 共识日志与刷盘策略选型".to_string()),
                mode: Some("adr_architect".to_string()),
                track: Some("Storage-Engine".to_string()),
                tags: Some(vec!["raft".to_string(), "wal".to_string()]),
                status: Some("active".to_string()),
                summary: Some("压测尾延迟权衡与断电注入测试对异步刷盘假说的证伪。".to_string()),
            }),
            branch_id: "main".to_string(),
            section_heading: Some("存储刷盘策略推演".to_string()),
            nodes: vec![
                UpsertNodeInput {
                    id: "f-101".to_string(),
                    node_type: "fact".to_string(),
                    event_time: Some("2026-06-17".to_string()),
                    entities: vec!["ArchTeam".to_string(), "StorageLead".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-17".to_string()),
                    invalidated_at: None,
                    content: "NVMe 压测显示同步 fsync 在 64 并发下 P99 尾延迟突破 18.4ms"
                        .to_string(),
                    causes: vec![],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec!["#prin-001".to_string()],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
                UpsertNodeInput {
                    id: "n-301".to_string(),
                    node_type: "note".to_string(),
                    event_time: Some("2026-06-18".to_string()),
                    entities: vec!["StorageLead".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-18".to_string()),
                    invalidated_at: None,
                    content: "架构假说：依赖 OS PageCache 异步刷盘即可满足 3 副本 RPO=0"
                        .to_string(),
                    causes: vec!["#f-101".to_string()],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
                UpsertNodeInput {
                    id: "d-401".to_string(),
                    node_type: "decision".to_string(),
                    event_time: Some("2026-06-19".to_string()),
                    entities: vec!["ArchTeam".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-19".to_string()),
                    invalidated_at: None,
                    content: "决议 v1：生产环境默认开启异步 PageCache 写入模式".to_string(),
                    causes: vec!["#n-301".to_string()],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
                UpsertNodeInput {
                    id: "f-102".to_string(),
                    node_type: "fact".to_string(),
                    event_time: Some("2026-06-26".to_string()),
                    entities: vec!["ChaosBot".to_string(), "StorageLead".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-26".to_string()),
                    invalidated_at: None,
                    content: "Jepsen 全机架断电测试复现 3.1% 已提交日志回滚丢失".to_string(),
                    causes: vec![],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                },
            ],
        },
        "demo-seed",
    )?;

    vault.invalidate(
        &InvalidateRequest {
            case_id: "adr-001-raft-wal".to_string(),
            branch_id: "main".to_string(),
            target_node_id: "#n-301".to_string(),
            falsified_by_node_id: Some("#f-102".to_string()),
            invalidated_at: Some("2026-06-26".to_string()),
        },
        "demo-seed",
    )?;

    vault.upsert(
        &UpsertCaseRequest {
            case_id: "adr-002-io-uring-group-commit".to_string(),
            case_meta: Some(CaseMetaPatch {
                title: Some("ADR-002：基于 io_uring 的微秒级 Group Commit".to_string()),
                mode: Some("adr_architect".to_string()),
                track: Some("Kernel-IO-Pipeline".to_string()),
                tags: Some(vec!["io_uring".to_string(), "group-commit".to_string()]),
                status: Some("active".to_string()),
                summary: Some(
                    "重构双 RingBuffer 批量落盘管线，彻底解决 RPO=0 与低延迟矛盾。".to_string(),
                ),
            }),
            branch_id: "main".to_string(),
            section_heading: Some("Group Commit 架构定型".to_string()),
            nodes: vec![UpsertNodeInput {
                id: "d-201".to_string(),
                node_type: "decision".to_string(),
                event_time: Some("2026-06-28".to_string()),
                entities: vec!["StorageLead".to_string(), "ArchTeam".to_string()],
                is_folded: Some(false),
                recorded_at: Some("2026-06-28".to_string()),
                invalidated_at: None,
                content: "架构定型：采用 io_uring + 250μs Group Commit，P99 降至 1.1ms 且零丢数"
                    .to_string(),
                causes: vec!["#f-102".to_string()],
                supports: vec!["#d-401".to_string()],
                depends_on: vec![],
                links: vec!["#prin-001".to_string()],
                falsifies: vec![],
                supersedes: vec![],
                sources: vec![],
            }],
        },
        "demo-seed",
    )?;

    Ok(())
}

fn dispatch_workbench_request(
    method: &str,
    path: &str,
    body: &[u8],
    bridge: &TauriHostBridge,
    dev_config: &DevServeConfig,
) -> (u16, &'static str, Vec<u8>) {
    if method.eq_ignore_ascii_case("OPTIONS") {
        return (204, "text/plain; charset=utf-8", Vec::new());
    }

    if method.eq_ignore_ascii_case("POST") && path.starts_with("/api/mcp") {
        let parsed: Value = serde_json::from_slice(body).unwrap_or_else(|_| json!({}));
        let res = bridge
            .dispatch_ipc_command(
                "dispatch_builtin_mcp_rpc",
                json!({
                    "agent_name": "mcp:http-client",
                    "rpc": parsed
                }),
            )
            .unwrap_or_else(|e| json!({ "error": e.to_string() }));
        notify_desktop_shell(DesktopShellEvent::RefreshTrayStatus);
        let rpc_response = res.get("rpc_response").cloned().unwrap_or(res);
        let resp_body = serde_json::to_vec(&rpc_response).unwrap_or_default();
        return (200, "application/json; charset=utf-8", resp_body);
    }

    if method.eq_ignore_ascii_case("POST") && path.starts_with("/api/ipc") {
        let parsed: Value = serde_json::from_slice(body).unwrap_or_else(|_| json!({}));
        let cmd = parsed
            .get("command")
            .and_then(|v| v.as_str())
            .unwrap_or("snapshot_state");
        let payload = parsed.get("payload").cloned().unwrap_or_else(|| json!({}));

        let _ = bridge.dispatch_ipc_command(cmd, payload.clone());
        match cmd {
            "enter_lightweight_mcp_mode" => {
                notify_desktop_shell(DesktopShellEvent::ReleaseDesktopToTray);
            }
            "wake_workbench_from_tray" => {
                notify_desktop_shell(DesktopShellEvent::WakeDesktopWindow {
                    open_mcp_settings: false,
                });
            }
            "set_app_runtime_mode" => {
                let mode = payload
                    .get("mode")
                    .and_then(|v| v.as_str())
                    .unwrap_or("workbench");
                if mode.eq_ignore_ascii_case("headless_mcp")
                    || mode.eq_ignore_ascii_case("lightweight")
                {
                    notify_desktop_shell(DesktopShellEvent::ReleaseDesktopToTray);
                } else {
                    notify_desktop_shell(DesktopShellEvent::WakeDesktopWindow {
                        open_mcp_settings: false,
                    });
                }
            }
            "snapshot_state" => {}
            _ => {
                notify_desktop_shell(DesktopShellEvent::RefreshTrayStatus);
            }
        }
        let snap = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .unwrap_or_else(|_| json!({}));
        let resp_body = serde_json::to_vec(&snap).unwrap_or_default();
        return (200, "application/json; charset=utf-8", resp_body);
    }

    if path == "/icon.png" || path == "/apple-touch-icon.png" {
        return (200, "image/png", APP_ICON_PNG_256_BYTES.to_vec());
    }

    if path == "/favicon.ico" {
        return (200, "image/x-icon", APP_ICON_ICO_BYTES.to_vec());
    }

    if path.starts_with("/workbench-bundle.js") {
        if let Some(ref bundle_path) = dev_config.bundle_path {
            if let Ok(bytes) = std::fs::read(bundle_path) {
                if !bytes.is_empty() {
                    return (200, "application/javascript; charset=utf-8", bytes);
                }
            }
        }
        return (
            200,
            "application/javascript; charset=utf-8",
            WORKBENCH_BUNDLE_JS.as_bytes().to_vec(),
        );
    }

    let html_bytes = if let Some(hmr_port) = dev_config.hmr_port {
        inject_dev_hmr_script(OBSIDIAN_SPLIT_IDE_HTML, hmr_port).into_bytes()
    } else {
        OBSIDIAN_SPLIT_IDE_HTML.as_bytes().to_vec()
    };

    (200, "text/html; charset=utf-8", html_bytes)
}

fn read_http_request(stream: &mut TcpStream) -> Result<(String, Vec<u8>)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = Vec::with_capacity(8192);
    let mut chunk = [0u8; 8192];
    let mut header_end: Option<usize> = None;
    let mut content_length: usize = 0;

    loop {
        let n = match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => n,
            Err(err)
                if err.kind() == std::io::ErrorKind::WouldBlock
                    || err.kind() == std::io::ErrorKind::TimedOut =>
            {
                break;
            }
            Err(err) => return Err(err.into()),
        };
        buf.extend_from_slice(&chunk[..n]);

        if header_end.is_none() {
            let found = buf
                .windows(4)
                .position(|w| w == b"\r\n\r\n")
                .map(|idx| idx + 4)
                .or_else(|| buf.windows(2).position(|w| w == b"\n\n").map(|idx| idx + 2));
            if let Some(end) = found {
                header_end = Some(end);
                let header_str = String::from_utf8_lossy(&buf[..end]);
                for line in header_str.lines() {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.trim().eq_ignore_ascii_case("content-length") {
                            content_length = v.trim().parse::<usize>().unwrap_or(0);
                        }
                    }
                }
            }
        }

        if let Some(end) = header_end {
            if buf.len() >= end + content_length {
                break;
            }
        }
    }

    let Some(end) = header_end else {
        return Ok((String::new(), Vec::new()));
    };
    let header_str = String::from_utf8_lossy(&buf[..end]);
    let first_line = header_str.lines().next().unwrap_or("").to_string();
    let body_end = (end + content_length).min(buf.len());
    let body = buf[end..body_end].to_vec();
    Ok((first_line, body))
}

fn handle_http_connection(
    mut stream: TcpStream,
    bridge: &TauriHostBridge,
    dev_config: &DevServeConfig,
) -> Result<()> {
    let (first_line, body) = read_http_request(&mut stream)?;
    if first_line.is_empty() {
        return Ok(());
    }
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let path = parts.next().unwrap_or("/");

    let (status, content_type, resp_body) =
        dispatch_workbench_request(method, path, &body, bridge, dev_config);
    let status_text = if status == 204 { "No Content" } else { "OK" };
    let header = format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        resp_body.len()
    );
    stream.write_all(header.as_bytes())?;
    if !resp_body.is_empty() {
        stream.write_all(&resp_body)?;
    }
    Ok(())
}

const OBSIDIAN_SPLIT_IDE_HTML: &str = r##"<!DOCTYPE html>
<html lang="zh-CN" data-theme="maquette">
<head>
<meta charset="utf-8" />
<title>Keystave — Bi-Temporal Markdown &amp; 3D Sandbox Workbench</title>
<link rel="icon" type="image/png" sizes="256x256" href="/icon.png" />
<link rel="apple-touch-icon" sizes="256x256" href="/apple-touch-icon.png" />
<link rel="shortcut icon" href="/favicon.ico" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet" />
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/mingcute_icon@2.9.9/font/Mingcute.css" />
<style>
  :root {
    --bg-app: #08080A;
    --bg-sidebar: #0B0B0E;
    --bg-pane: #0D0D11;
    --bg-drawer: #0D0D12;
    --bg-surface: rgba(255, 255, 255, 0.032);
    --bg-surface-solid: #121217;
    --bg-elevated: #17171E;
    --bg-hover: rgba(255, 255, 255, 0.048);
    --bg-active: rgba(255, 255, 255, 0.085);
    --border-hairline: rgba(255, 255, 255, 0.055);
    --border-subtle: rgba(255, 255, 255, 0.055);
    --border-strong: rgba(255, 255, 255, 0.12);
    --border-specular: rgba(255, 255, 255, 0.09);
    --accent-indigo: #6366F1;
    --accent-indigo-soft: rgba(99, 102, 241, 0.18);
    --accent-emerald: #10B981;
    --accent-amber: #F59E0B;
    --accent-rose: #F43F5E;
    --accent-sky: #38BDF8;
    --text-primary: #F4F4F6;
    --text-secondary: #A1A1AA;
    --text-muted: #71717A;
    --text-faint: #52525B;
    /* English-First Precision Typography Stack */
    --font-sans: "Plus Jakarta Sans", "Inter", -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", sans-serif;
    --font-display: "Plus Jakarta Sans", "Inter", -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", sans-serif;
    --font-mono: "JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
    /* Harmonious 6-Tier Modular Type Scale (Zero Sub-11px Dissonance) */
    --fs-2xs: 11px;
    --fs-xs: 12px;
    --fs-sm: 13px;
    --fs-base: 14px;
    --fs-md: 15px;
    --fs-lg: 18px;
    --ease-spring: cubic-bezier(0.16, 1, 0.3, 1);
    --ease-out-quart: cubic-bezier(0.25, 1, 0.5, 1);
    /* shadcn/ui Base Primitive Tokens Adapted to Editorial Obsidian (DESIGN.md) */
    --background: #0f0f0e;
    --foreground: #faf9f5;
    --card: #141413;
    --card-foreground: #faf9f5;
    --popover: #1c1b19;
    --popover-foreground: #faf9f5;
    --primary: #faf9f5;
    --primary-foreground: #141413;
    --secondary: #1c1b19;
    --secondary-foreground: #d4d2ca;
    --muted: #141413;
    --muted-foreground: #a09d96;
    --accent: #242320;
    --accent-foreground: #faf9f5;
    --destructive: #f43f5e;
    --border: #262522;
    --input: #0d0d0c;
    --ring: #363430;
    --radius: 8px;
    color-scheme: dark;
  }

  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.14) transparent;
  }
  *::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  *::-webkit-scrollbar-track {
    background: transparent;
  }
  *::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.13);
    border-radius: 999px;
  }
  *::-webkit-scrollbar-thumb:hover {
    background: rgba(255, 255, 255, 0.25);
  }
  *::-webkit-scrollbar-corner {
    background: transparent;
  }
  html, body {
    color-scheme: dark;
  }
  body {
    background: var(--bg-app);
    color: var(--text-primary);
    height: 100vh;
    width: 100vw;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    font-family: var(--font-sans);
    font-size: var(--fs-sm);
    line-height: 1.5;
    font-optical-sizing: auto;
    font-variant-numeric: tabular-nums;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
    letter-spacing: -0.011em;
  }

  .ks-svg-icon, .mgc-icon {
    display: inline-block;
    vertical-align: -2px;
    flex-shrink: 0;
  }

  /* ── Restrained Luxury Top Command Bar (Strict Overflow Protection + Symmetric In-Flow Centering) ── */
  .obsidian-topbar {
    height: 44px;
    background: #08080A;
    border-bottom: 1px solid var(--border-hairline);
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: 10px;
    padding: 0 12px;
    font-size: var(--fs-xs);
    user-select: none;
    white-space: nowrap;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    flex-shrink: 0;
    z-index: 45;
  }
  .obsidian-topbar::-webkit-scrollbar { display: none; }
  .topbar-left, .topbar-center, .topbar-right {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    white-space: nowrap;
  }
  .topbar-left {
    justify-self: stretch;
    justify-content: flex-start;
    overflow: hidden;
  }
  .topbar-left .ks-custom-select.ks-cs-inline,
  .topbar-left select.ks-select {
    flex: 0 1 auto;
    min-width: 72px;
  }
  .topbar-center {
    justify-self: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .topbar-right {
    justify-self: stretch;
    justify-content: flex-end;
  }
  .brand-pill {
    display: inline-flex;
    align-items: center;
    font-family: var(--font-display);
    font-weight: 700;
    font-size: 13.5px;
    letter-spacing: -0.02em;
    color: #FAF9F5;
    padding: 3px 6px 3px 2px;
    background: transparent;
    border: none;
    white-space: nowrap;
    flex-shrink: 0;
    user-select: none;
  }
  .ks-brand-wordmark-svg {
    height: 11.5px;
    width: auto;
    display: block;
    flex-shrink: 0;
  }

  /* ── Primary 2-Tab Segmented Toggle: Spatial Canvas ⇄ Document Editor (Borderless Ghost Tabs) ── */
  .stage-mode-segmented {
    position: relative;
    display: inline-grid;
    grid-template-columns: repeat(2, 1fr);
    align-items: center;
    background: transparent;
    border: none;
    border-radius: 7px;
    padding: 2px;
    gap: 2px;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .stage-seg-slider {
    position: absolute;
    top: 2px;
    bottom: 2px;
    left: 2px;
    width: calc((100% - 4px) / 2);
    border-radius: 5px;
    background: #1c1b19;
    border: 1px solid transparent;
    box-shadow: none;
    transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
    pointer-events: none;
    z-index: 0;
  }
  .stage-mode-segmented[data-active-stage-tab="preview"] .stage-seg-slider {
    transform: translate3d(100%, 0, 0);
  }
  .stage-seg-btn {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 4px 12px;
    border-radius: 5px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-muted);
    font-size: var(--fs-xs);
    font-weight: 500;
    font-family: var(--font-sans);
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: background 0.16s ease, color 0.18s ease;
  }
  .stage-seg-btn:hover:not(.active) {
    background: rgba(255, 255, 255, 0.04);
    color: var(--text-secondary);
  }
  .stage-seg-btn.active {
    color: var(--text-primary);
    font-weight: 600;
  }

  .ks-btn, select.ks-select {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: #141413;
    color: var(--text-secondary);
    border: 1px solid var(--border-hairline);
    padding: 4.5px 9px;
    border-radius: 6px;
    font-size: var(--fs-xs);
    font-family: var(--font-sans);
    font-weight: 500;
    line-height: 1.35;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: background 0.16s cubic-bezier(0.22, 1, 0.36, 1), color 0.16s ease, border-color 0.16s ease, transform 0.12s ease;
  }
  select.ks-select {
    appearance: none;
    -webkit-appearance: none;
    background-color: #141413;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23a09d96' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 9px center;
    background-size: 12px 12px;
    padding-right: 28px;
    max-width: 210px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ks-btn:hover, select.ks-select:hover {
    background-color: #1b1a18;
    color: var(--text-primary);
    border-color: var(--border-strong);
  }
  .obsidian-topbar .ks-btn,
  .obsidian-topbar select.ks-select {
    background-color: transparent;
    border-color: transparent;
  }
  .obsidian-topbar .ks-btn:hover,
  .obsidian-topbar select.ks-select:hover {
    background-color: #1c1b19;
    color: var(--text-primary);
    border-color: transparent;
  }
  .ks-btn:active {
    transform: scale(0.98);
  }
  .ks-btn.active {
    background: #242320;
    color: var(--text-primary);
    border-color: rgba(255, 255, 255, 0.2);
    font-weight: 600;
  }
  .obsidian-topbar .ks-btn.active {
    background: #1c1b19;
    color: #faf9f5;
    border-color: transparent;
  }
  .ks-btn.cmdk-trigger {
    background: #1c1b19;
    border-color: #363430;
    color: #faf9f5;
    font-weight: 600;
  }
  .ks-btn.cmdk-trigger:hover {
    background: #242320;
    border-color: rgba(250, 249, 245, 0.28);
    color: #faf9f5;
  }
  .kbd-hint {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    padding: 1px 5px;
    border-radius: 4px;
    background: #141413;
    color: #a09d96;
    border: 1px solid #262522;
    white-space: nowrap;
    flex-shrink: 0;
  }
  @keyframes ksSyncSpin {
    from {
      transform: rotate(0deg);
    }
    to {
      transform: rotate(360deg);
    }
  }
  .save-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: #a09d96;
    font-size: var(--fs-2xs);
    font-family: var(--font-mono);
    padding: 3.5px 8px;
    border-radius: 6px;
    background: transparent;
    border: 1px solid transparent;
    max-width: 168px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .save-badge .save-status-icon {
    color: currentColor;
    vertical-align: -1.5px;
    flex-shrink: 0;
    transform-origin: 50% 50%;
    transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), color 0.18s ease;
  }
  .save-badge[data-sync-state="editing"] .save-status-icon {
    color: #f59e0b;
    animation: ksSyncSpin 1.35s linear infinite;
  }
  .save-badge[data-sync-state="syncing"] .save-status-icon,
  .save-badge[data-sync-spinning="true"] .save-status-icon {
    color: #faf9f5;
    animation: ksSyncSpin 0.65s linear infinite;
  }
  .cursor-link-indicator,
  .topbar-right #theme-select {
    display: none;
  }
  .ks-icon-only-btn {
    width: 26px;
    height: 26px;
    padding: 0;
    justify-content: center;
  }

  /* ── Main 3-Column Unified Workspace (Ribbon | Resizable & Collapsible Left Sidebar | Unified Main Stage) ── */
  .obsidian-workspace {
    --sidebar-width: 248px;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: row;
    overflow: hidden;
    position: relative;
  }
  .obsidian-workspace[data-sidebar-resizing="true"],
  .obsidian-workspace[data-sidebar-resizing="true"] * {
    cursor: col-resize !important;
    user-select: none !important;
  }

  /* Column 0: Minimalist Monochrome MingCute Icon Ribbon (Dedicated Sidebar View Switcher) */
  .obsidian-ribbon {
    width: 44px;
    min-width: 44px;
    max-width: 44px;
    flex: 0 0 44px;
    background: var(--bg-app);
    border-right: 1px solid var(--border-hairline);
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 10px 0;
    gap: 6px;
    color: var(--text-muted);
    z-index: 90;
  }
  .ribbon-icon {
    position: relative;
    width: 30px;
    height: 30px;
    padding: 0;
    border-radius: 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    background: transparent;
    color: var(--text-muted);
    border: 1px solid transparent;
    appearance: none;
    -webkit-appearance: none;
    outline: none;
    transition: all 0.15s ease;
  }
  .ribbon-icon svg {
    width: 15.5px;
    height: 15.5px;
    flex-shrink: 0;
  }
  .ribbon-icon:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .ribbon-icon.active {
    background: #242320;
    color: #faf9f5;
    border-color: #363430;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  }

  /* Column 1: Left Vault Explorer Sidebar — Resizable (180px..420px), Docked when Active, Out-of-Flow Floating on Hover when Collapsed */
  .obsidian-sidebar {
    position: relative;
    width: var(--sidebar-width, 248px);
    min-width: 180px;
    max-width: 420px;
    flex: 0 0 var(--sidebar-width, 248px);
    background: var(--bg-sidebar);
    border-right: 1px solid var(--border-hairline);
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
    padding: 10px 8px 8px 8px;
    gap: 8px;
    z-index: 80;
    transition:
      transform 0.2s var(--ease-spring),
      opacity 0.16s ease,
      box-shadow 0.2s ease,
      border-color 0.16s ease;
  }
  .obsidian-workspace[data-sidebar-resizing="true"] .obsidian-sidebar {
    transition: none;
  }
  .obsidian-workspace[data-sidebar-state="collapsed"] .obsidian-sidebar {
    position: absolute;
    left: 44px;
    top: 0;
    bottom: 0;
    width: var(--sidebar-width, 248px);
    min-width: 180px;
    max-width: 420px;
    transform: translateX(-14px);
    opacity: 0;
    pointer-events: none;
    border-right: 1px solid rgba(255, 255, 255, 0.12);
    box-shadow: none;
    z-index: 85;
  }
  .obsidian-workspace[data-sidebar-state="collapsed"][data-sidebar-hover="true"] .obsidian-sidebar {
    transform: translateX(0);
    opacity: 1;
    pointer-events: auto;
    border-right-color: rgba(255, 255, 255, 0.15);
    box-shadow:
      20px 0 48px rgba(0, 0, 0, 0.78),
      4px 0 14px rgba(0, 0, 0, 0.45);
  }
  .sidebar-resize-handle {
    position: absolute;
    top: 0;
    bottom: 0;
    right: 0;
    width: 6px;
    cursor: col-resize;
    z-index: 92;
    background: transparent;
  }
  .sidebar-resize-handle::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    right: 0;
    width: 2px;
    background: transparent;
    transition: background 0.15s ease;
  }
  .sidebar-resize-handle:hover::after,
  .obsidian-workspace[data-sidebar-resizing="true"] .sidebar-resize-handle::after {
    background: rgba(245, 166, 35, 0.65);
  }

  /* Dedicated Full-Height Sidebar Panels switched via .obsidian-ribbon [data-sidebar-tab] */
  .sidebar-tab-panel {
    display: none !important;
    flex: 1;
    min-height: 0;
    flex-direction: column;
    overflow: hidden;
  }
  .obsidian-sidebar[data-sidebar-tab="docs"] > .sidebar-tab-panel[data-tab-panel="docs"],
  .obsidian-sidebar[data-sidebar-tab="entities"] > .sidebar-tab-panel[data-tab-panel="entities"],
  .obsidian-sidebar[data-sidebar-tab="mutations"] > .sidebar-tab-panel[data-tab-panel="mutations"],
  .obsidian-sidebar > .sidebar-tab-panel.ks-plugin-sidebar-panel:not([hidden]),
  .obsidian-left-sidebar > .sidebar-tab-panel.ks-plugin-sidebar-panel:not([hidden]) {
    display: flex !important;
    animation: ksSidebarPanelIn 0.16s cubic-bezier(0.22, 1, 0.36, 1);
  }
  @keyframes ksSidebarPanelIn {
    from {
      opacity: 0.4;
      transform: translateY(4px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
  .sidebar-primary-docs,
  .sidebar-primary-entities,
  .sidebar-primary-mutations {
    flex: 1;
    min-height: 0;
    flex-direction: column;
    overflow: hidden;
  }
  .sidebar-section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: var(--fs-2xs);
    font-weight: 600;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    text-transform: uppercase;
    margin-bottom: 8px;
    padding: 2px 6px 6px 6px;
    border-bottom: 1px solid var(--border-hairline);
    white-space: nowrap;
    flex-shrink: 0;
    min-width: 0;
    max-width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    -ms-overflow-style: none;
  }
  .sidebar-section-header::-webkit-scrollbar {
    display: none;
    width: 0;
    height: 0;
  }
  .sidebar-header-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .sidebar-count-pill {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    padding: 0.5px 5.5px;
    border-radius: 4px;
    background: #141413;
    color: #a09d96;
    border: 1px solid #262522;
    flex-shrink: 0;
  }
  #vault-file-list {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 3px;
    overflow-y: auto;
    overflow-x: hidden;
    flex: 1;
    padding-right: 2px;
  }
  .tree-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 7px 8px;
    border-radius: 6px;
    cursor: pointer;
    color: var(--text-secondary);
    border: 1px solid transparent;
    transition: all 0.14s ease;
    position: relative;
    min-width: 0;
  }
  .tree-item:hover {
    background: #161514;
    color: var(--text-primary);
    border-color: #262522;
  }
  .tree-item.active {
    background: #1c1b19;
    color: var(--text-primary);
    border-color: #363430;
  }
  .tree-item.kind-case.active {
    border-color: rgba(56, 189, 248, 0.36);
    background: rgba(56, 189, 248, 0.06);
  }
  .tree-item.kind-principle.active {
    border-color: rgba(245, 158, 11, 0.38);
    background: rgba(245, 158, 11, 0.06);
  }
  .tree-item.kind-source.active {
    border-color: rgba(129, 140, 248, 0.38);
    background: rgba(129, 140, 248, 0.06);
  }
  .tree-icon { color: var(--text-muted); margin-top: 2px; flex-shrink: 0; transition: color 0.14s ease; }
  .tree-item.active .tree-icon { color: var(--text-primary); }
  .tree-item.kind-case .tree-icon {
    color: #38bdf8;
  }
  .tree-item.kind-case:hover .tree-icon,
  .tree-item.kind-case.active .tree-icon {
    color: #7dd3fc;
  }
  .tree-item.kind-principle .tree-icon {
    color: #f59e0b;
  }
  .tree-item.kind-principle:hover .tree-icon,
  .tree-item.kind-principle.active .tree-icon {
    color: #fbbf24;
  }
  .tree-item.kind-source .tree-icon {
    color: #818cf8;
  }
  .tree-item.kind-source:hover .tree-icon,
  .tree-item.kind-source.active .tree-icon {
    color: #a5b4fc;
  }
  .tree-meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
  .tree-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-width: 0;
  }
  .tree-title {
    font-size: var(--fs-sm);
    font-weight: 500;
    line-height: 1.38;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1;
    min-width: 0;
  }
  .tree-node-count {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: #a09d96;
    background: #141413;
    border: 1px solid #262522;
    border-radius: 4px;
    padding: 0 5px;
    flex-shrink: 0;
  }
  .tree-node-count.is-case-count,
  .tree-node-count.is-principle-count,
  .tree-node-count.is-source-ref {
    color: #d4d2ca;
    border-color: #262522;
    background: #141413;
  }
  .tree-node-count.is-case-count::before,
  .tree-node-count.is-principle-count::before,
  .tree-node-count.is-source-ref::before {
    content: "";
    width: 4.5px;
    height: 4.5px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .tree-node-count.is-case-count::before {
    background: #38bdf8;
  }
  .tree-node-count.is-principle-count::before {
    background: #f59e0b;
  }
  .tree-node-count.is-source-ref::before {
    background: #818cf8;
  }
  .tree-group-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 8px 3px 8px;
    margin-top: 4px;
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.06em;
    color: var(--text-faint);
    text-transform: uppercase;
    user-select: none;
  }
  .tree-group-header:first-child {
    margin-top: 0;
  }
  .tree-group-header > span:first-child {
    display: inline-flex;
    align-items: center;
    gap: 5.5px;
  }
  .tree-group-header.case-tier > span:first-child::before,
  .tree-group-header.principle-tier > span:first-child::before,
  .tree-group-header.source-tier > span:first-child::before {
    content: "";
    width: 5px;
    height: 5px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .tree-group-header.case-tier {
    color: #7dd3fc;
  }
  .tree-group-header.case-tier > span:first-child::before {
    background: #38bdf8;
  }
  .tree-group-header.principle-tier {
    color: #fcd34d;
  }
  .tree-group-header.principle-tier > span:first-child::before {
    background: #f59e0b;
  }
  .tree-group-header.source-tier {
    color: #a5b4fc;
  }
  .tree-group-header.source-tier > span:first-child::before {
    background: #818cf8;
  }
  .tree-group-count {
    font-size: 10px;
    color: var(--text-faint);
  }
  .tree-path {
    font-size: var(--fs-2xs);
    color: var(--text-faint);
    font-family: var(--font-mono);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* ── Entity Threads Panel inside Left Sidebar (`data-tab-panel="entities"`) ── */
  .entity-chips-wrap {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 2px 2px;
    overflow-y: auto;
    overflow-x: hidden;
    flex: 1;
    min-height: 0;
  }
  .entity-chip {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 3px;
    width: 100%;
    text-align: left;
    background: #141413;
    color: #d4d2ca;
    border: 1px solid #262522;
    border-radius: 6px;
    padding: 7px 9px;
    font-size: var(--fs-xs);
    font-family: var(--font-sans);
    font-weight: 500;
    cursor: pointer;
    flex-shrink: 0;
    transition: all 0.14s ease;
  }
  .entity-chip:hover {
    border-color: #363430;
    color: #faf9f5;
    background: #1c1b19;
  }
  .entity-chip.active {
    background: #242320;
    color: #faf9f5;
    border-color: #363430;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
  }
  .entity-chip-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-width: 0;
  }
  .entity-chip-name {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--fs-sm);
    font-weight: 500;
    color: inherit;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ks-entity-avatar {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: 5px;
    background: #0d0d0c;
    border: 1px solid rgba(255, 255, 255, 0.07);
    flex-shrink: 0;
    overflow: hidden;
    transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.14s ease;
  }
  .entity-chip:hover .ks-entity-avatar,
  .entity-chip.active .ks-entity-avatar {
    transform: scale(1.06);
    border-color: rgba(255, 255, 255, 0.16);
  }
  .ks-entity-avatar-svg {
    display: block;
    width: 100%;
    height: 100%;
  }
  .entity-chip-sub {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .entity-chip-count {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: #a09d96;
    background: #0f0f0e;
    border: 1px solid #262522;
    border-radius: 4px;
    padding: 0 5px;
    flex-shrink: 0;
  }

  /* ── Mutation Log Panel inside Left Sidebar (`data-tab-panel="mutations"`) ── */
  .mut-toggle-latest {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-faint);
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 96px;
    text-transform: none;
  }
  #sidebar-mutation-list {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 5px;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 2px 2px;
  }
  .mutation-card {
    background: #141413;
    border: 1px solid #262522;
    border-radius: 6px;
    padding: 7px 9px;
    font-size: var(--fs-2xs);
    display: flex;
    flex-direction: column;
    gap: 4px;
    cursor: pointer;
    transition: background 0.14s ease, border-color 0.14s ease, transform 0.12s ease;
  }
  .mutation-card:hover {
    background: #1c1b19;
    border-color: #363430;
  }
  .mutation-card.active-diff {
    background: #1e1d1a;
    border-color: rgba(250, 249, 245, 0.28);
  }
  .mut-diff-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--font-mono);
    font-size: 10px;
    color: #d4d2ca;
    background: #1c1b19;
    border: 1px solid #262522;
    border-radius: 4px;
    padding: 1px 5.5px;
    flex-shrink: 0;
  }
  .mut-diff-badge::before {
    content: "";
    width: 4.5px;
    height: 4.5px;
    border-radius: 50%;
    background: #38bdf8;
    flex-shrink: 0;
  }
  .mut-summary {
    color: var(--text-secondary);
    line-height: 1.38;
    font-size: var(--fs-xs);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mut-file-line {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mut-meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    color: var(--text-faint);
    font-size: var(--fs-2xs);
    font-family: var(--font-mono);
    white-space: nowrap;
  }
  .mut-undo-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: #1c1b19;
    color: #d4d2ca;
    border: 1px solid #262522;
    border-radius: 4px;
    padding: 1.5px 6px;
    font-size: var(--fs-2xs);
    font-family: var(--font-sans);
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: all 0.14s ease;
  }
  .mut-undo-btn:hover {
    background: #242320;
    color: #faf9f5;
    border-color: #363430;
  }

  /* Left Sidebar Bottom Settings Trigger Button (Item 3) */
  .sidebar-settings-trigger {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    width: 100%;
    padding: 6.5px 8px;
    border-radius: 6px;
    background: #141413;
    border: 1px solid #262522;
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    font-family: var(--font-sans);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: all 0.15s ease;
  }
  .sidebar-settings-trigger:hover {
    background: #1c1b19;
    color: var(--text-primary);
    border-color: #363430;
  }
  .settings-trigger-left {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .settings-trigger-summary {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: #a09d96;
    background: #0f0f0e;
    padding: 1px 6px;
    border-radius: 4px;
    border: 1px solid #262522;
    flex-shrink: 0;
  }

  /* ── Item 1: Instant Floating Custom Tooltip for Left Sidebar Items (#ks-sidebar-tooltip) ── */
  .ks-sidebar-tooltip {
    position: fixed;
    left: 296px;
    top: 80px;
    max-width: 340px;
    min-width: 220px;
    background: #111118;
    border: 1px solid rgba(255, 255, 255, 0.18);
    box-shadow: 0 16px 42px rgba(0, 0, 0, 0.84);
    border-radius: 7px;
    padding: 9px 12px;
    z-index: 140;
    pointer-events: none;
    opacity: 0;
    transform: translateX(-4px) scale(0.98);
    transition: opacity 0.12s ease, transform 0.12s var(--ease-spring);
  }
  .ks-sidebar-tooltip.visible {
    opacity: 1;
    transform: translateX(0) scale(1);
  }
  .ks-tip-badge-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 4px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-muted);
  }
  .ks-tip-kind {
    padding: 1px 6px;
    border-radius: 3px;
    background: #1B1B26;
    color: #E4E4E7;
    font-weight: 600;
  }
  .ks-tip-title {
    font-size: var(--fs-sm);
    font-weight: 600;
    color: #F4F4F6;
    line-height: 1.4;
    margin-bottom: 4px;
    word-break: break-word;
  }
  .ks-tip-meta {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-secondary);
    display: flex;
    align-items: center;
    gap: 8px;
  }

  /* ── Column 2: Unified Main Stage (Flex Row: Spatial Canvas + Real-Width Content Drawer / Full-Bleed Preview) ── */
  .unified-main-stage {
    position: relative;
    flex: 1 1 0%;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: var(--bg-pane);
    display: flex;
    flex-direction: row;
    align-items: stretch;
  }

  /* ── Spatial Canvas Stage (.obsidian-graph-pane) ── */
  .obsidian-graph-pane {
    position: relative;
    flex: 1 1 0%;
    min-width: 0;
    height: 100%;
    display: flex;
    flex-direction: column;
    background: #070709;
    overflow: hidden;
    transition: opacity 0.24s var(--ease-spring);
  }
  .unified-main-stage[data-stage-mode="preview"] .obsidian-graph-pane {
    flex: 0 0 0px;
    width: 0;
    min-width: 0;
    opacity: 0;
    pointer-events: none;
    overflow: hidden;
    z-index: 0;
  }

  .pane-tab-bar {
    position: relative;
    height: 38px;
    background: #0B0B0E;
    border-bottom: 1px solid var(--border-hairline);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 12px;
    font-size: var(--fs-xs);
    flex-shrink: 0;
    white-space: nowrap;
    z-index: 65;
  }
  .pane-tab-group {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .scope-doc-count {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    padding: 0.5px 5px;
    border-radius: 4px;
    background: #1c1b19;
    color: #d4d2ca;
    border: 1px solid transparent;
    white-space: nowrap;
    flex-shrink: 0;
  }
  #scope-toggle-btn[data-canvas-scope="file"] .scope-doc-count {
    background: rgba(217, 119, 87, 0.16);
    color: #f3b89f;
    border-color: transparent;
  }

  /* ── Item 1: Unified Hover-Droplist + Click-Cycle Toolbar Buttons (Ghost Buttons) ── */
  .ks-toolbar-dropdown {
    position: relative;
    display: inline-flex;
    align-items: center;
  }
  .ks-toolbar-dropdown::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: 100%;
    height: 8px;
    pointer-events: auto;
  }
  .ks-toolbar-trigger-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: transparent;
    color: var(--text-secondary);
    border: 1px solid transparent;
    padding: 4.5px 10px;
    border-radius: 6px;
    font-size: var(--fs-xs);
    font-family: var(--font-sans);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }
  #layout-cycle-btn,
  #view-mode-cycle-btn,
  #theme-cycle-btn {
    justify-content: center;
  }
  .ks-toolbar-dropdown:hover .ks-toolbar-trigger-btn,
  .ks-toolbar-trigger-btn:hover,
  .ks-toolbar-trigger-btn[data-overview-open="true"] {
    background: #1c1b19;
    color: var(--text-primary);
    border-color: transparent;
  }
  .ks-trigger-badge {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    padding: 0.5px 5.5px;
    border-radius: 4px;
    background: #1c1b19;
    color: #a09d96;
    border: 1px solid transparent;
  }
  .ks-trigger-chevron {
    display: none;
  }
  .ks-toolbar-droplist {
    position: absolute;
    top: calc(100% + 5px);
    right: 0;
    min-width: 236px;
    background: #141413;
    border: 1px solid #262522;
    box-shadow:
      0 20px 52px rgba(0, 0, 0, 0.85),
      inset 0 1px 0 rgba(255, 255, 255, 0.05);
    border-radius: 10px;
    padding: 5px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    opacity: 0;
    visibility: hidden;
    transform: translateY(-5px) scale(0.985);
    pointer-events: none;
    transition:
      opacity 0.16s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      visibility 0.16s ease;
    z-index: 110;
  }
  .ks-toolbar-droplist.ks-droplist-left {
    left: 0;
    right: auto;
  }
  .ks-toolbar-dropdown:hover .ks-toolbar-droplist,
  .ks-toolbar-dropdown.open .ks-toolbar-droplist {
    opacity: 1;
    visibility: visible;
    transform: translateY(0) scale(1);
    pointer-events: auto;
  }
  .ks-menu-hover-pill {
    position: absolute;
    left: 5px;
    right: 5px;
    top: 0;
    height: 30px;
    border-radius: 6px;
    background: #242320;
    border: 1px solid rgba(255, 255, 255, 0.06);
    opacity: 0;
    pointer-events: none;
    z-index: 0;
    transition:
      transform 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      height 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      opacity 0.14s ease;
  }
  .ks-droplist-header {
    position: relative;
    z-index: 1;
    font-size: var(--fs-2xs);
    font-family: var(--font-mono);
    color: var(--text-faint);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    padding: 4px 8px 2px 8px;
  }
  .ks-droplist-item {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    padding: 6.5px 8px;
    border-radius: 6px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    font-family: var(--font-sans);
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
    transition:
      background 0.16s cubic-bezier(0.22, 1, 0.36, 1),
      color 0.16s ease,
      border-color 0.16s ease;
  }
  .ks-droplist-item:hover {
    color: var(--text-primary);
  }
  .ks-toolbar-droplist:not([data-has-hover-pill="true"]) .ks-droplist-item:hover {
    background: #242320;
  }
  .ks-droplist-item.active {
    background: rgba(255, 255, 255, 0.045);
    color: #faf9f5;
    border-color: rgba(255, 255, 255, 0.11);
    font-weight: 600;
  }
  .ks-droplist-item-left {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }
  .ks-droplist-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--text-faint);
    flex-shrink: 0;
    transition: background 0.16s ease, transform 0.16s ease;
  }
  .ks-droplist-item:hover .ks-droplist-dot {
    transform: scale(1.15);
  }
  .ks-droplist-item.active .ks-droplist-dot {
    background: #10B981;
  }
  .ks-droplist-tag {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    background: #1b1a18;
    padding: 0.5px 5.5px;
    border-radius: 4px;
  }
  .ks-droplist-divider {
    position: relative;
    z-index: 1;
    height: 1px;
    background: var(--border-hairline);
    margin: 3px 4px;
  }
  .graph-canvas-wrap {
    flex: 1;
    min-height: 0;
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    z-index: 10;
  }
  #bitemporal-graph-canvas {
    width: 100%;
    height: 100%;
    display: block;
    cursor: default;
  }
  #bitemporal-graph-canvas:active,
  #bitemporal-graph-canvas[data-dragging="true"],
  body.ks-canvas-dragging,
  body.ks-canvas-dragging * {
    cursor: grabbing !important;
    user-select: none !important;
  }

  /* ── Pure Document Content Container Drawer & Full-Bleed Preview Stage (.obsidian-editor-pane) ── */
  .obsidian-editor-pane {
    display: flex;
    flex-direction: column;
    /* Single source of truth for the drawer surface: the sticky CodeMirror gutter reuses it
     * (see `.cm-gutters`) so scrolled lines can never bleed through the line numbers. */
    background: var(--bg-drawer);
    overflow: hidden;
    transition:
      transform 0.34s var(--ease-spring),
      box-shadow 0.3s var(--ease-spring),
      border-color 0.22s ease,
      opacity 0.22s ease;
  }

  /* ── Item 2: Mode A — Full-Bleed Document Preview & Agent Focus Mode (100% Container Width & Height!) ── */
  .unified-main-stage[data-stage-mode="preview"] .obsidian-editor-pane {
    position: relative;
    flex: 1;
    width: 100%;
    min-width: 0;
    max-width: none;
    height: 100%;
    transform: translateX(0) !important;
    z-index: 25;
    border: none;
    border-radius: 0;
    box-shadow: none;
  }
  .unified-main-stage[data-stage-mode="preview"] .drawer-edge-grip {
    display: none;
  }
  .unified-main-stage[data-stage-mode="preview"] .drawer-full-body {
    width: 100%;
    min-width: 0;
    max-width: none;
    height: 100%;
    flex: 1;
    padding-left: 0;
  }
  .unified-main-stage[data-stage-mode="preview"] .obsidian-doc-header {
    width: 100%;
    max-width: none;
    margin: 0;
    padding: 16px 26px 12px 26px;
  }
  .unified-main-stage[data-stage-mode="preview"] .obs-properties-grid {
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  }
  .unified-main-stage[data-stage-mode="preview"] #cm6-editor-host {
    width: 100%;
    max-width: none;
    height: 100%;
    flex: 1;
    margin: 0;
  }
  /* Left padding of `.cm-scroller` must stay `0`: anything left of the opaque gutter is a strip
   * where horizontally scrolled lines remain visible next to the line numbers. Preview mode moves
   * that breathing room *inside* the opaque gutter instead. */
  .unified-main-stage[data-stage-mode="preview"] .cm-scroller {
    padding: 14px 26px 42px 0;
  }
  .unified-main-stage[data-stage-mode="preview"] .cm-gutters {
    padding-left: 14px !important;
  }

  /* Mode B: Right-Side Content-Area Drawer Container (when in "canvas" stage mode)
   * Occupies real layout width (`--drawer-w`, default 560px, drag-resizable 300-920px) as a
   * full-height flex sibling of `.obsidian-graph-pane`. When collapsed (`closed` / `peek`),
   * shrinks to 0px width so `.obsidian-graph-pane` expands to 100% of the stage width, while
   * `.drawer-full-body` and `.drawer-head` maintain `min-width: var(--drawer-w, 560px)` so inner
   * text never re-wraps during the collapse/expand transition.
   */
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane {
    position: relative;
    height: 100%;
    width: var(--drawer-w, 560px);
    flex: 0 0 var(--drawer-w, 560px);
    min-width: 0;
    z-index: 35;
    border-left: 1px solid var(--border-hairline);
    border-top: none;
    border-bottom: none;
    border-radius: 0;
    box-shadow: none;
    transition:
      width 0.24s cubic-bezier(0.22, 1, 0.36, 1),
      flex-basis 0.24s cubic-bezier(0.22, 1, 0.36, 1),
      border-color 0.2s ease,
      opacity 0.2s ease;
  }
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-resizing="true"] {
    transition: none !important;
  }
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane:has(> .drawer-edge-grip:hover),
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-grip-hover="true"],
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-resizing="true"] {
    border-left-color: rgba(255, 255, 255, 0.14);
  }
  .unified-main-stage[data-stage-mode="canvas"] .drawer-head,
  .unified-main-stage[data-stage-mode="canvas"] .drawer-full-body {
    width: var(--drawer-w, 560px);
    min-width: var(--drawer-w, 560px);
    max-width: var(--drawer-w, 560px);
  }

  /* Left Edge Width-Drag Grip (8px hit zone) inside the Document Container. */
  .drawer-edge-grip {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 42;
    cursor: col-resize;
    touch-action: none;
  }
  .drawer-edge-grip::after {
    content: "";
    width: 2px;
    height: 34px;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.34);
    opacity: 0;
    transition:
      opacity 0.2s ease,
      background 0.18s ease,
      height 0.18s var(--ease-spring);
  }
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-state="expanded"] .drawer-edge-grip::after {
    opacity: 0.22;
  }
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-state="expanded"] .drawer-edge-grip:hover::after,
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-resizing="true"] .drawer-edge-grip::after {
    opacity: 1;
    background: rgba(255, 255, 255, 0.42);
    height: 52px;
  }
  body.ks-drawer-resizing,
  body.ks-drawer-resizing * {
    cursor: col-resize !important;
    user-select: none !important;
  }

  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-state="closed"],
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-state="peek"] {
    width: 0px !important;
    flex: 0 0 0px !important;
    border-left-width: 0px;
    opacity: 0;
    pointer-events: none;
  }

  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-state="expanded"] {
    width: var(--drawer-w, 560px);
    flex: 0 0 var(--drawer-w, 560px);
    opacity: 1;
    cursor: default;
  }

  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-state="closed"] .drawer-full-body,
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-state="peek"] .drawer-full-body,
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-state="closed"] .drawer-view,
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-state="peek"] .drawer-view {
    pointer-events: none !important;
    user-select: none;
  }
  .unified-main-stage[data-stage-mode="canvas"] .obsidian-editor-pane[data-drawer-state="expanded"] .drawer-full-body {
    pointer-events: auto;
    user-select: auto;
  }

  .drawer-full-body {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    padding-left: 6px;
  }

  .editor-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 100%;
    padding: 0 8px;
    border-bottom: 1.5px solid var(--text-primary);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    color: var(--text-primary);
    white-space: nowrap;
    min-width: 0;
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tab-meta-group {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
    white-space: nowrap;
  }

  /* Obsidian 1.5+ Document Header & Structured Properties Panel */
  .obsidian-doc-header {
    padding: 14px 20px 12px 18px;
    border-bottom: 1px solid var(--border-hairline);
    background: #0f0f0e;
    flex-shrink: 0;
  }
  .doc-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 8px;
  }
  .obs-doc-title {
    font-family: var(--font-display);
    font-size: var(--fs-lg);
    font-weight: 600;
    color: var(--text-primary);
    letter-spacing: -0.02em;
    line-height: 1.32;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .obs-properties-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px 12px;
    font-size: var(--fs-xs);
  }
  .obs-prop-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 24px;
    padding: 2px 4px;
    border-radius: 4px;
    min-width: 0;
  }
  .obs-prop-row:hover { background: var(--bg-hover); }
  .obs-prop-summary-row { grid-column: 1 / -1; }
  .obs-prop-key {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-muted);
    min-width: 72px;
    font-size: var(--fs-xs);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .obs-prop-val {
    color: var(--text-secondary);
    display: inline-flex;
    align-items: center;
    flex-wrap: nowrap;
    gap: 4px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .obs-prop-summary-row .obs-prop-val {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .obs-prop-mono { font-family: var(--font-mono); font-size: var(--fs-2xs); color: #d4d2ca; }
  .obs-prop-summary { color: var(--text-secondary); font-size: var(--fs-xs); }
  .obs-status-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 1.5px 7px;
    border-radius: 4px;
    font-size: var(--fs-2xs);
    font-family: var(--font-mono);
    background: #141413;
    color: #d4d2ca;
    border: 1px solid #262522;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .obs-status-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #10b981;
    flex-shrink: 0;
  }
  .obs-tag-pill {
    background: #141413;
    border: 1px solid #262522;
    color: #a09d96;
    padding: 1.5px 6px;
    border-radius: 4px;
    font-size: var(--fs-2xs);
    font-family: var(--font-mono);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .obs-raw-yaml-pre {
    display: none;
    margin-top: 8px;
    padding: 8px 10px;
    background: #08080a;
    border: 1px solid #262522;
    border-radius: 5px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    white-space: pre-wrap;
  }
  .obs-raw-yaml-pre.open { display: block; }

  /* ── Document Drawer Mutation Diff View (#doc-mutation-diff-panel) — Zero Left-Border Highlights ── */
  .drawer-view-doc[data-diff-open="true"] > #doc-whatif-sandbox-bar,
  .drawer-view-doc[data-diff-open="true"] > #obsidian-doc-header,
  .drawer-view-doc[data-diff-open="true"] > #cm6-editor-host {
    display: none !important;
  }

  /* ── Counterfactual Sandbox Workbench Strip (#doc-whatif-sandbox-bar) — Uniform 4-Sided Border + Dot ── */
  .doc-whatif-sandbox-bar {
    margin: 10px 14px 4px;
    padding: 10px 12px;
    border-radius: 9px;
    background: #111118;
    border: 1px solid var(--wi-sandbox-border, rgba(168, 85, 247, 0.36));
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex-shrink: 0;
  }
  .doc-whatif-sandbox-bar[hidden] {
    display: none !important;
  }
  .wi-sb-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .wi-sb-title-row {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  .wi-sb-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--wi-sandbox-accent, #a855f7);
    flex-shrink: 0;
  }
  .wi-sb-branch-name {
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 600;
    color: var(--wi-sandbox-text, #e9d5ff);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .wi-sb-safe-pill {
    font-family: var(--font-mono);
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 4px;
    background: #171722;
    border: 1px solid rgba(255, 255, 255, 0.08);
    color: #cbd5e1;
    white-space: nowrap;
  }
  .wi-sb-impact-pill {
    font-family: var(--font-mono);
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(244, 63, 94, 0.14);
    border: 1px solid rgba(244, 63, 94, 0.36);
    color: #fda4af;
    white-space: nowrap;
  }
  .wi-sb-impact-pill.is-stale {
    background: rgba(245, 158, 11, 0.14);
    border-color: rgba(245, 158, 11, 0.36);
    color: #fde68a;
  }
  .wi-sb-actions {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
  }
  .wi-sb-steps-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
    max-height: 168px;
    overflow-y: auto;
  }
  .wi-sb-step-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 8px;
    border-radius: 6px;
    background: #161620;
    border: 1px solid rgba(255, 255, 255, 0.07);
    cursor: pointer;
    transition: border-color 0.14s ease, background-color 0.14s ease;
  }
  .wi-sb-step-item:hover {
    background: #1b1b27;
    border-color: var(--wi-sandbox-border, rgba(168, 85, 247, 0.42));
  }
  .wi-sb-step-main {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }
  .wi-sb-step-tag {
    font-family: var(--font-mono);
    font-size: 9.5px;
    padding: 1px 5px;
    border-radius: 3.5px;
    background: #101017;
    border: 1px solid rgba(255, 255, 255, 0.08);
    color: var(--wi-sandbox-text, #e9d5ff);
    flex-shrink: 0;
  }
  .wi-sb-step-rel {
    font-family: var(--font-mono);
    font-size: 9.5px;
    color: #94a3b8;
    flex-shrink: 0;
  }
  .wi-sb-step-rel.is-negative {
    color: #fda4af;
  }
  .wi-sb-step-text {
    font-size: 11.5px;
    color: #e4e4e7;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .wi-sb-step-btns {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .wi-sb-mini-btn {
    font-family: var(--font-sans);
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 3.5px;
    background: #12121a;
    border: 1px solid rgba(255, 255, 255, 0.08);
    color: #a1a1aa;
    cursor: pointer;
    transition: color 0.14s ease, border-color 0.14s ease, background-color 0.14s ease;
  }
  .wi-sb-mini-btn:hover {
    color: #f4f4f5;
    border-color: rgba(255, 255, 255, 0.22);
    background: #1e1e2a;
  }
  .wi-sb-mini-btn.danger:hover {
    color: #fda4af;
    border-color: rgba(244, 63, 94, 0.42);
    background: #281318;
  }
  .whatif-step-branch-context {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 9px;
    border-radius: 6px;
    background: #13131b;
    border: 1px solid rgba(255, 255, 255, 0.09);
    font-family: var(--font-mono);
    font-size: 11px;
    color: #e2e8f0;
  }
  .doc-mutation-diff-panel {
    display: none;
    flex: 1;
    min-height: 0;
    flex-direction: column;
    background: var(--bg-drawer);
    overflow: hidden;
  }
  .drawer-view-doc[data-diff-open="true"] > .doc-mutation-diff-panel {
    display: flex !important;
  }
  .doc-diff-header {
    padding: 12px 14px;
    background: #0d0d10;
    border-bottom: 1px solid #262522;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    flex-shrink: 0;
  }
  .doc-diff-title-col {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    flex: 1;
  }
  .doc-diff-badge-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .doc-diff-mode-pill,
  .doc-diff-channel-pill,
  .doc-diff-stats-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    padding: 1.5px 6.5px;
    border-radius: 4px;
    background: #141413;
    border: 1px solid #262522;
    color: #d4d2ca;
    white-space: nowrap;
  }
  .doc-diff-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #38bdf8;
    display: inline-block;
    flex-shrink: 0;
  }
  .diff-stat-add {
    color: #34d399;
    font-weight: 600;
  }
  .diff-stat-del {
    color: #fb7185;
    font-weight: 600;
  }
  .doc-diff-summary {
    font-size: var(--fs-sm);
    font-weight: 600;
    color: #faf9f5;
    line-height: 1.38;
    word-break: break-word;
  }
  .doc-diff-meta {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-muted);
  }
  .doc-diff-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .doc-diff-revert-btn {
    background: #241917;
    border-color: rgba(244, 63, 94, 0.34);
    color: #fda4af;
  }
  .doc-diff-revert-btn:hover {
    background: #311d1b;
    border-color: rgba(244, 63, 94, 0.55);
    color: #ffe4e6;
  }
  .doc-diff-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 8px 0 28px 0;
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    line-height: 1.65;
  }
  .diff-line {
    display: grid;
    grid-template-columns: 36px 36px 20px minmax(0, 1fr);
    align-items: baseline;
    padding: 1px 12px 1px 8px;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--text-secondary);
  }
  .diff-line.diff-line-add {
    background: rgba(16, 185, 129, 0.11);
    color: #d1fae5;
  }
  .diff-line.diff-line-del {
    background: rgba(244, 63, 94, 0.11);
    color: #ffe4e6;
  }
  .diff-ln {
    font-size: 10.5px;
    color: #6c6a64;
    text-align: right;
    padding-right: 8px;
    user-select: none;
    font-variant-numeric: tabular-nums;
  }
  .diff-sign {
    font-weight: 700;
    text-align: center;
    user-select: none;
  }
  .diff-line-add .diff-sign {
    color: #34d399;
  }
  .diff-line-del .diff-sign {
    color: #fb7185;
  }
  .diff-text {
    min-width: 0;
  }

  /* CodeMirror 6 Body Host */
  #cm6-editor-host {
    flex: 1;
    min-height: 0;
    overflow: auto;
    font-size: var(--fs-sm);
    cursor: text;
  }
  .cm-editor {
    height: 100%;
    background: transparent !important;
    color: var(--text-primary) !important;
    cursor: text;
  }
  .cm-editor.cm-focused {
    outline: none !important;
  }
  .cm-scroller {
    font-family: var(--font-mono) !important;
    line-height: 1.74 !important;
    /* No left padding: the gutter must sit flush against the container's left edge, otherwise the
     * scroller keeps a see-through strip where scrolled lines show up beside the line numbers. */
    padding: 10px 14px 36px 0;
    cursor: text;
  }
  .cm-content {
    min-height: 100%;
    cursor: text !important;
    caret-color: #FAF9F5 !important;
  }
  .cm-line {
    cursor: text;
  }
  /* CodeMirror keeps `.cm-gutters` at `position: sticky; left: 0; z-index: 200` while the scroller
   * scrolls horizontally. A transparent gutter therefore lets long lines slide *through* the line
   * numbers — keep it opaque with the drawer surface token. Vertical scroll still shows only the
   * gutter area of the same colour, so the gutter reads as a clean hairline column. */
  .cm-gutters {
    background: var(--bg-drawer) !important;
    border-right: 1px solid rgba(255, 255, 255, 0.04) !important;
    color: #52525B !important;
    font-size: var(--fs-2xs);
    padding-right: 6px;
    cursor: default !important;
  }
  .cm-activeLine { background: rgba(255, 255, 255, 0.038) !important; }
  .cm-selectionBackground,
  .cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground {
    background: rgba(99, 102, 241, 0.24) !important;
  }
  .cm-cursorLayer {
    pointer-events: none;
  }
  .cm-cursor,
  .cm-dropCursor {
    border-left: 2px solid #FAF9F5 !important;
    margin-left: -1px;
  }
  .cm-ks-indented-edge-line {
    border-left: 1px dashed rgba(255, 255, 255, 0.1);
    margin-left: 6px;
  }

  /* Keystave CodeMirror 6 Blueprint AST Chips (shadcn/ui Badge style — uniform 1px border + circular dot) */
  .cm-ks-pill {
    display: inline-flex;
    align-items: center;
    gap: 4.5px;
    padding: 0.5px 6px;
    margin: 0 2px;
    border-radius: 4px;
    font-size: var(--fs-2xs);
    font-weight: 500;
    font-family: var(--font-mono);
    cursor: pointer;
    vertical-align: baseline;
    line-height: 1.45;
    white-space: nowrap;
    background: #141413;
    border: 1px solid #262522;
    color: #d4d2ca;
    transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
  }
  .cm-ks-pill:hover {
    background: #1c1b19;
    border-color: #363430;
    color: #faf9f5;
  }
  .cm-ks-pill::before {
    content: "";
    width: 4.5px;
    height: 4.5px;
    border-radius: 50%;
    background: #6c6a64;
    flex-shrink: 0;
  }
  .cm-ks-date_tag::before {
    display: none;
  }
  .cm-ks-node_type {
    color: #d4d2ca;
  }
  .cm-ks-type-fact::before {
    background: #10b981;
  }
  .cm-ks-type-note::before, .cm-ks-type-idea::before {
    background: #38bdf8;
  }
  .cm-ks-type-decision::before {
    background: #818cf8;
  }
  .cm-ks-node_id {
    color: #faf9f5;
  }
  .cm-ks-node_id::before {
    background: #f59e0b;
  }
  .cm-ks-status_falsified {
    color: #fda4af;
  }
  .cm-ks-status_falsified::before {
    background: #f43f5e;
  }
  .cm-ks-status_stale {
    color: #fcd34d;
  }
  .cm-ks-status_stale::before {
    background: #f59e0b;
  }
  .cm-ks-date_tag {
    color: #a09d96;
  }
  .cm-ks-entity_tag::before {
    background: #38bdf8;
  }
  .cm-ks-edge_positive::before {
    background: #10b981;
  }
  .cm-ks-edge_negative {
    color: #fda4af;
  }
  .cm-ks-edge_negative::before {
    background: #f43f5e;
  }
  .cm-ks-source_ref::before {
    background: #818cf8;
  }

  /* ── Epistemic Funnel Bar: Source Manuscript Extraction & Case Provenance Citations (#source-manuscript-bar) ── */
  .source-manuscript-bar {
    margin-top: 8px;
    padding: 7px 10px;
    border-radius: 6px;
    background: #141413;
    border: 1px solid #262522;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .smb-left,
  .smb-right,
  .smb-chip-list {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .source-return-btn,
  .smb-return-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2.5px 7px;
    border-radius: 4px;
    background: #1c1b19;
    border: 1px solid #262522;
    color: #d4d2ca;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 500;
    cursor: pointer;
    transition: all 0.14s ease;
  }
  .source-return-btn:hover,
  .smb-return-btn:hover {
    background: #242320;
    border-color: #363430;
    color: #faf9f5;
  }
  .smb-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: #a09d96;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 500;
  }
  .smb-link-chip,
  .smb-source-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2.5px 7px;
    border-radius: 4px;
    background: #1c1b19;
    border: 1px solid #262522;
    color: #d4d2ca;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    cursor: pointer;
    max-width: 100%;
    transition: all 0.14s ease;
  }
  .smb-link-chip:hover,
  .smb-source-chip:hover {
    background: #242320;
    border-color: #363430;
    color: #faf9f5;
  }
  .smb-extract-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px;
    border-radius: 5px;
    background: #faf9f5;
    border: 1px solid rgba(255, 255, 255, 0.15);
    color: #141413;
    font-family: var(--font-sans);
    font-size: var(--fs-2xs);
    font-weight: 600;
    cursor: pointer;
    transition: background 0.14s ease, transform 0.12s ease;
  }
  .smb-extract-btn:hover {
    background: #e8e0d2;
    color: #141413;
  }
  .smb-prov-title {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-2xs);
    font-weight: 500;
    color: #a09d96;
  }
  .smb-chip-node {
    color: #faf9f5;
    font-weight: 600;
  }
  .smb-chip-label {
    font-family: var(--font-sans);
    color: #a09d96;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 180px;
  }

  @keyframes ksBreathingGlow {
    0% { background-color: rgba(255, 255, 255, 0.09); }
    50% { background-color: rgba(204, 120, 92, 0.14); }
    100% { background-color: rgba(255, 255, 255, 0.03); }
  }
  .cm-ks-ai-woven-line {
    animation: ksBreathingGlow 3.2s ease-in-out infinite;
    border-radius: 3px;
  }

  /* ── Docked Right-Container View Switcher (文档 | 助理 | Multi-Tab Horizontal Scroll) & Agent Panel (#agent-panel-view) ── */
  .drawer-head {
    height: 38px;
    padding: 0 10px 0 14px;
    background: #0B0B0E;
    border-bottom: 1px solid var(--border-hairline);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-shrink: 0;
    min-width: 0;
    overflow: hidden;
  }
  .ks-right-drawer-toggle-btn {
    position: relative;
    padding: 4.5px 7px;
    background: transparent;
    border-color: transparent;
    color: var(--text-muted);
  }
  .ks-right-drawer-toggle-btn:hover {
    background: #1c1b19;
    color: var(--text-primary);
    border-color: transparent;
  }
  .ks-right-drawer-toggle-btn::after {
    content: "";
    position: absolute;
    left: -10px;
    right: -10px;
    top: 100%;
    height: 10px;
    pointer-events: auto;
  }
  .ks-right-drawer-toggle-btn .drawer-icon-glyph {
    opacity: 0;
    transform: scale(0.92);
    transform-origin: 12px 12px;
    transition: opacity 0.18s cubic-bezier(0.22, 1, 0.36, 1), transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .ks-right-drawer-toggle-btn[data-drawer-mode="closed"] .drawer-icon-closed,
  .ks-right-drawer-toggle-btn:not([data-drawer-mode]) .drawer-icon-closed {
    opacity: 1;
    transform: scale(1);
  }
  .ks-right-drawer-toggle-btn[data-drawer-mode="temporary"] .drawer-icon-temporary {
    opacity: 1;
    transform: scale(1);
  }
  .ks-right-drawer-toggle-btn[data-drawer-mode="pinned"] .drawer-icon-pinned {
    opacity: 1;
    transform: scale(1);
  }
  .ks-right-drawer-toggle-btn.active,
  .ks-right-drawer-toggle-btn[data-drawer-mode="temporary"].active,
  .ks-right-drawer-toggle-btn[data-drawer-mode="pinned"].active {
    background: #1c1b19;
    color: #faf9f5;
    border-color: transparent;
  }
  .ks-right-drawer-tooltip {
    position: fixed;
    top: 42px;
    right: 12px;
    width: max-content;
    background: #141413;
    border: 1px solid #262522;
    box-shadow:
      0 10px 28px rgba(0, 0, 0, 0.78),
      inset 0 1px 0 rgba(255, 255, 255, 0.05);
    border-radius: 6px;
    padding: 4px 8.5px;
    font-size: var(--fs-xs);
    font-weight: 500;
    color: #faf9f5;
    white-space: nowrap;
    z-index: 220;
    pointer-events: none;
    opacity: 0;
    visibility: hidden;
    transform: translateY(-3px) scale(0.98);
    transition:
      opacity 0.14s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.16s cubic-bezier(0.22, 1, 0.36, 1),
      visibility 0.14s ease;
  }
  .ks-right-drawer-tooltip.visible {
    opacity: 1;
    visibility: visible;
    transform: translateY(0) scale(1);
  }
  .drawer-view-seg {
    position: relative;
    display: inline-flex;
    flex-wrap: nowrap;
    align-items: center;
    background: transparent;
    border: none;
    border-radius: 7px;
    padding: 2px;
    gap: 2px;
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    -ms-overflow-style: none;
  }
  .drawer-view-seg::-webkit-scrollbar {
    display: none;
    width: 0;
    height: 0;
  }
  .drawer-seg-slider {
    position: absolute;
    top: 2px;
    bottom: 2px;
    left: 0;
    width: var(--seg-slider-w, calc(50% - 3px));
    transform: translate3d(var(--seg-slider-x, 2px), 0, 0);
    border-radius: 5px;
    background: #1c1b19;
    border: 1px solid transparent;
    box-shadow: none;
    transition:
      transform 0.24s cubic-bezier(0.22, 1, 0.36, 1),
      width 0.24s cubic-bezier(0.22, 1, 0.36, 1);
    pointer-events: none;
    z-index: 0;
  }
  .obsidian-editor-pane[data-right-view="agent"] .drawer-seg-slider {
    transform: translate3d(var(--seg-slider-x, calc(100% + 4px)), 0, 0);
  }
  .drawer-seg-btn {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 3.5px 11px;
    border-radius: 5px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-muted);
    font-family: var(--font-sans);
    font-size: var(--fs-xs);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    flex: 0 0 auto;
    flex-shrink: 0;
    transition: background 0.16s ease, color 0.18s ease;
  }
  .drawer-seg-btn:hover:not(.active) {
    background: rgba(255, 255, 255, 0.04);
    color: var(--text-secondary);
  }
  .drawer-seg-btn.active {
    color: var(--text-primary);
    font-weight: 600;
  }
  .drawer-head-actions {
    display: none;
    align-items: center;
    gap: 5px;
    min-width: 0;
    flex-shrink: 0;
    animation: ksHeadActionsIn 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  }
  @keyframes ksHeadActionsIn {
    from {
      opacity: 0;
      transform: translateX(6px);
    }
    to {
      opacity: 1;
      transform: translateX(0);
    }
  }
  .obsidian-editor-pane[data-right-view="doc"] .drawer-head-actions[data-for="doc"] {
    display: inline-flex;
  }
  .obsidian-editor-pane[data-right-view="agent"] .drawer-head-actions[data-for="agent"] {
    display: inline-flex;
  }
  .drawer-head-actions.active {
    display: inline-flex;
  }
  .dh-icon-btn {
    width: 26px;
    height: 26px;
    border-radius: 5px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: all 0.14s ease;
  }
  .dh-icon-btn:hover {
    background: #1c1b19;
    color: var(--text-primary);
    border-color: transparent;
  }
  .ap-subview-seg {
    display: inline-flex;
    align-items: center;
    background: transparent;
    border: none;
    border-radius: 5px;
    padding: 1.5px;
    gap: 2px;
    margin-right: 3px;
  }
  .ap-subview-seg > button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 5px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-muted);
    font-family: var(--font-sans);
    font-size: var(--fs-2xs);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: all 0.14s ease;
  }
  .ap-subview-seg > button:hover:not(.active) {
    background: rgba(255, 255, 255, 0.04);
    color: var(--text-secondary);
  }
  .ap-subview-seg > button.active {
    background: #1c1b19;
    border-color: transparent;
    color: var(--text-primary);
    font-weight: 600;
  }
  .ap-unread {
    display: none;
    align-items: center;
    justify-content: center;
    min-width: 15px;
    height: 15px;
    padding: 0 4.5px;
    border-radius: 4px;
    background: #141413;
    border: 1px solid #262522;
    color: #34d399;
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 600;
    line-height: 1;
  }
  .ap-unread.visible {
    display: inline-flex;
  }

  /* Silky GPU-accelerated Crossfade & Spring Slide between 文档 and 助理 (Zero DOM reflow!) */
  .drawer-view {
    position: absolute;
    inset: 0 0 0 6px;
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
    will-change: transform, opacity;
    transition:
      opacity 0.2s ease,
      transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .unified-main-stage[data-stage-mode="preview"] .drawer-view {
    inset: 0;
  }
  /* Document view runs flush to the container's left edge so the line-number gutter touches the
   * drawer border (the agent view keeps its 6px inset — it has no sticky gutter to protect). */
  .unified-main-stage[data-stage-mode="canvas"] .drawer-view-doc {
    inset: 0;
  }
  .obsidian-editor-pane[data-right-view="doc"] .drawer-view-doc {
    opacity: 1;
    transform: translate3d(0, 0, 0);
    pointer-events: auto;
    z-index: 2;
  }
  .obsidian-editor-pane[data-right-view="doc"] .drawer-view-agent {
    opacity: 0;
    transform: translate3d(20px, 0, 0);
    pointer-events: none;
    z-index: 1;
  }
  .obsidian-editor-pane[data-right-view="agent"] .drawer-view-doc {
    opacity: 0;
    transform: translate3d(-20px, 0, 0);
    pointer-events: none;
    z-index: 1;
  }
  .obsidian-editor-pane[data-right-view="agent"] .drawer-view-agent {
    opacity: 1;
    transform: translate3d(0, 0, 0);
    pointer-events: auto;
    z-index: 2;
  }
  .obsidian-editor-pane:not([data-right-view="doc"]):not([data-right-view="agent"]) .drawer-view-doc,
  .obsidian-editor-pane:not([data-right-view="doc"]):not([data-right-view="agent"]) .drawer-view-agent,
  .drawer-view-plugin {
    opacity: 0;
    transform: translate3d(20px, 0, 0);
    pointer-events: none;
    z-index: 1;
  }
  .drawer-view-plugin.active-drawer-view {
    opacity: 1;
    transform: translate3d(0, 0, 0);
    pointer-events: auto;
    z-index: 2;
  }
  .doc-path-line {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    margin-bottom: 4px;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Agent Focus Mode (when stage is in full-bleed "preview" mode and right view is "agent"):
   * 100% container width & height, edge-to-edge full-bleed layout!
   */
  .unified-main-stage[data-stage-mode="preview"] .obsidian-editor-pane[data-right-view="agent"] .drawer-view-agent {
    width: 100%;
    max-width: none;
    height: 100%;
    flex: 1;
    margin: 0;
    border: none;
    background: var(--bg-canvas);
  }
  .unified-main-stage[data-stage-mode="preview"] #agent-panel-view .ap-feed,
  .unified-main-stage[data-stage-mode="preview"] #agent-panel-view .ap-activity {
    width: 100%;
    max-width: none;
    padding: 18px 28px 22px 28px;
  }
  .unified-main-stage[data-stage-mode="preview"] #agent-panel-view .ap-composer {
    width: 100%;
    max-width: none;
    padding: 12px 28px 16px 28px;
  }
  .unified-main-stage[data-stage-mode="preview"] #agent-panel-view .ap-suggest-list {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
    gap: 8px;
  }

  /* Subviews inside #agent-panel-view: chat vs activity */
  #agent-panel-view[data-agent-subview="chat"] .ap-feed {
    display: flex;
  }
  #agent-panel-view[data-agent-subview="chat"] .ap-activity {
    display: none;
  }
  #agent-panel-view[data-agent-subview="activity"] .ap-feed {
    display: none;
  }
  #agent-panel-view[data-agent-subview="activity"] .ap-activity {
    display: flex;
  }

  /* ── Scoped Context Chips Bar (#agent-context-bar) — Hidden when empty (0px overhead) ── */
  .ap-context-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6.5px 12px;
    background: var(--bg-drawer);
    border-bottom: 1px solid #262522;
    flex-shrink: 0;
    min-width: 0;
  }
  .ap-context-bar.empty,
  .ap-context-bar:empty {
    display: none;
  }
  .ap-ctx-chips {
    display: flex;
    align-items: center;
    gap: 5px;
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }
  .ap-ctx-chips::-webkit-scrollbar {
    display: none;
  }
  .ap-ctx-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    border-radius: 4px;
    background: #141413;
    border: 1px solid #262522;
    color: #d4d2ca;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    max-width: 188px;
    flex-shrink: 0;
    white-space: nowrap;
    transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
  }
  .ap-ctx-chip::before {
    content: "";
    width: 4.5px;
    height: 4.5px;
    border-radius: 50%;
    background: #6c6a64;
    flex-shrink: 0;
  }
  .ap-ctx-chip:hover {
    background: #1c1b19;
    border-color: #363430;
    color: #faf9f5;
  }
  .ap-ctx-chip-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .ap-ctx-chip.kind-node {
    color: #faf9f5;
  }
  .ap-ctx-chip.kind-node::before {
    background: #f59e0b;
  }
  .ap-ctx-chip.kind-entity {
    color: #faf9f5;
  }
  .ap-ctx-chip.kind-entity::before {
    background: #38bdf8;
  }
  .ap-ctx-chip.kind-time {
    color: #faf9f5;
  }
  .ap-ctx-chip.kind-time::before {
    background: #eab308;
  }
  .ap-ctx-chip.kind-branch {
    color: #faf9f5;
  }
  .ap-ctx-chip.kind-branch::before {
    background: #818cf8;
  }
  .ap-ctx-remove {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 13px;
    height: 13px;
    border-radius: 3px;
    border: none;
    background: transparent;
    color: #6c6a64;
    cursor: pointer;
    padding: 0;
    flex-shrink: 0;
  }
  .ap-ctx-remove:hover {
    color: #faf9f5;
    background: #242320;
  }
  .ap-ctx-add {
    width: 20px;
    height: 20px;
    border-radius: 4px;
    border: 1px dashed #363430;
    background: transparent;
    color: #6c6a64;
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: all 0.14s ease;
  }
  .ap-ctx-add:hover {
    color: #faf9f5;
    border-color: #6c6a64;
    background: #1c1b19;
  }
  .ap-follow-toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2.5px 7.5px;
    border-radius: 5px;
    border: 1px solid transparent;
    background: transparent;
    color: #a09d96;
    font-family: var(--font-sans);
    font-size: var(--fs-2xs);
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: all 0.14s ease;
  }
  .ap-follow-toggle:hover {
    color: #faf9f5;
    background: #1c1b19;
    border-color: transparent;
  }
  .ap-follow-toggle.active {
    color: #faf9f5;
    border-color: transparent;
    background: #1c1b19;
  }
  .ap-follow-toggle.active > svg {
    color: #10b981;
  }

  /* ── Conversation Thread & Contextual Empty State (#agent-chat-feed) ── */
  .ap-feed {
    flex: 1;
    min-height: 0;
    min-width: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 14px 14px 18px 14px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .ap-empty {
    margin: auto 0;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 8px 4px;
    min-width: 0;
  }
  .ap-empty-head {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
  }
  .ap-empty-icon {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    background: #141413;
    border: 1px solid #262522;
    color: #d4d2ca;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    margin-top: 1px;
  }
  .ap-empty-title {
    font-family: var(--font-display);
    font-size: var(--fs-base);
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.35;
    margin-bottom: 2px;
  }
  .ap-empty-sub {
    font-size: var(--fs-xs);
    color: var(--text-muted);
    line-height: 1.45;
  }
  .ap-empty-stats {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .ap-stat {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    padding: 2px 7.5px;
    border-radius: 4px;
    background: #141413;
    border: 1px solid #262522;
    color: #d4d2ca;
    white-space: nowrap;
  }
  .ap-stat::before {
    content: "";
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #6c6a64;
    flex-shrink: 0;
  }
  .ap-stat.tone-amber::before {
    background: #f59e0b;
  }
  .ap-stat.tone-rose::before {
    background: #f43f5e;
  }
  .ap-stat.tone-emerald::before {
    background: #10b981;
  }
  .ap-suggest-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }
  .ap-suggest {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 8px 10px;
    border-radius: 6px;
    background: #141413;
    border: 1px solid #262522;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: var(--fs-xs);
    text-align: left;
    cursor: pointer;
    min-width: 0;
    transition: all 0.14s ease;
  }
  .ap-suggest:hover {
    background: #1c1b19;
    color: var(--text-primary);
    border-color: #363430;
  }
  .ap-suggest > svg {
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .ap-suggest:hover > svg {
    color: #cc785c;
  }
  .ap-suggest-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ap-suggest-cmd {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: #a09d96;
    background: #0d0d0c;
    border: 1px solid #262522;
    padding: 1px 6px;
    border-radius: 4px;
    flex-shrink: 0;
  }

  /* ── Messages: User Bubble & 4-Layer Agent Response ── */
  .ap-msg {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .ap-msg.ap-user {
    align-items: flex-end;
  }
  .ap-user-bubble {
    max-width: 88%;
    padding: 8px 12px;
    border-radius: 8px;
    background: #1c1b19;
    border: 1px solid #262522;
    color: var(--text-primary);
    font-size: var(--fs-sm);
    line-height: 1.55;
    word-break: break-word;
  }
  .ap-msg.ap-agent {
    padding: 10px 12px;
    border-radius: 8px;
    background: #141413;
    border: 1px solid #262522;
  }
  pi-user-message,
  pi-assistant-message,
  pi-tool-message,
  pi-thinking-block {
    display: block;
    min-width: 0;
  }

  /* Layer 0: Collapsible Thinking Block (<pi-thinking-block> / <details class="ap-thinking">) */
  .ap-thinking {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    border-bottom: 1px solid #262522;
    padding-bottom: 6px;
    margin-bottom: 2px;
  }
  .ap-thinking > summary {
    list-style: none;
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    user-select: none;
    color: #a09d96;
  }
  .ap-thinking > summary::-webkit-details-marker {
    display: none;
  }
  .ap-thinking > summary:hover {
    color: #faf9f5;
  }
  .ap-thinking-body {
    margin-top: 6px;
    padding: 6px 8px;
    border-radius: 4px;
    background: #0d0d0c;
    border: 1px solid #262522;
    color: var(--text-secondary);
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }

  /* Layer 1: Collapsible Tool Trace (<details class="ap-trace">) */
  .ap-trace {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    border-bottom: 1px solid #262522;
    padding-bottom: 6px;
  }
  .ap-trace > summary {
    list-style: none;
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    user-select: none;
    min-width: 0;
  }
  .ap-trace > summary::-webkit-details-marker {
    display: none;
  }
  .ap-trace > summary:hover {
    color: var(--text-secondary);
  }
  .ap-trace-tools {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pi-provider-trace-tag {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    border-radius: 4px;
    background: #141413;
    border: 1px solid #262522;
    color: #a09d96;
    font-size: 10px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .ap-trace-ms {
    color: var(--text-faint);
    flex-shrink: 0;
  }
  .ap-trace-body {
    margin-top: 6px;
    padding: 6px 8px;
    border-radius: 4px;
    background: #0d0d0c;
    border: 1px solid #262522;
    color: var(--text-secondary);
    line-height: 1.45;
    word-break: break-word;
  }

  /* Layer 2: Natural Language Body & Interactive Reference Chips (.ap-ref) */
  .ap-body {
    font-size: var(--fs-sm);
    line-height: 1.64;
    color: #d4d2ca;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    word-break: break-word;
  }
  .ap-body p {
    margin: 0;
  }
  .ap-body ul {
    margin: 2px 0 2px 18px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .ap-body strong {
    color: var(--text-primary);
    font-weight: 600;
  }
  .ap-body code {
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    background: #0d0d0c;
    color: #faf9f5;
    padding: 1px 5px;
    border-radius: 4px;
    border: 1px solid #262522;
  }
  .ap-ref {
    display: inline-flex;
    align-items: center;
    gap: 4.5px;
    padding: 0.5px 6px;
    margin: 0 1.5px;
    border-radius: 4px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 500;
    line-height: 1.45;
    cursor: pointer;
    border: 1px solid #262522;
    background: #141413;
    color: #faf9f5;
    vertical-align: baseline;
    transition: background 0.12s ease, border-color 0.12s ease;
  }
  .ap-ref::before {
    content: "";
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: #6c6a64;
    flex-shrink: 0;
  }
  .ap-ref:hover {
    background: #1c1b19;
    border-color: #363430;
  }
  .ap-ref-node {
    color: #faf9f5;
  }
  .ap-ref-node::before {
    background: #f59e0b;
  }
  .ap-ref-entity {
    color: #faf9f5;
  }
  .ap-ref-entity::before {
    background: #38bdf8;
  }
  .ap-ref-date {
    color: #d4d2ca;
  }
  .ap-ref-date::before {
    background: #eab308;
  }
  .ap-ref-branch {
    color: #faf9f5;
  }
  .ap-ref-branch::before {
    background: #818cf8;
  }
  .ap-ref-doc {
    color: #faf9f5;
  }
  .ap-ref-doc::before {
    background: #10b981;
  }

  /* Layer 3: Structured Result Cards (.ap-card) — uniform 1px border + semantic header badge */
  .ap-card {
    padding: 10px 12px;
    border-radius: 6px;
    background: #0d0d0c;
    border: 1px solid #262522;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .ap-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
  }
  .ap-card-badge {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 600;
    color: #a09d96;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .ap-card.tone-gold .ap-card-badge { color: #fbbf24; }
  .ap-card.tone-emerald .ap-card-badge { color: #34d399; }
  .ap-card.tone-indigo .ap-card-badge { color: #a5b4fc; }
  .ap-card.tone-rose .ap-card-badge { color: #fb7185; }
  .ap-card-act {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 4px;
    border: 1px solid #262522;
    background: #141413;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: var(--fs-2xs);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: all 0.14s ease;
  }
  .ap-card-act:hover {
    background: #1c1b19;
    color: var(--text-primary);
    border-color: #363430;
  }
  .ap-card-act.primary {
    background: #faf9f5;
    color: #141413;
    border-color: transparent;
    font-weight: 600;
  }
  .ap-card-act.primary:hover {
    background: #e8e0d2;
  }
  .ap-card-title {
    font-size: var(--fs-xs);
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.4;
  }
  .ap-card-desc {
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    line-height: 1.45;
  }
  .ap-diff {
    margin: 0;
    padding: 7px 9px;
    border-radius: 4px;
    background: #09090b;
    border: 1px solid #262522;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    line-height: 1.5;
    color: #d4d2ca;
    white-space: pre-wrap;
    word-break: break-word;
    overflow-x: auto;
  }
  .ap-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    min-width: 0;
  }
  .ap-field input,
  .ap-field textarea {
    width: 100%;
    background: #0d0d0c;
    color: var(--text-primary);
    border: 1px solid #262522;
    border-radius: 4px;
    padding: 6px 8px;
    font-family: var(--font-sans);
    font-size: var(--fs-xs);
    line-height: 1.45;
    outline: none;
    resize: vertical;
  }
  .ap-field input:focus,
  .ap-field textarea:focus {
    border-color: #363430;
  }
  .ap-source-list {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .ap-source-chip {
    display: inline-flex;
    align-items: center;
    gap: 4.5px;
    padding: 2px 7.5px;
    border-radius: 4px;
    border: 1px solid #262522;
    background: #141413;
    color: #a09d96;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    cursor: pointer;
    transition: all 0.12s ease;
  }
  .ap-source-chip:hover {
    background: #1c1b19;
    border-color: #363430;
    color: #faf9f5;
  }
  .ap-source-chip.active {
    color: #faf9f5;
    border-color: #363430;
    background: #1c1b19;
  }

  /* Layer 4: Follow-up Action Chips (.ap-followups) */
  .ap-followups {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    padding-top: 2px;
  }
  .ap-followup {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3.5px 9px;
    border-radius: 4px;
    border: 1px solid #262522;
    background: #141413;
    color: #a09d96;
    font-family: var(--font-sans);
    font-size: var(--fs-2xs);
    font-weight: 500;
    cursor: pointer;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition: all 0.14s ease;
  }
  .ap-followup:hover {
    background: #1c1b19;
    color: #faf9f5;
    border-color: #363430;
  }

  /* ── Activity Subview (#agent-activity-view) ── */
  .ap-activity {
    flex: 1;
    min-height: 0;
    min-width: 0;
    overflow-y: auto;
    padding: 12px 14px;
    display: none;
    flex-direction: column;
    gap: 10px;
  }
  .ap-activity-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .ap-activity-list {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .ap-activity-empty {
    padding: 20px 12px;
    text-align: center;
    color: var(--text-muted);
    font-size: var(--fs-xs);
    border: 1px dashed #262522;
    border-radius: 6px;
  }
  .ap-activity-item {
    padding: 9px 11px;
    border-radius: 6px;
    background: #141413;
    border: 1px solid #262522;
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }
  .ap-activity-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
  }
  .ap-activity-channel {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: #d4d2ca;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ap-activity-time {
    color: var(--text-faint);
    flex-shrink: 0;
  }
  .ap-activity-summary {
    font-size: var(--fs-xs);
    color: var(--text-primary);
    line-height: 1.45;
    word-break: break-word;
  }
  .ap-activity-actions {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-top: 2px;
  }
  .ap-mini-btn {
    padding: 2px 7px;
    border-radius: 4px;
    border: 1px solid #262522;
    background: #1c1b19;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: var(--fs-2xs);
    cursor: pointer;
    transition: all 0.12s ease;
  }
  .ap-mini-btn:hover {
    color: var(--text-primary);
    border-color: #363430;
    background: #242320;
  }
  .ap-mini-btn.danger:hover {
    color: #fb7185;
    border-color: rgba(244, 63, 94, 0.35);
    background: rgba(244, 63, 94, 0.12);
  }

  /* ── Single Unified Composer & Slash / Mention Popover (.ap-composer) ── */
  .ap-composer {
    position: relative;
    padding: 10px 12px 12px 12px;
    background: var(--bg-drawer);
    border-top: 1px solid #262522;
    flex-shrink: 0;
    min-width: 0;
  }
  .ap-popover {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: calc(100% + 4px);
    background: #141413;
    border: 1px solid #262522;
    border-radius: 8px;
    box-shadow: 0 18px 46px rgba(0, 0, 0, 0.88);
    padding: 5px;
    display: none;
    flex-direction: column;
    gap: 2px;
    max-height: 230px;
    overflow-y: auto;
    z-index: 60;
  }
  .ap-popover.open {
    display: flex;
  }
  .ap-pop-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    padding: 6px 8px;
    border-radius: 5px;
    border: none;
    background: transparent;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: var(--fs-xs);
    text-align: left;
    cursor: pointer;
    min-width: 0;
    transition: background 0.12s ease, color 0.12s ease;
  }
  .ap-pop-item:hover {
    background: #242320;
    color: var(--text-primary);
  }
  .ap-pop-left {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    flex-shrink: 0;
  }
  .ap-pop-cmd {
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    font-weight: 600;
    color: var(--text-primary);
  }
  .ap-pop-desc {
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .ap-composer-box {
    background: #0d0d0c;
    border: 1px solid #262522;
    border-radius: 8px;
    padding: 8px 10px 7px 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    transition: border-color 0.15s ease, background 0.15s ease;
  }
  .ap-composer-box:focus-within {
    border-color: #363430;
    background: #141413;
  }
  #agent-composer-input {
    width: 100%;
    min-height: 22px;
    max-height: 132px;
    background: transparent;
    border: none;
    outline: none;
    color: var(--text-primary);
    font-family: var(--font-sans);
    font-size: var(--fs-sm);
    line-height: 1.5;
    resize: none;
  }
  #agent-composer-input::placeholder {
    color: var(--text-faint);
  }
  .ap-composer-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
  }
  .ap-composer-tools {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    flex: 1;
  }
  .ap-tool-btn {
    width: 24px;
    height: 24px;
    border-radius: 5px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: all 0.12s ease;
  }
  .ap-tool-btn:hover {
    background: #1c1b19;
    color: var(--text-primary);
    border-color: #262522;
  }
  .ap-intent-hint {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: #a09d96;
    padding: 1.5px 6.5px;
    border-radius: 4px;
    background: #141413;
    border: 1px solid #262522;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
    display: none;
    align-items: center;
    gap: 5px;
  }
  .ap-intent-hint::before {
    content: "";
    width: 4.5px;
    height: 4.5px;
    border-radius: 50%;
    background: #6c6a64;
    flex-shrink: 0;
  }
  .ap-intent-hint:not(:empty) {
    display: inline-flex;
  }
  .ap-intent-hint.intent-weave {
    color: #faf9f5;
  }
  .ap-intent-hint.intent-weave::before {
    background: #f59e0b;
  }
  .ap-intent-hint.intent-ask {
    color: #a09d96;
  }
  .ap-intent-hint.intent-ask::before {
    background: #6c6a64;
  }
  .ap-intent-hint.intent-cmd {
    color: #faf9f5;
  }
  .ap-intent-hint.intent-cmd::before {
    background: #818cf8;
  }
  .ap-composer-right {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .ap-model-pill {
    display: inline-flex;
    align-items: center;
    gap: 5.5px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: #d4d2ca;
    padding: 2.5px 7.5px;
    border-radius: 4px;
    background: #141413;
    border: 1px solid #262522;
    white-space: nowrap;
    cursor: pointer;
    transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  }
  .ap-model-pill:hover {
    background: #1c1b19;
    border-color: #363430;
    color: #faf9f5;
  }
  .ap-model-scope-tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 5px;
    border-radius: 3px;
    font-size: 9.5px;
    font-weight: 600;
    background: #0d0d0c;
    color: #a09d96;
    border: 1px solid #262522;
  }
  .ap-model-scope-tag::before {
    content: "";
    width: 4.5px;
    height: 4.5px;
    border-radius: 50%;
    background: #10b981;
    flex-shrink: 0;
  }
  .ap-model-scope-tag.is-project {
    color: #faf9f5;
    border-color: #363430;
  }
  .ap-model-scope-tag.is-project::before {
    background: #f59e0b;
  }
  .ap-model-scope-tag.is-unconfigured {
    color: #6c6a64;
  }
  .ap-model-scope-tag.is-unconfigured::before {
    background: #6c6a64;
  }
  .ap-model-switcher-popover {
    position: absolute;
    right: 0;
    bottom: calc(100% + 8px);
    min-width: 248px;
    max-width: 310px;
    background: #141413;
    border: 1px solid #363430;
    border-radius: 8px;
    box-shadow: 0 18px 46px rgba(0, 0, 0, 0.88);
    padding: 5px;
    display: none;
    flex-direction: column;
    gap: 2px;
    z-index: 75;
  }
  .ap-model-switcher-popover.open {
    display: flex;
  }
  .ap-model-pop-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 8px;
    font-family: var(--font-mono);
    font-size: 10px;
    color: #6c6a64;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    border-bottom: 1px solid #242320;
    margin-bottom: 2px;
  }
  .ap-model-pop-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 6px 8px;
    border-radius: 5px;
    border: none;
    background: transparent;
    color: #d4d2ca;
    font-family: var(--font-mono);
    font-size: 11.5px;
    text-align: left;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }
  .ap-model-pop-item:hover {
    background: #242320;
    color: #faf9f5;
  }
  .ap-model-pop-item.active {
    background: #1c1b19;
    color: #faf9f5;
    font-weight: 600;
  }
  .ap-model-pop-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #363430;
    flex-shrink: 0;
  }
  .ap-model-pop-item.active .ap-model-pop-dot {
    background: #10b981;
  }
  .ap-model-pop-Divider {
    height: 1px;
    background: #242320;
    margin: 3px 2px;
  }
  .ap-send-btn {
    width: 26px;
    height: 26px;
    border-radius: 6px;
    border: none;
    background: #F4F4F6;
    color: #09090B;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: opacity 0.14s ease, transform 0.12s ease;
  }
  .ap-send-btn:hover {
    opacity: 0.9;
  }
  .ap-send-btn:active {
    transform: scale(0.96);
  }

  /* ── AI Assistant Dimmed State (`置灰`) & MCP-First Hijack Onboarding Overlay (#agent-byok-hijack-view) ── */
  .drawer-seg-btn[data-right-view-btn="agent"][data-byok-ready="false"] {
    color: #6c6a64;
  }
  #open-cmdk-btn:not(.active)[data-byok-ready="false"] {
    color: #6c6a64;
  }
  #agent-panel-view[data-byok-ready="false"][data-agent-subview="chat"] > .ap-context-bar,
  #agent-panel-view[data-byok-ready="false"][data-agent-subview="chat"] > #agent-chat-feed,
  #agent-panel-view[data-byok-ready="false"][data-agent-subview="chat"] > .ap-composer {
    opacity: 0.24;
    filter: grayscale(0.92);
    pointer-events: none;
    user-select: none;
  }
  .ap-byok-hijack {
    display: none;
    position: absolute;
    inset: 0;
    z-index: 35;
    padding: 18px 16px;
    overflow-y: auto;
    background: rgba(13, 13, 12, 0.76);
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
    flex-direction: column;
    justify-content: center;
  }
  #agent-panel-view[data-byok-ready="false"][data-agent-subview="chat"] > .ap-byok-hijack {
    display: flex;
  }
  .ap-hijack-sheet {
    background: #141413;
    border: 1px solid #363430;
    border-radius: 8px;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.78);
  }
  .ap-hijack-badge-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .ap-hijack-status-tag {
    display: inline-flex;
    align-items: center;
    gap: 5.5px;
    font-family: var(--font-mono);
    font-size: 10.5px;
    font-weight: 600;
    padding: 2px 7.5px;
    border-radius: 4px;
    background: #0d0d0c;
    border: 1px solid #262522;
    color: #d4d2ca;
  }
  .ap-hijack-status-tag::before {
    content: "";
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #f59e0b;
    flex-shrink: 0;
  }
  .ap-hijack-title {
    font-family: var(--font-display);
    font-size: 14px;
    font-weight: 600;
    color: #faf9f5;
    line-height: 1.38;
  }
  .ap-hijack-desc {
    font-size: 12px;
    color: #a09d96;
    line-height: 1.52;
  }
  .ap-hijack-mcp-list {
    display: flex;
    flex-direction: column;
    border-top: 1px solid #242320;
  }
  .ap-hijack-mcp-item {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 9px 0;
    border-bottom: 1px solid #242320;
  }
  .ap-hijack-mcp-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .ap-hijack-mcp-name {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
    color: #faf9f5;
  }
  .ap-hijack-mcp-name i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #10b981;
    display: inline-block;
  }
  .ap-hijack-mcp-cmd {
    font-family: var(--font-mono);
    font-size: 11px;
    color: #d4d2ca;
    background: #0d0d0c;
    border: 1px solid #262522;
    border-radius: 4px;
    padding: 4.5px 8px;
    overflow-x: auto;
    white-space: nowrap;
  }
  .ap-hijack-fallback-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding-top: 4px;
    flex-wrap: wrap;
  }
  .ap-hijack-fallback-label {
    font-size: 11.5px;
    color: #a09d96;
    line-height: 1.45;
    flex: 1;
    min-width: 160px;
  }

  /* ── Redesigned Settings Modal: Flat Hairline Architecture + 2-Scope BYOK Router ── */
  .ks-sr-only {
    position: absolute !important;
    width: 1px !important;
    height: 1px !important;
    padding: 0 !important;
    margin: -1px !important;
    overflow: hidden !important;
    clip: rect(0, 0, 0, 0) !important;
    white-space: nowrap !important;
    border: 0 !important;
  }
  .ks-settings-nav {
    padding: 0 28px 14px 28px;
    border-bottom: 1px solid #1c1c23;
    flex-shrink: 0;
  }
  .ks-settings-nav-track {
    position: relative;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    align-items: center;
    background: #060608;
    border: 1px solid #1c1c23;
    border-radius: 8px;
    padding: 3px;
    gap: 0;
  }
  .ks-settings-nav-slider {
    position: absolute;
    top: 3px;
    bottom: 3px;
    left: 3px;
    width: calc((100% - 6px) / 4);
    border-radius: 6px;
    background: #14141a;
    border: 1px solid #282833;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5);
    transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
    pointer-events: none;
    z-index: 0;
  }
  #ks-settings-modal[data-active-settings-tab="mcp"] .ks-settings-nav-slider {
    transform: translate3d(100%, 0, 0);
  }
  #ks-settings-modal[data-active-settings-tab="byok"] .ks-settings-nav-slider {
    transform: translate3d(200%, 0, 0);
  }
  #ks-settings-modal[data-active-settings-tab="plugins"] .ks-settings-nav-slider {
    transform: translate3d(300%, 0, 0);
  }
  .ks-settings-nav-btn {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding: 8.5px 14px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: #9696a3;
    font-family: var(--font-sans);
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: color 0.16s ease;
  }
  .ks-settings-nav-btn:hover {
    color: #d4d4df;
  }
  .ks-settings-nav-btn.active {
    color: #f4f4f8;
    font-weight: 600;
  }
  .ks-settings-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 20px 28px 24px 28px;
    display: flex;
    flex-direction: column;
    gap: 0;
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.14) transparent;
  }
  .ks-settings-body::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  .ks-settings-body::-webkit-scrollbar-track {
    background: transparent;
  }
  .ks-settings-body::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.14);
    border-radius: 999px;
  }
  .ks-settings-body::-webkit-scrollbar-thumb:hover {
    background: rgba(255, 255, 255, 0.26);
  }
  .ks-settings-pane {
    display: none !important;
    flex-direction: column;
    gap: 0;
  }
  #ks-settings-modal[data-active-settings-tab="workspace"] .ks-settings-pane[data-settings-pane="workspace"],
  #ks-settings-modal[data-active-settings-tab="mcp"] .ks-settings-pane[data-settings-pane="mcp"],
  #ks-settings-modal[data-active-settings-tab="byok"] .ks-settings-pane[data-settings-pane="byok"],
  #ks-settings-modal[data-active-settings-tab="plugins"] .ks-settings-pane[data-settings-pane="plugins"] {
    display: flex !important;
  }
  .ks-settings-group {
    display: flex;
    flex-direction: column;
    gap: 0;
  }
  .ks-settings-group + .ks-settings-group {
    margin-top: 20px;
    padding-top: 18px;
    border-top: 1px solid #1c1c23;
  }
  .ks-settings-group-title {
    font-size: 12px;
    font-weight: 600;
    color: #9696a3;
    margin-bottom: 6px;
    padding: 0 2px;
  }

  /* ── BYOK Tab: 1. Flat Master Switch & Status Strip ── */
  .ks-byok-effective-strip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 0 2px 14px 2px;
    border-bottom: 1px solid #1c1c23;
    margin-bottom: 16px;
    flex-wrap: wrap;
  }
  .ks-byok-eff-left {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
  }
  .ks-live-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #10b981;
    flex-shrink: 0;
    margin-top: 6px;
  }
  .ks-live-dot.is-project {
    background: #f59e0b;
  }
  .ks-live-dot.is-disabled,
  .ks-live-dot.is-unconfigured {
    background: #6c6a64;
  }
  .ks-byok-eff-route {
    display: flex;
    flex-direction: column;
    gap: 2.5px;
    font-family: var(--font-sans);
    font-size: 13.5px;
    font-weight: 600;
    color: #f4f4f8;
    min-width: 0;
  }
  .ks-byok-eff-url {
    font-weight: 400;
    font-size: 12px;
    color: #9696a3;
    line-height: 1.45;
  }
  .ks-byok-eff-right {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .ks-byok-scope-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 500;
    padding: 4px 10px;
    border-radius: 6px;
    background: #0e0e13;
    border: 1px solid #22222b;
    color: #d4d4df;
    white-space: nowrap;
  }
  .ks-byok-scope-badge::before {
    content: "";
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #10b981;
    flex-shrink: 0;
  }
  .ks-byok-scope-badge.is-project {
    color: #f4f4f8;
  }
  .ks-byok-scope-badge.is-project::before {
    background: #f59e0b;
  }
  .ks-byok-scope-badge.is-disabled,
  .ks-byok-scope-badge.is-unconfigured {
    color: #9696a3;
  }
  .ks-byok-scope-badge.is-disabled::before,
  .ks-byok-scope-badge.is-unconfigured::before {
    background: #6c6a64;
  }
  .ks-byok-enable-toggle-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-family: var(--font-sans);
    font-size: 12.5px;
    font-weight: 500;
    padding: 5.5px 12px;
    border-radius: 6px;
    background: #0e0e13;
    border: 1px solid #22222b;
    color: #d4d4df;
    cursor: pointer;
    transition: all 0.14s ease;
  }
  .ks-byok-enable-toggle-btn:hover {
    color: #f4f4f8;
    border-color: #30303d;
    background: #14141b;
  }
  .ks-byok-enable-toggle-btn.is-enabled {
    color: #f4f4f8;
    border-color: #30303d;
    background: #181820;
    font-weight: 600;
  }

  /* ── BYOK Tab: 2. Single Recessed 2-Scope Segmented Switcher (Global Default vs Current Project) ── */
  .ks-byok-scope-switcher {
    position: relative;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px;
    padding: 3px;
    border-radius: 8px;
    background: #060608;
    border: 1px solid #1c1c23;
    margin-bottom: 16px;
    isolation: isolate;
  }
  .ks-byok-scope-slider {
    position: absolute;
    top: 3px;
    bottom: 3px;
    left: 3px;
    width: calc(50% - 5px);
    border-radius: 6px;
    background: #14141a;
    border: 1px solid #282833;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5);
    pointer-events: none;
    z-index: 0;
    transform: translate3d(0, 0, 0);
    transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
  }
  #ks-settings-modal[data-byok-scope-view="project"] .ks-byok-scope-slider {
    transform: translate3d(calc(100% + 4px), 0, 0);
  }
  .ks-byok-scope-tab {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border-radius: 6px;
    background: transparent;
    border: none;
    color: #9696a3;
    text-align: left;
    cursor: pointer;
    transition: color 0.16s ease;
    min-width: 0;
  }
  .ks-byok-scope-tab:hover {
    color: #d4d4df;
  }
  .ks-byok-scope-tab.active {
    color: #f4f4f8;
  }
  .ks-byok-scope-tab-title {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 12.5px;
    font-weight: 600;
    color: inherit;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ks-byok-scope-tab-title code {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 500;
    color: #9696a3;
  }
  .ks-byok-scope-tab-tag {
    display: inline-flex;
    align-items: center;
    gap: 4.5px;
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 500;
    padding: 1.5px 7px;
    border-radius: 4px;
    background: #0e0e13;
    border: 1px solid #22222b;
    color: #9696a3;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .ks-byok-scope-tab-tag::before {
    content: "";
    width: 4.5px;
    height: 4.5px;
    border-radius: 50%;
    background: #6c6a64;
    flex-shrink: 0;
  }
  .ks-byok-scope-tab-tag.is-global::before {
    background: #10b981;
  }
  .ks-byok-scope-tab-tag.is-project {
    color: #f4f4f8;
  }
  .ks-byok-scope-tab-tag.is-project::before {
    background: #f59e0b;
  }
  .ks-byok-scope-tab-meta {
    display: none;
  }

  /* ── BYOK Tab: 3. Flat Project Routing Policy Row ── */
  .ks-byok-project-policy-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 2px 2px 14px 2px;
    border-bottom: 1px solid #1c1c23;
    margin-bottom: 16px;
  }
  .ks-byok-policy-switch {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: 6px;
    background: #060608;
    border: 1px solid #1c1c23;
    flex-shrink: 0;
  }
  .ks-byok-policy-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 11px;
    border-radius: 4px;
    background: transparent;
    border: none;
    color: #9696a3;
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.14s ease, color 0.14s ease;
  }
  .ks-byok-policy-btn:hover {
    color: #d4d4df;
  }
  .ks-byok-policy-btn.active {
    background: #14141a;
    color: #f4f4f8;
    font-weight: 600;
  }
  .ks-byok-policy-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #6c6a64;
    flex-shrink: 0;
  }
  .ks-byok-policy-btn.active[data-byok-proj-policy="inherit"] .ks-byok-policy-dot {
    background: #10b981;
  }
  .ks-byok-policy-btn.active[data-byok-proj-policy="custom"] .ks-byok-policy-dot {
    background: #f59e0b;
  }

  /* ── BYOK Tab: 4. Flat Inherited Snapshot View ── */
  .ks-byok-inherited-card {
    padding: 2px;
    background: transparent;
    border: none;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .ks-byok-inherited-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .ks-byok-inherited-title {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 13px;
    font-weight: 600;
    color: #f4f4f8;
  }
  .ks-byok-inherited-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0 24px;
    border-top: 1px solid #1c1c23;
  }
  .ks-byok-kv-cell {
    padding: 11px 2px;
    background: transparent;
    border: none;
    border-bottom: 1px solid #1c1c23;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-width: 0;
  }
  .ks-byok-kv-label {
    font-size: 12px;
    color: #9696a3;
    white-space: nowrap;
  }
  .ks-byok-kv-val {
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 500;
    color: #f4f4f8;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ks-byok-inherited-note {
    font-size: 12px;
    color: #9696a3;
    line-height: 1.55;
    padding: 4px 2px;
    background: transparent;
  }
  .ks-byok-inherited-note.is-pending-revert {
    color: #f4f4f8;
  }

  /* ── BYOK Tab: 5. Flat Endpoint Form Section & Multi-Model Chips ── */
  .ks-byok-card {
    padding: 0;
    background: transparent;
    border: none;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .ks-byok-editor-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .ks-byok-editor-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    font-weight: 600;
    color: #d4d4df;
  }
  .ks-byok-provider-cards {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 4px;
    padding: 4px;
    background: #060608;
    border: 1px solid #1c1c23;
    border-radius: 8px;
  }
  .ks-provider-preset-btn {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2.5px;
    padding: 9px 12px;
    border-radius: 6px;
    background: transparent;
    border: 1px solid transparent;
    color: #9696a3;
    text-align: left;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
    min-width: 0;
  }
  .ks-provider-preset-btn:hover {
    color: #f4f4f8;
  }
  .ks-provider-preset-btn.active {
    background: #14141a;
    border-color: #282833;
    color: #f4f4f8;
  }
  .ks-provider-preset-name {
    font-size: 13px;
    font-weight: 600;
    color: inherit;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    width: 100%;
  }
  .ks-provider-preset-sub {
    font-family: var(--font-sans);
    font-size: 11px;
    color: #9696a3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    width: 100%;
  }
  .ks-byok-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px 16px;
  }
  .ks-byok-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .ks-byok-field.span-2 {
    grid-column: span 2;
  }
  .ks-byok-field-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .ks-byok-field-label {
    font-size: 12px;
    color: #d4d4df;
    font-weight: 550;
  }
  .ks-byok-field-sub {
    font-size: 11.5px;
    color: #9696a3;
  }
  .ks-byok-field > input {
    width: 100%;
    background: #060608;
    color: #f4f4f8;
    border: 1px solid #1e1e26;
    border-radius: 7px;
    padding: 8px 11px;
    font-family: var(--font-mono);
    font-size: 12.5px;
    outline: none;
    transition: border-color 0.16s ease, background-color 0.16s ease;
  }
  .ks-byok-field > input:focus {
    border-color: #30303d;
    background: #0c0c10;
  }
  .ks-byok-models-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    min-height: 28px;
    align-items: center;
  }
  .ks-model-chip,
  .ks-blueprint-chip,
  .ks-ui-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 9px;
    border-radius: 6px;
    background: #0e0e13;
    border: 1px solid #22222b;
    color: #d4d4df;
    font-family: var(--font-mono);
    font-size: 11.5px;
    cursor: pointer;
    transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  }
  .ks-ui-badge-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #6c6a64;
    flex-shrink: 0;
  }
  .ks-ui-badge-emerald .ks-ui-badge-dot,
  .ks-model-chip.active .ks-ui-badge-dot {
    background: #10b981;
  }
  .ks-ui-badge-amber .ks-ui-badge-dot {
    background: #f59e0b;
  }
  .ks-ui-badge-sky .ks-ui-badge-dot {
    background: #38bdf8;
  }
  .ks-ui-badge-indigo .ks-ui-badge-dot {
    background: #818cf8;
  }
  .ks-ui-badge-rose .ks-ui-badge-dot {
    background: #f43f5e;
  }
  .ks-model-chip:hover {
    background: #14141b;
    border-color: #30303d;
    color: #f4f4f8;
  }
  .ks-model-chip.active {
    background: #16161e;
    border-color: #30303d;
    color: #f4f4f8;
    font-weight: 600;
  }
  .ks-model-chip-remove,
  .ks-ui-badge-remove {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    border-radius: 3px;
    border: none;
    background: transparent;
    color: #6c6a64;
    font-family: var(--font-mono);
    font-size: 11px;
    cursor: pointer;
    padding: 0;
  }
  .ks-model-chip-remove:hover,
  .ks-ui-badge-remove:hover {
    background: #20202a;
    color: #fb7185;
  }
  .ks-byok-models-add-row {
    display: grid;
    grid-template-columns: 1fr 1.15fr auto;
    gap: 8px;
    align-items: center;
  }
  .ks-byok-models-add-row > input {
    width: 100%;
    background: #060608;
    color: #f4f4f8;
    border: 1px solid #1e1e26;
    border-radius: 7px;
    padding: 7.5px 11px;
    font-family: var(--font-mono);
    font-size: 12.5px;
    outline: none;
  }
  .ks-byok-models-add-row > input:focus {
    border-color: #30303d;
    background: #0c0c10;
  }
  .ks-byok-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-top: 14px;
    margin-top: 14px;
    border-top: 1px solid #1c1c23;
    flex-wrap: wrap;
  }
  .ks-byok-target-path {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-family: var(--font-sans);
    font-size: 12px;
    color: #9696a3;
  }
  .ks-mcp-intro {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 0 2px 14px 2px;
    border-bottom: 1px solid #1c1c23;
    margin-bottom: 4px;
  }
  .ks-mcp-intro-title {
    font-size: 14px;
    font-weight: 600;
    color: #f4f4f8;
  }
  .ks-mcp-intro-desc {
    font-size: 12.5px;
    color: #9696a3;
    line-height: 1.5;
  }
  .ks-mcp-row {
    padding: 14px 2px;
    background: transparent;
    border: none;
    border-bottom: 1px solid #1c1c23;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .ks-mcp-row-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-width: 0;
  }
  .ks-mcp-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .ks-mcp-name {
    font-size: 13.5px;
    font-weight: 600;
    color: #f4f4f8;
    white-space: nowrap;
  }
  .ks-mcp-hint {
    font-size: 12px;
    color: #9696a3;
  }
  .ks-mcp-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .ks-mcp-actions .ks-btn {
    padding: 5px 11px;
    font-size: 12px;
  }
  .ks-mcp-code {
    font-family: var(--font-mono);
    font-size: 12px;
    color: #d4d4df;
    background: #060608;
    border: 1px solid #1c1c23;
    border-radius: 6px;
    padding: 7.5px 11px;
    overflow-x: auto;
    white-space: nowrap;
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.14) transparent;
  }

  /* Collapsible Out-of-Flow Floating Project Panorama Overview Drawer (Zero Layout Height) */
  #toggle-project-overview-btn.active {
    background: #1c1b19;
    border-color: #363430;
    color: #faf9f5;
  }
  #toggle-project-overview-btn.active .ks-trigger-chevron {
    transform: rotate(180deg);
    color: var(--text-primary);
  }
  .project-overview-drawer {
    position: absolute;
    top: 38px;
    left: 0;
    right: 0;
    background: rgba(13, 13, 12, 0.96);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border-bottom: 1px solid #262522;
    padding: 14px 16px 20px 16px;
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transform: translate3d(0, -8px, 0) scale(0.992);
    transform-origin: top center;
    box-shadow:
      0 24px 56px rgba(0, 0, 0, 0),
      inset 0 -1px 0 rgba(255, 255, 255, 0);
    transition:
      opacity 0.22s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.24s cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 0.24s cubic-bezier(0.22, 1, 0.36, 1),
      visibility 0.22s ease;
    overflow: visible;
    z-index: 60;
  }
  .project-overview-drawer::before {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: -8px;
    height: 8px;
    pointer-events: auto;
  }
  .project-overview-drawer.open {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
    transform: translate3d(0, 0, 0) scale(1);
    box-shadow:
      0 24px 56px rgba(0, 0, 0, 0.78),
      inset 0 -1px 0 rgba(255, 255, 255, 0.05);
  }
  .proj-overview-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px 16px;
    padding-bottom: 12px;
    margin-bottom: 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  }
  .proj-overview-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 4px;
    white-space: nowrap;
  }
  .proj-overview-title-row h3 {
    font-family: var(--font-display);
    font-size: var(--fs-md);
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
  }
  .proj-mode-tag {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    padding: 1.5px 7px;
    border-radius: 4px;
    background: #141413;
    color: #a09d96;
    border: 1px solid #262522;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .proj-overview-desc {
    font-size: var(--fs-xs);
    color: var(--text-muted);
    line-height: 1.45;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .proj-kpi-strip {
    display: flex;
    align-items: stretch;
    gap: 8px;
    flex-shrink: 0;
    flex-wrap: wrap;
  }
  .proj-kpi-box {
    background: #141413;
    border: 1px solid #262522;
    border-radius: 7px;
    padding: 6px 12px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1.5px;
    min-width: 74px;
    white-space: nowrap;
  }
  .proj-kpi-box .kpi-val {
    font-family: var(--font-mono);
    font-size: var(--fs-base);
    font-weight: 650;
    color: var(--text-primary);
  }
  .proj-kpi-box.emerald .kpi-val { color: #34d399; }
  .proj-kpi-box.amber .kpi-val { color: #fbbf24; }
  .proj-kpi-box.rose .kpi-val { color: #fb7185; }
  .proj-kpi-box.indigo .kpi-val { color: #a5b4fc; }
  .proj-kpi-box .kpi-lbl {
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    white-space: nowrap;
  }
  .proj-doc-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(238px, 1fr));
    gap: 12px;
    padding-bottom: 8px;
    position: relative;
  }
  /* Fixed-footprint slot in grid so hovering/expanding a card never shifts layout or overlaps neighbors */
  .proj-doc-card-slot {
    position: relative;
    height: 94px;
    min-width: 0;
    cursor: pointer;
    z-index: 1;
    transition: z-index 0.18s linear;
  }
  .proj-doc-card-slot:hover {
    z-index: 60;
    transition: z-index 0s;
  }
  .proj-doc-card {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 94px;
    max-height: 94px;
    overflow: hidden;
    background: #141413;
    border: 1px solid #262522;
    border-radius: 8px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    gap: 0;
    pointer-events: none;
    z-index: 1;
    transform: translate3d(0, 0, 0);
    transform-origin: top center;
    box-shadow:
      0 18px 42px rgba(0, 0, 0, 0),
      0 4px 14px rgba(0, 0, 0, 0);
    transition:
      max-height 0.22s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.2s cubic-bezier(0.22, 1, 0.36, 1),
      border-color 0.18s ease,
      background 0.18s ease,
      box-shadow 0.22s cubic-bezier(0.22, 1, 0.36, 1),
      opacity 0.18s ease;
  }
  .proj-doc-card-slot:hover .proj-doc-card {
    height: auto;
    max-height: 256px;
    z-index: 60;
    transform: translate3d(0, -3px, 0);
    border-color: rgba(250, 249, 245, 0.28);
    background: #1c1b19;
    box-shadow:
      0 20px 44px rgba(0, 0, 0, 0.9),
      0 4px 14px rgba(0, 0, 0, 0.62);
  }
  .proj-doc-card.active {
    border-color: rgba(250, 249, 245, 0.24);
    background: #1c1b19;
  }
  .proj-doc-card.is-dimmed-doc {
    opacity: 0.56;
  }
  .proj-doc-card-slot:hover .proj-doc-card.is-dimmed-doc {
    opacity: 0.98;
  }
  .proj-doc-card-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    height: 20px;
    margin-bottom: 5px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .proj-doc-kind-badge {
    display: inline-flex;
    align-items: center;
    gap: 4.5px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 500;
    padding: 1px 6px;
    border-radius: 4px;
    background: #0d0d0c;
    border: 1px solid #262522;
    color: #d4d2ca;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .proj-doc-kind-badge::before {
    content: "";
    width: 4.5px;
    height: 4.5px;
    border-radius: 50%;
    background: #10b981;
    flex-shrink: 0;
  }
  .proj-doc-kind-badge.principle {
    color: #faf9f5;
  }
  .proj-doc-kind-badge.principle::before {
    background: #f59e0b;
  }
  .proj-doc-kind-badge.source {
    color: #faf9f5;
  }
  .proj-doc-kind-badge.source::before {
    background: #818cf8;
  }
  .proj-doc-path {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .proj-doc-title {
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text-primary);
    line-height: 18px;
    min-height: 18px;
    margin-bottom: 6px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex-shrink: 0;
  }
  .proj-doc-card-slot:hover .proj-doc-title {
    white-space: normal;
    line-height: 1.38;
  }
  .proj-doc-stats {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 23px;
    padding-top: 6px;
    border-top: 1px solid rgba(255, 255, 255, 0.045);
    font-size: var(--fs-2xs);
    font-family: var(--font-mono);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .proj-doc-stats-pills {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .proj-doc-total-tag {
    color: var(--text-faint);
    font-size: var(--fs-2xs);
    font-family: var(--font-mono);
  }
  /* Visual In-Place Hover Expansion Drawer inside .proj-doc-card (0fr -> 1fr GPU-friendly collapse) */
  .proj-doc-expand-drawer {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    margin-top: 0;
    transition:
      grid-template-rows 0.2s cubic-bezier(0.22, 1, 0.36, 1),
      opacity 0.16s ease,
      margin-top 0.2s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .proj-doc-card-slot:hover .proj-doc-expand-drawer {
    grid-template-rows: 1fr;
    opacity: 1;
    margin-top: 7px;
  }
  .proj-doc-expand-inner {
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding-top: 0;
    border-top: 0px solid rgba(255, 255, 255, 0);
    transition:
      padding-top 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      border-color 0.18s ease;
  }
  .proj-doc-card-slot:hover .proj-doc-expand-inner {
    padding-top: 7px;
    border-top: 1px solid rgba(255, 255, 255, 0.07);
  }
  .proj-doc-node-preview {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-2xs);
    color: var(--text-secondary);
    line-height: 1.35;
    min-width: 0;
  }
  .proj-doc-node-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    flex-shrink: 0;
    background: #10b981;
  }
  .proj-doc-node-dot.stale { background: #f59e0b; }
  .proj-doc-node-dot.falsified { background: #f43f5e; }
  .proj-doc-node-dot.source { background: #818cf8; }
  .proj-doc-node-id {
    font-family: var(--font-mono);
    font-size: 10px;
    color: #d4d2ca;
    background: #121211;
    border: 1px solid #262522;
    border-radius: 3px;
    padding: 0 4.5px;
    flex-shrink: 0;
  }
  .proj-doc-node-text {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text-muted);
    min-width: 0;
    flex: 1;
  }
  .proj-doc-expand-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-top: 4px;
    font-size: 10.5px;
    font-family: var(--font-mono);
    color: #a09d96;
  }
  .proj-doc-expand-cta {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: #faf9f5;
    font-family: var(--font-sans);
    font-weight: 500;
    transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .proj-doc-card-slot:hover .proj-doc-expand-cta,
  .proj-doc-card:hover .proj-doc-expand-cta {
    transform: translateX(2px);
  }
  .stat-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .stat-pill i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    display: inline-block;
    flex-shrink: 0;
  }
  .stat-pill.emerald i { background: #10B981; }
  .stat-pill.amber i { background: #F59E0B; }
  .stat-pill.rose i { background: #F43F5E; }
  .stat-pill.indigo i { background: #818CF8; }

  /* ── In-Canvas Bottom-Right HUD & Integrated Help / Legend / Shortcuts Dialog ── */
  .canvas-zoom-hud {
    position: absolute;
    bottom: 10px;
    right: 14px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: #0E0E13;
    border: 1px solid var(--border-hairline);
    border-radius: 7px;
    padding: 3px 6px 3px 9px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-secondary);
    white-space: nowrap;
    z-index: 26;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
    transition: right 0.28s var(--ease-spring), transform 0.24s var(--ease-spring), border-color 0.16s ease;
  }
  .obsidian-graph-pane[data-bottom-dock-open="true"] .canvas-zoom-hud {
    transform: translate3d(0, -68px, 0);
  }
  .canvas-hud-sep {
    width: 1px;
    height: 12px;
    background: var(--border-hairline);
    margin: 0 1px;
    flex-shrink: 0;
  }
  /* The zoom percentage IS the reset-view control: a bare value rendered as a button — no border,
   * no fill, inherited mono metrics — so the HUD stays a single quiet readout. */
  .canvas-zoom-readout {
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    border-radius: 4px;
    cursor: pointer;
    transition: color 0.14s ease;
  }
  .canvas-zoom-readout:hover,
  .canvas-zoom-readout:active {
    color: var(--text-primary);
  }
  .canvas-zoom-readout:focus-visible {
    outline: 1px solid var(--border-strong);
    outline-offset: 2px;
  }
  .canvas-help-btn {
    width: 22px;
    height: 22px;
    border-radius: 5px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }
  .canvas-help-btn:hover,
  .canvas-help-btn.active {
    background: rgba(255, 255, 255, 0.07);
    color: var(--text-primary);
    border-color: var(--border-strong);
  }
  .canvas-help-popover {
    position: absolute;
    bottom: calc(100% + 8px);
    right: 0;
    width: 308px;
    background: #101016;
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    padding: 12px;
    box-shadow: 0 18px 42px rgba(0, 0, 0, 0.72), 0 0 0 1px rgba(255, 255, 255, 0.03) inset;
    font-family: var(--font-sans);
    font-size: var(--fs-xs);
    color: var(--text-secondary);
    white-space: normal;
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transform: translateY(6px) scale(0.97);
    transform-origin: bottom right;
    transition: opacity 0.16s ease, transform 0.18s var(--ease-spring), visibility 0.16s ease;
    z-index: 40;
  }
  .canvas-help-popover.open {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
    transform: translateY(0) scale(1);
  }
  .chp-section + .chp-section {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--border-hairline);
  }
  .chp-title {
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--text-muted);
    margin-bottom: 7px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .chp-legend-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px 10px;
  }
  .chp-legend-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-2xs);
    color: var(--text-primary);
  }
  .chp-rows {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .chp-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: var(--fs-2xs);
    color: var(--text-secondary);
  }
  .chp-kbd {
    font-family: var(--font-mono);
    font-size: 10.5px;
    padding: 1px 5px;
    border-radius: 4px;
    background: #181822;
    border: 1px solid var(--border-hairline);
    color: var(--text-primary);
    flex-shrink: 0;
  }

  /* Hidden legacy corner bars (kept in DOM for telemetry/i18n compatibility, zero visual clutter) */
  #wgpu-telemetry-bar,
  .graph-legend-bar {
    display: none !important;
  }
  .legend-dot {
    display: inline-block;
    width: 6.5px;
    height: 6.5px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  /* ── Item 2: Two-Layer Authoritative Chronograph Bottom Dock (.aeon-scrubber-dock) ──
   * STRICTLY ZERO GRADIENTS & ZERO LEFT-BORDER HIGHLIGHTS.
   * Layer 1 (36px header): Left-side flat tiled feature tabs (.aeon-dock-tabs) + Center live preview (.aeon-dock-preview) + Right-side feature summary (.aeon-dock-summary).
   * Layer 2 (slide-up expandable content): Expands upward on hover into #aeon-scrubber-dock, auto-closes on mouse leave when unclicked,
   * stays open & pinned on any click inside #aeon-scrubber-dock, and closes on click outside #aeon-scrubber-dock or Esc.
   */
  .aeon-scrubber-dock {
    position: relative;
    height: 36px;
    flex: 0 0 36px;
    background: #08080B;
    z-index: 30;
    user-select: none;
  }
  .aeon-dock-sheet {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    background: #08080B;
    border-top: 1px solid rgba(255, 255, 255, 0.046);
    display: flex;
    flex-direction: column;
    transition: border-color 0.18s ease, box-shadow 0.22s ease;
  }
  .aeon-scrubber-dock[data-dock-open="true"] .aeon-dock-sheet,
  .aeon-scrubber-dock[data-dock-pinned="true"] .aeon-dock-sheet {
    border-top-color: rgba(255, 255, 255, 0.062);
    box-shadow: 0 -14px 34px rgba(0, 0, 0, 0.62);
  }
  .aeon-dock-layer-header {
    height: 36px;
    min-height: 36px;
    padding: 0 12px;
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: #08080B;
    box-sizing: border-box;
  }
  .aeon-dock-tabs {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-wrap: nowrap;
    min-width: 0;
    flex: 0 0 auto;
    max-width: 40%;
    overflow-x: auto;
    scrollbar-width: none;
    -ms-overflow-style: none;
  }
  .aeon-dock-tabs::-webkit-scrollbar {
    display: none;
    width: 0;
    height: 0;
  }
  .aeon-dock-tab-slider {
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    width: var(--dock-slider-w, calc(50% - 2px));
    border-radius: 5px;
    background: #121218;
    border: 1px solid rgba(255, 255, 255, 0.052);
    transform: translate3d(var(--dock-slider-x, 0px), 0, 0);
    transition:
      transform 0.24s cubic-bezier(0.22, 1, 0.36, 1),
      width 0.24s cubic-bezier(0.22, 1, 0.36, 1);
    pointer-events: none;
    z-index: 0;
    box-sizing: border-box;
  }
  .aeon-scrubber-dock[data-active-dock-tab="what-if"] .aeon-dock-tab-slider {
    transform: translate3d(var(--dock-slider-x, calc(100% + 4px)), 0, 0);
  }
  .aeon-dock-tab-btn {
    position: relative;
    z-index: 1;
    flex: 0 0 auto;
    height: 24px;
    padding: 0 9px;
    border-radius: 5px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: var(--fs-2xs);
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }
  .aeon-dock-tab-btn:hover {
    background: rgba(18, 18, 24, 0.65);
    color: var(--text-primary);
  }
  .aeon-dock-tab-btn.active {
    background: transparent;
    border-color: transparent;
    color: var(--text-primary);
    font-weight: 600;
  }
  .aeon-dock-tab-btn.active .ks-svg-icon {
    color: #10B981;
  }
  @keyframes ksDockHorizontalSwitchIn {
    from {
      opacity: 0;
      transform: translate3d(6px, 0, 0);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
  }
  .tl-active-summary-badge {
    display: inline-flex;
    align-items: center;
    font-family: var(--font-sans);
    font-size: var(--fs-2xs);
    color: var(--text-secondary);
    padding: 0 8px;
    height: 22px;
    border-radius: 5px;
    background: #0E0E13;
    border: 1px solid rgba(255, 255, 255, 0.042);
    min-width: 0;
    max-width: 280px;
    flex: 0 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .aeon-dock-summary {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    min-width: 0;
    flex: 1 1 auto;
    overflow: hidden;
  }
  .aeon-dock-summary[data-has-summary="false"] {
    display: none !important;
  }
  .aeon-dock-summary-slot {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    min-width: 0;
    max-width: 100%;
    animation: ksDockHorizontalSwitchIn 0.2s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .aeon-dock-summary-slot[hidden] {
    display: none !important;
  }
  .aeon-dock-layer-content {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    pointer-events: none;
    border-top: 1px solid transparent;
    background: #08080B;
    transition: grid-template-rows 0.24s var(--ease-spring), opacity 0.18s ease, border-color 0.18s ease;
  }
  .aeon-scrubber-dock[data-dock-open="true"] .aeon-dock-layer-content {
    grid-template-rows: 1fr;
    opacity: 1;
    pointer-events: auto;
    border-top-color: rgba(255, 255, 255, 0.042);
  }
  .aeon-dock-layer-content-inner {
    min-height: 0;
    overflow: hidden;
    transform: translate3d(0, 8px, 0);
    transition: transform 0.24s var(--ease-spring);
  }
  .aeon-scrubber-dock[data-dock-open="true"] .aeon-dock-layer-content-inner {
    transform: translate3d(0, 0, 0);
  }
  .aeon-dock-panel {
    display: none;
    align-items: center;
    gap: 10px;
    padding: 7px 12px;
    height: 66px;
    min-height: 66px;
    max-height: 66px;
    box-sizing: border-box;
  }
  .aeon-dock-panel.active {
    display: flex;
    animation: ksDockHorizontalSwitchIn 0.2s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .timeline-transport-group {
    display: inline-flex;
    align-items: stretch;
    height: 52px;
    min-height: 52px;
    max-height: 52px;
    box-sizing: border-box;
    background: #0D0D12;
    border: 1px solid rgba(255, 255, 255, 0.048);
    border-radius: 6px;
    padding: 4px;
    gap: 3px;
    flex-shrink: 0;
  }
  .tl-transport-btn {
    background: transparent;
    border: 1px solid transparent;
    color: var(--text-secondary);
    height: 100%;
    min-width: 34px;
    padding: 0 10px;
    border-radius: 4.5px;
    font-size: var(--fs-xs);
    font-weight: 500;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    white-space: nowrap;
    flex-shrink: 0;
    box-sizing: border-box;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }
  #timeline-play-btn {
    padding: 0 13px;
    font-family: var(--font-sans);
    font-weight: 600;
  }
  #timeline-speed-btn {
    min-width: 44px;
  }
  .tl-transport-btn:hover {
    background: #171720;
    color: var(--text-primary);
  }
  .tl-transport-btn.playing {
    background: #271E0B;
    color: #FCD34D;
    border-color: rgba(217, 119, 6, 0.45);
  }

  #time-scrubber-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 92px;
    height: 22px;
    justify-content: center;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-primary);
    font-weight: 600;
    padding: 0 8px;
    border-radius: 5px;
    background: #0E0E14;
    border: 1px solid rgba(255, 255, 255, 0.046);
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }
  #time-scrubber-label .tl-led {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #10B981;
    flex-shrink: 0;
  }
  #time-scrubber-label.historical {
    background: #231B0A;
    border-color: rgba(217, 119, 6, 0.45);
    color: #FCD34D;
  }
  #time-scrubber-label.historical .tl-led {
    background: #F59E0B;
  }

  .timeline-metrics-strip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .tl-metric-pill {
    padding: 2px 6.5px;
    border-radius: 4px;
    background: #111113;
    border: 1px solid rgba(255, 255, 255, 0.044);
    color: var(--text-secondary);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .tl-metric-pill.restored-active {
    background: #191816;
    border-color: rgba(255, 255, 255, 0.075);
    color: #faf9f5;
  }

  /* Recessed Chronograph Vernier Ruler Well (Zero Gradients, Fixed 52px Height, Equal 1fr Columns) */
  .kinetic-track-wrap {
    flex: 1;
    min-width: 180px;
    position: relative;
    height: 52px;
    min-height: 52px;
    max-height: 52px;
    background: #050507;
    border: 1px solid rgba(255, 255, 255, 0.048);
    border-radius: 6px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    justify-content: stretch;
  }
  .kinetic-track-rail {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 2px;
    background: #121218;
    pointer-events: none;
    z-index: 3;
  }
  .kinetic-track-fill {
    height: 100%;
    width: 100%;
    background: rgba(16, 185, 129, 0.42);
    transition: width 0.2s var(--ease-spring), background-color 0.2s ease;
  }
  .kinetic-track-wrap.historical .kinetic-track-fill {
    background: rgba(245, 158, 11, 0.55);
  }

  .kinetic-track-ghost {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    background: rgba(255, 255, 255, 0.26);
    pointer-events: none;
    opacity: 0;
    z-index: 6;
    transition: opacity 0.12s ease;
  }
  .kinetic-track-wrap:hover .kinetic-track-ghost {
    opacity: 1;
  }

  .kinetic-track-wrap input[type="range"] {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    pointer-events: none;
    z-index: 1;
    margin: 0;
  }

  /* Authoritative NLE Caliper Playhead Needle (Solid Pentagon Head + 1.5px Vertical Line) */
  .kinetic-thumb-beacon {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 100%;
    width: 1.5px;
    background: rgba(244, 244, 246, 0.65);
    transform: translateX(-50%);
    pointer-events: none;
    transition: left 0.2s var(--ease-spring), background-color 0.18s ease;
    z-index: 7;
  }
  .kinetic-thumb-beacon::before {
    content: "";
    position: absolute;
    top: 0;
    left: 50%;
    transform: translateX(-50%);
    width: 9px;
    height: 7px;
    background: #D4D4D8;
    clip-path: polygon(0% 0%, 100% 0%, 100% 58%, 50% 100%, 0% 58%);
  }
  .kinetic-track-wrap.historical .kinetic-thumb-beacon,
  .kinetic-track-wrap.historical .kinetic-thumb-beacon::before {
    background: #F59E0B;
  }

  /* Vernier Tick Columns & 2-Line Clamped Event Blocks inside Ruler Well */
  .aeon-timeline-ticks {
    position: relative;
    display: grid;
    height: 100%;
    width: 100%;
    z-index: 5;
  }
  .aeon-tick-item {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    gap: 2px;
    height: 100%;
    padding: 4px 8px 3px 8px;
    cursor: pointer;
    border-right: 1px solid rgba(255, 255, 255, 0.038);
    background: transparent;
    transition: background-color 0.14s ease;
    min-width: 0;
    overflow: hidden;
    box-sizing: border-box;
  }
  .aeon-tick-item:last-child {
    border-right: none;
  }
  .aeon-tick-item:hover {
    background: #101016;
  }
  .aeon-tick-item.passed {
    background: #09090D;
  }
  .aeon-tick-item.active {
    background: #14141D;
  }
  .aeon-vernier-subticks {
    position: absolute;
    top: 2px;
    left: 0;
    right: 0;
    height: 4px;
    display: flex;
    justify-content: space-between;
    padding: 0 2px;
    pointer-events: none;
  }
  .aeon-vernier-subticks i {
    width: 1px;
    height: 2.5px;
    background: rgba(255, 255, 255, 0.055);
  }
  .aeon-vernier-subticks i:first-child {
    height: 4px;
    background: rgba(255, 255, 255, 0.14);
  }
  .aeon-tick-top-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    margin-top: 1px;
    height: 13px;
    line-height: 1.15;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .aeon-tick-date-group {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
  }
  .aeon-tick-pip {
    width: 5px;
    height: 5px;
    background: #3F3F46;
    transform: rotate(45deg);
    flex-shrink: 0;
    transition: background-color 0.16s ease, transform 0.16s var(--ease-spring);
  }
  .aeon-tick-item.passed .aeon-tick-pip { background: #A1A1AA; }
  .aeon-tick-item.active .aeon-tick-pip {
    background: #F59E0B;
    transform: rotate(45deg) scale(1.25);
  }
  .aeon-tick-date {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 600;
    line-height: 1.15;
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .aeon-tick-item.active .aeon-tick-date { color: var(--text-primary); }
  .aeon-tick-density {
    display: inline-flex;
    align-items: flex-end;
    gap: 2px;
    height: 8px;
    flex-shrink: 0;
  }
  .density-bar {
    width: 3px;
    transition: height 0.18s var(--ease-spring);
  }
  .density-bar.fact { background: #10B981; }
  .density-bar.note { background: #38BDF8; }
  .density-bar.decision { background: #818CF8; }
  .density-bar.falsified { background: #F43F5E; }
  .aeon-tick-sub {
    font-size: var(--fs-2xs);
    line-height: 1.24;
    max-height: 27.5px;
    color: var(--text-muted);
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    white-space: normal;
    word-break: break-word;
    overflow-wrap: anywhere;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }
  .aeon-tick-item.active .aeon-tick-sub {
    color: var(--text-secondary);
  }

  /* Solid Floating Hover Time-Slice Preview Popover (Zero Gradients) */
  .timeline-hover-popover {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 50%;
    transform: translateX(-50%) translateY(6px);
    min-width: 248px;
    max-width: 320px;
    background: #141413;
    border: 1px solid #262522;
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.78);
    border-radius: 7px;
    padding: 8px 11px;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.15s ease, transform 0.15s var(--ease-spring);
    z-index: 60;
  }
  .timeline-hover-popover.visible {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
  .tl-pop-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-primary);
    margin-bottom: 4px;
    padding-bottom: 4px;
    border-bottom: 1px solid #262522;
    white-space: nowrap;
  }
  .tl-pop-summary {
    font-size: var(--fs-xs);
    color: var(--text-secondary);
    margin-bottom: 6px;
    line-height: 1.4;
  }
  .tl-pop-nodes {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
  }
  .tl-pop-node-chip {
    padding: 1px 6px;
    border-radius: 4px;
    background: #0d0d0c;
    color: #faf9f5;
    border: 1px solid #262522;
    white-space: nowrap;
  }

  /* ── Counterfactual What-If Bottom Dock Panel (#bottom-dock-panel-whatif) — Zero Gradients, Zero Left-Border ── */
  #bottom-dock-tab-whatif.active .ks-svg-icon {
    color: #38BDF8;
  }
  .whatif-tab-count {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 600;
    padding: 0 5px;
    height: 15px;
    line-height: 15px;
    border-radius: 4px;
    background: #14141C;
    border: 1px solid rgba(56, 189, 248, 0.25);
    color: #7DD3FC;
  }
  .whatif-active-branch-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 22px;
    padding: 0 8px;
    border-radius: 5px;
    background: #0E0E14;
    border: 1px solid rgba(255, 255, 255, 0.046);
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 600;
    color: var(--text-primary);
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .whatif-active-branch-pill .wi-led {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #10B981;
    flex-shrink: 0;
  }
  .whatif-active-branch-pill.is-whatif {
    background: var(--wi-active-bg, #190F28);
    border-color: var(--wi-active-border, rgba(168, 85, 247, 0.56));
    color: var(--wi-active-text, #D8B4FE);
  }
  .whatif-active-branch-pill.is-whatif .wi-led {
    background: var(--wi-active-accent, #A855F7);
  }
  .wi-branch-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    display: inline-block;
    flex-shrink: 0;
  }
  .wi-branch-dot.main { background: #10B981; }
  .wi-branch-dot.whatif { background: #38BDF8; opacity: 0.45; transition: opacity 0.16s ease, transform 0.16s ease; }
  .whatif-transport-group .tl-transport-btn.active {
    background: #14141D;
    border-color: rgba(255, 255, 255, 0.08);
    color: #FAF9F5;
  }
  .whatif-show-all-btn.active,
  .whatif-show-all-btn[data-show-all="true"] {
    background: #0C1924 !important;
    border-color: rgba(56, 189, 248, 0.42) !important;
    color: #BAE6FD !important;
  }
  .whatif-show-all-btn.active .wi-branch-dot.whatif,
  .whatif-show-all-btn[data-show-all="true"] .wi-branch-dot.whatif {
    opacity: 1;
    transform: scale(1.15);
  }
  .whatif-new-btn {
    color: #7DD3FC;
  }
  .whatif-new-btn:hover {
    background: #0E1D2A;
    border-color: rgba(56, 189, 248, 0.36);
    color: #E0F2FE;
  }
  .whatif-branches-well {
    flex: 1;
    min-width: 180px;
    height: 52px;
    min-height: 52px;
    max-height: 52px;
    background: #050507;
    border: 1px solid rgba(255, 255, 255, 0.048);
    border-radius: 6px;
    overflow-x: auto;
    overflow-y: hidden;
    display: flex;
    align-items: stretch;
    scrollbar-width: none;
  }
  .whatif-branches-well::-webkit-scrollbar {
    display: none;
  }
  .whatif-branches-track {
    display: flex;
    align-items: stretch;
    gap: 0;
    min-width: 100%;
    height: 100%;
  }
  .whatif-branch-card {
    flex: 1 0 260px;
    max-width: 420px;
    height: 100%;
    padding: 5px 10px;
    border-right: 1px solid rgba(255, 255, 255, 0.042);
    background: transparent;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 2px;
    cursor: pointer;
    box-sizing: border-box;
    transition: background-color 0.14s ease, border-color 0.14s ease;
  }
  .whatif-branch-card:hover {
    background: var(--wi-branch-bg, #12101B);
  }
  .whatif-branch-card.active {
    background: var(--wi-branch-bg, #161024);
  }
  .whatif-card-top,
  .wi-card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    white-space: nowrap;
  }
  .whatif-card-title-row,
  .wi-card-title-group {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
  }
  .whatif-card-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--wi-branch-accent, #A855F7);
    flex-shrink: 0;
  }
  .whatif-card-name,
  .wi-card-branch-id {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 600;
    color: var(--wi-branch-text, #D8B4FE);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .whatif-card-pivot-tag,
  .wi-card-pivot-pill {
    font-family: var(--font-mono);
    font-size: 10px;
    padding: 0 5px;
    border-radius: 3.5px;
    background: #121218;
    border: 1px solid rgba(255, 255, 255, 0.06);
    color: #A1A1AA;
    flex-shrink: 0;
  }
  .whatif-card-footer,
  .wi-card-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .whatif-action-btn,
  .wi-card-action-btn {
    font-family: var(--font-sans);
    font-size: 10px;
    font-weight: 500;
    padding: 1px 6px;
    border-radius: 3.5px;
    background: #14141A;
    border: 1px solid rgba(255, 255, 255, 0.07);
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }
  .whatif-action-btn.step:hover {
    background: #1b172d;
    border-color: var(--wi-branch-border, rgba(168, 85, 247, 0.52));
    color: var(--wi-branch-text, #e9d5ff);
  }
  .whatif-action-btn.promote:hover,
  .wi-card-action-btn.promote:hover {
    background: #0D261D;
    border-color: rgba(16, 185, 129, 0.42);
    color: #6EE7B7;
  }
  .whatif-action-btn.discard:hover,
  .wi-card-action-btn.discard:hover {
    background: #281318;
    border-color: rgba(244, 63, 94, 0.42);
    color: #FDA4AF;
  }
  .whatif-card-hypo,
  .wi-card-hypothesis {
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 1.3;
  }
  .whatif-branch-card.active .whatif-card-hypo,
  .whatif-branch-card.active .wi-card-hypothesis {
    color: var(--text-secondary);
  }
  .whatif-empty-hint {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 0 14px;
    font-size: var(--fs-xs);
    color: var(--text-muted);
  }
  .whatif-action-btn[data-confirm-active] {
    border-color: var(--wi-branch-accent, #818cf8);
    box-shadow: 0 0 0 1px rgba(129, 140, 248, 0.28);
  }
  .whatif-confirm-popover {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 50%;
    transform: translateX(-50%) translateY(4px);
    width: 312px;
    background: #0b0b10;
    border: 1px solid #262522;
    border-radius: 10px;
    padding: 11px 12px;
    box-shadow: 0 18px 38px rgba(0, 0, 0, 0.86);
    opacity: 0;
    pointer-events: none;
    transition:
      opacity 0.14s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.14s cubic-bezier(0.22, 1, 0.36, 1);
    z-index: 48;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .whatif-confirm-popover.visible {
    opacity: 1;
    pointer-events: auto;
    transform: translateX(-50%) translateY(0);
  }
  .whatif-confirm-popover[data-confirm-action="promote"] {
    border-color: rgba(16, 185, 129, 0.36);
  }
  .whatif-confirm-popover[data-confirm-action="discard"] {
    border-color: rgba(244, 63, 94, 0.36);
  }
  .whatif-confirm-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .whatif-confirm-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    border-radius: 5px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    font-family: var(--font-mono);
    font-size: 9.5px;
    font-weight: 600;
    letter-spacing: 0.2px;
  }
  .whatif-confirm-badge.promote {
    background: rgba(16, 185, 129, 0.12);
    border-color: rgba(16, 185, 129, 0.32);
    color: #34d399;
  }
  .whatif-confirm-badge.discard {
    background: rgba(244, 63, 94, 0.12);
    border-color: rgba(244, 63, 94, 0.32);
    color: #fb7185;
  }
  .whatif-confirm-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
    flex-shrink: 0;
  }
  .whatif-confirm-branch-tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1.5px 6px;
    border-radius: 4.5px;
    border: 1px solid rgba(129, 140, 248, 0.35);
    font-family: var(--font-mono);
    font-size: 9.5px;
    font-weight: 600;
    max-width: 148px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .whatif-confirm-title {
    font-size: var(--fs-xs);
    font-weight: 600;
    color: #faf9f5;
    line-height: 1.35;
  }
  .whatif-confirm-desc {
    font-size: var(--fs-2xs);
    color: var(--text-secondary);
    line-height: 1.45;
  }
  .whatif-confirm-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    margin-top: 2px;
  }
  .whatif-confirm-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 10px;
    border-radius: 5px;
    border: 1px solid #262522;
    background: #141413;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 10.5px;
    font-weight: 600;
    cursor: pointer;
    transition:
      background 0.14s ease,
      border-color 0.14s ease,
      color 0.14s ease;
  }
  .whatif-confirm-btn.cancel:hover {
    background: #1c1b19;
    border-color: #363430;
    color: #faf9f5;
  }
  .whatif-confirm-btn.promote {
    background: rgba(16, 185, 129, 0.16);
    border-color: rgba(16, 185, 129, 0.38);
    color: #34d399;
  }
  .whatif-confirm-btn.promote:hover {
    background: rgba(16, 185, 129, 0.25);
    border-color: rgba(52, 211, 153, 0.55);
    color: #ecfdf5;
  }
  .whatif-confirm-btn.discard {
    background: rgba(244, 63, 94, 0.16);
    border-color: rgba(244, 63, 94, 0.38);
    color: #fb7185;
  }
  .whatif-confirm-btn.discard:hover {
    background: rgba(244, 63, 94, 0.25);
    border-color: rgba(251, 113, 133, 0.55);
    color: #fff1f2;
  }

  /* ── Editorial Obsidian Dialogs & Modals (DESIGN.md) ── */
  .ks-sidebar-action-group {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .ks-sidebar-action-btn {
    display: inline-flex;
    align-items: center;
    gap: 4.5px;
    padding: 3px 8px;
    border-radius: 6px;
    background: #141413;
    border: 1px solid #262522;
    color: #a09d96;
    font-family: var(--font-sans);
    font-size: var(--fs-2xs);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  }
  .ks-sidebar-action-btn:hover:not(:disabled) {
    background: #1c1b19;
    border-color: #363430;
    color: #faf9f5;
  }
  .ks-sidebar-action-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .ks-sidebar-action-dot.source {
    background: #818cf8;
  }
  .ks-sidebar-action-dot.case {
    background: #38bdf8;
  }

  .ks-modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(3, 3, 5, 0.82);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 100;
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transition:
      opacity 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      visibility 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .ks-modal-backdrop.open {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
  }
  .ks-modal-card {
    width: min(460px, 92vw);
    background: #0b0b0e;
    border: 1px solid #1f1f27;
    border-radius: 14px;
    padding: 20px 22px;
    box-shadow:
      0 36px 84px rgba(0, 0, 0, 0.88),
      0 12px 32px rgba(0, 0, 0, 0.65),
      inset 0 1px 0 rgba(255, 255, 255, 0.05);
    display: flex;
    flex-direction: column;
    gap: 15px;
    transform: translateY(8px) scale(0.975);
    transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
  }
  .ks-modal-backdrop.open .ks-modal-card {
    transform: translateY(0) scale(1);
  }
  .ks-settings-card {
    width: min(860px, 92vw);
    height: min(640px, 88vh);
    max-height: 88vh;
    padding: 0;
    overflow: hidden;
    gap: 0;
    background: #0b0b0e;
    border-color: #1f1f27;
  }
  .ks-settings-card > .ks-modal-header {
    padding: 22px 28px 14px 28px;
    flex-shrink: 0;
  }
  .ks-modal-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
  }
  .ks-modal-title-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .ks-modal-title {
    font-family: var(--font-display);
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.2px;
    color: #f4f4f8;
    line-height: 1.35;
  }
  .ks-modal-subtitle {
    font-size: 12.5px;
    color: #9696a3;
    line-height: 1.5;
  }
  .ks-modal-close-btn {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    border: 1px solid transparent;
    background: transparent;
    color: #70707c;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    margin-top: -2px;
    margin-right: -4px;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }
  .ks-modal-close-btn:hover {
    background: #16161e;
    color: #f4f4f8;
  }
  .ks-settings-section {
    flex-direction: column;
    gap: 0;
  }
  .ks-settings-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 20px;
    padding: 13px 2px;
    border-radius: 0;
    background: transparent;
    border: none;
    border-bottom: 1px solid #1c1c23;
  }
  .ks-settings-row:first-child {
    padding-top: 4px;
  }
  .ks-settings-row:last-child {
    border-bottom: none;
    padding-bottom: 4px;
  }
  .ks-settings-label-col {
    display: flex;
    flex-direction: column;
    gap: 3.5px;
    min-width: 0;
  }
  .ks-settings-title {
    font-size: 13.5px;
    font-weight: 550;
    color: #f4f4f8;
  }
  .ks-settings-desc {
    font-size: 12px;
    color: #9696a3;
    line-height: 1.45;
  }
  .ks-settings-row select {
    appearance: none;
    -webkit-appearance: none;
    background-color: #060608;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%239696a3' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 10px center;
    background-size: 12px 12px;
    color: #f4f4f8;
    border: 1px solid #1e1e26;
    border-radius: 6px;
    padding: 6.5px 30px 6.5px 11px;
    font-size: 12.5px;
    font-family: var(--font-sans);
    outline: none;
    min-width: 210px;
    cursor: pointer;
    transition: border-color 0.16s cubic-bezier(0.22, 1, 0.36, 1), background-color 0.16s ease;
  }
  .ks-settings-row select:hover {
    border-color: #30303d;
    background-color: #0e0e13;
  }
  .ks-settings-row select:focus {
    border-color: #30303d;
  }
  .ks-form-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12px;
    font-weight: 500;
    color: #9696a3;
  }
  .ks-form-field-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .ks-path-preview-pill {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 400;
    color: #6c6a64;
    white-space: nowrap;
    transition: color 0.18s ease, opacity 0.18s ease;
  }
  .ks-form-field > input,
  .ks-form-field > select,
  .ks-form-field > textarea {
    background-color: #060608;
    color: #f4f4f8;
    border: 1px solid #1e1e26;
    border-radius: 8px;
    padding: 8.5px 11px;
    font-size: 13.5px;
    font-family: var(--font-sans);
    outline: none;
    transition:
      border-color 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      background-color 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .ks-form-field > select {
    appearance: none;
    -webkit-appearance: none;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='13' height='13' viewBox='0 0 24 24' fill='none' stroke='%239696a3' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 11px center;
    background-size: 13px 13px;
    padding-right: 34px;
    cursor: pointer;
  }
  .ks-form-field > select:hover {
    background-color: #0e0e13;
    border-color: #30303d;
  }
  .ks-form-field > input::placeholder,
  .ks-form-field > textarea::placeholder {
    color: #6c6a64;
  }
  .ks-form-field > textarea {
    resize: vertical;
    min-height: 76px;
    line-height: 1.6;
  }
  .ks-form-field > input:focus,
  .ks-form-field > select:focus,
  .ks-form-field > textarea:focus {
    background-color: #0c0c10;
    border-color: #30303d;
    box-shadow: 0 0 0 3px rgba(244, 244, 248, 0.06);
  }
  /* ── Custom Progressive-Enhanced Select Control & Floating Portal Menu ── */
  .ks-custom-select {
    position: relative;
    display: inline-flex;
    width: 100%;
    min-width: 0;
  }
  .ks-custom-select.ks-cs-inline {
    width: auto;
    max-width: 218px;
  }
  .ks-settings-row .ks-custom-select {
    width: auto;
    min-width: 218px;
    max-width: 268px;
    flex-shrink: 0;
  }
  .ks-custom-select > select {
    position: absolute !important;
    width: 1px !important;
    height: 1px !important;
    padding: 0 !important;
    margin: -1px !important;
    overflow: hidden !important;
    clip: rect(0, 0, 0, 0) !important;
    white-space: nowrap !important;
    border: 0 !important;
    opacity: 0 !important;
    pointer-events: none !important;
  }
  .ks-custom-select-btn {
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    background: #060608;
    color: #f4f4f8;
    border: 1px solid #1e1e26;
    border-radius: 8px;
    padding: 8.5px 11px;
    font-size: 13px;
    font-family: var(--font-sans);
    font-weight: 500;
    line-height: 1.35;
    text-align: left;
    cursor: pointer;
    outline: none;
    transition:
      background 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      border-color 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      color 0.16s ease;
  }
  .ks-custom-select.ks-cs-inline .ks-custom-select-btn {
    background: #0e0e13;
    color: var(--text-secondary);
    border: 1px solid var(--border-hairline);
    border-radius: 6px;
    padding: 4.5px 9px;
    font-size: var(--fs-xs);
    gap: 8px;
  }
  .topbar-left .ks-custom-select.ks-cs-inline .ks-custom-select-btn {
    background: transparent;
    border-color: transparent;
    box-shadow: none;
  }
  .ks-settings-row .ks-custom-select .ks-custom-select-btn {
    background: #060608;
    border: 1px solid #1e1e26;
    border-radius: 7px;
    padding: 7px 11px;
    font-size: 12.5px;
    gap: 10px;
  }
  .ks-custom-select-btn:hover {
    background: #0e0e13;
    border-color: #30303d;
    color: #f4f4f8;
  }
  .ks-custom-select.ks-cs-inline .ks-custom-select-btn:hover,
  .ks-settings-row .ks-custom-select .ks-custom-select-btn:hover {
    background: #14141b;
    border-color: #30303d;
    color: #f4f4f8;
  }
  .ks-custom-select.open .ks-custom-select-btn,
  .ks-custom-select-btn:focus-visible {
    background: #0e0e13;
    border-color: #30303d;
    color: #f4f4f8;
    box-shadow: 0 0 0 3px rgba(244, 244, 248, 0.06);
  }
  .topbar-left .ks-custom-select.ks-cs-inline .ks-custom-select-btn:hover,
  .topbar-left .ks-custom-select.ks-cs-inline.open .ks-custom-select-btn,
  .topbar-left .ks-custom-select.ks-cs-inline .ks-custom-select-btn:focus-visible {
    background: #1c1b19;
    border-color: transparent;
    color: var(--text-primary);
    box-shadow: none;
  }
  .ks-cs-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ks-cs-chevron {
    width: 13px;
    height: 13px;
    flex-shrink: 0;
    color: #70707c;
    margin-left: 2px;
    transition:
      transform 0.22s cubic-bezier(0.22, 1, 0.36, 1),
      color 0.16s ease;
  }
  .ks-custom-select-btn:hover .ks-cs-chevron {
    color: #9696a3;
  }
  .ks-custom-select.open .ks-cs-chevron {
    transform: rotate(180deg);
    color: #f4f4f8;
  }
  .ks-custom-select-portal {
    position: fixed;
    top: 0;
    left: 0;
    min-width: 180px;
    max-height: 280px;
    overflow-y: auto;
    background: #0d0d12;
    border: 1px solid #23232c;
    border-radius: 10px;
    padding: 5px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.14) transparent;
    box-shadow:
      0 20px 48px rgba(0, 0, 0, 0.85),
      0 4px 12px rgba(0, 0, 0, 0.55),
      inset 0 1px 0 rgba(255, 255, 255, 0.05);
    opacity: 0;
    visibility: hidden;
    transform: translateY(-5px) scale(0.985);
    pointer-events: none;
    transition:
      opacity 0.16s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      visibility 0.16s ease;
    z-index: 650;
  }
  .ks-custom-select-portal.open {
    opacity: 1;
    visibility: visible;
    transform: translateY(0) scale(1);
    pointer-events: auto;
  }
  .ks-cs-option {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    padding: 6.5px 8px;
    border-radius: 6px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--fs-xs);
    font-family: var(--font-sans);
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
    transition:
      background 0.16s cubic-bezier(0.22, 1, 0.36, 1),
      color 0.16s ease,
      border-color 0.16s ease;
  }
  .ks-cs-option:hover,
  .ks-cs-option.is-hovered {
    color: var(--text-primary);
  }
  .ks-custom-select-portal:not([data-has-hover-pill="true"]) .ks-cs-option:hover {
    background: #181820;
  }
  .ks-cs-option.selected {
    background: rgba(255, 255, 255, 0.055);
    color: #f4f4f8;
    border-color: rgba(255, 255, 255, 0.11);
    font-weight: 600;
  }
  .ks-cs-option-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ks-cs-option-check {
    width: 13px;
    height: 13px;
    flex-shrink: 0;
    color: #10b981;
    opacity: 0;
    transform: scale(0.8);
    transition:
      opacity 0.16s ease,
      transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .ks-cs-option.selected .ks-cs-option-check {
    opacity: 1;
    transform: scale(1);
  }
  .ks-input-affix-wrap {
    display: flex;
    align-items: center;
    background: #060608;
    border: 1px solid #1e1e26;
    border-radius: 8px;
    overflow: hidden;
    transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
  }
  .ks-input-affix-wrap:focus-within {
    background: #0c0c10;
    border-color: #30303d;
    box-shadow: 0 0 0 3px rgba(244, 244, 248, 0.06);
  }
  .ks-input-prefix,
  .ks-input-suffix {
    font-family: var(--font-mono);
    font-size: 12px;
    color: #70707c;
    padding: 0 10px;
    background: rgba(255, 255, 255, 0.02);
    align-self: stretch;
    display: inline-flex;
    align-items: center;
    user-select: none;
    white-space: nowrap;
    transition: color 0.18s ease, opacity 0.18s ease;
  }
  .ks-input-prefix {
    border-right: 1px solid #1c1c23;
  }
  .ks-input-suffix {
    border-left: 1px solid #1c1c23;
  }
  .ks-input-affix-wrap input {
    flex: 1;
    min-width: 0;
    border: none !important;
    background: transparent !important;
    box-shadow: none !important;
    font-family: var(--font-mono);
    font-size: 12.5px;
    padding: 8.5px 10px;
    color: #f4f4f8;
    outline: none;
  }
  .ks-input-affix-wrap input::placeholder {
    color: #6c6a64;
  }
  .ks-doc-kind-switch {
    position: relative;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px;
    padding: 3px;
    border-radius: 8px;
    background: #060608;
    border: 1px solid #1c1c23;
    isolation: isolate;
  }
  .ks-doc-kind-slider {
    position: absolute;
    top: 3px;
    bottom: 3px;
    left: 3px;
    width: calc(50% - 5px);
    border-radius: 6px;
    background: #14141a;
    border: 1px solid #282833;
    box-shadow:
      0 2px 8px rgba(0, 0, 0, 0.5),
      inset 0 1px 0 rgba(255, 255, 255, 0.05);
    pointer-events: none;
    z-index: 0;
    transform: translate3d(0, 0, 0);
    transition:
      transform 0.26s cubic-bezier(0.22, 1, 0.36, 1),
      border-color 0.22s ease,
      background 0.22s ease;
  }
  #create-doc-modal[data-doc-modal-kind="source"] .ks-doc-kind-slider {
    transform: translate3d(calc(100% + 4px), 0, 0);
  }
  .ks-doc-kind-tab {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding: 7px 12px;
    border-radius: 6px;
    border: 1px solid transparent;
    background: transparent;
    color: #9696a3;
    font-size: 12px;
    font-family: var(--font-sans);
    font-weight: 500;
    cursor: pointer;
    transition:
      color 0.22s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.16s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .ks-doc-kind-tab:hover {
    color: #d4d4df;
  }
  .ks-doc-kind-tab:active {
    transform: scale(0.985);
  }
  .ks-doc-kind-tab.active {
    color: #f4f4f8;
  }
  .ks-doc-kind-switch:not(:has(.ks-doc-kind-slider)) .ks-doc-kind-tab.active {
    background: #14141a;
    border-color: #282833;
  }
  .ks-doc-kind-tab .kind-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    opacity: 0.45;
    transition:
      opacity 0.22s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.22s cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 0.22s ease;
  }
  .ks-doc-kind-tab.active .kind-dot {
    opacity: 1;
    transform: scale(1.15);
  }
  .ks-doc-kind-tab[data-doc-kind-tab="case"] .kind-dot {
    background: #38bdf8;
  }
  .ks-doc-kind-tab[data-doc-kind-tab="case"].active .kind-dot {
    box-shadow: 0 0 8px rgba(56, 189, 248, 0.55);
  }
  .ks-doc-kind-tab[data-doc-kind-tab="source"] .kind-dot {
    background: #818cf8;
  }
  .ks-doc-kind-tab[data-doc-kind-tab="source"].active .kind-dot {
    box-shadow: 0 0 8px rgba(129, 140, 248, 0.55);
  }
  .ks-doc-source-collapse {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    margin-top: -14px;
    transform: translateY(-4px);
    pointer-events: none;
    transition:
      grid-template-rows 0.26s cubic-bezier(0.22, 1, 0.36, 1),
      opacity 0.22s cubic-bezier(0.22, 1, 0.36, 1),
      margin-top 0.26s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
  }
  #create-doc-modal[data-doc-modal-kind="source"] .ks-doc-source-collapse,
  .ks-doc-source-collapse.open {
    grid-template-rows: 1fr;
    opacity: 1;
    margin-top: 0;
    transform: translateY(0);
    pointer-events: auto;
  }
  .ks-doc-source-collapse-inner {
    overflow: hidden;
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-height: 0;
    padding: 1px 0;
  }
  .ks-modal-subtitle {
    transition: opacity 0.18s ease, transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  }
  #create-project-modal .ks-modal-card {
    width: min(700px, 94vw);
  }
  .ks-proj-theme-tabs {
    position: relative;
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    align-items: center;
    background: #060608;
    border: 1px solid #1e1e26;
    border-radius: 8px;
    padding: 3px;
    margin-bottom: 4px;
    isolation: isolate;
  }
  .ks-proj-theme-slider {
    position: absolute;
    top: 3px;
    bottom: 3px;
    left: 3px;
    width: calc((100% - 6px) / 4);
    border-radius: 6px;
    background: #15151d;
    border: 1px solid #2e2e3a;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.48);
    transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
    pointer-events: none;
    z-index: 0;
  }
  #create-project-modal[data-active-theme-tab="humanistic"] .ks-proj-theme-slider {
    transform: translate3d(100%, 0, 0);
  }
  #create-project-modal[data-active-theme-tab="strategy"] .ks-proj-theme-slider {
    transform: translate3d(200%, 0, 0);
  }
  #create-project-modal[data-active-theme-tab="creative"] .ks-proj-theme-slider {
    transform: translate3d(300%, 0, 0);
  }
  .ks-proj-theme-tab {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 6.5px 10px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: #9696a3;
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: color 0.16s ease;
  }
  .ks-proj-theme-tab:hover {
    color: #d4d4df;
  }
  .ks-proj-theme-tab.active {
    color: #faf9f5;
    font-weight: 600;
  }
  .ks-proj-theme-tab-icon {
    color: #71717a;
    flex-shrink: 0;
    transition: color 0.16s ease;
  }
  .ks-proj-theme-tab:hover .ks-proj-theme-tab-icon {
    color: #a1a1aa;
  }
  .ks-proj-theme-tab.active .ks-proj-theme-tab-icon {
    color: #10b981;
  }
  .ks-proj-mode-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .ks-proj-mode-card[hidden] {
    display: none !important;
  }
  .ks-proj-mode-card.is-full-span {
    grid-column: 1 / -1;
  }
  .ks-proj-mode-card {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
    padding: 10px 11px;
    border-radius: 8px;
    border: 1px solid #22222b;
    background: #0c0c10;
    color: #d4d4df;
    text-align: left;
    cursor: pointer;
    transition:
      background 0.16s ease,
      border-color 0.16s ease,
      box-shadow 0.16s ease,
      transform 0.14s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .ks-proj-mode-card:hover {
    background: #121218;
    border-color: #30303d;
  }
  .ks-proj-mode-card:active {
    transform: scale(0.99);
  }
  .ks-proj-mode-card.active {
    background: #15151d;
    border-color: #46443e;
    box-shadow:
      0 6px 18px rgba(0, 0, 0, 0.42),
      inset 0 1px 0 rgba(255, 255, 255, 0.05);
  }
  .ks-proj-mode-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-width: 0;
  }
  .ks-proj-mode-title-wrap {
    display: inline-flex;
    align-items: center;
    gap: 6.5px;
    min-width: 0;
  }
  .ks-proj-mode-card .ks-proj-mode-icon {
    color: #71717a;
    flex-shrink: 0;
    transition: color 0.16s ease;
  }
  .ks-proj-mode-card:hover .ks-proj-mode-icon {
    color: #a1a1aa;
  }
  .ks-proj-mode-card.active .ks-proj-mode-icon {
    color: #10b981;
  }
  .ks-proj-mode-title {
    font-size: 12.5px;
    font-weight: 600;
    color: #f4f4f8;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ks-proj-mode-entity-pill {
    font-family: var(--font-mono);
    font-size: 10.5px;
    color: #38bdf8;
    background: rgba(56, 189, 248, 0.08);
    border: 1px solid rgba(56, 189, 248, 0.22);
    border-radius: 4px;
    padding: 1px 5.5px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .ks-proj-mode-card-desc {
    font-size: 11.5px;
    line-height: 1.45;
    color: #9696a3;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .ks-mode-chain-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 3px;
    margin-top: 2px;
    padding-top: 6px;
    border-top: 1px solid rgba(255, 255, 255, 0.05);
  }
  .ks-mode-tag-pill {
    display: inline-flex;
    align-items: center;
    gap: 3.5px;
    padding: 1px 5px;
    border-radius: 4px;
    border: 1px solid #262522;
    background: #141413;
    font-family: var(--font-mono);
    font-size: 10.5px;
    color: #d4d2ca;
    line-height: 1.35;
  }
  .ks-mode-tag-pill::before {
    content: "";
    width: 4.5px;
    height: 4.5px;
    border-radius: 50%;
    background: #a09d96;
    flex-shrink: 0;
  }
  .ks-mode-tag-pill.l1::before {
    background: #38bdf8;
  }
  .ks-mode-tag-pill.l2::before {
    background: #f59e0b;
  }
  .ks-mode-tag-pill.l3::before {
    background: #a78bfa;
  }
  .ks-mode-tag-pill.l4::before {
    background: #10b981;
  }
  .ks-mode-tag-pill.l5::before {
    background: #eab308;
  }
  .ks-mode-chain-arrow {
    font-family: var(--font-mono);
    font-size: 10px;
    color: #52525b;
    user-select: none;
  }
  .ks-import-md-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 10px;
    border-radius: 8px;
    border: 1px dashed #2e2e3a;
    background: #0c0c10;
    transition: border-color 0.16s ease, background 0.16s ease;
  }
  .ks-import-md-bar.has-files,
  .ks-import-md-bar.drag-over {
    border-style: solid;
    border-color: rgba(16, 185, 129, 0.45);
    background: rgba(16, 185, 129, 0.05);
  }
  .ks-import-md-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4.5px 9px;
    font-size: 11.5px;
    font-weight: 500;
    border-radius: 6px;
    border: 1px solid #2b2b36;
    background: #16161e;
    color: #f4f4f8;
    flex-shrink: 0;
  }
  .ks-import-md-btn:hover {
    background: #1f1f2a;
    border-color: #3d3d4d;
  }
  .ks-import-md-status {
    flex: 1;
    min-width: 0;
    font-size: 11.5px;
    color: #9696a3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ks-import-md-bar.has-files .ks-import-md-status {
    color: #a7f3d0;
    font-family: var(--font-mono);
  }
  .ks-import-md-clear-btn {
    padding: 3px 7px;
    font-size: 11px;
    color: #a1a1aa;
    flex-shrink: 0;
  }
  .ks-top-export-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 8.5px;
    font-size: var(--fs-xs);
    font-weight: 500;
  }
  .ks-export-summary-strip {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: #d4d2ca;
    background: #0c0c10;
    border: 1px solid #22222b;
    border-radius: 7px;
    padding: 8px 11px;
  }
  .ks-export-scope-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .ks-import-file-list,
  .ks-ai-convert-target-list,
  .ks-export-file-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 128px;
    overflow-y: auto;
    padding: 6px 8px;
    border-radius: 7px;
    border: 1px solid #22222b;
    background: #09090d;
    font-family: var(--font-mono);
    font-size: 11px;
    color: #d4d2ca;
  }
  .ks-import-file-row,
  .ks-export-file-row,
  .ks-ai-convert-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 3px 6px;
    border-radius: 5px;
    background: #121218;
    border: 1px solid #1e1e26;
  }
  .ks-file-badge {
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 4px;
    border: 1px solid #2e2e3a;
    background: #181820;
    color: #a1a1aa;
    white-space: nowrap;
  }
  .ks-file-badge.is-source {
    color: #818cf8;
    border-color: rgba(129, 140, 248, 0.28);
    background: rgba(129, 140, 248, 0.08);
  }
  .ks-file-badge.is-case {
    color: #38bdf8;
    border-color: rgba(56, 189, 248, 0.28);
    background: rgba(56, 189, 248, 0.08);
  }
  .ks-file-badge.is-asset {
    color: #a78bfa;
    border-color: rgba(167, 139, 250, 0.28);
    background: rgba(167, 139, 250, 0.08);
  }
  .ks-file-badge.is-conflict {
    color: #f59e0b;
    border-color: rgba(245, 158, 11, 0.32);
    background: rgba(245, 158, 11, 0.1);
  }
  .ks-ai-convert-warning {
    padding: 8px 11px;
    border-radius: 7px;
    border: 1px solid rgba(245, 158, 11, 0.32);
    background: rgba(245, 158, 11, 0.08);
    color: #fde68a;
    font-size: 11.5px;
    line-height: 1.45;
  }
  .ks-export-options-bar {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 10px;
    border-radius: 7px;
    border: 1px solid #22222b;
    background: #0c0c10;
  }
  .ks-export-opt-pill {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 11.5px;
    color: #d4d4df;
    cursor: pointer;
    user-select: none;
  }
  .ks-export-opt-pill input[type="checkbox"] {
    accent-color: #10b981;
    cursor: pointer;
  }
  .ks-ai-convert-btn {
    background: #141413;
    border: 1px solid #262522;
    color: #a09d96;
  }
  .ks-ai-convert-btn:hover:not(:disabled),
  .ks-ai-convert-btn[data-confirm-active="true"]:not(:disabled) {
    background: #1c1b19;
    border-color: #363430;
    color: #faf9f5;
  }
  .ks-ai-convert-btn:disabled,
  .ks-ai-convert-btn[data-byok-ready="false"] {
    opacity: 0.42;
    cursor: not-allowed;
    background: #111110;
    border-color: #1e1d1a;
    color: #6c6a64;
  }
  .ai-convert-confirm-popover {
    position: fixed;
    top: 84px;
    left: 48px;
    width: 316px;
    background: #1c1b19;
    border: 1px solid #363430;
    border-radius: 10px;
    padding: 11px 12px;
    box-shadow: 0 18px 38px rgba(0, 0, 0, 0.86);
    opacity: 0;
    pointer-events: none;
    transform: translateY(-4px);
    transition:
      opacity 0.14s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.14s cubic-bezier(0.22, 1, 0.36, 1);
    z-index: 660;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .ai-convert-confirm-popover.visible {
    opacity: 1;
    pointer-events: auto;
    transform: translateY(0);
  }
  .ai-convert-confirm-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .ai-convert-confirm-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    border-radius: 4px;
    background: #141413;
    border: 1px solid #262522;
    color: #d4d2ca;
    font-family: var(--font-mono);
    font-size: 9.5px;
    font-weight: 600;
  }
  .ai-convert-confirm-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #38bdf8;
    flex-shrink: 0;
  }
  .ai-convert-confirm-title {
    font-size: var(--fs-xs);
    font-weight: 600;
    color: #faf9f5;
    line-height: 1.35;
  }
  .ai-convert-confirm-desc {
    font-size: 11px;
    color: #a09d96;
    line-height: 1.45;
  }
  .ai-convert-confirm-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    margin-top: 2px;
  }
  .ks-modal-footer {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 8px;
    margin-top: 4px;
    padding-top: 14px;
    border-top: 1px solid #1c1c23;
  }
  .ks-modal-cancel-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 7px 13px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: #9696a3;
    font-size: 12px;
    font-family: var(--font-sans);
    font-weight: 500;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease;
  }
  .ks-modal-cancel-btn:hover {
    background: #16161e;
    color: #f4f4f8;
  }
  .ks-modal-submit-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 7px 15px;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.15);
    background: #faf9f5;
    color: #141413;
    font-size: 12px;
    font-family: var(--font-sans);
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.32);
    transition: background 0.14s ease, transform 0.12s ease, box-shadow 0.14s ease;
  }
  .ks-modal-submit-btn:hover {
    background: #e8e0d2;
    color: #141413;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.42);
  }
  .ks-modal-submit-btn:active {
    background: #e8e0d2;
    transform: scale(0.985);
  }

  /* Micro-Animated Restrained Luxury Toast Notifications */
  .ks-toast-container {
    position: fixed;
    bottom: 18px;
    right: 18px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    z-index: 120;
    pointer-events: none;
  }
  .ks-toast-item {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: #141413;
    border: 1px solid #262522;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.72);
    border-radius: 6px;
    padding: 7px 12px;
    font-size: var(--fs-xs);
    color: var(--text-primary);
    white-space: nowrap;
    opacity: 0;
    transform: translateY(8px) scale(0.97);
    transition: opacity 0.2s ease, transform 0.2s var(--ease-spring);
  }
  .ks-toast-item.visible {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
  .ks-toast-badge {
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 500;
    padding: 1px 6px;
    border-radius: 4px;
    background: #0d0d0c;
    border: 1px solid #262522;
    color: #faf9f5;
    white-space: nowrap;
    flex-shrink: 0;
  }

  /* ── Plugin-First Architecture Slots & Settings Manager (Editorial Obsidian) ── */
  .ks-plugin-status-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #38bdf8;
    display: inline-block;
    flex-shrink: 0;
  }
  .ks-plugin-status-dot[data-level="critical"],
  .ks-plugin-status-dot[data-tone="falsified"],
  .ks-plugin-status-dot[data-tone="critical"],
  .ks-plugin-status-dot.error {
    background: #f43f5e;
  }
  .ks-plugin-status-dot[data-level="warning"],
  .ks-plugin-status-dot[data-tone="stale"],
  .ks-plugin-status-dot[data-tone="warning"],
  .ks-plugin-status-dot.standby {
    background: #f59e0b;
  }
  .ks-plugin-status-dot[data-tone="unverified"],
  .ks-plugin-status-dot[data-tone="info"] {
    background: #38bdf8;
  }
  .ks-plugin-status-dot[data-tone="hubs"] {
    background: #a855f7;
  }
  .ks-plugin-status-dot[data-level="healthy"],
  .ks-plugin-status-dot[data-tone="all"],
  .ks-plugin-status-dot.active {
    background: #10b981;
  }
  .ks-plugin-status-dot.disabled {
    background: #57534e;
  }
  .ks-plugin-sidebar-search-wrap {
    padding: 0 2px 6px 2px;
    flex-shrink: 0;
  }
  .ks-plugin-sidebar-search {
    width: 100%;
    height: 28px;
    font-size: var(--fs-xs);
    padding: 4px 9px;
    border-radius: 6px;
    background: var(--bg-input);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
    transition: border-color 0.14s ease, box-shadow 0.14s ease;
  }
  .ks-plugin-sidebar-search:focus {
    outline: none;
    border-color: var(--border-focus);
  }
  .ks-plugin-sidebar-body {
    flex: 1 1 0;
    min-height: 0;
    overflow-y: auto;
    padding: 2px 2px 10px 2px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .ks-plugin-tree-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ks-plugin-list-items {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ks-plugin-list-card {
    text-align: left;
  }
  .ks-plugin-item-title-wrap {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
  }
  .ks-plugin-item-title-wrap .entity-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .entity-chip-count[data-tone="falsified"] {
    color: #fda4af;
    background: rgba(244, 63, 94, 0.14);
    border-color: rgba(244, 63, 94, 0.34);
  }
  .entity-chip-count[data-tone="stale"] {
    color: #fcd34d;
    background: rgba(245, 158, 11, 0.14);
    border-color: rgba(245, 158, 11, 0.34);
  }
  .entity-chip-count[data-tone="info"] {
    color: #7dd3fc;
    background: rgba(56, 189, 248, 0.12);
    border-color: rgba(56, 189, 248, 0.28);
  }
  .ks-plugin-empty-state {
    padding: 20px 14px;
    font-size: var(--fs-xs);
    color: var(--text-muted);
    text-align: center;
    border: 1px dashed var(--border-subtle);
    border-radius: 6px;
    background: rgba(20, 20, 19, 0.45);
  }
  .aeon-dock-tab-btn .ks-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .aeon-dock-tab-btn .ks-icon svg {
    width: 13px;
    height: 13px;
  }
  .aeon-dock-tab-btn.ks-plugin-dock-tab.active .ks-svg-icon,
  .aeon-dock-tab-btn.ks-plugin-dock-tab.active .ks-icon {
    color: #F59E0B;
  }
  .aeon-dock-tab-badge {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 600;
    padding: 0 5px;
    height: 15px;
    line-height: 15px;
    border-radius: 4px;
    background: #1B1215;
    border: 1px solid rgba(244, 63, 94, 0.34);
    color: #FDA4AF;
  }
  .aeon-dock-tab-badge[hidden] {
    display: none !important;
  }
  .ks-plugin-dock-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 22px;
    padding: 0 8px;
    border-radius: 5px;
    background: #0E0E14;
    border: 1px solid rgba(255, 255, 255, 0.046);
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .ks-plugin-dock-pill .tl-led {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #10B981;
    flex-shrink: 0;
  }
  .ks-plugin-dock-pill[data-tone="falsified"],
  .ks-plugin-dock-pill[data-tone="danger"] {
    color: #FDA4AF;
    border-color: rgba(244, 63, 94, 0.36);
    background: #1C1014;
  }
  .ks-plugin-dock-pill[data-tone="falsified"] .tl-led,
  .ks-plugin-dock-pill[data-tone="danger"] .tl-led {
    background: #F43F5E;
  }
  .ks-plugin-dock-pill[data-tone="stale"],
  .ks-plugin-dock-pill[data-tone="warning"] {
    color: #FCD34D;
    border-color: rgba(245, 158, 11, 0.36);
    background: #1D170C;
  }
  .ks-plugin-dock-pill[data-tone="stale"] .tl-led,
  .ks-plugin-dock-pill[data-tone="warning"] .tl-led {
    background: #F59E0B;
  }
  .ks-plugin-dock-pill[data-tone="info"] {
    color: #7DD3FC;
    border-color: rgba(56, 189, 248, 0.36);
    background: #0E1922;
  }
  .ks-plugin-dock-pill[data-tone="info"] .tl-led {
    background: #38BDF8;
  }
  .ks-plugin-dock-pill[data-tone="active"] {
    color: #6EE7B7;
    border-color: rgba(16, 185, 129, 0.32);
    background: #0E1A16;
  }
  .ks-plugin-dock-pill[data-tone="active"] .tl-led {
    background: #10B981;
  }
  .ks-plugin-dock-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    height: 52px;
    padding: 0 4px;
    min-width: 0;
  }
  .ks-plugin-dock-filter-group {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .ks-plugin-dock-filter-group .ks-btn,
  .ks-risk-filter-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 9px;
    font-size: 11px;
    border: 1px solid #262522;
    background: #141413;
    color: var(--text-secondary);
    border-radius: 6px;
    white-space: nowrap;
    transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
  }
  .ks-risk-filter-btn .ks-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    opacity: 0.85;
  }
  .ks-risk-filter-btn .ks-icon svg {
    width: 12.5px;
    height: 12.5px;
  }
  .ks-plugin-dock-filter-group .ks-btn:hover,
  .ks-risk-filter-btn:hover {
    border-color: #3d3b36;
    background: #1c1b19;
    color: var(--text-primary);
  }
  .ks-plugin-dock-filter-group .ks-btn.active,
  .ks-risk-filter-btn.active {
    border-color: #4b4842;
    background: #22211e;
    color: #faf9f5;
  }
  .ks-risk-filter-btn.active[data-tone="critical"],
  .ks-risk-filter-btn.active[data-tone="falsified"] {
    border-color: rgba(244, 63, 94, 0.48);
    background: #231116;
    color: #fecdd3;
  }
  .ks-risk-filter-btn.active[data-tone="warning"],
  .ks-risk-filter-btn.active[data-tone="stale"] {
    border-color: rgba(245, 158, 11, 0.48);
    background: #241b0c;
    color: #fde68a;
  }
  .ks-risk-filter-btn.active[data-tone="info"],
  .ks-risk-filter-btn.active[data-tone="unverified"] {
    border-color: rgba(56, 189, 248, 0.45);
    background: #0f1e29;
    color: #bae6fd;
  }
  .ks-risk-filter-btn.active[data-tone="hubs"] {
    border-color: rgba(168, 85, 247, 0.48);
    background: #1c1228;
    color: #e9d5ff;
  }
  .ks-risk-filter-count {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 600;
    padding: 1px 5px;
    border-radius: 999px;
    background: #0d0d0c;
    border: 1px solid rgba(255, 255, 255, 0.08);
    color: var(--text-muted);
    line-height: 1.25;
  }
  .ks-risk-filter-btn.active .ks-risk-filter-count {
    color: #faf9f5;
    border-color: rgba(255, 255, 255, 0.18);
  }
  .ks-risk-dock-well {
    flex: 1 1 0;
    min-width: 140px;
    height: 36px;
    display: flex;
    align-items: center;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid #23221f;
    background: #0d0d0c;
    overflow: hidden;
  }
  .ks-risk-dock-track {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .ks-risk-dock-track::-webkit-scrollbar {
    display: none;
  }
  .ks-risk-dock-node-card {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 8px;
    border-radius: 5px;
    border: 1px solid #262522;
    background: #161614;
    color: var(--text-primary);
    cursor: pointer;
    flex-shrink: 0;
    max-width: 240px;
    transition: border-color 0.14s ease, background 0.14s ease;
  }
  .ks-risk-dock-node-card:hover {
    background: #201f1c;
    border-color: #3d3b36;
  }
  .ks-risk-dock-node-card.active {
    background: #24221f;
    border-color: #57534e;
  }
  .ks-risk-dock-node-id {
    font-family: var(--font-mono);
    font-size: 10.5px;
    font-weight: 600;
    color: #faf9f5;
    flex-shrink: 0;
  }
  .ks-risk-dock-node-reason {
    font-size: 10.5px;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 112px;
  }
  .ks-risk-dock-node-score {
    font-family: var(--font-mono);
    font-size: 9.5px;
    font-weight: 600;
    padding: 1px 4px;
    border-radius: 3px;
    background: #0d0d0c;
    border: 1px solid #262522;
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .ks-risk-dock-empty {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ks-plugin-drawer-wrap {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px 16px 24px 16px;
    overflow-y: auto;
    height: 100%;
  }
  .ks-plugin-kpi-row {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
  .ks-plugin-kpi-box {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 3px;
    padding: 9px 11px;
    background: #141413;
    border: 1px solid #262522;
    border-radius: 6px;
    cursor: pointer;
    text-align: left;
    transition: border-color 0.14s ease, background 0.14s ease;
  }
  .ks-plugin-kpi-box:hover {
    background: #1b1a18;
    border-color: #3d3b36;
  }
  .ks-plugin-kpi-box.active {
    background: #201f1c;
    border-color: #57534e;
  }
  .ks-plugin-kpi-label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-2xs);
    color: var(--text-muted);
  }
  .ks-plugin-kpi-label .ks-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary);
  }
  .ks-plugin-kpi-label .ks-icon[data-tone="danger"] {
    color: #f43f5e;
  }
  .ks-plugin-kpi-label .ks-icon[data-tone="warning"] {
    color: #f59e0b;
  }
  .ks-plugin-kpi-label .ks-icon svg {
    width: 12.5px;
    height: 12.5px;
  }
  .ks-plugin-kpi-val {
    font-family: var(--font-mono);
    font-size: 16px;
    font-weight: 600;
    color: var(--text-primary);
  }
  .ks-plugin-kpi-val[data-tone="danger"] {
    color: #f43f5e;
  }
  .ks-plugin-kpi-val[data-tone="warning"] {
    color: #f59e0b;
  }
  .ks-plugin-section-head-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 2px;
  }
  .ks-plugin-section-title {
    font-size: var(--fs-xs);
    font-weight: 600;
    color: var(--text-secondary);
  }
  .ks-plugin-section-hint {
    font-size: 10.5px;
    color: var(--text-muted);
  }
  .ks-plugin-audit-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    background: #141413;
    border: 1px solid #262522;
    border-radius: 6px;
  }
  .ks-plugin-audit-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .ks-plugin-audit-node-id {
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    font-weight: 600;
    color: #faf9f5;
  }
  .ks-plugin-audit-score {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    padding: 2px 7px;
    border-radius: 4px;
    border: 1px solid #262522;
    background: #0d0d0c;
    color: #faf9f5;
  }
  .ks-plugin-audit-content {
    font-size: var(--fs-xs);
    color: var(--text-primary);
    line-height: 1.55;
    padding: 7px 9px;
    border-radius: 5px;
    background: #0d0d0c;
    border: 1px solid #22211e;
  }
  .ks-plugin-audit-reasons {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .ks-plugin-reason-row {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-xs);
    color: var(--text-secondary);
  }
  .ks-plugin-audit-metrics {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    color: var(--text-muted);
  }
  .ks-plugin-metric-pill {
    padding: 2px 6px;
    border-radius: 4px;
    background: #0d0d0c;
    border: 1px solid #242320;
    color: var(--text-secondary);
  }
  .ks-plugin-downstream-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
  }
  .ks-plugin-downstream-label {
    font-size: 10.5px;
    color: var(--text-muted);
  }
  .ks-plugin-downstream-chip {
    font-family: var(--font-mono);
    font-size: 10.5px;
    padding: 1.5px 6px;
    border-radius: 4px;
    border: 1px solid #2a2925;
    background: #141413;
    color: #e4e4e7;
    cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease;
  }
  .ks-plugin-downstream-chip:hover {
    background: #22211e;
    border-color: #4b4842;
    color: #faf9f5;
  }
  .ks-plugin-audit-cta-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 2px;
  }
  .ks-plugin-audit-cta-row .ks-btn {
    border: 1px solid #2c2b27;
    background: #1a1917;
  }
  .ks-plugin-audit-cta-row .ks-btn:hover {
    border-color: #44423c;
    background: #242320;
  }
  .ks-plugin-audit-empty {
    padding: 14px;
    border: 1px solid #262522;
    border-radius: 6px;
    background: #141413;
    font-size: var(--fs-xs);
    color: var(--text-muted);
  }
  .ks-plugin-ranking-list {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .ks-plugin-rank-item {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 10px 12px;
    background: #141413;
    border: 1px solid #262522;
    border-radius: 6px;
    cursor: pointer;
    transition: border-color 0.15s ease, background 0.15s ease;
  }
  .ks-plugin-rank-item:hover {
    background: #1a1917;
    border-color: #3d3b36;
  }
  .ks-plugin-rank-item.selected {
    border-color: #4b4842;
  }
  .ks-plugin-rank-item.expanded {
    background: #181715;
    border-color: #524e46;
  }
  .ks-plugin-rank-item.expanded[data-level="critical"] {
    border-color: rgba(244, 63, 94, 0.45);
  }
  .ks-plugin-rank-item.expanded[data-level="warning"] {
    border-color: rgba(245, 158, 11, 0.45);
  }
  .ks-plugin-rank-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .ks-plugin-rank-id {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    font-weight: 600;
    color: #faf9f5;
    min-width: 0;
  }
  .ks-plugin-rank-layer-tag {
    font-family: var(--font-mono);
    font-size: 9.5px;
    font-weight: 500;
    padding: 1px 5px;
    border-radius: 3px;
    background: #0d0d0c;
    border: 1px solid #262522;
    color: var(--text-muted);
    text-transform: uppercase;
  }
  .ks-plugin-rank-right {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .ks-plugin-rank-badge {
    font-family: var(--font-mono);
    font-size: 10px;
    padding: 1.5px 6px;
    border-radius: 4px;
    border: 1px solid #262522;
    background: #0d0d0c;
    color: var(--text-secondary);
  }
  .ks-plugin-rank-badge[data-level="critical"] {
    color: #fda4af;
    border-color: rgba(244, 63, 94, 0.35);
    background: rgba(244, 63, 94, 0.12);
  }
  .ks-plugin-rank-badge[data-level="warning"] {
    color: #fcd34d;
    border-color: rgba(245, 158, 11, 0.35);
    background: rgba(245, 158, 11, 0.12);
  }
  .ks-plugin-rank-chevron {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    color: var(--text-muted);
    transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), color 0.14s ease;
  }
  .ks-plugin-rank-chevron svg {
    width: 12px;
    height: 12px;
  }
  .ks-plugin-rank-item.expanded .ks-plugin-rank-chevron {
    transform: rotate(90deg);
    color: #faf9f5;
  }
  .ks-plugin-rank-desc {
    font-size: var(--fs-xs);
    color: var(--text-primary);
    line-height: 1.45;
  }
  .ks-plugin-rank-reason {
    font-size: var(--fs-2xs);
    color: var(--text-muted);
    transition: opacity 0.16s ease;
  }
  .ks-plugin-rank-item.expanded .ks-plugin-rank-reason {
    display: none;
  }
  .ks-plugin-rank-detail-collapse {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    margin-top: 0;
    pointer-events: none;
    transition:
      grid-template-rows 0.24s cubic-bezier(0.22, 1, 0.36, 1),
      opacity 0.18s ease,
      margin-top 0.24s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .ks-plugin-rank-item.expanded .ks-plugin-rank-detail-collapse {
    grid-template-rows: 1fr;
    opacity: 1;
    margin-top: 6px;
    pointer-events: auto;
  }
  .ks-plugin-rank-detail-inner {
    min-height: 0;
    overflow: hidden;
  }
  .ks-plugin-rank-detail {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: 9px;
    border-top: 1px solid #262522;
    cursor: default;
  }
  .ks-plugins-master-strip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 12px 14px;
    border: 1px solid #262522;
    border-radius: 8px;
    background: #141413;
    margin-bottom: 12px;
  }
  .ks-plugins-master-info {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .ks-plugins-master-title {
    font-size: 13px;
    font-weight: 600;
    color: #faf9f5;
  }
  .ks-plugins-master-desc {
    font-size: 12px;
    color: #a8a49c;
  }
  .ks-plugins-master-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .ks-plugins-url-loader-bar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
    border: 1px solid #262522;
    border-radius: 8px;
    background: #141413;
    margin-bottom: 14px;
    transition: opacity 0.16s ease;
  }
  .ks-plugins-url-loader-bar[data-third-party-ready="false"] {
    opacity: 0.48;
  }
  .ks-plugins-url-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .ks-plugins-url-row input {
    flex: 1 1 auto;
    background: #0d0d0c;
    border: 1px solid #262522;
    border-radius: 6px;
    padding: 7px 10px;
    color: #faf9f5;
    font-family: var(--font-mono);
    font-size: 12px;
  }
  .ks-plugins-preset-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .ks-plugins-preset-label {
    font-size: 11px;
    color: #78756e;
  }
  .ks-plugin-preset-url-btn {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 2px 8px;
    border: 1px solid #262522;
    background: #0d0d0c;
  }
  .ks-plugins-registry-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .ks-plugin-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 11px 14px;
    border: 1px solid #262522;
    border-radius: 8px;
    background: #141413;
  }
  .ks-plugin-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .ks-plugin-card-title-row {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .ks-plugin-card-name {
    font-size: 13px;
    font-weight: 600;
    color: #faf9f5;
  }
  .ks-plugin-card-id {
    font-family: var(--font-mono);
    font-size: 11px;
    color: #78756e;
  }
  .ks-plugin-tier-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--font-mono);
    font-size: 10.5px;
    padding: 1.5px 6px;
    border-radius: 4px;
    border: 1px solid #262522;
    background: #0d0d0c;
    color: #a8a49c;
  }
  .ks-plugin-card-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .ks-plugin-card-desc {
    font-size: 12px;
    color: #a8a49c;
    line-height: 1.45;
  }
  .ks-plugin-card-slots {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
    margin-top: 2px;
  }
  .ks-plugin-slot-pill {
    font-family: var(--font-mono);
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 4px;
    border: 1px solid #262522;
    background: #0d0d0c;
    color: #78756e;
  }
  .ks-plugin-card-error {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 5px 8px;
    border-radius: 5px;
    border: 1px solid rgba(244, 63, 94, 0.38);
    background: rgba(244, 63, 94, 0.08);
    color: #fda4af;
  }
  .ks-plugin-card-standby {
    font-size: 11px;
    padding: 5px 8px;
    border-radius: 5px;
    border: 1px solid rgba(245, 158, 11, 0.34);
    background: rgba(245, 158, 11, 0.08);
    color: #fcd34d;
  }

  /* ── Built-in Headless MCP System Tray & Lightweight Background Mode (`headless_mcp`) ── */
  .ks-system-tray-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
  }
  .ks-system-tray-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8.5px;
    border: 1px solid #262522;
    border-radius: 6px;
    background: #141413;
    color: var(--text-primary);
    font-size: var(--fs-xs);
    cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease;
  }
  .ks-system-tray-btn:hover,
  .ks-system-tray-btn.active {
    background: #1c1b19;
    border-color: #3d3b36;
  }
  .ks-system-tray-btn.is-lightweight {
    background: rgba(16, 185, 129, 0.11);
    border-color: rgba(16, 185, 129, 0.36);
    color: #ecfdf5;
  }
  .ks-tray-status-dot {
    display: inline-block;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #10b981;
    flex-shrink: 0;
  }
  .ks-system-tray-btn.is-lightweight .ks-tray-status-dot {
    background: #34d399;
    box-shadow: 0 0 8px rgba(16, 185, 129, 0.72);
  }
  .ks-tray-call-pill {
    font-family: var(--font-mono);
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 4px;
    border: 1px solid #262522;
    background: #0d0d0c;
    color: var(--text-secondary);
  }
  .ks-tray-call-pill[hidden] {
    display: none !important;
  }
  .ks-tray-status-block {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .ks-tray-status-block[hidden] {
    display: none !important;
  }
  .ks-system-tray-popover {
    position: fixed;
    top: 48px;
    right: 12px;
    width: 344px;
    padding: 12px;
    border: 1px solid #262522;
    border-radius: 10px;
    background: #141413;
    box-shadow: 0 22px 54px rgba(0, 0, 0, 0.86);
    display: flex;
    flex-direction: column;
    gap: 10px;
    opacity: 0;
    visibility: hidden;
    transform: translateY(-4px) scale(0.985);
    pointer-events: none;
    transition:
      opacity 0.16s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      visibility 0.16s ease;
    z-index: 620;
  }
  .ks-system-tray-popover.open {
    opacity: 1;
    visibility: visible;
    transform: translateY(0) scale(1);
    pointer-events: auto;
  }
  .ks-tray-pop-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }
  .ks-tray-pop-title-col {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .ks-tray-pop-title {
    font-size: 12.5px;
    font-weight: 600;
    color: #faf9f5;
  }
  .ks-tray-pop-sub {
    font-family: var(--font-mono);
    font-size: 10.5px;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ks-tray-daemon-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--font-mono);
    font-size: 10.5px;
    padding: 2px 7px;
    border-radius: 5px;
    border: 1px solid rgba(16, 185, 129, 0.34);
    background: rgba(16, 185, 129, 0.1);
    color: #a7f3d0;
    flex-shrink: 0;
  }
  .ks-tray-primary-mode-btn {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 3px;
    width: 100%;
    padding: 9px 11px;
    border: 1px solid #2d2b27;
    border-radius: 7px;
    background: #1c1b19;
    color: #faf9f5;
    text-align: left;
    cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease;
  }
  .ks-tray-primary-mode-btn:hover {
    background: #242320;
    border-color: #46433d;
  }
  .ks-tray-primary-mode-btn.is-lightweight {
    border-color: rgba(16, 185, 129, 0.42);
    background: rgba(16, 185, 129, 0.12);
  }
  .ks-tray-mode-btn-top {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
    color: #faf9f5;
  }
  .ks-tray-mode-btn-sub {
    font-size: 11px;
    color: var(--text-muted);
    line-height: 1.38;
  }
  .ks-tray-section {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .ks-tray-section-label {
    font-size: 11px;
    color: var(--text-muted);
  }
  .ks-tray-metrics-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
  }
  .ks-tray-metric-cell {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 7px;
    border: 1px solid #262522;
    border-radius: 6px;
    background: #0f0f0e;
  }
  .ks-tray-metric-val {
    font-family: var(--font-mono);
    font-size: 13px;
    font-weight: 600;
    color: #10b981;
  }
  .ks-tray-metric-val.is-amber {
    color: #f59e0b;
  }
  .ks-tray-metric-val.is-rose {
    color: #f43f5e;
  }
  .ks-tray-metric-val.is-indigo {
    color: #818cf8;
  }
  .ks-tray-metric-key {
    font-size: 10px;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ks-tray-last-call {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 5px 8px;
    border: 1px solid #262522;
    border-radius: 5px;
    background: #0f0f0e;
    font-size: 11px;
    color: var(--text-secondary);
  }
  .ks-tray-last-call code {
    font-family: var(--font-mono);
    font-size: 10.5px;
    color: #faf9f5;
  }
  .ks-tray-actions-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 6px;
  }
  .ks-tray-actions-grid .ks-btn {
    justify-content: center;
    border: 1px solid #262522;
    background: #1c1b19;
    padding: 5.5px 8px;
    font-size: 11px;
  }
  .ks-lightweight-mcp-hud {
    position: absolute;
    inset: 0;
    z-index: 85;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 28px;
    background: #0c0c0b;
  }
  .ks-lightweight-mcp-hud[hidden] {
    display: none !important;
  }
  .ks-lw-card {
    max-width: 620px;
    width: 100%;
    padding: 24px 26px;
    border: 1px solid #262522;
    border-radius: 12px;
    background: #141413;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.82);
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .ks-lw-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .ks-lw-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 9px;
    border-radius: 5px;
    border: 1px solid rgba(16, 185, 129, 0.36);
    background: rgba(16, 185, 129, 0.11);
    color: #a7f3d0;
    font-family: var(--font-mono);
    font-size: 11px;
  }
  .ks-lw-gpu-pill {
    font-family: var(--font-mono);
    font-size: 11px;
    padding: 3px 8px;
    border-radius: 5px;
    border: 1px solid #262522;
    background: #0f0f0e;
    color: var(--text-secondary);
  }
  .ks-lw-title {
    margin: 0;
    font-size: 17px;
    font-weight: 600;
    color: #faf9f5;
    line-height: 1.4;
  }
  .ks-lw-desc {
    margin: 0;
    font-size: 13px;
    color: #a8a49c;
    line-height: 1.55;
  }
  .ks-lw-code-box {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 10px 12px;
    border: 1px solid #262522;
    border-radius: 7px;
    background: #0f0f0e;
  }
  .ks-lw-code-label {
    font-size: 11px;
    color: var(--text-muted);
  }
  .ks-lw-code-box code {
    font-family: var(--font-mono);
    font-size: 12px;
    color: #faf9f5;
    word-break: break-all;
  }
  .ks-lw-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 2px;
  }
  .ks-mcp-runtime-strip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 12px 14px;
    border: 1px solid #262522;
    border-radius: 8px;
    background: #141413;
    margin-bottom: 12px;
  }
  .ks-mcp-runtime-info {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .ks-mcp-runtime-title {
    font-size: 13px;
    font-weight: 600;
    color: #faf9f5;
  }
  .ks-mcp-runtime-desc {
    font-size: 12px;
    color: #a8a49c;
    line-height: 1.45;
  }
</style>
</head>
<body>
  <!-- Restrained High-End Top Bar with Unified Stage Toggle -->
  <header class="obsidian-topbar" data-topbar-layout="in-flow-grid-centered">
    <div class="topbar-left">
      <span class="brand-pill brand-logo-text" id="brand-logo" data-brand-wordmark="optima-flared-humanist" aria-label="KEYSTAVE"><svg class="ks-brand-wordmark-svg" data-brand-wordmark="optima-flared-humanist" viewBox="0 0 501.5 73.3" height="11.5" fill="none" aria-hidden="true"><path d="M16.6 39.9Q16.6 50.8 16.7 58.6Q16.8 66.4 17.4 71Q15.7 70.8 13.7 70.8Q11.7 70.8 9.2 70.8Q6.7 70.8 4.7 70.8Q2.7 70.8 1 71Q1.4 64.8 1.6 58.3Q1.8 51.9 1.8 43.6L1.8 30Q1.8 21.7 1.6 15.2Q1.4 8.8 1 2.3Q2.7 2.5 4.7 2.6Q6.7 2.8 9.2 2.8Q11.7 2.8 13.7 2.6Q15.7 2.5 17.4 2.3Q16.9 5.3 16.8 11.3Q16.6 17.3 16.6 24.6L16.6 34.2Q20 30.2 23.9 25.4Q27.8 20.7 31.4 16.2Q35 11.7 37.9 7.9Q40.8 4.2 42.1 2.3Q43.5 2.5 44.9 2.6Q46.3 2.8 47.7 2.8Q49.1 2.8 50.5 2.6Q52 2.5 53.7 2.3Q52 4 48.5 7.8Q45 11.6 41 16Q37.1 20.4 33.5 24.5Q29.9 28.7 27.9 31.1Q31.1 36 35 41.9Q38.9 47.8 42.8 53.4Q46.6 59.1 49.9 63.8Q53.2 68.6 55.2 71Q52.3 70.8 50 70.8Q47.7 70.8 45.5 70.8Q43.3 70.8 41.1 70.8Q39 70.8 36.8 71Q31.7 63.4 26.8 55.5Q21.9 47.7 16.8 39.9L16.6 39.9ZM74.4 30Q74.4 21.7 74.2 15.2Q74 8.8 73.6 2.3Q78.1 2.4 82.5 2.6Q86.9 2.8 91.4 2.8Q98.8 2.8 104.5 2.6Q110.3 2.5 112.3 2.3Q111.9 3.9 111.9 6.5Q111.9 8.1 112 9Q112.1 9.9 112.3 11Q109.4 10.8 105.9 10.6Q102.5 10.4 99.2 10.2Q96 10 93.4 9.9Q90.8 9.8 89.7 9.8Q89.3 15.3 89.2 20.7Q89.2 26.1 89.2 31.6Q95.7 31.5 100.9 31.3Q106.2 31.1 111.9 30.8Q111.6 32.5 111.5 33.4Q111.4 34.3 111.4 35.3Q111.4 36.1 111.5 36.9Q111.7 37.8 111.9 39.4Q100.5 38.5 89.2 38.5Q89.2 41.7 89.1 44.9Q89.1 48.1 89.1 51.3Q89.1 57.8 89.4 63.8Q95.1 63.8 100.8 63.5Q106.5 63.2 112.3 62.5Q112.1 63.6 112 64.5Q111.9 65.4 111.9 67Q111.9 68.6 112 69.5Q112.1 70.4 112.3 71Q109.6 70.9 105.6 70.8Q101.7 70.8 94.8 70.8Q88.7 70.8 84.9 70.8Q81.2 70.8 78.9 70.8Q76.7 70.8 75.5 70.8Q74.4 70.9 73.6 71Q74 64.8 74.2 58.3Q74.4 51.9 74.4 43.6L74.4 30ZM159.7 32.3Q161.7 29.4 163.7 25.7Q165.7 22.1 167.6 18.1Q169.5 14.1 171.3 10Q173.1 6 174.8 2.3Q175.9 2.5 177.1 2.6Q178.2 2.8 179.4 2.8Q180.6 2.8 181.8 2.6Q182.9 2.5 184.2 2.3Q182.5 5.1 179.9 9.6Q177.4 14.2 174.5 19.5Q171.6 24.8 168.6 30.3Q165.7 35.9 163.3 40.6Q163.3 43 163.2 45.4Q163.1 47.9 163.1 50.4Q163.1 55.5 163.2 60.5Q163.4 65.5 164.1 71Q162 70.8 159.8 70.8Q157.7 70.8 155.6 70.8Q153.5 70.8 151.3 70.8Q149.2 70.8 147.1 71Q147.3 66.4 147.8 61.6Q148.3 56.8 148.3 52Q148.3 49.7 148.2 47.3Q148.2 45 148.1 42.7Q145.6 37.7 142.3 31.5Q139.1 25.4 136 19.6Q133 13.8 130.4 9.1Q127.9 4.4 126.7 2.3Q129 2.5 131.2 2.6Q133.4 2.8 135.7 2.8Q138 2.8 140.1 2.6Q142.3 2.5 144.6 2.3Q146.3 6 148.4 10.5Q150.6 15 152.7 19.3Q154.8 23.6 156.6 27.1Q158.4 30.6 159.5 32.3L159.7 32.3ZM233 15.8Q229.8 7.2 220.9 7.2Q216.3 7.2 213.4 9.9Q210.5 12.6 210.5 16.2Q210.5 19.9 212.8 22.2Q215 24.6 218.4 26.5Q221.8 28.4 225.7 30.1Q229.6 31.9 233 34.4Q236.4 37 238.7 40.6Q240.9 44.3 240.9 50Q240.9 55 239 59.1Q237.1 63.3 233.6 66.2Q230.1 69.2 225.2 70.8Q220.4 72.3 214.4 72.3Q209 72.3 204.8 71.1Q200.5 70 198.3 68.3Q199.3 64.8 200 61.9Q200.7 59 201.2 55.6L203.1 55.6Q203.5 57.8 204.6 59.8Q205.7 61.7 207.4 63.2Q209.1 64.7 211.5 65.5Q213.9 66.4 216.9 66.4Q222.9 66.4 225.8 63.4Q228.6 60.4 228.6 56.2Q228.6 52.4 226.4 50Q224.2 47.6 220.9 45.8Q217.6 43.9 213.7 42.1Q209.8 40.4 206.5 37.9Q203.2 35.4 201 31.7Q198.8 28.1 198.8 22.4Q198.8 17.2 200.7 13.2Q202.5 9.2 205.6 6.5Q208.7 3.8 212.8 2.4Q216.8 1 221.3 1Q226.7 1 230.8 2.3Q234.8 3.6 237.7 5.9Q236.8 8.2 236.2 10.3Q235.5 12.5 234.5 15.8L233 15.8ZM275.8 18.6Q275.8 15.7 275.7 13.3Q275.7 10.9 275.5 9.8Q274 9.8 271.8 9.9Q269.6 10 267.1 10.1Q264.6 10.3 262 10.5Q259.4 10.8 257.2 11.1Q257.4 10 257.5 8.9Q257.7 7.8 257.7 6.7Q257.7 5.6 257.5 4.5Q257.4 3.4 257.2 2.3Q260.6 2.4 263.3 2.5Q266.1 2.6 268.9 2.6Q271.8 2.7 275.1 2.8Q278.5 2.8 283.2 2.8Q287.9 2.8 291.2 2.8Q294.6 2.7 297.4 2.6Q300.2 2.6 302.8 2.5Q305.5 2.4 308.6 2.3Q308.4 3.4 308.2 4.5Q308.1 5.6 308.1 6.7Q308.1 7.8 308.2 8.9Q308.4 10 308.6 11.1Q306.6 10.8 304.1 10.5Q301.6 10.3 299.1 10.1Q296.7 10 294.5 9.9Q292.3 9.8 290.8 9.8Q290.7 10.3 290.6 11.2Q290.6 12.1 290.6 13.3L290.6 18.6L290.6 43.6Q290.6 51.9 290.8 58.3Q291 64.8 291.4 71Q289.7 70.8 287.7 70.8Q285.7 70.8 283.2 70.8Q280.7 70.8 278.7 70.8Q276.7 70.8 275 71Q275.4 64.8 275.6 58.3Q275.8 51.9 275.8 43.6L275.8 18.6ZM339.9 21.1Q337.3 27.1 335 32.9Q332.7 38.8 330.5 44.9L348.8 44.9Q346.6 38.8 344.4 32.9Q342.3 27.1 339.9 21.1ZM375.3 71Q372.9 70.8 370.8 70.8Q368.6 70.8 366.5 70.8Q364.4 70.8 362.2 70.8Q360.1 70.8 358 71Q356.4 66.1 354.7 61Q353 55.9 351.1 50.8Q347.9 50.7 344.7 50.6Q341.5 50.6 338.3 50.6Q335.7 50.6 333.1 50.6Q330.5 50.7 327.9 50.8Q325.9 55.9 324.2 61Q322.5 66.1 321.1 71Q319.9 70.8 318.8 70.8Q317.6 70.8 316.4 70.8Q315.2 70.8 314 70.8Q312.8 70.8 311.4 71Q312.6 68.4 314.6 63.8Q316.6 59.2 319 53.4Q321.4 47.6 324.1 40.9Q326.9 34.3 329.6 27.5Q332.4 20.7 335.1 14.1Q337.7 7.5 339.9 1.8Q340.9 2 341.8 2.1Q342.7 2.3 343.7 2.3Q344.7 2.3 345.6 2.1Q346.5 2 347.5 1.8Q350.7 10.3 354.4 20Q358 29.7 361.7 39Q365.4 48.4 368.9 56.8Q372.4 65.2 375.3 71ZM415.6 52.5Q420.8 39.8 425.7 26.9Q430.6 14.1 434.5 2.3Q437 2.8 438.9 2.8Q440.8 2.8 443.3 2.3Q440.8 8.2 437.3 16.5Q433.8 24.8 430 34.1Q426.2 43.4 422.5 53Q418.8 62.6 415.9 71Q413.9 70.8 411.5 70.8Q409.1 70.8 407.1 71Q405.6 67 403.4 61.3Q401.3 55.6 398.8 49.2Q396.4 42.8 393.7 36.1Q391 29.4 388.5 23.1Q386 16.9 383.8 11.5Q381.6 6.1 380 2.3Q382.3 2.5 384.5 2.6Q386.8 2.8 389 2.8Q391.2 2.8 393.4 2.6Q395.6 2.5 397.8 2.3Q399.5 7.9 401.6 14.1Q403.8 20.3 406.1 26.7Q408.4 33.2 410.8 39.7Q413.3 46.2 415.6 52.5ZM462.6 30Q462.6 21.7 462.4 15.2Q462.2 8.8 461.8 2.3Q466.3 2.4 470.7 2.6Q475.1 2.8 479.6 2.8Q487 2.8 492.7 2.6Q498.5 2.5 500.5 2.3Q500.1 3.9 500.1 6.5Q500.1 8.1 500.2 9Q500.3 9.9 500.5 11Q497.6 10.8 494.1 10.6Q490.7 10.4 487.4 10.2Q484.2 10 481.6 9.9Q479 9.8 477.9 9.8Q477.5 15.3 477.4 20.7Q477.4 26.1 477.4 31.6Q483.9 31.5 489.1 31.3Q494.4 31.1 500.1 30.8Q499.8 32.5 499.7 33.4Q499.6 34.3 499.6 35.3Q499.6 36.1 499.8 36.9Q499.9 37.8 500.1 39.4Q488.7 38.5 477.4 38.5Q477.4 41.7 477.3 44.9Q477.3 48.1 477.3 51.3Q477.3 57.8 477.6 63.8Q483.3 63.8 489 63.5Q494.7 63.2 500.5 62.5Q500.3 63.6 500.2 64.5Q500.1 65.4 500.1 67Q500.1 68.6 500.2 69.5Q500.3 70.4 500.5 71Q497.8 70.9 493.8 70.8Q489.9 70.8 483 70.8Q476.9 70.8 473.1 70.8Q469.4 70.8 467.1 70.8Q464.9 70.8 463.7 70.8Q462.6 70.9 461.8 71Q462.2 64.8 462.4 58.3Q462.6 51.9 462.6 43.6L462.6 30Z" fill="currentColor"/></svg><span class="ks-sr-only">Keystave</span></span>
      <select class="ks-select" id="project-select" title="Switch Active Project"></select>
      <button class="ks-btn" id="new-project-btn" title="创建新项目 (Create New Project)" style="padding:4px 7px">
        <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_add_line" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
        <span data-i18n="top.newProject" style="display:none">+ 新建项目</span>
      </button>
      <span id="save-status-badge" class="save-badge" data-sync-state="synced" title="Local Markdown ⇄ SQLite WAL (<5ms Sync)">
        <svg class="ks-svg-icon mgc-icon save-status-icon" data-mgc="mgc_refresh_2_line" width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>
        <span id="save-status-text" data-i18n="top.synced">已同步</span>
      </span>
    </div>

    <!-- Center Segmented Toggle: Integrates Spatial Canvas & Document Editor -->
    <div class="topbar-center">
      <div class="stage-mode-segmented" id="stage-mode-segmented" role="tablist" aria-label="Workspace Stage Mode" data-active-stage-tab="canvas">
        <span class="stage-seg-slider" aria-hidden="true"></span>
        <button class="stage-seg-btn active" id="stage-toggle-canvas" data-stage="canvas" data-stage-toggle="canvas" title="空间画布 (Spatial Canvas)">
          <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_cube_line" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.29 7 12 12 20.71 7"/><line x1="12" x2="12" y1="22" y2="12"/></svg>
          <span data-i18n="top.stageCanvas">空间画布</span>
        </button>
        <button class="stage-seg-btn" id="stage-toggle-preview" data-stage="preview" data-stage-toggle="preview" title="文档编辑 (⌘\)">
          <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_document_2_line" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z"/><path d="M14 3v5a1 1 0 0 0 1 1h5"/><path d="M8 13h8"/><path d="M8 17h5"/></svg>
          <span data-i18n="top.stagePreview">文档编辑</span>
        </button>
      </div>
    </div>

    <div class="topbar-right">
      <span id="cursor-node-indicator" class="cursor-link-indicator">#f-101</span>
      <select class="ks-select" id="theme-select" title="Switch Sandbox World Theme">
        <option value="maquette" data-i18n="theme.maquette">宇宙星轨</option>
        <option value="glass" data-i18n="theme.glass">天空浮岛</option>
        <option value="tabletop" data-i18n="theme.tabletop">赛博夜城</option>
        <option value="terrain" data-i18n="theme.terrain">纪念碑绿洲</option>
      </select>
      <button type="button" class="ks-btn ks-top-export-btn" id="top-export-project-btn" data-action="open-export-modal" title="导出当前项目或文档 (Export)">
        <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_download_2_line" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>
        <span data-i18n="top.exportBtn">导出</span>
      </button>
      <button type="button" class="ks-btn ks-right-drawer-toggle-btn active" id="toggle-right-drawer-btn" data-drawer-open="true" data-drawer-mode="temporary" data-drawer-hover="false" data-last-expand-mode="temporary" aria-expanded="true" title="临时展开">
        <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_layout_right_line" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2.5"/><g class="drawer-icon-glyph drawer-icon-closed"><line x1="15" x2="15" y1="3" y2="21"/><path class="drawer-toggle-chevron" d="m10.5 9.5-2.5 2.5 2.5 2.5"/></g><g class="drawer-icon-glyph drawer-icon-temporary"><rect x="13.2" y="5.8" width="5.3" height="12.4" rx="1.3" fill="currentColor" fill-opacity="0.18"/><path d="m7.2 9.5 2.5 2.5-2.5 2.5"/></g><g class="drawer-icon-glyph drawer-icon-pinned"><path d="M15 3h3.5A2.5 2.5 0 0 1 21 5.5v13a2.5 2.5 0 0 1-2.5 2.5H15V3Z" fill="currentColor" fill-opacity="0.28" stroke="none"/><line x1="15" x2="15" y1="3" y2="21"/><path d="M7.2 8.5h3.6M7.8 8.5v2.8l-1.3 1.7h5l-1.3-1.7V8.5M9 13v3.8"/></g></svg>
      </button>
    </div>
  </header>

  <!-- Main 3-Column Unified Workspace -->
  <main class="obsidian-workspace" id="obsidian-workspace" data-plugin-architecture="plugin-first-microkernel" data-plugin-slots="sidebar,bottom-dock,right-drawer,canvas,editor,agent,toolbar,overview" data-sidebar-state="pinned" data-sidebar-hover="false">
    <!-- Far-Left MingCute Monochrome SVG Icon Ribbon (Dedicated Sidebar Panel Switcher) -->
    <nav class="obsidian-ribbon" id="obsidian-ribbon">
      <div class="ribbon-icon active" id="ribbon-docs-btn" data-sidebar-tab="docs" title="项目文档 (点击切换 / 再次点击收起侧栏 · 收起时悬停预览)">
        <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_folder_2_line" width="15.5" height="15.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.8a2 2 0 0 1 1.6.8l1.2 1.6a1 1 0 0 0 .8.4h5.6A2.5 2.5 0 0 1 21 9.3v8.2a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11Z"/></svg>
      </div>
      <div class="ribbon-icon" id="ribbon-entities-btn" data-sidebar-tab="entities" title="关联实体 (点击切换 / 再次点击收起侧栏 · 收起时悬停预览)">
        <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_group_line" width="15.5" height="15.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7.5" r="3.2"/><path d="M3 19.5c0-3 2.7-5.2 6-5.2s6 2.2 6 5.2"/><circle cx="17" cy="8.5" r="2.5"/><path d="M16.5 14.5c2.5.3 4.5 2.1 4.5 4.8"/></svg>
      </div>
      <div class="ribbon-icon" id="ribbon-mutations-btn" data-sidebar-tab="mutations" title="变更历史 (点击切换 / 再次点击收起侧栏 · 收起时悬停预览)">
        <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_time_line" width="15.5" height="15.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
      </div>
      <div style="margin-top:auto"></div>
      <div class="ribbon-icon" id="ribbon-settings-btn" title="偏好设置 (Preferences & Language Settings)" onclick="document.getElementById('sidebar-settings-btn').click()">
        <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_settings_1_line" width="15.5" height="15.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>
      </div>
    </nav>

    <!-- Left Sidebar: Resizable (180px..420px), 100% Full-Height Active Panel, Docked when Active, Out-of-Flow Floating on Hover when Collapsed -->
    <aside class="obsidian-sidebar" id="obsidian-sidebar" data-sidebar-tab="docs">
      <div class="sidebar-resize-handle" id="sidebar-resize-handle" title="Drag to resize sidebar (180px–420px, double-click to reset)"></div>

      <!-- Tab Panel 1: Full-Height Project Case Documents -->
      <section class="sidebar-tab-panel sidebar-primary-docs" data-tab-panel="docs">
        <div class="sidebar-section-header" data-overflow-x="scroll-hidden">
          <span class="sidebar-header-label">
            <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_folder_2_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.8a2 2 0 0 1 1.6.8l1.2 1.6a1 1 0 0 0 .8.4h5.6A2.5 2.5 0 0 1 21 9.3v8.2a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11Z"/></svg>
            <span data-i18n="sidebar.docs">项目文档</span>
            <span class="sidebar-count-pill" id="sidebar-doc-count-pill">4</span>
          </span>
          <span class="ks-sidebar-action-group">
            <button type="button" class="ks-sidebar-action-btn" id="new-source-btn" title="新建自由随写或参考资料 (sources/*.md)"><i class="ks-sidebar-action-dot source"></i><span data-i18n="sidebar.newSource">+ 随写</span></button>
            <button type="button" class="ks-sidebar-action-btn" id="new-case-btn" title="新建结构化文档 (cases/*.md)"><i class="ks-sidebar-action-dot case"></i><span data-i18n="sidebar.newDoc">+ 文档</span></button>
            <button type="button" class="ks-sidebar-action-btn ks-ai-convert-btn" id="ai-convert-sources-btn" data-action="ai-convert-sources" data-byok-ready="false" disabled aria-disabled="true" aria-expanded="false" aria-controls="ai-convert-confirm-popover" title="请先配置内置 AI 模型 (BYOK) 后使用 AI 转化">
              <svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/></svg>
              <span data-i18n="sidebar.aiConvert">AI 转化</span>
            </button>
          </span>
        </div>
        <ul id="vault-file-list"></ul>
      </section>

      <!-- Tab Panel 2: Full-Height Entity Threads -->
      <section class="sidebar-tab-panel sidebar-primary-entities" data-tab-panel="entities" hidden>
        <div class="sidebar-section-header">
          <span class="sidebar-header-label">
            <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_group_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7.5" r="3.2"/><path d="M3 19.5c0-3 2.7-5.2 6-5.2s6 2.2 6 5.2"/><circle cx="17" cy="8.5" r="2.5"/><path d="M16.5 14.5c2.5.3 4.5 2.1 4.5 4.8"/></svg>
            <span data-i18n="sidebar.entities">关联实体</span>
            <span class="sidebar-count-pill" id="sidebar-entity-count-pill">0</span>
          </span>
          <button type="button" class="ks-btn" id="clear-entity-filter-btn" style="display:none;padding:2px 6px;font-size:var(--fs-2xs)">All</button>
        </div>
        <div class="entity-chips-wrap" id="sidebar-entity-list"></div>
      </section>

      <!-- Tab Panel 3: Full-Height Mutation History -->
      <section class="sidebar-tab-panel sidebar-primary-mutations" data-tab-panel="mutations" hidden>
        <div class="sidebar-section-header">
          <span class="sidebar-header-label">
            <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_time_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
            <span data-i18n="sidebar.mutations">变更历史</span>
            <span class="sidebar-count-pill" id="sidebar-mutation-count-pill">0</span>
          </span>
          <span class="mut-toggle-latest" id="sidebar-mutation-latest-label">就绪</span>
        </div>
        <ul id="sidebar-mutation-list"></ul>
      </section>

      <!-- Hidden compatibility triggers for settings modal -->
      <button type="button" id="sidebar-settings-btn" style="display:none" aria-hidden="true">
        <span id="sidebar-settings-summary-pill">中文 · 分层</span>
      </button>
    </aside>

    <!-- Unified Main Stage: Integrates Spatial Canvas + Real-Width Content Drawer / Full-Bleed Preview -->
    <div class="unified-main-stage" id="unified-main-stage" data-stage-mode="canvas" data-drawer-state="expanded" data-drawer-layout="real-width-content-drawer">
      <section class="ks-lightweight-mcp-hud" id="ks-lightweight-mcp-hud" data-lightweight-mcp-stage="true" hidden>
        <div class="ks-lw-card">
          <div class="ks-lw-head">
            <span class="ks-lw-badge" data-slot="badge">
              <i class="ks-tray-status-dot" data-slot="badge-dot"></i>
              <span data-i18n="tray.lwBadge">轻量后台模式 · 纯 Headless MCP 运行中</span>
            </span>
            <span class="ks-lw-gpu-pill" id="lightweight-gpu-pill" data-i18n="tray.lwGpuSuspended">3D 渲染已挂起 · GPU 0%</span>
          </div>
          <h2 class="ks-lw-title" data-i18n="tray.lwTitle">工作台已最小化驻留至系统托盘，内置 MCP 服务持续在线</h2>
          <p class="ks-lw-desc" data-i18n="tray.lwDesc">当前仅运行轻量级 Headless MCP 引擎。外部 AI 工具（Claude Code / Cursor / Codex CLI）可随时检索、写入、证伪与回溯当前项目事实库，或点击下方按钮一键唤起完整工作台。</p>
          <div class="ks-lw-code-box">
            <span class="ks-lw-code-label" data-i18n="tray.lwStdioLabel">内置 Headless MCP 命令</span>
            <code id="lightweight-mcp-stdio-code">keystave-desktop-tauri --mcp --vault "./my-universe"</code>
          </div>
          <div class="ks-lw-actions">
            <button type="button" class="ks-btn cmdk-trigger" id="lightweight-wake-workbench-btn" data-ipc="wake_workbench_from_tray">
              <span data-i18n="tray.wakeWorkbench">唤起完整工作台</span>
            </button>
            <button type="button" class="ks-btn" id="lightweight-test-mcp-btn" data-ipc="dispatch_builtin_mcp_rpc">
              <span data-i18n="tray.testMcpCall">模拟外部 Agent 写入</span>
            </button>
            <button type="button" class="ks-btn" id="lightweight-copy-mcp-btn">
              <span data-i18n="tray.copyMcpCmd">复制内置 MCP 命令</span>
            </button>
            <button type="button" class="ks-btn" id="lightweight-undo-btn" data-ipc="undo_last_mutation">
              <span data-i18n="tray.undoLastWrite">撤回最近一次 MCP 写入</span>
            </button>
          </div>
        </div>
      </section>

      <!-- Layer A: Full-Bleed Spatial Canvas (2D Workflow UX ⇄ 3D Isometric Low-Poly Sandbox) -->
      <section class="obsidian-graph-pane" id="obsidian-graph-pane" data-3d-theme-models="maquette,glass,tabletop,terrain" data-3d-node-meshes="prebuilt-indexed-polyhedra" data-3d-edge-shadow="none" data-canvas-scope="project" data-file-scope-behavior="dim-and-disable-other-docs">
        <div class="pane-tab-bar">
          <div class="pane-tab-group">
            <div class="ks-toolbar-dropdown" id="scope-dropdown-wrap" data-hover-droplist="true" data-click-action="toggle-scope">
              <button type="button" class="ks-toolbar-trigger-btn" id="scope-toggle-btn" data-canvas-scope="project" title="点击切换范围 · 悬浮展开选择菜单">
                <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_layers_line" width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 8.5 12 14l10-5.5L12 3Z"/><path d="m2 13.5 10 5.5 10-5.5"/><path d="m2 17.5 10 5.5 10-5.5"/></svg>
                <span id="scope-toggle-label" data-i18n="canvas.allDocs">全部文档</span>
                <span class="scope-doc-count" id="scope-doc-count">4</span>
              </button>
              <div class="ks-toolbar-droplist ks-droplist-left" id="scope-droplist-menu" role="menu">
                <div class="ks-droplist-header" data-i18n="canvas.scopeHeader">显示范围</div>
                <button type="button" class="ks-droplist-item active" data-scope-opt="project">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="canvas.allDocs">全部文档</span></span>
                  <span class="ks-droplist-tag" id="scope-opt-project-tag">4 Docs</span>
                </button>
                <button type="button" class="ks-droplist-item" data-scope-opt="file">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="canvas.currentDoc">当前文档</span></span>
                  <span class="ks-droplist-tag" id="scope-opt-file-tag">1/4</span>
                </button>
              </div>
            </div>
            <button type="button" class="ks-toolbar-trigger-btn" id="toggle-project-overview-btn" data-overview-open="false" data-overview-pinned="false" data-hover-expand="true" title="悬浮展开项目总览 · 点击固定/收起">
              <span data-i18n="canvas.overview">项目总览</span>
            </button>
          </div>
          <div class="pane-tab-group">
            <!-- Item 1A: Unified Spatial Layout Button (Click to cycle layout, Hover for Droplist; clicking active layout resets custom positions) -->
            <div class="ks-toolbar-dropdown" id="layout-dropdown-wrap" data-active-reclick="reset-positions">
              <button type="button" class="ks-toolbar-trigger-btn" id="layout-cycle-btn" title="Click to cycle layout algorithm · Hover to open droplist">
                <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_layout_grid_line" width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3.5" y="3.5" rx="1.5"/><rect width="7" height="7" x="13.5" y="3.5" rx="1.5"/><rect width="7" height="7" x="13.5" y="13.5" rx="1.5"/><rect width="7" height="7" x="3.5" y="13.5" rx="1.5"/></svg>
                <span id="layout-trigger-label" data-i18n="layout.dag">逻辑层级排列</span>
              </button>
              <div class="ks-toolbar-droplist" id="layout-droplist-menu" role="menu" data-active-reclick="reset-positions">
                <div class="ks-droplist-header" data-i18n="settings.layoutLabel">默认排布方式</div>
                <button type="button" class="ks-droplist-item active" data-layout-opt="dag_layered" data-reclick-action="reset-positions">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="layout.dag">逻辑层级排列</span></span>
                  <span class="ks-droplist-tag">DAG</span>
                </button>
                <button type="button" class="ks-droplist-item" data-layout-opt="chronological" data-reclick-action="switch-layout">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="layout.chrono">时间先后排列</span></span>
                  <span class="ks-droplist-tag">TIME</span>
                </button>
                <button type="button" class="ks-droplist-item" data-layout-opt="radial_hub" data-reclick-action="switch-layout">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="layout.radial">核心主题聚合</span></span>
                  <span class="ks-droplist-tag">HUB</span>
                </button>
                <button type="button" class="ks-droplist-item" data-layout-opt="compact_matrix" data-reclick-action="switch-layout">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="layout.matrix">紧凑网格平铺</span></span>
                  <span class="ks-droplist-tag">GRID</span>
                </button>
              </div>
            </div>

            <!-- Item 1B: Unified 2D / 3D / Viewport Camera Switcher Button (Click to switch 2D/3D/View, Hover for Droplist) -->
            <div class="ks-toolbar-dropdown" id="view-mode-dropdown-wrap">
              <button type="button" class="ks-toolbar-trigger-btn" id="view-mode-cycle-btn" title="Click to switch 2D/3D/View · Hover to choose mode or camera angle">
                <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_layers_line" width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 8.5 12 14l10-5.5L12 3Z"/><path d="m2 13.5 10 5.5 10-5.5"/></svg>
                <span id="view-mode-trigger-label" data-i18n="canvas.mode3d">立体视图</span>
                <span class="ks-trigger-badge" id="view-mode-angle-badge">2.5D Iso</span>
              </button>
              <div class="ks-toolbar-droplist" id="view-mode-droplist-menu" role="menu">
                <div class="ks-droplist-header" data-i18n="view.menuHeader">视图模式与观察角度</div>
                <button type="button" class="ks-droplist-item" data-view-preset="2d_workflow">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="view.opt2d">平面流程图 (2D)</span></span>
                  <span class="ks-droplist-tag">2D</span>
                </button>
                <div class="ks-droplist-divider"></div>
                <button type="button" class="ks-droplist-item active" data-view-preset="3d_iso">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="view.opt3dIso">立体视图 · 标准视角</span></span>
                  <span class="ks-droplist-tag">2.5D Iso</span>
                </button>
                <button type="button" class="ks-droplist-item" data-view-preset="3d_low">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="view.opt3dLow">立体视图 · 平视近景</span></span>
                  <span class="ks-droplist-tag">Low 33°</span>
                </button>
                <button type="button" class="ks-droplist-item" data-view-preset="3d_west">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="view.opt3dWest">立体视图 · 侧面纵览</span></span>
                  <span class="ks-droplist-tag">West -18°</span>
                </button>
                <button type="button" class="ks-droplist-item" data-view-preset="3d_top">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="view.opt3dTop">立体视图 · 全局俯视</span></span>
                  <span class="ks-droplist-tag">Top 50°</span>
                </button>
              </div>
            </div>

            <!-- Item 1C: External Canvas Theme Style Switcher Button (Click to cycle theme, Hover for Droplist) -->
            <div class="ks-toolbar-dropdown" id="theme-dropdown-wrap" data-hover-droplist="true" data-click-action="cycle-theme">
              <button type="button" class="ks-toolbar-trigger-btn" id="theme-cycle-btn" title="Click to cycle canvas theme · Hover to select theme style">
                <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_palette_line" width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>
                <span id="theme-trigger-label" data-i18n="theme.maquette">宇宙星轨</span>
              </button>
              <div class="ks-toolbar-droplist" id="theme-droplist-menu" role="menu">
                <div class="ks-droplist-header" data-i18n="settings.themeLabel">画布主题风格</div>
                <button type="button" class="ks-droplist-item active" data-theme-opt="maquette">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="theme.maquette">宇宙星轨</span></span>
                  <span class="ks-droplist-tag">COSMOS</span>
                </button>
                <button type="button" class="ks-droplist-item" data-theme-opt="glass">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="theme.glass">天空浮岛</span></span>
                  <span class="ks-droplist-tag">SKY</span>
                </button>
                <button type="button" class="ks-droplist-item" data-theme-opt="tabletop">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="theme.tabletop">赛博夜城</span></span>
                  <span class="ks-droplist-tag">CYBER</span>
                </button>
                <button type="button" class="ks-droplist-item" data-theme-opt="terrain">
                  <span class="ks-droplist-item-left"><i class="ks-droplist-dot"></i><span data-i18n="theme.terrain">纪念碑绿洲</span></span>
                  <span class="ks-droplist-tag">OASIS</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Collapsible Out-of-Flow Floating Project Panorama Overview Drawer -->
        <div class="project-overview-drawer" id="project-overview-drawer" data-overview-layout="floating-overlay" data-hover-auto-collapse="true" data-card-hover="in-place-visual-expand"></div>

        <div class="graph-canvas-wrap">
          <canvas id="bitemporal-graph-canvas"></canvas>
          <div id="wgpu-telemetry-bar">Initializing Sandbox Engine...</div>

          <div class="graph-legend-bar" id="graph-legend-bar">
            <span><i class="legend-dot" style="background:#10B981"></i><span data-i18n="legend.active">当前有效</span></span>
            <span><i class="legend-dot" style="background:#F59E0B"></i><span data-i18n="legend.stale">待重新确认</span></span>
            <span><i class="legend-dot" style="background:#F43F5E"></i><span data-i18n="legend.falsified">已推翻 / 失效</span></span>
            <span><i class="legend-dot" style="background:#38BDF8"></i><span data-i18n="legend.whatIf">平行推演方案</span></span>
            <span style="color:var(--text-faint)" data-i18n="legend.hint">· 点击节点定位文档 · 按住 Shift 拖拽旋转视角</span>
          </div>

          <div class="canvas-zoom-hud" id="canvas-zoom-hud">
            <button type="button" class="canvas-zoom-readout" id="canvas-zoom-label" data-hud-action="reset-view" data-i18n-title="canvas.resetView" title="重置视角" aria-label="Reset canvas view to 92%">92%</button>
            <span class="canvas-hud-sep" aria-hidden="true"></span>
            <button type="button" class="canvas-help-btn" id="canvas-help-btn" title="图例、操作提示与快捷键 (?)" aria-label="Canvas Legend and Shortcuts">
              <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_question_line" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.4 9.3a2.7 2.7 0 1 1 3.9 2.4c-.8.4-1.3 1-1.3 1.8v.3"/><circle cx="12" cy="17" r="0.9" fill="currentColor" stroke="none"/></svg>
            </button>

            <div class="canvas-help-popover" id="canvas-help-popover" role="dialog" aria-label="Canvas Legend and Shortcuts">
              <div class="chp-section">
                <div class="chp-title"><span data-i18n="help.legendTitle">节点状态与图例</span><span>Legend</span></div>
                <div class="chp-legend-grid">
                  <span class="chp-legend-item"><i class="legend-dot" style="background:#10B981"></i><span data-i18n="legend.active">当前有效</span></span>
                  <span class="chp-legend-item"><i class="legend-dot" style="background:#F59E0B"></i><span data-i18n="legend.stale">待重新确认</span></span>
                  <span class="chp-legend-item"><i class="legend-dot" style="background:#F43F5E"></i><span data-i18n="legend.falsified">已推翻 / 失效</span></span>
                  <span class="chp-legend-item"><i class="legend-dot" style="background:#38BDF8"></i><span data-i18n="legend.whatIf">平行推演方案</span></span>
                </div>
              </div>

              <div class="chp-section">
                <div class="chp-title"><span data-i18n="help.controlsTitle">画布交互指南</span><span>Controls</span></div>
                <div class="chp-rows">
                  <div class="chp-row"><span data-i18n="help.clickNode">高亮关联链路并定位到文档</span><span class="chp-kbd" data-i18n="help.clickNodeKey">点击节点</span></div>
                  <div class="chp-row"><span data-i18n="help.dragNode">调整节点位置并自动保存</span><span class="chp-kbd" data-i18n="help.dragNodeKey">拖拽节点</span></div>
                  <div class="chp-row"><span data-i18n="help.rotate3d">立体视图下自由旋转视角</span><span class="chp-kbd">Shift + Drag</span></div>
                  <div class="chp-row"><span data-i18n="help.panZoom">平移画布 / 缩放画布</span><span class="chp-kbd">Drag / Wheel</span></div>
                </div>
              </div>

              <div class="chp-section">
                <div class="chp-title"><span data-i18n="help.shortcutsTitle">全局快捷键</span><span>Shortcuts</span></div>
                <div class="chp-rows">
                  <div class="chp-row"><span data-i18n="help.scAgent">唤起 / 收起右侧 AI 助理</span><span class="chp-kbd">⌘J / ⌘K</span></div>
                  <div class="chp-row"><span data-i18n="help.scStage">切换空间画布 / 文档编辑</span><span class="chp-kbd">⌘\</span></div>
                  <div class="chp-row"><span data-i18n="help.scDim">切换 2D / 2.5D / 3D 视角</span><span class="chp-kbd">1 / 2 / 3</span></div>
                  <div class="chp-row"><span data-i18n="help.scEsc">关闭弹窗 / 退回微露抽屉</span><span class="chp-kbd">Esc</span></div>
                  <div class="chp-row"><span data-i18n="help.clickAway">点击画布空白处收起抽屉</span><span class="chp-kbd">Click</span></div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Item 2: Two-Layer Authoritative Zero-Gradient Chronograph Bottom Dock -->
        <div class="aeon-scrubber-dock" id="aeon-scrubber-dock" data-timeline-gradients="none" data-timeline-layout="two-layer-bottom-dock" data-bottom-dock-layout="two-layer-expandable" data-dock-open="false" data-dock-pinned="false" data-active-dock-tab="timeline" data-dock-hover-expand="slide-up" data-dock-leave-close="true" data-dock-inside-click="keep-open-pin" data-dock-outside-click="close" data-timeline-item-truncation="none" data-timeline-item-max-lines="2" data-temporal-transition="smooth-node-morph">
          <div class="aeon-dock-sheet">
            <div class="timeline-hover-popover" id="timeline-hover-popover"></div>
            <div class="whatif-confirm-popover" id="whatif-confirm-popover" role="dialog" aria-modal="false" data-confirm-action="" hidden></div>
            <div class="aeon-dock-layer-header" id="bottom-dock-header" data-dock-layer="1">
              <div class="aeon-dock-tabs" id="bottom-dock-tabs" role="tablist" aria-label="Bottom Dock Features" data-overflow-x="scroll-hidden">
                <span class="aeon-dock-tab-slider" aria-hidden="true"></span>
                <button type="button" class="aeon-dock-tab-btn active" id="bottom-dock-tab-timeline" role="tab" aria-selected="true" data-bottom-dock-tab="timeline">
                  <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_time_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
                  <span data-i18n="timeline.tabTitle">时间轴</span>
                </button>
                <button type="button" class="aeon-dock-tab-btn" id="bottom-dock-tab-whatif" role="tab" aria-selected="false" data-bottom-dock-tab="what-if">
                  <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_git_branch_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7"/><path d="M8.5 18H12a4 4 0 0 0 4-4v-3.5"/></svg>
                  <span data-i18n="whatif.tabTitle">平行推演</span>
                  <span class="whatif-tab-count" id="whatif-tab-count-pill">1</span>
                </button>
              </div>

              <div class="aeon-dock-summary" id="bottom-dock-summary" data-has-summary="true">
                <div class="aeon-dock-summary-slot" data-bottom-dock-summary-for="timeline">
                  <span id="time-scrubber-label" title="当前处于最新状态">
                    <i class="tl-led"></i>
                    <span id="time-scrubber-text">最新状态</span>
                  </span>
                  <span class="tl-active-summary-badge" id="timeline-active-summary">展示当前全部进展与结论</span>
                  <div class="timeline-metrics-strip" id="timeline-metrics-strip"></div>
                </div>
                <div class="aeon-dock-summary-slot" data-bottom-dock-summary-for="what-if" hidden>
                  <span class="whatif-active-branch-pill" id="whatif-active-branch-pill" title="点击返回主线">
                    <i class="wi-led"></i>
                    <span id="whatif-active-branch-text">主线</span>
                  </span>
                  <span class="tl-active-summary-badge" id="whatif-active-summary">当前处于主线视图，可随时对比或新建平行方案</span>
                  <div class="timeline-metrics-strip" id="whatif-metrics-strip"></div>
                </div>
              </div>
            </div>

            <!-- Layer 2: Slide-Up Feature Content (Expands on Hover, Auto-Closes on Mouse Leave, Click Inside Pins, Click Outside Closes) -->
            <div class="aeon-dock-layer-content" id="bottom-dock-content-drawer" data-dock-layer="2">
              <div class="aeon-dock-layer-content-inner">
                <div class="aeon-dock-panel active" id="bottom-dock-panel-timeline" role="tabpanel" data-bottom-dock-panel="timeline">
                  <div class="timeline-transport-group">
                    <button type="button" class="tl-transport-btn" id="timeline-prev-btn" data-timeline-action="step-prev" title="上一时间节点">
                      <svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="19 20 9 12 19 4 19 20"/><line x1="5" x2="5" y1="19" y2="5"/></svg>
                    </button>
                    <button type="button" class="tl-transport-btn" id="timeline-play-btn" data-timeline-action="play-toggle" title="自动回放时间演进">
                      <svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="6 4 20 12 6 20 6 4"/></svg>
                      <span data-i18n="timeline.play">播放</span>
                    </button>
                    <button type="button" class="tl-transport-btn" id="timeline-next-btn" data-timeline-action="step-next" title="下一时间节点">
                      <svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/></svg>
                    </button>
                    <button type="button" class="tl-transport-btn" id="timeline-speed-btn" title="切换回放倍速">1.0×</button>
                  </div>

                  <!-- Recessed Solid Vernier Ruler & Discrete Event Track -->
                  <div class="kinetic-track-wrap" id="kinetic-track-wrap">
                    <div class="kinetic-track-rail">
                      <div class="kinetic-track-fill" id="kinetic-track-fill"></div>
                    </div>
                    <div class="kinetic-track-ghost" id="kinetic-track-ghost"></div>
                    <div class="kinetic-thumb-beacon" id="kinetic-thumb-beacon"></div>
                    <input type="range" id="time-scrubber-input" min="0" max="5" step="1" value="5" />
                    <div class="aeon-timeline-ticks" id="aeon-timeline-ticks"></div>
                  </div>
                </div>

                <div class="aeon-dock-panel" id="bottom-dock-panel-whatif" role="tabpanel" data-bottom-dock-panel="what-if">
                  <div class="timeline-transport-group whatif-transport-group">
                    <button type="button" class="tl-transport-btn active" id="whatif-main-branch-btn" data-whatif-action="switch-main" title="返回主线">
                      <i class="wi-branch-dot main"></i>
                      <span data-i18n="whatif.mainline">主线</span>
                    </button>
                    <button type="button" class="tl-transport-btn whatif-show-all-btn" id="whatif-show-all-toggle-btn" data-whatif-action="toggle-show-all" data-show-all="false" aria-pressed="false" title="在画布同屏对比全部推演方案">
                      <i class="wi-branch-dot whatif"></i>
                      <span data-i18n="whatif.showAllBranches">同屏对比全部方案</span>
                    </button>
                    <button type="button" class="tl-transport-btn whatif-new-btn" id="whatif-new-branch-btn" data-whatif-action="open-create-modal" title="从指定节点新建假设推演方案">
                      <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_git_branch_line" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7"/><path d="M8.5 18H12a4 4 0 0 0 4-4v-3.5"/></svg>
                      <span data-i18n="whatif.newBranch">+ 新建推演</span>
                    </button>
                  </div>
                  <div class="whatif-branches-well" id="whatif-branches-well">
                    <div class="whatif-branches-track" id="whatif-branches-track"></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Layer B: Right Content-Area Drawer (occupies real width 300-920px in Canvas mode, default 560px; full-bleed in Preview / Agent Focus mode).
           Hosts two views behind one segmented switch: 文档 (pure document container) | 助理 (docked Agent panel). -->
      <section class="obsidian-editor-pane canvas-doc-drawer" id="obsidian-editor-pane" data-drawer-state="expanded" data-drawer-expand-mode="temporary" data-drawer-cycle="temporary-pinned-closed" data-drawer-layout="real-width-content-drawer" data-expand-trigger="hover-plus-click" data-drawer-rest="tucked-ghosted" data-drawer-shadow="hover-or-expanded-only" data-drawer-resizable="300-920" data-drawer-resize-snap="expand@360,collapse@300,tuck@48" data-drawer-grip="faded-expanded-hover-reveal" data-drawer-dismiss="esc,canvas-background-click,cmd-k-toggle,grip-click" data-right-view="doc">
        <div class="drawer-edge-grip" role="separator" aria-orientation="vertical"></div>
        <header class="drawer-head">
          <div class="drawer-view-seg" id="drawer-view-seg" role="tablist" aria-label="Right panel view" data-overflow-x="scroll-hidden">
            <span class="drawer-seg-slider" aria-hidden="true"></span>
            <button type="button" class="drawer-seg-btn active" data-right-view-btn="doc"><svg class="ks-svg-icon mgc-icon" data-mgc="mgc_document_2_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z"/><path d="M14 3v5a1 1 0 0 0 1 1h5"/><path d="M8 13h8"/><path d="M8 17h5"/></svg><span data-i18n="panel.doc">文档</span></button>
            <button type="button" class="drawer-seg-btn" data-right-view-btn="agent" data-byok-ready="false"><svg class="ks-svg-icon mgc-icon" data-mgc="mgc_bot_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="12" x="4" y="8" rx="3"/><path d="M12 4v4"/><path d="M9 4h6"/><circle cx="9.5" cy="13.5" r="1.15" fill="currentColor" stroke="none"/><circle cx="14.5" cy="13.5" r="1.15" fill="currentColor" stroke="none"/><path d="M2 14h2"/><path d="M20 14h2"/></svg><span data-i18n="panel.agent">助理</span></button>
          </div>
          <div class="drawer-head-actions active" data-for="doc"></div>
          <div class="drawer-head-actions" data-for="agent">
            <div class="ap-subview-seg" role="tablist">
              <button type="button" class="active" data-agent-subview-btn="chat"><span data-i18n="agent.chat">对话</span></button>
              <button type="button" data-agent-subview-btn="activity"><span data-i18n="agent.activity">活动</span><span class="ap-unread" id="agent-activity-unread"></span></button>
            </div>
          </div>
        </header>

        <div class="drawer-full-body">
          <!-- View A: Pure Document Container -->
          <div class="drawer-view drawer-view-doc" data-diff-open="false">
            <div class="doc-mutation-diff-panel" id="doc-mutation-diff-panel" data-mutation-diff-view="true" hidden>
              <div class="doc-diff-header">
                <div class="doc-diff-title-col">
                  <div class="doc-diff-badge-row">
                    <span class="doc-diff-mode-pill"><i class="doc-diff-dot"></i><span data-i18n="diff.badge">变更对比 (Diff)</span></span>
                    <span class="doc-diff-channel-pill" id="diff-mut-channel">mcp-cc</span>
                    <span class="doc-diff-stats-pill" id="diff-mut-stats"></span>
                  </div>
                  <div class="doc-diff-summary" id="diff-mut-title"></div>
                  <div class="doc-diff-meta" id="diff-mut-meta"></div>
                </div>
                <div class="doc-diff-actions">
                  <button type="button" class="ks-btn doc-diff-revert-btn" id="diff-revert-mutation-btn" data-ipc="undo_last_mutation">
                    <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_back_2_line" width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11"/></svg>
                    <span data-i18n="diff.revertBtn">还原到此变更前</span>
                  </button>
                  <button type="button" class="ks-btn doc-diff-close-btn" id="diff-close-btn">
                    <span data-i18n="diff.exitBtn">返回编辑</span>
                  </button>
                </div>
              </div>
              <div class="doc-diff-body" id="doc-mutation-diff-body"></div>
            </div>
            <div class="doc-whatif-sandbox-bar" id="doc-whatif-sandbox-bar" data-whatif-sandbox-bar="true" hidden></div>
            <div class="obsidian-doc-header" id="obsidian-doc-header">
              <div class="doc-path-line"><svg class="ks-svg-icon mgc-icon" data-mgc="mgc_document_2_line" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z"/><path d="M14 3v5a1 1 0 0 0 1 1h5"/><path d="M8 13h8"/><path d="M8 17h5"/></svg><span id="active-tab-filename">cases/2025-w-partnership.md</span></div>
              <div class="doc-title-row">
                <h1 class="obs-doc-title" id="obs-doc-title">2025 W 合伙立项与止损复盘</h1>
              </div>
              <div class="obs-properties-grid" id="obs-properties-grid"></div>
              <div class="source-manuscript-bar" id="source-manuscript-bar" style="display:none"></div>
              <pre class="obs-raw-yaml-pre" id="obs-raw-yaml-pre"></pre>
            </div>
            <div id="cm6-editor-host"></div>
          </div>

          <!-- View B: Docked Agent Panel (Dimmed + Hijack Onboarding when BYOK unconfigured; full copilot when ready) -->
          <div class="drawer-view drawer-view-agent" id="agent-panel-view" data-agent-subview="chat" data-byok-ready="false">
            <div class="ap-context-bar" id="agent-context-bar"></div>
            <div class="ap-feed" id="agent-chat-feed"></div>

            <!-- MCP-First Hijack / Onboarding View when BYOK Fallback is Unconfigured -->
            <div class="ap-byok-hijack" id="agent-byok-hijack-view" data-byok-hijack-view="mcp-first-onboarding">
              <div class="ap-hijack-sheet">
                <div class="ap-hijack-badge-row">
                  <span class="ap-hijack-status-tag" id="agent-hijack-status-tag" data-i18n="agent.hijackBadge">内置对话模型未开启 · 推荐使用外部 AI 工具</span>
                  <button type="button" class="ks-btn" id="agent-hijack-open-mcp-btn"><span data-i18n="agent.hijackOpenMcp">MCP 接入设置</span></button>
                </div>
                <div class="ap-hijack-title" data-i18n="agent.hijackTitle">连接你常用的 AI 工具，或开启内置对话模型</div>
                <div class="ap-hijack-desc" data-i18n="agent.hijackDesc">推荐将 Claude Code、Cursor 或 Codex CLI 通过 MCP 直接连接到当前项目，无需重复配置密钥；也可以开启内置模型在右侧直接对话。</div>
                <div class="ap-hijack-mcp-list">
                  <div class="ap-hijack-mcp-item">
                    <div class="ap-hijack-mcp-top">
                      <span class="ap-hijack-mcp-name"><i></i><span>Claude Code (推荐)</span></span>
                      <button type="button" class="ks-btn" data-copy-mcp="claude_code"><span data-i18n="agent.copyCmd">复制配置</span></button>
                    </div>
                    <code class="ap-hijack-mcp-cmd">claude mcp add keystave -- ks mcp --vault ./my-vault</code>
                  </div>
                  <div class="ap-hijack-mcp-item">
                    <div class="ap-hijack-mcp-top">
                      <span class="ap-hijack-mcp-name"><i></i><span>Cursor / Windsurf</span></span>
                      <button type="button" class="ks-btn" data-copy-mcp="cursor"><span data-i18n="agent.copyCmd">复制配置</span></button>
                    </div>
                    <code class="ap-hijack-mcp-cmd">{ "mcpServers": { "keystave": { "command": "ks", "args": ["mcp", "--vault", "./my-vault"] } } }</code>
                  </div>
                  <div class="ap-hijack-mcp-item">
                    <div class="ap-hijack-mcp-top">
                      <span class="ap-hijack-mcp-name"><i></i><span>Codex CLI</span></span>
                      <button type="button" class="ks-btn" data-copy-mcp="codex"><span data-i18n="agent.copyCmd">复制配置</span></button>
                    </div>
                    <code class="ap-hijack-mcp-cmd">codex --mcp "ks mcp --vault ./my-vault"</code>
                  </div>
                </div>
                <div class="ap-hijack-fallback-bar">
                  <span class="ap-hijack-fallback-label" data-i18n="agent.hijackFallbackHint">如果你没有使用外部 AI 工具，也可以配置内置模型在右侧直接对话。</span>
                  <button type="button" class="ks-btn cmdk-trigger" id="agent-hijack-open-byok-btn"><span data-i18n="agent.hijackOpenByokBtn">配置内置模型 (BYOK) →</span></button>
                </div>
              </div>
            </div>

            <div class="ap-activity" id="agent-activity-view">
              <div class="ap-activity-head">
                <span data-i18n="agent.activity">活动</span>
                <button type="button" class="ap-follow-toggle active" id="agent-activity-follow-btn"><svg class="ks-svg-icon mgc-icon" data-mgc="mgc_target_line" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="M2 12h2"/><path d="M20 12h2"/></svg><span>自动跟随：开</span></button>
              </div>
              <ul class="ap-activity-list" id="agent-activity-list"></ul>
            </div>
            <div class="ap-composer">
              <div class="ap-popover" id="agent-composer-popover"></div>
              <div class="ap-composer-box">
                <textarea id="agent-composer-input" rows="1" data-i18n-placeholder="agent.composerPlaceholder" placeholder="问点什么，或直接描述发生的事…"></textarea>
                <div class="ap-composer-foot">
                  <div class="ap-composer-tools">
                    <button type="button" class="ap-tool-btn" id="agent-slash-btn" title="/"><svg class="ks-svg-icon mgc-icon" data-mgc="mgc_command_line" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="m14.5 7.5-5 9"/></svg></button>
                    <button type="button" class="ap-tool-btn" id="agent-mention-btn" title="@"><svg class="ks-svg-icon mgc-icon" data-mgc="mgc_at_line" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg></button>
                    <span class="ap-intent-hint intent-ask" id="agent-intent-hint"></span>
                  </div>
                  <div class="ap-composer-right">
                    <div class="ap-model-switcher-popover" id="agent-model-switcher-popover"></div>
                    <button type="button" class="ap-model-pill" id="agent-model-pill" title="点击切换模型或管理连接设置"><svg class="ks-svg-icon mgc-icon" data-mgc="mgc_bot_line" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="7" width="16" height="13" rx="3"/><path d="M12 3v4"/><circle cx="9" cy="13" r="1.2" fill="currentColor"/><circle cx="15" cy="13" r="1.2" fill="currentColor"/><path d="M9 17h6"/></svg><span id="agent-model-pill-label" data-i18n="agent.modelLocal">未开启内置模型</span><span class="ap-model-scope-tag is-unconfigured" id="agent-model-scope-tag">MCP</span></button>
                    <button type="button" class="ap-send-btn" id="agent-send-btn" title="Enter"><svg class="ks-svg-icon mgc-icon" data-mgc="mgc_arrow_up_line" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg></button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  </main>

  <!-- Item 1: Instant Floating Sidebar Hover Tooltip for Full Titles -->
  <div class="ks-sidebar-tooltip" id="ks-sidebar-tooltip" role="tooltip"></div>
  <div class="ks-right-drawer-tooltip" id="ks-right-drawer-tooltip" role="tooltip"></div>

  <!-- Item 3: Large Preferences Modal (Tab 1: 通用 · Tab 2: MCP 接入 (推荐) · Tab 3: 内置模型 (BYOK)) -->
  <div class="ks-modal-backdrop" id="ks-settings-modal" data-slot="dialog" data-settings-size="large" data-ui-library="shadcn-editorial-obsidian" data-zero-left-border-highlight="true" data-active-settings-tab="workspace" data-byok-scope-view="global">
    <div class="ks-modal-card ks-settings-card" data-slot="dialog-content">
      <div class="ks-modal-header" data-slot="dialog-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" data-i18n="settings.modalTitle">偏好设置</span>
          <span class="ks-modal-subtitle" data-i18n="settings.modalSubtitle">管理界面外观、画布视图、MCP 外部 AI 工具接入（推荐）与内置对话模型</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-settings-modal-btn" title="Close (Esc)" aria-label="Close">
          <svg class="ks-svg-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>

      <!-- Top-Level 3-Tab Segmented Navigation (通用 -> MCP 接入 (推荐) -> 内置模型 (BYOK)) -->
      <div class="ks-settings-nav" data-slot="tabs-list" role="tablist" aria-label="Settings Categories">
        <div class="ks-settings-nav-track">
          <span class="ks-settings-nav-slider" aria-hidden="true"></span>
          <button type="button" class="ks-settings-nav-btn active" data-slot="tabs-trigger" data-settings-tab="workspace">
            <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><line x1="4" x2="10" y1="6" y2="6"/><line x1="14" x2="20" y1="6" y2="6"/><circle cx="12" cy="6" r="2"/><line x1="4" x2="14" y1="12" y2="12"/><line x1="18" x2="20" y1="12" y2="12"/><circle cx="16" cy="12" r="2"/><line x1="4" x2="6" y1="18" y2="18"/><line x1="10" x2="20" y1="18" y2="18"/><circle cx="8" cy="18" r="2"/></svg>
            <span data-i18n="settings.tabWorkspace">通用</span>
          </button>
          <button type="button" class="ks-settings-nav-btn" data-slot="tabs-trigger" data-settings-tab="mcp">
            <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_plug_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3v5"/><path d="M15 3v5"/><path d="M6 8h12v4a6 6 0 0 1-6 6 6 6 0 0 1-6-6V8Z"/><path d="M12 18v3"/></svg>
            <span data-i18n="settings.tabMcp">MCP 接入 (推荐)</span>
          </button>
          <button type="button" class="ks-settings-nav-btn" data-slot="tabs-trigger" data-settings-tab="byok">
            <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_bot_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="7" width="16" height="13" rx="3"/><path d="M12 3v4"/><circle cx="9" cy="13" r="1.2" fill="currentColor"/><circle cx="15" cy="13" r="1.2" fill="currentColor"/><path d="M9 17h6"/></svg>
            <span data-i18n="settings.tabByok">内置模型 (BYOK)</span>
          </button>
          <button type="button" class="ks-settings-nav-btn" data-slot="tabs-trigger" data-settings-tab="plugins">
            <svg class="ks-svg-icon mgc-icon" data-mgc="mgc_sparkles_line" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3Z"/></svg>
            <span data-i18n="settings.tabPlugins">插件扩展</span>
          </button>
        </div>
      </div>

      <div class="ks-settings-body">
        <!-- Pane 1: General Preferences (Appearance & Canvas Defaults) -->
        <div class="ks-settings-pane" data-slot="tabs-content" data-settings-pane="workspace">
          <div class="ks-settings-group">
            <div class="ks-settings-group-title" data-i18n="settings.groupGeneral">外观与语言</div>
            <div class="ks-settings-row">
              <div class="ks-settings-label-col">
                <span class="ks-settings-title" data-i18n="settings.langLabel">界面语言</span>
                <span class="ks-settings-desc" data-i18n="settings.langDesc">切换应用菜单、时间轴与操作提示的显示语言</span>
              </div>
              <select id="lang-select" title="Switch Interface Language / 切换语言">
                <option value="zh">简体中文</option>
                <option value="en">English</option>
              </select>
            </div>
          </div>

          <div class="ks-settings-group">
            <div class="ks-settings-group-title" data-i18n="settings.groupSandbox">画布与视图偏好</div>
            <div class="ks-settings-row">
              <div class="ks-settings-label-col">
                <span class="ks-settings-title" data-i18n="settings.layoutLabel">默认排布方式</span>
                <span class="ks-settings-desc" data-i18n="settings.layoutDesc">选择画布中事件、假设与决策卡片的自动排列方式</span>
              </div>
              <select id="settings-layout-select">
                <option value="dag_layered" data-i18n="layout.dag">逻辑层级排列</option>
                <option value="chronological" data-i18n="layout.chrono">时间先后排列</option>
                <option value="radial_hub" data-i18n="layout.radial">核心主题聚合</option>
                <option value="compact_matrix" data-i18n="layout.matrix">紧凑网格平铺</option>
              </select>
            </div>
            <div class="ks-settings-row">
              <div class="ks-settings-label-col">
                <span class="ks-settings-title" data-i18n="settings.edgeIntensityLabel">连线高亮方式</span>
                <span class="ks-settings-desc" data-i18n="settings.edgeIntensityDesc">控制节点之间因果连线在日常浏览时的显示强度</span>
              </div>
              <select id="settings-edge-intensity-select">
                <option value="focus_reactive" data-i18n="settings.edgeFocusReactive">智能高亮关键连线</option>
                <option value="minimal" data-i18n="settings.edgeMinimal">仅显示当前选中连线</option>
                <option value="full" data-i18n="settings.edgeFull">始终显示全部连线</option>
              </select>
            </div>
            <div class="ks-settings-row">
              <div class="ks-settings-label-col">
                <span class="ks-settings-title" data-i18n="settings.paddingLabel">分组区域留白</span>
                <span class="ks-settings-desc" data-i18n="settings.paddingDesc">调整不同文档分组在画布上的间距，避免卡片显得拥挤</span>
              </div>
              <select id="settings-territory-padding-select">
                <option value="spacious" data-i18n="settings.padSpacious">宽松</option>
                <option value="standard" data-i18n="settings.padStandard">适中</option>
                <option value="compact" data-i18n="settings.padCompact">紧凑</option>
              </select>
            </div>
          </div>
        </div>

        <!-- Pane 2: External Agent Integrations (MCP - Recommended) -->
        <div class="ks-settings-pane" data-slot="tabs-content" data-settings-pane="mcp" hidden>
          <div class="ks-byok-effective-strip ks-mcp-runtime-strip" id="settings-mcp-runtime-strip">
            <div class="ks-mcp-runtime-info">
              <span class="ks-mcp-runtime-title" data-i18n="settings.mcpBuiltinTitle">内置 Headless MCP 服务与系统托盘轻量模式</span>
              <span class="ks-mcp-runtime-desc" data-i18n="settings.mcpBuiltinDesc">桌面端已内置完整 Headless MCP 引擎，可一键切换至后台轻量模式常驻系统托盘运行（释放桌面窗口与 3D 渲染资源，仅保留纯 MCP 服务）。</span>
            </div>
            <button type="button" class="ks-btn" id="settings-enter-lightweight-btn" data-ipc="enter_lightweight_mcp_mode">
              <span data-i18n="tray.switchToLightweight">切换为轻量后台模式 (纯 MCP)</span>
            </button>
          </div>
          <div class="ks-settings-group" id="settings-tray-config-group">
            <div class="ks-settings-group-title" data-i18n="settings.trayGroupTitle">系统托盘与项目托管配置</div>
            <div class="ks-settings-row">
              <div class="ks-settings-label-col">
                <span class="ks-settings-title" data-i18n="settings.mcpScopeLabel">MCP 托管项目范围</span>
                <span class="ks-settings-desc" data-i18n="settings.mcpScopeDesc">默认托管全部项目（允许外部 Agent 自主选择目标项目），也可固定锁定到单个项目</span>
              </div>
              <select id="settings-mcp-scope-select" data-ipc="set_mcp_project_scope">
                <option value="all" selected data-i18n="tray.scopeAll">全部项目 (默认 · Agent 自选)</option>
              </select>
            </div>
            <div class="ks-settings-row">
              <div class="ks-settings-label-col">
                <span class="ks-settings-title" data-i18n="settings.trayBadgeModeLabel">托盘图标自定义状态显示</span>
                <span class="ks-settings-desc" data-i18n="settings.trayBadgeModeDesc">自定义系统托盘图标旁显示的状态徽标（默认仅显示干净图标，不显示状态文字）</span>
              </div>
              <select id="settings-tray-badge-mode-select">
                <option value="none" selected data-i18n="settings.trayBadgeNone">不显示状态文字 (仅图标 · 默认)</option>
                <option value="mode" data-i18n="settings.trayBadgeMode">显示运行形态 (桌面 / MCP)</option>
                <option value="mcp_calls" data-i18n="settings.trayBadgeCalls">显示 MCP 调用次数 (MCP·N)</option>
                <option value="stale_nodes" data-i18n="settings.trayBadgeStale">显示待重验节点提醒 (!N)</option>
                <option value="project" data-i18n="settings.trayBadgeProject">显示当前托管项目简称</option>
              </select>
            </div>
            <div class="ks-settings-row">
              <div class="ks-settings-label-col">
                <span class="ks-settings-title" data-i18n="settings.trayMenuStatusLabel">托盘菜单顶部状态行</span>
                <span class="ks-settings-desc" data-i18n="settings.trayMenuStatusDesc">是否在系统托盘下拉菜单顶部额外展示运行状态与认识论法庭节点统计</span>
              </div>
              <select id="settings-tray-menu-status-select">
                <option value="off" selected data-i18n="settings.trayMenuStatusOff">隐藏状态行 (极简菜单 · 默认)</option>
                <option value="on" data-i18n="settings.trayMenuStatusOn">显示运行与节点状态摘要</option>
              </select>
            </div>
          </div>
          <div class="ks-mcp-intro">
            <span class="ks-mcp-intro-title" data-i18n="settings.mcpSection">连接你正在使用的 AI 工具（推荐）</span>
            <span class="ks-mcp-intro-desc" data-i18n="settings.mcpDesc">无需在应用内重复填写 API Key，复制下方命令或配置即可让外部 AI 助手直接读写当前项目文档。</span>
          </div>
          <div class="ks-mcp-row">
            <div class="ks-mcp-row-head">
              <div class="ks-mcp-meta">
                <span class="ks-mcp-name">Claude Code</span>
                <span class="ks-mcp-hint" data-i18n="settings.mcpHintClaude">在终端运行以下命令完成连接</span>
              </div>
              <span class="ks-mcp-actions">
                <button type="button" class="ks-btn" data-copy-mcp="claude_code"><span data-i18n="agent.copyCmd">复制配置</span></button>
              </span>
            </div>
            <code class="ks-mcp-code">claude mcp add keystave -- ks mcp --vault ./my-vault</code>
          </div>
          <div class="ks-mcp-row">
            <div class="ks-mcp-row-head">
              <div class="ks-mcp-meta">
                <span class="ks-mcp-name">Cursor / Windsurf</span>
                <span class="ks-mcp-hint" data-i18n="settings.mcpHintCursor">粘贴到 Cursor 或 Windsurf 的 mcp.json 配置文件中</span>
              </div>
              <span class="ks-mcp-actions">
                <button type="button" class="ks-btn" data-copy-mcp="cursor"><span data-i18n="agent.copyCmd">复制配置</span></button>
              </span>
            </div>
            <code class="ks-mcp-code">{ "mcpServers": { "keystave": { "command": "ks", "args": ["mcp", "--vault", "./my-vault"] } } }</code>
          </div>
          <div class="ks-mcp-row">
            <div class="ks-mcp-row-head">
              <div class="ks-mcp-meta">
                <span class="ks-mcp-name">Codex CLI</span>
                <span class="ks-mcp-hint" data-i18n="settings.mcpHintCodex">在终端启动 Codex CLI 时附加此参数</span>
              </div>
              <span class="ks-mcp-actions">
                <button type="button" class="ks-btn" data-copy-mcp="codex"><span data-i18n="agent.copyCmd">复制配置</span></button>
              </span>
            </div>
            <code class="ks-mcp-code">codex --mcp "ks mcp --vault ./my-vault"</code>
          </div>
          <div class="ks-settings-row">
            <div class="ks-settings-label-col">
              <span class="ks-settings-title" data-i18n="settings.followLabel">画布视角自动跟随</span>
              <span class="ks-settings-desc" data-i18n="settings.followDesc">当外部 AI 工具新增或修改节点时，画布自动平滑聚焦到最新改动位置</span>
            </div>
            <select id="settings-follow-select">
              <option value="on" data-i18n="settings.followOn">开启</option>
              <option value="off" data-i18n="settings.followOff">关闭</option>
            </select>
          </div>
        </div>

        <!-- Pane 3 (Last): Built-in Model (BYOK) -->
        <div class="ks-settings-pane ks-settings-section" id="settings-byok-section" data-slot="tabs-content" data-settings-pane="byok" data-byok-config="global-default-plus-project-override" data-byok-storage="direct-config-toml-multi-model" hidden>
          <!-- 1. Master Switch & Status Strip -->
          <div class="ks-byok-effective-strip">
            <div class="ks-byok-eff-left">
              <i class="ks-live-dot is-disabled" id="byok-effective-dot"></i>
              <div class="ks-byok-eff-route">
                <span id="byok-effective-route-summary">内置 AI 对话助手（当前未开启）</span>
                <span class="ks-byok-eff-url" id="byok-effective-url-summary">如果你没有使用 Claude Code 或 Cursor 等外部工具，可在此开启内置对话模型</span>
              </div>
            </div>
            <div class="ks-byok-eff-right">
              <span class="ks-byok-scope-badge is-disabled" id="settings-byok-effective-badge">未开启</span>
              <span class="ks-sr-only" id="settings-byok-env-status">未填写密钥</span>
              <button type="button" class="ks-byok-enable-toggle-btn" id="byok-enabled-toggle-btn"><span id="byok-enabled-toggle-label" data-i18n="settings.byokEnabledOff">开启内置模型</span></button>
              <input type="checkbox" id="settings-byok-enabled-checkbox" class="ks-sr-only" tabindex="-1" aria-hidden="true" />
            </div>
          </div>

          <!-- 2. Scope Switcher (Global Default vs Current Project) -->
          <div class="ks-byok-scope-switcher" role="tablist" aria-label="BYOK Configuration Scope">
            <span class="ks-byok-scope-slider" aria-hidden="true"></span>
            <button type="button" class="ks-byok-scope-tab active" data-byok-scope-tab="global">
              <span class="ks-byok-scope-tab-title">
                <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8"/><path d="M3.6 15h16.8"/><path d="M12 3a14.5 14.5 0 0 0 0 18"/><path d="M12 3a14.5 14.5 0 0 1 0 18"/></svg>
                <span data-i18n="settings.byokScopeGlobal">全局默认配置</span>
              </span>
              <span class="ks-byok-scope-tab-tag is-global" data-i18n="settings.byokScopeGlobalTag">所有项目通用</span>
              <span class="ks-byok-scope-tab-meta" id="byok-scope-global-summary"></span>
            </button>

            <button type="button" class="ks-byok-scope-tab" data-byok-scope-tab="project">
              <span class="ks-byok-scope-tab-title">
                <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>
                <span data-i18n="settings.byokScopeProject">当前项目配置</span>
                <code id="byok-scope-project-id">2025-risk-audit</code>
              </span>
              <span class="ks-byok-scope-tab-tag" id="byok-scope-project-tag">使用全局</span>
              <span class="ks-byok-scope-tab-meta" id="byok-scope-project-summary"></span>
            </button>
          </div>

          <!-- Hidden checkbox kept synced for backward test & programmatic compatibility -->
          <input type="checkbox" id="settings-byok-override-checkbox" class="ks-sr-only" tabindex="-1" aria-hidden="true" />

          <!-- 3. Project Routing Policy Row (Only visible when Scope == Project) -->
          <div class="ks-byok-project-policy-bar" id="byok-project-policy-bar" style="display:none">
            <div class="ks-settings-label-col">
              <span class="ks-settings-title" data-i18n="settings.byokPolicyRowLabel">当前项目模型设置</span>
              <span class="ks-settings-desc" data-i18n="settings.byokPolicyRowDesc">选择沿用全局默认配置，或为当前项目单独指定服务商与模型</span>
            </div>
            <div class="ks-byok-policy-switch">
              <button type="button" class="ks-byok-policy-btn active" data-byok-proj-policy="inherit">
                <i class="ks-byok-policy-dot"></i>
                <span data-i18n="settings.byokPolicyInherit">使用全局默认</span>
              </button>
              <button type="button" class="ks-byok-policy-btn" data-byok-proj-policy="custom">
                <i class="ks-byok-policy-dot"></i>
                <span data-i18n="settings.byokPolicyCustom">为此项目单独设置</span>
              </button>
            </div>
          </div>

          <!-- 4A. Read-Only Inherited Snapshot View (Visible when Scope == Project & Policy == Inherit) -->
          <div class="ks-byok-inherited-card" id="byok-project-inherited-card" style="display:none">
            <div class="ks-byok-inherited-head">
              <span class="ks-byok-inherited-title">
                <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                <span data-i18n="settings.byokInheritedCardTitle">当前项目正在使用全局默认配置</span>
              </span>
              <button type="button" class="ks-btn" id="byok-jump-global-btn"><span data-i18n="settings.byokJumpGlobalBtn">修改全局默认配置 →</span></button>
            </div>
            <div class="ks-byok-inherited-grid">
              <div class="ks-byok-kv-cell">
                <span class="ks-byok-kv-label" data-i18n="settings.byokProvider">模型服务商</span>
                <span class="ks-byok-kv-val" id="byok-inherit-val-provider">OpenAI 兼容服务</span>
              </div>
              <div class="ks-byok-kv-cell">
                <span class="ks-byok-kv-label" data-i18n="settings.byokModel">可用模型</span>
                <span class="ks-byok-kv-val" id="byok-inherit-val-model">qwen2.5:14b</span>
              </div>
              <div class="ks-byok-kv-cell">
                <span class="ks-byok-kv-label" data-i18n="settings.byokBaseUrl">接口地址</span>
                <span class="ks-byok-kv-val" id="byok-inherit-val-url">http://127.0.0.1:11434/v1</span>
              </div>
              <div class="ks-byok-kv-cell">
                <span class="ks-byok-kv-label" data-i18n="settings.byokApiKeyLabel">API Key 密钥</span>
                <span class="ks-byok-kv-val" id="byok-inherit-val-env">未填写（本地免密服务可留空）</span>
              </div>
            </div>
            <div class="ks-byok-inherited-note" id="byok-inherited-status-note">
              当前项目直接沿用全局默认设置。如需为这个项目单独指定其他服务商或模型，请点击上方「为此项目单独设置」。
            </div>
          </div>

          <!-- 4B. Endpoint Form Section (Visible when Scope == Global OR (Scope == Project & Policy == Custom)) -->
          <div class="ks-byok-card" id="byok-endpoint-editor-card">
            <div class="ks-byok-editor-head">
              <span class="ks-byok-editor-title" id="byok-editor-scope-title">服务商与模型参数（对所有项目默认生效）</span>
              <button type="button" class="ks-btn" id="byok-copy-from-global-btn" style="display:none">
                <span data-i18n="settings.byokCopyFromGlobal">复制全局配置作为起点</span>
              </button>
            </div>

            <!-- Single Clean 3-Provider Selector (OpenAI-Compatible / OpenAI / Anthropic) -->
            <div class="ks-byok-provider-cards" id="byok-provider-preset-cards" data-slot="segmented-control">
              <button type="button" class="ks-provider-preset-btn active" data-provider-preset="openai-compatible">
                <span class="ks-provider-preset-name" data-i18n="settings.providerCompatTitle">OpenAI 兼容服务</span>
                <span class="ks-provider-preset-sub" data-i18n="settings.providerCompatSub">Ollama / DeepSeek / 硅基流动 / 第三方或本地接口</span>
              </button>
              <button type="button" class="ks-provider-preset-btn" data-provider-preset="openai">
                <span class="ks-provider-preset-name" data-i18n="settings.providerOpenaiTitle">OpenAI</span>
                <span class="ks-provider-preset-sub" data-i18n="settings.providerOpenaiSub">GPT-4.1 / o3 / o4-mini 官方接口</span>
              </button>
              <button type="button" class="ks-provider-preset-btn" data-provider-preset="anthropic">
                <span class="ks-provider-preset-name" data-i18n="settings.providerAnthropicTitle">Anthropic</span>
                <span class="ks-provider-preset-sub" data-i18n="settings.providerAnthropicSub">Claude Sonnet / Opus 官方接口</span>
              </button>
            </div>

            <!-- Hidden select kept synced for programmatic & test compatibility (never rendered as a duplicate dropdown) -->
            <select id="settings-byok-provider-select" class="ks-sr-only" tabindex="-1" aria-hidden="true">
              <option value="openai-compatible">OpenAI 兼容服务</option>
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic</option>
            </select>

            <div class="ks-byok-grid">
              <div class="ks-byok-field">
                <span class="ks-byok-field-label" data-i18n="settings.byokBaseUrl">接口地址 (Base URL)</span>
                <input type="text" id="settings-byok-baseurl-input" placeholder="http://127.0.0.1:11434/v1" value="http://127.0.0.1:11434/v1" />
              </div>
              <div class="ks-byok-field">
                <span class="ks-byok-field-label" data-i18n="settings.byokApiKeyLabel">API Key 密钥</span>
                <input type="password" id="settings-byok-apikey-input" placeholder="输入 sk-... 密钥，本地免密服务可留空" autocomplete="off" />
                <input type="hidden" id="settings-byok-keyenv-input" value="" />
              </div>
              <div class="ks-byok-field span-2">
                <div class="ks-byok-field-head">
                  <span class="ks-byok-field-label" data-i18n="settings.byokModel">可用模型（点击已添加的模型即可设为当前默认）</span>
                </div>
                <div class="ks-byok-models-chips" id="byok-models-chip-list"></div>
                <div class="ks-byok-models-add-row">
                  <select id="byok-catalog-model-select" title="从常用模型列表快速选择添加"></select>
                  <input type="text" id="settings-byok-model-input" placeholder="输入模型名称，如 qwen2.5:14b / deepseek-chat / gpt-4.1" value="qwen2.5:14b" />
                  <button type="button" class="ks-btn" id="byok-add-model-btn"><span data-i18n="settings.byokAddModelBtn">+ 添加模型</span></button>
                </div>
              </div>
            </div>
          </div>

          <!-- 5. Action Footer -->
          <div class="ks-byok-foot">
            <span class="ks-byok-target-path">
              <span data-i18n="settings.byokTargetFile">所有设置与密钥仅保存在本机，不会上传云端</span>
              <code id="byok-target-file-code" class="ks-sr-only">.keystave/config.toml</code>
            </span>
            <button type="button" class="ks-btn cmdk-trigger" id="settings-byok-save-btn"><span id="settings-byok-save-label" data-i18n="settings.byokSaveBtn">保存设置</span></button>
          </div>
        </div>

        <!-- Pane 4: Plugin-First Extensions & URL Third-Party Loader -->
        <div class="ks-settings-pane ks-settings-section" id="settings-plugins-section" data-slot="tabs-content" data-settings-pane="plugins" data-plugin-manager="url-loader-and-registry" hidden>
          <div class="ks-byok-effective-strip ks-plugins-master-strip" id="plugins-third-party-master-strip">
            <div class="ks-plugins-master-info">
              <span class="ks-plugins-master-title" data-i18n="settings.pluginsThirdPartyTitle">允许加载第三方插件</span>
              <span class="ks-plugins-master-desc" data-i18n="settings.pluginsThirdPartyDesc">开启后可从指定 URL 链接动态加载并挂载第三方扩展插件（支持左侧栏、底部栏、右侧抽屉与画布联动）。</span>
            </div>
            <div class="ks-plugins-master-actions">
              <span class="ks-byok-scope-badge" data-slot="badge" id="plugins-third-party-status-badge"><span class="ks-badge-dot" data-slot="badge-dot"></span><span id="plugins-third-party-status-text">已关闭</span></span>
              <button type="button" class="ks-byok-enable-toggle-btn" data-slot="switch" id="plugins-third-party-toggle-btn" aria-pressed="false">
                <span class="ks-toggle-track"><span class="ks-toggle-thumb"></span></span>
                <span id="plugins-third-party-toggle-label" data-i18n="settings.pluginsEnableThirdParty">开启第三方加载</span>
              </button>
              <input type="checkbox" id="settings-plugins-third-party-checkbox" class="ks-sr-only" tabindex="-1" aria-hidden="true" />
            </div>
          </div>

          <div class="ks-plugins-url-loader-bar" id="plugins-url-loader-bar" data-third-party-ready="false">
            <div class="ks-plugins-url-row">
              <input type="url" class="ks-input" id="plugin-install-url-input" data-slot="input" placeholder="https://plugins.keystave.dev/causal-heatmap-plugin.js" />
              <button type="button" class="ks-btn cmdk-trigger" id="plugin-install-url-btn" data-slot="button"><span data-i18n="settings.pluginsInstallFromUrl">从链接加载</span></button>
            </div>
            <div class="ks-plugins-preset-row">
              <span class="ks-plugins-preset-label" data-i18n="settings.pluginsQuickPresets">快速填入示例链接：</span>
              <button type="button" class="ks-btn ks-plugin-preset-url-btn" data-preset-plugin-url="https://plugins.keystave.dev/causal-heatmap-plugin.js">causal-heatmap-plugin.js</button>
              <button type="button" class="ks-btn ks-plugin-preset-url-btn" data-preset-plugin-url="https://plugins.keystave.dev/evidence-matrix-plugin.js">evidence-matrix-plugin.js</button>
            </div>
          </div>

          <div class="ks-plugins-registry-list" id="settings-plugins-list"></div>
        </div>
      </div>
    </div>
  </div>

  <div class="ai-convert-confirm-popover" id="ai-convert-confirm-popover" role="dialog" aria-modal="false" data-confirm-open="false" hidden></div>

  <!-- Create New Project Modal -->
  <div class="ks-modal-backdrop" id="create-project-modal" data-project-mode-selector="humanistic-cards" data-active-theme-tab="universal">
    <form class="ks-modal-card" id="create-project-form">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" data-i18n="modal.newProjTitle">新建项目</span>
          <span class="ks-modal-subtitle" data-i18n="modal.newProjSubtitle">创建独立的项目空间，管理文档、时间演进与平行推演</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-project-modal-btn" title="Close (Esc)" aria-label="Close">
          <svg class="ks-svg-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>
      <div class="ks-form-field">
        <span data-i18n="modal.projMode">适用场景（按主题分类选择思维脉络，通用场景支持混用全部标签与自由衍生）</span>
        <div class="ks-proj-theme-tabs" id="new-proj-theme-tabs" role="tablist" aria-label="适用场景主题分类">
          <span class="ks-proj-theme-slider" aria-hidden="true"></span>
          <button type="button" class="ks-proj-theme-tab active" role="tab" aria-selected="true" data-proj-theme-tab="universal">
            <svg class="ks-svg-icon ks-proj-theme-tab-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
            <span data-i18n="mode.tabUniversal">通用全景</span>
          </button>
          <button type="button" class="ks-proj-theme-tab" role="tab" aria-selected="false" data-proj-theme-tab="humanistic">
            <svg class="ks-svg-icon ks-proj-theme-tab-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="3.5"/><path d="M2.5 20c0-3.2 2.9-5.5 6.5-5.5s6.5 2.3 6.5 5.5"/><circle cx="17" cy="8.5" r="2.8"/><path d="M16.5 14.8c2.6.4 4.5 2.2 4.5 5.2"/></svg>
            <span data-i18n="mode.tabHumanistic">修身与识人</span>
          </button>
          <button type="button" class="ks-proj-theme-tab" role="tab" aria-selected="false" data-proj-theme-tab="strategy">
            <svg class="ks-svg-icon ks-proj-theme-tab-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></svg>
            <span data-i18n="mode.tabStrategy">筹划与求真</span>
          </button>
          <button type="button" class="ks-proj-theme-tab" role="tab" aria-selected="false" data-proj-theme-tab="creative">
            <svg class="ks-svg-icon ks-proj-theme-tab-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
            <span data-i18n="mode.tabCreative">思想与叙事</span>
          </button>
        </div>
        <div class="ks-proj-mode-grid" id="new-proj-mode-cards" role="radiogroup" aria-label="适用场景">
          <button type="button" class="ks-proj-mode-card is-full-span active" role="radio" aria-checked="true" data-proj-mode-card="universal_core" data-proj-theme-group="universal">
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.universalCore">全维通用 · 个人万象记录</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.universalEntity">@人物/地点/领域 · 支持自定义标签</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.universalDesc">不设限的个人主库，记录自身遇到的所有事件、思考与决定；支持混用全部专项标签，或直接写 [自定义词] 衍生任意新场景</div>
            <div class="ks-mode-chain-row" aria-label="5-layer semantic node tags">
              <span class="ks-mode-tag-pill l1">记录</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">剖析</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">灵感</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">定夺</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">准则</span>
            </div>
          </button>

          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="decision_os" data-proj-theme-group="humanistic" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.decisionOs">知行破局 · 习惯与心智重塑</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.decisionOsEntity">@习惯/技能/触发点</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.decisionOsDesc">攻克自身弱点、改掉坏习惯、刻意练习某项能力，走“抓痛点→找盲区→做小步实验→内化习惯”的破局闭环</div>
            <div class="ks-mode-chain-row" aria-label="5-layer semantic node tags">
              <span class="ks-mode-tag-pill l1">痛点</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">盲区</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">实验</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">验证</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">内化</span>
            </div>
          </button>

          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="relationship_bond" data-proj-theme-group="humanistic" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="3.5"/><path d="M2.5 20c0-3.2 2.9-5.5 6.5-5.5s6.5 2.3 6.5 5.5"/><circle cx="17" cy="8.5" r="2.8"/><path d="M16.5 14.8c2.6.4 4.5 2.2 4.5 5.2"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.relationshipBond">观人于微 · 关系经营与识人</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.relationshipEntity">@人物/圈层/阶段</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.relationshipDesc">通过长期的言行细节看清品性底色，在伴侣、挚友、重要合作者之间把控交往分寸与边界</div>
            <div class="ks-mode-chain-row" aria-label="5-layer semantic node tags">
              <span class="ks-mode-tag-pill l1">言行</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">底色</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">磨合</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">分寸</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">识人经</span>
            </div>
          </button>

          <button type="button" class="ks-proj-mode-card is-full-span" role="radio" aria-checked="false" data-proj-mode-card="kinship_chronicle" data-proj-theme-group="humanistic" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M12 7.5v4.5"/><path d="M6 16.5v-2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.kinshipChronicle">家族寻根 · 口述史与人物立传</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.kinshipEntity">@家人/辈分/故地</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.kinshipDesc">抢救式记录长辈口述历史、老照片史料、考证家族疑云、梳理几代人迁徙与命运脉络</div>
            <div class="ks-mode-chain-row" aria-label="5-layer semantic node tags">
              <span class="ks-mode-tag-pill l1">口述</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">渊源</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">疑云</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">考证</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">家训</span>
            </div>
          </button>

          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="venture_decision" data-proj-theme-group="strategy" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="M7 21h10"/><path d="M12 3v18"/><path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.ventureDecision">筹划博弈 · 商业与财富操盘</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.ventureEntity">@项目/标的/对手方</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.ventureDesc">专为创业立项、商业谈判、资产配置/投资交易与重大利益博弈设计，盯住局势筹码、变数与止损纪律</div>
            <div class="ks-mode-chain-row" aria-label="5-layer semantic node tags">
              <span class="ks-mode-tag-pill l1">局势</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">推演</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">变数</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">拍板</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">纪律</span>
            </div>
          </button>

          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="research_inquiry" data-proj-theme-group="strategy" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/><path d="M11 8v6"/><path d="M8 11h6"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.researchInquiry">抽丝剥茧 · 深度背调与求真</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.researchEntity">@主体/信源/维度</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.researchDesc">如侦探般做深度调查与求真（寻医问药、买房移居背调、行业尽调、复杂事件查清真相），用新线索排雷证伪</div>
            <div class="ks-mode-chain-row" aria-label="5-layer semantic node tags">
              <span class="ks-mode-tag-pill l1">线索</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">推论</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">疑点</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">定论</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">模型</span>
            </div>
          </button>

          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="knowledge_inquiry" data-proj-theme-group="creative" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.knowledgeInquiry">格物致知 · 读书与思想碰撞</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.inquiryEntity">@著作/命题/作者</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.inquiryDesc">经典精读、哲学/历史思辨、跨书观点交锋与个人通识思维模型构建</div>
            <div class="ks-mode-chain-row" aria-label="5-layer semantic node tags">
              <span class="ks-mode-tag-pill l1">摘录</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">思辨</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">存疑</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">新解</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">通识</span>
            </div>
          </button>

          <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-proj-mode-card="narrative_engine" data-proj-theme-group="creative" hidden>
            <div class="ks-proj-mode-card-head">
              <span class="ks-proj-mode-title-wrap">
                <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" x2="2" y1="8" y2="22"/><line x1="17.5" x2="9" y1="15" y2="15"/></svg>
                <span class="ks-proj-mode-title" data-i18n="mode.narrativeEngine">造物叙事 · 故事与世界观构建</span>
              </span>
              <span class="ks-proj-mode-entity-pill" data-i18n="mode.narrativeEntity">@角色/阵营/地点</span>
            </div>
            <div class="ks-proj-mode-card-desc" data-i18n="mode.narrativeDesc">长篇小说、剧本大纲、多线人物命运交织与跨章节草蛇灰线伏笔回收</div>
            <div class="ks-mode-chain-row" aria-label="5-layer semantic node tags">
              <span class="ks-mode-tag-pill l1">设定</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l2">伏笔</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l3">脑洞</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l4">名场面</span>
              <span class="ks-mode-chain-arrow">→</span>
              <span class="ks-mode-tag-pill l5">法则</span>
            </div>
          </button>
        </div>
        <select id="new-proj-mode" class="ks-sr-only" tabindex="-1" aria-hidden="true">
          <option value="universal_core" selected data-i18n="mode.universalCore">全维通用 · 个人万象记录</option>
          <option value="decision_os" data-i18n="mode.decisionOs">知行破局 · 习惯与心智重塑</option>
          <option value="self_mastery" data-i18n="mode.decisionOs">知行破局 · 习惯与心智重塑</option>
          <option value="relationship_bond" data-i18n="mode.relationshipBond">观人于微 · 关系经营与识人</option>
          <option value="kinship_chronicle" data-i18n="mode.kinshipChronicle">家族寻根 · 口述史与人物立传</option>
          <option value="venture_decision" data-i18n="mode.ventureDecision">筹划博弈 · 商业与财富操盘</option>
          <option value="research_inquiry" data-i18n="mode.researchInquiry">抽丝剥茧 · 深度背调与求真</option>
          <option value="knowledge_inquiry" data-i18n="mode.knowledgeInquiry">格物致知 · 读书与思想碰撞</option>
          <option value="narrative_engine" data-i18n="mode.narrativeEngine">造物叙事 · 故事与世界观构建</option>
        </select>
      </div>
      <div class="ks-form-field" id="new-proj-import-md-field">
        <span data-i18n="modal.projImportMdLabel">批量导入文件或目录（可选 · 支持多个 .md、文件夹及图片等附件兼容）</span>
        <div class="ks-import-md-bar" id="new-proj-import-md-zone" data-batch-import="files-and-directory" data-asset-compat="md,image,document,data,binary">
          <input type="file" id="new-proj-import-md-input" class="ks-sr-only" accept=".md,.markdown,.txt,.png,.jpg,.jpeg,.webp,.svg,.pdf,.csv,.json,text/markdown,text/plain,*/*" multiple tabindex="-1" aria-hidden="true" />
          <input type="file" id="new-proj-import-dir-input" class="ks-sr-only" webkitdirectory directory multiple tabindex="-1" aria-hidden="true" />
          <button type="button" class="ks-btn ks-import-md-btn" id="new-proj-import-md-btn">
            <svg class="ks-svg-icon" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/></svg>
            <span data-i18n="modal.projImportMdBtn">选择多个文件</span>
          </button>
          <button type="button" class="ks-btn ks-import-md-btn" id="new-proj-import-dir-btn">
            <svg class="ks-svg-icon" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.8a2 2 0 0 1 1.6.8l1.2 1.6a1 1 0 0 0 .8.4h5.6A2.5 2.5 0 0 1 21 9.3v8.2a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11Z"/></svg>
            <span data-i18n="modal.projImportDirBtn">选择目录导入</span>
          </button>
          <span class="ks-import-md-status" id="new-proj-import-md-status" data-i18n="modal.projImportMdEmpty">支持拖拽或选择多个 .md 文件 / 整个目录导入，应用内将使用 AI 自动转化为结构化卷宗（并兼容图片等非 MD 附件）</span>
          <button type="button" class="ks-btn ks-import-md-clear-btn" id="new-proj-import-md-clear-btn" hidden>
            <span data-i18n="modal.projImportMdClear">清除</span>
          </button>
        </div>
        <div class="ks-import-file-list" id="new-proj-import-file-list" hidden></div>
      </div>
      <label class="ks-form-field">
        <span data-i18n="modal.projName">项目名称</span>
        <input type="text" id="new-proj-name" placeholder="例如：2026 个人万象主库与人生复盘" value="2026 个人万象主库与人生复盘" required />
      </label>
      <label class="ks-form-field">
        <span data-i18n="modal.projId">项目标识</span>
        <input type="text" id="new-proj-id" placeholder="e.g. proj-2026-life-panorama" value="proj-2026-life-panorama" required />
      </label>
      <label class="ks-form-field">
        <span data-i18n="modal.projDesc">项目简介</span>
        <input type="text" id="new-proj-desc" placeholder="例如：不设限记录个人经历的所有重要事件、思考、关系与决策，沉淀长期经验准则" value="不设限记录个人经历的所有重要事件、思考、关系与决策，沉淀长期经验准则" />
      </label>
      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" id="cancel-project-modal-btn"><span data-i18n="modal.cancelBtn">取消</span></button>
        <button type="submit" class="ks-modal-submit-btn"><span data-i18n="modal.createBtn">创建并进入项目</span></button>
      </div>
    </form>
  </div>

  <!-- AI Auto-Conversion & Overwrite Confirmation Modal (#ai-convert-overwrite-modal) -->
  <div class="ks-modal-backdrop" id="ai-convert-overwrite-modal" data-ai-convert-dialog="true">
    <div class="ks-modal-card" id="ai-convert-overwrite-card">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" data-i18n="modal.aiConvertTitle">AI 自动转化源文件</span>
          <span class="ks-modal-subtitle" data-i18n="modal.aiConvertSubtitle">将项目内的源文件 (sources/*.md) 与关联附件通过 AI 自动转化为结构化因果卷宗 (cases/*.md)</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-ai-convert-modal-btn" title="Close (Esc)" aria-label="Close">
          <svg class="ks-svg-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>
      <div class="ks-ai-convert-warning" id="ai-convert-overwrite-warning">
        <span data-i18n="modal.aiConvertOverwriteHint">检测到部分目标结构化卷宗已存在。继续转化将覆盖已有同名卷宗（覆盖前会自动记入变更历史，可随时一键撤回）。</span>
      </div>
      <div class="ks-import-md-bar" id="ai-convert-batch-import-bar">
        <button type="button" class="ks-btn ks-import-md-btn" id="ai-convert-import-files-btn">
          <span data-i18n="modal.aiConvertAddFilesBtn">+ 追加导入文件</span>
        </button>
        <button type="button" class="ks-btn ks-import-md-btn" id="ai-convert-import-dir-btn">
          <span data-i18n="modal.aiConvertAddDirBtn">+ 追加导入目录</span>
        </button>
      </div>
      <div class="ks-ai-convert-target-list" id="ai-convert-target-list"></div>
      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" id="cancel-ai-convert-modal-btn"><span data-i18n="modal.cancelBtn">取消</span></button>
        <button type="button" class="ks-btn" id="skip-overwrite-ai-convert-btn"><span data-i18n="modal.aiConvertSkipBtn">仅转化未生成文件</span></button>
        <button type="button" class="ks-modal-submit-btn" id="confirm-overwrite-ai-convert-btn"><span data-i18n="modal.aiConvertOverwriteBtn">覆盖并重新 AI 转化</span></button>
      </div>
    </div>
  </div>

  <!-- Export Project & Documents Modal (#export-project-modal) -->
  <div class="ks-modal-backdrop" id="export-project-modal" data-export-dialog="true" data-export-multi-file="true" data-export-asset-compat="true">
    <div class="ks-modal-card" id="export-project-card">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" data-i18n="modal.exportTitle">批量导出项目与源文件</span>
          <span class="ks-modal-subtitle" data-i18n="modal.exportSubtitle">支持仅导出原始源文件 (sources/*.md)，或连同结构化卷宗、经验准则与非 MD 附件资源一并多文件导出</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-export-modal-btn" title="Close (Esc)" aria-label="Close">
          <svg class="ks-svg-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>
      <div class="ks-export-summary-strip" id="export-project-summary"></div>
      <div class="ks-export-scope-grid" id="export-scope-cards" role="radiogroup">
        <button type="button" class="ks-proj-mode-card active" role="radio" aria-checked="true" data-export-scope="sources_only">
          <div class="ks-proj-mode-card-head">
            <span class="ks-proj-mode-title-wrap">
              <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z"/><path d="M14 3v5a1 1 0 0 0 1 1h5"/></svg>
              <span class="ks-proj-mode-title" data-i18n="modal.exportSourcesOnly">仅导出源文件 (sources/*.md)</span>
            </span>
          </div>
          <div class="ks-proj-mode-card-desc" data-i18n="modal.exportSourcesOnlyDesc">仅导出原始 Markdown 源文件，不包含 AI 衍生卷宗与图谱元数据，保持纯粹的原始笔记目录</div>
        </button>
        <button type="button" class="ks-proj-mode-card" role="radio" aria-checked="false" data-export-scope="project_bundle">
          <div class="ks-proj-mode-card-head">
            <span class="ks-proj-mode-title-wrap">
              <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>
              <span class="ks-proj-mode-title" data-i18n="modal.exportAllDocs">整体导出项目包 (含源文件以外内容)</span>
            </span>
          </div>
          <div class="ks-proj-mode-card-desc" data-i18n="modal.exportAllDocsDesc">按目录结构批量导出源文件 (sources/)、结构化因果卷宗 (cases/)、经验准则 (principles/) 及非 MD 附件资源</div>
        </button>
        <button type="button" class="ks-proj-mode-card is-full-span" role="radio" aria-checked="false" data-export-scope="active_doc">
          <div class="ks-proj-mode-card-head">
            <span class="ks-proj-mode-title-wrap">
              <svg class="ks-svg-icon ks-proj-mode-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              <span class="ks-proj-mode-title" data-i18n="modal.exportActiveDoc">仅导出当前活动文档 (.md)</span>
            </span>
          </div>
          <div class="ks-proj-mode-card-desc" data-i18n="modal.exportActiveDocDesc">单独导出当前编辑器正在打开的文档</div>
        </button>
      </div>
      <div class="ks-export-options-bar" id="export-content-options">
        <label class="ks-export-opt-pill">
          <input type="checkbox" id="export-include-sources-cb" checked />
          <span data-i18n="modal.exportOptSources">包含源文件 (sources/*.md)</span>
        </label>
        <label class="ks-export-opt-pill">
          <input type="checkbox" id="export-include-derived-cb" />
          <span data-i18n="modal.exportOptDerived">包含源文件以外的结构化内容 (cases/*.md · principles/*.md)</span>
        </label>
        <label class="ks-export-opt-pill">
          <input type="checkbox" id="export-include-assets-cb" checked />
          <span data-i18n="modal.exportOptAssets">包含非 MD 附件与媒体资源 (assets/* · 图片/PDF等兼容)</span>
        </label>
      </div>
      <div class="ks-export-file-list" id="export-file-list-preview"></div>
      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" id="cancel-export-modal-btn"><span data-i18n="modal.cancelBtn">取消</span></button>
        <button type="button" class="ks-btn" id="copy-export-markdown-btn"><span data-i18n="modal.exportCopyBtn">复制清单与内容</span></button>
        <button type="button" class="ks-modal-submit-btn" id="confirm-export-project-btn"><span data-i18n="modal.exportConfirmBtn">批量导出文件</span></button>
      </div>
    </div>
  </div>

  <!-- Unified Create Case / Source Document Modal (#create-doc-modal) -->
  <div class="ks-modal-backdrop" id="create-doc-modal" data-unified-doc-dialog="case,source" data-doc-modal-kind="case">
    <form class="ks-modal-card" id="create-doc-form">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" id="create-doc-modal-title" data-i18n="modal.newDocTitle">新建文档</span>
          <span class="ks-modal-subtitle" id="create-doc-kind-hint" data-i18n="modal.caseHint">自动提取关键节点与关联，并在画布中生成可视化脉络图</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-doc-modal-btn" title="Close (Esc)" aria-label="Close">
          <svg class="ks-svg-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>

      <div class="ks-doc-kind-switch" role="tablist">
        <span class="ks-doc-kind-slider" aria-hidden="true"></span>
        <button type="button" class="ks-doc-kind-tab active" data-doc-kind-tab="case">
          <i class="kind-dot"></i>
          <span data-i18n="modal.kindCaseTab">结构化文档</span>
        </button>
        <button type="button" class="ks-doc-kind-tab" data-doc-kind-tab="source">
          <i class="kind-dot"></i>
          <span data-i18n="modal.kindSourceTab">自由随写与资料</span>
        </button>
      </div>

      <label class="ks-form-field">
        <span data-i18n="modal.docTitleLabel">文档标题</span>
        <input type="text" id="new-doc-title" placeholder="例如：2026 Q4 核心方案推演与风险评估" required />
      </label>

      <label class="ks-form-field">
        <span class="ks-form-field-head">
          <span data-i18n="modal.docSlugLabel">保存路径</span>
          <span class="ks-path-preview-pill" id="new-doc-path-preview">proj-2025-venture/cases/2026-q4-strategy.md</span>
        </span>
        <div class="ks-input-affix-wrap">
          <span class="ks-input-prefix" id="new-doc-path-prefix">proj-2025-venture/cases/</span>
          <input type="text" id="new-doc-slug" placeholder="2026-q4-strategy" required />
          <span class="ks-input-suffix">.md</span>
        </div>
      </label>

      <div class="ks-doc-source-collapse" id="new-doc-source-fields">
        <div class="ks-doc-source-collapse-inner">
          <label class="ks-form-field">
            <span data-i18n="modal.docLinkedCaseLabel">关联目标文档</span>
            <select id="new-doc-linked-case"></select>
          </label>
          <label class="ks-form-field">
            <span data-i18n="modal.docSourceBodyLabel">初始随写或原始记录（可选）</span>
            <textarea id="new-doc-body" rows="3" placeholder="直接在此随手记录会议纪要、访谈原话或未提炼的想法…"></textarea>
          </label>
        </div>
      </div>

      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" id="cancel-doc-modal-btn"><span data-i18n="modal.cancelBtn">取消</span></button>
        <button type="submit" class="ks-modal-submit-btn" id="submit-doc-modal-btn"><span id="submit-doc-modal-label" data-i18n="modal.createCaseBtn">创建文档</span></button>
      </div>
    </form>
  </div>

  <!-- Contextual Counterfactual What-If Creation Modal (#create-whatif-modal) -->
  <div class="ks-modal-backdrop" id="create-whatif-modal" data-whatif-dialog="true">
    <form class="ks-modal-card" id="create-whatif-form">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" data-i18n="whatif.modalTitle">新建假设推演</span>
          <span class="ks-modal-subtitle" data-i18n="whatif.modalSubtitle">从指定节点出发推演「如果当初换一种做法会怎样」，推演过程不会改动原文档，满意后可随时合入主线</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-whatif-modal-btn" title="Close (Esc)" aria-label="Close">
          <svg class="ks-svg-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>
      <label class="ks-form-field">
        <span data-i18n="whatif.pivotLabel">分叉起点节点</span>
        <select id="whatif-pivot-select"></select>
      </label>
      <label class="ks-form-field">
        <span class="ks-form-field-head">
          <span data-i18n="whatif.slugLabel">推演方案标识</span>
          <span class="ks-path-preview-pill" id="whatif-branch-preview">what-if/escrow-guard</span>
        </span>
        <div class="ks-input-affix-wrap">
          <span class="ks-input-prefix">what-if/</span>
          <input type="text" id="whatif-slug-input" placeholder="escrow-guard" value="escrow-guard" required />
        </div>
      </label>
      <label class="ks-form-field">
        <span data-i18n="whatif.hypothesisLabel">假设前提（如果当时…）</span>
        <input type="text" id="whatif-hypothesis-input" placeholder="例如：在签署合作意向书时要求设立三方共管账户与分期止损红线" required />
      </label>
      <label class="ks-form-field">
        <span data-i18n="whatif.decisionLabel">推演行动或预期结论</span>
        <textarea id="whatif-decision-input" rows="2" placeholder="例如：首期仅释放 15% 资金，违约敞口降低 85% 且随时可无损熔断"></textarea>
      </label>
      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" id="cancel-whatif-modal-btn"><span data-i18n="modal.cancelBtn">取消</span></button>
        <button type="submit" class="ks-modal-submit-btn" id="submit-whatif-modal-btn"><span data-i18n="whatif.submitBtn">创建并开始推演</span></button>
      </div>
    </form>
  </div>

  <!-- Interactive Counterfactual Step Modal (#whatif-step-modal) -->
  <div class="ks-modal-backdrop" id="whatif-step-modal" data-whatif-step-dialog="true">
    <form class="ks-modal-card" id="whatif-step-form">
      <div class="ks-modal-header">
        <div class="ks-modal-title-group">
          <span class="ks-modal-title" id="whatif-step-modal-title" data-i18n="whatif.stepModalTitle">继续推演下一步</span>
          <span class="ks-modal-subtitle" id="whatif-step-modal-subtitle" data-i18n="whatif.stepModalSubtitle">在沙盒分支中追加后续因果推演或试算假设证伪，全程不改动原 Markdown 文档</span>
        </div>
        <button type="button" class="ks-modal-close-btn" id="close-whatif-step-btn" title="Close (Esc)" aria-label="Close">
          <svg class="ks-svg-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>
      <div class="whatif-step-branch-context" id="whatif-step-branch-pill"></div>
      <input type="hidden" id="whatif-step-branch-input" value="" />
      <input type="hidden" id="whatif-step-node-id-input" value="" />
      <label class="ks-form-field">
        <span data-i18n="whatif.stepTargetLabel">关联上游或作用目标节点</span>
        <select id="whatif-step-target-select"></select>
      </label>
      <label class="ks-form-field">
        <span data-i18n="whatif.stepRelationLabel">因果关系与极性（可选假设证伪以试算连锁冲击）</span>
        <select id="whatif-step-relation-select">
          <option value="causes" data-i18n="whatif.relCauses">推导产生 (正向 · &lt;- causes)</option>
          <option value="supports" data-i18n="whatif.relSupports">佐证支撑 (正向 · &lt;- supports)</option>
          <option value="depends_on" data-i18n="whatif.relDependsOn">依赖前提 (正向 · -&gt; depends_on)</option>
          <option value="falsifies" data-i18n="whatif.relFalsifies">推翻证伪 (负向 · ! falsifies · 试算连锁待复核)</option>
          <option value="supersedes" data-i18n="whatif.relSupersedes">替代原方案 (负向 · ~ supersedes)</option>
        </select>
      </label>
      <label class="ks-form-field">
        <span data-i18n="whatif.stepTypeLabel">推演步骤类型</span>
        <select id="whatif-step-type-select">
          <option value="decision" data-i18n="whatif.typeDecision">行动决策 [decision]</option>
          <option value="outcome" data-i18n="whatif.typeOutcome">预期结果 [outcome]</option>
          <option value="note" data-i18n="whatif.typeNote">假设推论 [note]</option>
          <option value="fact" data-i18n="whatif.typeFact">推演事件 [fact]</option>
        </select>
      </label>
      <label class="ks-form-field">
        <span data-i18n="whatif.stepContentLabel">推演内容描述</span>
        <textarea id="whatif-step-content-input" rows="3" placeholder="例如：触发共管账户熔断机制，冻结二期打款并启动备选供应商切换" required></textarea>
      </label>
      <div class="ks-modal-footer">
        <button type="button" class="ks-modal-cancel-btn" id="cancel-whatif-step-btn"><span data-i18n="modal.cancelBtn">取消</span></button>
        <button type="submit" class="ks-modal-submit-btn" id="submit-whatif-step-btn"><span id="submit-whatif-step-label" data-i18n="whatif.stepSubmitBtn">写入沙盒推演</span></button>
      </div>
    </form>
  </div>

  <!-- Micro-Animated Toast Container -->
  <div class="ks-toast-container" id="ks-toast-container"></div>

  <script src="/workbench-bundle.js"></script>
</body>
</html>
"##;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_dev_hmr_bundle_override_and_html_injection() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let bridge = TauriHostBridge::open_or_init(tmp.path(), 1440, 900).expect("bridge");

        // 1. Default non-dev config serves static embedded HTML and bundle without HMR script
        let prod_cfg = DevServeConfig::default();
        assert!(!prod_cfg.is_hmr_enabled());
        let (status, ct, html_bytes) =
            dispatch_workbench_request("GET", "/", &[], &bridge, &prod_cfg);
        assert_eq!(status, 200);
        assert_eq!(ct, "text/html; charset=utf-8");
        let prod_html = String::from_utf8(html_bytes).expect("utf8");
        assert!(!prod_html.contains("data-ks-dev-hmr"));

        // 2. Dev config dynamically reads bundle from disk and injects SSE reload client before </body>
        let custom_bundle_path = tmp.path().join("dev-bundle.js");
        std::fs::write(&custom_bundle_path, b"window.__KS_HMR_TEST__ = 1;").expect("write bundle");
        let dev_cfg = DevServeConfig {
            bundle_path: Some(custom_bundle_path.clone()),
            hmr_port: Some(54321),
        };
        assert!(dev_cfg.is_hmr_enabled());

        let (js_status, js_ct, js_bytes) =
            dispatch_workbench_request("GET", "/workbench-bundle.js", &[], &bridge, &dev_cfg);
        assert_eq!(js_status, 200);
        assert_eq!(js_ct, "application/javascript; charset=utf-8");
        assert_eq!(js_bytes, b"window.__KS_HMR_TEST__ = 1;");

        // Updating the file on disk immediately reflects on the next HTTP request without recompiling Rust
        std::fs::write(&custom_bundle_path, b"window.__KS_HMR_TEST__ = 2;").expect("update bundle");
        let (_, _, js_bytes_v2) =
            dispatch_workbench_request("GET", "/workbench-bundle.js", &[], &bridge, &dev_cfg);
        assert_eq!(js_bytes_v2, b"window.__KS_HMR_TEST__ = 2;");

        let (_, _, dev_html_bytes) = dispatch_workbench_request("GET", "/", &[], &bridge, &dev_cfg);
        let dev_html = String::from_utf8(dev_html_bytes).expect("utf8");
        assert!(dev_html.contains(r#"data-ks-dev-hmr="true""#));
        assert!(dev_html.contains("http://127.0.0.1:54321/__ks_hmr"));
        assert!(dev_html.ends_with("</body>\n</html>\n"));
    }

    #[test]
    fn test_brand_wordmark_and_native_icons() {
        assert!(build_keystave_app_window_icon().is_some());
        assert_eq!(brand_icon_bitmaps::KEYSTAVE_TRAY_WIDTH, 64);
        assert_eq!(brand_icon_bitmaps::KEYSTAVE_TRAY_HEIGHT, 36);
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
        assert!(build_keystave_tray_icon(false).is_ok());
        assert!(build_keystave_tray_icon(true).is_ok());
        #[cfg(target_os = "macos")]
        {
            assert_eq!(&APP_ICON_ICNS_BYTES[0..4], b"icns");
            assert!(macos_dock_icon::can_decode_icns(APP_ICON_ICNS_BYTES));
        }
        let tmp = tempfile::tempdir().expect("tempdir");
        let bridge = TauriHostBridge::open_or_init(tmp.path(), 1440, 900).expect("bridge");
        let cfg = DevServeConfig::default();
        let (png_status, png_ct, png_bytes) =
            dispatch_workbench_request("GET", "/icon.png", &[], &bridge, &cfg);
        assert_eq!(png_status, 200);
        assert_eq!(png_ct, "image/png");
        assert_eq!(&png_bytes[0..8], b"\x89PNG\r\n\x1a\n");

        let (ico_status, ico_ct, ico_bytes) =
            dispatch_workbench_request("GET", "/favicon.ico", &[], &bridge, &cfg);
        assert_eq!(ico_status, 200);
        assert_eq!(ico_ct, "image/x-icon");
        assert!(ico_bytes.len() > 1024);

        assert!(OBSIDIAN_SPLIT_IDE_HTML.contains(r#"id="brand-logo""#));
        assert!(OBSIDIAN_SPLIT_IDE_HTML.contains(r#"data-brand-wordmark="optima-flared-humanist""#));
        assert!(OBSIDIAN_SPLIT_IDE_HTML.contains(r#"class="ks-brand-wordmark-svg""#));
        assert!(OBSIDIAN_SPLIT_IDE_HTML.contains(r#"href="/icon.png""#));
    }
}
