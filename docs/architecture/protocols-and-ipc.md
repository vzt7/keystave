# Protocols & IPC Specification

## 1. External & Built-in Headless MCP Tools (`ks mcp`, `keystave-desktop-tauri --mcp`, and `POST /api/mcp`)

Implementation: [`crates/keystave-core/src/mcp.rs`](../../crates/keystave-core/src/mcp.rs), [`crates/ks/src/main.rs`](../../crates/ks/src/main.rs), and [`apps/desktop/src-tauri/src/mcp_http.rs`](../../apps/desktop/src-tauri/src/mcp_http.rs).
The headless MCP JSON-RPC 2.0 dispatcher lives in `keystave-core` and is shared across the CLI (`ks mcp`) and the desktop host: `keystave-desktop-tauri --mcp` over stdio, `POST /api/mcp` over loopback HTTP (default port `4319`, falling back to the next free port), and `dispatch_builtin_mcp_rpc` over IPC.

**MCP over HTTP access control** (`POST /api/mcp`, the only TCP route the host serves):

| Check | Rejection | Why |
| :--- | :--- | :--- |
| `Host` is `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` | `403` | Defeats DNS rebinding |
| No `Origin` header | `403` | Browsers attach `Origin` to cross-site requests; MCP clients do not |
| `Authorization: Bearer <token>` matches `[mcp] http_token` in `<vault>/.keystave/config.toml` | `401` + `WWW-Authenticate` | Token is created on first launch in the same gitignored file as the BYOK keys; config writes keep the `[mcp]` section, and a legacy `.keystave/mcp-http-token` file is migrated and deleted |
| Any other path or method | `404` / `405` | No CORS headers are ever sent |

The tray item `复制 MCP 接入配置` copies a client config with both transports (stdio command + HTTP URL with the bearer header). `--headless-http` / `--no-window` serves only this endpoint (no window, no tray).

| Tool | Required Args | Optional Args | Behavior & Output |
| :--- | :--- | :--- | :--- |
| `keystave_recall` | — | `project_id`, `query`, `entities[]`, `case_ids[]`, `tags[]`, `as_of_time` (ISO-8601), `hop_depth` (default `2`), `include_principles` (default `true`) | Hybrid FTS5 + `@entity` + N-hop causal traversal + `as_of_time` filter + matched `principles/*.md`. Excludes `folded` nodes by default |
| `keystave_upsert` | `case_id`, `nodes[]` (`id`, `node_type`, `content`) | `project_id`, `case_meta` (`title`, `track`, `tags[]`, `status`, `summary`), `branch_id` (`"main"`), `section_heading`, node `event_time`, `entities[]`, `sources[]`, `is_folded`, `causes[]`, `supports[]`, `depends_on[]`, `links[]`, `falsifies[]`, `supersedes[]` | Snapshots `mutation_log.previous_markdown`, weaves nodes/edges into `cases/<case_id>.md`, and syncs SQLite + 3D coordinates in `<5ms`. An existing id is rewritten whole, so a node sent without edges while it has some is refused (`already exists with N edge(s)`) instead of losing them. With a `what-if/*` `branch_id` every node becomes a sandbox step (`Vault::upsert_what_if_node`, SQLite only): no Markdown changes, `file_path` is the branch, `mutation_id` is empty |
| `keystave_invalidate` | `case_id`, `target_node_id` | `project_id`, `branch_id` (`"main"`), `falsified_by_node_id`, `invalidated_at` (ISO-8601) | Marks `target_node_id` as `falsified @date` (never deletes), inserts `--[FALSIFIES]->` edge, and cascades `stale` to downstream positive dependents |
| `keystave_branch_what_if` | `branch_slug`, `pivot_node_id`, `title` | `project_id`, `hypothesis`, `nodes[]` | Creates `what-if/<branch_slug>` in SQLite `branches`/`nodes` without modifying mainline `.md` |
| `keystave_overview` | — | `project_id`, `branch_id` (`"main"`) | Returns all cases, tracks, top `@entity` frequencies, `stale` node count, recent `mutation_log` entries, `mcp_project_scope`, and (when `mcp_project_scope == "all"`) `available_projects[]` |

