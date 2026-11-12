---
case_id: "2026-q3-logistics-reroute"
title: "2026 Q3 跨境物流改道：班列替代直航"
mode: "decision_os"
track: "Logistics"
tags: ["logistics", "risk", "sla"]
status: "active"
summary: "直航甩柜风险叠加战争险上浮，改走海铁联运把门到门压到 26 天。"
---

# 2026 Q3 跨境物流改道：班列替代直航

## 路径比选与切换
- [fact] #f-221 @2026-06-05 @周工 直航海运单柜 4,200 美元、34 天，雨季甩柜风险高；海铁联运 6,800 美元、26 天
  - @source: sources/2026-06-05-logistics-quotes.md#L3-L7 "三条路径对比"
- [note] #n-321 @2026-06-09 @周工 @法务 推演：客户合同延迟赔付 0.3%/天，提前 8 天可覆盖 2,600 美元差价
  - <- causes: #f-221
- [decision] #d-421 @2026-06-15 @周工 决策：主力批次改走海铁联运，空运仅保留急件，补购换装段一切险
  - <- causes: #n-321
  - <- depends_on: #f-221
- [outcome] #o-521 @2026-09-10 @周工 结果：三季度准交率 96%，赔付支出同比下降 82%
  - <- causes: #d-421
