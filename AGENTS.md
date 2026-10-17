# AGENTS.md

> **Keystone (拱顶石)** — **The Local-First Bi-Temporal Case Vault & Causal Memory for Agents, with Cinematic `wgpu` 2D/2.5D/3D Timeline Workbench for Humans.**  
> Core Paradigm: **Agent-Driven Structuring & Recall, Native `wgpu`-Driven 2D/2.5D/3D Bi-Temporal Observability.**  
> Synthesis Formula: **Basic Memory (Zero-Friction `.md` + SQLite) + Discourse Graph (Polarized Causal Edges) + Graphiti (Bi-Temporal Non-Destructive Invalidation) + Aeon Timeline (Multi-Mode + `@Entity` Threads) + Pure Rust `wgpu` 120fps 2D/2.5D/3D Workbench.**

本文件是 Keystone 仓库的长期工程规范与 Agent 协作宪章。任何在此仓库工作的 Agent 或开发者在修改代码、设计接口或推进里程碑前，必须遵守本规范。

---

## 1. 产品定位与非目标 (Product & Non-Goals)

### What Keystone IS
- **面向 Agent 读写的双时态结构化案卷与因果记忆库（Bi-Temporal Case Vault & Causal Memory）**：用自然语言与 Agent 对话，自动将碎片信息归类拆解为结构化节点（`Fact 事实/设定`、`Note 推演/脉络`、`Idea 草稿/想法`、`Decision 决定/行动`、`Principle 经验/原则`），带上**双时态时间戳（发生时间 `event_time` + 认知时间 `recorded_at / invalidated_at`）**、**参与实体（`@entity`）**与**正负极性因果边（`<- causes` / `! falsifies`）**，**直接落盘为本地 Markdown 并同步至 SQLite**，让 Agent 写得规范、读得精准。
- **游戏/电影级 2D / 2.5D / 3D 双时态时空观察台（Native `wgpu` Timeline Workbench）**：基于纯血 Rust `wgpu` 渲染管线 + 离屏 Canvas 纹理贴片，将案卷时间线、人物/实体轨迹光带（Entity Threads）、双时态认知回溯（Time-Travel Scrubber）与 `what-if/*` 平行推演分支以 **120fps 零延迟** 自动渲染成可交互的多维画布（支持 2D 蓝图、2.5D 等轴测战术沙盘、3D 时空星图走廊一键丝滑变形与多主题切换）。
- **本地优先与绝对主权（Local-First & Data Sovereignty）**：底层存储完全基于人类可读的本地 Markdown（`cases/*.md`, `principles/*.md`）与 SQLite 派生图/全文索引（`.keystone/graph.sqlite`），Git 友好、离线可用、删掉数据库后可随时从 `.md` 100% 重建。
- **双通道接入（External MCP + Built-in BYOK Workbench）**：既是挂载到 Claude Code (`cc`)、Codex CLI、Cursor 的零配置无头 MCP 守护进程，也是自带 BYOK 路由与三维时空画布的 Tauri v2 桌面端。

### What Keystone is NOT (严禁越界)
- ❌ **不做死板的静态规则编译器（No Strict SQL Linter）与阻塞式弹窗审批**：严禁编写脆弱的 SQL 规则断言去硬拦截用户写入；严禁要求用户每次聊天归档都像审 PR 一样去点 `Approve`。经验与原则（`principles/*.md`）仅在 `keystone_recall` 时作为高优先级 Context 召回给 Agent，所有日常归档**默认直接落盘 `.md`**（通过 Git 与 `mutation_log` 一键 Undo 兜底）。
- ❌ **不做虚荣无向双链（No Meaningless `[[Backlinks]]`）**：图谱中的每一条边必须具备明确的因果方向与正负极性（正向支撑 `causes/supports/depends_on/links` 或反向证伪 `falsifies/supersedes`）。
- ❌ **不做手动连线与富文本排版工具栏**：严禁实现字号/颜色/排版工具栏；严禁要求用户手动连线，节点默认由 4 种确定性布局算法自动排布，同时支持用户自由拖拽微调节点位置并自动持久化。
- ❌ **不做碎片知识剪藏库**：不实现网页书签、稍后读、非结构化剪藏功能。

---

## 2. 仓库拓扑与模块边界 (Workspace Topology)

项目采用 **Cargo Workspace + pnpm Monorepo** 结构，严格隔离数据图内核、原生 `wgpu` 渲染引擎、CLI/MCP 协议层与桌面端外围 HUD：

