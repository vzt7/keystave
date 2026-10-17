# 自动化回归门禁与高频踩坑防回归手册 (Quality Gates & Pitfalls Playbook)

本文档承载 Keystone 的两大质量防线：
1. **永久自动化回归门禁（Permanent Regression Gates）**：任何代码提交前必须 100% 通过的测试与性能基线。
2. **高频反复问题与标准工程解法（Recurring Pitfalls & Proven Recipes）**：在多轮研发迭代中反复遇到或极易踩中的工程陷阱与标准解法。修改相关模块前**必须先核对本清单**。

---

## 1. 永久自动化回归门禁 (Permanent Regression Gates)

任何对 `crates/*` 或 `apps/desktop` 的修改，必须通过以下全部自动化门禁：

| 门禁套件 | 测试入口文件 | 核心守护的不变量与性能红线 |
| :--- | :--- | :--- |
| **M1 存储、无损往返与召回门禁** | [`crates/keystone-core/tests/m1_acceptance.rs`](../crates/keystone-core/tests/m1_acceptance.rs) | • **无损 Round-Trip 与逐字节 Undo**：`keystone_upsert` 织入 `.md` 后执行 `undo`，文件内容 100% 逐字节还原，零注释或章节丢失。<br>• **性能红线**：单案卷增量同步 `<5ms`；1,000 节点库混合召回（FTS5 + `@entity` + 图遍历 + 原则关联）`<3ms`。<br>• **重建幂等**：删除 `graph.sqlite` 后 `ks rebuild` 生成的表快照 Hash 100% 一致。 |
| **MCP 端到端协议门禁** | [`crates/ks/tests/mcp_e2e.rs`](../crates/ks/tests/mcp_e2e.rs) | • `ks mcp` 通过标准 `stdio` JSON-RPC 完整闭环 `keystone_recall`、`keystone_upsert`、`keystone_invalidate`、`keystone_branch_what_if`、`keystone_overview` 五大工具。 |
| **M2 双时态证伪传导与多模门禁** | [`crates/keystone-core/tests/m2_acceptance.rs`](../crates/keystone-core/tests/m2_acceptance.rs) | • **非破坏性证伪与递归 `stale` 传导**：推翻旧节点时绝不物理删除，标记 `falsified @date` 并沿正向因果链将下游置为 `stale`。<br>• **认知时间切片（`as_of_time`）**：历史时间点回溯时精准还原当时的有效认知状态。<br>• **确定性空间布局与离线 BYOK**：500 节点 `<3ms` 零重叠坐标计算；三大内置 Mode 与离线 Ollama 路由可用。 |
| **M3 120fps 渲染与主题切换门禁** | [`crates/keystone-renderer/tests/m3_acceptance.rs`](../crates/keystone-renderer/tests/m3_acceptance.rs) | • 300 节点 + 500 边场景下，视角变形、时间轴拖拽与三套主题实时切换单帧耗时 `<8.3ms`（120fps），卡片贴片与连线零漂移。 |
| **Tauri 宿主与前端工作台门禁** | [`apps/desktop/src-tauri/src/lib.rs`](../apps/desktop/src-tauri/src/lib.rs)<br>[`apps/desktop/src/workbench.test.ts`](../apps/desktop/src/workbench.test.ts) | • YAML Frontmatter 无损拆分与重组、CodeMirror 6 行内语义 Token 扫描、128×64 离屏 Canvas 栅格化、全量 IPC 契约与多项目工作台 UI 约束验证。 |

---

## 2. 十大高频踩坑记录与防回归解法 (Recurring Pitfalls Playbook)

### 坑位 1：【构建内嵌陷阱】修改 `apps/desktop/src/*` 后直接跑 `cargo test` 未生效或构建失败
- **现象**：修改了前端 TypeScript 代码（如 `browserEntry.ts`），直接运行 `cargo test` 或启动桌面端，发现行为毫无变化，或报 `dist/workbench-bundle.js` 找不到。
- **根因**：[`apps/desktop/src-tauri/src/main.rs`](../apps/desktop/src-tauri/src/main.rs) 通过 `include_str!("../../dist/workbench-bundle.js")` 在编译期将前端打包产物静态内嵌进二进制。
- **铁律解法**：只要修改了 `apps/desktop/src/*` 下的任何文件，**必须先执行 `pnpm --filter @keystone/desktop run build`**，再执行 `cargo test`、`cargo clippy` 或桌面端运行。

