---
case_id: "2026-q3-partner-integration"
title: "2026 Q3 生态集成：只读 API 与集成市场"
mode: "decision_os"
track: "Platform"
tags: ["integration", "api", "ecosystem"]
status: "active"
summary: "与禾木云完成双向同步后开放只读 API，集成渠道贡献 11% 新签。"
---

# 2026 Q3 生态集成：只读 API 与集成市场

## 集成开放与收益
- [fact] #f-151 @2026-07-22 @陈工 @禾木云 与禾木云完成 API 对接，双向同步 12 万条记录无丢失
- [note] #n-351 @2026-08-01 @陈工 推演：集成商渠道可带来约 15% 新增线索，但需限制写入权限
  - <- causes: #f-151
- [decision] #d-451 @2026-08-12 @林悦 @陈工 决策：开放只读 API 并上线集成市场页，写入能力另行评审
  - <- causes: #n-351
  - ! supersedes: #d-441
- [outcome] #o-551 @2026-10-15 @林悦 结果：集成渠道贡献 11% 新签，未出现越权写入工单
  - <- causes: #d-451
