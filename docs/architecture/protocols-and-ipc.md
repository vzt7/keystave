# Protocols & IPC Specification

## 1. External & Built-in Headless MCP Tools (`ks mcp`, `keystave-desktop-tauri --mcp`, and `POST /api/mcp`)

Implementation: [`crates/keystave-core/src/mcp.rs`](../../crates/keystave-core/src/mcp.rs), [`crates/ks/src/main.rs`](../../crates/ks/src/main.rs), and [`apps/desktop/src-tauri/src/main.rs`](../../apps/desktop/src-tauri/src/main.rs).
The headless MCP JSON-RPC 2.0 dispatcher lives in `keystave-core` and is shared across both the CLI (`ks mcp`) and the Desktop application (`keystave-desktop-tauri --mcp` over stdio, `POST /api/mcp` over HTTP on default port `4319` with automatic port-conflict fallback via `bind_non_conflicting_listener`, and `dispatch_builtin_mcp_rpc` over IPC). Running `pnpm dev` (or `pnpm --filter @keystave/desktop dev`, backed by [`apps/desktop/scripts/dev.mjs`](../../apps/desktop/scripts/dev.mjs)) launches the native desktop application window (`tao` + `wry` `1440×900` `WKWebView`) alongside the embedded local IPC/MCP HTTP bridge with full-stack development hot reload: `esbuild` watch + `--dev-bundle` disk serving + `--dev-hmr-port` SSE live-reload for instant frontend updates without recompiling Rust, and a workspace Rust file watcher (`crates/**`, `apps/desktop/src-tauri/**`) that runs incremental `cargo build` in the background and hot-restarts the window only after compilation succeeds (`--headless-http` / `--no-window` runs in headless HTTP server mode; `--no-watch` or `pnpm --filter @keystave/desktop start` runs single-shot).

| Tool | Required Args | Optional Args | Behavior & Output |
| :--- | :--- | :--- | :--- |
| `keystave_recall` | — | `project_id`, `query`, `entities[]`, `case_ids[]`, `tags[]`, `as_of_time` (ISO-8601), `hop_depth` (default `2`), `include_principles` (default `true`) | Hybrid FTS5 + `@entity` + N-hop causal traversal + `as_of_time` filter + matched `principles/*.md`. Excludes `folded` nodes by default |
| `keystave_upsert` | `case_id`, `nodes[]` (`id`, `node_type`, `content`) | `project_id`, `case_meta` (`title`, `track`, `tags[]`, `status`, `summary`), `branch_id` (`"main"`), `section_heading`, node `event_time`, `entities[]`, `sources[]`, `is_folded`, `causes[]`, `supports[]`, `depends_on[]`, `links[]`, `falsifies[]`, `supersedes[]` | Snapshots `mutation_log.previous_markdown`, weaves nodes/edges into `cases/<case_id>.md`, and syncs SQLite + 3D coordinates in `<5ms` |
| `keystave_invalidate` | `case_id`, `target_node_id` | `project_id`, `branch_id` (`"main"`), `falsified_by_node_id`, `invalidated_at` (ISO-8601) | Marks `target_node_id` as `falsified @date` (never deletes), inserts `--[FALSIFIES]->` edge, and cascades `stale` to downstream positive dependents |
| `keystave_branch_what_if` | `branch_slug`, `pivot_node_id`, `title` | `project_id`, `hypothesis`, `nodes[]` | Creates `what-if/<branch_slug>` in SQLite `branches`/`nodes` without modifying mainline `.md` |
| `keystave_overview` | — | `project_id`, `branch_id` (`"main"`) | Returns all cases, tracks, top `@entity` frequencies, `stale` node count, recent `mutation_log` entries, `mcp_project_scope`, and (when `mcp_project_scope == "all"`) `available_projects[]` |

---

## 2. Internal Tauri v2 IPC Commands (`src-tauri` <-> `src`)

All `rel_path` arguments are relative to the active project's Vault root (`cases/<slug>.md`, `sources/<slug>.md`, `principles/<slug>.md`).