### 坑位 2：【双端 HTML 快照不同步】改了 `main.rs` 弹窗/DOM 结构却导致 `pnpm test` 失败（或反之）
- **现象**：在 [`apps/desktop/src-tauri/src/main.rs`](../apps/desktop/src-tauri/src/main.rs) 中更新了 HUD HTML 结构（如 `#create-doc-modal`、顶栏按钮或侧栏 ID），但前端单测 [`apps/desktop/src/workbench.test.ts`](../apps/desktop/src/workbench.test.ts) 依然报错或断言缺失。
- **根因**：Tauri 桌面运行时加载 `main.rs` 内置的 HTML/CSS，而前端 Vitest 单测还会针对 [`apps/desktop/src/WorkbenchHud.ts`](../apps/desktop/src/WorkbenchHud.ts) 的静态渲染模板做结构与契约断言。
- **铁律解法**：新增或修改核心 HUD 容器、Modal 弹窗结构或关键 DOM ID 时，**必须同步更新 `main.rs` 与 `WorkbenchHud.ts`**。

### 坑位 3：【顶栏与弹窗裁剪陷阱】自定义下拉菜单被 `.obsidian-topbar` 的 `overflow` 截断
- **现象**：把自定义 `<select>` 下拉列表作为 `position: absolute` 子元素渲染在 `.obsidian-topbar` 内，展开后菜单下半部分完全被顶栏底边裁掉不可见。
- **根因**：`.obsidian-topbar` 为了支持窄窗口横向滚动设置了 `overflow-x: auto; overflow-y: hidden;`，CSS 规范中只要任意一轴非 `visible`，另一轴也会形成裁剪上下文。
- **铁律解法**：所有下拉选择器的弹出菜单一律渲染在挂载于 `document.body` 的单例 `#ks-custom-select-portal`（`position: fixed; z-index: 650`）中，通过 `getBoundingClientRect()` 动态计算屏幕坐标，绝不在父容器内部直接绝对定位展开。

### 坑位 4：【原生 `<select>` 箭头紧贴右边框或盖住文字】
- **现象**：未重置外观的 `<select>` 在 macOS WebView 下右侧小箭头紧贴边框，或者长选项文字直接压在箭头图标上。
- **铁律解法**：
  1. CSS 层面对所有 `select`（`.ks-select`、`.ks-settings-row select`、`.ks-form-field > select`）统一设置 `-webkit-appearance: none; appearance: none;`、自定义右侧 SVG 箭头 `background-position: right 10px center` 以及 `padding-right: 28px–34px`；
  2. 运行时通过 `initCustomSelectsAndMenuHoverTransitions()` 将其渐进增强为 `.ks-custom-select` 自定义按钮与 Portal 菜单。

### 坑位 5：【多项目路径混淆】UI 显示路径缺项目前缀 vs. 后端 IPC `rel_path` 误传项目前缀
- **现象**：用户疑惑“不同项目的文档都存在同一个 `cases/<name>.md` 路径下吗？”；或者反过来把带项目 ID 的路径传给 `open_markdown_file` 导致后端找不到文件。
- **根因**：在 [`crates/keystone-renderer/src/workbench.rs`](../crates/keystone-renderer/src/workbench.rs) 中，每个项目（如 `proj-2025-venture`、`proj-chronos-novel`）拥有各自独立的 `Vault` 根目录（`<project_id>/cases/*.md`、`<project_id>/sources/*.md`）。后端 IPC 接口接收的 `rel_path` 是**相对于当前活动项目 Vault 根目录**的相对路径（即 `cases/xxx.md`），但 UI 若直接原样展示 `cases/xxx.md`，用户看不出项目级目录隔离。
- **铁律解法**：
  - **UI 展示层**（新建弹窗 `#new-doc-path-prefix` / `#new-doc-path-preview`、左侧文档树 `.tree-path`、项目概览卡片、顶部 `#active-tab-filename`）：统一拼接当前项目前缀 `${SNAP.active_project_id}/${rel_path}`（例如 `proj-2025-venture/cases/2025-w-partnership.md`）。
  - **IPC 调用层**（`open_markdown_file`、`save_markdown_file`、`create_markdown_file`、`create_source_file`）：继续传相对当前 Vault 根的 `cases/<slug>.md` 或 `sources/<slug>.md`（存放在 `data-doc-path` 属性中）。

