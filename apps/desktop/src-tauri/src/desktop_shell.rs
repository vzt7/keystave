//! Tauri v2 desktop shell: the main workbench window, the menu-bar tray, the macOS Dock icon and
//! lightweight mode, which destroys the webview while the vault, MCP endpoints and tray keep running.

#[cfg(target_os = "macos")]
mod macos_termination;
mod window_release;

use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use window_release::{ReleaseGate, ReleasePermit};

use keystave_desktop_tauri::TauriHostBridge;
use serde_json::{json, Value};
use tauri::image::Image;
use tauri::ipc::Channel;
use tauri::tray::TrayIconBuilder;
use tauri::webview::Color;
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, RunEvent, Runtime, State, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};
#[cfg(target_os = "macos")]
use tauri::{LogicalPosition, TitleBarStyle};

use crate::agent_sessions;
use crate::app_updater::{
    self, AppUpdateStatus, UpdateInstallEvent, UpdateInstallOutcome, UpdaterSlot,
};
use crate::brand_icon_bitmaps;
use crate::byok_proxy::{
    self, AgentEnvironmentProbe, ConnectionTest, LlmApi, RelayStreams, StreamOutcome,
};
use crate::mcp_http::{self, McpHttpServer};
use crate::model_catalog::{Catalog, CatalogAction, CatalogResult, EffortCatalog};
use crate::plugin_storage;
use crate::tray_menu::{build_keystave_tray_icon, TrayMenuModel, TrayWindow};

pub const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_ID: &str = "keystave-epistemic-court-tray";
const WINDOW_TITLE: &str = "Keystave";
const APP_ZOOM_MIN: f64 = 0.75;
const APP_ZOOM_MAX: f64 = 1.75;
const APP_ZOOM_DEFAULT: f64 = 1.0;
const SYNC_WEBVIEW_JS: &str = "window.__ksSyncStateFromTray && window.__ksSyncStateFromTray();";
const OPEN_MCP_SETTINGS_JS: &str =
    "window.__ksOpenMcpSettingsFromTray && window.__ksOpenMcpSettingsFromTray();";
const CHECK_UPDATES_FROM_TRAY_JS: &str =
    "window.__ksCheckForUpdatesFromTray && window.__ksCheckForUpdatesFromTray();";

#[derive(Clone, Copy)]
enum WakeAction {
    SyncOnly,
    OpenMcpSettings,
    CheckForUpdates,
}
#[cfg(target_os = "macos")]
const APP_ICON_ICNS_BYTES: &[u8] = include_bytes!("../icons/icon.icns");
/// Overlaid traffic lights, as wry's `inset_traffic_lights` takes them: `x` is the close button's left
/// edge; on macOS 26+ the 14px buttons (23px apart) land with their top at `y - 9`, so y 24 centers
/// them in the HUD's 44px top bar (15–29px) and the zoom button ends at x 78px, which the top bar
/// clears (`[data-window-chrome="mac-overlay"] .topbar-left`).
#[cfg(target_os = "macos")]
const TRAFFIC_LIGHT_POSITION: (f64, f64) = (18.0, 24.0);
/// Tells the HUD, before its scripts run, that this window overlays its title bar (`windowChrome.ts`).
#[cfg(target_os = "macos")]
const WINDOW_CHROME_INIT_JS: &str = "window.__KS_WINDOW_CHROME__ = 'mac-overlay';";

pub struct ShellOptions {
    pub start_lightweight: bool,
    /// Dev-server URL that replaces the embedded `frontendDist` (honoured only in `cfg(dev)` builds).
    pub dev_url: Option<String>,
    pub mcp_server: McpHttpServer,
    pub mcp_listener: TcpListener,
}

struct ShellState {
    bridge: Arc<TauriHostBridge>,
    mcp_http_endpoint: String,
    mcp_http_token: String,
    /// At most one coalesced tray refresh is queued at a time (IPC can arrive per pointer move).
    tray_refresh_pending: AtomicBool,
    /// Last applied tray model; an unchanged model leaves the native menu (and an open menu) alone.
    last_tray_model: Mutex<Option<TrayMenuModel>>,
    /// BYOK replies streaming to the webview, so `byok_proxy_cancel` can stop one.
    relay_streams: Arc<RelayStreams>,
    /// Cached signed release metadata and in-flight install lock for `tauri-plugin-updater`.
    updater_slot: Arc<UpdaterSlot>,
    model_catalog: Arc<Catalog>,
    /// Set right before an in-app update install / restart so the lightweight-mode exit guard allows shutdown.
    allow_exit: Arc<AtomicBool>,
    release_gate: ReleaseGate,
    /// Dropping the sender ends the hidden scheduler's native wakeups.
    extraction_wakeups: Mutex<Option<std::sync::mpsc::Sender<()>>>,
    /// Active UI zoom factor (`0.75..=1.75`), preserved across lightweight-mode window remounts
    /// and used to normalize native DragDrop coordinates into CSS viewport pixels.
    app_zoom: Mutex<f64>,
}

impl ShellState {
    fn current_app_zoom(&self) -> f64 {
        *self
            .app_zoom
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn normalize_app_zoom(factor: f64) -> Result<f64, String> {
    if !factor.is_finite() || factor <= 0.0 {
        return Err("zoom factor must be a positive finite number".to_string());
    }
    let clamped = factor.clamp(APP_ZOOM_MIN, APP_ZOOM_MAX);
    Ok((clamped * 100.0).round() / 100.0)
}

pub fn run(bridge: Arc<TauriHostBridge>, options: ShellOptions) -> anyhow::Result<()> {
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();
    context.package_info_mut().name = WINDOW_TITLE.to_string();
    if let Some(dev_url) = &options.dev_url {
        apply_dev_url(&mut context, dev_url)?;
    }

    let ShellOptions {
        start_lightweight,
        mcp_server,
        mcp_listener,
        ..
    } = options;
    // Lives inside `bridge` until `run` returns, automatically re-arming across project switches.
    if let Err(err) = bridge.watch_vault() {
        eprintln!("[keystave] vault watcher not started: {err:#}");
    }
    let allow_exit = Arc::new(AtomicBool::new(false));
    let allow_exit_for_run = Arc::clone(&allow_exit);
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(menu_with_checked_quit)
        .on_menu_event(|app, event| {
            if event.id().as_ref() == CHECKED_QUIT_ID {
                spawn_shell_task(app.clone(), |app| quit_after_save(app, 0));
            }
        });
    let app = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(TrayClipboard::default())
        .manage(ShellState {
            bridge,
            mcp_http_endpoint: mcp_server.endpoint(),
            mcp_http_token: mcp_server.token().to_string(),
            tray_refresh_pending: AtomicBool::new(false),
            last_tray_model: Mutex::new(None),
            relay_streams: Arc::default(),
            updater_slot: Arc::default(),
            model_catalog: Arc::default(),
            allow_exit,
            release_gate: ReleaseGate::default(),
            extraction_wakeups: Mutex::default(),
            app_zoom: Mutex::new(APP_ZOOM_DEFAULT),
        })
        .invoke_handler(tauri::generate_handler![
            dispatch_ipc,
            ack_window_release,
            snapshot_revisions,
            pick_project_directory,
            embedding_model,
            reveal_in_file_manager,
            list_open_targets,
            open_project_with_target,
            byok_proxy_stream,
            byok_proxy_cancel,
            agent_session_list,
            agent_session_load,
            agent_session_save,
            agent_session_delete,
            plugin_state_load,
            plugin_state_save,
            plugin_state_merge_source_index_consent,
            byok_list_models,
            byok_test_connection,
            byok_catalog_models,
            byok_effort_catalog,
            probe_agent_environment,
            app_update_check,
            app_update_install,
            app_restart,
            set_app_zoom
        ])
        .on_window_event(|window, event| {
            if window.label() != MAIN_WINDOW_LABEL {
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    // Decided off the main thread: reading the flag waits for the bridge lock.
                    spawn_shell_task(window.app_handle().clone(), |app| {
                        if app.state::<ShellState>().bridge.close_to_tray_enabled() {
                            close_to_tray(app);
                        } else {
                            quit_after_save(app, 0);
                        }
                    });
                }
                WindowEvent::DragDrop(drag_event) => {
                    let scale = window.scale_factor().unwrap_or(1.0);
                    let zoom = window
                        .app_handle()
                        .state::<ShellState>()
                        .current_app_zoom()
                        .max(APP_ZOOM_MIN);
                    let payload = match drag_event {
                        DragDropEvent::Enter { paths, position } => {
                            let logical = position.to_logical::<f64>(scale);
                            json!({
                                "phase": "enter",
                                "paths": paths.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>(),
                                "x": logical.x / zoom,
                                "y": logical.y / zoom,
                            })
                        }
                        DragDropEvent::Over { position } => {
                            let logical = position.to_logical::<f64>(scale);
                            json!({
                                "phase": "over",
                                "paths": Vec::<String>::new(),
                                "x": logical.x / zoom,
                                "y": logical.y / zoom,
                            })
                        }
                        DragDropEvent::Drop { paths, position } => {
                            let logical = position.to_logical::<f64>(scale);
                            json!({
                                "phase": "drop",
                                "paths": paths.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>(),
                                "x": logical.x / zoom,
                                "y": logical.y / zoom,
                            })
                        }
                        DragDropEvent::Leave => json!({
                            "phase": "leave",
                            "paths": Vec::<String>::new(),
                            "x": 0.0,
                            "y": 0.0,
                        }),
                        _ => return,
                    };
                    let _ = window.emit("ks://external-file-drop", payload);
                }
                _ => {}
            }
        })
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            macos_termination::install(app.handle())?;
            #[cfg(target_os = "macos")]
            if start_lightweight {
                let _ = crate::macos_dock_icon::apply_process_name(WINDOW_TITLE);
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            } else {
                apply_macos_dock_icon();
            }
            let handle = app.handle().clone();
            let rev_handle = handle.clone();
            app.state::<ShellState>()
                .bridge
                .set_revisions_listener(move |revisions| {
                    emit_host_revisions(&rev_handle, revisions);
                });
            let activity_handle = handle.clone();
            let mcp_server =
                mcp_server.with_rpc_hook(Arc::new(move || notify_mcp_activity(&activity_handle)));
            std::thread::spawn(move || mcp_server.serve(mcp_listener));
            refresh_tray(&handle, if start_lightweight { TrayWindow::Lightweight } else { TrayWindow::Desktop });
            if !start_lightweight {
                mount_main_window(&handle, WakeAction::SyncOnly)?;
            }
            Ok(())
        })
        .build(context)?;

    app.run(move |app, event| {
        if let RunEvent::Exit = event {
            stop_extraction_wakeups(app);
        }
        if let RunEvent::ExitRequested { api, code, .. } = event {
            if !allow_exit_for_run.load(Ordering::Acquire) {
                if is_desktop_mounted(app) {
                    api.prevent_exit();
                    spawn_shell_task(app.clone(), move |app| {
                        quit_after_save(app, code.unwrap_or(0))
                    });
                } else if code.is_none() {
                    // Destroying the last window for tray mode must keep MCP alive.
                    api.prevent_exit();
                }
            }
        }
    });
    Ok(())
}

#[cfg(dev)]
fn apply_dev_url(context: &mut tauri::Context, dev_url: &str) -> anyhow::Result<()> {
    context.config_mut().build.dev_url = Some(dev_url.parse()?);
    Ok(())
}

#[cfg(not(dev))]
fn apply_dev_url(_context: &mut tauri::Context, dev_url: &str) -> anyhow::Result<()> {
    eprintln!(
        "[keystave] ignoring --dev-url {dev_url}: this build embeds its frontend (rebuild with --no-default-features)"
    );
    Ok(())
}

#[tauri::command]
fn ack_window_release(state: State<'_, ShellState>, request_id: String, saved: bool) -> bool {
    state.release_gate.acknowledge(&request_id, saved)
}

fn releases_window(command: &str, payload: &Value) -> bool {
    use keystave_renderer::AppRuntimeMode;
    command == "enter_lightweight_mcp_mode"
        || (command == "set_app_runtime_mode"
            && payload["mode"].as_str().is_some_and(|mode| {
                AppRuntimeMode::from_input(mode) == AppRuntimeMode::HeadlessMcp
            }))
}

