# 空间画布与双时态桌面工作台规范 (GUI & Spatial Workbench Spec)

Keystone 桌面工作台（`apps/desktop` + `crates/keystone-renderer`）遵循 **“外围 UI 极致克制简洁、中央画布具备高表现力 2D 工作流与 2.5D/3D 拟物沙盘”** 的设计原则，将多案卷项目（Multi-Document Projects）、双时态时间回溯（Bi-Temporal Time-Travel）与纯文档容器抽屉融为一体。

---

## 1. 核心架构与视觉铁律

1. **外围克制 vs. 画布拟真**：
   - 外围框架（左侧项目与实体导航栏、顶部工具栏、右侧纯文档抽屉、底部零渐变计时器时间轴、设置弹窗）采用高对比度、零装饰噪音的暗色精密仪器风格（Obsidian Minimal + Linear Dark，`1px` 实线边框，纯色状态指示）。
   - 中央空间画布支持 **2D 工作流蓝图（Workflow Ports UX）** 与 **2.5D/3D 低多边形拟物模拟沙盘（Low-Poly Isometric Sandbox）** 无缝切换。
2. **零缩放文字抖动（Zero Zoom Text Jitter）**：
   - 画布渲染统一采用世界坐标系仿射变换（`ctx.translate(panX, panY); ctx.scale(zoom, zoom)`），配合基于固定逻辑宽度缓存的 CJK 分行算法（`wrapCjkTextCached`），彻底消除缩放过程中因字号取整或重排导致的文字抖动与换行闪烁。
3. **全面国际化支持（i18n `zh-CN` / `en-US`）与防换行溢出**：
   - 所有工具栏按钮、抽屉控制项、时间轴标签与设置项均支持多语言切换（收拢于左侧底部设置弹窗），关键操作区全部采用 `white-space: nowrap`、弹性省略与动态宽度测量截断（`truncateTextToWidth`），杜绝非预期换行或文字重叠。

---

## 2. 界面拓扑与五大交互域

```text
┌─────────────────────────────────────────────────────────────────────────────────────────────┐
│ [项目切换 ▾] [+新项目] │ [空间画布 | 文档预览 (⌘\)]                   [⌘K AI 织入] [↺ 撤销] │
├────┬───────────────────┬───────────────────────────────────────────────────┬────────────────┤
│ 🗂 │ 📁 项目文档       │ [全部文档|当前文档] [概览] │ [2.5D 沙盘 ▾] [DAG ▾]│ 📖文档 | ✦助理 │
│ ── │ [+ 随写] [+ 卷宗] │ ───────────────────────────────────────────────── │ (可拖拽宽度)   │
│ 👤 │ ▸ 结构化卷宗 (2)  │                                                   │                │
│ ── │ ▸ 随写与来源 (1)  │     🌌 2D 流程图 / 2.5D 低多边形拟物沙盘画布      │ # 案卷/随写标题│
│ 🕘 │ ▸ 原则与规范 (1)  │   ┌─ [底层倾斜文档范围层: 2025 W 合伙复盘] ────┐  │ [属性/来源溯源]│
│    │ (显示 <proj>/路径)│   │  [Fact 勘探雷达塔] ──► [Decision 指挥要塞] │  │                │
│ ── │                   │   │  (支持自由拖拽节点并自动持久化位置)        │  │ CodeMirror 6   │
│ ⚙  │ (点击左侧图标栏切换│   └────────────────────────────────────────────┘  │ 实时双向编辑   │
│    │  实体脉络/变更历史)│                                                   │ (76/280/拖拽px)│
├────┴───────────────────┴───────────────────────────────────────────────────┴────────────────┤
│ ⏪ 双时态时间轴 (零渐变 Chronograph) [|<] [▶ 播放] [>|] [1.0×] ──●──●──◉── LIVE · HEAD     │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. 关键交互与渲染规范（经验固化）

### 3.1 顶部单按钮整合：Hover 弹出 Droplist + 点击直接循环切换
- **2D / 3D / 视角合体按钮（`#view-mode-dropdown-wrap`）**：
  - **Hover 交互**：鼠标移入按钮即刻弹出 `.ks-toolbar-droplist#view-mode-droplist-menu`，可直接点选 `2D 流程图`、`2.5D 等轴沙盘`、`3D 低角度`、`3D 西侧俯瞰`、`3D 垂直俯视`。
  - **Click 交互**：直接点击按钮 `#view-mode-cycle-btn` 即可顺序循环切换视角与模式（`cycleViewPresetOrMode`），无需先点开菜单再选。