| Command | Payload | Behavior |
| :--- | :--- | :--- |
| `snapshot_state` | `{}` | Returns projects, active project file tree (`cases`, `sources`, `principles`), nodes, edges, and scrubber state |
| `switch_project` | `{ project_id: string }` | Switches active project Vault |
| `create_project` | `{ project_id, name, mode, description }` | Creates an isolated `<project_id>/` Vault directory and seed files |
| `open_markdown_file` | `{ rel_path: string }` | Opens target `cases/*.md`, `sources/*.md`, or `principles/*.md` |
| `save_markdown_file` | `{ rel_path: string, content: string }` | Saves Markdown and syncs SQLite + layout in `<5ms` |
| `create_markdown_file`| `{ case_id: string, title: string }` | Creates `cases/<case_id>.md` in active project Vault |
| `create_source_file` | `{ source_id: string, title: string, source_type?: string }` | Creates `sources/<source_id>.md` in active project Vault |
| `extract_source_to_case` | `{ source_path: string, target_case_id: string, excerpt?: string }` | Extracts causal nodes from a source file into `cases/<target_case_id>.md` with `- @source:` citation |
| `set_viewport_dimension` | `{ dimension: '2d' \| '2.5d' \| '3d' }` | Updates viewport dimension state |
| `set_scrubber_timestamp` | `{ timestamp: string \| null }` | Sets historical scrubber timestamp (`null` = `LIVE`) |
| `highlight_entity_thread`| `{ entity_name: string \| null }` | Toggles `@entity` trajectory highlight |
| `set_visual_theme` | `{ theme_id: string }` | Switches world theme (`maquette`, `glass`, `tabletop`, `terrain`) |
| `set_active_branch` | `{ branch_id: string, compare_with_main: boolean }` | Switches `main` or `what-if/*` branch |
| `submit_cmd_k_dump` | `{ case_id?: string, raw_text: string }` | Parses natural language and weaves structured nodes into `.md` |
| `distill_principle` | `{ title: string, content: string, linked_nodes?: string[] }` | Appends principle to `principles/core-principles.md` with `-> links:` edges |
| `create_what_if_branch` | `{ branch_slug: string, pivot_node_id?: string, title?: string, hypothesis?: string, decision_content?: string }` | Creates counterfactual branch in SQLite without modifying mainline `.md` |
| `upsert_what_if_node` | `{ branch_id: string, case_id?: string, node_id?: string, node_type?: string, content: string, target_node_id?: string, relation?: 'causes' \| 'supports' \| 'depends_on' \| 'links' \| 'falsifies' \| 'supersedes', event_time?: string, entities?: string[] }` | Inserts or edits a counterfactual step and polarized edge strictly inside SQLite (`branch_id = 'what-if/<slug>'`), resets baseline statuses and recomputes counterfactual `falsified` + downstream `stale` cascades on the branch without touching `.md` files |
| `delete_what_if_node` | `{ branch_id: string, node_id: string }` | Deletes a counterfactual-only node (and its incident sandbox edges) from `what-if/<slug>` in SQLite, blocking deletion of baseline `main` nodes and recomputing branch `falsified`/`stale` cascades |
| `promote_what_if_branch` | `{ branch_id: string, case_id?: string }` | Promotes a `what-if/*` SQLite sandbox branch into the mainline `cases/<case_id>.md` file (recording `previous_markdown` in `mutation_log`) and switches `active_branch_id` back to `"main"` |
| `discard_what_if_branch` | `{ branch_id: string }` | Deletes a `what-if/*` sandbox branch from SQLite (`branches`, `nodes`, `edges`) without touching `.md` files |
| `simulate_external_agent_trigger` | `{ agent_name: string, action_kind: string }` | Simulates external MCP write/invalidate/branch event |
| `configure_byok_provider` | `{ scope?: 'global' \| 'project', enabled?: boolean, override_global?: boolean, provider: string, model: string, models?: string[], base_url: string, api_key?: string, api_key_env?: string }` | Writes app-wide default BYOK fallback config to gitignored `<primary_root>/.keystave/config.toml` (`scope = 'global'`) or optional per-project override to `<project_root>/.keystave/config.toml` (`scope = 'project'`, `override_global = true`), updating `byok_configured` |
| `set_app_runtime_mode` | `{ mode: 'workbench' \| 'headless_mcp' }` | Switches the desktop application between Full Workbench Mode (`workbench`, mounting `tao::window::Window` + `wry::WebView`) and Lightweight Background Mode (`headless_mcp`, destroying and releasing the Desktop Window & WebView while keeping the OS System Tray icon and built-in MCP server active) |
| `enter_lightweight_mcp_mode` | `{}` | Enters Lightweight Background Mode (`runtime_mode = 'headless_mcp'`, `gpu_rendering_suspended = true`, `window_visible = false`, `desktop_shell_released = true`), drops `DesktopWindowShell` (`Window` + `WebView`), switches macOS `ActivationPolicy` to `Accessory`, and stays resident in the OS System Tray |
| `wake_workbench_from_tray` | `{}` | Wakes and remounts the Full Desktop Workbench (`runtime_mode = 'workbench'`, `gpu_rendering_suspended = false`, `window_visible = true`, `desktop_shell_released = false`), restores `ActivationPolicy::Regular` on macOS, and focuses the window |
| `set_close_to_tray_enabled` | `{ enabled: boolean }` | Configures whether clicking the native OS window close button (`×`) releases the Desktop Window & WebView into the OS System Tray (`enabled = true`, default) instead of terminating the process |
| `set_mcp_project_scope` | `{ scope: 'all' \| string }` | Sets the hosted MCP project scope (`"all"` by default so external Agents can query/write any project via `arguments.project_id`, or a pinned `<project_id>` locking MCP access to a single project); persisted in `.keystave/tray-config.json` |
| `configure_system_tray_display` | `{ icon_status_mode?: 'none' \| 'mode' \| 'mcp_calls' \| 'stale_nodes' \| 'project', menu_show_status?: boolean }` | Customizes the OS System Tray icon status text (`"none"` by default = icon only) and whether status rows are shown at the top of the tray context menu (`false` by default = minimal 5-item menu); persisted in `.keystave/tray-config.json` |
| `set_active_project_mode` | `{ mode: 'decision_os' \| 'adr_architect' \| 'root_cause' }` | Switches the active project's epistemic domain mode |
| `rebuild_active_vault_index` | `{}` | Rebuilds the active project's `.keystave/graph.sqlite` index from `.md` files |
| `dispatch_builtin_mcp_rpc` | `{ agent_name?: string, rpc: JsonRpcRequest }` | Executes a JSON-RPC 2.0 MCP request (`initialize`, `tools/list`, `tools/call`) against the target project Vault (honoring `mcp_project_scope` and `arguments.project_id`) via `keystave_core::handle_rpc_value`, updates `system_tray` telemetry (`mcp_call_count`, `last_mcp_tool`, `last_mcp_agent`), refreshes the native OS System Tray menu, and returns `{ snapshot, rpc_response }` |
| `undo_last_mutation` | `{ mutation_id?: string }` | Restores `previous_markdown` from `mutation_log` (either the latest undoable mutation or a specific `mutation_id` selected from the Mutation Diff view) |

---

## 3. Bi-Temporal & Cascade Query Rules

1. **Historical `as_of_time` predicate (`:scrubber_time`)**:
   - Filter: `recorded_at <= :scrubber_time AND (event_time IS NULL OR event_time <= :scrubber_time)`.
   - Effective status: `CASE WHEN invalidated_at IS NOT NULL AND invalidated_at <= :scrubber_time THEN 'falsified' ELSE 'active' END` (a node invalidated *after* `:scrubber_time` remains `'active'` at `:scrubber_time`).
2. **Recursive downstream `stale` cascade**:
   - Starting from `:target_id`, traverse positive edges (`polarity = 'positive'`) up to depth `32` with cycle detection:
     - Follow `e.source_id -> e.target_id` when `e.relation IN ('CAUSES', 'SUPPORTS')`.
     - Follow `e.target_id -> e.source_id` when `e.relation = 'DEPENDS_ON'`.
   - Set `status = 'falsified'` and `invalidated_at = :invalidated_at` on `:target_id`; set `status = 'stale'` on all other visited nodes.
