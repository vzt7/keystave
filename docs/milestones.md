# Keystone 关键里程碑与验收路线图 (Milestones)

Keystone 的工程推进围绕两件最具复利与视觉冲击力的核心壁垒展开：
1. **融合四大先驱基因的无头双时态案卷与因果记忆内核（`keystone-core` + `ks mcp`）**
2. **游戏/电影级 120fps 纯血 Rust `wgpu` 2D / 2.5D / 3D 双时态时空工作台（`keystone-renderer` + `apps/desktop`）**

---

## 1. 里程碑全景总览

| 阶段 | 周期规划 | 里程碑名称 | 核心目标与闭环验证点 |
| :--- | :--- | :--- | :--- |
| **M1** | Week 1 - 2 | **Headless 双时态案卷内核与 MCP 读写闭环** | 零 GUI 条件下，在 Claude Code (`cc`) / Cursor 中通过纯自然语言聊天完成“按人物 `@entity`/关键词毫秒级召回历史脉络与原则 $\rightarrow$ 自动归类直接落盘本地 `.md` $\rightarrow$ 非破坏性证伪与一键 Undo”完整闭环 |
| **M2** | Week 3 | **三维空间拓扑算法、级联证伪传导与内置 BYOK** | 实现确定性 2D/2.5D/3D 空间坐标布局算法（含实体轨迹线与平行分支坐标）、`! falsifies -> stale` 递归级联传导、双时态历史快照查询（`as_of_time`）、三大 Mode 固化与内置 BYOK 路由 |
| **M3** | Week 4 - 5 | **Tauri v2 + 纯血 Rust `wgpu` 2D/2.5D/3D 双时态工作台** | 实现 `keystone-renderer`（120fps `wgpu` 管线 + 离屏 Canvas 纹理贴片 + 2D/2.5D/3D 丝滑变形 + **Time-Travel 认知时间回溯滑块** + **实体轨迹光带** + 多主题 Shader）与外围 HTML HUD |

---

## 2. 阶段详细交付物与验收标准 (Definition of Done)

### Milestone 1：Headless 双时态案卷内核与 MCP 读写闭环（Week 1 - 2）

#### 2.1 In-Scope 交付物
1. **Workspace 工程脚手架**：
   - 建立 Cargo Workspace（`crates/keystone-core`, `crates/ks`），配置 `rustfmt`、`clippy` 与集成测试套件。
2. **双时态案卷 Markdown AST 解析器与无损直写器（`keystone-core::ast`）**：
   - 解析 YAML Frontmatter（`case_id`, `title`, `mode`, `track`, `tags`, `status`, `summary`）。
   - 解析语义列表节点：提取节点类型（`[fact|note|idea|decision|outcome|...]`）、唯一 ID（`#id`）、物理发生时间（`@2026-06-17`）、参与实体（`@老张`, `@W女士`）以及双时态状态修饰符（`(folded)`, `(falsified @2026-06-26)`, `(stale)`）。
   - 解析内联正负极性有向边：正向 `<- causes:`、`<- supports:`、`<- depends_on:`、`-> links:`；反向 `! falsifies:`、`! supersedes:`。
   - 实现无损 Round-Trip 织入：Agent 调用 `keystone_upsert` 时直接原子写入 `.md` 文件，保持原有章节标题、段落注释与缩进格式不变。
3. **SQLite 派生双时态图 + FTS5 + 实体索引与 `<5ms` 同步（`keystone-core::graph` & `sync`）**：
   - 初始化 `/.keystone/graph.sqlite`（开启 `WAL` 模式），建表：`cases`、`nodes`（含 `event_time`, `recorded_at`, `invalidated_at`）、`edges`（含 `polarity`）、`node_entities`、`nodes_fts`（FTS5 虚拟表）、`branches`、`mutation_log`（Undo 快照表）。
   - 实现单文件增量同步与 File Watcher：任何 `cases/*.md` 或 `principles/*.md` 保存后 `<5ms` 内更新 SQLite。
   - 实现 `ks rebuild`（从 `.md` 100% 冷重建 SQLite）与 `ks undo`（从 `mutation_log` 一键回退最近写入）。
4. **CLI 与 5 大核心 MCP Tools（`crates/ks`）**：
   - 实现 CLI 子命令：`ks init`, `ks status`, `ks rebuild`, `ks undo`, `ks mcp`。
   - 通过 MCP `stdio` 协议暴露 5 个正交工具：`keystone_recall`、`keystone_upsert`、`keystone_invalidate`、`keystone_branch_what_if`、`keystone_overview`。

#### 2.2 Out-of-Scope（严禁在 M1 抢跑）
- 不编写 `wgpu` 渲染代码或 Tauri 桌面端代码。