- **布局算法合体按钮（`#layout-dropdown-wrap`）**：
  - **Hover 交互**：鼠标移入按钮即刻弹出 `#layout-droplist-menu`，支持切换 4 种空间布局算法（`DAG 因果分层`、`时序脉冲流`、`实体引力中心`、`紧凑矩阵网格`）以及点击 `重置手动拖拽位置`。
  - **Click 交互**：直接点击按钮 `#layout-cycle-btn` 即可顺序循环切换布局算法（`cycleSpatialLayoutAlgorithm`），所有节点与文档范围平滑插值过渡。
- **移除左下角冗余卡片预览**：
  - 画布左下角不设浮动节点详情卡片（避免与右侧文档抽屉信息重复），保持视口干净。

### 3.2 舞台切换（Stage Toggle）与右侧纯文档容器抽屉
- **空间画布 ⇄ 文档预览一键切换（`#stage-toggle-canvas` / `#stage-toggle-preview` 或 `⌘\`）**：
  - **文档预览模式（`preview`）**：文档区域 `100%` 铺满主舞台（Full-Bleed），`.obsidian-properties-panel` 与 `.cm-content` 宽度完全自适应撑满容器，零多余留白。
  - **空间画布模式（`canvas`）**：右侧文档面板化身为三态抽屉（`closed: 18px`、`peek: 76px`、Hover 半展开 `280px`、`expanded` 展示用户拖拽宽度，默认 `560px`）。
- **纯文档容器铁律（禁止宽度重排抖动）**：
  - 抽屉在未展开（`76px`）或 Hover 半展开（`280px`）时，**不添加任何额外胶囊或自定义预览 DOM**，直接展示原生的文档容器本身；
  - 抽屉宽度统一收敛到 `--drawer-w`（写在 `#unified-main-stage` 上，默认 `560px`），把手条伸缩一律走 `translateX(calc(100% - Npx))`，因此 rail 动画期间容器宽度恒定，内部 Markdown 标题、属性表格与 CodeMirror 代码行**零折行、零排版抖动**；
  - `width` **绝不参与 CSS `transition`**：只有用户主动拖拽宽度时，文档才会随指针实时重新折行。
- **宽度拖拽与状态吸附（Drag-Resize & Live Snap）**：
  - 抓取左缘 `8px` 手柄（`.drawer-edge-grip`，`cursor: col-resize`）拖拽展开态宽度，区间 `300px–920px` 且不超过舞台 `72%`；`closed` / `peek` 把手条整条都是拖拽命中区，可直接拉出；
  - 拖拽过程中阈值**实时换态**（无需松手确认）：从把手条拉出超过 `360px` 立即展开、展开态收窄到 `300px` 以下立即回落到 `76px` 把手条、低于 `48px` 进一步收进 `18px`；`300px–360px` 为滞回死区，避免边界反复抖动；
  - 单击把手条仍保持原有展开语义：位移超过 `3px` 才判定为改宽，且改宽结束后吞掉尾随的 `click`，避免「刚收窄就被重新展开」；双击手柄复位到 `560px`（与左侧边栏手柄一致）；
  - 宽度与状态一起持久化在 `keystone_right_drawer_state_v1`；窗口变窄时按舞台 `72%` 上限重新夹取。
- **左缘手柄可见性（Expanded-Only Faded Grip）**：
  - `.drawer-edge-grip` 的 `2px` 竖条**仅在 `expanded`（点击展开）状态淡显**（`opacity: 0.28`），静置时几乎不可见；
  - 直接 Hover 手柄（`8px` 命中区）或正在拖拽宽度（`[data-drawer-resizing="true"]`）时显化到 `opacity: 1`、背景 `0.42` 并加长到 `52px`；
  - `closed` / `peek` 下竖条完全不可见，但保留 `col-resize` 命中区，保证把手条依然可被拉出。