```text
keystone/
├── AGENTS.md                     # 长期工程宪章与全局规范（本文件）
├── Cargo.toml                    # Rust Workspace 根配置
├── pnpm-workspace.yaml           # 前端外围 HUD 与桌面端配置
├── crates/
│   ├── keystone-core/            # 核心无头库：双时态 Markdown AST 解析/直写、SQLite 图+FTS5+Entity 引擎、三维布局计算、Mode 引擎、BYOK 路由
│   ├── keystone-renderer/        # 纯血 Rust wgpu 渲染引擎：2D/2.5D/3D 相机状态机、双时态 Scrubber、WGSL 光轨/粒子/Bloom/DOF 管线、纹理图集
│   └── ks/                       # CLI 与 MCP Server 二进制入口 (`ks init`, `ks mcp`, `ks status`, `ks rebuild`, `ks undo`)
├── apps/
│   └── desktop/                  # Tauri v2 桌面工作台
│       ├── src/                  # 克制外围 UI、2D工作流/2.5D拟物沙盘画布、固定宽度纯文档抽屉、零渐变计时器时间轴
│       └── src-tauri/            # Tauri 宿主层：多项目管理、挂载 `keystone-renderer` 并桥接 `keystone-core` IPC 事件流
└── docs/                         # 架构蓝图、基线门禁与实战经验参考、细粒度子系统规范
```

### 依赖铁律
1. **`keystone-core` 零图形/UI 依赖**：`crates/keystone-core` 严禁依赖 `wgpu` 或 `tauri`，必须保持纯正的轻量无头（Headless）库形态，供 `crates/ks` CLI/MCP 独立极速运行。
2. **外围克制与画布高表现力分离**：
   - 外围 UI（顶栏、左侧项目与实体导航、右侧纯文档抽屉、底部零渐变计时器时间轴、设置弹窗）保持克制、简洁、高对比度的精密工具感。
   - 中央画布支持 **2D 节点端口流程图** 与 **2.5D/3D 低多边形拟物建筑沙盘**，通过统一世界坐标仿射变换消除缩放文字抖动，并通过 2.5D 地面仿射矩阵实现底层文档范围与顶部信息栏的一体倾斜。
3. **Mode 无关内核**：`keystone-core` 的图引擎与三维坐标算法只认抽象有向属性图（Property DAG）与 5 层分类模型（`Layer 1~5`），具体业务语义（商业复盘 / 小说叙事 / 架构演进）一律由 `.keystone/modes/*.yml` 驱动。

---

## 3. 核心架构不变量 (Non-Defaults & Invariants)

1. **双层存储主权与 `<5ms` 直接落盘同步**
   - `cases/*.md` 与 `principles/*.md` 是唯一人类可读真相源（Source of Truth）；`/.keystone/graph.sqlite` 是实时派生索引（含关系图、`node_entities` 实体表与 FTS5 全文检索表）。
   - Agent 调用 `keystone_upsert` 时**默认直接写入 `.md` 文件**，同时在 `mutation_log` 表记录逆向快照以支持 `ks undo` 或 GUI 一键撤销，并在 **`<5ms`** 内完成 AST 解析与 SQLite 事务同步。
   - 删掉 `/.keystone/graph.sqlite` 后，执行 `ks rebuild` 必须能从 Markdown 文件无损、确定性地 100% 重建全部 SQLite 表。
2. **双时态非破坏性证伪与级联 `stale` 传导（Bi-Temporal Non-Destructive Invalidation）**
   - 每个节点同时维护发生时间（`event_time`）与认知生命周期（`recorded_at`、`invalidated_at`）。
   - 当 `keystone_invalidate` 推翻旧假说或旧决定时，**严禁物理删除该节点**，必须保留节点并将其状态标为 `'falsified'`（记录 `invalidated_at`），插入负极性边 `--[FALSIFIES]->`，同时沿 SQLite 的正向 `CAUSES` / `SUPPORTS` / `DEPENDS_ON` 边向下游递归传播，将受影响节点的 `status` 从 `'active'` 自动更新为 `'stale'`（待复核）。
3. **无损往返 AST 织入（Lossless Round-Trip Serialization）**
   - 反向将新节点织入 Markdown 时，必须保持 YAML Frontmatter 字段顺序稳定、行内 `@时间` 与 `@实体` 锚点规范、语义列表缩进规范（2 空格），且不得破坏用户在案卷中已有的章节标题与自由段落注释。
4. **高信噪比混合上下文召回（High-SNR Context Recall）**
   - `keystone_recall` 必须结合 SQLite FTS5 全文检索、`@entity` 实体过滤、标签匹配与图上下游遍历（支持传入 `as_of_time` 进行历史时间切片回溯），默认过滤 `(folded)` 的 `Layer 3 (Idea/Draft)` 草稿节点，并自动关联召回 `principles/*.md` 中的相关原则条目。
5. **平行世界线沙盒隔离（`what-if/*` Branch Isolation）**
   - `keystone_branch_what_if` 创建的反事实推演分支仅在 SQLite 分支层（`branch_id = 'what-if/<slug>'`）中推演下游因果链并在 2.5D/3D 画布中渲染为分叉发光轨道，**严禁直接修改 `main` 主干的 `.md` 案卷文件**，除非用户显式执行分支转正合并。
