# MCP Server & CLI

- **Owns**: `crates/keystave-core/src/mcp.rs`, `mcp_confirm.rs`, `agent_rules.rs`; `crates/ks/`; `apps/desktop/src-tauri/src/mcp_http.rs`
- **Tests**: [`mcp_e2e.rs`](../../crates/ks/tests/mcp_e2e.rs), [`agentic_mcp_e2e.rs`](../../crates/ks/tests/agentic_mcp_e2e.rs), [`rules_cli.rs`](../../crates/ks/tests/rules_cli.rs), [`mcp_protocol.rs`](../../crates/keystave-core/tests/mcp_protocol.rs), [`agent_rules_snapshot.rs`](../../crates/keystave-renderer/tests/agent_rules_snapshot.rs), `mcp_http.rs` unit & loopback multi-turn tests
- **Related**: what the tools write and how dates, edges and cascades behave: [`storage-and-schema.md`](storage-and-schema.md); the desktop host that serves MCP over HTTP and IPC: [`host-and-ipc.md`](host-and-ipc.md)

## 1. Transports

Implementation: [`crates/keystave-core/src/mcp.rs`](../../crates/keystave-core/src/mcp.rs), [`crates/ks/src/main.rs`](../../crates/ks/src/main.rs), and [`apps/desktop/src-tauri/src/mcp_http.rs`](../../apps/desktop/src-tauri/src/mcp_http.rs).
The headless MCP JSON-RPC 2.0 dispatcher lives in `keystave-core` and is shared across the CLI (`keystave mcp`) and the desktop host: `keystave-desktop-tauri --mcp` over stdio, `POST /api/mcp` over loopback HTTP (default port `4319`, falling back to the next free port), and `dispatch_builtin_mcp_rpc` over IPC.

## 2. HTTP access control

`POST /api/mcp` is the only TCP route the desktop host serves:

| Check | Rejection | Why |
| :--- | :--- | :--- |
| `Host` is `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` | `403` | Defeats DNS rebinding |
| No `Origin` header | `403` | Browsers attach `Origin` to cross-site requests; MCP clients do not |
| `Authorization: Bearer <token>` matches `[mcp] http_token` in `~/.keystave/config.toml` | `401` + `WWW-Authenticate` | Token is created on first launch in the same gitignored global config file as app-wide BYOK keys; config writes keep the `[mcp]` section |
| Any other path or method | `404` / `405` | No CORS headers are ever sent |

The tray item `复制 MCP 接入配置` copies a client config with both transports (stdio command + HTTP URL with the bearer header). `--headless-http` / `--no-window` serves only this endpoint (no window, no tray).

## 3. Tools