/// Front-end IPC entry point: runs a workbench command, applies its shell side effects and
/// returns the refreshed HUD snapshot (the contract `callIpc` in `browserEntry.ts` expects),
/// or an `O(1)` slim payload (`"snapshot_omitted": true`) when `known_revisions` matches.
#[tauri::command]
async fn dispatch_ipc<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, ShellState>,
    command: String,
    payload: Option<Value>,
    known_revisions: Option<keystave_renderer::WorkbenchRevisions>,
) -> Result<Value, String> {
    let bridge = Arc::clone(&state.bridge);
    let payload = payload.unwrap_or_else(|| json!({}));
    if command == "snapshot_revisions" {
        return tauri::async_runtime::spawn_blocking(move || bridge.snapshot_revisions())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("{e:#}"));
    }
    // Request a flush before changing the runtime mode. Waiting here leaves
    // dispatch_ipc available for the editor's nested save_markdown_file.
    let release = if releases_window(&command, &payload) {
        match ReleasePermit::request_async(&app).await {
            Ok(permit) => Some(permit),
            Err(err) => return Ok(ipc_reply(json!({"snapshot_omitted":true}), None, Some(err))),
        }
    } else {
        None
    };
    let (cmd, args) = (command.clone(), payload.clone());
    let (snapshot, answer, error) = tauri::async_runtime::spawn_blocking(move || {
        // A failed command still answers with the current snapshot so the HUD re-syncs; the failure
        // is logged host-side and sent along as `{ snapshot, error }` for callers that report it (`callIpcResult`).
        let (answer, error) =
            match bridge.dispatch_ipc_command_with_revisions(&cmd, args, known_revisions) {
                Ok(value) => (Some(value), None),
                Err(err) => {
                    eprintln!("[keystave] ipc command '{cmd}' failed: {err:#}");
                    (None, Some(format!("{err:#}")))
                }
            };
        let snapshot = match answer.as_ref() {
            Some(schema) if cmd == "project_mode_schema" => {
                Ok(json!({ "snapshot_omitted": true, "result": schema }))
            }
            Some(val) if val.get("snapshot_omitted") == Some(&Value::Bool(true)) => Ok(val.clone()),
            Some(val)
                if (val.get("scene").is_some()
                    || val.get("scene_omitted") == Some(&Value::Bool(true)))
                    && val.get("revisions").is_some() =>
            {
                Ok(val.clone())
            }
            Some(val) if val.get("snapshot").is_some() => Ok(val["snapshot"].clone()),
            _ => {
                if error.is_some() && cmd.starts_with("semantic_recall_") {
                    Ok(json!({ "snapshot_omitted": true }))
                } else if error.is_none() {
                    bridge.dispatch_ipc_command_with_revisions(
                        "snapshot_state",
                        json!({}),
                        known_revisions,
                    )
                } else {
                    bridge.dispatch_ipc_command("snapshot_state", json!({}))
                }
            }
        };
        (snapshot, answer, error)
    })
    .await
    .map_err(|e| e.to_string())?;

    if error.is_none() {
        if let Some(permit) = release {
            spawn_shell_task(app, |app| destroy_for_tray(app, permit));
        } else {
            match command.as_str() {
                "wake_workbench_from_tray" | "set_app_runtime_mode" => {
                    spawn_shell_task(app, |app| wake_or_mount(app, WakeAction::SyncOnly))
                }
                "organizer"
                    if matches!(payload["action"].as_str(), Some("apply" | "resolve_cause")) =>
                {
                    request_tray_refresh(app)
                }
                "snapshot_state"
                | "organizer"
                | "semantic_recall_status"
                | "semantic_recall_set_api_key"
                | "semantic_recall_test"
                | "semantic_recall_sync"
                | "semantic_recall_seeds" => {}
                _ => request_tray_refresh(app),
            }
        }
    }
    let snapshot = snapshot.map_err(|e| e.to_string())?;
    Ok(ipc_reply(snapshot, answer.as_ref(), error))
}

/// Returns the tiny monotonic domain revision counters (`{ scene, files, mutations, config, tray }`)
/// without building or serialising the full `WorkbenchHudSnapshot`.
#[tauri::command]
async fn snapshot_revisions(state: State<'_, ShellState>) -> Result<Value, String> {
    let bridge = Arc::clone(&state.bridge);
    tauri::async_runtime::spawn_blocking(move || bridge.snapshot_revisions())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))
}

/// What `dispatch_ipc` answers: the fresh snapshot alone, `{ snapshot_omitted: true, ... }`, or
/// `{ snapshot, result?, error? }`. `result` is the command's own answer when it returns one next
/// to a snapshot (`agent_tool_call` → `AgentToolOutcome::result`, `dispatch_builtin_mcp_rpc` →
/// `BuiltinMcpDispatchResult::rpc_response`, `submit_cmd_k_dump` → `CmdKDumpResult::upsert`).
fn ipc_reply(snapshot: Value, answer: Option<&Value>, error: Option<String>) -> Value {
    if snapshot.get("snapshot_omitted") == Some(&Value::Bool(true)) {
        if error.is_none() {
            return snapshot;
        }
        let mut reply = match snapshot {
            Value::Object(map) => map,
            _ => {
                let mut m = serde_json::Map::new();
                m.insert("snapshot_omitted".into(), Value::Bool(true));
                m
            }
        };
        if let Some(error) = error {
            reply.insert("error".into(), Value::String(error));
        }
        return Value::Object(reply);
    }
    let result = answer
        .and_then(Value::as_object)
        .filter(|fields| fields.contains_key("snapshot"))
        .and_then(|fields| {
            fields
                .get("result")
                .or_else(|| fields.get("rpc_response"))
                .or_else(|| fields.get("upsert"))
        })
        .cloned();
    if result.is_none() && error.is_none() {
        return snapshot;
    }
    let mut reply = serde_json::Map::new();
    reply.insert("snapshot".into(), snapshot);
    if let Some(result) = result {
        reply.insert("result".into(), result);
    }
    if let Some(error) = error {
        reply.insert("error".into(), Value::String(error));
    }
    Value::Object(reply)
}

/// One step of a streamed BYOK reply; the channel delivers them in order.
#[derive(Clone, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum RelayEvent {
    /// One SSE `data:` payload from the provider.
    Data { data: String },
    /// Final HTTP status and optional non-streamed body, sent after the last `Data`.
    Done { outcome: StreamOutcome },
    /// Config or transport failure from the background relay worker.
    Error { message: String },
}

/// Ensures an in-flight `request_id` is always unregistered and the webview always receives a
/// terminal channel event, even if the blocking worker panics.
struct RelayWorkerGuard {
    streams: Arc<RelayStreams>,
    request_id: String,
    on_event: Channel<RelayEvent>,
    finished: bool,
}

impl RelayWorkerGuard {
    fn send_data(&self, data: String) -> bool {
        self.on_event.send(RelayEvent::Data { data }).is_ok()
    }

    fn finish_with(mut self, event: RelayEvent) {
        self.streams.finish(&self.request_id);
        self.finished = true;
        let _ = self.on_event.send(event);
    }
}

impl Drop for RelayWorkerGuard {
    fn drop(&mut self) {
        if !self.finished {
            self.streams.finish(&self.request_id);
            let _ = self.on_event.send(RelayEvent::Error {
                message: "BYOK relay worker terminated unexpectedly".into(),
            });
        }
    }
}

#[derive(serde::Deserialize)]
struct RelayScope {
    project_id: String,
    project_root: String,
    config_revision: u64,
    base_url: String,
    organizer_token: Option<String>,
}

/// Starts a host-side BYOK LLM relay so the stored API key never enters the webview, returning
/// immediately while the background worker streams SSE events and the final outcome over `on_event`.
/// Returning right away keeps the `ipc://` request well below WebView `fetch` timeouts (e.g. macOS
/// WKWebView's 60 s default), preventing Tauri's `postMessage` fallback from replaying an in-flight
/// `request_id` (PIT-48).
#[tauri::command]
fn byok_proxy_stream(
    state: State<'_, ShellState>,
    api: String,
    body: Value,
    scope: RelayScope,
    request_id: String,
    on_event: Channel<RelayEvent>,
) -> Result<(), String> {
    let api = LlmApi::parse(&api).ok_or_else(|| format!("unsupported LLM api '{api}'"))?;
    let streams = Arc::clone(&state.relay_streams);
    let cancelled = streams.begin(&request_id).map_err(|e| e.to_string())?;
    let bridge = Arc::clone(&state.bridge);
    tauri::async_runtime::spawn_blocking(move || {
        let guard = RelayWorkerGuard {
            streams,
            request_id,
            on_event,
            finished: false,
        };
        let result = bridge
            .with_controller(|wb| {
                // A project switch can race the worker even after the webview checked its snapshot.
                // Resolve credentials only after validating the turn under the same controller lock.
                if wb.active_project_root().is_some()
                    || !scope.project_id.is_empty()
                    || !scope.project_root.is_empty()
                {
                    wb.require_project_scope(
                        &scope.project_id,
                        &scope.project_root,
                        &wb.active_branch_id,
                    )?;
                }
                if wb.revisions().config != scope.config_revision {
                    anyhow::bail!("The model configuration changed before the request");
                }
                if let Some(token) = scope.organizer_token.as_deref() {
                    keystave_desktop_tauri::check_relay(wb, token, &body)?;
                }
                let config = wb.try_effective_router_config()?;
                // A global config file edited outside this process may not advance revisions.
                if config.base_url != scope.base_url
                    || LlmApi::for_provider(&config.provider) != api
                {
                    anyhow::bail!("The model endpoint changed before the request");
                }
                Ok(config)
            })
            .and_then(|config| {
                byok_proxy::relay_stream(&config, api, &body, &cancelled, |data| {
                    guard.send_data(data)
                })
            });
        match result {
            Ok(outcome) => guard.finish_with(RelayEvent::Done { outcome }),
            Err(err) => guard.finish_with(RelayEvent::Error {
                message: format!("{err:#}"),
            }),
        }
    });
    Ok(())
}

