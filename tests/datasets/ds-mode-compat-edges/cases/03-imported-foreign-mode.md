---
case_id: "03-imported-foreign-mode"
title: "外部迁移卷宗：保留旧版模式字段"
mode: "quantum_ledger"
track: "Migration"
tags: ["unknown-mode", "fallback"]
status: "active"
summary: "导入时保留旧版 quantum_ledger 字段，节点分类仍采用项目的 clinical_trial 模式。"
---

# 外部迁移卷宗：保留旧版模式字段

## 2026-08 跨库导入样本
- [fact] #qm-101 @2026-08-15 @外部归档 从异构笔记库导入的历史对账事件记录
- [decision] #qm-401 @2026-08-16 @外部归档 保留原始 frontmatter 模式名供迁移核对，统一按项目模式分类
  - <- causes: #qm-101
