---
case_id: "adr-105-release-train"
title: "ADR-105：双周发布列车与冻结窗口"
mode: "adr_architect"
track: "Release-Process"
tags: ["release-train", "freeze", "process"]
status: "active"
summary: "固定双周列车 + 72 小时冻结窗口，紧急修复走独立热修通道。"
---

# ADR-105：双周发布列车与冻结窗口

## 发布节奏治理
- [incident] #inc-603 @2026-06-11 @Release 一月内三次紧急发版，两次因合并窗口混乱导致回归用例漏跑
- [note] #n-304 @2026-06-14 @Release 推演：无序合并使回归集不稳定，漏跑概率与合并次数正相关
  - <- causes: #inc-603
- [decision] #d-405 @2026-06-20 @Release @QA 决策：固定双周发布列车，发版前 72 小时冻结合并，仅热修通道例外
  - <- causes: #n-304
- [guideline] #g-803 @2026-06-25 @Release @QA 规范：热修必须附最小回归清单与责任人，24 小时内补验收报告
  - <- supports: #d-405
- [outcome] #o-504 @2026-09-01 @QA 结果：紧急发版由月均 3 次降至 0.6 次，回归漏跑归零
  - <- causes: #d-405