### 坑位 6：【右侧抽屉重排抖动】抽屉展开/收起动画期间 Markdown 与代码行不断重新折行
- **现象**：右侧文档抽屉在 `closed (18px)`、`peek (76px)`、Hover 半展开（`280px`）与 `expanded (560px)` 之间切换时，如果对 `width` 做过渡动画，容器内的标题、属性表和编辑器每帧都在重新排版抖动。
- **铁律解法**：
  - **动画只动 `transform`，绝不过渡 `width`**：抽屉宽度固定由 `#unified-main-stage` 上的 `--drawer-w`（默认 `560px`，可拖拽 `300px–920px`）决定；`closed` / `peek` 把手条伸缩一律使用 `transform: translateX(calc(100% - Npx))`，容器物理宽度全程不变，动画期间零重排。
  - **仅主动拖拽才改写 `--drawer-w`**：只有用户按住左缘 `.drawer-edge-grip` 拖拽时才实时更新 `--drawer-w` 并按 `360px`（展开）/ `300px`（收起为 `76px`）/ `48px`（收进 `18px`）阈值实时换态；拖拽位移 `> 3px` 时吞掉尾随 `click` 事件，防止松手后误触发点击展开。

### 坑位 7：【复合阴影过渡跳变】`box-shadow: none` 无法与含 `inset` 的多层阴影平滑插值
- **现象**：抽屉静置态写 `box-shadow: none`，Hover 或展开态写 2 层外投影 + 2 层 `inset` 内高光，结果过渡动画完全失效，阴影在开始/结束瞬间生硬跳变。
- **根因**：浏览器 CSS 引擎无法在 `none` 与含 `inset` 的复合阴影列表之间做数值插值。
- **铁律解法**：静置态必须保留与激活态**完全同构的 4 段 `box-shadow` 声明**，仅把外投影的 `rgba(...)` 透明度置为 `0`。

### 坑位 8：【画布缩放文字抖动】在屏幕空间按 `Math.round(fontSize * zoom)` 动态算字号
- **现象**：滚轮缩放 2D/3D 画布时，中文卡片文字忽大忽小、频繁重新换行跳动。
- **铁律解法**：外层统一执行 `ctx.translate(panX, panY); ctx.scale(zoom, zoom)`，所有字号与卡片尺寸固定使用逻辑世界坐标（如 `10px`、`228×82`），并将 CJK 折行结果按 `${text}::${logicalMaxWidth}::${maxLines}` 缓存在 `textWrapCache` 中（`wrapCjkTextCached`）。

### 坑位 9：【2.5D 地面层与顶部信息栏割裂】等轴测底板倾斜但顶部标题栏水平悬浮
- **现象**：在 2.5D/3D 沙盘模式下，文档范围底板（Island Base）是斜的，但顶部的文档标题、路径和节点数胶囊如果直接用屏幕水平坐标绘制，会像一张浮在半空的水平贴纸，与底板严重割裂。
- **铁律解法**（见 [`drawLowPolySandboxIsland`](../apps/desktop/src/browserEntry.ts)）：
  - 取局部宽高 `(localW, localH)` 的三个等轴测投影角点 `pNW`、`pNE`、`pSW`，构造精确的 2D Canvas 地面仿射矩阵：
    $$u_x = \frac{p_{NE}.x - p_{NW}.x}{\text{localW}}, \quad u_y = \frac{p_{NE}.y - p_{NW}.y}{\text{localW}}, \quad v_x = \frac{p_{SW}.x - p_{NW}.x}{\text{localH}}, \quad v_y = \frac{p_{SW}.y - p_{NW}.y}{\text{localH}}$$
  - 调用 `ctx.transform(ux, uy, vx, vy, pNW.x, pNW.y)` 后，在 `[0..localW, 0..localH]` 局部坐标系内一体绘制底板、网格、顶部标题栏与徽章；而上层 3D 建筑的悬浮铭牌则脱离地面矩阵保持水平正立。

### 坑位 10：【2.5D 节点拖拽偏航 & 缩放焦点漂移】
- **现象**：
  1. 在旋转倾斜的 2.5D/3D 沙盘下拖拽节点，节点移动方向与鼠标方向不一致；
  2. 滚轮缩放阻尼动画过程中，鼠标指针原本指向的节点慢慢滑开。
- **铁律解法**：
  1. **逆雅可比矩阵反解拖拽增量**：对等轴测地面投影的 $2 \times 2$ 雅可比矩阵求逆，将屏幕像素位移 `(dx, dy)` 实时反解为世界坐标增量 `(dWx, dWy)`，实现全维度 1:1 跟手拖拽。
  2. **对数弹簧先行 + 锚点反推平移**：在 `stepCameraFrame` 中先由 `stepLogZoomSpring` 算出当前帧精确 `zoom`，再用锁定的光标世界锚点 `(anchorWorldX, anchorWorldY)` 反算 `panX = anchorScreenX - anchorWorldX * zoom`，保证缩放全程零漂移。
