# Storage & Schema Specification

## 1. Multi-Project Vault Layout

Each project occupies an isolated `<project_id>/` directory:

```text
<workspace-root>/<project_id>/
├── .gitignore                   # Ignores .keystave/graph.sqlite*, .keystave/config.toml and .keystave/agent-sessions/
├── .keystave/
│   ├── config.toml              # Optional BYOK fallback (`enabled`, `provider`, `model`, `models[]`, `base_url`, `api_key`), `[mcp] http_token` (desktop MCP-over-HTTP bearer token), default mode, theme (`[vault] default_theme`, written by `set_visual_theme` in the primary root), viewport, `[agent] permission` (how far the built-in assistant may act without asking) and `[mcp] permission` (what external agents may write over MCP; both primary root only)
│   ├── graph.sqlite             # Derived bi-temporal graph & FTS5 index (rebuildable via `ks rebuild`)
│   ├── agent-sessions/          # Built-in assistant transcripts, `<percent-encoded branch id>.jsonl` (`main.jsonl`, `what-if%2F<slug>.jsonl`); carries its own `.gitignore` (`*`)
│   ├── modes/*.yml              # `decision_os.yml`, `narrative_engine.yml`, `adr_architect.yml`
│   └── themes/*.yml             # Canvas themes, schema 1 (`docs/modules/canvas-themes.md` §4); read from the primary root only, created empty by `Vault::init`
├── sources/*.md                 # Tier 1: Free-form notes/transcripts (excluded from canvas, cited via @source)
├── cases/*.md                   # Tier 2: Structured bi-temporal causal cases (rendered on canvas)
└── principles/*.md              # Tier 3: Cross-case principles, lore, or guidelines
```

- **Assistant transcripts** (`apps/desktop/src-tauri/src/agent_sessions.rs`) are local app state, not vault knowledge: one pi transcript message per JSONL line, saved after every turn by `agent_session_save` (atomic temp-file rename, at most 8 MB; the webview keeps the last ~400 messages, without system messages or tool `details`) and read once per branch and run by `agent_session_load`. They never feed `graph.sqlite`, `ks rebuild` ignores them, and deleting the folder only forgets conversations. The folder's own `.gitignore` keeps them out of git even in vaults whose root `.gitignore` predates it.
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
   - `(<modifier>, ...)`: Optional modifiers: `folded`, `recorded @YYYY-MM-DD`, `falsified @YYYY-MM-DD`, `stale`.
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
| `nodes` | `(id, branch_id)` | `case_id`, `layer (1..5)`, `node_type`, `event_time`, `recorded_at`, `invalidated_at`, `status IN ('active','falsified','stale')`, `is_folded`, `content`, `section_heading`, `line_number`, `layout_x/y/z` |
| `edges` | `(source_id, target_id, relation, branch_id)` | `polarity IN ('positive','negative')`, `relation IN ('CAUSES','SUPPORTS','DEPENDS_ON','LINKS','FALSIFIES','SUPERSEDES')` |
| `node_entities` | `(node_id, branch_id, entity_name)` | `case_id`, `event_time` (indexed by `(entity_name, branch_id, event_time)`) |
| `node_sources` | `(node_id, branch_id, source_path)` | `case_id`, `source_path` (`sources/<file>.md#L<start>-L<end>`), `label` |
| `nodes_fts` | Virtual `fts5` | `tokenize = 'trigram'` over `case_id`, `node_type`, `entities`, `tags`, `content` (`node_id`, `branch_id` unindexed) |
| `branches` | `branch_id` | `parent_branch_id`, `pivot_node_id`, `title`, `hypothesis` (`main` or `what-if/<slug>`) |
| `mutation_log` | `mutation_id` | `case_id`, `file_path`, `source_channel`, `summary`, `previous_markdown` (full snapshot), `after_hash`, `undone` |

---

## 4. Sync & Undo Protocol

1. **Write (`keystave_upsert` / `keystave_invalidate`)**: Save original `.md` to `mutation_log.previous_markdown`, weave AST into `.md` atomically, and update SQLite tables + 3D layout coordinates in a single `<5ms` transaction.
2. **File Watcher**: Compute `BLAKE3` hash on external `.md` save and incrementally sync SQLite in `<5ms`.
3. **Undo**: Restore latest `undone = 0` `previous_markdown` from `mutation_log` and re-sync SQLite.
