---
case_id: "2026-q1-dual-sourcing"
title: "2026 Q1 双供应商切换：追溯优先于良率"
mode: "decision_os"
track: "Sourcing"
tags: ["dual-source", "smt", "traceability"]
status: "active"
summary: "否决良率更优但追溯缺失的甲厂为主供，选择乙厂主供 + 甲厂备份。"
---

# 2026 Q1 双供应商切换：追溯优先于良率

## 供应商切换决策
- [fact] #f-201 @2026-02-11 @赵工 @乙厂 审厂抽检：甲厂不良率 0.8% 但追溯靠手工，乙厂 1.4% 可追溯到机台
  - @source: sources/2026-02-11-factory-audit.md#L8-L13 "审厂核查结果"
- [note] #n-301 @2026-02-14 @赵工 推演：批量事故的损失 = 不良率 × 无法圈定的在途与库存量
  - <- causes: #f-201
- [decision] #d-401 @2026-02-20 @赵工 @采购总监 决策：乙厂为主供（70%），甲厂为备份并要求半年内上线 MES 追溯
  - <- causes: #n-301
  - -> links: #prin-201
- [outcome] #o-501 @2026-06-15 @赵工 结果：二季度一次批量事故在 4 小时内圈定 1,800 片范围，仅召回 6% 库存
  - <- causes: #d-401
