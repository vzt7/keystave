# System & Desktop Host Architecture

- **Owns**: `apps/desktop/src-tauri/` (except `mcp_http.rs`, `byok_proxy.rs`, `agent_sessions.rs`, `model_catalog.rs`); `crates/keystave-renderer/`; `apps/desktop/src/workbench/tray/`
- **Tests**: `apps/desktop/src-tauri/src/{lib,tray_menu,main,desktop_shell,open_targets,app_updater}.rs` unit tests; [`m3_acceptance.rs`](../../crates/keystave-renderer/tests/m3_acceptance.rs); [`revisions.rs`](../../crates/keystave-renderer/tests/revisions.rs); [`implicit_targets.rs`](../../crates/keystave-renderer/tests/implicit_targets.rs); [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts)
- **Related**: IPC & MCP command contracts: [`ipc-and-mcp-contracts.md`](../standards/ipc-and-mcp-contracts.md); vault layout, SQLite sync & undo: [`storage-and-bitemporal.md`](storage-and-bitemporal.md); HUD boot & panels: [`workbench-and-editor.md`](../modules/workbench-and-editor.md); built-in assistant host adapters: [`assistant.md`](../modules/assistant.md)

## 1. Crate & Process Boundaries

Keystave separates domain truth, headless workbench state, native OS integration, and GPU canvas rendering into four strict layers:

1. **[`crates/keystave-core`](../../crates/keystave-core/src/lib.rs)** — Pure headless library: Markdown AST weaver, SQLite WAL + FTS5 graph cache, bi-temporal queries, 3D spatial layout math, domain modes, canvas theme resolution, `VaultWatcher`, and the stateless MCP JSON-RPC 2.0 dispatcher. Never depends on `wgpu` or `tauri`.
2. **[`crates/keystave-renderer`](../../crates/keystave-renderer/src/lib.rs)** — Headless workbench state controller (`WorkbenchController` in `workbench.rs` organized into domain submodules `viewport`, `documents`, `what_if`, `projects`, `modes`, `settings_tray`, `agent_mcp`, `helpers`, `types`, plus `SceneView`: multi-project registry, active document/branch/scrubber state, camera rig snapshot, resolved `VisualTheme`, monotonic `WorkbenchRevisions`). Holds **zero GPU resources** (`m3_exit_gate_4_the_host_holds_no_gpu`, [PIT-28](../lessons/pitfalls.md)).
3. **[`apps/desktop/src-tauri`](../../apps/desktop/src-tauri/src/lib.rs)** — Native Tauri v2 host (`TauriHostBridge`): window lifecycle, app ACL, OS system tray, loopback `POST /api/mcp`, host-side BYOK SSE proxy, signed in-app updater, external app launching, `RwLock`-backed `BridgeReadContext` decoupling stateless/WAL read-only queries (`try_dispatch_lock_free_read`) from `WorkbenchController`, and domain-scoped delta snapshots (`WorkbenchController::snapshot_state_delta`).
4. **[`apps/desktop/src`](../../apps/desktop/src/main.tsx)** — Embedded WebView frontend (`apps/desktop/dist/` built before `cargo` commands, [PIT-01](../lessons/pitfalls.md)): renders the 2D/2.5D/3D canvas on a single WebGL2 context (`#bitemporal-graph-canvas`), the CodeMirror 6 editor, and the Editorial Obsidian HUD panels.

## 2. Host Layout & Run Modes

- **[`main.rs`](../../apps/desktop/src-tauri/src/main.rs)** parses CLI flags and selects a run mode:
  - Full workbench (default): mounts the main `WebviewWindow`, system tray, watcher, and loopback MCP server.
  - `--lightweight` / `--headless-mcp`: system tray + MCP servers only, no window.
  - `--headless-http` / `--no-window`: serves only `POST /api/mcp` (no window, no tray).
  - `--mcp`: serves MCP over stdio (`keystave-desktop-tauri --mcp`).
  - `--vault`, `--port`, `--dev-url`, `--once`, and `--quiet-banner` adjust the run. Without `--vault`, `resolve_desktop_home_dir` and `try_resolve_default_workspace_vault_path` open the active valid project in `~/.keystave/projects.json`, or pass `None` to `WorkbenchController::new_with_home` so first launch starts in the empty-workspace onboarding state without creating folders under `~/.keystave/`.