- **未展开态收紧 + 淡化（Rest Tuck & Ghost Fade）**：
  - `closed` / `peek` 静置时仅露出 `18px` / `76px` 把手条，并整体 `opacity` 淡化（`0.42` / `0.6`），让抽屉把手融进画布而不是浮在画布之上；
  - Hover（含 JS 置位的 `[data-drawer-hover="true"]`）或 `expanded` 时 `opacity` 平滑回升至 `1`，配合加宽的 Hover 半展开实现“静置退让、需要时浮现”。
- **阴影按需浮现（Hover / Expanded-Gated Shadow）**：
  - 静置态不投影：`box-shadow` 仍声明为与原设计**完全同构**的 4 段阴影列表（2 段外投影 + 2 段 `inset` 高光），仅把外投影颜色置为全透明；
  - 仅 Hover（`closed` / `peek`）或 `expanded` 时插值为实体投影。切忌直接写 `box-shadow: none`——`none` 无法与含 `inset` 的混合阴影列表插值，过渡会瞬间跳变而非平滑浮现。

### 3.3 2D / 3D 文档范围层（Doc Territory）与 2.5D 地面层一体倾斜
- **默认淡化、聚焦显化（Focus-Reactive Territory Opacity）**：
  - 无论是 2D 还是 3D 模式，每个案卷的文档范围背景与边框默认保持低对比度淡化状态（避免抢夺节点视觉焦点）；
  - 当鼠标移入该文档范围、选中/悬停该案卷内的节点、或该案卷处于视口中心聚焦区域时，其背景、边框与顶部标题栏通过 `territoryFocusAlphaMap` 平滑提亮显化。
- **2D 顶部信息栏防溢出**：
  - 2D 文档范围顶部栏严格通过 `ctx.clip()` 裁剪，并根据右侧节点计数胶囊剩余像素宽度调用二分测量函数 `truncateTextToWidth` 动态截断标题与路径，彻底杜绝长标题与右侧徽章重叠或溢出边界。
- **3D / 2.5D 地面层与顶部信息栏一体倾斜**：
  - 在 2.5D/3D 沙盘模式下，文档范围底板（Island Base）、圆角边框、地表网格以及**顶部信息栏（含状态圆点、文档标题、相对路径、节点数徽章）**共同属于底层物理范围层；
  - 渲染时提取当前 2.5D 等轴测平面的精确仿射变换矩阵 `ctx.transform(ux, uy, vx, vy, pNW.x, pNW.y)`（其中 `u = (pNE - pNW) / localW`，`v = (pSW - pNW) / localH`），使顶部信息栏与底板完全贴合地面同步倾斜旋转，而上层 3D 拟物节点的悬浮铭牌文案保持水平正立。
  - 3D 模式下文档范围默认保留充足边界冗余（可在设置中切换 `宽松 +96px` / `标准 +68px` / `紧凑 +48px`），避免 3D 建筑靠近边缘产生拥挤感。

### 3.4 2D 工作流 vs. 2.5D/3D 低多边形拟物建筑建模
- **2D 模式（Workflow UI/UX）**：
  - 每个节点渲染为带左右输入/输出端口（`inPort` / `outPort`）、顶部极性状态条、类型徽章与双行摘要的标准工作流卡片，连线从源节点右端口水平切出并平滑接入目标节点左端口。
- **2.5D / 3D 模式（Low-Poly Skeuomorphic Sandbox）**：
  - 每个节点在等轴测沙盘底座上渲染为语义匹配的拟物低多边形 3D 建筑：
    - `Fact (事实)`：拟物勘探雷达塔（带旋转抛物面雷达天线与遥测光槽）；
    - `Note / Hypothesis (推演)`：低多边形测地线穹顶观测站与天文望远镜筒；
    - `Decision / Outcome (决定)`：指挥要塞大厦与反应堆双翼塔楼；
    - `Principle (原则)`：黄金拱顶石阶梯圣殿与悬浮八面体晶石；
    - `Falsified (已证伪)`：坍塌废墟切块 + 四角绯红激光警戒桩。

