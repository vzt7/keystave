# 双层本地存储与双时态 AST 双向同步规范 (Storage & Bi-Temporal AST Spec)

Keystone 融合了 **Basic Memory 的本地 Markdown/SQLite 双层底座**、**Graphiti (Zep) 的双时态非破坏性证伪模型**、**Discourse Graph 的强极性有向边** 以及 **Aeon Timeline 的实体轨迹标注（`@entity`）**，在保证 **100% 人类可读与 Git 友好** 的同时，提供毫秒级双时态图检索与三维空间坐标缓存。

---

## 1. 多项目隔离 Vault 磁盘目录结构

每个 Keystone 项目（Project）拥有完全独立的本地工作区文件夹（`<project_id>/`），互不混用路径，每个项目目录可直接作为独立 Git 仓库管理：

```text
<workspace-root>/<project_id>/   # 如 proj-2025-venture/ 或 proj-chronos-novel/
├── .gitignore                   # 默认忽略 .keystone/graph.sqlite* 及本地临时锁文件
├── .keystone/
│   ├── config.toml              # BYOK 模型配置、默认激活 Mode、默认视觉主题与视角 (2D/2.5D/3D)
│   ├── graph.sqlite             # 实时派生的双时态图与 FTS5 索引库（可随时由 ks rebuild 100% 重建）
│   ├── modes/                   # 内置与自定义领域 Mode Schema 定义
│   │   ├── decision_os.yml
│   │   ├── narrative_engine.yml
│   │   └── adr_architect.yml
│   └── themes/                  # 内置与自定义 wgpu 视觉主题配置
│       ├── tva_timeline.yml
│       ├── blueprint_cad.yml
│       └── outer_wilds_stars.yml
├── sources/                     # [第 1 层: 随写与来源] 长期自由随写、会议纪要与 Agent 讨论落档（不污染画布，供卷宗节点引用）
│   └── 2026-06-17-w-meeting.md
├── cases/                       # [第 2 层: 结构化卷宗] 提炼后的双时态因果节点与正负极性边（驱动 2D/2.5D/3D 空间画布）
│   ├── 2025-w-partnership.md
│   └── 2026-project-alpha.md
└── principles/                  # [第 3 层: 经验与原则] 跨案卷沉淀的原则库 / 世界观设定集 / 架构规范（召回时自动关联）
    └── core-principles.md
```

---

## 2. 案卷级 Markdown 语法规范 (`cases/*.md`)

用户无需手写任何标签——**全部由 Agent 在对话后通过 `keystone_upsert` / `keystone_invalidate` 自动归类直接写入（或从 `sources/*.md` 随写中一键提炼）**，但用户用任何编辑器打开都一目了然。

### 2.1 标准案卷示例 (`cases/2025-w-partnership.md`)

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
  - @source: sources/2026-06-17-w-meeting.md#L13-L16 "6月26日线上原型对齐复盘补记"
- [note] #i-201 @2026-06-26 @W女士 合作优先级极低，属于典型的低成本社交承诺
  - <- causes: #f-101, #f-102
  - ! falsifies: #n-301

## 2026-07 决策与经验沉淀
- [decision] #d-401 @2026-06-27 @W女士 拒绝 10% 占股提议，立即终止合作谈判止损
  - <- causes: #i-201
  - -> links: #prin-001, #prin-002
```

### 2.2 双时态、实体、来源溯源与正负极性边语法定义

1. **节点声明行（Top-level Semantic List Item）**：
   ```text
   - [<node_type>] #<node_id> [@<event_time>] [@<entity_name>...] [(<modifier>...)] <content>
   ```
   - `[<node_type>]`：大小写不敏感的节点分类标签（序列化时统一小写，如 `[fact]`、`[note]`、`[idea]`、`[decision]`、`[outcome]`、`[canon]`、`[scene]`），由 Mode Schema 映射到 `Layer 1 ~ 5`。
   - `#<node_id>`：节点唯一 ID（如 `#f-101`；跨案卷引用支持 `#case_id/node_id`）。
   - `@<event_time>`（可选）：以数字开头的 ISO-8601 日期或时间戳（如 `@2026-06-17` 或 `@2026-06-17T14:30`），代表 **物理/叙事发生时间（Valid Time）**。
   - `@<entity_name>`（可选，可多个）：以非数字开头的参与人物/组织/系统组件标签（如 `@老张`、`@W女士`、`@主角林恩`、`@AuthService`），代表 **Aeon 实体轨迹锚点**。
   - `(<modifier>, ...)`（可选）：双时态与视觉状态修饰符：
     - `folded`：在画布与默认召回中折叠隐藏（常用于 `Layer 3 Idea/Draft` 草稿）。
     - `recorded @YYYY-MM-DD`：显式记录认知录入时间（若省略则默认取 `event_time` 或文件首次写入时间）。
     - `falsified @YYYY-MM-DD`：**非破坏性证伪标记**，记录该假说/草稿在哪一天被新证据击碎（保留原节点不删除，供 3D 认知时间回溯使用）。
     - `stale`：标识该节点的上游依据已被证伪，当前节点处于“待复核”状态。

