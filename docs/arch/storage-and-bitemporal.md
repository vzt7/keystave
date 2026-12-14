# Three-Tier Storage & Bi-Temporal Graph Architecture

- **Entry points**: `crates/keystave-core/src/{vault,graph}/`, `crates/keystave-core/src/{vault,graph,layout,router,semantic,watcher,format_versions}.rs`, [`scripts/seed-mock-data.py`](../../scripts/seed-mock-data.py), `tests/datasets/`
- **Tests**: [`m1_acceptance.rs`](../../crates/keystave-core/tests/m1_acceptance.rs), [`m2_acceptance.rs`](../../crates/keystave-core/tests/m2_acceptance.rs), [`datasets_corpus.rs`](../../crates/keystave-core/tests/datasets_corpus.rs), [`external_edits.rs`](../../crates/keystave-core/tests/external_edits.rs), [`recall_hybrid.rs`](../../crates/keystave-core/tests/recall_hybrid.rs), [`semantic_recall.rs`](../../crates/keystave-core/tests/semantic_recall.rs), [`upsert_guards.rs`](../../crates/keystave-core/tests/upsert_guards.rs), [`write_dates.rs`](../../crates/keystave-core/tests/write_dates.rs)
- **Related**: Markdown AST, mode & theme schemas: [`schemas-and-modes.md`](../standards/schemas-and-modes.md); IPC & MCP write contracts: [`ipc-and-mcp-contracts.md`](../standards/ipc-and-mcp-contracts.md); timeline & `what-if/*` UI: [`timeline-and-what-if.md`](../modules/timeline-and-what-if.md)

## 1. Colocated Multi-Project Vault Layout

Keystave uses a **colocated folder model** (`One Project = One Explicit User Directory`): `~/.keystave/` (`$KEYSTAVE_HOME`) holds only global registry, secrets, and preferences—never user notes or default vaults.

```text
~/.keystave/                         # Global app home ($KEYSTAVE_HOME, Unix 0700) — zero project data
├── projects.json                    # Registered projects (project_id, path, name, mode, description)
├── tray-config.json                 # MCP project scope, active project, tray display settings (0600)
├── plugins.json                     # Global plugin flags, settings & KV (plugin_storage.rs)
├── config.toml                      # Non-secret global preferences: router routing & api_key_env, permissions, default_theme (0600)
├── secrets.enc                      # AES-256-GCM host secrets (BYOK keys, embedding_api_key & MCP HTTP bearer token; master key in macOS Keychain / Windows DPAPI / Linux Secret Service; 0600 secrets.toml fallback when no OS keyring is available; legacy config.toml keys auto-migrate & scrub)
├── modes/*.yml                      # Global user mode library (schemas-and-modes.md §2)
└── themes/*.yml                     # Global custom canvas themes (schemas-and-modes.md §3)

<project_dir>/                       # Explicit user project folder (any local directory, Obsidian vault, or Git repo)
├── <any nested folder>/*.{md,markdown,txt}   # Tier 1 (`sources/`): free-form notes & transcripts in place (zero copy)
└── .keystave/                       # Project-local Keystave metadata & causal layer
    ├── .gitignore                   # Managed block ignoring graph.sqlite*, vectors.sqlite*, *.lock, config.toml, secrets.*, agent-sessions/, plugin-state.json; cases/principles/what-if/modes/themes/project.json stay committable
    ├── project.json                 # ProjectSummary (project_id, name, mode, description, format version)
    ├── config.toml                  # Non-secret per-project BYOK routing overrides
    ├── graph.sqlite                 # Derived SQLite WAL + FTS5 cache + what-if/* sandboxes + mutation_log (rebuildable)
    ├── vectors.sqlite               # Optional derived semantic vector cache (WAL, L2-normalized f16 blobs keyed by node_id/branch_id/text_hash; created only when ext.semantic-recall is enabled, rebuildable)
    ├── cases/*.md                   # Tier 2 (`cases/`): structured bi-temporal causal nodes rendered on the canvas
    ├── principles/*.md              # Tier 3 (`principles/`): cross-case principles, lore, or guidelines
    ├── what-if/*.md                 # Counterfactual what-if/<slug> incremental delta files (parent: main), replayed into SQLite
    ├── agent-sessions/              # Built-in assistant conversations (<percent-encoded branch>/<conversation>.jsonl)
    ├── modes/*.yml                  # Built-in & custom domain modes
    └── themes/*.yml                 # Optional project-local canvas themes
```

- **Starter content & Git coexistence**: `Vault::init` creates `.keystave/` metadata, `.keystave/.gitignore`, and `principles/core-principles.md`, adding a starter case dated today only when no cases or source notes exist. Keystave never creates or edits `<project_dir>/.gitignore` or `.git/info/exclude`.
- **Gitignore-aware `sources/` discovery & mutations**: `scan_source_tree` walks `<project_dir>` respecting `.gitignore` while skipping `.git/`, `.keystave/`, `.obsidian/`, `node_modules/`, `target/`, and `dist/`. Moving/renaming a source (`move_source_entry`) rewrites matching `@source:` citations across `.keystave/cases/*.md` with undo snapshots and re-syncs SQLite; deleting (`trash_vault_entry`) moves entries to OS Trash (falling back to `.keystave/.trash/` in headless tests) and forgets removed cases/principles from SQLite.
- **Assistant conversations (`agent_sessions.rs`)**: Local app state only—never indexed into `graph.sqlite`, ignored by `keystave rebuild`, and stored atomically as per-branch JSONL files.
- **Forward format guard (`format_versions.rs`)**: Opening a project with a newer `project.json`, `config.toml`, mode, or SQLite schema version switches it to `read_only_newer_format: true` so older app versions never overwrite newer files.
- **Logical `rel_path` & internal `project_id`**: Projects receive stable internal IDs while UI always shows human names ([PIT-05](../lessons/pitfalls.md)). IPC paths use logical prefixes (`sources/...`, `cases/<slug>.md`, `principles/<slug>.md`, `what-if/<slug>.md`) and reject `..` traversal or `.keystave` access under `sources/`.