### 3.5 节点自由拖拽 + 位置自动持久化
- **全模式 1:1 自由拖拽**：
  - 在 2D 与 2.5D/3D 模式下均可直接按住任意节点自由拖拽；3D 模式下通过对 2.5D 等轴测投影雅可比矩阵求逆，将屏幕像素位移精确反解为沙盘地面坐标增量 `(dWx, dWy)`，保证节点 1:1 紧跟鼠标指针移动，且所属文档范围边界实时自适应包裹。
- **自动持久化与一键重置**：
  - 松开鼠标即刻将当前项目、当前布局算法、当前维度下的自定义节点坐标持久化至 `localStorage`（`keystone_custom_node_positions_v1`）；随时可在布局下拉菜单中点击 `重置手动拖拽位置` 恢复算法默认排布。

### 3.6 单节点 Hover 独立上浮 vs. 选中时才按因果链路高亮 + 边/粒子防疲劳
- **Hover 与选中严格解耦**：
  - **Hover 单个节点（`hoveredNodeId`）**：仅触发该节点自身的平滑上浮微动效（`nodeHoverLiftMap`）与边框高亮，绝不连带高亮其他节点或压暗画布，避免鼠标划过画布时产生闪烁干扰。
  - **点击选中节点（`focusedNodeId`）**：仅在点击选中某个节点时，才通过 `computeConnectedSubgraph` 高亮其完整上下游因果链路与关联边，并压暗无关节点；点击空白处即可清除选中态。
- **软连接贝塞尔边与视角联动显隐（Camera-Reactive Anti-Fatigue Edges）**：
  - 2D 与 3D 边均采用张力自适应的软连接三次贝塞尔曲线（3D 模式下贴地光轨 + 悬浮拱形能量桥双层绘制）；
  - 3D 边与脉冲粒子跟随镜头移动能量（`cameraMotionEnergy`）与聚焦状态动态显化/淡化：静止且未选中节点时，非主干边与粒子自动降低透明度与密度以消除视觉疲劳；平移、缩放、旋转视角或选中节点时平滑显化。

### 3.7 左侧三独立 Tab 导航栏、统一新建弹窗与底部零渐变时间轴
- **最左 Icon Ribbon（`#obsidian-ribbon`）与三独立全高面板（禁止混排列表）**：
  - 左侧栏严格拆分为 3 个互斥的全高专属 Tab（由 `#obsidian-ribbon` 的 `[data-ribbon-tab="docs" | "entities" | "mutations"]` 切换，严禁将实体脉络与变更历史塞进同一个列表）：
    1. **`项目文档`（`#sidebar-panel-docs`）**：按三层认知漏斗分组展示 **结构化卷宗 (`cases/*.md`)**、**随写与来源 (`sources/*.md`)** 与 **原则与规范 (`principles/*.md`)**，每个条目副标题显示带项目隔离前缀的落盘路径（`<active_project_id>/cases/<slug>.md`），鼠标移入在右侧弹出完整标题 Tooltip（`#ks-sidebar-tooltip`）。
    2. **`实体脉络`（`#sidebar-panel-entities`）**：独立展示跨案卷 `@entity` 人物/组织/系统轨迹卡片及出现频次，点击即在 2D/3D 画布中点亮对应实体光轨。
    3. **`变更历史`（`#sidebar-panel-mutations`）**：独立展示 `mutation_log` 写入流水卡片与顶部一键回退按钮（`#sidebar-undo-latest-btn`）。
  - 最左 Ribbon 底部固定提供 **工作台设置按钮（`#ribbon-settings-btn`）**，唤起 `#ks-settings-modal` 弹窗。
