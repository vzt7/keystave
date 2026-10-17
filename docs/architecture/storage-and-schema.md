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

## 2. Case Markdown AST Grammar (`cases/*.md`)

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

# W 合伙立项与止损复盘

## 2026-06 早期接洽与信号
- [fact] #f-101 @2026-06-17 @W女士 对方口头承诺共同出资并约定线上关键节点
  - @source: sources/2026-06-17-w-meeting.md#L6-L10 "6月17日晚间语音通话随记"
- [idea] #n-301 @2026-06-20 @W女士 (folded, falsified @2026-06-26) 她平时沟通很热情，应该会按时推进
- [fact] #f-102 @2026-06-26 @W女士 关键节点失约，且事后 9 天内零主动解释或补偿动作
- [note] #i-201 @2026-06-26 @W女士 合作优先级极低，属于典型的低成本社交承诺
  - <- causes: #f-101, #f-102
  - ! falsifies: #n-301

## 2026-07 决策与经验沉淀
- [decision] #d-401 @2026-06-27 @W女士 拒绝 10% 占股提议，立即终止合作谈判止损
  - <- causes: #i-201
  - -> links: #prin-001
```

### Syntax Rules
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

---

## 3. Principles Grammar (`principles/*.md`)

```markdown
---
principles_set: "core-principles"
mode: "decision_os"
---

# 核心经验与决策原则库

## [principle] #prin-001 主权与书面协议先行
- tags: ["partnership", "equity", "contract"]
- derived_from: ["2025-w-partnership"]
- content: 在未签署具备法律效力的书面合伙、权属或保密协议前，不提前交付核心代码或商业资源。
```

---

## 4. SQLite Schema DDL (`.keystone/graph.sqlite`)

Pragmas: `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout = 5000`.

```sql
CREATE TABLE IF NOT EXISTS cases (
    case_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    file_path TEXT NOT NULL UNIQUE,
    content_hash TEXT NOT NULL,
    mode TEXT NOT NULL,
    track TEXT NOT NULL DEFAULT 'main',
    tags_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'active',
    summary TEXT DEFAULT '',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS nodes (
    id TEXT NOT NULL,
    branch_id TEXT NOT NULL DEFAULT 'main',
    case_id TEXT NOT NULL,
    layer INTEGER NOT NULL CHECK (layer BETWEEN 1 AND 5),
    node_type TEXT NOT NULL,
    event_time DATETIME,
    recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    invalidated_at DATETIME,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'falsified', 'stale')),
    is_folded INTEGER NOT NULL DEFAULT 0,
    content TEXT NOT NULL,
    section_heading TEXT,
    line_number INTEGER,
    layout_x REAL NOT NULL DEFAULT 0.0,
    layout_y REAL NOT NULL DEFAULT 0.0,
    layout_z REAL NOT NULL DEFAULT 0.0,
    PRIMARY KEY (id, branch_id)
);

CREATE INDEX IF NOT EXISTS idx_nodes_case_branch ON nodes(case_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_nodes_bitemporal ON nodes(branch_id, event_time, recorded_at, invalidated_at);
CREATE INDEX IF NOT EXISTS idx_nodes_status ON nodes(branch_id, status);

CREATE TABLE IF NOT EXISTS edges (
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    branch_id TEXT NOT NULL DEFAULT 'main',
    polarity TEXT NOT NULL DEFAULT 'positive' CHECK (polarity IN ('positive', 'negative')),
    relation TEXT NOT NULL CHECK (relation IN ('CAUSES', 'SUPPORTS', 'DEPENDS_ON', 'LINKS', 'FALSIFIES', 'SUPERSEDES')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (source_id, target_id, relation, branch_id)
);

CREATE INDEX IF NOT EXISTS idx_edges_source ON edges(source_id, branch_id, polarity, relation);
CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_id, branch_id, polarity, relation);

CREATE TABLE IF NOT EXISTS node_entities (
    node_id TEXT NOT NULL,
    branch_id TEXT NOT NULL DEFAULT 'main',
    entity_name TEXT NOT NULL,
    case_id TEXT NOT NULL,
    event_time DATETIME,
    PRIMARY KEY (node_id, branch_id, entity_name)
);

CREATE INDEX IF NOT EXISTS idx_entities_lookup ON node_entities(entity_name, branch_id, event_time);

CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
    node_id UNINDEXED,
    branch_id UNINDEXED,
    case_id,
    node_type,
    entities,
    tags,
    content,
    tokenize = 'trigram'
);

CREATE TABLE IF NOT EXISTS branches (
    branch_id TEXT PRIMARY KEY,
    parent_branch_id TEXT NOT NULL DEFAULT 'main',
    pivot_node_id TEXT,
    title TEXT NOT NULL,
    hypothesis TEXT DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS node_sources (
    node_id TEXT NOT NULL,
    branch_id TEXT NOT NULL DEFAULT 'main',
    case_id TEXT NOT NULL,
    source_path TEXT NOT NULL,
    label TEXT DEFAULT '',
    PRIMARY KEY (node_id, branch_id, source_path)
);

CREATE TABLE IF NOT EXISTS mutation_log (
    mutation_id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL,
    file_path TEXT NOT NULL,
    source_channel TEXT NOT NULL,
    summary TEXT NOT NULL,
    previous_markdown TEXT NOT NULL,
    after_hash TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

---

## 5. Sync & Undo Protocol

1. **Write (`keystone_upsert` / `keystone_invalidate`)**: Save original `.md` to `mutation_log.previous_markdown`, weave AST into `.md` atomically, and update SQLite tables + 3D layout coordinates in a single `<5ms` transaction.
2. **File Watcher**: Compute `BLAKE3` hash on external `.md` save and incrementally sync SQLite in `<5ms`.
3. **Undo**: Restore latest `undone = 0` `previous_markdown` from `mutation_log` and re-sync SQLite.
