pub const KEYSTAVE_DIR_GITIGNORE: &str = r#"# >>> keystave managed
# Keystave derived SQLite index, WAL, local BYOK config, backups & assistant transcripts
graph.sqlite
graph.sqlite-shm
graph.sqlite-wal
vectors.sqlite
vectors.sqlite-shm
vectors.sqlite-wal
source-vectors.sqlite
source-vectors.sqlite-shm
source-vectors.sqlite-wal
organizer-vectors.sqlite
organizer-vectors.sqlite-shm
organizer-vectors.sqlite-wal
*.lock
config.toml
secrets.enc
secrets.toml
tray-config.json
projects.json
agent-sessions/
plugin-state.json
organizer-queue.json
.backup/
.trash/
.DS_Store
# <<< keystave managed
"#;

pub const DEFAULT_CONFIG_TOML: &str = r#"# Keystave Vault Configuration
schema = 1

[vault]
default_mode = "decision_os"
default_theme = "studio"
default_camera = "2.5d"

[router]
enabled = false
provider = "ollama"
model = ""
models = []
base_url = "http://127.0.0.1:11434/v1"
"#;

/// The principles file `Vault::init` writes: the set's frontmatter and title, no principle yet.
/// `distill_principle` and `keystave_upsert` append to it.
pub const EMPTY_PRINCIPLES_MD: &str = r##"---
principles_set: "core-principles"
---

# 核心经验与决策原则库
"##;

/// The one starter case `Vault::init` writes into a new workspace: a premise that a decision
/// depends on, then evidence that falsifies it, with the resulting `falsified` / `stale` statuses
/// already applied (the same ones `keystave_invalidate` would write). `{{TODAY}}` becomes the
/// local date of the init; the core node kinds resolve in every mode.
pub const TUTORIAL_CASE_ID: &str = "getting-started";
pub const TUTORIAL_CASE_MD: &str = r##"---
case_id: "getting-started"
title: "上手示例：前提被推翻之后"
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