## 2. SQLite Schema Contract (`.keystave/graph.sqlite`)

Authoritative DDL lives in [`crates/keystave-core/src/graph/schema.rs`](../../crates/keystave-core/src/graph/schema.rs) (`PRAGMA user_version = 1`; older/incompatible caches rebuild automatically from Markdown, newer versions open read-only). `GraphDb::open_read_only` uses `PRAGMA query_only = ON` for concurrent WAL reads.

| Table | Primary Key | Key Columns & Constraints |
| :--- | :--- | :--- |
| `cases` | `case_id` | `title`, `file_path UNIQUE`, `content_hash` (BLAKE3), `track`, `tags_json`, `status`, `summary` |
| `nodes` | `(id, branch_id)` | `case_id`, `sources_json`, `kind`, `class`, `maturity` (`draft`/`working`/`settled`), `rank`, `mesh_shape`, `event_time`, `recorded_at`, `invalidated_at`, `revalidated_at`, `status` (`active`/`falsified`/`stale`), `is_folded`, `content`, `section_heading`, `line_number`, `layout_x/y/z` |
| `edges` | `(source_id, target_id, relation, branch_id)` | `polarity` (`positive`/`negative`), `relation` (`CAUSES`/`SUPPORTS`/`DEPENDS_ON`/`LINKS`/`FALSIFIES`/`SUPERSEDES`) |
| `node_entities` | `(node_id, branch_id, entity_name)` | `case_id`, `event_time` (indexed by entity + branch + time) |
| `nodes_fts` | Virtual `fts5` | `trigram` index over `case_id`, `kind`, `class`, `entities`, `tags`, `case_title`, `case_summary`, `content` (CJK / substring / identifier recall) |
| `nodes_fts_words` | Virtual `fts5` | `porter unicode61` index over the same columns for English stemming & BM25 ranking (upgraded in place alongside `nodes_fts` without dropping `mutation_log`) |
| `principles` | `id` | `principles_set`, `file_path`, `content_hash`, `kind`, `class` (`principle`), `title`, `tags_json`, `derived_from_json`, `content`, `line_number` |
| `principle_docs` | `file_path` | `principles_set`, `content_hash` (tracks empty principle files so `sync_all` stays a no-op, [PIT-38](../lessons/pitfalls.md)) |
| `branches` | `branch_id` | `parent_branch_id`, `case_id`, `pivot_node_id`, `title`, `hypothesis` (`main` or `what-if/<slug>`) |
| `mutation_log` | `mutation_id` | `case_id`, `file_path`, `source_channel`, `summary`, `previous_markdown`, `files_snapshot_json`, `after_hash`, `what_if_snapshot_json`, `undone` |

## 3. Sync, Watcher & Byte-Exact Undo Protocol

1. **Atomic lossless writes (`Vault::upsert` / `Vault::invalidate` / `Vault::revalidate`)**: Snapshot original `.md` into `mutation_log`, weave AST updates losslessly (preserving frontmatter order, inline tokens, and prose), and sync SQLite + 3D layout coordinates in one `<5ms` transaction. Rewriting an existing node without its edges is refused unless `allow_replace_edges` is set ([PIT-34](../lessons/pitfalls.md)).
2. **External edits (`VaultWatcher`)**: Watches the active project folder (re-aimed on project switch) with debounced batching and full rescan on OS queue overflow. `Vault::sync_all` compares BLAKE3 content hashes so self-writes are no-ops, re-indexes changed files, replays `what-if/*.md` over `main`, and forgets deleted documents. `sync_all` also runs on project switch, before MCP tool calls, on CLI startup, and when `graph.sqlite` is absent.
3. **Byte-exact undo (`Vault::undo`)**: Restores `files_snapshot_json` (multi-file atomic snapshot) or `previous_markdown` byte-for-byte and re-syncs SQLite—removing newly created files whose prior snapshot was `null` and cleanly restoring promoted/discarded `what-if/*.md` files.

## 4. Bi-Temporal Queries & Non-Destructive `stale` Cascade

1. **Historical `as_of_time` predicate (`:scrubber_time`)**:
   - Visibility: `recorded_at <= :scrubber_time AND (event_time IS NULL OR event_time <= :scrubber_time)`.
   - Effective status: `falsified` iff `invalidated_at IS NOT NULL AND invalidated_at <= :scrubber_time`, else `active`.
   - Keystave writes stamp `recorded_at` via `keystave_core::resolve_recorded_at` ([`schemas-and-modes.md` §1.1](../standards/schemas-and-modes.md#11-casesmd-syntax)), keeping backfilled nodes (`recorded_at > event_time`) hidden before the day the vault learned them ([PIT-36](../lessons/pitfalls.md)).
2. **Downstream `stale` cascade & `revalidated` firewall**:
   - Traverses positive edges downstream from `:target_id` with cycle detection (`source_id -> target_id` for `CAUSES`/`SUPPORTS`; `target_id -> source_id` for `DEPENDS_ON`).
   - Marks `:target_id` `falsified` (`invalidated_at` defaulting to `keystave_core::local_today()`, [PIT-35](../lessons/pitfalls.md)), marks visited positive dependents `stale`, and clears prior `revalidated_at` on newly impacted nodes.
   - During sync/rebuild, reverting or deleting a `falsified` root clears downstream `stale` status (including across cases), while any active node carrying `revalidated_at` halts further downstream `stale` propagation.
