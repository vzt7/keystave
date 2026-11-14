# Storage & Schema Specification

- **Owns**: `crates/keystave-core/` (storage, AST, SQLite graph & FTS5, watcher), [`scripts/seed-mock-data.py`](../../scripts/seed-mock-data.py), [`tests/datasets/`](../../tests/datasets/README.md)
- **Tests**: [`m1_acceptance.rs`](../../crates/keystave-core/tests/m1_acceptance.rs), [`m2_acceptance.rs`](../../crates/keystave-core/tests/m2_acceptance.rs), [`datasets_corpus.rs`](../../crates/keystave-core/tests/datasets_corpus.rs)

## 1. Multi-Project Vault Layout

Each project occupies an isolated directory. The workspace's **primary root** (the folder `keystave init` / `--vault` points at) is the first project, with id `proj-2025-venture` (`default` is accepted as an alias; `resolve_vault_project_id`, `resolve_project_vault_root` in [`mcp.rs`](../../crates/keystave-core/src/mcp.rs)). Every other project lives under the primary root at `.keystave/projects/<project_id>/` with the same layout:

```text
<primary_root>/                  # Project `proj-2025-venture`; every project directory has this layout
├── .gitignore                   # Ignores .keystave/graph.sqlite*, .keystave/config.toml and .keystave/agent-sessions/
├── .keystave/
│   ├── projects/<project_id>/   # Primary root only: the other projects (own .keystave/, sources/, cases/, principles/)
│   ├── tray-config.json         # Primary root only: `mcp_project_scope`, `active_project_id`, tray display settings
│   ├── project.json             # Project name, mode and description (`write_project_meta_json`)
│   ├── config.toml              # Optional BYOK fallback (`enabled`, `provider`, `model`, `models[]`, `base_url`, `api_key`), `[mcp] http_token` (desktop MCP-over-HTTP bearer token), default mode, theme (`[vault] default_theme`, written by `set_visual_theme` in the primary root), viewport, `[agent] permission` (how far the built-in assistant may act without asking) and `[mcp] permission` (what external agents may write over MCP; both primary root only)
│   ├── graph.sqlite             # Derived bi-temporal graph & FTS5 index (rebuildable via `keystave rebuild`)
│   ├── agent-sessions/          # Built-in assistant conversations, `<percent-encoded branch id>/<conversation id>.jsonl` (`main/default.jsonl`, `what-if%2F<slug>/c-….jsonl`); carries its own `.gitignore` (`*`)
│   ├── modes/*.yml              # Written by `Vault::init`: the built-in domain modes (docs/modules/domain-modes.md)
│   └── themes/*.yml             # Canvas themes, schema 1 (`docs/modules/canvas-themes.md` §4); read from the primary root only, created empty by `Vault::init`
├── sources/*.md                 # Tier 1: Free-form notes/transcripts (excluded from canvas, cited via @source)
├── cases/*.md                   # Tier 2: Structured bi-temporal causal cases (rendered on canvas)
└── principles/*.md              # Tier 3: Cross-case principles, lore, or guidelines
```

- **Starter content**: `Vault::init` writes the mode files, `config.toml`, an empty `principles/core-principles.md` and, in a vault without cases, one tutorial case `cases/getting-started.md` dated the day of the init (a premise that new evidence `! falsifies`, and the decision that `<- depends_on:` it and goes `stale`). `Vault::init_bare` writes everything but the tutorial (`create_project` adds its own `cases/01-kickoff.md`). Nothing else is seeded.
- **Assistant conversations** (`apps/desktop/src-tauri/src/agent_sessions.rs`) are local app state, not vault knowledge: they never feed `graph.sqlite`, `keystave rebuild` ignores them, and deleting the folder only forgets conversations. The folder's own `.gitignore` keeps them out of git even in vaults whose root `.gitignore` predates it.
  - Each branch of a project holds any number of conversations, one JSONL file each: an optional first meta line `{"conversation":{"title":"…"}}` (no `role`, so never read as a message), then one pi transcript message per line. Conversation ids are `[A-Za-z0-9_-]{1,64}` tokens (`default`, `c-<base36 time>-<random>`).
  - `agent_session_save` writes a conversation after every turn (atomic temp-file rename, at most 8 MB; the webview keeps the last ~400 messages, without system messages or tool `details`); `agent_session_load` reads one, `agent_session_list` lists them (stored title, else the first question; newest write first), `agent_session_delete` removes one.
  - A transcript from before conversations existed (`<branch>.jsonl`) moves into its branch folder as `default.jsonl` the first time the branch is touched.