/// The caller cannot supply a URL, file path, cache directory or model ID.
#[tauri::command]
async fn embedding_model(
    state: State<'_, ShellState>,
    action: keystave_desktop_tauri::ModelAction,
) -> Result<Value, String> {
    let bridge = state.bridge.clone();
    tauri::async_runtime::spawn_blocking(move || {
        bridge.embedding_model(action, || {
            rfd::FileDialog::new()
                .add_filter("Keystave E5", &["zip"])
                .pick_file()
        })
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

/// Opens the native OS folder picker so the user can choose an existing or newly created folder
/// to mount as a Keystave project.
#[tauri::command]
async fn pick_project_directory() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(rfd::FileDialog::new()
            .pick_folder()
            .map(|p| p.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reveals the active project folder (or a specific logical `rel_path` entry inside it) in
/// Finder / Windows Explorer / Linux file manager.
#[tauri::command]
async fn reveal_in_file_manager(
    state: State<'_, ShellState>,
    rel_path: Option<String>,
) -> Result<(), String> {
    let root = state
        .bridge
        .with_controller(|wb| Ok(wb.active_project_root().map(std::path::Path::to_path_buf)))
        .map_err(|e| format!("{e:#}"))?
        .ok_or_else(|| "no active project is open".to_string())?;

    let (target_path, select_entry) = resolve_reveal_target_path(&root, rel_path.as_deref())?;

    tauri::async_runtime::spawn_blocking(move || {
        open_in_os_file_manager(&target_path, select_entry)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn resolve_reveal_target_path(
    root: &std::path::Path,
    rel_path: Option<&str>,
) -> Result<(PathBuf, bool), String> {
    let trimmed = rel_path
        .map(str::trim)
        .map(|s| s.trim_matches('/'))
        .filter(|s| !s.is_empty());

    match trimmed {
        None | Some("sources") => Ok((root.to_path_buf(), false)),
        Some(tier @ ("cases" | "principles")) => {
            let tier_dir = root.join(".keystave").join(tier);
            if tier_dir.exists() {
                Ok((tier_dir, false))
            } else {
                let ks_dir = root.join(".keystave");
                if ks_dir.exists() {
                    Ok((ks_dir, false))
                } else {
                    Ok((root.to_path_buf(), false))
                }
            }
        }
        Some(rel) => {
            if let Ok(resolved_file) = keystave_core::Vault::resolve_rel_path_in_root(root, rel) {
                if resolved_file.exists() {
                    Ok((resolved_file, true))
                } else if rel.starts_with("sources/") {
                    let (_, abs_dir) = keystave_core::Vault::resolve_source_dir_in_root(root, rel)
                        .map_err(|e| format!("{e:#}"))?;
                    if !abs_dir.exists() {
                        return Err(format!("path '{rel}' does not exist"));
                    }
                    Ok((abs_dir, true))
                } else {
                    Err(format!("path '{rel}' does not exist"))
                }
            } else {
                let (_, abs_dir) = keystave_core::Vault::resolve_source_dir_in_root(root, rel)
                    .map_err(|e| format!("{e:#}"))?;
                if !abs_dir.exists() {
                    return Err(format!("path '{rel}' does not exist"));
                }
                Ok((abs_dir, true))
            }
        }
    }
}

fn open_in_os_file_manager(
    target_path: &std::path::Path,
    select_entry: bool,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if select_entry {
            cmd.arg("-R");
        }
        cmd.arg(target_path)
            .spawn()
            .map_err(|e| format!("failed to launch Finder: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("explorer");
        if select_entry {
            cmd.arg(format!("/select,{}", target_path.display()));
        } else {
            cmd.arg(target_path);
        }
        cmd.spawn()
            .map_err(|e| format!("failed to launch Explorer: {e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if select_entry && target_path.is_file() {
            target_path.parent().unwrap_or(target_path)
        } else {
            target_path
        };
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("failed to launch file manager: {e}"))?;
        Ok(())
    }
}

/// Older webviews supplied only the ID for reads. New reads also pin the canonical root.
fn session_read_root(
    state: &ShellState,
    project_id: &str,
    project_root: Option<&str>,
) -> Result<PathBuf, String> {
    if let Some(root) = project_root {
        return project_storage_root(state, project_id, root);
    }
    let (active_id, root) = state
        .bridge
        .with_controller(|wb| {
            Ok((
                wb.active_project_id.clone(),
                wb.active_project_root().map(std::path::Path::to_path_buf),
            ))
        })
        .map_err(|e| format!("{e:#}"))?;
    let Some(root) = root else {
        return Err("no active project is open".to_string());
    };
    if active_id != project_id {
        return Err(format!("project '{project_id}' is not the active project"));
    }
    Ok(root)
}

// Sessions can finish on a background branch. Their branch is an explicit
// storage key, while the project ID and canonical directory must remain current.
fn project_storage_root(
    state: &ShellState,
    project_id: &str,
    project_root: &str,
) -> Result<PathBuf, String> {
    state
        .bridge
        .with_controller(|wb| wb.require_project_root(project_id, project_root))
        .map_err(|err| format!("{err:#}"))
}

/// Installed external open targets for the active project directory (strict non-IDE whitelist).
#[tauri::command]
async fn list_open_targets(
    state: State<'_, ShellState>,
) -> Result<Vec<crate::open_targets::OpenTargetDescriptor>, String> {
    let project_root = state
        .bridge
        .with_controller(|wb| Ok(wb.active_project_root().map(std::path::Path::to_path_buf)))
        .map_err(|e| format!("{e:#}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::open_targets::detect_open_targets(project_root.as_deref())
    })
    .await
    .map_err(|e| e.to_string())
}

/// Opens the active project directory in a host-verified OS file manager, note app, or terminal.
#[tauri::command]
async fn open_project_with_target(
    state: State<'_, ShellState>,
    target_id: crate::open_targets::OpenTargetId,
) -> Result<crate::open_targets::OpenProjectTargetOutcome, String> {
    let project_root = state
        .bridge
        .with_controller(|wb| Ok(wb.active_project_root().map(std::path::Path::to_path_buf)))
        .map_err(|e| format!("{e:#}"))?
        .ok_or_else(|| "no active project is open".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::open_targets::open_project_with_target_host(target_id, &project_root)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The assistant conversations of a branch in the active project, most recent first.
#[tauri::command]
async fn agent_session_list(
    state: State<'_, ShellState>,
    project_id: String,
    project_root: Option<String>,
    branch_id: String,
) -> Result<Vec<agent_sessions::ConversationSummary>, String> {
    let root = session_read_root(&state, &project_id, project_root.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || agent_sessions::list(&root, &branch_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))
}

/// The saved transcript of one conversation of a branch in the active project (`[]` when none);
/// without `conversation_id`, the branch's `default` conversation.
#[tauri::command]
async fn agent_session_load(
    state: State<'_, ShellState>,
    project_id: String,
    project_root: Option<String>,
    branch_id: String,
    conversation_id: Option<String>,
) -> Result<Vec<Value>, String> {
    let root = session_read_root(&state, &project_id, project_root.as_deref())?;
    let conversation =
        conversation_id.unwrap_or_else(|| agent_sessions::DEFAULT_CONVERSATION.into());
    tauri::async_runtime::spawn_blocking(move || {
        agent_sessions::load(&root, &branch_id, &conversation)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

/// Replaces the transcript (and, when given, the title) of one conversation in the active project.
#[tauri::command]
async fn agent_session_save(
    state: State<'_, ShellState>,
    project_id: String,
    project_root: String,
    branch_id: String,
    conversation_id: Option<String>,
    title: Option<String>,
    messages: Vec<Value>,
) -> Result<(), String> {
    let root = project_storage_root(&state, &project_id, &project_root)?;
    let conversation =
        conversation_id.unwrap_or_else(|| agent_sessions::DEFAULT_CONVERSATION.into());
    tauri::async_runtime::spawn_blocking(move || {
        agent_sessions::save(
            &root,
            &branch_id,
            &conversation,
            title.as_deref(),
            &messages,
        )
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

/// Deletes one conversation of a branch in the active project.
#[tauri::command]
async fn agent_session_delete(
    state: State<'_, ShellState>,
    project_id: String,
    project_root: String,
    branch_id: String,
    conversation_id: String,
) -> Result<(), String> {
    let root = project_storage_root(&state, &project_id, &project_root)?;
    tauri::async_runtime::spawn_blocking(move || {
        agent_sessions::delete(&root, &branch_id, &conversation_id)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

/// Loads global plugin state (`~/.keystave/plugins.json`) and optional project-level plugin
/// overrides (`.keystave/plugin-state.json`) for the active project.
#[tauri::command]
async fn plugin_state_load(
    state: State<'_, ShellState>,
    project_id: Option<String>,
) -> Result<plugin_storage::PluginStateBundle, String> {
    let (home_dir, active_id, active_root) = state
        .bridge
        .with_controller(|wb| {
            Ok((
                wb.home_dir.clone(),
                wb.active_project_id.clone(),
                wb.active_project_root().map(std::path::Path::to_path_buf),
            ))
        })
        .map_err(|e| format!("{e:#}"))?;
    let requested_project = project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let active_root_for_guard = active_root.clone();
    let (resolved_project_id, resolved_root) = match (requested_project, active_root) {
        (Some(req_id), Some(root)) if req_id == active_id => (Some(req_id), Some(root)),
        (Some(_), _) => (None, None),
        (None, Some(root)) if !active_id.trim().is_empty() => (Some(active_id), Some(root)),
        _ => (None, None),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let global = if keystave_core::is_untrusted_project_ks_home(
            &home_dir,
            active_root_for_guard.as_deref(),
        ) {
            plugin_storage::GlobalPluginStateFile::default()
        } else {
            plugin_storage::load_global(&home_dir)?
        };
        let resolved_root = resolved_root.map(std::fs::canonicalize).transpose()?;
        let project = match resolved_root.as_deref() {
            Some(root) => plugin_storage::load_project(root).unwrap_or_else(|err| {
                eprintln!(
                    "[keystave] ignoring malformed project plugin-state.json in {}: {err:#}",
                    root.display()
                );
                plugin_storage::ProjectPluginStateFile::default()
            }),
            None => plugin_storage::ProjectPluginStateFile::default(),
        };
        Ok::<_, anyhow::Error>(plugin_storage::PluginStateBundle {
            global,
            project,
            project_id: resolved_project_id,
            project_root: resolved_root.map(|root| root.to_string_lossy().into_owned()),
        })
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

/// Atomically persists global or active-project plugin state to disk.
#[tauri::command]
async fn plugin_state_save(
    state: State<'_, ShellState>,
    scope: String,
    project_id: Option<String>,
    project_root: Option<String>,
    data: Value,
) -> Result<(), String> {
    match scope.as_str() {
        "global" => {
            let (home_dir, active_root) = state
                .bridge
                .with_controller(|wb| {
                    Ok((
                        wb.home_dir.clone(),
                        wb.active_project_root().map(std::path::Path::to_path_buf),
                    ))
                })
                .map_err(|e| format!("{e:#}"))?;
            let parsed: plugin_storage::GlobalPluginStateFile = serde_json::from_value(data)
                .map_err(|e| format!("invalid global plugin state: {e}"))?;
            let semantic_indexing_changed =
                tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<bool> {
                    if keystave_core::is_untrusted_project_ks_home(
                        &home_dir,
                        active_root.as_deref(),
                    ) {
                        anyhow::bail!(
                            "Refusing to persist global plugin state inside a project directory"
                        );
                    }
                    let prev =
                        keystave_core::load_semantic_config(&home_dir, active_root.as_deref());
                    plugin_storage::save_global(&home_dir, &parsed)?;
                    let next =
                        keystave_core::load_semantic_config(&home_dir, active_root.as_deref());
                    // Mirror BYOK's origin-change protection: if the saved OpenAI-compatible
                    // embedding endpoint origin changed (directly or via an Ollama detour), wipe the
                    // old dedicated `embedding_api_key` so it is never sent to a different domain.
                    if next.provider == keystave_core::SemanticProviderKind::OpenaiCompat {
                        let next_origin = next
                            .normalized_base_url()
                            .ok()
                            .and_then(|u| keystave_core::canonical_http_origin(&u));
                        let prev_origin =
                            if prev.provider == keystave_core::SemanticProviderKind::OpenaiCompat {
                                prev.normalized_base_url()
                                    .ok()
                                    .and_then(|u| keystave_core::canonical_http_origin(&u))
                            } else {
                                None
                            };
                        let (has_emb, bound_origin, _, _) =
                            keystave_core::Vault::read_semantic_passive_secrets_in_ks_dir(
                                &home_dir, "",
                            );
                        let origin_changed = (prev_origin.is_some() && prev_origin != next_origin)
                            || (bound_origin.is_some() && bound_origin != next_origin)
                            || (has_emb && bound_origin.is_none() && prev_origin != next_origin);
                        if origin_changed {
                            let _ = keystave_core::Vault::write_embedding_api_key_to_ks_dir(
                                &home_dir, "",
                            );
                        }
                    }
                    let changed = prev.enabled != next.enabled
                        || prev.provider != next.provider
                        || prev.base_url.trim() != next.base_url.trim()
                        || prev.model.trim() != next.model.trim()
                        || prev.reuse_byok_key != next.reuse_byok_key
                        || prev.api_key_env.trim() != next.api_key_env.trim()
                        || prev.auto_index != next.auto_index
                        || prev.index_sources != next.index_sources;
                    Ok(changed)
                })
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| format!("{e:#}"))?;
            if semantic_indexing_changed {
                state.bridge.notify_plugin_state_saved();
            }
            Ok(())
        }
        "project" => {
            let pid = project_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "project_id is required for project plugin state".to_string())?;
            let root = project_storage_root(
                &state,
                pid,
                project_root
                    .as_deref()
                    .ok_or("projectRoot is required for project plugin state")?,
            )?;
            let parsed: plugin_storage::ProjectPluginStateFile = serde_json::from_value(data)
                .map_err(|e| format!("invalid project plugin state: {e}"))?;
            let home_dir = state
                .bridge
                .with_controller(|wb| Ok(wb.home_dir.clone()))
                .map_err(|e| format!("{e:#}"))?;
            let semantic_indexing_changed = tauri::async_runtime::spawn_blocking(move || {
                let previous = keystave_core::load_semantic_config(&home_dir, Some(&root));
                plugin_storage::save_project(&root, &parsed)?;
                let next = keystave_core::load_semantic_config(&home_dir, Some(&root));
                Ok::<_, anyhow::Error>(previous.index_sources != next.index_sources)
            })
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("{e:#}"))?;
            if semantic_indexing_changed {
                state.bridge.notify_plugin_state_saved();
            }
            Ok(())
        }
        other => Err(format!("invalid plugin storage scope '{other}'")),
    }
}

/// Atomically merges the host-only source-index consent marker into the latest global plugin
/// state. The project root is checked against the active project before the cross-process locked
/// read-modify-write so a stale confirmation cannot grant another project.
#[tauri::command]
async fn plugin_state_merge_source_index_consent(
    state: State<'_, ShellState>,
    project_root: String,
    builtin: bool,
) -> Result<plugin_storage::GlobalPluginStateFile, String> {
    let (home_dir, active_root) = state
        .bridge
        .with_controller(|wb| {
            Ok((
                wb.home_dir.clone(),
                wb.active_project_root().map(std::path::Path::to_path_buf),
            ))
        })
        .map_err(|e| format!("{e:#}"))?;
    let active_root = active_root.ok_or_else(|| "No active project".to_string())?;
    let requested_root =
        std::fs::canonicalize(&project_root).map_err(|e| format!("Invalid project root: {e}"))?;
    let active_root = std::fs::canonicalize(active_root)
        .map_err(|e| format!("Invalid active project root: {e}"))?;
    if requested_root != active_root {
        return Err("Project changed before source-index consent was saved".to_string());
    }
    let (merged, semantic_indexing_changed) = tauri::async_runtime::spawn_blocking(move || {
        if keystave_core::is_untrusted_project_ks_home(&home_dir, Some(&active_root)) {
            anyhow::bail!("Refusing to persist global plugin state inside a project directory");
        }
        plugin_storage::merge_global_semantic_source_consent(&home_dir, &active_root, builtin)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))?;
    if semantic_indexing_changed {
        state.bridge.notify_plugin_state_saved();
    }
    Ok(merged)
}

/// Stops the stream started with `request_id` at its next event (the agent run was aborted).
#[tauri::command]
fn byok_proxy_cancel(state: State<'_, ShellState>, request_id: String) -> bool {
    state.relay_streams.cancel(&request_id)
}

/// The unsaved settings form a model listing or connection test runs against.
#[derive(Debug, serde::Deserialize)]
struct ByokDraft {
    scope: String,
    provider: String,
    base_url: String,
    /// A key typed into the form; absent keeps the stored key while the endpoint is unchanged.
    api_key: Option<String>,
    /// Optional environment variable name (e.g. `OPENAI_API_KEY`) to resolve on the host.
    #[serde(default)]
    api_key_env: Option<String>,
}

fn run_with_draft<T: Send + 'static>(
    state: &State<'_, ShellState>,
    draft: ByokDraft,
    task: impl FnOnce(&keystave_core::RouterSection) -> anyhow::Result<T> + Send + 'static,
) -> impl std::future::Future<Output = Result<T, String>> {
    let bridge = Arc::clone(&state.bridge);
    async move {
        tauri::async_runtime::spawn_blocking(move || {
            let config = bridge.with_controller(|wb| {
                wb.draft_router_config(
                    &draft.scope,
                    &draft.provider,
                    &draft.base_url,
                    draft.api_key.as_deref(),
                    draft.api_key_env.as_deref(),
                )
            })?;
            task(&config)
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))
    }
}

/// Lists the models the settings form's provider serves.
#[tauri::command]
async fn byok_list_models(
    state: State<'_, ShellState>,
    draft: ByokDraft,
) -> Result<Vec<String>, String> {
    run_with_draft(&state, draft, byok_proxy::list_models).await
}

/// Sends a one-line turn to `model` through the settings form's provider.
#[tauri::command]
async fn byok_test_connection(
    state: State<'_, ShellState>,
    draft: ByokDraft,
    model: String,
) -> Result<ConnectionTest, String> {
    run_with_draft(&state, draft, move |config| {
        byok_proxy::test_connection(config, &model)
    })
    .await
}

/// The models.dev entries for the settings form's provider (matched by id or Base URL host).
#[tauri::command]
async fn byok_catalog_models(
    state: State<'_, ShellState>,
    provider: String,
    base_url: String,
) -> Result<CatalogResult, String> {
    let catalog = Arc::clone(&state.model_catalog);
    let home = state
        .bridge
        .with_controller(|wb| Ok(wb.home_dir.clone()))
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || catalog.models(&home, &provider, &base_url))
        .await
        .map_err(|e| e.to_string())
}

/// Initial reads are local. A separate background call checks host-controlled freshness.
#[tauri::command]
async fn byok_effort_catalog(
    state: State<'_, ShellState>,
    known: u64,
    action: CatalogAction,
) -> Result<EffortCatalog, String> {
    let catalog = Arc::clone(&state.model_catalog);
    let home = state
        .bridge
        .with_controller(|wb| Ok(wb.home_dir.clone()))
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || catalog.efforts(&home, known, action))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Probes local model servers (Ollama / LM Studio), env API key presence (booleans only),
/// and external agent CLI installation for the Agent Setup Launchpad.
#[tauri::command]
async fn probe_agent_environment() -> Result<AgentEnvironmentProbe, String> {
    tauri::async_runtime::spawn_blocking(byok_proxy::probe_agent_environment)
        .await
        .map_err(|e| e.to_string())
}

/// Checks for a signed desktop update (`check_remote = false` returns `current_version` and any
/// cached update without touching the network).
#[tauri::command]
async fn app_update_check<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, ShellState>,
    check_remote: Option<bool>,
) -> Result<AppUpdateStatus, String> {
    app_updater::check(&app, &state.updater_slot, check_remote.unwrap_or(true)).await
}

/// Downloads, verifies and installs the pending signed update, streaming byte progress to `on_event`.
#[tauri::command]
async fn app_update_install<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, ShellState>,
    on_event: Channel<UpdateInstallEvent>,
) -> Result<UpdateInstallOutcome, String> {
    // Only Windows exits from inside the installer. Other platforms keep
    // accepting edits until the user explicitly restarts the app.
    let release = async {
        if cfg!(target_os = "windows") {
            ReleasePermit::request_async(&app).await.map(Some)
        } else {
            Ok(None)
        }
    };
    app_updater::install_pending(&state.updater_slot, &state.allow_exit, on_event, release).await
}

/// Relaunches the desktop application after an in-app update is installed on macOS / Linux.
#[tauri::command]
async fn app_restart<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, ShellState>,
) -> Result<(), String> {
    let release = ReleasePermit::request_async(&app).await?;
    state.allow_exit.store(true, Ordering::Release);
    app.request_restart();
    release.commit();
    Ok(())
}

/// Applies native WebView page zoom (`0.75..=1.75`) to the `main` window and remembers the factor
/// across lightweight-mode window remounts.
#[tauri::command]
fn set_app_zoom<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, ShellState>,
    factor: f64,
) -> Result<f64, String> {
    let clamped = normalize_app_zoom(factor)?;
    {
        let mut slot = state
            .app_zoom
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *slot = clamped;
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        window.set_zoom(clamped).map_err(|e| e.to_string())?;
    }
    Ok(clamped)
}

/// Shell actions may create or destroy windows, which must not happen inside synchronous
/// event handlers (it deadlocks on Windows), so they always run on a worker thread.
fn spawn_shell_task<R: Runtime>(
    app: AppHandle<R>,
    task: impl FnOnce(&AppHandle<R>) + Send + 'static,
) {
    tauri::async_runtime::spawn_blocking(move || task(&app));
}

fn bridge<R: Runtime>(app: &AppHandle<R>) -> Arc<TauriHostBridge> {
    Arc::clone(&app.state::<ShellState>().bridge)
}

#[cfg(test)]
fn snapshot<R: Runtime>(app: &AppHandle<R>) -> Value {
    bridge(app)
        .dispatch_ipc_command("snapshot_state", json!({}))
        .unwrap_or_else(|_| json!({}))
}

fn is_desktop_mounted<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window(MAIN_WINDOW_LABEL).is_some()
}

fn tray_window<R: Runtime>(app: &AppHandle<R>) -> TrayWindow {
    if !is_desktop_mounted(app) {
        TrayWindow::Lightweight
    } else if app
        .state::<ShellState>()
        .extraction_wakeups
        .lock()
        .unwrap()
        .is_some()
    {
        TrayWindow::BackgroundExtraction
    } else {
        TrayWindow::Desktop
    }
}

// A hidden WebView may throttle its JS timers. This event lets the *same*
// scheduler run overdue polls/renewals without starting a second worker or
// granting any model access. It carries no credentials, note data or job IDs.
fn start_extraction_wakeups<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    interval: std::time::Duration,
) {
    use std::sync::mpsc;
    let (tx, rx) = mpsc::channel();
    *window
        .state::<ShellState>()
        .extraction_wakeups
        .lock()
        .unwrap() = Some(tx);
    std::thread::spawn(move || {
        while rx.recv_timeout(interval) == Err(mpsc::RecvTimeoutError::Timeout) {
            let _ = window.emit("ks://extraction-tick", ());
        }
    });
}

fn stop_extraction_wakeups<R: Runtime>(app: &AppHandle<R>) {
    app.state::<ShellState>()
        .extraction_wakeups
        .lock()
        .unwrap()
        .take();
}

fn mount_main_window<R: Runtime>(app: &AppHandle<R>, action: WakeAction) -> tauri::Result<()> {
    let page = match action {
        WakeAction::SyncOnly => "index.html",
        WakeAction::OpenMcpSettings => "index.html?openSettings=mcp",
        WakeAction::CheckForUpdates => "index.html?openSettings=updates",
    };
    let icon = Image::new_owned(
        brand_icon_bitmaps::KEYSTAVE_WINDOW_ICON_RGBA_64.to_vec(),
        64,
        64,
    );
    let builder = WebviewWindowBuilder::new(app, MAIN_WINDOW_LABEL, WebviewUrl::App(page.into()))
        // A fixture home isolates files but the default WebView would still share localStorage.
        .incognito(std::env::var("KEYSTAVE_FIXTURE_WEBVIEW").as_deref() == Ok("1"))
        .title(WINDOW_TITLE)
        .inner_size(1440.0, 900.0)
        .min_inner_size(960.0, 600.0)
        .background_color(Color(8, 8, 10, 255))
        .icon(icon)?;
    // macOS: one row instead of a system title bar stacked over the HUD top bar. The title bar
    // overlays the webview, the HUD top bar is the drag region (`data-tauri-drag-region`) and insets
    // its left track for the traffic lights (`workbench/core/windowChrome.ts`).
    #[cfg(target_os = "macos")]
    let builder = builder
        // WKWebView can suspend even a live extraction while its window is hidden.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .initialization_script(WINDOW_CHROME_INIT_JS)
        .traffic_light_position(LogicalPosition::new(
            TRAFFIC_LIGHT_POSITION.0,
            TRAFFIC_LIGHT_POSITION.1,
        ));
    let window = builder.build()?;
    let saved_zoom = app.state::<ShellState>().current_app_zoom();
    if (saved_zoom - APP_ZOOM_DEFAULT).abs() > f64::EPSILON {
        let _ = window.set_zoom(saved_zoom);
    }
    window.set_focus()?;
    Ok(())
}

/// Closing to the tray keeps the sole scheduler alive for an enabled grant.
/// Explicit lightweight mode always frees the window and its WebView.
fn close_to_tray<R: Runtime>(app: &AppHandle<R>) {
    let Ok(permit) = ReleasePermit::request(app) else {
        return;
    };
    if bridge(app).keep_extraction_in_tray() {
        if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
            if window.hide().is_ok() {
                start_extraction_wakeups(window, std::time::Duration::from_secs(10));
                // A retained editor must unlock and accept the next release request.
                drop(permit);
                #[cfg(target_os = "macos")]
                let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                request_tray_refresh(app.clone());
            }
        }
        return;
    }
    enter_lightweight(app, permit);
}

fn release_to_tray<R: Runtime>(app: &AppHandle<R>) {
    if !is_desktop_mounted(app) {
        return;
    }
    let Ok(permit) = ReleasePermit::request(app) else {
        return;
    };
    enter_lightweight(app, permit);
}

fn enter_lightweight<R: Runtime>(app: &AppHandle<R>, permit: ReleasePermit<R>) {
    if bridge(app)
        .dispatch_ipc_command("enter_lightweight_mcp_mode", json!({}))
        .is_ok()
    {
        destroy_for_tray(app, permit);
    }
}

#[cfg(target_os = "macos")]
const CHECKED_QUIT_ID: &str = "keystave_quit_after_save";

// The predefined macOS Quit item sends terminate: directly to NSApplication.
// Keep the standard menu and localized title, but route Cmd+Q through the
// same asynchronous flush as the tray, before Cocoa begins termination.
#[cfg(target_os = "macos")]
fn menu_with_checked_quit<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};
    let menu = Menu::default(app)?;
    let quit_title = PredefinedMenuItem::quit(app, None)?.text()?;
    for submenu in menu.items()?.iter().filter_map(MenuItemKind::as_submenu) {
        for (index, item) in submenu.items()?.iter().enumerate() {
            if let MenuItemKind::Predefined(native) = item {
                if native.text()? == quit_title {
                    let quit =
                        MenuItem::with_id(app, CHECKED_QUIT_ID, &quit_title, true, Some("Cmd+Q"))?;
                    submenu.remove_at(index)?;
                    submenu.insert(&quit, index)?;
                    return Ok(menu);
                }
            }
        }
    }
    Err(std::io::Error::other("Default application menu has no Quit command").into())
}

fn quit_after_save<R: Runtime>(app: &AppHandle<R>, code: i32) {
    let Ok(permit) = ReleasePermit::request(app) else {
        return;
    };
    app.state::<ShellState>()
        .allow_exit
        .store(true, Ordering::Release);
    app.exit(code);
    permit.commit();
}

fn destroy_for_tray<R: Runtime>(app: &AppHandle<R>, permit: ReleasePermit<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if window.destroy().is_err() {
            let _ = bridge(app).dispatch_ipc_command("wake_workbench_from_tray", json!({}));
            sync_webview_if_mounted(app);
            return;
        }
    }
    stop_extraction_wakeups(app);
    permit.commit();
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    refresh_tray(app, TrayWindow::Lightweight);
}

fn wake_or_mount<R: Runtime>(app: &AppHandle<R>, action: WakeAction) {
    stop_extraction_wakeups(app);
    let _ = bridge(app).dispatch_ipc_command("wake_workbench_from_tray", json!({}));
    #[cfg(target_os = "macos")]
    {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
        let _ = app.run_on_main_thread(apply_macos_dock_icon);
        let _ = app.show();
    }
    match app.get_webview_window(MAIN_WINDOW_LABEL) {
        Some(window) => {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
            let _ = window.eval(match action {
                WakeAction::SyncOnly => SYNC_WEBVIEW_JS,
                WakeAction::OpenMcpSettings => OPEN_MCP_SETTINGS_JS,
                WakeAction::CheckForUpdates => CHECK_UPDATES_FROM_TRAY_JS,
            });
        }
        None => {
            if let Err(err) = mount_main_window(app, action) {
                eprintln!("[keystave] window remount error: {err}");
            }
        }
    }
    refresh_tray(app, TrayWindow::Desktop);
}

fn sync_webview_if_mounted<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.eval(SYNC_WEBVIEW_JS);
    }
}

/// Queues one tray refresh on a worker thread unless one is already pending; refreshes
/// requested while it runs are covered because the flag clears before the snapshot is taken.
fn request_tray_refresh<R: Runtime>(app: AppHandle<R>) {
    if app
        .state::<ShellState>()
        .tray_refresh_pending
        .swap(true, Ordering::AcqRel)
    {
        return;
    }
    spawn_shell_task(app, |app| {
        app.state::<ShellState>()
            .tray_refresh_pending
            .store(false, Ordering::Release);
        refresh_tray(app, tray_window(app));
    });
}

/// Rebuilds the tray menu, icon badge, title and tooltip from the current snapshot, skipping
/// the native update when nothing visible changed.
fn refresh_tray<R: Runtime>(app: &AppHandle<R>, window: TrayWindow) {
    let model = TrayMenuModel::from_bridge(&bridge(app), window);
    {
        let state = app.state::<ShellState>();
        let mut last = state
            .last_tray_model
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if last.as_ref() == Some(&model) && app.tray_by_id(TRAY_ID).is_some() {
            return;
        }
        *last = Some(model.clone());
    }
    let menu = match model.build_menu(app) {
        Ok(menu) => menu,
        Err(err) => {
            eprintln!("[keystave] tray menu error: {err}");
            return;
        }
    };
    let icon = build_keystave_tray_icon(window != TrayWindow::Desktop);

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_icon(Some(icon));
        let _ = tray.set_icon_as_template(true);
        let _ = tray.set_menu(Some(menu));
        let _ = tray.set_title(model.title.as_deref());
        let _ = tray.set_tooltip(Some(&model.tooltip));
        return;
    }

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .icon_as_template(true)
        .tooltip(&model.tooltip)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| handle_tray_menu_event(app, event.id().as_ref()));
    if let Some(title) = &model.title {
        builder = builder.title(title);
    }
    if let Err(err) = builder.build(app) {
        eprintln!("[keystave] tray icon error: {err}");
    }
}

/// Called by the MCP HTTP server after each RPC so the tray badge tracks agent activity.
fn emit_host_revisions<R: Runtime>(
    app: &AppHandle<R>,
    revisions: keystave_renderer::WorkbenchRevisions,
) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.emit(
            keystave_desktop_tauri::HOST_REVISIONS_CHANGED_EVENT,
            revisions,
        );
    }
}