**Protocol revisions.** The server is dual-era. A request whose `_meta` carries `io.modelcontextprotocol/protocolVersion` is served statelessly as **2026-07-28** (`server/discover`; every result has `resultType` and `_meta["io.modelcontextprotocol/serverInfo"]`; another version answers `-32022 UnsupportedProtocolVersion` with `data.supported`; a missing `io.modelcontextprotocol/clientCapabilities` answers `-32602`). A client that opens with `initialize` gets the revision it asked for when it is one of `2025-11-25` / `2025-06-18` / `2025-03-26` / `2024-11-05`, else `2025-11-25`. Every tool carries a `title` and `annotations`: `keystave_recall` / `keystave_overview` are `readOnlyHint: true`; the writes are `readOnlyHint: false, destructiveHint: false` (undoable from `mutation_log` or SQLite-only), all `openWorldHint: false`.

**Write permission** (`[mcp] permission` in the primary root's `config.toml`, Settings › MCP, `set_mcp_permission`; read on every write by `ks mcp`, cached by the desktop host). Reads are never gated; `keystave_upsert`, `keystave_invalidate`, `keystave_branch_what_if` (and any future tool) are writes:

| Level | Writes | How the user is asked ([`mcp_confirm.rs`](../../crates/keystave-core/src/mcp_confirm.rs)) |
| :--- | :--- | :--- |
| `allow_writes` (default) | run | — (MCP clients usually ask on their side) |
| `confirm_writes` | run after the user approves in the client | Modern request: the call answers `resultType: "input_required"` with `inputRequests.keystave_confirm` (`elicitation/create`, form mode, one boolean `confirm`) and a `requestState` (blake3-keyed MAC over the tool + arguments, 5-minute expiry, per-process key); the client retries with `inputResponses.keystave_confirm` + the same `requestState`. A state that fails verification answers `-32602`; a client without the `elicitation` capability answers `-32021 MissingRequiredClientCapability`. Legacy session over stdio whose `initialize` declared `elicitation`: the server sends `elicitation/create` (`id: keystave-elicit-<n>`) and waits, parking other messages and stopping on `notifications/cancelled` for that call. A legacy client that cannot be asked (no capability, or the desktop's plain JSON HTTP endpoint) is refused with an explanation; nothing runs unasked. Only `action: "accept"` with `confirm: true` approves. |
| `read_only` | refused (`isError`, with how to proceed) | — |

---

## 2. Internal Tauri v2 IPC Commands (`src-tauri` <-> `src`)

Implementation: [`apps/desktop/src-tauri/src/desktop_shell.rs`](../../apps/desktop/src-tauri/src/desktop_shell.rs) (Tauri commands) and [`apps/desktop/src-tauri/src/lib.rs`](../../apps/desktop/src-tauri/src/lib.rs) (`TauriHostBridge::dispatch_ipc_command`).

The webview loads `tauri://localhost/index.html` (embedded `frontendDist`) and reaches the host through exactly eight Tauri commands, all declared in `build.rs` (app ACL) and granted only to the `main` window by [`capabilities/main-window.json`](../../apps/desktop/src-tauri/capabilities/main-window.json); other windows and remote origins are denied:

| Tauri command | Args | Behavior |
| :--- | :--- | :--- |
| `dispatch_ipc` | `{ command: string, payload?: object }` | Runs one workbench command from the table below on a blocking worker, applies its shell side effects (lightweight release / wake / tray refresh), and returns the refreshed HUD snapshot. A failing command is logged host-side and answers `{ snapshot, error }` with the current snapshot and the error message; `callIpc` applies the snapshot either way and `callIpcResult` also returns the error. |
| `byok_proxy_stream` | `{ api: 'openai_chat' \| 'anthropic_messages', body: object, requestId: string, onEvent: Channel }` | Posts `body` (the webview sets `stream: true`) to the effective BYOK endpoint (`<base_url>/chat/completions` or `.../v1/messages`) with the stored key attached host-side. An SSE reply is forwarded one event at a time as `{ kind: 'data', data }` on `onEvent`, followed by `{ kind: 'end' }`, and the command returns `{ status, body: null }`; an error status or a non-SSE answer returns `{ status, body }` whole. The webview waits for `end` before treating the stream as drained, since the command's reply can overtake the channel. `requestId` is a short `[A-Za-z0-9_-]` token, unique while in flight. The URL never comes from the webview. Limits: 20 s to connect, 120 s to the response head, 10 min per streamed body. |
| `agent_session_load` | `{ projectId: string, branchId: string }` | The saved assistant transcript of that branch of the **active** project (`[]` when none; unparsable lines skipped). Any other `projectId` is refused, so a late call cannot read across a project switch. The file path comes from the host's project root and the percent-encoded branch id, never from the webview. |
| `agent_session_save` | `{ projectId: string, branchId: string, messages: object[] }` | Replaces that transcript (`[]` removes the file). Every entry needs a string `role`; over 8 MB is refused; refused for a project that is no longer active. See [storage-and-schema.md §1](storage-and-schema.md). |
| `byok_proxy_cancel` | `{ requestId: string }` | Stops that stream at its next event and drops the connection (the agent run was aborted); returns whether a stream with that id was in flight. |
| `byok_list_models` | `{ draft: { scope: 'global' \| 'project', provider, base_url, api_key? } }` | Settings form probe: `GET <base_url>/models` (Anthropic: `/v1/models`) for the **unsaved** form and returns the sorted, de-duplicated model ids (`string[]`); a non-2xx answer errors with `HTTP <status>: <provider message>`. |
| `byok_test_connection` | `{ draft, model: string }` | Settings form probe: sends a one-line chat turn (`max_tokens` 8; official OpenAI gets `max_completion_tokens` 16) to `model` and returns `{ ok, status, latency_ms, message }`. |
| `byok_catalog_models` | `{ provider, baseUrl }` | Model picker catalog: fetches the public `https://models.dev/api.json` (fixed URL, no key; cached in memory for 6 h) and returns `{ provider_id, provider_name, models: [{ id, name, reasoning, tool_call, context, release_date }] }` for the form's provider: `openai` / `anthropic` by id, an OpenAI-compatible endpoint by matching its Base URL host against each provider's `api` URL (exact URL first). Loopback endpoints (Ollama, LM Studio) match nothing, so their models come only from `byok_list_models`. |

Both probes take the endpoint from the form, so they never send the stored key anywhere new: a typed `api_key` is used as is, otherwise `WorkbenchController::draft_router_config` attaches the `scope`'s stored key (and its `api_key_env`) only while provider protocol and base URL equal the saved ones, the same rule `configure_byok_provider` uses to keep a key. They return model ids or a one-line status, never a raw provider body, and time out after 20 s.

Workbench commands accepted by `dispatch_ipc` (`callIpc` in [`workbench/core/ipc.ts`](../../apps/desktop/src/workbench/core/ipc.ts) falls back to `fetch("/api/ipc")` only outside the desktop shell, where no host route exists).

All `rel_path` arguments are relative to the active project's Vault root (`cases/<slug>.md`, `sources/<slug>.md`, `principles/<slug>.md`).

| Command | Payload | Behavior |
| :--- | :--- | :--- |
| `snapshot_state` | `{}` | Returns projects, active project file tree (`cases`, `sources`, `principles`), nodes, edges, scrubber state, and `canvas_theme_catalog` (`{ themes, diagnostics, revision }`; it first reloads `.keystave/themes/` if a file there changed, so the HUD's 2 s poll picks up theme edits) |
| `switch_project` | `{ project_id: string }` | Switches active project Vault |
| `create_project` | `{ project_id, name, mode, description }` | Creates an isolated `<project_id>/` Vault directory and seed files |
| `open_markdown_file` | `{ rel_path: string }` | Opens target `cases/*.md`, `sources/*.md`, or `principles/*.md` |
| `save_markdown_file` | `{ rel_path: string, content: string }` | Saves Markdown and syncs SQLite + layout in `<5ms` |
| `create_markdown_file`| `{ case_id: string, title: string }` | Creates `cases/<case_id>.md` in active project Vault |
| `create_source_file` | `{ source_id: string, title: string, source_type?: string }` | Creates `sources/<source_id>.md` in active project Vault |
| `extract_from_source_to_case` | `{ source_path: string, case_id: string, raw_excerpt?: string, line_range?: string }` | Extracts causal nodes from a source file into `cases/<target_case_id>.md` with `- @source:` citation |
| `set_viewport_dimension` | `{ dimension: '2d' \| '2.5d' \| '3d' }` | Updates viewport dimension state |
| `set_scrubber_timestamp` | `{ timestamp: string \| null }` | Sets historical scrubber timestamp (`null` = `LIVE`) |
| `highlight_entity_thread`| `{ entity_name: string \| null }` | Toggles `@entity` trajectory highlight |
| `save_canvas_theme` | `{ theme: { id, name: { zh, en }, extends, tokens?, modules?, module_params? } }` | Writes `.keystave/themes/<id>.yml` in the primary root after checking it as the loader will (§6.2 rules; unknown tokens or slots are errors), refuses built-in ids and their former ids, reloads the catalog and switches to the saved theme like `set_visual_theme`. `extends` equal to `id` updates that vault theme in place. A rejected theme writes nothing ([`canvas-themes.md`](../modules/canvas-themes.md) §6.5) |
| `delete_canvas_theme` | `{ theme_id: string }` | Deletes the vault theme file; refuses a theme other vault themes extend. If it was active, the built-in of that id or the default theme becomes active ([`canvas-themes.md`](../modules/canvas-themes.md) §6.5) |
| `rename_canvas_theme` | `{ theme_id: string, new_id: string, name?: { zh, en } \| null }` | Moves a vault theme to `<new_id>.yml` (rewritten as schema 1), optionally renaming it; refuses overrides of built-ins, built-in or taken ids, and themes other vault themes extend. The active theme follows the rename ([`canvas-themes.md`](../modules/canvas-themes.md) §6.5) |
| `set_visual_theme` | `{ theme_id: string }` | Switches the canvas theme to any id in the snapshot's `canvas_theme_catalog` (built-ins `cosmos`, `sky`, `metropolis`, `oasis`, `studio`, plus vault themes) and rejects an unknown id; the former ids `maquette`, `glass`, `tabletop`, `terrain` select the renamed themes, and the reply's `theme_id` is the current id; a changed theme is stored as `[vault] default_theme` in the primary root's `config.toml`, so it survives restarts and project switches |
| `set_active_branch` | `{ branch_id: string, compare_with_main: boolean }` | Switches `main` or `what-if/*` branch |
| `submit_cmd_k_dump` | `{ case_id?: string, raw_text: string }` | Parses natural language and weaves structured nodes into `.md` |
| `distill_principle` | `{ title: string, content: string, linked_nodes?: string[] }` | Appends principle to `principles/core-principles.md` with `-> links:` edges |
| `create_what_if_branch` | `{ branch_slug: string, pivot_node_id?: string, title?: string, hypothesis?: string, decision_content?: string }` | Creates counterfactual branch in SQLite without modifying mainline `.md` |
| `upsert_what_if_node` | `{ branch_id: string, case_id?: string, node_id?: string, node_type?: string, content: string, target_node_id?: string, relation?: 'causes' \| 'supports' \| 'depends_on' \| 'links' \| 'falsifies' \| 'supersedes', event_time?: string, entities?: string[] }` | Inserts or edits a counterfactual step and polarized edge strictly inside SQLite (`branch_id = 'what-if/<slug>'`), resets baseline statuses and recomputes counterfactual `falsified` + downstream `stale` cascades on the branch without touching `.md` files |
| `delete_what_if_node` | `{ branch_id: string, node_id: string }` | Deletes a counterfactual-only node (and its incident sandbox edges) from `what-if/<slug>` in SQLite, blocking deletion of baseline `main` nodes and recomputing branch `falsified`/`stale` cascades |
| `promote_what_if_branch` | `{ branch_id: string, case_id?: string }` | Promotes a `what-if/*` SQLite sandbox branch into the mainline `cases/<case_id>.md` file (recording `previous_markdown` in `mutation_log`) and switches `active_branch_id` back to `"main"` |
| `discard_what_if_branch` | `{ branch_id: string }` | Deletes a `what-if/*` sandbox branch from SQLite (`branches`, `nodes`, `edges`) without touching `.md` files |
| `simulate_external_agent_trigger` | `{ agent_name: string, action_kind: string }` | Simulates external MCP write/invalidate/branch event |
| `set_mcp_permission` | `{ level: 'read_only' \| 'confirm_writes' \| 'allow_writes' }` | Stores `[mcp] permission` in the primary root's `config.toml` (see §1) and returns the snapshot (`mcp_permission`); `POST /api/mcp` uses the cached level, `ks mcp` re-reads the file on every write. |
| `set_agent_permission` | `{ level: 'read_only' \| 'confirm_writes' \| 'confirm_risky' \| 'autonomous' }` | Stores `[agent] permission` in the primary root's `.keystave/config.toml` (one setting for every project; other sections kept; unknown levels refused) and returns the snapshot, whose `agent_permission` the HUD's permission gate reads. A hand-edited unknown value reads as `confirm_risky`. |
| `configure_byok_provider` | `{ scope?: 'global' \| 'project', enabled?: boolean, override_global?: boolean, provider: string, model: string, models?: string[], base_url: string, api_key?: string, api_key_env?: string }` | Writes app-wide default BYOK fallback config to gitignored `<primary_root>/.keystave/config.toml` (`scope = 'global'`) or optional per-project override to `<project_root>/.keystave/config.toml` (`scope = 'project'`, `override_global = true`), updating `byok_configured`. Omitting `api_key` keeps the stored key only while `provider` and `base_url` are unchanged; snapshots expose `api_key_set` / `api_key_hint` (`••••` + last 4 chars), never the key |
| `set_app_runtime_mode` | `{ mode: 'workbench' \| 'headless_mcp' }` | Switches the desktop application between Full Workbench Mode (`workbench`, mounting the Tauri `main` `WebviewWindow`) and Lightweight Background Mode (`headless_mcp`, destroying and releasing the Desktop Window & WebView while keeping the OS System Tray icon and built-in MCP server active) |
| `enter_lightweight_mcp_mode` | `{}` | Enters Lightweight Background Mode (`runtime_mode = 'headless_mcp'`, `gpu_rendering_suspended = true`, `window_visible = false`, `desktop_shell_released = true`), destroys the `main` `WebviewWindow` (its webview process exits; `RunEvent::ExitRequested` without an exit code is prevented so the process stays alive), switches macOS `ActivationPolicy` to `Accessory`, and stays resident in the OS System Tray |
| `wake_workbench_from_tray` | `{}` | Wakes and remounts the Full Desktop Workbench (`runtime_mode = 'workbench'`, `gpu_rendering_suspended = false`, `window_visible = true`, `desktop_shell_released = false`), restores `ActivationPolicy::Regular` on macOS, and focuses the window |
| `set_close_to_tray_enabled` | `{ enabled: boolean }` | Configures whether clicking the native OS window close button (`×`) releases the Desktop Window & WebView into the OS System Tray (`enabled = true`, default) instead of terminating the process |
| `set_mcp_project_scope` | `{ scope: 'all' \| string }` | Sets the hosted MCP project scope (`"all"` by default so external Agents can query/write any project via `arguments.project_id`, or a pinned `<project_id>` locking MCP access to a single project); persisted in `.keystave/tray-config.json` |
| `configure_system_tray_display` | `{ icon_status_mode?: 'none' \| 'mode' \| 'mcp_calls' \| 'stale_nodes' \| 'project', menu_show_status?: boolean }` | Customizes the OS System Tray icon status text (`"none"` by default = icon only) and whether status rows are shown at the top of the tray context menu (`false` by default = minimal 5-item menu); persisted in `.keystave/tray-config.json` |
| `set_active_project_mode` | `{ mode: 'decision_os' \| 'adr_architect' \| 'root_cause' }` | Switches the active project's epistemic domain mode |
| `rebuild_active_vault_index` | `{}` | Rebuilds the active project's `.keystave/graph.sqlite` index from `.md` files |
| `agent_tool_call` | `{ tool: string, arguments: object }` | The built-in assistant's tools, always against the **active** project, writes attributed to source channel `agent` (not `mcp:*`, so the HUD does not treat them as an external agent): `keystave_recall` / `keystave_overview` / `keystave_upsert` / `keystave_invalidate` run `keystave_core::dispatch_tool_call_with_channel` (the same tools as `ks mcp`); `keystave_read_document { path }` returns a project document (≤200 KB); `keystave_edit_document { path, old_text, new_text, replace_all? }` replaces exact text that must match once (unless `replace_all`), records an undoable `mutation_log` entry (`mut-agent-*`), and restores the file if it no longer syncs. On a what-if branch `keystave_upsert` and `keystave_edit_document` are refused (mainline Markdown is read-only there; steps go through `upsert_what_if_node`), and `keystave_invalidate` is pinned to the active branch. Answers `{ result, snapshot }`. |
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
