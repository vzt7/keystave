# Keystone 文档导航 (`docs/`)

Keystone 的全局长期规范与工程红线见根目录 [`AGENTS.md`](../AGENTS.md)。本目录承载项目的总体架构蓝图、长期子系统规范、自动化回归门禁与核心工程经验参考。

---

## 文档结构

```text
docs/
├── README.md              # 文档体系总览与协作规范（本文件）
├── blueprint.md           # 项目蓝图：核心范式、总体三层架构与 Cargo + pnpm 模块边界
├── milestones.md          # 基线验收门禁与核心工程经验参考（自动化门禁矩阵 + 空间画布/抽屉/防抖动实战模式）
├── storage-and-ast.md     # 双层存储与 AST 双向同步协议 (.md 案卷语法 + SQLite 图/FTS5/Undo DDL + <5ms 同步)
阅读/修改 `crates/keystone-core` 存储层时必读
├── mcp-and-context.md     # Agent 交互协议与高信噪比召回引擎 (5 大 MCP Tools + 双时态回溯 + 级联 stale 传导)
├── mode-schemas.md        # 可插拔领域模式引擎 (Property DAG 5 层分类抽象 + 三大内置 Mode Schema)
└── gui-workbench.md       # 空间画布与双时态桌面工作台规范 (2D工作流/2.5D拟物沙盘/一体倾斜范围层/纯文档抽屉/零渐变时间轴)
```

---

## 研发与演进准则

1. **先读宪章与蓝图**：介入新特性讨论或开发前，先读 [`AGENTS.md`](../AGENTS.md) 与 [`blueprint.md`](blueprint.md)，保持 **“Agent 负责结构化读写与高信噪比召回，桌面工作台负责克制外围 UI 与高表现力 2D/2.5D/3D 双时态空间观察”** 的核心共识。
2. **复用已验证的工程模式**：涉及空间画布坐标变换、2.5D 地面层一体倾斜、节点逆雅可比拖拽、缩放防抖动、抽屉防重排或防视觉疲劳策略时，优先查阅 [`milestones.md`](milestones.md) 与 [`gui-workbench.md`](gui-workbench.md)。
3. **以专篇规范为契约演进代码**：
   - 修改 `crates/keystone-core` 存储、AST 解析或 SQLite Schema 时，遵循 [`storage-and-ast.md`](storage-and-ast.md)。
   - 修改 MCP Tools、CLI 命令、上下文召回、过期传导或 BYOK 路由时，遵循 [`mcp-and-context.md`](mcp-and-context.md)。
   - 新增或修改 `.keystone/modes/*.yml` 模式定义时，遵循 [`mode-schemas.md`](mode-schemas.md)。
   - 演进 `crates/keystone-renderer` 与 `apps/desktop` 时，遵循 [`gui-workbench.md`](gui-workbench.md)。
4. **守护基线回归门禁**：任何提交必须通过 [`milestones.md`](milestones.md) 中列出的 Rust 与 TypeScript 全量自动化测试与零警告检查。
