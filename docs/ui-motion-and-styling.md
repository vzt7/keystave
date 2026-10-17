# 样式偏好与交互动效工程补充规范 (UI Motion & Styling Supplement)

> **权威优先级声明（Authority Order）**  
> 1. **最高视觉权威**：色板（Colors）、字体层级（Typography）、圆角（Shapes）、间距（Spacing）、层级深度（Elevation）与基础组件契约（Components）**100% 以根目录 [`DESIGN.md`](../DESIGN.md) 为最高权威**。  
> 2. **本文档定位**：作为 [`DESIGN.md`](../DESIGN.md) 的工程实现补充，沉淀工作台在多轮迭代中固化的**过渡动效曲线、微交互状态机、自定义门户组件（Portal Menus）、物理弹簧阻尼算法与局部样式实现偏好**。

---

## 1. 核心动效哲学与缓动体系 (Motion Philosophy & Easing Tokens)

Keystone 的动效遵循 **“克制、跟手、零布局重排（Zero-Reflow GPU Composition）”** 原则：
- **只对合成层属性做过渡**：优先对 `transform`（`translate3d`、`scale`、`rotate`）与 `opacity` 施加 CSS 过渡；对于高度展开/收起，统一采用 `grid-template-rows: 0fr -> 1fr`；**严禁对包含多行文本的抽屉或面板的 `width` 施加 CSS `transition`**。
- **标准缓动曲线（Standard Easing Curves）**：

| 场景类型 | 标准曲线 / 物理参数 | 标准时长 | 典型应用组件 |
| :--- | :--- | :--- | :--- |
| **空间阻尼减速（Spatial Out）** | `cubic-bezier(0.22, 1, 0.36, 1)` | `180ms–260ms` | 分段 Tab 滑块 `.ks-doc-kind-slider`、菜单 Hover 高亮胶囊 `.ks-menu-hover-pill`、下拉门户弹出 `#ks-custom-select-portal` |
| **微交互色彩/透明度（Micro Fade）** | `ease` / `cubic-bezier(0.4, 0, 0.2, 1)` | `140ms–160ms` | 按钮/列表文字颜色切换、边框高亮、`.ks-cs-chevron` 箭头旋转 |
| **抽屉把手滑动（Drawer Rail Slide）** | `cubic-bezier(0.22, 1, 0.36, 1)` | `240ms` | 右侧纯文档抽屉 `#obsidian-editor-pane` 的 `translateX(...)` 状态切换 |
| **相机对数缩放弹簧（Log-Zoom Spring）** | 临界阻尼二阶弹簧 $\zeta = 1.0, \omega_0 = 26\text{ rad/s}$ | 实时帧积分 | `2D / 2.5D / 3D` 画布滚轮/触控板缩放与 `+/-` 按钮缩放（[`cameraRig3d.ts`](../apps/desktop/src/cameraRig3d.ts)） |

---

## 2. 关键组件过渡与动效标准范式

### 2.1 分段控制器滑块与关联表单折叠 (`#create-doc-modal` Tabs & Collapse)
- **底层 GPU 滑块（`.ks-doc-kind-slider`）**：
  - 在 `.ks-doc-kind-switch` 轨道内放置独立绝对定位的 `.ks-doc-kind-slider`（`width: calc(50% - 3px)`，背景 `{colors.surface-card}` `#242320`，`1px` `{colors.hairline-strong}` 边框）。
  - 切换 `结构化卷宗 (Case)` 与 `自由随写 (Source)` 时，通过切换父容器 `[data-active-kind="source"]` 驱动 `transform: translate3d(100%, 0, 0)`（`0.26s cubic-bezier(0.22, 1, 0.36, 1)`），严禁靠生硬切换子按钮 `background-color` 实现。
  - 语义区分仅通过按钮内的 `6px` 圆形指示点（`.kind-dot.case` `#10b981` vs `.kind-dot.source` `#818cf8`）表达，不为 Tab 加霓虹色外框。
- **关联表单项平滑展开/收起（`.ks-doc-source-collapse`）**：
  - 随写专属字段（如“来源类型”）包裹在 `.ks-doc-source-collapse > .ks-doc-source-collapse-inner` 双层结构中。
  - 外层使用 `display: grid; grid-template-rows: 0fr; opacity: 0; transform: translateY(-4px); transition: grid-template-rows 0.26s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease, transform 0.26s cubic-bezier(0.22, 1, 0.36, 1)`；
  - 切到 `source` 时添加 `.open` 类切换为 `grid-template-rows: 1fr; opacity: 1; transform: translateY(0)`，内层设置 `min-height: 0; overflow: hidden`，实现对话框高度的丝滑呼吸过渡。

### 2.2 自定义下拉框与 `document.body` 门户菜单 (`.ks-custom-select` & Portal)
- **原生 `<select>` 兜底与箭头间距规范**：
  - 任何 `<select>`（含 `.ks-select`、`.ks-settings-row select`、`.ks-form-field > select`）必须显式声明 `-webkit-appearance: none; appearance: none;`，移除系统默认贴边箭头；
  - 使用内联 SVG 右侧箭头背景图，固定 `background-position: right 10px center; background-size: 11px 11px;`，并保留 `padding-right: 28px–34px`，杜绝文字与下拉箭头重叠或箭头紧贴右边框。
