# Host IPC & MCP Protocol Contracts

- **Owns**: `crates/keystave-core/src/{mcp,mcp_confirm,agent_rules}.rs`, `crates/ks/`, `apps/desktop/src-tauri/src/{mcp_http,ipc_payloads}.rs`, `apps/desktop/src/workbench/core/{ipc,ipcContracts}.ts` (plus command tables implemented in `apps/desktop/src-tauri/src/{desktop_shell,lib}.rs`)
- **Tests**: [`mcp_e2e.rs`](../../crates/ks/tests/mcp_e2e.rs), [`agentic_mcp_e2e.rs`](../../crates/ks/tests/agentic_mcp_e2e.rs), [`rules_cli.rs`](../../crates/ks/tests/rules_cli.rs), [`mcp_protocol.rs`](../../crates/keystave-core/tests/mcp_protocol.rs), [`agent_rules_snapshot.rs`](../../crates/keystave-renderer/tests/agent_rules_snapshot.rs), `mcp_http.rs` & `lib.rs` tests, [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts)
- **Related**: host security boundary & tray lifecycle: [`system-and-host.md`](../arch/system-and-host.md); vault storage & bi-temporal rules: [`storage-and-bitemporal.md`](../arch/storage-and-bitemporal.md); built-in assistant tool risk gate: [`assistant.md`](../modules/assistant.md)

---

## 1. Tauri Commands

Implementation: [`apps/desktop/src-tauri/src/desktop_shell.rs`](../../apps/desktop/src-tauri/src/desktop_shell.rs) and [`build.rs`](../../apps/desktop/src-tauri/build.rs) (app ACL), granted only to the `main` window by [`capabilities/main-window.json`](../../apps/desktop/src-tauri/capabilities/main-window.json).

