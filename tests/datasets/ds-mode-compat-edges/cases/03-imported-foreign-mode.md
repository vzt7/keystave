---
case_id: "03-imported-foreign-mode"
title: "外部迁移卷宗：未注册模式优雅降级测试"
mode: "quantum_ledger"
track: "Migration"
tags: ["unknown-mode", "fallback"]
status: "active"
summary: "手写未注册模式 quantum_ledger，验证读取时自动回退至 decision_os 并在 overview.unknown_modes 中精准上报。"
---

# 外部迁移卷宗：未注册模式优雅降级测试

## 2026-08 跨库导入样本
- [fact] #qm-101 @2026-08-15 @外部归档 从异构笔记库导入的历史对账事件记录
- [decision] #qm-401 @2026-08-16 @外部归档 保留原始 frontmatter 模式名并在总览面板提示补充模式定义文件
  - <- causes: #qm-101
