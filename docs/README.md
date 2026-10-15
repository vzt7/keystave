# Keystone 文档导航 (`docs/`)

Keystone 的全局长期规范与工程红线见根目录 [`AGENTS.md`](../AGENTS.md)。本目录承载项目的总体架构蓝图、阶段里程碑验收标准以及各子系统的细粒度工程规范。

---

## 文档结构

```text
docs/
├── README.md              # 文档体系总览与推进规则（本文件）
├── blueprint.md           # 项目蓝图：核心范式、总体架构、Workspace 拓扑与商业模型
├── milestones.md          # 关键里程碑：M1 ~ M3 研发路线图、交付物、验收门禁 (Exit Gates)
├── storage-and-ast.md     # 双层存储与 AST 双向同步协议 (.md 案卷语法 + SQLite 图/FTS5/Undo DDL + <5ms 同步)
├── mcp-and-context.md     # Agent 交互协议与高信噪比召回引擎 (5 大 MCP Tools + 上下文召回 + 过期传导 + BYOK)
├── mode-schemas.md        # 可插拔领域模式引擎 (Property DAG 5 层分类抽象 + 三大内置 Mode Schema)
└── gui-workbench.md       # 纯血 Rust wgpu 2D/2.5D/3D 多维时空工作台规范 (wgpu 管线 + 离屏 Canvas 贴图 + 多主题)
```

---

## 研发推进规则

1. **先读宪章与蓝图**：新会话或新成员介入时，先读 [`AGENTS.md`](../AGENTS.md) 与 [`blueprint.md`](blueprint.md)，建立对 **“Agent 负责结构化读写与召回，`wgpu` 负责 2D/2.5D/3D 电影级时空可视化”** 范式的共识。
2. **按里程碑锁死范围**：从 [`milestones.md`](milestones.md) 确认当前所处阶段（如 M1 Headless 读写内核与 MCP 闭环），严禁跨阶段抢跑下游模块。
3. **以专篇规范为契约实现代码**：
   - 修改 `crates/keystone-core` 存储、AST 解析或 SQLite Schema 时，严格遵循 [`storage-and-ast.md`](storage-and-ast.md)。
   - 修改 MCP Tools、CLI 命令、上下文召回、过期传导或 BYOK 网关时，严格遵循 [`mcp-and-context.md`](mcp-and-context.md)。
   - 新增或修改 `.keystone/modes/*.yml` 模式定义时，严格遵循 [`mode-schemas.md`](mode-schemas.md)。
   - 开发 `crates/keystone-renderer`（Rust `wgpu`）与 `apps/desktop`（Tauri v2 + 外围 HUD）时，严格遵循 [`gui-workbench.md`](gui-workbench.md)。
4. **冲突裁决**：若实现细节与蓝图产生分歧，以 [`AGENTS.md`](../AGENTS.md) 的核心不变量与 [`blueprint.md`](blueprint.md) 的产品边界为准，并同步更新对应的专篇规范与里程碑验收项。