- **Path contract**: UI displays `<active_project_id>/<rel_path>`; backend IPC (`rel_path`) accepts paths relative to the active project root (`cases/<slug>.md`, `sources/<slug>.md`, `principles/<slug>.md`).

---

## 2. Case & Principle Markdown AST Grammar

### 2.1 `cases/*.md` Syntax
```markdown
---
case_id: "2026-q2-search-migration"
title: "Q2 Search Index Migration Review"
mode: "decision_os"
track: "Core-Platform"
tags: ["search", "latency", "sqlite"]
status: "active"
summary: "Switched local recall index to SQLite FTS5 trigram after benchmark falsified the external vector daemon hypothesis"
---

## 2026-04 Benchmark & Root Cause
- [fact] #f-101 @2026-04-10 @SearchService Cold-start latency reached 420ms on 1,000-node vaults
  - @source: sources/2026-04-10-bench-notes.md#L4-L12 "Q2 benchmark log"
- [idea] #n-301 @2026-04-11 @SearchService (folded, falsified @2026-04-14) External vector daemon is required for sub-10ms CJK recall
- [note] #i-201 @2026-04-14 @SearchService SQLite FTS5 trigram achieves 1.8ms p99 recall without IPC overhead
  - <- causes: #f-101
  - ! falsifies: #n-301
- [decision] #d-401 @2026-04-15 @SearchService Adopt embedded SQLite WAL + FTS5 trigram as the default index
  - <- causes: #i-201
  - -> links: #prin-001
```

1. **Node line**: `- [<node_type>] #<node_id> [@<event_time>] [@<entity_name>...] [(<modifier>...)] <content>`
   - `[<node_type>]`: Case-insensitive type (`fact`, `note`, `idea`, `decision`, `outcome`, `canon`, `scene`, etc.), serialized lowercase, mapped to `Layer 1..5`.
   - `#<node_id>`: Node ID (`#f-101` or `#case_id/node_id`).
   - `@<event_time>`: Token starting with a digit (ISO-8601 date/timestamp). When omitted on the node line, `AstNode::effective_event_time()` inherits a normalized ISO date (`YYYY-MM-DD` or `YYYY-MM`, extracted via `extract_date_from_section_heading` from `YYYY-MM-DD`, `YYYY/MM/DD`, `YYYY.MM.DD`, `YYYY-MM`, or `YYYY年M月(D日)?`) from the enclosing `## <heading>` section when indexing into SQLite (`nodes.event_time`, `node_entities.event_time`, and `recorded_at` fallback), without injecting `@date` tokens into the raw Markdown line (preserving 100% byte-exact round-trip). Priority: `explicit inline @date` > `enclosing ## YYYY-MM[-DD] section heading` > `None (Undated)`.
   - `@<entity_name>`: Token starting with a non-digit.
   - `(<modifier>, ...)`: Optional modifiers: `folded`, `recorded @YYYY-MM-DD`, `falsified @YYYY-MM-DD`, `revalidated @YYYY-MM-DD`, `stale`.
     - `recorded @…` is the node's transaction time (`nodes.recorded_at`): the day the vault learned it, as opposed to `@<event_time>`, the day it happened. Every write through Keystave sets it (`keystave_core::resolve_recorded_at`): a caller's non-blank `recorded_at` wins (backfilling notes that were known earlier); otherwise a **new** node is recorded today (`local_today()`) and a **rewritten** node keeps the date it was first recorded. This covers `Vault::upsert` (MCP, built-in assistant, Cmd+K, source extraction, promote), what-if steps and a new branch's seed steps. The modifier is written only when it differs from `@<event_time>`, so a node captured on the day it happened carries none.
     - Without the modifier (hand-written nodes, and nodes written before transaction times were stamped), indexing uses the effective event time, then `1970-01-01T00:00:00Z` (`sync_case_doc` in [`graph.rs`](../../crates/keystave-core/src/graph.rs)). Rewriting such a node through Keystave keeps that fallback instead of stamping today, and a hand edit in the editor never adds the modifier (lossless round-trip).
     - `falsified @…` is `nodes.invalidated_at`. `keystave_invalidate` without `invalidated_at` writes today's local date (`keystave_core::local_today()`), as do the other writes that name no date (Cmd+K capture, source extraction, what-if step, a new branch's seed steps, a new case's or project's starter nodes).
     - `revalidated @…` is `nodes.revalidated_at`: written when a `stale` node is confirmed still valid (`Vault::revalidate` / `revalidate_stale_node`), keeping `status = 'active'` and stopping the upstream `stale` cascade from propagating through the revalidated node across `sync_case_doc` and `keystave rebuild`.
