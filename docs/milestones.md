# 基线验收门禁与核心工程经验参考 (Baseline Gates & Engineering Reference)

Keystone 的基础内核（M1 双时态存储与 MCP 闭环、M2 多维拓扑与非破坏性证伪传导、M3 桌面空间工作台与多轮交互打磨）已全部完成并固化为自动化回归门禁。本文档保留长期有效的**系统验收不变量（Regression Gates）**与在实战迭代中沉淀的**关键工程经验与实现参考**，供后续阶段演进使用。

---

## 1. 已固化基线与自动化回归门禁 (Permanent Regression Gates)

任何对 `crates/*` 或 `apps/desktop` 的修改，必须通过以下全部自动化门禁：

| 门禁套件 | 测试入口文件 | 核心守护的不变量与性能红线 |
| :--- | :--- | :--- |
| **M1 存储、无损往返与召回门禁** | [`crates/keystone-core/tests/m1_acceptance.rs`](../crates/keystone-core/tests/m1_acceptance.rs) | • **无损 Round-Trip 与逐字节 Undo**：`keystone_upsert` 织入 `.md` 后执行 `undo`，文件内容 100% 逐字节还原，零注释或章节丢失。<br>• **性能红线**：单案卷增量同步 `<5ms`；1,000 节点库混合召回（FTS5 + `@entity` + 图遍历 + 原则关联）`<3ms`。<br>• **重建幂等**：删除 `graph.sqlite` 后 `ks rebuild` 生成的表快照 Hash 100% 一致。 |
| **MCP 端到端协议门禁** | [`crates/ks/tests/mcp_e2e.rs`](../crates/ks/tests/mcp_e2e.rs) | • `ks mcp` 通过标准 `stdio` JSON-RPC 完整闭环 `keystone_recall`、`keystone_upsert`、`keystone_invalidate`、`keystone_branch_what_if`、`keystone_overview` 五大工具。 |
| **M2 双时态证伪传导与多模门禁** | [`crates/keystone-core/tests/m2_acceptance.rs`](../crates/keystone-core/tests/m2_acceptance.rs) | • **非破坏性证伪与递归 `stale` 传导**：推翻旧节点时绝不物理删除，标记 `falsified @date` 并沿正向因果链将下游置为 `stale`。<br>• **认知时间切片（`as_of_time`）**：历史时间点回溯时精准还原当时的有效认知状态。<br>• **确定性空间布局与离线 BYOK**：500 节点 `<3ms` 零重叠坐标计算；三大内置 Mode 与离线 Ollama 路由可用。 |
| **M3 120fps 渲染与主题切换门禁** | [`crates/keystone-renderer/tests/m3_acceptance.rs`](../crates/keystone-renderer/tests/m3_acceptance.rs) | • 300 节点 + 500 边场景下，视角变形、时间轴拖拽与三套主题实时切换单帧耗时 `<8.3ms`（120fps），卡片贴片与连线零漂移。 |
| **Tauri 宿主与前端工作台门禁** | [`apps/desktop/src-tauri/src/lib.rs`](../apps/desktop/src-tauri/src/lib.rs)<br>[`apps/desktop/src/workbench.test.ts`](../apps/desktop/src/workbench.test.ts) | • YAML Frontmatter 无损拆分与重组、CodeMirror 6 行内语义 Token 扫描、128×64 离屏 Canvas 栅格化、全量 IPC 契约与多项目工作台 UI 约束验证。 |

---

## 2. 核心工程经验与架构参考 (Proven Patterns & Lessons Learned)

以下是在桌面工作台与空间画布多轮打磨中沉淀的关键技术方案，后续扩展新视图或交互时应直接复用：

### 2.1 2.5D 等轴测地面层一体倾斜矩阵（Unified Ground-Plane Affine Transform）
- **问题背景**：在 2.5D/3D 沙盘模式下，如果文档范围底板（Island Base）按等轴测顶点连线绘制，而顶部的文档标题、路径与节点数徽章直接用屏幕水平坐标绘制，会导致顶部信息栏与倾斜底板产生严重的视觉割裂感（像悬浮在半空的貼纸，而非底层范围的一部分）。
- **标准解法**（见 [`drawLowPolySandboxIsland`](../apps/desktop/src/browserEntry.ts)）：
  - 由于 `isoProject(wx, wy, 0)` 在 `z = 0` 地面层上是严格的仿射映射，取局部宽高 `(localW, localH)` 对应的三个等轴测投影角点 `pNW`、`pNE`、`pSW`，即可构造精确的 2D Canvas 仿射矩阵：
    $$u_x = \frac{p_{NE}.x - p_{NW}.x}{\text{localW}}, \quad u_y = \frac{p_{NE}.y - p_{NW}.y}{\text{localW}}$$
    $$v_x = \frac{p_{SW}.x - p_{NW}.x}{\text{localH}}, \quad v_y = \frac{p_{SW}.y - p_{NW}.y}{\text{localH}}$$
  - 调用 `ctx.transform(ux, uy, vx, vy, pNW.x, pNW.y)` 后，在局部平面坐标系 `[0..localW, 0..localH]` 内绘制圆角底板、地表网格、顶部信息栏分隔线、圆点、截断后的标题与节点数胶囊徽章，即可让整个底层文档范围与地面 100% 融为一体并随视角旋转倾斜；而 Layer 3 的 3D 建筑悬浮铭牌则脱离该地面矩阵，保持水平正立易读。

