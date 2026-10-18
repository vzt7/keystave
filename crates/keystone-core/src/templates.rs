pub const VAULT_GITIGNORE: &str = r#"# Keystone derived SQLite index, WAL & local BYOK config files
.keystone/graph.sqlite
.keystone/graph.sqlite-shm
.keystone/graph.sqlite-wal
.keystone/*.lock
.keystone/config.toml
.keystone/projects/*/.keystone/config.toml
.DS_Store
"#;

pub const DEFAULT_CONFIG_TOML: &str = r#"# Keystone Vault Configuration
[vault]
default_mode = "decision_os"
default_theme = "maquette"
default_camera = "2.5d"

[router]
enabled = false
provider = "ollama"
model = "qwen2.5:14b"
models = ["qwen2.5:14b", "qwen2.5:7b"]
base_url = "http://127.0.0.1:11434/v1"
api_key = ""
"#;

pub const MODE_DECISION_OS_YML: &str = r#"id: "decision_os"
name: "Decision OS (商业与人生复盘)"
description: "清晰归类客观事实、推演笔记、关键决定与复盘经验原则。"
entity_label: "关键人物/合作方"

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
"#;

pub const MODE_NARRATIVE_ENGINE_YML: &str = r#"id: "narrative_engine"
name: "Narrative Engine (小说与剧本工程)"
description: "维护多线叙事时间轴、伏笔回收脉络与世界观设定集。"
entity_label: "登场角色/阵营"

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
"#;

pub const MODE_ADR_ARCHITECT_YML: &str = r#"id: "adr_architect"
name: "ADR Architect (系统架构与技术演进)"
description: "梳理线上故障时间线、根因分析推演、架构选型决议与技术规范。"
entity_label: "微服务/系统组件"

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
"#;

pub const THEME_MAQUETTE_YML: &str = r##"id: "maquette"
name: "白膜建筑模型 (Plaster Maquette)"
background_color: "#121214"
positive_edge_color: "#E8D9B5"
negative_edge_color: "#E14D43"
"##;

pub const THEME_GLASS_YML: &str = r##"id: "glass"
name: "玻璃光体 (Frosted Glass)"
background_color: "#090A0F"
positive_edge_color: "#7DD3FC"
negative_edge_color: "#FB7185"
"##;

pub const THEME_TABLETOP_YML: &str = r##"id: "tabletop"
name: "桌游棋子 (Tabletop Pieces)"
background_color: "#17120E"
positive_edge_color: "#D97706"
negative_edge_color: "#DC2626"
"##;

pub const THEME_TERRAIN_YML: &str = r##"id: "terrain"
name: "地形等高线 (Topographic Relief)"
background_color: "#0B131E"
positive_edge_color: "#38BDF8"
negative_edge_color: "#F97316"
"##;

pub const SAMPLE_PRINCIPLES_MD: &str = r##"---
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
"##;

pub const SAMPLE_CASE_W_PARTNERSHIP_MD: &str = r##"---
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
- [idea] #n-301 @2026-06-20 @W女士 (folded, falsified @2026-06-26) 她平时沟通很热情，应该会按时推进
- [fact] #f-102 @2026-06-26 @W女士 关键节点失约，且事后 9 天内零主动解释或补偿动作
- [note] #i-201 @2026-06-26 @W女士 合作优先级极低，属于典型的低成本社交承诺
  - <- causes: #f-101, #f-102
  - ! falsifies: #n-301

## 2026-07 决策与经验沉淀
- [decision] #d-401 @2026-06-27 @W女士 拒绝 10% 占股提议，立即终止合作谈判止损
  - <- causes: #i-201
  - -> links: #prin-001, #prin-002
"##;

pub const SAMPLE_SOURCE_W_MEETING_MD: &str = r##"# 2026-06-17 W女士合作接洽原始随记与会议摘录

> 类型：自由随写 / 原始沟通记录（未提炼手稿）
> 关联卷宗：`cases/2025-w-partnership.md`

## 6月17日 晚间语音通话随记
- W女士在电话中非常热情，反复强调她手头有现成的行业渠道资源，提出双方共同出资成立新项目组。
- 口头约定 **6月26日 20:00** 进行第一次线上产品原型与出资比例对齐会，她承诺会提前发一份渠道清单。
- 当时的直观感受：她沟通反馈很快，看似推进意愿很强（事后复盘发现这只是低成本的社交寒暄）。

## 6月26日 失约与次日10%干股提议原话记录
- 6月26日当晚未上线，未提前请假；此后连续 9 天没有任何主动解释或交付动作。
- 6月27日对方突然发来消息：“最近太忙忘了，我看你原型做得差不多了，要不我直接拿 10% 干股帮你对接资源，协议后面再补？”
- 结论：直接触碰“未签书面协议不交付核心资产”红线，当场回绝并终止合作。
"##;
