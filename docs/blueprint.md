# Keystone 项目蓝图 (Blueprint)

> **Keystone（建筑学：拱顶石）**：石拱门或穹顶正中央最顶端那一块呈楔形的核心锁扣石。在它落位之前，两旁的弧线随时可能坍塌；一旦它精准嵌入，整座宏大建筑便立时咬合、因果自洽、坚不可摧。  
> 借引至心智与叙事系统：**在混乱、发散的事实与时间流中，让 Agent 自动为你归类建档、锁定正负因果脉络，并在游戏/电影级的三维双时态时空画布中洞悉全局。**

- **Core Paradigm**: `Agent-Driven Structuring & Recall, Native wgpu-Driven 2D/2.5D/3D Bi-Temporal Observability.`
- **一句话定位**: **The Local-First Bi-Temporal Case Vault & Causal Memory for Agents, with Cinematic `wgpu` 2D/2.5D/3D Timeline Workbench for Humans.**  
- **一句话缝合公式**:  
  **Keystone = Basic Memory 的无感本地文件底座 + Discourse Graph 的正负极性因果边 + Graphiti (Zep) 的双时态非破坏性证伪（支持 3D 认知时间回溯） + Aeon Timeline 的多 Mode 与 `@Entity` 实体轨迹维度 + 纯血 Rust `wgpu` 120fps 的 2D/2.5D/3D 电影级时空工作台。**

---

## 1. 宣言与四大先驱基因融合：为什么不是第二个 Obsidian？

市面上 99% 的笔记软件（Notion, Obsidian, Logseq, Roam）本质上是 **“非结构化的文档垃圾桶”**，而传统流程图工具又是需要用户苦哈哈去“画图、连线、填表”的负担：

1. **文档中心制与虚荣双链**：给用户一张空白白纸自由打字，用无极性的 `[[双链]]` 连出一张像宇宙星云般好看、但在上下文召回与因果梳理上一无是处的“虚荣知识图谱”。
2. **Agent 读写效率低下**：散装 Markdown 不区分哪些是“客观事实（Fact）”、哪些只是当时的“猜测/脑补（Note/Idea）”、哪些已经“被新证据证伪（Falsified）”。Agent 全文搜索时吃进大量过期噪音，Token 消耗高且幻觉严重。
3. **单维静态、缺乏双时态与空间纵深**：笔记扁平地躺在文件夹里，既无法还原“我当时为什么会做出那个决定（认知时间回溯）”，也无法像《底特律：变人》或《洛基》那样直观推演“如果当时选另一条路（`what-if`）”的平行世界线。

### 1.1 四大先驱产品基因的“像素级吸收与升级”

Keystone 去除了繁琐死板的静态规则编译器（No Strict SQL Linter），将四个领域先驱的核心精华融为一体：

| 先驱产品 | 吸收的核心设计 | Keystone 升级点 |
| :--- | :--- | :--- |
| **1. Basic Memory** | **无感 MCP 读写 + 行内语义 Markdown**：用户直接在 `cc` / Cursor 聊天，Agent 自动提取并直接落盘为本地 `.md`；SQLite 仅作派生缓存，删掉可随时由 `ks rebuild` 秒级重建。 | 从“扁平卡片盒”升级为带 **5 层认识论归类（Fact / Note / Idea / Decision / Principle）** 与一键 Undo 的结构化案卷库。 |
| **2. Graphiti (Zep)** | **双时态模型（Bi-Temporal）+ 非破坏性证伪**：同时记录**发生时间（`event_time`）**与**认知生命周期（`recorded_at` / `invalidated_at`）**；推翻旧假说时绝不删节点，而是打上 `invalidated_at` 并挂载 `--[FALSIFIES]->` 边。 | 证伪瞬间顺着 SQLite 正向因果边触发下游级联 `stale`（待复核）传导；并在 `wgpu` 桌面端解锁 **3D 认知时间回溯滑块（Time-Travel Scrubber）**。 |
| **3. Discourse Graph / Argdown** | **强极性有向边（去虚荣双链）**：彻底砍掉无意义的 `[[双向关联]]`，强制每条边具备逻辑方向与正负极性：正向构建（`<- causes` / `<- supports`）与反向击碎（`! falsifies` / `! supersedes`）。 | 在 `wgpu` 3D 空间中将正负极性边分别渲染为**正向能量脉冲光轨**与**反向击碎光束**，直观呈现认知演进与推翻过程。 |
| **4. Aeon Timeline 3** | **多 Mode 领域预设 + 实体轨迹维度（`@entity`）**：同一套 DAG + Timeline 内核通过配置文件切换领域（商业复盘 / 小说叙事 / 架构演进），沿用成熟的 `$49~$79` 买断制。 | 摒弃死板规则配置，支持行内标注 `@实体`（如 `@老张`、`@主角林恩`）：Agent 可一键跨案卷召回该人物全部历史交集，`wgpu` 可一键点亮其贯穿全场的 **实体轨迹光带（Entity Thread）**。 |

