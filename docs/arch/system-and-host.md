# System & Desktop Host Architecture

- **Entry points**: `apps/desktop/src-tauri/`, `crates/keystave-renderer/`, `apps/desktop/src/workbench/tray/`, `scripts/{check-version,build-updater-manifest}.py`
- **Tests**: `apps/desktop/src-tauri/src/` unit tests, [`m3_acceptance.rs`](../../crates/keystave-renderer/tests/m3_acceptance.rs), [`revisions.rs`](../../crates/keystave-renderer/tests/revisions.rs), [`implicit_targets.rs`](../../crates/keystave-renderer/tests/implicit_targets.rs), [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts)
- **Related**: IPC & MCP command contracts: [`ipc-and-mcp-contracts.md`](../standards/ipc-and-mcp-contracts.md); vault layout, secrets, SQLite sync & undo: [`storage-and-bitemporal.md`](storage-and-bitemporal.md); HUD boot & panels: [`workbench-and-editor.md`](../modules/workbench-and-editor.md); built-in assistant host adapters: [`assistant.md`](../modules/assistant.md)

## 1. Crate & Process Boundaries

Keystave enforces four strict architectural layers:

1. **[`crates/keystave-core`](../../crates/keystave-core/src/lib.rs)** — Pure headless library: Markdown AST weaver, SQLite WAL + FTS5 graph cache, bi-temporal queries, 3D layout math, domain modes, canvas theme resolution, `VaultWatcher`, secret store, and stateless MCP JSON-RPC dispatcher. Never depends on `wgpu` or `tauri`.
2. **[`crates/keystave-renderer`](../../crates/keystave-renderer/src/lib.rs)** — Headless workbench state controller (`WorkbenchController` + `SceneView`: multi-project registry, active doc/branch/scrubber state, camera snapshot, resolved theme, monotonic `WorkbenchRevisions`). Holds **zero GPU resources** ([PIT-28](../lessons/pitfalls.md)).
3. **[`apps/desktop/src-tauri`](../../apps/desktop/src-tauri/src/lib.rs)** — Native Tauri v2 host (`TauriHostBridge`): window lifecycle, app ACL, system tray, loopback `POST /api/mcp`, host BYOK SSE proxy, signed in-app updater, external app launchers, lock-free WAL read path (`RwLock`-cached `BridgeReadContext`), and domain-scoped delta snapshots.
4. **[`apps/desktop/src`](../../apps/desktop/src/main.tsx)** — Embedded WebView frontend (`apps/desktop/dist/` must build before `cargo` commands, [PIT-01](../lessons/pitfalls.md)): single WebGL2 canvas, CodeMirror 6 editor, and Editorial Obsidian HUD.

## 2. Host Layout & Run Modes

- **[`main.rs`](../../apps/desktop/src-tauri/src/main.rs)** parses CLI flags into 4 run modes:
  - **Full workbench (default)**: main `WebviewWindow`, system tray, watcher, and loopback MCP server.
  - **`--lightweight` / `--headless-mcp`**: system tray + MCP servers only (no window).
  - **`--headless-http` / `--no-window`**: `POST /api/mcp` only (no window, no tray).
  - **`--mcp`**: MCP over stdio.
  - Without `--vault`, opens the active valid project in `~/.keystave/projects.json`, or starts in empty-workspace onboarding without creating folders under `~/.keystave/`.