- **[`desktop_shell.rs`](../../apps/desktop/src-tauri/src/desktop_shell.rs)** owns the `main` window, native `WindowEvent::DragDrop` forwarding (`ks://external-file-drop`, normalized by active `app_zoom`), native WebView zoom (`set_app_zoom`, preserved across `wake_or_mount`), host revision push notifications (`ks://revisions-changed` from `VaultWatcher` and MCP activity), macOS `TitleBarStyle::Overlay` traffic lights (`TRAFFIC_LIGHT_POSITION`) and Dock icon ([`macos_dock_icon.rs`](../../apps/desktop/src-tauri/src/macos_dock_icon.rs)), lightweight mode (§4), `TauriHostBridge::watch_vault` ([`storage-and-bitemporal.md` §3](storage-and-bitemporal.md)), and the Tauri command handlers ([`ipc-and-mcp-contracts.md` §1](../standards/ipc-and-mcp-contracts.md#1-tauri-commands)).
- **[`open_targets.rs`](../../apps/desktop/src-tauri/src/open_targets.rs)** probes installed external apps (OS file manager, Obsidian, Typora, terminals — never IDEs) and launches them via direct argv or `obsidian://open` URI without shell interpolation (`list_open_targets`, `open_project_with_target`).
- **[`app_updater.rs`](../../apps/desktop/src-tauri/src/app_updater.rs)** checks, verifies (`tauri-plugin-updater` Minisign `pubkey` in [`tauri.conf.json`](../../apps/desktop/src-tauri/tauri.conf.json)), and installs signed desktop updates from `latest.json` (built in CI by [`build-updater-manifest.py`](../../scripts/build-updater-manifest.py)).

## 3. Zero-TCP UI & Security Boundary

- **No TCP for UI or IPC.** The webview loads embedded `frontendDist` from `tauri://localhost` and reaches the host exclusively through `invoke` of commands declared in [`build.rs`](../../apps/desktop/src-tauri/build.rs) (the app ACL), granted solely to the `main` window by [`capabilities/main-window.json`](../../apps/desktop/src-tauri/capabilities/main-window.json) ([PIT-25](../lessons/pitfalls.md)). Other windows and remote origins are denied.
- **Strict CSP.** [`tauri.conf.json`](../../apps/desktop/src-tauri/tauri.conf.json) enforces `script-src 'self'` and IPC-only `connect-src`, forbidding inline `on*=` handlers, `eval`, and `new Function` ([PIT-24](../lessons/pitfalls.md)).
- **Single loopback listener.** `POST /api/mcp` is the only TCP listener in the desktop process, guarded by loopback `Host` validation, no `Origin` header, and a bearer token in `0600` `~/.keystave/config.toml` ([`ipc-and-mcp-contracts.md` §3](../standards/ipc-and-mcp-contracts.md#3-mcp-transports-and-http-access-control)).
- **Host-confined secrets.** BYOK API keys and `[mcp] http_token` live only in `0600` `~/.keystave/config.toml` and never enter project directories, snapshots, or webview storage.

## 4. System Tray & Lightweight Background Mode

Implementation: `desktop_shell.rs`, [`tray_menu.rs`](../../apps/desktop/src-tauri/src/tray_menu.rs) (`TrayMenuModel`, plain-data menu model unit-tested against snapshots), [`workbench.rs`](../../crates/keystave-renderer/src/workbench.rs), and HUD [`systemTray.ts`](../../apps/desktop/src/workbench/tray/systemTray.ts) / [`trayModel.ts`](../../apps/desktop/src/workbench/tray/trayModel.ts) / [`traySettingsStore.ts`](../../apps/desktop/src/workbench/tray/traySettingsStore.ts) (`#ks-lightweight-mcp-hud` rendered by `<WorkspaceOverlaysIsland>`).

1. **Always-present tray.** Active in both full workbench (`workbench`) and lightweight mode (`headless_mcp`): a procedural template wordmark icon (`build_keystave_tray_icon`; lightweight mode adds a badge dot) whose native menu rebuilds only when `TrayMenuModel` changes.
2. **Releasing the window (`headless_mcp`).** `enter_lightweight_mcp_mode`, `set_app_runtime_mode("headless_mcp")`, or clicking the native window close button while `close_to_tray_enabled` is `true` (default) calls `release_to_tray`: it destroys the `main` `WebviewWindow` (`desktop_shell_released = true`, `gpu_rendering_suspended = true`, webview process exits) and switches macOS to `ActivationPolicy::Accessory` (hiding the Dock icon). `RunEvent::ExitRequested` without an exit code is prevented so the host process stays resident with the vault engine, MCP servers, and tray. Shell window mutations run on a worker thread to avoid synchronous event-handler window deadlocks on Windows.
3. **Waking the workbench.** `wake_or_mount` (tray `唤起桌面工作台` / `打开设置...`, or `wake_workbench_from_tray`) restores `ActivationPolicy::Regular` on macOS, rebuilds the `main` window against the live `WorkbenchController`, and focuses it.
4. **Menu items (6 by default)** & **status options**:
   - `切换为轻量模式 (释放桌面)` ⇄ `唤起桌面工作台`
   - `托管项目` submenu: `全部项目` (`mcp_project_scope = "all"`, default) or one pinned `<project_id>`, persisted in `~/.keystave/tray-config.json` and honored by both the desktop host and `keystave mcp`.
   - `复制 MCP 接入配置`: copies `mcpServers` JSON containing both the stdio command for this binary (`mcp_vault_path`) and the loopback HTTP endpoint with its bearer header (in-HUD onboarding buttons emit plain `keystave mcp` via `buildMcpClientSnippet`).
   - `打开设置...` (wakes if needed and opens Settings › MCP), `检查更新...` (wakes if needed, opens Settings › General `#settings-app-update-group`, and runs `app_update_check`), and `退出 Keystave` (`app.exit(0)`).
   - Optional tray status (`configure_system_tray_display` in `tray-config.json`): `tray_icon_status_mode` (`none` default, or `mode` / `mcp_calls` / `stale_nodes` / `project`) and `tray_menu_show_status` (`false` default).
