---
case_id: "adr-101-state-management"
title: "ADR-101：状态管理方案选型"
mode: "adr_architect"
track: "Client-Arch"
tags: ["state", "unidirectional", "migration"]
status: "active"
summary: "以单向数据流 + 可回放事件替代双向绑定，迁移期双轨并行 2 个版本。"
---

# ADR-101：状态管理方案选型

## 选型与迁移路径
- [metric] #m-601 @2026-01-08 @客户端组 线上问题中 38% 与状态错乱相关，平均定位耗时 6.2 小时
- [hypothesis] #h-301 @2026-01-10 @架构组 假设：双向绑定导致状态来源不可枚举，是定位慢的主因
  - <- causes: #m-601
- [workaround] #w-701 @2026-01-16 @架构组 临时方案：为关键页面补装状态快照上报，先量化来源冲突比例
  - <- causes: #h-301
- [decision] #d-401 @2026-01-24 @架构组 @客户端组 决策：采用单向数据流 + 可回放事件总线，迁移期双轨并行两个版本
  - <- causes: #h-301
  - -> links: #prin-301
- [outcome] #o-501 @2026-04-30 @客户端组 结果：状态类线上问题占比 38% → 14%，平均定位耗时降至 2.1 小时
  - <- causes: #d-401
