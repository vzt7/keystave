# Host IPC & MCP Protocol Contracts

- **Entry points**: `crates/keystave-core/src/{mcp,mcp_confirm,mcp_prompts,agent_rules}.rs`, `crates/ks/`, `apps/desktop/src-tauri/src/{mcp_http,ipc_payloads,desktop_shell,lib}.rs`, `apps/desktop/src/workbench/core/{ipc,ipcContracts}.ts`
- **Tests**: [`mcp_e2e.rs`](../../crates/ks/tests/mcp_e2e.rs), [`agentic_mcp_e2e.rs`](../../crates/ks/tests/agentic_mcp_e2e.rs), [`lint_cli.rs`](../../crates/ks/tests/lint_cli.rs), [`mcp_protocol.rs`](../../crates/keystave-core/tests/mcp_protocol.rs), `mcp_http.rs` & `lib.rs` tests, [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts)
- **Related**: host security boundary & tray lifecycle: [`system-and-host.md`](../arch/system-and-host.md); vault storage, secrets & bi-temporal rules: [`storage-and-bitemporal.md`](../arch/storage-and-bitemporal.md); built-in assistant tool risk gate: [`assistant.md`](../modules/assistant.md)

---

## 1. Tauri Commands

Tauri invoke handlers live in [`desktop_shell.rs`](../../apps/desktop/src-tauri/src/desktop_shell.rs) with app ACL generated in [`build.rs`](../../apps/desktop/src-tauri/build.rs) and granted exclusively to the `main` window by [`capabilities/main-window.json`](../../apps/desktop/src-tauri/capabilities/main-window.json).

| Command family | Commands | Contract & security invariants |
| :--- | :--- | :--- |
| **Workbench dispatch & revision sync** | `dispatch_ipc`, `snapshot_revisions` | `dispatch_ipc` runs one workbench command (§2) on a blocking worker, applies shell/tray side effects, and returns `{ snapshot, snapshot_omitted?, revisions, result?, error? }`. `snapshot_revisions` returns the 5 monotonic `WorkbenchRevisions` counters (`scene`, `files`, `mutations`, `config`, `tray`) in `< 100 B`; the host pushes `ks://revisions-changed` on external/MCP changes while `pollSnapshotIfChanged` (`ipc.ts`) provides a 15 s / 2 s fallback ([PIT-42](../lessons/pitfalls.md)). |
| **OS shell & external open** | `pick_project_directory`, `reveal_in_file_manager`, `list_open_targets`, `open_project_with_target`, `set_app_zoom` | Native folder picker & file manager reveal scoped to `active_project_root`; external launches accept only whitelisted `OpenTargetId` via argv or `obsidian://open` (zero shell interpolation); `set_app_zoom` clamps `0.75..1.75` and caches the factor across tray remounts and DragDrop normalization. |
| **BYOK relay & discovery** | `byok_proxy_stream`, `byok_proxy_cancel`, `byok_list_models`, `byok_test_connection`, `byok_catalog_models`, `probe_agent_environment` | `byok_proxy_stream` validates `api`/`requestId`, spawns the host relay worker, and returns immediately so `ipc://` never hits WebView timeouts, streaming `data`/`done`/`error` over `Channel` ([PIT-48](../lessons/pitfalls.md)). `byok_list_models` reuses a stored secret only when draft `provider` + `base_url` match saved config; `byok_catalog_models` queries `models.dev` keyless (6 h cache, empty on loopback); `probe_agent_environment` returns boolean-only env presence, never secret values. |
| **Sessions & plugin storage** | `agent_session_{list,load,save,delete}`, `plugin_state_{load,save}` | All project-scoped calls refuse any `projectId` other than the active project. Sessions construct host-side paths from percent-encoded `branchId` + `[A-Za-z0-9_-]{1,64}` id (atomic JSONL ≤ 8 MB); plugin storage writes `~/.keystave/plugins.json` or `.keystave/plugin-state.json` (≤ 2 MiB, validated plugin IDs). |
| **Updater & restart** | `app_update_check`, `app_update_install`, `app_restart` | Checks signed HTTPS `latest.json`, verifies Minisign signature, streams install progress over `Channel`, and sets `allow_exit` before restart. |

