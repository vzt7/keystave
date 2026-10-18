# Storage & Schema Specification

## 1. Multi-Project Vault Layout

Each project occupies an isolated `<project_id>/` directory:

```text
<workspace-root>/<project_id>/
├── .gitignore                   # Ignores .keystone/graph.sqlite*
├── .keystone/
│   ├── config.toml              # BYOK routing (`api_key_env`), default mode, theme, viewport
│   ├── graph.sqlite             # Derived bi-temporal graph & FTS5 index (rebuildable via `ks rebuild`)
│   ├── modes/*.yml              # `decision_os.yml`, `narrative_engine.yml`, `adr_architect.yml`
│   └── themes/*.yml             # `tva_timeline.yml`, `blueprint_cad.yml`, `outer_wilds_stars.yml`
├── sources/*.md                 # Tier 1: Free-form notes/transcripts (excluded from canvas, cited via @source)
├── cases/*.md                   # Tier 2: Structured bi-temporal causal cases (rendered on canvas)
└── principles/*.md              # Tier 3: Cross-case principles, lore, or guidelines
```

- **Path contract**: UI displays `<active_project_id>/<rel_path>`; backend IPC (`rel_path`) accepts paths relative to the active project root (`cases/<slug>.md`, `sources/<slug>.md`, `principles/<slug>.md`).

---

## 2. Case & Principle Markdown AST Grammar

### 2.1 `cases/*.md` Syntax
```markdown
---
case_id: "2025-w-partnership"
title: "W 合伙立项与止损复盘"
mode: "decision_os"
track: "Track-A-Venture"
tags: ["partnership", "equity", "contract"]
status: "closed"
summary: "口头承诺阶段先行投入精力，对方关键节点失约后及时拒绝10%占股提议并止损退出"
---

## 2026-06 早期接洽与信号
- [fact] #f-101 @2026-06-17 @W女士 对方口头承诺共同出资并约定线上关键节点
  - @source: sources/2026-06-17-w-meeting.md#L6-L10 "6月17日晚间语音通话随记"
- [idea] #n-301 @2026-06-20 @W女士 (folded, falsified @2026-06-26) 她平时沟通很热情，应该会按时推进
- [note] #i-201 @2026-06-26 @W女士 合作优先级极低，属于典型的低成本社交承诺
  - <- causes: #f-101
  - ! falsifies: #n-301
```

1. **Node line**: `- [<node_type>] #<node_id> [@<event_time>] [@<entity_name>...] [(<modifier>...)] <content>`
   - `[<node_type>]`: Case-insensitive type (`fact`, `note`, `idea`, `decision`, `outcome`, `canon`, `scene`, etc.), serialized lowercase, mapped to `Layer 1..5`.
   - `#<node_id>`: Node ID (`#f-101` or `#case_id/node_id`).
   - `@<event_time>`: Token starting with a digit (ISO-8601 date/timestamp).
   - `@<entity_name>`: Token starting with a non-digit.
   - `(<modifier>, ...)`: Optional modifiers: `folded`, `recorded @YYYY-MM-DD`, `falsified @YYYY-MM-DD`, `stale`.
2. **2-space indented sub-items**:
   - Positive edges: `- <- causes: #id1, #id2`, `- <- supports: #id1`, `- <- depends_on: #id1`, `- -> links: #prin-001`
   - Negative edges: `- ! falsifies: #target1`, `- ! supersedes: #old1`
   - Source citation: `- @source: sources/<file>.md[#L<start>-L<end>] ["<label>"]`

### 2.2 `principles/*.md` Syntax
- Heading `## [principle] #<prin_id> <title>` followed by bullet keys `- tags: [...]`, `- derived_from: [...]`, `- content: <text>`.

---

## 3. SQLite Schema Contract (`.keystone/graph.sqlite`)

Authoritative DDL implementation: [`crates/keystone-core/src/graph.rs`](../../crates/keystone-core/src/graph.rs).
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

1. **Write (`keystone_upsert` / `keystone_invalidate`)**: Save original `.md` to `mutation_log.previous_markdown`, weave AST into `.md` atomically, and update SQLite tables + 3D layout coordinates in a single `<5ms` transaction.
2. **File Watcher**: Compute `BLAKE3` hash on external `.md` save and incrementally sync SQLite in `<5ms`.
3. **Undo**: Restore latest `undone = 0` `previous_markdown` from `mutation_log` and re-sync SQLite.