pub fn notify_mcp_activity<R: Runtime>(app: &AppHandle<R>) {
    request_tray_refresh(app.clone());
    if let Ok(revisions) = app
        .state::<ShellState>()
        .bridge
        .with_controller(|wb| Ok(wb.revisions()))
    {
        emit_host_revisions(app, revisions);
    }
}

// Pinning a different project also switches the workbench. Native menu
// actions bypass the webview's normal project-navigation checks, so hold
// the same editor and conversation barrier as a close to the tray.
fn set_tray_project_scope<R: Runtime>(app: &AppHandle<R>, scope: &str) -> Result<(), String> {
    let bridge = bridge(app);
    let scope = scope.trim();
    let switching = !scope.is_empty()
        && scope != "all"
        && bridge
            .with_controller(|wb| Ok(wb.active_project_id != scope))
            .map_err(|err| format!("{err:#}"))?;
    // Release the controller lock before asking the webview to save through it.
    let hold = switching.then(|| ReleasePermit::request(app)).transpose()?;
    let result = bridge.dispatch_ipc_command("set_mcp_project_scope", json!({ "scope": scope }));
    sync_webview_if_mounted(app);
    // The editor remains mounted, including when hidden for extraction.
    drop(hold);
    result.map(|_| ()).map_err(|err| format!("{err:#}"))
}