---

## 2. 总体系统架构 (System Architecture)

整个系统采用 **“Rust 双时态图与三维布局引擎（`keystone-core`） + 纯血 Rust `wgpu` 渲染管线（`keystone-renderer`） + 双通道接入（MCP / Tauri HUD）”** 三层架构：

```text
┌─────────────────────────────────────────────────────────────────────────────────────┐
│                           1. 交互与视觉呈现层 (Ingress & Viewport)                    │
├──────────────────────────────────────────┬──────────────────────────────────────────┤
│   🔌 外部 Agent 生态 (Zero-UI Workflow)   │   🎮 Keystone Tauri v2 + Rust wgpu 工作台 │
│   • Claude Code (cc) / Codex CLI         │   • 底层视口: 纯血 Rust wgpu 120fps 渲染  │
│   • Cursor / Windsurf / Claude Desktop   │     (2D蓝图 / 2.5D沙盘 / 3D时空走廊切换)  │
│   • 通过 Stdio 挂载极简 MCP 读写工具      │   • 节点卡片: 离屏 Canvas 栅格化 GPU 贴片 │
│   • 自动召回历史脉络与原则，对话即归档    │   • 底部双神器: Cmd+K 倾倒栏 + 时间回溯轴 │
└────────────────────┬─────────────────────┴─────────────────────┬────────────────────┘
                     │ MCP Tool Calls / CLI (`ks`)               │ Native Rust / IPC
                     ▼                                           ▼
┌─────────────────────────────────────────────────────────────────────────────────────┐
│                    2. Keystone 双时态编译与三维布局内核 (Rust Core)                   │
├─────────────────────────┬─────────────────────────────────┬─────────────────────────┤
│ 🗂️ Case AST & Sync      │ 🧭 Bi-Temporal & Recall Engine  │ 📐 3D Layout & BYOK     │
│    (无损解析与直写落盘)  │    (双时态证伪与高信噪比召回)   │    (空间坐标与模型路由)  │
│ • 自然语言 -> 结构化归类 │ • SQLite 图遍历 + FTS5 + @Entity│ • 确定性 2D/2.5D/3D 坐标│
│ • 默认直接写入本地 .md   │ • 自动关联召回 Principles 原则库 │ • What-If 平行分支沙盒   │
│ • <5ms 增量同步 SQLite  │ • ! falsifies -> 下游 Stale 传导│ • OpenRouter / Ollama   │
└─────────────────────────┴────────────────┬────────────────┴─────────────────────────┘
                                           │ 双向事务同步 (File Watcher <-> AST)
                                           ▼
┌─────────────────────────────────────────────────────────────────────────────────────┐
│                 3. 本地优先多项目主权存储层 (Multi-Project Local Vault)               │
├─────────────────────────┬─────────────────────────────────┬─────────────────────────┤
│ 📝 /sources/*.md        │ 📄 /cases/*.md                  │ 🧭 /principles/*.md     │
│ • 长期自由随写与讨论落档 │ • 提炼后的双时态结构化因果案卷   │ • 跨案卷经验原则/设定集  │
│ • 不生成碎片画布孤岛     │ • 正负极性边 + @entity + @source│ • /.keystone/graph.sqlite│
│ • 供案卷节点挂载行号溯源 │ • Git 友好，支持一键无损 Undo    │ • /.keystone/modes/*.yml │
└─────────────────────────┴─────────────────────────────────┴─────────────────────────┘
```

---

## 3. 工程 Workspace 与模块拆解 (Monorepo Architecture)

仓库采用 **Cargo Workspace + pnpm** 拓扑，清晰划分四大模块边界：

### 3.1 `crates/keystone-core`（纯 Rust 无头双时态图与布局库）
承载全部领域模型、文件同步、双时态图检索与三维空间坐标计算，零 GUI/图形库依赖：
- **`ast` 模块**：负责 `cases/*.md`、`sources/*.md` 与 `principles/*.md` 的双向无损解析（Parser）与确定性织入序列化（Serializer），支持双时态修饰符 `(falsified @date)`、`@entity` 实体提取、`@source` 原始随写行号溯源与正负极性边。
- **`graph` 模块**：管理 `/.keystone/graph.sqlite`（WAL 模式）、有向属性图（Property DAG）查询、FTS5 + `@entity` 混合检索、非破坏性证伪传导（`! falsifies -> stale`）、历史时间切片查询（`as_of_time`）以及虚拟平行世界线分支（`what-if/*`）。
- **`layout` 模块**：根据节点的发生时间（`event_time` $\rightarrow$ X 轴）、轨道与分类层级（`track` + `layer` $\rightarrow$ Y 轴）、平行分支深度与拓扑关系（`branch` + `depth` $\rightarrow$ Z 轴），确定性计算出每个节点在 2D / 2.5D / 3D 视角下的三维空间坐标与 3D 贝塞尔控制点。
- **`sync` 模块**：基于文件系统监听（File Watcher）、BLAKE3 指纹与 `mutation_log` 逆向快照，在 `<5ms` 内完成 `.md <-> SQLite` 双向增量同步与一键 Undo。
- **`modes` & `router` 模块**：加载 `/.keystone/modes/*.yml` 领域配置，并提供可选的内置 BYOK 模型路由（供桌面端 `Cmd+K` 使用）。

