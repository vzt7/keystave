---
case_id: "adr-102-offline-sync"
title: "ADR-102：离线同步与冲突解决"
mode: "adr_architect"
track: "Sync"
tags: ["offline", "crdt", "conflict"]
status: "active"
summary: "放弃界面态比对，改为变更日志重放 + 字段级合并，弱网下冲突提示率降 63%。"
---

# ADR-102：离线同步与冲突解决

## 同步协议决议
- [incident] #inc-602 @2026-02-03 @同步组 弱网环境下 1.8% 会话出现"我的修改被覆盖"投诉
- [hypothesis] #h-302 @2026-02-04 @同步组 (falsified @2026-02-10) 假设：按界面状态整体覆盖是冲突根因
  - <- causes: #inc-602
- [note] #n-302 @2026-02-10 @同步组 (stale) 验证：以变更日志重放 + 字段级合并后，冲突提示率下降 63%
  - <- causes: #h-302
- [decision] #d-402 @2026-02-14 @同步组 @架构组 (stale) 决策：离线优先以可回放变更日志为准，界面态不再作为同步真值
  - <- causes: #n-302
  - -> links: #prin-301
- [guideline] #g-801 @2026-02-20 @同步组 (stale) 规范：新增实体必须提供字段级合并函数与冲突可读提示
  - <- causes: #d-402
