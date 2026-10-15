# 纯血 Rust `wgpu` 2D / 2.5D / 3D 双时态时空工作台规范 (GUI Workbench Spec)

为了让人类在预览案卷时间轴、人物轨迹与认知演化时，拥有**像《底特律：变人》章节剧情树、《十三机兵防卫圈》人物时间轴或《星际拓荒》星图一样直觉且震撼的电影/游戏级体验**，Keystone 桌面端采用 **“Tauri v2 外围 HTML HUD + 底层纯血 Rust `wgpu` 渲染视口（`crates/keystone-renderer`） + 离屏 Canvas 卡片纹理图集”** 架构。

---

## 1. 核心架构：为什么是「Rust `wgpu` + 离屏 Canvas 纹理贴片」？

1. **彻底消灭“文字果冻延迟（IPC Frame Lag）”**：
   - 外围固定不动的 UI（顶栏切换器、右侧案卷阅读与 Undo 抽屉、底部 `Cmd+K` 倾倒框与时间回溯轴）使用常规 **React HTML/CSS** 渲染。
   - 中央时空视口 **100% 交给 `keystone-renderer`（Rust `wgpu`）**：利用隐藏的离屏 **2D `<canvas>`**（或 `glyphon`）将节点的中文标题、时间戳、`@实体` 徽章栅格化为高清位图，上传至 `wgpu` 的 **Card Texture Atlas（2D 纹理图集）**。
   - **单 Pass 刚性合成**：每一帧（`120fps / 8.33ms`），`wgpu` 在同一个 Render Pass 中同时绘制 3D 发光轨道、流光粒子、人物轨迹丝带以及贴有高清中文卡片纹理的 3D 几何贴片，**镜头旋转缩放 100% 刚性锁死，零果冻延迟，且天然支持电影景深虚化（DOF）与前后半透明遮挡**。

---

## 2. 界面布局与四大核心交互区

```text
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ [Vault: my-universe] Mode: decision_os ▾ │ 🎥 [2D] [2.5D*] [3D] │ 👤 @Entity ▾ │ 🎨 │
│ 🔀 Branch: [main ▾]  [✓ Show What-If (2)]                      [↺ Undo Last Write]  │
├────────────────────────────────────────────────────────┬────────────────────────────┤
│                                                        │ 📖 CASE & ACTIVITY DRAWER  │
│      🌌 PURE RUST WGPU 120FPS VIEWPORT (2.5D / 3D)     │ ────────────────────────── │
│                                                        │ # 2025 W 合伙立项与止损复盘 │
│        ✨ What-If Branch: what-if/accept-offer         │ Entities: @W女士           │
│           ╱───◆ [Note #w-01] ───► ■ [Outcome #w-02]    │                            │
│          ╱      (无协议先行投入)    (陷入被动止损)     │ - [fact] #f-101 @06-17     │
│  ══●════●═════════════════════════► ■ [Decision #d-401]│ - [idea] #n-301 (falsified)│
│  #f-101  #f-102 ──(! falsifies)──► ✕ [#n-301 已证伪]   │ - [fact] #f-102 @06-26     │
│  (主线黄金光轨 + @W女士 专属轨迹光带)                  │ ────────────────────────── │
│                                                        │ 🕒 Recent Agent Writes     │
│  ┌──────────────────────────────────────────────────┐  │ • Just now: +2 nodes (cc)  │
│  │ ⏪ Time-Travel Scrubber: [====●──────] 2026-06-20 │  │   [↺ Undo This Write]      │
│  │ ⌘K  随手倾倒经历/想法，或输入 /what-if 推演...   │  │                            │
│  └──────────────────────────────────────────────────┘  │                            │
└────────────────────────────────────────────────────────┴────────────────────────────┘
```

---

## 3. 四大视觉杀手锏与交互规范

### 3.1 一键切换三种空间视角（2D / 2.5D / 3D Morphing）