| Tauri command | Args | Behavior |
| :--- | :--- | :--- |
| `dispatch_ipc` | `{ command: string, payload?: object, knownRevisions?: WorkbenchRevisions }` | Runs one workbench command (§2) on a blocking worker, applies shell side effects (lightweight release, wake, tray refresh), and returns `{ snapshot, snapshot_omitted?, revisions, result?, error? }`. |
| `snapshot_revisions` | `{}` | Returns the 5 monotonic domain counters (`WorkbenchRevisions { scene, files, mutations, config, tray }`) in `< 100 B` without building `WorkbenchHudSnapshot`. The host pushes `ks://revisions-changed` on external vault changes and MCP activity (`listenHostRevisionsChanged` / `syncSnapshotOnHostRevisions`); `pollSnapshotIfChanged` (`workbench/core/ipc.ts`) serves as a 15 s fallback (2 s without native events) and calls `snapshot_state` only when a counter advances ([PIT-42](../lessons/pitfalls.md)). |
| `pick_project_directory` | `{ title?: string }` | Opens native OS folder picker (`rfd::FileDialog::pick_folder`) and returns `string \| null`. |
| `reveal_in_file_manager` | `{ relPath?: string }` | Reveals active project folder (or resolved `relPath` inside it) in Finder / Explorer / `xdg-open`. |
| `list_open_targets` | `{}` | Returns installed non-IDE external targets (`OpenTargetDescriptor[]`: file manager, Obsidian/Typora, terminals) + Obsidian registration status. |
| `open_project_with_target` | `{ targetId }` | Launches whitelisted `OpenTargetId` against `active_project_root` via argv / `obsidian://open` without shell interpolation. |
| `byok_proxy_stream` | `{ api: 'openai_chat' \| 'anthropic_messages', body: object, requestId: string, onEvent: Channel }` | Validates `api` and `requestId`, spawns the host BYOK relay worker, and returns immediately so the `ipc://` request never hits WebView `fetch` timeouts ([PIT-48](../lessons/pitfalls.md)). Streams `{ kind: 'data', data }` → `{ kind: 'done', outcome }` or `{ kind: 'error', message }` over `onEvent` against `<base_url>/chat/completions` or `.../v1/messages` (timeouts: 20 s connect, 120 s head, 10 min body). |
| `agent_session_list` | `{ projectId: string, branchId: string }` | Lists conversations of that branch of the **active** project, newest write first (`[{ id, title, updated_at_ms }]`); refuses any other `projectId`. |
| `agent_session_load` | `{ projectId: string, branchId: string, conversationId?: string }` | Loads transcript messages of `conversationId` (`default` if omitted) on the **active** project; path is constructed host-side from percent-encoded `branchId` + `[A-Za-z0-9_-]{1,64}` id. |
| `agent_session_save` | `{ projectId: string, branchId: string, conversationId?: string, title?: string, messages: object[] }` | Atomically writes conversation JSONL (`[]` deletes; ≤ 8 MB; `title` ≤ 120 chars; every message requires string `role`; active project only). |
| `agent_session_delete` | `{ projectId: string, branchId: string, conversationId: string }` | Deletes conversation file (missing is no-op) and removes the branch folder if empty. |
| `plugin_state_load` | `{ projectId?: string \| null }` | Loads global plugin preferences/settings/KV (`~/.keystave/plugins.json`) and optional active-project overrides (`.keystave/plugin-state.json`) via `plugin_storage.rs`. |
| `plugin_state_save` | `{ scope: 'global' \| 'project', projectId?: string \| null, data: object }` | Atomically persists `GlobalPluginStateFile` to `~/.keystave/plugins.json` or `ProjectPluginStateFile` to `<project_dir>/.keystave/plugin-state.json` (active project only; ≤ 2 MiB; validates plugin IDs). |
| `byok_proxy_cancel` | `{ requestId: string }` | Cancels in-flight `byok_proxy_stream` at next event and drops connection. |
| `byok_list_models` | `{ draft: { scope: 'global' \| 'project', provider, base_url, api_key? } }` | Probes `GET <base_url>/models` (Anthropic: `/v1/models`) for the form; attaches stored key via `WorkbenchController::draft_router_config` only when `provider` and `base_url` match saved config (20 s timeout). |
| `byok_test_connection` | `{ draft, model: string }` | Sends a tiny probe turn (`max_tokens` 8; OpenAI `max_completion_tokens` 16) and returns `{ ok, status, latency_ms, message }`. |
| `byok_catalog_models` | `{ provider, baseUrl }` | Fetches `https://models.dev/api.json` (6 h in-memory cache, keyless) and matches provider models; loopback endpoints return empty so local models come from `byok_list_models`. |
| `probe_agent_environment` | `{}` | Fast host probe for the Agent Setup Launchpad: loopback Ollama / LM Studio model lists, boolean-only env API key presence (never secret values), installed external MCP client CLIs on `PATH`, and active project rule file flags (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/keystave.mdc`). |
| `app_update_check` | `{ checkRemote?: boolean }` | Returns `AppUpdateStatus`; queries signed HTTPS `latest.json` when `checkRemote != false` and caches any newer `Update` in `UpdaterSlot`. |
| `app_update_install` | `{ onEvent: Channel }` | Verifies Minisign signature and installs cached `Update`, streaming `UpdateInstallEvent` (`progress`, `downloaded`, `installed`) and setting `allow_exit`. |
| `app_restart` | `{}` | Sets `allow_exit` and calls `app.request_restart()`. |
| `set_app_zoom` | `{ factor: number }` | Clamps and applies native WebView page zoom (`0.75..1.75`) on the `main` window, caches the factor in `ShellState` for lightweight-mode remounts and DragDrop coordinate normalization, and returns the clamped factor. |

- When `knownRevisions` matches post-command `WorkbenchRevisions`, `dispatch_ipc` replies `{ snapshot: null, snapshot_omitted: true, revisions }` to avoid serializing multi-MB snapshots on view-only or read-only calls (`ipc_reply` in `desktop_shell.rs`; `callIpc` / `callIpcResult` in `workbench/core/ipc.ts`).
- When `knownRevisions` matches only unchanged heavy domains (`scene` or `files`), `WorkbenchController::snapshot_state_delta` and `compact_snapshot_for_known_revisions` omit those payloads (`scene_omitted: true`, `files_omitted: true`) and `hydrateDeltaSnapshot` restores the retained references on the frontend.
- `TauriHostBridge::try_dispatch_lock_free_read` serves `validate_mode_draft`, `list_mode_library`, and (when `knownRevisions` matches the `RwLock`-cached `BridgeReadContext`) `keystave_read_document` plus single-project WAL `keystave_recall` (`GraphDb::open_read_only`) without blocking on the `WorkbenchController` mutex.

---

## 2. Workbench Commands (`dispatch_ipc`)

All `rel_path` values use logical prefixes relative to the active project (`sources/...`, `cases/<slug>.md`, `principles/<slug>.md`, `what-if/<slug>.md`). What-if mutation commands require an explicit `branch_id` / `branch_slug` ([PIT-37](../lessons/pitfalls.md)). Payloads deserialize into typed structs in `ipc_payloads.rs` and are statically checked in TypeScript via `WORKBENCH_IPC_COMMANDS` / `WorkbenchIpcPayloadMap` (`ipcContracts.ts`).

| Command | Payload | Behavior |
| :--- | :--- | :--- |
| `snapshot_revisions` | `{}` | Checks external project switches, runs 30 s safety `sync_all()` + `.keystave/themes/` fingerprint check, and returns `WorkbenchRevisions`. |
| `snapshot_state` | `{}` | Returns full `WorkbenchHudSnapshot` (`revisions`, `has_active_project`, `read_only_newer_format`, `active_project_root`, `active_mode_schema`, `projects`, `vault_files`, `source_dirs`, scene `nodes`/`edges`, scrubber state, `canvas_theme_catalog`). |
| `switch_project` | `{ project_id: string }` | Switches active project in `~/.keystave/projects.json` and opens its first document. |
| `inspect_project_directory` | `{ path: string }` | Read-only folder inspection (`exists`, `is_dir`, `has_keystave_dir`, `existing_source_count`, `suggested_name`, `already_registered_project_id`, `existing_agent_rule_files`). |
| `open_or_init_project_directory` | `{ path: string, name?: string, mode?: string, description?: string }` | Mounts existing `<path>/.keystave/` or initializes `.keystave/` in place (`ModeSchema::require_known`, `generate_unique_project_id`, starter `.keystave/cases/01-kickoff.md` only if zero existing sources), registers, and switches. |
| `relocate_project_directory` | `{ project_id: string, new_path: string }` | Updates a `path_missing` project's path in `~/.keystave/projects.json` while preserving `project_id`, and switches to it. |
| `remove_project_from_registry` | `{ project_id: string }` | Removes `project_id` from `~/.keystave/projects.json` without deleting disk files; switches to next valid project or empty-workspace state. |
| `open_markdown_file` | `{ rel_path: string }` | Opens `cases/*.md`, `sources/<subpath>`, `principles/*.md`, or `what-if/*.md`. |
| `save_markdown_file` | `{ rel_path: string, content: string }` | Saves free-form `sources/*` Markdown and syncs SQLite in `<5ms` (refuses structured `cases/*`, `principles/*`, `what-if/*`, and `read_only_newer_format` vaults). |
| `upsert_structured_node` | `{ case_id?: string, branch_id?: string, section_heading?: string, node: UpsertNodeInput }` | Creates/updates a structured node (with `allow_replace_edges: true`) via `Vault::upsert` or `upsert_what_if_node`. |
| `delete_structured_node` | `{ case_id: string, node_id: string, branch_id?: string }` | Removes a structured node from `cases/<case_id>.md` or `what-if/*.md` with undoable `mutation_log` snapshot. |
| `promote_node_to_principle` | `{ case_id: string, node_id: string, principles_file?: string }` | Atomically promotes a mainline candidate node into `principles/<principles_file>.md` and rewrites intra-case edges. |
| `create_markdown_file` | `{ case_id: string, title: string }` | Creates `cases/<case_id>.md` with one mode-matched starter node dated today. |
| `create_source_file` | `{ source_id: string, title: string, content?: string, linked_case_id?: string, parent_dir?: string }` | Creates `sources/[<parent_dir>/]<source_id>.{md,markdown,txt}` and opens it. |
| `create_source_directory` | `{ rel_dir: string }` | Creates nested directory `sources/<rel_dir>` and refreshes `source_dirs`. |
| `move_source_entry` | `{ from_rel: string, to_rel: string }` | Moves/renames source file or directory (also accepts `{ from_rel_path, to_dir, new_name? }`), rewrites matching `@source:` citations across `cases/*.md` with undo snapshots, and returns `{ snapshot, result: { updated_citations } }`. |
| `trash_vault_entry` | `{ rel_path: string }` | Moves entry to OS Trash and forgets removed cases/principles from SQLite. |
| `import_external_paths_to_source_dir` | `{ external_paths: string[], target_dir?: string }` | Copies dropped external files/folders into `<project_dir>/[<target_dir>]` with `-copy` collision suffixes. |
| `extract_from_source_to_case` | `{ source_path: string, case_id: string, raw_excerpt?: string, line_range?: string }` | Extracts causal nodes from a source note into `cases/<case_id>.md` with `- @source:` citation (undated clauses dated today). |
| `set_viewport_dimension` | `{ dimension: '2d' \| '2.5d' \| '3d' }` | Updates host viewport dimension state. |
| `set_scrubber_timestamp` | `{ timestamp: string \| null }` | Sets historical scrubber timestamp (`null` = `LIVE`). |
| `highlight_entity_thread` | `{ entity_name: string \| null }` | Toggles `@entity` trajectory highlight. |
| `save_canvas_theme` | `{ theme: CanvasThemeDraft }` | Validates and writes `~/.keystave/themes/<id>.yml` (`extends == id` updates in place; built-in ids refused unless overriding via `extends == id`), reloads catalog, and activates it. |
| `delete_canvas_theme` | `{ theme_id: string }` | Deletes custom theme file (refuses if extended by others); falls back to built-in or `studio`. |
| `rename_canvas_theme` | `{ theme_id: string, new_id: string, name?: { zh, en } \| null }` | Renames custom theme file to `<new_id>.yml` (refuses overrides, taken/built-in ids, and extended themes); active theme follows. |
| `set_visual_theme` | `{ theme_id: string }` | Switches active theme in `canvas_theme_catalog` and persists `[vault] default_theme` in `~/.keystave/config.toml`. |
| `set_active_branch` | `{ branch_id?: string, compare_with_main?: boolean, show_what_if_overlay?: boolean }` | Switches `main` or `what-if/*` branch and updates overlay visibility (default `true`). |
| `submit_cmd_k_dump` | `{ case_id?: string, raw_text: string }` | Structures `raw_text` via `StructurerRouter` (`router.rs`) or deterministic offline clause parser (undated clauses dated today) into `.md`. |
| `distill_principle` | `{ title?: string, content: string, tags?: string[], derived_from?: string[], linked_nodes?: string[], principle_id?: string }` | Appends principle to `principles/core-principles.md` with `- derived_from:` links. |
| `create_what_if_branch` | `{ branch_slug: string, pivot_node_id?: string, title?: string, hypothesis?: string, decision_content?: string }` | Creates `what-if/<slug>` (`parent: main`) in `.keystave/what-if/<slug>.md` + SQLite seeded with hypothesis + decision steps dated today (no sample fallback). |
| `upsert_what_if_node` | `{ branch_id: string, case_id?: string, node_id?: string, kind?: string, content: string, target_node_id?: string, relation?: string, event_time?: string, entities?: string[] }` | Inserts/edits counterfactual step in `.keystave/what-if/<slug>.md` + SQLite and recomputes `falsified`/`stale` cascades. |
| `delete_what_if_node` | `{ branch_id: string, node_id: string }` | Deletes counterfactual step from `what-if/<slug>` (refuses deleting baseline `main` nodes). |
| `revalidate_stale_node` | `{ case_id: string, node_id: string, branch_id?: string, revalidated_at?: string }` | Marks `stale` node `active` with `(revalidated @YYYY-MM-DD)` (default today), halting upstream `stale` cascade with undo snapshot. |
| `invalidate_node` | `{ case_id: string, target_node_id: string, falsified_by_node_id?: string, invalidated_at?: string, branch_id?: string }` | Marks target `falsified` (default today), cascades `stale` downstream, and weaves into `.md` with undo snapshot. |
| `promote_what_if_branch` | `{ branch_id: string, case_id?: string }` | Weaves `what-if/*` branch into mainline `cases/<case_id>.md`, removes `.keystave/what-if/<slug>.md` (refusing if `baseline_changed`), records multi-file `files_snapshot_json` undo, and returns to `"main"`. |
| `discard_what_if_branch` | `{ branch_id: string }` | Deletes `.keystave/what-if/<slug>.md` + SQLite branch (recording multi-file undo snapshot) without touching mainline `.md`. |
| `set_mcp_permission` | `{ level: 'read_only' \| 'confirm_writes' \| 'allow_writes' }` | Persists `[mcp] permission` in `~/.keystave/config.toml`. |
| `set_agent_permission` | `{ level: 'read_only' \| 'confirm_writes' \| 'confirm_risky' \| 'autonomous' }` | Persists `[agent] permission` in `~/.keystave/config.toml` (unknown values normalize to `confirm_risky`). |
| `configure_byok_provider` | `{ scope?: 'global' \| 'project', enabled?: boolean, override_global?: boolean, provider: string, model: string, models?: string[], base_url: string, api_key?: string, api_key_env?: string }` | Saves global BYOK config or per-project routing override while keeping all API keys in `0600` `~/.keystave/config.toml` (`api_key_hint` only in snapshots). |
| `set_app_runtime_mode` | `{ mode: 'workbench' \| 'headless_mcp' }` | Switches between Full Workbench and Lightweight Background Mode. |
| `enter_lightweight_mcp_mode` | `{}` | Releases Desktop Window & WebView into OS System Tray (`headless_mcp`). |
| `wake_workbench_from_tray` | `{}` | Remounts and focuses the Full Desktop Workbench from tray. |
| `set_close_to_tray_enabled` | `{ enabled: boolean }` | Controls whether window close (`×`) releases to tray (`true` default) or exits. |
| `set_mcp_project_scope` | `{ scope: 'all' \| string }` | Persists MCP project scope (`"all"` or pinned `<project_id>`) in `~/.keystave/tray-config.json`. |
| `configure_system_tray_display` | `{ icon_status_mode?: string, menu_show_status?: boolean }` | Persists tray icon status text and menu status rows in `tray-config.json`. |
| `set_active_project_mode` | `{ mode: string }` | Validates (`ModeSchema::require_known`), snapshots `.keystave/modes/<mode>.yml`, stores `mode` in `.keystave/project.json`, and reclassifies SQLite nodes in place (`reclassify_nodes_with_mode`). |
| `list_mode_library` | `{}` | Slim reply (`snapshot_omitted: true`): lists built-in modes, user library modes (`~/.keystave/modes/*.yml`), and project-only modes (`ModeLibraryEntry[]`), plus `active_mode_id`. |
| `validate_mode_draft` | `{ yaml: string }` | Slim read-only reply validating custom YAML draft (`schema <= MODE_SCHEMA`, `extends`, duplicate keys/aliases) and returning `ModeDraftValidation`. |
| `save_mode_to_library` | `{ yaml: string }` | Slim reply persisting a custom mode YAML to `~/.keystave/modes/<id>.yml` (`save_user_library_mode_in_home`, refusing `_core` and built-ins). |
| `delete_mode_from_library` | `{ mode_id: string }` | Slim reply removing a user mode from `~/.keystave/modes/<id>.yml` (`delete_user_library_mode_in_home`, refusing built-ins and modes still referenced by `extends`). |
| `preview_mode_change` | `{ mode_id: string, yaml?: string }` | Slim read-only reply running `Vault::preview_mode_change` against active mainline nodes (`newly_classified`, `class_changed`, `becoming_unclassified`). |
| `apply_mode_to_project` | `{ mode_id: string, yaml?: string }` | Snapshots `.keystave/project.json` + `.keystave/modes/<id>.yml` in `mutation_log`, writes flattened snapshot YAML, and reclassifies SQLite (`apply_mode_schema`). |
| `classify_unclassified_kind` | `{ kind: string, target_class: string, alias_to_kind?: string, label_zh?: string, label_en?: string }` | Maps an `unclassified` tag into the active `.keystave/modes/<id>.yml` (new kind or alias), reclassifies SQLite, and records an undoable mutation. |
| `project_mode_schema` | `{}` | Returns the active project's resolved `ModeSchema` (`schema`, `id`, `kinds`, `classes`, `status_labels`, `visual`, `structuring_guide`, `lint`). |
| `rebuild_active_vault_index` | `{}` | Cold-rebuilds `.keystave/graph.sqlite` from `.md` files. |
| `set_camera_orbit` | `{ yaw?: number, pitch?: number }` | Stores 3D orbit angles in host `SceneView` (slim reply when `knownRevisions` match). |
| `agent_tool_call` | `{ tool: string, arguments: object }` | Executes host-side assistant tools (`keystave_recall`, `keystave_overview`, `keystave_list_sources`, `keystave_upsert`, `keystave_invalidate`, `keystave_read_document` ≤ 200 KB, `keystave_edit_document` undoable exact replace strictly on `sources/*`) under channel `agent`. |
| `write_project_agent_rules` | `{ target: 'agents_md' \| 'claude_md' \| 'cursor_rule' }` | UI-triggered helper (never an agent tool) that writes or refreshes the marked Keystave rules block (`keystave_core::agent_rules::upsert_agent_rules`) into the active project's `AGENTS.md`, `CLAUDE.md`, or `.cursor/rules/keystave.mdc`. |
| `dispatch_builtin_mcp_rpc` | `{ agent_name?: string, rpc: JsonRpcRequest }` | Runs an MCP `2026-07-28` JSON-RPC call via `keystave_core::handle_rpc_value_with_options`, updates tray telemetry, and returns `{ snapshot, rpc_response }`. |
| `undo_last_mutation` | `{ mutation_id?: string }` | Restores `files_snapshot_json` multi-file snapshots (or `previous_markdown` and `what_if_snapshot_json`) from `mutation_log`. |

---

## 3. MCP Transports and HTTP Access Control

The stateless JSON-RPC 2.0 MCP dispatcher in [`crates/keystave-core/src/mcp.rs`](../../crates/keystave-core/src/mcp.rs) powers `keystave mcp` (CLI stdio), `keystave-desktop-tauri --mcp` (stdio), `POST /api/mcp` ([`mcp_http.rs`](../../apps/desktop/src-tauri/src/mcp_http.rs), default loopback port `4319` with fallback to next free port), and `dispatch_builtin_mcp_rpc`.

`POST /api/mcp` access checks (no CORS headers are ever sent):
1. `Host` must be `127.0.0.1:<port>`, `localhost:<port>`, or `[::1]:<port>` (`403` otherwise — defeats DNS rebinding).
2. `Origin` header must be absent (`403` otherwise — blocks browser cross-site requests).
3. `Authorization: Bearer <token>` must match `[mcp] http_token` in `0600` `~/.keystave/config.toml` (`401` + `WWW-Authenticate` otherwise).
4. Any other path or method returns `404` / `405`.

Protocol revision **`2026-07-28`**: every request is stateless and carries `io.modelcontextprotocol/protocolVersion` and `io.modelcontextprotocol/clientCapabilities` in `_meta` (`server/discover` advertises `supportedVersions: ["2026-07-28"]`; every result carries `resultType` and `_meta["io.modelcontextprotocol/serverInfo"]`). Legacy handshake `initialize` or unsupported versions return `-32022`; missing version/capabilities return `-32602`. All tools declare `openWorldHint: false`; `keystave_recall` and `keystave_overview` set `readOnlyHint: true`, while write tools set `readOnlyHint: false, destructiveHint: false`.

---

## 4. MCP Tools

| Tool | Required Args | Optional Args | Behavior & Output |
| :--- | :--- | :--- | :--- |
| `keystave_recall` | — | `project_id` (`"<id>"`, `"all"`, `"*"`), `project_ids[]`, `cross_project` (`bool`), `switch_project` (`bool`), `query`, `entities[]`, `case_ids[]`, `tags[]`, `classes[]`, `maturity[]`, `as_of_time`, `hop_depth` (`2`), `include_principles` (`true`) | Hybrid FTS5 + `@entity` + N-hop causal traversal + `as_of_time` filter + matched `principles/*.md` (case-resident `principle` nodes recall normally with `is_principle_candidate: true`; excludes `folded` nodes by default). Supports cross-project recall when `mcp_project_scope == "all"`, stamping `project_id` and `searched_projects[]`. |
| `keystave_upsert` | — | `project_id`, `switch_project`, `case_id`, `case_meta`, `branch_id` (`"main"`), `section_heading`, `nodes[]` (`id`, `kind`, `maturity`, `content`, `event_time`, `recorded_at`, `entities[]`, `sources[]`, `is_folded`, edges), `principles_file`, `principles[]`, `promote_node_ids[]` | Snapshots `mutation_log` (`files_snapshot_json`), weaves nodes/edges into `cases/<case_id>.md` and/or `principles/*.md` (including atomic promotion via `promote_node_ids[]`), or writes sandbox steps when `branch_id` is `what-if/*`. Refuses rewrites that drop existing edges. |
| `keystave_invalidate` | `case_id`, `target_node_id` | `project_id`, `switch_project`, `branch_id` (`"main"`), `falsified_by_node_id`, `invalidated_at` | Non-destructively marks target `falsified @date` (default `local_today()`), inserts `--[FALSIFIES]->`, and cascades `stale` to positive dependents. |
| `keystave_branch_what_if` | `branch_id`, `pivot_node_id`, `case_id`, `title` | `project_id`, `switch_project`, `hypothesis`, `nodes[]` | Creates `what-if/<slug>` (`parent: main`) in `.keystave/what-if/<slug>.md` + SQLite without touching mainline `.md`. |
| `keystave_overview` | — | `project_id`, `switch_project`, `branch_id` (`"main"`), `include_findings` (`false`) | Returns `active_mode`, cases, tracks, top `@entity` counts, `stale` count, `source_inventory`, `recent_mutations`, `unclassified_kinds[]`, optional non-blocking `schema_findings[]` (`include_findings: true`), `mcp_project_scope`, `active_project_id`, and (when scope is `"all"`) `available_projects[]`. |
| `keystave_list_sources` | — | `project_id`, `switch_project`, `dir`, `unextracted_only` (`false`), `query`, `limit` (`50`, max `200`) | Read-only listing of free-form notes in `sources/` with size, mtime, `@source` citation count, and `extracted` flag; supports post-import onboarding and incremental digestion. |
| `keystave_read_document` | `path` | `project_id`, `switch_project` | Read-only fetch of any logical vault file (`sources/...`, `cases/<slug>.md`, `principles/<slug>.md`, `what-if/<slug>.md`), path-traversal guarded and capped at 200 KB. |

---

## 5. MCP Write Permission, Agent Rules & `keystave` CLI

- **Write permission (`[mcp] permission` in `~/.keystave/config.toml`)**:
  - `allow_writes` *(default)*: writes execute immediately.
  - `confirm_writes` ([`mcp_confirm.rs`](../../crates/keystave-core/src/mcp_confirm.rs)): write calls return `resultType: "input_required"` with `inputRequests.keystave_confirm` (`elicitation/create`, boolean `confirm`) and a 5-minute blake3-MAC `requestState` bound to tool + arguments. Retrying with `inputResponses.keystave_confirm` (`action: "accept"`, `confirm: true`) + matching `requestState` executes the write; declines return `isError`, tampered states return `-32602`, and clients lacking `elicitation` receive `-32021`.
  - `read_only`: writes return `isError`.
- **Agent usage rules ([`agent_rules.rs`](../../crates/keystave-core/src/agent_rules.rs))**: served in `server/discover.instructions` (`mcp_server_instructions()`), mirrored into `system_tray.mcp_agent_rules`, and written idempotently between `<!-- keystave:rules:begin -->` / `<!-- keystave:rules:end -->` by `keystave rules [--project <id>] [--format markdown|cursor] [--write <file>]` (`cursor` prepends `alwaysApply: true`). Contract: recall before touching recorded topics; `keystave_upsert` settled decisions/root causes; `keystave_invalidate` only with user agreement after upserting evidence; `keystave_branch_what_if` for options; pass `project_id` with `switch_project: false`.
- **CLI ([`crates/ks/src/main.rs`](../../crates/ks/src/main.rs))**: `keystave init [path]`, `status [--vault]`, `rebuild [--vault]`, `undo [--vault]`, `mcp [--vault]`, `lint [--json] [--vault]` (non-blocking schema/edge lint from active mode rules), `rules [...]`. Vault resolution (`try_resolve_default_workspace_vault_path`): `--vault` → `$KEYSTAVE_VAULT` → current/ancestor dir where `is_initialized_vault_dir` holds (ignoring `~/.keystave`) → active valid project in `~/.keystave/projects.json` (`register_project_in_home` / `record_default_workspace_vault_path`).
