# Keystone 文档子系统导航 (`docs/`)

Keystone 的全局长期规范、架构红线与意图路由见根目录 [`AGENTS.md`](../AGENTS.md)；视觉与设计系统最高权威见根目录 [`DESIGN.md`](../DESIGN.md)。本目录承载项目的各子系统契约规范、样式与动效工程补充、自动化回归门禁以及高频踩坑防回归手册。

---

## 1. 文档子系统拓扑

```text
docs/
├── README.md                  # 文档子系统总览与同步演进准则（本文件）
├── blueprint.md               # [总体蓝图] 四大先驱基因融合、三层认知漏斗 (Sources→Cases→Principles) 与 Monorepo 架构
├── storage-and-ast.md         # [存储与 AST] 多项目独立 Vault、双时态+@entity+@source+正负极性边语法、SQLite DDL 与 <5ms 同步
├── mcp-and-context.md         # [MCP 与召回] 5 大核心 MCP Tools 契约、双时态与实体混合召回、非破坏性证伪与级联 stale 传导
├── mode-schemas.md            # [领域模式] Property DAG 5 层分类抽象与三大内置 Mode Schema (.keystone/modes/*.yml)
├── gui-workbench.md           # [桌面工作台] 左侧三独立 Tab、统一新建弹窗、2D/2.5D/3D 空间画布、右侧双模抽屉、零渐变时间轴与 IPC
├── ui-motion-and-styling.md   # [样式与动效补充] 以 DESIGN.md 为基准的补充：过渡曲线、滑块/折叠/Portal 菜单范式、对数缩放弹簧
└── pitfalls-and-lessons.md    # [门禁与踩坑手册] 永久自动化回归门禁矩阵 + 十大高频反复问题与标准工程解法
```

---

## 2. 按任务意图的阅读与维护准则

1. **先走 [`AGENTS.md`](../AGENTS.md) 路由**：介入任何开发或修 Bug 任务前，先按 [`AGENTS.md`](../AGENTS.md) 第 4 节「任务意图路由表」读取对应的子系统文档，严禁凭猜测破坏既有契约。
2. **视觉与动效双层约束**：
   - 修改颜色、字体、圆角、间距或基础组件外观时，**优先遵循 [`DESIGN.md`](../DESIGN.md)**；
   - 实现 Tab 滑块、表单折叠、下拉门户菜单、Hover 滑动胶囊或相机缩放弹簧时，遵循 [`ui-motion-and-styling.md`](ui-motion-and-styling.md)。
3. **查坑防回归**：涉及前端打包内嵌、顶栏裁剪、下拉箭头间距、多项目路径显示、抽屉防重排或 2.5D 矩阵变换时，先查 [`pitfalls-and-lessons.md`](pitfalls-and-lessons.md)。
4. **子系统文档同步更新铁律**：每当代码修改引入了新的架构机制、IPC 接口、UI 组件/动效范式，或修复了新的典型坑位，**必须在同一次任务中同步更新对应的 `docs/*.md`（或 [`DESIGN.md`](../DESIGN.md)）**，确保文档子系统始终与代码库 100% 同步。
