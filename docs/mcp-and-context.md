# Agent 交互协议、双时态召回与非破坏性证伪规范 (MCP & Context Spec)

Keystone 通过 **5 个正交、零心智负担的 MCP Tools** 让外部 Agent（Claude Code `cc`、Codex CLI、Cursor）或内置对话窗实现 **“聊前按人物/话题毫秒级召回双时态脉络与原则，聊完自动归类直接落盘，新证据出现时非破坏性证伪并传导下游”**。

---

## 1. 暴露给 Agent 的 5 个核心 MCP Tools

`ks mcp` 启动后，通过标准 MCP 协议暴露以下 5 个工具：

| MCP Tool 名称 | 触发时机 | 引擎内部执行的动作 |
| :--- | :--- | :--- |
| `keystone_recall` | **【高信噪比读取】** 聊到相关话题、人物实体（`@老张`）或准备做决定前，Agent 自动调用 | 1. 结合案卷 ID、`entities`、时间窗口、标签与 FTS5 关键词检索 `nodes`；<br>2. 顺着正负极性 `edges` 展开上下游因果链（支持传入 `as_of_time` 还原历史某时刻认知快照）；<br>3. **自动关联召回匹配的历史经验原则（`principles`）与相似已结案卷摘要**。 |
| `keystone_upsert` | **【归类直接落盘】** 用户倾倒了一段经历、会议纪要、想法或剧情后 | 将结构化归类后的节点（含 `@时间`、`@实体` 与正负极性边）**直接原子写入本地 `.md` 文件**，记录 `mutation_log` 快照，`<5ms` 更新 SQLite 与三维坐标，驱动 GUI 实时生长。 |
| `keystone_invalidate` | **【非破坏性证伪与传导】** 当新事实出现，推翻了过去的某个假说或决定时 | **绝不删旧节点**，将其标为 `falsified` 并记录 `invalidated_at` 时间戳，插入 `--[FALSIFIES (-)]->` 负极性边，同时沿正向因果边向下游递归将依赖节点标为 `stale`（待复核）。 |
| `keystone_branch_what_if` | **【平行世界线推演】** 用户问“如果当时/现在选另一条路会怎样？” | 基于某个分叉节点（Pivot Node）在 SQLite 中创建 `what-if/<slug>` 平行分支，写入推演节点并计算三维分叉光轨坐标，不污染主线 `.md`。 |
| `keystone_overview` | **【全局态势概览】** 新会话开始或用户询问“目前有哪些进展”时 | 返回当前 Vault 的所有案卷目录（`cases`）、轨道（`tracks`）、高频人物/实体（`entities`）、待复核（`stale`）节点计数与最近更新流。 |

---

## 2. MCP Tools 详细 JSON Schema 契约

### 2.1 `keystone_recall`（双时态、实体与原则混合召回）

