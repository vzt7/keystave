pub const VAULT_GITIGNORE: &str = r#"# Keystave derived SQLite index, WAL, local BYOK config & assistant transcripts
.keystave/graph.sqlite
.keystave/graph.sqlite-shm
.keystave/graph.sqlite-wal
.keystave/*.lock
.keystave/config.toml
.keystave/projects/*/.keystave/config.toml
.keystave/agent-sessions/
.keystave/projects/*/.keystave/agent-sessions/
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

pub const MODE_SELF_MASTERY_YML: &str = r#"id: "self_mastery"
name: "知行破局 · 习惯与心智重塑 (Self Mastery)"
description: "攻克自身弱点、改掉坏习惯、刻意练习某项能力，走“抓痛点→找盲区→做小步实验→内化习惯”的破局闭环。"
entity_label: "习惯/技能/触发场景"

layers:
  1:
    label: "痛点与触发 (Pain Point)"
    node_types: ["痛点", "症结", "经历", "事实", "fact", "trigger"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "认知盲区 (Blind Spot)"
    node_types: ["盲区", "归因", "觉察", "思考", "note", "reflection"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "最小实验 (Micro Experiment)"
    node_types: ["实验", "尝试", "闪念", "纠结", "idea", "impulse"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "反馈验证 (Validation)"
    node_types: ["验证", "复盘", "抉择", "蜕变", "decision", "outcome", "practice"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "行为内化 (Internalization)"
    node_types: ["内化", "心法", "原则", "principle", "mindset"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将个人能力进阶、习惯重塑与心智破局归类为以下中文语义节点：
  - [痛点] / [fact] (Layer 1): 反复掉坑的行为表现、情绪失控触发点或技能卡点。
  - [盲区] / [note] (Layer 2): 深挖背后的认知偏差、逃避心理或底层能力短板。
  - [实验] / [idea] (Layer 3): 设计的最小破局动作与刻意练习方案（默认标记为 folded）。
  - [验证] / [decision] (Layer 4): 实践后的真实正负反馈与有效动作定型。
  - [内化] / [principle] (Layer 5): 验证有效后固化的个人行为算法与肌肉记忆（存入 principles/*.md）。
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

pub const MODE_RELATIONSHIP_BOND_YML: &str = r#"id: "relationship_bond"
name: "观人于微 · 关系经营与识人 (Relationship & Trust)"
description: "通过长期的言行细节看清品性底色，在伴侣、挚友、重要合作者之间把控交往分寸与边界。"
entity_label: "人物/圈层/关系阶段"

layers:
  1:
    label: "言行细节 (Deed & Word)"
    node_types: ["言行", "交集", "往事", "fact", "event"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "品性底色 (Character & Motive)"
    node_types: ["底色", "诉求", "心结", "体悟", "bond", "note"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "试探与磨合 (Friction & Signal)"
    node_types: ["磨合", "试探", "信号", "轶事", "memory", "idea"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "交往分寸 (Boundary & Pact)"
    node_types: ["分寸", "边界", "默契", "约定", "转折", "decision", "outcome"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "识人相处经 (Wisdom of People)"
    node_types: ["识人经", "相处之道", "家风", "principle", "heritage"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将人际识人、亲密关系磨合或重要人脉往来归类为以下中文语义节点：
  - [言行] / [fact] (Layer 1): 某人在具体事件中的原话、履约表现与相处细节。
  - [底色] / [note] (Layer 2): 从言行折射出的真实品性、核心诉求、软肋或心结。
  - [磨合] / [idea] (Layer 3): 交往中的一次试探、分歧碰撞或关系微妙信号（默认标记为 folded）。
  - [分寸] / [decision] (Layer 4): 由此确立的交往边界（深交、止损、保持距离或达成默契）。
  - [识人经] / [principle] (Layer 5): 跨具体人物沉淀下来的看人铁律与相处智慧（存入 principles/*.md）。
"#;

pub const MODE_KINSHIP_CHRONICLE_YML: &str = r#"id: "kinship_chronicle"
name: "家族寻根 · 口述史与人物立传 (Family Chronicle)"
description: "抢救式记录长辈口述历史、老照片史料、考证家族疑云、梳理几代人迁徙与命运脉络。"
entity_label: "家人/辈分/故地"

layers:
  1:
    label: "口述与史料 (Oral History)"
    node_types: ["口述", "史料", "往事", "交集", "event", "fact"]
    default_folded: false
    mesh_shape: "sphere"
    elevation_offset: 0.0
  2:
    label: "世系与渊源 (Lineage & Origin)"
    node_types: ["渊源", "世系", "心结", "体悟", "bond", "note"]
    default_folded: false
    mesh_shape: "octahedron"
    elevation_offset: 1.0
  3:
    label: "传闻与疑云 (Unverified Lore)"
    node_types: ["疑云", "轶事", "未言", "memory", "idea"]
    default_folded: true
    mesh_shape: "capsule"
    elevation_offset: -0.5
  4:
    label: "考证与转折 (Verified Milestone)"
    node_types: ["考证", "转折", "约定", "turning_point", "decision", "outcome"]
    default_folded: false
    mesh_shape: "monolith"
    elevation_offset: 2.0
  5:
    label: "门风与家训 (Family Heritage)"
    node_types: ["家训", "家风", "相处之道", "heritage", "principle"]
    default_folded: false
    mesh_shape: "hex_prism"
    elevation_offset: 3.0

structuring_guide: |
  将家族长辈口述史、世系渊源或家族重大变迁归类为以下中文语义节点（同时兼容英文标签）：
  - [口述] / [往事] / [event] (Layer 1): 长辈亲口讲述的旧事、老照片书信史料或家族迁徙事件。
  - [渊源] / [心结] / [bond] (Layer 2): 血脉辈分关系、家族兴衰来龙去脉与历史背景剖析。
  - [疑云] / [轶事] / [memory] (Layer 3): 不同长辈说法不一的细节、待核实的家族传闻（默认标记为 folded）。
  - [考证] / [转折] / [decision] (Layer 4): 交叉印证后确认的家族关键历史节点与命运分水岭。
  - [家训] / [家风] / [principle] (Layer 5): 几代人沉浮凝练出的门风家训与处世遗训（存入 principles/*.md）。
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

/// Canvas theme files `Vault::init` wrote before theme schema 1. Existing vaults still contain them;
/// the canvas theme catalog skips a byte-identical copy and migrates an edited one.
pub const LEGACY_V0_THEME_TEMPLATES: [&str; 7] = [
    THEME_MAQUETTE_YML,
    THEME_GLASS_YML,
    THEME_TABLETOP_YML,
    THEME_TERRAIN_YML,
    THEME_TVA_TIMELINE_YML,
    THEME_BLUEPRINT_CAD_YML,
    THEME_OUTER_WILDS_STARS_YML,
];

pub const THEME_TVA_TIMELINE_YML: &str = r##"id: "tva_timeline"
name: "TVA Sacred Timeline (暗黑金线)"
background_color: "#0A0B0E"
positive_edge_color: "#F5A623"
negative_edge_color: "#FF3B30"
"##;

pub const THEME_BLUEPRINT_CAD_YML: &str = r##"id: "blueprint_cad"
name: "Architectural Blueprint (工程蓝图)"
background_color: "#0F2537"
positive_edge_color: "#38BDF8"
negative_edge_color: "#FB7185"
"##;

pub const THEME_OUTER_WILDS_STARS_YML: &str = r##"id: "outer_wilds_stars"
name: "Outer Wilds Rumor Map (深空星图)"
background_color: "#090D16"
positive_edge_color: "#34D399"
negative_edge_color: "#F97316"
"##;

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
