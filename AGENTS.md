# AGENTS.md

> **Keystone (拱顶石)** — **The Local-First Bi-Temporal Case Vault & Causal Memory for Agents, with Cinematic `wgpu` 2D/2.5D/3D Timeline Workbench for Humans.**  
> Core Paradigm: **Agent-Driven Structuring & Recall, Native `wgpu`-Driven 2D/2.5D/3D Bi-Temporal Observability.**  
> Synthesis Formula: **Basic Memory (Zero-Friction `.md` + SQLite) + Discourse Graph (Polarized Causal Edges) + Graphiti (Bi-Temporal Non-Destructive Invalidation) + Aeon Timeline (Multi-Mode + `@Entity` Threads) + Pure Rust `wgpu` 120fps 2D/2.5D/3D Workbench.**

本文件是 Keystone 仓库的**全局最高权威工程宪章与文档子系统总路由（Master Router）**。任何在此仓库工作的 Agent 或开发者在修改代码、调整样式或推进新特性前，必须首先遵守本文件的全局不变量，并按 **§4 任务意图路由表** 查阅对应的 `docs/*` 子系统规范与 [`DESIGN.md`](file:///Users/x/Workspace/keystone/DESIGN.md)。

---

## 1. 产品定位与非目标 (Product & Non-Goals)

### What Keystone IS
- **面向 Agent 读写的双时态结构化案卷与因果记忆库（Bi-Temporal Case Vault & Causal Memory）**：支持 **三层认知漏斗（`sources/*.md` 长期自由随写与讨论落档 $\rightarrow$ `cases/*.md` 结构化双时态因果卷宗 $\rightarrow$ `principles/*.md` 跨案卷经验原则）**。每个因果节点携带**发生时间（`event_time`）+ 认知生命周期（`recorded_at / invalidated_at`）**、**参与实体（`@entity`）**、**原始来源溯源（`@source`）**与**正负极性因果边（`<- causes` / `! falsifies`）**，直接落盘为本地 Markdown 并 `<5ms` 同步至 SQLite。
- **游戏/电影级 2D / 2.5D / 3D 双时态时空观察台（Native `wgpu` Timeline Workbench）**：以 **Editorial Obsidian** 设计语言（融合 Claude 温暖人文排版与黑曜石精密工作台）包裹 120fps 空间画布，支持 2D 工作流蓝图、2.5D 等轴测拟物建筑沙盘、3D 时空走廊、双时态时间回溯（Time-Travel Scrubber）与 `what-if/*` 平行世界线推演。
- **多项目主权隔离与本地优先（Multi-Project Local-First Sovereignty）**：每个项目拥有完全独立的 `<project_id>/` Vault 目录（含各自独立的 `sources/`、`cases/`、`principles/` 与 `.keystone/graph.sqlite`），Git 友好、离线可用，删掉 SQLite 后可随时通过 `ks rebuild` 100% 无损重建。
- **双通道接入（External MCP + Built-in BYOK Workbench）**：既是挂载到 Claude Code (`cc`)、Codex CLI、Cursor 的零配置无头 MCP 守护进程，也是内嵌常驻双模因果助理面板的 Tauri v2 桌面端。

### What Keystone is NOT (严禁越界)
- ❌ **不做死板的静态规则编译器（No Strict SQL Linter）与阻塞式弹窗审批**：严禁编写脆弱的 SQL 规则断言去硬拦截用户写入；所有日常归档默认直接落盘 `.md`，通过 `mutation_log` 与 Git 一键 Undo 兜底。
- ❌ **不做虚荣无向双链（No Meaningless `[[Backlinks]]`）**：图谱中的每一条边必须具备明确的因果方向与正负极性（正向 `causes/supports/depends_on/links` 或反向 `falsifies/supersedes`）。
- ❌ **不做手动连线与富文本排版工具栏**：严禁实现字号/颜色/排版工具栏；节点由 4 种确定性布局算法自动排布，同时支持用户全模式 1:1 自由拖拽微调并自动持久化。
- ❌ **不使用系统原生弹窗（No Native Prompts/Alerts）**：严禁调用 `window.prompt`、`window.confirm` 或 `window.alert`；所有新建随写/卷宗/项目与设置交互必须使用自定义 Modal 组件。

---

## 2. 仓库拓扑与模块边界 (Workspace Topology)

```text
keystone/
├── AGENTS.md                     # 【全局权威宪章 + 意图总路由】（本文件）
├── DESIGN.md                     # 【视觉与设计系统最高权威】Editorial Obsidian 色板、字阶、圆角、间距与基础组件契约
├── Cargo.toml                    # Rust Workspace 根配置
├── pnpm-workspace.yaml           # 前端外围 HUD 与桌面端配置
├── crates/
│   ├── keystone-core/            # 核心无头库 (零 UI/wgpu 依赖)：AST 解析/织入、SQLite 图+FTS5+Entity+Source、3D 布局、Mode、BYOK
│   ├── keystone-renderer/        # 纯血 Rust wgpu 渲染引擎：多项目工作台状态机、相机矩阵、双时态 Scrubber、WGSL 管线
│   └── ks/                       # CLI 与 MCP Server 二进制入口 (`ks init`, `ks mcp`, `ks status`, `ks rebuild`, `ks undo`)
├── apps/
│   └── desktop/                  # Tauri v2 桌面工作台
│       ├── src/                  # Editorial Obsidian 外围 HUD、空间画布、三态纯文档+AI 助理抽屉、零渐变计时器时间轴
│       └── src-tauri/            # Tauri 宿主层：内嵌 `dist/workbench-bundle.js` 并桥接 `keystone-renderer` 与 `keystone-core`
└── docs/                         # 模块化子系统规范、样式与动效补充、回归门禁与高频踩坑手册
```

### 模块依赖铁律
1. **`keystone-core` 零图形/UI 依赖**：`crates/keystone-core` 严禁依赖 `wgpu` 或 `tauri`，保持纯正无头（Headless）库形态。
2. **前端构建内嵌顺序铁律**：`apps/desktop/src-tauri/src/main.rs` 通过 `include_str!("../../dist/workbench-bundle.js")` 静态内嵌前端产物。**任何时候修改了 `apps/desktop/src/*`，必须先运行 `pnpm --filter @keystone/desktop run build`，再运行 `cargo test` 或 `cargo clippy`**。
3. **双端 HUD 模板同步铁律**：修改核心 HUD 容器、Modal 弹窗结构或关键 DOM ID 时，必须同步更新 [`apps/desktop/src-tauri/src/main.rs`](file:///Users/x/Workspace/keystone/apps/desktop/src-tauri/src/main.rs) 与 [`apps/desktop/src/WorkbenchHud.ts`](file:///Users/x/Workspace/keystone/apps/desktop/src/WorkbenchHud.ts)。

---

## 3. 全局核心架构不变量 (Global Invariants)

1. **三层认知漏斗与多项目路径隔离（Three-Tier Funnel & Project Isolation）**
   - `sources/*.md`（长期自由随写/会议纪要，不污染画布，通过 `- @source: sources/<file>.md#L<start>-L<end>` 溯源）$\rightarrow$ `cases/*.md`（结构化因果卷宗，驱动 2D/3D 画布）$\rightarrow$ `principles/*.md`（跨案卷经验原则库）。
   - 每个项目拥有独立 `<project_id>/` Vault 根目录：UI 展示路径统一带项目前缀（`<active_project_id>/cases/<slug>.md`），后端 IPC 参数 `rel_path` 传相对当前项目根的 `cases/<slug>.md` 或 `sources/<slug>.md`。
2. **双时态非破坏性证伪与级联 `stale` 传导（Bi-Temporal Non-Destructive Invalidation）**
   - `keystone_invalidate` 推翻旧假说或旧决定时，**严禁物理删除该节点**，必须保留节点并标为 `'falsified'`（记录 `invalidated_at`），插入 `--[FALSIFIES]->` 负极性边，同时沿正向边向下游递归将依赖节点自动更新为 `'stale'`（待复核）。
3. **无损往返 AST 织入与 `<5ms` 同步 + 一键 Undo**
   - 织入新节点时保持 YAML Frontmatter 字段顺序、行内 `@时间` / `@实体` / `@source` 锚点及用户原有章节注释 100% 无损，每次写入在 `mutation_log` 记录逆向快照，`<5ms` 完成 SQLite（`WAL` 模式 + `busy_timeout = 5000`）增量同步。
4. **高信噪比混合召回（`keystone_recall`）与沙盒分支隔离（`what-if/*`）**
   - 召回结合 FTS5、`@entity` 轨迹、`as_of_time` 历史认知切片与 `principles/*.md` 关联，默认过滤 `(folded)` 草稿。`what-if/*` 分支仅在 SQLite 分支层推演，绝不直接改写主线 `.md`。
5. **视觉、抽屉与时间轴全局底线**
   - 视觉 Token（色板、字阶、圆角、间距、组件）以 [`DESIGN.md`](file:///Users/x/Workspace/keystone/DESIGN.md) 为最高权威；UI 框架严禁系统 Emoji，底部时间轴（`#aeon-scrubber-dock`）严禁任何 CSS 渐变。
   - 左侧导航栏必须通过 `#obsidian-ribbon` 拆分为 `项目文档`、`实体脉络`、`变更历史` 三个独立全高 Tab，严禁混排。
   - 右侧文档抽屉（`#obsidian-editor-pane`）宽度统一收敛在 `--drawer-w`（默认 `560px`，可拖拽 `300px–920px`），把手伸缩只动 `translateX`，**`width` 绝不参与 CSS `transition`**，杜绝文本重排抖动。

---

## 4. 任务意图路由表 (Intent-Based Subsystem Router)

在开始任何编码、重构或修 Bug 前，Agent **必须根据当前任务意图先阅读对应的权威子系统文档**：

| 当前任务意图 / 修改范围 | 必读权威文档（按优先级排序） | 核心覆盖内容 |
| :--- | :--- | :--- |
| **🎨 视觉色板、字体字阶、圆角间距、弹窗/按钮/输入框基础样式** | 1. [`DESIGN.md`](file:///Users/x/Workspace/keystone/DESIGN.md) *(最高权威)*<br>2. [`docs/ui-motion-and-styling.md`](file:///Users/x/Workspace/keystone/docs/ui-motion-and-styling.md) *(工程补充)* | Editorial Obsidian 色板 (`#08080a`~`#242320` + `#faf9f5`)、组件 YAML Token、内嵌路径前缀槽 `.ks-input-affix-wrap` |
| **✨ Tab 切换过渡、自定义下拉框与 Portal 菜单、Hover 滑动胶囊、相机缩放弹簧** | 1. [`docs/ui-motion-and-styling.md`](file:///Users/x/Workspace/keystone/docs/ui-motion-and-styling.md)<br>2. [`DESIGN.md`](file:///Users/x/Workspace/keystone/DESIGN.md) | `.ks-doc-kind-slider` 滑块、`0fr->1fr` 折叠、`#ks-custom-select-portal`、`.ks-menu-hover-pill`、对数临界阻尼缩放弹簧 |
| **🖥️ 桌面工作台布局、左侧三 Tab 导航、2D/2.5D/3D 画布、右侧文档/AI 抽屉、Tauri IPC** | 1. [`docs/gui-workbench.md`](file:///Users/x/Workspace/keystone/docs/gui-workbench.md)<br>2. [`docs/pitfalls-and-lessons.md`](file:///Users/x/Workspace/keystone/docs/pitfalls-and-lessons.md) | 五大交互域拓扑、顶栏合体按钮、2.5D 地面层一体倾斜、节点 1:1 自由拖拽、`--drawer-w` 抽屉、全量 IPC 契约 |
| **🗂️ Markdown AST 解析/织入、`sources/cases/principles` 存储、SQLite DDL、文件同步** | 1. [`docs/storage-and-ast.md`](file:///Users/x/Workspace/keystone/docs/storage-and-ast.md) | 多项目独立 Vault 结构、双时态+`@entity`+`@source`+正负极性边语法、8 张 SQLite 核心表与 `<5ms` 同步 |
| **🔌 MCP Tools 协议、CLI 命令、`keystone_recall` 召回、证伪级联传导、BYOK 路由** | 1. [`docs/mcp-and-context.md`](file:///Users/x/Workspace/keystone/docs/mcp-and-context.md) | 5 大 MCP Tools JSON Schema、`as_of_time` 双时态 SQL 查询、Recursive CTE 下游 `stale` 传导 |
| **🧭 领域模式配置（`.keystone/modes/*.yml`）与 5 层节点分类映射** | 1. [`docs/mode-schemas.md`](file:///Users/x/Workspace/keystone/docs/mode-schemas.md) | `decision_os` / `narrative_engine` / `adr_architect` 三大内置 Mode 与 `Layer 1~5` 几何映射 |
| **🏛️ 总体架构理解、跨模块重构、新成员 Onboarding** | 1. [`docs/blueprint.md`](file:///Users/x/Workspace/keystone/docs/blueprint.md)<br>2. [`docs/README.md`](file:///Users/x/Workspace/keystone/docs/README.md) | 四大先驱基因融合、三层系统架构图、`crates/*` 与 `apps/desktop` 模块职责拆解 |
| **🐛 修复 UI 裁剪/错位/抖动 Bug、排查构建或测试失败、跑回归门禁** | 1. [`docs/pitfalls-and-lessons.md`](file:///Users/x/Workspace/keystone/docs/pitfalls-and-lessons.md) | M1/M2/M3 永久自动化门禁矩阵 + **十大高频反复踩坑记录与标准工程解法** |

---

## 5. 研发闭环铁律：保持子系统最新 & 自动智能 Commit

### 5.1 子系统文档同步演进规则（Keep Subsystem Docs Up-to-Date）
- **禁止文档腐化**：每当任务中新增或修改了架构不变量、AST/SQLite 结构、MCP/Tauri IPC 接口、UI 组件/过渡动效范式，或者排查解决了新的典型工程坑位，Agent **必须在同一次任务中主动更新对应的 `docs/*.md`（若涉及基础设计 Token 或组件规范则同步更新 [`DESIGN.md`](file:///Users/x/Workspace/keystone/DESIGN.md)，涉及全局顶层规则或路由则同步更新 [`AGENTS.md`](file:///Users/x/Workspace/keystone/AGENTS.md)）**。
- **单一事实源原则**：全局规则写进 `AGENTS.md`，视觉 Token 写进 `DESIGN.md`，动效补充写进 `docs/ui-motion-and-styling.md`，踩坑经验写进 `docs/pitfalls-and-lessons.md`，各模块契约写进对应专篇，避免跨文件重复粘贴大段实现细节。

### 5.2 修改后自动智能 Commit 规则（Auto Smart Git Commit）
- **验证通过后自动提交**：每完成一项用户请求的代码或文档修改，并在全部相关验证门禁（见 §6 命令）通过后，Agent **必须自动执行智能 Git Commit**，无需等待用户额外提醒。
- **智能 Commit 规范**：
  1. 先运行 `git status` 与 `git diff --stat` 检查变更范围，仅暂存与当前任务相关的源码、测试、前端构建产物（`apps/desktop/dist/workbench-bundle.js`，因 `main.rs` 编译期通过 `include_str!` 依赖）及同步更新的文档，严禁提交临时调试文件、日志或密钥。
  2. 根据变更性质自动生成结构化、语义清晰的 Conventional Commit 消息：
     - `feat(<scope>): <简明特性概述>`（如 `feat(desktop): ...`、`feat(core): ...`）
     - `fix(<scope>): <问题根因与修复概述>`
     - `docs(<scope>): <文档或规范子系统更新概述>`
     - `refactor(<scope>): <重构概述>`
  3. 若单次任务包含多个正交逻辑单元，可按逻辑单元拆分为多个原子 Commit，保持 Git 历史清晰可回溯。

---

## 6. 常用开发与验证门禁命令 (Verification Commands)

```bash
# 1. 前端打包、类型检查与测试（改 apps/desktop/src/* 后必须先执行 build！）
pnpm --filter @keystone/desktop run build
pnpm --filter @keystone/desktop typecheck
pnpm --filter @keystone/desktop test

# 2. Rust 核心、wgpu 渲染器、Tauri 宿主与 CLI/MCP 格式化、零警告静态检查与全量测试
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

# 3. CLI & MCP 本地调试
cargo run -p ks -- init ./my-vault
cargo run -p ks -- status --vault ./my-vault
cargo run -p ks -- rebuild --vault ./my-vault
cargo run -p ks -- undo --vault ./my-vault
cargo run -p ks -- mcp --vault ./my-vault
```

---

## 7. 全局禁忌清单 (Global Don'ts)

- **Don't** 引入阻塞式的“提交前静态规则报错拦截”或强制用户在 GUI 点击 `Approve` 才能写入 `.md`。
- **Don't** 在推翻旧节点（`keystone_invalidate`）时直接从 `.md` 或 SQLite 中物理删除该节点。
- **Don't** 调用系统原生 `window.prompt` / `confirm` / `alert`，或在 UI 框架中使用系统彩色 Emoji。
- **Don't** 在底部时间轴中使用任何 CSS 渐变（`linear-gradient` / `radial-gradient`），或在画布左下角放置与右侧抽屉重复的浮动预览卡片。
- **Don't** 将左侧栏的「项目文档」、「实体脉络」、「变更历史」混排在同一个列表中。
- **Don't** 对右侧文档抽屉（`#obsidian-editor-pane`）的 `width` 属性添加 CSS `transition`，或使用 `box-shadow: none` 与含 `inset` 的复合阴影做过渡。
- **Don't** 将自定义下拉菜单直接作为 `position: absolute` 子元素塞进带 `overflow` 裁剪的 `.obsidian-topbar`（必须使用 `document.body` Portal）。
- **Don't** 在修改 `apps/desktop/src/*` 后跳过 `pnpm --filter @keystone/desktop run build` 直接运行 `cargo test`。
- **Don't** 在 `config.toml` 或代码中硬编码明文 API Keys（仅存环境变量名 `api_key_env`，保持 100% 本地 Ollama 离线可用性）。