点击顶栏 `[2D] / [2.5D] / [3D]`（或按快捷键 `1 / 2 / 3`），`keystone-renderer` 在 `<300ms` 内对相机投影矩阵与节点三维坐标 `(layout_x, layout_y, layout_z)` 执行平滑弹簧插值：

| 视角模式 | 快捷键 | 相机与空间坐标映射规则 | 视觉体验与适用场景 |
| :--- | :--- | :--- | :--- |
| **📐 2D Blueprint**<br>（平面蓝图视角） | `1` | • **正交投影（Orthographic Camera）** 垂直俯视<br>• 所有节点 `Z` 坐标插值归零（`z = 0.0`），卡片正对屏幕平铺<br>• X 轴为时间线，Y 轴为平行案卷轨道（Tracks） | 像《底特律：变人》章节流程图一样干净锐利，适合快速横向浏览完整时间轴与阅读卡片细节 |
| **♟️ 2.5D Tactical Sandbox**<br>（等轴测战术沙盘·默认） | `2` | • **45° 斜切俯视 + 混合投影**<br>• 主线轨道平铺在基准网格平面（`z = 0`），不同分类层（Fact / Note / Decision）呈现阶梯高度光柱<br>• **`what-if/*` 平行世界线分支悬浮在主线上方立体层（`z = +4.0`）** | 像《纪念碑谷》或科幻战略沙盘一样兼具清晰度与空间层次感，主线与 `what-if` 分叉对比极其直观 |
| **🪐 3D Chronos Corridor**<br>（三维时空走廊） | `3` | • **广角透视相机（Perspective Camera）** + 开启 **Bokeh 景深虚化**<br>• 时间轴沿纵深轴无限延伸，多条案卷轨道与 `what-if` 分支在三维太空中交织环绕<br>• 支持 `WASD` / 触控板双指沿着数年的时间走廊自由飞行巡航 | 像《星际拓荒》航行日志或《洛基》TVA 时间长河一样沉浸，点击任意节点镜头自动平滑飞跃对焦（Camera Fly-To） |

### 3.2 双时态「认知时间回溯滑块（Time-Travel Scrubber）」
- 吸收 **Graphiti (Zep)** 的双时态精髓，视口底部提供可拖拽的时间回溯轴：
  - 当滑块位于最右端 **`LIVE (Now)`** 时：展示最新全量图谱，被证伪的旧节点（`status = 'falsified'`）呈现半透明暗淡粉碎态，其关联的 `--[FALSIFIES (-)]->` 边呈现绯红色击碎光束，受影响的下游 `stale` 节点呈现琥珀黄呼吸边框。
  - 当用户将滑块向左拖回历史某一天 **$T$（例如 `2026-06-20`）** 时：前端通过 IPC 将时间戳传给 `wgpu` Uniform `scrubber_timestamp`，GPU 顶点/片段着色器**零延迟实时回溯**：
    1. 所有 `recorded_at > T` 的未来节点平滑淡出隐藏；
    2. 所有在当时已经录入（`recorded_at <= T`）、但直到后来才被证伪（`invalidated_at > T`）的假说节点（如 `#n-301`），**瞬间恢复为当时的鲜亮激活态**！
    3. 让用户身临其境地复盘：“*站在 6 月 20 号那天的信息局限下，我脑子里的认知图谱究竟长什么样？*”

### 3.3 人物/实体轨迹光带（`@Entity` Thread Ribbon）
- 吸收 **Aeon Timeline** 的人物/实体维度：
  - 点击顶栏 `👤 @Entity` 选择器或直接点击任意节点卡片上的 `@老张` / `@主角林恩` 徽章，`wgpu` 自动沿着该实体参与过的所有跨案卷事件节点，绘制一条贯穿全场的 **高对比度流光丝带（Entity Thread Ribbon）**，其余无关节点自动压暗至 30% 不透明度。
  - 无论是商业上复盘“我和某位合作方跨三年的所有交集”，还是小说里检查“某个角色的出场动线是否有时间冲突”，一眼即可看穿。