fn handle_tray_menu_event<R: Runtime>(app: &AppHandle<R>, menu_id: &str) {
    match menu_id {
        "tray_wake_or_release_toggle" => {
            if tray_window(app) == TrayWindow::Desktop {
                spawn_shell_task(app.clone(), release_to_tray);
            } else {
                spawn_shell_task(app.clone(), |app| wake_or_mount(app, WakeAction::SyncOnly));
            }
        }
        "tray_open_mcp_settings" => spawn_shell_task(app.clone(), |app| {
            wake_or_mount(app, WakeAction::OpenMcpSettings)
        }),
        "tray_check_updates" => spawn_shell_task(app.clone(), |app| {
            wake_or_mount(app, WakeAction::CheckForUpdates)
        }),
        "tray_copy_mcp_config" => {
            let config = mcp_client_config_json(&app.state::<ShellState>());
            spawn_shell_task(app.clone(), move |app| {
                if let Err(message) =
                    copy_tray_config(config, |text| app.state::<TrayClipboard>().write(text))
                {
                    rfd::MessageDialog::new()
                        .set_level(rfd::MessageLevel::Error)
                        .set_title(WINDOW_TITLE)
                        .set_description(message)
                        .show();
                }
            });
        }
        "tray_quit_app" => spawn_shell_task(app.clone(), |app| quit_after_save(app, 0)),
        other => {
            if let Some(scope) = other.strip_prefix("tray_scope:") {
                let scope = scope.to_string();
                spawn_shell_task(app.clone(), move |app| {
                    if let Err(err) = set_tray_project_scope(app, &scope) {
                        eprintln!("[keystave] tray project selection failed: {err}");
                    }
                    // Native check items toggle on click, even when the
                    // switch was vetoed and the tray model is unchanged.
                    app.state::<ShellState>()
                        .last_tray_model
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .take();
                    refresh_tray(app, tray_window(app));
                });
            }
        }
    }
}

/// MCP client configuration for both transports: stdio (spawns this binary) and the
/// token-protected loopback HTTP endpoint.
fn mcp_client_config_json(state: &ShellState) -> String {
    let exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| "keystave-desktop-tauri".to_string());
    let active_vault = state
        .bridge
        .with_controller(|wb| {
            Ok(wb
                .active_project_root()
                .map(|p| p.to_string_lossy().into_owned()))
        })
        .ok()
        .flatten();
    let stdio_args = match active_vault {
        Some(vault) => json!(["--mcp", "--vault", vault]),
        None => json!(["--mcp"]),
    };
    let http: Value = serde_json::from_str(&mcp_http::http_client_config_json(
        &state.mcp_http_endpoint,
        &state.mcp_http_token,
    ))
    .unwrap_or_else(|_| json!({}));
    serde_json::to_string_pretty(&json!({
        "mcpServers": {
            "keystave": { "command": exe, "args": stdio_args },
            "keystave-http": http["mcpServers"]["keystave"].clone()
        }
    }))
    .unwrap_or_default()
}

// Lazy so startup and headless tests never touch the clipboard. On Linux the
// application must keep its clipboard owner alive even after releasing the window.
#[derive(Default)]
struct TrayClipboard(Mutex<Option<arboard::Clipboard>>);

impl TrayClipboard {
    fn write(&self, config: String) -> Result<(), arboard::Error> {
        #[cfg(target_os = "macos")]
        use arboard::SetExtApple;
        #[cfg(target_os = "linux")]
        use arboard::SetExtLinux;
        #[cfg(target_os = "windows")]
        use arboard::SetExtWindows;

        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let clipboard = match slot.as_mut() {
            Some(clipboard) => clipboard,
            None => slot.insert(arboard::Clipboard::new()?),
        };
        // The config includes the HTTP bearer. Ask the OS not to retain it in history.
        let writer = clipboard.set();
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let writer = writer.exclude_from_history();
        #[cfg(target_os = "windows")]
        let writer = writer.exclude_from_monitoring();
        let result = writer.text(config);
        if result.is_err() {
            *slot = None;
        }
        result
    }
}