- **Input Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "query": { "type": "string", "description": "搜索关键词或当前话题短语（走 SQLite FTS5 trigram 检索）" },
      "entities": { "type": "array", "items": { "type": "string" }, "description": "可选，按人物/实体名精准召回其跨案卷完整轨迹，如 ['老张', 'W女士']" },
      "case_ids": { "type": "array", "items": { "type": "string" }, "description": "可选，限定特定案卷 ID" },
      "tags": { "type": "array", "items": { "type": "string" }, "description": "可选，按主题标签过滤，如 ['partnership', 'equity']" },
      "as_of_time": { "type": "string", "description": "可选 (ISO-8601)：双时态认知回溯参数，还原站在该历史时间点时的已知因果图谱快照" },
      "hop_depth": { "type": "integer", "default": 2, "description": "顺着因果边自动展开上下游节点的跳数" },
      "include_principles": { "type": "boolean", "default": true, "description": "是否自动关联召回 principles/*.md 中的相关经验原则" }
    }
  }
  ```
- **Output Payload**:
  ```json
  {
    "matched_principles": [
      {
        "id": "prin-001",
        "title": "主权与书面协议先行",
        "content": "在未签署具备法律效力的书面合伙、权属或保密协议前，不提前交付核心代码、架构原型或商业核心资源。",
        "derived_from": ["2025-w-partnership"]
      }
    ],
    "entity_trajectories": {
      "W女士": [
        { "case_id": "2025-w-partnership", "node_id": "f-101", "event_time": "2026-06-17", "status": "active", "content": "口头承诺共同出资并约定线上关键节点" },
        { "case_id": "2025-w-partnership", "node_id": "n-301", "event_time": "2026-06-20", "status": "falsified", "invalidated_at": "2026-06-26", "content": "她平时沟通很热情，应该会按时推进" },
        { "case_id": "2025-w-partnership", "node_id": "f-102", "event_time": "2026-06-26", "status": "active", "content": "关键节点失约，事后 9 天零解释" }
      ]
    },
    "related_cases": [
      {
        "case_id": "2025-w-partnership",
        "title": "W 合伙立项与止损复盘",
        "status": "closed",
        "summary": "口头承诺阶段先行投入精力，对方关键节点失约后及时拒绝10%占股提议并止损退出"
      }
    ]
  }
  ```

### 2.2 `keystone_upsert`（结构化归类直接落盘）

- **Input Schema**:
  ```json
  {
    "type": "object",
    "required": ["case_id", "nodes"],
    "properties": {
      "case_id": { "type": "string", "description": "目标案卷 ID（若文件不存在则自动创建新案卷 .md）" },
      "case_meta": {
        "type": "object",
        "properties": {
          "title": { "type": "string" },
          "track": { "type": "string" },
          "tags": { "type": "array", "items": { "type": "string" } },
          "status": { "type": "string", "enum": ["active", "closed", "archived"] },
          "summary": { "type": "string" }
        }
      },
      "branch_id": { "type": "string", "default": "main" },
      "section_heading": { "type": "string", "description": "归入的二级章节标题，如 '2026-10 老张跨境项目接洽'" },
      "nodes": {
        "type": "array",
        "items": {
          "type": "object",
          "required": ["id", "node_type", "content"],
          "properties": {
            "id": { "type": "string" },
            "node_type": { "type": "string", "description": "如 fact, note, idea, decision, outcome, principle" },
            "event_time": { "type": "string" },
            "entities": { "type": "array", "items": { "type": "string" }, "description": "关联人物/实体列表，如 ['老张']" },
            "is_folded": { "type": "boolean", "default": false },
            "content": { "type": "string" },
            "causes": { "type": "array", "items": { "type": "string" }, "description": "正向因果上游 (<- causes)" },
            "supports": { "type": "array", "items": { "type": "string" }, "description": "正向证据支撑 (<- supports)" },
            "depends_on": { "type": "array", "items": { "type": "string" } },
            "links": { "type": "array", "items": { "type": "string" } },
            "falsifies": { "type": "array", "items": { "type": "string" }, "description": "反向证伪目标 (! falsifies)" },
            "supersedes": { "type": "array", "items": { "type": "string" } }
          }
        }
      }
    }
  }
  ```

### 2.3 `keystone_invalidate`（非破坏性证伪与下游 `stale` 传导）

- **Input Schema**:
  ```json
  {
    "type": "object",
    "required": ["case_id", "target_node_id"],
    "properties": {
      "case_id": { "type": "string" },
      "branch_id": { "type": "string", "default": "main" },
      "target_node_id": { "type": "string", "description": "被证伪或取代的旧节点 ID (如 #n-301)" },
      "falsified_by_node_id": { "type": "string", "description": "击碎该旧节点的新事实/新判断节点 ID (如 #i-201)" },
      "invalidated_at": { "type": "string", "description": "证伪发生日期 (ISO-8601，默认取当天)" }
    }
  }
  ```
- **Output Payload**:
  - `falsified_node`: `"#n-301 (falsified @2026-06-26)"`
  - `stale_downstream_nodes`: 顺着正向边（`CAUSES` / `SUPPORTS` / `DEPENDS_ON`）自动标记为 `'stale'`（待复核）的所有下游节点数组。

---

## 3. 核心双时态查询与级联传导 SQL 算法

### 3.1 双时态认知回溯查询（Bi-Temporal `as_of_time` Snapshot）

当 Agent 在 `keystone_recall` 传入 `as_of_time = :scrubber_time`（或用户在 3D 视口拖动时间回溯滑块）时，节点状态按以下双时态谓词动态还原：

```sql
SELECT
    id,
    case_id,
    layer,
    node_type,
    event_time,
    recorded_at,
    invalidated_at,
    -- 若证伪时间晚于回溯时间点，则站在当时视角下该节点依然是 active 有效状态！
    CASE
        WHEN invalidated_at IS NOT NULL AND invalidated_at <= :scrubber_time THEN 'falsified'
        ELSE 'active'
    END AS historical_status,
    content
FROM nodes
WHERE branch_id = :branch_id
  AND recorded_at <= :scrubber_time
  AND (event_time IS NULL OR event_time <= :scrubber_time);
```

### 3.2 非破坏性证伪与下游 `stale` 传导（Recursive CTE）

当执行 `keystone_invalidate(target_id, invalidated_at)` 时，SQLite 在单事务内保留原节点、更新双时态字段并递归标记下游依赖链：

```sql
WITH RECURSIVE downstream_chain(node_id, depth, path) AS (
    SELECT :target_id, 0, :target_id
    UNION ALL
    SELECT
        CASE
            WHEN e.relation IN ('CAUSES', 'SUPPORTS') THEN e.target_id
            WHEN e.relation = 'DEPENDS_ON' THEN e.source_id
        END AS next_node_id,
        dc.depth + 1,
        dc.path || ' -> ' || (
            CASE
                WHEN e.relation IN ('CAUSES', 'SUPPORTS') THEN e.target_id
                WHEN e.relation = 'DEPENDS_ON' THEN e.source_id
            END
        )
    FROM edges e
    JOIN downstream_chain dc ON (
        (e.relation IN ('CAUSES', 'SUPPORTS') AND e.source_id = dc.node_id)
        OR (e.relation = 'DEPENDS_ON' AND e.target_id = dc.node_id)
    )
    WHERE e.branch_id = :branch_id
      AND e.polarity = 'positive'
      AND dc.depth < 32
      AND instr(dc.path, CASE WHEN e.relation IN ('CAUSES', 'SUPPORTS') THEN e.target_id ELSE e.source_id END) = 0
)
UPDATE nodes
SET
    status = CASE WHEN id = :target_id THEN 'falsified' ELSE 'stale' END,
    invalidated_at = CASE WHEN id = :target_id THEN :invalidated_at ELSE invalidated_at END
WHERE branch_id = :branch_id
  AND id IN (SELECT DISTINCT node_id FROM downstream_chain);
```
