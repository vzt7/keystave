pub const KEYSTAVE_DIR_GITIGNORE: &str = r#"# Keystave derived SQLite index, WAL, local BYOK config & assistant transcripts
graph.sqlite
graph.sqlite-shm
graph.sqlite-wal
*.lock
config.toml
tray-config.json
projects.json
agent-sessions/
.DS_Store
"#;

pub const DEFAULT_CONFIG_TOML: &str = r#"# Keystave Vault Configuration
[vault]
default_mode = "decision_os"
default_theme = "studio"
default_camera = "2.5d"

[router]
enabled = false
provider = "ollama"
model = "qwen2.5:14b"
models = ["qwen2.5:14b", "qwen2.5:7b"]
base_url = "http://127.0.0.1:11434/v1"
api_key = ""
"#;

pub const MODE_UNIVERSAL_CORE_YML: &str = r#"id: "universal_core"
name: "全维通用 · 个人万象记录 (Universal Core)"
description: "不设限的个人万象主库，记录生活中遇到的任何事件、思考与决定，支持混用全部专项标签或直接输入自定义标签。"
entity_label: "人物/地点/领域"

layers:
  1:
    label: "客观记录 (Record)"
    node_types: ["记录", "经历", "事实", "现象", "指标", "故障", "fact", "trigger", "event", "metric", "incident"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "归因剖析 (Analysis)"
    node_types: ["剖析", "觉察", "思考", "根因", "假说", "note", "reflection", "analysis", "hypothesis"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "闪念与存疑 (Spark)"
    node_types: ["灵感", "闪念", "纠结", "排查", "权宜", "idea", "impulse", "workaround"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "关键定夺 (Resolution)"
    node_types: ["定夺", "抉择", "蜕变", "决定", "结果", "决议", "里程碑", "修复", "decision", "outcome", "milestone"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "经验准则 (Principle)"
    node_types: ["准则", "心法", "原则", "规范", "红线", "principle", "mindset", "guideline"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将个人日常万象事件、跨领域思考或突发状况归类为以下中文语义节点（同时兼容全部专项场景标签与自定义标签）：
  - [记录] / [fact] (Layer 1): 客观发生的事、见闻、原始信息或时间节点。
  - [剖析] / [note] (Layer 2): 事件背后的原因脉络、复盘分析与多维拆解。
  - [灵感] / [idea] (Layer 3): 当时的闪念、待验证的假设或存疑（默认标记为 folded）。
  - [定夺] / [decision] (Layer 4): 最终做出的决定、行动与关键转折。
  - [准则] / [principle] (Layer 5): 从事件中沉淀出的个人经验、铁律与长期准则（存入 principles/*.md）。
"#;

pub const MODE_DECISION_OS_YML: &str = r#"id: "decision_os"
name: "知行破局 · 习惯与心智重塑 (Life & Self Mastery)"
description: "重大抉择复盘、情绪与心智盲区觉察、最小实验破局与人生心法内化。"
entity_label: "关键人物/习惯/人生阶段"

layers:
  1:
    label: "痛点与经历 (Ground Truth)"
    node_types: ["痛点", "经历", "事实", "记录", "fact", "trigger"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "盲区与觉察 (Reflection)"
    node_types: ["盲区", "觉察", "思考", "剖析", "note", "reflection"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "实验与闪念 (Experiment & Spark)"
    node_types: ["实验", "闪念", "纠结", "灵感", "idea", "impulse"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "验证与抉择 (Validation & Decision)"
    node_types: ["验证", "抉择", "蜕变", "决定", "结果", "定夺", "decision", "outcome", "practice"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "内化与心法 (Principles)"
    node_types: ["内化", "心法", "原则", "准则", "principle", "mindset"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将用户关于知行破局、人生抉择或心智成长的叙述归类为以下中文语义节点（同时兼容英文标签）：
  - [痛点] / [经历] / [fact] (Layer 1): 真实发生过的境遇、行为痛点、触发事件或关键原话。
  - [盲区] / [觉察] / [note] (Layer 2): 对认知盲区、内在情绪动机的剖析或阶段性反思。
  - [实验] / [闪念] / [idea] (Layer 3): 最小破局实验动作或尚未验证的直觉闪念（默认标记为 folded）。
  - [验证] / [抉择] / [decision] (Layer 4): 实验验证反馈、最终做出的关键选择与带来的真实改变。
  - [内化] / [心法] / [principle] (Layer 5): 提炼出的可长期践行的个人心法与行为算法（存入 principles/*.md）。
"#;

pub const MODE_VENTURE_DECISION_YML: &str = r#"id: "venture_decision"
name: "筹划博弈 · 商业与财富操盘 (Venture & Wealth Strategy)"
description: "专为创业立项、商业谈判、资产配置/投资交易与重大利益博弈设计，盯住局势筹码、变数与止损纪律。"
entity_label: "项目/标的/对手方"

layers:
  1:
    label: "局势与筹码 (Situation & Signal)"
    node_types: ["局势", "情报", "信号", "事实", "fact", "metric"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "利弊与推演 (Game & Thesis)"
    node_types: ["推演", "博弈", "逻辑", "note", "hypothesis"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "风险与变数 (Risk & Wildcard)"
    node_types: ["变数", "风险", "设想", "idea", "workaround"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "下注与拍板 (Execution & Call)"
    node_types: ["拍板", "操作", "决策", "decision", "outcome"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "操盘纪律 (Iron Discipline)"
    node_types: ["纪律", "铁律", "原则", "principle", "guideline"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将商业筹划、合伙博弈或个人投资操盘归类为以下中文语义节点：
  - [局势] / [fact] (Layer 1): 市场客观信号、对手方动态、自身筹码与基本面事实。
  - [推演] / [note] (Layer 2): 利弊赔率测算、商业逻辑链与利益相关方博弈推演。
  - [变数] / [idea] (Layer 3): 潜在风险敞口、黑天鹅预警或 Plan B 备选预案（默认标记为 folded）。
  - [拍板] / [decision] (Layer 4): 最终下注动作、仓位/资源分配与关键条款敲定。
  - [纪律] / [principle] (Layer 5): 真金白银换来的操盘铁律与止损红线（存入 principles/*.md）。
"#;

pub const MODE_RESEARCH_INQUIRY_YML: &str = r#"id: "research_inquiry"
name: "抽丝剥茧 · 深度背调与求真 (Deep Investigation)"
description: "如侦探般做深度调查与求真（寻医问药、买房移居背调、行业尽调、复杂事件查清真相），用新线索排雷证伪。"
entity_label: "主体/信源/维度"

layers:
  1:
    label: "一手线索 (Hard Clue)"
    node_types: ["线索", "实证", "证据", "evidence", "fact"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "因果推论 (Inference)"
    node_types: ["推论", "机制", "假说", "claim", "hypothesis", "note"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "破绽与疑点 (Anomaly & Doubt)"
    node_types: ["疑点", "盲点", "猜想", "question", "idea"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "核实定论 (Verdict)"
    node_types: ["定论", "真相", "结论", "conclusion", "decision", "outcome"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "认知模型 (Mental Model)"
    node_types: ["模型", "定律", "铁律", "framework", "principle"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将深度背调、疑难问题排查或专题求真归类为以下中文语义节点：
  - [线索] / [evidence] (Layer 1): 一手访谈、检查报告、反常现象与原始证据。
  - [推论] / [claim] (Layer 2): 顺着线索推导出的因果机制与幕后运行逻辑。
  - [疑点] / [question] (Layer 3): 现有说法自相矛盾的破绽或待补齐的信息盲点（默认标记为 folded）。
  - [定论] / [conclusion] (Layer 4): 排除伪命题、交叉验证后立得住的最终结论。
  - [模型] / [principle] (Layer 5): 提炼出的领域认知模型与避坑铁律（存入 principles/*.md）。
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
name: "系统架构 · 决策与排障复盘 (System Architecture & Root-Cause)"
description: "梳理系统架构选型（ADR）、线上故障根因排查（RCA）与性能演进；当压测或故障推翻早期假设时，自动预警受影响的下游模块决议。"
entity_label: "服务/模块/指标"

layers:
  1:
    label: "现象与指标 (Symptom & Metric)"
    node_types: ["现象", "指标", "故障", "metric", "incident", "fact"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "根因与推演 (Root-Cause & Hypothesis)"
    node_types: ["根因", "假说", "推演", "hypothesis", "note"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "排查与权宜 (Workaround & Probe)"
    node_types: ["排查", "权宜", "实验", "workaround", "idea"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "架构决议 (ADR & Milestone)"
    node_types: ["决议", "里程碑", "修复", "decision", "milestone", "outcome"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "架构规范 (Architectural Invariant)"
    node_types: ["规范", "红线", "铁律", "guideline", "principle"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将技术讨论、系统架构选型（ADR）或线上故障根因排查（RCA）归类为以下中文语义节点（同时兼容英文标签）：
  - [现象] / [指标] / [故障] / [metric] / [incident] (Layer 1): 压测指标、线上故障时间线与客观监控现象。
  - [根因] / [假说] / [hypothesis] (Layer 2): 根因分析（RCA）、瓶颈归因与架构演进推演。
  - [排查] / [权宜] / [workaround] (Layer 3): 临时绕过方案、排查路径或待压测设想（默认标记为 folded）。
  - [决议] / [里程碑] / [decision] / [milestone] (Layer 4): 正式敲定的架构决议、修复方案与上线里程碑。
  - [规范] / [红线] / [guideline] / [principle] (Layer 5): 团队长期遵守的架构红线与工程规范（存入 principles/*.md）。
"#;

/// The principles file `Vault::init` writes: the set's frontmatter and title, no principle yet.
/// `distill_principle` appends to it.
pub const EMPTY_PRINCIPLES_MD: &str = r##"---
principles_set: "core-principles"
mode: "decision_os"
---

# 核心经验与决策原则库
"##;

/// The one starter case `Vault::init` writes into a new workspace: a premise that a decision
/// depends on, then evidence that falsifies it, with the resulting `falsified` / `stale` statuses
/// already applied (the same ones `keystave_invalidate` would write). `{{TODAY}}` becomes the
/// local date of the init and `{{MODE}}` the vault's default mode; the English node types resolve
/// in every built-in mode.
pub const TUTORIAL_CASE_ID: &str = "getting-started";
pub const TUTORIAL_CASE_MD: &str = r##"---
case_id: "getting-started"
title: "上手示例：前提被推翻之后"
mode: "{{MODE}}"
track: "Getting-Started"
tags: ["tutorial"]
status: "active"
summary: "一条决策依赖的前提被新证据证伪后，前提标为 falsified，决策自动变为 stale（待复核）。读完可直接删除本文件。"
---

# 上手示例：前提被推翻之后

每个 `- [类型] #编号` 行是画布上的一个节点；缩进的 `<- supports:`、`<- depends_on:`、`! falsifies:` 是带方向和极性的因果边。

## 一条决策和它依赖的前提
- [fact] #gs-quote @{{TODAY}} @供应商 报价每月 2 万元，承诺下周交付
- [idea] #gs-premise @{{TODAY}} @供应商 (falsified @{{TODAY}}) 前提：供应商能按期交付
  - <- supports: #gs-quote
- [decision] #gs-plan @{{TODAY}} (stale) 决定：按下周交付排上线计划
  - <- depends_on: #gs-premise

## 新证据推翻了前提
- [fact] #gs-delay @{{TODAY}} @供应商 来信：交付推迟一个月
  - ! falsifies: #gs-premise

前提 `#gs-premise` 没有被删除，而是标为 falsified；依赖它的决策 `#gs-plan` 随之变为 stale，等你复核。拖动底部时间轴可以回看证伪之前的状态。外部 Agent 通过 MCP 调用 `keystave_invalidate` 会得到同样的结果。

这是示例文件，可以随时删除。
"##;
