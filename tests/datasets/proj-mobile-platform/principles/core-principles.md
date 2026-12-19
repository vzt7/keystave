---
principles_set: "core-principles"
---

# 核心经验与决策原则库

## [principle] #prin-301 离线优先以可回放日志为准
- tags: ["offline", "sync", "architecture"]
- derived_from: ["adr-101-state-management", "adr-102-offline-sync"]
- content: 离线优先的同步必须保留可回放的变更日志，冲突解决策略随日志重放，而不是随界面状态比对。

## [principle] #prin-302 崩溃预算击穿即回滚
- tags: ["release", "quality", "slo"]
- derived_from: ["adr-103-crash-budget"]
- content: 灰度期间崩溃率超过预算的 1.5 倍即自动回滚，禁止以"影响面小"为由继续放量。

## [principle] #prin-303 包体预算纳入立项门槛
- tags: ["size", "build"]
- derived_from: ["adr-104-package-slimming"]
- content: 每个版本立项时先声明包体增量预算，超预算的资源与 SDK 需在提测前替换或裁剪。
