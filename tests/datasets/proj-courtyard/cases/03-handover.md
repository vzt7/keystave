---
case_id: "03-handover"
title: "第一场雨之后"
track: "Inspection"
tags: ["Inspection", "courtyard"]
status: "active"
summary: "放行条件增加雨后观察，复核修整结果。"
---

# 第一场雨之后

## 春季验收
- [note] #cy-301 @2025-03-01 (falsified @2025-03-05) 肉眼看上去齐平，院内应该没有积水
  - <- depends_on: #cy-206
- [fact] #cy-302 @2025-03-05 @阿澄 东门口和花池边两处水印四十分钟没有退去
  - ! falsifies: #cy-301
  - @source: sources/03-rain.md#L3-L6 "三月雨后照片"
- [decision] #cy-303 @2025-03-06 @木工坊 暂缓靠墙木柜安装，待两块石板重铺后再复查
  - <- depends_on: #cy-302, #cy-106
- [outcome] #cy-304 @2025-03-18 @阿澄 重铺后第二场雨结束二十分钟，两处均未见积水
  - <- causes: #cy-303
  - @source: sources/03-rain.md#L8-L9 "同点位复查"
- [decision] #cy-305 @2025-03-20 @南院 同意交付，保留雨季巡查任务
  - <- depends_on: #cy-304
  - -> links: #cy-p2