| Tool | Required Args | Optional Args | Behavior & Output |
| :--- | :--- | :--- | :--- |
| `keystave_recall` | — | `project_id` (`"<id>"`, `"all"`, or `"*"`), `project_ids[]`, `cross_project` (`bool`), `switch_project` (`bool`), `query`, `entities[]`, `case_ids[]`, `tags[]`, `as_of_time` (ISO-8601), `hop_depth` (default `2`), `include_principles` (default `true`) | Hybrid FTS5 + `@entity` + N-hop causal traversal + `as_of_time` filter + matched `principles/*.md`. Excludes `folded` nodes by default. When `cross_project == true`, `project_id` is `"all"`/`"*"`, or `project_ids` has multiple projects (and `mcp_project_scope == "all"`), recalls across all matching workspace projects, stamps `project_id` on every returned item, and populates `searched_projects[]` |
| `keystave_upsert` | `case_id`, `nodes[]` (`id`, `node_type`, `content`) | `project_id`, `switch_project` (`bool`, default `true` when `project_id` is provided), `case_meta` (`title`, `mode`, `track`, `tags[]`, `status`, `summary`), `branch_id` (`"main"`), `section_heading`, node `event_time`, `recorded_at`, `entities[]`, `sources[]`, `is_folded`, `causes[]`, `supports[]`, `depends_on[]`, `links[]`, `falsifies[]`, `supersedes[]` | Snapshots the file into `mutation_log`, weaves nodes and edges into `cases/<case_id>.md` and syncs SQLite in `<5ms`; rules below the table |
| `keystave_invalidate` | `case_id`, `target_node_id` | `project_id`, `switch_project` (`bool`), `branch_id` (`"main"`), `falsified_by_node_id`, `invalidated_at` (ISO-8601; defaults to today's local date, `keystave_core::local_today()`) | Marks `target_node_id` as `falsified @date` (never deletes), inserts `--[FALSIFIES]->` edge, and cascades `stale` to downstream positive dependents |
| `keystave_branch_what_if` | `branch_id`, `pivot_node_id`, `case_id`, `title` | `project_id`, `switch_project` (`bool`), `hypothesis`, `nodes[]` | Creates `what-if/<slug>` in SQLite `branches`/`nodes` without modifying mainline `.md` |
| `keystave_overview` | — | `project_id`, `switch_project` (`bool`, default `true` when `project_id` is provided), `branch_id` (`"main"`) | Returns all cases, tracks, top `@entity` frequencies, `stale` node count, recent `mutation_log` entries, `mcp_project_scope`, `active_project_id`, and (when `mcp_project_scope == "all"`) `available_projects[]`. `unknown_modes[]` (`case_id`, `mode`) lists cases whose frontmatter names a mode the vault cannot load. Both `keystave mcp` and the desktop host read `~/.keystave/projects.json` and `~/.keystave/tray-config.json` (`mcp_project_scope`, `active_project_id`) so connecting once gives access to all registered projects while respecting scope pinning |

`keystave_upsert` rules:

- A node without `recorded_at` is recorded today when new and keeps its first recorded date when rewritten ([storage-and-schema.md §2.1](storage-and-schema.md)).
- A `case_meta.mode` the vault cannot load is refused ([domain-modes.md](../modules/domain-modes.md)).
- An existing id is rewritten whole, so a node sent without edges while it has some is refused (`already exists with N edge(s)`) instead of losing them.
- With a `what-if/*` `branch_id` every node becomes a sandbox step (`Vault::upsert_what_if_node`, SQLite only): no Markdown changes, `file_path` is the branch, `mutation_id` is empty.

## 4. Protocol revision 2026-07-28

- Every request is stateless and carries `io.modelcontextprotocol/protocolVersion` and `io.modelcontextprotocol/clientCapabilities` in `_meta`; `server/discover` lists `supportedVersions: ["2026-07-28"]`; every result has `resultType` and `_meta["io.modelcontextprotocol/serverInfo"]`.
- Another version answers `-32022` (`UNSUPPORTED_PROTOCOL_VERSION`, with `data.supported` and `data.requested`). A request without the version, or without client capabilities, answers `-32602` (with `data.supported`).
- Handshake-based clients (2025-11-25 and earlier) are not supported: `initialize` answers `-32022` naming 2026-07-28.
- Every tool carries a `title` and `annotations`: `keystave_recall` and `keystave_overview` are `readOnlyHint: true`; the writes are `readOnlyHint: false, destructiveHint: false` (undoable from `mutation_log`, or SQLite-only); all are `openWorldHint: false`.

## 5. Write permission (`[mcp] permission`)

Set by `[mcp] permission` in `~/.keystave/config.toml`, Settings › MCP, `set_mcp_permission`; read on every write by `keystave mcp`, cached by the desktop host. Reads are never gated; `keystave_upsert`, `keystave_invalidate`, `keystave_branch_what_if` (and any future tool) are writes:

| Level | Writes | How the user is asked ([`mcp_confirm.rs`](../../crates/keystave-core/src/mcp_confirm.rs)) |
| :--- | :--- | :--- |
| `allow_writes` (default) | run | — (MCP clients usually ask on their side) |
| `confirm_writes` | run after the user approves in the client | The call answers `resultType: "input_required"` with `inputRequests.keystave_confirm` (`elicitation/create`, form mode, one boolean `confirm`) and a `requestState` (blake3-keyed MAC over the tool + arguments, 5-minute expiry, per-process key); the client shows the form and retries with `inputResponses.keystave_confirm` + the same `requestState`. Only `action: "accept"` with `confirm: true` approves; a decline answers `isError`; a state that fails verification answers `-32602`; a client without the `elicitation` capability answers `-32021 MissingRequiredClientCapability`. Nothing runs unasked. Works the same over stdio and `POST /api/mcp`. |
| `read_only` | refused (`isError`, with how to proceed) | — |

## 6. When agents use Keystave (agent rules)

Source: [`agent_rules.rs`](../../crates/keystave-core/src/agent_rules.rs). `server/discover` answers `instructions` from `agent_rules::mcp_server_instructions()`, and every tool `description` opens with when to call it (`Call …`); the instructions carry the triggers because a client that defers tool schemas still shows them.

The contract:

- Recall once before acting on a task that touches what the vault records.
- Record with `keystave_upsert` once the user settles a decision or a root cause is confirmed, then say what was written.
- Call `keystave_invalidate` only after the user agrees (it cascades `stale`), with the evidence node upserted first.
- Use `keystave_branch_what_if` when the user weighs options; skip Keystave for unrelated tasks.
- Name a project with `project_id` plus `switch_project: false`, so the user's active project stays put.

`keystave rules [--project <id>] [--format markdown|cursor] [--write <file>]` prints the same contract for one repository. The default project is the pinned MCP scope, else the active project; an unknown id is refused with the list. `--write` inserts or refreshes the block between `<!-- keystave:rules:begin -->` and `<!-- keystave:rules:end -->`, leaves the rest of the file alone, creates missing parent folders and refuses unbalanced markers; `cursor` adds `.mdc` frontmatter (`alwaysApply: true`). The desktop HUD copies the host-rendered block from `system_tray.mcp_agent_rules` (Settings › MCP 接入 › 项目规则, and the onboarding view's 项目规则 tab), so the text has one source.

## 7. CLI (`keystave`)

Binary `keystave` from [`crates/ks`](../../crates/ks/src/main.rs):

| Command | Does |
| :--- | :--- |
| `init [path]` | `Vault::init`: mode files, `config.toml`, an empty `principles/core-principles.md` and, in a vault without cases, the tutorial case ([`storage-and-schema.md` §1](storage-and-schema.md)); records the workspace path |
| `status [--vault]` | Case counts, `@entity` trajectories, `stale` count and recent mutations (runs `sync_all` first) |
| `rebuild [--vault]` | Cold-rebuilds `.keystave/graph.sqlite` from the Markdown files, deterministically |
| `undo [--vault]` | Reverts the latest `mutation_log` entry byte for byte |
| `mcp [--vault]` | Serves the tools above over stdio; an explicit `--vault` is also recorded as the workspace path |
| `rules [--project] [--format markdown\|cursor] [--write FILE] [--vault]` | Prints the agent rules (§6), or keeps them up to date in a rules file |

Without `--vault`, `resolve_default_workspace_vault_path` (`try_resolve_default_workspace_vault_path` in [`mcp.rs`](../../crates/keystave-core/src/mcp.rs)) takes `$KEYSTAVE_VAULT`, then the current folder or an ancestor where `is_initialized_vault_dir` holds (ignoring `~/.keystave` itself), then the active valid project in `~/.keystave/projects.json` (`register_project_in_home` / `record_default_workspace_vault_path` record `keystave init` and `keystave mcp --vault` paths outside temp dirs), else returns an error asking to run `keystave init <dir>` or pass `--vault <dir>`.