- **渐进增强 `.ks-custom-select` 与 `#ks-custom-select-portal`**：
  - 所有可见 `<select>` 由 `initCustomSelectsAndMenuHoverTransitions()` 自动升级为 `.ks-custom-select` 触发器按钮（内含 `.ks-cs-label` 与 `.ks-cs-chevron`）；
  - 展开时 `.ks-custom-select.open .ks-cs-chevron` 平滑旋转 `transform: rotate(180deg)`；
  - 下拉菜单统一渲染在挂载于 `document.body` 的单例 `#ks-custom-select-portal`（`position: fixed; z-index: 650`）中，通过 `opacity` + `transform: translateY(-4px) scale(0.97) -> translateY(0) scale(1)`（`0.18s cubic-bezier(0.22, 1, 0.36, 1)`）弹出，彻底规避顶栏或弹窗 `overflow` 裁剪。
  - 当代码动态修改 `<select>` 的 `options` 或 `value` 后，调用 `refreshAllCustomSelects()` 即可同步触发器文案。

### 2.3 菜单项之间的滑动 Hover 高亮胶囊 (`.ks-menu-hover-pill`)
- **适用范围**：`#ks-custom-select-portal` 下拉列表、顶部工具栏 `#layout-droplist-menu`（布局切换菜单）与 `#view-mode-droplist-menu`（视角切换菜单）。
- **实现机制（`attachMenuHoverPill`）**：
  - 在菜单容器首部插入绝对定位的 `.ks-menu-hover-pill`（`pointer-events: none; z-index: 0; background: rgba(250, 249, 245, 0.07)`）；
  - 菜单项自身 `hover` 时不再直接跳变背景色，而是由 `mouseover` 事件读取当前项的 `offsetTop` 与 `offsetHeight`，驱动 `.ks-menu-hover-pill` 以 `transform: translate3d(0, ${offsetTop}px, 0)`（`0.18s cubic-bezier(0.22, 1, 0.36, 1)`）在各选项之间丝滑游走。

### 2.4 画布相机对数空间临界阻尼弹簧 (`stepLogZoomSpring`)
- **为什么在对数空间积分**：
  - 视觉感知的缩放倍率是对数线性的（从 `0.5× -> 1.0×` 与 `1.0× -> 2.0×` 的视觉跨度相等）。若在线性空间做阻尼插值，低倍率区间过快而高倍率区间拖沓。
- **标准实现（[`apps/desktop/src/cameraRig3d.ts`](../apps/desktop/src/cameraRig3d.ts)）**：
  - 令 $u = \ln(z)$，$u_{\text{target}} = \ln(z_{\text{target}})$，在每帧按临界阻尼二阶常微分方程闭式解更新 $(u, v_u)$（固有频率 $\omega_0 = 26\text{ rad/s}$，子步上限 `16ms`）；
  - 得到新缩放倍率 $z_{\text{next}} = e^{u_{\text{next}}}$ 后，再根据当前缩放焦点屏幕坐标 $(anchorX, anchorY)$ 与其锁定的世界坐标反推 `panX / panY`，确保整个 S 型加减速过程中鼠标锚点下方的图谱位置**零漂移**。

---

## 3. 工作台样式偏好补充规则 (Workbench Styling Conventions)

1. **统一使用自定义 Modal，严禁系统原生弹窗**：
   - 新建随写（`+ 随写`）、新建卷宗（`+ 卷宗`）、新建项目（`+ 新项目`）、工作台偏好设置一律唤起 `.ks-modal-backdrop > .ks-modal-card` 自定义对话框，严禁调用 `window.prompt`、`window.confirm` 或 `window.alert`。
2. **多项目隔离路径的内嵌前缀槽（`.ks-input-affix-wrap`）**：
   - 文件落盘路径必须清晰体现当前激活项目的独立目录前缀（`<active_project_id>/cases/` 或 `<active_project_id>/sources/`），直接内嵌在 `#new-doc-slug` 输入框左侧的 `.ks-input-affix-prefix` 中，右侧内嵌 `.md`，不在输入框上方堆叠多余的彩色路径胶囊。
3. **同构阴影过渡铁律（Homologous `box-shadow` Interpolation）**：
   - 需要随 Hover 或展开状态渐显/渐隐阴影的容器（如 `#obsidian-editor-pane`），其静置态与激活态必须保持**段数、顺序、`inset` 关键字完全一致**的 `box-shadow` 列表（静置态仅将颜色 alpha 设为 `0`），严禁使用 `box-shadow: none` 参与过渡。
4. **零系统 Emoji 与零时间轴渐变**：
   - UI 框架、导航栏、按钮、弹窗标题一律使用 `1.5px–1.8px` 描边的单色矢量 SVG 图标，禁止系统彩色 Emoji；
   - 底部双时态时间轴（`#aeon-scrubber-dock`）保持纯色瑞士计时器刻度设计，严禁任何 `linear-gradient` 或 `radial-gradient`。