2. **2-space indented sub-items**:
   - Positive edges: `- <- causes: #id1, #id2`, `- <- supports: #id1`, `- <- depends_on: #id1`, `- -> links: #prin-001`
   - Negative edges: `- ! falsifies: #target1`, `- ! supersedes: #old1`
   - Source citation: `- @source: sources/<file>.md[#L<start>-L<end>] ["<label>"]`

### 2.2 `principles/*.md` Syntax
- Heading `## [principle] #<prin_id> <title>` followed by bullet keys `- tags: [...]`, `- derived_from: [...]`, `- content: <text>`.

---

## 3. SQLite Schema Contract (`.keystave/graph.sqlite`)

Authoritative DDL implementation: [`crates/keystave-core/src/graph.rs`](../../crates/keystave-core/src/graph.rs).
Connection pragmas: `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout = 5000`.

| Table | Primary Key | Key Columns & Constraints |
| :--- | :--- | :--- |
| `cases` | `case_id` | `title`, `file_path UNIQUE`, `content_hash` (BLAKE3), `mode`, `track`, `tags_json`, `status`, `summary` |
| `nodes` | `(id, branch_id)` | `case_id`, `sources_json` (the node's `@source` citations), `layer (1..5)`, `node_type`, `event_time`, `recorded_at`, `invalidated_at`, `revalidated_at`, `status IN ('active','falsified','stale')`, `is_folded`, `content`, `section_heading`, `line_number`, `layout_x/y/z` |
| `edges` | `(source_id, target_id, relation, branch_id)` | `polarity IN ('positive','negative')`, `relation IN ('CAUSES','SUPPORTS','DEPENDS_ON','LINKS','FALSIFIES','SUPERSEDES')` |
| `node_entities` | `(node_id, branch_id, entity_name)` | `case_id`, `event_time` (indexed by `(entity_name, branch_id, event_time)`) |
| `nodes_fts` | Virtual `fts5` | `tokenize = 'trigram'` over `case_id`, `node_type`, `entities`, `tags`, `content` (`node_id`, `branch_id` unindexed) |
| `principles` | `id` | `principles_set`, `file_path`, `content_hash`, `mode`, `node_type`, `title`, `tags_json`, ... (one row per principle) |
| `principle_docs` | `file_path` | `principles_set`, `content_hash`: one row per principles file, so a file without principles still records its hash for `sync_all` |
| `branches` | `branch_id` | `parent_branch_id`, `pivot_node_id`, `title`, `hypothesis` (`main` or `what-if/<slug>`) |
| `mutation_log` | `mutation_id` | `case_id`, `file_path`, `source_channel`, `summary`, `previous_markdown` (full snapshot), `after_hash`, `what_if_snapshot_json` (the `what-if/*` branch a promote or discard removed, so undo restores it in SQLite), `undone` |

---

## 4. Sync & Undo Protocol

1. **Write (`keystave_upsert` / `keystave_invalidate`)**: Save original `.md` to `mutation_log.previous_markdown`, weave AST into `.md` atomically, and update SQLite tables + 3D layout coordinates in a single `<5ms` transaction.
2. **External edits**: the desktop host runs `keystave_core::VaultWatcher` on the primary root (recursive, so every project under `.keystave/projects/` too; started by `TauriHostBridge::watch_vault` in `desktop_shell::run`). It reports `.md` files directly inside `cases/`, `principles/` or `sources/` (`is_vault_document`) that were created, changed, closed after write or removed, ignoring non-document events during debounce (window `VaultWatcher::DEBOUNCE` = 200 ms, capped at `VaultWatcher::MAX_DEBOUNCE` = 800 ms; rescans document folders if the OS queue overflows).
   - `WorkbenchController::sync_external_changes` re-indexes only when a batch touches the active project's `cases/` or `principles/`. `Vault::sync_all` compares each file's `BLAKE3` hash with the index (cases in `cases.content_hash`, principles files in `principle_docs`, so a file without principles still records its hash), re-indexes changed files and forgets documents whose file is gone (`GraphDb::forget_document`, main branch only; what-if steps stay).
   - The controller then recomputes the scene and moves off an open document that was deleted; the HUD's 2 s snapshot poll shows the result, and the editor reloads the open document when it changed on disk (the poll pauses while you type). Writes Keystave makes itself come back as hash-equal no-ops.
   - Other projects sync when switched to; `sync_all` also runs before every MCP tool call, when `keystave mcp` or `keystave status` starts, and when a vault opens without `graph.sqlite`.
3. **Undo**: Restore latest `undone = 0` `previous_markdown` from `mutation_log` and re-sync SQLite; a promote or discard also restores its `what-if/*` branch from `what_if_snapshot_json`.

---

## 5. Bi-Temporal Queries & `stale` Cascade

1. **Historical `as_of_time` predicate (`:scrubber_time`)**:
   - Filter: `recorded_at <= :scrubber_time AND (event_time IS NULL OR event_time <= :scrubber_time)`.
   - Effective status: `CASE WHEN invalidated_at IS NOT NULL AND invalidated_at <= :scrubber_time THEN 'falsified' ELSE 'active' END` (a node invalidated *after* `:scrubber_time` remains `'active'` at `:scrubber_time`).
   - `recorded_at` is the `(recorded @…)` modifier when present, else the node's effective event time, else `1970-01-01T00:00:00Z` (§2.1). Writes through Keystave record a new node today, so a snapshot before that day does not show it even when its `event_time` is earlier: the scrubber shows what the vault knew then, not only what had happened by then. `invalidated_at` defaults to the day of the invalidation.
2. **Recursive downstream `stale` cascade**:
   - Starting from `:target_id`, traverse positive edges (`polarity = 'positive'`) up to depth `32` with cycle detection:
     - Follow `e.source_id -> e.target_id` when `e.relation IN ('CAUSES', 'SUPPORTS')`.
     - Follow `e.target_id -> e.source_id` when `e.relation = 'DEPENDS_ON'`.
   - Set `status = 'falsified'` and `invalidated_at = :invalidated_at` on `:target_id`; set `status = 'stale'` on all other visited nodes.
   - A new invalidation (`keystave_invalidate`, `invalidate_node`) clears `revalidated_at` on every node it marks, so a fresh falsification asks for review again. Recomputing statuses on sync (`sync_case_doc`, `forget_document`, `keystave rebuild`, what-if branches) resets previously downstream `stale` nodes (including across other case files) when a `falsified` root is reverted or deleted, and stops at any revalidated node (`status = 'active' AND revalidated_at IS NOT NULL`) so neither it nor the nodes reached only through it go `stale` (`find_unrevalidated_downstream_nodes` in [`graph.rs`](../../crates/keystave-core/src/graph.rs)).