**Snapshot compaction & lock-free reads**:
- Matching `knownRevisions` makes `dispatch_ipc` reply `{ snapshot: null, snapshot_omitted: true, revisions }` (`ipc_reply` in `desktop_shell.rs`, `callIpc` / `callIpcResult` in `ipc.ts`).
- When heavy domains (`scene` or `files`) are unchanged, `snapshot_state_delta` / `compact_snapshot_for_known_revisions` omit them (`scene_omitted` / `files_omitted`) and `hydrateDeltaSnapshot` reuses retained frontend references.
- `TauriHostBridge::try_dispatch_lock_free_read` serves `validate_mode_draft`, `list_mode_library`, the 5 `semantic_recall_*` commands, and matching-revision `keystave_read_document` / single-project WAL `keystave_recall` (`GraphDb::open_read_only`) without blocking the `WorkbenchController` mutex.

---

## 2. Workbench Commands (`dispatch_ipc`)

The authoritative command list and typed payload schemas live in [`ipc_payloads.rs`](../../apps/desktop/src-tauri/src/ipc_payloads.rs), [`lib.rs`](../../apps/desktop/src-tauri/src/lib.rs), and [`ipcContracts.ts`](../../apps/desktop/src/workbench/core/ipcContracts.ts) (`WORKBENCH_IPC_COMMANDS` / `WorkbenchIpcPayloadMap`).

**Universal contracts**:
- Every document path uses a logical prefix relative to the active project (`sources/...`, `cases/<slug>.md`, `principles/<slug>.md`, `what-if/<slug>.md`).
- Raw `save_markdown_file` applies strictly to writable `sources/*` notes (refusing `cases/*`, `principles/*`, `what-if/*`, and `read_only_newer_format` vaults); structured mutations route through Core AST APIs with undoable `mutation_log` snapshots (`files_snapshot_json`).
- What-if mutations require explicit `branch_id` / `branch_slug` and never fall back to starter sample IDs ([PIT-37](../lessons/pitfalls.md)).