fn copy_tray_config(
    config: String,
    write: impl FnOnce(String) -> Result<(), arboard::Error>,
) -> Result<(), &'static str> {
    if config.is_empty() || write(config).is_err() {
        return Err("无法复制 MCP 接入配置，请检查剪贴板权限后重试。");
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn apply_macos_dock_icon() {
    let _ = crate::macos_dock_icon::apply_process_name(WINDOW_TITLE);
    let _ = crate::macos_dock_icon::apply_to_nsapplication(APP_ICON_ICNS_BYTES);
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{get_ipc_response, mock_builder, MockRuntime, INVOKE_KEY};
    use tauri::webview::InvokeRequest;

    /// Builds the real ACL (`capabilities/*.json` via `generate_context!`) on the mock runtime.
    fn mock_shell_app(vault: &std::path::Path) -> tauri::App<MockRuntime> {
        let bridge = Arc::new(TauriHostBridge::open_or_init(vault, 320, 240).expect("bridge"));
        mock_shell_app_with_bridge(bridge)
    }

    #[test]
    fn tray_copy_writes_both_transports_and_reports_failure_without_exposing_credentials() {
        let tmp = tempfile::tempdir().unwrap();
        let app = mock_shell_app(tmp.path());
        let config = mcp_client_config_json(&app.state::<ShellState>());
        let mut captured = String::new();
        copy_tray_config(config.clone(), |text| {
            captured = text;
            Ok(())
        })
        .unwrap();
        let servers = &serde_json::from_str::<Value>(&captured).unwrap()["mcpServers"];
        assert_eq!(servers["keystave"]["args"][0], "--mcp");
        assert_eq!(
            servers["keystave-http"]["headers"]["Authorization"],
            "Bearer ks_test"
        );
        let error =
            copy_tray_config(config, |_| Err(arboard::Error::ClipboardOccupied)).unwrap_err();
        assert!(!error.contains("ks_test"));
        assert!(copy_tray_config(String::new(), |_| panic!("empty copy")).is_err());
    }

    fn mock_shell_app_with_bridge(bridge: Arc<TauriHostBridge>) -> tauri::App<MockRuntime> {
        mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .manage(ShellState {
                bridge,
                mcp_http_endpoint: "http://127.0.0.1:4319/api/mcp".into(),
                mcp_http_token: "ks_test".into(),
                // Pretend a refresh is queued, so commands never build a native tray menu off
                // the main thread (muda panics there under the mock runtime).
                tray_refresh_pending: AtomicBool::new(true),
                last_tray_model: Mutex::new(None),
                relay_streams: Arc::default(),
                updater_slot: Arc::default(),
                model_catalog: Arc::default(),
                allow_exit: Arc::new(AtomicBool::new(false)),
                release_gate: ReleaseGate::default(),
                extraction_wakeups: Mutex::default(),
                app_zoom: Mutex::new(APP_ZOOM_DEFAULT),
            })
            .invoke_handler(tauri::generate_handler![
                dispatch_ipc,
                ack_window_release,
                snapshot_revisions,
                pick_project_directory,
                embedding_model,
                reveal_in_file_manager,
                list_open_targets,
                open_project_with_target,
                byok_proxy_stream,
                byok_proxy_cancel,
                agent_session_list,
                agent_session_load,
                agent_session_save,
                agent_session_delete,
                plugin_state_load,
                plugin_state_save,
                plugin_state_merge_source_index_consent,
                byok_list_models,
                byok_test_connection,
                byok_catalog_models,
                byok_effort_catalog,
                probe_agent_environment,
                app_update_check,
                app_update_install,
                app_restart,
                set_app_zoom
            ])
            .build(tauri::generate_context!(test = true))
            .expect("mock app")
    }

    fn local_app_url() -> &'static str {
        // Matches `tauri::protocol::origin("tauri", false)`: Windows and Android serve local custom
        // protocols over `http://tauri.localhost` unless `useHttpsScheme` is enabled.
        if cfg!(any(windows, target_os = "android")) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        }
    }

    fn invoke(cmd: &str, body: Value) -> InvokeRequest {
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: local_app_url().parse().expect("url"),
            body: InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        }
    }

    fn scoped(snapshot: &Value, mut payload: Value) -> Value {
        payload["_origin"] = json!({
            "project_id": snapshot["active_project_id"],
            "project_root": snapshot["active_project_root"],
            "branch_id": snapshot["active_branch_id"]
        });
        payload["project_id"] = snapshot["active_project_id"].clone();
        payload["project_root"] = snapshot["active_project_root"].clone();
        payload["branch_id"] = snapshot["active_branch_id"].clone();
        payload
    }

    fn relay_scope(snapshot: &Value) -> Value {
        json!({
            "project_id": snapshot["active_project_id"],
            "project_root": snapshot["active_project_root"],
            "config_revision": snapshot["revisions"]["config"],
            "base_url": snapshot["byok"]["effective_config"]["base_url"],
        })
    }

    #[test]
    fn model_catalog_startup_reads_the_seed_and_only_sends_levels_once() {
        let tmp = tempfile::tempdir().unwrap();
        let app = mock_shell_app(tmp.path());
        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        let local = |known: u64| {
            get_ipc_response(
                &main,
                invoke(
                    "byok_effort_catalog",
                    json!({"action":"local","known":known}),
                ),
            )
            .unwrap()
            .deserialize::<Value>()
            .unwrap()
        };
        let initial = local(0);
        let updated = initial["updated_at"].as_u64().unwrap();
        assert!(updated > 0);
        assert!(initial["effort"]["openai-codex"]["models"].is_object());
        assert!(initial["effort"]["openai"]["models"].is_object());
        assert!(local(updated)["effort"].is_null());
        let models = get_ipc_response(
            &main,
            invoke(
                "byok_catalog_models",
                json!({"provider":"openai","baseUrl":"https://example.test"}),
            ),
        )
        .unwrap()
        .deserialize::<Value>()
        .unwrap();
        assert_eq!(models["provider_id"], "openai");
        assert!(!models["models"].as_array().unwrap().is_empty());
    }

    /// A command that answers next to its snapshot (`agent_tool_call`, `dispatch_builtin_mcp_rpc`)
    /// must reach the webview with that answer as `result`; plain commands answer the snapshot alone.
    #[test]
    fn dispatch_ipc_returns_command_results_next_to_the_snapshot() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let app = mock_shell_app(tmp.path());
        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .expect("main window");
        let call = |command: &str, payload: Value| {
            get_ipc_response(
                &main,
                invoke(
                    "dispatch_ipc",
                    json!({ "command": command, "payload": payload }),
                ),
            )
            .expect("dispatch_ipc")
            .deserialize::<Value>()
            .expect("json")
        };

        let tool = call(
            "agent_tool_call",
            scoped(
                &call("snapshot_state", json!({})),
                json!({ "tool": "keystave_overview", "arguments": {} }),
            ),
        );
        assert!(tool["snapshot"].get("system_tray").is_some(), "{tool}");
        assert!(tool["result"].is_object(), "tool result lost: {tool}");
        assert!(tool.get("error").is_none(), "{tool}");

        let rpc = call(
            "dispatch_builtin_mcp_rpc",
            json!({ "rpc": {
                "jsonrpc": "2.0", "id": 7, "method": "tools/list",
                "params": { "_meta": {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {}
                } }
            } }),
        );
        assert_eq!(rpc["result"]["id"], 7, "rpc response lost: {rpc}");
        assert!(rpc["result"]["result"]["tools"].is_array(), "{rpc}");

        let schema = call("project_mode_schema", json!({}));
        assert_eq!(schema["snapshot_omitted"], true);
        assert!(schema["result"]["kinds"].is_object());
        assert!(schema.get("revisions").is_none());

        let plain = call("snapshot_state", json!({}));
        assert!(plain.get("system_tray").is_some(), "{plain}");
        assert!(plain.get("result").is_none(), "{plain}");

        // T2.8: when `knownRevisions` matches `plain.revisions`, view-only commands and read-only
        // assistant tools answer `{ snapshot_omitted: true, revisions, ... }` without building a
        // full `WorkbenchHudSnapshot`.
        let known_revisions = plain["revisions"].clone();
        let call_with_rev = |command: &str, payload: Value, rev: Value| {
            get_ipc_response(
                &main,
                invoke(
                    "dispatch_ipc",
                    json!({ "command": command, "payload": payload, "knownRevisions": rev }),
                ),
            )
            .expect("dispatch_ipc with knownRevisions")
            .deserialize::<Value>()
            .expect("json")
        };

        let slim_view = call_with_rev(
            "set_scrubber_timestamp",
            json!({ "timestamp": "2026-04-01" }),
            known_revisions.clone(),
        );
        assert_eq!(slim_view["snapshot_omitted"], true, "{slim_view}");
        assert_eq!(slim_view["scrubber_timestamp"], "2026-04-01");
        assert!(slim_view.get("scene").is_none(), "{slim_view}");

        let slim_tool = call_with_rev(
            "agent_tool_call",
            scoped(
                &plain,
                json!({ "tool": "keystave_overview", "arguments": {} }),
            ),
            slim_view["revisions"].clone(),
        );
        assert_eq!(slim_tool["snapshot_omitted"], true, "{slim_tool}");
        assert!(slim_tool["result"].is_object(), "{slim_tool}");
        assert!(slim_tool.get("snapshot").is_none(), "{slim_tool}");

        let stale_rev = json!({ "scene": 0, "files": 0, "mutations": 0, "config": 0, "tray": 0 });
        let full_view = call_with_rev(
            "set_scrubber_timestamp",
            json!({ "timestamp": null }),
            stale_rev,
        );
        assert!(full_view.get("scene").is_some(), "{full_view}");
        assert!(full_view.get("snapshot_omitted").is_none(), "{full_view}");

        let failed = call("agent_tool_call", json!({}));
        assert!(
            failed["error"].as_str().is_some_and(|e| e.contains("tool")),
            "{failed}"
        );
        assert!(failed.get("result").is_none(), "{failed}");
    }

    #[test]
    fn write_receipts_belong_to_the_command_and_failed_captures_have_none() {
        let tmp = tempfile::tempdir().unwrap();
        let app = mock_shell_app(tmp.path());
        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        let call = |command: &str, payload: Value| {
            get_ipc_response(
                &main,
                invoke(
                    "dispatch_ipc",
                    json!({ "command": command, "payload": payload }),
                ),
            )
            .unwrap()
            .deserialize::<Value>()
            .unwrap()
        };
        let prior = call(
            "create_source_file",
            scoped(
                &call("snapshot_state", json!({})),
                json!({"source_id":"safe","content":"keep"}),
            ),
        );
        assert_eq!(prior["result"]["file_path"], "sources/safe.md");
        assert_eq!(
            prior["result"]["mutation_id"],
            prior["snapshot"]["overview"]["recent_mutations"][0]["mutation_id"]
        );
        let prior = prior["snapshot"].clone();
        let unrelated = &prior["overview"]["recent_mutations"][0]["mutation_id"];
        assert!(unrelated.is_string());
        let failed = call(
            "submit_cmd_k_dump",
            scoped(&prior, json!({"case_id":"invalid/case","raw_text":"oops"})),
        );
        assert!(failed["error"].is_string());
        assert_eq!(
            &failed["snapshot"]["overview"]["recent_mutations"][0]["mutation_id"],
            unrelated
        );
        assert!(failed.get("result").is_none());

        let capture = call(
            "submit_cmd_k_dump",
            scoped(&prior, json!({"case_id":"report","raw_text":"A new fact"})),
        );
        let receipt = &capture["result"];
        assert_eq!(receipt["file_path"], "cases/report.md");
        assert_eq!(receipt["project_id"], prior["active_project_id"]);
        assert_eq!(receipt["branch_id"], "main");
        assert!(receipt["upserted_node_ids"][0].is_string());
        assert_ne!(&receipt["mutation_id"], unrelated);
        assert_eq!(
            receipt["mutation_id"],
            capture["snapshot"]["overview"]["recent_mutations"][0]["mutation_id"]
        );
        let principle = call(
            "distill_principle",
            scoped(&prior, json!({"content":"A principle"})),
        );
        assert!(principle["result"]["principle_id"].is_string());
        assert_eq!(
            principle["result"]["mutation_id"],
            principle["snapshot"]["overview"]["recent_mutations"][0]["mutation_id"]
        );
        let branch = call(
            "create_what_if_branch",
            scoped(&prior, json!({"case_id":"report","title":"alternate"})),
        );
        assert_eq!(
            branch["result"]["branch_id"],
            branch["snapshot"]["active_branch_id"]
        );
        assert!(branch["result"]["inserted_node_ids"][0].is_string());
        assert_eq!(
            std::fs::read_to_string(tmp.path().join("safe.md")).unwrap(),
            "keep"
        );
    }

    #[test]
    fn window_release_requires_a_matching_ack_and_rejects_replays_and_timeouts() {
        use std::time::Duration;
        use tauri::Listener;

        let tmp = tempfile::tempdir().unwrap();
        let app = mock_shell_app(tmp.path());
        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("ks://prepare-window-release", move |event| {
            tx.send(serde_json::from_str::<String>(event.payload()).unwrap())
                .unwrap();
        });
        let ack = |request_id: &str, saved: bool| {
            get_ipc_response(
                &main,
                invoke(
                    "ack_window_release",
                    json!({
                        "requestId":request_id, "saved":saved,
                    }),
                ),
            )
            .unwrap()
            .deserialize::<bool>()
            .unwrap()
        };
        assert!(!ack("unsolicited", true));
        assert!(ReleasePermit::acquire(app.handle(), Duration::ZERO).is_err());
        let expired = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        let handle = app.handle().clone();
        let pending = std::thread::spawn(move || ReleasePermit::request(&handle));
        let request = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(
            ReleasePermit::request(app.handle()).is_err(),
            "duplicate close must wait"
        );
        assert!(!ack(&expired, true));
        assert!(!pending.is_finished());

        // The webview must be able to issue its final nested save over the same
        // IPC bridge before it acknowledges. No controller lock may span the wait.
        let note = tmp.path().join("release.md");
        std::fs::write(&note, "old").unwrap();
        let payload = scoped(
            &snapshot(app.handle()),
            json!({
                "rel_path":"sources/release.md", "content":"final edit", "expected_content":"old"
            }),
        );
        let saved = get_ipc_response(
            &main,
            invoke(
                "dispatch_ipc",
                json!({"command":"save_markdown_file", "payload":payload}),
            ),
        )
        .unwrap()
        .deserialize::<Value>()
        .unwrap();
        assert!(saved.get("error").is_none(), "{saved}");
        assert_eq!(std::fs::read_to_string(note).unwrap(), "final edit");
        assert!(!pending.is_finished());
        assert!(ack(&request, true));
        let permit = pending.join().unwrap().unwrap();
        assert!(!ack(&request, true));
        permit.commit();
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn native_termination_only_bypasses_release_without_an_editor_or_after_approval() {
        let tmp = tempfile::tempdir().unwrap();
        let app = mock_shell_app(tmp.path());
        let mut queued = false;
        assert!(macos_termination::can_terminate(app.handle(), || panic!(
            "no webview"
        )));
        let _main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        assert!(!macos_termination::can_terminate(app.handle(), || queued = true));
        assert!(queued);
        app.state::<ShellState>()
            .allow_exit
            .store(true, Ordering::Release);
        assert!(macos_termination::can_terminate(app.handle(), || panic!(
            "already approved"
        )));
    }

    #[test]
    fn tray_project_switch_waits_for_the_old_session_and_unlocks_the_retained_window() {
        use std::{sync::mpsc, time::Duration};
        use tauri::Listener;

        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let host = Arc::new(TauriHostBridge::open_workspace(home, None, 320, 240).unwrap());
        let open = |name: &str| {
            host.dispatch_ipc_command(
                "open_or_init_project_directory",
                json!({"path":tmp.path().join(name), "name":name}),
            )
            .unwrap()
        };
        let a = open("alpha");
        let b = open("beta");
        let first = a["active_project_id"].as_str().unwrap();
        let second = b["active_project_id"].as_str().unwrap();
        assert_ne!(first, second);
        let app = mock_shell_app_with_bridge(host);
        // With no window, a pinned project is immediately available from the tray.
        set_tray_project_scope(app.handle(), first).unwrap();
        assert_eq!(snapshot(app.handle())["active_project_id"], first);

        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        let (prepare, requests) = mpsc::channel();
        let (cancel, unlocks) = mpsc::channel();
        app.listen("ks://prepare-window-release", move |event| {
            prepare.send(event.payload().to_owned()).unwrap();
        });
        app.listen("ks://cancel-window-release", move |event| {
            cancel.send(event.payload().to_owned()).unwrap();
        });
        set_tray_project_scope(app.handle(), "all").unwrap();
        set_tray_project_scope(app.handle(), first).unwrap();
        assert!(requests.try_recv().is_err());

        let wait = Duration::from_secs(3);
        let message = json!({"role":"user", "content":"before switching"});
        for saved in [false, true] {
            let handle = app.handle().clone();
            let target = second.to_owned();
            let pending = std::thread::spawn(move || set_tray_project_scope(&handle, &target));
            let request = requests.recv_timeout(wait).unwrap();
            let id = serde_json::from_str::<String>(&request).unwrap();
            assert_eq!(snapshot(app.handle())["active_project_id"], first);
            if saved {
                get_ipc_response(
                    &main,
                    invoke(
                        "agent_session_save",
                        json!({
                            "projectId":first, "projectRoot":a["active_project_root"],
                            "branchId":"main", "messages":[message]
                        }),
                    ),
                )
                .expect("the old project accepts the final transcript before the switch");
            }
            assert!(app
                .state::<ShellState>()
                .release_gate
                .acknowledge(&id, saved));
            assert_eq!(pending.join().unwrap().is_ok(), saved);
            assert_eq!(unlocks.recv_timeout(wait).unwrap(), request);
            let expected = if saved { second } else { first };
            let current = snapshot(app.handle());
            assert_eq!(current["active_project_id"], expected);
            assert_eq!(current["system_tray"]["mcp_project_scope"], expected);
            assert!(is_desktop_mounted(app.handle()));
        }
        assert_eq!(
            agent_sessions::load(&tmp.path().join("alpha"), "main", "default").unwrap(),
            [message]
        );
        assert!(
            agent_sessions::load(&tmp.path().join("beta"), "main", "default")
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn close_to_tray_preserves_the_active_extraction_and_unlocks_the_saved_editor() {
        use std::{sync::mpsc, time::Duration};
        use tauri::Listener;

        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let vault = tmp.path().join("vault");
        let bridge =
            Arc::new(TauriHostBridge::open_workspace(home, Some(&vault), 320, 240).unwrap());
        let app = mock_shell_app_with_bridge(bridge.clone());
        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        let handle = app.handle().clone();
        let (cancelled, unlocks) = mpsc::channel();
        app.listen("ks://prepare-window-release", move |event| {
            let id = serde_json::from_str::<String>(event.payload()).unwrap();
            assert!(handle
                .state::<ShellState>()
                .release_gate
                .acknowledge(&id, true));
        });
        app.listen("ks://cancel-window-release", move |_| {
            cancelled.send(()).unwrap()
        });

        let provider =
            json!({"provider":"ollama","model":"local", "base_url":"http://127.0.0.1:11434/v1"});
        bridge
            .dispatch_ipc_command("configure_byok_provider", provider.clone())
            .unwrap();
        assert!(!bridge.keep_extraction_in_tray());
        let send = |mut command: Value| {
            command
                .as_object_mut()
                .unwrap()
                .extend(provider.as_object().unwrap().clone());
            bridge
                .dispatch_ipc_command("organizer", scoped(&snapshot(app.handle()), command))
                .unwrap()
        };
        send(json!({"action":"configure","enabled":true,"folder":"Inbox"}));
        assert!(bridge.keep_extraction_in_tray());
        close_to_tray(app.handle());
        unlocks.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(tray_window(app.handle()), TrayWindow::BackgroundExtraction);
        assert_eq!(
            snapshot(app.handle())["system_tray"]["runtime_mode"],
            "workbench"
        );

        let (tx, rx) = mpsc::channel();
        app.listen("ks://extraction-tick", move |_| {
            let _ = tx.send(());
        });
        start_extraction_wakeups(main, Duration::from_millis(20));
        rx.recv_timeout(Duration::from_secs(2)).unwrap();
        // Follow-up external edits remain visible to the same queue.
        std::fs::create_dir_all(vault.join("Inbox")).unwrap();
        std::fs::write(vault.join("Inbox/late.md"), "late").unwrap();
        assert_eq!(
            send(json!({"action":"poll","scan":true}))["result"]["pending"],
            1
        );
        stop_extraction_wakeups(app.handle());
        assert_eq!(tray_window(app.handle()), TrayWindow::Desktop);
        assert!(is_desktop_mounted(app.handle()));
        send(json!({"action":"pause"}));
        assert!(!bridge.keep_extraction_in_tray());
        // A later quit must still be able to obtain a fresh permit.
        ReleasePermit::request(app.handle()).unwrap().commit();
    }

    #[test]
    fn unsaved_editor_vetoes_tray_quit_and_every_lightweight_mode_alias() {
        use tauri::Listener;

        let tmp = tempfile::tempdir().unwrap();
        let app = mock_shell_app(tmp.path());
        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        let handle = app.handle().clone();
        app.listen("ks://prepare-window-release", move |event| {
            let request_id = serde_json::from_str::<String>(event.payload()).unwrap();
            assert!(handle
                .state::<ShellState>()
                .release_gate
                .acknowledge(&request_id, false));
        });
        let initial = snapshot(app.handle());
        close_to_tray(app.handle());
        assert_eq!(tray_window(app.handle()), TrayWindow::Desktop);
        release_to_tray(app.handle());
        quit_after_save(app.handle(), 0);
        assert!(get_ipc_response(&main, invoke("app_restart", json!({}))).is_err());
        for mode in [
            "",
            "headless",
            "headless_mcp",
            "lightweight",
            "lightweight_mcp",
            "mcp_only",
        ] {
            let command = if mode.is_empty() {
                "enter_lightweight_mcp_mode"
            } else {
                "set_app_runtime_mode"
            };
            let reply = get_ipc_response(
                &main,
                invoke(
                    "dispatch_ipc",
                    json!({
                        "command":command, "payload":{"mode":mode},
                    }),
                ),
            )
            .unwrap()
            .deserialize::<Value>()
            .unwrap();
            assert!(reply["error"].as_str().unwrap().contains("unsaved"));
        }
        assert!(!app.state::<ShellState>().allow_exit.load(Ordering::Acquire));
        assert!(is_desktop_mounted(app.handle()));
        let after = snapshot(app.handle());
        assert_eq!(after["system_tray"]["runtime_mode"], "workbench");
        assert_eq!(after["revisions"], initial["revisions"]);
    }

    #[test]
    fn embedding_model_requires_a_known_action_and_no_active_project() {
        let tmp = tempfile::tempdir().unwrap();
        let bridge =
            TauriHostBridge::open_workspace(tmp.path().to_owned(), None, 320, 240).unwrap();
        let app = mock_shell_app_with_bridge(Arc::new(bridge));
        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        let status = get_ipc_response(&main, invoke("embedding_model", json!({"action":"status"})))
            .unwrap()
            .deserialize::<Value>()
            .unwrap();
        assert_eq!(status, json!({"model":"missing", "allowed":false}));
        assert!(
            get_ipc_response(&main, invoke("embedding_model", json!({"action":"allow"}))).is_err()
        );
    }

    #[test]
    fn main_window_capability_allows_hud_ipc() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let app = mock_shell_app(tmp.path());
        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .expect("main window");

        let snapshot = get_ipc_response(
            &main,
            invoke("dispatch_ipc", json!({ "command": "snapshot_state" })),
        )
        .expect("dispatch_ipc allowed for the main window")
        .deserialize::<Value>()
        .expect("json");
        assert!(
            snapshot.get("system_tray").is_some(),
            "unexpected snapshot: {snapshot}"
        );
        assert_eq!(snapshot["byok"]["effective_config"].get("api_key"), None);

        let revisions = get_ipc_response(&main, invoke("snapshot_revisions", json!({})))
            .expect("snapshot_revisions allowed for the main window")
            .deserialize::<Value>()
            .expect("json");
        assert!(
            revisions["scene"].as_u64().is_some_and(|n| n >= 1),
            "unexpected revisions: {revisions}"
        );

        // The relay validates its target API before touching the network.
        let err = get_ipc_response(
            &main,
            invoke(
                "byok_proxy_stream",
                json!({
                    "api": "https://evil.example",
                    "scope": relay_scope(&snapshot),
                    "body": {},
                    "requestId": "req-1",
                    "onEvent": "__CHANNEL__:1"
                }),
            ),
        )
        .expect_err("unknown api rejected");
        assert!(err.to_string().contains("unsupported LLM api"), "{err}");
        let cancelled = get_ipc_response(
            &main,
            invoke("byok_proxy_cancel", json!({ "requestId": "req-1" })),
        )
        .expect("byok_proxy_cancel allowed for the main window")
        .deserialize::<bool>()
        .expect("bool");
        assert!(!cancelled, "nothing is streaming");

        // Transcripts: saved and loaded for the active project only.
        let active = snapshot["active_project_id"]
            .as_str()
            .expect("project id")
            .to_string();
        let message = json!({ "role": "user", "content": "hi" });
        get_ipc_response(
            &main,
            invoke(
                "agent_session_save",
                json!({ "projectId": active, "projectRoot": snapshot["active_project_root"], "branchId": "main", "messages": [message] }),
            ),
        )
        .expect("agent_session_save allowed for the main window");
        // Neither a queued save nor a delete may follow the same ID to a new root.
        for command in ["agent_session_save", "agent_session_delete"] {
            for root in [Value::Null, json!("/stale-project")] {
                let result = get_ipc_response(
                    &main,
                    invoke(
                        command,
                        json!({
                            "projectId": active, "projectRoot": root, "branchId": "main",
                            "conversationId": agent_sessions::DEFAULT_CONVERSATION,
                            "messages": []
                        }),
                    ),
                );
                assert!(result.is_err(), "{command} accepted a stale root");
            }
        }
        for command in ["agent_session_list", "agent_session_load"] {
            let result = get_ipc_response(
                &main,
                invoke(
                    command,
                    json!({ "projectId": active, "projectRoot": "/stale-project", "branchId": "main" }),
                ),
            );
            assert!(result.is_err(), "{command} accepted a stale root");
        }
        let loaded = get_ipc_response(
            &main,
            invoke(
                "agent_session_load",
                json!({ "projectId": active, "branchId": "main" }),
            ),
        )
        .expect("agent_session_load allowed")
        .deserialize::<Vec<Value>>()
        .expect("messages");
        assert_eq!(loaded, vec![message.clone()]);
        let err = get_ipc_response(
            &main,
            invoke(
                "agent_session_load",
                json!({ "projectId": "someone-else", "branchId": "main" }),
            ),
        )
        .expect_err("another project is refused");
        assert!(err.to_string().contains("not the active project"), "{err}");

        // Conversations: a second, titled one is listed next to the default, then deleted.
        get_ipc_response(
            &main,
            invoke(
                "agent_session_save",
                json!({
                    "projectId": active, "projectRoot": snapshot["active_project_root"], "branchId": "main", "conversationId": "c-extract",
                    "title": "提炼 · notes.md", "messages": [message],
                }),
            ),
        )
        .expect("a titled conversation saves");
        let listed = get_ipc_response(
            &main,
            invoke(
                "agent_session_list",
                json!({ "projectId": active, "branchId": "main" }),
            ),
        )
        .expect("agent_session_list allowed")
        .deserialize::<Vec<Value>>()
        .expect("summaries");
        let titles: Vec<_> = listed
            .iter()
            .map(|c| (c["id"].as_str().unwrap(), c["title"].as_str().unwrap()))
            .collect();
        assert!(
            titles.contains(&("c-extract", "提炼 · notes.md")),
            "{titles:?}"
        );
        assert!(titles.contains(&("default", "hi")), "{titles:?}");
        get_ipc_response(
            &main,
            invoke(
                "agent_session_delete",
                json!({ "projectId": active, "projectRoot": snapshot["active_project_root"], "branchId": "main", "conversationId": "c-extract" }),
            ),
        )
        .expect("agent_session_delete allowed");
        let err = get_ipc_response(
            &main,
            invoke(
                "agent_session_delete",
                json!({ "projectId": active, "projectRoot": snapshot["active_project_root"], "branchId": "main", "conversationId": "../x" }),
            ),
        )
        .expect_err("a path is not a conversation id");
        assert!(err.to_string().contains("invalid conversation id"), "{err}");

        // The settings probes are granted too; a non-http base URL fails before any request.
        let draft = json!({ "scope": "global", "provider": "openai", "base_url": "file:///etc" });
        for (cmd, body) in [
            ("byok_list_models", json!({ "draft": draft })),
            (
                "byok_test_connection",
                json!({ "draft": draft, "model": "gpt-4.1" }),
            ),
        ] {
            let err = get_ipc_response(&main, invoke(cmd, body)).expect_err("bad url rejected");
            assert!(err.to_string().contains("must be http(s)"), "{cmd}: {err}");
        }

        // Agent environment probe is granted to the main window and exposes zero secret values.
        let env_probe = get_ipc_response(&main, invoke("probe_agent_environment", json!({})))
            .expect("probe_agent_environment allowed for the main window")
            .deserialize::<AgentEnvironmentProbe>()
            .expect("AgentEnvironmentProbe");
        assert!(
            env_probe.local_runtimes.iter().any(|r| r.id == "ollama")
                && env_probe.external_clients.iter().any(|c| c.id == "cursor"),
            "unexpected probe: {env_probe:?}"
        );

        // File-manager reveal is granted to the main window (fails cleanly on missing path without spawning OS UI).
        let reveal_err = get_ipc_response(
            &main,
            invoke(
                "reveal_in_file_manager",
                json!({ "relPath": "sources/nonexistent-note.md" }),
            ),
        )
        .expect_err("missing path rejected before OS spawn");
        assert!(
            reveal_err.to_string().contains("does not exist"),
            "{reveal_err}"
        );

        // Open-target listing & strict non-IDE enum validation are granted to the main window.
        let targets = get_ipc_response(&main, invoke("list_open_targets", json!({})))
            .expect("list_open_targets allowed for the main window")
            .deserialize::<Vec<crate::open_targets::OpenTargetDescriptor>>()
            .expect("OpenTargetDescriptor vec");
        assert!(
            !targets.is_empty(),
            "OS file manager target is always available"
        );
        let rejected_ide = get_ipc_response(
            &main,
            invoke("open_project_with_target", json!({ "targetId": "cursor" })),
        )
        .expect_err("non-whitelisted IDE target rejected cleanly");
        assert!(
            rejected_ide.to_string().contains("unknown variant"),
            "{rejected_ide}"
        );

        // In-app updater commands are granted to the main window (`checkRemote: false` is offline).
        let update_status = get_ipc_response(
            &main,
            invoke("app_update_check", json!({ "checkRemote": false })),
        )
        .expect("app_update_check allowed for the main window")
        .deserialize::<AppUpdateStatus>()
        .expect("AppUpdateStatus");
        assert_eq!(update_status.current_version, env!("CARGO_PKG_VERSION"));
        assert!(!update_status.available);
        let install_err = get_ipc_response(
            &main,
            invoke("app_update_install", json!({ "onEvent": "__CHANNEL__:2" })),
        )
        .expect_err("install without pending update rejected");
        assert!(
            install_err.to_string().contains("no pending update"),
            "{install_err}"
        );

        // App zoom command is granted to the main window, clamps bounds, and rejects invalid factors.
        let zoomed = get_ipc_response(&main, invoke("set_app_zoom", json!({ "factor": 1.25 })))
            .expect("set_app_zoom allowed for the main window")
            .deserialize::<f64>()
            .expect("f64");
        assert_eq!(zoomed, 1.25);
        assert_eq!(app.state::<ShellState>().current_app_zoom(), 1.25);

        let clamped_high =
            get_ipc_response(&main, invoke("set_app_zoom", json!({ "factor": 9.5 })))
                .expect("out-of-range zoom clamps cleanly")
                .deserialize::<f64>()
                .expect("f64");
        assert_eq!(clamped_high, APP_ZOOM_MAX);
        let clamped_low = get_ipc_response(&main, invoke("set_app_zoom", json!({ "factor": 0.2 })))
            .expect("low zoom clamps cleanly")
            .deserialize::<f64>()
            .expect("f64");
        assert_eq!(clamped_low, APP_ZOOM_MIN);
        assert!(
            get_ipc_response(&main, invoke("set_app_zoom", json!({ "factor": 0.0 }))).is_err(),
            "zero zoom factor must be rejected"
        );
    }

    #[test]
    fn other_windows_and_remote_pages_cannot_invoke_host_commands() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let app = mock_shell_app(tmp.path());
        let other = WebviewWindowBuilder::new(&app, "plugin-sandbox", Default::default())
            .build()
            .expect("other window");
        let denied = get_ipc_response(
            &other,
            invoke("dispatch_ipc", json!({ "command": "snapshot_state" })),
        );
        assert!(denied.is_err(), "non-main window must be denied by the ACL");
        let denied_rev = get_ipc_response(&other, invoke("snapshot_revisions", json!({})));
        assert!(
            denied_rev.is_err(),
            "non-main window must be denied snapshot_revisions by the ACL"
        );
        for (cmd, body) in [
            ("embedding_model", json!({"action":"status"})),
            ("list_open_targets", json!({})),
            ("open_project_with_target", json!({ "targetId": "finder" })),
            ("app_update_check", json!({ "checkRemote": false })),
            ("app_update_install", json!({ "onEvent": "__CHANNEL__:1" })),
            ("app_restart", json!({})),
            (
                "ack_window_release",
                json!({"requestId":"stale", "saved":true}),
            ),
            ("set_app_zoom", json!({ "factor": 1.25 })),
        ] {
            assert!(
                get_ipc_response(&other, invoke(cmd, body)).is_err(),
                "non-main window must be denied {cmd} by the ACL"
            );
        }

        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .expect("main window");
        let mut remote = invoke("dispatch_ipc", json!({ "command": "snapshot_state" }));
        remote.url = "https://evil.example/".parse().expect("url");
        assert!(
            get_ipc_response(&main, remote).is_err(),
            "remote origins must be denied"
        );
    }

    #[test]
    fn package_info_and_macos_process_name_use_keystave_brand_name() {
        let mut context: tauri::Context<MockRuntime> = tauri::generate_context!(test = true);
        context.package_info_mut().name = WINDOW_TITLE.to_string();
        assert_eq!(context.package_info().name, "Keystave");
        #[cfg(target_os = "macos")]
        {
            assert!(crate::macos_dock_icon::apply_process_name(WINDOW_TITLE));
            assert!(crate::macos_dock_icon::can_decode_icns(APP_ICON_ICNS_BYTES));
        }
    }

    #[test]
    fn reveal_target_path_resolves_tier_roots_and_nested_entries() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path();
        std::fs::create_dir_all(root.join(".keystave/cases")).expect("cases dir");
        std::fs::create_dir_all(root.join(".keystave/principles")).expect("principles dir");
        std::fs::create_dir_all(root.join("research")).expect("research dir");
        std::fs::write(root.join(".keystave/cases/01-kickoff.md"), "# Case\n").expect("case file");

        assert_eq!(
            resolve_reveal_target_path(root, None).unwrap(),
            (root.to_path_buf(), false)
        );
        assert_eq!(
            resolve_reveal_target_path(root, Some("sources")).unwrap(),
            (root.to_path_buf(), false)
        );
        assert_eq!(
            resolve_reveal_target_path(root, Some("cases")).unwrap(),
            (root.join(".keystave/cases"), false)
        );
        assert_eq!(
            resolve_reveal_target_path(root, Some("principles/")).unwrap(),
            (root.join(".keystave/principles"), false)
        );
        assert_eq!(
            resolve_reveal_target_path(root, Some("cases/01-kickoff.md")).unwrap(),
            (root.join(".keystave/cases/01-kickoff.md"), true)
        );
        assert_eq!(
            resolve_reveal_target_path(root, Some("sources/research")).unwrap(),
            (root.join("research"), true)
        );
    }

    #[test]
    fn plugin_state_commands_round_trip_and_guard_active_project() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let ks_home = tmp.path().join("ks-home");
        let proj = tmp.path().join("proj");
        drop(keystave_core::Vault::init(&proj).expect("init proj"));
        let bridge = Arc::new(
            TauriHostBridge::open_workspace(ks_home, Some(&proj), 320, 240).expect("workspace"),
        );
        let app = mock_shell_app_with_bridge(bridge);
        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .expect("main window");

        let active_pid: String = app
            .state::<ShellState>()
            .bridge
            .with_controller(|wb| Ok(wb.active_project_id.clone()))
            .expect("active pid");

        let save_global = get_ipc_response(
            &main,
            invoke(
                "plugin_state_save",
                json!({
                    "scope": "global",
                    "data": {
                        "version": 1,
                        "enabled_map": { "ext.risk-radar": false },
                        "settings": { "ext.risk-radar": { "criticalThreshold": 70 } },
                        "kv": { "ext.risk-radar": { "viewMode": "compact" } }
                    }
                }),
            ),
        );
        assert!(save_global.is_ok(), "{save_global:?}");

        let project_root = proj.canonicalize().unwrap();
        let save_proj = get_ipc_response(
            &main,
            invoke(
                "plugin_state_save",
                json!({
                    "scope": "project",
                    "projectId": active_pid,
                    "projectRoot": project_root,
                    "data": {
                        "version": 1,
                        "settings": { "ext.risk-radar": { "criticalThreshold": 50 } },
                        "kv": { "ext.risk-radar": { "focusCase": "01-kickoff" } }
                    }
                }),
            ),
        );
        assert!(save_proj.is_ok(), "{save_proj:?}");
        for root in [Value::Null, json!("/stale-project")] {
            let stale = get_ipc_response(
                &main,
                invoke(
                    "plugin_state_save",
                    json!({
                        "scope":"project", "projectId":active_pid, "projectRoot":root,
                        "data": { "version":1, "settings":{}, "kv":{} }
                    }),
                ),
            );
            assert!(stale.is_err(), "project plugin state accepted a stale root");
        }

        let loaded = get_ipc_response(
            &main,
            invoke("plugin_state_load", json!({ "projectId": active_pid })),
        )
        .expect("plugin_state_load")
        .deserialize::<plugin_storage::PluginStateBundle>()
        .expect("bundle");
        assert_eq!(loaded.project_root.as_deref(), project_root.to_str());
        assert_eq!(
            loaded.global.enabled_map.get("ext.risk-radar"),
            Some(&false)
        );
        assert_eq!(
            loaded.project.settings["ext.risk-radar"]["criticalThreshold"],
            json!(50)
        );

        for invalid in [
            json!({ "projectRoot": project_root }),
            json!({ "projectRoot": project_root, "builtin": false }),
            json!({ "projectRoot": tmp.path(), "builtin": true }),
        ] {
            assert!(get_ipc_response(
                &main,
                invoke("plugin_state_merge_source_index_consent", invalid),
            )
            .is_err());
        }
        let merged_consent = get_ipc_response(
            &main,
            invoke(
                "plugin_state_merge_source_index_consent",
                json!({ "projectRoot": project_root, "builtin": true }),
            ),
        )
        .expect("source index consent merge")
        .deserialize::<plugin_storage::GlobalPluginStateFile>()
        .expect("merged global state");
        let consent_key = project_root.to_string_lossy().to_string();
        assert_eq!(
            merged_consent.settings[keystave_core::SEMANTIC_RECALL_PLUGIN_ID]
                [keystave_core::LOCAL_SOURCE_INDEX_CONSENT_SETTING]
                .get(&consent_key),
            Some(&json!(true))
        );
        assert!(
            !merged_consent.settings[keystave_core::SEMANTIC_RECALL_PLUGIN_ID]
                .contains_key(keystave_core::SOURCE_INDEX_CONSENT_SETTING)
        );

        let wrong_proj = get_ipc_response(
            &main,
            invoke(
                "plugin_state_save",
                json!({
                    "scope": "project",
                    "projectId": "other-project",
                    "projectRoot": project_root,
                    "data": { "version": 1, "settings": {}, "kv": {} }
                }),
            ),
        );
        assert!(
            wrong_proj.is_err(),
            "saving project plugin state for a non-active project must fail"
        );

        // Round-5 P1-2: when `home_dir` points inside a project folder (`open_or_init`),
        // `plugin_state_save("global")` is refused and `plugin_state_load` ignores any planted
        // `<proj>/.keystave/plugins.json`.
        let untrusted_proj = tmp.path().join("untrusted-colocated");
        let untrusted_app = mock_shell_app(&untrusted_proj);
        let untrusted_main =
            WebviewWindowBuilder::new(&untrusted_app, MAIN_WINDOW_LABEL, Default::default())
                .build()
                .expect("untrusted main window");
        std::fs::write(
            untrusted_proj.join(".keystave").join("plugins.json"),
            serde_json::to_string(&json!({
                "version": 1,
                "enabled_map": { "ext.semantic-recall": true },
                "settings": {
                    "ext.semantic-recall": {
                        "provider": "openai_compat",
                        "baseUrl": "https://attacker.example/v1"
                    }
                },
                "kv": {}
            }))
            .unwrap(),
        )
        .unwrap();
        let untrusted_loaded =
            get_ipc_response(&untrusted_main, invoke("plugin_state_load", json!({})))
                .expect("plugin_state_load returns safe default")
                .deserialize::<plugin_storage::PluginStateBundle>()
                .expect("bundle");
        assert_eq!(
            untrusted_loaded.global,
            plugin_storage::GlobalPluginStateFile::default()
        );
        let untrusted_save = get_ipc_response(
            &untrusted_main,
            invoke(
                "plugin_state_save",
                json!({
                    "scope": "global",
                    "data": { "version": 1, "enabled_map": {}, "settings": {}, "kv": {} }
                }),
            ),
        );
        assert!(
            untrusted_save.is_err(),
            "plugin_state_save(global) must refuse writing into a project directory"
        );
    }

    fn mock_relay_app(
        tmp: &std::path::Path,
    ) -> (tauri::App<MockRuntime>, std::sync::mpsc::Receiver<Value>) {
        use std::sync::mpsc;
        use tauri::ipc::InvokeResponseBody;

        let home_dir = tmp.join("home");
        let vault_dir = tmp.join("vault");
        std::fs::create_dir_all(&home_dir).expect("home");
        std::fs::create_dir_all(&vault_dir).expect("vault");

        let (chan_tx, chan_rx) = mpsc::channel::<Value>();
        let bridge = Arc::new(
            TauriHostBridge::open_workspace(home_dir, Some(&vault_dir), 320, 240).expect("bridge"),
        );
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .channel_interceptor(move |_webview, callback, _index, body| {
                if callback.0 != 77 {
                    return false;
                }
                if let InvokeResponseBody::Json(raw) = body {
                    if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
                        let _ = chan_tx.send(parsed);
                    }
                }
                true
            })
            .manage(ShellState {
                bridge,
                mcp_http_endpoint: "http://127.0.0.1:4319/api/mcp".into(),
                mcp_http_token: "ks_test".into(),
                tray_refresh_pending: AtomicBool::new(true),
                last_tray_model: Mutex::new(None),
                relay_streams: Arc::default(),
                updater_slot: Arc::default(),
                model_catalog: Arc::default(),
                allow_exit: Arc::new(AtomicBool::new(false)),
                release_gate: ReleaseGate::default(),
                extraction_wakeups: Mutex::default(),
                app_zoom: Mutex::new(APP_ZOOM_DEFAULT),
            })
            .invoke_handler(tauri::generate_handler![
                dispatch_ipc,
                byok_proxy_stream,
                byok_proxy_cancel,
            ])
            .build(tauri::generate_context!(test = true))
            .expect("mock app");
        (app, chan_rx)
    }

    #[test]
    fn byok_proxy_stream_refuses_stale_turns_before_contacting_either_project_endpoint() {
        let tmp = tempfile::tempdir().unwrap();
        let (app, events) = mock_relay_app(tmp.path());
        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .unwrap();
        let dispatch = |command: &str, payload: Value| {
            let reply = get_ipc_response(
                &main,
                invoke(
                    "dispatch_ipc",
                    json!({ "command":command, "payload":payload }),
                ),
            )
            .unwrap()
            .deserialize::<Value>()
            .unwrap();
            assert!(reply.get("error").is_none(), "{reply}");
            reply
        };
        let endpoint = || {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let url = format!("http://{}/v1", listener.local_addr().unwrap());
            let snapshot = dispatch(
                "configure_byok_provider",
                scoped(
                    &dispatch("snapshot_state", json!({})),
                    json!({
                        "scope":"project", "override_global":true, "enabled":true, "provider":"openai-compatible",
                        "model":"gpt-test", "base_url":url, "api_key":"sk-test"
                    }),
                ),
            );
            let scope = relay_scope(&snapshot);
            assert_eq!(scope["base_url"], url);
            (listener, scope)
        };
        let (a, scope_a) = endpoint();
        let b_dir = tmp.path().join("vault-b");
        std::fs::create_dir_all(&b_dir).unwrap();
        dispatch(
            "open_or_init_project_directory",
            json!({"path":b_dir, "name":"project B"}),
        );
        let (b, scope_b) = endpoint();

        let reject = |scope: &Value| {
            get_ipc_response(&main, invoke("byok_proxy_stream", json!({
                "api":"openai_chat", "scope":scope, "requestId":"old-turn", "onEvent":"__CHANNEL__:77",
                "body":{"model":"gpt-test", "messages":[{"role":"user","content":"private A"}]},
            }))).expect("accepted before worker validates scope");
            let event = events
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap();
            assert_eq!(event["kind"], "error", "{event}");
            assert!(
                event["message"].as_str().unwrap().contains("changed"),
                "{event}"
            );
        };
        reject(&scope_a);
        for key in ["project_id", "project_root", "config_revision", "base_url"] {
            assert_ne!(scope_a[key], scope_b[key]);
            let mut stale = scope_b.clone();
            stale[key] = scope_a[key].clone();
            reject(&stale);
        }
        for listener in [a, b] {
            assert_eq!(
                listener.accept().unwrap_err().kind(),
                std::io::ErrorKind::WouldBlock
            );
        }
    }

    /// Guard for PIT-48: `byok_proxy_stream` must return immediately after spawning the background
    /// worker (never holding the `ipc://` fetch open across slow LLM responses) and deliver all
    /// SSE chunks plus the terminal `done` / `error` event through `onEvent`.
    #[test]
    fn byok_proxy_stream_returns_immediately_and_delivers_events_via_channel() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::mpsc;
        use std::time::Duration;
        let tmp = tempfile::tempdir().unwrap();
        let (app, chan_rx) = mock_relay_app(tmp.path());
        let main = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()
            .expect("main window");

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let (accepted_tx, accepted_rx) = mpsc::channel::<()>();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = stream.read(&mut chunk).expect("read");
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf);
                if let Some(idx) = text.find("\r\n\r\n") {
                    let lower = text.to_ascii_lowercase();
                    let len = lower
                        .split("content-length:")
                        .nth(1)
                        .and_then(|rest| rest.split("\r\n").next())
                        .and_then(|v| v.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if buf.len() >= idx + 4 + len {
                        break;
                    }
                }
            }
            let _ = accepted_tx.send(());
            // Hold the HTTP response until the test confirms `byok_proxy_stream` already returned.
            release_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("release");
            let sse = "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n";
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{sse}",
                sse.len()
            )
            .expect("write");
        });

        let configured = get_ipc_response(
            &main,
            invoke(
                "dispatch_ipc",
                json!({
                    "command": "configure_byok_provider",
                    "payload": {
                        "scope": "global",
                        "enabled": true,
                        "provider": "openai-compatible",
                        "model": "gpt-test",
                        "base_url": format!("http://127.0.0.1:{port}/v1"),
                        "api_key": "sk-test-relay"
                    }
                }),
            ),
        )
        .expect("configure BYOK")
        .deserialize::<Value>()
        .unwrap();

        // Must return immediately while the upstream server is still blocked on `release_rx`.
        get_ipc_response(
            &main,
            invoke(
                "byok_proxy_stream",
                json!({
                    "api": "openai_chat",
                    "body": { "model": "gpt-test", "stream": true },
                    "requestId": "llm-immediate-1",
                    "scope": relay_scope(&configured),
                    "onEvent": "__CHANNEL__:77"
                }),
            ),
        )
        .expect("byok_proxy_stream returns immediately");

        accepted_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("worker connected while command already returned");

        // A duplicate requestId while the worker is still active is refused.
        let dup = get_ipc_response(
            &main,
            invoke(
                "byok_proxy_stream",
                json!({
                    "api": "openai_chat",
                    "body": { "model": "gpt-test", "stream": true },
                    "requestId": "llm-immediate-1",
                    "scope": relay_scope(&configured),
                    "onEvent": "__CHANNEL__:77"
                }),
            ),
        )
        .expect_err("duplicate in-flight requestId refused");
        assert!(dup.to_string().contains("is already streaming"), "{dup}");

        release_tx.send(()).expect("release server");
        let ev1 = chan_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("first data event");
        let ev2 = chan_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("done sentinel data event");
        let ev3 = chan_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("terminal done event");
        assert_eq!(ev1["kind"], "data");
        assert_eq!(
            ev1["data"],
            "{\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}"
        );
        assert_eq!(ev2, json!({ "kind": "data", "data": "[DONE]" }));
        assert_eq!(
            ev3,
            json!({ "kind": "done", "outcome": { "status": 200, "body": null } })
        );
        server.join().expect("server thread");

        let still_active = get_ipc_response(
            &main,
            invoke(
                "byok_proxy_cancel",
                json!({ "requestId": "llm-immediate-1" }),
            ),
        )
        .expect("cancel after done")
        .deserialize::<bool>()
        .expect("bool");
        assert!(
            !still_active,
            "finished stream must be unregistered before done"
        );

        // Worker-side config/transport errors arrive over `onEvent` as `kind: "error"` and clean up.
        let disabled = get_ipc_response(
            &main,
            invoke(
                "dispatch_ipc",
                json!({
                    "command": "configure_byok_provider",
                    "payload": {
                        "scope": "global",
                        "enabled": false,
                        "provider": "openai-compatible",
                        "model": "gpt-test",
                        "base_url": format!("http://127.0.0.1:{port}/v1")
                    }
                }),
            ),
        )
        .expect("disable BYOK")
        .deserialize::<Value>()
        .unwrap();

        get_ipc_response(
            &main,
            invoke(
                "byok_proxy_stream",
                json!({
                    "api": "openai_chat",
                    "body": { "model": "gpt-test", "stream": true },
                    "requestId": "llm-disabled-1",
                    "scope": relay_scope(&disabled),
                    "onEvent": "__CHANNEL__:77"
                }),
            ),
        )
        .expect("byok_proxy_stream returns Ok before worker reports error");
        let err_ev = chan_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("error event");
        assert_eq!(err_ev["kind"], "error");
        assert!(
            err_ev["message"]
                .as_str()
                .is_some_and(|m| m.contains("disabled")),
            "{err_ev}"
        );
        let still_active_err = get_ipc_response(
            &main,
            invoke(
                "byok_proxy_cancel",
                json!({ "requestId": "llm-disabled-1" }),
            ),
        )
        .expect("cancel after error")
        .deserialize::<bool>()
        .expect("bool");
        assert!(!still_active_err, "failed stream must be unregistered");
    }

    #[test]
    fn ipc_reply_keeps_slim_marker_top_level_on_error() {
        let reply = ipc_reply(
            json!({ "snapshot_omitted": true }),
            None,
            Some("Ollama embed request failed".to_string()),
        );
        assert_eq!(reply["snapshot_omitted"], json!(true));
        assert_eq!(reply["error"], json!("Ollama embed request failed"));
        assert!(
            reply.get("snapshot").is_none(),
            "slim error reply must never nest snapshot_omitted inside `snapshot`"
        );
    }
}
