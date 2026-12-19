---
case_id: "02-phasing"
title: "哪一半先施工"
track: "Schedule"
tags: ["Schedule", "courtyard"]
status: "active"
summary: "将木作和铺装错开，按居民的实际动线分区。"
---

# 哪一半先施工

## 一月排班
- [question] #cy-201 @2025-01-06 @方叔 铺装材料临时放在哪里才不会堵住西门？
  - <- depends_on: #cy-106
- [option] #cy-202 @2025-01-08 (falsified @2025-01-12) 一次进齐两侧石板，缩短货车占道时间
- [option] #cy-203 @2025-01-09 分两趟交付，第二批等东侧开放后再进场
- [fact] #cy-204 @2025-01-11 @南院 西厢家里每天五点推车出门，首车到货时正赶上
  - @source: sources/02-rota.md#L3-L5 "各户时间表"
- [decision] #cy-205 @2025-01-12 @南院 按东侧、西侧分批，首车改到上午九点，木工另约周四
  - ! supersedes: #cy-202
  - <- depends_on: #cy-203, #cy-106, #cy-204
- [outcome] #cy-206 @2025-02-19 东侧交付后西侧开工，三户均能正常出入
  - <- causes: #cy-205