- **统一新建文档弹窗（`#create-doc-modal`）与三层认知漏斗联动**：
  - 点击侧栏顶部的 **`+ 随写`（`#new-source-btn`）** 或 **`+ 卷宗`（`#new-case-btn`）** 均唤起同一个自定义模态框 `#create-doc-modal`（严禁调用系统原生 `window.prompt`），并自动预选中对应分段 Tab（`自由随写 Source` 或 `结构化卷宗 Case`）。
  - 弹窗内含 `.ks-doc-kind-slider` 滑块过渡、`.ks-doc-source-collapse` 随写专属字段平滑折叠、以及内嵌项目隔离路径前缀（`<active_project_id>/cases/` 或 `<active_project_id>/sources/` + `.md`）的 `.ks-input-affix-wrap` 输入槽。
  - 在右侧文档抽屉打开 `sources/*.md` 随写时，自动展示“随写阅读与一键提炼”工具条，支持将随写段落提炼为目标卷宗中的结构化因果节点并自动挂载 `- @source: sources/<file>.md#L<start>-L<end> "<quote>"` 溯源胶囊。
- **底部双时态时间轴（禁止任何 CSS 渐变）**：
  - 严格禁止 `linear-gradient` / `radial-gradient`，采用权威瑞士计时器/工业时间尺风格：纯色暗底、`1px` 精密刻度线、纯色关键帧状态锚点（金色新增、天蓝分叉、绯红证伪）、悬浮游标预览与 `|<`、`▶ 播放`、`>|`、`1.0×/1.5×/2.0×` 播放控制。

---

## 4. Tauri v2 核心 IPC 契约 (`src-tauri` <-> `src`)

> **路径约定**：以下 IPC 参数中的 `rel_path` 均为相对于当前活动项目 Vault 根目录的路径（如 `cases/2025-w-partnership.md` 或 `sources/2026-06-17-w-meeting.md`）；而在前端 UI 展示给用户时统一拼接项目前缀 `${SNAP.active_project_id}/${rel_path}`。

| Command 名称 | 参数 | 说明 |
| :--- | :--- | :--- |
| `snapshot_state` | `{}` | 获取当前多项目列表、活动项目文件树（含 `cases` / `sources` / `principles`）、双时态节点/边快照与时间轴状态 |
| `switch_project` | `{ project_id: string }` | 切换当前激活的多文档独立 Vault 项目 |
| `create_project` | `{ project_id, name, mode, description }` | 创建新的多文档项目并初始化独立 Vault 目录与示例文档 |
| `open_markdown_file` | `{ rel_path: string }` | 切换当前打开的案卷（`cases/*.md`）、随写（`sources/*.md`）或原则（`principles/*.md`）文件 |
| `save_markdown_file` | `{ rel_path: string, content: string }` | 实时保存 CodeMirror 6 修改并在 `<5ms` 内增量同步至 SQLite 与空间画布 |
| `create_markdown_file`| `{ case_id: string, title: string }` | 在当前项目 Vault 下新建结构化 Markdown 案卷文件（`cases/<case_id>.md`） |
| `create_source_file` | `{ source_id: string, title: string, source_type?: string }` | 在当前项目 Vault 下新建长期自由随写/原始来源文件（`sources/<source_id>.md`） |
| `extract_source_to_case` | `{ source_path: string, target_case_id: string, excerpt?: string }` | 从 `sources/*.md` 随写中提炼结构化因果节点织入目标 `cases/*.md`，并自动附加 `@source` 行号溯源引用 |
| `set_viewport_dimension` | `{ dimension: '2d' \| '2.5d' \| '3d' }` | 同步当前空间视口维度状态 |
| `set_scrubber_timestamp` | `{ timestamp: string \| null }` | 更新双时态时间回溯滑块时间戳（`null` 表示回到 `LIVE`） |
| `highlight_entity_thread`| `{ entity_name: string \| null }` | 点亮或清除指定 `@entity` 跨案卷实体轨迹脉络 |
| `set_visual_theme` | `{ theme_id: string }` | 切换沙盘世界主题（`tva_timeline` / `blueprint_cad` / `outer_wilds_stars`） |
| `set_active_branch` | `{ branch_id: string, compare_with_main: boolean }` | 切换主线或 `what-if/*` 平行世界线分支 |
| `submit_cmd_k_dump` | `{ case_id?: string, raw_text: string }` | 提交自然语言，自动归类织入 `.md` 并在画布中长出新节点 |
| `distill_principle` | `{ title: string, content: string, linked_nodes?: string[] }` | 提炼复盘原则并直接写入 `principles/core-principles.md`，建立 `-> links:` 边且支持一键 Undo |
| `create_what_if_branch` | `{ branch_slug: string, pivot_node_id: string, hypothesis_text: string, decision_text: string }` | 基于锚点节点创建反事实 `what-if/*` 沙盒平行分支并切换画布观察 |
| `simulate_external_agent_trigger` | `{ agent_name: string, action_kind: string }` | 模拟或接收来自外部 Agent（`Claude Code` / `Cursor` / `Codex CLI`）的反向触发写入、证伪或分叉 |
| `undo_last_mutation` | `{ mutation_id?: string }` | 从 `mutation_log` 一键无损回退最近一次写入 |

