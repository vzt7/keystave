# Three-Tier Storage & Bi-Temporal Graph Architecture

- **Owns**: `crates/keystave-core/` (`vault.rs` & domain submodules `vault/`, `graph.rs` & domain submodules `graph/`, `layout.rs`, `router.rs`, `watcher.rs`), [`scripts/seed-mock-data.py`](../../scripts/seed-mock-data.py), [`tests/datasets/`](../../tests/datasets)
- **Tests**: [`m1_acceptance.rs`](../../crates/keystave-core/tests/m1_acceptance.rs), [`m2_acceptance.rs`](../../crates/keystave-core/tests/m2_acceptance.rs), [`datasets_corpus.rs`](../../crates/keystave-core/tests/datasets_corpus.rs), [`external_edits.rs`](../../crates/keystave-core/tests/external_edits.rs), [`starter_content.rs`](../../crates/keystave-core/tests/starter_content.rs), [`upsert_guards.rs`](../../crates/keystave-core/tests/upsert_guards.rs), [`write_dates.rs`](../../crates/keystave-core/tests/write_dates.rs)
- **Related**: Markdown AST, mode & theme schemas: [`schemas-and-modes.md`](../standards/schemas-and-modes.md); IPC & MCP write contracts: [`ipc-and-mcp-contracts.md`](../standards/ipc-and-mcp-contracts.md); timeline & `what-if/*` UI: [`timeline-and-what-if.md`](../modules/timeline-and-what-if.md)

## 1. Colocated Multi-Project Vault Layout

Keystave uses a **colocated folder model** (`One Project = One Explicit User Directory`): `~/.keystave/` (`resolve_desktop_home_dir` / `$KEYSTAVE_HOME`) stores only global registry, secrets, and preferences—never user notes or default vaults.