- The [fixture launcher](../../tests/project-e2e/open.mjs) sets `KEYSTAVE_FIXTURE_WEBVIEW=1` for a private WebView on each mount, with a separate [test home](../../tests/datasets/README.md#replaying-the-desktop-import) and an OS-assigned MCP port. Normal launches keep their persistent WebView.
- **[`desktop_shell.rs`](../../apps/desktop/src-tauri/src/desktop_shell.rs)**: owns the `main` window, zoom-normalized OS drag-drop (`ks://external-file-drop`), native WebView zoom (`set_app_zoom`, preserved across tray remounts), host revision push events (`ks://revisions-changed`), macOS overlay traffic lights & Dock icon (`macos_dock_icon.rs`), vault watcher wiring, and Tauri command handlers ([`ipc-and-mcp-contracts.md` §1](../standards/ipc-and-mcp-contracts.md#1-tauri-commands)).
- The workbench records the [project generation](storage-and-bitemporal.md#3-sync-watcher--byte-exact-undo-protocol) in the same SQLite snapshot as its layout. Polling and watcher callbacks compare it even when another client has already indexed all edits. A graph change refreshes the scene. Removing the active branch returns to `main`. Switching projects installs a new baseline and advances all HUD counters. [Independent stdio regression](../../crates/ks/tests/workbench_sync.rs).
- **[`plugin_storage.rs`](../../apps/desktop/src-tauri/src/plugin_storage.rs)**: atomically persists global (`~/.keystave/plugins.json`) and per-project (`.keystave/plugin-state.json`) plugin state ([`plugin-kernel.md` §2](../modules/plugin-kernel.md#2-19-extension-slots--7-domain-bridges)).
- **[`open_targets.rs`](../../apps/desktop/src-tauri/src/open_targets.rs)**: probes installed non-IDE apps (file manager, Obsidian, Typora, terminals) and launches them via direct argv or `obsidian://open` without shell interpolation.
- **[`app_updater.rs`](../../apps/desktop/src-tauri/src/app_updater.rs)**: verifies Minisign-signed desktop updates against `latest.json` (built by [`build-updater-manifest.py`](../../scripts/build-updater-manifest.py)). Release SemVer has a single source of truth in root [`Cargo.toml`](../../Cargo.toml) (`[workspace.package] version`, guarded by [`check-version.py`](../../scripts/check-version.py); JSON manifests omit `"version"`).

## 3. Zero-TCP UI & Security Boundary

- **No TCP for UI or IPC.** Embedded `frontendDist` loads from `tauri://localhost` and reaches the host solely via `invoke` commands declared in [`build.rs`](../../apps/desktop/src-tauri/build.rs) and granted exclusively to the `main` window by [`capabilities/main-window.json`](../../apps/desktop/src-tauri/capabilities/main-window.json) ([PIT-25](../lessons/pitfalls.md)).
- **Strict CSP.** [`tauri.conf.json`](../../apps/desktop/src-tauri/tauri.conf.json) enforces `script-src 'self'` and IPC-only `connect-src`, forbidding inline `on*=` handlers, `eval`, and `new Function` ([PIT-24](../lessons/pitfalls.md)).
- **Single loopback listener.** `POST /api/mcp` is the only TCP listener, requiring loopback `Host`, absent `Origin`, and bearer auth ([`ipc-and-mcp-contracts.md` §3](../standards/ipc-and-mcp-contracts.md#3-mcp-transports-and-http-access-control)).
- **Host-confined secrets.** BYOK API keys and the MCP HTTP bearer token live exclusively in the host encrypted secret store (`~/.keystave/secrets.enc` / `0600` fallback) or host `api_key_env` ([`storage-and-bitemporal.md` §1](storage-and-bitemporal.md#1-colocated-multi-project-vault-layout))—never in `config.toml`, project folders, snapshots, or webview storage.
- The bridge applies the [write policy](../standards/ipc-and-mcp-contracts.md#project-write-isolation) under the same controller lock as the mutation. Lock-free semantic work validates and uses a single immutable `BridgeReadContext`. Built-in source citations are prefetched from that context before the agent tool enters the controller lock. Native session and plugin persistence pass the checked canonical directory to the background worker.
- Desktop chat and structured capture share the [model request policy](../modules/assistant.md). Relay workers check the originating project, canonical directory and model configuration under the controller lock before resolving credentials ([IPC](../standards/ipc-and-mcp-contracts.md#1-tauri-commands)). Passive settings and availability checks remain separate from interactive requests.

## 4. System Tray & Lightweight Background Mode

Implemented across `desktop_shell.rs`, [`tray_menu.rs`](../../apps/desktop/src-tauri/src/tray_menu.rs) (`TrayMenuModel`), `workbench.rs`, and `workbench/tray/`:

1. **Always-present tray**: Active in both `workbench` and `headless_mcp` modes with a procedural template wordmark icon (lightweight mode adds a status dot); native menu rebuilds only when `TrayMenuModel` changes.
2. **Releasing the window (`headless_mcp`)**: Entering lightweight mode or closing the window with `close_to_tray_enabled` destroys the `main` `WebviewWindow` (suspending GPU rendering and freeing the WebView process), switches macOS to `ActivationPolicy::Accessory`, and suppresses exit without an explicit code so vault sync, MCP servers, and tray stay resident. Shell window mutations run on a worker thread to avoid Windows WebView2 event-handler deadlocks.
   - Closing, quitting, releasing to the tray and restarting (including an installer that exits the process) require the mounted editor to [save its drafts](../modules/workbench-and-editor.md#4-right-drawer--codemirror-6-document-editor). The host sends `ks://prepare-window-release` with a single-use request ID, then waits up to 15 s for `ack_window_release` on a worker without holding the controller lock. On macOS the application menu routes ⌘Q through this same worker because the predefined Quit item requests native termination directly. A refusal or timeout leaves the window and runtime mode intact. A cancelled release sends `ks://cancel-window-release` to unlock input.
   - [Dock Quit](../../apps/desktop/src-tauri/src/desktop_shell/macos_termination.rs) enters the same worker through the AppKit delegate's `applicationShouldTerminate:` callback. With a mounted editor the delegate cancels the initial native termination so the webview can finish saving. After acknowledgement the worker requests exit.
   - Update checks time out after 30 seconds and package downloads after 10 minutes. Downloads leave the editor available. On Windows, the installer requests release after download and immediately before installation. A veto prevents installation. If the installer returns, the editor is unlocked.
3. **Waking the workbench**: `wake_or_mount` restores macOS `ActivationPolicy::Regular`, rebuilds `main` against the live `WorkbenchController`, and focuses it.
4. **Menu & status options**: Toggles lightweight ⇄ desktop workbench, switches hosted MCP project scope (`all` vs pinned `<project_id>` persisted in `~/.keystave/tray-config.json`), copies MCP stdio + HTTP config JSON, opens Settings / Check for Updates (waking the window if needed), exits cleanly, and supports optional tray icon/menu status indicators.
