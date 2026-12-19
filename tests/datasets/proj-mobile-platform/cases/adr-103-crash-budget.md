---
case_id: "adr-103-crash-budget"
title: "ADR-103：灰度崩溃预算与自动回滚"
track: "Release-Quality"
tags: ["crash", "rollout", "slo"]
status: "active"
summary: "8.12 灰度崩溃率击穿预算，回滚 + 修复 SyncWorker 补丁应用后重新放量。"
---

# ADR-103：灰度崩溃预算与自动回滚

## 灰度放量与回滚
- [SLO] #g-602 @2026-02-20 @Release 8.12 灰度期间崩溃用户占比不得高于 0.3%
- [metric] #m-602 @2026-03-02 @Release @客户端组 8.12.0-rc1 崩溃率 1.42%，为 0.3% 预算的 4.7 倍
  - @source: sources/2026-03-02-crash-cluster-export.md#L6-L14 "灰度范围与崩溃 Top 5"
- [hypothesis] #h-303 @2026-03-02 @同步组 假设：崩溃集中在弱网后台唤醒时的补丁应用阶段
  - <- causes: #m-602
  - @source: sources/2026-03-02-crash-cluster-export.md#L16-L18 "后台唤醒分析"
- [workaround] #w-702 @2026-03-03 @Release 临时方案：关闭后台唤醒同步开关并回滚灰度到 5%
  - <- causes: #h-303
- [决议] #d-403 @2026-03-05 @Release @同步组 决策：全量回滚 8.12，修复补丁应用的空指针与超时后重新灰度
  - <- causes: #h-303
  - <- depends_on: #g-602
  - -> links: #prin-302
- [guideline] #g-802 @2026-03-08 @Release 规范：崩溃率超过预算的 1.5 倍自动回滚，不接受"影响面小"的例外申请
  - <- causes: #d-403
- [outcome] #o-502 @2026-04-02 @Release 结果：8.12.1 灰度崩溃率 0.21%，全量后稳定在 0.18%
  - <- causes: #d-403