2. **内联强极性有向边与来源溯源声明（Indented Sub-list Item，2 空格缩进）**：
   彻底摒弃无意义的 `[[双链]]`，强制区分 **正向极性（Positive Polarity）**、**反向极性（Negative Polarity）** 与 **原始来源溯源（`@source` Provenance）**：
   - **🟢 正向构建边（Positive Edges）**：
     - `- <- causes: #src1, #src2` $\implies$ `src1 --[CAUSES (+)]-> current_id`（`src` 是原因，当前节点是结果）。
     - `- <- supports: #src1` $\implies$ `src1 --[SUPPORTS (+)]-> current_id`（`src` 为当前判断提供正向证据支撑）。
     - `- <- depends_on: #src1` $\implies$ `current_id --[DEPENDS_ON (+)]-> src1`（当前节点依赖 `src1` 成立）。
     - `- -> links: #prin-001` $\implies$ `current_id --[LINKS (+)]-> prin-001`（关联到某条经验原则或跨案卷节点）。
   - **🔴 反向击碎边（Negative Edges）**：
     - `- ! falsifies: #target1` $\implies$ `current_id --[FALSIFIES (-)]-> target1`（当前新证据直接证伪/击碎了旧节点 `target1`）。
     - `- ! supersedes: #old1` $\implies$ `current_id --[SUPERSEDES (-)]-> old1`（当前新决定取代了旧决定 `old1`）。
   - **📎 原始随写与事实来源溯源（Optional `@source` Provenance Citations）**：
     - `- @source: sources/<file>.md[#L<start>-L<end>] ["<label>"]`：指向 `sources/*.md` 长期自由随写层中的原始段落或 Agent 讨论落档（该层为 100% 自由 Markdown，不生成画布散碎孤岛，仅通过精炼节点挂载可选的证据溯源胶囊）。

---

## 3. 经验原则与设定集语法规范 (`principles/*.md`)

`principles/core-principles.md` 用于沉淀可跨案卷复用的高价值经验、个人原则、小说世界观设定（`World_Lore`）或系统架构准则（`Guideline`）：

```markdown
---
principles_set: "core-principles"
mode: "decision_os"
---

# 核心经验与决策原则库

## [principle] #prin-001 主权与书面协议先行
- tags: ["partnership", "equity", "contract", "prototype"]
- derived_from: ["2025-w-partnership"]
- content: 在未签署具备法律效力的书面合伙、权属或保密协议前，不提前交付核心代码、架构原型或商业核心资源。

## [principle] #prin-002 重大合作提议 48 小时冷却期
- tags: ["partnership", "equity", "decision"]
- derived_from: ["2025-w-partnership"]
- content: 收到外部口头期权、干股或重大利益提议时，至少留出 48 小时冷却期核实对方过往履约记录，不在当天做实质性投入承诺。
```

---

## 4. SQLite 核心表结构 DDL (`/.keystone/graph.sqlite`)

SQLite 连接初始化时必须开启：
```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

### 4.1 双时态图、实体关联、FTS5 与一键 Undo 表

```sql
-- 1. 案卷元数据表 (cases)
CREATE TABLE IF NOT EXISTS cases (
    case_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    file_path TEXT NOT NULL UNIQUE,
    content_hash TEXT NOT NULL,          -- BLAKE3 hash，用于跳过未变更文件
    mode TEXT NOT NULL,
    track TEXT NOT NULL DEFAULT 'main',
    tags_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'active',
    summary TEXT DEFAULT '',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. 双时态结构化节点表 (nodes，含 Bi-Temporal 时间戳与 3D 坐标缓存)
CREATE TABLE IF NOT EXISTS nodes (
    id TEXT NOT NULL,
    branch_id TEXT NOT NULL DEFAULT 'main', -- 'main' 或 'what-if/<slug>'
    case_id TEXT NOT NULL,
    layer INTEGER NOT NULL CHECK (layer BETWEEN 1 AND 5),
    node_type TEXT NOT NULL,                -- 如 'fact', 'note', 'idea', 'decision', 'principle'
    -- Graphiti 双时态字段 (Bi-Temporal Model)
    event_time DATETIME,                    -- T_valid: 物理或叙事发生时间 (@2026-06-17)
    recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, -- T_tx_start: 认知录入时间
    invalidated_at DATETIME,                -- T_tx_end: 被新证据证伪/取代的时间 (NULL 表示当前依然有效)
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'falsified', 'stale')),
    is_folded INTEGER NOT NULL DEFAULT 0,   -- 0 或 1
    content TEXT NOT NULL,
    section_heading TEXT,                   -- 所属 Markdown 章节标题，用于无损反序列化定位
    line_number INTEGER,                    -- 在源 .md 中的行号锚点
    -- Rust layout 引擎计算的三维空间基准坐标 (供 wgpu 直接读取)
    layout_x REAL NOT NULL DEFAULT 0.0,     -- 时间轴 X 坐标
    layout_y REAL NOT NULL DEFAULT 0.0,     -- 轨道与层级 Y 坐标
    layout_z REAL NOT NULL DEFAULT 0.0,     -- 分支深度与立体 Z 坐标
    PRIMARY KEY (id, branch_id)
);

