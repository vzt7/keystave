---
case_id: "2026-q2-churn-postmortem"
title: "2026 Q2 流失复盘：沉默期预警"
mode: "decision_os"
track: "Customer-Success"
tags: ["churn", "postmortem", "health-score"]
status: "active"
summary: "9 家到期未续客户中 7 家在流失前 60 天无登录，据此建立沉默预警流程。"
---

# 2026 Q2 流失复盘：沉默期预警

## 流失归因与流程
- [fact] #f-141 @2026-06-30 @苏晴 二季度流失 14 家客户，其中 9 家到期未续约
- [note] #n-341 @2026-07-02 @苏晴 归因：9 家中 7 家在流失前 60 天无任何登录行为
  - <- causes: #f-141
- [decision] #d-441 @2026-07-08 @苏晴 @周航 决策：建立 30 天沉默预警，客户成功在沉默第 7 天介入
  - <- causes: #n-341
  - -> links: #prin-102
- [outcome] #o-541 @2026-09-30 @苏晴 结果：三季度沉默客户挽回率 38%，到期未续降至 4 家
  - <- causes: #d-441
