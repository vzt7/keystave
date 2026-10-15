# 可插拔领域模式引擎规范 (Pluggable Mode Schemas)

Keystone 的底层图引擎完全抽象为 **4+1 层属性有向图（Property DAG）**。通过切换 Vault 根目录下的 `mode` 配置（`.keystone/modes/*.yml`），同一套分类读写、上下文召回与 `wgpu` 三维时空画布可以无缝适配不同场景。

---

## 1. 三大内置 Mode 全景对照表

| 归类层级 | `mode: decision_os` (默认：商业/人生复盘) | `mode: narrative_engine` (小说/剧本工程) | `mode: adr_architect` (系统架构/技术演进) |
| :--- | :--- | :--- | :--- |
| **🟢 Layer 1 (事实/基准层)** | `Fact` (客观事件、时间戳、合同原话、数据结果) | `Canon` (已敲定剧情、物理设定、时间地点) | `Metric / Incident` (线上监控数据、故障现象、压测结果) |
| **🟡 Layer 2 (推演/脉络层)** | `Note` (动机分析、商业逻辑推演、阶段性判断) | `Foreshadow / Thread` (伏笔线索、人物动机链) | `Hypothesis` (根因分析 RCA、容量瓶颈推演) |
| **⚪ Layer 3 (草稿/想法层)** | `Idea` (待验证点子、情绪吐槽，画布默认折叠) | `Draft` (未定稿脑洞、支线灵光，默认折叠) | `Workaround` (临时备选方案、待验证猜想) |
| **⚡ Layer 4 (行动/节点层)** | `Decision` (具体决定) / `Outcome` (实际结果) | `Scene` (具体章节事件) / `Payoff` (伏笔回收) | `Decision` (架构选型决议) / `Milestone` (上线节点) |
| **🧭 Layer 5 (经验/设定集)** | `Principle` (复盘沉淀的个人/商业经验原则) | `World_Lore` (世界观设定集 / 人物核心小传) | `Guideline` (架构规范 / 技术栈约定) |

---

## 2. Mode Schema 文件定义规范 (`.keystone/modes/*.yml`)

每个 Mode 配置文件定义以下核心结构：
1. `id` / `name` / `description`：模式元信息。
2. `layers`：`Layer 1 ~ 5` 允许的 `node_types`、默认折叠策略（`default_folded`，如 `Layer 3` 默认折叠以保持高信噪比）、在 `wgpu` 2.5D/3D 空间中的高度权重及节点几何形状映射（如球体、菱形晶柱、六边形碑）。
3. `structuring_guide`：供外部 MCP Agent 或内置 `agents.structurer` 参考的归类提示词。

---

## 3. 三大内置 Mode 标准配置模板

### 3.1 `decision_os.yml`（商业与人生复盘系统）

```yaml
id: "decision_os"
name: "Decision OS (商业与人生复盘)"
description: "清晰归类客观事实、推演笔记、关键决定与复盘经验原则。"

layers:
  1:
    label: "Ground Truth (事实层)"
    node_types: ["fact"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "Analysis & Note (推演层)"
    node_types: ["note"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "Scratch Idea (想法/草稿层)"
    node_types: ["idea"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "Decision & Outcome (决定与结果层)"
    node_types: ["decision", "outcome"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "Principles (经验原则库)"
    node_types: ["principle"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将用户的自然语言叙述归类为以下结构化节点并直接写入对应案卷：
  - [fact] (Layer 1): 明确发生过的客观事件、时间节点、原话约定或量化结果。
  - [note] (Layer 2): 对事件原因的分析、商业逻辑推演或阶段性复盘思考。
  - [idea] (Layer 3): 尚未证实的随想、情绪吐槽或头脑风暴草稿（默认标记为 folded）。
  - [decision] / [outcome] (Layer 4): 最终拍板的具体行动方案与后续产生的实际结果。
  - [principle] (Layer 5): 从案卷复盘中提炼出的可跨事件复用的经验原则（存入 principles/*.md）。
```

### 3.2 `narrative_engine.yml`（小说与剧本叙事工程）

```yaml
id: "narrative_engine"
name: "Narrative Engine (小说与剧本工程)"
description: "维护多线叙事时间轴、伏笔回收脉络与世界观设定集。"

layers:
  1:
    label: "Canon (既定正史)"
    node_types: ["canon"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "Foreshadow & Thread (伏笔与暗线)"
    node_types: ["foreshadow", "thread"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "Draft (未定稿脑洞)"
    node_types: ["draft"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "Scene & Payoff (章节事件与伏笔回收)"
    node_types: ["scene", "payoff"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "World Lore (世界观与人设集)"
    node_types: ["world_lore"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将作者的大纲、设定或章节构思归类为：
  - [canon] (Layer 1): 已锁定的正史背景事件、明确的时间地点坐标。
  - [foreshadow] / [thread] (Layer 2): 埋下的伏笔线索、人物动机暗线。
  - [draft] (Layer 3): 尚未敲定的临时灵光或备选支线（默认标记为 folded）。
  - [scene] / [payoff] (Layer 4): 具体章节主事件与伏笔回收高潮节点。
  - [world_lore] (Layer 5): 世界观核心设定与主要角色档案（存入 principles/*.md）。
```

### 3.3 `adr_architect.yml`（系统架构与技术演进）

```yaml
id: "adr_architect"
name: "ADR Architect (系统架构与技术演进)"
description: "梳理线上故障时间线、根因分析推演、架构选型决议与技术规范。"

layers:
  1:
    label: "Metric & Incident (监控与故障事实)"
    node_types: ["metric", "incident"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "Hypothesis (根因与瓶颈推演)"
    node_types: ["hypothesis"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "Workaround (临时备选猜想)"
    node_types: ["workaround"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "Decision & Milestone (架构决议与里程碑)"
    node_types: ["decision", "milestone"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "Guideline (架构规范库)"
    node_types: ["guideline"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将技术讨论、ADR 或故障复盘归类为：
  - [metric] / [incident] (Layer 1): 压测指标、线上故障时间线与客观现象。
  - [hypothesis] (Layer 2): 根因分析（RCA）与架构演进推演。
  - [workaround] (Layer 3): 临时绕过方案或待验证设想（默认 folded）。
  - [decision] / [milestone] (Layer 4): 正式敲定的架构决议与上线里程碑。
  - [guideline] (Layer 5): 团队长期遵守的工程与架构准则（存入 principles/*.md）。
```