CREATE INDEX IF NOT EXISTS idx_nodes_case_branch ON nodes(case_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_nodes_bitemporal ON nodes(branch_id, event_time, recorded_at, invalidated_at);
CREATE INDEX IF NOT EXISTS idx_nodes_status ON nodes(branch_id, status);

-- 3. 强极性有向边表 (edges)
CREATE TABLE IF NOT EXISTS edges (
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    branch_id TEXT NOT NULL DEFAULT 'main',
    polarity TEXT NOT NULL DEFAULT 'positive'
        CHECK (polarity IN ('positive', 'negative')),
    relation TEXT NOT NULL
        CHECK (relation IN ('CAUSES', 'SUPPORTS', 'DEPENDS_ON', 'LINKS', 'FALSIFIES', 'SUPERSEDES')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (source_id, target_id, relation, branch_id)
);

CREATE INDEX IF NOT EXISTS idx_edges_source ON edges(source_id, branch_id, polarity, relation);
CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_id, branch_id, polarity, relation);

-- 4. Aeon 实体/人物轨迹关联表 (node_entities)
CREATE TABLE IF NOT EXISTS node_entities (
    node_id TEXT NOT NULL,
    branch_id TEXT NOT NULL DEFAULT 'main',
    entity_name TEXT NOT NULL,              -- 如 '老张', 'W女士', '主角林恩', 'AuthService'
    case_id TEXT NOT NULL,
    event_time DATETIME,
    PRIMARY KEY (node_id, branch_id, entity_name)
);

CREATE INDEX IF NOT EXISTS idx_entities_lookup ON node_entities(entity_name, branch_id, event_time);

-- 5. FTS5 全文检索虚拟表 (nodes_fts，支持毫秒级 BM25 关键词 + 实体 + 标签召回)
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

-- 6. 平行世界线分支表 (branches)
CREATE TABLE IF NOT EXISTS branches (
    branch_id TEXT PRIMARY KEY,             -- 'main' 或 'what-if/<slug>'
    parent_branch_id TEXT NOT NULL DEFAULT 'main',
    pivot_node_id TEXT,                     -- 分叉起点节点 ID
    title TEXT NOT NULL,
    hypothesis TEXT DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 7. 原始随写与事实来源溯源关联表 (node_sources)
CREATE TABLE IF NOT EXISTS node_sources (
    node_id TEXT NOT NULL,
    branch_id TEXT NOT NULL DEFAULT 'main',
    case_id TEXT NOT NULL,
    source_path TEXT NOT NULL,              -- 如 'sources/2026-06-17-w-meeting.md#L6-L10'
    label TEXT DEFAULT '',                  -- 可选引文摘要或段落标签
    PRIMARY KEY (node_id, branch_id, source_path)
);

-- 8. 写入流水与一键回退快照表 (mutation_log)
CREATE TABLE IF NOT EXISTS mutation_log (
    mutation_id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL,
    file_path TEXT NOT NULL,
    source_channel TEXT NOT NULL,           -- 'mcp' | 'gui_cmd_k' | 'cli'
    summary TEXT NOT NULL,
    previous_markdown TEXT NOT NULL,        -- 写入前的完整 .md 内容快照，供一键无损 Undo
    after_hash TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

---

## 5. `<5ms` 双向同步协议与一键 Undo 机制

1. **Agent / GUI 直接写入流（`keystone_upsert` / `keystone_invalidate` $\rightarrow$ `.md` + SQLite）**：
   - 先将目标 `cases/<case_id>.md` 的当前原文存入 `mutation_log.previous_markdown`。
   - 将新增节点或非破坏性证伪修饰符 `(falsified @YYYY-MM-DD)` 无损织入 AST，原子写盘并更新 `BLAKE3` 哈希。
   - 在 `<5ms` 单事务内更新 `cases`、`nodes`、`edges`、`node_entities` 与 `nodes_fts`，重算三维空间坐标并通知 `wgpu` 视口实时生长。
2. **外部编辑器保存同步（File Watcher $\rightarrow$ SQLite）**：
   - 用户用任意编辑器修改保存 `.md` 后，`notify` 监听器校验 `BLAKE3` 哈希，`<5ms` 增量同步至 SQLite 并重算 3D 坐标。
3. **一键无损回退（`ks undo` / GUI Undo 按钮）**：
   - 从 `mutation_log` 取出最近一条 `undone = 0` 的快照写回 `.md`，同步刷新 SQLite 与 3D 视口。