### 3.4 正负极性因果边与 `what-if` 分叉光轨
- **正向构建边（`<- causes` / `<- supports`）**：渲染为顺着因果方向流动的暖色/青色高光脉冲管道。
- **反向证伪边（`! falsifies` / `! supersedes`）**：渲染为高对比度绯红色激光虚线，直指被推翻的旧假说节点。
- **`what-if/*` 平行世界线**：从分叉锚点（Pivot Node）向上方立体层生长出霓虹紫半透明平行光轨。

---

## 4. 纯血 Rust `wgpu` 渲染管线规范 (`crates/keystone-renderer`)

### 4.1 渲染 Pass 拓扑（每帧 `< 4ms` @ 4K 120Hz）
1. **Pass 1 — Infinite Grid & Atmosphere Pass**：绘制程序化防走样三维时间刻度网格或深空星云粒子场。
2. **Pass 2 — Polarized Causal Tracks & Entity Ribbons Pass**：
   - 使用 GPU Instanced Tube / Ribbon Geometry 渲染正负极性 3D 三次贝塞尔曲线、实体轨迹光带与 `what-if` 分叉光轨。
3. **Pass 3 — Node Meshes & Card Texture Atlas Pass**：
   - 绘制节点三维核心几何体与高清中文卡片贴片（从 `Texture2dArray` 图集采样，开启 16x 各向异性过滤，确保斜视角度下中文依然锐利如刀），并在 Shader 内应用 `scrubber_timestamp` 双时态透明度裁剪。
4. **Pass 4 — Cinematic Post-Processing Pass**：
   - **Dual-Kawase / Unreal Bloom**（电影级柔和辉光）+ **Bokeh DOF**（3D 模式散景虚化）+ **ACES Filmic Tone Mapping**。

### 4.2 可插拔视觉主题系统 (`/.keystone/themes/*.yml`)
1. **`tva_timeline.yml`（TVA 神圣时间线 · 默认）**：曜石黑背景（`#07090E`）+ 暖琥珀金主线光轨 + 绯红证伪光束 + 霓虹紫 `what-if` 分叉光轨 + 强 Bloom 辉光。
2. **`blueprint_cad.yml`（建筑工程蓝图）**：普鲁士工程蓝背景（`#0B2545`）+ 高精密毫米级白色/青色刻度网格 + 零 Bloom 辉光 + 锐利工程制图线框感。
3. **`outer_wilds_stars.yml`（深空星图模式）**：深空暗紫蓝背景 + 星尘引力粒子 + 星座连线风格 + 柔和散景。

---

## 5. Tauri v2 核心 IPC 契约 (`src-tauri` <-> `src`)

| Command 名称 | 参数 | 说明 |
| :--- | :--- | :--- |
| `set_viewport_dimension` | `{ dimension: '2d' \| '2.5d' \| '3d' }` | 触发 `wgpu` 相机与节点三维坐标平滑插值变形 |
| `set_scrubber_timestamp` | `{ timestamp: string \| null }` | 更新 `wgpu` 双时态时间回溯滑块 Uniform（`null` 表示回到 `LIVE`） |
| `highlight_entity_thread`| `{ entity_name: string \| null }` | 在 3D/2.5D 画布中点亮指定 `@entity` 贯穿全场的轨迹光带 |
| `set_visual_theme` | `{ theme_id: string }` | 实时切换 `wgpu` WGSL 主题材质与后处理参数 |
| `set_active_branch` | `{ branch_id: string, show_what_if_overlay: boolean }` | 切换主线或开启 `what-if/*` 平行世界线同屏分叉对比 |
| `submit_cmd_k_dump` | `{ case_id?: string, raw_text: string }` | 通过内置 `Cmd+K` 提交自然语言，自动归类直写 `.md` 并在画布中长出新节点 |
| `undo_last_mutation` | `{ mutation_id?: string }` | 从 `mutation_log` 一键回退最近一次 Agent 写入并刷新 3D 画布 |