### 3.2 `crates/keystone-renderer`（纯血 Rust `wgpu` 三维渲染引擎）
专为桌面端打造的 120fps 原生 GPU 渲染管线：
- **相机与视角变形（Camera & Morph Rig）**：管理正交投影（2D 蓝图）、等轴测斜切投影（2.5D 战术沙盘）与透视投影（3D 时空走廊）矩阵，实现 `<300ms` 阻尼弹簧平滑插值过渡。
- **双时态时间回溯（Bi-Temporal Scrubber Uniform）**：在 GPU Shader 中通过 `scrubber_timestamp` 实时过滤并还原历史任意时刻的认知图谱快照。
- **WGSL 着色器管线**：包含正负极性 3D 发光贝塞尔曲线轨道 Shader、人物/实体专属轨迹光带（Entity Thread Ribbon）、平行世界线（`what-if/*`）半透明流光材质，以及 Unreal Bloom（辉光）与 Bokeh DOF（电影景深虚化）后处理通道。
- **GPU 卡片纹理图集（Card Texture Atlas）**：接收离屏 Canvas（或 `glyphon`）栅格化的高清中文节点卡片位图，作为 3D 空间中的几何贴片在同一个 Render Pass 中绘制，保证 **120fps 绝对刚性同步与真实景深遮挡**。

### 3.3 `crates/ks`（CLI 与 Headless MCP 守护进程）
面向外部 Agent（Claude Code `cc`、Codex CLI、Cursor）与终端用户的命令行入口：
- `ks init [path]`、`ks mcp`、`ks status`、`ks undo [steps]`、`ks rebuild`。

### 3.4 `apps/desktop`（Tauri v2 双时态空间画布与纯文档工作台）
- **`src-tauri`**：管理多文档独立项目（Multi-Project Vaults，每个项目拥有 `<project_id>/` 隔离目录）、内嵌 `keystone-core` 与 `keystone-renderer`，实时同步 `.md <-> SQLite` 并响应前端 IPC 指令。
- **`src` (TypeScript + CodeMirror 6 + Spatial Canvas)**：
  - **外围克制 UI（Editorial Obsidian）**：最左侧 `#obsidian-ribbon` 图标栏切换 3 个独立全高导航面板（`项目文档`、`实体脉络`、`变更历史`）、统一新建随写/卷宗对话框（`#create-doc-modal`）、顶部舞台切换（`空间画布 ⇄ 文档预览`）及 **Hover 弹出下拉列表 + 点击直接循环切换** 的“视角/模式”与“布局算法”合体按钮。
  - **中央双模空间画布**：支持 **2D 节点端口流程图** 与 **2.5D/3D 低多边形拟物建筑沙盘**，具备对数空间临界阻尼缩放弹簧、4 种自动布局算法、全模式节点 1:1 自由拖拽与位置自动持久化、2.5D 地面层与顶部信息栏一体倾斜的文档范围、单节点 Hover 独立上浮与选中因果链路高亮。
  - **右侧文档+助理双模抽屉 & 底部零渐变计时器时间轴**：宽度可拖拽（`300px–920px`，默认 `560px`，收敛在 `--drawer-w` 零重排）的三态抽屉（支持 `文档 | 助理` 一键切换与 `sources/*.md` 随写提炼）与严禁渐变的工业计时器风格双时态回溯轴。

---

## 4. 核心子系统规范与工程经验索引

1. **视觉与设计系统最高权威（Editorial Obsidian）**：详见 [`DESIGN.md`](../DESIGN.md)
2. **样式偏好与交互动效工程补充规范**：详见 [`docs/ui-motion-and-styling.md`](ui-motion-and-styling.md)
3. **自动化回归门禁与高频踩坑防回归手册**：详见 [`docs/pitfalls-and-lessons.md`](pitfalls-and-lessons.md)
4. **双层存储与双时态 AST 协议**：详见 [`docs/storage-and-ast.md`](storage-and-ast.md)
5. **MCP 读写协议与高信噪比召回**：详见 [`docs/mcp-and-context.md`](mcp-and-context.md)
6. **可插拔领域模式引擎**：详见 [`docs/mode-schemas.md`](mode-schemas.md)
7. **空间画布与双时态桌面工作台规范**：详见 [`docs/gui-workbench.md`](gui-workbench.md)

