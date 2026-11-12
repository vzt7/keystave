---
case_id: "2026-q3-tariff-compliance"
title: "2026 Q3 关税与原产地合规"
mode: "decision_os"
track: "Compliance"
tags: ["tariff", "origin", "customs"]
status: "active"
summary: "第三国代工不满足实质性改变，按最惠国税率申报并补齐工序证据。"
---

# 2026 Q3 关税与原产地合规

## 税则归集与证据
- [fact] #f-231 @2026-08-19 @法务 @报关行 两款型号 PCBA 由第三国代工，可能不满足实质性改变要求
  - @source: sources/2026-08-19-tariff-checklist.md#L8-L11 "已发现的问题"
- [note] #n-331 @2026-08-22 @法务 推演：一旦被追征，滞纳金与信用降级成本约为多缴税款的 3 倍
  - <- causes: #f-231
- [decision] #d-431 @2026-08-28 @法务 @财务 决策：暂不主张优惠税率，按最惠国税率申报并补做加工工序说明
  - <- causes: #n-331
  - -> links: #prin-203
- [guideline] #g-801 @2026-09-05 @法务 规范：新机型立项时同步产出原产地证据包，缺件不得排产
  - <- causes: #d-431