### 2.2 2.5D/3D 沙盘节点的 1:1 逆雅可比自由拖拽（Inverse Isometric Jacobian Dragging）
- **问题背景**：在倾斜旋转的 2.5D/3D 视角下拖拽节点时，若直接将屏幕像素位移 `(dx, dy)` 叠加到世界坐标 `(wx, wy)`，节点移动方向会与鼠标轨迹偏离。
- **标准解法**：
  - 对地面等轴测投影的 $2 \times 2$ 雅可比矩阵求逆：
    $$\begin{bmatrix} J_{11} & J_{12} \\ J_{21} & J_{22} \end{bmatrix} = \begin{bmatrix} \cos\theta & -\sin\theta \cdot 0.48 \\ \sin\theta \cdot 0.28 \cdot \text{pitch} & \cos\theta \cdot \text{pitch} \end{bmatrix}$$
  - 由逆矩阵实时解出世界坐标增量 `(dWx, dWy)`，实现 2D 与 2.5D/3D 模式下完全一致的 1:1 跟手拖拽体验，并在 `mouseup` 时按 `${projectId}::${layoutAlgo}::${mode}::${nodeId}::${branchId}` 键自动持久化至 `localStorage`。

### 2.3 消除画布缩放文字抖动（World-Space Scaling + Memoized Logical Wrapping）
- **问题背景**：若在屏幕空间动态计算 `fontSize = Math.round(11 * zoom)` 并每帧调用 `measureText` 折行，缩放动画中字号取整跳变会导致中文段落频繁重新换行与剧烈抖动。
- **标准解法**：
  - 在外层统一执行 `ctx.translate(panX, panY); ctx.scale(zoom, zoom)`，所有字体大小与卡片尺寸固定为逻辑世界单位（如 `10px`、`228×82`），并将 CJK 折行结果按 `${text}::${logicalMaxWidth}::${maxLines}` 缓存在 `textWrapCache` 中，保证任意缩放倍率下排版绝对稳定。

### 2.4 纯文档容器抽屉的防重排裁剪（Fixed-Width Inner Container Clipping）
- **问题背景**：右侧文档抽屉在未完全展开（`92px`）与 Hover 半展开（`280px`）到完全展开（`560px`）切换时，若内部容器宽度随外层抽屉宽度变化，会导致 Markdown 标题、属性网格与 CodeMirror 编辑器在动画期间不断重新折行。
- **标准解法**：
  - 外层 `#obsidian-editor-pane` 负责过渡宽度（`92px` / `280px` / `560px`）并设置 `overflow: hidden`；内层 `.editor-pane-inner-fixed` 锁定固定宽度 `560px`（仅在切换到全屏 `Document Preview` 舞台时切换为 `width: 100%` 铺满容器）。无需增加任何额外状态或冗余预览卡片，抽屉伸缩如精密滑门般顺滑。

### 2.5 视觉降噪与焦点层次（Anti-Fatigue Visual Hierarchy）
- **单节点 Hover vs. 选中链路高亮解耦**：
  - 鼠标悬停（`hoveredNodeId`）仅让当前单节点自身轻微上浮（`nodeHoverLiftMap`），不触发全图压暗或关联边高亮；仅在点击选中（`focusedNodeId`）时才通过 `computeConnectedSubgraph` 点亮上下游因果链。
- **文档范围与 3D 边/粒子的动态显隐**：
  - 文档范围底板与边框默认淡化，仅在鼠标移入、包含焦点节点或处于视口中心时平滑提亮（`territoryFocusAlphaMap`）。
  - 3D 边与粒子受镜头运动能量 `cameraMotionEnergy` 与焦点状态联合调制，静止观察时保持克制清爽，移动视角或聚焦链路时丝滑显化。