---

## 5. 右侧常驻双模因果助理面板 (`#agent-panel-view`) 与外部 MCP 活动流

摒弃遮挡 2D/3D 画布的居中模态大弹窗，将 AI 助理直接内嵌至右侧可拖拽宽度的文档容器（`#obsidian-editor-pane`，默认 `560px`），通过顶部 **`文档 | 助理`** 分段开关与纯文档容器共享同一物理容器（支持 `⌘J` / `⌘K` 唤起，点击右上角 `最大化` 可进入全屏居中 **专注模式 Focus Mode**）：

1. **顶部上下文芯片栏（Context Chips Bar `#agent-context-bar`）**
   - 自动挂载当前聚焦节点（`#node-id`）、打开案卷、高亮 `@entity`、时间轴历史截面与 `what-if/*` 分支（直接对应 `keystone_recall` 检索参数）。
   - 开启 `跟随画布` 时，在左侧 2D/3D 画布点击任意节点即实时切换助理挂载上下文，**全程不遮挡画布、不中断对话**。
2. **单一智能输入框（Unified Composer `#agent-composer-input`）**
   - 取消割裂的多 Tab 切换，仅保留一个自动增高输入框：自动识别自然语言提问（`仅讨论，不写入`）与陈述句事实/决定归档（`将写入 cases/*.md · 点击切为仅讨论`）。
   - 支持 `/` 呼出技能菜单（`/总结`、`/诊断`、`/推演`、`/沉淀`、`/实体`、`/织入`）与 `@` 引用菜单（将任意 `#node`、`@entity` 或案卷固定到上下文）。
3. **四层结构化回答与内联动作卡片（4-Layer Message & Inline Result Cards）**
   - **第 1 层**：默认折叠的单行工具调用轨迹（`<details class="ap-trace">`，展示 `keystone_recall` / `keystone_upsert` 与毫秒耗时）。
   - **第 2 层**：自然语言正文，所有 `#node-id`、`@YYYY-MM-DD`、`what-if/*`、`@entity` 渲染为可交互芯片（`.ap-ref`）——**Hover 即在左侧画布单点上浮预览，点击即驱动相机飞跃聚焦（面板保持常驻不关闭）**。
   - **第 3 层**：内联结果卡片（`.ap-card`，1px 细边框 + 2px 左侧状态色条）：包含 `.md` 写入 Diff 卡片（附内联一键 `撤销`）、`What-If` 分支创建卡片、以及**内联可编辑的「原则草案」卡片**（确认后写入 `principles/core-principles.md`）。
   - **第 4 层**：最多 3 个下一步追问胶囊（`.ap-followup`）。
4. **外部 Agent (MCP) 配置与实时活动流分离**
   - 一次性 MCP 接入配置（`Claude Code`、`Cursor`、`Codex CLI`）收纳于左下角 **`偏好设置 → Agent 接入 (MCP)`**。
   - 外部 Agent 的实时写入、证伪与分支推演统一汇聚于助理面板右上角 **`对话 | 活动`** 切换下的活动流（`#agent-activity-view`，带未读计数徽章与 `定位 / 讨论 / 撤销` 按钮），绝不打断正在进行的对话流。