| Domain | Key commands | Contract highlights |
| :--- | :--- | :--- |
| **Snapshots & index** | `snapshot_revisions`, `snapshot_state`, `rebuild_active_vault_index` | `snapshot_revisions` checks external switches + 30 s safety `sync_all()` + theme fingerprints; `rebuild_active_vault_index` cold-rebuilds `.keystave/graph.sqlite` from `.md`. |
| **Projects** | `inspect_project_directory`, `open_or_init_project_directory`, `switch_project`, `relocate_project_directory`, `remove_project_from_registry` | Mounts or initializes `<dir>/.keystave/` in place (starter `.keystave/cases/01-kickoff.md` only when zero existing sources), preserves `project_id` on relocate, and never deletes disk files on registry removal. |
| **Files & sources** | `open_markdown_file`, `save_markdown_file`, `create_markdown_file`, `create_source_file`, `create_source_directory`, `move_source_entry`, `trash_vault_entry`, `import_external_paths_to_source_dir`, `extract_from_source_to_case` | `move_source_entry` rewrites matching `@source:` citations across `cases/*.md` with undo snapshots and returns `{ updated_citations }`; `trash_vault_entry` uses OS Trash and forgets removed index entries; external imports resolve collisions with `-copy`. |
| **Structured graph & truth** | `upsert_structured_node`, `delete_structured_node`, `promote_node_to_principle`, `submit_cmd_k_dump`, `distill_principle`, `invalidate_node`, `revalidate_stale_node`, `undo_last_mutation`, `clear_mutation_log` | All structured writes snapshot `mutation_log` for byte-exact undo. `invalidate_node` marks `falsified` and cascades `stale`; `revalidate_stale_node` stamps `(revalidated @YYYY-MM-DD)` to halt upstream cascades; `promote_node_to_principle` atomically moves candidate nodes and rewrites intra-case edges; `clear_mutation_log` clears `mutation_log` in SQLite without touching `.md` files. |
| **Timeline & `what-if/*`** | `set_scrubber_timestamp`, `set_active_branch`, `create_what_if_branch`, `update_what_if_branch_meta`, `clone_what_if_branch`, `upsert_what_if_node`, `delete_what_if_node`, `promote_what_if_branch`, `discard_what_if_branch` | Sandboxes persist in `.keystave/what-if/<slug>.md` (mainline `.md` untouched). `create_what_if_branch` resolves pivot `case_id`, allocates `scenario-N` ASCII slugs, supports `initial_relation` (`causes`/`falsifies`/`supersedes`), and omits blank `decision_content`; `update_what_if_branch_meta` and `clone_what_if_branch` edit/copy metadata & steps; `upsert_what_if_node` accepts multi-edges, `entities`, `sources`, and `event_time`; `promote_what_if_branch` refuses `baseline_changed` and records undo snapshots. |
| **Modes & canvas themes** | `set_active_project_mode`, `project_mode_schema`, `list_mode_library`, `validate_mode_draft`, `save_mode_to_library`, `delete_mode_from_library`, `preview_mode_change`, `apply_mode_to_project`, `classify_unclassified_kind`, `set_visual_theme`, `save_canvas_theme`, `delete_canvas_theme`, `rename_canvas_theme` | Mode switches/applies snapshot flattened `.keystave/modes/<id>.yml` + `project.json` for undo and reclassify SQLite without editing `.md`; library saves/deletes protect `_core`, built-ins, and extended parents. Theme saves write `~/.keystave/themes/<id>.yml` and persist `[vault] default_theme`. |
| **Viewport & tray** | `set_viewport_dimension`, `set_camera_orbit`, `highlight_entity_thread`, `set_app_runtime_mode`, `enter_lightweight_mcp_mode`, `wake_workbench_from_tray`, `set_close_to_tray_enabled`, `set_mcp_project_scope`, `configure_system_tray_display` | Lightweight mode releases the WebView to the tray while keeping `POST /api/mcp` alive; tray preferences persist in `~/.keystave/tray-config.json`. |
| **BYOK, permissions & agent** | `configure_byok_provider`, `set_mcp_permission`, `set_agent_permission`, `agent_tool_call`, `dispatch_builtin_mcp_rpc` | `configure_byok_provider` writes non-secret fields to `config.toml` and stores keys in the host secret store or validated `api_key_env` ([`storage-and-bitemporal.md` §1](../arch/storage-and-bitemporal.md#1-colocated-multi-project-vault-layout); snapshots expose boolean status only). `agent_tool_call` runs the 7 host assistant tools under channel `agent`. |
| **Semantic recall (Route 3)** | `semantic_recall_{status,set_api_key,test,sync,seeds}` | Lock-free commands against `.keystave/vectors.sqlite` and `~/.keystave/secrets.enc` (`embedding_api_key`, same-origin BYOK reuse, anti-exfiltration override checks, scope pre-filtering); never block `WorkbenchController`, and `POST /api/mcp` prefetches recall seeds off-mutex. |

---

## 3. MCP Transports and HTTP Access Control

The unified JSON-RPC 2.0 MCP dispatcher in [`crates/keystave-core/src/mcp.rs`](../../crates/keystave-core/src/mcp.rs) powers `keystave mcp` (CLI stdio), `keystave-desktop-tauri --mcp` (stdio), `POST /api/mcp` ([`mcp_http.rs`](../../apps/desktop/src-tauri/src/mcp_http.rs), default loopback port `4319` with fallback to next free port), and `dispatch_builtin_mcp_rpc` (including when no project is open yet, with lazy vault resolution on `stdio`).

`POST /api/mcp` access checks & Streamable HTTP behavior (no CORS headers are ever sent):
1. `Host` must be `127.0.0.1:<port>`, `localhost:<port>`, or `[::1]:<port>` (`403` otherwise — defeats DNS rebinding).
2. `Origin` header must be absent (`403` otherwise — blocks browser cross-site requests).
3. `Authorization: Bearer <token>` must match the MCP HTTP bearer token stored in the host secret store ([`storage-and-bitemporal.md` §1](../arch/storage-and-bitemporal.md#1-colocated-multi-project-vault-layout)) (`401` + `WWW-Authenticate` otherwise).
4. Any other path returns `404`; non-`POST` methods return `405` with `Allow: POST`.
5. `POST /api/mcp` stays stateless (no `Mcp-Session-Id`), accepts `Content-Length` and `Transfer-Encoding: chunked` (plus `Expect: 100-continue`), validates any `MCP-Protocol-Version` header against supported revisions (`400` + `-32022` otherwise), supports JSON-RPC batch arrays, and replies `202 Accepted` with an empty body to JSON-RPC notifications (`notifications/initialized`, etc.) and notification-only batches.

Dual-era protocol support (`2026-07-28`, `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`):
- **`2026-07-28` (stateless core)**: requests carrying `io.modelcontextprotocol/protocolVersion` / `io.modelcontextprotocol/clientCapabilities` in `_meta` (or calling `server/discover`) validate strictly (`-32022` on unsupported version, `-32602` on missing `_meta` fields); `server/discover` advertises all supported versions and `capabilities: { "tools": {}, "prompts": {} }`, and every `2026-07-28` result carries `resultType` and `_meta["io.modelcontextprotocol/serverInfo"]`.
- **Legacy handshake (`2024-11-05` ..= `2025-11-25`)**: `initialize` negotiates a supported legacy revision (falling back to `2025-11-25` on unknown versions) and returns `protocolVersion`, `capabilities: { "tools": {}, "prompts": {} }`, `serverInfo`, and `instructions`; `notifications/initialized` is silent on `stdio` and `202 Accepted` over HTTP; subsequent requests run without `_meta` and return standard legacy results. All tools declare `openWorldHint: false`; `keystave_recall`, `keystave_overview`, `keystave_list_sources`, and `keystave_read_document` set `readOnlyHint: true`, while write tools set `readOnlyHint: false, destructiveHint: false`.

---

## 4. MCP Tools

| Tool | Required Args | Optional Args | Behavior & Output |
| :--- | :--- | :--- | :--- |
| `keystave_recall` | — | `project_id` (`"<id>"`, `"all"`, `"*"`), `project_ids[]`, `cross_project`, `switch_project`, `query`, `queries[]`, `entities[]`, `case_ids[]`, `tags[]`, `classes[]`, `maturity[]`, `as_of_time`, `hop_depth` (`2`), `seed_limit` (`24`), `include_principles` (`true`) | Hybrid BM25 (`porter unicode61` + `trigram` + unspaced CJK n-grams over content, tags, `case_title`/`case_summary`) + `@entity` + RRF fusion (with `SemanticSeedProvider` auto-attached on MCP channels when `ext.semantic-recall` is enabled, plus bi-temporal pre-filter & hop cap) + N-hop traversal + principles; returns bi-temporal-safe `vault_hints` on zero hits. Cross-project when `mcp_project_scope == "all"`. |
| `keystave_upsert` | — | `project_id`, `switch_project`, `case_id`, `case_meta`, `branch_id` (`"main"`), `section_heading`, `nodes[]` (`id`, `kind`, `maturity`, `content`, `event_time`, `recorded_at`, `entities[]`, `sources[]`, `is_folded`, edges), `principles_file`, `principles[]`, `promote_node_ids[]` | Snapshots `mutation_log` (`files_snapshot_json`), weaves nodes/edges into `cases/<case_id>.md` and/or `principles/*.md` (including atomic promotion via `promote_node_ids[]`), or writes sandbox steps when `branch_id` is `what-if/*`. Refuses rewrites that drop existing edges. |
| `keystave_invalidate` | `case_id`, `target_node_id` | `project_id`, `switch_project`, `branch_id` (`"main"`), `falsified_by_node_id`, `invalidated_at` | Non-destructively marks target `falsified @date` (default `local_today()`), inserts `--[FALSIFIES]->`, and cascades `stale` to positive dependents (persisting to `.keystave/what-if/<slug>.md` when `branch_id` is `what-if/*`). |
| `keystave_branch_what_if` | `branch_id`, `pivot_node_id`, `case_id`, `title` | `project_id`, `switch_project`, `hypothesis`, `nodes[]` | Creates `what-if/<slug>` (`parent: main`) in `.keystave/what-if/<slug>.md` + SQLite without touching mainline `.md`. |
| `keystave_overview` | — | `project_id`, `switch_project`, `branch_id` (`"main"`), `include_findings` (`false`) | Returns `active_mode`, cases, tracks, top `@entity` counts, `stale` count, `source_inventory`, `recent_mutations`, `unclassified_kinds[]`, optional non-blocking `schema_findings[]` (`include_findings: true`), `mcp_project_scope`, `active_project_id`, and (when scope is `"all"`) `available_projects[]`. |
| `keystave_list_sources` | — | `project_id`, `switch_project`, `dir`, `unextracted_only` (`false`), `query`, `limit` (`50`, max `200`) | Read-only listing of free-form notes in `sources/` with size, mtime, `@source` citation count, and `extracted` flag; supports post-import onboarding and incremental digestion. |
| `keystave_read_document` | `path` | `project_id`, `switch_project` | Read-only fetch of any logical vault file (`sources/...`, `cases/<slug>.md`, `principles/<slug>.md`, `what-if/<slug>.md`), path-traversal guarded and capped at 200 KB. |

**MCP Prompts (`prompts/list`, `prompts/get` in [`mcp_prompts.rs`](../../crates/keystave-core/src/mcp_prompts.rs))**:
- Exposes 6 cross-client workflow prompts (0–2 optional string args each, dynamically injecting the active project ID and domain mode `kinds` when a vault is open): `onboard-sources`, `recall-before-task`, `record-decision`, `diagnose-stale`, `explore-what-if`, and `distill-principle`. Unknown or missing `name` returns `-32602`.

---

## 5. MCP Write Permission, Server Instructions & `keystave` CLI

- **Write permission (`[mcp] permission` in `~/.keystave/config.toml`)**:
  - `allow_writes` *(default)*: writes execute immediately.
  - `confirm_writes` ([`mcp_confirm.rs`](../../crates/keystave-core/src/mcp_confirm.rs)):
    - On **`2026-07-28`**: write calls return `resultType: "input_required"` with `inputRequests.keystave_confirm` (`elicitation/create`, boolean `confirm`) and a 5-minute blake3-MAC `requestState` bound to tool + arguments. Retrying with `inputResponses.keystave_confirm` (`action: "accept"`, `confirm: true`) + matching `requestState` executes the write; declines return `isError`, tampered states return `-32602`, and `2026-07-28` clients lacking `elicitation` receive `-32021`.
    - On **legacy handshake (`2024-11-05` ..= `2025-11-25`)**: `stdio` clients that negotiate `2025-06-18`/`2025-11-25` with `capabilities.elicitation` receive a synchronous server-initiated `elicitation/create` prompt (`2025-06-18` omits `"mode"`) before writing; stateless HTTP and clients without `elicitation` return a readable `isError: true` refusal describing the proposed write and never write unconfirmed.
  - `read_only`: writes return `isError`.
- **MCP server instructions ([`agent_rules.rs`](../../crates/keystave-core/src/agent_rules.rs))**: delivered directly over MCP in both `initialize.instructions` and `server/discover.instructions` (`mcp_server_instructions()`), with no repository rule-file injection. Contract: recall before touching recorded topics (passing 2–4 bilingual/synonym terms in `queries`, pivoting via `vault_hints` on zero hits); `keystave_upsert` settled decisions/root causes; `keystave_invalidate` only with user agreement after upserting evidence; `keystave_branch_what_if` for options; pass `project_id` with `switch_project: false`.
- **CLI ([`crates/ks/src/main.rs`](../../crates/ks/src/main.rs))**: `keystave init [path]`, `status [--vault]`, `rebuild [--vault]`, `undo [--vault]`, `mcp [--vault]` (starts gracefully even when no project is registered yet and lazily mounts a project once initialized), `lint [--json] [--vault]` (non-blocking schema/edge lint from active mode rules). Vault resolution (`try_resolve_default_workspace_vault_path`): `--vault` → `$KEYSTAVE_VAULT` → current/ancestor dir where `is_initialized_vault_dir` holds (ignoring `~/.keystave`) → active valid project in `~/.keystave/projects.json` (`register_project_in_home` / `record_default_workspace_vault_path`).
