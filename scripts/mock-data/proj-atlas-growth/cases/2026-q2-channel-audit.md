---
case_id: "2026-q2-channel-audit"
title: "2026 Q2 渠道审计：刷量假说被证伪"
mode: "decision_os"
track: "Growth"
tags: ["channel", "audit", "attribution"]
status: "active"
summary: "线索成本翻倍，刷量假说被抽样核查证伪，真实归因是词包与落地页错配。"
---

# 2026 Q2 渠道审计：刷量假说被证伪

## 渠道核查与切换
- [fact] #f-111 @2026-04-02 @苏晴 三家代理商单条线索成本由 280 元升至 610 元
  - @source: sources/2026-04-08-channel-audit-export.md#L9-L14 "三月渠道汇总"
- [idea] #i-211 @2026-04-05 @苏晴 (folded, falsified @2026-04-08) 假说：代理商使用机器刷量抬高了有效线索口径
  - <- causes: #f-111
- [fact] #f-112 @2026-04-08 @苏晴 抽样 200 条线索，接通率 63%，命中刷量口径仅 5.5%，证据不足
  - ! falsifies: #i-211
  - @source: sources/2026-04-08-channel-audit-export.md#L16-L20 "抽样核查口径"
- [note] #n-311 @2026-04-12 @苏晴 归因：投放词包与落地页主题偏移，68/200 明确表示功能不符预期
  - <- causes: #f-112
- [note] #n-312 @2026-04-13 @苏晴 (stale) 对策草案：按词包分组重建落地页并做 A/B 对照
  - <- causes: #i-211
- [decision] #d-411 @2026-04-18 @苏晴 @林悦 决策：暂停 2 家代理商，自建投放团队试跑并按词包重建落地页
  - <- causes: #n-311
- [outcome] #o-511 @2026-07-01 @苏晴 结果：自建渠道线索成本回落至 340 元，签单 8 家
  - <- causes: #d-411
