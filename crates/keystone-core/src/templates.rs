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
name: "人生与自我成长 (Life & Inner Growth)"
description: "重大抉择复盘、情绪与心智觉察、自我设限破除与人生心法沉淀。"
entity_label: "关键人物/人生阶段/课题"

layers:
  1:
    label: "经历与事实 (Ground Truth)"
    node_types: ["经历", "事实", "fact", "trigger"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "内在觉察与思考 (Reflection)"
    node_types: ["觉察", "思考", "note", "reflection"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "闪念与纠结 (Scratch Idea)"
    node_types: ["闪念", "纠结", "idea", "impulse"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "关键抉择与蜕变 (Decision & Outcome)"
    node_types: ["抉择", "蜕变", "决定", "结果", "decision", "outcome", "practice"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "人生心法与原则 (Principles)"
    node_types: ["心法", "原则", "principle", "mindset"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将用户关于人生抉择、情绪觉察或现实复盘的叙述归类为以下中文语义节点（同时兼容英文标签）：
  - [经历] / [fact] (Layer 1): 真实发生过的境遇、触发事件、时间节点或关键原话。
  - [觉察] / [note] (Layer 2): 对内在情绪动机的剖析、利弊权衡或阶段性自我反思。
  - [闪念] / [idea] (Layer 3): 尚未验证的直觉、犹豫纠结或情绪宣泄（默认标记为 folded）。
  - [抉择] / [蜕变] / [decision] (Layer 4): 最终做出的关键选择、行动实践与带来的真实改变。
  - [心法] / [principle] (Layer 5): 从经历与复盘中提炼出的可长期践行的个人心法与原则（存入 principles/*.md）。
"#;

pub const MODE_KINSHIP_CHRONICLE_YML: &str = r#"id: "kinship_chronicle"
name: "关系与家族纪事 (Relationships & Family Chronicle)"
description: "梳理伴侣挚友羁绊演进、重要约定与心结化解、家族世代迁徙与家风传承。"
entity_label: "家人/挚友/辈分/故地"

layers:
  1:
    label: "往事与交集 (Shared Event)"
    node_types: ["往事", "交集", "event", "fact"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "心结与体悟 (Bond & Insight)"
    node_types: ["心结", "体悟", "bond", "note"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "轶事与未言 (Anecdote)"
    node_types: ["轶事", "未言", "memory", "idea"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "转折与约定 (Turning Point)"
    node_types: ["转折", "约定", "turning_point", "decision", "outcome"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "家风与相处之道 (Heritage)"
    node_types: ["家风", "相处之道", "heritage", "principle"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将亲密关系、挚友来往或家族长辈口述纪事归类为以下中文语义节点（同时兼容英文标签）：
  - [往事] / [event] (Layer 1): 共同经历的重要时刻、家族迁徙节点、书信原话或人生交集。
  - [心结] / [体悟] / [bond] (Layer 2): 关系中的深层默契、误解根源剖析或情感体悟。
  - [轶事] / [memory] (Layer 3): 日常温馨碎片、长辈口述闲谈或未曾说出口的念头（默认标记为 folded）。
  - [转折] / [约定] / [decision] (Layer 4): 冰释前嫌的关键沟通、郑重承诺或家族命运的重大转折。
  - [家风] / [principle] (Layer 5): 世代传承的家训家风或亲密关系相处之道（存入 principles/*.md）。
"#;

pub const MODE_KNOWLEDGE_INQUIRY_YML: &str = r#"id: "knowledge_inquiry"
name: "读书与思想漫游 (Reading & Philosophical Inquiry)"
description: "连接阅读摘录与人生见闻，记录跨书思辨、旧知证伪迭代与个人底层通识。"
entity_label: "作者/著作/核心命题"

layers:
  1:
    label: "摘录与见闻 (Excerpt & Evidence)"
    node_types: ["摘录", "见闻", "excerpt", "evidence", "fact"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "思辨与洞见 (Insight & Claim)"
    node_types: ["思辨", "洞见", "insight", "claim", "note"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "存疑与灵感 (Question)"
    node_types: ["存疑", "灵感", "question", "idea"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "新解与定论 (Synthesis)"
    node_types: ["新解", "定论", "synthesis", "conclusion", "decision", "outcome"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "通识与母题 (Wisdom)"
    node_types: ["通识", "母题", "wisdom", "framework", "principle"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将读书札记、人文思辨或认知迭代记录归类为以下中文语义节点（同时兼容英文标签）：
  - [摘录] / [见闻] / [excerpt] (Layer 1): 书籍原典摘录、一手观察见闻或历史史实。
  - [思辨] / [洞见] / [insight] (Layer 2): 跨书籍的观点碰撞、推演论证或对既有观念的审视。
  - [存疑] / [question] (Layer 3): 尚未想通的追问、发散灵感或待求证的边角猜想（默认标记为 folded）。
  - [新解] / [synthesis] (Layer 4): 打破旧有认知局限后形成的阶段性新解与思想定论。
  - [通识] / [principle] (Layer 5): 跨领域复用的哲思母题与底层心智模型（存入 principles/*.md）。
"#;

pub const MODE_NARRATIVE_ENGINE_YML: &str = r#"id: "narrative_engine"
name: "故事与世界观 (Story & Worldbuilding)"
description: "编织小说传记与多线剧本大纲，追踪人物命运交集、伏笔回收与平行结局推演。"
entity_label: "登场角色/家族/地点"

layers:
  1:
    label: "设定与正史 (Canon)"
    node_types: ["设定", "正史", "canon", "fact"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "伏笔与暗线 (Foreshadow & Thread)"
    node_types: ["伏笔", "暗线", "foreshadow", "thread", "note"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "脑洞与废案 (Draft)"
    node_types: ["脑洞", "废案", "draft", "idea"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "名场面与回收 (Scene & Payoff)"
    node_types: ["名场面", "回收", "scene", "payoff", "decision", "outcome"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "法则与人物小传 (World Lore)"
    node_types: ["法则", "人物小传", "world_lore", "principle"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将小说传记、剧本大纲或章节构思归类为以下中文语义节点（同时兼容英文标签）：
  - [设定] / [canon] (Layer 1): 已锁定的正史背景事件、人物前史与明确的时间地点坐标。
  - [伏笔] / [暗线] / [foreshadow] (Layer 2): 埋下的悬念线索、人物隐秘动机与命运暗线。
  - [脑洞] / [draft] (Layer 3): 尚未敲定的临时灵光或备选支线草稿（默认标记为 folded）。
  - [名场面] / [回收] / [scene] (Layer 4): 具体章节核心高潮事件、人物抉择与伏笔回收节点。
  - [法则] / [world_lore] (Layer 5): 世界观核心运行法则与主要人物小传（存入 principles/*.md）。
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