6. **空间画布与桌面交互不变量**
   - **单节点 Hover vs. 选中链路解耦**：Hover 单个节点仅使该节点自身上浮突出；仅在点击选中节点时才按上下游因果链路高亮。
   - **纯文档容器抽屉**：右侧抽屉固定 `560px` 内核宽度裁剪，未展开/半展开时不增加额外状态卡片，杜绝宽度过渡引起的文档重排抖动；切换到 `文档预览` 舞台时 `100%` 铺满容器。
   - **底部时间轴零渐变**：时间轴严禁使用任何 `linear-gradient` 或 `radial-gradient`，保持工业级纯色计时器设计。

---

## 4. 常用开发与验证命令 (Commands)

> **注意**：`apps/desktop/src-tauri/src/main.rs` 通过 `include_str!` 内嵌 `apps/desktop/dist/workbench-bundle.js`。修改前端代码后，先运行 `pnpm --filter @keystone/desktop run build` 再运行 `cargo test` 或 `cargo clippy`。

```bash
# 前端打包、类型检查与测试
pnpm --filter @keystone/desktop run build
pnpm --filter @keystone/desktop typecheck
pnpm --filter @keystone/desktop test

# Rust 核心、wgpu 渲染器、Tauri 宿主与 CLI/MCP 编译测试
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

# CLI & MCP 本地调试
cargo run -p ks -- init ./my-vault
cargo run -p ks -- status --vault ./my-vault
cargo run -p ks -- rebuild --vault ./my-vault
cargo run -p ks -- undo --vault ./my-vault
cargo run -p ks -- mcp --vault ./my-vault
```

---

## 5. 禁忌清单 (Don'ts)

- **Don't** 引入阻塞式的“提交前静态规则报错拦截”或强制用户在 GUI 点击 `Approve` 才能写入 `.md`。
- **Don't** 在推翻旧节点（`keystone_invalidate`）时直接从 `.md` 或 SQLite 中物理删除该节点（必须保留历史认知痕迹并通过 `(falsified @date)` 与 `! falsifies` 边做非破坏性标记）。
- **Don't** 在底部时间轴中使用任何 CSS 渐变（`linear-gradient` / `radial-gradient`），或在画布左下角放置与右侧抽屉重复的浮动预览卡片。
- **Don't** 在 `keystone-core` 中引入阻塞式文件锁或超过 `5ms` 的全量重解析逻辑（文件监听必须按单案卷增量更新 SQLite）。
- **Don't** 让外部 MCP 进程与 Tauri 桌面端并发写同一个 SQLite 连接而不开启 `WAL`（Write-Ahead Logging）模式与 `busy_timeout`。
- **Don't** 在 `config.toml` 或代码中硬编码明文 API Keys（仅存环境变量名 `api_key_env`，且保持 100% 本地 Ollama 离线可用性）。

---

## 6. 文档索引与细粒度规范导航 (`docs/*`)

详细设计、协议契约、回归门禁与实战工程经验拆分在 [`docs/`](file:///Users/x/Workspace/keystone/docs) 目录下，开发对应模块前**必须先阅读对应规范**：

| 文档路径 | 核心职责与覆盖范围 |
| :--- | :--- |
| [`docs/README.md`](file:///Users/x/Workspace/keystone/docs/README.md) | 文档体系总览、阅读顺序与推进工作流 |
| [`docs/blueprint.md`](file:///Users/x/Workspace/keystone/docs/blueprint.md) | **项目蓝图**：四大先驱基因融合、三层系统架构与 Monorepo 拓扑 |
| [`docs/milestones.md`](file:///Users/x/Workspace/keystone/docs/milestones.md) | **基线验收门禁与核心工程经验参考**：自动化回归门禁矩阵、2.5D 地面仿射矩阵、逆雅可比拖拽、防缩放抖动与抽屉防重排经验 |
| [`docs/storage-and-ast.md`](file:///Users/x/Workspace/keystone/docs/storage-and-ast.md) | **存储与双时态 AST 规范**：Vault 目录结构、双时态+`@entity`+正负极性边语法、SQLite DDL 与 `<5ms` 同步 |
| [`docs/mcp-and-context.md`](file:///Users/x/Workspace/keystone/docs/mcp-and-context.md) | **MCP 读写与上下文召回规范**：5 个核心 MCP Tools 契约、双时态与实体混合召回、非破坏性证伪传导与 BYOK |
| [`docs/mode-schemas.md`](file:///Users/x/Workspace/keystone/docs/mode-schemas.md) | **领域模式引擎规范**：Property DAG 5 层分类映射、`.keystone/modes/*.yml` Schema 与三大内置 Mode 定义 |
| [`docs/gui-workbench.md`](file:///Users/x/Workspace/keystone/docs/gui-workbench.md) | **空间画布与双时态桌面工作台规范**：顶栏合体按钮、2D 工作流/2.5D 拟物沙盘、地面层一体倾斜、自由拖拽持久化、纯文档抽屉与零渐变时间轴 |