#### 2.3 M1 验收门禁 (Exit Gate)
- [x] **Round-Trip 与 Undo 测试**：对含 `@实体`、双时态修饰符与正负极性边的 `cases/2025-w-partnership.md` 执行 `keystone_upsert` 追加节点后再执行 `ks undo`，文件内容与原文件 100% 逐字节一致。
- [x] **同步与召回性能基准**：单案卷增量同步至 SQLite 耗时 `<5ms`；在 1,000 个节点的测试库上执行 `keystone_recall`（FTS5 + `@entity` 过滤 + 二度因果图展开 + 原则匹配）耗时 `<3ms`。
- [x] **重建幂等测试**：删除 `/.keystone/graph.sqlite` 后运行 `ks rebuild`，前后两次 SQLite 表快照 Hash 100% 一致。
- [x] **Claude Code (`cc`) 端到端闭环演示**：在 `cc` 挂载 `ks mcp`，输入老张合伙提议的自然语言对话，自动触发 `keystone_recall` 召回 `2025-w-partnership` 复盘摘要与 `#prin-001`、`#prin-002` 原则，并通过 `keystone_upsert` 直接归档新事实节点。

---

### Milestone 2：三维空间拓扑算法、级联证伪传导与内置 BYOK 路由（Week 3）

#### 2.4 In-Scope 交付物
1. **确定性 2D / 2.5D / 3D 空间坐标计算引擎（`keystone-core::layout`）**：
   - 根据节点的 `event_time`（映射 X 轴时间刻度）、`track` 与 `layer`（映射 Y 轴泳道与分层高度）、`branch_id` 与拓扑深度（映射 Z 轴空间纵深与平行世界线偏移），在 Rust 中 `<2ms` 计算出无重叠的三维目标坐标 `(layout_x, layout_y, layout_z)`。
   - 生成连接节点的 3D 三次贝塞尔曲线控制点（Cubic Bézier Control Points）以及串联同一 `@entity` 节点的实体轨迹路径（Entity Thread Path）。
2. **双时态非破坏性证伪与下游 `stale` 传导（`keystone-core::graph::invalidate`）**：
   - 实现 `keystone_invalidate`：当旧假说或旧决定被新证据推翻时，**保留旧节点**，将其标为 `'falsified'` 并记录 `invalidated_at` 时间戳，插入 `--[FALSIFIES]->` 负极性边，同时沿正向 `CAUSES / SUPPORTS / DEPENDS_ON` 边使用递归 CTE 向下游传播，将受影响节点的 `status` 更新为 `'stale'`（待复核），并同步更新源 `.md`。
   - 支持双时态历史时间切片查询（`as_of_time`）：给定历史时间点 $T$，精准还原当时已录入（`recorded_at <= T`）且尚未被证伪（`invalidated_at IS NULL OR invalidated_at > T`）的认知图谱快照。
3. **平行世界线沙盒分支（`what-if/*`）**：
   - 完善 `keystone_branch_what_if`：支持从任意 Pivot Node 分叉出 `what-if/<slug>` 平行世界线，独立计算其三维分叉轨道坐标，并支持将满意的 `what-if` 分支一键合并（Promote）至主干 `.md`。
4. **三大内置 Mode Schema 与内置 BYOK Router**：
   - 完成 `decision_os.yml`、`narrative_engine.yml`、`adr_architect.yml` 固化。
   - 实现 `keystone-core::router`（支持 OpenRouter / Anthropic / OpenAI / 本地 Ollama），供桌面端内置 `Cmd+K` 终端独立完成自然语言归类拆解。

#### 2.5 M2 验收门禁 (Exit Gate)
- [x] **三维布局确定性与性能测试**：给定 500 个跨 4 条轨道、2 条 `what-if` 分支的节点，布局引擎在 `<3ms` 内算出全部 2D / 2.5D / 3D 坐标，且同轨道同时间片节点零空间重叠。
- [x] **双时态证伪与时间回溯测试**：在 `2026-06-20` 录入假说 `A` 并推导决策 `B`，在 `2026-06-26` 用新事实 `C` 证伪 `A`（触发 `B` 变为 `stale`）；查询 `as_of_time = '2026-06-22'` 时，`A` 与 `B` 均还原为 `active` 状态；查询当前时间时，`A` 为 `falsified` 且 `B` 为 `stale`。
- [x] **离线 Ollama 验证**：断网环境下通过本地 `ollama` 完成自然语言输入到结构化节点的自动归类与写入。

---

### Milestone 3：Tauri v2 + 纯血 Rust `wgpu` 2D/2.5D/3D 双时态工作台（Week 4 - 5）

