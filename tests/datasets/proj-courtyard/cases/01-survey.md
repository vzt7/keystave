---
case_id: "01-survey"
title: "门洞和搬运路线"
track: "Survey"
tags: ["Survey", "courtyard"]
status: "active"
summary: "旧图未包含新增储物柜，先用等宽纸板试走。"
---

# 门洞和搬运路线

## 十二月联席会
- [goal] #cy-101 @2024-12-06 @南院 翻修共用院落，三户每天至少保留一条能推婴儿车的回家路线
- [fact] #cy-102 @2024-12-10 @方叔 旧图标的东门净宽一米二
  - @source: sources/01-walk.md#L3-L4 "旧图抄件"
- [note] #cy-103 @2024-12-11 (falsified @2024-12-14) 新木柜整件可以从东门直接推入
  - <- supports: #cy-102
- [option] #cy-104 @2024-12-12 (stale) 预约周六整柜配送，送到门口再拆纸箱
  - <- causes: #cy-103
- [fact] #cy-105 @2024-12-14 @阿澄 门口添了电表箱，转角只剩八十二厘米，等宽纸板卡住
  - ! falsifies: #cy-103
  - @source: sources/01-walk.md#L6-L8 "纸样复测"
- [decision] #cy-106 @2024-12-15 @木工坊 柜体拆成两段到场组装，进货时西门留给住户
  - <- depends_on: #cy-105, #cy-101
  - -> links: #cy-p1