```text
~/.keystave/                         # Global app home ($KEYSTAVE_HOME, Unix 0700) — zero project data
├── projects.json                    # Registered projects (`ProjectRegistryEntry`: project_id, path, name, mode, description)
├── tray-config.json                 # `mcp_project_scope`, `active_project_id`, tray display settings (Unix 0600)
├── plugins.json                     # Global plugin enable flags, declarative settings & scoped KV (`PluginPersistenceStore` via `plugin_storage.rs`)
├── config.toml                      # Non-secret global preferences: `[router]` routing & `api_key_env`, `[mcp] permission`, `[agent] permission`, `[vault] default_theme` (Unix 0600)
├── secrets.enc                      # AES-256-GCM encrypted host secrets (global/per-project BYOK keys & MCP HTTP bearer token; master key in macOS Keychain / Windows DPAPI / Linux Secret Service; falls back to `0600` `secrets.toml` when no OS keyring is available; legacy plaintext in `config.toml` auto-migrates via `Vault::migrate_legacy_secrets_in_ks_dir`)
├── modes/*.yml                      # Global user mode library (`docs/standards/schemas-and-modes.md` §2.1)
└── themes/*.yml                     # Global custom canvas themes (`docs/standards/schemas-and-modes.md` §3)

<project_dir>/                       # Explicit user project folder (any local directory, Obsidian vault, or Git repo)
├── <any nested folder>/*.{md,markdown,txt}   # Tier 1 (`sources/`): free-form notes & transcripts in place (zero copy)
└── .keystave/                       # Project-local Keystave metadata & causal layer
    ├── .gitignore                   # Managed `# >>> keystave managed` block (`KEYSTAVE_DIR_GITIGNORE`, preserves user lines): ignores `graph.sqlite` (+ WAL/SHM), `*.lock`, `config.toml`, `secrets.enc`, `secrets.toml`, `agent-sessions/`, `plugin-state.json`; cases, principles, what-if, modes, themes and `project.json` stay committable
    ├── project.json                 # `ProjectSummary` (`project_id`, `name`, `mode`, `description`, `keystave: { format, written_by }`)
    ├── config.toml                  # Non-secret per-project BYOK routing overrides (`provider`, `model`, `models`, `base_url`)
    ├── graph.sqlite                 # Derived SQLite WAL + FTS5 cache + `what-if/*` sandboxes + `mutation_log` (rebuildable)
    ├── cases/*.md                   # Tier 2 (`cases/`): structured bi-temporal causal nodes rendered on the canvas
    ├── principles/*.md              # Tier 3 (`principles/`): cross-case principles, lore, or guidelines
    ├── what-if/*.md                 # Counterfactual `what-if/<slug>` incremental delta files (`parent: main`), replayed into SQLite
    ├── agent-sessions/              # Built-in assistant conversations (`<percent-encoded branch>/<conversation>.jsonl`)
    ├── modes/*.yml                  # Built-in & custom domain modes (`docs/standards/schemas-and-modes.md` §2)
    └── themes/*.yml                 # Optional project-local canvas themes (`docs/standards/schemas-and-modes.md` §3)
```

- **Starter content & Git coexistence**: `Vault::init` writes `.keystave/modes/*.yml`, `.keystave/config.toml`, `.keystave/.gitignore` (`KEYSTAVE_DIR_GITIGNORE`), `.keystave/principles/core-principles.md`, and—only when the folder has neither existing cases nor existing source notes—one tutorial case `.keystave/cases/getting-started.md` dated today. `Vault::init_bare` omits starter cases (`open_or_init_project_directory` writes a mode-matched `.keystave/cases/01-kickoff.md` only when `<project_dir>` has zero existing source notes). Keystave never creates or modifies `<project_dir>/.gitignore` or `.git/info/exclude`.
- **Gitignore-aware `sources/` discovery & Explorer mutations**: `scan_source_tree` walks `<project_dir>` via `ignore::WalkBuilder` (respecting `.gitignore` inside a Git repo while skipping `.git/`, `.keystave/`, `.obsidian/`, `node_modules/`, `target/`, `dist/`), discovering `.md`, `.markdown`, and `.txt` files plus empty folders at any depth.
  - `WorkbenchController::move_source_entry` moves/renames a source file or folder and calls `Vault::rewrite_source_citations_on_move` to rewrite matching `@source: sources/<old>...` citations across `.keystave/cases/*.md` (preserving `#Lstart-Lend` and `"label"`, snapshotting `previous_markdown` into `mutation_log`, and re-syncing SQLite).
  - `WorkbenchController::trash_vault_entry` moves a file or source folder to the OS Trash (`trash::delete`, falling back to `.keystave/.trash/` in headless tests) and calls `GraphDb::forget_document` for removed cases/principles.
- **Assistant conversations** (`apps/desktop/src-tauri/src/agent_sessions.rs`) are local app state, not vault knowledge: they never feed `graph.sqlite`, `keystave rebuild` ignores them, and deleting the folder only forgets conversations. Each branch holds JSONL files (`[A-Za-z0-9_-]{1,64}` ids: `default`, `c-<base36 time>-<random>`) starting with an optional `{"conversation":{"title":"…"}}` meta line (no `role`), written atomically up to 8 MB (`agent_session_save`, `agent_session_load`, `agent_session_list`, `agent_session_delete`).
- **Forward format guard (`format_versions.rs`)**: `PROJECT_FORMAT` (`1`), `PROJECT_CONFIG_SCHEMA` (`1`), `MODE_SCHEMA`, and `GRAPH_DB_VERSION` stamp persisted files cleanly. If any open project carries `project.json` `keystave.format > 1`, `config.toml` `schema > 1`, active mode `schema > 1`, or SQLite `user_version > 1`, `Vault::is_read_only_newer_format` switches the project to read-only protection (`read_only_newer_format: true`) without overwriting newer files.
- **Logical `rel_path` & internal `project_id`**: Newly initialized projects receive an internal `project_id` (`generate_unique_project_id`: `<ascii-slug>-<6hex>`, or `proj-<6hex>` for non-ASCII names); UI surfaces always show human names (`activeProjectDisplayLabel`, [PIT-05](../lessons/pitfalls.md)). `Vault::resolve_rel_path_in_root` maps `sources/<subpath>` ↔ `<project_dir>/<subpath>`, `cases/<slug>.md` ↔ `<project_dir>/.keystave/cases/<slug>.md`, `principles/<slug>.md` ↔ `<project_dir>/.keystave/principles/<slug>.md`, and `what-if/<slug>.md` ↔ `<project_dir>/.keystave/what-if/<slug>.md` while rejecting `..` traversal and `.keystave` access under `sources/`.

## 2. SQLite Schema Contract (`.keystave/graph.sqlite`)

Authoritative DDL: [`crates/keystave-core/src/graph.rs`](../../crates/keystave-core/src/graph.rs) (domain submodules under `crates/keystave-core/src/graph/`; `PRAGMA user_version = 1`; legacy `user_version < 1` caches drop and rebuild automatically, existing `user_version = 1` caches upgrade additive columns in place or auto-rebuild from Markdown if incompatible, and `user_version > 1` opens read-only). `GraphDb::open_read_only` opens existing WAL caches with `PRAGMA query_only = ON` for concurrent read-only queries. Connection pragmas: `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout = 5000`.

| Table | Primary Key | Key Columns & Constraints |
| :--- | :--- | :--- |
| `cases` | `case_id` | `title`, `file_path UNIQUE`, `content_hash` (BLAKE3), `track`, `tags_json`, `status`, `summary` |
| `nodes` | `(id, branch_id)` | `case_id`, `sources_json` (`@source` citations), `kind`, `class`, `maturity IN ('draft','working','settled')`, `rank`, `mesh_shape`, `event_time`, `recorded_at`, `invalidated_at`, `revalidated_at`, `status IN ('active','falsified','stale')`, `is_folded`, `content`, `section_heading`, `line_number`, `layout_x/y/z` |
| `edges` | `(source_id, target_id, relation, branch_id)` | `polarity IN ('positive','negative')`, `relation IN ('CAUSES','SUPPORTS','DEPENDS_ON','LINKS','FALSIFIES','SUPERSEDES')` |
| `node_entities` | `(node_id, branch_id, entity_name)` | `case_id`, `event_time` (indexed by `(entity_name, branch_id, event_time)`) |
| `nodes_fts` | Virtual `fts5` | `tokenize = 'trigram'` over `case_id`, `kind`, `class`, `entities`, `tags`, `content` (`node_id`, `branch_id` unindexed) |
| `principles` | `id` | `principles_set`, `file_path`, `content_hash`, `kind`, `class` (`'principle'`), `title`, `tags_json`, `derived_from_json`, `content`, `line_number` |
| `principle_docs` | `file_path` | `principles_set`, `content_hash`: tracks empty principle files so `sync_all` stays a no-op ([PIT-38](../lessons/pitfalls.md)) |
| `branches` | `branch_id` | `parent_branch_id`, `case_id`, `pivot_node_id`, `title`, `hypothesis` (`main` or `what-if/<slug>`) |
| `mutation_log` | `mutation_id` | `case_id`, `file_path`, `source_channel`, `summary`, `previous_markdown`, `files_snapshot_json` (atomic multi-file byte snapshots), `after_hash`, `what_if_snapshot_json`, `undone` |

## 3. Sync, Watcher & Byte-Exact Undo Protocol

1. **Atomic write (`Vault::upsert` / `Vault::invalidate` / `Vault::revalidate`)**: Snapshot original `.md` into `mutation_log.previous_markdown`, weave AST into `.md` losslessly (frontmatter order, inline tokens, prose), and update SQLite + 3D layout coordinates in a single `<5ms` transaction. Rewriting an existing node without its edges is refused (`refuse_dropping_edges`, [PIT-34](../lessons/pitfalls.md), unless `allow_replace_edges` is set by the UI Node Inspector).
2. **External edits (`VaultWatcher`)**: `TauriHostBridge::watch_vault` watches the active project directory (re-aimed on project switch), batching document events (`VaultWatcher::DEBOUNCE` = 200 ms, `VaultWatcher::MAX_DEBOUNCE` = 800 ms; rescans folders on OS queue overflow) for `.keystave/cases/*.md`, `.keystave/principles/*.md`, `.keystave/what-if/*.md`, and `<project_dir>/**/*.{md,markdown,txt}` (`is_vault_document_in_root`).
   - `WorkbenchController::sync_external_changes` calls `Vault::sync_all` when `cases/`, `principles/`, or `what-if/` change, comparing BLAKE3 hashes (`cases.content_hash`, `principle_docs.content_hash`), re-indexing changed files (and replaying `what-if/*.md` over `main`), and forgetting deleted files (`GraphDb::forget_document`). Self-writes arrive as hash-equal no-ops.
   - `sync_all` also runs on project switch, before every MCP tool call, on `keystave mcp` / `keystave status` startup, and when opening a vault without `graph.sqlite`.
3. **Undo (`Vault::undo`)**: Restores the latest `undone = 0` `files_snapshot_json` multi-file snapshots (or `previous_markdown` / a named `mutation_id`) byte-for-byte and re-syncs SQLite; deleting newly created `.md` / `what-if/*.md` files whose prior state was `null` and restoring promoted/discarded `.keystave/what-if/<slug>.md` files cleanly.

## 4. Bi-Temporal Queries & Non-Destructive `stale` Cascade

1. **Historical `as_of_time` predicate (`:scrubber_time`)**:
   - Visibility filter: `recorded_at <= :scrubber_time AND (event_time IS NULL OR event_time <= :scrubber_time)`.
   - Effective status: `CASE WHEN invalidated_at IS NOT NULL AND invalidated_at <= :scrubber_time THEN 'falsified' ELSE 'active' END` (a node falsified *after* `:scrubber_time` remains `'active'` at `:scrubber_time`).
   - Because writes through Keystave stamp `recorded_at` via `keystave_core::resolve_recorded_at` ([`schemas-and-modes.md` §1.1](../standards/schemas-and-modes.md#11-casesmd-syntax)), a backfilled node (`recorded_at > event_time`) stays hidden before the day the vault learned it ([PIT-36](../lessons/pitfalls.md)).
2. **Downstream `stale` cascade & `revalidated` firewall**:
   - Starting from `:target_id`, traverse positive edges (`polarity = 'positive'`) up to depth `32` with cycle detection: `e.source_id -> e.target_id` for `CAUSES` / `SUPPORTS`, and `e.target_id -> e.source_id` for `DEPENDS_ON`.
   - Mark `:target_id` as `status = 'falsified'` (`invalidated_at = :invalidated_at`, defaulting to `keystave_core::local_today()`, [PIT-35](../lessons/pitfalls.md)) and mark visited positive dependents `status = 'stale'`.
   - A fresh invalidation clears `revalidated_at` on affected nodes so downstream conclusions require review again. During sync/rebuild (`sync_case_doc`, `forget_document`, `keystave rebuild`, `what-if/*`), `find_unrevalidated_downstream_nodes` resets downstream `stale` nodes (including across cases) if a `falsified` root is reverted/deleted, and stops propagation at any active node carrying `revalidated_at IS NOT NULL`.