#### 2.6 In-Scope 交付物
1. **纯血 Rust `wgpu` 渲染引擎（`crates/keystone-renderer`）**：
   - 实现底层 Metal / DX12 / Vulkan `wgpu` 渲染表面与 120fps 渲染循环。
   - **相机与视角平滑变形（2D / 2.5D / 3D Morphing）**：支持正交蓝图视角（2D）、45° 等轴测战术沙盘视角（2.5D）、透视时空走廊视角（3D）之间的 `<300ms` 弹簧插值切换。
   - **WGSL 电影级着色器与后处理管线**：
     - 正向因果边（能量脉冲光轨）与反向证伪边（`! falsifies` 绯红击碎光束）。
     - **人物/实体轨迹光带（Entity Thread Ribbon）**：选中某个 `@entity` 时，渲染贯穿其所有历史事件节点的彩色发光丝带。
     - **双时态 Time-Travel Scrubber Shader**：通过 GPU Uniform `scrubber_timestamp` 实时驱动历史认知快照回溯动画。
     - `what-if/*` 分支专属虚幻色相与半透明分叉光轨特效 + Unreal Bloom（辉光）+ Bokeh DOF（电影景深虚化）。
   - **GPU 卡片纹理图集（Card Texture Atlas）**：管理由离屏 Canvas（或 `glyphon`）上传的高清中文节点卡片纹理，在同一个 `wgpu` Pass 中作为 3D 贴片渲染，实现 **120fps 零果冻延迟与真实景深遮挡**。
2. **可插拔视觉主题系统（`/.keystone/themes/*.yml`）**：
   - 内置并支持一键实时切换三套主题：**TVA Sacred Timeline（暗黑金线）**、**Architectural Blueprint（工程蓝图）**、**Outer Wilds Rumor Map（深空星图）**。
3. **Tauri v2 外围 HTML HUD 工作台（`apps/desktop`）**：
   - **顶部控制栏**：视角切换器（`2D / 2.5D / 3D`）、主题切换器、`@Entity` 实体轨迹高亮选择器、Branch 切换与平行对比开关（`main` vs `what-if/*`）。
   - **右侧案卷阅读器 & 最近变更流（Case Inspector & Activity Undo Drawer）**：点击 3D 节点平滑推近镜头并展开对应 Markdown 原文；展示最近 Agent 写入流水并提供一键 `Undo` 按钮。
   - **底部双神器（`Cmd + K` 极速倾倒栏 + `Time-Travel Scrubber` 认知时间回溯滑块）**：随时呼出输入自然语言归档，或拖动时间滑块回放认知演进历史。

#### 2.7 M3 验收门禁 (Exit Gate)
- [x] **120fps 刚性同步验证**：加载 300 个带中文标题卡片的节点与 500 条发光边，快速旋转/推拉 3D 镜头、拖动双时态时间滑块或切换 `2D <-> 2.5D <-> 3D` 视角，全程保持 `120fps`（单帧 `<8.3ms`），文字卡片与 3D 连线 100% 刚性锁死，零果冻延迟。
- [x] **双端实时生长联动**：一边打开 Keystone 3D 工作台，一边在终端 Claude Code (`cc`) 中聊天归档，`<100ms` 内画布自动平滑推镜并长出新节点与因果光轨。
- [x] **三套主题实时切换**：在 TVA 暗黑金线、工程蓝图、深空星图三套主题间切换，Shader Uniform 与材质在 `<16ms`（单帧）内无闪烁完成切换。

---

## 3. 需求追踪矩阵 (Traceability Matrix)

| 核心能力模块 | 致敬先驱 | 规范文档落点 | 所属里程碑 | 核心验收指标 |
| :--- | :--- | :--- | :--- | :--- |
| 案卷 Markdown AST 解析与无损直写 | Basic Memory | [`docs/storage-and-ast.md`](storage-and-ast.md) | **M1** | 直接落盘零注释丢失，支持一键 `ks undo` |
| SQLite 图 + FTS5 + 实体表 `<5ms` 同步 | Basic Memory / Aeon | [`docs/storage-and-ast.md`](storage-and-ast.md) | **M1** | 单文件同步 `<5ms`，`ks rebuild` 100% 还原 |
| 正负极性因果边（`causes` vs `falsifies`） | Discourse Graph | [`docs/storage-and-ast.md`](storage-and-ast.md) | **M1** | 零无向双链，正反向极性严格区分 |
| 双时态非破坏性证伪与 `stale` 级联传导 | Graphiti (Zep) | [`docs/mcp-and-context.md`](mcp-and-context.md) | **M1 / M2** | 不删旧节点，支持 `as_of_time` 历史回溯与级联 `stale` |
| `@entity` 实体轨迹召回与多 Mode 引擎 | Aeon Timeline 3 | [`docs/mode-schemas.md`](mode-schemas.md) | **M1 / M2** | 按人物跨案卷召回，三大 Mode 无缝切换 |
| 纯血 Rust `wgpu` 2D/2.5D/3D + 时间回溯台 | Keystone 独创 | [`docs/gui-workbench.md`](gui-workbench.md) | **M2 / M3** | 120fps 零果冻延迟，支持 Time-Travel 滑块与多主题 |
