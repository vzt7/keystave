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
- ❌ **不做手动拖拽画线与富文本编辑器**：严禁实现字号/颜色/排版工具栏；严禁要求用户手动连线画图，所有节点在 2D/2.5D/3D 空间中的坐标 100% 由 Rust 布局引擎自动计算。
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
│       ├── src/                  # 外围 HTML HUD (顶栏视角/主题/分支切换、右侧案卷阅读与 Undo 抽屉、底部 Cmd+K 倾倒栏与时间回溯滑块、离屏 Canvas 贴图器)
│       └── src-tauri/            # Tauri 宿主层：挂载 `keystone-renderer` 原生 wgpu 表面并桥接 `keystone-core` IPC 事件流
└── docs/                         # 架构蓝图、里程碑与细粒度技术规范
```

### 依赖铁律
1. **`keystone-core` 零图形/UI 依赖**：`crates/keystone-core` 严禁依赖 `wgpu` 或 `tauri`，必须保持纯正的轻量无头（Headless）库形态，供 `crates/ks` CLI/MCP 独立极速运行。
2. **渲染与 HUD 职责分离**：
   - 中央时空画布的所有节点几何体、3D 发光贝塞尔因果边、正负极性脉冲粒子、实体轨迹光带、景深/辉光后处理及节点卡片贴片，**100% 在 `crates/keystone-renderer`（Rust `wgpu`）同一 Render Pass 内完成渲染**，彻底杜绝跨进程移动 HTML 标签导致的“果冻脱节延迟”。
   - 前端 React (`apps/desktop/src`) 仅负责外围固定 HUD 面板与利用离屏 2D `<canvas>` 将中文节点卡片栅格化为高清位图纹理上传给 `wgpu`。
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
6. **120fps 原生渲染与确定性三维布局**
   - 每个节点在 2D（`Z = 0` 正交蓝图）、2.5D（分层沙盘）、3D（时空纵深走廊）下的目标坐标 `(x, y, z)` 由 `keystone-core` 确定性计算；视角切换、双时态时间滑块（Time-Travel Scrubber）与主题切换全部在 `keystone-renderer` (`wgpu`) 中通过 GPU 矩阵插值与 Uniform 更新完成，帧率目标为 **120fps（ProMotion）**。

---

## 4. 常用开发与验证命令 (Commands)

```bash
# Rust 核心、wgpu 渲染器与 CLI/MCP 编译测试
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

# CLI & MCP 本地调试
cargo run -p ks -- init ./my-vault
cargo run -p ks -- status --vault ./my-vault
cargo run -p ks -- rebuild --vault ./my-vault
cargo run -p ks -- undo --vault ./my-vault
cargo run -p ks -- mcp --vault ./my-vault

# 桌面端观察台 (Tauri v2 + Rust wgpu + React HUD)
pnpm install
pnpm --filter @keystone/desktop typecheck
pnpm --filter @keystone/desktop test
pnpm --filter @keystone/desktop tauri dev
```

---

## 5. 禁忌清单 (Don'ts)

- **Don't** 引入阻塞式的“提交前静态规则报错拦截”或强制用户在 GUI 点击 `Approve` 才能写入 `.md`。
- **Don't** 在推翻旧节点（`keystone_invalidate`）时直接从 `.md` 或 SQLite 中物理删除该节点（必须保留历史认知痕迹并通过 `(falsified @date)` 与 `! falsifies` 边做非破坏性标记）。
- **Don't** 用浮动 HTML DOM 元素去跟随 3D 视口中的每个节点（会导致旋转视角时出现 IPC 果冻延迟和遮挡错误；节点文字卡片必须渲染为 GPU 纹理贴片）。
- **Don't** 在 `keystone-core` 中引入阻塞式文件锁或超过 `5ms` 的全量重解析逻辑（文件监听必须按单案卷增量更新 SQLite）。
- **Don't** 让外部 MCP 进程与 Tauri 桌面端并发写同一个 SQLite 连接而不开启 `WAL`（Write-Ahead Logging）模式与 `busy_timeout`。
- **Don't** 在 `config.toml` 或代码中硬编码明文 API Keys（仅存环境变量名 `api_key_env`，且保持 100% 本地 Ollama 离线可用性）。

---

## 6. 文档索引与细粒度规范导航 (`docs/*`)

详细设计、协议契约与里程碑验收标准拆分在 [`docs/`](file:///Users/x/Workspace/keystone/docs) 目录下，开发对应模块前**必须先阅读对应规范**：

| 文档路径 | 核心职责与覆盖范围 |
| :--- | :--- |
| [`docs/README.md`](file:///Users/x/Workspace/keystone/docs/README.md) | 文档体系总览、阅读顺序与推进工作流 |
| [`docs/blueprint.md`](file:///Users/x/Workspace/keystone/docs/blueprint.md) | **项目蓝图**：四大先驱基因融合、三层系统架构、Monorepo 拓扑与商业化战略 |
| [`docs/milestones.md`](file:///Users/x/Workspace/keystone/docs/milestones.md) | **关键里程碑**：M1~M3 阶段目标、交付物清单、验收标准（DoD）与追踪矩阵 |
| [`docs/storage-and-ast.md`](file:///Users/x/Workspace/keystone/docs/storage-and-ast.md) | **存储与双时态 AST 规范**：Vault 目录结构、双时态+`@entity`+正负极性边语法、SQLite DDL 与 `<5ms` 同步 |
| [`docs/mcp-and-context.md`](file:///Users/x/Workspace/keystone/docs/mcp-and-context.md) | **MCP 读写与上下文召回规范**：5 个核心 MCP Tools 契约、双时态与实体混合召回、非破坏性证伪传导与 BYOK |
| [`docs/mode-schemas.md`](file:///Users/x/Workspace/keystone/docs/mode-schemas.md) | **领域模式引擎规范**：Property DAG 5 层分类映射、`.keystone/modes/*.yml` Schema 与三大内置 Mode 定义 |
| [`docs/gui-workbench.md`](file:///Users/x/Workspace/keystone/docs/gui-workbench.md) | **Rust `wgpu` 双时态时空工作台规范**：`wgpu` 渲染管线、离屏 Canvas 贴图、2D/2.5D/3D 切换、Time-Travel 滑块与实体轨迹光带 |
