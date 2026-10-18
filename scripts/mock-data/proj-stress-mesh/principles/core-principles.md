---
principles_set: "core-principles"
mode: "decision_os"
---

# 核心经验与决策原则库

## [principle] #prin-901 异常批次先圈定范围再返工
- tags: ["quality", "containment"]
- derived_from: ["stress-line-a-batches"]
- content: 批量异常先按机台与时间窗圈定影响范围，再决定返工与放行，避免全仓停摆。

## [principle] #prin-902 工艺窗口点检频率与漂移速率挂钩
- tags: ["process", "spc"]
- derived_from: ["stress-line-b-batches"]
- content: 温区等关键工艺参数的点检频率应按漂移速率动态调整，而不是固定班次。

## [principle] #prin-903 账实差异必须当日闭环
- tags: ["inventory", "audit"]
- derived_from: ["stress-warehouse-audit"]
- content: 盘点差异当日核对单据并闭环，隔日追溯成本呈指数上升。
